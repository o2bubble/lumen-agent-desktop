// ── Batch 19 / 票 49 + 50：tab.floats 里的标签再带 tab.layout（双层嵌套）的定位 / 关闭 / 激活 ──
//
// 背景（已实测）：`tab.floats[].group` 是独立外层作用域（Batch 18 / 票 47），但
// 「floats 里的标签再带 `tab.layout`」时 `locateAllTabsInTree` / `findAllTabHitsInGroup`
// 的 floats 分支 `yield { ...inner, outerTabId: t.id, outerGroupId: root.id, tabFloatId: fp.id }`
// 覆盖了 `inner` 自带的 `outerTabId/outerGroupId`（内层 layout 宿主 `ft-host/fg-1-group`）
// → findPanelLocation 丢层：close 找不到 tag（no-op）、activate 浮窗 group 仍停在 ft-other。
//
// 修复点（store 侧，票 49 树内 / 票 50 浮窗+原生窗口）：
//  · LocatedTab / PanelLocation 加 `floatHostTabId` / `floatHostGroupId`（= 带 floats 的宿主标签/
//    组）；`outerTabId/outerGroupId` 保留为内层 layout 宿主（`ft-host/fg-1-group`）。
//  · 直命中 float group 的标签：**旧形状不变**（无 floatHostTabId）。
//  · revealTreeLocation / activateLocation（floating/tauri）/ handlePanelDataUpdate 按层激活。
//  · closePanelLocation → closeTabFloatPanel 命中内层 layout 时按内层组摘（不关 float）。
//
// 验收见 .scratch/layout-system-fixes/issues/49,50 与 spec.md 的 Batch 19 节。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  resetLayout, getTree, setTree, findGroup, addFloatingPanel, getFloatingPanels,
  findPanelLocation, findAllPanelLocations, isPanelOpenInTree, activatePanel,
  activatePanelLocation, activateTabByPanelId, closePanelLocation, panelLocationLabel,
  getTauriWindows, removeTauriWindow, removeFloatingPanel, handlePanelDataUpdate,
  cancelAutoCollapse, setNativeWindowCloserForTest, restoreLayout,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";
import type { LayoutNode, TabGroup, TabInstance } from "../types/layout";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: () => new Promise(() => {}),
}));

const PANEL_IDS = ["host", "sk-a", "sk-b", "sk-c", "sk-d", "ft-host-p", "ft-other-p", "other"] as const;

function ensurePanels() {
  for (const id of PANEL_IDS) {
    if (!getPanel(id)) {
      registerPanel({
        id, title: id, icon: "default", defaultView: "main",
        views: [{ id: "main", title: id, render: () => null }],
      });
    }
  }
}

const titleOf = (id: string) =>
  ({ host: "HostTitle", "sk-a": "SK A", "sk-b": "SK B", "sk-c": "SK C", "sk-d": "SK D",
     "ft-host-p": "FT", "ft-other-p": "FT Other", other: "Other" } as Record<string, string>)[id] ?? id;
const tab = (id: string, panelId: string, title = titleOf(panelId)): TabInstance => ({ id, panelId, title });

/**
 * 浮窗内层宿主 `ft-host` 的 `tab.layout`：
 *   inner-split → inner-a(ia=sk-a, ia2=sk-c) | inner-b(ib=sk-b)
 */
function ftHostLayout(opts: { collapseInnerA?: boolean } = {}): LayoutNode {
  return {
    type: "split", id: "inner-split", direction: "horizontal", sizes: [50, 50],
    children: [
      {
        type: "group", id: "inner-a", activeTabId: "ia",
        tabs: [tab("ia", "sk-a", "A"), tab("ia2", "sk-c", "C")],
        ...(opts.collapseInnerA ? { visibility: "collapsed" as const, autoExpandOnUpdate: true as const } : {}),
      } as TabGroup,
      {
        type: "group", id: "inner-b", activeTabId: "ib",
        tabs: [tab("ib", "sk-b", "B")],
      } as TabGroup,
    ],
  };
}

