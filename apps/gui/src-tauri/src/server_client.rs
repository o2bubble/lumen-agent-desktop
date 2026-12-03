//! GUI-side JSON-RPC (jsonrpsee/WebSocket) client for the server daemon.
//!
//! This is the thin client used by the Tauri data commands to read/write the
//! per-workspace SQLite *through* the server (single writer + cross-GUI sync).
//! `connect`/`ping` are verified by an in-process test; the data methods mirror
//! the server's RPC surface (see `gui/src-tauri/server`).

use std::sync::{Arc, Mutex, OnceLock};

use jsonrpsee::core::client::ClientT;
use tauri::Emitter;
use jsonrpsee::ws_client::{WsClient, WsClientBuilder};
use serde::{Deserialize, Serialize};

use claude_gui_shared::note::{
    Note, NoteAssocInput, NoteCreateResult, NoteInput, NoteSummary, NoteUpdate, TagCount,
};
use claude_gui_shared::presence::{PresenceEvent, SessionStatus};
use claude_gui_shared::{DesktopRecord, PlanRecord, PlanSession, ServerEvent};

/// Default loopback server port. The daemon claims this fixed port (bind-to-
/// claim) so a GUI can find it without a discovery handshake.
pub const DEFAULT_PORT: u16 = 8766;

/// Default loopback server address. Keep in sync with [`DEFAULT_PORT`] —
/// `server_addr()` is the single source for the *effective* address.
pub const DEFAULT_ADDR: &str = "127.0.0.1:8766";

/// The port this GUI talks to (and passes to `spawn_daemon`).
///
/// `CLAUDE_GUI_SERVER_PORT` overrides it — needed to run a second environment
/// (a dev/test build) side by side with the installed one without the two GUIs
/// fighting over one daemon, and for end-to-end tests that must not disturb
/// the user's live server.
pub fn server_port() -> u16 {
    let raw = std::env::var("CLAUDE_GUI_SERVER_PORT").ok();
    port_from_override(raw.as_deref())
}

/// The address this GUI talks to.
pub fn server_addr() -> String {
    format!("127.0.0.1:{}", server_port())
}

/// 纯函数版端口解析：环境变量值 → 端口。非法值/缺省/0/等于默认端口都回落到
/// [`DEFAULT_PORT`]。
fn port_from_override(raw: Option<&str>) -> u16 {
    match raw.and_then(|p| p.trim().parse::<u16>().ok()) {
        Some(port) if port != DEFAULT_PORT && port != 0 => port,
        _ => DEFAULT_PORT,
    }
}

/// Attach to a running server (best-effort). Returns None if not reachable —
/// the caller then falls back to local SQLite. Auto-spawning the daemon is the
/// degradation layer's job (ticket 06).
#[allow(dead_code)]
pub async fn try_attach() -> Option<ServerClient> {
    ServerClient::connect(&server_addr()).await.ok()
}

/// Locate the bundled server daemon binary (next to the GUI exe).
fn find_server_exe() -> Option<std::path::PathBuf> {
    let dir = std::env::current_exe().ok()?.parent()?.to_path_buf();
    let exe = dir.join(if cfg!(windows) {
        "claude-gui-server.exe"
    } else {
        "claude-gui-server"
    });
    if exe.is_file() {
        Some(exe)
    } else {
        None
    }
}

/// 日志里只露 sha 前 8 位（全 64 位对排查无增益且淹没行）。
fn sha8(sha: Option<&str>) -> &str {
    match sha {
        None => "missing",
        Some(s) if s.len() >= 8 => &s[..8],
        Some(s) => s,
    }
}

/// sha256（十六进制小写）of the bundled server exe on disk. `None` when the exe
/// is missing or unreadable — the caller then skips reconciliation (can't prove
/// anything about "what the disk says", so don't kill a live daemon over it).
fn local_server_sha() -> Option<String> {
    use sha2::Digest;
    let bytes = std::fs::read(find_server_exe()?).ok()?;
    Some(
        sha2::Sha256::digest(&bytes)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect(),
    )
}

