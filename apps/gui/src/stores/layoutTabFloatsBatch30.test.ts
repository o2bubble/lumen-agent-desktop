// ── Batch 30 / 票 65：revealTabFloat 激活前不 ensureGroupVisible（hidden/collapsed 浮窗子组激活后仍不可见） ──
//
// 背景（已实测）：split 根 float `fg-a(a1) | fg-b(b1)`：
//  · `hideGroup("fg-b")` 后 `activateTabByPanelId("sk-b")` / `activatePanel("sk-b")` /
//    `activatePanelLocation(findPanelLocation("sk-b"))` → 返回 true、外层 `host-tab` 已激活，
//    但 `fg-b.visibility` 仍为 "hidden"（用户看不到）；
//  · `toggleGroupCollapse("fg-b")` 后 `activateTabByPanelId("sk-b")` → `fg-b.visibility` 仍 "collapsed"；
//  · 主树对照组（`tab.layout` 的 `inner-b` 同操作）→ `visibility` 变 undefined（expanded）。
//
// 根因：`revealTabFloat`（layoutStore.ts）在 `if (parentGroupId)` 里只 `setActiveTab(...)`，
// 没有先 `ensureGroupVisible(parentGroupId)`（revealTreeLocation 的对照组有）。
//
// 修复（Batch 30）：`if (parentGroupId)` 分支在 `setActiveTab` 之前加 `ensureGroupVisible(parentGroupId)`。
// 验收见 .scratch/layout-system-fixes/issues/65-reveal-tab-float-ensure-group-visible.md 与
// spec.md 的 Batch 30 节。

import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  resetLayout, getTree, setTree, findGroup, findPanelLocation,
  activatePanel, activateTabByPanelId, activatePanelLocation,
  hideGroup, toggleGroupCollapse,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";
import type { LayoutNode, TabGroup, TabInstance, TabFloatingWindow } from "../types/layout";

// 测试环境没有 __TAURI_INTERNALS__：invoke 会 reject 并打噪声 → mock 成永不 settle 的 Promise。
vi.mock("@tauri-apps/api/core", () => ({
  invoke: () => new Promise(() => {}),
}));

function ensurePanels() {
  for (const id of ["host", "sk-a", "sk-b", "sk-c"]) {
    if (!getPanel(id)) {
      registerPanel({
        id, title: id, icon: "default", defaultView: "main",
        views: [{ id: "main", title: id, render: () => null }],
      });
    }
  }
}

const tab = (panelId: string, id: string, title = panelId): TabInstance => ({
  id, panelId, title,
});

/**
 * 票 65 的实测形状：
 *   root → outer-g → host-tab（带 floats）
 *     host-tab.floats[0].group = split(fg-split) → fg-a(a1=sk-a) | fg-b(b1=sk-b)
 */
function splitRootFloatTree(): LayoutNode {
  const fgA: TabGroup = {
    type: "group", id: "fg-a", activeTabId: "a1",
    tabs: [tab("sk-a", "a1", "A1")],
  };
  const fgB: TabGroup = {
    type: "group", id: "fg-b", activeTabId: "b1",
    tabs: [tab("sk-b", "b1", "B1")],
  };
  const hostTab = {
    id: "host-tab", panelId: "host", title: "Host",
    floats: [{
      type: "floating", id: "fg-1", x: 10, y: 10, width: 300, height: 200, zIndex: 10,
      group: {
        type: "split", id: "fg-split", direction: "horizontal", sizes: [50, 50],
        children: [fgA, fgB],
      } as unknown as TabFloatingWindow["group"],
    } as TabFloatingWindow],
  } as unknown as TabInstance;
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{ type: "group", id: "outer-g", activeTabId: "host-tab", tabs: [hostTab] }],
  } as LayoutNode;
}

