// ── Batch 28 / 票 62：withSyncedOwnerTitle 对 split 根 tab.floats 抛 TypeError ──
//
// 背景（已实测）：
//   `host-tab.floats[fg-1].group = split(fg-split) → fg-a(a1=sk-a, a2=sk-c) | fg-b(b1=sk-b)`，
//   `fg-a` 为 `collapsed + autoExpandOnUpdate`：
//    · `handlePanelDataUpdate("sk-c")`（→ `setActiveTab(fg-a, a2)` → `changeGroupAcrossRoots`
//      → `withSyncedOwnerTitle`）→ TypeError: fp.group.tabs is not iterable at layoutStore.ts:3723；
//    · `findOwnerLayout` 里 `(fp.group as TabGroup).tabs` 同样假设 group 根；
//    · float 写回段 `const fg = fp.group as TabGroup; fg.tabs.find(...)` / `{ ...fg, tabs: ... }`
//      对 split 根 `fg.tabs` undefined → 崩。
//
// 修复（Batch 28）：withSyncedOwnerTitle 抽 `findTabWithLayout(node, innerGroupId)` 递归
// split children；`findOwnerLayout` 改用它；写回段按 `fp.group.type` 分 group 根（原逻辑）/
// split 根（在命中的子组里 map，其余结构不动、无变化返回原引用）。
//
// 验收见 .scratch/layout-system-fixes/issues/62 与 spec.md 的 Batch 28 节。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  resetLayout, getTree, setTree, findGroup, findGroupAnyRoot,
  setActiveTab, handlePanelDataUpdate, cancelAutoCollapse,
  findOwnerOfInnerGroup, findOwnerOfInnerGroupAnyRoot,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";
import type { IconSpec, LayoutNode, TabGroup, TabInstance } from "../types/layout";

// 测试环境没有 __TAURI_INTERNALS__：invoke 会 reject 并打噪声 → mock 成永不 settle 的 Promise。
vi.mock("@tauri-apps/api/core", () => ({
  invoke: () => new Promise(() => {}),
}));

const HOST_TITLE = "Host";
const SK_A_TITLE = "SK-A中文";
const SK_B_TITLE = "SK-B中文";
const SK_C_TITLE = "SK-C中文";

function ensurePanels() {
  const defs: Array<[string, string, IconSpec]> = [
    ["host", HOST_TITLE, "default"],
    ["sk-a", SK_A_TITLE, "svg:icon-a"],
    ["sk-b", SK_B_TITLE, "svg:icon-b"],
    ["sk-c", SK_C_TITLE, "svg:icon-c"],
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
 * 票 62 的实测形状（split 根 float）：
 *   root → outer-g → host-tab（带 floats）
 *     host-tab.floats[0]（fg-1）.group = split(fg-split) → fg-a(a1=sk-a, a2=sk-c) | fg-b(b1=sk-b)
 *   `fg-a` 为 collapsed + autoExpandOnUpdate（`activeTabId: "a1"`）。
 * 另有 `host-tab.layout` 占位（inner-a/inner-b 用占位面板 `other`），让 sk-a/sk-c/sk-b
 * 只在 float 里（`locateAllTabsInTree` 前序遍历先命中 float 里的那份）。
 */
function splitRootFloatTree(opts: {
  titleSource?: string;
  fgACollapsed?: boolean;
  fgAActiveTabId?: string;
} = {}): LayoutNode {
  const fgA: TabGroup = {
    type: "group", id: "fg-a", activeTabId: opts.fgAActiveTabId ?? "a1",
    tabs: [tab("sk-a", "a1", "A1"), tab("sk-c", "a2", "A2")],
    ...(opts.fgACollapsed ?? true
      ? { visibility: "collapsed" as const, autoExpandOnUpdate: true }
      : {}),
  } as TabGroup;
  const hostTab = {
    id: "host-tab", panelId: "host", title: "Host",
    ...(opts.titleSource !== undefined ? { titleSource: opts.titleSource } : {}),
    layout: {
      type: "split", id: "inner-split", direction: "horizontal", sizes: [50, 50],
      children: [
        { type: "group", id: "inner-a", activeTabId: "ia", tabs: [tab("other", "ia", "IA")] },
        { type: "group", id: "inner-b", activeTabId: "ib", tabs: [tab("other", "ib", "IB")] },
      ],
    },
    floats: [{
      type: "floating", id: "fg-1", x: 10, y: 10, width: 300, height: 200, zIndex: 10,
      group: {
        type: "split", id: "fg-split", direction: "horizontal", sizes: [50, 50],
        children: [
          fgA,
          {
            type: "group", id: "fg-b", activeTabId: "b1",
            tabs: [tab("sk-b", "b1", "B1")],
          } as TabGroup,
        ],
      },
    }],
  } as unknown as TabInstance;
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{ type: "group", id: "outer-g", activeTabId: "host-tab", tabs: [hostTab] }],
  } as LayoutNode;
}

