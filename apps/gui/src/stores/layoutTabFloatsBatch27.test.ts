// ── Batch 27 / 票 61：restoreLayout 对浮窗/原生窗口不跑 normalizeActivityWrappers ──
//
// 背景（已实测）：`applyVisibility` 对主树 + 各浮窗 group + 各原生窗口 group 各调一次
// `normalizeActivityWrappers`（activity 组 collapsed ⇒ 包装列必须 collapsed）；但
// `restoreLayout` 只对主树调了它。
//
// 实测 `restoreLayout` 收到浮窗里
//   `host-tab.layout = inner-split → [inner-a(sk-a), wrap-col(vertical) → inner-act(activity, collapsed)]`
// → 浮窗内 `wrap-col.visibility` = undefined（未对账；inner-act collapsed 而包装列展开 →
//   只有图标条 + 空白）；主树对照组同形状 → `wrap-col.visibility === "collapsed"`。
//
// 修复：`restoreLayout` 的浮窗 / 原生窗口 `.map` 里 `refreshTitles(group)` 之后套
// `normalizeActivityWrappers(...)`（与主树同一步；不改 applyVisibility / normalizeActivityWrappers）。
//
// 验收见 .scratch/layout-system-fixes/issues/61 与 spec.md 的 Batch 27 节。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  resetLayout, getTree, setTree, findGroup, findGroupAnyRoot, findSplit,
  getFloatingPanels, removeFloatingPanel,
  restoreLayout, getTauriWindows, removeTauriWindow, setNativeWindowCloserForTest,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";
import type { IconSpec, LayoutNode, TabGroup, TabInstance, WindowTabGroup } from "../types/layout";

// 测试环境没有 __TAURI_INTERNALS__：invoke 会 reject 并打噪声 → mock 成永不 settle 的 Promise。
vi.mock("@tauri-apps/api/core", () => ({
  invoke: () => new Promise(() => {}),
}));

const HOST_TITLE = "Host";
const SK_A_TITLE = "SK-A中文";
const SK_B_TITLE = "SK-B中文";

