// @vitest-environment happy-dom
//
// activity bar 与 tab bar 的**统一**交互状态机（真 DOM + 假定时器）。
//
// 2026-12-09 用户实测的两个问题：
//  1. 底边栏只开「悬停展开」的组：有时自己隐藏、有时又不隐藏。
//     根因：activity 分支只在「折叠」时挂 onMouseEnter/Leave，悬停展开后监听被
//     卸掉 —— 移开鼠标永远收不回来。
//  2. 点击 activity bar 上的活动图标：有时不收回。
//     根因：IconBtn 按**持久**折叠态判断，悬停预览（持久折叠 + 临时展开）下点击
//     会把组翻成持久展开 —— 看起来就是「点了不收」。
//
// 统一后的语义（两种样式共用）：
//   · 内容未显示 → 点任意项 = 激活 + 展开
//   · 内容已显示 → 点非活动项 = 只切换
//   · 内容已显示 → 点活动项 = 收起（悬停预览态 = 收回预览，并抑制悬停直到移开）

import { describe, it, expect, beforeEach, beforeAll, afterEach, vi } from "vitest";
import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import LayoutRenderer, {
  HOVER_EXPAND_DELAY_MS, HOVER_COLLAPSE_DELAY_MS, setHoverOpenGroup, clearHoverSuppression,
  setHoverPinnedGroup, setHoverFocusGroup,
} from "./LayoutRenderer";
import { registerPanel } from "../stores/panelRegistry";
import { setTree, resetLayout, findGroup, getTree, toggleGroupCollapse } from "../stores/layoutStore";
import type { LayoutNode, TabGroup, TabInstance } from "../types/layout";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  for (const id of ["bp-a", "bp-b", "bp-sib"]) {
    registerPanel({
      id, title: id, icon: "default", defaultView: "main",
      views: [{ id: "main", title: id, render: () => React.createElement("span", null, `CONTENT_${id}`) }],
    });
  }
});

const tab = (panelId: string, id = `t-${panelId}`): TabInstance =>
  ({ id, panelId, title: id, icon: "default" });

/** 被测组 g + 一个兄弟组（保证 g 折叠时有兄弟接空间，不触发「折叠上移」）。 */
function treeWith(g: TabGroup): LayoutNode {
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [30, 70],
    children: [g, { type: "group", id: "sib", activeTabId: "ts", tabs: [tab("bp-sib", "ts")] }],
  };
}

const activityGroup = (opts: { collapsed?: boolean; hover?: boolean } = {}): TabGroup => ({
  type: "group", id: "g", tabStyle: "activity", activeTabId: "t-bp-a",
  tabs: [tab("bp-a", "t-bp-a"), tab("bp-b", "t-bp-b")],
  ...(opts.collapsed ? { visibility: "collapsed" as const } : {}),
  ...(opts.hover ? { hoverExpand: true as const } : {}),
});

const tabsGroup = (opts: { collapsed?: boolean; hover?: boolean } = {}): TabGroup => ({
  type: "group", id: "g", activeTabId: "t-bp-a",
  tabs: [tab("bp-a", "t-bp-a"), tab("bp-b", "t-bp-b")],
  ...(opts.collapsed ? { visibility: "collapsed" as const } : {}),
  ...(opts.hover ? { hoverExpand: true as const } : {}),
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  resetLayout();
  setHoverOpenGroup(null);
  vi.useFakeTimers();
  // happy-dom 里元素尺寸恒为 0 —— 图标条会按「放不下」把第二个图标塞进 … 菜单，
  // 测不到。给个足够大的高度，让所有图标都直接渲染。
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 400 });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 800 });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  setHoverOpenGroup(null);
  clearHoverSuppression("g");
  setHoverPinnedGroup(null);
  setHoverFocusGroup(null);
  vi.useRealTimers();
});