/** `host-tab`（带 floats → fg-1 → fg-1-group: ft-host(带 layout) + ft-other）。 */
function hostTabWithNestedFloat(opts: { layout?: LayoutNode } = {}): TabInstance {
  return {
    id: "host-tab", panelId: "host", title: titleOf("host"),
    floats: [{
      type: "floating", id: "fg-1",
      x: 30, y: 40, width: 300, height: 200, zIndex: 10,
      group: {
        type: "group", id: "fg-1-group", activeTabId: "ft-other", // 停在别的标签上（实测点）
        tabs: [
          { id: "ft-host", panelId: "ft-host-p", title: "FT", layout: opts.layout ?? ftHostLayout() },
          { id: "ft-other", panelId: "ft-other-p", title: "FT Other" },
        ],
      },
    }],
  } as unknown as TabInstance;
}

/**
 * 主树：outer-g → host-tab(带 floats → fg-1 → ft-host.layout: inner-a | inner-b) + plain(other)。
 * `sk-a` 只在 floats 内层 layout 里（主树别处没有）。
 */
function nestedFloatTree(opts: { layout?: LayoutNode } = {}): LayoutNode {
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "outer-g", activeTabId: "host-tab",
      tabs: [
        hostTabWithNestedFloat(opts),
        tab("plain", "other", "Plain"),
      ],
    }],
  };
}

/** 浮窗（addFloatingPanel）里的同类结构：float-group → host-tab(带 floats) + plain-tab。 */
function floatingGroupWithNestedLayout() {
  return {
    type: "group" as const, id: "float-group", activeTabId: "plain-tab", // 停在别的标签上
    tabs: [
      hostTabWithNestedFloat(),
      tab("plain-tab", "other", "Plain"),
    ] as any[],
  };
}

/** 原生窗口里的同类结构：tw-group → host-tab(带 floats) + plain-tab。 */
function tauriGroupWithNestedLayout() {
  return {
    type: "group" as const, id: "tw-group", activeTabId: "plain-tab", // 停在别的标签上
    tabs: [
      hostTabWithNestedFloat(),
      tab("plain-tab", "other", "Plain"),
    ] as any[],
  };
}

const createdFloatingIds: string[] = [];
const createdLabels: string[] = [];

function makeFloating(): string {
  const id = addFloatingPanel(floatingGroupWithNestedLayout(), 40, 40, 600, 400);
  createdFloatingIds.push(id);
  return id;
}

