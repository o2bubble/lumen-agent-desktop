// @vitest-environment happy-dom
//
// Batch 23 / 票 55：`FloatingPanelView` 以 `anchor="container"` 渲染（标签内部浮窗 `tab.floats`）时，
// 标签条点击 / 复合子标签点击 / 标签右键菜单「关闭标签」原先只调全局浮窗 store
// （`setActiveTabInFloating` / `removeTabFromFloating` / `removeChildFromFloatingTab` /
// `removeFloatingPanel`），对不在 `floatingPanels` 里的 `tab.floats` id 全部静默 no-op。
//
// 修复后：这些调用在 store 里回退到 `findTabFloatHost(floatingId)` → `mapGroupAcrossRoots`
// 写回 float.group；组件层（`FloatingPanelView`）不用改调用点（除了复合子标签点击的
// `activeChildId` 写回走新导出的 `setActiveChildInFloating`）。
//
// 这里用真 DOM 挂载 `FloatingPanelView panel={tab.float} anchor="container"`：
//  · 点第二个标签 → store 的 `fg-1.group.activeTabId === "t2"`（重新从 store 取 panel 渲染）；
//  · 点复合子标签 → `activeChildId` 切换；
//  · 右键标签 → 「关闭标签」→ tabs 少一个；剩 1 个时整 float 被删（host-tab 无 floats 键）。

import { describe, it, expect, beforeEach, beforeAll, afterEach } from "vitest";
import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { FloatingPanelView } from "./FloatingRenderer";
import { registerPanel } from "../stores/panelRegistry";
import {
  resetLayout, setTree, getTree, findGroup, findTabFloatHost,
} from "../stores/layoutStore";
import { showCtxMenu, hideCtxMenu, peekCtxMenu } from "./ContextMenu";
import type { LayoutNode, TabInstance, TabFloatingWindow } from "../types/layout";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  for (const id of ["b23-host", "b23-a", "b23-b", "b23-c", "b23-d"]) {
    registerPanel({
      id, title: id, icon: "default", defaultView: "main",
      views: [{ id: "main", title: id, render: () => React.createElement("span", null, id) }],
    });
  }
});

const tab = (id: string, panelId: string, title?: string): TabInstance => ({
  id, panelId, title: title ?? id.toUpperCase(), icon: "default",
});

/**
 * 主树：outer-g 的 host-tab 带内部浮窗 fg-1（group: t1=sk-a / t2=sk-b / cmp[c1,c2]）。
 * host-tab 自带 layout（这样 TabLayoutMount 才会挂 TabFloatsLayer；不过这里直接渲染
 * FloatingPanelView 不需要 layout，但保持与真实宿主一致）。
 */
function hostTree(floats?: TabFloatingWindow[]): LayoutNode {
  const fg: TabFloatingWindow = {
    type: "floating", id: "fg-1", x: 20, y: 20, width: 320, height: 220, zIndex: 10,
    group: {
      type: "group", id: "fg-1-group", activeTabId: "t1",
      tabs: [
        tab("t1", "b23-a"),
        tab("t2", "b23-b"),
        {
          id: "cmp", panelId: "", title: "CMP", icon: "default",
          activeChildId: "c1",
          children: [tab("c1", "b23-c"), tab("c2", "b23-d")],
        },
      ],
    },
  };
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "outer-g", activeTabId: "host-tab",
      tabs: [{
        id: "host-tab", panelId: "b23-host", title: "HostTitle",
        floats: floats ?? [fg],
      }],
    }],
  };
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  resetLayout();
  hideCtxMenu();
  setTree(hostTree());
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  hideCtxMenu();
});

/** 从 store 取当前 fg-1 的 panel（重渲染用最新对象）。 */
function currentFloat(): TabFloatingWindow | null {
  const host = findTabFloatHost("fg-1");
  return host ? host.float : null;
}

const noop = () => {};

