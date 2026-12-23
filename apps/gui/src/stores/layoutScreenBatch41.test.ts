// ── Batch 41（2026-12-23）— 票 84 + 85：嵌套内部浮窗（浮窗里标签的浮窗，floats-in-floats）的宿主查找与定位 ──
//
// 形状（可达）：outer-g → host-tab.floats[fg-1] → fg-1-group → ft-host.floats[nfg-1(可 minimized) → nfg-1-group[nt1(sk-c), nt2(sk-d)]]
//                                                                      └ → ft-other(ft-other-p)
//
// 票 84：findTabFloatHost / findTabFloatIdOfGroup 不递归 tab.floats[].group →
//   findTabFloatHost("nfg-1") = null、findTabFloatIdOfGroup("nfg-1-group") = "fg-1"（应为 "nfg-1"）、
//   setActiveTabInFloating / removeTabFromFloating / removeFloatingPanel 对 nfg-1 no-op。
//   修复：findTabFloatHostInRoot 递归 fp.group；新增 findGroupOwn（自身作用域，不穿 t.floats）；
//   findTabFloatIdOfGroupInRoot 先 findGroupOwn 命中返回 fp.id，否则递归 fp.group。
// 票 85：locateAllTabsInTree / findAllTabHitsInGroup 的 floats 分支用 fp.id 覆盖了 inner 自带的 tabFloatId →
//   findPanelLocation("nt2").tabFloatId = "fg-1"（应为 "nfg-1"）、activatePanel / handlePanelDataUpdate
//   清不掉 nfg-1.minimized。修复：tabFloatId: inner.tabFloatId ?? fp.id 等（inner 自带就不覆盖）。
//
// 验收见 .scratch/layout-system-fixes/issues/84-*.md、85-*.md 与 spec.md 的 Batch 41 节。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  resetLayout, getTree, setTree, findGroup, findTabFloatHost, findTabFloatIdOfGroup,
  setActiveTabInFloating, removeTabFromFloating, removeFloatingPanel,
  findPanelLocation, findAllPanelLocations, activatePanel, handlePanelDataUpdate,
  cancelAutoCollapse, addFloatingPanel, getFloatingPanels,
  restoreLayout, getTauriWindows, removeTauriWindow, setNativeWindowCloserForTest,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";
import { clearStatusMessages } from "./statusMsgStore";
import type { LayoutNode, TabGroup, TabInstance, TabFloatingWindow } from "../types/layout";

// 测试环境没有 __TAURI_INTERNALS__：invoke 会 reject 并打噪声 → mock 成永不 settle 的 Promise。
vi.mock("@tauri-apps/api/core", () => ({
  invoke: () => new Promise(() => {}),
}));

function ensurePanels() {
  const ids = ["host", "sk-a", "sk-b", "sk-c", "sk-d", "ft-host-p", "ft-other-p", "other"];
  for (const id of ids) {
    if (!getPanel(id)) {
      registerPanel({
        id, title: id, icon: "default", defaultView: "main",
        views: [{ id: "main", title: id, render: () => null }],
      });
    }
  }
}

const tab = (id: string, panelId: string, title = panelId): TabInstance => ({ id, panelId, title });

/**
 * 嵌套形状（前缀用于浮窗 / 原生窗口同形）：
 *   outer-g → host-tab.floats[fg-1] → fg-1-group → ft-host.floats[nfg-1 → nfg-1-group[nt1(sk-a), nt2(sk-b)]]
 *                                                  └ → ft-other(sk-d)
 * 面板 id 刻意各不同：`findPanelLocation` 只认第一处命中，重复会让目标命到别的标签。
 */
function nestedFloatGroup(prefix = ""): TabGroup {
  return {
    type: "group", id: `${prefix}outer-g`, activeTabId: `${prefix}host-tab`,
    tabs: [
      {
        id: `${prefix}host-tab`, panelId: "host", title: "Host",
        floats: [{
          type: "floating", id: `${prefix}fg-1`, x: 30, y: 40, width: 300, height: 200, zIndex: 10,
          group: {
            type: "group", id: `${prefix}fg-1-group`, activeTabId: `${prefix}ft-host`,
            tabs: [
              {
                id: `${prefix}ft-host`, panelId: "ft-host-p", title: "FT Host",
                floats: [nestedFloatWithPrefix(prefix)],
              } as unknown as TabInstance,
              tab(`${prefix}ft-other`, "ft-other-p"),
            ],
          },
        } as TabFloatingWindow],
      } as unknown as TabInstance,
      tab(`${prefix}plain`, "other", "Plain"),
    ],
  };
}

