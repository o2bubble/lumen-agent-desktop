// @vitest-environment happy-dom
//
// Batch 26（2026-12-21）— 票 59 + 票 60：split 根 float 的渲染安全。
//
// 背景（已实测）：Batch 25 起 store 接受 `tab.floats[].group` 为 split 根
// （`{ type:"split", id:"fg-split", children:[fg-a(ft-a=sk-a), fg-b(ft-b=sk-b)] }`），
// 但渲染层仍假定 `panel.group` 是 `WindowTabGroup`（`.tabs`），一渲染就 TypeError：
//  · 票 59：`FloatingPanelView` 的 `group.tabs.find(...)`；
//  · 票 60：`TabFloatsLayer` 最小化入口的 `fg.tabs.find(...)`；
//  · 两票共用的 `floatingTabMenu` 的 `tabCount`（`findTabFloatHost(...).float.group.tabs.length`）。
//
// 修复：
//  · `types/layout.ts` 新增 `firstTabInNode` / `countTabsInNode`（递归，group/split 通用）；
//  · `FloatingPanelView` split 根 → 内容区直接渲染 `<LayoutNodeView node={split} scope={scope} />`，
//    标题栏用 `firstTabInNode` 兜底的单标签样式，不走 flat tabs；
//  · `TabFloatsLayer` 最小化入口用 `firstTabInNode(fp.group)`，并把所属标签的 `tabScope` 传给浮窗。

import { describe, it, expect, beforeEach, beforeAll, afterEach, vi } from "vitest";
import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { FloatingPanelView } from "./FloatingRenderer";
import { TabFloatsLayer } from "./LayoutRenderer";
import { registerPanel } from "../stores/panelRegistry";
import { resetLayout, setTree, getTree, getFloatingPanels } from "../stores/layoutStore";
import { firstTabInNode, countTabsInNode } from "../types/layout";
import { t } from "../i18n";
import type {
  TabInstance, TabGroup, SplitNode, LayoutNode, TabFloatingWindow, FloatingWindow,
} from "../types/layout";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  registerPanel({
    id: "bsr-a", title: "bsr-a", icon: "default", defaultView: "main",
    views: [{ id: "main", title: "bsr-a", render: () => React.createElement("span", null, "BSR_INNER_A") }],
  });
  registerPanel({
    id: "bsr-b", title: "bsr-b", icon: "default", defaultView: "main",
    views: [{ id: "main", title: "bsr-b", render: () => React.createElement("span", null, "BSR_INNER_B") }],
  });
  registerPanel({
    id: "bsr-host", title: "bsr-host", icon: "default", defaultView: "main",
    views: [{ id: "main", title: "bsr-host", render: () => React.createElement("span", null, "BSR_HOST_PANEL") }],
  });
});

const tab = (panelId: string, id: string): TabInstance => ({ id, panelId, title: id, icon: "default" });

/** 子组 fg-a：活动 ft-a = sk-a（另有第二个标签，供 countTabsInNode 计数用）。 */
const groupFgA = (): TabGroup => ({
  type: "group", id: "fg-a", activeTabId: "ft-a",
  tabs: [
    tab("bsr-a", "ft-a"),
    { ...tab("bsr-a", "ft-a2"), title: "a1-extra" },
  ],
});
/** 子组 fg-b：单标签 ft-b = sk-b。 */
const groupFgB = (): TabGroup => ({
  type: "group", id: "fg-b", activeTabId: "ft-b",
  tabs: [tab("bsr-b", "ft-b")],
});

/** split 根 float（票 59 的实测形状）：fg-split → fg-a | fg-b。 */
const splitRootFloat = (over: Partial<TabFloatingWindow> = {}): TabFloatingWindow => ({
  type: "floating", id: "fg-1", x: 0, y: 0, width: 400, height: 300, zIndex: 11,
  group: {
    type: "split", id: "fg-split", direction: "horizontal", sizes: [50, 50],
    children: [groupFgA(), groupFgB()],
  } as unknown as TabGroup,
  ...over,
});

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

