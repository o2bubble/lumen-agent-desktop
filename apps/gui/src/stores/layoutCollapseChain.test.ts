// ── 折叠「上移」与活动栏包装列对账 ──
//
// 2026-12-09 用户实测两个症状：
//  1. 底边栏「输入」标签的内部布局只有一个可见组，折叠它 → 只剩一条标签条 + 一大片
//     空白（用户：「折叠的方向不对，不应该竖直方向么」）。折叠的意义是让空间给兄弟，
//     没有兄弟可让就该把折叠交给宿主（面板整体收成条）。
//  2. 点顶部「切换边栏」→ 左侧一片空白。activity 组折叠着、包装列却是展开的 ——
//     整列 25% 宽只装了 48px 图标条。包装列的折叠状态要跟组对账（旧持久化 bug
//     曾让列的 collapsed 在重启后丢失，留下这种坏状态）。

import { describe, it, expect, beforeEach } from "vitest";
import {
  setTree, getTree, findGroup, findSplit, toggleGroupCollapse, toggleLeftColumn,
  restoreLayout, resetLayout, serializeLayout, deserializeLayout, ensureGroupVisible,
} from "./layoutStore";
import type { LayoutNode, TabGroup } from "../types/layout";

const tab = (panelId: string, id = `tab-${panelId}-x`) => ({ id, panelId, title: panelId });

/** 底边栏形态：activity-bottom 组，标签自带内部布局，内部只有一个可见组（另一个 hidden）。 */
function bottomPanelTree(innerSiblingVisible = false): LayoutNode {
  const hostTab: any = {
    id: "t-input", panelId: "sessions", title: "输入",
    layout: {
      type: "split", id: "inner", direction: "horizontal",
      sizes: innerSiblingVisible ? [70, 30] : [100, 0],
      children: [
        { type: "group", id: "g-input", tabs: [tab("sessions", "i1")], activeTabId: "i1" },
        {
          type: "group", id: "g-side",
          ...(innerSiblingVisible
            ? { tabs: [tab("notes", "i2")], activeTabId: "i2" }
            : { visibility: "hidden", tabs: [], activeTabId: null }),
        },
      ],
    },
  };
  return {
    type: "split", id: "root", direction: "vertical", sizes: [64, 36],
    children: [
      { type: "group", id: "editor", tabs: [tab("notes", "e1")], activeTabId: "e1" },
      {
        type: "group", id: "bottom", tabStyle: "activity-bottom",
        tabs: [hostTab], activeTabId: "t-input",
      } as TabGroup,
    ],
  };
}

const visOf = (id: string): string => {
  const g = findGroup(getTree(), id);
  if (g) return g.visibility || "expanded";
  const s = findSplit(getTree(), id);
  return s?.visibility || "expanded";
};

beforeEach(() => resetLayout());

describe("折叠上移：唯一可见子节点的折叠交给宿主", () => {
  it("底边栏内部唯一可见组折叠 → 宿主组折叠（整体收成条），自己恢复展开", () => {
    setTree(bottomPanelTree(false));
    toggleGroupCollapse("g-input");
    expect(visOf("bottom")).toBe("collapsed");   // 面板整体收成条（竖直方向）
    expect(visOf("g-input")).toBe("expanded");   // 组本身没被折 —— 之后展开宿主即恢复内容
  });

  it("再展开宿主 → 内容直接回来（无需再展开内层组）", () => {
    setTree(bottomPanelTree(false));
    toggleGroupCollapse("g-input");
    toggleGroupCollapse("bottom");
    expect(visOf("bottom")).toBe("expanded");
    expect(visOf("g-input")).toBe("expanded");
  });

  it("内部有可见兄弟时**不**上移：就地折叠，兄弟吸收空间", () => {
    setTree(bottomPanelTree(true));
    toggleGroupCollapse("g-input");
    expect(visOf("g-input")).toBe("collapsed");
    expect(visOf("bottom")).toBe("expanded");
  });
});

describe("标签内部布局根是**单个组**（不是 split）时，折叠同样上移", () => {
  it("内部布局只有一个组：折叠它 → 折叠宿主（否则内容区只剩一条标签条 + 空白）", () => {
    const hostTab: any = {
      id: "t-solo", panelId: "sessions", title: "单组",
      // 注意：layout 的根直接是一个 group（不是 split）
      layout: { type: "group", id: "solo", tabs: [tab("notes", "s1")], activeTabId: "s1" },
    };
    setTree({
      type: "split", id: "root", direction: "vertical", sizes: [64, 36],
      children: [
        { type: "group", id: "editor", tabs: [tab("notes", "e1")], activeTabId: "e1" },
        { type: "group", id: "bottom", tabStyle: "activity-bottom", tabs: [hostTab], activeTabId: "t-solo" },
      ],
    } as any);
    toggleGroupCollapse("solo");
    // 组本身恢复展开，宿主整体收起 —— 与 split 根的情形同一语义
    expect(visOf("solo")).toBe("expanded");
    expect(visOf("bottom")).toBe("collapsed");
  });

  it("外层树里的组有兄弟接空间：就地折叠，不误伤别人", () => {
    setTree({
      type: "split", id: "root", direction: "horizontal", sizes: [50, 50],
      children: [
        { type: "group", id: "rootish", tabs: [tab("notes", "r1")], activeTabId: "r1" },
        { type: "group", id: "sib", tabs: [tab("notes", "s2")], activeTabId: "s2" },
      ],
    });
    toggleGroupCollapse("rootish");
    expect(visOf("rootish")).toBe("collapsed");
  });
});

