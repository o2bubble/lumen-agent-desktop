// ── Batch 37（2026-12-23）— 票 77 + 票 78 + 票 79 ──
//
// 形状（规格 Batch 37，主树；浮窗 / 原生窗口同形，前缀 `tw-`）：
//   win-group（activeTabId = plain）
//     host-tab（panelId host，title "Host"，带 layout: mid-g）
//       mid-g（activeTabId = plain-m）
//         ih（panelId sk-d，title "Inner Host"，带 layout: inner-a）—— 注：panelId 不能是 sk-b，
//           否则 `findPanelLocation("sk-b")` 会先命中外层 ih（而是不是 float 里的 ft-target）
//         plain-m（other）
//     plain（other）
//   inner-a（activeTabId = other-i）→ other-i（sk-c）, ia（sk-a）, ib（sk-b）
//
// 票 77：`findOwnerOfInnerGroup` 在嵌套 `tab.layout` 下用 `findGroup` 命中深层组后直接返回最外层
//   宿主（host-tab/win-group），跳过中间层 —— 改为先递归 `findOwnerOfInnerGroup(t.layout, groupId)`
//   找更近宿主；`tab.floats` 分支保持原样（Batch 42 语义）。
// 票 78：`revealOuterChain` 沿 owner 链，owner 返回最外层 → `mid-g` 被跳过；由票 77 带动。
// 票 79：`isHiddenWithOwnerChain` 沿 owner 链，同上；由票 77 带动。
//
// 验收见 .scratch/layout-system-fixes/issues/77、78、79 与 spec.md 的 Batch 37 节。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  resetLayout, getTree, setTree, findGroup, findPanelLocation, panelLocationLabel,
  activatePanel, addFloatingPanel, getFloatingPanels, removeFloatingPanel,
  getTauriWindows, removeTauriWindow, restoreLayout, setNativeWindowCloserForTest,
  cancelAutoCollapse, setActiveTab, hideGroup, isPanelOpenInTree,
  findOwnerOfInnerGroupAnyRoot,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";
import type { IconSpec, LayoutNode, TabGroup, TabInstance, TabFloatingWindow } from "../types/layout";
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

const SK_A_TITLE = "SK-A标题";
const SK_B_TITLE = "SK-B标题";
const SK_C_TITLE = "SK-C标题";
const SK_D_TITLE = "SK-D标题";