/// Why the remote `server_identity` call didn't yield a sha. Deliberately
/// jsonrpsee-free so `identity_verdict` is a plain pure function.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RpcErrKind {
    /// The server doesn't know `server_identity` (JSON-RPC code -32601) — it's a
    /// pre-identity version, i.e. exactly the stale binary we need to replace.
    MethodNotFound,
    /// Anything else (timeout, transport drop, bad payload, …).
    Other,
}

/// Map a jsonrpsee client error to [`RpcErrKind`]. "Method not found" is the
/// JSON-RPC error object with code -32601 (`jsonrpsee::types::error::
/// METHOD_NOT_FOUND_CODE`), surfaced as `jsonrpsee::core::client::Error::Call`.
fn classify_rpc_error(err: &jsonrpsee::core::client::Error) -> RpcErrKind {
    use jsonrpsee::types::error::METHOD_NOT_FOUND_CODE;
    match err {
        jsonrpsee::core::client::Error::Call(e) if e.code() == METHOD_NOT_FOUND_CODE => {
            RpcErrKind::MethodNotFound
        }
        _ => RpcErrKind::Other,
    }
}

/// 对账判定（spec: 「GUI 侧」第 2–3 条）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    /// 远端自报的 sha 与磁盘上的一致 → 直接复用对面。
    /// （注意：远端把身份报成空串 **不**算一致 —— 见 `identity_verdict` 的
    /// `verdict_replaces_when_remote_success_but_empty`：说不清自己是谁的
    /// daemon 等于无法证明它跑的是磁盘上的代码。）
    Attach,
    /// 远端是旧 exe / 不认识身份 RPC / RPC 出错 → 请它退出，拉新的。
    Replace,
    /// 本地 exe 读不到 sha → 无从对账，按现状 attach，不杀任何进程。
    SkipCheck,
}

/// 纯函数：本地 sha（读不到 = None）vs 远端结果 → 该怎么办。
///
/// 语义（与 PRD 一致）：
/// - 本地 None → `SkipCheck`（连远端结果是什么都不看）
/// - 远端成功且 == 本地 → `Attach`
/// - 远端成功但 != 本地（含空串/缺字段）→ `Replace`
/// - 远端 `MethodNotFound` → `Replace`（老版本迁移路径）
/// - 远端其它错误 → `Replace`（保守）
pub fn identity_verdict(
    local: Option<&str>,
    remote: Result<Option<String>, RpcErrKind>,
) -> Verdict {
    let Some(local) = local else {
        return Verdict::SkipCheck;
    };
    match remote {
        Ok(Some(sha)) if sha == local => Verdict::Attach,
        Ok(_) | Err(_) => Verdict::Replace,
    }
}

impl std::fmt::Display for Verdict {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Verdict::Attach => "attach",
            Verdict::Replace => "replace",
            Verdict::SkipCheck => "skip-check",
        })
    }
}

/// Spawn the server daemon as a detached, window-less child. Returns false if the
/// exe isn't bundled yet (→ caller degrades to local SQLite). On Windows,
/// CREATE_NO_WINDOW hides the console so the daemon runs truly in the background.
fn spawn_daemon() -> bool {
    let Some(exe) = find_server_exe() else {
        return false;
    };
    let mut cmd = std::process::Command::new(&exe);
    cmd.arg(format!("--port={}", server_port()));
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    cmd.spawn().map(|_| true).unwrap_or(false)
}

