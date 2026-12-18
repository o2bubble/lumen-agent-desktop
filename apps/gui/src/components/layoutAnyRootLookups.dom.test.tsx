// @vitest-environment happy-dom
//
// Batch 12 / 票 31：LayoutRenderer 的查找要跨根（浮窗/原生窗口内层布局的菜单/拖动/拖拽）。
//
// 修复前 12 处 `findXxx(getTree(), id)` 只搜主树 → 浮窗里带 tab.layout 的内层组
// 经这些查找找不到（实测：分隔条拖不动、菜单缺项、拖拽 sourceScope 判错）。
//
// 这里在真 DOM 里渲染 FloatingRenderer（浮窗内层 LayoutNodeView），并与主树内相同
// 形状的内层组对照（两个独立 root 容器 —— 同一 root 会被后一次 render 覆盖）：
//  1. 浮窗内层标签的右键菜单（buildTabMenu）与树内一致，含「面板更新时自动展开」「浮到本标签内」。
//  2. 浮窗内层组的胶囊「更多」菜单（buildChipMoreMenu）与树内一致，含「折叠这一组」「悬停时自动展开」。
//  3. 浮窗内层 split 分隔条拖动后 sizes 改变（修复前 findSplit(getTree()) → null → 直接 return）。
//  4. 浮窗内层组的拖拽作用域（prepareDrag→sourceScope）与树内内层组行为一致：
//     同作用域内拖动生效、跨作用域被默认拒绝（修复前 sourceScope 被当成 ROOT → 判错）。
//  5. 浮窗内层组的折叠按钮（hasParentSplit 跨根 = 2847 行）与树内一致。

import { describe, it, expect, beforeEach, beforeAll, afterEach } from "vitest";
import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import LayoutRenderer from "./LayoutRenderer";
import FloatingRenderer from "./FloatingRenderer";
import { peekCtxMenu, hideCtxMenu } from "./ContextMenu";
import { registerPanel } from "../stores/panelRegistry";
import {
  resetLayout, setTree, getTree, addFloatingPanel, getFloatingPanels, removeFloatingPanel,
  findGroup, setGroupHoverExpand,
} from "../stores/layoutStore";
import type { TabInstance, TabGroup } from "../types/layout";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  for (const id of ["host", "sk-a", "sk-b", "other"]) {
    registerPanel({
      id, title: id, icon: "default", defaultView: "main",
      views: [{ id: "main", title: id, render: () => React.createElement("span", null, id) }],
    });
  }
});

const tab = (id: string, panelId: string, title = id): TabInstance => ({ id, panelId, title, icon: "default" });

/**
 * 带内部布局的宿主标签：
 *   host-tab-<suffix> (host)
 *     └ layout: split "split-<suffix>" (vertical, [50,50])
 *         ├ inner-a-<suffix>: it-a-<suffix>, ia-<suffix>
 *         └ inner-group-<suffix>: it-b-<suffix>, ib-<suffix>
 */
function hostTab(suffix: string): TabInstance {
  return {
    ...tab(`host-tab-${suffix}`, "host", "Host"),
    layout: {
      type: "split", id: `split-${suffix}`, direction: "vertical", sizes: [50, 50],
      children: [
        {
          type: "group", id: `inner-a-${suffix}`, activeTabId: `it-a-${suffix}`,
          tabs: [tab(`it-a-${suffix}`, "sk-a", "SK A"), tab(`ia-${suffix}`, "other", "Other A")],
        },
        {
          type: "group", id: `inner-group-${suffix}`, activeTabId: `it-b-${suffix}`,
          tabs: [tab(`it-b-${suffix}`, "sk-b", "SK B"), tab(`ib-${suffix}`, "other", "Other B")],
        },
      ],
    },
  };
}

// 两个独立 root 容器：树（LayoutRenderer）与浮窗（FloatingRenderer）同时可见。
let treeContainer: HTMLDivElement;
let floatContainer: HTMLDivElement;
let treeRoot: Root;
let floatRoot: Root;
let rafOrig: typeof requestAnimationFrame;
let crafOrig: typeof cancelAnimationFrame;
const createdFloatingIds: string[] = [];

beforeEach(() => {
  resetLayout();
  hideCtxMenu();
  treeContainer = document.createElement("div");
  floatContainer = document.createElement("div");
  document.body.appendChild(treeContainer);
  document.body.appendChild(floatContainer);
  treeRoot = createRoot(treeContainer);
  floatRoot = createRoot(floatContainer);
  rafOrig = globalThis.requestAnimationFrame;
  crafOrig = globalThis.cancelAnimationFrame;
  (globalThis as any).requestAnimationFrame = (cb: FrameRequestCallback) => { cb(0); return 1; };
  (globalThis as any).cancelAnimationFrame = () => {};
});

