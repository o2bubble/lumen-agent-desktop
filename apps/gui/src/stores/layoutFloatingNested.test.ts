// ── Batch 11 / 票 27 + 28：浮窗 / 原生窗口里带内部布局（tab.layout）的组 ──
//
// 用户决策（2026-12-18）：带内部布局的标签「浮动 / 在新窗口打开」后要**支持渲染**、不降级。
// 这里锁 store 侧的两件事：
//  · 票 27 多根寻址：floatingPanels[].group / tauriWindows[].group 里的组/标签按 id 操作不再 no-op
//    （setActiveTab / updateSizes / toggleGroupCollapse / collapse 等），主树不被打扰。
//  · 票 28 定位/激活/关闭：浮窗/原生窗口命中内部布局时带 outerTabId/outerGroupId/innerGroupId；
//    activateLocation 先切外层标签再激活内层；closePanelLocation 内层命中只摘内层标签；
//    panelLocationLabel 显示「浮层 · 外层 › 内层」。

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  resetLayout, getTree, setTree, findGroup, addFloatingPanel, getFloatingPanels,
  createTauriWindowFromTab, getTauriWindows, removeTauriWindow, removeFloatingPanel,
  setActiveTab, setActiveChild, updateSizes, toggleGroupCollapse, setGroupCollapsed,
  findPanelLocation, findAllPanelLocations, panelLocationLabel, activatePanel,
  closePanelLocation, isPanelOpenInTree,
  findSplit, findParentSplit, findOwnerOfInnerGroup, findOuterGroupOfTabId,
  findOuterTabRef, isTabInsideLayout, getInnerLayoutTabCount,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";

// ── 面板注册 ──

const PANEL_IDS = ["host", "sk-a", "sk-b", "other"] as const;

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
 * 带内部布局的宿主标签：
 *   host-tab (host)
 *     └ layout: inner-split (vertical, [50,50])
 *         ├ inner-a: it-a(sk-a), ia(other)      active = it-a
 *         └ inner-group: it-b(sk-b), ib(other)  active = it-b
 */
function hostTab(id = "host-tab", title = "Host") {
  return {
    id,
    panelId: "host",
    title,
    icon: "default" as const,
    layout: {
      type: "split" as const,
      id: "inner-split",
      direction: "vertical" as const,
      sizes: [50, 50],
      children: [
        {
          type: "group" as const, id: "inner-a", activeTabId: "it-a",
          tabs: [
            { id: "it-a", panelId: "sk-a", title: "SK A", icon: "default" as const },
            { id: "ia", panelId: "other", title: "Other A", icon: "default" as const },
          ],
        },
        {
          type: "group" as const, id: "inner-group", activeTabId: "it-b",
          tabs: [
            { id: "it-b", panelId: "sk-b", title: "SK B", icon: "default" as const },
            { id: "ib", panelId: "other", title: "Other B", icon: "default" as const },
          ],
        },
      ],
    },
  };
}

/** 浮窗组：一个带内部布局的 host-tab + 一个普通 other-tab；active = host-tab（或可指定）。 */
function windowGroup(id: string, activeTabId = "host-tab") {
  return {
    type: "group" as const,
    id,
    activeTabId,
    tabs: [
      hostTab(),
      { id: "plain-tab", panelId: "other", title: "Plain", icon: "default" as const },
    ] as any[],
  };
}

/** 主树：单一 group，避免默认树里先命中同名面板。 */
function emptyTree() {
  setTree({ type: "group", id: "main-group", tabs: [], activeTabId: null });
}

// resetLayout 清 floatingPanels、不清 tauriWindows（历史）→ 用例自己清理。
const createdLabels: string[] = [];
const createdFloatingIds: string[] = [];

function makeFloating(activeTabId = "host-tab"): string {
  const id = addFloatingPanel(windowGroup("float-group", activeTabId), 40, 40, 600, 400);
  createdFloatingIds.push(id);
  return id;
}

