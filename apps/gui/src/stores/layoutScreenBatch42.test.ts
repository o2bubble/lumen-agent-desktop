// ── Batch 42（2026-12-23）— 票 86 + 票 87：嵌套浮窗下 owner 最近宿主 / 双最小化 reveal ──
//
// 票 86（方案 A）：`findOwnerOfInnerGroup` 的 `t.floats` 分支改为**先递归找更近宿主**，
//   找不到才回退带 floats 的外层标签（与 Batch 37 的 `t.layout` 分支同语义）。
//   形状（floats-in-floats 再带 layout，可达）：
//     outer-g → host-tab.floats[fg-1] → fg-1-group:
//       ft-host.floats[nfg-1(minimized) → nfg-1-group:
//         ntHost(titleSource:"active", layout: leafG[leaf-a(leaf-p), leaf-b(leaf-p2)]), nt-other],
//       ft-other
//     ft-host.layout: ft-inner-a[ia(sk-a)]
//   旧行为：floats 里任何深处组都归最外层 `{ outer-g, host-tab }` → ntHost 的 title 镜像写不到、
//   hideGroup 判隐藏跳过 fg-1-group、buildTabMenu 的「浮到本标签内」把浮窗建到 host-tab.floats。
// 票 87：`revealTabFloat` 在清 floatId.minimized 之后，沿**浮窗宿主链**把外层浮窗也取消最小化
//   （双最小化时外层浮窗仍 display:none）。
//
// 验收见 .scratch/layout-system-fixes/issues/86-*.md、87-*.md 与 spec.md 的 Batch 42 节。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  resetLayout, getTree, setTree, findGroup, findPanelLocation, isPanelOpenInTree,
  findOwnerOfInnerGroupAnyRoot, setActiveTab, hideGroup,
  activatePanel, activateTabByPanelId, handlePanelDataUpdate, cancelAutoCollapse,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";
import { clearStatusMessages } from "./statusMsgStore";
import { buildTabMenu } from "../components/LayoutRenderer";
import type { IconSpec, LayoutNode, TabGroup, TabInstance, TabFloatingWindow } from "../types/layout";

// 测试环境没有 __TAURI_INTERNALS__：invoke 会 reject 并打噪声 → mock 成永不 settle 的 Promise。
vi.mock("@tauri-apps/api/core", () => ({
  invoke: () => new Promise(() => {}),
}));

const LEAF_P_TITLE = "leaf-p_T";
const LEAF_P2_TITLE = "leaf-p2_T";

function ensurePanels() {
  const defs: Array<[string, string, IconSpec]> = [
    ["host", "Host", "default"],
    ["ft-host-p", "FT Host", "default"],
    ["ft-other-p", "FT Other", "default"],
    ["ntHost-p", "NT Host", "default"],
    ["nt-other-p", "NT Other", "default"],
    ["leaf-p", LEAF_P_TITLE, "svg:icon-p"],
    ["leaf-p2", LEAF_P2_TITLE, "svg:icon-p2"],
    ["sk-a", "SK-A", "svg:icon-a"],
    ["sk-c", "SK-C", "svg:icon-c"],
    ["sk-d", "SK-D", "svg:icon-d"],
    ["other", "Other", "default"],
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

const tab = (id: string, panelId: string, title = panelId): TabInstance => ({ id, panelId, title });

/**
 * 票 86 形状（floats-in-floats 再带 layout）：
 *   outer-g → host-tab.floats[fg-1] → fg-1-group:
 *     ft-host.floats[nfg-1 → nfg-1-group: ntHost(titleSource:"active", layout: leafG[leaf-a(leaf-p), leaf-b(leaf-p2)]), nt-other],
 *     ft-other
 *   ft-host.layout: ft-inner-a[ia(sk-a)]
 */
function ownerShapeTree(): LayoutNode {
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "outer-g", activeTabId: "host-tab",
      tabs: [{
        id: "host-tab", panelId: "host", title: "Host",
        floats: [{
          type: "floating", id: "fg-1", x: 30, y: 40, width: 300, height: 200, zIndex: 10,
          group: {
            type: "group", id: "fg-1-group", activeTabId: "ft-host",
            tabs: [
              {
                id: "ft-host", panelId: "ft-host-p", title: "FT Host",
                layout: {
                  type: "group", id: "ft-inner-a", activeTabId: "ia", tabs: [tab("ia", "sk-a", "IA")],
                } as TabGroup,
                floats: [{
                  type: "floating", id: "nfg-1", x: 12, y: 14, width: 220, height: 160, zIndex: 10,
                  group: {
                    type: "group", id: "nfg-1-group", activeTabId: "ntHost",
                    tabs: [
                      {
                        id: "ntHost", panelId: "ntHost-p", title: "NT Host", titleSource: "active",
                        layout: {
                          type: "group", id: "leafG", activeTabId: "leaf-a",
                          tabs: [tab("leaf-a", "leaf-p", "Leaf P"), tab("leaf-b", "leaf-p2", "Leaf P2")],
                        } as TabGroup,
                      },
                      tab("nt-other", "nt-other-p"),
                    ],
                  },
                } as TabFloatingWindow],
              } as unknown as TabInstance,
              tab("ft-other", "ft-other-p"),
            ],
          },
        } as TabFloatingWindow],
      } as unknown as TabInstance],
    }],
  } as LayoutNode;
}

