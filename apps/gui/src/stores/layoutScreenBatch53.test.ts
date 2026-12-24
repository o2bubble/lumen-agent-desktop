// ── Batch 53（2026-12-24）— 票 98：removeTab 摘空窗口 tab.layout 内部组后不 hideGroup ──
//
// 形状（三根同形）：
//   <根组> → host-tab(layout: inner-split[ inner-a[ia(sk-a), ib(sk-b)], inner-b[ic(sk-c)] ]) + plain
//   主树根组 = win-group（setTree）
//   浮窗根组 = fg-root（addFloatingPanel）
//   原生窗口根组 = tw-root（restoreLayout tauriWindows）
//
// 根因：`removeTab`（layoutStore.ts 约 3251）尾部守卫
//   `if (groupId !== G.editorArea && rootKindOfId(groupId) === "tree") { … hideGroup }`
//   —— `rootKindOfId` 对**窗口（floating / tauri）里 `tab.layout` 的内部组**返回 floating / tauri，
//   不是 "tree" → 内部组被摘空后不 hideGroup（留「空组」占位块）；主树对照会 hideGroup。
//
// 票 98「验收」清单：
//   - 浮窗：摘 ia → inner-a tabs [ib]、visibility undefined；再摘 ib → inner-a tabs []、
//     inner-a.visibility === "hidden"、浮窗仍 1、fg-root 无 visibility；
//   - 原生窗口（restoreLayout tauriWindows）：同款 → inner-a.visibility === "hidden"；
//   - 对照主树（不回归）：同款 → inner-a.visibility === "hidden"；
//   - 对照：浮窗根组被摘空（removeTab(fg-root, 所有 tabs)）→ 根组**不**加 visibility（票 28）；
//   - 对照：`removeTab("inner-a", "ib")` 后 inner-b 的 visibility 仍 undefined（不影响其它组）。
//
// 说明：面板标题按 registry 取（`panelMetaOf` → `getPanel(panelId).title`）：
//   `host` → "HostT"、`sk-a` → "SK-A-T"、`sk-b` → "SK-B-T"、`sk-c` → "SK-C-T"、`other` → "OtherT"。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  resetLayout, getTree, setTree, findGroup, findGroupAnyRoot, removeTab,
  addFloatingPanel, getFloatingPanels, removeFloatingPanel,
  getTauriWindows, restoreLayout, removeTauriWindow, setNativeWindowCloserForTest,
  findAllPanelLocations, isPanelOpenInTree,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";
import { clearStatusMessages } from "./statusMsgStore";
import type { IconSpec, LayoutNode, TabGroup, TabInstance, TauriWindow } from "../types/layout";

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

/**
 * 内层 layout（票 98 同形）：
 *   inner-split[ inner-a[ia(sk-a), ib(sk-b)], inner-b[ic(sk-c)] ]
 */
function innerSplit(): LayoutNode {
  return {
    type: "split", id: "inner-split", direction: "horizontal", sizes: [50, 50],
    children: [
      { type: "group", id: "inner-a", activeTabId: "ia", tabs: [tab("ia", "sk-a"), tab("ib", "sk-b")] },
      { type: "group", id: "inner-b", activeTabId: "ic", tabs: [tab("ic", "sk-c")] },
    ],
  } as unknown as LayoutNode;
}

/** 宿主 tab（带 layout inner-split）。 */
function hostTabOf(): TabInstance {
  return {
    id: "host-tab", panelId: "host", title: "Host", icon: "svg:icon-host",
    layout: innerSplit(),
  } as unknown as TabInstance;
}

/** 根组（三根同形）：host-tab(layout inner-split) + plain。 */
function rootGroupOf(rootId: string): TabGroup {
  return {
    type: "group", id: rootId, activeTabId: "host-tab",
    tabs: [hostTabOf(), tab("plain", "other")],
  } as unknown as TabGroup;
}

/** 主树形状：win-group → host-tab(layout inner-split) + plain。 */
function hostTree(): LayoutNode {
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [rootGroupOf("win-group")],
  } as unknown as LayoutNode;
}

/** 浮窗形状：addFloatingPanel 的 fg-root → host-tab(layout inner-split) + plain。 */
function addFloatHostFlow(): string {
  return addFloatingPanel(rootGroupOf("fg-root") as unknown as TabGroup, 10, 10, 300, 200);
}