/** 通过 restoreLayout 造原生窗口（tauriWindows[] 持久化形状）。 */
function makeTauri(): string {
  const label = `float-b19-${crypto.randomUUID().slice(0, 8)}`;
  createdLabels.push(label);
  const group = tauriGroupWithNestedLayout();
  // tauriWindows 在 resetLayout 里不清（历史行为）→ 用 restoreLayout 替换成只有这一个窗口
  restoreLayout({
    version: 2,
    tree: { type: "group", id: "main-group", tabs: [], activeTabId: null },
    floatingPanels: [],
    tauriWindows: [{ type: "tauri", id: "tw1", label, x: 100, y: 100, width: 500, height: 400, group }],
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
  cancelAutoCollapse("inner-b");
});

// ════════════════════════════════════════════════════════════════════════
//  票 49 — 主树：floats 里的标签再带 tab.layout
// ════════════════════════════════════════════════════════════════════════

describe("票 49 — findPanelLocation 保留内层 outer + 浮窗宿主层（主树）", () => {
  beforeEach(() => {
    setTree(nestedFloatTree());
  });

  it("findPanelLocation('sk-a') → outerTabId=ft-host / outerGroupId=fg-1-group / floatHost*, groupId=inner-a, tabId=ia", () => {
    const loc = findPanelLocation("sk-a");
    expect(loc).not.toBeNull();
    expect(loc!.where).toBe("tree");
    if (loc!.where !== "tree") throw new Error("expected tree");
    expect(loc!.outerTabId).toBe("ft-host");
    expect(loc!.outerGroupId).toBe("fg-1-group");
    expect(loc!.tabFloatId).toBe("fg-1");
    expect(loc!.floatHostTabId).toBe("host-tab");
    expect(loc!.floatHostGroupId).toBe("outer-g");
    expect(loc!.groupId).toBe("inner-a");
    expect(loc!.tabId).toBe("ia");
    expect(loc!.hidden).toBe(false);
  });

  it("findAllPanelLocations 含该命中；isPanelOpenInTree 为 true", () => {
    const locs = findAllPanelLocations("sk-a");
    expect(locs).toHaveLength(1);
    if (locs[0].where !== "tree") throw new Error("expected tree");
    expect(locs[0].floatHostTabId).toBe("host-tab");
    expect(isPanelOpenInTree("sk-a")).toBe(true);
  });

  it("panelLocationLabel(loc) 含 FT、A、浮窗且不抛", () => {
    const loc = findPanelLocation("sk-a")!;
    let label = "";
    expect(() => { label = panelLocationLabel(loc); }).not.toThrow();
    expect(label).toContain("FT");
    expect(label).toContain("A");
    expect(label).toContain("浮窗");
  });

  it("floatHostGroupId 隐藏（outer-g.visibility=hidden）→ hidden=true、isPanelOpenInTree=false", () => {
    const t = getTree() as any;
    t.children[0].visibility = "hidden";
    setTree(t);
    const loc = findPanelLocation("sk-a")!;
    expect(loc.hidden).toBe(true);
    expect(isPanelOpenInTree("sk-a")).toBe(false);
  });
});

describe("票 49 — closePanelLocation（主树，floats 内层 layout）按内层组摘", () => {
  beforeEach(() => {
    setTree(nestedFloatTree());
  });

  it("closePanelLocation(loc) → inner-a.tabs=['ia2']，fg-1 / ft-host / ft-other 仍在", () => {
    const loc = findPanelLocation("sk-a")!;
    closePanelLocation(loc);
    expect(findGroup(getTree(), "inner-a")!.tabs.map((t) => t.id)).toEqual(["ia2"]);
    const host = findGroup(getTree(), "outer-g")!.tabs.find((t) => t.id === "host-tab")!;
    const float = host.floats!.find((f) => f.id === "fg-1")!;
    expect(float).toBeTruthy();
    expect(float.group.tabs.map((t) => t.id)).toEqual(["ft-host", "ft-other"]);
    const ftHost = float.group.tabs.find((t) => t.id === "ft-host")!;
    expect(ftHost.layout).toBeTruthy();
    // 主树外层标签 / 另一列都没动
    expect(findGroup(getTree(), "outer-g")!.tabs.map((t) => t.id)).toEqual(["host-tab", "plain"]);
    expect(findGroup(getTree(), "inner-b")!.tabs.map((t) => t.id)).toEqual(["ib"]);
  });

  it("内层组最后一个标签关掉后不关 float（removeTab 对 inner-a 放行：既有的「3 ≠ 1」行为）", () => {
    // 先关 ia（inner-a → ['ia2']），再关 ia2（inner-a 空）。
    // getInnerLayoutTabCount('inner-a','ia') = 3（内层布局的标签总数，>1）→ removeTab 自己放行；
    // 关键是 closeTabFloatPanel 的 floatHostTabId 分支只摘内层组、不碰 fg-1 / ft-host / ft-other。
    const loc = findPanelLocation("sk-a")!;
    closePanelLocation(loc);
    const loc2 = findPanelLocation("sk-c")!;
    expect(loc2.tabFloatId).toBe("fg-1");
    expect(loc2.floatHostTabId).toBe("host-tab");
    closePanelLocation(loc2);
    expect(findGroup(getTree(), "inner-a")!.tabs.map((t) => t.id)).toEqual([]);
    const host = findGroup(getTree(), "outer-g")!.tabs.find((t) => t.id === "host-tab")!;
    const float = host.floats!.find((f) => f.id === "fg-1")!;
    expect(float.group.tabs.map((t) => t.id)).toEqual(["ft-host", "ft-other"]);
    expect(float.group.tabs.find((t) => t.id === "ft-host")!.layout).toBeTruthy();
    expect(findGroup(getTree(), "inner-b")!.tabs.map((t) => t.id)).toEqual(["ib"]);
    expect(isPanelOpenInTree("sk-c")).toBe(false);
  });
});

describe("票 49 — activatePanel / activatePanelLocation（主树，floats 内层 layout 按层序激活）", () => {
  it("激活后 outer-g=host-tab、fg-1-group=ft-host、inner-a=ia", () => {
    setTree(nestedFloatTree());
    const t = getTree() as any;
    // 外层组也停在别的标签上
    t.children[0].activeTabId = "plain";
    setTree(t);

    const loc = findPanelLocation("sk-a")!;
    activatePanelLocation(loc);
    expect(findGroup(getTree(), "outer-g")!.activeTabId).toBe("host-tab");
    const host = findGroup(getTree(), "outer-g")!.tabs.find((x) => x.id === "host-tab")!;
    const fg1 = host.floats!.find((f) => f.id === "fg-1")!;
    expect((fg1.group as TabGroup).activeTabId).toBe("ft-host");
    expect(findGroup(getTree(), "inner-a")!.activeTabId).toBe("ia");
  });

  it("activatePanel('sk-a') → 同序激活（走 onReveal → revealTreeLocation）", () => {
    setTree(nestedFloatTree());
    const t = getTree() as any;
    t.children[0].activeTabId = "plain";
    t.children[0].tabs[0].floats[0].group.activeTabId = "ft-other";
    setTree(t);

    expect(activatePanel("sk-a")).toBe(true);
    expect(findGroup(getTree(), "outer-g")!.activeTabId).toBe("host-tab");
    const host = findGroup(getTree(), "outer-g")!.tabs.find((x) => x.id === "host-tab")!;
    expect((host.floats![0].group as TabGroup).activeTabId).toBe("ft-host");
    expect(findGroup(getTree(), "inner-a")!.activeTabId).toBe("ia");
  });

  it("activateTabByPanelId('sk-a') → 返回 true 且两层激活（Batch 15 走 findPanelLocation + activatePanelLocation）", () => {
    setTree(nestedFloatTree());
    expect(activateTabByPanelId("sk-a")).toBe(true);
    expect(findGroup(getTree(), "outer-g")!.activeTabId).toBe("host-tab");
    const host = findGroup(getTree(), "outer-g")!.tabs.find((x) => x.id === "host-tab")!;
    expect((host.floats![0].group as TabGroup).activeTabId).toBe("ft-host");
    expect(findGroup(getTree(), "inner-a")!.activeTabId).toBe("ia");
  });
});

describe("票 49 — handlePanelDataUpdate（floats 内层 autoExpandOnUpdate 折叠组）", () => {
  it("命中折叠的内层组 → 返回 true、展开、两层宿主激活", () => {
    setTree(nestedFloatTree({ layout: ftHostLayout({ collapseInnerA: true }) }));
    const t = getTree() as any;
    t.children[0].activeTabId = "plain";
    t.children[0].tabs[0].floats[0].group.activeTabId = "ft-other";
    setTree(t);

    expect(handlePanelDataUpdate("sk-a")).toBe(true);
    expect(findGroup(getTree(), "outer-g")!.activeTabId).toBe("host-tab");
    const host = findGroup(getTree(), "outer-g")!.tabs.find((x) => x.id === "host-tab")!;
    expect((host.floats![0].group as TabGroup).activeTabId).toBe("ft-host");
    const inner = findGroup(getTree(), "inner-a")!;
    expect((inner.visibility || "expanded")).toBe("expanded");
    expect(inner.activeTabId).toBe("ia");
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 50 — 浮窗（addFloatingPanel）
// ════════════════════════════════════════════════════════════════════════

describe("票 50 — 浮窗里「标签带 floats + float 内标签带 layout」", () => {
  it("findPanelLocation('sk-a') → where floating + outer=ft-host/fg-1-group + innerGroupId=inner-a + floatHost*=host-tab/float-group", () => {
    const fpId = makeFloating();
    const loc = findPanelLocation("sk-a");
    expect(loc).not.toBeNull();
    expect(loc!.where).toBe("floating");
    if (loc!.where !== "floating") throw new Error("expected floating");
    expect(loc!.floatingId).toBe(fpId);
    expect(loc!.outerTabId).toBe("ft-host");
    expect(loc!.outerGroupId).toBe("fg-1-group");
    expect(loc!.innerGroupId).toBe("inner-a");
    expect(loc!.floatHostTabId).toBe("host-tab");
    expect(loc!.floatHostGroupId).toBe("float-group");
    expect(loc!.tabFloatId).toBe("fg-1");
    expect(loc!.tabId).toBe("ia");
    // findAllPanelLocations / isPanelOpenInTree 正确
    expect(findAllPanelLocations("sk-a")).toHaveLength(1);
    expect(isPanelOpenInTree("sk-a")).toBe(true);
  });

  it("activatePanel('sk-a') → 浮窗 group=host-tab、fg-1-group=ft-host、inner-a=ia", () => {
    const fpId = makeFloating();
    expect(activatePanel("sk-a")).toBe(true);
    const fp = getFloatingPanels().find((f) => f.id === fpId)!;
    expect(fp.group.activeTabId).toBe("host-tab");
    const host = fp.group.tabs.find((t) => t.id === "host-tab")!;
    const fg1 = host.floats!.find((f) => f.id === "fg-1")!;
    expect((fg1.group as TabGroup).activeTabId).toBe("ft-host");
    expect(findGroupAny(fp.group as LayoutNode, "inner-a")!.activeTabId).toBe("ia");
  });

  it("activateTabByPanelId('sk-a') → 返回 true 且同序激活", () => {
    const fpId = makeFloating();
    expect(activateTabByPanelId("sk-a")).toBe(true);
    const fp = getFloatingPanels().find((f) => f.id === fpId)!;
    expect(fp.group.activeTabId).toBe("host-tab");
    const host = fp.group.tabs.find((t) => t.id === "host-tab")!;
    expect((host.floats![0].group as TabGroup).activeTabId).toBe("ft-host");
    expect(findGroupAny(fp.group as LayoutNode, "inner-a")!.activeTabId).toBe("ia");
  });

  it("closePanelLocation(loc) → 摘掉 inner-a 里的 ia 而不关浮窗", () => {
    const fpId = makeFloating();
    const loc = findPanelLocation("sk-a")!;
    closePanelLocation(loc);
    const fp = getFloatingPanels().find((f) => f.id === fpId);
    expect(fp, "浮窗不该被关掉").toBeTruthy();
    expect(fp!.group.tabs.map((t) => t.id)).toEqual(["host-tab", "plain-tab"]);
    const host = fp!.group.tabs.find((t) => t.id === "host-tab")!;
    expect(host.floats!.find((f) => f.id === "fg-1")).toBeTruthy();
    expect(findGroupAny(fp!.group as LayoutNode, "inner-a")!.tabs.map((t) => t.id)).toEqual(["ia2"]);
  });

  it("panelLocationLabel(loc) 含 浮窗、FT、A 且不抛", () => {
    makeFloating();
    const loc = findPanelLocation("sk-a")!;
    let label = "";
    expect(() => { label = panelLocationLabel(loc); }).not.toThrow();
    expect(label).toContain("浮窗");
    expect(label).toContain("FT");
    expect(label).toContain("A");
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 50 — 原生窗口（tauriWindows / restoreLayout）
// ════════════════════════════════════════════════════════════════════════

describe("票 50 — 原生窗口里同类结构", () => {
  it("findPanelLocation('sk-a') → where tauri + floatHostTabId=host-tab + 内层 outer", () => {
    const label = makeTauri();
    const loc = findPanelLocation("sk-a");
    expect(loc).not.toBeNull();
    expect(loc!.where).toBe("tauri");
    if (loc!.where !== "tauri") throw new Error("expected tauri");
    expect(loc!.label).toBe(label);
    expect(loc!.outerTabId).toBe("ft-host");
    expect(loc!.outerGroupId).toBe("fg-1-group");
    expect(loc!.innerGroupId).toBe("inner-a");
    expect(loc!.floatHostTabId).toBe("host-tab");
    expect(loc!.floatHostGroupId).toBe("tw-group");
    expect(loc!.tabFloatId).toBe("fg-1");
  });

  it("activatePanel('sk-a') → 窗口外层组切到 host-tab、fg-1-group=ft-host、inner-a=ia", () => {
    const label = makeTauri();
    expect(activatePanel("sk-a")).toBe(true);
    const tw = getTauriWindows().find((w) => w.label === label)!;
    expect(tw.group.activeTabId).toBe("host-tab");
    const host = tw.group.tabs.find((t) => t.id === "host-tab")!;
    expect((host.floats![0].group as TabGroup).activeTabId).toBe("ft-host");
    expect(findGroupAny(tw.group as LayoutNode, "inner-a")!.activeTabId).toBe("ia");
  });

  it("closePanelLocation → 只摘内层 ia，原生窗口仍在", () => {
    const label = makeTauri();
    const loc = findPanelLocation("sk-a")!;
    closePanelLocation(loc);
    const tw = getTauriWindows().find((w) => w.label === label);
    expect(tw, "原生窗口不该被关掉").toBeTruthy();
    expect(findGroupAny(tw!.group as LayoutNode, "inner-a")!.tabs.map((t) => t.id)).toEqual(["ia2"]);
    expect(tw!.group.tabs.map((t) => t.id)).toEqual(["host-tab", "plain-tab"]);
  });

  it("panelLocationLabel(loc) 含 独立窗口 前缀、› 与目标，且不抛", () => {
    // 注：restoreLayout 的 refreshTitles 会用 registry 标题（id）刷新 tab.title（既有行为）
    // → 这里断言前缀/分隔符/目标 id，不绑死 title 文案。
    makeTauri();
    const loc = findPanelLocation("sk-a")!;
    let label = "";
    expect(() => { label = panelLocationLabel(loc); }).not.toThrow();
    expect(label).toContain("独立窗口");
    expect(label).toContain("›");
    expect(label).toContain("ft-host-p");
    expect(label).toContain("sk-a");
  });
});

// ════════════════════════════════════════════════════════════════════════
//  回归：直命中 float（无 layout）的形状不变
// ════════════════════════════════════════════════════════════════════════

describe("票 49/50 回归 — 直命中 float group 的标签（无 floatHostTabId）", () => {
  it("主树直命中 → outerTabId=host-tab / outerGroupId=outer-g / 无 floatHostTabId", () => {
    setTree({
      type: "split", id: "root", direction: "horizontal", sizes: [100],
      children: [{
        type: "group", id: "outer-g", activeTabId: "host-tab",
        tabs: [{
          id: "host-tab", panelId: "host", title: "HostTitle",
          floats: [{
            type: "floating", id: "fg-1", x: 30, y: 40, width: 300, height: 200, zIndex: 10,
            group: {
              type: "group", id: "fg-1-group", activeTabId: "ft-c",
              tabs: [tab("ft-c", "sk-c", "SK C")],
            },
          }],
        }],
      }],
    } as any);
    const loc = findPanelLocation("sk-c")!;
    expect(loc.where).toBe("tree");
    if (loc.where !== "tree") throw new Error("expected tree");
    expect(loc.tabFloatId).toBe("fg-1");
    expect(loc.outerTabId).toBe("host-tab");
    expect(loc.outerGroupId).toBe("outer-g");
    expect("floatHostTabId" in loc).toBe(false);
    expect(loc.groupId).toBe("fg-1-group");
    expect(loc.tabId).toBe("ft-c");
    // 关闭直命中：单标签 → 整 float 摘掉（旧行为）
    closePanelLocation(loc);
    const host = findGroup(getTree(), "outer-g")!.tabs[0];
    expect(host.floats ?? []).toHaveLength(0);
  });

  it("浮窗直命中 → outerTabId=host-tab / innerGroupId=fg-1-group / 无 floatHostTabId", () => {
    const fpId = addFloatingPanel({
      type: "group", id: "fg-1-group", activeTabId: "host-tab",
      tabs: [{
        id: "host-tab", panelId: "host", title: "HostTitle",
        floats: [{
          type: "floating", id: "fg-1", x: 30, y: 40, width: 300, height: 200, zIndex: 10,
          group: { type: "group", id: "nfg-group", activeTabId: "ft-c", tabs: [tab("ft-c", "sk-c", "SK C")] },
        }],
      }],
    } as any, 40, 40, 600, 400);
    createdFloatingIds.push(fpId);
    const loc = findPanelLocation("sk-c")!;
    expect(loc.where).toBe("floating");
    if (loc.where !== "floating") throw new Error("expected floating");
    expect(loc.tabFloatId).toBe("fg-1");
    expect(loc.outerTabId).toBe("host-tab");
    expect(loc.innerGroupId).toBe("nfg-group");
    expect("floatHostTabId" in loc).toBe(false);
  });
});

function findGroupAny(root: LayoutNode, id: string): TabGroup | null {
  return findGroup(root, id);
}