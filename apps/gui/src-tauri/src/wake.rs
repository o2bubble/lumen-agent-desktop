//! 在后台唤醒一个已退出的会话。
//!
//! ## 为什么是「后台」而不是开窗口
//!
//! 用户要的是「让那个会话继续干活」，不是「弹一个窗口给我看」—— 想看的话
//! 自己用 GUI 打开那个会话就行。所以这里 spawn 的是**无窗口**的
//! `claude.exe --ide-mode`，前端只在会话列表里标一个「后台运行中」。
//!
//! ## 为什么不做常驻监视器
//!
//! 唤醒的价值依赖界面存在：被唤醒的会话一碰需要审批的操作（写工作区外的
//! 文件、跑非常规命令）就得有人点「允许」。GUI 全关时唤醒了也没人能批，
//! 只会白烧 token。所以这个能力跟着 GUI 生命周期走，不单独起常驻进程。
//!
//! ## 多开时怎么去重
//!
//! 不自己造机制 —— CLI 侧已有会话级互斥（`utils/sessionLock.ts`，按
//! sessionId 分锁）。三个 GUI 同时点唤醒时都会 spawn，但只有第一个能抢到锁，
//! 另外两个会被拒并立即退出（几十毫秒的浪费）。
//! 这里在 spawn **之前**先查一次锁，只是为了让用户少一次「点了没反应」。

use serde::{Deserialize, Serialize};
use std::path::PathBuf;

use crate::{process_alive, user_home};

/// `~/.claude/locks/session-<safe>.lock` 的内容（与 TS 侧 sessionLock.ts 对齐）。
#[derive(Debug, Serialize, Deserialize)]
struct SessionLock {
    #[serde(rename = "sessionId")]
    session_id: String,
    pid: u32,
    cwd: String,
    #[serde(rename = "startedAt")]
    started_at: u64,
}

/// `~/.claude/sessions/<pid>.json` 的内容（只取需要的字段）。
#[derive(Debug, Deserialize)]
struct SessionRecord {
    pid: u32,
    #[serde(rename = "sessionId")]
    session_id: Option<String>,
    #[serde(rename = "heartbeat")]
    heartbeat: Option<bool>,
    /// busy / idle / waiting —— 由 CLI 侧随回合状态写入。
    #[serde(default)]
    status: Option<String>,
    /// 等审批时的自由文本（如 `approve Bash`）。
    #[serde(rename = "waitingFor", default)]
    waiting_for: Option<String>,
    #[serde(default)]
    cwd: Option<String>,
    /// IDE 模式 WS 端口 —— 前端据此连上去做只读镜像。
    #[serde(rename = "idePort", default)]
    ide_port: Option<u16>,
}

/// 一条「本机正在跑的会话」（给会话列表做状态标记用）。
#[derive(Debug, Serialize)]
pub struct RunningSession {
    #[serde(rename = "sessionId")]
    pub session_id: String,
    pub pid: u32,
    /// `running` / `waiting` / `idle`
    pub state: String,
    #[serde(rename = "waitingFor")]
    pub waiting_for: Option<String>,
    pub cwd: String,
    /// 只读镜像要连的端口；没有（老版本 / 非 IDE 模式）则为空。
    pub port: Option<u16>,
}

/// 心跳多久没刷新就算已死。CLI 侧 60s 一次，取 3 倍余量。
const STALE_MS: u64 = 3 * 60_000;

/// 列出**本机所有正在跑的会话**及其状态。
///
/// 数据源是 `~/.claude/sessions/<pid>.json` —— CLI 每回合都会把
/// busy/idle/waiting 写进去（见 REPL.tsx 与 ideMode 的 reportSessionActivity）。
///
/// ## 为什么不复用 `get_session_statuses`
///
/// 那条链路只覆盖**其他 GUI 实例**上报的状态（`sessionStatusSync.ts`）。
/// 被「在后台唤醒」的会话是个**无界面**进程，没有 GUI 去上报它 ——
/// 所以后台会话在那份数据里永远是"不存在"，用户看不出它在跑。
///
/// 而 PID 文件是 CLI 自己写的，任何形态的会话都有（TUI / GUI / 后台唤醒）。
#[tauri::command]
pub fn list_running_sessions() -> Vec<RunningSession> {
    scan_sessions(&sessions_dir(), &locks_dir())
}

