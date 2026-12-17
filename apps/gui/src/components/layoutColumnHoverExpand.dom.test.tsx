// @vitest-environment happy-dom
//
// 折叠的侧边栏（连带收起外层包装列）悬停展开。
//
// 背景（用户实测）：工作区里 sidebar-left 开了「悬停展开」，但它折叠时外层
// sidebar-column 也被连带收起（activity 组的既有行为）—— 列由 CollapsedColumnBar
// 渲染、组藏在 display:none 的子树里，悬停事件挂在组上永远收不到，悬停不展开。
//
// 现在 SplitView 在折叠包装列上挂监听（300ms 延时），以 hoverExpandTargetId
// 找到列里那个开了悬停展开的组，用它的 id 驱动展开；移开立即收回。

import { describe, it, expect, beforeEach, beforeAll, afterEach, vi } from "vitest";
import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import LayoutRenderer, { hoverExpandTargetId, HOVER_EXPAND_DELAY_MS, HOVER_COLLAPSE_DELAY_MS, setHoverOpenGroup } from "./LayoutRenderer";
import { registerPanel } from "../stores/panelRegistry";
import { setTree, resetLayout } from "../stores/layoutStore";
import { layoutMode } from "../stores/layoutMode";
import type { LayoutNode, TabGroup, TabInstance } from "../types/layout";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let mounts = 0;
function Probe() {
  React.useEffect(() => { mounts += 1; return () => { mounts -= 1; }; }, []);
  return <span>PROBE</span>;
}

beforeAll(() => {
  registerPanel({
    id: "hp-probe", title: "hp", icon: "default", defaultView: "main",
    views: [{ id: "main", title: "hp", render: () => <Probe /> }],
  });
  registerPanel({
    id: "hp-sibling", title: "sib", icon: "default", defaultView: "main",
    views: [{ id: "main", title: "sib", render: () => React.createElement("span", null, "SIB") }],
  });
});

const tab = (id: string, panelId = "hp-probe"): TabInstance =>
  ({ id, panelId, title: id, icon: "default" });

/** 用户实际布局的缩影：横向根 → 纵向侧栏列（已连带收起）→ activity 组（折叠+悬停展开）。 */
function userLikeTree(opts: { hover: boolean }): LayoutNode {
  const sidebarLeft: TabGroup = {
    type: "group", id: "sidebar-left", tabStyle: "activity",
    visibility: "collapsed", activeTabId: "a",
    tabs: [tab("a"), tab("b", "hp-sibling")],
    ...(opts.hover ? { hoverExpand: true } : {}),
  };
  const sidebarBottom: TabGroup = {
    type: "group", id: "sidebar-bottom", activeTabId: "c", tabs: [tab("c", "hp-sibling")],
  };
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [20, 80],
    children: [
      {
        type: "split", id: "sidebar-column", direction: "vertical", sizes: [70, 30],
        visibility: "collapsed",
        children: [sidebarLeft, sidebarBottom],
      },
      { type: "group", id: "center", activeTabId: "d", tabs: [tab("d", "hp-sibling")] },
    ],
  };
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  mounts = 0;
  resetLayout();
  layoutMode.set(false);
  setHoverOpenGroup(null);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  setHoverOpenGroup(null);
  vi.useRealTimers();
});

const groupEl = () => container.querySelector('[data-group-id="sidebar-left"]') as HTMLElement | null;
const contentEl = () => container.querySelector('[data-group-id="sidebar-left"] [data-tab-content]') as HTMLElement | null;

/** 折叠包装列元素：组祖先里 flex 为 `0 0 auto` 的那个（就是挂监听、管尺寸的 div）。 */
function collapsedColumnWrapper(): HTMLElement {
  let el: HTMLElement | null = groupEl()!.parentElement;
  while (el && el !== container) {
    if ((el.style?.flex ?? "").startsWith("0 0 auto")) return el;
    el = el.parentElement;
  }
  throw new Error("找不到折叠的包装列");
}

function fireMouseover(el: Element) {
  act(() => { el.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, cancelable: true })); });
}
function fireMouseout(el: Element) {
  act(() => {
    el.dispatchEvent(new MouseEvent("mouseout", {
      bubbles: true, cancelable: true, relatedTarget: document.body,
    }));
  });
}

