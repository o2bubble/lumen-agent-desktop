// ── 浮动思考指示器：视图判定 ──
//
// 用户要求：输入区折叠（hoverExpand）时状态条不可见，在消息面板底部补一个
// 浮动状态指示器，与状态条**同一数据源**（CHAT_STATE_CHANGED）。
//
// 判定优先级：断开 > 卡顿 > 等待首包 > 思考中 > 空闲（隐藏）。
// 卡顿阈值与状态条/决策条共用 ENTER_DECISION_SECS，两处提示不能错位。

import { describe, it, expect } from "vitest";
import { resolveThinkingView } from "./ChatThinkingIndicator";
import { ENTER_DECISION_SECS } from "../../utils/streamStallDecision";

const NOW = 1_800_000_000_000;
const base = {
  connected: true,
  streaming: false,
  awaitingFirstChunk: false,
  lastStreamEventAt: NOW,
};

describe("resolveThinkingView", () => {
  it("未连接 → disconnected（红色），优先于其它状态", () => {
    const v = resolveThinkingView({ ...base, connected: false, streaming: true }, NOW);
    expect(v.kind).toBe("disconnected");
    expect(v.color).toBe("var(--semantic-error)");
    expect(v.label.length).toBeGreaterThan(0);
  });

  it("空闲（未流式）→ idle（隐藏）", () => {
    expect(resolveThinkingView(base, NOW).kind).toBe("idle");
  });

  it("流式中 → thinking，标签「思考中...」", () => {
    const v = resolveThinkingView({ ...base, streaming: true }, NOW);
    expect(v.kind).toBe("thinking");
    expect(v.label).toContain("思考中");
    expect(v.color).toBe("var(--semantic-warning)");
  });

  it("等首包 → waiting，与「思考中」区分", () => {
    const v = resolveThinkingView({ ...base, streaming: true, awaitingFirstChunk: true }, NOW);
    expect(v.kind).toBe("waiting");
    expect(v.label.length).toBeGreaterThan(0);
    expect(v.label).not.toContain("思考中");
  });

  it("超过阈值无输出 → stalled，带秒数，红色", () => {
    const late = NOW + (ENTER_DECISION_SECS + 5) * 1000;
    const v = resolveThinkingView({ ...base, streaming: true }, late);
    expect(v.kind).toBe("stalled");
    expect(v.label).toContain(String(ENTER_DECISION_SECS + 5));
    expect(v.color).toBe("var(--semantic-error)");
  });

  it("卡顿优先于等首包（长时间无任何事件时两个标志同时为真）", () => {
    const late = NOW + (ENTER_DECISION_SECS + 5) * 1000;
    const v = resolveThinkingView(
      { ...base, streaming: true, awaitingFirstChunk: true }, late,
    );
    expect(v.kind).toBe("stalled");
  });

  it("阈值内不判卡顿（刚过 1 秒）", () => {
    const v = resolveThinkingView({ ...base, streaming: true }, NOW + 1000);
    expect(v.kind).toBe("thinking");
  });
});
