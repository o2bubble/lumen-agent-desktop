// @vitest-environment happy-dom
//
// 单标签组 + hoverExpand + 未开「单标签常显」的死局（2026-12-09 用户提出）。
//
// 场景：组里只有一个面板、没开 alwaysShowTabBar、开了悬停自动展开。
// 折叠态下条上有一个标签项（点它 = 钉住）。但一旦钉住/悬停展开，
// 展开态的 showTabBar 条件（tabs.length>1 || alwaysShowTabBar || collapsed）
// 全部不成立 → 标签条消失 → 没有任何可点的「收起」入口，鼠标移开也不会收
//（钉住态）—— 用户被锁死在展开状态里。
//
// 用户给出的规则：只要开了悬停展开，**任何状态都要显示 bar**（它同时是悬停
// 目标与点击钉住/解除的唯一入口）。

import { describe, it, expect, beforeEach, beforeAll, afterEach, vi } from "vitest";
import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import LayoutRenderer, {
  HOVER_EXPAND_DELAY_MS, HOVER_COLLAPSE_DELAY_MS, setHoverOpenGroup, clearHoverSuppression,
  setHoverPinnedGroup, setHoverFocusGroup,
} from "./LayoutRenderer";
import { registerPanel } from "../stores/panelRegistry";
import { setTree, resetLayout, findGroup, getTree } from "../stores/layoutStore";
import type { LayoutNode, TabGroup, TabInstance } from "../types/layout";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  for (const id of ["st-solo", "st-sib"]) {
    registerPanel({
      id, title: id, icon: "default", defaultView: "main",
      views: [{ id: "main", title: id, render: () => React.createElement("span", null, `C_${id}`) }],
    });
  }
});

const tab = (panelId: string, id = `t-${panelId}`): TabInstance =>
  ({ id, panelId, title: id, icon: "default" });

/** 单标签组（不开 alwaysShowTabBar）+ hoverExpand + 折叠。 */
const soloTree = (style?: "activity-bottom"): LayoutNode => ({
  type: "split", id: "root", direction: "vertical", sizes: [50, 50],
  children: [
    {
      type: "group", id: "g", activeTabId: "t-st-solo",
      tabs: [tab("st-solo", "t-st-solo")],
      visibility: "collapsed", hoverExpand: true,
      ...(style ? { tabStyle: style } : {}),
    } as TabGroup,
    { type: "group", id: "sib", activeTabId: "ts", tabs: [tab("st-sib", "ts")] },
  ],
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  resetLayout();
  setHoverOpenGroup(null);
  setHoverPinnedGroup(null);
  setHoverFocusGroup(null);
  clearHoverSuppression("g");
  vi.useFakeTimers();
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
  setHoverPinnedGroup(null);
  setHoverFocusGroup(null);
  vi.useRealTimers();
});

const groupEl = () => container.querySelector('[data-group-id="g"]') as HTMLElement | null;
/** 标签条 / 图标栏（tabs 分支用 data-tab-strip，activity 分支也用 data-tab-strip） */
const barEl = () => container.querySelector('[data-group-id="g"] [data-tab-strip="true"]') as HTMLElement | null;
const tabItem = () => container.querySelector('[data-group-id="g"] [title="t-st-solo"]') as HTMLElement | null;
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

describe("单标签 + hoverExpand：展开态也必须保留可点的 bar", () => {
  it("折叠态有条（基线）", () => {
    act(() => setTree(soloTree()));
    render();
    expect(barEl()).not.toBeNull();
    expect(tabItem()).not.toBeNull();
    expect(contentVisible()).toBe(false);
  });

  it("持久展开 + 残留 hoverExpand（用户现场）：单标签展开态不显示 bar", () => {
    const t = soloTree();
    (t as any).children[0].visibility = undefined; // 持久展开，但 hoverExpand 仍在
    act(() => setTree(t));
    render();
    expect(contentVisible()).toBe(true);
    expect(barEl()).toBeNull();     // 用户实测抱怨：这里冒出了 bar
    expect(tabItem()).toBeNull();
  });

  it("悬停预览是纯窥视：单标签预览中不显示 bar，移开自动收回（不再有死局）", () => {
    act(() => setTree(soloTree()));
    render();
    hoverIn(groupEl()!);
    advance(HOVER_EXPAND_DELAY_MS);
    expect(contentVisible()).toBe(true);
    expect(barEl()).toBeNull();     // 预览中无 bar（没有钉住，无需解除入口）

    hoverOut(groupEl()!);
    advance(HOVER_COLLAPSE_DELAY_MS);
    expect(contentVisible()).toBe(false);   // 宽限期后收回 → 不可能锁死
    expect(barEl()).not.toBeNull();         // 条回来了
  });

  it("折叠条上点标签 = 钉住；钉住期间 bar 保留（解除入口）；再点同一项 = 收起", () => {
    act(() => setTree(soloTree()));
    render();
    click(tabItem()!);
    expect(contentVisible()).toBe(true);        // 钉住展开
    expect(barEl()).not.toBeNull();             // 钉住态必须有解除入口
    hoverOut(groupEl()!);
    advance(HOVER_EXPAND_DELAY_MS * 2);
    expect(contentVisible()).toBe(true);        // 移开不回

    click(tabItem()!);                          // 再点同一项 → 收起
    expect(contentVisible()).toBe(false);
    expect(barEl()).not.toBeNull();             // 回到条
  });

  it("activity-bottom 单标签 + hoverExpand：预览无 bar，钉住后 bar 保留", () => {
    act(() => setTree(soloTree("activity-bottom")));
    render();
    hoverIn(groupEl()!);
    advance(HOVER_EXPAND_DELAY_MS);
    expect(contentVisible()).toBe(true);
    expect(barEl()).toBeNull();      // 预览无 bar

    hoverOut(groupEl()!);
    advance(HOVER_COLLAPSE_DELAY_MS);
    expect(contentVisible()).toBe(false);
    click(tabItem()!);               // 折叠条上点击 = 钉住
    expect(contentVisible()).toBe(true);
    expect(barEl()).not.toBeNull();  // 钉住态 bar 保留
  });

  it("没开 hoverExpand 的单标签组：展开态仍按原规则隐藏标签条（不误伤）", () => {
    const t = soloTree();
    (t as any).children[0].hoverExpand = undefined;
    (t as any).children[0].visibility = undefined; // 展开
    act(() => setTree(t));
    render();
    expect(contentVisible()).toBe(true);
    expect(barEl()).toBeNull();  // 原行为：单标签且非常显 → 无条
  });
});