afterEach(() => {
  act(() => treeRoot.unmount());
  act(() => floatRoot.unmount());
  treeContainer.remove();
  floatContainer.remove();
  while (createdFloatingIds.length) removeFloatingPanel(createdFloatingIds.pop()!);
  globalThis.requestAnimationFrame = rafOrig;
  globalThis.cancelAnimationFrame = crafOrig;
  hideCtxMenu();
});

// ── 辅助：主树内层组 / 浮窗内层组（同形状）──

/** 主树：一个外层组 g-<suffix>，含带 layout 的 host-tab；另带普通标签。 */
function treeWithInner(suffix: string): TabGroup {
  const outer: TabGroup = {
    type: "group", id: `tree-outer-${suffix}`, activeTabId: `host-tab-${suffix}`,
    tabs: [hostTab(suffix), tab(`tplain-${suffix}`, "other", "Plain Tree")],
  };
  act(() => setTree(outer));
  return outer;
}

/** 浮窗：一个 group 含带 layout 的 host-tab + plain-tab。 */
function addFloatWithInner(suffix: string): string {
  const id = addFloatingPanel({
    type: "group", id: `float-group-${suffix}`, activeTabId: `host-tab-${suffix}`,
    tabs: [hostTab(suffix), tab("plain-tab", "other", "Plain")],
  } as any, 20, 20, 600, 400);
  createdFloatingIds.push(id);
  return id;
}

function renderTree() { act(() => { treeRoot.render(<LayoutRenderer />); }); }
function renderFloats() { act(() => { floatRoot.render(<FloatingRenderer />); }); }

/** 在容器里按组的 data-group-id 找组元素。 */
function groupEl(root: HTMLElement, groupId: string): HTMLElement | null {
  return root.querySelector(`[data-group-id="${groupId}"]`) as HTMLElement | null;
}

/** 在组容器里按 title 找标签元素。 */
function tabEl(root: HTMLElement, groupId: string, title: string): HTMLElement | null {
  const g = groupEl(root, groupId);
  if (!g) return null;
  return g.querySelector(`[title="${title}"]`) as HTMLElement | null;
}

function rightClick(el: Element) {
  act(() => {
    el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
  });
}

function menuLabels(items: { label?: string; separator?: boolean }[]) {
  return items.map((i) => (i.separator ? "---" : (i.label ?? "")));
}

// ════════════════════════════════════════════════════════════════════════
//  1) 浮窗内层标签的右键菜单 —— 与树内一致（buildTabMenu 的 1687 / 1741 / 1776 行）
// ════════════════════════════════════════════════════════════════════════

