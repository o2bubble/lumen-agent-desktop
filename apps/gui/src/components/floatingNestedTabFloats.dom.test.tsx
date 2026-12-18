// @vitest-environment happy-dom
//
// 票 35：浮窗 nested 路径要渲染 tab.floats（标签内部浮窗 + 最小化入口）。
//
// 背景：带内部布局（tab.layout）的标签浮动后，FloatingPanelView 的 nested 分支只渲染
// `<LayoutNodeView node={activeTab.layout} />`，没有渲染该标签的 tab.floats
// （内部浮窗）和最小化还原入口 —— 主树里 TabLayoutMount 是有这两段的。
// 修复：抽出共用组件 TabFloatsLayer（主树与浮窗 nested 共用同一层），nested 分支里
// 在 LayoutNodeView 后面渲染它，groupId 传外层组 id（panel.group.id）。
//
// 断言：render 后的真 DOM 里出现内层浮窗的 `data-floating-id="fp.id"` 和内层浮窗的面板
// 内容；`minimized: true` 时出现 `data-tab-float-minimized` 入口；内层布局内容仍在
// （不回归票 29）；非 nested 浮窗不受影响。

import { describe, it, expect, beforeEach, beforeAll, afterEach } from "vitest";
import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { FloatingPanelView } from "./FloatingRenderer";
import FloatingRenderer from "./FloatingRenderer";
import { registerPanel } from "../stores/panelRegistry";
import {
  resetLayout, addFloatingPanel, getFloatingPanels,
  setActiveTabInFloating, updateTabFloat,
} from "../stores/layoutStore";
import type {
  TabInstance, WindowTabGroup, LayoutNode, FloatingWindow, TabFloatingWindow, TabGroup,
} from "../types/layout";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let hostOuterRenders = 0;

beforeAll(() => {
  registerPanel({
    id: "fnt-host", title: "fnt-host", icon: "default", defaultView: "main",
    views: [{
      id: "main", title: "fnt-host",
      render: () => { hostOuterRenders += 1; return React.createElement("span", null, "HOST_OUTER_PANEL"); },
    }],
  });
  registerPanel({
    id: "fnt-inner", title: "fnt-inner", icon: "default", defaultView: "main",
    views: [{ id: "main", title: "fnt-inner", render: () => React.createElement("span", null, "INNER_LAYOUT_PANEL") }],
  });
  registerPanel({
    id: "fnt-float", title: "fnt-float", icon: "default", defaultView: "main",
    views: [{ id: "main", title: "fnt-float", render: () => React.createElement("span", null, "TAB_FLOAT_PANEL") }],
  });
});

const tab = (panelId: string, id: string): TabInstance => ({ id, panelId, title: id, icon: "default" });

const innerLayout = (): LayoutNode => ({
  type: "group", id: "fnt-inner-g", activeTabId: "ii",
  tabs: [tab("fnt-inner", "ii")],
});

const floatGroup = (activeTabId = "tf-tab"): TabGroup => ({
  type: "group", id: "fnt-fg", tabs: [tab("fnt-float", "tf-tab")], activeTabId,
});

const makeTabFloat = (id: string, minimized = false): TabFloatingWindow => ({
  type: "floating", id, x: 20, y: 20, width: 220, height: 160, zIndex: 11,
  group: floatGroup(),
  ...(minimized ? { minimized: true } : {}),
});

/** 外层标签：panelId "fnt-host"、自带 layout、带 tab.floats。 */
const nestedTabWithFloats = (floats: TabFloatingWindow[], id = "host"): TabInstance => ({
  ...tab("fnt-host", id),
  layout: innerLayout(),
  floats,
});

function floatGroupOf(tabs: TabInstance[], activeTabId: string): WindowTabGroup {
  return { type: "group", id: "fnt-plate-group", tabs, activeTabId };
}

function floatPanel(tabs: TabInstance[], activeTabId: string): FloatingWindow {
  const id = addFloatingPanel(floatGroupOf(tabs, activeTabId), 10, 10, 500, 400);
  return getFloatingPanels().find((f) => f.id === id)!;
}

