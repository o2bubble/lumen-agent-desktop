// ── Batch 14 / 票 36：findPanelLocation / findAllPanelLocations / 激活 / 关闭 要查 tab.floats ──
//
// 背景（已实测）：`locateAllTabsInTree` 与 `findAllTabHitsInGroup` 只递归 `tab.layout`，
// 不查挂在标签上的内部浮窗 `tab.floats[].group`。于是面板只在内部浮窗里时
// `findPanelLocation` → null（主树/浮窗/原生窗口都不查）。
//
// 修复点（store 侧）：
//  · LocatedTab / PanelLocation 带 `tabFloatId`（内部浮窗 id），宿主 tabId/outer 语义不变。
//  · 树内宿主与浮窗/原生窗口内宿主（浮窗的内层标签再带 layout+floats）两种都覆盖。
//  · activatePanel / activateLocation → 先激活宿主（外层标签），再取消内部浮窗 minimized、
//    把浮窗 group.activeTabId 指向目标标签。
//  · closePanelLocation → 从内部浮窗 group 摘该标签；摘空 → 删整个内部浮窗；宿主/其它 floats 不动。
//  · panelLocationLabel → 有可读文本、不抛。

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  resetLayout, getTree, setTree, findGroup, addFloatingPanel, getFloatingPanels,
  findPanelLocation, findAllPanelLocations, isPanelOpenInTree, activatePanel,
  closePanelLocation, panelLocationLabel, addTabFloat, updateTabFloat,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";
import type { LayoutNode } from "../types/layout";

const PANEL_IDS = ["host", "sk-c", "sk-d", "other"] as const;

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

/**
 * 主树宿主：outer-g 里 host-tab（自带内部布局 + 一个内部浮窗 fg-1，fg-1 里是 sk-c）。
 * 主树里**没有** sk-c —— 它只在 tab.floats[0].group 里。
 */
function hostTreeWithFloat(): LayoutNode {
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "outer-g", activeTabId: "host-tab",
      tabs: [{
        id: "host-tab", panelId: "host", title: "HostTitle",
        layout: {
          type: "split", id: "inner-split", direction: "horizontal", sizes: [50, 50],
          children: [
            { type: "group", id: "inner-a", activeTabId: "ia", tabs: [{ id: "ia", panelId: "other", title: "IA" }] },
            { type: "group", id: "inner-b", activeTabId: "ib", tabs: [{ id: "ib", panelId: "other", title: "IB" }] },
          ],
        },
        floats: [{
          type: "floating", id: "fg-1",
          x: 30, y: 40, width: 300, height: 200, zIndex: 10,
          group: {
            type: "group", id: "fg-1-group", activeTabId: "ft-c",
            tabs: [
              { id: "ft-c", panelId: "sk-c", title: "SK C" },
            ],
          },
        }],
      }],
    }],
  };
}

/** 浮窗内层宿主：浮窗 float-group 里的 host-tab（带 layout + floats 的 sk-d）。 */
function floatingGroupWithNestedFloat() {
  return {
    type: "group" as const, id: "float-group", activeTabId: "host-tab",
    tabs: [
      {
        id: "host-tab", panelId: "host", title: "FloatHost",
        layout: {
          type: "split" as const, id: "float-inner-split", direction: "vertical" as const, sizes: [50, 50],
          children: [
            { type: "group" as const, id: "float-inner-a", activeTabId: "fia", tabs: [{ id: "fia", panelId: "other", title: "FIA" }] },
            { type: "group" as const, id: "float-inner-b", activeTabId: "fib", tabs: [{ id: "fib", panelId: "other", title: "FIB" }] },
          ],
        },
        floats: [{
          type: "floating" as const, id: "nfg-1",
          x: 10, y: 10, width: 200, height: 150, zIndex: 10,
          group: {
            type: "group" as const, id: "nfg-1-group", activeTabId: "nft-d",
            tabs: [{ id: "nft-d", panelId: "sk-d", title: "SK D" }],
          },
        }],
      },
      { id: "plain-tab", panelId: "other", title: "Plain" },
    ] as any[],
  };
}

