// ── Batch 20 / 票 51：isLastNonEmptyInnerGroup 只扫主树，浮窗/原生窗口里的唯一非空内部组关不拦 ──
//
// 背景（已实测）：`addFloatingPanel` 里 `host-tab` 带
//   `layout: inner-split → [only-nonempty(1 tab), empty-g(0 tab)]`
// → `closeGroup("only-nonempty")` 浮窗内 layout 被关成 `empty-g`（没拦）；
//   主树对照组同形状 → 被拦（layout 保持 `inner-split`，children 两项）。
//
// 根因：`isLastNonEmptyInnerGroup(groupId)` 末尾 `visit(tree)` 只扫主树根；`allLayoutRoots()`
// 里的浮窗/原生窗口 group 没被扫到。
//
// 修复：`for (const root of allLayoutRoots()) { visit(root); if (result) break; }`
// 递归（`visit(fp.group)` / `checkInner(t.layout)`）不变。
//
// 验收见 .scratch/layout-system-fixes/issues/51 与 spec.md 的 Batch 20 节。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  resetLayout, getTree, setTree, findGroup, closeGroup,
  addFloatingPanel, getFloatingPanels, removeFloatingPanel,
  restoreLayout, getTauriWindows, removeTauriWindow, setNativeWindowCloserForTest,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";
import { getStatusMessages, clearStatusMessages } from "./statusMsgStore";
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

/** inner-split → only-nonempty(1 tab: ia=sk-a) | empty-g(0 tab) */
const onlyNonEmptySplit = (): LayoutNode => ({
  type: "split", id: "inner-split", direction: "horizontal", sizes: [50, 50],
  children: [
    { type: "group", id: "only-nonempty", activeTabId: "ia", tabs: [tab("sk-a", "ia", "A")] } as TabGroup,
    { type: "group", id: "empty-g", activeTabId: null, tabs: [] } as TabGroup,
  ],
});

/** 外层组（单组 root），里面放给定的 tabs。 */
const outerRoot = (...tabs: TabInstance[]): LayoutNode => ({
  type: "split", id: "root", direction: "horizontal", sizes: [100],
  children: [{ type: "group", id: "outer-g", activeTabId: tabs[0]?.id ?? null, tabs }],
});

const hasWarnAfter = (msgsBefore: number) =>
  getStatusMessages().slice(msgsBefore).some((m) => m.level === "warn");

// ── 浮窗根（addFloatingPanel）──

/** 浮窗 group：只有一个 `host-tab`（带 layout = only-nonempty | empty-g）。 */
function floatingGroupWithLayout(): WindowTabGroup {
  return {
    type: "group", id: "fg-group", activeTabId: "host-tab",
    tabs: [{
      id: "host-tab", panelId: "host", title: HOST_TITLE,
      layout: onlyNonEmptySplit(),
    } as TabInstance],
  } as WindowTabGroup;
}

const createdFloatingIds: string[] = [];
const createdLabels: string[] = [];

/** 通过 restoreLayout 造原生窗口（tauriWindows[] 持久化形状）。 */
function makeTauri(): string {
  const label = `float-b20-${crypto.randomUUID().slice(0, 8)}`;
  createdLabels.push(label);
  restoreLayout({
    version: 2,
    tree: { type: "group", id: "main-group", tabs: [], activeTabId: null },
    floatingPanels: [],
    tauriWindows: [{
      type: "tauri", id: "tw1", label, x: 100, y: 100, width: 500, height: 400,
      group: {
        type: "group", id: "tw-group", activeTabId: "host-tab",
        tabs: [{
          id: "host-tab", panelId: "host", title: HOST_TITLE,
          layout: onlyNonEmptySplit(),
        }],
      },
    }],
  });
  return label;
}

