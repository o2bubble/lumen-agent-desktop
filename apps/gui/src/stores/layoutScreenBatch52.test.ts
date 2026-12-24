// ── Batch 52（2026-12-24）— 票 97：原生窗口里「内部布局组内标签带 floats」直命中时
//    activateLocation 写内层 id 进窗口根组 activeTabId → 窗口空白 ──
//
// 形状（nest shape）：
//   tw-root.activeTabId="tw-plain" + tw-host-tab.layout = tw-mid-g[
//     tw-ih(floats: tw-fg-1 → fg-1-group[tw-ft-other(sk-c), tw-ft-target(sk-b) active]),
//     tw-plain-m
//   ]
//
// 根因：`activateLocation`（layoutStore.ts）的 tauri 分支还留着票 36 的提前分支
//   `if (loc.tabFloatId && loc.outerTabId) { tw.group.activeTabId = loc.outerTabId; ... }`
//   嵌套内部布局下 loc.outerTabId 是内层 id（`tw-ih`），不在窗口根组 `tw-root.tabs` →
//   根组 activeTabId 无效 → 窗口空白；tw-mid-g 也没被激活。
//   修复：删提前分支，并入 `if (loc.outerTabId)` 分支，与 floating 分支同构：
//   `revealOuterChain/ensureGroupVisible/setActiveTab(outerGroupId, outerTabId)` 之后按
//   `tabFloatId ? revealTabFloat(...) : innerGroupId ? ensureGroupVisible/setActiveTab/setActiveChild`。
//
// 票 97「验收」清单：
//   - T1 字段：findPanelLocation("sk-b") → where:"tauri", outerTabId:"tw-ih", outerGroupId:"tw-mid-g",
//     innerGroupId:"tw-fg-1-group", tabFloatId:"tw-fg-1"；
//   - T2 activatePanel("sk-b") → tw.group.activeTabId === "tw-host-tab"（在 tw.group.tabs 里）、
//     tw-mid-g.activeTabId === "tw-ih"、tw-fg-1-group.activeTabId === "tw-ft-target"；
//   - T3 activateTabByPanelId("sk-b") 同款；
//   - C2 对照（票 36 直挂 float）：tw-root → tw-host-tab(floats: tw-fg-1) + tw-plain →
//     activatePanel("sk-b") → tw.group.activeTabId === "tw-host-tab"、fg-1-group.activeTabId === "tw-ft-target"；
//   - C3 对照 floating 同形（addFloatingPanel）：fp.group.activeTabId valid；
//   - T4 对照 minimized：tw-fg-1.minimized = true → activatePanel("sk-b") → minimized 被清（revealTabFloat 仍被调用）。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  resetLayout, setTree, findGroupAnyRoot, findPanelLocation, activatePanel, activateTabByPanelId,
  restoreLayout, getTauriWindows, removeTauriWindow, setNativeWindowCloserForTest,
  addFloatingPanel, getFloatingPanels, removeFloatingPanel,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";
import { clearStatusMessages } from "./statusMsgStore";
import type { LayoutNode, TabGroup, TabInstance, TabFloatingWindow } from "../types/layout";

// 测试环境没有 __TAURI_INTERNALS__：invoke 会 reject 并打噪声 → mock 成永不 settle 的 Promise。
vi.mock("@tauri-apps/api/core", () => ({
  invoke: () => new Promise(() => {}),
}));

function ensurePanels() {
  for (const id of ["host", "sk-a", "sk-b", "sk-c", "sk-d", "other"]) {
    if (!getPanel(id)) {
      registerPanel({
        id, title: `${id}_T`, icon: "default", defaultView: "main",
        views: [{ id: "main", title: `${id}_T`, render: () => null }],
      });
    }
  }
}

const tab = (id: string, panelId: string, title = panelId): TabInstance => ({ id, panelId, title });

/** 内部浮窗：fg → fg-group[ft-other(sk-c), ft-target(sk-b) active] */
function mkFloat(prefix: string, minimized = false): TabFloatingWindow {
  const fg: TabFloatingWindow = {
    type: "floating", id: `${prefix}fg-1`, x: 10, y: 10, width: 300, height: 200, zIndex: 10,
    group: {
      type: "group", id: `${prefix}fg-1-group`, activeTabId: `${prefix}ft-target`,
      tabs: [tab(`${prefix}ft-other`, "sk-c"), tab(`${prefix}ft-target`, "sk-b")],
    },
  };
  if (minimized) fg.minimized = true;
  return fg;
}

/**
 * nest shape（票 97 主形状）：
 *   tw-root.activeTabId="tw-plain" + tw-host-tab(layout: tw-mid-g[
 *     tw-ih(floats: tw-fg-1 → tw-fg-1-group[tw-ft-other(sk-c), tw-ft-target(sk-b)]), tw-plain-m ]) + tw-plain
 */
