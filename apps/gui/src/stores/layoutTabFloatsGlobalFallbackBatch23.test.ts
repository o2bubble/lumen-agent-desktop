// ── Batch 23 / 票 55：全局浮窗 id 类函数加 tab.float（tab.floats）回退 ──
//
// 背景（已实测）：`FloatingPanelView` 同时服务全局浮窗（`anchor="viewport"`，在
// `floatingPanels` 里）和标签内部浮窗（`anchor="container"`，在 `tab.floats` 里）。
// 组件里标签条点击 / 复合条点击 / 标签右键菜单 / 停靠把手都只调**全局浮窗** store
// （`setActiveTabInFloating` / `removeTabFromFloating` / `removeChildFromFloatingTab` /
// `removeFloatingPanel`）。对 `tab.floats` 的 id（不在 `floatingPanels` 里）这些调用
// 原先全部静默 no-op。
//
// 修复：全局找不到时按 `findTabFloatHost(id)` 找宿主 `(groupId, tabId, float)`，
// 经 `mapGroupAcrossRoots` 写回。全局浮窗路径（`floatingPanels.find` 命中）原样不动。

import { describe, it, expect, beforeEach } from "vitest";
import {
  resetLayout, getTree, setTree, findGroup, addFloatingPanel, getFloatingPanels,
  setActiveTabInFloating, removeTabFromFloating, removeChildFromFloatingTab,
  removeFloatingPanel, findTabFloatHost,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";
import type { LayoutNode, TabInstance, TabFloatingWindow } from "../types/layout";

const PANEL_IDS = ["host", "sk-a", "sk-b", "sk-c", "sk-d"] as const;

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

const tab = (id: string, panelId: string): TabInstance => ({
  id, panelId, title: id.toUpperCase(), icon: "default",
});

/**
 * 主树宿主：outer-g 里 host-tab 带一个内部浮窗 fg-1，group 有 2 个普通标签（t1/t2）
 * 另加一个复合标签 cmp（children c1/c2）。
 */
function hostTreeWithFloat(): LayoutNode {
  const float: TabFloatingWindow = {
    type: "floating", id: "fg-1",
    x: 30, y: 40, width: 300, height: 200, zIndex: 10,
    group: {
      type: "group", id: "fg-1-group", activeTabId: "t1",
      tabs: [
        tab("t1", "sk-a"),
        tab("t2", "sk-b"),
        {
          id: "cmp", panelId: "", title: "CMP", icon: "default",
          activeChildId: "c1",
          children: [tab("c1", "sk-c"), tab("c2", "sk-d")],
        },
      ],
    },
  };
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "outer-g", activeTabId: "host-tab",
      tabs: [{
        id: "host-tab", panelId: "host", title: "HostTitle",
        floats: [float],
      }],
    }],
  };
}

/** 取主树 host-tab 的 floats（可能为 undefined：全部删光时 floats 键被去掉）。 */
function hostFloats() {
  const g = findGroup(getTree(), "outer-g")!;
  const hostTab = g.tabs.find((t) => t.id === "host-tab")!;
  return hostTab.floats;
}

function hostTab() {
  return findGroup(getTree(), "outer-g")!.tabs.find((t) => t.id === "host-tab")!;
}

beforeEach(() => {
  resetLayout();
  ensurePanels();
  setTree(hostTreeWithFloat());
});

describe("Batch 23 — findTabFloatHost 导出与查找", () => {
  it("按 float id 找到宿主 (groupId, tabId, float)", () => {
    const host = findTabFloatHost("fg-1");
    expect(host).not.toBeNull();
    expect(host!.groupId).toBe("outer-g");
    expect(host!.tabId).toBe("host-tab");
    expect(host!.float.id).toBe("fg-1");
    expect(host!.float.group.tabs.map((t) => t.id)).toEqual(["t1", "t2", "cmp"]);
  });

  it("查不到的 id → null", () => {
    expect(findTabFloatHost("no-such-float")).toBeNull();
  });
});