describe("hoverExpandTargetId —— 折叠包装列里的悬停目标", () => {
  it("找到列里「折叠 + 开了悬停展开」的组", () => {
    const col = (userLikeTree({ hover: true }) as any).children[0] as LayoutNode;
    expect(hoverExpandTargetId(col)).toBe("sidebar-left");
  });

  it("没开悬停展开 → null", () => {
    const col = (userLikeTree({ hover: false }) as any).children[0] as LayoutNode;
    expect(hoverExpandTargetId(col)).toBeNull();
  });

  it("组是展开态（不是折叠）→ null（悬停展开只对折叠组有意义）", () => {
    const tree = userLikeTree({ hover: true }) as any;
    tree.children[0].children[0].visibility = "expanded";
    expect(hoverExpandTargetId(tree.children[0])).toBeNull();
  });

  it("标签**内部布局**里的折叠悬停组不算 —— 否则鼠标悬在整块区域上就误展开", () => {
    // 中心列：一个普通组，里面是「自带内部布局」的标签；内部布局里有个
    // 折叠 + 悬停展开的组（用户布局里真实的「计划 | 子代理」）。
    const innerCollapsed: TabGroup = {
      type: "group", id: "inner-plan", visibility: "collapsed", hoverExpand: true,
      activeTabId: "p", tabs: [tab("p")],
    };
    const host: TabInstance = {
      id: "h1", panelId: "hp-sibling", title: "host", icon: "default",
      layout: {
        type: "split", id: "inner-split", direction: "vertical", sizes: [70, 30],
        children: [
          { type: "group", id: "inner-top", activeTabId: "q", tabs: [tab("q", "hp-sibling")] },
          innerCollapsed,
        ],
      },
    };
    const centerColumn = {
      type: "split", id: "center-column", direction: "vertical", sizes: [100],
      children: [{ type: "group", id: "editor", activeTabId: "h1", tabs: [host] }],
    } as LayoutNode;
    expect(hoverExpandTargetId(centerColumn)).toBeNull();
  });

  it("activity-bottom（底栏）没开悬停展开 → null（即使别的组开了）", () => {
    const tree = {
      type: "split", id: "col", direction: "vertical", sizes: [100],
      children: [{
        type: "group", id: "bottom-panel", tabStyle: "activity-bottom",
        activeTabId: "z", tabs: [tab("z")],
      }],
    } as LayoutNode;
    expect(hoverExpandTargetId(tree)).toBeNull();
  });
});

describe("折叠侧边栏：悬停展开 / 移开收回（真 DOM）", () => {
  it("悬停 300ms → 展开（列拿回比例、组露出内容）；移开 → 立即收回；面板始终挂载", () => {
    vi.useFakeTimers();
    act(() => setTree(userLikeTree({ hover: true })));
    act(() => { root.render(<LayoutRenderer />); });

    // 初态：列折叠 —— 子树 display:none，组没有内容可见
    expect(groupEl()).not.toBeNull();
    const groupBefore = groupEl();
    expect(contentEl()!.style.display).toBe("none");
    expect(mounts).toBe(1);

    const wrapper = collapsedColumnWrapper();
    expect(wrapper.style.flex).toBe("0 0 auto");
    const barTarget = wrapper.firstElementChild ?? wrapper;

    // 悬停：不到 300ms 不展开
    fireMouseover(barTarget);
    act(() => { vi.advanceTimersByTime(HOVER_EXPAND_DELAY_MS - 50); });
    expect(contentEl()!.style.display).toBe("none");

    // 满 300ms → 展开：组按正常比例渲染出内容
    act(() => { vi.advanceTimersByTime(50); });
    expect(groupEl()).toBe(groupBefore);            // 没有重挂
    expect(contentEl()!.style.display).not.toBe("none");
    expect(groupEl()!.hasAttribute("data-collapsed-strip")).toBe(false);
    expect(mounts).toBe(1);
    // 列 wrapper 拿回了分配比例（不是 flex:0 0 auto）
    expect(wrapper.isConnected).toBe(true);
    expect(wrapper.style.flex).toContain("0 1");

    // 移开 → 1.5s 宽限期后收回（用户要求：给菜单/对话框留反应时间）
    fireMouseout(barTarget);
    act(() => { vi.advanceTimersByTime(HOVER_COLLAPSE_DELAY_MS - 1); });
    expect(contentEl()!.style.display).not.toBe("none");
    act(() => { vi.advanceTimersByTime(1); });
    expect(contentEl()!.style.display).toBe("none");
    expect(groupEl()).toBe(groupBefore);
    expect(mounts).toBe(1);
  });

  it("没开悬停展开的列：悬停不会展开", () => {
    vi.useFakeTimers();
    act(() => setTree(userLikeTree({ hover: false })));
    act(() => { root.render(<LayoutRenderer />); });

    const wrapper = collapsedColumnWrapper();
    fireMouseover(wrapper.firstElementChild ?? wrapper);
    act(() => { vi.advanceTimersByTime(HOVER_EXPAND_DELAY_MS * 2); });
    expect(contentEl()!.style.display).toBe("none");
  });
});
