// @vitest-environment happy-dom
//
// 折叠列「悬停展开」时拖它旁边的分隔条 —— 调整不了尺寸（用户实测 2026-12-19）。
//
// 布局：根横向 [sidebar-column(持久 collapsed, 内部 activity 组 hoverExpand), center, chat]。
// 悬停 300ms 后 sidebar 列展开成正常面板（flex: 0 1 21%），此时拖它和 center 之间的
// 分隔条应当能调整宽度。
//
// 两个 bug：
//  1. collapsedFlagsRef 只认持久折叠态（getVis(c)==="collapsed"）—— 悬停展开后渲染的
//     明明是正常面板，仍被标成折叠条 → participates[0]=false → applyDividerDelta 返回 null
//     → 拖动完全没反应。
//  2. 指针移到分隔条（在组 DOM 之外）触发 mouseleave → 1.5s 后悬停收回；
//     拖动期间不阻塞收回 → 拖到一半列自己收起，wrapper 变回 0 0 auto。

import { describe, it, expect, beforeEach, beforeAll, afterEach, vi } from "vitest";
import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import LayoutRenderer, {
  HOVER_EXPAND_DELAY_MS, HOVER_COLLAPSE_DELAY_MS, setHoverOpenGroup, setHoverPinnedGroup,
  setHoverFocusGroup, clearHoverSuppression, cancelHoverCollapse, getHoverOpenGroupId,
} from "./LayoutRenderer";
import { registerPanel } from "../stores/panelRegistry";
import { setTree, resetLayout, getTree } from "../stores/layoutStore";
import type { LayoutNode, TabGroup, TabInstance } from "../types/layout";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  for (const id of ["hv-side", "hv-center", "hv-chat"]) {
    registerPanel({
      id, title: id, icon: "default", defaultView: "main",
      views: [{ id: "main", title: id, render: () => React.createElement("span", null, id) }],
    });
  }
});

const tab = (panelId: string, id: string): TabInstance => ({ id, panelId, title: panelId, icon: "default" });

/** 与用户实际布局同形：横向根 [侧栏列(连带收起), 中列, 右列]。 */
const tree = (): LayoutNode => ({
  type: "split", id: "root", direction: "horizontal", sizes: [21, 45, 34],
  children: [
    {
      type: "split", id: "sidebar-column", direction: "vertical", sizes: [100],
      visibility: "collapsed",
      children: [
        {
          type: "group", id: "sidebar-left", tabStyle: "activity",
          visibility: "collapsed", hoverExpand: true,
          activeTabId: "t-side", tabs: [tab("hv-side", "t-side")],
        } as TabGroup,
      ],
    },
    { type: "group", id: "center", activeTabId: "t-center", tabs: [tab("hv-center", "t-center")] },
    { type: "group", id: "chat", activeTabId: "t-chat", tabs: [tab("hv-chat", "t-chat")] },
  ],
});

let container: HTMLDivElement;
let root: Root;
let rafOrig: typeof requestAnimationFrame;
let crafOrig: typeof cancelAnimationFrame;

beforeEach(() => {
  resetLayout();
  cancelHoverCollapse();
  setHoverOpenGroup(null);
  setHoverPinnedGroup(null);
  setHoverFocusGroup(null);
  clearHoverSuppression("sidebar-left");
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 600 });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 1000 });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  rafOrig = globalThis.requestAnimationFrame;
  crafOrig = globalThis.cancelAnimationFrame;
  (globalThis as any).requestAnimationFrame = (cb: FrameRequestCallback) => { cb(0); return 1; };
  (globalThis as any).cancelAnimationFrame = () => {};
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  cancelHoverCollapse();
  setHoverOpenGroup(null);
  setHoverPinnedGroup(null);
  setHoverFocusGroup(null);
  globalThis.requestAnimationFrame = rafOrig;
  globalThis.cancelAnimationFrame = crafOrig;
  vi.useRealTimers();
});

/** 根 split 容器及其直接子节点 [wrapperSide, divider, wrapperCenter, divider, wrapperChat]。 */
function splitParts() {
  const divider = container.querySelector(".lm-divider") as HTMLElement | null;
  if (!divider) throw new Error("no .lm-divider rendered");
  const split = divider.parentElement as HTMLElement;
  const kids = Array.from(split.children) as HTMLElement[];
  return { divider, split, kids };
}

/** 给子节点与容器挂可变的 offsetWidth（容器 = 1000）。 */
function mockWidths(kids: HTMLElement[], split: HTMLElement, init: number[]) {
  const state = { widths: init };
  kids.forEach((k, i) =>
    Object.defineProperty(k, "offsetWidth", { configurable: true, get: () => state.widths[i] }));
  Object.defineProperty(split, "offsetWidth", { configurable: true, get: () => 1000 });
  return (next: number[]) => { state.widths = next; };
}

