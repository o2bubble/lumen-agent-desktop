// ── Batch 45（2026-12-24）— 票 90：findOwnerTabOfNode 嵌套布局下返回最外层宿主 ──
//
// 形状：
//   win-group → host-tab.layout(host-split)[
//     mid-g[ ih.layout(inner-split[inner-a(sk-a), inner-b(hidden)]), plain-m ], mid-2(mid-2-tab=sk-c) ]
//
// 根因：`findOwnerTabOfNode(root, nodeId)`（layoutStore.ts 约 2949）遍历到第一个「其
// `t.layout` / `t.floats[].group` 内部含 nodeId」的标签时**直接返回** `{ root.id, t.id }`
// —— 外层优先。嵌套 `tab.layout` 下 `computeCollapsePath` 用 `findOwnerTabOfNodeAnyRoot(cur)`
// 找「该组所属的宿主组」，拿到的是**最外层** `host-tab / win-group` 而不是最近宿主
// `ih / mid-g` → 折叠上移跳过中间层，直接折叠最外层 `win-group`（整个编辑区收成条，
// 本来能接空间的兄弟 `mid-2` 也被藏起来）。
//
// 票 90「验收」第 1 条：
//   - 嵌套 + hidden 兄弟：`toggleGroupCollapse("inner-a")` → `mid-g.visibility === "collapsed"`、
//     `win-group.visibility` 为 undefined、`mid-2` expanded（undefined）、`inner-a` 为 undefined；
//   - 嵌套 group 根变体（`mid-g[ ih.layout(inner-a[ia, ib]), plain-m ]`，`host-split[mid-g, mid-2]`）→ 同上；
//   - 单层对照：`win-group → host-tab.layout(host-split)[inner-a, inner-b(hidden)]` → `win-group` collapsed；
//   - 单层 `host-split[gA, gB]` 折 `gA` → `gA` collapsed、`gB` expanded；
//   - floats 嵌套对照 → `outer-g` collapsed；
//   - 再展开：`toggleGroupCollapse("mid-g")` 后 `mid-g.visibility` 为 undefined。
//
// floats 嵌套对照（实测）：`nearer` 分支在 `t.floats` 上同样生效，但 `findOwnerTabOfNodeAnyRoot`
// 对 `fg-1-group` 继续上移找到主树外层的 `host-tab / outer-g`（浮窗组本身是主树里的 internal
// floats，没有独立根）→ 最终仍落在 `outer-g`（与票 90 验收「outer-g.visibility === 'collapsed'」
// 和探针 P3 实测一致，不回归）。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  resetLayout, getTree, setTree, findGroup, findSplit, toggleGroupCollapse,
  cancelAutoCollapse,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";
import { clearStatusMessages } from "./statusMsgStore";
import type { IconSpec, LayoutNode, TabGroup, TabFloatingWindow, TabInstance } from "../types/layout";

// 测试环境没有 __TAURI_INTERNALS__：invoke 会 reject 并打噪声 → mock 成永不 settle 的 Promise。
vi.mock("@tauri-apps/api/core", () => ({
  invoke: () => new Promise(() => {}),
}));