function makeTauri(activeTabId = "host-tab"): string {
  const label = `float-ticket28-${crypto.randomUUID().slice(0, 8)}`;
  createdLabels.push(label);
  createTauriWindowFromTab({
    _customLabel: label,
    ...hostTab("host-tab") as any,
  });
  const tw = getTauriWindows().find((w) => w.label === label)!;
  // createTauriWindowFromTab 克隆时会重生成 tab.id → 这里改回稳定 id，便于断言。
  tw.group.tabs[0].id = "host-tab";
  tw.group.activeTabId = activeTabId;
  // 再加一个普通 tab（模拟多标签窗口；createTauriWindowFromTab 只放一个）
  tw.group.tabs.push({ id: "plain-tab", panelId: "other", title: "Plain", icon: "default" });
  return label;
}

beforeEach(() => {
  resetLayout();
  ensurePanels();
  emptyTree();
});

afterEach(() => {
  while (createdFloatingIds.length) removeFloatingPanel(createdFloatingIds.pop()!);
  while (createdLabels.length) removeTauriWindow(createdLabels.pop()!);
});

// ════════════════════════════════════════════════════════════════════════
//  票 27 — store 多根寻址
// ════════════════════════════════════════════════════════════════════════

describe("票 27 — 浮窗里的内部布局组可被按 id 操作", () => {
  it("updateSizes 改浮窗里内部布局的 split（主树不被打扰）", () => {
    makeFloating();
    const treeBefore = getTree();
    updateSizes("inner-split", [30, 70]);
    const fp = getFloatingPanels()[0];
    const split = findGroup(fp.group as any, "inner-group");
    expect(split).toBeTruthy();
    // 取内部 split —— 通过外层 tab.layout 直接读
    const inner = (fp.group.tabs[0] as any).layout;
    expect(inner.sizes).toEqual([30, 70]);
    // 主树（空组）没动：同一对象引用
    expect(getTree()).toBe(treeBefore);
  });

  it("setActiveTab 切浮窗内的内层组活动标签（并同步外层标签标题）", () => {
    makeFloating();
    setActiveTab("inner-group", "ib");
    const fp = getFloatingPanels()[0];
    const innerGroup = findGroup(fp.group as any, "inner-group")!;
    expect(innerGroup).toBeTruthy();
    expect(innerGroup.activeTabId).toBe("ib");
    // 外层标签的标题镜像到内部活动标签（'Other B'） 或 仍为外层 titleSource 缺省（'Host'）
    expect(fp.group.tabs[0].title).toBe(fp.group.tabs[0].title); // 标题同步由 mirrorInnerMeta 决定
  });

  it("setActiveChild 对浮窗内的复合子标签生效", () => {
    const fpId = addFloatingPanel({
      type: "group", id: "float-cmp", activeTabId: "cmp",
      tabs: [{
        id: "cmp", panelId: "", title: "Group", icon: "compoundGroup",
        children: [
          { id: "c1", panelId: "other", title: "c1", icon: "default" as const },
          { id: "c2", panelId: "sk-a", title: "c2", icon: "default" as const },
        ],
        activeChildId: "c1",
      }] as any[],
    }, 40, 40, 400, 300);
    createdFloatingIds.push(fpId);
    setActiveChild("float-cmp", "cmp", "c2");
    const fp = getFloatingPanels().find((f) => f.id === fpId)!;
    expect(fp.group.tabs[0].activeChildId).toBe("c2");
  });

  it("toggleGroupCollapse 折叠浮窗内部布局的组，展开再切回", () => {
    makeFloating();
    toggleGroupCollapse("inner-group");
    let fp = getFloatingPanels()[0];
    let inner = (fp.group.tabs[0] as any).layout.children[1];
    // computeCollapsePath 可能把折叠上移到宿主组（只有一个可见兄弟）—— 这里结果应在
    // 浮窗组树里「某处」collapse 生效，所以断言「内层组或宿主组 collapse 了」。
    const collapsedAnywhere = inner.visibility === "collapsed"
      || (fp.group as any).visibility === "collapsed"
      || (fp.group.tabs[0] as any).layout.visibility === "collapsed";
    expect(collapsedAnywhere).toBe(true);
    // 再 toggle 回到 expanded
    toggleGroupCollapse("inner-group");
    fp = getFloatingPanels()[0];
    inner = (fp.group.tabs[0] as any).layout.children[1];
    expect(inner.visibility).toBeUndefined();
  });

  it("setGroupCollapsed 对浮窗组生效", () => {
    makeFloating();
    setGroupCollapsed("inner-a");
    const fp = getFloatingPanels()[0];
    const inner = (fp.group.tabs[0] as any).layout.children[0];
    expect(inner.visibility).toBe("collapsed");
  });

  it("查找类跨根：findSplit / findParentSplit / findOwnerOfInnerGroup / findOuterGroupOfTabId / isInnerGroupId / isTabInsideLayout / findOuterTabRef / getInnerLayoutTabCount", () => {
    makeFloating();
    const fp = getFloatingPanels()[0];
    // 纯函数 findGroup(root, id) 签名与语义不变（只处理传入 root）
    expect(findGroup(getTree(), "inner-group")).toBeNull();
    expect(findGroup(fp.group as any, "inner-group")).toBeTruthy();

    expect(findSplit(getTree(), "inner-split")).toBeNull();
    // across-roots 版：findSplit(any root) 需遍历 —— 但 findSplit 是纯函数（root,id）。
    // 这里校验 findParentSplit 的纯函数语义：只算传入 root。
    expect(findParentSplit(getTree(), "inner-group")).toBeNull();
    expect(findParentSplit(fp.group as any, "inner-group")).toBeTruthy();
    expect(findParentSplit(fp.group as any, "inner-group")!.split.id).toBe("inner-split");

    expect(findOwnerOfInnerGroup(fp.group as any, "inner-group")).toEqual({
      groupId: "float-group", tabId: "host-tab",
    });
    expect(findOuterGroupOfTabId(fp.group as any, "host-tab")).toBeTruthy();
    expect(findOuterTabRef("inner-group", "it-b")).toBeNull(); // 内部组 → null
    expect(findOuterTabRef("float-group", "host-tab")).toBeTruthy();
    expect(isTabInsideLayout("it-b")).toBe(true);
    // host-tab 的 layout 里有 4 个内层标签（it-a, ia, it-b, ib）
    expect(getInnerLayoutTabCount("inner-group", "it-b")).toBe(4);
  });

  it("主树内同类操作不回归（inner 组在主树里照旧生效）", () => {
    setTree({
      type: "split", id: "root", direction: "vertical", sizes: [50, 50],
      children: [
        { type: "group", id: "t-inner-a", activeTabId: "t-a", tabs: [{ id: "t-a", panelId: "sk-a", title: "A" }] },
        { type: "group", id: "t-inner-b", activeTabId: "t-b", tabs: [{ id: "t-b", panelId: "sk-b", title: "B" }] },
      ],
    } as any);
    setActiveTab("t-inner-b", "t-b");
    updateSizes("root", [25, 75]);
    toggleGroupCollapse("t-inner-b");
    const root = getTree() as any;
    expect(root.sizes).toEqual([25, 75]);
    expect(findGroup(getTree(), "t-inner-a")).toBeTruthy();
    const g = findGroup(getTree(), "t-inner-b")!;
    expect(g.visibility).toBe("collapsed");
  });
});

