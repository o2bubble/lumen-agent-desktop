// @vitest-environment happy-dom
//
// Batch 49 / 票 94：跨层拖拽 / 边界落点把内部布局「最后一个标签」移出源组 → 复制。
//
// 根因：`executeDrop` 有落点的路径都是「先 addTab / splitGroup 建目标，再 `cleanSource()`
// → `removeTab(sourceGroupId, tab.id)`」。内部布局只剩这一个标签时 `removeTab` 被
// `isLastInnerTab` 拦（warn 1 条），但目标侧已经建好 → 同一面板同时在源内部布局和目标组里。
// 已有保护只在 null target 的空白落点（票 14/89）与 `LayoutChip.floatAction` / `buildTabMenu`；
// 有落点的没保护。
//
// 修复：`executeDrop` 在 `if (!tab) return;` 之后（cleanSource 定义之前）加守卫 ——
// `!sourceFloatingId && !compoundParentId && isLastInnerTab(sourceGroupId, tab.id)` 且目标
// 「离开源组」（root-edge / 目标组不是源组 / edge-*）→ warn + 放弃。
// 同组 bar reorder / 同组 content 不动源组 → 不拦。
//
// 这里用真 DOM 挂载 `LayoutRenderer`，真实 document MouseEvent + `mockRect` 拖拽，再断言 store 状态。

import { describe, it, expect, beforeEach, beforeAll, afterEach } from "vitest";
import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import LayoutRenderer from "./LayoutRenderer";
import { registerPanel } from "../stores/panelRegistry";
import { dragCrossScope } from "../stores/dragCrossScope";
import { resetLayout, setTree, getTree, findGroup, findGroupAnyRoot } from "../stores/layoutStore";
import { getStatusMessages, clearStatusMessages } from "../stores/statusMsgStore";
import { t } from "../i18n";
import type { LayoutNode, TabInstance } from "../types/layout";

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

const hostTabWith = (inner: LayoutNode): TabInstance => ({
  ...tab("host-tab", "host", "Host"),
  layout: inner,
});

/** `outer-g → host-tab(layout: inner-a[ia(sk-a) sole, alwaysShowTabBar]) + plain(other)`。 */
function hostTree(): LayoutNode {
  return {
    type: "group", id: "outer-g", activeTabId: "host-tab",
    tabs: [
      hostTabWith({
        type: "group", id: "inner-a", activeTabId: "ia", alwaysShowTabBar: true,
        tabs: [tab("ia", "sk-a", "INNER_A")],
      }),
      tab("plain", "other", "Plain"),
    ],
  } as LayoutNode;
}

/** 对照：内层组有 2 个标签（`inner-a[ia(sk-a), ib(sk-b)]`），不是最后一个 → 正常移动。 */
function hostTreeTwoInnerTabs(): LayoutNode {
  return {
    type: "group", id: "outer-g", activeTabId: "host-tab",
    tabs: [
      hostTabWith({
        type: "group", id: "inner-a", activeTabId: "ia", alwaysShowTabBar: true,
        tabs: [tab("ia", "sk-a", "INNER_A"), tab("ib", "sk-b", "INNER_B")],
      }),
      tab("plain", "other", "Plain"),
    ],
  } as LayoutNode;
}

// ── DOM 挂载 ──

let container: HTMLDivElement;
let root: Root;
let rafOrig: typeof requestAnimationFrame;
let crafOrig: typeof cancelAnimationFrame;

beforeEach(() => {
  resetLayout();
  clearStatusMessages();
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
  clearStatusMessages();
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

/** `TabGroupView` 的标签项带 `title={tab.title}`。 */
function tabEl(groupId: string, title: string): HTMLElement | null {
  return groupEl(groupId)?.querySelector(`[title="${title}"]`) as HTMLElement | null;
}

function mockRect(el: HTMLElement, r: { left: number; top: number; width: number; height: number }) {
  Object.defineProperty(el, "getBoundingClientRect", {
    configurable: true,
    value: () => ({ left: r.left, top: r.top, width: r.width, height: r.height,
      right: r.left + r.width, bottom: r.top + r.height, x: r.left, y: r.top, toJSON: () => ({}) }),
  });
}

const outerTabs = () => findGroup(getTree(), "outer-g")!.tabs;
const innerTabs = (groupId = "inner-a") => findGroupAnyRoot(groupId)!.tabs;
const warnMessages = () => getStatusMessages().filter((m) => m.level === "warn");

/** 用真实 DOM 事件把 `srcEl` 拖到 `outer-g` 的 content zone（矩形 [400,100,200,200]；mouse (500,200)）。 */
function dragTabToOuterContent(srcEl: HTMLElement) {
  const target = groupEl("outer-g")!;
  expect(target, "outer-g 应渲染").toBeTruthy();
  mockRect(target, { left: 400, top: 100, width: 200, height: 200 });
  act(() => { srcEl.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })); });
  act(() => { document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 500, clientY: 200 })); });
  act(() => { document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX: 500, clientY: 200 })); });
}

