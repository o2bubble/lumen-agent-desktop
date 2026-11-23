import { describe, expect, it } from "vitest";
import { findRunning, type RunningSession } from "../../stores/runningSessionsStore";

// 会话右键菜单 / 列表标记的判定。
//
// 核心规则：**「已打开」有三种形态，只要占一种，「新窗口打开」「后台唤醒」都不该出现**
//   · 本窗口当前会话            → isCurrentHere
//   · 另一个 GUI 窗口打开着      → elsewhereCount > 0
//   · 后台无界面进程在跑         → running
//
// **但「后台」的判定要排除"已被 GUI 接管"的**（用户 2026-11-23 指出）：
// 把后台会话「转为前台」之后，它由一个新 GUI 窗口接管，与普通 GUI 会话平权 ——
// 标记该显示成 ↗（另一窗口），菜单也不该再给「转为前台」。
// 判据是 openElsewhere 非空（有 GUI 在报告它），而不是进程存在与否。

type OpenState = {
  isCurrentHere: boolean;
  elsewhereCount: number;
  running: RunningSession | null;
};

/** 与 SessionPanel 里同一套判定（保持同步）。 */
function menuFlags(s: OpenState) {
  const isOpenAnywhere = s.isCurrentHere || s.elsewhereCount > 0 || !!s.running;
  const bgOnly = s.running && s.elsewhereCount === 0 ? s.running : null;
  return {
    showOpenInNewWindow: !isOpenAnywhere,
    showWakeInBackground: !isOpenAnywhere,
    showPromoteToForeground: !!bgOnly,
    /** 列表里的标记形态：none / self / otherWindow(↗) / background(>_) */
    marker: s.isCurrentHere
      ? "self"
      : s.elsewhereCount > 0
        ? "otherWindow"
        : bgOnly
          ? "background"
          : "none",
    /** 点行是「镜像围观」还是「常规切换」 */
    clickOpensMirror: !s.isCurrentHere && !!bgOnly,
  };
}

const running = (over: Partial<RunningSession> = {}): RunningSession => ({
  sessionId: "S1",
  pid: 100,
  state: "idle",
  cwd: "/w",
  port: 1234,
  ...over,
});

const st = (over: Partial<OpenState> = {}): OpenState => ({
  isCurrentHere: false,
  elsewhereCount: 0,
  running: null,
  ...over,
});

describe("会话菜单的显示条件", () => {
  it("完全没打开 → 可新窗口打开、可唤醒；不显示转为前台", () => {
    expect(menuFlags(st())).toEqual({
      showOpenInNewWindow: true,
      showWakeInBackground: true,
      showPromoteToForeground: false,
      marker: "none",
      clickOpensMirror: false,
    });
  });

  it("本窗口正开着 → 两个「再开一个」都不显示，标记为 self", () => {
    const f = menuFlags(st({ isCurrentHere: true }));
    expect(f.showOpenInNewWindow).toBe(false);
    expect(f.showWakeInBackground).toBe(false);
    expect(f.marker).toBe("self");
  });

  it("另一个 GUI 窗口开着 → 都不显示，标记是 ↗", () => {
    const f = menuFlags(st({ elsewhereCount: 1 }));
    expect(f.showOpenInNewWindow).toBe(false);
    expect(f.showWakeInBackground).toBe(false);
    expect(f.marker).toBe("otherWindow");
    expect(f.clickOpensMirror).toBe(false);
  });

  it("真·后台 → 不显示两个「再开一个」，显示「转为前台」，标记是 >_，点击开镜像", () => {
    const f = menuFlags(st({ running: running() }));
    expect(f.showOpenInNewWindow).toBe(false);
    expect(f.showWakeInBackground).toBe(false);
    expect(f.showPromoteToForeground).toBe(true);
    expect(f.marker).toBe("background");
    expect(f.clickOpensMirror).toBe(true);
  });

  it("后台在等审批 → 仍然只给「转为前台」", () => {
    const f = menuFlags(st({ running: running({ state: "waiting", waitingFor: "approve Bash" }) }));
    expect(f.showPromoteToForeground).toBe(true);
    expect(f.showWakeInBackground).toBe(false);
    expect(f.marker).toBe("background");
  });

  // ── 平权：转为前台之后 ──
  it("已转为前台（进程在 + GUI 在报告）→ 标记变 ↗，不再给「转为前台」，点击不解镜像", () => {
    const f = menuFlags(st({ running: running(), elsewhereCount: 1 }));
    expect(f.marker).toBe("otherWindow");
    expect(f.showPromoteToForeground).toBe(false);
    expect(f.showWakeInBackground).toBe(false);
    expect(f.clickOpensMirror).toBe(false);
  });

  it("平权后关窗口杀进程由 Rust 负责（这里是前端判定，不含那条）—— 只验标记语义", () => {
    // 同一个会话，从"后台"变成"被 GUI 接管"，前端所见只有这一个字段变化。
    const before = menuFlags(st({ running: running(), elsewhereCount: 0 }));
    const after = menuFlags(st({ running: running(), elsewhereCount: 1 }));
    expect(before.marker).not.toBe(after.marker);
    expect(before.showPromoteToForeground).toBe(true);
    expect(after.showPromoteToForeground).toBe(false);
  });
});

describe("findRunning 与菜单判定的衔接", () => {
  it("按 sessionId 命中后台会话", () => {
    const list = [running({ sessionId: "A", pid: 1 }), running({ sessionId: "B", pid: 2 })];
    expect(findRunning(list, "B")?.pid).toBe(2);
    expect(findRunning(list, "C")).toBeNull();
  });

  it("没在跑时退回「可唤醒」", () => {
    const list = [running({ sessionId: "A" })];
    const bg = findRunning(list, "Z");
    expect(menuFlags(st({ running: bg })).showWakeInBackground).toBe(true);
  });
});