const groupEl = () => container.querySelector('[data-group-id="g"]') as HTMLElement | null;
const groupOf = (id: string) => findGroup(getTree(), id)!;
const isCollapsedStrip = () => groupEl()?.hasAttribute("data-collapsed-strip") === true;
const tabItem = (title: string) =>
  container.querySelector(`[data-group-id="g"] [title="${title}"]`) as HTMLElement | null;
const contentVisible = () => {
  const c = container.querySelector('[data-group-id="g"] [data-tab-content]') as HTMLElement | null;
  return !!c && c.style.display !== "none";
};

function render() { act(() => { root.render(<LayoutRenderer />); }); }
function click(el: Element) {
  act(() => { el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })); });
}
function hoverIn(el: Element) {
  act(() => { el.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, cancelable: true })); });
}
function hoverOut(el: Element) {
  act(() => {
    el.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, cancelable: true, relatedTarget: document.body }));
  });
}
function advance(ms: number) { act(() => { vi.advanceTimersByTime(ms); }); }

describe("activity bar：悬停展开后必须能收回（回归）", () => {
  it("hover 300ms 展开 → 移开鼠标等宽限期（1500ms）后收回，且面板不重挂", () => {
    act(() => setTree(treeWith(activityGroup({ collapsed: true, hover: true }))));
    render();
    expect(isCollapsedStrip()).toBe(true);
    expect(contentVisible()).toBe(false);

    hoverIn(groupEl()!);
    advance(HOVER_EXPAND_DELAY_MS - 50);
    expect(contentVisible()).toBe(false);     // 未到延时
    advance(50);
    expect(contentVisible()).toBe(true);      // 悬停展开
    expect(groupOf("g").visibility).toBe("collapsed"); // 只是预览，不写持久态

    hoverOut(groupEl()!);
    // 收回有 1.5s 宽限期（用户要求）：期满前仍在
    advance(HOVER_COLLAPSE_DELAY_MS - 1);
    expect(contentVisible()).toBe(true);
    advance(1);
    expect(contentVisible()).toBe(false);     // 期满收回
    expect(groupOf("g").visibility).toBe("collapsed");
  });
});

