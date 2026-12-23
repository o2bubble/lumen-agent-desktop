// ── Batch 43（2026-12-23）— 票 88：窗口根组里嵌套浮窗的激活写坏窗口 activeTabId ──
//
// 形状（浮窗根组 / 原生窗口根组 `win-group`，含 `host-tab`（带 floats `fg-1`）与 `plain`）：
//   win-group.tabs = [plain, host-tab]  （plain 第一、activeTabId = "plain"）
//   host-tab.floats[fg-1] → fg-1-group(active=ft-other):
//     ft-host.floats[nfg-1 → nfg-1-group(active=nt-other):
//       ntHost(layout: leafG[leaf-a(leaf-p), leaf-b(leaf-p2)]),
//       nt-other]
//     ft-other
//
// Batch 41 让 `findAllTabHitsInGroup` 保留**内层**宿主 `floatHostTabId = "ft-host"`（供 label 用），
// `activateLocation` 的浮窗 / 原生窗口分支却把它直接写进窗口根组的 `activeTabId` —— 嵌套时
// `ft-host` 在 `fg-1-group` 里、不在 `win-group.tabs` 里 → 根组 activeTabId 指向不存在的 tab → 窗口空白。
// 修复：`findRootTabFloatHostId(rootGroupId, floatId)` 沿浮窗宿主链找「宿主组 === 根组」那一层的 tabId
// （这里 = `host-tab`）。
//
// 验收见 .scratch/layout-system-fixes/issues/88-window-root-active-tab-bad-float-host.md 与 spec.md Batch 43 节。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  resetLayout, getTree, setTree, findGroup, findPanelLocation,
  activatePanel, activateTabByPanelId, activatePanelLocation, hideGroup,
  restoreLayout, addFloatingPanel, getFloatingPanels, getTauriWindows,
  removeFloatingPanel, removeTauriWindow, setNativeWindowCloserForTest,
  cancelAutoCollapse,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";
import { clearStatusMessages } from "./statusMsgStore";
import type { IconSpec, LayoutNode, TabGroup, TabInstance, TabFloatingWindow } from "../types/layout";

// 测试环境没有 __TAURI_INTERNALS__：invoke 会 reject 并打噪声 → mock 成永不 settle 的 Promise。
vi.mock("@tauri-apps/api/core", () => ({
  invoke: () => new Promise(() => {}),
}));