describe("Batch 23 — setActiveTabInFloating 回退到 tab.float", () => {
  it("fg-1（不在 floatingPanels）→ fg-1.group.activeTabId 切到 t2", () => {
    expect(getFloatingPanels().find((f) => f.id === "fg-1")).toBeUndefined();
    setActiveTabInFloating("fg-1", "t2");
    const fg = hostFloats()![0];
    expect(fg.group.activeTabId).toBe("t2");
  });

  it("未知 float id → no-op（不改宿主）", () => {
    const before = JSON.stringify(getTree());
    setActiveTabInFloating("no-such-float", "t2");
    expect(JSON.stringify(getTree())).toBe(before);
  });

  it("float.group 是 split 根时：切到子组里的标签，该子组的 activeTabId 改变", () => {
    const t = hostTreeWithFloat() as any;
    t.children[0].tabs[0].floats[0].group = {
      type: "split", id: "fg-1-split", direction: "horizontal", sizes: [50, 50],
      children: [
        { type: "group", id: "fg-1-left", activeTabId: "t1", tabs: [tab("t1", "sk-a")] },
        { type: "group", id: "fg-1-right", activeTabId: "t3", tabs: [tab("t3", "sk-c"), tab("t4", "sk-d")] },
      ],
    };
    setTree(t);
    setActiveTabInFloating("fg-1", "t4");
    const float = hostFloats()![0];
    const root = float.group as any;
    expect(root.type).toBe("split");
    expect(root.children[1].activeTabId).toBe("t4");
    expect(root.children[0].activeTabId).toBe("t1"); // 另一组不动
  });
});

describe("Batch 23 — removeTabFromFloating 回退到 tab.float", () => {
  it("摘 t1（原活动）→ 剩 t2 + cmp，activeTabId 回退到剩余最后一个（既有 removeTabFromFloatGroup 语义）", () => {
    removeTabFromFloating("fg-1", "t1");
    const fg = hostFloats()![0];
    expect(fg.group.tabs.map((t) => t.id)).toEqual(["t2", "cmp"]);
    expect(fg.group.activeTabId).toBe("cmp");
  });

  it("摘非活动 tab（t2）→ activeTabId 仍是 t1；摘活动 tab 时若剩单个 t2 → activeTabId 变 t2", () => {
    removeTabFromFloating("fg-1", "t2");
    expect(hostFloats()![0].group.activeTabId).toBe("t1");
    removeTabFromFloating("fg-1", "cmp");
    expect(hostFloats()![0].group.activeTabId).toBe("t1");
    removeTabFromFloating("fg-1", "t1");
    // 只剩 t1 时被摘空 → float 删除
    expect("floats" in hostTab()).toBe(false);
  });

  it("摘空 → 整个 float 被删、host-tab 无 floats 字段、宿主组/tab 仍在", () => {
    removeTabFromFloating("fg-1", "t1");
    removeTabFromFloating("fg-1", "t2");
    removeTabFromFloating("fg-1", "cmp");
    const ht = hostTab();
    expect("floats" in ht).toBe(false);
    // 宿主组与宿主 tab 仍在
    const g = findGroup(getTree(), "outer-g")!;
    expect(g.tabs.map((t) => t.id)).toEqual(["host-tab"]);
    expect(g.activeTabId).toBe("host-tab");
  });

  it("只摘一个、剩 1 个 → float 仍在、不删", () => {
    removeTabFromFloating("fg-1", "t2");
    const floats = hostFloats();
    expect(floats).toHaveLength(1);
    expect(floats![0].group.tabs.map((t) => t.id)).toEqual(["t1", "cmp"]);
  });

  it("摘不存在的 tab → no-op", () => {
    const before = JSON.stringify(getTree());
    removeTabFromFloating("fg-1", "nope");
    expect(JSON.stringify(getTree())).toBe(before);
  });

  it("float.group 是 split 根：摘掉左侧组里的标签 → 该组 tabs 清空、split 结构与右侧组不动", () => {
    const t = hostTreeWithFloat() as any;
    t.children[0].tabs[0].floats[0].group = {
      type: "split", id: "fg-1-split", direction: "horizontal", sizes: [50, 50],
      children: [
        { type: "group", id: "fg-1-left", activeTabId: "t1", tabs: [tab("t1", "sk-a")] },
        { type: "group", id: "fg-1-right", activeTabId: "t3", tabs: [tab("t3", "sk-c"), tab("t4", "sk-d")] },
      ],
    };
    setTree(t);
    removeTabFromFloating("fg-1", "t1");
    const float = hostFloats()![0];
    const root = float.group as any;
    // 既有 `removeTabFromFloatGroup` 语义：空的子组保留（tabs=[]、activeTabId=null），split 不压平
    expect(root.type).toBe("split");
    expect(root.children[0].tabs).toEqual([]);
    expect(root.children[0].activeTabId).toBeNull();
    expect(root.children[1].tabs.map((x: TabInstance) => x.id)).toEqual(["t3", "t4"]);
    expect(root.children[1].activeTabId).toBe("t3");
  });
});