function ensurePanels() {
  const defs: Array<[string, string, IconSpec]> = [
    ["host", HOST_TITLE, "default"],
    ["sk-a", SK_A_TITLE, "svg:icon-a"],
    ["sk-b", SK_B_TITLE, "svg:icon-b"],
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

const tab = (panelId: string, id: string, title = panelId): TabInstance =>
  ({ id, panelId, title });

/**
 * 内部布局：`inner-split(h) → [inner-a(sk-a), wrap-col(v) → inner-act(activity, collapsed)]`
 * 包装列 wrap-col 挂在水平父级 inner-split 下 → 收成一条 = collapsed。
 *
 * `activeCollapsed=false` 时 inner-act 不折叠 → normalizeActivityWrappers 不应动任何东西。
 */
const activityWrapperSplit = (activeCollapsed: boolean): LayoutNode => ({
  type: "split", id: "inner-split", direction: "horizontal", sizes: [70, 30],
  children: [
    { type: "group", id: "inner-a", activeTabId: "ia", tabs: [tab("sk-a", "ia", "A")] } as TabGroup,
    {
      type: "split", id: "wrap-col", direction: "vertical", sizes: [100],
      children: [{
        type: "group", id: "inner-act", tabStyle: "activity",
        ...(activeCollapsed ? { visibility: "collapsed" as const } : {}),
        activeTabId: "i-act",
        tabs: [tab("sk-b", "i-act", "B")],
      } as TabGroup],
    } as LayoutNode,
  ],
});

/** 外层组（单组 root），里面放给定的 tabs。 */
const outerRoot = (...tabs: TabInstance[]): LayoutNode => ({
  type: "split", id: "root", direction: "horizontal", sizes: [100],
  children: [{ type: "group", id: "outer-g", activeTabId: tabs[0]?.id ?? null, tabs }],
});

/** 浮窗 group：只有一个 `host-tab`（带 layout = activityWrapperSplit(...)）。 */
function floatingGroupWithLayout(activeCollapsed: boolean): WindowTabGroup {
  return {
    type: "group", id: "fg-group", activeTabId: "host-tab",
    tabs: [{
      id: "host-tab", panelId: "host", title: HOST_TITLE,
      layout: activityWrapperSplit(activeCollapsed),
    } as TabInstance],
  } as WindowTabGroup;
}

/** 浮窗条目（持久化形状）。 */
function floatingPayload(activeCollapsed: boolean) {
  return {
    type: "floating", id: "fg-1", x: 10, y: 10, width: 400, height: 300, zIndex: 10,
    group: floatingGroupWithLayout(activeCollapsed),
  };
}

/** 原生窗口条目（持久化形状）。 */
function tauriPayload(label: string, activeCollapsed: boolean) {
  return {
    type: "tauri", id: "tw1", label, x: 100, y: 100, width: 500, height: 400,
    group: {
      type: "group", id: "tw-group", activeTabId: "host-tab",
      tabs: [{
        id: "host-tab", panelId: "host", title: HOST_TITLE,
        layout: activityWrapperSplit(activeCollapsed),
      } as TabInstance],
    },
  };
}

const createdFloatingIds: string[] = [];
const createdLabels: string[] = [];

function uuidShort() {
  return crypto.randomUUID().slice(0, 8);
}

beforeEach(() => {
  resetLayout();            // 清浮窗（tauriWindows 刻意保留 → 下面显式清掉）
  ensurePanels();
  setNativeWindowCloserForTest(async () => {});
  while (getTauriWindows().length) removeTauriWindow(getTauriWindows()[0].label);
  createdFloatingIds.length = 0;
  createdLabels.length = 0;
  // 空主树（空组不会被任何 closeGroup 干涉）
  setTree({ type: "group", id: "main-group", tabs: [], activeTabId: null });
});

afterEach(() => {
  while (createdFloatingIds.length) removeFloatingPanel(createdFloatingIds.pop()!);
  while (createdLabels.length) removeTauriWindow(createdLabels.pop()!);
});

// ════════════════════════════════════════════════════════════════════════
//  票 61 — restoreLayout 的浮窗 / 原生窗口根也要 normalizeActivityWrappers
// ════════════════════════════════════════════════════════════════════════

describe("票 61 — 浮窗根：activity 折叠组 + 展开包装列 → 恢复后包装列 collapsed", () => {
  it("restoreLayout 带浮窗：wrap-col.visibility === collapsed（inner-act 保持 collapsed）", () => {
    restoreLayout({
      version: 2,
      tree: { type: "group", id: "main-group", tabs: [], activeTabId: null },
      floatingPanels: [floatingPayload(true)],
      tauriWindows: [],
    });

    const fp = getFloatingPanels()[0];
    expect(fp).toBeTruthy();
    createdFloatingIds.push(fp.id);

    const wrap = findSplit(findGroupAnyRoot(fp.group.id) ?? (fp.group as LayoutNode), "wrap-col")!;
    expect(wrap).toBeTruthy();
    expect(wrap.visibility).toBe("collapsed");

    const act = findGroupAnyRoot("inner-act")!;
    expect(act.visibility).toBe("collapsed");
  });
});

describe("票 61 — 原生窗口根：同形状同样 collapsed", () => {
  it("restoreLayout 带 tauriWindows：tw.group 下 wrap-col.visibility === collapsed", () => {
    const label = `float-b27-${uuidShort()}`;
    createdLabels.push(label);
    restoreLayout({
      version: 2,
      tree: { type: "group", id: "main-group", tabs: [], activeTabId: null },
      floatingPanels: [],
      tauriWindows: [tauriPayload(label, true)],
    });

    const tw = getTauriWindows().find((w) => w.label === label)!;
    expect(tw).toBeTruthy();

    const wrap = findSplit(tw.group as LayoutNode, "wrap-col")!;
    expect(wrap).toBeTruthy();
    expect(wrap.visibility).toBe("collapsed");
    expect(findGroup(tw.group, "inner-act")!.visibility).toBe("collapsed");
  });
});

describe("票 61 — 主树对照组（不回归）", () => {
  it("主树同形状：wrap-col.visibility === collapsed", () => {
    restoreLayout({
      version: 2,
      tree: outerRoot({
        id: "host-tab", panelId: "host", title: HOST_TITLE,
        layout: activityWrapperSplit(true),
      } as TabInstance),
      floatingPanels: [],
      tauriWindows: [],
    });

    const wrap = findSplit(getTree(), "wrap-col")!;
    expect(wrap).toBeTruthy();
    expect(wrap.visibility).toBe("collapsed");
    expect(findGroup(getTree(), "inner-act")!.visibility).toBe("collapsed");
  });
});

describe("票 61 — 无 activity collapsed 的浮窗不被误改", () => {
  it("浮窗内 inner-act 未折叠 → wrap-col.visibility 仍 undefined、结构不变", () => {
    restoreLayout({
      version: 2,
      tree: { type: "group", id: "main-group", tabs: [], activeTabId: null },
      floatingPanels: [floatingPayload(false)],
      tauriWindows: [],
    });

    const fp = getFloatingPanels()[0];
    expect(fp).toBeTruthy();
    createdFloatingIds.push(fp.id);

    const group = fp.group as LayoutNode;
    const wrap = findSplit(group, "wrap-col")!;
    expect(wrap).toBeTruthy();
    expect(wrap.visibility).toBeUndefined();

    const innerSplit = findSplit(group, "inner-split")!;
    expect(innerSplit.children.map((c) => c.id)).toEqual(["inner-a", "wrap-col"]);
    const act = findGroup(group, "inner-act")!;
    expect(act.visibility).toBeUndefined();
    expect(act.tabStyle).toBe("activity");
  });

  it("原生窗口内 inner-act 未折叠 → wrap-col.visibility 仍 undefined", () => {
    const label = `float-b27-${uuidShort()}`;
    createdLabels.push(label);
    restoreLayout({
      version: 2,
      tree: { type: "group", id: "main-group", tabs: [], activeTabId: null },
      floatingPanels: [],
      tauriWindows: [tauriPayload(label, false)],
    });

    const tw = getTauriWindows().find((w) => w.label === label)!;
    expect(findSplit(tw.group as LayoutNode, "wrap-col")!.visibility).toBeUndefined();
  });
});