function ensurePanels() {
  const defs: Array<[string, string, IconSpec]> = [
    ["host", "host", "default"],
    ["sk-a", "SK-A标题", "svg:icon-a"],
    ["sk-b", "SK-B标题", "svg:icon-b"],
    ["sk-c", "SK-C标题", "svg:icon-c"],
    ["sk-d", "SK-D标题", "svg:icon-d"],
    ["other", "other", "default"],
    ["ft-host-p", "FT Host 标题", "default"],
    ["ft-other-p", "FT Other 标题", "default"],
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

/** 取组/节点可见性（缺省 = expanded → 返回 undefined 表示 expanded；collapsed 则返回 "collapsed"）。 */
const visOf = (id: string): string | undefined => {
  const g = findGroup(getTree(), id);
  if (g) return g.visibility;
  const s = findSplit(getTree(), id);
  return s?.visibility;
};

/** 两列根 split：win-group 在左、other-g 在右（模拟主窗口布局）。 */
function treeWithWinGroup(winTabs: TabInstance[]): LayoutNode {
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [60, 40],
    children: [
      { type: "group", id: "win-group", activeTabId: winTabs[0]?.id ?? null, tabs: winTabs },
      { type: "group", id: "other-g", activeTabId: "plain", tabs: [tab("plain", "other")] },
    ],
  } as LayoutNode;
}

/**
 * 形状 1（嵌套 + hidden 兄弟，探针 P1 / C3）：
 *   win-group → host-tab.layout(host-split)[
 *     mid-g[ ih.layout(inner-split[inner-a(sk-a), inner-b(hidden)]), plain-m ],
 *     mid-2(mid-2-tab=sk-c) ]
 */
function nestedWithHiddenSibling(): LayoutNode {
  const innerSplit = {
    type: "split", id: "inner-split", direction: "horizontal", sizes: [100, 0],
    children: [
      { type: "group", id: "inner-a", activeTabId: "ia", tabs: [tab("ia", "sk-a")] },
      { type: "group", id: "inner-b", activeTabId: "ib", tabs: [], visibility: "hidden" },
    ],
  } as unknown as LayoutNode;
  const midG: TabGroup = {
    type: "group", id: "mid-g", activeTabId: "ih",
    tabs: [
      { id: "ih", panelId: "sk-d", title: "IH", layout: innerSplit } as unknown as TabInstance,
      tab("plain-m", "other", "Plain M"),
    ],
  };
  const hostLayout = {
    type: "split", id: "host-split", direction: "horizontal", sizes: [50, 50],
    children: [
      midG,
      { type: "group", id: "mid-2", activeTabId: "mid-2-tab", tabs: [tab("mid-2-tab", "sk-c")] },
    ],
  } as unknown as LayoutNode;
  return treeWithWinGroup([
    { id: "host-tab", panelId: "host", title: "Host", layout: hostLayout } as unknown as TabInstance,
  ]);
}

/**
 * 形状 2（嵌套 group 根变体，探针 C2）：
 *   win-group → host-tab.layout(host-split)[
 *     mid-g[ ih.layout(inner-a[ia, ib]), plain-m ], mid-2(mid-2-tab=sk-c) ]
 * `inner-a` 是 group 根 → 无父 split → computeCollapsePath 走 owner 链。
 */
function nestedGroupRootVariant(): LayoutNode {
  const innerA: TabGroup = {
    type: "group", id: "inner-a", activeTabId: "ia",
    tabs: [tab("ia", "sk-a"), tab("ib", "sk-b")],
  };
  const midG: TabGroup = {
    type: "group", id: "mid-g", activeTabId: "ih",
    tabs: [
      { id: "ih", panelId: "sk-d", title: "IH", layout: innerA as unknown as LayoutNode } as unknown as TabInstance,
      tab("plain-m", "other", "Plain M"),
    ],
  };
  const hostLayout = {
    type: "split", id: "host-split", direction: "horizontal", sizes: [50, 50],
    children: [
      midG,
      { type: "group", id: "mid-2", activeTabId: "mid-2-tab", tabs: [tab("mid-2-tab", "sk-c")] },
    ],
  } as unknown as LayoutNode;
  return treeWithWinGroup([
    { id: "host-tab", panelId: "host", title: "Host", layout: hostLayout } as unknown as TabInstance,
  ]);
}

/** 形状 3（单层对照，探针 P2）：win-group → host-tab.layout(host-split)[inner-a, inner-b(hidden)]。 */
function singleLayerHiddenSibling(): LayoutNode {
  const hostLayout = {
    type: "split", id: "host-split", direction: "horizontal", sizes: [100, 0],
    children: [
      { type: "group", id: "inner-a", activeTabId: "ia", tabs: [tab("ia", "sk-a")] },
      { type: "group", id: "inner-b", activeTabId: "ib", tabs: [], visibility: "hidden" },
    ],
  } as unknown as LayoutNode;
  return treeWithWinGroup([
    { id: "host-tab", panelId: "host", title: "Host", layout: hostLayout } as unknown as TabInstance,
  ]);
}

/** 形状 4（单层 control，探针 C1）：win-group → host-tab.layout(host-split)[gA, gB]。 */
function singleLayerTwoVisibleGroups(): LayoutNode {
  const hostLayout = {
    type: "split", id: "host-split", direction: "horizontal", sizes: [50, 50],
    children: [
      { type: "group", id: "gA", activeTabId: "ia", tabs: [tab("ia", "sk-a"), tab("ib", "sk-b")] },
      { type: "group", id: "gB", activeTabId: "gb1", tabs: [tab("gb1", "sk-c")] },
    ],
  } as unknown as LayoutNode;
  return treeWithWinGroup([
    { id: "host-tab", panelId: "host", title: "Host", layout: hostLayout } as unknown as TabInstance,
  ]);
}

/**
 * 形状 5（floats 嵌套对照，探针 P3）：
 *   outer-g → host-tab.floats[fg-1] → fg-1-group → ft-host.layout(inner-split[inner-a(sk-a), inner-b(hidden)])
 */
function floatsNestedInnerLayout(): LayoutNode {
  const innerSplit = {
    type: "split", id: "inner-split", direction: "horizontal", sizes: [100, 0],
    children: [
      { type: "group", id: "inner-a", activeTabId: "ia", tabs: [tab("ia", "sk-a")] },
      { type: "group", id: "inner-b", activeTabId: "ib", tabs: [], visibility: "hidden" },
    ],
  } as unknown as LayoutNode;
  const fg: TabFloatingWindow = {
    type: "floating", id: "fg-1", x: 10, y: 10, width: 300, height: 200, zIndex: 10,
    group: {
      type: "group", id: "fg-1-group", activeTabId: "ft-host",
      tabs: [
        { id: "ft-host", panelId: "ft-host-p", title: "FT Host", layout: innerSplit } as unknown as TabInstance,
        tab("ft-other", "ft-other-p"),
      ],
    },
  };
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [60, 40],
    children: [
      { type: "group", id: "outer-g", activeTabId: "host-tab", tabs: [
        { id: "host-tab", panelId: "host", title: "Host", floats: [fg] } as unknown as TabInstance,
        tab("plain", "other"),
      ] },
      { type: "group", id: "other-g", activeTabId: "plain2", tabs: [tab("plain2", "other")] },
    ],
  } as LayoutNode;
}