/// 扫描会话目录的核心逻辑。
///
/// 目录显式传参（而不是内部读 `user_home()`）—— 这样测试能用临时目录
/// 验"孤儿到底会不会被回收"，而不必改进程级环境变量。
///
/// 顺序很关键，见下面两段注释。
fn scan_sessions(dir: &std::path::Path, locks: &std::path::Path) -> Vec<RunningSession> {
    let Ok(dir) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let now = std::time::SystemTime::now();
    let mut out = Vec::new();

    for entry in dir.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let Some(stem) = name.strip_suffix(".json") else { continue };
        let Ok(_pid) = stem.parse::<u32>() else { continue };

        let Ok(raw) = std::fs::read_to_string(entry.path()) else { continue };
        let Ok(rec) = serde_json::from_str::<SessionRecord>(&raw) else { continue };
        // 只认会心跳的新版本记录：老记录没有状态字段，标了也是错的
        if rec.heartbeat != Some(true) {
            continue;
        }
        let Some(sid) = rec.session_id else { continue };

        // 死进程的孤儿记录：回收掉，**不管它多老**。
        //
        // ⚠️ 这一段必须在下面的"心跳陈旧"过滤**之前**。之前把它放在后面，
        // 结果升级留下的孤儿（都是很久以前死的）先被 STALE 过滤 continue 掉，
        // 永远走不到回收 —— 用真实残留实测才发现的（合成测试全绿也没用）。
        //
        // 回收是有必要的：孤儿锁会让「唤醒」误以为有人持有而拒绝。
        if !process_alive(rec.pid) {
            log::info!("[reap] 回收已死会话的残留: session={} pid={}", sid, rec.pid);
            reap_dead_session(&lock_path_in(locks, &sid), &entry.path(), rec.pid);
            continue;
        }

        // 进程活着但心跳陈旧 → 不显示（PID 可能被回收给了别的进程，
        // 光看存活会误判）。**不删** —— 进程确实还在，记录是它的。
        let Ok(meta) = entry.metadata() else { continue };
        let Ok(mtime) = meta.modified() else { continue };
        let age_ms = now
            .duration_since(mtime)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        if age_ms > STALE_MS {
            continue;
        }

        // `waiting` 单独一档：它比 busy 更值得用户注意（有人在等他点「允许」）
        let state = match rec.status.as_deref() {
            Some("waiting") => "waiting",
            Some("busy") => "running",
            _ => "idle",
        };

        out.push(RunningSession {
            session_id: sid,
            pid: rec.pid,
            state: state.to_string(),
            waiting_for: rec.waiting_for,
            cwd: rec.cwd.unwrap_or_default(),
            port: rec.ide_port,
        });
    }

    out.sort_by_key(|r| r.pid);
    out
}

#[derive(Debug, Serialize)]
pub struct WakeResult {
    /// 被唤醒会话的新 PID（spawn 成功才有值）。
    pub pid: Option<u32>,
    /// 审批会转发给这个会话（`session-<pid>`），没人可用时为空。
    pub originator: Option<String>,
}

/// 与 TS 侧同一套净化规则 —— 两边算出不同的锁路径就互相看不见对方的锁了。
fn sanitize_session_id(id: &str) -> String {
    id.chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' })
        .collect()
}

fn locks_dir() -> PathBuf {
    user_home().join(".claude").join("locks")
}

fn sessions_dir() -> PathBuf {
    user_home().join(".claude").join("sessions")
}

fn lock_path(session_id: &str) -> PathBuf {
    lock_path_in(&locks_dir(), session_id)
}

fn lock_path_in(dir: &std::path::Path, session_id: &str) -> PathBuf {
    dir.join(format!("session-{}.lock", sanitize_session_id(session_id)))
}

/// 这个会话现在有没有**活进程**在用它。
///
/// 有 → 不该再 spawn（两个进程写同一份 transcript 会把它写坏）。
/// 顺手回收死进程留下的锁（否则崩一次就再也唤醒不了）。
fn live_holder(session_id: &str) -> Option<SessionLock> {
    let path = lock_path(session_id);
    let raw = std::fs::read_to_string(&path).ok()?;
    let lock: SessionLock = serde_json::from_str(&raw).ok()?;
    // 净化和路径拼接可能撞车（`a/b` 与 `a_b` 落同一个文件名）。
    // 锁里的 sessionId 才是真相 —— 对不上说明这个锁不属于我们要的会话。
    if lock.session_id != session_id {
        return None;
    }
    if process_alive(lock.pid) {
        return Some(lock);
    }
    let _ = std::fs::remove_file(&path);
    None
}