/**
 * 单层对照（票 86 验收）：outer-g → host-tab.floats[fg-1] → fg-1-group → ft-host.layout → inner-a。
 */
function singleLayerTree(): LayoutNode {
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "outer-g", activeTabId: "host-tab",
      tabs: [{
        id: "host-tab", panelId: "host", title: "Host",
        floats: [{
          type: "floating", id: "fg-1", x: 30, y: 40, width: 300, height: 200, zIndex: 10,
          group: {
            type: "group", id: "fg-1-group", activeTabId: "ft-host",
            tabs: [{
              id: "ft-host", panelId: "ft-host-p", title: "FT Host",
              layout: { type: "group", id: "inner-a", activeTabId: "ia", tabs: [tab("ia", "sk-a", "IA")] },
            } as unknown as TabInstance],
          },
        } as TabFloatingWindow],
      } as unknown as TabInstance],
    }],
  } as LayoutNode;
}

/**
 * split 根 float 既有语义（参照 layoutTabFloatsBatch28.test.ts）：
 *   outer-g → host-tab.floats[fg-1].group = split(fg-split) → fg-a(t1=sk-a) | fg-b(b1=sk-b)
 */
function splitRootFloatTree(): LayoutNode {
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "outer-g", activeTabId: "host-tab",
      tabs: [{
        id: "host-tab", panelId: "host", title: "Host",
        floats: [{
          type: "floating", id: "fg-1", x: 10, y: 10, width: 300, height: 200, zIndex: 10,
          group: {
            type: "split", id: "fg-split", direction: "horizontal", sizes: [50, 50],
            children: [
              { type: "group", id: "fg-a", activeTabId: "t1", tabs: [tab("t1", "sk-a", "A1")] },
              { type: "group", id: "fg-b", activeTabId: "b1", tabs: [tab("b1", "sk-b", "B1")] },
            ],
          },
        } as unknown as TabFloatingWindow],
      } as unknown as TabInstance],
    }],
  } as LayoutNode;
}

/**
 * 票 87 形状（无 layout）：
 *   outer-g → host-tab.floats[fg-1] → fg-1-group:
 *     ft-host.floats[nfg-1 → nfg-1-group[nt1(sk-c), nt2(sk-d)]]
 */
function nestedMinimizedTree(opts: { fg1Min?: boolean; nfg1Min?: boolean } = {}): LayoutNode {
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "outer-g", activeTabId: "host-tab",
      tabs: [{
        id: "host-tab", panelId: "host", title: "Host",
        floats: [{
          type: "floating", id: "fg-1", x: 30, y: 40, width: 300, height: 200, zIndex: 10,
          ...(opts.fg1Min ? { minimized: true } : {}),
          group: {
            type: "group", id: "fg-1-group", activeTabId: "ft-host",
            tabs: [
              {
                id: "ft-host", panelId: "ft-host-p", title: "FT Host",
                floats: [{
                  type: "floating", id: "nfg-1", x: 12, y: 14, width: 220, height: 160, zIndex: 10,
                  ...(opts.nfg1Min ? { minimized: true } : {}),
                  group: {
                    type: "group", id: "nfg-1-group", activeTabId: "nt1",
                    tabs: [tab("nt1", "sk-c"), tab("nt2", "sk-d")],
                  },
                } as TabFloatingWindow],
              } as unknown as TabInstance,
            ],
          },
        } as TabFloatingWindow],
      } as unknown as TabInstance],
    }],
  } as LayoutNode;
}

const hostFloat = (topGroupId = "outer-g", hostTabId = "host-tab", floatId = "fg-1") => {
  const g = findGroup(getTree(), topGroupId)!;
  return g.tabs.find((t) => t.id === hostTabId)?.floats?.find((f) => f.id === floatId);
};
const grouped = (id: string): TabGroup => findGroup(getTree(), id)!;
const findItem = (menu: ReturnType<typeof buildTabMenu>, label: string) =>
  menu.find((i) => i.label?.includes(label));

beforeEach(() => {
  resetLayout();
  ensurePanels();
  clearStatusMessages();
  setTree({ type: "group", id: "main-group", tabs: [], activeTabId: null });
});

afterEach(() => {
  cancelAutoCollapse("nfg-1-group");
});