/// Degradation ladder (ticket 06): attach → spawn → re-attach → None (local).
/// On success caches the client in `server_state` and starts the event forwarder.
pub async fn ensure_server(
    server_state: &Mutex<Option<ServerClient>>,
    workspace: &str,
) -> Option<ServerClient> {
    if let Ok(g) = server_state.lock() {
        if let Some(c) = g.as_ref() {
            return Some(c.clone());
        }
    }
    if let Some(c) = ServerClient::connect(&server_addr()).await.ok() {
        // 对账：磁盘 exe 的 sha vs server 自报的 sha。只在（重新）连接时做一次。
        let local = local_server_sha();
        let identity = c.server_identity().await;
        let remote: Result<Option<String>, RpcErrKind> = match &identity {
            Ok(r) => Ok(r.sha.clone()),
            Err(k) => Err(*k),
        };
        let verdict = identity_verdict(local.as_deref(), remote.clone());
        log::info!(
            "server identity: local={} remote={} → {verdict}",
            sha8(local.as_deref()),
            match &remote {
                Ok(Some(s)) => sha8(Some(s)).to_string(),
                Ok(None) => "missing".to_string(),
                Err(_) => "rpc-error".to_string(),
            }
        );
        match verdict {
            Verdict::Attach | Verdict::SkipCheck => {
                spawn_event_forwarder(c.clone(), workspace.to_string());
                if let Ok(mut g) = server_state.lock() {
                    *g = Some(c.clone());
                }
                return Some(c);
            }
            Verdict::Replace => {
                // 只在「远端成功报了个不同的 sha」时写出两个 sha；方法不存在 /
                // RPC 出错时前面的 identity 行已经说明了原因。
                if let Ok(Some(s)) = &remote {
                    log::info!(
                        "server replacing stale daemon (remote {} != local {})",
                        sha8(Some(s)),
                        sha8(local.as_deref())
                    );
                } else {
                    log::info!("server replacing stale daemon (remote identity unavailable)");
                }
                // 用自家 identity 报的 pid 精确杀这一个 daemon；老版本不认识
                // server_identity（拿不到 pid）时才退回按镜像名。
                let remote_pid = identity.as_ref().ok().and_then(|r| r.pid);
                if let Some(nc) = replace_stale_server(&c, workspace, remote_pid).await {
                    if let Ok(mut g) = server_state.lock() {
                        *g = Some(nc.clone());
                    }
                    return Some(nc);
                }
                log::warn!("server replace failed; falling back to local SQLite");
                return None;
            }
        }
    }
    // Attach failed → try to spawn the daemon, then re-attach.
    if spawn_daemon() {
        for _ in 0..30 {
            if let Some(c) = ServerClient::connect(&server_addr()).await.ok() {
                spawn_event_forwarder(c.clone(), workspace.to_string());
                if let Ok(mut g) = server_state.lock() {
                    *g = Some(c.clone());
                }
                return Some(c);
            }
            tokio::time::sleep(std::time::Duration::from_millis(150)).await;
        }
    }
    None
}

#[derive(Debug, Serialize, Deserialize)]
struct MutateReq {
    workspace: String,
    entity: String,
    base_updated_at: String,
    origin: String,
    payload: serde_json::Value,
}

#[derive(Clone)]
pub struct ServerClient {
    client: Arc<WsClient>,
    /// Per-instance identity used as the `origin` of our writes; lets us skip
    /// our own db_changed echo (origin == self) instead of refetching.
    client_id: String,
}

impl ServerClient {
    #[allow(dead_code)]
    pub fn client_id(&self) -> &str {
        &self.client_id
    }

    /// Connect to a running server at `addr` (host:port). The server must already
    /// be up — launching it is the caller's job (see degradation layer).
    pub async fn connect(addr: &str) -> Result<Self, String> {
        let client = WsClientBuilder::default()
            .build(format!("ws://{addr}"))
            .await
            .map_err(|e| e.to_string())?;
        let client_id = process_client_id().to_string();
        Ok(Self {
            client: Arc::new(client),
            client_id,
        })
    }

    /// Subscribe to the server's event stream. Consume with `StreamExt::next()`.
    /// Passes our client_id so the server can clean this client's presence +
    /// session-status entries when the subscription drops (GUI exit/crash).
    #[allow(dead_code)]
    pub async fn subscribe_events(
        &self,
        _workspace: &str,
    ) -> Result<jsonrpsee::core::client::Subscription<ServerEvent>, String> {
        use jsonrpsee::core::client::SubscriptionClientT;
        self.client
            .subscribe::<ServerEvent, _>("subscribe_events", (self.client_id.clone(),), "unsubscribe_events")
            .await
            .map_err(|e| e.to_string())
    }

    /// Health check — exercised by tests now, and by the degradation/self-heal
    /// layer to probe whether the server is still alive.
    #[allow(dead_code)]
    pub async fn ping(&self) -> Result<String, String> {
        self.client
            .request::<String, _>("ping", ("x",))
            .await
            .map_err(|e| e.to_string())
    }

