// @vitest-environment happy-dom
//
// 票 29：浮窗渲染 tab.layout（不降级）。
//
// 现状（修复前）：带内部布局（tab.layout）的标签浮动后，FloatingPanelView 只调用
// resolveTabRender(activeTab) → 只渲染外层面板，内部布局整棵消失。
// 修复：活动标签 resolveTabContentMode === "nested" 时递归渲染 LayoutNodeView。
//
// 这里用真 DOM 挂载断定「内层面板渲染出来了、外层面板没被渲染」——
// 并且给外层面板的 render 加调用计数，证明它根本不该被执行（不只是没出现在
// HTML 里：旧实现里外层面板也会被渲染，这里两者都必须断言）。

import { describe, it, expect, beforeEach, beforeAll, afterEach } from "vitest";
import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { FloatingPanelView } from "./FloatingRenderer";
import FloatingRenderer from "./FloatingRenderer";
import { registerPanel } from "../stores/panelRegistry";
import { resetLayout, addFloatingPanel, getFloatingPanels, setActiveTabInFloating } from "../stores/layoutStore";
import type { TabInstance, WindowTabGroup, LayoutNode, FloatingWindow } from "../types/layout";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

/** 外层面板被渲染的次数 —— nested 时应为 0（不降级：不是外层 + 内层叠加）。 */
let notesRenders = 0;

beforeAll(() => {
  registerPanel({
    id: "notes", title: "notes", icon: "default", defaultView: "main",
    views: [{
      id: "main", title: "notes",
      render: () => {
        notesRenders += 1;
        return React.createElement("span", null, "NOTES_PANEL");
      },
    }],
  });
  registerPanel({
    id: "sk-a", title: "sk-a", icon: "default", defaultView: "main",
    views: [{ id: "main", title: "sk-a", render: () => React.createElement("span", null, "INNER_A") }],
  });
  registerPanel({
    id: "sk-b", title: "sk-b", icon: "default", defaultView: "main",
    views: [{ id: "main", title: "sk-b", render: () => React.createElement("span", null, "INNER_B") }],
  });
});

const tab = (panelId: string, id: string): TabInstance => ({ id, panelId, title: id, icon: "default" });

/** 内层布局：一个组，含面板 sk-a（渲染 INNER_A）。 */
const innerLayout = (): LayoutNode => ({
  type: "group", id: "inner-g", activeTabId: "ia",
  tabs: [tab("sk-a", "ia")],
});

/** 外层标签：panelId "notes"，但自带 layout。 */
const nestedTab = (): TabInstance => ({
  ...tab("notes", "host"),
  layout: innerLayout(),
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  resetLayout();
  notesRenders = 0;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function renderPanel(panel: FloatingWindow) {
  act(() => {
    root.render(<FloatingPanelView panel={panel} />);
  });
}

function floatGroup(tabs: TabInstance[], activeTabId: string): WindowTabGroup {
  return { type: "group", id: "plate-group", tabs, activeTabId };
}

/** 建一个浮窗并取出 store 里的对象（带 id/zIndex 等）。 */
function floatPanel(tabs: TabInstance[], activeTabId: string): FloatingWindow {
  const id = addFloatingPanel(floatGroup(tabs, activeTabId), 10, 10, 400, 300);
  return getFloatingPanels().find((f) => f.id === id)!;
}

describe("票 29 — FloatingPanelView 渲染 nested tab", () => {
  it("nested 标签：渲染内层面板 INNER_A，外层面板 NOTES_PANEL 不渲染（render 不被调用）", () => {
    renderPanel(floatPanel([nestedTab()], "host"));

    const html = container.innerHTML;
    expect(html).toContain("INNER_A");
    expect(html).not.toContain("NOTES_PANEL");
    expect(notesRenders).toBe(0);
  });

  it("nested 标签有多个内层组（split）：两个内层面板都渲染", () => {
    const splitTab: TabInstance = {
      ...tab("notes", "host2"),
      layout: {
        type: "split", id: "inner-split", direction: "horizontal", sizes: [50, 50],
        children: [
          { type: "group", id: "ig-1", activeTabId: "ia", tabs: [tab("sk-a", "ia")] },
          { type: "group", id: "ig-2", activeTabId: "ib", tabs: [tab("sk-b", "ib")] },
        ],
      },
    };
    renderPanel(floatPanel([splitTab], "host2"));

    const html = container.innerHTML;
    expect(html).toContain("INNER_A");
    expect(html).toContain("INNER_B");
    expect(html).not.toContain("NOTES_PANEL");
    expect(notesRenders).toBe(0);
  });

  it("非 nested 单面板标签：仍走 resolveTabRender（不回归）", () => {
    renderPanel(floatPanel([tab("notes", "t1")], "t1"));

    const html = container.innerHTML;
    expect(html).toContain("NOTES_PANEL");
    expect(html).not.toContain("INNER_A");
    expect(notesRenders).toBe(1);
  });

  it("浮窗多 tab：nested 标签 → 切到非 nested 标签 → 再切回 nested 都正确", () => {
    const fp = floatPanel([nestedTab(), tab("sk-b", "plain")], "host");
    renderPanel(fp);
    expect(container.innerHTML).toContain("INNER_A");

    act(() => { setActiveTabInFloating(fp.id, "plain"); });
    renderPanel(getFloatingPanels()[0]);
    expect(container.innerHTML).toContain("INNER_B");
    expect(container.innerHTML).not.toContain("INNER_A");

    act(() => { setActiveTabInFloating(fp.id, "host"); });
    renderPanel(getFloatingPanels()[0]);
    expect(container.innerHTML).toContain("INNER_A");
  });
});

describe("票 29 — FloatingRenderer（全局浮窗列表）渲染 nested tab", () => {
  it("全局浮窗列表：带 layout 的浮窗输出含内层内容、不含外层面板", () => {
    addFloatingPanel(floatGroup([nestedTab()], "host"), 10, 10, 400, 300);
    act(() => { root.render(<FloatingRenderer />); });
    const html = container.innerHTML;
    expect(html).toContain("INNER_A");
    expect(html).not.toContain("NOTES_PANEL");
  });
});