function ensurePanels() {
  const defs: Array<[string, string, IconSpec]> = [
    ["host", "Host", "default"],
    ["ft-host-p", "FT Host", "default"],
    ["ft-other-p", "FT Other", "default"],
    ["ntHost-p", "NT Host", "default"],
    ["nt-other-p", "NT Other", "default"],
    ["leaf-p", "leaf-p_T", "svg:icon-p"],
    ["leaf-p2", "leaf-p2_T", "svg:icon-p2"],
    ["sk-a", "SK-A", "svg:icon-a"],
    ["other", "Other", "default"],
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
 * 票 88 形状（前缀 `""` = 浮窗根、`"tw-"` = 原生窗口根）：
 *   `${p}win-group`.tabs = [plain, `${p}host-tab`]（plain 第一、activeTabId = plain）
 *   host-tab.floats[fg-1] → fg-1-group(active=ft-other):
 *     ft-host.floats[nfg-1 → nfg-1-group(active=nt-other):
 *       ntHost(titleSource:"active", layout: leafG[leaf-a(leaf-p), leaf-b(leaf-p2)]),
 *       nt-other],
 *     ft-other
 */
function nestedWindowGroup(p = ""): TabGroup {
  return {
    type: "group", id: `${p}win-group`, activeTabId: `${p}plain`,
    tabs: [
      tab(`${p}plain`, "other", "Plain"),
      {
        id: `${p}host-tab`, panelId: "host", title: "Host",
        floats: [{
          type: "floating", id: `${p}fg-1`, x: 30, y: 40, width: 300, height: 200, zIndex: 10,
          group: {
            type: "group", id: `${p}fg-1-group`, activeTabId: `${p}ft-other`,
            tabs: [
              {
                id: `${p}ft-host`, panelId: "ft-host-p", title: "FT Host",
                floats: [{
                  type: "floating", id: `${p}nfg-1`, x: 12, y: 14, width: 220, height: 160, zIndex: 10,
                  group: {
                    type: "group", id: `${p}nfg-1-group`, activeTabId: `${p}nt-other`,
                    tabs: [
                      {
                        id: `${p}ntHost`, panelId: "ntHost-p", title: "NT Host", titleSource: "active",
                        layout: {
                          type: "group", id: `${p}leafG`, activeTabId: `${p}leaf-a`,
                          tabs: [tab(`${p}leaf-a`, "leaf-p", "Leaf P"), tab(`${p}leaf-b`, "leaf-p2", "Leaf P2")],
                        } as TabGroup,
                      },
                      tab(`${p}nt-other`, "nt-other-p"),
                    ],
                  },
                } as TabFloatingWindow],
              } as unknown as TabInstance,
              tab(`${p}ft-other`, "ft-other-p"),
            ],
          },
        } as TabFloatingWindow],
      } as unknown as TabInstance,
    ],
  };
}

/** 对照（票 50 单层形状）：根组 `[host-tab, plain-tab]`，host-tab.floats[fg-1] → fg-1-group → ft-host(layout inner-a → sk-a)。 */
function singleLayerWindowGroup(): TabGroup {
  return {
    type: "group", id: "float-group", activeTabId: "plain-tab",
    tabs: [
      {
        id: "host-tab", panelId: "host", title: "Host",
        floats: [{
          type: "floating", id: "fg-1", x: 30, y: 40, width: 300, height: 200, zIndex: 10,
          group: {
            type: "group", id: "fg-1-group", activeTabId: "ft-host",
            tabs: [{
              id: "ft-host", panelId: "ft-host-p", title: "FT Host",
              layout: { type: "group", id: "inner-a", activeTabId: "ia", tabs: [tab("ia", "sk-a", "IA")] },
            } as unknown as TabInstance],
          },
        } as TabFloatingWindow],
      } as unknown as TabInstance,
      tab("plain-tab", "other", "Plain"),
    ],
  };
}

/** 对照（主树同形）：tree 根 `outer-g` = [plain, host-tab]，嵌套与 `nestedWindowGroup` 同形（无前缀）。 */
function nestedTreeShape(): LayoutNode {
  return { type: "split", id: "root", direction: "horizontal", sizes: [100], children: [nestedWindowGroup("")] } as LayoutNode;
}

const grouped = (id: string): TabGroup => findGroup(getTree(), id)!;
const floatingGroup = (fpId: string, groupId: string): TabGroup => {
  const fp = getFloatingPanels().find((f) => f.id === fpId)!;
  return findGroup(fp.group as unknown as LayoutNode, groupId)!;
};
const tauriGroup = (label: string, groupId: string): TabGroup => {
  const tw = getTauriWindows().find((w) => w.label === label)!;
  return findGroup(tw.group as unknown as LayoutNode, groupId)!;
};

const createdFloatingIds: string[] = [];
const createdLabels: string[] = [];

function addNestedFloating(): string {
  const id = addFloatingPanel(nestedWindowGroup(""), 40, 40, 500, 400);
  createdFloatingIds.push(id);
  return id;
}

function restoreNestedTauriWindow(): string {
  const label = `b43-tw-${crypto.randomUUID().slice(0, 8)}`;
  createdLabels.push(label);
  restoreLayout({
    version: 2,
    tree: { type: "group", id: "main-group", tabs: [], activeTabId: null },
    floatingPanels: [],
    tauriWindows: [{
      type: "tauri", id: "tw1", label, x: 0, y: 0, width: 400, height: 300,
      group: nestedWindowGroup("tw-"),
    }],
  });
  return label;
}

beforeEach(() => {
  resetLayout();
  ensurePanels();
  clearStatusMessages();
  createdFloatingIds.length = 0;
  createdLabels.length = 0;
  setNativeWindowCloserForTest(async () => {});
  setTree({ type: "group", id: "main-group", tabs: [], activeTabId: null });
});

afterEach(() => {
  while (createdFloatingIds.length) removeFloatingPanel(createdFloatingIds.pop()!);
  while (createdLabels.length) removeTauriWindow(createdLabels.pop()!);
  cancelAutoCollapse("nfg-1-group");
  cancelAutoCollapse("tw-nfg-1-group");
});

// ════════════════════════════════════════════════════════════════════════
//  票 88 — 浮窗根组里嵌套浮窗：激活写根组 activeTabId 用外层宿主 tab
// ════════════════════════════════════════════════════════════════════════

describe("票 88 — 浮窗根组嵌套浮窗（win-group = [plain, host-tab]）", () => {
  it("前置：findPanelLocation('leaf-p2') 的 floatHostTabId 仍是内层宿主 ft-host（Batch 41 语义不变）", () => {
    const fpId = addNestedFloating();
    const loc = findPanelLocation("leaf-p2")!;
    expect(loc).not.toBeNull();
    expect(loc.where).toBe("floating");
    if (loc.where !== "floating") throw new Error("expected floating");
    expect(loc.floatingId).toBe(fpId);
    expect(loc.tabFloatId).toBe("nfg-1");
    expect(loc.outerTabId).toBe("ntHost");
    expect(loc.outerGroupId).toBe("nfg-1-group");
    expect(loc.floatHostTabId).toBe("ft-host");
    expect(loc.floatHostGroupId).toBe("fg-1-group");
    expect(loc.innerGroupId).toBe("leafG");
  });

  it("activatePanel('leaf-p2') → 根组 activeTabId === 'host-tab'（在 win.tabs 里）、nfg-1-group=ntHost、leafG=leaf-b、fg-1-group 不动（仍 ft-other）", () => {
    const fpId = addNestedFloating();
    expect(floatingGroup(fpId, "win-group").activeTabId).toBe("plain");

    expect(activatePanel("leaf-p2")).toBe(true);

    const win = floatingGroup(fpId, "win-group");
    expect(win.activeTabId).toBe("host-tab");
    expect(win.tabs.some((t) => t.id === win.activeTabId)).toBe(true);
    // 注：`outerTabId`/`outerGroupId` = `ntHost`/`nfg-1-group`（该浮窗的直接宿主层）→ 激活的是
    // `nfg-1-group`，`fg-1-group` 保持原值（与主树 `revealTreeLocation` 同形：见对照用例）。
    expect(floatingGroup(fpId, "fg-1-group").activeTabId).toBe("ft-other");
    expect(floatingGroup(fpId, "nfg-1-group").activeTabId).toBe("ntHost");
    expect(floatingGroup(fpId, "leafG").activeTabId).toBe("leaf-b");
  });

  it("activatePanel('leaf-p2')：双 minimized（fg-1 / nfg-1）→ 两者都清、根组 activeTabId === 'host-tab'", () => {
    const fpId = addNestedFloating();
    // 直接在浮窗根组里给两个内部浮窗置 minimized
    const winTabs = floatingGroup(fpId, "win-group").tabs;
    const hostTab = winTabs.find((t) => t.id === "host-tab")!;
    hostTab.floats![0].minimized = true;
    const ftHost = floatingGroup(fpId, "fg-1-group").tabs.find((t) => t.id === "ft-host")!;
    ftHost.floats![0].minimized = true;

    expect(activatePanel("leaf-p2")).toBe(true);

    const afterHost = floatingGroup(fpId, "win-group").tabs.find((t) => t.id === "host-tab")!;
    expect(afterHost.floats![0].minimized).toBeUndefined();
    const afterFtHost = floatingGroup(fpId, "fg-1-group").tabs.find((t) => t.id === "ft-host")!;
    expect(afterFtHost.floats![0].minimized).toBeUndefined();
    expect(floatingGroup(fpId, "win-group").activeTabId).toBe("host-tab");
    expect(floatingGroup(fpId, "leafG").activeTabId).toBe("leaf-b");
  });

  it("activateTabByPanelId('leaf-p2') → 根组 activeTabId === 'host-tab'（有效）", () => {
    const fpId = addNestedFloating();

    expect(activateTabByPanelId("leaf-p2")).toBe(true);

    const win = floatingGroup(fpId, "win-group");
    expect(win.activeTabId).toBe("host-tab");
    expect(win.tabs.some((t) => t.id === win.activeTabId)).toBe(true);
  });

  it("activatePanelLocation(findPanelLocation('leaf-p2')) → 同（根组 host-tab、内层链全对）", () => {
    const fpId = addNestedFloating();
    const loc = findPanelLocation("leaf-p2")!;
    expect(loc).not.toBeNull();

    activatePanelLocation(loc);

    expect(floatingGroup(fpId, "win-group").activeTabId).toBe("host-tab");
    expect(floatingGroup(fpId, "nfg-1-group").activeTabId).toBe("ntHost");
    expect(floatingGroup(fpId, "leafG").activeTabId).toBe("leaf-b");
  });

  it("outerTabId 分支重新钉回：外层组 !== 浮窗宿主组时第二次写回仍是 'host-tab'（不回落 'ft-host'）", () => {
    const fpId = addNestedFloating();
    // 走 `floatHostGroupId !== outerGroupId` 的钉回分支：清掉 outerTabId 让 setActiveTab 不覆盖浮窗根的写法
    // 不够针对性 → 直接用 location 原样（outerGroupId=nfg-1-group !== floatHostGroupId=fg-1-group）观察
    expect(activatePanel("leaf-p2")).toBe(true);
    const win = floatingGroup(fpId, "win-group");
    expect(win.activeTabId).toBe("host-tab");
    expect(win.activeTabId).not.toBe("ft-host");
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 88 — 原生窗口同形（前缀 tw-，restoreLayout）
// ════════════════════════════════════════════════════════════════════════

describe("票 88 — 原生窗口根组嵌套浮窗（tw- 前缀）", () => {
  it("activatePanel('leaf-p2') → tw.group.activeTabId === 'tw-host-tab' 且在 tw.group.tabs 里、内层链全对", () => {
    const label = restoreNestedTauriWindow();
    expect(tauriGroup(label, "tw-win-group").activeTabId).toBe("tw-plain");

    expect(activatePanel("leaf-p2")).toBe(true);

    const twWin = tauriGroup(label, "tw-win-group");
    expect(twWin.activeTabId).toBe("tw-host-tab");
    expect(twWin.tabs.some((t) => t.id === twWin.activeTabId)).toBe(true);
    expect(tauriGroup(label, "tw-nfg-1-group").activeTabId).toBe("tw-ntHost");
    expect(tauriGroup(label, "tw-leafG").activeTabId).toBe("tw-leaf-b");
  });

  it("activateTabByPanelId('leaf-p2') → tw.group.activeTabId === 'tw-host-tab'", () => {
    const label = restoreNestedTauriWindow();

    expect(activateTabByPanelId("leaf-p2")).toBe(true);

    const twWin = tauriGroup(label, "tw-win-group");
    expect(twWin.activeTabId).toBe("tw-host-tab");
    expect(twWin.tabs.some((t) => t.id === twWin.activeTabId)).toBe(true);
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 88 — 对照：票 50 单层形状 / 主树同形（不回归）
// ════════════════════════════════════════════════════════════════════════

describe("票 88 — 对照不回归", () => {
  it("票 50 单层形状（根组 [host-tab, plain-tab]）→ activatePanel('sk-a') 后 fp.group.activeTabId === 'host-tab'", () => {
    const fpId = addFloatingPanel(singleLayerWindowGroup(), 40, 40, 500, 400);
    createdFloatingIds.push(fpId);
    expect(floatingGroup(fpId, "float-group").activeTabId).toBe("plain-tab");

    expect(activatePanel("sk-a")).toBe(true);

    expect(floatingGroup(fpId, "float-group").activeTabId).toBe("host-tab");
    expect(floatingGroup(fpId, "fg-1-group").activeTabId).toBe("ft-host");
    expect(floatingGroup(fpId, "inner-a").activeTabId).toBe("ia");
  });

  it("主树同形（tree 根 outer-g = [plain, host-tab]）→ activatePanel('leaf-p2') 后 outer-g.activeTabId === 'host-tab'", () => {
    // 主树里同一形状（前缀 `t-`）—— 走 revealTreeLocation（组级 API，票 88 未改它）
    setTree({
      type: "split", id: "root", direction: "horizontal", sizes: [100],
      children: [nestedWindowGroup("t-")],
    } as LayoutNode);
    // 根组 id 用 `t-win-group` 也行；用原名 `outer-g` 更贴近票面
    expect(grouped("t-win-group").activeTabId).toBe("t-plain");

    expect(activatePanel("leaf-p2")).toBe(true);

    expect(grouped("t-win-group").activeTabId).toBe("t-host-tab");
    expect(grouped("t-win-group").tabs.some((t) => t.id === grouped("t-win-group").activeTabId)).toBe(true);
    expect(grouped("t-nfg-1-group").activeTabId).toBe("t-ntHost");
    expect(grouped("t-leafG").activeTabId).toBe("t-leaf-b");
  });

  it("浮窗根组隐藏后 activate 仍写根组 host-tab（hideGroup 无关组不影响）：", () => {
    const fpId = addNestedFloating();
    setTree({ type: "split", id: "root", direction: "horizontal", sizes: [100], children: [
      { type: "group", id: "unrelated-g", tabs: [tab("ug-tab", "other", "Other")], activeTabId: "ug-tab" },
    ] } as LayoutNode);
    hideGroup("unrelated-g");

    expect(activatePanel("leaf-p2")).toBe(true);

    expect(floatingGroup(fpId, "win-group").activeTabId).toBe("host-tab");
  });
});