function renderFromStore() {
  const panel = currentFloat();
  if (!panel) return;
  act(() => {
    root.render(
      <FloatingPanelView
        panel={panel}
        anchor="container"
        containerSize={{ width: 800, height: 600 }}
        onUpdate={noop} onChromeChange={noop} onClose={noop} onMinimize={noop}
        onEdgeChange={noop} onTogglePin={noop} onBringToFront={noop}
      />,
    );
  });
}

/** 找标签条里文字精确等于 title 的 div（tab bar 与复合 bar 的项都是 div）。 */
function tabBarItem(title: string): HTMLElement | null {
  const panelEl = container.querySelector('[data-floating-id="fg-1"]');
  if (!panelEl) return null;
  const spans = Array.from(panelEl.querySelectorAll("span"));
  const span = spans.find((s) => s.textContent === title);
  return (span?.parentElement as HTMLElement | null) ?? null;
}

function fireClick(el: Element) {
  act(() => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

function fireContextMenu(el: Element) {
  act(() => {
    el.dispatchEvent(new MouseEvent("contextmenu", {
      bubbles: true, cancelable: true, clientX: 60, clientY: 60,
    }));
  });
}

describe("Batch 23 — FloatingPanelView（anchor=container）标签点击", () => {
  it("点第二个标签 t2 → 容器浮窗的 store activeTabId 切到 t2（重渲染后 t2 为活动）", () => {
    renderFromStore();
    const t2 = tabBarItem("T2")!;
    expect(t2).not.toBeNull();
    fireClick(t2);
    // store 里改到了（不是全局浮窗，是 tab.float）
    const fg = currentFloat()!;
    expect(fg.group.activeTabId).toBe("t2");

    // 重渲染从 store 取最新 panel：t2 成为活动（不再显示 t1 的内容）
    renderFromStore();
    const t2Again = tabBarItem("T2")!;
    expect(t2Again.style.borderBottom).toContain("var(--accent)"); // 活动 tab 下划线
    const t1 = tabBarItem("T1")!;
    expect(t1.style.borderBottom).not.toContain("var(--accent)");
    // 内容区渲染的是 t2 的面板
    expect(container.innerHTML).toContain("b23-b");
  });

  it("切回第一个标签 t1 → activeTabId 回到 t1", () => {
    renderFromStore();
    fireClick(tabBarItem("T2")!);
    expect(currentFloat()!.group.activeTabId).toBe("t2");
    renderFromStore();
    fireClick(tabBarItem("T1")!);
    expect(currentFloat()!.group.activeTabId).toBe("t1");
  });
});

describe("Batch 23 — FloatingPanelView（anchor=container）复合子标签点击", () => {
  beforeEach(() => {
    // 让复合标签成为活动 tab，复合条才渲染
    const t = hostTree() as any;
    t.children[0].tabs[0].floats[0].group.activeTabId = "cmp";
    setTree(t);
  });

  it("点复合子标签 c2 → 容器浮窗里 cmp.activeChildId 切到 c2", () => {
    renderFromStore();
    // 复合 bar：c1 / c2
    const c2 = tabBarItem("C2")!;
    expect(c2).not.toBeNull();
    fireClick(c2);
    const fg = currentFloat()!;
    const cmp = fg.group.tabs.find((t) => t.id === "cmp")!;
    expect(cmp.activeChildId).toBe("c2");

    // 重渲染后 c2 为活动、内容区是 c2 的面板
    renderFromStore();
    expect(tabBarItem("C2")!.style.borderBottom).toContain("var(--accent)");
    expect(tabBarItem("C1")!.style.borderBottom).not.toContain("var(--accent)");
    expect(container.innerHTML).toContain("b23-d");
  });

  it("再点回 c1 → activeChildId 回到 c1", () => {
    renderFromStore();
    fireClick(tabBarItem("C2")!);
    expect(currentFloat()!.group.tabs.find((t) => t.id === "cmp")!.activeChildId).toBe("c2");
    renderFromStore();
    fireClick(tabBarItem("C1")!);
    expect(currentFloat()!.group.tabs.find((t) => t.id === "cmp")!.activeChildId).toBe("c1");
  });
});

describe("Batch 23 — FloatingPanelView（anchor=container）标签右键菜单「关闭标签」", () => {
  it("右键 t1 → 菜单有「关闭标签」→ 调 action → 容器浮窗 tabs 少一个（t1 被摘）", () => {
    renderFromStore();
    fireContextMenu(tabBarItem("T1")!);
    const ctx = peekCtxMenu();
    expect(ctx).not.toBeNull();
    const closeItem = ctx!.items.find((i) => i.label === "关闭标签");
    expect(closeItem).toBeTruthy();
    expect(closeItem!.disabled).toBeFalsy();

    act(() => { closeItem!.action!(); });
    const fg = currentFloat()!;
    expect(fg.group.tabs.map((t) => t.id)).toEqual(["t2", "cmp"]);
  });

  it("只剩 1 个标签时右键「关闭标签」→ 整个容器浮窗被删（host-tab 无 floats 键，宿主仍在）", () => {
    renderFromStore();
    // 连续关 t1、t2、cmp（关到最后一个时整 float 删除）
    fireContextMenu(tabBarItem("T1")!);
    act(() => { peekCtxMenu()!.items.find((i) => i.label === "关闭标签")!.action!(); });
    renderFromStore();

    fireContextMenu(tabBarItem("T2")!);
    act(() => { peekCtxMenu()!.items.find((i) => i.label === "关闭标签")!.action!(); });
    renderFromStore();
    expect(currentFloat()!.group.tabs.map((t) => t.id)).toEqual(["cmp"]);

    fireContextMenu(tabBarItem("CMP")!);
    act(() => { peekCtxMenu()!.items.find((i) => i.label === "关闭标签")!.action!(); });

    // float 被删：host-tab 无 floats 字段；宿主组/tab 仍在
    expect(findTabFloatHost("fg-1")).toBeNull();
    const g = findGroup(getTree(), "outer-g")!;
    expect(g.tabs.map((t) => t.id)).toEqual(["host-tab"]);
    expect("floats" in g.tabs[0]).toBe(false);
  });

  it("复合子标签右键菜单「关闭标签」→ 摘子项（剩 1 个时复合解散）", () => {
    const t = hostTree() as any;
    t.children[0].tabs[0].floats[0].group.activeTabId = "cmp";
    setTree(t);
    renderFromStore();
    fireContextMenu(tabBarItem("C2")!);
    const closeItem = peekCtxMenu()!.items.find((i) => i.label === "关闭标签");
    expect(closeItem).toBeTruthy();
    act(() => { closeItem!.action!(); });
    const cmp = currentFloat()!.group.tabs.find((x) => x.id === "cmp")!;
    expect(cmp.children).toBeUndefined();
    expect(cmp.panelId).toBe("b23-c");
    expect(cmp.activeChildId).toBeUndefined();
  });
});

describe("Batch 23 — 票 56：容器浮窗标签的「浮动标签」菜单项按 tab.float 的标签数启用", () => {
  it("2+ 标签的容器浮窗 →「浮动标签」enabled；单标签 → disabled", () => {
    renderFromStore();
    fireContextMenu(tabBarItem("T1")!);
    const floatItem = peekCtxMenu()!.items.find((i) => i.label === "浮动标签");
    expect(floatItem).toBeTruthy();
    // tabCount 回退到 findTabFloatHost(...).float.group.tabs.length = 3 > 1 → enabled
    expect(floatItem!.disabled).toBe(false);

    // 删到只剩 1 个：单标签浮窗 → disabled
    const single: TabFloatingWindow = {
      type: "floating", id: "fg-1", x: 20, y: 20, width: 320, height: 220, zIndex: 10,
      group: { type: "group", id: "fg-1-group", activeTabId: "solo", tabs: [tab("solo", "b23-a", "SOLO")] },
    };
    setTree(hostTree([single]));
    renderFromStore();
    fireContextMenu(tabBarItem("SOLO")!);
    const floatItem2 = peekCtxMenu()!.items.find((i) => i.label === "浮动标签");
    expect(floatItem2).toBeTruthy();
    expect(floatItem2!.disabled).toBe(true);
  });
});

// 避免未使用导入
void showCtxMenu;