beforeEach(() => {
  resetLayout();
  ensurePanels();
  clearStatusMessages();
  setTree({ type: "group", id: "main-group", tabs: [], activeTabId: null });
});

afterEach(() => {
  cancelAutoCollapse("mid-g");
  cancelAutoCollapse("inner-a");
  cancelAutoCollapse("gA");
  cancelAutoCollapse("fg-1-group");
});

// ════════════════════════════════════════════════════════════════════════
//  票 90 — 嵌套 + hidden 兄弟：最近宿主 mid-g 折叠（不跳最外层 win-group）
// ════════════════════════════════════════════════════════════════════════

describe("票 90 — 嵌套布局 + hidden 兄弟：折叠上移到最近宿主 mid-g", () => {
  it("toggleGroupCollapse('inner-a') → mid-g collapsed、win-group undefined、mid-2 expanded、inner-a undefined", () => {
    setTree(nestedWithHiddenSibling());
    toggleGroupCollapse("inner-a");

    expect(visOf("mid-g")).toBe("collapsed");
    expect(visOf("win-group")).toBeUndefined();
    expect(visOf("mid-2")).toBeUndefined();
    expect(visOf("inner-a")).toBeUndefined();
  });

  it("再展开：对 mid-g 调 toggleGroupCollapse('mid-g') → mid-g.visibility 为 undefined（内容回来）", () => {
    setTree(nestedWithHiddenSibling());
    toggleGroupCollapse("inner-a");
    expect(visOf("mid-g")).toBe("collapsed");

    toggleGroupCollapse("mid-g");
    expect(visOf("mid-g")).toBeUndefined();
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 90 — 嵌套 group 根变体
// ════════════════════════════════════════════════════════════════════════

describe("票 90 — 嵌套 group 根变体（mid-g[ ih.layout(inner-a[ia, ib]), plain-m ]）", () => {
  it("toggleGroupCollapse('inner-a') → mid-g collapsed、win-group undefined", () => {
    setTree(nestedGroupRootVariant());
    toggleGroupCollapse("inner-a");

    expect(visOf("mid-g")).toBe("collapsed");
    expect(visOf("win-group")).toBeUndefined();
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 90 — 单层对照（不回归）
// ════════════════════════════════════════════════════════════════════════

describe("票 90 — 单层对照（无更近宿主 → 回退眼前一层 win-group，不回归）", () => {
  it("win-group → host-tab.layout(host-split)[inner-a, inner-b(hidden)]：折 inner-a → win-group collapsed", () => {
    setTree(singleLayerHiddenSibling());
    toggleGroupCollapse("inner-a");

    expect(visOf("win-group")).toBe("collapsed");
  });

  it("单层 host-split[gA, gB] 折 gA → gA collapsed、gB expanded（不回归）", () => {
    setTree(singleLayerTwoVisibleGroups());
    toggleGroupCollapse("gA");

    expect(visOf("gA")).toBe("collapsed");
    expect(visOf("gB")).toBeUndefined();
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 90 — floats 嵌套对照（不回归：outer-g collapsed）
// ════════════════════════════════════════════════════════════════════════

describe("票 90 — floats 嵌套对照（outer-g → host-tab.floats[fg-1] → fg-1-group → ft-host.layout(inner-split)）", () => {
  it("toggleGroupCollapse('inner-a') → outer-g collapsed（与既有单层 floats 行为一致，不回归）", () => {
    setTree(floatsNestedInnerLayout());
    toggleGroupCollapse("inner-a");

    expect(visOf("outer-g")).toBe("collapsed");
    expect(visOf("fg-1-group")).toBeUndefined();
    expect(visOf("other-g")).toBeUndefined();
  });
});