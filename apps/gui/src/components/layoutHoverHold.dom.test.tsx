// @vitest-environment happy-dom
//
// 悬停展开的「hold」与「只剩折叠条的 split」尺寸回收（2026-12-09 用户实测）。
//
//  1. 输入区开了悬停展开，在输入框里打字（输入法组合）时面板**自己收缩**了。
//     → 焦点在组内 = hold；鼠标离开不收回，焦点离开且指针不在时才收。
//  2. 布局调整后折叠面板，只是把面板收成条，**底部边栏的高度没有回收**。
//     → split 的所有可见子节点都成了折叠条时，split 在父级按内容收缩
//       （flex: 0 0 auto），不再占着分配比例留一大片空白。
//  3. 点击 = 暂时钉住（不收回），再点活动项才收起。

import { describe, it, expect, beforeEach, beforeAll, afterEach, vi } from "vitest";
import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import LayoutRenderer, {
  HOVER_EXPAND_DELAY_MS, HOVER_COLLAPSE_DELAY_MS, setHoverOpenGroup, clearHoverSuppression,
  setHoverPinnedGroup, setHoverFocusGroup, isStripOnly,
} from "./LayoutRenderer";
import { registerPanel } from "../stores/panelRegistry";
import { setTree, resetLayout, findGroup, getTree, toggleGroupCollapse } from "../stores/layoutStore";
import type { LayoutNode, TabGroup, TabInstance } from "../types/layout";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  registerPanel({
    id: "hold-input", title: "hold-input", icon: "default", defaultView: "main",
    views: [{ id: "main", title: "x", render: () => <input data-test-input="" /> }],
  });
  registerPanel({
    id: "hold-other", title: "hold-other", icon: "default", defaultView: "main",
    views: [{ id: "main", title: "x", render: () => <span>OTHER</span> }],
  });
});

const tab = (panelId: string, id = `t-${panelId}`): TabInstance =>
  ({ id, panelId, title: id, icon: "default" });