describe("票 31 — 浮窗内层标签右键菜单（buildTabMenu）与树内一致", () => {
  it("浮窗内层标签 it-b：菜单含「面板更新时自动展开」「浮到本标签内」，项列表与树内内层标签相同", () => {
    treeWithInner("tree");
    addFloatWithInner("float");
    renderTree();
    renderFloats();

    // ── 浮窗内层标签 it-b-float 的右键菜单 ──
    const floatTabEl = tabEl(floatContainer, "inner-group-float", "SK B");
    expect(floatTabEl, "浮窗内层标签应渲染出来").toBeTruthy();
    rightClick(floatTabEl!);
    const floatMenu = peekCtxMenu();
    expect(floatMenu).toBeTruthy();
    const floatLabels = menuLabels(floatMenu!.items);

    // ── 树内内层标签 it-b-tree 的右键菜单 ──
    hideCtxMenu();
    const treeTabEl = tabEl(treeContainer, "inner-group-tree", "SK B");
    expect(treeTabEl, "树内内层标签应渲染出来").toBeTruthy();
    rightClick(treeTabEl!);
    const treeMenu = peekCtxMenu();
    expect(treeMenu).toBeTruthy();
    const treeLabels = menuLabels(treeMenu!.items);

    // 浮窗内层 / 树内内层 —— 菜单项列表完全一致
    expect(treeLabels).toContain("浮到本标签内");
    expect(floatLabels).toContain("浮到本标签内");
    expect(treeLabels.length).toBeGreaterThan(3);
    expect(floatLabels).toEqual(treeLabels);

    // 必含项（修复前浮窗内层这两项都缺）
    expect(floatLabels.some((l) => l.includes("面板更新时自动展开"))).toBe(true);
    expect(floatLabels.some((l) => l.includes("浮到本标签内"))).toBe(true);
  });

  it("浮窗内层标签与外层标签菜单不同：外层有「新建布局」，内层没有", () => {
    treeWithInner("float2");
    addFloatWithInner("float2");
    renderTree();
    renderFloats();

    // 树内外层 host 标签（带 layout 的外层标签）走 buildTabMenu → 有「新建布局」
    const hostEl = tabEl(treeContainer, "tree-outer-float2", "Host");
    expect(hostEl, "树内外层 host 标签应存在").toBeTruthy();
    rightClick(hostEl!);
    const hostLabels = menuLabels(peekCtxMenu()!.items);
    expect(hostLabels.some((l) => l.includes("新建布局"))).toBe(true);

    hideCtxMenu();
    const innerEl = tabEl(floatContainer, "inner-group-float2", "SK B")!;
    rightClick(innerEl);
    const innerLabels = menuLabels(peekCtxMenu()!.items);
    expect(innerLabels.some((l) => l.includes("新建布局"))).toBe(false);
    // 内层标签的菜单与树内外层标签菜单不同（不是同一份）
    expect(innerLabels).not.toEqual(hostLabels);
  });

  it("buildTabMenu 的 tabCount 跨根（1687 行）：浮窗内层组是 pinned 组时「关闭标签」按该组标签数判 disabled", () => {
    // 主树清空 —— 否则 resetLayout() 的默认树里也有 sidebar-left 组，
    // 修复前的 findGroup(getTree(), "sidebar-left") 也能命中，测不出跨根。
    act(() => setTree({ type: "group", id: "main-group", tabs: [], activeTabId: null } as any));
    // PINNED_GROUPS 含 "sidebar-left"（单标签时 pinned 规则会禁用「关闭标签」）。
    // 浮窗里用 pinned 组 id 作为内层组 id：浮窗内层有 2 个标签 → 关闭**可用**。
    // 修复前 findGroup(getTree(), groupId) → null → tabCount=0 → isPinned && 0<=1 → disabled。
    const pinnedGroupId = "sidebar-left";
    addFloatingPanel({
      type: "group", id: "float-pinned", activeTabId: "host-tab-pin",
      tabs: [
        {
          ...tab("host-tab-pin", "host", "Host"),
          layout: {
            type: "split", id: "split-pin", direction: "vertical", sizes: [50, 50],
            children: [
              { type: "group", id: "inner-a-pin", activeTabId: "ap", tabs: [tab("ap", "sk-a", "A")] },
              {
                type: "group", id: pinnedGroupId, activeTabId: "bp",
                tabs: [tab("bp", "sk-b", "SK B"), tab("bp2", "other", "Other B")],
              },
            ],
          },
        },
        tab("plain-pin", "other", "Plain"),
      ],
    } as any, 0, 0, 500, 300);
    createdFloatingIds.push(createdFloatingIds[createdFloatingIds.length - 1]);
    // 上面 addFloatingPanel 的返回 id 没拿到 → 取最后一条
    createdFloatingIds.pop();
    createdFloatingIds.push(getFloatingPanels()[getFloatingPanels().length - 1].id);
    renderFloats();

    // 浮窗内层 pinned 组里的一个标签右键 → 「关闭标签」可用（组有 2 个标签）
    const innerTabEl = tabEl(floatContainer, pinnedGroupId, "SK B");
    expect(innerTabEl, "浮窗内层 pinned 组标签应渲染").toBeTruthy();
    rightClick(innerTabEl!);
    const close = peekCtxMenu()!.items.find((i) => (i.label ?? "").includes("关闭标签"))!;
    expect(close).toBeDefined();
    expect(close.disabled).toBe(false);
  });

  it("浮窗内层复合标签的右键菜单（buildCompoundGroupMenu 1931 行）与树内一致", () => {
    // 同上：主树清空，避免默认树里的 sidebar-left 组让修复前也能命中。
    act(() => setTree({ type: "group", id: "main-group", tabs: [], activeTabId: null } as any));
    // 复合标签（children）放浮窗内层组：关闭按钮 disabled = isPinned && tabCount<=1。
    // 同样用 pinned 组 id：组里有 2 个标签 → 关闭可用（修复前 tabCount=0 → disabled）。
    const pinnedGroupId = "sidebar-left";
    const compound = (id: string): TabInstance => ({
      id, panelId: "", title: "Group", icon: "compoundGroup" as any,
      children: [tab(`${id}-c1`, "sk-a", "A"), tab(`${id}-c2`, "sk-b", "B")],
      activeChildId: `${id}-c1`,
    });
    addFloatingPanel({
      type: "group", id: "float-compound", activeTabId: "host-tab-cp",
      tabs: [
        {
          ...tab("host-tab-cp", "host", "Host"),
          layout: {
            type: "split", id: "split-cp", direction: "vertical", sizes: [50, 50],
            children: [
              { type: "group", id: "inner-a-cp", activeTabId: "ap", tabs: [tab("ap", "sk-a", "A")] },
              {
                type: "group", id: pinnedGroupId, activeTabId: "cmp",
                tabs: [compound("cmp"), tab("second", "other", "Other")],
              },
            ],
          },
        },
        tab("plain-cp", "other", "Plain"),
      ],
    } as any, 0, 0, 500, 300);
    createdFloatingIds.push(getFloatingPanels()[getFloatingPanels().length - 1].id);
    renderFloats();

    const cmpTabEl = tabEl(floatContainer, pinnedGroupId, "Group");
    expect(cmpTabEl, "浮窗内层复合标签应渲染").toBeTruthy();
    rightClick(cmpTabEl!);
    const items = peekCtxMenu()!.items;
    const labels = menuLabels(items);
    // 复合菜单内容：浮动标签 / 在新窗口打开(禁用) / 解散分组 / 更换图标 / 关闭标签
    expect(labels.some((l) => l.includes("解散分组"))).toBe(true);
    const close = items.find((i) => (i.label ?? "").includes("关闭标签"))!;
    expect(close).toBeDefined();
    expect(close.disabled).toBe(false); // 组有 2 个标签（含复合标签本身）→ 不因 pinned 判禁用
  });
});