describe("右侧活动栏：折叠目标是**整列**，点在图标条上能真正展开", () => {
  /**
   * 用户实测的现场：右侧 activity-right 组挂在多级垂直 split 里
   * （root(horizontal) → 3d78(vertical) → a0ad(vertical) → 4596(vertical) → group）。
   * 折叠这一组时旧逻辑折了链中间的 4596 —— 沿**高度**收缩成顶部一小块图标 +
   * 下方大片空白；点图标只展开「顶层列」(3d78)，4596 仍是折叠的 → 点不开。
   */
  const rightColumnTree = (): LayoutNode => ({
    type: "split", id: "root", direction: "horizontal", sizes: [60, 40],
    children: [
      { type: "group", id: "center", tabs: [tab("notes", "c1")], activeTabId: "c1" },
      {
        type: "split", id: "col", direction: "vertical", sizes: [100],
        children: [{
          type: "split", id: "mid", direction: "vertical", sizes: [100],
          children: [{
            type: "split", id: "inner-wrap", direction: "vertical", sizes: [100],
            children: [{
              type: "group", id: "chat", tabStyle: "activity-right",
              tabs: [tab("chat-messages", "ch1"), tab("chat-messages", "ch2")], activeTabId: "ch1",
            } as TabGroup],
          }],
        }],
      },
    ],
  });

  it("折叠 activity-right 组 → 折叠最顶层列 col，链中间的 split 保持展开", () => {
    setTree(rightColumnTree());
    toggleGroupCollapse("chat");
    expect(visOf("col")).toBe("collapsed");        // 整列收成条（宽度方向）
    expect(visOf("mid")).toBe("expanded");         // 中间层不动
    expect(visOf("inner-wrap")).toBe("expanded");
    expect(visOf("chat")).toBe("collapsed");
  });

  it("折叠后点图标（ensureGroupVisible）→ 整条链都展开，不再「点不开」", () => {
    setTree(rightColumnTree());
    toggleGroupCollapse("chat");
    expect(visOf("col")).toBe("collapsed");
    // CollapsedColumnBar 的图标点击路径 = ensureGroupVisible
    ensureGroupVisible("chat");
    expect(visOf("col")).toBe("expanded");
    expect(visOf("chat")).toBe("expanded");
  });

  it("坏数据自愈：组已展开但链中间 split 折叠着 → ensureGroupVisible 逐层展开", () => {
    const t = rightColumnTree() as any;
    t.children[1].children[0].children[0].visibility = "collapsed"; // inner-wrap 折着
    setTree(t);
    ensureGroupVisible("chat");
    expect(visOf("inner-wrap")).toBe("expanded");
    expect(visOf("col")).toBe("expanded");
  });
});

describe("活动栏包装列对账（左侧空白）", () => {
  const brokenSidebar = (): any => ({
    floatingPanels: [],
    tauriWindows: [],
    tree: {
      type: "split", id: "root", direction: "horizontal", sizes: [25, 75],
      children: [
        {
          type: "split", id: "sidebar-column", direction: "vertical", sizes: [100],
          // 旧 bug 留下的坏状态：列是展开的，组却折叠着 → 25% 宽只装一条 48px 图标条
          children: [{
            type: "group", id: "sidebar-left", tabStyle: "activity", visibility: "collapsed",
            tabs: [tab("sessions", "s1")], activeTabId: "s1",
          }],
        },
        { type: "group", id: "center", tabs: [tab("notes", "c1")], activeTabId: "c1" },
      ],
    },
  });

  it("restoreLayout 修正历史坏数据：列跟着组一起折叠", () => {
    restoreLayout(brokenSidebar());
    expect(visOf("sidebar-left")).toBe("collapsed");
    expect(visOf("sidebar-column")).toBe("collapsed");
  });

  it("顶部切换边栏：隐藏后再显示，不会出现「展开的列 + 折叠的组」空白", () => {
    setTree(brokenSidebar().tree);
    toggleLeftColumn();                       // 隐藏整列
    expect(visOf("sidebar-column")).toBe("hidden");
    toggleLeftColumn();                       // 再显示
    expect(visOf("sidebar-column")).toBe("collapsed"); // 列收成条，不留空白
  });

  it("组展开时列也可以正常展开（对账不会把正常状态改坏）", () => {
    restoreLayout({
      floatingPanels: [], tauriWindows: [],
      tree: {
        type: "split", id: "root", direction: "horizontal", sizes: [25, 75],
        children: [
          {
            type: "split", id: "sidebar-column", direction: "vertical", sizes: [100],
            children: [{
              type: "group", id: "sidebar-left", tabStyle: "activity",
              tabs: [tab("sessions", "s1")], activeTabId: "s1",
            }],
          },
          { type: "group", id: "center", tabs: [tab("notes", "c1")], activeTabId: "c1" },
        ],
      },
    });
    expect(visOf("sidebar-left")).toBe("expanded");
    expect(visOf("sidebar-column")).toBe("expanded");
  });

  it("重新序列化后列折叠状态保留（与持久化 round-trip 一致）", () => {
    restoreLayout(brokenSidebar());
    const saved = serializeLayout() as any;
    const back = deserializeLayout(JSON.parse(JSON.stringify(saved)));
    expect((back.tree as any).children[0].visibility).toBe("collapsed");
  });
});
