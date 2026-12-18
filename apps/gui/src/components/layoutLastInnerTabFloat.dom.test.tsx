// @vitest-environment happy-dom
//
// 票 14：内部布局只剩 1 个标签时，所有「浮出」入口都必须**先判再建** ——
// 不建浮窗、不改树，而不是先建浮窗再被 `removeTab` 的「最后内部标签保护」拦下
// （那样浮窗已经在了 → 同一面板同时出现在内部布局和浮窗里，实测 floats=1 且
// inner-a tabs 仍 1）。
//
// 渲染侧两处入口：
//  1. LayoutChip 的浮动按钮（内部组胶囊 = `scope !== ROOT_SCOPE` 分支）
//  2. 拖到空白（`executeDrop` 的 `createTabFloatFromTab` 分支）
// 菜单入口（`buildTabMenu` 的「浮到本标签内」）的 disabled / 兜底在 layoutTabMenu.test.ts。

import { describe, it, expect, beforeEach, beforeAll, afterEach } from "vitest";
import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import LayoutRenderer from "./LayoutRenderer";
import { registerPanel } from "../stores/panelRegistry";
import { setTree, resetLayout, getTree, findGroup, createTabLayout, closeGroup } from "../stores/layoutStore";
import { getStatusMessages, clearStatusMessages } from "../stores/statusMsgStore";
import { layoutMode } from "../stores/layoutMode";
import type { LayoutNode, SplitNode, TabGroup, TabInstance } from "../types/layout";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const PANELS = ["lt-host", "lt-a", "lt-b"];

beforeAll(() => {
  for (const id of PANELS) {
    registerPanel({
      id, title: id, icon: "default", defaultView: "main",
      views: [{ id: "main", title: id, render: () => React.createElement("span", null, id) }],
    });
  }
});

const tab = (panelId: string, id: string): TabInstance => ({ id, panelId, title: id, icon: "default" });

/** 外层一个组 `outer`，组里一个带内部布局的标签 `host`（split 左右各 1 个内层标签）。 */
function hostTree(): LayoutNode {
  const host: TabInstance = {
    id: "host", panelId: "lt-host", title: "host", icon: "default",
    layout: {
      type: "split", id: "inner-split", direction: "horizontal", sizes: [50, 50],
      children: [
        { type: "group", id: "inner-a", activeTabId: "ia", tabs: [tab("lt-a", "ia")] },
        { type: "group", id: "inner-b", activeTabId: "ib", tabs: [tab("lt-b", "ib")] },
      ],
    },
  };
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{ type: "group", id: "outer", activeTabId: "host", tabs: [host] }],
  };
}

/** 把内部布局收成「只剩 1 个内层标签」（关掉右组，split 收起为单组）。 */
function collapseToSoleInnerTab(): { gid: string; tabId: string } {
  setTree(hostTree());
  const layout = findGroup(getTree(), "outer")!.tabs[0].layout as SplitNode;
  closeGroup((layout.children[1] as TabGroup).id);
  const sole = findGroup(getTree(), "outer")!.tabs[0].layout as TabGroup;
  // split 收起后根直接是剩下的组（inner-a），layoutTabCount = 1
  expect(sole.type).toBe("group");
  expect(sole.tabs).toHaveLength(1);
  return { gid: sole.id, tabId: sole.tabs[0].id };
}

const hostTab = () => findGroup(getTree(), "outer")!.tabs[0];
const floatIds = () => (hostTab().floats ?? []).map((f) => f.id);

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  resetLayout();
  clearStatusMessages();
  layoutMode.set(true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  layoutMode.set(false);
  act(() => root.unmount());
  container.remove();
});

/** 内部组（标签自带内部布局里那层）的胶囊。 */
const innerChip = () => container.querySelector(".lm-chip.lm-chip-inner") as HTMLElement | null;

/** 胶囊按钮顺序：拖动 / 分割 / 浮动 / 关闭 / 更多 → 浮动 = 第 3 个（index 2）。 */
function clickChipFloat() {
  const chip = innerChip();
  if (!chip) throw new Error("no inner chip rendered");
  const btn = chip.querySelectorAll("button.lm-chip-btn")[2] as HTMLElement;
  act(() => { btn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })); });
}