/** group 根 float（票 42 既有镜像的回归对照）：fg-1 的 group 是单组 fg-1-group。 */
function groupRootFloatTree(titleSource?: string): LayoutNode {
  const hostTab = {
    id: "host-tab", panelId: "host", title: "Host",
    floats: [{
      type: "floating", id: "fg-1", x: 10, y: 10, width: 300, height: 200, zIndex: 10,
      group: {
        type: "group", id: "fg-1-group", activeTabId: "ft-host",
        tabs: [{
          id: "ft-host", panelId: "sk-a", title: "A in float",
          ...(titleSource !== undefined ? { titleSource } : {}),
          layout: {
            type: "split", id: "inner-split", direction: "horizontal", sizes: [50, 50],
            children: [
              { type: "group", id: "inner-a", activeTabId: "ia", tabs: [tab("sk-a", "ia", "A")] },
              { type: "group", id: "inner-b", activeTabId: "ib", tabs: [tab("sk-b", "ib", "B")] },
            ],
          },
        }],
      },
    }],
  } as unknown as TabInstance;
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{ type: "group", id: "outer-g", activeTabId: "host-tab", tabs: [hostTab] }],
  } as LayoutNode;
}

/** 主树对照组：host-tab.layout 带 inner-a/inner-b（同 shape）。 */
function mainTreeControl(): LayoutNode {
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "outer-g", activeTabId: "host-tab",
      tabs: [{
        id: "host-tab", panelId: "host", title: "Host", titleSource: "active",
        layout: {
          type: "split", id: "inner-split", direction: "horizontal", sizes: [50, 50],
          children: [
            { type: "group", id: "inner-a", activeTabId: "ia", tabs: [tab("sk-a", "ia", "A")] },
            { type: "group", id: "inner-b", activeTabId: "ib", tabs: [tab("sk-b", "ib", "B")] },
          ],
        },
      }],
    }],
  } as LayoutNode;
}

const outerHost = () => (findGroup(getTree(), "outer-g")!.tabs[0]) as TabInstance;
const floatGroupRoot = () => outerHost().floats![0].group as LayoutNode;

function floatSubGroup(id: string): TabGroup {
  return findGroup(floatGroupRoot(), id)!;
}

beforeEach(() => {
  resetLayout();
  ensurePanels();
  setTree({ type: "group", id: "main-group", tabs: [], activeTabId: null });
});

afterEach(() => {
  cancelAutoCollapse("fg-a");
  cancelAutoCollapse("inner-a");
  cancelAutoCollapse("inner-b");
});

// ════════════════════════════════════════════════════════════════════════
//  票 62 — split 根 float：handlePanelDataUpdate / setActiveTab 不抛
// ════════════════════════════════════════════════════════════════════════

