// @vitest-environment happy-dom
//
// Batch 34 / 票 70（方案 2）— 单面板标签的 `tab.floats` 也要渲染 TabFloatsLayer。
//
// 背景（已实测）：标签同时带 `layout` + `floats`（正常可达）→ 右键「解散内部布局」：
//   `dissolveTabLayout` → `layout` 清掉、`floats` 仍挂（`findPanelLocation` 仍命中 `tabFloatId`）。
//   但 `TabGroupView.renderTabContent` 只给 `resolveTabContentMode(t) === "nested"`（≡ 有 `t.layout`）
//   的标签挂 `TabLayoutMount` → `TabFloatsLayer` → 单面板标签的 floats 不渲染、用户看不到也点不到；
//   同族：`iconChoices.canOverrideIcon / collectInnerPanels` 只认 `tab.layout` 不认 floats。
//
// 修复：floats 语义独立于 layout（dissolve 保留 floats）。
//  · `TabGroupView.renderTabContent`：活动标签是单面板/复合且带 floats → 包一层
//    `[data-tab-floats-host]` + 挂 `TabFloatsLayer`；
//  · `FloatingRenderer` 非 nested 分支同样包一层 + 挂 `TabFloatsLayer`；
//  · `iconChoices.canOverrideIcon / collectInnerPanels` 认 floats。
//
// 验收见 .scratch/layout-system-fixes/issues/70-floats-only-tab-render.md 与 spec.md 的 Batch 34 节。

import { describe, it, expect, beforeEach, beforeAll, afterEach } from "vitest";
import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import LayoutRenderer from "./LayoutRenderer";
import { FloatingPanelView } from "./FloatingRenderer";
import { canOverrideIcon, collectIconChoices } from "./iconChoices";
import { registerPanel } from "../stores/panelRegistry";
import { resetLayout, setTree } from "../stores/layoutStore";
import type { LayoutNode, TabGroup, TabInstance, TabFloatingWindow } from "../types/layout";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  registerPanel({
    id: "ff-host", title: "ff-host", icon: "default", defaultView: "main",
    views: [{ id: "main", title: "ff-host", render: () => React.createElement("span", null, "FF_HOST_PANEL") }],
  });
  // 浮窗内层面板：不同图标（iconChoices 按图标去重，同图标只列一条）
  registerPanel({
    id: "ff-inner-a", title: "FF Inner A", icon: "files", defaultView: "main",
    views: [{ id: "main", title: "FF Inner A", render: () => React.createElement("span", null, "FF_INNER_A_CONTENT") }],
  });
  registerPanel({
    id: "ff-inner-b", title: "FF Inner B", icon: "terminal", defaultView: "main",
    views: [{ id: "main", title: "FF Inner B", render: () => React.createElement("span", null, "FF_INNER_B_CONTENT") }],
  });
});

const tab = (id: string, panelId: string, title = id): TabInstance => ({ id, panelId, title, icon: "default" });
/** 浮窗内层标签：icon 与注册面板一致（iconChoices 按图标去重 —— 两个都用 "default" 会并成一条）。 */
const innerTab = (id: string, panelId: string): TabInstance =>
  ({ id, panelId, title: id, icon: panelId === "ff-inner-a" ? "files" : "terminal" });

/** group 根 float：fg-group → ft-a(ff-inner-a) | ft-b(ff-inner-b)，active = ft-a。 */
const groupRootFloat = (over: Partial<TabFloatingWindow> = {}): TabFloatingWindow => ({
  type: "floating", id: "ff-fg-1", x: 0, y: 0, width: 300, height: 200, zIndex: 11,
  group: {
    type: "group", id: "ff-fg-group", activeTabId: "ft-a",
    tabs: [innerTab("ft-a", "ff-inner-a"), innerTab("ft-b", "ff-inner-b")],
  },
  ...over,
});

/** split 根 float：ff-fg-split → ff-fg-a(ft-a=ff-inner-a) | ff-fg-b(ft-b=ff-inner-b)。 */
const splitRootFloat = (over: Partial<TabFloatingWindow> = {}): TabFloatingWindow => ({
  type: "floating", id: "ff-fg-split-1", x: 0, y: 0, width: 400, height: 300, zIndex: 11,
  group: {
    type: "split", id: "ff-fg-split", direction: "horizontal", sizes: [50, 50],
    children: [
      { type: "group", id: "ff-fg-a", activeTabId: "ft-a", tabs: [innerTab("ft-a", "ff-inner-a")] },
      { type: "group", id: "ff-fg-b", activeTabId: "ft-b", tabs: [innerTab("ft-b", "ff-inner-b")] },
    ],
  } as unknown as TabGroup,
  ...over,
});

/** 主树：outer-g → host-tab（单面板、无 layout、带 floats）+ plain-tab。 */
function floatsOnlyTree(floats: TabFloatingWindow[]): LayoutNode {
  const host: TabInstance = {
    id: "ff-host-tab", panelId: "ff-host", title: "Host", icon: "default",
    ...(floats.length ? { floats } : {}),
  };
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "ff-outer-g", activeTabId: "ff-host-tab",
      tabs: [host, tab("ff-plain-tab", "ff-inner-b", "Plain")],
    }],
  } as LayoutNode;
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  resetLayout();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

