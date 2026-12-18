// ── 票 02：隐藏的祖先 split 要算隐藏，激活时逐层恢复 ──
//
// 症状：被隐藏整列（hidden 挂在祖先 split 上）里的面板，工具栏面板管理显示「已打开」；
// 点「打开面板」没有反应（列还是隐藏）；「切换面板」反而把标签删掉。
//
// 修法：
//  1. toTreeLocation() 的 hidden 沿祖先 split 链继承（内部布局命中时外层组及祖先同样查）；
//  2. expandCollapsedAncestors() 把路径上 collapsed 与 hidden 的祖先 split 都恢复 expanded；
//  3. ensurePositiveSizesAlongPath() 负责把 0 尺寸补回来（已有）。

import { describe, it, expect, beforeEach } from "vitest";
import {
  resetLayout, setTree, getTree, findGroup, findSplit,
  findPanelLocation, isPanelOpenInTree, togglePanelInTree, activatePanel,
} from "./layoutStore";
import { registerPanel } from "./panelRegistry";
import type { LayoutNode, TabGroup, TabInstance } from "../types/layout";

const mk = (id: string) => ({
  id, title: id, icon: "default" as const, defaultView: "main",
  views: [{ id: "main", title: id, render: () => null }],
});

const tab = (panelId: string, id: string): TabInstance => ({ id, panelId, title: panelId, icon: "notes" });

beforeEach(() => {
  for (const p of ["notes", "sessions", "files", "sk-left", "sk-right"]) registerPanel(mk(p));
  resetLayout();
});

/**
 * root(horizontal, sizes [25, 0])
 *  ├─ sidebar (group, sessions)
 *  └─ col (split, **visibility: hidden**, sizes [0]) → 整列隐藏时槽位被收成 0
 *       └─ gg (group, visibility: hidden)
 *            └─ tab-notes (notes)
 */
function hiddenColumnTree(): LayoutNode {
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [25, 0],
    children: [
      { type: "group", id: "sidebar", tabs: [tab("sessions", "s1")], activeTabId: "s1" },
      {
        type: "split", id: "col", direction: "vertical", visibility: "hidden", sizes: [0],
        children: [
          { type: "group", id: "gg", tabs: [tab("notes", "tab-notes")], activeTabId: "tab-notes" },
        ],
      },
    ],
  };
}

/** 内部布局命中：外层组 hidden，内部命中外层组及其祖先都要查。 */
function innerHiddenTree(outerVisibility?: "hidden"): LayoutNode {
  const host: TabInstance = {
    ...tab("sk-left", "tab-A"),
    layout: {
      type: "split", id: "inner-split", direction: "horizontal", sizes: [50, 50],
      children: [
        { type: "group", id: "inner-a", tabs: [tab("sk-left", "in-a")], activeTabId: "in-a" },
        { type: "group", id: "inner-b", tabs: [tab("sk-right", "in-b")], activeTabId: "in-b" },
      ],
    },
  };
  const outer: TabGroup = {
    type: "group", id: "op-g", tabs: [host, tab("notes", "tab-B")], activeTabId: "tab-B",
    ...(outerVisibility ? { visibility: outerVisibility } : {}),
  };
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [50, 50],
    children: [
      { type: "group", id: "left", tabs: [tab("sessions", "s1")], activeTabId: "s1" },
      outer,
    ],
  };
}

const visOf = (id: string): string => {
  const g = findGroup(getTree(), id);
  if (g) return g.visibility || "expanded";
  return findSplit(getTree(), id)?.visibility || "expanded";
};

