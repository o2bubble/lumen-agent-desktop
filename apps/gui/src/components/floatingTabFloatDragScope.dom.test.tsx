// @vitest-environment happy-dom
//
// Batch 31 / 票 66：split 根 `tab.floats` 的标签拖到主树被当成「跨层」拒绝
// （与 group 根 `tab.floats` 不一致）。
//
// 根因：split 根 float 的子组标签条由 `LayoutRenderer` 的 `TabGroupView` 渲染
// （经 `LayoutNodeView`）→ `prepareDrag(node.id, tab, x, y)` 不带 `sourceFloatingId`；
// `findOwnerOfInnerGroupAnyRoot`（票 42 起）又把 `tab.floats` 里的组归到宿主标签 →
// `sourceScope = tabScope(宿主标签)` → 拖到主树（`ROOT_SCOPE`）被 `same-scope` 拒绝。
// 对照组：group 根 float 的 tab bar 走 `FloatingPanelView` 自有分支
// （`sourceFloatingId = panel.id` → `sourceScope = null` 一律放行），默认就能拖到主树。
//
// 修复：`layoutStore.findTabFloatIdOfGroup(groupId)` + `prepareDrag` 在
// `sourceFloatingId` 为空时若来源组位于 `tab.floats[].group` 里 → 按浮窗来源处理
// （`sourceFloatingId = floatId`，`sourceScope = null`）。
//
// 这里用真 DOM 挂载 `LayoutRenderer`（主树 + `TabFloatsLayer` 宿主内部浮窗），
// 真实 document MouseEvent + `mockRect` 拖拽，再断言 store 状态。

import { describe, it, expect, beforeEach, beforeAll, afterEach } from "vitest";
import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import LayoutRenderer, { computeDropTarget } from "./LayoutRenderer";
import { registerPanel } from "../stores/panelRegistry";
import { dragCrossScope } from "../stores/dragCrossScope";
import {
  resetLayout, setTree, getTree, findGroup, findGroupAnyRoot,
  findTabFloatIdOfGroup, findTabFloatHost,
} from "../stores/layoutStore";
import type { LayoutNode, TabInstance, TabGroup, TabFloatingWindow } from "../types/layout";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  for (const id of ["host", "sk-a", "sk-b", "sk-c", "other"]) {
    registerPanel({
      id, title: id, icon: "default", defaultView: "main",
      views: [{ id: "main", title: id, render: () => React.createElement("span", null, id) }],
    });
  }
});

const tab = (id: string, panelId: string, title = id): TabInstance => ({ id, panelId, title, icon: "default" });

// ── 主树 `outer-g` 的 host-tab ──

/** host-tab `floats[fg-1]` 的 group 是 **split 根**（Batch 25 起支持）：
 *  fg-split → fg-a (a1=sk-a) | fg-b (b1=TAB_B=sk-b, b2=TAB_C=sk-c)。 */
const splitRootFloat = (): TabFloatingWindow => ({
  type: "floating", id: "fg-1", x: 0, y: 0, width: 400, height: 300, zIndex: 11,
  group: {
    type: "split", id: "fg-split", direction: "horizontal", sizes: [50, 50],
    children: [
      {
        type: "group", id: "fg-a", activeTabId: "a1",
        tabs: [tab("a1", "sk-a", "TAB_A")],
      },
      {
        type: "group", id: "fg-b", activeTabId: "b1",
        // 单标签组默认隐藏标签条（TabGroupView.showTabBar）—— 固定常显，让「拖走唯一标签」用例
        // 在第二次拖拽前仍有标签条可拖。
        alwaysShowTabBar: true,
        tabs: [tab("b1", "sk-b", "TAB_B"), tab("b2", "sk-c", "TAB_C")],
      },
    ],
  } as unknown as TabGroup,
});

/** 对照组：group 根 float（t1/t2）。 */
const groupRootFloat = (): TabFloatingWindow => ({
  type: "floating", id: "fg-g", x: 0, y: 0, width: 300, height: 200, zIndex: 11,
  group: {
    type: "group", id: "fg-g-group", activeTabId: "t1",
    tabs: [tab("t1", "sk-a", "T1"), tab("t2", "sk-b", "T2")],
  },
});

function hostTree(floats: TabFloatingWindow[]): LayoutNode {
  return {
    type: "group", id: "outer-g", activeTabId: "host-tab",
    tabs: [{
      id: "host-tab", panelId: "host", title: "Host", icon: "default",
      // 主树标签内部浮窗（`tab.floats`）的渲染层挂在 `TabLayoutMount` 里 —— 宿主必须带 layout
      // （生产里 tab.floats 只出现在带内部布局的标签上；这里给一个单组占位布局）。
      layout: {
        type: "group", id: "host-layout-g", activeTabId: "host-inner",
        tabs: [tab("host-inner", "other", "HOST_INNER")],
      },
      floats,
    }],
  };
}

