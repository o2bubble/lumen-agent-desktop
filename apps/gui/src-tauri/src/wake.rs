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
    locks_dir().join(format!("session-{}.lock", sanitize_session_id(session_id)))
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

    #[test]
    fn lock_path_is_inside_locks_dir() {
        let p = lock_path("../../x");
        let s = p.to_string_lossy().replace('\\', "/");
        assert!(!s.contains("/../"), "不能让 sessionId 穿越出锁目录: {s}");
        assert!(s.contains("/locks/session-"));
    }
}