    /// 向 server 要它自报的身份（sha 与 pid）。pid 让替换路径能只杀**这一个**
    /// daemon，而不是按镜像名杀掉机器上所有同名进程。
    #[allow(dead_code)]
    async fn server_identity(&self) -> Result<IdentityReply, RpcErrKind> {
        server_identity_kind_on(&self.client).await
    }

    /// 请 server 优雅退出（先回成功，再自行 stop）。
    async fn request_shutdown(&self) -> Result<(), RpcErrKind> {
        self.client
            .request::<serde_json::Value, _>("server_shutdown", ((),))
            .await
            .map(|_| ())
            .map_err(|e| classify_rpc_error(&e))
    }

    /// Coarse LWW mutate. Returns `{ok, superseded, updated_at}` from the server.
    pub async fn mutate(
        &self,
        workspace: &str,
        entity: &str,
        base_updated_at: &str,
        payload: serde_json::Value,
    ) -> Result<serde_json::Value, String> {
        let req = MutateReq {
            workspace: workspace.into(),
            entity: entity.into(),
            base_updated_at: base_updated_at.into(),
            origin: self.client_id.clone(),
            payload,
        };
        self.client
            .request::<serde_json::Value, _>("mutate", (req,))
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn list_desktops(&self, workspace: &str) -> Result<Vec<DesktopRecord>, String> {
        self.client
            .request::<Vec<DesktopRecord>, _>("list_desktops", (workspace,))
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn list_plans(
        &self,
        workspace: &str,
        offset: u32,
        limit: u32,
    ) -> Result<Vec<PlanRecord>, String> {
        self.client
            .request::<Vec<PlanRecord>, _>("list_plans", (workspace, offset, limit))
            .await
            .map_err(|e| e.to_string())
    }

    /// 计划历史时间线（按会话分组）—— server 同源读，跨 GUI 一致。
    pub async fn list_plan_sessions(&self, workspace: &str) -> Result<Vec<PlanSession>, String> {
        self.client
            .request::<Vec<PlanSession>, _>("list_plan_sessions", (workspace,))
            .await
            .map_err(|e| e.to_string())
    }

    // ── Notes (user-level, not workspace-scoped). Writes inject our client_id as
    // the `origin` so the server's db_changed echo is skipped by our forwarder. ──

    pub async fn note_create(&self, input: NoteInput) -> Result<NoteCreateResult, String> {
        self.client
            .request::<NoteCreateResult, _>("note_create", (input, self.client_id.clone()))
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn note_update(&self, id: &str, input: NoteUpdate) -> Result<Note, String> {
        self.client
            .request::<Note, _>("note_update", (id.to_string(), input, self.client_id.clone()))
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn note_delete(&self, id: &str) -> Result<bool, String> {
        self.client
            .request::<bool, _>("note_delete", (id.to_string(), self.client_id.clone()))
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn note_get(&self, id: &str) -> Result<Note, String> {
        self.client
            .request::<Note, _>("note_get", (id.to_string(),))
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn note_list(
        &self,
        scope: Option<String>,
        tag: Option<String>,
        limit: Option<u32>,
    ) -> Result<Vec<NoteSummary>, String> {
        self.client
            .request::<Vec<NoteSummary>, _>("note_list", (scope, tag, limit))
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn note_search(
        &self,
        query: String,
        scope: Option<String>,
        limit: Option<u32>,
    ) -> Result<Vec<NoteSummary>, String> {
        self.client
            .request::<Vec<NoteSummary>, _>("note_search", (query, scope, limit))
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn note_associate(&self, input: NoteAssocInput) -> Result<bool, String> {
        self.client
            .request::<bool, _>("note_associate", (input, self.client_id.clone()))
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn note_disassociate(&self, source_id: &str, target_id: &str) -> Result<bool, String> {
        self.client
            .request::<bool, _>("note_disassociate", (source_id.to_string(), target_id.to_string(), self.client_id.clone()))
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn note_tags(&self, scope: Option<String>) -> Result<Vec<TagCount>, String> {
        self.client
            .request::<Vec<TagCount>, _>("note_tags", (scope,))
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn note_get_all_tag_names(&self) -> Result<Vec<String>, String> {
        self.client
            .request::<Vec<String>, _>("note_get_all_tag_names", ("x",))
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn note_apply_tag_mapping(
        &self,
        mappings: std::collections::HashMap<String, String>,
    ) -> Result<Vec<TagCount>, String> {
        self.client
            .request::<Vec<TagCount>, _>("note_apply_tag_mapping", (mappings, self.client_id.clone()))
            .await
            .map_err(|e| e.to_string())
    }

    /// Tell the server this GUI's session list changed, so other GUIs re-request
    /// theirs. Sessions aren't stored on the server — purely a relay signal.
    pub async fn notify_sessions_changed(&self) -> Result<(), String> {
        self.client
            .request::<bool, _>("sessions_changed", (self.client_id.clone(),))
            .await
            .map_err(|e| e.to_string())
            .map(|_| ())
    }

    /// Report this GUI's currently-open session + binary agent state, so the
    /// server fans a SessionStatusChanged to the other GUIs (cross-GUI status).
    pub async fn session_status_report(&self, status: SessionStatus) -> Result<(), String> {
        self.client
            .request::<bool, _>("session_status_report", (status,))
            .await
            .map_err(|e| e.to_string())
            .map(|_| ())
    }

    /// Workspace-scoped snapshot of currently-open sessions (initial live state).
    pub async fn get_session_statuses(&self, workspace: &str) -> Result<Vec<SessionStatus>, String> {
        self.client
            .request::<Vec<SessionStatus>, _>("get_session_statuses", (workspace,))
            .await
            .map_err(|e| e.to_string())
    }

    /// Tell the server this GUI saved a workspace-scoped setting, so other GUIs
    /// reload their merged settings. Purely a relay signal.
    pub async fn notify_settings_changed(&self) -> Result<(), String> {
        self.client
            .request::<bool, _>("settings_changed", (self.client_id.clone(),))
            .await
            .map_err(|e| e.to_string())
            .map(|_| ())
    }

    // ── Startup intent (--intent <id>) ──
    // Frontend can't construct a client_id, so these bridge commands send it.

    /// Atomically claim a published intent; returns the payload (pending intent
    /// record with `payload`/`claims`). Err if already claimed/expired.
    pub async fn claim_intent(&self, intent_id: &str) -> Result<serde_json::Value, String> {
        self.client
            .request::<serde_json::Value, _>("claim_intent", (intent_id.to_string(), self.client_id.clone()))
            .await
            .map_err(|e| e.to_string())
    }

    /// Ack a claimed intent (done/result). Only the claimer may ack, once.
    pub async fn ack_intent(&self, intent_id: &str, result: Option<serde_json::Value>) -> Result<(), String> {
        self.client
            .request::<bool, _>("ack_intent", (intent_id.to_string(), self.client_id.clone(), result))
            .await
            .map_err(|e| e.to_string())
            .map(|_| ())
    }

    /// Publish a startup intent (launcher side). `origin` is our client_id.
    pub async fn publish_intent(&self, intent_id: &str, payload: serde_json::Value, ttl_ms: u64) -> Result<(), String> {
        self.client
            .request::<bool, _>("publish_intent", (intent_id.to_string(), payload, self.client_id.clone(), ttl_ms))
            .await
            .map_err(|e| e.to_string())
            .map(|_| ())
    }

    /// Query an intent's final status (P1 ack path: launcher polls this).
    pub async fn query_intent_status(&self, intent_id: &str) -> Result<serde_json::Value, String> {
        self.client
            .request::<serde_json::Value, _>("query_intent_status", (intent_id.to_string(),))
            .await
            .map_err(|e| e.to_string())
    }
}

/// `server_identity` 的回复。两个字段都可能缺失（老版本字段不全会降级成 None）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct IdentityReply {
    pub sha: Option<String>,
    pub pid: Option<u32>,
}

/// 对指定 client 调 `server_identity`。
/// 成功后字段缺失记 `None`；RPC 失败 → 归类成 [`RpcErrKind`]。
async fn server_identity_kind_on(
    client: &WsClient,
) -> Result<IdentityReply, RpcErrKind> {
    let resp: serde_json::Value = client
        .request("server_identity", ((),))
        .await
        .map_err(|e| classify_rpc_error(&e))?;
    Ok(IdentityReply {
        sha: resp
            .get("exeSha256")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
        pid: resp
            .get("pid")
            .and_then(|v| v.as_u64())
            .and_then(|p| u32::try_from(p).ok()),
    })
}

/// 结束陈旧 daemon，拉一个新的，再连上。只在 `identity_verdict` == Replace 时调用。
///
/// ① `server_shutdown` 优雅退出 → 有界等端口释放（≤ ~3s）；
/// ② 退出没生效 → **有 pid 杀 pid**（只杀这一个 daemon），没有 pid
///    （老版本不认识 server_identity）才退回按镜像名。绝不按端口杀 ——
///    端口可能被第三方进程占用，按端口会误伤。
/// ③ `spawn_daemon()` → 复用 re-attach 轮询。
async fn replace_stale_server(
    stale: &ServerClient,
    workspace: &str,
    pid: Option<u32>,
) -> Option<ServerClient> {
    let addr = server_addr();
    // 只有 shutdown 被受理才值得等它优雅退出；老版本不认识这条 RPC 时直接强杀。
    let shutdown_accepted = stale.request_shutdown().await.is_ok();
    let port_released = if shutdown_accepted {
        wait_port_released(&addr, 20).await // ≤ ~3s
    } else {
        false
    };
    if !port_released {
        match pid {
            Some(p) => {
                log::info!("server shutdown timeout; killing pid {p}");
                kill_server_by_pid(p);
            }
            None => {
                log::info!("server shutdown timeout; no pid reported, killing by image name");
                kill_server_by_image_name();
            }
        }
        if !wait_port_released(&addr, 10).await {
            log::warn!("server still holding {addr} after kill");
        }
    } else {
        log::info!("server exited gracefully after server_shutdown");
    }
    if spawn_daemon() {
        for _ in 0..30 {
            if let Some(c) = ServerClient::connect(&addr).await.ok() {
                spawn_event_forwarder(c.clone(), workspace.to_string());
                return Some(c);
            }
            tokio::time::sleep(std::time::Duration::from_millis(150)).await;
        }
    }
    None
}

/// 精确结束指定 pid 的 server（它的 `server_identity` 自报的 pid）。
/// 与镜像名强杀不同，这不会波及机器上其它同名进程（多环境并存时尤其重要）。
fn kill_server_by_pid(pid: u32) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new("taskkill")
            .args(["/F", "/PID", &pid.to_string()])
            .creation_flags(0x08000000) // CREATE_NO_WINDOW
            .status();
    }
    #[cfg(not(windows))]
    {
        let _ = std::process::Command::new("kill")
            .args(["-9", &pid.to_string()])
            .status();
    }
}

/// 轮询最多 `tries` 次（每次 150ms），等到端口不再接受连接即为释放。
async fn wait_port_released(addr: &str, tries: u32) -> bool {
    for _ in 0..tries {
        if ServerClient::connect(addr).await.is_err() {
            return true;
        }
        tokio::time::sleep(std::time::Duration::from_millis(150)).await;
    }
    false
}

/// 按镜像名强杀本应用的 server。兜底 `server_shutdown` 失败/超时的情形。
fn kill_server_by_image_name() {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new("taskkill")
            .args(["/F", "/IM", "claude-gui-server.exe"])
            .creation_flags(0x08000000) // CREATE_NO_WINDOW
            .status();
    }
    #[cfg(not(windows))]
    {
        let _ = std::process::Command::new("pkill")
            .args(["-f", "claude-gui-server"])
            .status();
    }
}

/// Per-process unique suffix for the client_id.
fn rand_suffix() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0)
}

/// One client_id per process (OnceLock). Every ServerClient instance in this
/// process shares it, so `origin == self` holds regardless of which instance
/// wrote vs. forwarded — without this, concurrent first-connects spawned several
/// clients with different ids, and a stale forwarder mis-emitted our own change
/// back to the frontend (the "block disappears" revert bug).
fn process_client_id() -> &'static str {
    static ID: OnceLock<String> = OnceLock::new();
    ID.get_or_init(|| format!("gui-{}-{}", std::process::id(), rand_suffix()))
}

/// Registered once at app setup so the background forwarder can emit to the UI.
static APP_HANDLE: OnceLock<tauri::AppHandle> = OnceLock::new();

pub fn set_app_handle(app: tauri::AppHandle) {
    let _ = APP_HANDLE.set(app);
}

/// 返回全局 AppHandle（供 lib.rs 等处分发事件用；未 setup 时为 None）。
pub fn app_handle() -> Option<tauri::AppHandle> {
    APP_HANDLE.get().cloned()
}

/// 收到「切到前台」请求：把主窗拉回前台。
///
/// 由**目标实例自己**执行（而不是发起方直接操作窗口），因为只有它知道
/// 挂件模式、隐藏挂件这些内部状态 —— 走 `focus_main_window_impl` 才能
/// 把界面恢复到一致状态（而不是只把某个窗口 show 出来）。
///
/// 发起方恒为托盘（server 进程）。启动路径里的"单实例唤醒"已于 2026-10-29
/// 移除（双击图标一律新建实例），所以这里不再写 ack 文件。
fn handle_focus_request(app: &tauri::AppHandle) {
    if let Err(e) = crate::focus_main_window_impl(app.clone()) {
        log::warn!("[focus] 响应前台请求失败: {e}");
        return;
    }
    log::info!("[focus] 已响应前台请求（托盘）");
}

/// Start a background task that subscribes to the server's event stream and
/// re-emits `db_changed` from *other* clients to the frontend ("server:data-changed")
/// so it refetches. `origin == self` is skipped (we already have the latest).
pub fn spawn_event_forwarder(client: ServerClient, workspace: String) {
    let Some(app) = APP_HANDLE.get().cloned() else {
        return;
    };
    let client_id = client.client_id().to_string();
    let my_pid_str = std::process::id().to_string();
    tauri::async_runtime::spawn(async move {
        let mut sub = match client.subscribe_events(&workspace).await {
            Ok(s) => s,
            Err(_) => return,
        };
        while let Some(evt) = sub.next().await {
            match evt {
                Ok(ServerEvent::DbChanged { change }) => {
                    if change.origin == client_id {
                        continue;
                    }
                    let _ = app.emit("server:data-changed", &change);
                }
                // Cross-GUI session-open/agent-status upsert. Skip our own
                // (we already know our active session locally) so the marker
                // shows only sessions open in OTHER instances.
                Ok(ServerEvent::SessionStatusChanged { status }) => {
                    if status.client_id == client_id {
                        continue;
                    }
                    let _ = app.emit("server:session-status", &status);
                }
                // Another GUI closed → its session-status entries are dropped.
                Ok(ServerEvent::Presence { event: PresenceEvent::Leave { client_id: leaving } }) => {
                    let _ = app.emit("server:client-left", &leaving);
                }
                // 「切到前台」请求（托盘菜单）。启动路径里的单实例唤醒已于
                // 2026-10-29 移除 —— 现在只有托盘会发这条消息。
                Ok(ServerEvent::GuiMessage { message }) => {
                    if message.target != my_pid_str {
                        continue;
                    }
                    // 托盘发的 `focus:<pid>`（pid 恒为 0，历史格式保留）
                    if message.body.starts_with("focus:") {
                        handle_focus_request(&app);
                    }
                }
                _ => {}
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use jsonrpsee::server::{RpcModule, ServerBuilder};
    use super::*;

    /// Minimal in-process server: just `ping`. Confirms the client's connect +
    /// request plumbing against a real jsonrpsee server.
    async fn spawn_ping_server() -> (jsonrpsee::server::ServerHandle, std::net::SocketAddr) {
        let server = ServerBuilder::default().ws_only().build("127.0.0.1:0").await.unwrap();
        let mut module = RpcModule::new(());
        module.register_method("ping", |_p, _c, _e| "pong").unwrap();
        let addr = server.local_addr().unwrap();
        let handle = server.start(module);
        (handle, addr)
    }

    #[tokio::test]
    async fn connect_and_ping() {
        let (handle, addr) = spawn_ping_server().await;
        let client = ServerClient::connect(&addr.to_string()).await.unwrap();
        assert_eq!(client.ping().await.unwrap(), "pong");
        handle.stop().unwrap();
    }

    // ── 端口覆盖：默认端口、合法覆盖、非法值回落 ──

    #[test]
    fn port_override_defaults_and_parses() {
        // 缺省 / 空 / 非法 / 0 / 等于默认端口 → 默认端口
        for raw in [None, Some(""), Some("  "), Some("abc"), Some("70000"), Some("0"), Some("8766")] {
            assert_eq!(port_from_override(raw), DEFAULT_PORT, "raw={raw:?}");
        }
        // 合法覆盖 → 该端口；两侧空白允许
        assert_eq!(port_from_override(Some("8799")), 8799);
        assert_eq!(port_from_override(Some(" 8799 ")), 8799);
        // 地址由端口派生，两者不会漂移
        assert_eq!(format!("127.0.0.1:{}", DEFAULT_PORT), DEFAULT_ADDR);
    }

    // ── identity_verdict: 对账判定（纯函数，无 IO） ──

    const SHA_A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const SHA_B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

    #[test]
    fn verdict_skips_when_local_sha_unavailable() {
        // exe 不存在 / 读不了 → 无法对账，按现状 attach（不杀任何进程）。
        assert_eq!(identity_verdict(None, Ok(Some(SHA_A.to_string()))), Verdict::SkipCheck);
        assert_eq!(identity_verdict(None, remote_err(RpcErrKind::MethodNotFound)), Verdict::SkipCheck);
        assert_eq!(identity_verdict(None, remote_err(RpcErrKind::Other)), Verdict::SkipCheck);
    }

    #[test]
    fn verdict_attaches_when_shas_match() {
        assert_eq!(identity_verdict(Some(SHA_A), Ok(Some(SHA_A.to_string()))), Verdict::Attach);
    }

    #[test]
    fn verdict_replaces_when_shas_differ() {
        assert_eq!(identity_verdict(Some(SHA_A), Ok(Some(SHA_B.to_string()))), Verdict::Replace);
    }

    #[test]
    fn verdict_replaces_when_remote_lacks_identity_rpc() {
        // 老版本 server 不认识 server_identity → 正是升级迁移路径。
        assert_eq!(
            identity_verdict(Some(SHA_A), remote_err(RpcErrKind::MethodNotFound)),
            Verdict::Replace
        );
    }

    #[test]
    fn verdict_replaces_on_any_other_remote_error() {
        // 超时 / 传输错误等 → 保守替换（杀一个可再生 daemon 的成本远低于续跑旧代码）。
        assert_eq!(
            identity_verdict(Some(SHA_A), remote_err(RpcErrKind::Other)),
            Verdict::Replace
        );
    }

    #[test]
    fn verdict_replaces_when_remote_success_but_empty() {
        // 远端 RPC 成功但 exeSha256 为空串：server 读不到自己的 exe 时回退成空串
        // （见 server/src/main.rs `exe_sha256` 的 Err 分支）。选定的语义是「当作不同」：
        // 一个说不清自己是谁的 daemon 等于无法证明它跑的是磁盘上的代码，替换可自愈。
        assert_eq!(identity_verdict(Some(SHA_A), Ok(Some(String::new()))), Verdict::Replace);
        // 远端成功但整个字段缺失（None）同理。
        assert_eq!(identity_verdict(Some(SHA_A), Ok(None)), Verdict::Replace);
    }

    fn remote_err(kind: RpcErrKind) -> Result<Option<String>, RpcErrKind> {
        Err(kind)
    }

    /// 走真实 jsonrpsee：对一个**只注册了 ping** 的 server 调 `server_identity`，
    /// 确认我们把它归类为 MethodNotFound（而不是 Other）。
    #[tokio::test]
    async fn missing_method_maps_to_method_not_found() {
        let (handle, addr) = spawn_ping_server().await;
        let client = ServerClient::connect(&addr.to_string()).await.unwrap();
        let kind = server_identity_kind_on(&client.client).await.unwrap_err();
        assert_eq!(kind, RpcErrKind::MethodNotFound);
        handle.stop().unwrap();
    }
}