/** 输入组（可折叠 + 悬停展开）+ 兄弟组。 */
const inputGroupTree = (g: Partial<TabGroup> = {}): LayoutNode => ({
  type: "split", id: "root", direction: "vertical", sizes: [60, 40],
  children: [
    {
      type: "group", id: "g", tabStyle: "activity-bottom", activeTabId: "t-hold-input",
      tabs: [tab("hold-input", "t-hold-input")],
      visibility: "collapsed", hoverExpand: true, alwaysShowTabBar: true,
      ...g,
    } as TabGroup,
    { type: "group", id: "sib", activeTabId: "ts", tabs: [tab("hold-other", "ts")] },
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
const contentEl = () => container.querySelector('[data-group-id="g"] [data-tab-content]') as HTMLElement | null;
const contentVisible = () => {
  const c = contentEl();
  return !!c && c.style.display !== "none";
};
const inputEl = () => container.querySelector("[data-test-input]") as HTMLInputElement | null;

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

describe("输入中不收回（焦点 hold）", () => {
  it("悬停展开 → 输入框获得焦点 → 移开鼠标仍保持；失焦且指针不在才收回", () => {
    act(() => setTree(inputGroupTree()));
    render();
    expect(contentVisible()).toBe(false);

    hoverIn(groupEl()!);
    advance(HOVER_EXPAND_DELAY_MS);
    expect(contentVisible()).toBe(true);

    // 点进输入框（真实场景：用户直接在展开的面板里打字）
    act(() => { inputEl()!.focus(); });
    expect(document.activeElement).toBe(inputEl());

    // 输入法弹出/鼠标飘走 → mouseleave，但焦点在组内 → 不收回
    hoverOut(groupEl()!);
    advance(HOVER_EXPAND_DELAY_MS * 2);
    expect(contentVisible()).toBe(true);

    // 用户点到别处失焦 → 指针也不在 → 宽限期后收回
    act(() => { inputEl()!.blur(); });
    advance(HOVER_COLLAPSE_DELAY_MS);
    expect(contentVisible()).toBe(false);
  });

  it("焦点在组内时，即使没有 hover 预览也不会被 mouseleave 收掉（输入法组合窗口场景）", () => {
    act(() => setTree(inputGroupTree()));
    render();
    hoverIn(groupEl()!);
    advance(HOVER_EXPAND_DELAY_MS);
    act(() => { inputEl()!.focus(); });
    // 模拟浏览器在输入法组合期间补发一对 leave/enter
    hoverOut(groupEl()!);
    hoverIn(groupEl()!);
    hoverOut(groupEl()!);
    advance(HOVER_EXPAND_DELAY_MS * 2);
    expect(contentVisible()).toBe(true);
  });
});

describe("点击 = 暂时钉住", () => {
  it("折叠条（单标签）上点图标 → 钉住；移开鼠标仍显示；再点活动项 → 收回", () => {
    act(() => setTree(inputGroupTree()));
    render();
    // 单标签组只在折叠条/钉住态有 bar —— 直接点条上的图标（无需先悬停）
    const item = container.querySelector('[data-group-id="g"] [title="t-hold-input"]') as HTMLElement;
    expect(item).not.toBeNull();
    click(item);
    expect(findGroup(getTree(), "g")!.visibility).toBe("collapsed"); // 不翻持久态
    expect(contentVisible()).toBe(true);

    // 钉住期间 bar 保留（解除钉住的唯一入口）
    expect(container.querySelector('[data-group-id="g"] [data-tab-strip="true"]')).not.toBeNull();

    hoverOut(groupEl()!);
    advance(HOVER_EXPAND_DELAY_MS * 2);
    expect(contentVisible()).toBe(true); // 钉住不收回

    click(item);
    expect(contentVisible()).toBe(false);
    // 回到折叠条 —— bar 重新是条本身
    expect(container.querySelector('[data-group-id="g"] [data-tab-strip="true"]')).not.toBeNull();
  });

  it("单标签组悬停预览中不显示 bar（纯窥视，无钉住可解除）", () => {
    // 不勾「单标签常显」—— 否则 bar 本来就会显示
    act(() => setTree(inputGroupTree({ alwaysShowTabBar: false } as any)));
    render();
    hoverIn(groupEl()!);
    advance(HOVER_EXPAND_DELAY_MS);
    expect(contentVisible()).toBe(true);
    expect(container.querySelector('[data-group-id="g"] [data-tab-strip="true"]')).toBeNull();

    hoverOut(groupEl()!);
    advance(HOVER_COLLAPSE_DELAY_MS);
    expect(contentVisible()).toBe(false);
  });
});

describe("isStripOnly —— 只剩折叠条的 split 应收缩（回收高度）", () => {
  const stripOnlyTree = (): LayoutNode => ({
    type: "split", id: "root", direction: "vertical", sizes: [70, 30],
    children: [
      { type: "group", id: "editor", activeTabId: "e", tabs: [tab("hold-other", "e")] },
      {
        type: "split", id: "bottom-wrap", direction: "vertical", sizes: [100],
        children: [
          {
            type: "group", id: "g", tabStyle: "activity-bottom", activeTabId: "t-hold-input",
            tabs: [tab("hold-input", "t-hold-input")], visibility: "collapsed",
          } as TabGroup,
        ],
      },
    ],
  });

  it("组全折叠 → split 判定为 strip-only（DOM 里父级 flex 收缩）", () => {
    setHoverOpenGroup(null);
    expect(isStripOnly((stripOnlyTree() as any).children[1])).toBe(true);
  });

  it("有展开的兄弟组 → 不是 strip-only", () => {
    const t = stripOnlyTree() as any;
    t.children[1].children.push({
      type: "group", id: "x", activeTabId: "x1", tabs: [tab("hold-other", "x1")],
    });
    setHoverOpenGroup(null);
    expect(isStripOnly(t.children[1])).toBe(false);
  });

  it("嵌套 split 里还有展开组 → 不是 strip-only；全 hidden → 不是 strip-only", () => {
    const t = stripOnlyTree() as any;
    t.children[1].children = [{
      type: "split", id: "deep", direction: "vertical", sizes: [100],
      children: [{ type: "group", id: "g2", activeTabId: "i1", tabs: [tab("hold-other", "i1")] }],
    }];
    setHoverOpenGroup(null);
    expect(isStripOnly(t.children[1])).toBe(false);

    const t2 = stripOnlyTree() as any;
    t2.children[1].children[0].visibility = "hidden";
    setHoverOpenGroup(null);
    expect(isStripOnly(t2.children[1])).toBe(false);
  });

  it("真 DOM：bottom-wrap 不再是「按比例」而按内容收缩（flex: 0 0 auto）", () => {
    act(() => setTree(stripOnlyTree()));
    render();

    // 从 editor 的 wrapper 找到 root 容器，再取「包着 g 的那个兄弟 wrapper」
    const editorEl = container.querySelector('[data-group-id="editor"]') as HTMLElement;
    // 组自身也有 flex 样式 —— 从**父级**开始找 wrapper
    let editorWrap: HTMLElement | null = editorEl.parentElement;
    while (editorWrap && !editorWrap.style.flex) editorWrap = editorWrap.parentElement;
    const rowContainer = editorWrap!.parentElement as HTMLElement;
    const siblings = Array.from(rowContainer.children) as HTMLElement[];
    const wrap = siblings.find((d) => d !== editorWrap && d.contains(groupEl()));
    expect(wrap).toBeTruthy();
    expect(wrap!.style.flex).toBe("0 0 auto");
  });
});