function nestedLayoutFloatRoot(prefix = "tw-"): TabGroup {
  const midG: TabGroup = {
    type: "group", id: `${prefix}mid-g`, activeTabId: `${prefix}plain-m`,
    tabs: [
      { id: `${prefix}ih`, panelId: "sk-d", title: "IH", floats: [mkFloat(prefix)] } as unknown as TabInstance,
      tab(`${prefix}plain-m`, "other"),
    ],
  };
  return {
    type: "group", id: `${prefix}root`, activeTabId: `${prefix}plain`,
    tabs: [
      {
        id: `${prefix}host-tab`, panelId: "host", title: "Host",
        layout: midG as unknown as LayoutNode,
      } as unknown as TabInstance,
      tab(`${prefix}plain`, "other"),
    ],
  } as TabGroup;
}

/** 票 36 直挂 float 形状：tw-root → tw-host-tab(floats: tw-fg-1) + tw-plain */
function flatFloatRoot(prefix = "tw-"): TabGroup {
  return {
    type: "group", id: `${prefix}root`, activeTabId: `${prefix}plain`,
    tabs: [
      {
        id: `${prefix}host-tab`, panelId: "host", title: "Host",
        floats: [mkFloat(prefix)],
      } as unknown as TabInstance,
      tab(`${prefix}plain`, "other"),
    ],
  } as TabGroup;
}

const emptyTree = (): LayoutNode =>
  ({ type: "group", id: "main-group", tabs: [], activeTabId: null }) as unknown as LayoutNode;

function restoreTauriWindow(group: TabGroup, label = "tw-b52") {
  setNativeWindowCloserForTest(null);
  restoreLayout({
    version: 2,
    tree: emptyTree(),
    floatingPanels: [],
    tauriWindows: [{ type: "tauri", id: "tw1", label, x: 100, y: 100, width: 500, height: 400, group }],
  });
  return getTauriWindows().find((w) => w.label === label)!;
}

const rootGroup = () => getTauriWindows()[0].group as TabGroup;
const rootTabIds = () => rootGroup().tabs.map((t) => t.id);

beforeEach(() => {
  resetLayout();
  ensurePanels();
  clearStatusMessages();
  setTree(emptyTree());
});

afterEach(() => {
  for (const fp of [...getFloatingPanels()]) removeFloatingPanel(fp.id);
  for (const tw of [...getTauriWindows()]) removeTauriWindow(tw.label);
});

// ════════════════════════════════════════════════════════════════════════
//  票 97 — T1 / T2 / T3：nest shape（内部布局组内标签带 floats）
// ════════════════════════════════════════════════════════════════════════

describe("票 97 — T1 nest shape：findPanelLocation('sk-b') 带 outerTabId/outerGroupId/tabFloatId/innerGroupId", () => {
  it("where:'tauri'、outerTabId:'tw-ih'、outerGroupId:'tw-mid-g'、tabFloatId:'tw-fg-1'、innerGroupId:'tw-fg-1-group'", () => {
    restoreTauriWindow(nestedLayoutFloatRoot());

    const loc = findPanelLocation("sk-b");

    expect(loc).not.toBeNull();
    expect(loc!.where).toBe("tauri");
    const t = loc as unknown as Record<string, unknown>;
    expect(t.outerTabId).toBe("tw-ih");
    expect(t.outerGroupId).toBe("tw-mid-g");
    expect(t.tabFloatId).toBe("tw-fg-1");
    expect(t.innerGroupId).toBe("tw-fg-1-group");
    expect(t.floatHostTabId).toBeUndefined();
  });
});

describe("票 97 — T2 nest shape：activatePanel('sk-b') → 根组 activeTabId 是合法根标签 tw-host-tab，逐层激活", () => {
  it("修复前提前分支写 tw.group.activeTabId='tw-ih'（不在 tw-root.tabs → 窗口空白）；修复后 tw-host-tab / tw-mid-g→tw-ih / tw-fg-1-group→tw-ft-target", () => {
    restoreTauriWindow(nestedLayoutFloatRoot());
    expect(rootGroup().activeTabId).toBe("tw-plain");

    expect(activatePanel("sk-b")).toBe(true);

    // 根组切到了合法标签（在 tw.group.tabs 里）—— 修复前这里是 "tw-ih"，不在 tabs 里 → 空白
    expect(rootGroup().activeTabId).toBe("tw-host-tab");
    expect(rootTabIds()).toContain(rootGroup().activeTabId as string);
    // 外层 layout 组 mid-g 切到内层宿主 tw-ih
    expect(findGroupAnyRoot("tw-mid-g")?.activeTabId).toBe("tw-ih");
    // 内部浮窗 group 切到目标标签
    expect(findGroupAnyRoot("tw-fg-1-group")?.activeTabId).toBe("tw-ft-target");
  });
});

