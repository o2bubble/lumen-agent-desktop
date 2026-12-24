// @vitest-environment happy-dom
//
// Batch 51 / 票 96：复合标签作内部布局「最后一个标签」时 `buildCompoundGroupMenu` 的
// 「浮动标签」「关闭标签」未 disabled → 先建浮窗、`removeTab` 被 `isLastInnerTab` 拦 = 复制
// （票 14 / 95 同款）；且「关闭标签」点击后 `removeTab` 被拦（warn 1）。
//
// 形状：`win-group → host-tab(layout inner-a[comp(children: sk-a/sk-b) sole, alwaysShowTabBar]) + plain(other)`，
// `isLastInnerTab("inner-a", "comp") === true`。
// 菜单只在「单标签 + alwaysShowTabBar」的标签条上可右键（否则标签条隐藏）；折叠图标条同走此菜单。
//
// 这里用真 DOM 挂载 `LayoutRenderer`，真实 document contextmenu 事件 + `peekCtxMenu()`，
// 直接调用菜单项 action（绕 disabled）观察 store 状态与 warn。

import { describe, it, expect, beforeEach, beforeAll, afterEach } from "vitest";
import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import LayoutRenderer from "./LayoutRenderer";
import { peekCtxMenu, hideCtxMenu } from "./ContextMenu";
import { registerPanel } from "../stores/panelRegistry";
import {
  resetLayout, setTree, getFloatingPanels, removeFloatingPanel,
  findGroupAnyRoot, isLastInnerTab,
} from "../stores/layoutStore";
import { getStatusMessages, clearStatusMessages } from "../stores/statusMsgStore";
import { t } from "../i18n";
import type { LayoutNode, TabInstance, TabGroup } from "../types/layout";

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

/** 复合标签：children = [sk-a, sk-b]。 */
const compound = (id: string, title = "Comp"): TabInstance => ({
  id, panelId: "", title, icon: "compoundGroup" as any,
  children: [tab(`${id}-c1`, "sk-a", "A"), tab(`${id}-c2`, "sk-b", "B")],
  activeChildId: `${id}-c1`,
});

/** 带内部布局的宿主标签：`host-tab(layout: inner-a[...])`。 */
function hostTab(inner: LayoutNode): TabInstance {
  return { ...tab("host-tab", "host", "Host"), layout: inner };
}

/** `win-group → host-tab(layout inner-a[comp sole, alwaysShowTabBar]) + plain(other)`。 */
function hostTreeSoleCompound(): TabGroup {
  return {
    type: "group", id: "win-group", activeTabId: "host-tab",
    tabs: [
      hostTab({
        type: "group", id: "inner-a", activeTabId: "comp", alwaysShowTabBar: true,
        tabs: [compound("comp")],
      } as any),
      tab("plain", "other", "Plain"),
    ],
  } as TabGroup;
}

/** 对照：内层 2 个标签（`inner-a[comp, other-tab]`，alwaysShowTabBar）—— comp 不是最后一个。 */
function hostTreeTwoInnerTabs(): TabGroup {
  return {
    type: "group", id: "win-group", activeTabId: "host-tab",
    tabs: [
      hostTab({
        type: "group", id: "inner-a", activeTabId: "comp", alwaysShowTabBar: true,
        tabs: [compound("comp"), tab("other-tab", "other", "Other")],
      } as any),
      tab("plain", "other", "Plain"),
    ],
  } as TabGroup;
}

/** 对照：pinned 组（`sidebar-left`）单复合标签 —— 保留 `isPinned && tabCount <= 1` 判据。 */
function hostTreePinnedSingleCompound(): TabGroup {
  return {
    type: "group", id: "win-group", activeTabId: "host-tab",
    tabs: [
      hostTab({
        type: "group", id: "sidebar-left", activeTabId: "comp", alwaysShowTabBar: true,
        tabs: [compound("comp")],
      } as any),
      tab("plain", "other", "Plain"),
    ],
  } as TabGroup;
}

// ── DOM 挂载 ──

let container: HTMLDivElement;
let root: Root;
let rafOrig: typeof requestAnimationFrame;
let crafOrig: typeof cancelAnimationFrame;

