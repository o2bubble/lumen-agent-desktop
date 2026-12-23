// ── Batch 35（2026-12-22）— 票 72 + 票 73 ──
//
// 票 72：`activateLocation` 的 floating / tauri 分支在 `loc.outerTabId` + `loc.innerGroupId`
//   时直接 `setActiveTab(loc.innerGroupId, ...)`，没先 `ensureGroupVisible(loc.innerGroupId)`
//   （主树 `revealTreeLocation` 有）—— 内层组 hidden / collapsed 时激活后仍不可见。
//   修复：两个分支的 `loc.innerGroupId` 子分支在 `setActiveTab` **前**加 `ensureGroupVisible`。
//
// 票 73：`formatWindowLabel`（非 `tabFloatId` 分支）从不拼 hidden 后缀 —— 浮窗 / 原生窗口里
//   `inner-a` hidden 时 `panelLocationLabel` 不带「（隐藏）」（主树对照带）。
//   修复：参数类型加 `hidden?: boolean`，两个 return 统一拼 `t("toolbar.panelLocationHidden")`。
//
// 验收见 .scratch/layout-system-fixes/issues/72、73 与 spec.md 的 Batch 35 节。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  resetLayout, getTree, setTree, findGroup, findPanelLocation, panelLocationLabel,
  activatePanel, togglePanelInTree, addFloatingPanel, getFloatingPanels,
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
 * 单层内部布局（票 72/73 的实测形状）：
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

const createdFloatingIds: string[] = [];
const createdLabels: string[] = [];

function makeFloating(layoutPrefix = ""): string {
  const id = addFloatingPanel(layoutTabGroup(layoutPrefix), 40, 40, 600, 400);
  createdFloatingIds.push(id);
  return id;
}

/** 通过 restoreLayout 造原生窗口（tauriWindows[] 持久化形状）。 */
function makeTauriWindow(layoutPrefix = "tw-"): string {
  const label = `b35-tw-${crypto.randomUUID().slice(0, 8)}`;
  createdLabels.push(label);
  restoreLayout({
    version: 2,
    tree: { type: "group", id: "main-group", tabs: [], activeTabId: null },
    floatingPanels: [],
    tauriWindows: [{ type: "tauri", id: "tw1", label, x: 100, y: 100, width: 500, height: 400, group: layoutTabGroup(layoutPrefix) }],
  });
  return label;
}

/** 浮窗：把 host-tab.layout 里的内层组置成 hidden / collapsed / expanded。 */
function setFloatingInnerVisibility(fpId: string, vis?: "hidden" | "collapsed") {
  const fp = getFloatingPanels().find((f) => f.id === fpId)!;
  const host = fp.group.tabs.find((t) => t.id === "host-tab")!;
  const inner = findGroup(host.layout!, "inner-a")!;
  host.layout = { ...inner, ...(vis ? { visibility: vis } : {}) } as unknown as LayoutNode;
}

/** 原生窗口：同款。 */
function setTauriInnerVisibility(label: string, vis?: "hidden" | "collapsed") {
  const tw = getTauriWindows().find((w) => w.label === label)!;
  const host = tw.group.tabs.find((t) => t.id === "tw-host-tab")!;
  const inner = findGroup(host.layout!, "tw-inner-a")!;
  host.layout = { ...inner, ...(vis ? { visibility: vis } : {}) } as unknown as LayoutNode;
}

/** 主树：root → outer-g（host-tab.layout → inner-a） + plain；inner-a 可置 collapsed。 */
function mainTreeLayout(innerVis?: "collapsed" | "hidden"): LayoutNode {
  const g = layoutTabGroup("");
  const host = g.tabs.find((t) => t.id === "host-tab")! as unknown as { layout: LayoutNode };
  const inner = findGroup(host.layout, "inner-a")!;
  host.layout = { ...inner, ...(innerVis ? { visibility: innerVis } : {}) } as unknown as LayoutNode;
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [g],
  } as LayoutNode;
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
//  票 72 — 窗口分支 activateLocation 命中内层组时 ensureGroupVisible
// ════════════════════════════════════════════════════════════════════════