describe("Batch 23 — removeChildFromFloatingTab 回退到 tab.float", () => {
  it("摘复合子项 c2（剩 1 个）→ 复合解散：panelId/title/icon 回退 c1，children 清空", () => {
    removeChildFromFloatingTab("fg-1", "cmp", "c2");
    const fg = hostFloats()![0];
    const cmp = fg.group.tabs.find((t) => t.id === "cmp")!;
    expect(cmp.children).toBeUndefined();
    expect(cmp.panelId).toBe("sk-c");
    expect(cmp.title).toBe("C1");
    expect(cmp.icon).toBe("default");
    expect(cmp.activeChildId).toBeUndefined();
    // 其余标签不动
    expect(fg.group.tabs.map((t) => t.id)).toEqual(["t1", "t2", "cmp"]);
  });

  it("3 个子项摘 1 个 → 保留复合（剩 2 个），activeChildId 按规则回退", () => {
    const t = hostTreeWithFloat() as any;
    const cmp = t.children[0].tabs[0].floats[0].group.tabs[2];
    cmp.children = [tab("c1", "sk-c"), tab("c2", "sk-d"), tab("c3", "sk-a")];
    cmp.activeChildId = "c2";
    setTree(t);
    removeChildFromFloatingTab("fg-1", "cmp", "c2");
    const after = hostFloats()![0].group.tabs.find((x) => x.id === "cmp")!;
    expect(after.children?.map((c) => c.id)).toEqual(["c1", "c3"]);
    expect(after.activeChildId).toBe("c1"); // c2 是活动，被摘 → 取剩余第一个
    expect(after.panelId).toBe(""); // 仍是复合
  });

  it("父标签不是复合 / 子 id 不存在 → no-op", () => {
    const before = JSON.stringify(getTree());
    removeChildFromFloatingTab("fg-1", "t1", "c2");
    removeChildFromFloatingTab("fg-1", "cmp", "nope");
    expect(JSON.stringify(getTree())).toBe(before);
  });

  it("复合父标签不在根 group 而在 float.group 的 split 子组里也能找到", () => {
    const t = hostTreeWithFloat() as any;
    const cmp = t.children[0].tabs[0].floats[0].group.tabs[2];
    t.children[0].tabs[0].floats[0].group = {
      type: "split", id: "fg-1-split", direction: "horizontal", sizes: [50, 50],
      children: [
        { type: "group", id: "fg-1-left", activeTabId: "t1", tabs: [tab("t1", "sk-a")] },
        { type: "group", id: "fg-1-right", activeTabId: "cmp", tabs: [cmp] },
      ],
    };
    setTree(t);
    removeChildFromFloatingTab("fg-1", "cmp", "c2");
    const root = hostFloats()![0].group as any;
    const after = root.children[1].tabs.find((x: TabInstance) => x.id === "cmp")!;
    expect(after.children).toBeUndefined();
    expect(after.panelId).toBe("sk-c");
  });
});

