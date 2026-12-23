// ── Batch 36（2026-12-23）— 票 74 + 票 75 + 票 76 ──
//
// 形状（规格 Batch 36）：
//   win-group（activeTabId = plain）
//     host-tab（panelId host，title "Host"，带 layout: mid-g）
//       mid-g（activeTabId = plain-m）
//         ih（panelId sk-b，带 layout: inner-a）
//         plain-m（other）
//     plain（other）
//   inner-a（activeTabId = other-i）→ other-i（sk-c）, ia（sk-a）
//
// ⚠️ 标题约定：`refreshTitles` 对「带 layout 的标签」把 title 镜像成其面板 registry 标题
//   （`mirrorInnerMeta`）。测试不显式调 `refreshAllTitles`：浮窗（`addFloatingPanel`）与
//   主树（`setTree`）不经 `refreshTitles` → 保留构造里的 `"Inner Host"` / `"Inner A"`；
//   原生窗口走 `restoreLayout` → `refreshTitles` 刷一次（`ih` → `sk-b`、`ia` → `"sk-a"`）。
//
// 票 74：`findAllTabHitsInGroup` 的 `t.layout` 分支把内层命中的 outerTabId/outerGroupId
//   （ih/mid-g）覆盖成眼前外层（host-tab/win-group）—— 双层嵌套时保留 inner 自带的外层字段。
// 票 75：`activateLocation` 的 floating / tauri 分支 `loc.outerTabId` 时只切窗口根组 +
//   innerGroupId，不切中间外层（mid-g 仍 plain-m）—— 改为 revealOuterChain + ensureGroupVisible
//   + setActiveTab(outerGroupId, outerTabId)。
// 票 76：`formatWindowLabel` 取外层标题只看窗口根组 → 双层嵌套时 outerTabId=ih 不在根组里，
//   丢掉「外层 › 内层」—— 改用 findGroupAnyRoot(outerGroupId)，窗口根组兜底。
//
// 验收见 .scratch/layout-system-fixes/issues/74、75、76 与 spec.md 的 Batch 36 节。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  resetLayout, getTree, setTree, findGroup, findPanelLocation, findAllPanelLocations,
  panelLocationLabel, activatePanel, addFloatingPanel, getFloatingPanels,
  getTauriWindows, removeFloatingPanel, removeTauriWindow, restoreLayout,
  setNativeWindowCloserForTest, cancelAutoCollapse,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";
import type { LayoutNode, TabGroup, TabInstance } from "../types/layout";
import type { PanelLocation } from "./layoutStore";

/** 取窗口变体（floating / tauri）上的内层字段 —— 树变体没有 `innerGroupId`（tsc 联合类型）。 */
function winInner(loc: PanelLocation | undefined): {
  innerGroupId?: string; outerTabId?: string; outerGroupId?: string;
} {
  return (loc ?? {}) as { innerGroupId?: string; outerTabId?: string; outerGroupId?: string };
}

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
 * 双层嵌套内部布局（规格形状，带前缀）：
 *   win-group → host-tab(layout: mid-g[ ih(layout: inner-a[other-i=sk-c, ia=sk-a]), plain-m=other ]) + plain=other
 *   win-group.activeTabId = plain、mid-g.activeTabId = plain-m、inner-a.activeTabId = other-i。
 */
function layoutTabGroup(prefix: string): TabGroup {
  return {
    type: "group", id: `${prefix}win-group`, activeTabId: `${prefix}plain`,
    tabs: [
      {
        id: `${prefix}host-tab`, panelId: "host", title: "Host",
        layout: {
          type: "group", id: `${prefix}mid-g`, activeTabId: `${prefix}plain-m`,
          tabs: [
            {
              id: `${prefix}ih`, panelId: "sk-b", title: "Inner Host",
              layout: {
                type: "group", id: `${prefix}inner-a`, activeTabId: `${prefix}other-i`,
                tabs: [
                  tab(`${prefix}other-i`, "sk-c"),
                  tab(`${prefix}ia`, "sk-a", "Inner A"),
                ],
              } as unknown as LayoutNode,
            } as unknown as TabInstance,
            tab(`${prefix}plain-m`, "other", "Plain M"),
          ],
        } as unknown as LayoutNode,
      } as unknown as TabInstance,
      tab(`${prefix}plain`, "other", "Plain"),
    ],
  };
}

/**
 * 单层内部布局（不回归对照）：
 *   win-group（activeTabId = plain）→ host-tab(layout: inner-a[other-i=sk-c, ia=sk-a]) + plain。
 */
