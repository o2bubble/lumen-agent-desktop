// ── Batch 32 / 票 67：tab.floats 宿主位于 tab.layout 内时，激活/自动展开不切外层标签 ──
//
// 场景（已实测）：
//   主树 outer-g（activeTabId = other-tab）→ host-tab（带 layout: inner-a）
//     inner-a → ia（= sk-a）带 floats[fg-1]（minimized: true）
//       fg-1.group = group fg-1-group（含 ft-other=sk-c / ft-target=sk-b）
//
// 修复前：activatePanel("sk-b") / activateTabByPanelId("sk-b") / handlePanelDataUpdate("sk-b")
//   → 返回 true、fg-1.minimized 清、fg-1-group.activeTabId = ft-target，但 outer-g.activeTabId
//   仍是 other-tab（host-tab 未切 → 内层 display:none，用户看不到）。
//
// 修复（Batch 32）：layoutStore.ts 新增 revealOuterChain(groupId)（沿 findOwnerOfInnerGroupAnyRoot
//   的 owner 链从最外层到内层 ensureGroupVisible + setActiveTab），由 revealTreeLocation 的两个
//   分支与 handlePanelDataUpdate 在既有激活前调用。
// 验收见 .scratch/layout-system-fixes/issues/67-nested-floats-outer-chain-activation.md 与
// spec.md 的 Batch 32 节。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  resetLayout, getTree, setTree, findGroup, findPanelLocation,
  activatePanel, activateTabByPanelId, handlePanelDataUpdate, cancelAutoCollapse,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";
import type { LayoutNode, TabGroup, TabInstance, TabFloatingWindow } from "../types/layout";

// 测试环境没有 __TAURI_INTERNALS__：invoke 会 reject 并打噪声 → mock 成永不 settle 的 Promise。
vi.mock("@tauri-apps/api/core", () => ({
  invoke: () => new Promise(() => {}),
}));

function ensurePanels() {
  for (const id of ["host", "sk-a", "sk-b", "sk-c", "other"]) {
    if (!getPanel(id)) {
      registerPanel({
        id, title: id, icon: "default", defaultView: "main",
        views: [{ id: "main", title: id, render: () => null }],
      });
    }
  }
}

const tab = (id: string, panelId: string, title = panelId): TabInstance => ({
  id, panelId, title,
});

/**
 * 嵌套场景（票 67 实测形状）：
 *   root → outer-g（activeTabId = other-tab）
 *     host-tab（panelId host，带 layout: inner-a）
 *       inner-a（activeTabId = ia）→ ia（sk-a）带 floats[fg-1]
 *         fg-1（minimized: true）.group = fg-1-group：ft-other(sk-c) | ft-target(sk-b)
 *     other-tab（panelId other）
 *
 * `fg-1-group` 预置 collapsed + autoExpandOnUpdate（handlePanelDataUpdate 用）。
 */
function nestedFloatInLayoutTree(opts: {
  floatCollapsed?: boolean;
  autoExpandOnUpdate?: boolean;
} = {}): LayoutNode {
  const floatGroup: TabGroup = {
    type: "group", id: "fg-1-group", activeTabId: "ft-other",
    tabs: [tab("ft-other", "sk-c", "FT Other"), tab("ft-target", "sk-b", "FT Target")],
    ...(opts.floatCollapsed ? { visibility: "collapsed" as const } : {}),
    ...(opts.autoExpandOnUpdate ? { autoExpandOnUpdate: true as const } : {}),
  } as TabGroup;

  const iaTab = {
    id: "ia", panelId: "sk-a", title: "Inner A",
    floats: [{
      type: "floating", id: "fg-1", x: 10, y: 10, width: 300, height: 200, zIndex: 10,
      minimized: true,
      group: floatGroup,
    } as TabFloatingWindow],
  } as unknown as TabInstance;

  const innerA: TabGroup = {
    type: "group", id: "inner-a", activeTabId: "ia", tabs: [iaTab],
  };

  const hostTab = {
    id: "host-tab", panelId: "host", title: "Host",
    layout: innerA as unknown as LayoutNode,
  } as unknown as TabInstance;

  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "outer-g", activeTabId: "other-tab",
      tabs: [hostTab, tab("other-tab", "other", "Other")],
    }],
  } as LayoutNode;
}

/** 对照 1：host 直接在主树组里（无 layout），floats 的宿主就是 `host-tab`。 */
function hostDirectFloatTree(): LayoutNode {
  const hostTab = {
    id: "host-tab", panelId: "host", title: "Host",
    floats: [{
      type: "floating", id: "fg-1", x: 10, y: 10, width: 300, height: 200, zIndex: 10,
      minimized: true,
      group: {
        type: "group", id: "fg-1-group", activeTabId: "ft-other",
        tabs: [tab("ft-other", "sk-c", "FT Other"), tab("ft-target", "sk-b", "FT Target")],
      },
    } as TabFloatingWindow],
  } as unknown as TabInstance;
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "outer-g", activeTabId: "other-tab",
      tabs: [hostTab, tab("other-tab", "other", "Other")],
    }],
  } as LayoutNode;
}