describe("Batch 23 — removeFloatingPanel 回退到 tab.float", () => {
  it("fg-1 → 该 float 被删（host-tab 无 floats 键），宿主 layout/其余不动", () => {
    removeFloatingPanel("fg-1");
    const ht = hostTab();
    expect("floats" in ht).toBe(false);
    // 宿主组与宿主 tab 仍在
    const g = findGroup(getTree(), "outer-g")!;
    expect(g.id).toBe("outer-g");
    expect(g.tabs.map((t) => t.id)).toEqual(["host-tab"]);
    expect(g.activeTabId).toBe("host-tab");
  });

  it("同一宿主有 2 个 float：删 fg-1 只删那个，fg-2 留着", () => {
    const t = hostTreeWithFloat() as any;
    t.children[0].tabs[0].floats.push({
      ...t.children[0].tabs[0].floats[0],
      id: "fg-2",
      group: { type: "group", id: "fg-2-group", activeTabId: "x1", tabs: [tab("x1", "sk-a")] },
    });
    setTree(t);
    removeFloatingPanel("fg-1");
    const floats = hostFloats()!;
    expect(floats.map((f) => f.id)).toEqual(["fg-2"]);
    expect(floats[0].group.tabs.map((x) => x.id)).toEqual(["x1"]);
  });

  it("未知 id → no-op", () => {
    const before = JSON.stringify(getTree());
    removeFloatingPanel("no-such-float");
    expect(JSON.stringify(getTree())).toBe(before);
  });
});

describe("Batch 23 — 全局浮窗既有路径不变", () => {
  it("addFloatingPanel 建的全局浮窗：setActiveTabInFloating / removeTabFromFloating / removeFloatingPanel 原样", () => {
    const fid = addFloatingPanel({
      type: "group", id: "gf-group", activeTabId: "g1",
      tabs: [tab("g1", "sk-a"), tab("g2", "sk-b")],
    }, 10, 20, 400, 300);
    // setActiveTabInFloating
    setActiveTabInFloating(fid, "g2");
    expect(getFloatingPanels().find((f) => f.id === fid)!.group.activeTabId).toBe("g2");
    // removeTabFromFloating（摘活动 tab → 回退到最后一个）
    removeTabFromFloating(fid, "g2");
    const fpAfter = getFloatingPanels().find((f) => f.id === fid)!;
    expect(fpAfter.group.tabs.map((t) => t.id)).toEqual(["g1"]);
    expect(fpAfter.group.activeTabId).toBe("g1");
    // removeTabFromFloating 摘空 → 整个全局浮窗被删（既有行为）
    removeTabFromFloating(fid, "g1");
    expect(getFloatingPanels().find((f) => f.id === fid)).toBeUndefined();
  });

  it("全局浮窗 removeFloatingPanel 原样删掉；主树 tab.floats 不受影响", () => {
    const fid = addFloatingPanel({
      type: "group", id: "gf-group2", activeTabId: "x",
      tabs: [tab("x", "sk-a")],
    }, 10, 20, 400, 300);
    removeFloatingPanel(fid);
    expect(getFloatingPanels().find((f) => f.id === fid)).toBeUndefined();
    // fg-1（tab.float）仍在
    expect(hostFloats()?.[0].id).toBe("fg-1");
  });

  it("全局浮窗 removeChildFromFloatingTab 原样（就地改）", () => {
    const fid = addFloatingPanel({
      type: "group", id: "gf-group3", activeTabId: "cmp",
      tabs: [{
        id: "cmp", panelId: "", title: "CMP", icon: "default", activeChildId: "c1",
        children: [tab("c1", "sk-c"), tab("c2", "sk-d")],
      }],
    }, 10, 20, 400, 300);
    removeChildFromFloatingTab(fid, "cmp", "c2");
    const fp = getFloatingPanels().find((f) => f.id === fid)!;
    expect(fp.group.tabs[0].children).toBeUndefined();
    expect(fp.group.tabs[0].panelId).toBe("sk-c");
  });
});