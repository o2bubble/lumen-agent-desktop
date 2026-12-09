// ── 面板管理：多挂载位置 ──
//
// 2026-12-09 用户要求：
//  1. 面板允许**不唯一**（可同时挂在多处），面板管理要能逐处区分 → findAllPanelLocations
//     + 二级菜单（Toolbar）。
//  2. 面板当前没有挂载过 → 打开它按默认位置挂载（mountPanelAtDefault / openPanelInTree）。
//
// 唯一性只约束 tab.id；「按面板找」的单数接口（findPanelLocation）保持「第一处」的
// 既有语义，不能因为多实例而改变行为。

import { describe, it, expect, beforeEach } from "vitest";
import {
  resetLayout, setTree, getTree, findGroup, findAllPanelLocations, findPanelLocation,
  panelLocationLabel, isPanelOpenInTree, mountPanelAtDefault, openPanelInTree,
  closePanelLocation, closeAllPanelInstances, addFloatingPanel, getFloatingPanels,
} from "./layoutStore";
import { registerPanel } from "./panelRegistry";
import type { LayoutNode } from "../types/layout";

beforeEach(() => {
  for (const id of ["sessions", "notes", "files", "deep"]) {
    registerPanel({
      id, title: id, icon: "default", defaultView: "main",
      views: [{ id: "main", title: id, render: () => null }],
    });
  }
  resetLayout();
});

const tab = (panelId: string, id = `tab-${panelId}`) => ({ id, panelId, title: panelId });

/** 同一面板挂两处：两个组各一个 tab。 */
const twoGroupsTree = (): LayoutNode => ({
  type: "split", id: "root", direction: "horizontal", sizes: [50, 50],
  children: [
    { type: "group", id: "left", tabs: [tab("sessions", "s1")], activeTabId: "s1" },
    { type: "group", id: "right", tabs: [tab("sessions", "s2")], activeTabId: "s2" },
  ],
});

describe("findAllPanelLocations —— 多处挂载", () => {
  it("同一面板挂在两个组 → 返回两处，各自带 groupId/tabId", () => {
    setTree(twoGroupsTree());
    const locs = findAllPanelLocations("sessions");
    expect(locs).toHaveLength(2);
    expect(locs.map((l) => (l.where === "tree" ? l.groupId : null)).sort()).toEqual(["left", "right"]);
    // 单数接口保持「第一处」
    const first = findPanelLocation("sessions");
    expect(first?.where).toBe("tree");
    expect(first && first.where === "tree" ? first.tabId : "").toBe("s1");
  });

  it("树内 + 浮窗都算位置；标签带上「浮窗」前缀", () => {
    setTree(twoGroupsTree());
    addFloatingPanel({
      type: "group", id: "float-1",
      tabs: [tab("notes", "f1")], activeTabId: "f1",
    }, 40, 40, 300, 200);
    const locs = findAllPanelLocations("notes");
    expect(locs).toHaveLength(1);            // 浮窗里这一处
    expect(locs[0].where).toBe("floating");
    expect(panelLocationLabel(locs[0])).toContain("notes"); // 带标签标题
    expect(getFloatingPanels()).toHaveLength(1);
  });

  it("标签内部布局里的命中：标签显示「外层 › 内层」", () => {
    const host: any = {
      id: "host", panelId: "files", title: "文件", icon: "default",
      layout: {
        type: "split", id: "inner", direction: "vertical", sizes: [100],
        children: [{ type: "group", id: "inner-g", tabs: [tab("deep", "d1")], activeTabId: "d1" }],
      },
    };
    setTree({
      type: "split", id: "root", direction: "horizontal", sizes: [100],
      children: [{ type: "group", id: "outer", tabs: [host], activeTabId: "host" }],
    } as any);
    const locs = findAllPanelLocations("deep");
    expect(locs).toHaveLength(1);
    const label = panelLocationLabel(locs[0]);
    expect(label).toContain("›");
    expect(label).toContain("文件"); // 外层标签标题
    expect(label).toContain("deep");  // 内层标签标题
  });

  it("一处隐藏、另一处可见：isPanelOpenInTree 为 true", () => {
    setTree({
      type: "split", id: "root", direction: "horizontal", sizes: [50, 50],
      children: [
        { type: "group", id: "left", visibility: "hidden", tabs: [tab("sessions", "s1")], activeTabId: "s1" },
        { type: "group", id: "right", tabs: [tab("sessions", "s2")], activeTabId: "s2" },
      ],
    } as any);
    expect(isPanelOpenInTree("sessions")).toBe(true);
    // 第一处是隐藏的 —— 位置标签要标出来
    const locs = findAllPanelLocations("sessions");
    expect(panelLocationLabel(locs[0])).not.toBe(panelLocationLabel(locs[1]));
  });
});

describe("默认位置挂载（没挂载过 → 按默认位置打开）", () => {
  it("sessions 未挂载 → openPanelInTree 挂到默认组 sidebar-left", () => {
    // resetLayout 的默认树里 sessions 已存在，先清掉它
    const t = getTree() as any;
    const strip = (node: any) => node.type === "split"
      ? { ...node, children: node.children.map(strip) }
      : { ...node, tabs: node.tabs.filter((x: any) => x.panelId !== "sessions") };
    setTree(strip(t));
    expect(findAllPanelLocations("sessions")).toHaveLength(0);

    expect(openPanelInTree("sessions")).toBe(true);
    const locs = findAllPanelLocations("sessions");
    expect(locs).toHaveLength(1);
    expect(locs[0].where === "tree" ? locs[0].groupId : "").toBe("sidebar-left");
  });

  it("mountPanelAtDefault 总是新增实例（用于「再打开一份」）", () => {
    setTree({
      type: "split", id: "root", direction: "horizontal", sizes: [100],
      children: [{ type: "group", id: "sidebar-left", tabs: [tab("sessions", "s1")], activeTabId: "s1" }],
    } as any);
    expect(findAllPanelLocations("sessions")).toHaveLength(1);
    expect(mountPanelAtDefault("sessions")).toBe(true);
    expect(findAllPanelLocations("sessions")).toHaveLength(2);
    // 两处都在同一个默认组里
    const g = findGroup(getTree(), "sidebar-left")!;
    expect(g.tabs.filter((x) => x.panelId === "sessions")).toHaveLength(2);
  });
});

describe("逐处关闭 / 全部关闭", () => {
  it("closePanelLocation 只关指定的那一处", () => {
    setTree(twoGroupsTree());
    const locs = findAllPanelLocations("sessions");
    const right = locs.find((l) => l.where === "tree" && l.groupId === "right")!;
    closePanelLocation(right);
    const after = findAllPanelLocations("sessions");
    expect(after).toHaveLength(1);
    expect(after[0].where === "tree" ? after[0].groupId : "").toBe("left");
  });

  it("closeAllPanelInstances 关掉树内与浮窗里的全部挂载", () => {
    setTree(twoGroupsTree());
    addFloatingPanel({
      type: "group", id: "float-1",
      tabs: [tab("sessions", "f1")], activeTabId: "f1",
    }, 40, 40, 300, 200);
    expect(findAllPanelLocations("sessions")).toHaveLength(3);
    expect(closeAllPanelInstances("sessions")).toBe(3);
    expect(findAllPanelLocations("sessions")).toHaveLength(0);
    expect(getFloatingPanels()).toHaveLength(0);
  });
});