function singleLayoutTabGroup(prefix: string): TabGroup {
  return {
    type: "group", id: `${prefix}win-group`, activeTabId: `${prefix}plain`,
    tabs: [
      {
        id: `${prefix}host-tab`, panelId: "host", title: "Host",
        layout: {
          type: "group", id: `${prefix}inner-a`, activeTabId: `${prefix}other-i`,
          tabs: [tab(`${prefix}other-i`, "sk-c"), tab(`${prefix}ia`, "sk-a", "Inner A")],
        } as unknown as LayoutNode,
      } as unknown as TabInstance,
      tab(`${prefix}plain`, "other", "Plain"),
    ],
  };
}

/** 主树对照（双层嵌套）：root → win-group（同窗口形状）。 */
function mainTreeLayout(): LayoutNode {
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [layoutTabGroup("")],
  } as LayoutNode;
}

const createdFloatingIds: string[] = [];
const createdLabels: string[] = [];

function makeFloating(groupFactory: (p: string) => TabGroup = layoutTabGroup): string {
  const id = addFloatingPanel(groupFactory(""), 40, 40, 600, 400);
  createdFloatingIds.push(id);
  return id;
}

/** 通过 restoreLayout 造原生窗口（tauriWindows[] 持久化形状）。 */
function makeTauriWindow(
  layoutPrefix = "tw-",
  groupFactory: (p: string) => TabGroup = layoutTabGroup,
): string {
  const label = `b36-tw-${crypto.randomUUID().slice(0, 8)}`;
  createdLabels.push(label);
  restoreLayout({
    version: 2,
    tree: { type: "group", id: "main-group", tabs: [], activeTabId: null },
    floatingPanels: [],
    tauriWindows: [{
      type: "tauri", id: "tw1", label, x: 100, y: 100, width: 500, height: 400,
      group: groupFactory(layoutPrefix),
    }],
  });
  return label;
}

/** 浮窗里按 id 取组（跨三根：win-group / mid-g / inner-a）。 */
function floatingGroup(fpId: string, groupId: string): TabGroup {
  const fp = getFloatingPanels().find((f) => f.id === fpId)!;
  return findGroup(fp.group as unknown as LayoutNode, groupId)!;
}

function tauriGroup(label: string, groupId: string): TabGroup {
  const tw = getTauriWindows().find((w) => w.label === label)!;
  return findGroup(tw.group as unknown as LayoutNode, groupId)!;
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
  cancelAutoCollapse("tw-inner-a");
});

// ════════════════════════════════════════════════════════════════════════
//  票 74 — findAllTabHitsInGroup 的 t.layout 分支保留内层嵌套的 outerTabId/outerGroupId
// ════════════════════════════════════════════════════════════════════════