function mousedown(el: Element, clientX: number) {
  act(() => { el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, clientX, clientY: 0 })); });
}
function mousemove(clientX: number) {
  act(() => { document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX, clientY: 0 })); });
}
function mouseup(clientX: number) {
  act(() => { document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX, clientY: 0 })); });
}
function fireOver(el: Element) {
  act(() => { el.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, cancelable: true })); });
}
function fireOut(el: Element) {
  act(() => {
    el.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, cancelable: true, relatedTarget: document.body }));
  });
}
function advance(ms: number) { act(() => { vi.advanceTimersByTime(ms); }); }

/** 折叠列 wrapper（flex 以 `0 0 auto` 开头的祖先）。 */
function collapsedColumnWrapper(): HTMLElement {
  let el: HTMLElement | null = container.querySelector('[data-group-id="sidebar-left"]') as HTMLElement | null;
  el = el?.parentElement ?? null;
  while (el && el !== container) {
    if ((el.style?.flex ?? "").startsWith("0 0 auto")) return el;
    el = el.parentElement;
  }
  throw new Error("找不到折叠包装列");
}

describe("悬停展开的折叠列：拖动它旁边的分隔条", () => {
  it("悬停展开后拖动侧栏|中列分隔条 → mousemove 更新 flex、松手 sizes 改变（修复前完全无反应）", () => {
    act(() => setTree(tree()));
    act(() => { root.render(<LayoutRenderer />); });

    // 悬停展开侧栏列（模拟 300ms 悬停后的状态）
    act(() => setHoverOpenGroup("sidebar-left"));
    const { divider, split, kids } = splitParts();
    // 展开态实测宽度：侧栏 207、中列 438、右列 339（+2 分隔条 16 = 1000）
    const setWidths = mockWidths(kids, split, [207, 0, 438, 0, 339]);

    mousedown(divider, 500);
    // 拖 60px：模拟浏览器把侧栏拉宽到 267、中列压到 378
    setWidths([267, 0, 378, 0, 339]);
    mousemove(560);

    // 修复前：participates[0] 被持久 collapsed 误标为 false → applyDividerDelta 返回 null
    // → 两个面板的 style.flex 都保持 `0 1 X%`，拖动完全无反应
    expect(kids[0].style.flex).toMatch(/^0 0 \d/);
    expect(kids[2].style.flex).toMatch(/^0 0 \d/);

    mouseup(560);

    const sizes = (getTree() as any).sizes as number[];
    expect(sizes[0]).toBeGreaterThan(21);          // 侧栏变宽
    expect(sizes.reduce((a: number, b: number) => a + b, 0)).toBeCloseTo(100, 5);
    expect(sizes[0]).toBeCloseTo((267 / 984) * 100, 1);
    expect(sizes[1]).toBeCloseTo((378 / 984) * 100, 1);
    expect(sizes[2]).toBeCloseTo((339 / 984) * 100, 1);
  });

  it("钉住（hold）展开的折叠列同样可拖", () => {
    act(() => setTree(tree()));
    act(() => { root.render(<LayoutRenderer />); });
    act(() => { setHoverOpenGroup("sidebar-left"); setHoverPinnedGroup("sidebar-left"); });

    const { divider, split, kids } = splitParts();
    mockWidths(kids, split, [207, 0, 438, 0, 339]);

    mousedown(divider, 500);
    mousemove(560);

    expect(kids[0].style.flex).toMatch(/^0 0 \d/);
    expect(kids[2].style.flex).toMatch(/^0 0 \d/);
    mouseup(560);
    expect(((getTree() as any).sizes as number[])[0]).toBeGreaterThan(21);
  });

  it("拖动期间悬停收回被阻塞（不会拖到一半列自己收起）；松手后恢复收回", () => {
    vi.useFakeTimers();
    act(() => setTree(tree()));
    act(() => { root.render(<LayoutRenderer />); });

    // 真实悬停路径：mouseover 300ms → 展开
    const wrapper = collapsedColumnWrapper();
    fireOver(wrapper);
    advance(HOVER_EXPAND_DELAY_MS);
    expect(container.querySelector('[data-group-id="sidebar-left"]')!.hasAttribute("data-collapsed-strip")).toBe(false);

    // 指针移到分隔条 → mouseleave 安排 1.5s 收回
    fireOut(wrapper);
    const { divider, split, kids } = splitParts();
    mockWidths(kids, split, [207, 0, 438, 0, 339]);

    // 在宽限期内按下分隔条开始拖
    mousedown(divider, 500);
    // 远超 1.5s 宽限期 + 多次 500ms 重查 —— 拖动期间必须保持展开
    advance(HOVER_COLLAPSE_DELAY_MS + 3000);
    expect(getHoverOpenGroupId()).toBe("sidebar-left");
    expect(container.querySelector('[data-group-id="sidebar-left"]')!.hasAttribute("data-collapsed-strip")).toBe(false);

    // 松手 → 恢复收回（重查间隔 + 完整宽限期后再收）
    mouseup(500);
    advance(500 + 100);
    advance(HOVER_COLLAPSE_DELAY_MS + 100);
    expect(container.querySelector('[data-group-id="sidebar-left"]')!.hasAttribute("data-collapsed-strip")).toBe(true);
  });
});