/** 主树 `outer-g` 的 host-tab 带内部布局 `tab.layout`（inner-a / inner-b）——用来验证
 *  tab.layout 里的组不受 Batch 31 影响（拖到主树仍被跨层拒绝）。 */
function hostTreeWithLayout(floatId = "fg-l"): LayoutNode {
  return {
    type: "group", id: "outer-g", activeTabId: "host-tab",
    tabs: [{
      ...tab("host-tab", "host", "Host"),
      layout: {
        type: "split", id: "inner-split", direction: "horizontal", sizes: [50, 50],
        children: [
          {
            type: "group", id: "inner-a", activeTabId: "ia1",
            tabs: [tab("ia1", "sk-a", "INNER_A")],
          },
          {
            type: "group", id: "inner-b", activeTabId: "ib1",
            tabs: [tab("ib1", "sk-b", "INNER_B1"), tab("ib2", "other", "INNER_B2")],
          },
        ],
      },
      // 对照：同 host-tab 也带一个 split 根内部浮窗（fg-l），验证 tab.layout 组不受影响、tab.floats 组仍放行
      floats: [{
        type: "floating", id: floatId, x: 0, y: 0, width: 300, height: 200, zIndex: 11,
        group: {
          type: "split", id: `${floatId}-split`, direction: "horizontal", sizes: [100],
          children: [{
            type: "group", id: `${floatId}-g`, activeTabId: `${floatId}-t1`,
            alwaysShowTabBar: true, // 单标签组默认藏标签条；常显以便拖拽
            tabs: [tab(`${floatId}-t1`, "sk-c", "FLOAT_T1")],
          }],
        } as unknown as TabGroup,
      }],
    }],
  } as LayoutNode;
}

// ── DOM 挂载 ──

let container: HTMLDivElement;
let root: Root;
let rafOrig: typeof requestAnimationFrame;
let crafOrig: typeof cancelAnimationFrame;

beforeEach(() => {
  resetLayout();
  dragCrossScope.__resetForTest(false);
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
  dragCrossScope.__resetForTest(false);
  globalThis.requestAnimationFrame = rafOrig;
  globalThis.cancelAnimationFrame = crafOrig;
});

function renderTree() {
  act(() => { root.render(<LayoutRenderer />); });
}

function groupEl(groupId: string): HTMLElement | null {
  return container.querySelector(`[data-group-id="${groupId}"]`) as HTMLElement | null;
}

/** 标签条项：`TabGroupView` 的项带 `title`；`FloatingPanelView` group 根浮窗的项不带 title（只有 `<span>` 文本）。 */
function tabEl(groupId: string, title: string): HTMLElement | null {
  const g = groupEl(groupId);
  if (!g) return null;
  return g.querySelector(`[title="${title}"]`) as HTMLElement | null;
}

/** group 根浮窗（`FloatingPanelView` 的 flat tab bar）里按文本找标签项（不带 title 属性）。 */
function floatTabBarEl(title: string): HTMLElement | null {
  // 浮窗 tab bar 里的 span 文本就是 tab.title；找那个 span 的最近可 mousedown 的祖先 div。
  const span = Array.from(container.querySelectorAll("[data-floating-id] span"))
    .find((s) => s.textContent === title) as HTMLElement | undefined;
  if (!span) return null;
  return span.parentElement as HTMLElement;
}

function mockRect(el: HTMLElement, r: { left: number; top: number; width: number; height: number }) {
  Object.defineProperty(el, "getBoundingClientRect", {
    configurable: true,
    value: () => ({ left: r.left, top: r.top, width: r.width, height: r.height,
      right: r.left + r.width, bottom: r.top + r.height, x: r.left, y: r.top, toJSON: () => ({}) }),
  });
}

// ── 辅助：找一个 float 里的组/标签（store 视角）──

function groupInFloat(floatId: string, groupId: string) {
  const host = findTabFloatHost(floatId);
  if (!host) return null;
  return findGroup(host.float.group as unknown as LayoutNode, groupId);
}