beforeEach(() => {
  resetLayout();            // 清浮窗（tauriWindows 刻意保留 → 下面显式清掉）
  clearStatusMessages();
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
//  票 51 — isLastNonEmptyInnerGroup 遍历 allLayoutRoots()
// ════════════════════════════════════════════════════════════════════════

describe("票 51 — 浮窗根里的唯一非空内部组 closeGroup 被拦", () => {
  it("浮窗（addFloatingPanel）里 closeGroup(only-nonempty) 被拦：layout 仍 inner-split、children 两项、only-nonempty tabs 仍 1", () => {
    const id = addFloatingPanel(floatingGroupWithLayout(), 10, 10, 400, 300);
    createdFloatingIds.push(id);
    const fp = getFloatingPanels().find((f) => f.id === id)!;
    const msgsBefore = getStatusMessages().length;

    closeGroup("only-nonempty");

    const layout = (fp.group.tabs[0] as any).layout as any;
    expect(layout.type).toBe("split");
    expect(layout.id).toBe("inner-split");
    expect(layout.children).toHaveLength(2);
    expect(layout.children.map((c: any) => c.id)).toEqual(["only-nonempty", "empty-g"]);
    expect(findGroup(layout, "only-nonempty")!.tabs).toHaveLength(1);
    // 拦截走了 blockIfEmptiesInnerLayout（会给一条 warn 提示）
    expect(hasWarnAfter(msgsBefore)).toBe(true);
  });
});

describe("票 51 — 原生窗口根里的唯一非空内部组 closeGroup 被拦", () => {
  it("restoreLayout 带 tauriWindows 同形状：closeGroup(only-nonempty) 被拦", () => {
    const label = makeTauri();
    const tw = getTauriWindows().find((w) => w.label === label)!;
    const msgsBefore = getStatusMessages().length;

    closeGroup("only-nonempty");

    const layout = (tw.group.tabs[0] as any).layout as any;
    expect(layout.type).toBe("split");
    expect(layout.id).toBe("inner-split");
    expect(layout.children).toHaveLength(2);
    expect(layout.children.map((c: any) => c.id)).toEqual(["only-nonempty", "empty-g"]);
    expect(findGroup(layout, "only-nonempty")!.tabs).toHaveLength(1);
    expect(hasWarnAfter(msgsBefore)).toBe(true);
  });
});

describe("票 51 — 主树对照组（不回归）", () => {
  it("主树同形状 closeGroup(only-nonempty) 仍被拦", () => {
    setTree(outerRoot({
      id: "host-tab", panelId: "host", title: HOST_TITLE, layout: onlyNonEmptySplit(),
    } as TabInstance));
    const msgsBefore = getStatusMessages().length;

    closeGroup("only-nonempty");

    const layout = (findGroup(getTree(), "outer-g")!.tabs[0] as any).layout;
    expect(layout.type).toBe("split");
    expect(layout.id).toBe("inner-split");
    expect(layout.children).toHaveLength(2);
    expect(layout.children.map((c: any) => c.id)).toEqual(["only-nonempty", "empty-g"]);
    expect(findGroup(layout, "only-nonempty")!.tabs).toHaveLength(1);
    expect(hasWarnAfter(msgsBefore)).toBe(true);
  });
});

describe("票 51 — tab.floats 内层同类形状（票 45 不回归）", () => {
  /** 主树 outer-g → host-tab（带 floats → fg-1-group: ft-host 带 layout = only-nonempty | empty-g）。 */
  function floatsInnerTree(): LayoutNode {
    return outerRoot({
      id: "host-tab", panelId: "host", title: HOST_TITLE,
      floats: [{
        type: "floating", id: "fg-1", x: 10, y: 10, width: 300, height: 200, zIndex: 10,
        group: {
          type: "group", id: "fg-1-group", activeTabId: "ft-host",
          tabs: [{
            id: "ft-host", panelId: "host", title: "FT",
            layout: onlyNonEmptySplit(),
          } as TabInstance],
        },
      }],
    } as unknown as TabInstance);
  }

  it("tab.floats 内层 closeGroup(only-nonempty) 仍被拦", () => {
    setTree(floatsInnerTree());
    const msgsBefore = getStatusMessages().length;

    closeGroup("only-nonempty");

    const ftGroup = (getTree() as any).children[0].tabs[0].floats[0].group as TabGroup;
    const layout = (ftGroup.tabs[0] as any).layout as any;
    expect(layout.type).toBe("split");
    expect(layout.id).toBe("inner-split");
    expect(layout.children).toHaveLength(2);
    expect(layout.children.map((c: any) => c.id)).toEqual(["only-nonempty", "empty-g"]);
    expect(findGroup(layout, "only-nonempty")!.tabs).toHaveLength(1);
    expect(hasWarnAfter(msgsBefore)).toBe(true);
  });
});