describe("票 72 — 浮窗 / 原生窗口内层组 hidden / collapsed 时激活会展开", () => {
  it("浮窗 inner-a hidden → activatePanel('sk-a') 展开并激活 ia", () => {
    const fpId = makeFloating();
    setFloatingInnerVisibility(fpId, "hidden");

    expect(activatePanel("sk-a")).toBe(true);

    const fp = getFloatingPanels().find((f) => f.id === fpId)!;
    expect(fp.group.activeTabId).toBe("host-tab");
    const inner = groupAny(fp.group.tabs.find((t) => t.id === "host-tab")!.layout!, "inner-a")!;
    expect(inner.visibility).toBeUndefined();
    expect(inner.activeTabId).toBe("ia");
  });

  it("浮窗 inner-a hidden → togglePanelInTree('sk-a')（隐藏 → 激活路径）展开", () => {
    const fpId = makeFloating();
    setFloatingInnerVisibility(fpId, "hidden");
    // 隐藏时 findPanelLocation 命中浮窗（hidden: true）→ togglePanelInTree 走 activateLocation
    expect(findPanelLocation("sk-a")!.where).toBe("floating");

    expect(togglePanelInTree("sk-a")).toBe(true);

    const fp = getFloatingPanels().find((f) => f.id === fpId)!;
    const inner = groupAny(fp.group.tabs.find((t) => t.id === "host-tab")!.layout!, "inner-a")!;
    expect(inner.visibility).toBeUndefined();
    expect(inner.activeTabId).toBe("ia");
    // 面板仍在浮窗（没被关掉）
    expect(getFloatingPanels().some((f) => f.id === fpId)).toBe(true);
  });

  it("浮窗 inner-a collapsed → activatePanel('sk-a') 展开", () => {
    const fpId = makeFloating();
    setFloatingInnerVisibility(fpId, "collapsed");

    expect(activatePanel("sk-a")).toBe(true);

    const fp = getFloatingPanels().find((f) => f.id === fpId)!;
    const inner = groupAny(fp.group.tabs.find((t) => t.id === "host-tab")!.layout!, "inner-a")!;
    expect(inner.visibility).toBeUndefined();
    expect(inner.activeTabId).toBe("ia");
  });

  it("原生窗口 inner-a hidden → activatePanel('sk-a') 展开并激活", () => {
    const label = makeTauriWindow();
    setTauriInnerVisibility(label, "hidden");

    expect(activatePanel("sk-a")).toBe(true);

    const tw = getTauriWindows().find((w) => w.label === label)!;
    expect(tw.group.activeTabId).toBe("tw-host-tab");
    const inner = groupAny(tw.group.tabs.find((t) => t.id === "tw-host-tab")!.layout!, "tw-inner-a")!;
    expect(inner.visibility).toBeUndefined();
    expect(inner.activeTabId).toBe("tw-ia");
  });

  it("原生窗口 inner-a collapsed → activatePanel('sk-a') 展开", () => {
    const label = makeTauriWindow();
    setTauriInnerVisibility(label, "collapsed");

    expect(activatePanel("sk-a")).toBe(true);

    const tw = getTauriWindows().find((w) => w.label === label)!;
    const inner = groupAny(tw.group.tabs.find((t) => t.id === "tw-host-tab")!.layout!, "tw-inner-a")!;
    expect(inner.visibility).toBeUndefined();
    expect(inner.activeTabId).toBe("tw-ia");
  });

  it("对照主树：inner-a collapsed → activatePanel('sk-a') 展开（不回归）", () => {
    setTree(mainTreeLayout("collapsed"));

    expect(activatePanel("sk-a")).toBe(true);

    const tree = getTree();
    const inner = groupAny(tree, "inner-a")!;
    expect(inner.visibility).toBeUndefined();
    expect(inner.activeTabId).toBe("ia");
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 73 — panelLocationLabel 对窗口内层隐藏拼「（隐藏）」
// ════════════════════════════════════════════════════════════════════════

describe("票 73 — 窗口内层 hidden 时 panelLocationLabel 带「（隐藏）」", () => {
  it("浮窗 inner-a hidden → panelLocationLabel 含「隐藏」", () => {
    const fpId = makeFloating();
    setFloatingInnerVisibility(fpId, "hidden");

    const loc = findPanelLocation("sk-a")!;
    expect(loc.where).toBe("floating");
    expect(loc.hidden).toBe(true);
    expect(panelLocationLabel(loc)).toContain("隐藏");
  });

  it("浮窗 inner-a 未隐藏 → 不含「隐藏」（不回归）", () => {
    makeFloating();

    const loc = findPanelLocation("sk-a")!;
    expect(loc.where).toBe("floating");
    expect(loc.hidden).toBe(false);
    expect(panelLocationLabel(loc)).not.toContain("隐藏");
  });

  it("原生窗口 inner-a hidden → panelLocationLabel 含「隐藏」", () => {
    const label = makeTauriWindow();
    setTauriInnerVisibility(label, "hidden");

    const loc = findPanelLocation("sk-a")!;
    expect(loc.where).toBe("tauri");
    expect(loc.hidden).toBe(true);
    expect(panelLocationLabel(loc)).toContain("隐藏");
  });

  it("原生窗口 inner-a 未隐藏 → 不含「隐藏」（不回归）", () => {
    makeTauriWindow();

    const loc = findPanelLocation("sk-a")!;
    expect(loc.where).toBe("tauri");
    expect(loc.hidden).toBe(false);
    expect(panelLocationLabel(loc)).not.toContain("隐藏");
  });

  it("对照主树 inner-a hidden → panelLocationLabel 含「隐藏」（不回归）", () => {
    setTree(mainTreeLayout("hidden"));

    const loc = findPanelLocation("sk-a")!;
    expect(loc.where).toBe("tree");
    expect(loc.hidden).toBe(true);
    expect(panelLocationLabel(loc)).toContain("隐藏");
  });
});