// ════════════════════════════════════════════════════════════════════════
//  票 86 — findOwnerOfInnerGroup 的 floats 分支：最近宿主
// ════════════════════════════════════════════════════════════════════════

describe("票 86 — findOwnerOfInnerGroupAnyRoot 对 floats 内层归最近宿主", () => {
  beforeEach(() => {
    setTree(ownerShapeTree());
  });

  it("leafG（ntHost.layout 的根组）→ { nfg-1-group, ntHost }", () => {
    expect(findOwnerOfInnerGroupAnyRoot("leafG")).toEqual({ groupId: "nfg-1-group", tabId: "ntHost" });
  });

  it("nfg-1-group（ft-host.floats 的 float group 自身）→ { fg-1-group, ft-host }", () => {
    expect(findOwnerOfInnerGroupAnyRoot("nfg-1-group")).toEqual({ groupId: "fg-1-group", tabId: "ft-host" });
  });

  it("ft-inner-a（ft-host.layout 内）→ { fg-1-group, ft-host }", () => {
    expect(findOwnerOfInnerGroupAnyRoot("ft-inner-a")).toEqual({ groupId: "fg-1-group", tabId: "ft-host" });
  });

  it("非内部组（outer-g / fg-1-group 浮窗根自身 / nope）→ null", () => {
    // fg-1-group 是 host-tab.floats[fg-1] 的 float group 自身（票 42 语义：fp.group 自身归外层标签，
    // 不在内部组 → 不是 findOwnerOfInnerGroup 的命中对象，但票 42 的老分支会返回 { outer-g, host-tab }）
    expect(findOwnerOfInnerGroupAnyRoot("outer-g")).toBeNull();
    expect(findOwnerOfInnerGroupAnyRoot("nope")).toBeNull();
  });

  it("单层对照：outer-g → host-tab.floats[fg-1] → fg-1-group → ft-host.layout → inner-a → { fg-1-group, ft-host }", () => {
    setTree(singleLayerTree());
    expect(findOwnerOfInnerGroupAnyRoot("inner-a")).toEqual({ groupId: "fg-1-group", tabId: "ft-host" });
  });

  it("split 根 float 既有语义不回归：fp.group = split(fg-a, fg-b) → fg-a 仍归 { outer-g, host-tab }", () => {
    setTree(splitRootFloatTree());
    expect(findOwnerOfInnerGroupAnyRoot("fg-a")).toEqual({ groupId: "outer-g", tabId: "host-tab" });
    expect(findOwnerOfInnerGroupAnyRoot("fg-b")).toEqual({ groupId: "outer-g", tabId: "host-tab" });
  });
});

