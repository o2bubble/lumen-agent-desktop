// ── Batch 34（2026-12-22）— 票 69 + 票 71 ──
//
// 票 69：`activateTabByPanelId("sk-a")` 命中 `host-tab.layout → inner-a` 时返回 true，但
//   外层组 `outer-g.activeTabId` 仍停在 `plain`（主树 / 浮窗 / 原生窗口 / 双层嵌套都如此）。
//   修复：`activateTabByPanelId` 改为 `findPanelLocation` + `activatePanelLocation`（删旧
//   `findTabByPanelIdAnyRoot` fallback）—— `activateLocation` 三条分支已覆盖旧 fallback
//   并补上外层链（`revealTreeLocation` → `revealOuterChain`）。
//
// 票 71：`toWindowLocation` 的 `hidden` 恒为 false —— 浮窗 / 原生窗口里 `inner-a` hidden
//   时 `findPanelLocation("sk-a").hidden === false`、`isPanelOpenInTree === true`（主树对照 true）。
//   修复：与 `toTreeLocation` 同一组判据（`isHiddenWithOwnerChain(hit.groupId)` /
//   `outerGroupId` / `floatHostGroupId`）。
//
// 验收见 .scratch/layout-system-fixes/issues/69、71 与 spec.md 的 Batch 34 节。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  resetLayout, getTree, setTree, findGroup, findPanelLocation, isPanelOpenInTree,
  activatePanel, activateTabByPanelId, addFloatingPanel, getFloatingPanels,
  getTauriWindows, removeFloatingPanel, removeTauriWindow, restoreLayout,
  setNativeWindowCloserForTest, cancelAutoCollapse,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";
import type { LayoutNode, TabGroup, TabInstance } from "../types/layout";

// 测试环境没有 __TAURI_INTERNALS__：invoke 会 reject 并打噪声 → mock 成永不 settle 的 Promise。
vi.mock("@tauri-apps/api/core", () => ({
  invoke: () => new Promise(() => {}),
}));

function ensurePanels() {
  for (const id of ["host", "sk-a", "sk-b", "sk-c", "mid", "other"]) {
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
 * 单层内部布局（票 69 的实测形状）：
 *   outer-g（activeTabId = plain）
 *     host-tab（panelId host，带 layout: inner-a）
 *       inner-a（activeTabId = other-inner）→ ia（sk-a）
 *     plain（panelId other）
 */
function layoutTabGroup(prefix: string): TabGroup {
  return {
    type: "group", id: `${prefix}outer-g`, activeTabId: `${prefix}plain`,
    tabs: [
      {
        id: `${prefix}host-tab`, panelId: "host", title: "Host",
        layout: {
          type: "group", id: `${prefix}inner-a`, activeTabId: `${prefix}other-inner`,
          tabs: [tab(`${prefix}other-inner`, "sk-c"), tab(`${prefix}ia`, "sk-a", "Inner A")],
        } as unknown as LayoutNode,
      } as unknown as TabInstance,
      tab(`${prefix}plain`, "other", "Plain"),
    ],
  };
}

/** 主树：root → outer-g（host-tab.layout → inner-a） + plain。 */
function mainTreeLayout(): LayoutNode {
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [layoutTabGroup("")],
  } as LayoutNode;
}

/**
 * 双层嵌套：
 *   outer-g（activeTabId = plain）→ oh（带 layout: mid-g）
 *     mid-g（activeTabId = plain-m）→ ih（带 layout: inner-a）
 *       inner-a（activeTabId = other-inner）→ ia（sk-a）
 */
function doubleNestedLayoutTree(): LayoutNode {
  const innerA: TabGroup = {
    type: "group", id: "inner-a", activeTabId: "other-inner",
    tabs: [tab("other-inner", "sk-c"), tab("ia", "sk-a", "Inner A")],
  };
  const midG: TabGroup = {
    type: "group", id: "mid-g", activeTabId: "plain-m",
    tabs: [
      { id: "ih", panelId: "mid", title: "Inner Host", layout: innerA as unknown as LayoutNode } as unknown as TabInstance,
      tab("plain-m", "other", "Plain M"),
    ],
  };
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "outer-g", activeTabId: "plain",
      tabs: [
        { id: "oh", panelId: "host", title: "Outer Host", layout: midG as unknown as LayoutNode } as unknown as TabInstance,
        tab("plain", "other", "Plain"),
      ],
    }],
  } as LayoutNode;
}