// ════════════════════════════════════════════════════════════════════════
//  票 70 — TabGroupView：单面板 / 复合标签（无 layout）也要渲染 floats 层
// ════════════════════════════════════════════════════════════════════════

describe("票 70 — TabGroupView：单面板标签带 floats（无 layout）", () => {
  it("group 根 float → 渲染 [data-tab-floats-layer] 与浮窗内容（含 data-tab-floats-host 宿主）", () => {
    setTree(floatsOnlyTree([groupRootFloat()]));
    act(() => { root.render(<LayoutRenderer />); });

    const layer = container.querySelector('[data-tab-floats-layer="ff-host-tab"]') as HTMLElement | null;
    expect(layer).not.toBeNull();
    const hostWrapper = container.querySelector("[data-tab-floats-host]") as HTMLElement | null;
    expect(hostWrapper).not.toBeNull();
    expect(hostWrapper!.contains(layer!)).toBe(true);
    // 浮窗本体与浮窗里的面板内容都渲染出来
    expect(container.querySelector('[data-floating-id="ff-fg-1"]')).not.toBeNull();
    const html = container.innerHTML;
    expect(html).toContain("FF_INNER_A_CONTENT");
    // 宿主标签自己的面板内容也在（floats 覆盖在其上）
    expect(html).toContain("FF_HOST_PANEL");
  });

  it("split 根 float → 同样渲染 floats 层与浮窗内两个子组", () => {
    setTree(floatsOnlyTree([splitRootFloat()]));
    act(() => { root.render(<LayoutRenderer />); });

    expect(container.querySelector('[data-tab-floats-layer="ff-host-tab"]')).not.toBeNull();
    expect(container.querySelector('[data-floating-id="ff-fg-split-1"]')).not.toBeNull();
    const html = container.innerHTML;
    expect(html).toContain("FF_INNER_A_CONTENT");
    expect(html).toContain("FF_INNER_B_CONTENT");
  });

  it("最小化的 floats-only 浮窗 → 渲染 [data-tab-float-minimized] 还原入口", () => {
    setTree(floatsOnlyTree([groupRootFloat({ minimized: true })]));
    act(() => { root.render(<LayoutRenderer />); });

    expect(container.querySelector('[data-tab-float-minimized="ff-fg-1"]')).not.toBeNull();
  });

  it("复合标签（children）带 floats 也渲染 floats 层", () => {
    const compound: TabInstance = {
      id: "ff-cmp-tab", panelId: "", title: "compound",
      children: [tab("ff-c1", "ff-inner-a"), tab("ff-c2", "ff-inner-b")],
      activeChildId: "ff-c1",
      floats: [groupRootFloat()],
    } as unknown as TabInstance;
    setTree({
      type: "split", id: "root", direction: "horizontal", sizes: [100],
      children: [{ type: "group", id: "ff-outer-g", activeTabId: "ff-cmp-tab", tabs: [compound] }],
    } as LayoutNode);
    act(() => { root.render(<LayoutRenderer />); });

    expect(container.querySelector('[data-tab-floats-layer="ff-cmp-tab"]')).not.toBeNull();
    expect(container.querySelector('[data-floating-id="ff-fg-1"]')).not.toBeNull();
    expect(container.innerHTML).toContain("FF_INNER_A_CONTENT");
  });
});