/** 用真实 DOM 事件把 `src` 标签拖到主树 `outer-g` 的 content zone。 */
function dragFloatTabToOuterGroup(srcEl: HTMLElement) {
  const target = groupEl("outer-g")!;
  expect(target, "主树 outer-g 应渲染").toBeTruthy();
  // 目标组矩形 [400,100,200,200]；鼠标点 (500, 200) 落在矩形内、非 bar 区 → content zone
  mockRect(target, { left: 400, top: 100, width: 200, height: 200 });
  act(() => { srcEl.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })); });
  act(() => { document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 500, clientY: 200 })); });
  act(() => { document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX: 500, clientY: 200 })); });
}

// ════════════════════════════════════════════════════════════════════════
//  findTabFloatIdOfGroup（纯 store helper）
// ════════════════════════════════════════════════════════════════════════

describe("Batch 31 — findTabFloatIdOfGroup", () => {
  it("split 根 float 里的子组 fg-b 命中 → 返回 float id", () => {
    setTree(hostTree([splitRootFloat()]));
    expect(findTabFloatIdOfGroup("fg-b")).toBe("fg-1");
    expect(findTabFloatIdOfGroup("fg-a")).toBe("fg-1");
  });

  it("group 根 float 里的组命中 → 返回 float id", () => {
    setTree(hostTree([groupRootFloat()]));
    expect(findTabFloatIdOfGroup("fg-g-group")).toBe("fg-g");
  });

  it("主树组 / tab.layout 内部组不在 tab.floats 里 → null", () => {
    setTree(hostTreeWithLayout());
    expect(findTabFloatIdOfGroup("outer-g")).toBeNull();
    expect(findTabFloatIdOfGroup("inner-a")).toBeNull();
    expect(findTabFloatIdOfGroup("inner-b")).toBeNull();
    // tab.floats 里的组仍命中
    expect(findTabFloatIdOfGroup("fg-l-g")).toBe("fg-l");
  });

  it("不存在的组 → null", () => {
    setTree(hostTree([splitRootFloat()]));
    expect(findTabFloatIdOfGroup("no-such-group")).toBeNull();
  });
});

// ════════════════════════════════════════════════════════════════════════
//  split 根 tab.floats 拖到主树：默认（跨层关）就能放下
// ════════════════════════════════════════════════════════════════════════

describe("批次 31 — split 根 tab.floats 的标签拖到主树 outer-g（默认跨层关）", () => {
  it("默认：fg-b 的 TAB_C（b2=sk-c）拖到 outer-g → outer-g 收到 sk-c、fg-b 少一项", () => {
    setTree(hostTree([splitRootFloat()]));
    renderTree();

    // 前置：渲染层确实把 fg-b 渲染出来了（LayoutNodeView 渲染 split 根 float 的子组）
    expect(groupEl("fg-b"), "fg-b 应渲染").toBeTruthy();
    const srcTab = tabEl("fg-b", "TAB_C");
    expect(srcTab, "TAB_C 标签条项应存在").toBeTruthy();

    const outerBefore = findGroup(getTree(), "outer-g")!.tabs.length;
    const fgBBefore = groupInFloat("fg-1", "fg-b")!.tabs.length;

    dragFloatTabToOuterGroup(srcTab!);

    const outerAfter = findGroup(getTree(), "outer-g")!.tabs;
    expect(outerAfter.some((t) => t.panelId === "sk-c")).toBe(true);
    expect(outerAfter.length).toBe(outerBefore + 1);

    const fgBAfter = groupInFloat("fg-1", "fg-b")!;
    expect(fgBAfter.tabs.length).toBe(fgBBefore - 1);
    expect(fgBAfter.tabs.some((t) => t.id === "b2")).toBe(false);
  });

  it("默认：再拖走 fg-b 唯一剩的 TAB_B → fg-b 变空并标 hidden（票 64 语义，split 根 float 保留）", () => {
    setTree(hostTree([splitRootFloat()]));
    renderTree();

    // 先把 TAB_C 拖走
    dragFloatTabToOuterGroup(tabEl("fg-b", "TAB_C")!);
    // 重渲染后 fg-b 只剩 TAB_B（TabGroupView 的标签项带 title 属性）
    const remaining = tabEl("fg-b", "TAB_B");
    expect(remaining, "TAB_B 应仍在 fg-b").toBeTruthy();

    dragFloatTabToOuterGroup(remaining!);

    const outer = findGroup(getTree(), "outer-g")!;
    expect(outer.tabs.some((t) => t.panelId === "sk-c")).toBe(true);
    expect(outer.tabs.some((t) => t.panelId === "sk-b")).toBe(true);
    // fg-b 空 → hidden；整个 float 仍保留（fg-a 还有标签）
    const fgB = groupInFloat("fg-1", "fg-b");
    expect(fgB, "fg-b 仍存在（split 根下空子组留 hidden 壳）").toBeTruthy();
    expect(fgB!.tabs).toHaveLength(0);
    expect(fgB!.visibility).toBe("hidden");
  });

  it("跨层开关开着时同样成功（默认行为对齐后开着也一致）", () => {
    dragCrossScope.__resetForTest(true);
    setTree(hostTree([splitRootFloat()]));
    renderTree();

    dragFloatTabToOuterGroup(tabEl("fg-b", "TAB_C")!);
    expect(findGroup(getTree(), "outer-g")!.tabs.some((t) => t.panelId === "sk-c")).toBe(true);
    expect(groupInFloat("fg-1", "fg-b")!.tabs.some((t) => t.id === "b2")).toBe(false);
  });
});

