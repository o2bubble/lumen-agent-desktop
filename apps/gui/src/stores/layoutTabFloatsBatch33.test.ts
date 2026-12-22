// ── Batch 33 / 票 68：toTreeLocation 的 hidden 要沿 owner 链查外层隐藏组 ──
//
// 场景（已实测）：
//   主树 outer-g（activeTabId = other-tab）→ host-tab（带 layout: inner-a）
//     inner-a → ia（= sk-a）带 floats[fg-1] → fg-1-group：ft-other(sk-c) | ft-target(sk-b)
//
// 修复前：hideGroup("outer-g") → findPanelLocation("sk-b").hidden === false、
//   isPanelOpenInTree("sk-b") === true、panelLocationLabel 不带「（隐藏）」；
//   hideGroup("inner-a") → hidden: true（正常）。
//   根因：tab.floats 宿主位于 tab.layout 内时 outerGroupId 是 inner-a（父是宿主标签而非
//   split），更外层 host-tab 所在组 outer-g 不在 isHiddenWithAncestors(inner-a) 的祖先链里。
//
// 修复（Batch 33）：layoutStore.ts 新增内部 helper isHiddenWithOwnerChain(nodeId)
//   （isHiddenWithAncestors(nodeId) || 沿 findOwnerOfInnerGroupAnyRoot 的 owner 链逐层
//   isHiddenWithAncestors(owner.groupId)），toTreeLocation 的 hidden 三处调用改用它。
// 验收见 .scratch/layout-system-fixes/issues/68-hidden-owner-chain-tab-floats.md 与
// spec.md 的 Batch 33 节。

import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  resetLayout, getTree, setTree, findPanelLocation, findAllPanelLocations,
  isPanelOpenInTree, panelLocationLabel, hideGroup, findGroup,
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
 * 嵌套场景（票 68 实测形状）：
 *   root → outer-g（activeTabId = other-tab）
 *     host-tab（panelId host，带 layout: inner-a）
 *       inner-a（activeTabId = ia）→ ia（sk-a）带 floats[fg-1]
 *         fg-1.group = group fg-1-group：ft-other(sk-c) | ft-target(sk-b)
 *     other-tab（panelId other）
 */
function nestedFloatInLayoutTree(): LayoutNode {
  const floatGroup: TabGroup = {
    type: "group", id: "fg-1-group", activeTabId: "ft-other",
    tabs: [tab("ft-other", "sk-c", "FT Other"), tab("ft-target", "sk-b", "FT Target")],
  } as TabGroup;

  const iaTab = {
    id: "ia", panelId: "sk-a", title: "Inner A",
    floats: [{
      type: "floating", id: "fg-1", x: 10, y: 10, width: 300, height: 200, zIndex: 10,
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

/** 对照 1：主树 `host-tab.layout` 内的 `inner-a` 命中（无 floats）。 */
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

/** 对照 2：group 根 `tab.floats` 宿主（host-tab 直接在主树组里，floats 挂在 host-tab 上）。 */
function hostDirectFloatTree(): LayoutNode {
  const hostTab = {
    id: "host-tab", panelId: "host", title: "Host",
    floats: [{
      type: "floating", id: "fg-1", x: 10, y: 10, width: 300, height: 200, zIndex: 10,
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

beforeEach(() => {
  resetLayout();
  ensurePanels();
  setTree({ type: "group", id: "main-group", tabs: [], activeTabId: null });
});

// ════════════════════════════════════════════════════════════════════════
//  票 68 — 嵌套 float：隐藏外层组要计入 hidden
// ════════════════════════════════════════════════════════════════════════

describe("票 68 — 嵌套 float（宿主位于 tab.layout 内）：hideGroup('outer-g') → hidden", () => {
  it("findPanelLocation('sk-b').hidden === true、isPanelOpenInTree === false、label 含「隐藏」", () => {
    setTree(nestedFloatInLayoutTree());
    hideGroup("outer-g");

    const loc = findPanelLocation("sk-b")!;
    expect(loc).not.toBeNull();
    expect(loc.where).toBe("tree");
    expect(loc.hidden).toBe(true);
    expect(isPanelOpenInTree("sk-b")).toBe(false);
    expect(panelLocationLabel(loc)).toContain("隐藏");
  });

  it("hideGroup('inner-a') → 仍 hidden: true（不回归）", () => {
    setTree(nestedFloatInLayoutTree());
    hideGroup("inner-a");

    const loc = findPanelLocation("sk-b")!;
    expect(loc).not.toBeNull();
    expect(loc.hidden).toBe(true);
    expect(isPanelOpenInTree("sk-b")).toBe(false);
    expect(panelLocationLabel(loc)).toContain("隐藏");
  });

  it("未隐藏时 → hidden === false（不误报）", () => {
    setTree(nestedFloatInLayoutTree());

    const loc = findPanelLocation("sk-b")!;
    expect(loc).not.toBeNull();
    expect(loc.hidden).toBe(false);
    expect(isPanelOpenInTree("sk-b")).toBe(true);
    expect(panelLocationLabel(loc)).not.toContain("隐藏");
    expect(findAllPanelLocations("sk-b").every((l) => !l.hidden)).toBe(true);
  });

  it("对照 1：主树 tab.layout 内层组（无 floats）在 outer-g 隐藏时 hidden === true", () => {
    setTree(mainTreeLayoutControl());
    hideGroup("outer-g");

    const loc = findPanelLocation("sk-a")!;
    expect(loc).not.toBeNull();
    expect(loc.hidden).toBe(true);
    expect(isPanelOpenInTree("sk-a")).toBe(false);
  });

  it("对照 2：group 根 tab.floats 宿主在 outer-g 隐藏时 hidden === true（不回归）", () => {
    setTree(hostDirectFloatTree());
    hideGroup("outer-g");

    const loc = findPanelLocation("sk-b")!;
    expect(loc).not.toBeNull();
    expect(loc.hidden).toBe(true);
    expect(isPanelOpenInTree("sk-b")).toBe(false);
    expect(panelLocationLabel(loc)).toContain("隐藏");
  });
});

// ════════════════════════════════════════════════════════════════════════
//  隐藏后恢复不回归：outer-g 是 hidden 组、inner-a 组仍 expanded
// ════════════════════════════════════════════════════════════════════════

describe("票 68 — 隐藏判据只看自身/owner 链，不改变定位形状", () => {
  it("hideGroup('outer-g') 后 PanelLocation 形状不变（outerTabId/outerGroupId/tabFloatId 仍为内层）", () => {
    setTree(nestedFloatInLayoutTree());
    hideGroup("outer-g");

    const loc = findPanelLocation("sk-b") as Extract<ReturnType<typeof findPanelLocation>, { where: "tree" }>;
    expect(loc.groupId).toBe("fg-1-group");
    expect(loc.tabId).toBe("ft-target");
    expect(loc.outerTabId).toBe("ia");
    expect(loc.outerGroupId).toBe("inner-a");
    expect(loc.tabFloatId).toBe("fg-1");
    // outer-g 自身 hidden，但形状不因隐藏而变化
    expect(findGroup(getTree(), "outer-g")!.visibility).toBe("hidden");
  });
});