describe("票 62 — split 根 float + fg-a 折叠 + autoExpandOnUpdate", () => {
  it("handlePanelDataUpdate('sk-c') 不抛、返回 true、fg-a 展开、activeTabId === 'a2'", () => {
    setTree(splitRootFloatTree());
    // 前置：fg-a collapsed，active a1
    expect(floatSubGroup("fg-a").visibility).toBe("collapsed");
    expect(floatSubGroup("fg-a").activeTabId).toBe("a1");

    // 修复前：handlePanelDataUpdate → setActiveTab(fg-a, a2) → changeGroupAcrossRoots →
    // withSyncedOwnerTitle → TypeError: fp.group.tabs is not iterable
    let handled: boolean;
    expect(() => { handled = handlePanelDataUpdate("sk-c"); }).not.toThrow();
    expect(handled!).toBe(true);

    const fgA = floatSubGroup("fg-a");
    expect(fgA.visibility ?? "expanded").toBe("expanded");
    expect(fgA.activeTabId).toBe("a2");
    // 其它结构不动：split 根仍 split、fg-b 与其标签原样
    const root = floatGroupRoot();
    expect(root.type).toBe("split");
    expect((root as any).children.map((c: any) => c.id)).toEqual(["fg-a", "fg-b"]);
    expect(floatSubGroup("fg-b").tabs.map((x) => x.id)).toEqual(["b1"]);
    cancelAutoCollapse("fg-a");
  });

  it("setActiveTab('fg-a', 'a2') 不抛（withSyncedOwnerTitle 走 split 分支）", () => {
    setTree(splitRootFloatTree({ fgACollapsed: false }));
    expect(() => setActiveTab("fg-a", "a2")).not.toThrow();
    expect(floatSubGroup("fg-a").activeTabId).toBe("a2");
    expect(floatGroupRoot().type).toBe("split");
  });

  it("split 根 float 内没有带 layout 的 tab → 写回段找不到 hit、原样返回（不抛）", () => {
    setTree(splitRootFloatTree({ fgACollapsed: false }));
    expect(() => setActiveTab("fg-a", "a2")).not.toThrow();
    // 写回段 hit=null → fp 原样（a2 的 title 仍是数据里的 "A2"）
    const a2 = floatSubGroup("fg-a").tabs.find((x) => x.id === "a2")!;
    expect(a2.title).toBe("A2");
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 62 — split 根 float 里带 layout 的 tab / 宿主（titleSource: "active"）镜像
// ════════════════════════════════════════════════════════════════════════
//
// 这里需要一个 split 根 float，其某个子组里有「带 tab.layout」的 tab（宿主），
// 且宿主 titleSource: "active" —— 内层切换后宿主 tab 的 title/icon 应镜像。

describe("票 62 — split 根 float 宿主 titleSource:'active' 镜像", () => {
  it("findOwnerOfInnerGroupAnyRoot 能找到 split 根 float 内的宿主；setActiveTab 后宿主 title 镜像", () => {
    // 形状：outer-g → host-tab.floats[0].group = split(fg-split) →
    //   fg-a(t1=sk-a) | fg-b(t2=host 带 layout，titleSource:'active'：inner-a/inner-b)
    // inner-a(ia=sk-a) / inner-b(ib=sk-b)
    const hostTab = {
      id: "host-tab", panelId: "host", title: "Host",
      floats: [{
        type: "floating", id: "fg-1", x: 10, y: 10, width: 300, height: 200, zIndex: 10,
        group: {
          type: "split", id: "fg-split", direction: "horizontal", sizes: [50, 50],
          children: [
            { type: "group", id: "fg-a", activeTabId: "t1", tabs: [tab("sk-a", "t1", "A1")] },
            {
              type: "group", id: "fg-b", activeTabId: "t2",
              tabs: [{
                id: "t2", panelId: "host", title: "FT-HOST", titleSource: "active",
                layout: {
                  type: "split", id: "inner-split", direction: "horizontal", sizes: [50, 50],
                  children: [
                    { type: "group", id: "inner-a", activeTabId: "ia", tabs: [tab("sk-a", "ia", "A")] },
                    { type: "group", id: "inner-b", activeTabId: "ib", tabs: [tab("sk-b", "ib", "B")] },
                  ],
                },
              }],
            },
          ],
        },
      }],
    } as unknown as TabInstance;
    setTree({
      type: "split", id: "root", direction: "horizontal", sizes: [100],
      children: [{ type: "group", id: "outer-g", activeTabId: "host-tab", tabs: [hostTab] }],
    } as LayoutNode);

    // 宿主在 split 根 float 里也能找到：Batch 42 / 票 86 方案 A —— 归**最近宿主**
    // （split 子组 fg-b 里带 layout 的 t2），不再归带 floats 的外层标签 host-tab。
    expect(findOwnerOfInnerGroupAnyRoot("inner-a")).toEqual({ groupId: "fg-b", tabId: "t2" });
    expect(findOwnerOfInnerGroup(getTree(), "inner-a")).toEqual({ groupId: "fg-b", tabId: "t2" });

    // 初始 title 冻在 "FT-HOST"
    expect(findGroup(floatGroupRoot(), "fg-b")!.tabs[0].title).toBe("FT-HOST");

    // 内层切到 inner-b/ib（sk-b）→ 宿主 t2 镜像为 SK-B 标题/图标
    expect(() => setActiveTab("inner-b", "ib")).not.toThrow();
    const t2 = findGroup(floatGroupRoot(), "fg-b")!.tabs.find((x) => x.id === "t2")!;
    expect(t2.title).toBe(SK_B_TITLE);
    expect(t2.icon).toBe("svg:icon-b");
    expect(t2.panelId).toBe("host"); // panelId 始终不动
    // 宿主所在 split 根结构不动 / 其它子组不动
    expect((floatGroupRoot() as any).children.map((c: any) => c.id)).toEqual(["fg-a", "fg-b"]);
    expect(findGroup(floatGroupRoot(), "fg-a")!.tabs[0].title).toBe("A1");

    // 再切回 inner-a/ia（sk-a）→ 幂等更新
    expect(() => setActiveTab("inner-a", "ia")).not.toThrow();
    const t2b = findGroup(floatGroupRoot(), "fg-b")!.tabs.find((x) => x.id === "t2")!;
    expect(t2b.title).toBe(SK_A_TITLE);
    expect(t2b.icon).toBe("svg:icon-a");
  });

  it("split 根 float 宿主：titleSource 指定内层 tab id（'ia'）→ 固定镜像该 tab（不随活动内层切换）", () => {
    // 同形状但 titleSource = "ia"（sk-a）
    const hostTab = {
      id: "host-tab", panelId: "host", title: "Host",
      floats: [{
        type: "floating", id: "fg-1", x: 10, y: 10, width: 300, height: 200, zIndex: 10,
        group: {
          type: "split", id: "fg-split", direction: "horizontal", sizes: [50, 50],
          children: [
            { type: "group", id: "fg-a", activeTabId: "t1", tabs: [tab("sk-a", "t1", "A1")] },
            {
              type: "group", id: "fg-b", activeTabId: "t2",
              tabs: [{
                id: "t2", panelId: "host", title: "FT-HOST", titleSource: "ia",
                layout: {
                  type: "split", id: "inner-split", direction: "horizontal", sizes: [50, 50],
                  children: [
                    { type: "group", id: "inner-a", activeTabId: "ia", tabs: [tab("sk-a", "ia", "A")] },
                    { type: "group", id: "inner-b", activeTabId: "ib", tabs: [tab("sk-b", "ib", "B")] },
                  ],
                },
              }],
            },
          ],
        },
      }],
    } as unknown as TabInstance;
    setTree({
      type: "split", id: "root", direction: "horizontal", sizes: [100],
      children: [{ type: "group", id: "outer-g", activeTabId: "host-tab", tabs: [hostTab] }],
    } as LayoutNode);

    expect(() => setActiveTab("inner-b", "ib")).not.toThrow();
    const t2 = findGroup(floatGroupRoot(), "fg-b")!.tabs.find((x) => x.id === "t2")!;
    expect(t2.title).toBe(SK_A_TITLE);
    expect(t2.icon).toBe("svg:icon-a");
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 42 / 48 回归：group 根 float 既有镜像 + 主树对照组
// ════════════════════════════════════════════════════════════════════════

describe("票 42/48 回归 — group 根 float 镜像不回归", () => {
  it("group 根 float（titleSource:'active'）：内层切换 → float 内宿主 title/icon 镜像", () => {
    setTree(groupRootFloatTree("active"));
    // Batch 42 / 票 86 方案 A：floats 内 host 的 layout → 最近宿主（fg-1-group/ft-host）。
    expect(findOwnerOfInnerGroupAnyRoot("inner-a")).toEqual({ groupId: "fg-1-group", tabId: "ft-host" });

    setActiveTab("inner-b", "ib");
    const ft = findGroup(getTree(), "fg-1-group")!.tabs[0];
    expect(ft.title).toBe(SK_B_TITLE);
    expect(ft.icon).toBe("svg:icon-b");
    expect(ft.panelId).toBe("sk-a"); // 不动

    setActiveTab("inner-a", "ia");
    expect(findGroup(getTree(), "fg-1-group")!.tabs[0].title).toBe(SK_A_TITLE);
  });

  it("主树对照组：host-tab.layout 带 inner-a/inner-b（titleSource:'active'）标题镜像一致", () => {
    setTree(mainTreeControl());
    expect(findOwnerOfInnerGroupAnyRoot("inner-a")).toEqual({ groupId: "outer-g", tabId: "host-tab" });
    setActiveTab("inner-b", "ib");
    const host = findGroup(getTree(), "outer-g")!.tabs[0];
    expect(host.title).toBe(SK_B_TITLE);
    expect(host.icon).toBe("svg:icon-b");
  });
});