// ── Batch 63（2026-12-24）— 票 108：toggleGroupCollapse 对 tab.floats 自身组树里的组也做折叠上移 ──
//
// 根因：`toggleGroupCollapse`（layoutStore.ts）折叠分支无条件走 `computeCollapsePath(groupId)`
// 折叠上移；对 `tab.floats[].group` 自身组树里的组（内部浮窗的组 / split 根 float 的子组，
// 其 owner 是宿主标签）也上移 —— 唯一可见子组折叠时沿 owner 链一路折到主树宿主组 `outer-g`：
// 浮窗中的组没折，主窗口整个编辑器反倒被折起来。
//
// 修复（Batch 63）：加 `groupInFloatOwnTree` / `isInFloatOwnTree`（不进 floats 内标签的 layout），
// 折叠分支开头 `if (isInFloatOwnTree(groupId)) { applyVisibility(groupId, "collapsed"); return; }`。
// 与 Batch 56（票 101）`setGroupCollapsed` 对 floats 组不上移的规则对齐。
//
// 票 108「验收」清单：
//   - P1 split 根 float `fg-split[fg-a(hidden), fg-b(b1,b2)]`：`toggleGroupCollapse("fg-b")`
//     → `fg-b.visibility === "collapsed"`、`outer-g.visibility` undefined；再 toggle 回来 → undefined；
//   - P3 group 根 float `fg-1-group`：`toggleGroupCollapse("fg-1-group")` → `fg-1-group.visibility === "collapsed"`、
//     `outer-g` undefined；
//   - P2 对照（fg-a 可见）：`toggleGroupCollapse("fg-b")` → `fg-b` collapsed、`outer-g` undefined；
//   - 对照 floats 内层 layout（`ft-host.layout = only-inner[ia]`，在 tab.floats 内）：
//     `toggleGroupCollapse("only-inner")` → `outer-g` collapsed（既有锁定，不回归）；
//   - 对照主树内部布局（`host-tab.layout = only-inner[ia]`）：
//     `toggleGroupCollapse("only-inner")` → `host` 所在组 collapsed（既有行为，不回归）；
//   - 对照主树有兄弟的组（`left-g` 有右兄弟）：`toggleGroupCollapse("left-g")` → `left-g` collapsed（不回归）。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  resetLayout, getTree, setTree, findGroup,
  getFloatingPanels, getTauriWindows, removeFloatingPanel, removeTauriWindow,
  toggleGroupCollapse,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";
import { clearStatusMessages } from "./statusMsgStore";
import type { IconSpec, LayoutNode, TabFloatingWindow, TabGroup, TabInstance } from "../types/layout";

// 测试环境没有 __TAURI_INTERNALS__：invoke 会 reject 并打噪声 → mock 成永不 settle 的 Promise。
vi.mock("@tauri-apps/api/core", () => ({
  invoke: () => new Promise(() => {}),
}));

function ensurePanels() {
  const defs: Array<[string, string, IconSpec]> = [
    ["host", "HostT", "svg:icon-host"],
    ["sk-a", "SK-A-T", "svg:icon-a"],
    ["sk-b", "SK-B-T", "svg:icon-b"],
    ["sk-c", "SK-C-T", "svg:icon-c"],
    ["other", "OtherT", "default"],
  ];
  for (const [id, title, icon] of defs) {
    if (!getPanel(id)) {
      registerPanel({
        id, title, icon, defaultView: "main",
        views: [{ id: "main", title, render: () => null }],
      });
    }
  }
}

const tab = (id: string, panelId: string, title = panelId): TabInstance => ({ id, panelId, title });

/** 主树：root → outer-g → host-tab.floats[fg-1 → floatGroup]。 */
function treeWithFloat(floatGroup: TabGroup): LayoutNode {
  const hostTab = {
    id: "host-tab", panelId: "host", title: "HostT", icon: "svg:icon-host",
    floats: [{
      type: "floating", id: "fg-1", x: 10, y: 10, width: 300, height: 200, zIndex: 10,
      group: floatGroup as unknown as TabFloatingWindow["group"],
    } as TabFloatingWindow],
  } as unknown as TabInstance;
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{ type: "group", id: "outer-g", activeTabId: "host-tab", tabs: [hostTab] }],
  } as LayoutNode;
}