// ════════════════════════════════════════════════════════════════════════
//  2) 浮窗内层组的胶囊「更多」菜单 —— 与树内一致（buildChipMoreMenu 的 1866/1867/1871 行）
// ════════════════════════════════════════════════════════════════════════

describe("票 31 — 浮窗内层组胶囊「更多」菜单（buildChipMoreMenu）与树内一致", () => {
  /** 在容器里点某个组的胶囊「更多」按钮，返回菜单项 label 序列（含分隔线 "---"）。 */
  function openChipMore(root: HTMLElement, groupId: string) {
    const g = groupEl(root, groupId);
    expect(g, `组 ${groupId} 应存在`).toBeTruthy();
    const more = g!.querySelector('[data-od-id="lm-chip-more"]') as HTMLElement | null;
    expect(more, `组 ${groupId} 的「更多」按钮应存在`).toBeTruthy();
    act(() => { more!.click(); });
    const pop = g!.querySelector(".lm-pop") as HTMLElement | null;
    expect(pop, `组 ${groupId} 的更多菜单应打开`).toBeTruthy();
    // 直接 children 里 .lm-pop-it 与分隔 div；用 textContent + 分隔线标记
    return Array.from(pop!.children).map((el) =>
      el.classList.contains("lm-pop-it") ? (el.textContent ?? "").trim() : "---");
  }

  function closeChipMore(root: HTMLElement, groupId: string) {
    const g = groupEl(root, groupId);
    const more = g?.querySelector('[data-od-id="lm-chip-more"]') as HTMLElement | null;
    if (more) act(() => { more.click(); });
  }

  it("浮窗内层组与树内内层组的菜单项列表相同，均含「折叠这一组」「悬停时自动展开」", () => {
    treeWithInner("c-tree");
    addFloatWithInner("c-float");
    renderTree();
    renderFloats();

    const treeLabels = openChipMore(treeContainer, "inner-group-c-tree");
    closeChipMore(treeContainer, "inner-group-c-tree");

    const floatLabels = openChipMore(floatContainer, "inner-group-c-float");
    closeChipMore(floatContainer, "inner-group-c-float");

    // 树内内层组基线：有父 split → 有折叠/悬停展开
    expect(treeLabels.some((l) => l.includes("折叠这一组"))).toBe(true);
    expect(treeLabels.some((l) => l.includes("悬停时自动展开"))).toBe(true);
    // 浮窗内层组：与树内一致
    expect(floatLabels).toEqual(treeLabels);
    expect(floatLabels.some((l) => l.includes("折叠这一组"))).toBe(true);
    expect(floatLabels.some((l) => l.includes("悬停时自动展开"))).toBe(true);
  });

  it("buildChipMoreMenu 的 group 状态（1866 行）跨根：浮窗内层组 hoverExpand 时「悬停时自动展开」带 ✓（与树内一致）", () => {
    // group 只在菜单里提供状态字段（visibility / tabStyle / alwaysShowTabBar / hoverExpand）。
    // 折叠态不渲染胶囊（点不到）→ 用 hoverExpand（展开态也能开）观察 group 是否解析到。
    // 修复前 findGroup(getTree(), groupId) → null → hoverExpand 恒 false → ✓ 丢。
    treeWithInner("s-tree");
    addFloatWithInner("s-float");
    const fpId = createdFloatingIds[createdFloatingIds.length - 1];
    // 用 store API 设 hoverExpand（setTree 会规范化，直接手改树里的字段会被抹掉）
    act(() => {
      setGroupHoverExpand("inner-group-s-tree", true);
      setGroupHoverExpand("inner-group-s-float", true);
    });
    renderTree();
    renderFloats();

    const treeLabels = openChipMore(treeContainer, "inner-group-s-tree");
    closeChipMore(treeContainer, "inner-group-s-tree");
    const floatLabels = openChipMore(floatContainer, "inner-group-s-float");
    closeChipMore(floatContainer, "inner-group-s-float");

    const hoverLabel = (ls: string[]) => ls.find((l) => l.includes("悬停时自动展开")) ?? "";
    expect(hoverLabel(treeLabels).startsWith("✓ ")).toBe(true);
    expect(hoverLabel(floatLabels).startsWith("✓ ")).toBe(true);
    expect(floatLabels).toEqual(treeLabels);
    void fpId;
  });
});