function ensurePanels() {
  const defs: Array<[string, string, IconSpec]> = [
    ["host", "host", "default"],
    ["sk-a", SK_A_TITLE, "svg:icon-a"],
    ["sk-b", SK_B_TITLE, "svg:icon-b"],
    ["sk-d", SK_D_TITLE, "svg:icon-d"],
    ["sk-c", SK_C_TITLE, "svg:icon-c"],
    ["other", "other", "default"],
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

const tab = (id: string, panelId: string, title = panelId): TabInstance => ({
  id, panelId, title,
});

/** `ia`（sk-a）带 floats[fg-1(minimized)] → fg-1-group：ft-other（sk-c）、ft-target（sk-b）。 */
function iaWithFloats(): TabInstance {
  return {
    id: "ia", panelId: "sk-a", title: "Inner A",
    floats: [{
      type: "floating", id: "fg-1", x: 10, y: 10, width: 300, height: 200, zIndex: 10,
      minimized: true,
      group: {
        type: "group", id: "fg-1-group", activeTabId: "ft-other",
        tabs: [tab("ft-other", "sk-c", "FT Other"), tab("ft-target", "sk-b", "FT Target")],
      },
    } as TabFloatingWindow],
  } as unknown as TabInstance;
}

/**
 * 双层嵌套内部布局（票 77 形状，带前缀）：
 *   win-group → host-tab(layout: mid-g[ ih(layout: inner-a[other-i, ia, ib]), plain-m ]) + plain
 *   win-group.activeTabId = plain、mid-g.activeTabId = plain-m、inner-a.activeTabId = other-i。
 * `opts`：`titleSource`（给 ih 设 `titleSource: "active"`）、`iaFloats`（ia 带 floats，票 78/79 形状）。
 */
function layoutTabGroup(
  prefix: string,
  opts: { titleSource?: string; iaFloats?: boolean } = {},
): TabGroup {
  return {
    type: "group", id: `${prefix}win-group`, activeTabId: `${prefix}plain`,
    tabs: [
      {
        id: `${prefix}host-tab`, panelId: "host", title: "Host",
        layout: {
          type: "group", id: `${prefix}mid-g`, activeTabId: `${prefix}plain-m`,
          tabs: [
            {
              id: `${prefix}ih`, panelId: "sk-d", title: "Inner Host",
              ...(opts.titleSource !== undefined ? { titleSource: opts.titleSource } : {}),
              layout: {
                type: "group", id: `${prefix}inner-a`, activeTabId: `${prefix}other-i`,
                tabs: [
                  tab(`${prefix}other-i`, "sk-c"),
                  opts.iaFloats
                    ? ({ ...iaWithFloats(), id: `${prefix}ia` } as unknown as TabInstance)
                    : tab(`${prefix}ia`, "sk-a", "Inner A"),
                  tab(`${prefix}ib`, "sk-b", "Inner B"),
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

/** 单层内部布局（不回归对照）：win-group → host-tab(layout: inner-a[other-i, ia]) + plain。 */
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

/**
 * floats 内层对照（票 42 语义，不回归）：
 *   outer-g → host-tab（floats: fg-1 → fg-1-group[ ft-host（带 layout: inner-a[ia]）]）
 *   `inner-a` 的 owner 应是带 floats 的外层标签（host-tab / outer-g），不是 float 里的 ft-host。
 */
function floatsInnerLayoutTree(): LayoutNode {
  const hostTab = {
    id: "host-tab", panelId: "host", title: "Host",
    floats: [{
      type: "floating", id: "fg-1", x: 10, y: 10, width: 300, height: 200, zIndex: 10,
      group: {
        type: "group", id: "fg-1-group", activeTabId: "ft-host",
        tabs: [{
          id: "ft-host", panelId: "sk-c", title: "FT",
          layout: {
            type: "group", id: "inner-a", activeTabId: "ft-ia",
            tabs: [tab("ft-ia", "sk-a", "A")],
          },
        }],
      },
    } as TabFloatingWindow],
  } as unknown as TabInstance;
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{ type: "group", id: "outer-g", activeTabId: "host-tab", tabs: [hostTab] }],
  } as LayoutNode;
}

/**
 * 单层 layout 里标签带 floats（Batch 32 / 票 67 形状，票 78 不回归对照）：
 *   outer-g → host-tab(layout: inner-a[ ia(sk-a) 带 floats[fg-1(minimized)] → fg-1-group[ft-other, ft-target=sk-b] ]) + other-tab
 */
function nestedFloatInSingleLayoutTree(): LayoutNode {
  const iaTab = {
    id: "ia", panelId: "sk-a", title: "Inner A",
    floats: [{
      type: "floating", id: "fg-1", x: 10, y: 10, width: 300, height: 200, zIndex: 10,
      minimized: true,
      group: {
        type: "group", id: "fg-1-group", activeTabId: "ft-other",
        tabs: [tab("ft-other", "sk-c", "FT Other"), tab("ft-target", "sk-b", "FT Target")],
      },
    } as TabFloatingWindow],
  } as unknown as TabInstance;
  const hostTab = {
    id: "host-tab", panelId: "host", title: "Host",
    layout: {
      type: "group", id: "inner-a", activeTabId: "ia", tabs: [iaTab],
    },
  } as unknown as TabInstance;
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "outer-g", activeTabId: "other-tab",
      tabs: [hostTab, tab("other-tab", "other", "Other")],
    }],
  } as LayoutNode;
}

/** 主树对照（双层嵌套）：root → win-group（同窗口形状）。 */
function mainTreeLayout(opts: { titleSource?: string; iaFloats?: boolean } = {}): LayoutNode {
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [layoutTabGroup("", opts)],
  } as LayoutNode;
}

const createdFloatingIds: string[] = [];
const createdLabels: string[] = [];

function makeFloating(
  groupFactory: (p: string) => TabGroup = layoutTabGroup,
  prefix = "",
): string {
  const id = addFloatingPanel(groupFactory(prefix), 40, 40, 600, 400);
  createdFloatingIds.push(id);
  return id;
}

/** 通过 restoreLayout 造原生窗口（tauriWindows[] 持久化形状）。 */
function makeTauriWindow(
  layoutPrefix = "tw-",
  groupFactory: (p: string) => TabGroup = layoutTabGroup,
): string {
  const label = `b37-tw-${crypto.randomUUID().slice(0, 8)}`;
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
//  票 77 — findOwnerOfInnerGroup 嵌套 tab.layout 时返回最近宿主
// ════════════════════════════════════════════════════════════════════════

describe("票 77 — findOwnerOfInnerGroup 嵌套 tab.layout 返回最近宿主", () => {
  it("主树双层嵌套 → findOwnerOfInnerGroupAnyRoot('inner-a') = { mid-g, ih }；('mid-g') = { win-group, host-tab }", () => {
    setTree(mainTreeLayout());

    expect(findOwnerOfInnerGroupAnyRoot("inner-a")).toEqual({ groupId: "mid-g", tabId: "ih" });
    expect(findOwnerOfInnerGroupAnyRoot("mid-g")).toEqual({ groupId: "win-group", tabId: "host-tab" });
  });

  it("浮窗双层嵌套 → 同款（tw- 前缀）", () => {
    makeFloating(layoutTabGroup, "tw-");

    expect(findOwnerOfInnerGroupAnyRoot("tw-inner-a")).toEqual({ groupId: "tw-mid-g", tabId: "tw-ih" });
    expect(findOwnerOfInnerGroupAnyRoot("tw-mid-g")).toEqual({ groupId: "tw-win-group", tabId: "tw-host-tab" });
  });

  it("原生窗口双层嵌套 → 同款", () => {
    makeTauriWindow();

    expect(findOwnerOfInnerGroupAnyRoot("tw-inner-a")).toEqual({ groupId: "tw-mid-g", tabId: "tw-ih" });
    expect(findOwnerOfInnerGroupAnyRoot("tw-mid-g")).toEqual({ groupId: "tw-win-group", tabId: "tw-host-tab" });
  });

  it("单层对照 → 仍 { outer-g, host-tab }（不回归）", () => {
    setTree({
      type: "split", id: "root", direction: "horizontal", sizes: [100],
      children: [singleLayoutTabGroup("")],
    } as LayoutNode);

    expect(findOwnerOfInnerGroupAnyRoot("inner-a")).toEqual({ groupId: "win-group", tabId: "host-tab" });
  });

  // Batch 42 / 票 86（方案 A）：floats 内层 layout 归最近宿主（floats 里带 layout 的 ft-host），
  // 与 Batch 37 的 `tab.layout` 分支同语义 —— 不再归带 floats 的外层标签 host-tab。
  it("floats 内层对照 → 最近宿主 { fg-1-group, ft-host }（Batch 42 方案 A）", () => {
    setTree(floatsInnerLayoutTree());

    expect(findOwnerOfInnerGroupAnyRoot("inner-a")).toEqual({ groupId: "fg-1-group", tabId: "ft-host" });
  });

  it("主树 ih.titleSource='active' + setActiveTab('inner-a','ib') → ih.title = sk-b registry 标题、icon 同步；外层 host-tab 不变", () => {
    setTree(mainTreeLayout({ titleSource: "active" }));

    setActiveTab("inner-a", "ib");

    const tree = getTree();
    const midG = findGroup(tree, "mid-g")!;
    const ih = midG.tabs.find((t) => t.id === "ih")!;
    expect(ih.title).toBe(SK_B_TITLE);
    expect(ih.icon).toBe("svg:icon-b");
    const hostTab = findGroup(tree, "win-group")!.tabs.find((t) => t.id === "host-tab")!;
    // 外层 host-tab 没有 titleSource → 仍保留自己的面板标题（不被错写到内层镜像）
    expect(hostTab.title).toBe("Host");
  });

  it("浮窗同款 → ih.title = sk-b registry 标题、外层 host-tab 不变", () => {
    const fpId = makeFloating((p) => layoutTabGroup(p, { titleSource: "active" }));

    setActiveTab("inner-a", "ib");

    const midG = floatingGroup(fpId, "mid-g");
    const ih = midG.tabs.find((t) => t.id === "ih")!;
    expect(ih.title).toBe(SK_B_TITLE);
    expect(ih.icon).toBe("svg:icon-b");
    const hostTab = floatingGroup(fpId, "win-group").tabs.find((t) => t.id === "host-tab")!;
    expect(hostTab.title).toBe("Host");
  });

  it("对照：单层 host-tab.titleSource='active' → setActiveTab('inner-a','inner-b') 镜像不回归", () => {
    const singleTree = {
      type: "split", id: "root", direction: "horizontal", sizes: [100],
      children: [{
        type: "group", id: "win-group", activeTabId: "plain",
        tabs: [
          {
            id: "host-tab", panelId: "host", title: "Host", titleSource: "active",
            layout: {
              type: "group", id: "inner-a", activeTabId: "inner-a1",
              tabs: [tab("inner-a1", "sk-a", "A"), tab("inner-b", "sk-b", "B")],
            },
          },
          tab("plain", "other", "Plain"),
        ],
      }],
    } as unknown as LayoutNode;
    setTree(singleTree);

    setActiveTab("inner-a", "inner-b");

    const hostTab = findGroup(getTree(), "win-group")!.tabs.find((t) => t.id === "host-tab")!;
    expect(hostTab.title).toBe(SK_B_TITLE);
    expect(hostTab.icon).toBe("svg:icon-b");
  });

  it("floats 对照组：带 floats 的宿主（无 layout）仍按票 42 语义走 floats 内层 layout 镜像", () => {
    // outer-g → host-tab.floats[fg-1] → fg-1-group → ft-host(titleSource:'active', layout: inner-a[ia, ib])
    setTree({
      type: "split", id: "root", direction: "horizontal", sizes: [100],
      children: [{
        type: "group", id: "outer-g", activeTabId: "host-tab",
        tabs: [{
          id: "host-tab", panelId: "host", title: "Host",
          floats: [{
            type: "floating", id: "fg-1", x: 10, y: 10, width: 300, height: 200, zIndex: 10,
            group: {
              type: "group", id: "fg-1-group", activeTabId: "ft-host",
              tabs: [{
                id: "ft-host", panelId: "sk-c", title: "FT", titleSource: "active",
                layout: {
                  type: "group", id: "inner-a", activeTabId: "ia",
                  tabs: [tab("ia", "sk-a", "A"), tab("ib", "sk-b", "B")],
                },
              }],
            },
          } as TabFloatingWindow],
        } as unknown as TabInstance],
      }],
    } as unknown as LayoutNode);

    setActiveTab("inner-a", "ib");

    const hostTab = findGroup(getTree(), "outer-g")!.tabs.find((t) => t.id === "host-tab")!;
    const ftHost = findGroup((hostTab.floats![0].group as unknown as LayoutNode), "fg-1-group")!
      .tabs.find((t) => t.id === "ft-host")!;
    expect(ftHost.title).toBe(SK_B_TITLE);
    // 外层 host-tab 没有 titleSource → 不被镜像
    expect(hostTab.title).toBe("Host");
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 78 — 嵌套 tab.layout 里标签带 floats 时激活链不跳中间层
// ════════════════════════════════════════════════════════════════════════

describe("票 78 — 嵌套 tab.layout + 内层 floats 激活链补上中间层", () => {
  it("主树同形状 → activatePanel('sk-b') 走 revealOuterChain：win-group=host-tab、mid-g=ih；float 由 revealTabFloat 展开", () => {
    setTree(mainTreeLayout({ iaFloats: true }));

    expect(activatePanel("sk-b")).toBe(true);

    const tree = getTree();
    // 票 77 带动：owner 链补上 mid-g → revealOuterChain 把中间层也切到 ih
    expect(findGroup(tree, "win-group")!.activeTabId).toBe("host-tab");
    expect(findGroup(tree, "mid-g")!.activeTabId).toBe("ih");
    const innerA = findGroup(tree, "inner-a")!;
    const ia = innerA.tabs.find((t) => t.id === "ia")!;
    expect(ia.floats![0].minimized).toBeUndefined();
    const floatGroup = ia.floats![0].group as unknown as LayoutNode;
    expect(findGroup(floatGroup, "fg-1-group")!.activeTabId).toBe("ft-target");
  });

  it("浮窗同形状 → win-group=host-tab、mid-g=ih；float 展开且 fg-1-group=ft-target", () => {
    const fpId = makeFloating((p) => layoutTabGroup(p, { iaFloats: true }));

    expect(activatePanel("sk-b")).toBe(true);

    expect(floatingGroup(fpId, "win-group").activeTabId).toBe("host-tab");
    expect(floatingGroup(fpId, "mid-g").activeTabId).toBe("ih");
    const innerA = floatingGroup(fpId, "inner-a");
    const ia = innerA.tabs.find((t) => t.id === "ia")!;
    expect(ia.floats![0].minimized).toBeUndefined();
    const floatGroup = ia.floats![0].group as unknown as LayoutNode;
    expect(findGroup(floatGroup, "fg-1-group")!.activeTabId).toBe("ft-target");
  });

  it("对照单层 layout 里标签带 floats（Batch 32 / 票 67 形状）→ 激活不回归", () => {
    setTree(nestedFloatInSingleLayoutTree());

    expect(activatePanel("sk-b")).toBe(true);

    const tree = getTree();
    expect(findGroup(tree, "outer-g")!.activeTabId).toBe("host-tab");
    const innerA = findGroup(tree, "inner-a")!;
    expect(innerA.activeTabId).toBe("ia");
    const ia = innerA.tabs.find((t) => t.id === "ia")!;
    expect(ia.floats![0].minimized).toBeUndefined();
    const floatGroup = ia.floats![0].group as unknown as LayoutNode;
    expect(findGroup(floatGroup, "fg-1-group")!.activeTabId).toBe("ft-target");
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 79 — 隐藏中间层（mid-g）时 hidden 判据不漏判
// ════════════════════════════════════════════════════════════════════════

describe("票 79 — 隐藏中间层 mid-g 时 floats 目标 hidden 判据不漏", () => {
  it("主树同形状 → hideGroup('mid-g') 后 sk-b hidden=true、isPanelOpenInTree=false、label 含「隐藏」", () => {
    setTree(mainTreeLayout({ iaFloats: true }));

    hideGroup("mid-g");

    const loc = findPanelLocation("sk-b")!;
    expect(loc.hidden).toBe(true);
    expect(isPanelOpenInTree("sk-b")).toBe(false);
    expect(panelLocationLabel(loc)).toContain("（隐藏）");
  });

  it("未隐藏 → hidden=false、label 不含「隐藏」（不回归）", () => {
    setTree(mainTreeLayout({ iaFloats: true }));

    const loc = findPanelLocation("sk-b")!;
    expect(loc.hidden).toBe(false);
    expect(isPanelOpenInTree("sk-b")).toBe(true);
    expect(panelLocationLabel(loc)).not.toContain("隐藏");
  });

  it("隐藏 inner-a 本身 → 仍 hidden（Batch 33 场景不回归）", () => {
    setTree(mainTreeLayout({ iaFloats: true }));

    hideGroup("inner-a");

    const loc = findPanelLocation("sk-b")!;
    expect(loc.hidden).toBe(true);
  });

  it("浮窗同形状 → hideGroup('mid-g') 后 sk-b hidden=true、label 含「隐藏」", () => {
    makeFloating((p) => layoutTabGroup(p, { iaFloats: true }));

    hideGroup("mid-g");

    const loc = findPanelLocation("sk-b")!;
    expect(loc.where).toBe("floating");
    expect(loc.hidden).toBe(true);
    expect(panelLocationLabel(loc)).toContain("（隐藏）");
  });
});