/** P1：split 根 float `fg-split[fg-a(hidden, 空), fg-b(b1(sk-b), b2(sk-c))]`。 */
function p1Tree(): LayoutNode {
  return treeWithFloat({
    type: "split", id: "fg-split", direction: "horizontal", sizes: [50, 50],
    children: [
      { type: "group", id: "fg-a", activeTabId: null, tabs: [], visibility: "hidden" } as TabGroup,
      {
        type: "group", id: "fg-b", activeTabId: "b1",
        tabs: [tab("b1", "sk-b"), tab("b2", "sk-c")],
      } as TabGroup,
    ],
  } as unknown as TabGroup);
}

/** P2 对照：split 根 float 两个可见子组 `fg-split[fg-a(a1), fg-b(b1)]`。 */
function p2Tree(): LayoutNode {
  return treeWithFloat({
    type: "split", id: "fg-split", direction: "horizontal", sizes: [50, 50],
    children: [
      { type: "group", id: "fg-a", activeTabId: "a1", tabs: [tab("a1", "sk-a")] } as TabGroup,
      { type: "group", id: "fg-b", activeTabId: "b1", tabs: [tab("b1", "sk-b")] } as TabGroup,
    ],
  } as unknown as TabGroup);
}

/** P3：group 根 float `fg-1-group`（内部浮窗的组本身）。 */
function p3Tree(): LayoutNode {
  return treeWithFloat({
    type: "group", id: "fg-1-group", activeTabId: "ft-a",
    tabs: [tab("ft-a", "sk-a"), tab("ft-b", "sk-b")],
  } as TabGroup);
}

/** 对照：floats 内层 layout —— `ft-host.layout = only-inner[ia(sk-a)]`（在 tab.floats 内）。 */
function floatsInnerLayoutTree(): LayoutNode {
  return treeWithFloat({
    type: "group", id: "fg-1-group", activeTabId: "ft-host",
    tabs: [{
      id: "ft-host", panelId: "host", title: "FT", icon: "svg:icon-host",
      layout: {
        type: "group", id: "only-inner", activeTabId: "ia",
        tabs: [tab("ia", "sk-a")],
      } as TabGroup,
    } as unknown as TabInstance],
  } as TabGroup);
}

/** 对照：主树内部布局 —— `host-tab.layout = only-inner[ia(sk-a)]`。 */
function mainInnerLayoutTree(): LayoutNode {
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "host", activeTabId: "host-tab",
      tabs: [{
        id: "host-tab", panelId: "host", title: "HostT", icon: "svg:icon-host",
        layout: {
          type: "group", id: "only-inner", activeTabId: "ia",
          tabs: [tab("ia", "sk-a")],
        } as TabGroup,
      } as unknown as TabInstance],
    }],
  } as LayoutNode;
}

/** 对照：主树有兄弟的组 `left-g` | `right-g`。 */
function mainSiblingsTree(): LayoutNode {
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [50, 50],
    children: [
      { type: "group", id: "left-g", activeTabId: "left-tab", tabs: [tab("left-tab", "sk-a")] } as TabGroup,
      { type: "group", id: "right-g", activeTabId: "right-tab", tabs: [tab("right-tab", "sk-b")] } as TabGroup,
    ],
  } as LayoutNode;
}

const outerGroup = () => findGroup(getTree(), "outer-g")!;

beforeEach(() => {
  resetLayout();
  ensurePanels();
  clearStatusMessages();
  setTree({ type: "group", id: "main-group", tabs: [], activeTabId: null });
});

afterEach(() => {
  for (const fp of [...getFloatingPanels()]) removeFloatingPanel(fp.id);
  for (const tw of [...getTauriWindows()]) removeTauriWindow(tw.label);
});

// ════════════════════════════════════════════════════════════════════════
//  P1 — split 根 float 子组：只折自己，不折主树宿主 outer-g
// ════════════════════════════════════════════════════════════════════════