describe("票 97 — T3 nest shape：activateTabByPanelId('sk-b') 同款（根组 activeTabId valid）", () => {
  it("activateTabByPanelId('sk-b') === true → root activeTabId='tw-host-tab'（valid）、tw-mid-g='tw-ih'、tw-fg-1-group='tw-ft-target'", () => {
    restoreTauriWindow(nestedLayoutFloatRoot());
    expect(rootGroup().activeTabId).toBe("tw-plain");

    expect(activateTabByPanelId("sk-b")).toBe(true);

    expect(rootTabIds()).toContain(rootGroup().activeTabId as string);
    expect(rootGroup().activeTabId).toBe("tw-host-tab");
    expect(findGroupAnyRoot("tw-mid-g")?.activeTabId).toBe("tw-ih");
    expect(findGroupAnyRoot("tw-fg-1-group")?.activeTabId).toBe("tw-ft-target");
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 97 — 对照（不回归）
// ════════════════════════════════════════════════════════════════════════

describe("票 97 — C2 对照：票 36 直挂 float（tw-root → tw-host-tab.floats[tw-fg-1] + tw-plain）activatePanel 不回归", () => {
  it("activatePanel('sk-b') → tw.group.activeTabId === 'tw-host-tab'、tw-fg-1-group.activeTabId === 'tw-ft-target'", () => {
    restoreTauriWindow(flatFloatRoot());
    // 票 36 形状：outerTabId 就是根组里的 tw-host-tab（无 outerGroupId/innerGroupId？—— 实为同一组）
    const loc = findPanelLocation("sk-b");
    expect(loc).not.toBeNull();
    expect(loc!.where).toBe("tauri");
    expect((loc as unknown as Record<string, unknown>).outerTabId).toBe("tw-host-tab");

    expect(activatePanel("sk-b")).toBe(true);

    expect(rootGroup().activeTabId).toBe("tw-host-tab");
    expect(rootTabIds()).toContain(rootGroup().activeTabId as string);
    expect(findGroupAnyRoot("tw-fg-1-group")?.activeTabId).toBe("tw-ft-target");
  });
});

describe("票 97 — C3 对照：floating 同形（addFloatingPanel，前缀 f-），activatePanel('sk-b') → fp.group.activeTabId valid", () => {
  it("fp.group.activeTabId === 'f-host-tab'（在 fp.group.tabs 里）、f-mid-g→f-ih、f-fg-1-group→f-ft-target", () => {
    const fpId = addFloatingPanel(nestedLayoutFloatRoot("f-") as unknown as TabGroup, 10, 10, 400, 300);
    const fp = () => getFloatingPanels().find((f) => f.id === fpId)!;

    expect(activatePanel("sk-b")).toBe(true);

    const fpGroup = fp().group as TabGroup;
    expect(fpGroup.tabs.map((t) => t.id)).toContain(fpGroup.activeTabId as string);
    expect(fpGroup.activeTabId).toBe("f-host-tab");
    expect(findGroupAnyRoot("f-mid-g")?.activeTabId).toBe("f-ih");
    expect(findGroupAnyRoot("f-fg-1-group")?.activeTabId).toBe("f-ft-target");
  });
});

describe("票 97 — T4 对照：tw-fg-1.minimized = true → activatePanel('sk-b') 后 minimized 被清（revealTabFloat 仍被调用）", () => {
  it("nest shape 下最小化的内部浮窗被取消最小化，且逐层激活照旧", () => {
    const root = nestedLayoutFloatRoot();
    // 把 tw-ih.floats[0].minimized 置 true
    const midG = (root.tabs[0] as unknown as { layout: TabGroup }).layout;
    const ih = midG.tabs.find((t) => t.id === "tw-ih")!;
    ih.floats![0].minimized = true;
    restoreTauriWindow(root);

    // 前置：确认 minimized 真的在 state 里
    const seg0 = findGroupAnyRoot("tw-mid-g")!.tabs.find((t) => t.id === "tw-ih")!;
    expect(seg0.floats![0].minimized).toBe(true);

    expect(activatePanel("sk-b")).toBe(true);

    const ihAfter = findGroupAnyRoot("tw-mid-g")!.tabs.find((t) => t.id === "tw-ih")!;
    // revealTabFloat 的「取消最小化」= 字段删除（不是置 false）
    expect(ihAfter.floats![0].minimized).toBeUndefined();
    expect(rootGroup().activeTabId).toBe("tw-host-tab");
    expect(findGroupAnyRoot("tw-mid-g")?.activeTabId).toBe("tw-ih");
    expect(findGroupAnyRoot("tw-fg-1-group")?.activeTabId).toBe("tw-ft-target");
  });
});