/// 挑一个「有人在看」的会话当审批接收方。
///
/// 选最近活跃（记录文件 mtime 最新）的那个 —— 那通常是用户此刻正开着的窗口。
/// 被唤醒的会话需要审批时，请求会投到它的信箱里弹窗。
fn pick_originator() -> Option<String> {
    let dir = sessions_dir();
    let mut best: Option<(std::time::SystemTime, u32)> = None;
    for entry in std::fs::read_dir(&dir).ok()?.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let Some(stem) = name.strip_suffix(".json") else { continue };
        let Ok(_pid) = stem.parse::<u32>() else { continue };
        let Ok(meta) = entry.metadata() else { continue };
        let Ok(mtime) = meta.modified() else { continue };
        // 只认支持心跳的记录（旧记录 mtime 不可靠，可能几天没更新还活着）
        let Ok(raw) = std::fs::read_to_string(entry.path()) else { continue };
        let Ok(rec) = serde_json::from_str::<SessionRecord>(&raw) else { continue };
        if rec.heartbeat != Some(true) {
            continue;
        }
        if !process_alive(rec.pid) {
            continue;
        }
        if best.as_ref().map_or(true, |(t, _)| mtime > *t) {
            best = Some((mtime, rec.pid));
        }
    }
    best.map(|(_, pid)| format!("session-{}", pid))
}

/// 在后台启动一个无窗口会话接着干。
///
/// `session_id` 是被唤醒的会话；`work_dir` 决定 transcript 在哪个 workspace
/// 目录下（会话列表本来就是按工作区扫的，所以就是当前工作区）。
#[tauri::command]
pub fn wake_session(
    app: tauri::AppHandle,
    session_id: String,
    work_dir: String,
) -> Result<WakeResult, String> {
    if session_id.trim().is_empty() {
        return Err("session_id 不能为空".into());
    }
    if let Some(holder) = live_holder(&session_id) {
        return Err(format!(
            "这个会话已经在运行中（PID {}，目录 {}）。同一份对话同时开两个进程会把记录写坏。",
            holder.pid,
            if holder.cwd.is_empty() { "(未知)" } else { &holder.cwd }
        ));
    }

    let originator = pick_originator();

    let mut cmd = crate::build_ide_backend_command(&work_dir)?;
    // claude-ide.cmd / claude-ide 的末尾是 `%*`（`"$@"`），参数会透传。
    cmd.arg("--resume").arg(&session_id);
    if let Some(org) = &originator {
        cmd.env("CLAUDE_CODE_SESSION_ORIGINATOR", org);
    }

    let child = cmd
        .spawn()
        .map_err(|e| format!("启动后台会话失败: {e}"))?;
    let pid = child.id();
    log::info!(
        "wake_session: session={} pid={} originator={:?}",
        session_id,
        pid,
        originator
    );

    // 不 join —— 它是个长驻进程，任务完成/空闲后自己退出。
    // 句柄要 drop，否则 Windows 上会累积。
    drop(child);
    // 会话列表由前端在拿到返回值后自己发 list_sessions 刷新（见 stores/wakeSession.ts）
    let _ = &app;

    Ok(WakeResult { pid: Some(pid), originator })
}

/// 把**后台运行**的会话转为前台：开一个新的 GUI 窗口，attach 到那个会话
/// 已经在跑的后端进程上。
///
/// ## 为什么是 attach 而不是重新打开
///
/// 那个会话的 `ide-mode` 进程**正在跑**，持有会话锁。再 spawn 一个同
/// sessionId 的进程会被会话锁拒绝（同一个 transcript 不能被两个进程写）。
/// 所以新窗口必须连到**现有的**后端 —— 见 lib.rs 的 `--attach-port`。
///
/// ## 关掉新窗口会发生什么
///
/// 什么都不发生。新窗口的 `BackendState.process` 是 None（它不拥有那个
/// 进程），`backend::kill` 对 None 是 no-op。那个会话继续在后台跑。
/// 想停它得真的杀掉进程。
#[tauri::command]
pub fn promote_session_to_foreground(
    session_id: String,
    work_dir: String,
) -> Result<u32, String> {
    if session_id.trim().is_empty() {
        return Err("session_id 不能为空".into());
    }
    if work_dir.trim().is_empty() {
        return Err("work_dir 不能为空".into());
    }
    // 端口从会话记录里读 —— 前端传来的可能过期（会话重启过）
    let port = running_port_of(&session_id).ok_or_else(|| {
        "这个会话没有在后台运行（或它的版本还不支持转为前台）。".to_string()
    })?;

    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let mut cmd = std::process::Command::new(&exe);
    cmd.arg("--workspace")
        .arg(&work_dir)
        .arg("--session")
        .arg(&session_id)
        .arg("--attach-port")
        .arg(port.to_string());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW：这是给用户的窗口，但别额外弹一个控制台
        cmd.creation_flags(0x08000000);
    }
    let child = cmd.spawn().map_err(|e| format!("启动窗口失败: {e}"))?;
    let pid = child.id();
    log::info!(
        "promote_session_to_foreground: session={} port={} → gui pid={}",
        session_id, port, pid
    );
    Ok(pid)
}