const createdFloatingIds: string[] = [];
const createdLabels: string[] = [];

function makeFloating(layoutPrefix: string): string {
  const id = addFloatingPanel(layoutTabGroup(layoutPrefix), 40, 40, 600, 400);
  createdFloatingIds.push(id);
  return id;
}

/** 通过 restoreLayout 造原生窗口（tauriWindows[] 持久化形状）。 */
function makeTauriWindow(): string {
  const label = `b34-tw-${crypto.randomUUID().slice(0, 8)}`;
  createdLabels.push(label);
  restoreLayout({
    version: 2,
    tree: { type: "group", id: "main-group", tabs: [], activeTabId: null },
    floatingPanels: [],
    tauriWindows: [{ type: "tauri", id: "tw1", label, x: 100, y: 100, width: 500, height: 400, group: layoutTabGroup("tw-") }],
  });
  return label;
}

beforeEach(() => {
  resetLayout();
  ensurePanels();
  createdFloatingIds.length = 0;
  createdLabels.length = 0;
  setNativeWindowCloserForTest(async () => {});
  // 空主树（避免默认树先命中同名面板）
  setTree({ type: "group", id: "main-group", tabs: [], activeTabId: null });
});

afterEach(() => {
  while (createdFloatingIds.length) removeFloatingPanel(createdFloatingIds.pop()!);
  while (createdLabels.length) removeTauriWindow(createdLabels.pop()!);
  cancelAutoCollapse("inner-a");
});

const groupAny = (root: LayoutNode, id: string): TabGroup | null => findGroup(root, id);

// ════════════════════════════════════════════════════════════════════════
//  票 69 — activateTabByPanelId 沿外层链激活
// ════════════════════════════════════════════════════════════════════════

