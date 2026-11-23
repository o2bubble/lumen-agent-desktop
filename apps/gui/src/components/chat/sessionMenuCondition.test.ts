import { describe, expect, it } from "vitest";
import {
  findRunning,
  resolveSessionOpenState,
  type RunningSession,
} from "../../stores/runningSessionsStore";

// 会话右键菜单 / 列表标记的判定。
//
// **直接测 `resolveSessionOpenState`** —— 就是 SessionPanel 里跑的那份代码。
// 不在这里手抄一份镜像逻辑：那样测试绿了也只能说明抄得一样，不能说明
// 组件里是对的（踩过：单测全绿但界面照旧错）。
//
// 核心规则：「已打开」有三种形态，占一种就隐藏「新窗口打开」「后台唤醒」
//   · 本窗口当前会话            → isCurrentHere
//   · 另一个 GUI 窗口打开着      → elsewhereCount > 0
//   · 后台无界面进程在跑         → running
//
// **「后台」要排除"已被 GUI 打开"的**：转为前台之后它由一个新 GUI 接管，
// 与普通 GUI 会话平权 —— 标记显示 ↗，不再提供「转为前台」。
//
// **也要排除"本窗口开着的"**：本实例自己的状态被 sessionStatusStore 过滤
//（self 不回灌），当前会话的 elsewhereCount 恒为 0。只看它就会把摆在眼前
// 的会话误判成后台（2026-11-23 用户实测报出）。

/** 把纯函数的结果翻译成"界面上会看到什么"。 */
function menuFlags(s: {
  isCurrentHere: boolean;
  elsewhereCount: number;
  running: RunningSession | null;
}) {
  const { isOpenAnywhere, background } = resolveSessionOpenState(s);
  return {
    showOpenInNewWindow: !isOpenAnywhere,
    showWakeInBackground: !isOpenAnywhere,
    showPromoteToForeground: !!background,
    // 「关闭后台会话」与「转为前台」同一条判据：只对真·后台有意义
    showTerminateBackground: !!background,
    /** 列表标记：none / self / otherWindow(↗) / background(>_) */
    marker: s.isCurrentHere
      ? "self"
      : s.elsewhereCount > 0
        ? "otherWindow"
        : background
          ? "background"
          : "none",
    /** 点行是「镜像围观」还是「常规切换」 */
    clickOpensMirror: !s.isCurrentHere && !!background,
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

const st = (over: Partial<Parameters<typeof menuFlags>[0]> = {}) => ({
  isCurrentHere: false,
  elsewhereCount: 0,
  running: null as RunningSession | null,
  ...over,
});

describe("resolveSessionOpenState — 菜单与标记", () => {
  it("完全没打开 → 可新窗口打开、可唤醒；无转为前台", () => {
    expect(menuFlags(st())).toEqual({
      showOpenInNewWindow: true,
      showWakeInBackground: true,
      showPromoteToForeground: false,
      showTerminateBackground: false,
      marker: "none",
      clickOpensMirror: false,
    });
  });

  it("本窗口正开着 → 两个「再开一个」都不显示、不给「转为前台」，标记 self", () => {
    // 回归用例：当前会话的 elsewhereCount 恒为 0，bg 判定若不排除
    // isCurrentHere，就会显示「转为前台」—— 把摆在眼前的会话说成在后台，
    // 点了还会开第二个窗口。
    const f = menuFlags(st({ isCurrentHere: true, running: running() }));
    expect(f.showOpenInNewWindow).toBe(false);
    expect(f.showWakeInBackground).toBe(false);
    expect(f.showPromoteToForeground).toBe(false);
    expect(f.showTerminateBackground).toBe(false);
    expect(f.marker).toBe("self");
    expect(f.clickOpensMirror).toBe(false);
  });

  it("另一个 GUI 窗口开着 → 都不显示，标记 ↗，点击不走镜像", () => {
    const f = menuFlags(st({ elsewhereCount: 1, running: running() }));
    expect(f.showOpenInNewWindow).toBe(false);
    expect(f.showWakeInBackground).toBe(false);
    expect(f.showPromoteToForeground).toBe(false);
    expect(f.marker).toBe("otherWindow");
    expect(f.clickOpensMirror).toBe(false);
  });

  it("真·后台 → 不给两个「再开一个」，给「转为前台」，标记 >_，点击开镜像", () => {
    const f = menuFlags(st({ running: running() }));
    expect(f.showOpenInNewWindow).toBe(false);
    expect(f.showWakeInBackground).toBe(false);
    expect(f.showPromoteToForeground).toBe(true);
    expect(f.showTerminateBackground).toBe(true);
    expect(f.marker).toBe("background");
    expect(f.clickOpensMirror).toBe(true);
  });

  it("后台在等审批 → 仍然只给「转为前台」", () => {
    const f = menuFlags(
      st({ running: running({ state: "waiting", waitingFor: "approve Bash" }) }),
    );
    expect(f.showPromoteToForeground).toBe(true);
    expect(f.showWakeInBackground).toBe(false);
    expect(f.marker).toBe("background");
  });

  it("转为前台之后（进程在 + 另一 GUI 打开着）→ 标记变 ↗，不再给「转为前台」", () => {
    const before = menuFlags(st({ running: running(), elsewhereCount: 0 }));
    const after = menuFlags(st({ running: running(), elsewhereCount: 1 }));
    expect(before.marker).toBe("background");
    expect(before.showPromoteToForeground).toBe(true);
    expect(after.marker).toBe("otherWindow");
    expect(after.showPromoteToForeground).toBe(false);
    expect(after.showTerminateBackground).toBe(false);
  });

  it("没有进程、也没有 GUI 开着 → 不显示任何标记", () => {
    expect(menuFlags(st()).marker).toBe("none");
  });
});

describe("findRunning 与判定的衔接", () => {
  it("按 sessionId 命中后台会话", () => {
    const list = [
      running({ sessionId: "A", pid: 1 }),
      running({ sessionId: "B", pid: 2 }),
    ];
    expect(findRunning(list, "B")?.pid).toBe(2);
    expect(findRunning(list, "C")).toBeNull();
  });

  it("没在跑时退回「可唤醒」", () => {
    const bg = findRunning([running({ sessionId: "A" })], "Z");
    expect(menuFlags(st({ running: bg })).showWakeInBackground).toBe(true);
  });
});