const createdFloatingIds: string[] = [];

function makeFloating(activeTabId = "host-tab"): string {
  const id = addFloatingPanel(floatingGroupWithNestedFloat() as any, 40, 40, 600, 400);
  createdFloatingIds.push(id);
  void activeTabId;
  return id;
}

beforeEach(() => {
  resetLayout();
  ensurePanels();
  createdFloatingIds.length = 0;
  // 空主树（避免默认树先命中同名面板）
  setTree({ type: "group", id: "main-group", tabs: [], activeTabId: null });
});

afterEach(() => {
  // 保持与布局无关的清理；下一轮 resetLayout 会清
  createdFloatingIds.length = 0;
});

// ════════════════════════════════════════════════════════════════════════
//  定位：主树宿主（标签内部浮窗）
// ════════════════════════════════════════════════════════════════════════

describe("票 36 — findPanelLocation / findAllPanelLocations 查 tab.floats（主树宿主）", () => {
  beforeEach(() => {
    setTree(hostTreeWithFloat());
  });

  it("面板只在 tab.floats[0].group 里 → findPanelLocation 命中有 tabFloatId", () => {
    expect(findPanelLocation("sk-c")).not.toBeNull();
    const loc = findPanelLocation("sk-c")!;
    expect(loc.where).toBe("tree");
    if (loc.where !== "tree") throw new Error("expected tree");
    expect(loc.tabFloatId).toBe("fg-1");
    expect(loc.tabId).toBe("ft-c");             // 内部浮窗 group 里的标签
    expect(loc.groupId).toBe("fg-1-group");     // 命中所在组（内部浮窗的组）
    expect(loc.outerTabId).toBe("host-tab");    // 宿主外层标签
    expect(loc.outerGroupId).toBe("outer-g");   // 宿主所在组
    expect(loc.hidden).toBe(false);
  });

  it("findAllPanelLocations 含该命中；isPanelOpenInTree 为 true", () => {
    const locs = findAllPanelLocations("sk-c");
    expect(locs).toHaveLength(1);
    expect(locs[0].where === "tree" ? locs[0].tabFloatId : undefined).toBe("fg-1");
    expect(isPanelOpenInTree("sk-c")).toBe(true);
  });

  it("宿主组隐藏 → 该命中 hidden 且 isPanelOpenInTree 为 false", () => {
    const t = getTree() as any;
    t.children[0].visibility = "hidden";
    setTree(t);
    const loc = findPanelLocation("sk-c")!;
    expect(loc.hidden).toBe(true);
    expect(isPanelOpenInTree("sk-c")).toBe(false);
  });

  it("panelLocationLabel 不抛且含宿主与浮窗里的标签标题", () => {
    const loc = findPanelLocation("sk-c")!;
    const label = panelLocationLabel(loc);
    expect(typeof label).toBe("string");
    expect(label).toContain("HostTitle");
    expect(label).toContain("SK C");
    // 带内部浮窗前缀（与普通内部布局的「外层 › 内层」区分）
    expect(label).toContain("浮窗");
  });
});

// ════════════════════════════════════════════════════════════════════════
//  激活：主树宿主
// ════════════════════════════════════════════════════════════════════════