// ════════════════════════════════════════════════════════════════════════
//  3) 浮窗内层 split 的分隔条拖动 —— sizes 改变（useSplitResize 的 274 行）
// ════════════════════════════════════════════════════════════════════════

describe("票 31 — 浮窗内层 split 分隔条拖动生效", () => {
  function mousedown(el: Element, clientY: number) {
    act(() => { el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, clientX: 0, clientY })); });
  }
  function mousemove(clientY: number) {
    act(() => { document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 0, clientY })); });
  }
  function mouseup(clientY: number) {
    act(() => { document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX: 0, clientY })); });
  }

  /** vertical split：子节点 offsetHeight 挂可变值（container = 600）。 */
  function mockVerticalHeights(divider: HTMLElement, initial: number[], containerHeight = 600) {
    const split = divider.parentElement as HTMLElement;
    const kids = Array.from(split.children) as HTMLElement[];
    const state = { heights: initial };
    kids.forEach((k, i) =>
      Object.defineProperty(k, "offsetHeight", { configurable: true, get: () => state.heights[i] }));
    Object.defineProperty(split, "offsetHeight", { configurable: true, get: () => containerHeight });
    return { kids, set: (next: number[]) => { state.heights = next; } };
  }

  it("拖动浮窗内层 split 分隔条 → 该 split 的 sizes 改变（修复前 null → 直接 return）", () => {
    const fpId = addFloatWithInner("drag");
    renderFloats();

    // 浮窗内层 split 的分隔条：在 inner-a-drag / inner-group-drag 之间
    const innerGroupEl = groupEl(floatContainer, "inner-group-drag");
    expect(innerGroupEl, "浮窗内层组应渲染").toBeTruthy();
    // wrapper（SplitView 子节点）→ split 容器 → .lm-divider
    const wrapper = innerGroupEl!.parentElement! as HTMLElement;
    const split = wrapper.parentElement! as HTMLElement;
    const divider = split.querySelector(".lm-divider") as HTMLElement | null;
    expect(divider, "浮窗内层 split 应有分隔条").toBeTruthy();

    const kids = Array.from(split.children) as HTMLElement[];
    expect(kids.length).toBe(3);
    expect(kids[0].contains(groupEl(floatContainer, "inner-a-drag"))).toBe(true);
    expect(kids[2].contains(innerGroupEl)).toBe(true);

    const { set } = mockVerticalHeights(divider!, [300, 0, 300]);

    // 拖 100px（clientY 0 → 100）；模拟浏览器把 A 拉高到 400、B 压到 200
    mousedown(divider!, 0);
    set([400, 0, 200]);
    mousemove(100);
    mouseup(100);

    const fp = getFloatingPanels().find((f) => f.id === fpId)!;
    const inner = (fp.group.tabs[0] as any).layout;
    expect(inner.sizes[0]).toBeCloseTo((400 / 600) * 100, 1);
    expect(inner.sizes[1]).toBeCloseTo((200 / 600) * 100, 1);
    expect(inner.sizes.reduce((a: number, b: number) => a + b, 0)).toBeCloseTo(100, 5);
    // 不再是 [50, 50]
    expect(inner.sizes).not.toEqual([50, 50]);
  });
});