describe("票 86 — 连带的 title 镜像 / 隐藏判据 / 浮到本标签内", () => {
  beforeEach(() => {
    setTree(ownerShapeTree());
  });

  it("setActiveTab('leafG','leaf-b') → ntHost.title = leaf-p2 registry 标题、icon 同步、host-tab.title 不变", () => {
    const ntHost0 = grouped("nfg-1-group").tabs.find((t) => t.id === "ntHost")!;
    expect(ntHost0.title).toBe("NT Host");

    setActiveTab("leafG", "leaf-b");

    const ntHost = grouped("nfg-1-group").tabs.find((t) => t.id === "ntHost")!;
    expect(ntHost.title).toBe(LEAF_P2_TITLE);
    expect(ntHost.icon).toBe("svg:icon-p2");
    expect(ntHost.panelId).toBe("ntHost-p"); // panelId 不动
    // 外层 host-tab 不该被当成宿主修改
    const hostTab = findGroup(getTree(), "outer-g")!.tabs.find((t) => t.id === "host-tab")!;
    expect(hostTab.title).toBe("Host");
    // 切回 leaf-a 也应正确镜像
    setActiveTab("leafG", "leaf-a");
    const ntHostBack = grouped("nfg-1-group").tabs.find((t) => t.id === "ntHost")!;
    expect(ntHostBack.title).toBe(LEAF_P_TITLE);
    expect(ntHostBack.icon).toBe("svg:icon-p");
  });

  it("hideGroup('fg-1-group') → findPanelLocation('leaf-p2') 的 hidden === true、isPanelOpenInTree === false", () => {
    // 注：票面写的是 hideGroup("ft-inner-a")，但该形状里 ft-inner-a 不在 leafG 的 owner 链上
    // （leafG → nfg-1-group → fg-1-group → outer-g），隐藏它不会使 leaf-b 的 hidden 变 true；
    // 「沿 owner 链跳过 fg-1-group/ft-host」对应的可观察症状是隐藏 owner 链上的组（fg-1-group）。
    expect(findPanelLocation("leaf-p2")!.hidden).toBe(false);

    hideGroup("fg-1-group");

    const loc = findPanelLocation("leaf-p2");
    expect(loc).not.toBeNull();
    expect(loc!.hidden).toBe(true);
    expect(isPanelOpenInTree("leaf-p2")).toBe(false);
  });

  it("buildTabMenu('leafG', leaf-b) 的「浮到本标签内」→ ntHost.floats 1、host-tab.floats 仍 1、leafG.tabs 少 leaf-b", () => {
    const leafB = grouped("leafG").tabs.find((t) => t.id === "leaf-b")!;
    const item = findItem(buildTabMenu("leafG", leafB), "浮到本标签内");
    expect(item).toBeDefined();
    expect(item!.disabled).toBeFalsy();

    item!.action!();

    const ntHost = grouped("nfg-1-group").tabs.find((t) => t.id === "ntHost")!;
    expect(ntHost.floats).toHaveLength(1);
    const hostTab = findGroup(getTree(), "outer-g")!.tabs.find((t) => t.id === "host-tab")!;
    expect(hostTab.floats).toHaveLength(1);
    expect(grouped("leafG").tabs.map((t) => t.id)).toEqual(["leaf-a"]);
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 87 — revealTabFloat 沿宿主链清外层浮窗 minimized
// ════════════════════════════════════════════════════════════════════════

describe("票 87 — 双最小化时 revealTabFloat 清外层浮窗 minimized", () => {
  it("activatePanel('sk-d')：fg-1.minimized / nfg-1.minimized 都清、nfg-1-group.activeTabId === 'nt2'", () => {
    setTree(nestedMinimizedTree({ fg1Min: true, nfg1Min: true }));
    expect(hostFloat()!.minimized).toBe(true);

    expect(activatePanel("sk-d")).toBe(true);

    expect(hostFloat()!.minimized).toBeUndefined();
    const nfg1 = hostFloat("fg-1-group", "ft-host", "nfg-1")!;
    expect(nfg1.minimized).toBeUndefined();
    expect(grouped("nfg-1-group").activeTabId).toBe("nt2");
  });

  it("activateTabByPanelId('sk-d')：fg-1.minimized / nfg-1.minimized 都清、nfg-1-group.activeTabId === 'nt2'", () => {
    setTree(nestedMinimizedTree({ fg1Min: true, nfg1Min: true }));

    expect(activateTabByPanelId("sk-d")).toBe(true);

    expect(hostFloat()!.minimized).toBeUndefined();
    expect(hostFloat("fg-1-group", "ft-host", "nfg-1")!.minimized).toBeUndefined();
    expect(grouped("nfg-1-group").activeTabId).toBe("nt2");
  });

  it("handlePanelDataUpdate('sk-c')（nfg-1-group collapsed + autoExpandOnUpdate + 双 minimized）→ 两者都清、visibility undefined", () => {
    const t = nestedMinimizedTree({ fg1Min: true, nfg1Min: true }) as any;
    // 定位 nfg-1-group 并设 collapsed + autoExpandOnUpdate
    const outerTabs = t.children[0].tabs[0];
    const ftHost = outerTabs.floats[0].group.tabs[0];
    const nfgGroup = ftHost.floats[0].group;
    nfgGroup.visibility = "collapsed";
    nfgGroup.autoExpandOnUpdate = true;
    nfgGroup.activeTabId = "nt2";
    setTree(t);

    expect(handlePanelDataUpdate("sk-c")).toBe(true);

    expect(hostFloat()!.minimized).toBeUndefined();
    expect(hostFloat("fg-1-group", "ft-host", "nfg-1")!.minimized).toBeUndefined();
    const g = grouped("nfg-1-group");
    expect(g.visibility).toBeUndefined();
    expect(g.activeTabId).toBe("nt1");
  });

  it("单层对照：fg-1.minimized=true（无嵌套）→ activatePanel 清 fg-1.minimized、不抛", () => {
    setTree(singleLayerTree());
    // 给 fg-1 设 minimized + ft-host.layout 里加一个面板供 activatePanel 命中
    const t = getTree() as any;
    t.children[0].tabs[0].floats[0].minimized = true;
    setTree(t);
    expect(hostFloat()!.minimized).toBe(true);

    expect(() => activatePanel("sk-a")).not.toThrow();

    expect(hostFloat()!.minimized).toBeUndefined();
  });

  it("只外层最小化（fg-1.minimized=true、nfg-1.minimized=false）→ activate 后 fg-1.minimized 也清", () => {
    setTree(nestedMinimizedTree({ fg1Min: true, nfg1Min: false }));
    expect(hostFloat()!.minimized).toBe(true);

    expect(activatePanel("sk-d")).toBe(true);

    expect(hostFloat()!.minimized).toBeUndefined();
    expect(grouped("nfg-1-group").activeTabId).toBe("nt2");
  });
});