describe("票 36 — activatePanel 命中 tab.floats 里的面板（主树宿主）", () => {
  it("激活：内部浮窗 group.activeTabId 指到该标签；最小化被清；宿主被激活", () => {
    setTree(hostTreeWithFloat());
    // 先把外层组切到别的标签 + 内部浮窗设为最小化 + activeTabId 指到别的
    const t = getTree() as any;
    t.children[0].tabs[0].floats[0].group.activeTabId = "wrong-tab-in-same-float";
    t.children[0].tabs[0].floats[0].minimized = true;
    // 给浮窗加第二个标签，让「指到目标」可观察
    t.children[0].tabs[0].floats[0].group.tabs.push({ id: "ft-d", panelId: "sk-d", title: "SK D" });
    t.children[0].tabs[0].floats[0].group.activeTabId = "ft-d";
    setTree(t);

    expect(activatePanel("sk-c")).toBe(true);
    const hostTab = findGroup(getTree(), "outer-g")!.tabs[0];
    const float = hostTab.floats![0];
    expect(float.minimized).toBeUndefined();
    expect("minimized" in float).toBe(false);
    expect(float.group.activeTabId).toBe("ft-c");
  });

  it("宿主不在活动标签时：激活后外层组切到宿主标签", () => {
    setTree(hostTreeWithFloat());
    const t = getTree() as any;
    t.children[0].tabs.push({ id: "other-host", panelId: "other", title: "OtherHost" });
    t.children[0].activeTabId = "other-host";
    setTree(t);
    expect(activatePanel("sk-c")).toBe(true);
    expect(findGroup(getTree(), "outer-g")!.activeTabId).toBe("host-tab");
  });
});

// ════════════════════════════════════════════════════════════════════════
//  关闭：主树宿主
// ════════════════════════════════════════════════════════════════════════

describe("票 36 — closePanelLocation 命中 tab.floats 里的面板（主树宿主）", () => {
  it("内部浮窗单标签 → 整 float 被移除、floats 字段清掉；宿主/主树不受影响", () => {
    setTree(hostTreeWithFloat());
    const loc = findPanelLocation("sk-c")!;
    closePanelLocation(loc);
    const host = findGroup(getTree(), "outer-g")!.tabs[0];
    expect(host.id).toBe("host-tab");
    expect(host.floats ?? []).toHaveLength(0);
    expect("floats" in host).toBe(false);
    // 宿主内部布局还在、宿主标签还在
    expect(host.layout).toBeTruthy();
    expect(findGroup(getTree(), "outer-g")!.tabs.map((t) => t.id)).toEqual(["host-tab"]);
    expect(findPanelLocation("sk-c")).toBeNull();
    expect(isPanelOpenInTree("sk-c")).toBe(false);
  });

  it("内部浮窗多标签 → 只摘该标签，float 留下（其它 floats/宿主不动）", () => {
    setTree(hostTreeWithFloat());
    // 给同一个 float 增加第二个标签（sk-d）+ 另一个 float
    const id2 = addTabFloat("outer-g", "host-tab", {
      type: "group", id: "fg-2-group", activeTabId: "ft-2",
      tabs: [{ id: "ft-2", panelId: "sk-d", title: "SK D 2" }],
    } as any, 5, 5, 100, 100)!;
    expect(id2).toBeTruthy();
    const t = getTree() as any;
    t.children[0].tabs[0].floats[0].group.tabs.push({ id: "ft-d", panelId: "sk-d", title: "SK D" });
    setTree(t);

    const loc = findAllPanelLocations("sk-c").find((l) => l.where === "tree" && l.tabFloatId === "fg-1")!;
    closePanelLocation(loc);
    const host = findGroup(getTree(), "outer-g")!.tabs[0];
    // fg-1 仍在（还剩 ft-d），fg-2 不受影响；fg-1 里没有 ft-c 了
    const fg1 = host.floats!.find((f) => f.id === "fg-1")!;
    expect(fg1).toBeTruthy();
    expect(fg1.group.tabs.map((x) => x.id)).toEqual(["ft-d"]);
    expect(host.floats!.some((f) => f.id === id2)).toBe(true);
    // 宿主其它东西没动
    expect(findGroup(getTree(), "outer-g")!.tabs.map((x) => x.id)).toEqual(["host-tab"]);
  });
});

// ════════════════════════════════════════════════════════════════════════
//  浮窗内层宿主：浮窗里的带 layout 的 tab 再带 floats（addFloatingPanel 宿主）
// ════════════════════════════════════════════════════════════════════════