/** 当前 store 里浮窗里那个外层标签的 floats。 */
function floatsOf(floatingId: string, tabId = "host"): TabFloatingWindow[] {
  const fp = getFloatingPanels().find((f) => f.id === floatingId)!;
  return fp.group.tabs.find((t) => t.id === tabId)?.floats ?? [];
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  resetLayout();
  hostOuterRenders = 0;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function renderPanel(panel: FloatingWindow) {
  act(() => { root.render(<FloatingPanelView panel={panel} />); });
}

describe("票 35 — 浮窗 nested 路径渲染 tab.floats", () => {
  it("浮窗内带 layout 的 tab + floats:[fp] → 渲染内层浮窗（data-floating-id）及其内容", () => {
    const fp = floatPanel([nestedTabWithFloats([makeTabFloat("fp-1")])], "host");
    renderPanel(fp);

    const html = container.innerHTML;
    // 内层布局（票 29）仍在；外层面板不渲染（不降级）
    expect(html).toContain("INNER_LAYOUT_PANEL");
    expect(html).not.toContain("HOST_OUTER_PANEL");
    // 内层浮窗：data-floating-id 与内容都在
    const floatEl = container.querySelector('[data-floating-id="fp-1"]');
    expect(floatEl).not.toBeNull();
    expect(html).toContain("TAB_FLOAT_PANEL");
  });

  it("floats 里 minimized: true 的浮窗 → 出现 data-tab-float-minimized 还原入口", () => {
    const fp = floatPanel([nestedTabWithFloats([makeTabFloat("fp-min", true)])], "host");
    renderPanel(fp);

    const entry = container.querySelector('[data-tab-float-minimized="fp-min"]') as HTMLElement | null;
    expect(entry).not.toBeNull();
    expect(entry!.textContent).toContain("tf-tab");
    // 最小化态浮窗仍在 DOM 里（只藏不卸）
    const panelEl = container.querySelector('[data-floating-id="fp-min"]') as HTMLElement | null;
    expect(panelEl).not.toBeNull();
    expect(panelEl!.style.display).toBe("none");
  });

  it("点 nested 浮窗里的还原入口 → 外层浮窗里该 tab.floats 的 minimized 清除", () => {
    const fp = floatPanel([nestedTabWithFloats([makeTabFloat("fp-min", true)])], "host");
    renderPanel(fp);

    const entry = container.querySelector('[data-tab-float-minimized="fp-min"]') as HTMLElement;
    expect(entry).not.toBeNull();
    act(() => { entry.click(); });

    // 跨根寻址：groupId 传的是外层组 id（fnt-plate-group），定位到浮窗里该标签的 floats
    const after = floatsOf(fp.id).find((f) => f.id === "fp-min")!;
    expect(after.minimized).toBeUndefined();
  });

  it("非 nested 浮窗（单面板 tab）不受影响：不渲染 TabFloatsLayer，无 data-floating-id 内层", () => {
    const fp = floatPanel([tab("fnt-host", "plain")], "plain");
    renderPanel(fp);

    const html = container.innerHTML;
    expect(html).toContain("HOST_OUTER_PANEL");
    expect(html).not.toContain('data-floating-id="fp-1"');
    expect(html).not.toContain("data-tab-float-minimized");
  });

  it("全局浮窗列表（FloatingRenderer）：nested 浮窗同样渲染内层 tab.floats", () => {
    addFloatingPanel(floatGroupOf([nestedTabWithFloats([makeTabFloat("fp-g1")])], "host"), 10, 10, 500, 400);
    act(() => { root.render(<FloatingRenderer />); });

    const html = container.innerHTML;
    expect(html).toContain("INNER_LAYOUT_PANEL");
    expect(html).toContain("TAB_FLOAT_PANEL");
    expect(html).toContain('data-floating-id="fp-g1"');
  });

  it("浮窗多 tab：nested 标签显示内部浮窗层；切到非 nested 标签后层消失、切回恢复", () => {
    const fp = floatPanel(
      [nestedTabWithFloats([makeTabFloat("fp-sw")], "host"), tab("fnt-inner", "plain")],
      "host",
    );
    renderPanel(fp);
    expect(container.querySelector('[data-floating-id="fp-sw"]')).not.toBeNull();

    act(() => { setActiveTabInFloating(fp.id, "plain"); });
    renderPanel(getFloatingPanels()[0]);
    expect(container.querySelector('[data-floating-id="fp-sw"]')).toBeNull();

    act(() => { setActiveTabInFloating(fp.id, "host"); });
    renderPanel(getFloatingPanels()[0]);
    expect(container.querySelector('[data-floating-id="fp-sw"]')).not.toBeNull();
  });

  it("nested 浮窗里改内层浮窗（updateTabFloat 通过外层组 id）能生效并驱动重渲染", () => {
    const fp = floatPanel([nestedTabWithFloats([makeTabFloat("fp-upd")])], "host");
    renderPanel(fp);

    act(() => { updateTabFloat(fp.group.id, "host", "fp-upd", { minimized: true }); });
    renderPanel(getFloatingPanels()[0]);

    expect(container.querySelector('[data-tab-float-minimized="fp-upd"]')).not.toBeNull();
  });
});