// ════════════════════════════════════════════════════════════════════════
//  主用例：跨层开 + sole 内部标签拖到外层组 → 拦（不复制）
// ════════════════════════════════════════════════════════════════════════

describe("Batch 49 — 跨层开：内部布局最后一个标签拖到外层组被拦（票 94）", () => {
  it("inner-a 唯一的 INNER_A 拖到 outer-g content → outer-g 不含 sk-a、inner-a 仍 [ia]、warn 1 条", () => {
    dragCrossScope.__resetForTest(true);
    setTree(hostTree());
    renderTree();

    const srcTab = tabEl("inner-a", "INNER_A");
    expect(srcTab, "INNER_A 标签条项应存在").toBeTruthy();
    // 前置：确实是内部布局的最后一个标签
    expect(innerTabs().map((x) => x.id)).toEqual(["ia"]);
    const outerBefore = outerTabs().map((x) => x.id);

    dragTabToOuterContent(srcTab!);

    // 外层组没收到 sk-a（旧实现会多出一个 sk-a-xxxx → 同一面板复制）
    const outerAfter = outerTabs();
    expect(outerAfter.some((x) => x.panelId === "sk-a")).toBe(false);
    expect(outerAfter.map((x) => x.id)).toEqual(outerBefore);
    expect(outerAfter.map((x) => x.id)).toEqual(["host-tab", "plain"]);

    // 源内部布局原样：仍是唯一标签
    expect(innerTabs().map((x) => x.id)).toEqual(["ia"]);

    // 给了 1 条 warn 提示（文案走 i18n）
    const warns = warnMessages();
    expect(warns).toHaveLength(1);
    expect(warns[0].text).toBe(t("layout.lastInnerTabBlocked"));
  });
});

// ════════════════════════════════════════════════════════════════════════
//  对照组：跨层关 → 被 same-scope 拒绝（不回归，且不产生 warn）
// ════════════════════════════════════════════════════════════════════════

describe("Batch 49 — 对照：跨层关时同拖不动（不回归）", () => {
  it("cross-scope off：INNER_A 拖到 outer-g content → outer-g 不变、inner-a 仍 [ia]、无 warn", () => {
    dragCrossScope.__resetForTest(false);
    setTree(hostTree());
    renderTree();

    const srcTab = tabEl("inner-a", "INNER_A");
    expect(srcTab, "INNER_A 标签条项应存在").toBeTruthy();

    dragTabToOuterContent(srcTab!);

    expect(outerTabs().map((x) => x.id)).toEqual(["host-tab", "plain"]);
    expect(outerTabs().some((x) => x.panelId === "sk-a")).toBe(false);
    expect(innerTabs().map((x) => x.id)).toEqual(["ia"]);
    // 被作用域拒绝的路径不该冒出新守卫的 warn
    expect(warnMessages()).toHaveLength(0);
  });
});

// ════════════════════════════════════════════════════════════════════════
//  对照组：内层组有 2 个标签 → 不是「最后一个」→ 正常移动（不误拦）
// ════════════════════════════════════════════════════════════════════════