const fpGroup = () => getFloatingPanels()[0].group as unknown as TabGroup;
const fpInner = (id: string) => findGroup(fpGroup() as unknown as LayoutNode, id)!.tabs;

beforeEach(() => {
  resetLayout();
  ensurePanels();
  clearStatusMessages();
  setNativeWindowCloserForTest(null);
  setTree({ type: "group", id: "main-group", tabs: [], activeTabId: null });
});

afterEach(() => {
  for (const fp of [...getFloatingPanels()]) removeFloatingPanel(fp.id);
  for (const tw of [...getTauriWindows()]) removeTauriWindow(tw.label);
  setNativeWindowCloserForTest(null);
});

// ════════════════════════════════════════════════════════════════════════
//  票 98 — 浮窗：fg-root → host-tab(layout inner-split) + plain
// ════════════════════════════════════════════════════════════════════════

describe("票 98 — P2 浮窗：removeTab('inner-a','ia') 不误隐藏；再 removeTab('inner-a','ib') → inner-a hidden", () => {
  it("摘第一个 → inner-a tabs [ib]、visibility undefined；再摘空 → inner-a tabs []、visibility hidden、浮窗仍 1、fg-root 无 visibility", () => {
    addFloatHostFlow();
    expect(getFloatingPanels()).toHaveLength(1);

    removeTab("inner-a", "ia");

    // 摘一个（未空）→ 不隐藏
    expect(fpInner("inner-a").map((t) => t.id)).toEqual(["ib"]);
    expect(findGroupAnyRoot("inner-a")!.visibility).toBeUndefined();
    expect(getFloatingPanels()).toHaveLength(1);

    removeTab("inner-a", "ib");

    // 摘空 → hideGroup（旧代码 rootKindOfId === "floating" → 不 hideGroup，visibility 仍 undefined）
    const innerA = findGroup(fpGroup() as unknown as LayoutNode, "inner-a")!;
    expect(innerA.tabs).toEqual([]);
    expect(innerA.visibility).toBe("hidden");
    // 浮窗本身仍 1、根组无 visibility（票 28：WindowTabGroup 无 visibility 字段）
    expect(getFloatingPanels()).toHaveLength(1);
    expect((fpGroup() as unknown as { visibility?: unknown }).visibility).toBeUndefined();
    // 对照：其它组不受影响
    expect(findGroup(fpGroup() as unknown as LayoutNode, "inner-b")!.visibility).toBeUndefined();
    expect(innerA);
  });

  it("对照 C3：removeTab('inner-a','ib') 后 inner-b 的 visibility 仍 undefined（不影响其它组）", () => {
    addFloatHostFlow();

    removeTab("inner-a", "ib");

    expect(fpInner("inner-a").map((t) => t.id)).toEqual(["ia"]);
    expect(findGroup(fpGroup() as unknown as LayoutNode, "inner-a")!.visibility).toBeUndefined();
    expect(findGroup(fpGroup() as unknown as LayoutNode, "inner-b")!.visibility).toBeUndefined();
    expect(findGroup(fpGroup() as unknown as LayoutNode, "inner-b")!.tabs.map((t) => t.id)).toEqual(["ic"]);
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 98 — 原生窗口：restoreLayout(tauriWindows: tw-root → host-tab layout inner-split) + plain
// ════════════════════════════════════════════════════════════════════════

describe("票 98 — P3 原生窗口：restoreLayout tauriWindows 同形 → inner-a 摘空后 hidden", () => {
  it("removeTab('inner-a','ia') 不误隐藏；再 removeTab('inner-a','ib') → inner-a tabs []、visibility hidden", () => {
    const tw: TauriWindow = {
      type: "tauri", id: "tw1", label: "tw-b53", x: 100, y: 100, width: 500, height: 400,
      group: rootGroupOf("tw-root") as unknown as TauriWindow["group"],
    } as unknown as TauriWindow;
    restoreLayout({
      version: 2,
      tree: { type: "group", id: "main-group", tabs: [], activeTabId: null },
      floatingPanels: [],
      tauriWindows: [tw],
    });
    const twGroup = () => getTauriWindows()[0].group as unknown as TabGroup;

    removeTab("inner-a", "ia");
    expect(findGroup(twGroup() as unknown as LayoutNode, "inner-a")!.tabs.map((t) => t.id)).toEqual(["ib"]);
    expect(findGroup(twGroup() as unknown as LayoutNode, "inner-a")!.visibility).toBeUndefined();

    removeTab("inner-a", "ib");

    const innerA = findGroup(twGroup() as unknown as LayoutNode, "inner-a")!;
    expect(innerA.tabs).toEqual([]);
    expect(innerA.visibility).toBe("hidden");
    expect(getTauriWindows()).toHaveLength(1);
    expect((twGroup() as unknown as { visibility?: unknown }).visibility).toBeUndefined();
    expect(findGroup(twGroup() as unknown as LayoutNode, "inner-b")!.visibility).toBeUndefined();
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 98 — 对照主树（不回归）：win-group → host-tab(layout inner-split) + plain
// ════════════════════════════════════════════════════════════════════════

describe("票 98 — P1 对照主树（不回归）：同款 → inner-a 摘空后 hidden", () => {
  it("removeTab('inner-a','ia') 不误隐藏；再 removeTab('inner-a','ib') → inner-a tabs []、visibility hidden", () => {
    setTree(hostTree());

    removeTab("inner-a", "ia");
    expect(findGroup(getTree(), "inner-a")!.tabs.map((t) => t.id)).toEqual(["ib"]);
    expect(findGroup(getTree(), "inner-a")!.visibility).toBeUndefined();

    removeTab("inner-a", "ib");

    const innerA = findGroup(getTree(), "inner-a")!;
    expect(innerA.tabs).toEqual([]);
    expect(innerA.visibility).toBe("hidden");
    // 对照：其它组不受影响
    expect(findGroup(getTree(), "inner-b")!.visibility).toBeUndefined();
    expect(findGroup(getTree(), "win-group")!.visibility).toBeUndefined();
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 98 — 对照：浮窗根组被摘空不 hideGroup（票 28 约束）
// ════════════════════════════════════════════════════════════════════════

describe("票 98 — 对照：浮窗根组 fg-root 被摘空 → 根组不加 visibility（票 28）", () => {
  it("removeTab('fg-root','host-tab') + removeTab('fg-root','plain') → fg-root.tabs []、visibility undefined、浮窗仍 1", () => {
    addFloatHostFlow();

    removeTab("fg-root", "host-tab");
    expect(fpGroup().tabs.map((t) => t.id)).toEqual(["plain"]);
    expect((fpGroup() as unknown as { visibility?: unknown }).visibility).toBeUndefined();

    removeTab("fg-root", "plain");

    // 根组摘空：仍不 hideGroup（isWindowRoot → 跳过；旧代码 tree 判据同样跳过）
    expect(fpGroup().tabs).toEqual([]);
    expect((fpGroup() as unknown as { visibility?: unknown }).visibility).toBeUndefined();
    expect(getFloatingPanels()).toHaveLength(1);
  });

  it("对照：原生窗口根组 tw-root 被摘空 → 也不加 visibility（票 28）", () => {
    const tw: TauriWindow = {
      type: "tauri", id: "tw1", label: "tw-b53-root", x: 100, y: 100, width: 500, height: 400,
      group: rootGroupOf("tw-root") as unknown as TauriWindow["group"],
    } as unknown as TauriWindow;
    restoreLayout({
      version: 2,
      tree: { type: "group", id: "main-group", tabs: [], activeTabId: null },
      floatingPanels: [],
      tauriWindows: [tw],
    });
    const twGroup = () => getTauriWindows()[0].group as unknown as TabGroup;

    removeTab("tw-root", "host-tab");
    removeTab("tw-root", "plain");

    expect(twGroup().tabs).toEqual([]);
    expect((twGroup() as unknown as { visibility?: unknown }).visibility).toBeUndefined();
    expect(getTauriWindows()).toHaveLength(1);
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 98 — 辅助：摘空后查找无残留
// ════════════════════════════════════════════════════════════════════════

describe("票 98 — P4 摘空后 findAllPanelLocations / isPanelOpenInTree 无残留", () => {
  it("浮窗里 inner-a 摘空 → sk-a/sk-b 无 location；sk-c 仍在 inner-b", () => {
    addFloatHostFlow();

    removeTab("inner-a", "ia");
    removeTab("inner-a", "ib");

    expect(findAllPanelLocations("sk-a")).toEqual([]);
    expect(findAllPanelLocations("sk-b")).toEqual([]);
    expect(isPanelOpenInTree("sk-a")).toBe(false);
    expect(findAllPanelLocations("sk-c").length).toBe(1);
  });
});