describe("票 74 — 窗口分支双层嵌套命中字段不丢中间外层", () => {
  it("浮窗双层嵌套 → findPanelLocation('sk-a') 的 outerTabId = ih、outerGroupId = mid-g、innerGroupId = inner-a", () => {
    makeFloating();

    const loc = findPanelLocation("sk-a")!;
    expect(loc.where).toBe("floating");
    expect(winInner(loc).outerTabId).toBe("ih");
    expect(winInner(loc).outerGroupId).toBe("mid-g");
    expect(winInner(loc).innerGroupId).toBe("inner-a");
    expect(loc.tabId).toBe("ia");
  });

  it("原生窗口双层嵌套 → 同款（tw- 前缀）", () => {
    makeTauriWindow();

    const loc = findPanelLocation("sk-a")!;
    expect(loc.where).toBe("tauri");
    expect(winInner(loc).outerTabId).toBe("tw-ih");
    expect(winInner(loc).outerGroupId).toBe("tw-mid-g");
    expect(winInner(loc).innerGroupId).toBe("tw-inner-a");
    expect(loc.tabId).toBe("tw-ia");
  });

  it("对照单层窗口 → outerTabId = host-tab、outerGroupId = win-group（不回归）", () => {
    makeFloating(singleLayoutTabGroup);

    const loc = findPanelLocation("sk-a")!;
    expect(loc.where).toBe("floating");
    expect(winInner(loc).outerTabId).toBe("host-tab");
    expect(winInner(loc).outerGroupId).toBe("win-group");
    expect(winInner(loc).innerGroupId).toBe("inner-a");
  });

  it("findAllPanelLocations('sk-a') 同字段（浮窗 + 原生窗口各一处）", () => {
    // 注：`restoreLayout` 会重写 floatingPanels → 先造原生窗口、再挂浮窗。
    makeTauriWindow();
    makeFloating();

    const locs = findAllPanelLocations("sk-a");
    expect(locs).toHaveLength(2);
    const fl = locs.find((l) => l.where === "floating")!;
    expect(winInner(fl).outerTabId).toBe("ih");
    expect(winInner(fl).outerGroupId).toBe("mid-g");
    expect(winInner(fl).innerGroupId).toBe("inner-a");
    const tw = locs.find((l) => l.where === "tauri")!;
    expect(winInner(tw).outerTabId).toBe("tw-ih");
    expect(winInner(tw).outerGroupId).toBe("tw-mid-g");
    expect(winInner(tw).innerGroupId).toBe("tw-inner-a");
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 75 — 窗口分支 activateLocation 命中双层嵌套时切中间外层
// ════════════════════════════════════════════════════════════════════════

describe("票 75 — activatePanel 命中双层嵌套时三层都激活", () => {
  it("浮窗双层嵌套 → 窗口组 = host-tab、mid-g = ih、inner-a = ia", () => {
    const fpId = makeFloating();

    expect(activatePanel("sk-a")).toBe(true);

    expect(floatingGroup(fpId, "win-group").activeTabId).toBe("host-tab");
    expect(floatingGroup(fpId, "mid-g").activeTabId).toBe("ih");
    expect(floatingGroup(fpId, "inner-a").activeTabId).toBe("ia");
  });

  it("原生窗口双层嵌套 → 窗口组 = tw-host-tab、tw-mid-g = tw-ih、tw-inner-a = tw-ia", () => {
    const label = makeTauriWindow();

    expect(activatePanel("sk-a")).toBe(true);

    expect(tauriGroup(label, "tw-win-group").activeTabId).toBe("tw-host-tab");
    expect(tauriGroup(label, "tw-mid-g").activeTabId).toBe("tw-ih");
    expect(tauriGroup(label, "tw-inner-a").activeTabId).toBe("tw-ia");
  });

  it("对照主树双层嵌套 → 三层正确（不回归）", () => {
    setTree(mainTreeLayout());

    expect(activatePanel("sk-a")).toBe(true);

    const tree = getTree();
    expect(findGroup(tree, "win-group")!.activeTabId).toBe("host-tab");
    expect(findGroup(tree, "mid-g")!.activeTabId).toBe("ih");
    expect(findGroup(tree, "inner-a")!.activeTabId).toBe("ia");
  });

  it("单层窗口 → 窗口组 = host-tab、inner-a = ia（不回归）", () => {
    const fpId = makeFloating(singleLayoutTabGroup);

    expect(activatePanel("sk-a")).toBe(true);

    expect(floatingGroup(fpId, "win-group").activeTabId).toBe("host-tab");
    expect(floatingGroup(fpId, "inner-a").activeTabId).toBe("ia");
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 76 — panelLocationLabel 双层嵌套带「外层 › 内层」
// ════════════════════════════════════════════════════════════════════════

describe("票 76 — 窗口位置标签跨根取外层标题", () => {
  it("浮窗双层嵌套 → 含「浮窗 · Inner Host › Inner A」（窗口前缀 + 外层标题）", () => {
    makeFloating();

    const loc = findPanelLocation("sk-a")!;
    expect(loc.where).toBe("floating");
    // 旧行为（外层标题只看窗口根组 `win-group.tabs`）找不到 `ih` → 退成「浮窗 · Inner A」；
    // 修复后跨根从 `mid-g` 取到 `ih` 的标题 "Inner Host"。
    expect(panelLocationLabel(loc)).toContain("浮窗 · Inner Host › Inner A");
  });

  it("原生窗口双层嵌套 → 带窗口前缀 + 外层标题（restoreLayout 刷新后：独立窗口 · sk-b › sk-a）", () => {
    makeTauriWindow();

    const loc = findPanelLocation("sk-a")!;
    expect(loc.where).toBe("tauri");
    // restoreLayout 对窗口组跑 `refreshTitles`：`ih`（sk-b）→ "sk-b"、`ia`（sk-a）→ "sk-a"。
    // 旧行为（只看窗口根组找不到 `tw-ih`）→ 退成「独立窗口 · sk-a」。
    expect(panelLocationLabel(loc)).toBe("独立窗口 · sk-b › sk-a");
  });

  it("对照主树双层嵌套 → 含「Inner Host › Inner A」（不回归）", () => {
    setTree(mainTreeLayout());

    const loc = findPanelLocation("sk-a")!;
    expect(loc.where).toBe("tree");
    expect(panelLocationLabel(loc)).toBe("Inner Host › Inner A");
  });

  it("单层窗口 → 仍是「浮窗 · Host › Inner A」（不回归）", () => {
    makeFloating(singleLayoutTabGroup);

    const loc = findPanelLocation("sk-a")!;
    expect(loc.where).toBe("floating");
    // `host-tab` 在窗口根组（标题 "Host"）、`ia` 的构造标题 "Inner A"（单层形状里 ia 是内层标签）。
    expect(panelLocationLabel(loc)).toBe("浮窗 · Host › Inner A");
  });
});