beforeEach(() => {
  resetLayout();
  hideCtxMenu();
  clearStatusMessages();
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
  hideCtxMenu();
  clearStatusMessages();
  while (getFloatingPanels().length) removeFloatingPanel(getFloatingPanels()[0].id);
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

function rightClick(el: Element) {
  act(() => {
    el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
  });
}

const innerTabs = (groupId = "inner-a") => findGroupAnyRoot(groupId)!.tabs;
const warnMessages = () => getStatusMessages().filter((m) => m.level === "warn");

const item = (label: string) => peekCtxMenu()!.items.find((i) => i.label === label)!;

// ════════════════════════════════════════════════════════════════════════
//  1) sole 复合标签：菜单「浮动标签」「关闭标签」disabled，「解散分组」仍 enabled
// ════════════════════════════════════════════════════════════════════════

describe("票 96 — 复合标签作内层唯一标签时 buildCompoundGroupMenu 的禁用态", () => {
  it("右键 sole comp（alwaysShowTabBar）：浮动标签 / 关闭标签 disabled=true，解散分组 !disabled", () => {
    act(() => setTree(hostTreeSoleCompound()));
    expect(isLastInnerTab("inner-a", "comp"), "前提：comp 是内部布局最后标签").toBe(true);
    renderTree();

    const compEl = tabEl("inner-a", "Comp");
    expect(compEl, "inner-a 的 comp 标签应渲染（alwaysShowTabBar）").toBeTruthy();
    rightClick(compEl!);

    const menu = peekCtxMenu();
    expect(menu, "右键 comp 应打开菜单").toBeTruthy();

    const float = item("浮动标签");
    expect(float, "应有「浮动标签」").toBeDefined();
    expect(float.disabled, "「浮动标签」应 disabled（修复前 undefined）").toBe(true);

    const close = item("关闭标签");
    expect(close, "应有「关闭标签」").toBeDefined();
    expect(close.disabled, "「关闭标签」应 disabled（修复前 false）").toBe(true);

    const dissolve = item("解散分组");
    expect(dissolve, "应有「解散分组」").toBeDefined();
    expect(dissolve.disabled, "「解散分组」应仍 enabled（2 个 children）").toBeFalsy();

    // 其它项不动（Out of Scope）：在新窗口打开固定 disabled
    expect(item("在新窗口打开").disabled).toBe(true);
    expect(item("更换图标")).toBeDefined();
  });
});

// ════════════════════════════════════════════════════════════════════════
//  2) 直接调「浮动标签」action（绕 disabled）→ 不复制、warn 1 条
// ════════════════════════════════════════════════════════════════════════

describe("票 96 — sole comp 直接调「浮动标签」action → 兜底拦截", () => {
  it("action → floatingPanels 仍 0、inner-a.tabs 仍 [\"comp\"]、warn 1 条（lastInnerTabBlocked）", () => {
    act(() => setTree(hostTreeSoleCompound()));
    renderTree();
    rightClick(tabEl("inner-a", "Comp")!);

    const floatItem = item("浮动标签");
    expect(typeof floatItem.action, "「浮动标签」应有 action").toBe("function");

    const floatingBefore = getFloatingPanels().length;
    act(() => { floatItem.action!(); });

    expect(getFloatingPanels().length, "不应新增浮窗（修复前 +1 复制）").toBe(floatingBefore);
    expect(getFloatingPanels().length).toBe(0);
    expect(innerTabs().map((tabItem) => tabItem.id), "inner-a 仍保留 comp").toEqual(["comp"]);

    const warns = warnMessages();
    expect(warns, "应恰有 1 条 warn").toHaveLength(1);
    expect(warns[0].text).toBe(t("layout.lastInnerTabBlocked"));
  });
});

// ════════════════════════════════════════════════════════════════════════
//  3) 对照：内层 2 个标签 → 启用且动作正常
// ════════════════════════════════════════════════════════════════════════

describe("票 96 — 对照：内层 2 个标签时 comp 不是最后标签", () => {
  it("「浮动标签」「关闭标签」均 falsy；调「浮动标签」→ floatingPanels +1、inner-a 少 comp", () => {
    act(() => setTree(hostTreeTwoInnerTabs()));
    expect(isLastInnerTab("inner-a", "comp"), "前提：2 个标签时 comp 非最后标签").toBe(false);
    renderTree();

    rightClick(tabEl("inner-a", "Comp")!);

    expect(item("浮动标签").disabled, "2 标签时「浮动标签」应启用").toBeFalsy();
    expect(item("关闭标签").disabled, "2 标签时「关闭标签」应启用").toBeFalsy();

    const floatingBefore = getFloatingPanels().length;
    act(() => { item("浮动标签").action!(); });

    expect(getFloatingPanels().length, "浮窗应 +1").toBe(floatingBefore + 1);
    expect(innerTabs().map((tabItem) => tabItem.id), "inner-a 应少 comp").not.toContain("comp");
    expect(innerTabs().map((tabItem) => tabItem.id)).toEqual(["other-tab"]);
    expect(warnMessages().some((m) => m.text === t("layout.lastInnerTabBlocked")), "不应有 warn").toBe(false);
  });
});

// ════════════════════════════════════════════════════════════════════════
//  4) 对照：pinned 组单标签「关闭标签」仍 disabled（原判据保留）
// ════════════════════════════════════════════════════════════════════════

describe("票 96 — 对照：pinned 组单标签「关闭标签」仍 disabled", () => {
  it("sidebar-left 内 sole comp → 「关闭标签」disabled、其余启用态不变", () => {
    act(() => setTree(hostTreePinnedSingleCompound()));
    renderTree();

    const compEl = tabEl("sidebar-left", "Comp");
    expect(compEl, "pinned 组内的 comp 应渲染（alwaysShowTabBar）").toBeTruthy();
    rightClick(compEl!);

    expect(item("关闭标签").disabled, "pinned && tabCount<=1 → disabled").toBe(true);
    // 注意 pinned 组仍是内层组、sole 标签 → 同时命中 lastInnerTab；此处只确认 pinned 判据未被删。
  });
});
