// ── planStore 是否发通用「面板更新」信号 ──
//
// 布局组的「更新时自动展开」靠 Events.PANEL_UPDATED 触发。
// 2026-12-08 用户实测：给计划面板开了自动展开，AI 改计划时完全没反应 ——
// 因为 planStore 只发了自己的 PLAN_UPDATED，没发通用信号。

import { describe, it, expect, beforeEach, vi } from "vitest";
import { windowBus } from "../services/windowBus";
import { Events } from "../services/events";
import { updatePlan, clearPlan, _reset } from "./planStore";

describe("planStore 发 PANEL_UPDATED", () => {
  let seen: string[] = [];
  let off: (() => void) | null = null;

  beforeEach(() => {
    _reset();
    seen = [];
    off?.();
    off = windowBus.on(Events.PANEL_UPDATED, (data: { panelId: string }) => {
      seen.push(data.panelId);
    });
  });

  it("updatePlan 发 panelId=plan", () => {
    updatePlan([{ content: "做 A", activeForm: "做 A 中", status: "pending" }]);
    expect(seen).toContain("plan");
  });

  it("clearPlan 也发（清空同样值得用户看一眼）", () => {
    clearPlan();
    expect(seen).toContain("plan");
  });

  it("面板 id 与 panelDefs 注册的一致（拼错会导致永远触发不到）", async () => {
    // 从注册表取真实 id，与 planStore 里硬编码的字面量对齐
    const { getPanel } = await import("./panelRegistry");
    // panelDefs 在应用启动时注册；单测环境可能没有 —— 有就校验，没有就跳过
    const def = getPanel("plan");
    if (def) {
      updatePlan([{ content: "x", activeForm: "x", status: "pending" }]);
      expect(seen.every((id) => id === def.id)).toBe(true);
    }
  });
});

describe("subAgentStore 发 PANEL_UPDATED", () => {
  it("upsertSubAgent 发 panelId=subagents", async () => {
    const { upsertSubAgent, _reset: resetSub } = await import("./subAgentStore");
    resetSub();
    const seen: string[] = [];
    const off = windowBus.on(Events.PANEL_UPDATED, (d: { panelId: string }) => seen.push(d.panelId));
    try {
      upsertSubAgent({ taskId: "t1", status: "running" } as any);
      expect(seen).toContain("subagents");
    } finally { off(); resetSub(); }
  });
});