/// 回收一个已死会话留下的记录与锁。
///
/// 调用前**必须已确认进程不在** —— 这里不再检查，它只负责删。
///
/// 路径由调用方给（而不是内部拼 `user_home()`）：既是纯粹的文件操作，
/// 也让测试能用临时目录跑，不用动进程级环境变量。
///
/// 锁只在内容里的 pid 对得上时才删：万一这个会话刚被新进程接管
/// （旧记录还没被覆盖），那把锁属于新的持有者，不能动。
fn reap_dead_session(
    lock_path: &std::path::Path,
    record_path: &std::path::Path,
    dead_pid: u32,
) {
    if let Ok(raw) = std::fs::read_to_string(lock_path) {
        if let Ok(l) = serde_json::from_str::<SessionLock>(&raw) {
            if l.pid == dead_pid {
                let _ = std::fs::remove_file(lock_path);
            }
        }
    }
    let _ = std::fs::remove_file(record_path);
}

/// 杀进程前的最后一道核对：**记录里的 PID 必须等于调用方要杀的 PID**。
///
/// 前端那个数字来自 2 秒轮询，会过期；而 PID 会被系统复用 —— 照着一个
/// 过期的数字杀，可能杀掉一个完全无关的进程。宁可报错让用户重试。
fn verify_pid_matches(record_pid: u32, requested_pid: u32) -> Result<(), String> {
    if record_pid == requested_pid {
        Ok(())
    } else {
        Err(format!(
            "会话状态已变化（记录里是 PID {record_pid}，请求是 {requested_pid}），请重试"
        ))
    }
}

/// 按 sessionId 找它的运行记录（进程 PID + 记录文件路径）。没在跑返回 None。
fn record_for_session(session_id: &str) -> Option<(u32, std::path::PathBuf)> {
    let dir = sessions_dir();
    for entry in std::fs::read_dir(&dir).ok()?.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if !name.ends_with(".json") {
            continue;
        }
        let Ok(raw) = std::fs::read_to_string(entry.path()) else { continue };
        let Ok(rec) = serde_json::from_str::<SessionRecord>(&raw) else { continue };
        if rec.session_id.as_deref() != Some(session_id) {
            continue;
        }
        if rec.heartbeat != Some(true) || !process_alive(rec.pid) {
            continue;
        }
        return Some((rec.pid, entry.path()));
    }
    None
}