/** 对照 2：主树 `host-tab.layout` 内的 `inner-a` 命中（无 floats）。 */
function mainTreeLayoutControl(): LayoutNode {
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "outer-g", activeTabId: "other-tab",
      tabs: [{
        id: "host-tab", panelId: "host", title: "Host",
        layout: {
          type: "split", id: "inner-split", direction: "horizontal", sizes: [50, 50],
          children: [
            { type: "group", id: "inner-a", activeTabId: "ia", tabs: [tab("ia", "sk-a", "Inner A")] },
            { type: "group", id: "inner-b", activeTabId: "ib", tabs: [tab("ib", "sk-c", "Inner B")] },
          ],
        },
      }, tab("other-tab", "other", "Other")],
    }],
  } as LayoutNode;
}

const outerG = () => findGroup(getTree(), "outer-g")!;
const floatGroup = () => findGroup(getTree(), "fg-1-group")!;

beforeEach(() => {
  resetLayout();
  ensurePanels();
  setTree({ type: "group", id: "main-group", tabs: [], activeTabId: null });
});

afterEach(() => {
  cancelAutoCollapse("fg-1-group");
});

// ════════════════════════════════════════════════════════════════════════
//  票 67 — 嵌套 float：激活沿 owner 链切到最外层标签
// ════════════════════════════════════════════════════════════════════════

describe("票 67 — floats 宿主位于 tab.layout 内：findPanelLocation 形状", () => {
  it("findPanelLocation('sk-b') → outerTabId ia / outerGroupId inner-a / tabFloatId fg-1", () => {
    setTree(nestedFloatInLayoutTree());
    const loc = findPanelLocation("sk-b")!;
    expect(loc).not.toBeNull();
    expect(loc.where).toBe("tree");
    const treeLoc = loc as Extract<typeof loc, { where: "tree" }>;
    expect(treeLoc.groupId).toBe("fg-1-group");
    expect(treeLoc.tabId).toBe("ft-target");
    expect(treeLoc.outerTabId).toBe("ia");
    expect(treeLoc.outerGroupId).toBe("inner-a");
    expect(treeLoc.tabFloatId).toBe("fg-1");
  });
});

describe("票 67 — 嵌套 float：activatePanel / activateTabByPanelId 切到外层标签", () => {
  it("activatePanel('sk-b') → outer-g=host-tab、inner-a=ia、fg-1-group=ft-target、fg-1.minimized 清", () => {
    setTree(nestedFloatInLayoutTree());

    expect(activatePanel("sk-b")).toBe(true);

    const tree = getTree();
    expect(findGroup(tree, "outer-g")!.activeTabId).toBe("host-tab");
    expect(findGroup(tree, "inner-a")!.activeTabId).toBe("ia");
    expect(findGroup(tree, "fg-1-group")!.activeTabId).toBe("ft-target");
    const fl = findGroup(tree, "inner-a")!.tabs.find((t) => t.id === "ia")!
      .floats!.find((f) => f.id === "fg-1")!;
    expect(fl.minimized).toBeUndefined();
  });

  it("activateTabByPanelId('sk-b') → 同样切到 outer-g=host-tab、inner-a=ia、fg-1-group=ft-target", () => {
    setTree(nestedFloatInLayoutTree());

    expect(activateTabByPanelId("sk-b")).toBe(true);

    const tree = getTree();
    expect(findGroup(tree, "outer-g")!.activeTabId).toBe("host-tab");
    expect(findGroup(tree, "inner-a")!.activeTabId).toBe("ia");
    expect(findGroup(tree, "fg-1-group")!.activeTabId).toBe("ft-target");
    const fl = findGroup(tree, "inner-a")!.tabs.find((t) => t.id === "ia")!
      .floats!.find((f) => f.id === "fg-1")!;
    expect(fl.minimized).toBeUndefined();
  });
});

describe("票 67 — 嵌套 float：handlePanelDataUpdate 同样切外层标签并展开", () => {
  it("handlePanelDataUpdate('sk-b')（float group collapsed + autoExpandOnUpdate）→ true、outer-g=host-tab、float 展开", () => {
    setTree(nestedFloatInLayoutTree({ floatCollapsed: true, autoExpandOnUpdate: true }));
    expect(floatGroup().visibility).toBe("collapsed");

    expect(handlePanelDataUpdate("sk-b")).toBe(true);

    const tree = getTree();
    expect(findGroup(tree, "outer-g")!.activeTabId).toBe("host-tab");
    expect(findGroup(tree, "inner-a")!.activeTabId).toBe("ia");
    expect(findGroup(tree, "fg-1-group")!.activeTabId).toBe("ft-target");
    expect(floatGroup().visibility).toBeUndefined();
    const fl = findGroup(tree, "inner-a")!.tabs.find((t) => t.id === "ia")!
      .floats!.find((f) => f.id === "fg-1")!;
    expect(fl.minimized).toBeUndefined();
  });
});

describe("票 67 — 对照：不回归", () => {
  it("对照 1（host 直接在主树组）：activatePanel('sk-b') → outer-g=host-tab", () => {
    setTree(hostDirectFloatTree());

    expect(activatePanel("sk-b")).toBe(true);

    const tree = getTree();
    expect(findGroup(tree, "outer-g")!.activeTabId).toBe("host-tab");
    expect(findGroup(tree, "fg-1-group")!.activeTabId).toBe("ft-target");
  });

  it("对照 2（主树 tab.layout 内层组，无 floats）：activatePanel('sk-a') → outer-g=host-tab、inner-a=ia", () => {
    setTree(mainTreeLayoutControl());

    expect(activatePanel("sk-a")).toBe(true);

    const tree = getTree();
    expect(outerG().activeTabId).toBe("host-tab");
    expect(findGroup(tree, "inner-a")!.activeTabId).toBe("ia");
  });
});