describe("Batch 49 — 对照：内层组有 2 个标签时跨层开 → 正常移动（不误拦）", () => {
  it("inner-a[ia(sk-a), ib(sk-b)] 拖 INNER_A 到 outer-g → outer-g 收到 sk-a、inner-a 少 ia", () => {
    dragCrossScope.__resetForTest(true);
    setTree(hostTreeTwoInnerTabs());
    renderTree();

    const srcTab = tabEl("inner-a", "INNER_A");
    expect(srcTab, "INNER_A 标签条项应存在").toBeTruthy();
    expect(innerTabs().map((x) => x.id)).toEqual(["ia", "ib"]);

    dragTabToOuterContent(srcTab!);

    // 目标收到了（新 id，panelId 仍是 sk-a）
    const outerAfter = outerTabs();
    expect(outerAfter.some((x) => x.panelId === "sk-a")).toBe(true);
    expect(outerAfter.filter((x) => x.panelId === "sk-a")).toHaveLength(1);
    // 源少了 ia，剩下 ib
    expect(innerTabs().map((x) => x.id)).toEqual(["ib"]);
    // 不误拦 → 没有 lastInnerTabBlocked 的 warn
    expect(warnMessages().some((m) => m.text === t("layout.lastInnerTabBlocked"))).toBe(false);
  });
});

// ════════════════════════════════════════════════════════════════════════
//  对照组：同组内重排（bar reorder）→ 不动源组 → 不拦
// ════════════════════════════════════════════════════════════════════════

describe("Batch 49 — 对照：同组内 bar reorder 不被拦（leavesSource=false）", () => {
  it("inner-a 的 INNER_A 拖到本组 bar（末尾 reorder）→ 仍在 inner-a 且顺序变为 [ib, ia]、无 blocked warn", () => {
    dragCrossScope.__resetForTest(true);
    setTree(hostTreeTwoInnerTabs());
    renderTree();

    const srcTab = tabEl("inner-a", "INNER_A");
    expect(srcTab, "INNER_A 标签条项应存在").toBeTruthy();
    expect(innerTabs().map((x) => x.id)).toEqual(["ia", "ib"]);

    // 走 bar zone 的 reorder：鼠标落在组顶部的 bar 区（y=105，组 rect top=100 → yPct=2.5% < 10）。
    // 先把 inner-a 的**末尾** ReorderHandle（beforeTabId=null）和组矩形都 mock 到鼠标点内；
    // computeDropTarget 的「排序把手」优先于组命中 → 目标 { groupId: "inner-a", zone: "bar", isReorder: true }。
    const handle = groupEl("inner-a")!.querySelectorAll("[data-tab-strip] > div");
    const lastHandle = handle[handle.length - 1] as HTMLElement;
    mockRect(lastHandle, { left: 600, top: 100, width: 60, height: 20 });
    mockRect(groupEl("inner-a")!, { left: 400, top: 100, width: 300, height: 200 });

    act(() => { srcTab!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })); });
    act(() => { document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 630, clientY: 110 })); });
    act(() => { document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX: 630, clientY: 110 })); });

    // 被 moveTab 重排：同一组里只是顺序变了（ia 被挪到末尾）——不走 addTab / 不离开源组
    expect(innerTabs().map((x) => x.id)).toEqual(["ib", "ia"]);
    expect(outerTabs().some((x) => x.panelId === "sk-a")).toBe(false);
    expect(warnMessages().some((m) => m.text === t("layout.lastInnerTabBlocked"))).toBe(false);
  });

  it("inner-a 的 INNER_A 拖到本组 content（落在 ai 上）→ 同组合并，不离开源组、无 blocked warn", () => {
    dragCrossScope.__resetForTest(true);
    setTree(hostTreeTwoInnerTabs());
    renderTree();

    const srcTab = tabEl("inner-a", "INNER_A");
    expect(srcTab, "INNER_A 标签条项应存在").toBeTruthy();
    const before = JSON.stringify(findGroupAnyRoot("inner-a")!.tabs);

    // 同组 content（非 bar）：鼠标落在组内中下部（y=200，组 rect [400,100,300,200] → yPct≈33%）
    const target = groupEl("inner-a")!;
    mockRect(target, { left: 400, top: 100, width: 300, height: 200 });
    act(() => { srcTab!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })); });
    act(() => { document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 500, clientY: 200 })); });
    act(() => { document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX: 500, clientY: 200 })); });

    // 活动标签就是自己 → 什么都不动（不离开源组、不报 blocked）
    expect(JSON.stringify(findGroupAnyRoot("inner-a")!.tabs)).toBe(before);
    expect(warnMessages().some((m) => m.text === t("layout.lastInnerTabBlocked"))).toBe(false);
  });
});