describe("票 36 — 浮窗里的标签再带 tab.floats（浮窗内层宿主）", () => {
  it("findPanelLocation 命中 → where floating + outerTabId/innerGroupId/tabFloatId", () => {
    makeFloating();
    const loc = findPanelLocation("sk-d");
    expect(loc).not.toBeNull();
    expect(loc!.where).toBe("floating");
    if (loc!.where !== "floating") throw new Error("expected floating");
    expect(loc!.tabFloatId).toBe("nfg-1");
    expect(loc!.outerTabId).toBe("host-tab");
    expect(loc!.innerGroupId).toBe("nfg-1-group");
    expect(loc!.tabId).toBe("nft-d");
    // findAllPanelLocations 也含
    expect(findAllPanelLocations("sk-d").some((l) => l.tabFloatId === "nfg-1")).toBe(true);
    expect(isPanelOpenInTree("sk-d")).toBe(true);
  });

  it("activatePanel → 外部浮窗先切到宿主标签，再取消内部浮窗最小化并激活其 group 目标", () => {
    const fpId = makeFloating();
    const fp = getFloatingPanels().find((f) => f.id === fpId)!;
    const hostTab = fp.group.tabs[0];
    // 浮窗停到 plain-tab；宿主内部浮窗最小化且 activeTabId 指错
    fp.group.activeTabId = "plain-tab";
    hostTab.floats![0].minimized = true;
    hostTab.floats![0].group.activeTabId = "wrong";

    expect(activatePanel("sk-d")).toBe(true);
    const after = getFloatingPanels().find((f) => f.id === fpId)!;
    expect(after.group.activeTabId).toBe("host-tab");
    const float = after.group.tabs[0].floats![0];
    expect(float.minimized).toBeUndefined();
    expect(float.group.activeTabId).toBe("nft-d");
  });

  it("closePanelLocation → 浮窗还在、内部浮窗被摘；外部浮窗/宿主其它标签不动", () => {
    const fpId = makeFloating();
    const loc = findPanelLocation("sk-d")!;
    closePanelLocation(loc);
    const fp = getFloatingPanels().find((f) => f.id === fpId);
    expect(fp).toBeTruthy();
    const hostTab = fp!.group.tabs[0];
    expect(hostTab.floats ?? []).toHaveLength(0);
    expect(findPanelLocation("sk-d")).toBeNull();
    expect(isPanelOpenInTree("sk-d")).toBe(false);
    // 外部浮窗的 plain-tab / 宿主 layout 还在
    expect(fp!.group.tabs.map((t) => t.id)).toEqual(["host-tab", "plain-tab"]);
    expect((hostTab as any).layout).toBeTruthy();
  });

  it("panelLocationLabel 浮窗内层宿主命中 → 不抛、含浮窗前缀与标题", () => {
    makeFloating();
    const loc = findPanelLocation("sk-d")!;
    const label = panelLocationLabel(loc);
    expect(typeof label).toBe("string");
    expect(label.length).toBeGreaterThan(0);
    expect(label).toContain("浮窗");
    expect(label).toContain("FloatHost");
    expect(label).toContain("SK D");
  });
});

// ════════════════════════════════════════════════════════════════════════
//  既有行为不回归：没有 floats 时定位不变
// ════════════════════════════════════════════════════════════════════════

describe("票 36 — 无 tab.floats 不产生假命中 / 不回归", () => {
  it("内部布局里的面板定位不带 tabFloatId", () => {
    setTree({
      type: "split", id: "root", direction: "horizontal", sizes: [100],
      children: [{
        type: "group", id: "outer-g", activeTabId: "host-tab",
        tabs: [{
          id: "host-tab", panelId: "host", title: "H",
          layout: {
            type: "split", id: "inner-split", direction: "vertical", sizes: [100],
            children: [{ type: "group", id: "inner-a", activeTabId: "ia", tabs: [{ id: "ia", panelId: "sk-c", title: "C" }] }],
          },
        }],
      }],
    } as any);
    const loc = findPanelLocation("sk-c")!;
    expect(loc.where).toBe("tree");
    expect((loc as any).tabFloatId).toBeUndefined();
  });
});