function nestedFloatWithPrefix(prefix: string): TabFloatingWindow {
  return {
    type: "floating", id: `${prefix}nfg-1`, x: 12, y: 14, width: 220, height: 160, zIndex: 10,
    group: {
      type: "group", id: `${prefix}nfg-1-group`, activeTabId: `${prefix}nt1`,
      tabs: [tab(`${prefix}nt1`, "sk-c"), tab(`${prefix}nt2`, "sk-d")],
    },
  } as TabFloatingWindow;
}

const treeWith = (g: TabGroup): LayoutNode =>
  ({ type: "split", id: "root", direction: "horizontal", sizes: [100], children: [g] } as LayoutNode);

/** 取 float 对象：`topGroupId` 里宿主标签 `hostTabId` 的 floats 中按 id 找（不走 findGroup）。 */
function hostFloat(topGroupId: string, hostTabId: string, floatId: string): TabFloatingWindow | undefined {
  const g = findGroup(getTree(), topGroupId)!;
  const host = g.tabs.find((t) => t.id === hostTabId);
  return host?.floats?.find((f) => f.id === floatId);
}

/** 取主树里 float group id 对应的组（findGroup 会穿 floats）。 */
const floatInnerGroup = (groupId: string): TabGroup => findGroup(getTree(), groupId)!;

const createdFloatingIds: string[] = [];
const createdLabels: string[] = [];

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
//  票 84 — findTabFloatHost / findTabFloatIdOfGroup 递归 tab.floats
// ════════════════════════════════════════════════════════════════════════

describe("票 84 — findTabFloatHost 递归嵌套 floats", () => {
  beforeEach(() => {
    setTree(treeWith(nestedFloatGroup()));
  });

  it("findTabFloatHost('nfg-1') = { groupId: fg-1-group, tabId: ft-host, float.id: nfg-1 }", () => {
    const host = findTabFloatHost("nfg-1");
    expect(host).not.toBeNull();
    expect(host!.groupId).toBe("fg-1-group");
    expect(host!.tabId).toBe("ft-host");
    expect(host!.float.id).toBe("nfg-1");
    expect(host!.float.group.id).toBe("nfg-1-group");
  });

  it("既有非嵌套：findTabFloatHost('fg-1') = { groupId: outer-g, tabId: host-tab }（不回归）", () => {
    const host = findTabFloatHost("fg-1");
    expect(host).not.toBeNull();
    expect(host!.groupId).toBe("outer-g");
    expect(host!.tabId).toBe("host-tab");
    expect(host!.float.id).toBe("fg-1");
  });

  it("findTabFloatHost('no-such') → null", () => {
    expect(findTabFloatHost("no-such")).toBeNull();
  });
});

describe("票 84 — findTabFloatIdOfGroup 自身作用域优先", () => {
  beforeEach(() => {
    setTree(treeWith(nestedFloatGroup()));
  });

  it("findTabFloatIdOfGroup('nfg-1-group') === 'nfg-1'（内层，而非外层 fg-1）", () => {
    expect(findTabFloatIdOfGroup("nfg-1-group")).toBe("nfg-1");
  });

  it("findTabFloatIdOfGroup('fg-1-group') === 'fg-1'（既有不回归）", () => {
    expect(findTabFloatIdOfGroup("fg-1-group")).toBe("fg-1");
  });

  it("findTabFloatIdOfGroup('outer-g') === null；('no-such') === null", () => {
    expect(findTabFloatIdOfGroup("outer-g")).toBeNull();
    expect(findTabFloatIdOfGroup("no-such")).toBeNull();
  });
});