describe("票 69 — activateTabByPanelId 命中 tab.layout 内层：外层标签一并切过去", () => {
  it("主树：outer-g → host-tab、inner-a → ia", () => {
    setTree(mainTreeLayout());

    expect(activateTabByPanelId("sk-a")).toBe(true);

    const tree = getTree();
    expect(groupAny(tree, "outer-g")!.activeTabId).toBe("host-tab");
    expect(groupAny(tree, "inner-a")!.activeTabId).toBe("ia");
  });

  it("对照 — activatePanel('sk-a') 与 activateTabByPanelId 结果一致", () => {
    setTree(mainTreeLayout());
    expect(activatePanel("sk-a")).toBe(true);
    const tree = getTree();
    expect(groupAny(tree, "outer-g")!.activeTabId).toBe("host-tab");
    expect(groupAny(tree, "inner-a")!.activeTabId).toBe("ia");
  });

  it("浮窗：fp.group → host-tab、内层 inner-a → ia", () => {
    const fpId = makeFloating("");

    expect(activateTabByPanelId("sk-a")).toBe(true);

    const after = getFloatingPanels().find((f) => f.id === fpId)!;
    expect(after.group.activeTabId).toBe("host-tab");
    // fp.group 里的 host-tab.layout → inner-a
    const hostTab = after.group.tabs.find((t) => t.id === "host-tab")!;
    expect(groupAny(hostTab.layout!, "inner-a")!.activeTabId).toBe("ia");
  });

  it("原生窗口：tw.group → host-tab、内层 inner-a → ia", () => {
    const label = makeTauriWindow();

    expect(activateTabByPanelId("sk-a")).toBe(true);

    const tw = getTauriWindows().find((w) => w.label === label)!;
    expect(tw.group.activeTabId).toBe("tw-host-tab");
    const hostTab = tw.group.tabs.find((t) => t.id === "tw-host-tab")!;
    expect(groupAny(hostTab.layout!, "tw-inner-a")!.activeTabId).toBe("tw-ia");
  });

  it("双层嵌套：outer-g → oh、mid-g → ih、inner-a → ia", () => {
    setTree(doubleNestedLayoutTree());

    expect(activateTabByPanelId("sk-a")).toBe(true);

    const tree = getTree();
    const outer = groupAny(tree, "outer-g")!;
    expect(outer.activeTabId).toBe("oh");
    const oh = outer.tabs.find((t) => t.id === "oh")!;
    const mid = groupAny(oh.layout!, "mid-g")!;
    expect(mid.activeTabId).toBe("ih");
    const ih = mid.tabs.find((t) => t.id === "ih")!;
    expect(groupAny(ih.layout!, "inner-a")!.activeTabId).toBe("ia");
  });

  it("缺失面板仍返回 false（不 addTab、不改树）", () => {
    setTree(mainTreeLayout());
    const before = getTree();
    expect(activateTabByPanelId("no-such-panel")).toBe(false);
    expect(getTree()).toBe(before);
    expect(groupAny(getTree(), "outer-g")!.activeTabId).toBe("plain");
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 71 — toWindowLocation 的 hidden 与外层链一致
// ════════════════════════════════════════════════════════════════════════

/** 浮窗 / 原生窗口组：host-tab.layout → inner-a（ia=sk-a）；inner-a 可置 hidden。 */
function setInnerHiddenOnWindowGroup(fpId: string, innerHidden: boolean) {
  const fp = getFloatingPanels().find((f) => f.id === fpId)!;
  const host = fp.group.tabs.find((t) => t.id === "host-tab")!;
  const inner = groupAny(host.layout!, "inner-a")!;
  host.layout = { ...inner, ...(innerHidden ? { visibility: "hidden" as const } : {}) } as unknown as LayoutNode;
}

describe("票 71 — 浮窗 / 原生窗口里内部布局的 hidden 跟随组 visibility", () => {
  it("浮窗：inner-a hidden → findPanelLocation('sk-a').hidden === true、isPanelOpenInTree === false", () => {
    const fpId = makeFloating("");
    setInnerHiddenOnWindowGroup(fpId, true);

    const loc = findPanelLocation("sk-a")!;
    expect(loc.where).toBe("floating");
    expect(loc.hidden).toBe(true);
    expect(isPanelOpenInTree("sk-a")).toBe(false);
  });

  it("浮窗：inner-a 未隐藏 → hidden: false（不回归）", () => {
    makeFloating("");
    const loc = findPanelLocation("sk-a")!;
    expect(loc.where).toBe("floating");
    expect(loc.hidden).toBe(false);
    expect(isPanelOpenInTree("sk-a")).toBe(true);
  });

  it("原生窗口：inner-a hidden → findPanelLocation('sk-a').hidden === true、isPanelOpenInTree === false", () => {
    const label = makeTauriWindow();
    const tw = getTauriWindows().find((w) => w.label === label)!;
    const host = tw.group.tabs.find((t) => t.id === "tw-host-tab")!;
    const inner = groupAny(host.layout!, "tw-inner-a")!;
    host.layout = { ...inner, visibility: "hidden" } as unknown as LayoutNode;

    const loc = findPanelLocation("sk-a")!;
    expect(loc.where).toBe("tauri");
    expect(loc.hidden).toBe(true);
    expect(isPanelOpenInTree("sk-a")).toBe(false);
  });

  it("原生窗口：inner-a 未隐藏 → hidden: false（不回归）", () => {
    makeTauriWindow();
    const loc = findPanelLocation("sk-a")!;
    expect(loc.where).toBe("tauri");
    expect(loc.hidden).toBe(false);
    expect(isPanelOpenInTree("sk-a")).toBe(true);
  });
});