/// 关闭一个**后台**会话：杀掉它的进程树，清掉它留下的记录与锁。
///
/// 只用于「真·后台」（没有任何 GUI 打开着它）。被窗口打开着的会话不该走这里 ——
/// 那个进程是窗口的后端，应该关窗口，让窗口走自己的 kill 流程，
/// 否则窗口会连着一个已经死掉的后端。
///
/// ## 为什么必须核对 PID
///
/// 前端那个 pid 来自 2 秒一次的轮询，可能已经过期（会话刚重启过）。
/// 更糟的是 **PID 会被系统复用** —— 直接照着前端给的数字杀，可能杀掉
/// 一个完全无关的进程。所以先按 sessionId 读记录，两边对上了才动手。
#[tauri::command]
pub fn terminate_background_session(session_id: String, pid: u32) -> Result<(), String> {
    if session_id.trim().is_empty() {
        return Err("session_id 不能为空".into());
    }
    let (record_pid, record_path) = record_for_session(&session_id)
        .ok_or_else(|| "这个会话当前没有在运行".to_string())?;
    verify_pid_matches(record_pid, pid)?;

    log::info!(
        "terminate_background_session: session={} pid={}",
        session_id,
        pid
    );
    crate::kill_process_tree(pid);

    // 等它真的退出再清文件：先删记录会让列表立刻显示"已关闭"，
    // 而进程可能还在写 transcript。
    let mut dead = false;
    for _ in 0..30 {
        if !process_alive(pid) {
            dead = true;
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    if !dead {
        // 记录**保留** —— 让列表继续显示它还活着，而不是假装关掉了
        return Err("进程没有在预期时间内退出".to_string());
    }

    // 正常退出时 CLI 自己会清这两样；被强杀就不会，所以这里补上。
    let _ = std::fs::remove_file(&record_path);
    let lock = lock_path(&session_id);
    if let Ok(raw) = std::fs::read_to_string(&lock) {
        if let Ok(l) = serde_json::from_str::<SessionLock>(&raw) {
            // 只删属于这个进程的锁 —— 万一会话刚被别的进程接管，不能误删
            if l.pid == pid {
                let _ = std::fs::remove_file(&lock);
            }
        }
    }
    Ok(())
}

/// 监听某个端口的那个会话进程的 PID。
///
/// attach 模式用它把后端**接管**过来：拿到 PID 后写进 `BackendState.backend_pid`，
/// 退出时 `backend::kill` 就会连树一起杀 —— 与普通 GUI 会话平权。
///
/// 不查"谁在监听这个端口"的系统 API：会话记录里已经写了 `idePort`，
/// 按端口反查同一条记录里的 `pid` 最直接 —— 记录由 CLI 自己写，
/// 端口与 PID 天然成对，也不会被端口复用误导。
pub fn pid_listening_on(port: u16) -> Option<u32> {
    let dir = sessions_dir();
    for entry in std::fs::read_dir(&dir).ok()?.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if !name.ends_with(".json") {
            continue;
        }
        let Ok(raw) = std::fs::read_to_string(entry.path()) else { continue };
        let Ok(rec) = serde_json::from_str::<SessionRecord>(&raw) else { continue };
        if rec.ide_port != Some(port) {
            continue;
        }
        if !process_alive(rec.pid) {
            continue;
        }
        return Some(rec.pid);
    }
    None
}

/// 某个会话当前跑着的后端端口。没在跑返回 None。
fn running_port_of(session_id: &str) -> Option<u16> {
    let dir = sessions_dir();
    for entry in std::fs::read_dir(&dir).ok()?.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if !name.ends_with(".json") {
            continue;
        }
        let Ok(raw) = std::fs::read_to_string(entry.path()) else { continue };
        let Ok(rec) = serde_json::from_str::<SessionRecord>(&raw) else { continue };
        if rec.session_id.as_deref() != Some(session_id) {
            continue;
        }
        if rec.heartbeat != Some(true) || !process_alive(rec.pid) {
            continue;
        }
        if let Some(p) = rec.ide_port {
            return Some(p);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_matches_ts_side() {
        // TS: sessionId.replace(/[^A-Za-z0-9_-]/g, '_') —— 注意 `.` 也算非法字符。
        assert_eq!(sanitize_session_id("d781c82e-d3fd"), "d781c82e-d3fd");
        assert_eq!(sanitize_session_id("../../evil"), "______evil");
        assert_eq!(sanitize_session_id("a b/c"), "a_b_c");
        // 撞车场景：这两个不同 id 净化后同名，所以读锁时必须校验 sessionId 字段
        assert_eq!(
            sanitize_session_id("a/b"),
            sanitize_session_id("a_b")
        );
    }

    /// **回归：死进程的孤儿无论多老都要回收。**
    ///
    /// 第一版把回收放在"心跳陈旧就跳过"之后 —— 而升级留下的孤儿
    /// 恰恰都是几十分钟前死的，于是被那条 continue 挡在门外，永远回收不了。
    /// 用真实残留实测才发现（当时合成的测试全绿）。
    ///
    /// 这条测试真的建目录、真的把 mtime 改旧、真的跑扫描函数。
    #[test]
    fn old_dead_orphan_is_reaped() {
        use std::io::Write;
        let root = std::env::temp_dir().join(format!("scan-{}", std::process::id()));
        let sessions = root.join("sessions");
        let locks = root.join("locks");
        std::fs::create_dir_all(&sessions).unwrap();
        std::fs::create_dir_all(&locks).unwrap();

        // 一个**已死**的 PID（用 4_000_000 这种基本不会存在的）
        let dead_pid: u32 = 4_000_000;
        let rec = sessions.join(format!("{dead_pid}.json"));
        let body = format!(
            r#"{{"pid":{dead_pid},"sessionId":"OLD","cwd":"/w","heartbeat":true,"status":"idle"}}"#
        );
        std::fs::File::create(&rec).unwrap().write_all(body.as_bytes()).unwrap();
        let lk = locks.join("session-OLD.lock");
        let lock_body = format!(
            r#"{{"sessionId":"OLD","pid":{dead_pid},"cwd":"/w","startedAt":0}}"#
        );
        std::fs::File::create(&lk).unwrap().write_all(lock_body.as_bytes()).unwrap();

        // 把记录改成 10 分钟前 —— 模拟"升级时被杀、之后一直没人碰"
        let old = std::time::SystemTime::now() - std::time::Duration::from_secs(600);
        let f = std::fs::OpenOptions::new().write(true).open(&rec).unwrap();
        f.set_modified(old).unwrap();
        drop(f);

        let list = scan_sessions(&sessions, &locks);

        assert!(list.is_empty(), "死进程不该出现在列表里");
        assert!(!rec.exists(), "**老**孤儿记录也必须被回收（回归点）");
        assert!(!lk.exists(), "老孤儿对应的锁也必须被回收");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// 活着但心跳很旧的记录：不显示，但**绝不能删**（进程还在，那是它的记录）。
    #[test]
    fn alive_but_stale_record_is_kept() {
        use std::io::Write;
        let root = std::env::temp_dir().join(format!("scan2-{}", std::process::id()));
        let sessions = root.join("sessions");
        let locks = root.join("locks");
        std::fs::create_dir_all(&sessions).unwrap();
        std::fs::create_dir_all(&locks).unwrap();

        // 用当前测试进程自己的 PID —— 保证是活的
        let live = std::process::id();
        let rec = sessions.join(format!("{live}.json"));
        let body = format!(
            r#"{{"pid":{live},"sessionId":"LIVE","cwd":"/w","heartbeat":true,"status":"idle"}}"#
        );
        std::fs::File::create(&rec).unwrap().write_all(body.as_bytes()).unwrap();
        let old = std::time::SystemTime::now() - std::time::Duration::from_secs(600);
        let f = std::fs::OpenOptions::new().write(true).open(&rec).unwrap();
        f.set_modified(old).unwrap();
        drop(f);

        let list = scan_sessions(&sessions, &locks);

        assert!(list.is_empty(), "心跳陈旧的不显示");
        assert!(rec.exists(), "进程还活着 → 记录不能删");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn reap_removes_record_and_matching_lock() {
        use std::io::Write;
        let dir = std::env::temp_dir().join(format!("reap-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let rec = dir.join("1234.json");
        let lk = dir.join("session-S.lock");

        std::fs::File::create(&rec).unwrap().write_all(b"{}").unwrap();
        std::fs::File::create(&lk)
            .unwrap()
            .write_all(br#"{"sessionId":"S","pid":1234,"cwd":"/w","startedAt":0}"#)
            .unwrap();

        reap_dead_session(&lk, &rec, 1234);

        assert!(!rec.exists(), "记录应被回收");
        assert!(!lk.exists(), "pid 对得上的锁应被回收");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn reap_keeps_lock_held_by_another_pid() {
        // 会话刚被新进程接管（记录还没被覆盖）→ 那把锁不属于死者，不能删。
        // 删了会让两个进程同时写同一份 transcript。
        use std::io::Write;
        let dir = std::env::temp_dir().join(format!("reap2-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let rec = dir.join("999.json");
        let lk = dir.join("session-S.lock");

        std::fs::File::create(&rec).unwrap().write_all(b"{}").unwrap();
        std::fs::File::create(&lk)
            .unwrap()
            .write_all(br#"{"sessionId":"S","pid":5555,"cwd":"/w","startedAt":0}"#)
            .unwrap();

        reap_dead_session(&lk, &rec, 999);

        assert!(!rec.exists(), "死者的记录仍该删");
        assert!(lk.exists(), "锁属于 5555（活的），不能删");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn pid_mismatch_is_refused() {
        // 记录里是 100，前端要杀 200 → 必须拒绝。
        // 防的是：前端 2s 轮询拿到过期 PID + 系统把该 PID 复用给了别的进程，
        // 照着数字杀就会杀掉无关进程。
        assert!(verify_pid_matches(100, 100).is_ok());
        let e = verify_pid_matches(100, 200).unwrap_err();
        assert!(e.contains("请重试"), "错误信息要告诉用户可重试: {e}");
    }

    #[test]
    fn lock_path_is_inside_locks_dir() {
        let p = lock_path("../../x");
        let s = p.to_string_lossy().replace('\\', "/");
        assert!(!s.contains("/../"), "不能让 sessionId 穿越出锁目录: {s}");
        assert!(s.contains("/locks/session-"));
    }
}