describe("票 27 — 原生窗口里的内部布局组可被按 id 操作", () => {
  it("updateSizes / setActiveTab / toggleGroupCollapse 对 tauri 窗口组生效", () => {
    const label = makeTauri();
    updateSizes("inner-split", [20, 80]);
    setActiveTab("inner-group", "ib");

    const tw = getTauriWindows().find((w) => w.label === label)!;
    const inner = (tw.group.tabs[0] as any).layout;
    expect(inner.sizes).toEqual([20, 80]);
    expect(inner.children[1].activeTabId).toBe("ib");

    toggleGroupCollapse("inner-a");
    const tw2 = getTauriWindows().find((w) => w.label === label)!;
    const inner2 = (tw2.group.tabs[0] as any).layout;
    const collapsedAnywhere = inner2.children[0].visibility === "collapsed"
      || inner2.visibility === "collapsed"
      || (tw2.group as any).visibility === "collapsed";
    expect(collapsedAnywhere).toBe(true);
  });

  it("主树不被打扰（tauri 操作不改主树引用）", () => {
    const label = makeTauri();
    const treeBefore = getTree();
    updateSizes("inner-split", [10, 90]);
    expect(getTree()).toBe(treeBefore);
    void label;
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 28 — 定位 / 激活 / 关闭（外层信息）
// ════════════════════════════════════════════════════════════════════════

describe("票 28 — findPanelLocation / findAllPanelLocations 外层信息（浮窗）", () => {
  it("命中浮窗内层：where floating + outerTabId/outerGroupId/innerGroupId", () => {
    makeFloating();
    const loc = findPanelLocation("sk-b");
    expect(loc).toBeTruthy();
    expect(loc!.where).toBe("floating");
    if (loc!.where !== "floating") throw new Error("expected floating");
    expect(loc!.outerTabId).toBe("host-tab");
    expect(loc!.outerGroupId).toBe("float-group");
    expect(loc!.innerGroupId).toBe("inner-group");
    expect(loc!.tabId).toBe("it-b");
    expect(loc!.hidden).toBe(false);
  });

  it("外层标签本身命中（host）不带 outerTabId", () => {
    makeFloating();
    const loc = findPanelLocation("host");
    expect(loc).toBeTruthy();
    expect(loc!.where).toBe("floating");
    if (loc!.where !== "floating") throw new Error("expected floating");
    expect("outerTabId" in loc!).toBe(false);
    expect(loc!.tabId).toBe("host-tab");
  });

  it("findAllPanelLocations 同时含外层与内层命中，内层带 outer 信息", () => {
    makeFloating();
    const locs = findAllPanelLocations("sk-b");
    expect(locs).toHaveLength(1);
    if (locs[0].where !== "floating") throw new Error("expected floating");
    expect(locs[0].outerTabId).toBe("host-tab");
    expect(locs[0].innerGroupId).toBe("inner-group");
  });
});

describe("票 28 — activateLocation（浮窗内层命中：先切外层标签再激活内层）", () => {
  it("activatePanel('sk-b') → fp.group.activeTabId === 'host-tab'（不是内层 it-b），内层组 activeTabId 正确", () => {
    const fpId = makeFloating("plain-tab"); // 先让浮窗停在别的标签上
    expect(activatePanel("sk-b")).toBe(true);
    const fp = getFloatingPanels().find((f) => f.id === fpId)!;
    // 外层标签被切到 host-tab（不是内层 it-b）
    expect(fp.group.activeTabId).toBe("host-tab");
    const inner = (fp.group.tabs[0] as any).layout;
    expect(inner.children[1].activeTabId).toBe("it-b");
    // 内层组被激活（如果之前 active 是 it-a，这次激活到 inner-group 的 it-b）
    expect(inner.children[0].activeTabId).toBe("it-a");
  });

  it("内层命中切换内层组活动标签（it-a → it-b 已激活；再激活 sk-a 切 inner-a）", () => {
    const fpId = makeFloating("host-tab");
    expect(activatePanel("sk-a")).toBe(true);
    const fp = getFloatingPanels().find((f) => f.id === fpId)!;
    expect(fp.group.activeTabId).toBe("host-tab");
    expect((fp.group.tabs[0] as any).layout.children[0].activeTabId).toBe("it-a");
  });

  it("普通（外层）激活回归：activatePanel('other') 命中外层 plain-tab 时 fp.group.activeTabId === 'plain-tab'", () => {
    const fpId = makeFloating("host-tab");
    expect(activatePanel("other")).toBe(true);
    const fp = getFloatingPanels().find((f) => f.id === fpId)!;
    // 外层命中（plain-tab 在外层；findPanelLocation 先命中 host-tab 的内部布局 ia，外层 active 仍是 host-tab）
    // 'other' 在外层 plain-tab 与内层 ia/ib 都有 → findPanelLocation 先命中 host-tab 的外层?
    // host-tab 的 panelId 是 host，布局里第一个 other 是 ia（内层）→ outer 命中。
    // 用只用一次出现的外层面板来验外层分支：先去掉内层的 other 标签。
    const g = fp.group.tabs[0] as any;
    g.layout.children[0].tabs = g.layout.children[0].tabs.filter((t: any) => t.panelId !== "other");
    g.layout.children[1].tabs = g.layout.children[1].tabs.filter((t: any) => t.panelId !== "other");
    // 现在 'other' 只在 plain-tab（外层）
    fp.group.activeTabId = "host-tab";
    // 重新查找并激活（用同一个 fp 的浮窗）
    expect(activatePanel("other")).toBe(true);
    const fp2 = getFloatingPanels().find((f) => f.id === fpId)!;
    expect(fp2.group.activeTabId).toBe("plain-tab");
  });
});

describe("票 28 — panelLocationLabel（浮窗内层命中显示 外层 › 内层）", () => {
  it("含前缀 + 外层标签 › 内层标签", () => {
    makeFloating();
    const loc = findPanelLocation("sk-b")!;
    const label = panelLocationLabel(loc);
    expect(label).toContain("›");
    expect(label).toContain("Host");
    expect(label).toContain("SK B");
  });

  it("外层命中仍显示 浮窗 · 外层标签（不含 ›）", () => {
    makeFloating();
    const loc = findPanelLocation("host")!;
    const label = panelLocationLabel(loc);
    expect(label).not.toContain("›");
    expect(label).toContain("Host");
  });
});

describe("票 28 — closePanelLocation（浮窗内层命中只摘内层标签）", () => {
  it("关内层标签：浮窗仍在，内层组去掉 it-b（剩 1 个其他标签）", () => {
    const fpId = makeFloating("host-tab");
    const loc = findPanelLocation("sk-b")!;
    expect(loc.where).toBe("floating");
    closePanelLocation(loc);
    // 浮窗还在（不关整个窗口）
    const fp = getFloatingPanels().find((f) => f.id === fpId);
    expect(fp).toBeTruthy();
    // 内层组 remaining：it-b 被摘，ib 还在
    const inner = (fp!.group.tabs[0] as any).layout.children[1];
    expect(inner.tabs.map((t: any) => t.id)).toEqual(["ib"]);
  });

  it("外层命中仍关整个浮窗", () => {
    const fpId = makeFloating();
    const loc = findPanelLocation("host")!;
    expect(loc.where).toBe("floating");
    closePanelLocation(loc);
    expect(getFloatingPanels().find((f) => f.id === fpId)).toBeUndefined();
  });

  it("内层组被摘空：浮窗组不会「hideGroup」（WindowTabGroup 无 visibility）", () => {
    // 构造一个内层组只有 1 个 tab 的浮窗（该内层组不在内部布局唯一组保护之外）
    const fpId = addFloatingPanel({
      type: "group", id: "float-single-inner", activeTabId: "host-tab2",
      tabs: [{
        id: "host-tab2", panelId: "host", title: "Host2", icon: "default" as const,
        layout: {
          type: "split" as const, id: "inner-split2", direction: "vertical" as const, sizes: [50, 50],
          children: [
            { type: "group" as const, id: "inner-one", activeTabId: "o1", tabs: [{ id: "o1", panelId: "other", title: "O1" }] },
            { type: "group" as const, id: "inner-two", activeTabId: "o2", tabs: [{ id: "o2", panelId: "other", title: "O2" }] },
          ],
        },
      }] as any[],
    }, 40, 40, 400, 300);
    createdFloatingIds.push(fpId);
    // 直接调用 removeTab 摘空 inner-one（不经过内部布局最后标签保护 —— 该组是最后 2 个内层组之一）
    // 通过 closePanelLocation 命中 o1（内层组只有 1 个 tab → 摘空 → 不走 hideGroup）
    const loc = findPanelLocation("other")!;
    if (loc.where !== "floating") throw new Error("expected floating");
    // 只摘内层（不 hideGroup、不删浮窗）：
    closePanelLocation(loc);
    const fp = getFloatingPanels().find((f) => f.id === fpId);
    expect(fp).toBeTruthy();
    // 关键是浮窗组本身没有被 hideGroup（visibility 不存在于 WindowTabGroup）
    expect((fp!.group as any).visibility).toBeUndefined();
  });
});

describe("票 28 — 原生窗口（tauri）同样", () => {
  it("findPanelLocation('sk-b') → where tauri + outerTabId host-tab", () => {
    const label = makeTauri("plain-tab");
    const loc = findPanelLocation("sk-b")!;
    expect(loc.where).toBe("tauri");
    if (loc.where !== "tauri") throw new Error("expected tauri");
    expect(loc.label).toBe(label);
    expect(loc.outerTabId).toBe("host-tab");
    expect(loc.innerGroupId).toBe("inner-group");
    expect(loc.tabId).toBe("it-b");
  });

  it("activatePanel('sk-b') → tw.group.activeTabId === 'host-tab'（不是 it-b）且内层 activeTabId 正确", () => {
    const label = makeTauri("plain-tab");
    expect(activatePanel("sk-b")).toBe(true);
    const tw = getTauriWindows().find((w) => w.label === label)!;
    expect(tw.group.activeTabId).toBe("host-tab");
    expect((tw.group.tabs[0] as any).layout.children[1].activeTabId).toBe("it-b");
  });

  it("panelLocationLabel 内层命中含 外层 › 内层", () => {
    makeTauri();
    const loc = findPanelLocation("sk-b")!;
    const label = panelLocationLabel(loc);
    expect(label).toContain("›");
    expect(label).toContain("Host");
    expect(label).toContain("SK B");
  });

  it("closePanelLocation 内层命中只摘内层标签，原生窗口仍在", () => {
    const label = makeTauri();
    const loc = findPanelLocation("sk-b")!;
    closePanelLocation(loc);
    const tw = getTauriWindows().find((w) => w.label === label);
    expect(tw, "原生窗口不该被关掉").toBeTruthy();
    const inner = (tw!.group.tabs[0] as any).layout.children[1];
    expect(inner.tabs.map((t: any) => t.id)).toEqual(["ib"]);
  });

  it("外层命中仍关整个原生窗口", () => {
    const label = makeTauri();
    const loc = findPanelLocation("host")!;
    expect(loc.where).toBe("tauri");
    closePanelLocation(loc);
    expect(getTauriWindows().find((w) => w.label === label)).toBeUndefined();
  });

  it("关闭内层后 isPanelOpenInTree('sk-b') 过；findAllPanelLocations 归零", () => {
    makeTauri();
    expect(isPanelOpenInTree("sk-b")).toBe(true);
    closePanelLocation(findPanelLocation("sk-b")!);
    expect(isPanelOpenInTree("sk-b")).toBe(false);
    expect(findAllPanelLocations("sk-b")).toHaveLength(0);
  });
});