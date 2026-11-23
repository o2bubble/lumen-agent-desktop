// ── 本机正在运行的会话（含**后台唤醒**的无界面会话）──
//
// 数据源是 `~/.claude/sessions/<pid>.json`：CLI 每回合把 busy/idle/waiting
// 写进去（REPL.tsx 与 ideMode 的 reportSessionActivity）。任何形态的会话都有
// 这条记录 —— 终端 TUI、GUI、后台唤醒的，一视同仁。
//
// ## 为什么不复用 sessionStatusStore
//
// 那个只覆盖**其他 GUI 实例**主动上报的状态（见 services/sessionStatusSync.ts）。
// 后台唤醒的会话是个无界面进程，没有 GUI 去上报它 —— 在那份数据里它永远
// "不存在"，用户看不出它在跑。
//
// ## 为什么轮询而不是事件
//
// 与仓库既有的会话列表/文件签名同一风格（lib.rs:1301 有明确说明：不引入
// notify 原生依赖）。一个工作区的会话通常个位数，2 秒一次 stat 的成本可忽略。

import { useEffect, useState } from "react";

export type RunningState = "running" | "waiting" | "idle";

export interface RunningSession {
  sessionId: string;
  pid: number;
  state: RunningState;
  waitingFor?: string;
  cwd: string;
  /** 只读镜像要连的 WS 端口；老版本 / 非 IDE 模式为空。 */
  port?: number;
}

const POLL_MS = 2000;

let cache: RunningSession[] = [];
let listeners: Array<() => void> = [];
let timer: ReturnType<typeof setInterval> | null = null;
let inflight = false;

function notify() {
  for (const fn of listeners) fn();
}

function sameAs(a: RunningSession[], b: RunningSession[]): boolean {
  if (a.length !== b.length) return false;
  const key = (x: RunningSession) => `${x.sessionId}|${x.pid}|${x.state}|${x.waitingFor ?? ""}`;
  const sa = a.map(key).sort().join(",");
  const sb = b.map(key).sort().join(",");
  return sa === sb;
}

async function poll() {
  if (inflight) return;
  inflight = true;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    const list = await invoke<RunningSession[]>("list_running_sessions").catch(() => null);
    if (!Array.isArray(list)) return;
    // 只在真变化时才广播 —— 每 2 秒重渲染整个会话列表是没必要的
    if (!sameAs(cache, list)) {
      cache = list;
      notify();
    }
  } catch {
    /* 拿不到就当没有，下次再试 */
  } finally {
    inflight = false;
  }
}

function ensurePolling() {
  if (timer) return;
  void poll();
  timer = setInterval(() => void poll(), POLL_MS);
}

/** 订阅正在运行的会话；组件卸载后自动退订（最后一个退订时停轮询）。 */
export function useRunningSessions(): RunningSession[] {
  const [, force] = useState(0);
  useEffect(() => {
    const fn = () => force((n) => n + 1);
    listeners.push(fn);
    ensurePolling();
    return () => {
      listeners = listeners.filter((l) => l !== fn);
      if (listeners.length === 0 && timer) {
        clearInterval(timer);
        timer = null;
      }
    };
  }, []);
  return cache;
}

/** 同步读当前快照（供事件回调里用，避免闭包拿到旧值）。 */
export function getRunningSnapshot(): RunningSession[] {
  return cache;
}

/**
 * 一个会话"现在处于什么打开状态"—— 会话列表的标记与右键菜单都由它决定。
 *
 * 抽成纯函数而不是散在组件里，是因为它错一次就同时错两处（标记 + 菜单），
 * 而且**测试必须测到真正跑的那份代码**，不能手抄一份镜像逻辑。
 *
 * ⚠️ `isCurrentHere` 必须参与 `background` 的判定：
 * 本实例自己的状态被 `sessionStatusStore` 过滤掉了（self 不回灌），
 * 所以**当前会话的 `elsewhereCount` 恒为 0**。只看 elsewhere 的话，
 * 一个正摆在眼前的会话会被判成"在后台"，菜单里冒出「转为前台」
 * （2026-11-23 用户实测报出）。
 */
export type SessionOpenState = {
  /** 本窗口当前显示的会话 */
  isCurrentHere: boolean;
  /** 有多少个**其他** GUI 实例开着它 */
  elsewhereCount: number;
  /** 本机有没有进程在跑它 */
  running: RunningSession | null;
};

export type SessionOpenFlags = {
  /** 任何形式已打开（含本窗口）—— 决定「新窗口打开」「后台唤醒」是否显示 */
  isOpenAnywhere: boolean;
  /** 真·后台：有进程，但**没有任何 GUI 打开着**它 */
  background: RunningSession | null;
};

export function resolveSessionOpenState(s: SessionOpenState): SessionOpenFlags {
  const isOpenAnywhere = s.isCurrentHere || s.elsewhereCount > 0 || !!s.running;
  const background =
    s.running && s.elsewhereCount === 0 && !s.isCurrentHere ? s.running : null;
  return { isOpenAnywhere, background };
}

/** 某个会话现在的运行状态；没在跑返回 null。 */
export function findRunning(
  list: RunningSession[],
  sessionId: string,
): RunningSession | null {
  return list.find((r) => r.sessionId === sessionId) ?? null;
}

/** 测试用：重置模块状态。 */
export function _resetRunningSessionsForTest() {
  cache = [];
  listeners = [];
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  inflight = false;
}

/** 测试用：直接注入一份快照。 */
export function _setRunningSessionsForTest(list: RunningSession[]) {
  cache = list;
  notify();
}