// ════════════════════════════════════════════════════════════════════════
//  4) 浮窗内层组的拖拽作用域 —— 与树内内层组行为一致（prepareDrag 的 829 行）
// ════════════════════════════════════════════════════════════════════════

describe("票 31 — 浮窗内层组 prepareDrag 的 sourceScope 与树内内层组一致", () => {
  // sourceScope 是模块私有（不可直接读）—— 通过「行为」观察：
  //  同作用域内（同一内部布局的兄弟组）的落点接受 → 拖过去生效（目标组 addTab）；
  //  跨作用域（外层根落点 / 另一个内部布局）被默认拒绝（dragCrossScope 未开）。
  // 修复前：浮窗内层组 owner=null → sourceScope=ROOT_SCOPE →
  //  同一内部布局内拖到兄弟组会被当成跨作用域（ROOT vs tab:host-tab）拒绝。

  /** 给 element 挂 getBoundingClientRect 固定矩形。 */
  function mockRect(el: HTMLElement, r: { left: number; top: number; width: number; height: number }) {
    Object.defineProperty(el, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: r.left, top: r.top, width: r.width, height: r.height,
        right: r.left + r.width, bottom: r.top + r.height, x: r.left, y: r.top, toJSON: () => ({}) }),
    });
  }

  /** 用真实 DOM 事件：把 inner-a 的 "SK A" 标签拖到同一内部布局内的 inner-group 组内容区。 */
  function dragToSiblingGroup(root: HTMLElement, suffix: string) {
    const srcTab = tabEl(root, `inner-a-${suffix}`, "SK A");
    const targetGroup = groupEl(root, `inner-group-${suffix}`);
    expect(srcTab, "源内层标签应存在").toBeTruthy();
    expect(targetGroup, "目标内层组应存在").toBeTruthy();

    // 目标组矩形（content zone 落在矩形内）；mouse 点 (500, 200) 在矩形 [400,100,200,200] 内
    mockRect(targetGroup!, { left: 400, top: 100, width: 200, height: 200 });

    act(() => { srcTab!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })); });
    act(() => { document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 500, clientY: 200 })); });
    act(() => { document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX: 500, clientY: 200 })); });
  }

  it("树内内层组：同内部布局内拖到兄弟组 → 目标组收到标签（基线行为）", () => {
    treeWithInner("d-tree");
    renderTree();

    const before = findGroup(getTree(), "inner-group-d-tree")!.tabs.length;
    dragToSiblingGroup(treeContainer, "d-tree");
    const after = findGroup(getTree(), "inner-group-d-tree")!.tabs.length;

    expect(after).toBe(before + 1);
  });

  it("浮窗内层组：同内部布局内拖到兄弟组 → 目标组收到标签（与树内一致；修复前 sourceScope=ROOT 被拒）", () => {
    const fpId = addFloatWithInner("d-float");
    renderFloats();

    const tabsBefore = ((getFloatingPanels().find((f) => f.id === fpId)!.group.tabs[0] as any).layout.children[1].tabs as any[]).length;
    dragToSiblingGroup(floatContainer, "d-float");
    const tabsAfter = ((getFloatingPanels().find((f) => f.id === fpId)!.group.tabs[0] as any).layout.children[1].tabs as any[]).length;

    expect(tabsAfter).toBe(tabsBefore + 1);
  });
});

// ════════════════════════════════════════════════════════════════════════
//  5) 浮窗内层组的折叠按钮 —— hasParentSplit 跨根（2847 行）
// ════════════════════════════════════════════════════════════════════════

describe("票 31 — 浮窗内层组的折叠按钮（hasParentSplit 跨根）", () => {
  const collapseBtn = (root: HTMLElement, groupId: string) =>
    root.querySelector(`[data-group-id="${groupId}"] [data-od-id="lm-collapse-group"]`) as HTMLElement | null;

  it("浮窗内层组（有父 split）渲染折叠按钮，与树内内层组一致", () => {
    treeWithInner("col-tree");
    addFloatWithInner("col-float");
    renderTree();
    renderFloats();

    expect(collapseBtn(treeContainer, "inner-group-col-tree"), "树内内层组应有折叠按钮").toBeTruthy();
    expect(collapseBtn(floatContainer, "inner-group-col-float"), "浮窗内层组应有折叠按钮（修复前缺失）").toBeTruthy();
  });
});

// ════════════════════════════════════════════════════════════════════════
//  6) 浮窗内层组的胶囊「浮动」= 浮到本标签内（floatAction 的 2189 行）
// ════════════════════════════════════════════════════════════════════════