describe("票 108 — P1 split 根 float `fg-split[fg-a(hidden, 空), fg-b(b1,b2)]`：toggleGroupCollapse('fg-b') 只折 fg-b", () => {
  it("折叠 → fg-b collapsed、outer-g 保持 undefined；再 toggle 回来 → fg-b undefined", () => {
    setTree(p1Tree());
    expect(findGroup(getTree(), "fg-b")!.visibility).toBeUndefined();
    expect(outerGroup().visibility).toBeUndefined();

    toggleGroupCollapse("fg-b");

    expect(findGroup(getTree(), "fg-b")!.visibility).toBe("collapsed");
    expect(outerGroup().visibility).toBeUndefined();

    toggleGroupCollapse("fg-b");

    expect(findGroup(getTree(), "fg-b")!.visibility).toBeUndefined();
    expect(outerGroup().visibility).toBeUndefined();
  });
});

// ════════════════════════════════════════════════════════════════════════
//  P3 — group 根 float：只折自己，不折 outer-g
// ════════════════════════════════════════════════════════════════════════

describe("票 108 — P3 group 根 float `fg-1-group`：toggleGroupCollapse('fg-1-group') 只折 fg-1-group", () => {
  it("折叠 → fg-1-group collapsed、outer-g undefined；再 toggle 回来 → fg-1-group undefined", () => {
    setTree(p3Tree());

    toggleGroupCollapse("fg-1-group");

    expect(findGroup(getTree(), "fg-1-group")!.visibility).toBe("collapsed");
    expect(outerGroup().visibility).toBeUndefined();

    toggleGroupCollapse("fg-1-group");

    expect(findGroup(getTree(), "fg-1-group")!.visibility).toBeUndefined();
    expect(outerGroup().visibility).toBeUndefined();
  });
});

// ════════════════════════════════════════════════════════════════════════
//  P2 对照 — fg-a 可见（有兄弟接空间）→ 不误伤 outer-g
// ════════════════════════════════════════════════════════════════════════

describe("票 108 — P2 对照（fg-a 可见）：toggleGroupCollapse('fg-b') → fg-b collapsed、outer-g undefined", () => {
  it("两个可见子组时折 fg-b → fg-b collapsed、fg-a 保持、outer-g 不变", () => {
    setTree(p2Tree());

    toggleGroupCollapse("fg-b");

    expect(findGroup(getTree(), "fg-b")!.visibility).toBe("collapsed");
    expect(findGroup(getTree(), "fg-a")!.visibility).toBeUndefined();
    expect(outerGroup().visibility).toBeUndefined();
  });
});

// ════════════════════════════════════════════════════════════════════════
//  对照 — floats 内层 layout（既有锁定，不回归）
// ════════════════════════════════════════════════════════════════════════

describe("票 108 — 对照 floats 内层 layout（`ft-host.layout = only-inner[ia]`，在 tab.floats 内）：仍上移折 outer-g", () => {
  it("toggleGroupCollapse('only-inner') → outer-g collapsed、only-inner 保持 undefined", () => {
    setTree(floatsInnerLayoutTree());

    toggleGroupCollapse("only-inner");

    expect(outerGroup().visibility).toBe("collapsed");
    expect(findGroup(getTree(), "only-inner")!.visibility).toBeUndefined();
  });
});

// ════════════════════════════════════════════════════════════════════════
//  对照 — 主树内部布局（既有行为，不回归）
// ════════════════════════════════════════════════════════════════════════

describe("票 108 — 对照主树内部布局（`host-tab.layout = only-inner[ia]`）：上移折 host 所在组", () => {
  it("toggleGroupCollapse('only-inner') → host collapsed、only-inner 保持 undefined", () => {
    setTree(mainInnerLayoutTree());

    toggleGroupCollapse("only-inner");

    expect(findGroup(getTree(), "host")!.visibility).toBe("collapsed");
    expect(findGroup(getTree(), "only-inner")!.visibility).toBeUndefined();
  });
});

// ════════════════════════════════════════════════════════════════════════
//  对照 — 主树有兄弟的组（不回归）
// ════════════════════════════════════════════════════════════════════════

describe("票 108 — 对照主树有兄弟的组（`left-g` | `right-g`）：toggleGroupCollapse('left-g') → left-g collapsed", () => {
  it("有可见右兄弟时不误上移 → left-g collapsed、right-g 与 root 不变", () => {
    setTree(mainSiblingsTree());

    toggleGroupCollapse("left-g");

    expect(findGroup(getTree(), "left-g")!.visibility).toBe("collapsed");
    expect(findGroup(getTree(), "right-g")!.visibility).toBeUndefined();
  });
});
