import { beforeEach, describe, expect, it } from "vitest";
import {
  _resetRunningSessionsForTest,
  _setRunningSessionsForTest,
  findRunning,
  type RunningSession,
} from "./runningSessionsStore";

// 会话列表的「后台运行」标记。
//
// 数据源是 CLI 写的 `~/.claude/sessions/<pid>.json` —— **不是** GUI 之间的
// 状态上报（那条链路只覆盖其他 GUI 实例，后台唤醒的无界面会话压根不在里面）。
//
// 这组用例锁的是匹配逻辑：一个会话可能同时有多个进程？不，互斥保证了最多一个，
// 但列表里可能有同 sessionId 的陈旧条目，所以要能挑出正确的那条。

const mk = (over: Partial<RunningSession>): RunningSession => ({
  sessionId: "S1",
  pid: 100,
  state: "idle",
  cwd: "/w",
  ...over,
});

beforeEach(() => {
  _resetRunningSessionsForTest();
});

describe("findRunning", () => {
  it("命中 → 返回那条记录", () => {
    _setRunningSessionsForTest([mk({ sessionId: "S1", pid: 42, state: "running" })]);
    const r = findRunning([mk({ sessionId: "S1", pid: 42, state: "running" })], "S1");
    expect(r?.pid).toBe(42);
    expect(r?.state).toBe("running");
  });

  it("没在跑 → null（列表不该显示标记）", () => {
    const list = [mk({ sessionId: "S2" })];
    expect(findRunning(list, "S1")).toBeNull();
    expect(findRunning([], "S1")).toBeNull();
  });

  it("不同会话互不干扰", () => {
    const list = [mk({ sessionId: "S1", pid: 1 }), mk({ sessionId: "S2", pid: 2 })];
    expect(findRunning(list, "S1")?.pid).toBe(1);
    expect(findRunning(list, "S2")?.pid).toBe(2);
  });

  it("等待审批的状态能带出 waitingFor（提示里要显示在等什么）", () => {
    const list = [mk({ sessionId: "S1", state: "waiting", waitingFor: "approve Bash" })];
    const r = findRunning(list, "S1");
    expect(r?.state).toBe("waiting");
    expect(r?.waitingFor).toBe("approve Bash");
  });
});