describe("票 31 — 浮窗内层组胶囊「浮动」→ 浮到所属外层标签内部（findOuterGroupOfTabIdAnyRoot）", () => {
  it("点浮窗内层组的浮动按钮：内层标签变成 host 标签的内部浮窗（floats=1），而非飞到全局浮窗", () => {
    const fpId = addFloatWithInner("flt");
    renderFloats();

    const beforeFloating = getFloatingPanels().length;
    const innerGroupEl = groupEl(floatContainer, "inner-group-flt")!;
    const floatBtn = innerGroupEl.querySelector('[data-od-id="lm-chip-float"]') as HTMLElement | null;
    expect(floatBtn, "浮窗内层组应有浮动按钮").toBeTruthy();
    act(() => { floatBtn!.click(); });

    // host-tab 的内层标签浮到本标签内 → host-tab.floats 多一个
    const hostTab = (getFloatingPanels().find((f) => f.id === fpId)!.group.tabs[0] as any);
    expect(hostTab.floats ?? [], "应挂在所属外层标签的 floats 里（修复前 owner=null → 飞到全局）").toHaveLength(1);
    // 全局浮窗数量没变（不是 createFloatingFromTab）
    expect(getFloatingPanels().length).toBe(beforeFloating);
    // 源组少一个标签（被搬到浮窗里）
    const inner = hostTab.layout.children[1];
    expect(inner.tabs.map((t: any) => t.id)).not.toContain("it-b-flt");
  });
});

// ════════════════════════════════════════════════════════════════════════
//  7) 同组 content zone 合并（1459 行 findGroupAnyRoot().activeTabId）
// ════════════════════════════════════════════════════════════════════════

describe("票 31 — 同组 content zone 拖拽合并（1459 行 findGroupAnyRoot(groupId)?.activeTabId）", () => {
  /** 给 element 挂 getBoundingClientRect 固定矩形。 */
  function mockRect(el: HTMLElement, r: { left: number; top: number; width: number; height: number }) {
    Object.defineProperty(el, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: r.left, top: r.top, width: r.width, height: r.height,
        right: r.left + r.width, bottom: r.top + r.height, x: r.left, y: r.top, toJSON: () => ({}) }),
    });
  }

  it("浮窗内层组内：把非活动标签拖到本组 content zone → 合并进活动标签（children 生效，组只剩 1 个标签）", () => {
    const fpId = addFloatWithInner("mrg");
    renderFloats();

    // inner-group-mrg: active = it-b-mrg (SK B)，另有 ib-mrg (Other B)
    const groupElmt = groupEl(floatContainer, "inner-group-mrg")!;
    mockRect(groupElmt, { left: 0, top: 0, width: 300, height: 300 });

    // 拖 ib-mrg（非活动标签）到本组 content 区（鼠标点 150, 200 落在 group 矩形内、非 bar 区）
    const srcTab = tabEl(floatContainer, "inner-group-mrg", "Other B")!;
    act(() => { srcTab.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })); });
    act(() => { document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 150, clientY: 200 })); });
    act(() => { document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX: 150, clientY: 200 })); });

    const inner = (getFloatingPanels().find((f) => f.id === fpId)!.group.tabs[0] as any).layout.children[1];
    // 合并后组里只剩活动标签 it-b-mrg（它变成复合：children 含 ib-mrg 的面板）
    expect(inner.tabs.map((t: any) => t.id)).toEqual(["it-b-mrg"]);
    expect((inner.tabs[0].children ?? []).length).toBeGreaterThanOrEqual(2);
  });
});

// ════════════════════════════════════════════════════════════════════════
//  8) 浮窗内层组拖到空白 → 变成所属外层标签的内部浮窗（executeDrop 1334 行）
// ════════════════════════════════════════════════════════════════════════