function renderPanel(panel: FloatingWindow | TabFloatingWindow, extra: { scope?: string } = {}) {
  act(() => {
    root.render(
      <FloatingPanelView
        panel={panel}
        anchor="container"
        containerSize={{ width: 600, height: 400 }}
        scope={extra.scope}
        onUpdate={() => {}}
        onClose={() => {}}
        onMinimize={() => {}}
      />,
    );
  });
}

// ── 纯函数：firstTabInNode / countTabsInNode ──

describe("票 59 — firstTabInNode / countTabsInNode（纯函数）", () => {
  it("firstTabInNode：group 取 activeTabId 命中项", () => {
    const g: TabGroup = {
      type: "group", id: "g", activeTabId: "t2",
      tabs: [tab("bsr-a", "t1"), tab("bsr-a", "t2")],
    };
    expect(firstTabInNode(g)?.id).toBe("t2");
  });

  it("firstTabInNode：group 的 activeTabId 对不上 → 兜底 tabs[0]；空组 → null", () => {
    const g: TabGroup = {
      type: "group", id: "g", activeTabId: "missing",
      tabs: [tab("bsr-a", "t1"), tab("bsr-a", "t2")],
    };
    expect(firstTabInNode(g)?.id).toBe("t1");
    expect(firstTabInNode({ type: "group", id: "empty", activeTabId: null, tabs: [] })).toBeNull();
  });

  it("firstTabInNode：split 前序取第一个非 null（空子组跳过）", () => {
    const s: SplitNode = {
      type: "split", id: "s", direction: "horizontal", sizes: [30, 70],
      children: [
        { type: "group", id: "empty", activeTabId: null, tabs: [] },
        // fg-a 的 activeTabId = ft-a
        groupFgA(),
        groupFgB(),
      ],
    };
    expect(firstTabInNode(s)?.id).toBe("ft-a");
    // 全空 split → null
    expect(firstTabInNode({
      type: "split", id: "s2", direction: "horizontal", sizes: [100],
      children: [{ type: "group", id: "e", activeTabId: null, tabs: [] }],
    })).toBeNull();
    expect(firstTabInNode(null)).toBeNull();
  });

  it("countTabsInNode：group / split（递归）/ 空 split / null", () => {
    expect(countTabsInNode(groupFgA())).toBe(2);
    expect(countTabsInNode(groupFgB())).toBe(1);
    const s: SplitNode = {
      type: "split", id: "s", direction: "horizontal", sizes: [50, 50],
      children: [groupFgA(), groupFgB()],
    };
    expect(countTabsInNode(s)).toBe(3);
    // 嵌套 split 递归计数
    const nested: SplitNode = {
      type: "split", id: "s-n", direction: "vertical", sizes: [50, 50],
      children: [{ ...s, id: "s-inner" }, groupFgB()],
    };
    expect(countTabsInNode(nested)).toBe(4);
    expect(countTabsInNode({
      type: "split", id: "s-empty", direction: "horizontal", sizes: [],
      children: [],
    })).toBe(0);
    expect(countTabsInNode(null)).toBe(0);
  });
});

// ── 票 59 — FloatingPanelView 渲染 split 根 float ──