// ════════════════════════════════════════════════════════════════════════
//  对照组：group 根 tab.floats 拖到主树同样成功
// ════════════════════════════════════════════════════════════════════════

describe("Batch 31 — 对照组：group 根 tab.floats 的标签拖到主树（默认跨层关）", () => {
  it("fg-g 的 t2 拖到 outer-g → outer-g 收到面板、fg-g 少一项", () => {
    setTree(hostTree([groupRootFloat()]));
    renderTree();

    // group 根浮窗走 FloatingPanelView 的 flat tab bar（标签项无 title 属性，按文本找）
    const srcTab = floatTabBarEl("T2");
    expect(srcTab, "T2 标签条项应存在").toBeTruthy();

    const outerBefore = findGroup(getTree(), "outer-g")!.tabs.length;
    dragFloatTabToOuterGroup(srcTab!);

    const outerAfter = findGroup(getTree(), "outer-g")!.tabs;
    expect(outerAfter.some((t) => t.panelId === "sk-b")).toBe(true);
    expect(outerAfter.length).toBe(outerBefore + 1);
    const fgG = groupInFloat("fg-g", "fg-g-group")!;
    expect(fgG.tabs.some((t) => t.id === "t2")).toBe(false);
  });
});

// ════════════════════════════════════════════════════════════════════════
//  不回归：tab.layout（内部布局）的组拖到主树仍被跨层拒绝
// ════════════════════════════════════════════════════════════════════════

describe("Batch 31 — tab.layout 内部布局的标签拖到主树：默认仍被跨层拒绝", () => {
  it("inner-b 的 INNER_B2 拖到 outer-g → computeDropTarget() 为 null、outer-g 收不到（tab.layout 语义不变）", () => {
    setTree(hostTreeWithLayout());
    renderTree();

    expect(groupEl("inner-b"), "inner-b（tab.layout 内层组）应渲染").toBeTruthy();
    const srcTab = tabEl("inner-b", "INNER_B2");
    expect(srcTab, "INNER_B2 标签条项应存在").toBeTruthy();

    const outerBefore = findGroup(getTree(), "outer-g")!.tabs.length;
    const innerBefore = findGroupAnyRoot("inner-b")!.tabs.length;

    // mousedown → mousemove（落点在 outer-g content 区）→ 断言 computeDropTarget 被拒，然后 mouseup
    const target = groupEl("outer-g")!;
    mockRect(target, { left: 400, top: 100, width: 200, height: 200 });
    act(() => { srcTab!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })); });
    act(() => { document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 500, clientY: 200 })); });
    expect(computeDropTarget(), "tab.layout 来源拖到主树组应被跨层拒绝（默认 same-scope）").toBeNull();
    act(() => { document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX: 500, clientY: 200 })); });

    // outer-g 没收到；inner-b 原样（未被摘走、也没变成浮窗）
    expect(findGroup(getTree(), "outer-g")!.tabs.length).toBe(outerBefore);
    const innerAfter = findGroupAnyRoot("inner-b")!.tabs;
    expect(innerAfter.length).toBe(innerBefore);
    expect(innerAfter.some((t) => t.id === "ib2")).toBe(true);
  });

  it("同一 host-tab 下：tab.floats 的 fg-l-g 拖到 outer-g 成功（tab.layout 与 tab.floats 语义分明）", () => {
    setTree(hostTreeWithLayout());
    renderTree();

    const srcTab = tabEl("fg-l-g", "FLOAT_T1");
    expect(srcTab, "fg-l-g 的 FLOAT_T1 标签条项应存在").toBeTruthy();
    const outerBefore = findGroup(getTree(), "outer-g")!.tabs.length;

    dragFloatTabToOuterGroup(srcTab!);

    const outerAfter = findGroup(getTree(), "outer-g")!.tabs;
    expect(outerAfter.some((t) => t.panelId === "sk-c")).toBe(true);
    expect(outerAfter.length).toBe(outerBefore + 1);
  });
});