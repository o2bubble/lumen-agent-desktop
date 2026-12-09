// ── 端到端：AI 的 plan.update → 布局组自动展开 ──
//
// 链路的每一段都要有测试，否则「哪一环没接」只能靠用户实测发现
// （2026-12-08 用户报：给计划面板开了自动展开，AI 改计划时毫无反应 ——
//  planStore 只发了自己的 PLAN_UPDATED，没发通用 PANEL_UPDATED）。

import { describe, it, expect, beforeEach } from "vitest";
import { applyStoreEffects } from "./effects";
import { windowBus } from "../services/windowBus";
import { Events } from "../services/events";
import { resetLayout, setTree, findGroup, getTree } from "../stores/layoutStore";
import { handlePanelDataUpdate } from "../stores/layoutStore";
import { _reset as resetPlan } from "../stores/planStore";
import type { TabGroup, LayoutNode } from "../types/layout";

const group = (): TabGroup => ({
  type: "group", id: "plan-g", visibility: "collapsed", autoExpandOnUpdate: true,
  activeTabId: "p1", tabs: [{ id: "p1", panelId: "plan", title: "计划", icon: "plan" }],
});
const wrap = (g: TabGroup): LayoutNode =>
  ({ type: "split", id: "root", direction: "vertical", sizes: [50, 50],
     children: [g, { type: "group", id: "sib", tabs: [{ id: "s1", panelId: "notes", title: "笔记" }], activeTabId: "s1" }] });

describe("plan.update → 自动展开", () => {
  beforeEach(() => {
    resetLayout();
    resetPlan();
  });

  it("applyStoreEffects 处理 plan.update 后，订阅方能把折叠组展开", () => {
    // 模拟 LayoutRenderer 的订阅（真实代码里是 useEventHandler）
    windowBus.on(Events.PANEL_UPDATED, (d: { panelId: string }) => {
      handlePanelDataUpdate(d.panelId);
    });

    setTree(wrap(group()));
    expect(findGroup(getTree(), "plan-g")!.visibility).toBe("collapsed");

    applyStoreEffects([{
      type: "plan.update",
      tasks: [{ content: "做 A", activeForm: "做 A 中", status: "in_progress" }],
    }]);

    expect(findGroup(getTree(), "plan-g")!.visibility ?? "expanded").toBe("expanded");
  });

  it("没有订阅方时 applyStoreEffects 不抛错（信号是广播，没有监听也正常）", () => {
    setTree(wrap(group()));
    expect(() =>
      applyStoreEffects([{
        type: "plan.update",
        tasks: [{ content: "x", activeForm: "x", status: "pending" }],
      }]),
    ).not.toThrow();
  });
});