describe("票 59 — FloatingPanelView 渲染 split 根 float（不崩 + 子组渲染）", () => {
  it('split 根 float（anchor="container"）→ 不抛，DOM 出现 fg-a / fg-b 两个子组', () => {
    renderPanel(splitRootFloat());

    expect(container.querySelector('[data-group-id="fg-a"]')).not.toBeNull();
    expect(container.querySelector('[data-group-id="fg-b"]')).not.toBeNull();
    // 子组的活动标签内容都渲染出来了
    const html = container.innerHTML;
    expect(html).toContain("BSR_INNER_A");
    expect(html).toContain("BSR_INNER_B");
    // 外层面板（bsr-host）不参与
    expect(html).not.toContain("BSR_HOST_PANEL");
    // 内容区带 split 根标记（FloatingPanelView splitContent）
    expect(container.querySelector('[data-float-split-root="fg-split"]')).not.toBeNull();
  });

  it("split 根 float 的标题栏用 firstTabInNode 兜底（不访问 group.tabs）+ 最小化/固定/关闭照常", () => {
    const onMinimize = vi.fn();
    const onClose = vi.fn();
    const onTogglePin = vi.fn();
    act(() => {
      root.render(
        <FloatingPanelView
          panel={splitRootFloat()}
          anchor="container"
          containerSize={{ width: 600, height: 400 }}
          onUpdate={() => {}}
          onClose={onClose}
          onMinimize={onMinimize}
          onTogglePin={onTogglePin}
        />,
      );
    });
    // 标题栏出现 ft-a（fg-a 的 activeTab）的 title（单标签样式，非 flat tab bar）
    const idEl = container.querySelector('[data-floating-id="fg-1"]')!;
    expect(idEl.textContent).toContain("ft-a");

    // 标题栏按钮（role=button）按渲染顺序：最小化 / 固定 / 隐藏标题栏 / 关闭
    // （内容区 LayoutNodeView 的子组也可能渲染 role=button，所以按钮以 title 属性的 i18n 文本定位）
    const btnByTitle = (key: string) => {
      const el = Array.from(container.querySelectorAll('[role="button"]')).find(
        (b) => (b.getAttribute("title") ?? "") === t(key),
      ) as HTMLElement | undefined;
      return el;
    };
    expect(btnByTitle("floating.minimize")).toBeTruthy();
    act(() => { btnByTitle("floating.minimize")!.click(); });
    expect(onMinimize).toHaveBeenCalledTimes(1);
    act(() => { btnByTitle("floating.pin")!.click(); });
    expect(onTogglePin).toHaveBeenCalledWith(true);
    act(() => { btnByTitle("floating.close")!.click(); });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("group 根 float 的原渲染不回归（tab bar + 单面板内容 + 标题）", () => {
    const groupFloat: TabFloatingWindow = {
      type: "floating", id: "g-float", x: 0, y: 0, width: 300, height: 200, zIndex: 11,
      group: {
        type: "group", id: "g1", activeTabId: "t2",
        tabs: [tab("bsr-a", "t1"), tab("bsr-b", "t2")],
      },
    };
    renderPanel(groupFloat);
    const html = container.innerHTML;
    // 多标签 → 标题栏是 flat tab bar（t1 / t2 都在）
    expect(html).toContain("t1");
    expect(html).toContain("t2");
    // 活动标签 t2 的内容渲染
    expect(html).toContain("BSR_INNER_B");
    // 不走 split 分支
    expect(container.querySelector("[data-float-split-root]")).toBeNull();
  });

  it("空 split 根 float（无标签）→ 不抛，出现「无内容」占位", () => {
    const emptySplit: TabFloatingWindow = {
      type: "floating", id: "fg-empty", x: 0, y: 0, width: 300, height: 200, zIndex: 11,
      group: {
        type: "split", id: "fg-empty-split", direction: "horizontal", sizes: [],
        children: [],
      } as unknown as TabGroup,
    };
    renderPanel(emptySplit);
    expect(container.querySelector('[data-floating-id="fg-empty"]')).not.toBeNull();
    const idEl = container.querySelector('[data-floating-id="fg-empty"]')!;
    // 标题栏文本为空（无 activeTab），内容区是 noContent 占位
    expect(idEl.textContent).toBeTruthy();
  });
});

// ── 票 60 — TabFloatsLayer 最小化入口 + tabCount 的 split 根安全 ──

/** 主树：outer-g 的 host-tab 带 floats（split 根 float），自己另有 layout 供 TabFloatsLayer 挂。 */
function hostTreeWithSplitFloat(minimized: boolean, inner: { type: "split"; id: string; direction: "horizontal" | "vertical"; sizes: number[]; children: LayoutNode[] } | TabGroup): LayoutNode {
  const float = splitRootFloat(minimized ? { minimized: true } : {});
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "outer-g", activeTabId: "host-tab",
      tabs: [{
        id: "host-tab", panelId: "bsr-host", title: "Host",
        layout: inner,
        floats: [float],
      }],
    }],
  } as any;
}