describe("activity bar：点击活动图标 = 收起（含悬停预览态）", () => {
  it("持久展开时点活动图标 → 折叠", () => {
    act(() => setTree(treeWith(activityGroup())));
    render();
    expect(contentVisible()).toBe(true);

    click(tabItem("t-bp-a")!);
    expect(groupOf("g").visibility).toBe("collapsed");
    expect(isCollapsedStrip()).toBe(true);
    expect(contentVisible()).toBe(false);
  });

  it("持久展开时点非活动图标 → 只切换，不收起", () => {
    act(() => setTree(treeWith(activityGroup())));
    render();
    click(tabItem("t-bp-b")!);
    expect(groupOf("g").activeTabId).toBe("t-bp-b");
    expect(groupOf("g").visibility ?? "expanded").toBe("expanded");
    expect(contentVisible()).toBe(true);
  });

  it("悬停预览态点活动图标 → 钉住（不收回、也不翻成持久展开），移开仍显示；再点才收起", () => {
    act(() => setTree(treeWith(activityGroup({ collapsed: true, hover: true }))));
    render();
    hoverIn(groupEl()!);
    advance(HOVER_EXPAND_DELAY_MS);
    expect(contentVisible()).toBe(true);       // 预览中

    click(tabItem("t-bp-a")!);                 // 点活动图标 = 暂时 hold
    expect(groupOf("g").visibility).toBe("collapsed"); // 仍是持久折叠，只是被钉住
    expect(contentVisible()).toBe(true);       // 面板保持显示

    // 移开鼠标 → 钉住生效，不收回
    hoverOut(groupEl()!);
    advance(HOVER_EXPAND_DELAY_MS * 2);
    expect(contentVisible()).toBe(true);

    // 再点活动图标 → 解除钉住并收起
    click(tabItem("t-bp-a")!);
    expect(contentVisible()).toBe(false);
  });

  it("折叠条上点**非活动**图标 → 只切换（预览显示），移开照常收回 —— 不钉住", () => {
    act(() => setTree(treeWith(activityGroup({ collapsed: true, hover: true }))));
    render();
    click(tabItem("t-bp-b")!);                         // 非活动项
    expect(groupOf("g").activeTabId).toBe("t-bp-b");   // 切换了
    expect(groupOf("g").visibility).toBe("collapsed"); // 不写持久态
    expect(contentVisible()).toBe(true);               // 亮成预览

    hoverOut(groupEl()!);                              // 移开
    advance(HOVER_COLLAPSE_DELAY_MS);
    expect(contentVisible()).toBe(false);              // 没有钉住 → 宽限期后收回
  });

  it("折叠条上点**活动**图标 → 展开并钉住；移开不回", () => {
    act(() => setTree(treeWith(activityGroup({ collapsed: true, hover: true }))));
    render();
    click(tabItem("t-bp-a")!);                         // 活动项
    expect(groupOf("g").visibility).toBe("collapsed"); // 不写持久态
    expect(contentVisible()).toBe(true);

    hoverOut(groupEl()!);                              // 移开
    advance(HOVER_EXPAND_DELAY_MS * 2);
    expect(contentVisible()).toBe(true);               // 钉住 → 不收回
  });

  it("钉住状态下点非活动图标 → 只切换，钉住保持不变（不影响 hold）", () => {
    act(() => setTree(treeWith(activityGroup({ collapsed: true, hover: true }))));
    render();
    click(tabItem("t-bp-a")!);                         // 点活动项 → 钉住
    hoverOut(groupEl()!);
    advance(HOVER_EXPAND_DELAY_MS * 2);
    expect(contentVisible()).toBe(true);

    click(tabItem("t-bp-b")!);                         // 钉住态点非活动项
    expect(groupOf("g").activeTabId).toBe("t-bp-b");
    hoverOut(groupEl()!);
    advance(HOVER_EXPAND_DELAY_MS * 2);
    expect(contentVisible()).toBe(true);               // 仍然钉住
  });

  it("悬停预览态点非活动图标 → 只切换，预览态不变（移开仍收回）", () => {
    act(() => setTree(treeWith(activityGroup({ collapsed: true, hover: true }))));
    render();
    hoverIn(groupEl()!);
    advance(HOVER_EXPAND_DELAY_MS);
    expect(contentVisible()).toBe(true);

    click(tabItem("t-bp-b")!);                         // 预览态点非活动项
    expect(groupOf("g").activeTabId).toBe("t-bp-b");
    hoverOut(groupEl()!);
    advance(HOVER_COLLAPSE_DELAY_MS);
    expect(contentVisible()).toBe(false);              // 预览态不受影响 → 移开收回
  });

  it("未开悬停展开的折叠组：点图标仍是「持久展开并激活」", () => {
    act(() => setTree(treeWith(activityGroup({ collapsed: true }))));
    render();
    click(tabItem("t-bp-b")!);
    expect(groupOf("g").activeTabId).toBe("t-bp-b");
    expect(groupOf("g").visibility ?? "expanded").toBe("expanded");
    expect(contentVisible()).toBe(true);
  });

  it("activity-bottom（用户底栏的实际形态：单标签 + 悬停展开 + 单标签常显）同套语义", () => {
    const bottom: TabGroup = {
      type: "group", id: "g", tabStyle: "activity-bottom", activeTabId: "t-bp-a",
      tabs: [tab("bp-a", "t-bp-a")],
      // 用户实际配置：单标签常显 —— 展开时图标栏也在，才有「点活动图标」的入口
      alwaysShowTabBar: true,
    };
    act(() => setTree(treeWith(bottom)));
    render();

    // 持久展开 → 点活动图标收起（没有悬停展开 → 原语义）
    click(tabItem("t-bp-a")!);
    expect(groupOf("g").visibility).toBe("collapsed");
    expect(isCollapsedStrip()).toBe(true);

    // 折叠条 + 悬停预览 → 点活动图标 = 钉住；移开不回；再点才收回
    act(() => setTree(treeWith({ ...bottom, visibility: "collapsed", hoverExpand: true })));
    render();
    hoverIn(groupEl()!);
    advance(HOVER_EXPAND_DELAY_MS);
    expect(contentVisible()).toBe(true);
    click(tabItem("t-bp-a")!);
    expect(groupOf("g").visibility).toBe("collapsed");
    expect(contentVisible()).toBe(true);
    hoverOut(groupEl()!);
    expect(contentVisible()).toBe(true);
    click(tabItem("t-bp-a")!);
    expect(contentVisible()).toBe(false);
  });
});