describe("票 70 — 对照：无 floats 标签不出现 floats 层（不回归）", () => {
  it("单面板标签无 floats → 无 [data-tab-floats-layer] / 无 [data-tab-floats-host]", () => {
    setTree(floatsOnlyTree([]));
    act(() => { root.render(<LayoutRenderer />); });

    expect(container.querySelector("[data-tab-floats-layer]")).toBeNull();
    expect(container.querySelector("[data-tab-floats-host]")).toBeNull();
    expect(container.innerHTML).toContain("FF_HOST_PANEL");
  });

  it("带 layout 的标签（nested）→ 仍走 TabLayoutMount 那条（不重复挂第二层 floats）", () => {
    const host: TabInstance = {
      id: "ff-host-tab", panelId: "ff-host", title: "Host", icon: "default",
      layout: { type: "group", id: "ff-inner-g", activeTabId: "ff-ia", tabs: [tab("ff-ia", "ff-inner-a")] },
      floats: [groupRootFloat()],
    } as unknown as TabInstance;
    setTree({
      type: "split", id: "root", direction: "horizontal", sizes: [100],
      children: [{ type: "group", id: "ff-outer-g", activeTabId: "ff-host-tab", tabs: [host] }],
    } as LayoutNode);
    act(() => { root.render(<LayoutRenderer />); });

    // TabLayoutMount 里的那一层（唯一一份：contentRender 不生成 singleWithFloats 分支）
    const layers = container.querySelectorAll('[data-tab-floats-layer="ff-host-tab"]');
    expect(layers).toHaveLength(1);
    expect(container.querySelector("[data-tab-floats-host]")).toBeNull();
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 70 — FloatingRenderer 非 nested 分支
// ════════════════════════════════════════════════════════════════════════

describe("票 70 — FloatingPanelView 非 nested 活动标签带 floats 也渲染 floats 层", () => {
  function renderPanel(panel: TabFloatingWindow) {
    act(() => {
      root.render(
        <FloatingPanelView
          panel={panel}
          anchor="container"
          containerSize={{ width: 600, height: 400 }}
          onUpdate={() => {}}
          onClose={() => {}}
          onMinimize={() => {}}
        />,
      );
    });
  }

  it("浮窗外层组活动标签为单面板 + 带 floats → 出现 data-tab-floats-layer 与内层浮窗", () => {
    const innerFloat = groupRootFloat();
    // 外层浮窗（ff-fg-outer）的活动标签 ff-host-tab 带 floats（innerFloat）
    const panel: TabFloatingWindow = {
      type: "floating", id: "ff-fg-outer", x: 0, y: 0, width: 500, height: 400, zIndex: 10,
      group: {
        type: "group", id: "ff-outer-window-group", activeTabId: "ff-host-tab",
        tabs: [{
          id: "ff-host-tab", panelId: "ff-host", title: "Host", icon: "default",
          floats: [innerFloat],
        } as unknown as TabInstance],
      },
    };
    renderPanel(panel);

    const layer = container.querySelector('[data-tab-floats-layer="ff-host-tab"]') as HTMLElement | null;
    expect(layer).not.toBeNull();
    expect(container.querySelector("[data-tab-floats-host]")).not.toBeNull();
    expect(container.querySelector('[data-floating-id="ff-fg-1"]')).not.toBeNull();
    const html = container.innerHTML;
    expect(html).toContain("FF_HOST_PANEL");
    expect(html).toContain("FF_INNER_A_CONTENT");
  });

  it("对照：非 nested 活动标签无 floats → 无 data-tab-floats-layer", () => {
    const panel: TabFloatingWindow = {
      type: "floating", id: "ff-fg-outer2", x: 0, y: 0, width: 500, height: 400, zIndex: 10,
      group: {
        type: "group", id: "ff-outer-window-group2", activeTabId: "ff-host-tab",
        tabs: [{
          id: "ff-host-tab", panelId: "ff-host", title: "Host", icon: "default",
        } as TabInstance],
      },
    };
    renderPanel(panel);

    expect(container.querySelector("[data-tab-floats-layer]")).toBeNull();
    expect(container.querySelector("[data-tab-floats-host]")).toBeNull();
    expect(container.innerHTML).toContain("FF_HOST_PANEL");
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 70 — iconChoices 认 floats
// ════════════════════════════════════════════════════════════════════════

describe("票 70 — iconChoices.canOverrideIcon / collectInnerPanels 认 floats", () => {
  const floatsOnlyTab = (floats: TabFloatingWindow[]): TabInstance => ({
    id: "ff-t", panelId: "ff-host", title: "host", icon: "default", floats,
  });

  it("canOverrideIcon：floats-only（无 layout / 无 children）→ true", () => {
    expect(canOverrideIcon(floatsOnlyTab([groupRootFloat()]))).toBe(true);
    expect(canOverrideIcon(floatsOnlyTab([splitRootFloat()]))).toBe(true);
  });

  it("canOverrideIcon：对照 — 无 layout / 无 children / 无 floats → false；floats=[] → false", () => {
    expect(canOverrideIcon({ id: "x", panelId: "ff-host", title: "x" })).toBe(false);
    expect(canOverrideIcon(floatsOnlyTab([]))).toBe(false);
  });

  it("collectIconChoices().inner 含 floats（group 根）里的内层面板", () => {
    const c = collectIconChoices(floatsOnlyTab([groupRootFloat()]));
    expect(c.inner.map((x) => x.label)).toEqual(["FF Inner A", "FF Inner B"]);
  });

  it("collectIconChoices().inner 含 floats（split 根）里递归的两个子组面板", () => {
    const c = collectIconChoices(floatsOnlyTab([splitRootFloat()]));
    expect(c.inner.map((x) => x.label)).toEqual(["FF Inner A", "FF Inner B"]);
  });

  it("collectIconChoices().inner：与外层同 panelId 的那份跳过（与 layout 同一规则）", () => {
    const selfCopy: TabFloatingWindow = {
      type: "floating", id: "ff-self", x: 0, y: 0, width: 200, height: 150, zIndex: 11,
      group: {
        type: "group", id: "ff-self-group", activeTabId: "sc",
        tabs: [{ id: "sc", panelId: "ff-host", title: "self", icon: "default" }],
      },
    };
    expect(collectIconChoices(floatsOnlyTab([selfCopy])).inner).toHaveLength(0);
  });

  it("对照：既无 layout 也无 floats 的标签 → inner 为空", () => {
    expect(collectIconChoices({ id: "x", panelId: "ff-host", title: "x" }).inner).toHaveLength(0);
  });
});