/** 主树对照组：host-tab.layout 带 inner-a / inner-b（子组是主树组，ensureGroupVisible 直接生效）。 */
function mainTreeControl(): LayoutNode {
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "outer-g", activeTabId: "host-tab",
      tabs: [{
        id: "host-tab", panelId: "host", title: "Host",
        layout: {
          type: "split", id: "inner-split", direction: "horizontal", sizes: [50, 50],
          children: [
            { type: "group", id: "inner-a", activeTabId: "ia", tabs: [tab("sk-a", "ia", "A")] },
            { type: "group", id: "inner-b", activeTabId: "ib", tabs: [tab("sk-b", "ib", "B")] },
          ],
        },
      }],
    }],
  } as LayoutNode;
}

/** group 根 float：fg-1.group = group(fg-1-group) 里两个标签（sk-a / sk-b）。 */
function groupRootFloatTree(): LayoutNode {
  const hostTab = {
    id: "host-tab", panelId: "host", title: "Host",
    floats: [{
      type: "floating", id: "fg-1", x: 10, y: 10, width: 300, height: 200, zIndex: 10,
      group: {
        type: "group", id: "fg-1-group", activeTabId: "ft-a",
        tabs: [tab("sk-a", "ft-a", "A in float"), tab("sk-b", "ft-b", "B in float")],
      },
    } as TabFloatingWindow],
  } as unknown as TabInstance;
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{ type: "group", id: "outer-g", activeTabId: "host-tab", tabs: [hostTab] }],
  } as LayoutNode;
}

const hostTabOf = () => findGroup(getTree(), "outer-g")!.tabs.find((t) => t.id === "host-tab")!;
const floatGroupRoot = (floatId = "fg-1") => hostTabOf().floats!.find((f) => f.id === floatId)!.group as LayoutNode;

beforeEach(() => {
  resetLayout();
  ensurePanels();
  setTree({ type: "group", id: "main-group", tabs: [], activeTabId: null });
});

// ════════════════════════════════════════════════════════════════════════
//  票 65 — revealTabFloat 激活前 ensureGroupVisible（hidden/collapsed 子组展开）
// ════════════════════════════════════════════════════════════════════════

describe("票 65 — split 根 float 的 hidden 子组激活后展开", () => {
  it("hideGroup('fg-b') → activateTabByPanelId('sk-b')：返回 true、fg-b.visibility undefined、b1 活动、host-tab 宿主已激活", () => {
    setTree(splitRootFloatTree());
    hideGroup("fg-b");
    expect(findGroup(floatGroupRoot(), "fg-b")!.visibility).toBe("hidden");

    expect(activateTabByPanelId("sk-b")).toBe(true);

    const tree = getTree();
    const fgB = findGroup(floatGroupRoot(), "fg-b")!;
    expect(fgB.visibility).toBeUndefined();
    expect(fgB.activeTabId).toBe("b1");
    expect(findGroup(tree, "outer-g")!.activeTabId).toBe("host-tab");
  });

  it("hideGroup('fg-b') → activatePanel('sk-b')：返回 true、fg-b.visibility undefined、activeTabId b1", () => {
    setTree(splitRootFloatTree());
    hideGroup("fg-b");

    expect(activatePanel("sk-b")).toBe(true);

    const fgB = findGroup(floatGroupRoot(), "fg-b")!;
    expect(fgB.visibility).toBeUndefined();
    expect(fgB.activeTabId).toBe("b1");
    expect(findGroup(getTree(), "outer-g")!.activeTabId).toBe("host-tab");
  });

  it("hideGroup('fg-b') → activatePanelLocation(findPanelLocation('sk-b'))：fg-b.visibility undefined、activeTabId b1", () => {
    setTree(splitRootFloatTree());
    hideGroup("fg-b");
    const loc = findPanelLocation("sk-b")!;
    expect(loc).not.toBeNull();
    expect((loc as any).tabFloatId).toBe("fg-1");

    activatePanelLocation(loc);

    const fgB = findGroup(floatGroupRoot(), "fg-b")!;
    expect(fgB.visibility).toBeUndefined();
    expect(fgB.activeTabId).toBe("b1");
  });

  it("主树对照组：hideGroup('inner-b') → activateTabByPanelId('sk-b')：inner-b.visibility undefined、activeTabId ib", () => {
    setTree(mainTreeControl());
    hideGroup("inner-b");
    expect(findGroup(getTree(), "inner-b")!.visibility).toBe("hidden");

    expect(activateTabByPanelId("sk-b")).toBe(true);

    const innerB = findGroup(getTree(), "inner-b")!;
    expect(innerB.visibility).toBeUndefined();
    expect(innerB.activeTabId).toBe("ib");
    expect(findGroup(getTree(), "outer-g")!.activeTabId).toBe("host-tab");
  });
});