describe("悬停抑制的生命周期", () => {
  it("收起→经持久展开→再折叠：悬停预览恢复可用（不依赖 mouseleave 清标志）", () => {
    // 用 tabs 组：折叠按钮（lm-collapse-group）只在标签条分支渲染
    act(() => setTree(treeWith(tabsGroup({ collapsed: true, hover: true }))));
    render();

    // 预览中用折叠按钮收起 → 收起 + 抑制悬停
    hoverIn(groupEl()!);
    advance(HOVER_EXPAND_DELAY_MS);
    const btn = container.querySelector('[data-od-id="lm-collapse-group"]') as HTMLElement;
    expect(btn).not.toBeNull();
    click(btn);
    expect(contentVisible()).toBe(false);

    // 不经过 mouseleave：直接持久展开（模拟点图标 / “打开面板” / ensureGroupVisible）
    act(() => toggleGroupCollapse("g"));
    expect(groupOf("g").visibility ?? "expanded").toBe("expanded");
    // 再折叠回来（例如点折叠按钮）
    act(() => toggleGroupCollapse("g"));
    expect(groupOf("g").visibility).toBe("collapsed");

    // 此时悬停必须能正常预览 —— 抑制已被“恢复持久展开”清掉
    hoverIn(groupEl()!);
    advance(HOVER_EXPAND_DELAY_MS);
    expect(contentVisible()).toBe(true);
  });
});

describe("tab bar：与 activity bar 共用同一套点击语义", () => {
  it("展开态点活动标签 → 收起", () => {
    act(() => setTree(treeWith(tabsGroup())));
    render();
    expect(contentVisible()).toBe(true);
    click(tabItem("t-bp-a")!);
    expect(groupOf("g").visibility).toBe("collapsed");
    expect(isCollapsedStrip()).toBe(true);
  });

  it("展开态点非活动标签 → 只切换", () => {
    act(() => setTree(treeWith(tabsGroup())));
    render();
    click(tabItem("t-bp-b")!);
    expect(groupOf("g").activeTabId).toBe("t-bp-b");
    expect(groupOf("g").visibility ?? "expanded").toBe("expanded");
  });

  it("折叠条上点标签 → 展开并激活", () => {
    act(() => setTree(treeWith(tabsGroup({ collapsed: true }))));
    render();
    click(tabItem("t-bp-b")!);
    expect(groupOf("g").activeTabId).toBe("t-bp-b");
    expect(groupOf("g").visibility ?? "expanded").toBe("expanded");
  });

  it("tab bar 悬停预览：点活动标签 = 收回预览；折叠按钮同样不翻成持久展开", () => {
    act(() => setTree(treeWith(tabsGroup({ collapsed: true, hover: true }))));
    render();
    hoverIn(groupEl()!);
    advance(HOVER_EXPAND_DELAY_MS);
    expect(contentVisible()).toBe(true);

    // 预览态下折叠按钮（data-od-id=lm-collapse-group）应收回预览，而不是持久展开
    const btn = container.querySelector('[data-od-id="lm-collapse-group"]') as HTMLElement;
    expect(btn).not.toBeNull();
    click(btn);
    expect(groupOf("g").visibility).toBe("collapsed");
    expect(contentVisible()).toBe(false);
  });
});