describe("LayoutChip 浮动按钮 — 内部布局最后一个标签（票 14）", () => {
  it("只剩 1 个内层标签：点胶囊浮动按钮 → 不建浮窗、源标签仍在、出 warn 提示", () => {
    const { gid, tabId } = collapseToSoleInnerTab();
    act(() => { root.render(<LayoutRenderer />); });

    clickChipFloat();

    // 浮窗没建（旧实现：floats=1，inner-a 仍有 1 个标签）
    expect(floatIds()).toHaveLength(0);
    // 源标签仍在内层组里
    expect(findGroup(getTree(), gid)!.tabs.map((t) => t.id)).toContain(tabId);
    // 提示信息给了（告诉用户为什么没反应）
    const warns = getStatusMessages().filter((m) => m.level === "warn");
    expect(warns.length).toBeGreaterThan(0);
  });

  it("有 2 个内层标签：点胶囊浮动按钮 → 源组少一个、浮窗多一个", () => {
    setTree(hostTree());
    act(() => { root.render(<LayoutRenderer />); });

    clickChipFloat();

    expect(floatIds()).toHaveLength(1);
    expect(findGroup(getTree(), "inner-a")!.tabs).toHaveLength(0);
    expect(findGroup(getTree(), "inner-b")!.tabs).toHaveLength(1);
  });
});

describe("拖到空白建内部浮窗 — 内部布局最后一个标签（票 14）", () => {
  const rect = (top: number, left: number, width: number, height: number) => ({
    top, bottom: top + height, left, right: left + width, width, height, x: left, y: top,
    toJSON: () => ({}),
  });

  let origRect: typeof Element.prototype.getBoundingClientRect;
  let origEfp: typeof document.elementFromPoint;

  beforeEach(() => {
    origRect = Element.prototype.getBoundingClientRect;
    origEfp = document.elementFromPoint;
    // 内层组有矩形（compute 需要「没找到落点」→ 鼠标在空白处，不在任何组内）
    Element.prototype.getBoundingClientRect = function (this: Element) {
      if (this.getAttribute?.("data-tab-layout")) return rect(0, 0, 800, 600) as any;
      if (this.getAttribute?.("data-group-id")) return rect(40, 40, 300, 300) as any;
      return rect(0, 0, 0, 0) as any;
    };
    // 鼠标点在组外（落在空白处）→ elementFromPoint 不给组
    document.elementFromPoint = () => null;
  });

  afterEach(() => {
    Element.prototype.getBoundingClientRect = origRect;
    document.elementFromPoint = origEfp;
  });

  /** 在内层组的标签条上按下 → 挪 40px → 在空白处松手。 */
  function dragInnerTabToBlank(groupId: string) {
    const groupEl = container.querySelector(`[data-group-id="${groupId}"]`) as HTMLElement | null;
    if (!groupEl) throw new Error(`no group element for ${groupId}`);
    const strip = groupEl.querySelector("[data-tab-strip]") as HTMLElement | null;
    // 活动标签项：带 title 的 div（ReorderHandle 也带 title，但没有 textContent）
    const tabEl = Array.from((strip ?? groupEl).querySelectorAll("div"))
      .find((d) => (d as HTMLElement).textContent?.trim()) as HTMLElement | undefined;
    if (!tabEl) throw new Error("no inner tab element");
    const startX = 300, startY = 280;
    act(() => { tabEl.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, clientX: startX, clientY: startY })); });
    act(() => { document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, cancelable: true, clientX: startX + 40, clientY: startY + 40 })); });
    // 空白处松手（460, 500 在 40..340 的组矩形外）
    act(() => { document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, clientX: 460, clientY: 500 })); });
  }

  it("只剩 1 个内层标签：拖到空白 → 不建浮窗、树不变、出 warn 提示", () => {
    const { gid, tabId } = collapseToSoleInnerTab();
    act(() => { root.render(<LayoutRenderer />); });

    dragInnerTabToBlank(gid);

    expect(floatIds()).toHaveLength(0);
    expect(findGroup(getTree(), gid)!.tabs.map((t) => t.id)).toContain(tabId);
    const warns = getStatusMessages().filter((m) => m.level === "warn");
    expect(warns.length).toBeGreaterThan(0);
  });

  it("对照组：有 2 个内层标签时拖到空白 → 建出内部浮窗、源组少一个", () => {
    setTree(hostTree());
    act(() => { root.render(<LayoutRenderer />); });

    dragInnerTabToBlank("inner-a");

    expect(floatIds()).toHaveLength(1);
    expect(findGroup(getTree(), "inner-a")!.tabs).toHaveLength(0);
  });
});