describe("票 65 — split 根 float 的 collapsed 子组激活后展开", () => {
  it("toggleGroupCollapse('fg-b') → activatePanel('sk-b')：fg-b.visibility undefined、activeTabId b1", () => {
    setTree(splitRootFloatTree());
    toggleGroupCollapse("fg-b");
    expect(findGroup(floatGroupRoot(), "fg-b")!.visibility).toBe("collapsed");

    expect(activatePanel("sk-b")).toBe(true);

    const fgB = findGroup(floatGroupRoot(), "fg-b")!;
    expect(fgB.visibility).toBeUndefined();
    expect(fgB.activeTabId).toBe("b1");
    expect(findGroup(getTree(), "outer-g")!.activeTabId).toBe("host-tab");
  });

  it("toggleGroupCollapse('fg-b') → activateTabByPanelId('sk-b')：fg-b.visibility undefined", () => {
    setTree(splitRootFloatTree());
    toggleGroupCollapse("fg-b");
    expect(findGroup(floatGroupRoot(), "fg-b")!.visibility).toBe("collapsed");

    expect(activateTabByPanelId("sk-b")).toBe(true);

    const fgB = findGroup(floatGroupRoot(), "fg-b")!;
    expect(fgB.visibility).toBeUndefined();
    expect(fgB.activeTabId).toBe("b1");
  });
});

describe("票 65 — group 根 float 的 group 折叠/隐藏后激活同样展开", () => {
  it("hideGroup('fg-1-group') → activatePanel('sk-b')：visibility undefined、activeTabId ft-b", () => {
    setTree(groupRootFloatTree());
    hideGroup("fg-1-group");
    expect((floatGroupRoot() as TabGroup).visibility).toBe("hidden");

    expect(activatePanel("sk-b")).toBe(true);

    const fg = floatGroupRoot() as TabGroup;
    expect(fg.visibility).toBeUndefined();
    expect(fg.activeTabId).toBe("ft-b");
    expect(findGroup(getTree(), "outer-g")!.activeTabId).toBe("host-tab");
  });

  it("group 根 float 预置 collapsed → activatePanel('sk-b')：visibility undefined、activeTabId ft-b", () => {
    // 注：`toggleGroupCollapse("fg-1-group")` 会经 `computeCollapsePath` 上移折叠到宿主
    // `outer-g`（浮窗 group 没有父 split → owner = 宿主标签所属组），此处直接预置 collapsed
    // 以覆盖 `revealTabFloat` 的 ensureGroupVisible 分支。
    const tree = groupRootFloatTree();
    const floatGroup = ((tree as any).children[0] as TabGroup).tabs[0].floats![0].group as TabGroup;
    (floatGroup as any).visibility = "collapsed";
    setTree(tree);
    expect((floatGroupRoot() as TabGroup).visibility).toBe("collapsed");

    expect(activatePanel("sk-b")).toBe(true);

    const fg = floatGroupRoot() as TabGroup;
    expect(fg.visibility).toBeUndefined();
    expect(fg.activeTabId).toBe("ft-b");
    expect(findGroup(getTree(), "outer-g")!.activeTabId).toBe("host-tab");
  });

  it("hideGroup('fg-1-group') → activateTabByPanelId('sk-a')（当前活动标签）也展开", () => {
    setTree(groupRootFloatTree());
    hideGroup("fg-1-group");

    expect(activateTabByPanelId("sk-a")).toBe(true);

    const fg = floatGroupRoot() as TabGroup;
    expect(fg.visibility).toBeUndefined();
    expect(fg.activeTabId).toBe("ft-a");
  });
});