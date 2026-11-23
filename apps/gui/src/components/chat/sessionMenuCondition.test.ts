import { describe, expect, it } from "vitest";
import { findRunning, type RunningSession } from "../../stores/runningSessionsStore";

// 会话右键菜单的显示条件。
//
// 三种「已打开」形态互斥，只要占一种，「新窗口打开」和「后台唤醒」就不该出现：
//   · 本窗口当前会话            → isCurrentHere
//   · 另一个 GUI 窗口打开着      → elsewhere.length > 0
//   · 后台无界面进程在跑         → running
//
// 「转为前台」相反：**只有**后台在跑时才出现（没进程可挂就没意义）。

type OpenState = {
  isCurrentHere: boolean;
  elsewhereCount: number;
  running: RunningSession | null;
};

/** 与 SessionPanel.buildSessionMenu 里同一套判定（保持同步）。 */
function menuFlags(s: OpenState) {
  const isOpenAnywhere = s.isCurrentHere || s.elsewhereCount > 0 || !!s.running;
  return {
    showOpenInNewWindow: !isOpenAnywhere,
    showWakeInBackground: !isOpenAnywhere,
    showPromoteToForeground: !!s.running,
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
  it("完全没打开 → 显示「新窗口打开」和「后台唤醒」，不显示「转为前台」", () => {
    expect(menuFlags(st())).toEqual({
      showOpenInNewWindow: true,
      showWakeInBackground: true,
      showPromoteToForeground: false,
    });
  });

  it("本窗口正开着 → 两个「再开一个」都不显示", () => {
    const f = menuFlags(st({ isCurrentHere: true }));
    expect(f.showOpenInNewWindow).toBe(false);
    expect(f.showWakeInBackground).toBe(false);
  });

  it("另一个 GUI 窗口开着 → 同样都不显示", () => {
    const f = menuFlags(st({ elsewhereCount: 1 }));
    expect(f.showOpenInNewWindow).toBe(false);
    expect(f.showWakeInBackground).toBe(false);
  });

  it("后台在跑 → 不显示「新窗口打开」「后台唤醒」，显示「转为前台」", () => {
    const f = menuFlags(st({ running: running() }));
    expect(f.showOpenInNewWindow).toBe(false);
    expect(f.showWakeInBackground).toBe(false);
    expect(f.showPromoteToForeground).toBe(true);
  });

  it("后台在跑且正在等审批 → 仍然只给「转为前台」", () => {
    const f = menuFlags(st({ running: running({ state: "waiting", waitingFor: "approve Bash" }) }));
    expect(f.showPromoteToForeground).toBe(true);
    expect(f.showWakeInBackground).toBe(false);
  });
});

describe("findRunning 与菜单判定的衔接", () => {
  it("按 sessionId 命中后台会话", () => {
    const list = [running({ sessionId: "A", pid: 1 }), running({ sessionId: "B", pid: 2 })];
    expect(findRunning(list, "B")?.pid).toBe(2);
    expect(findRunning(list, "C")).toBeNull();
  });

  it("没在跑时 menuFlags 会退回「可唤醒」", () => {
    const list = [running({ sessionId: "A" })];
    const bg = findRunning(list, "Z");
    expect(menuFlags(st({ running: bg })).showWakeInBackground).toBe(true);
  });
});