describe("票 31 — 浮窗内层标签拖到空白 → 变成所属外层标签的内部浮窗（executeDrop 1334 行）", () => {
  it("拖浮窗内层标签到无落点处松手：变成外层 host 的内部浮窗（floats=1），不飞到全局浮窗", () => {
    const fpId = addFloatWithInner("drop");
    renderFloats();

    const beforeFloating = getFloatingPanels().length;
    const srcTab = tabEl(floatContainer, "inner-a-drop", "SK A")!;

    // executeDrop 需要宿主容器 [data-tab-layout="<ownerTabId>"] 算浮窗位置 ——
    // 浮窗内层场景里没有这个容器（只有主树 TabLayoutMount 会给）→ 补一个。
    // 修复前 owner=null，连这个分支都进不去（直接 createFloatingFromTab 飞全局）。
    const hostMarker = document.createElement("div");
    hostMarker.setAttribute("data-tab-layout", "host-tab-drop");
    document.body.appendChild(hostMarker);

    act(() => { srcTab.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })); });
    // 移到无任何落点处（鼠标点 (5000, 5000) 远在一切矩形外）→ computeDropTarget null
    act(() => { document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 5000, clientY: 5000 })); });
    act(() => { document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX: 5000, clientY: 5000 })); });

    const hostTab = (getFloatingPanels().find((f) => f.id === fpId)!.group.tabs[0] as any);
    // 修复前：findOuterGroupOfTabId(getTree(), hostTabId) → null → 落到 createFloatingFromTab（全局浮窗 +1）
    expect(hostTab.floats ?? [], "应变成所属外层标签的内部浮窗（修复前会飞成全局浮窗）").toHaveLength(1);
    expect(getFloatingPanels().length).toBe(beforeFloating);
    hostMarker.remove();
  });
});

// ════════════════════════════════════════════════════════════════════════
//  9) 末列判定的胶囊「标签栏：竖排」方向（isRightmostColumnAnyRoot 1871 行）
// ════════════════════════════════════════════════════════════════════════

describe("票 31 — 末列判定跨根（isRightmostColumnAnyRoot 1871 行）", () => {
  /** 点某组胶囊「更多」里的「标签栏：竖排」，看结果 tabStyle。 */
  function clickBarVertical(root: HTMLElement, groupId: string) {
    const g = groupEl(root, groupId)!;
    const more = g.querySelector('[data-od-id="lm-chip-more"]') as HTMLElement;
    act(() => { more.click(); });
    const pop = g.querySelector(".lm-pop") as HTMLElement;
    const btn = Array.from(pop.querySelectorAll(".lm-pop-it"))
      .find((b) => (b.textContent ?? "").includes("标签栏：竖排")) as HTMLElement;
    expect(btn, "「标签栏：竖排」菜单项应存在").toBeTruthy();
    act(() => { btn.click(); });
  }

  it("浮窗内层组在最右列（横向 split 的最后子）→ 竖排条取 activity-right；树内内层组同规则", () => {
    // 浮窗内层 split 改成 horizontal → inner-group 是最后一列 → 最右 → activity-right
    addFloatingPanel({
      type: "group", id: "float-r", activeTabId: "host-tab-r",
      tabs: [
        {
          ...tab("host-tab-r", "host", "Host"),
          layout: {
            type: "split", id: "split-r", direction: "horizontal", sizes: [50, 50],
            children: [
              { type: "group", id: "inner-a-r", activeTabId: "ar", tabs: [tab("ar", "sk-a", "A")] },
              { type: "group", id: "inner-group-r", activeTabId: "br", tabs: [tab("br", "sk-b", "B")] },
            ],
          },
        },
        tab("plain-r", "other", "Plain"),
      ],
    } as any, 0, 0, 500, 300);
    createdFloatingIds.push(getFloatingPanels()[getFloatingPanels().length - 1].id);
    renderFloats();

    clickBarVertical(floatContainer, "inner-group-r");
    const inner = (getFloatingPanels().find((f) => f.id === createdFloatingIds[createdFloatingIds.length - 1])!
      .group.tabs[0] as any).layout.children[1];
    // 最右列 → activity-right（修复前 atRightEdge=false → 取 activity）
    expect(inner.tabStyle).toBe("activity-right");
  });

  it("浮窗内层组不在最右列（横向 split 的非末列）→ 竖排条取 activity", () => {
    addFloatingPanel({
      type: "group", id: "float-l", activeTabId: "host-tab-l",
      tabs: [
        {
          ...tab("host-tab-l", "host", "Host"),
          layout: {
            type: "split", id: "split-l", direction: "horizontal", sizes: [50, 50],
            children: [
              { type: "group", id: "inner-a-l", activeTabId: "al", tabs: [tab("al", "sk-a", "A")] },
              { type: "group", id: "inner-group-l", activeTabId: "bl", tabs: [tab("bl", "sk-b", "B")] },
            ],
          },
        },
        tab("plain-l", "other", "Plain"),
      ],
    } as any, 0, 0, 500, 300);
    createdFloatingIds.push(getFloatingPanels()[getFloatingPanels().length - 1].id);
    renderFloats();

    clickBarVertical(floatContainer, "inner-a-l");
    const inner = (getFloatingPanels().find((f) => f.id === createdFloatingIds[createdFloatingIds.length - 1])!
      .group.tabs[0] as any).layout.children[0];
    expect(inner.tabStyle).toBe("activity");
  });
});