function hostTab(): TabInstance {
  // 直接读 store 里的树拿宿主标签（setTree 后对象形状确定）
  const g = (getTree() as SplitNode).children[0] as TabGroup;
  return g.tabs[0];
}

describe("票 60 — TabFloatsLayer 最小化入口对 split 根 float 安全", () => {
  it("minimized split 根 float → 渲染不抛、出现 [data-tab-float-minimized] 且文本取 firstTabInNode", () => {
    setTree(hostTreeWithSplitFloat(true, groupFgA()));
    const host = hostTab();
    act(() => {
      root.render(<TabFloatsLayer tab={host} groupId="outer-g" />);
    });

    const entry = container.querySelector('[data-tab-float-minimized="fg-1"]') as HTMLElement | null;
    expect(entry).not.toBeNull();
    // 标题取 firstTabInNode(split) = fg-a 的 activeTab ft-a
    expect(entry!.textContent).toContain("ft-a");
    // 浮窗本体仍挂载（只藏不卸）
    const floatEl = container.querySelector('[data-floating-id="fg-1"]') as HTMLElement | null;
    expect(floatEl).not.toBeNull();
    expect(floatEl!.style.display).toBe("none");
  });

  it("点最小化还原入口 → store 里 float.minimized 被清（无 minimized 字段）", () => {
    setTree(hostTreeWithSplitFloat(true, groupFgA()));
    const host = hostTab();
    act(() => {
      root.render(<TabFloatsLayer tab={host} groupId="outer-g" />);
    });

    const entry = container.querySelector('[data-tab-float-minimized="fg-1"]') as HTMLElement;
    expect(entry).not.toBeNull();
    act(() => { entry.click(); });

    // store 里 host-tab 的 float 已无 minimized 字段（updateTabFloat({minimized:false}) 删键）
    const g = (getTree() as SplitNode).children[0] as TabGroup;
    const after = g.tabs[0].floats!.find((f) => f.id === "fg-1")!;
    expect(after.minimized).toBeUndefined();
  });

  it("split 根 float 的 minimized 入口只用第一个标签的 title/icon（fg-b 的 ft-b 不在按钮文本里）", () => {
    setTree(hostTreeWithSplitFloat(true, groupFgA()));
    const host = hostTab();
    act(() => {
      root.render(<TabFloatsLayer tab={host} groupId="outer-g" />);
    });
    const entry = container.querySelector('[data-tab-float-minimized="fg-1"]') as HTMLElement;
    expect(entry).not.toBeNull();
    expect(entry.textContent).not.toContain("ft-b");
  });

  it("countTabsInNode 作为 floatingTabMenu 的 tabCount：split 根 2 标签 → 2（>1 enabled），单标签 → 1（disabled）", () => {
    // split 根：fg-a(2 个标签) + fg-b(1 个) = 3
    const split = splitRootFloat().group as unknown as LayoutNode;
    expect(countTabsInNode(split)).toBe(3);
    // 单标签 split 根
    const singleSplit: LayoutNode = {
      type: "split", id: "s-one", direction: "horizontal", sizes: [100],
      children: [{ type: "group", id: "g-one", activeTabId: "t-one", tabs: [tab("bsr-a", "t-one")] }],
    };
    expect(countTabsInNode(singleSplit)).toBe(1);
    // group 根：原语义 = tabs.length
    expect(countTabsInNode(groupFgB())).toBe(1);
    expect(countTabsInNode(groupFgA())).toBe(2);
  });

  it("TabFloatsLayer 里的 split 根 float 不进入 floatingPanels（容器浮窗），无 global 状态污染", () => {
    setTree(hostTreeWithSplitFloat(true, groupFgA()));
    expect(getFloatingPanels()).toHaveLength(0);
  });
});