describe("hidden 沿祖先 split 继承（票 02）", () => {
  it("祖先 split hidden → findPanelLocation().hidden === true、isPanelOpenInTree === false", () => {
    setTree(hiddenColumnTree());
    const loc = findPanelLocation("notes");
    expect(loc).not.toBeNull();
    expect(loc?.where).toBe("tree");
    expect(loc?.hidden).toBe(true);
    // 组自己仍是 expanded —— 早先只看组自身，漏掉祖先 split
    expect(visOf("gg")).toBe("expanded");
    expect(isPanelOpenInTree("notes")).toBe(false);
  });

  it("祖先 split 未隐藏 → hidden === false（不误报）", () => {
    const t = hiddenColumnTree() as any;
    delete t.children[1].visibility;
    setTree(t);
    expect(findPanelLocation("notes")?.hidden).toBe(false);
    expect(isPanelOpenInTree("notes")).toBe(true);
  });

  it("隔两层的祖先 split hidden 也算（不只直接父级）", () => {
    setTree({
      type: "split", id: "root", direction: "horizontal", sizes: [25, 75],
      children: [
        { type: "group", id: "sidebar", tabs: [tab("sessions", "s1")], activeTabId: "s1" },
        {
          type: "split", id: "col", direction: "vertical", sizes: [100],
          children: [{
            type: "split", id: "mid", direction: "vertical", visibility: "hidden", sizes: [100],
            children: [{ type: "group", id: "gg", tabs: [tab("notes", "tab-notes")], activeTabId: "tab-notes" }],
          }],
        },
      ],
    } as any);
    // 直接父 split（mid）hidden；更外层 col 是 expanded
    expect(findPanelLocation("notes")?.hidden).toBe(true);
    // 反过来：只有最外层 split hidden，直接父级 expanded
    setTree({
      type: "split", id: "root", direction: "horizontal", sizes: [25, 75],
      children: [
        { type: "group", id: "sidebar", tabs: [tab("sessions", "s1")], activeTabId: "s1" },
        {
          type: "split", id: "col", direction: "vertical", visibility: "hidden", sizes: [100],
          children: [{
            type: "split", id: "mid", direction: "vertical", sizes: [100],
            children: [{ type: "group", id: "gg", tabs: [tab("notes", "tab-notes")], activeTabId: "tab-notes" }],
          }],
        },
      ],
    } as any);
    expect(findPanelLocation("notes")?.hidden).toBe(true);
  });

  it("内部布局命中：外层组 hidden → hidden === true", () => {
    setTree(innerHiddenTree("hidden"));
    expect(findPanelLocation("sk-right")?.hidden).toBe(true);
    expect(findPanelLocation("sk-right")?.where).toBe("tree");
    expect(isPanelOpenInTree("sk-right")).toBe(false);
  });

  it("内部布局命中：外层组的**祖先 split** hidden → hidden === true", () => {
    const t = innerHiddenTree() as any;
    // 给外层组 op-g 套一个 hidden 的包装 split
    const op = t.children[1];
    t.children[1] = { type: "split", id: "wrap", direction: "vertical", visibility: "hidden", sizes: [100], children: [op] };
    setTree(t);
    expect(findPanelLocation("sk-right")?.hidden).toBe(true);
    expect(isPanelOpenInTree("sk-right")).toBe(false);
  });
});

describe("激活路径逐层恢复祖先 split（票 02）", () => {
  it("togglePanelInTree：hidden 祖先 → 展开而不是删标签", () => {
    setTree(hiddenColumnTree());
    const before = findGroup(getTree(), "gg")!.tabs.map((t) => t.panelId);
    expect(togglePanelInTree("notes")).toBe(true);

    // 标签仍在树内（早先这里走 removeTab 把标签删掉）
    const after = findGroup(getTree(), "gg")!;
    expect(after.tabs.map((t) => t.panelId)).toEqual(before);
    // 祖先 split 恢复可见、尺寸恢复
    expect(visOf("col")).toBe("expanded");
    expect((findSplit(getTree(), "root") as any).sizes[1]).toBeGreaterThan(0);
    const loc = findPanelLocation("notes");
    expect(loc?.hidden).toBe(false);
    expect(isPanelOpenInTree("notes")).toBe(true);
  });

  it("activatePanel：hidden 祖先 → 祖先 split 可见、路径 sizes 全为正", () => {
    setTree(hiddenColumnTree());
    // 组自己 hidden + 祖先 split hidden（「整列隐藏」的常见形态）
    const t = hiddenColumnTree() as any;
    t.children[1].children[0].visibility = "hidden";
    setTree(t);
    expect(activatePanel("notes")).toBe(true);

    expect(visOf("col")).toBe("expanded");
    expect(visOf("gg")).toBe("expanded");
    const root = getTree() as any;
    expect(root.sizes.every((s: number) => s > 0)).toBe(true);
    expect(root.sizes.reduce((a: number, b: number) => a + b, 0)).toBeCloseTo(100, 5);
    expect(findPanelLocation("notes")?.hidden).toBe(false);
  });

  it("多层 hidden + collapsed 混在路径上：activatePanel 后全部 expanded", () => {
    setTree({
      type: "split", id: "root", direction: "horizontal", sizes: [25, 75],
      children: [
        { type: "group", id: "sidebar", tabs: [tab("sessions", "s1")], activeTabId: "s1" },
        {
          type: "split", id: "col", direction: "vertical", visibility: "hidden", sizes: [100],
          children: [{
            type: "split", id: "mid", direction: "vertical", visibility: "collapsed", sizes: [100],
            children: [{ type: "group", id: "gg", tabs: [tab("notes", "tab-notes")], activeTabId: "tab-notes" }],
          }],
        },
      ],
    } as any);
    expect(findPanelLocation("notes")?.hidden).toBe(true);
    expect(activatePanel("notes")).toBe(true);
    expect(visOf("col")).toBe("expanded");
    expect(visOf("mid")).toBe("expanded");
    expect(findPanelLocation("notes")?.hidden).toBe(false);
  });

  it("内部布局命中 + 祖先 split hidden → togglePanelInTree 展开隐藏列并切到外层标签", () => {
    const t = innerHiddenTree() as any;
    const op = t.children[1];
    t.children[1] = { type: "split", id: "wrap", direction: "vertical", visibility: "hidden", sizes: [100], children: [op] };
    setTree(t);

    expect(togglePanelInTree("sk-right")).toBe(true);
    expect(visOf("wrap")).toBe("expanded");
    expect(findGroup(getTree(), "op-g")?.activeTabId).toBe("tab-A");
    expect(isPanelOpenInTree("sk-right")).toBe(true);
    // 内层标签没被删
    expect(findGroup(getTree(), "inner-b")?.tabs.map((t2) => t2.panelId)).toContain("sk-right");
  });
});