describe("票 84 — 嵌套 float 的写操作（setActiveTabInFloating / removeTabFromFloating / removeFloatingPanel）", () => {
  beforeEach(() => {
    setTree(treeWith(nestedFloatGroup()));
  });

  it("setActiveTabInFloating('nfg-1', 'nt2') → nfg-1-group.activeTabId === 'nt2'", () => {
    setActiveTabInFloating("nfg-1", "nt2");
    expect(floatInnerGroup("nfg-1-group").activeTabId).toBe("nt2");
    // 外层 fg-1-group 已被激活到 ft-host，不被动
    expect(floatInnerGroup("fg-1-group").activeTabId).toBe("ft-host");
  });

  it("removeTabFromFloating('nfg-1', 'nt2') → nfg-1-group.tabs === ['nt1']", () => {
    removeTabFromFloating("nfg-1", "nt2");
    const g = floatInnerGroup("nfg-1-group");
    expect(g.tabs.map((t) => t.id)).toEqual(["nt1"]);
    // 外层仍在
    expect(hostFloat("fg-1-group", "ft-host", "nfg-1")).toBeTruthy();
    expect(hostFloat("outer-g", "host-tab", "fg-1")).toBeTruthy();
  });

  it("removeFloatingPanel('nfg-1') → ft-host.floats 无 nfg-1；fg-1 与其 group 不受影响", () => {
    removeFloatingPanel("nfg-1");
    const ftHost = floatInnerGroup("fg-1-group").tabs.find((t) => t.id === "ft-host")!;
    expect(ftHost, "ft-host 仍在 fg-1-group").toBeTruthy();
    expect((ftHost.floats ?? []).map((f) => f.id)).toEqual([]);
    // 外层 fg-1 与其 group 完整
    const fg1 = hostFloat("outer-g", "host-tab", "fg-1");
    expect(fg1).toBeTruthy();
    expect((fg1!.group as TabGroup).id).toBe("fg-1-group");
    expect((fg1!.group as TabGroup).tabs.map((t) => t.id)).toEqual(["ft-host", "ft-other"]);
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 85 — locateAllTabsInTree / findAllTabHitsInGroup 的 floats 分支不覆盖内层 tabFloatId
// ════════════════════════════════════════════════════════════════════════

describe("票 85 — findPanelLocation / findAllPanelLocations 的 tabFloatId 是内层 nfg-1", () => {
  beforeEach(() => {
    setTree(treeWith(nestedFloatGroup()));
  });

  it("findPanelLocation('nt2') → where tree, tabFloatId === 'nfg-1', groupId nfg-1-group, tabId nt2", () => {
    // nt2 的面板 id 是 sk-d（票面表格写的是 nt2 标签 id；标签 id 是 nt2、面板 sk-d）
    const loc = findPanelLocation("sk-d");
    if (!loc || loc.where !== "tree") throw new Error("expected tree location");
    expect(loc.tabFloatId).toBe("nfg-1");
    expect(loc.groupId).toBe("nfg-1-group");
    expect(loc.tabId).toBe("nt2");
  });

  it("findAllPanelLocations('sk-d') 首条 tabFloatId === 'nfg-1'", () => {
    const locs = findAllPanelLocations("sk-d");
    expect(locs).toHaveLength(1);
    expect(locs[0].tabFloatId).toBe("nfg-1");
  });

  it("单层对照（不回归）：findPanelLocation('ft-other-p').tabFloatId === 'fg-1'", () => {
    // 注：面板 id 是 `ft-other-p`，标签 id 是 `ft-other`（票面写的是 "ft-other"）。
    const loc = findPanelLocation("ft-other-p");
    // 单层（无内层嵌套）的分支）：tabFloatId 仍是外层 fg-1、outer 指向宿主标签 host-tab。
    if (!loc || loc.where !== "tree") throw new Error("expected tree location");
    expect(loc.tabFloatId).toBe("fg-1");
    expect(loc.outerTabId).toBe("host-tab");
    expect(loc.outerGroupId).toBe("outer-g");
    expect(loc.groupId).toBe("fg-1-group");
    expect(loc.tabId).toBe("ft-other");
  });
});

describe("票 85 — nfg-1.minimized=true 时 activatePanel('nt2') 清内层最小化、不动外层", () => {
  it("nfg-1.minimized 清、nfg-1-group.activeTabId=nt2；fg-1.minimized 不动、fg-1-group.activeTabId 仍 ft-host", () => {
    setTree(treeWith(nestedFloatGroup()));
    const t = getTree() as any;
    // 让外层 fg-1 也带上最小化标记（验证不被误改），并让 fg-1-group 停在 ft-other
    const host = t.children[0].tabs[0];
    const fg1 = host.floats[0];
    fg1.minimized = true;
    fg1.group.activeTabId = "ft-other";
    const ftHost = fg1.group.tabs[0];
    ftHost.floats[0].minimized = true;
    setTree(t);

    expect(activatePanel("sk-d")).toBe(true);

    // 内层：minimized 被清（字段删除）、nfg-1-group 切到 nt2
    const hostAfter = (getTree() as any).children[0].tabs[0];
    const fg1After = hostAfter.floats[0];
    const nfg = fg1After.group.tabs[0].floats[0];
    expect(nfg.minimized).toBeUndefined();
    expect(nfg.group.activeTabId).toBe("nt2");

    // Batch 42 / 票 87：外层 fg-1 也被一并取消最小化（否则外层仍 display:none，用户看不到）。
    expect(fg1After.minimized).toBeUndefined();
    // fg-1-group：被激活到 ft-host（revealTreeLocation 的 floatHost 层），而不是保持 ft-other
    expect(fg1After.group.activeTabId).toBe("ft-host");
  });
});

describe("票 85 — handlePanelDataUpdate('nt1')（nfg-1-group collapsed + autoExpandOnUpdate + nfg-1.minimized）", () => {
  it("返回 true、nfg-1.minimized 清、nfg-1-group.visibility undefined、nfg-1-group.activeTabId === 'nt1'", () => {
    const g = nestedFloatGroup();
    // 找到 nfg-1-group 并设为折叠 + 自动展开
    const ftHost = g.tabs[0].floats![0].group.tabs[0] as unknown as TabInstance;
    const nfgGroup = ftHost.floats![0].group as TabGroup;
    (nfgGroup as any).visibility = "collapsed";
    (nfgGroup as any).autoExpandOnUpdate = true;
    nfgGroup.activeTabId = "nt2";
    ftHost.floats![0].minimized = true;
    setTree(treeWith(g));

    expect(handlePanelDataUpdate("sk-c")).toBe(true);

    const ftHostAfter = floatInnerGroup("fg-1-group").tabs.find((t) => t.id === "ft-host")!;
    const nfgAfter = ftHostAfter.floats![0];
    expect(nfgAfter.minimized).toBeUndefined();
    const nfgGroupAfter = nfgAfter.group as TabGroup;
    expect(nfgGroupAfter.visibility).toBeUndefined();
    expect(nfgGroupAfter.activeTabId).toBe("nt1");
    // 外层不受影响（fg-1 未最小化）
    expect(hostFloat("outer-g", "host-tab", "fg-1")!.minimized).toBeUndefined();
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 85 — floating 根同形（前缀 tw-，floats-in-floats 在浮动窗口里）
// ════════════════════════════════════════════════════════════════════════

describe("票 85 — floating 根（tw-）里 floats-in-floats：路径重叠 → 先试原位", () => {
  it("findPanelLocation('sk-d').tabFloatId === 'tw-nfg-1'", () => {
    // 注意：非空主树也可能命中同名面板；这里主树设为空，只靠浮窗命中
    setTree({ type: "group", id: "main-group", tabs: [], activeTabId: null } as any);
    const fpId = addFloatingPanel(nestedFloatGroup("tw-"), 40, 40, 600, 400);
    createdFloatingIds.push(fpId);

    const loc = findPanelLocation("sk-d");
    expect(loc).not.toBeNull();
    expect(loc!.where).toBe("floating");
    if (loc!.where !== "floating") throw new Error("expected floating");
    expect(loc!.tabFloatId).toBe("tw-nfg-1");
    expect(loc!.floatingId).toBe(fpId);
  });
});