// ── Batch 22 / 票 54：handlePanelDataUpdate 命中 tab.floats 时不取消 minimized（自动展开看不到） ──
//
// 背景（已实测）：主树 `outer-g` 的 `host-tab` 带 `floats[fg-1]`；`fg-1` 为 `minimized: true`，
// float group `autoExpandOnUpdate: true` + `visibility:"collapsed"`，两个标签 `ft-other` / `ft-plan`；
// `host-tab` 非活动：
//  · `handlePanelDataUpdate("sk-b")` 返回 true、宿主组切到 `host-tab`、float group 展开到 `ft-plan`；
//  · 但 `fg-1.minimized` 仍为 true → 浮窗仍 `display:none`，用户什么也看不到。
//
// 根因：`revealTabFloat`（revealTreeLocation / activateLocation 走它）里有
// `updateTabFloat(host.groupId, host.tabId, floatId, { minimized: false })`，而
// handlePanelDataUpdate 直接做的 ensureGroupVisible / setActiveTab，没走它，也没单独清 minimized。
//
// 验收见 .scratch/layout-system-fixes/issues/54 与 spec.md 的 Batch 22 节。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  resetLayout, getTree, setTree, findGroup, findGroupAnyRoot, addFloatingPanel,
  getFloatingPanels, removeFloatingPanel, getTauriWindows, removeTauriWindow,
  handlePanelDataUpdate, cancelAutoCollapse, setNativeWindowCloserForTest,
  AUTO_COLLAPSE_DELAY_MS,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";
import type { LayoutNode, TabFloatingWindow, TabGroup, TabInstance } from "../types/layout";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: () => new Promise(() => {}),
}));

const PANEL_IDS = ["host", "sk-a", "sk-b", "sk-c", "ft-other-p", "ft-plan-p", "other"] as const;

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

const tab = (id: string, panelId: string, title = panelId): TabInstance => ({ id, panelId, title });

/**
 * 票 54 实测构造（主树 `outer-g` 的 `host-tab` 带 floats → `fg-1`）：
 *   outer-g: host-tab(带 floats), plain(other)
 *   host-tab.floats[fg-1]: minimized: true, group = fg-1-group(autoExpandOnUpdate, collapsed,
 *     activeTabId=ft-other) → ft-other(ft-other-p), ft-plan(ft-plan-p / sk-b)
 */
function mainTreeFloat(opts: {
  minimized?: boolean;
  hostActive?: boolean;
  floatHostTabId?: string; // 覆盖 float 宿主标签 id（floats 内层 layout 场景用来挂 ft-host）
  layout?: LayoutNode;
} = {}): LayoutNode {
  const hostTab: TabInstance = {
    id: "host-tab", panelId: "host", title: "Host",
    floats: [{
      type: "floating", id: "fg-1",
      x: 30, y: 40, width: 300, height: 200, zIndex: 10,
      ...(opts.minimized === false ? {} : { minimized: true }),
      group: {
        type: "group", id: "fg-1-group", activeTabId: "ft-other",
        visibility: "collapsed",
        autoExpandOnUpdate: true,
        tabs: [
          tab("ft-other", "ft-other-p", "FT Other"),
          tab("ft-plan", "sk-b", "FT Plan"),
        ],
      } as unknown as TabGroup,
    }],
  };
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "outer-g",
      activeTabId: opts.hostActive === true ? "host-tab" : "plain",
      tabs: [hostTab, tab("plain", "other", "Plain")],
    } as unknown as TabGroup],
  };
}

/** 票 49 场景：host-tab 的 floats → fg-1 → ft-host(带 layout: inner-a 折叠 autoExpand + sk-a) | ft-other。 */
function nestedFloatTree(): LayoutNode {
  const hostTab: TabInstance = {
    id: "host-tab", panelId: "host", title: "Host",
    floats: [{
      type: "floating", id: "fg-1",
      x: 30, y: 40, width: 300, height: 200, zIndex: 10,
      minimized: true,
      group: {
        type: "group", id: "fg-1-group", activeTabId: "ft-other",
        tabs: [
          {
            id: "ft-host", panelId: "ft-other-p", title: "FT Host",
            layout: {
              type: "split", id: "inner-split", direction: "horizontal", sizes: [50, 50],
              children: [
                {
                  type: "group", id: "inner-a", activeTabId: "ia2",
                  visibility: "collapsed", autoExpandOnUpdate: true,
                  tabs: [tab("ia", "sk-a", "A"), tab("ia2", "sk-c", "C")],
                } as unknown as TabGroup,
                { type: "group", id: "inner-b", activeTabId: "ib", tabs: [tab("ib", "other", "B")] } as TabGroup,
              ],
            },
          },
          tab("ft-other", "ft-other-p", "FT Other"),
        ],
      } as unknown as TabGroup,
    }],
  };
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "outer-g", activeTabId: "plain",
      tabs: [hostTab, tab("plain", "other", "Plain")],
    } as unknown as TabGroup],
  };
}

/** 主树内部布局：host-tab(带 layout: inner-a 折叠 autoExpand + sk-a)。 */
function mainTreeLayout(): LayoutNode {
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "outer-g", activeTabId: "plain",
      tabs: [
        {
          id: "host-tab", panelId: "host", title: "Host",
          layout: {
            type: "split", id: "inner-split", direction: "horizontal", sizes: [50, 50],
            children: [
              {
                type: "group", id: "inner-a", activeTabId: "ia2",
                visibility: "collapsed", autoExpandOnUpdate: true,
                tabs: [tab("ia", "sk-a", "A"), tab("ia2", "sk-c", "C")],
              } as unknown as TabGroup,
              { type: "group", id: "inner-b", activeTabId: "ib", tabs: [tab("ib", "other", "B")] } as TabGroup,
            ],
          },
        },
        tab("plain", "other", "Plain"),
      ],
    } as unknown as TabGroup],
  };
}

/** 浮窗内层 layout（票 33）：float-group 的 host-tab 带 layout，inner-group 折叠 autoExpand。 */
function floatingGroupWithLayout() {
  return {
    type: "group" as const, id: "float-group", activeTabId: "plain-tab",
    tabs: [
      {
        id: "host-tab", panelId: "host", title: "Host",
        layout: {
          type: "split" as const, id: "inner-split", direction: "horizontal" as const, sizes: [50, 50],
          children: [
            {
              type: "group" as const, id: "inner-a", activeTabId: "ia2",
              tabs: [tab("ia", "sk-a", "A"), tab("ia2", "sk-c", "C")],
            } as unknown as TabGroup,
            {
              type: "group" as const, id: "inner-group", activeTabId: "ib",
              visibility: "collapsed" as const, autoExpandOnUpdate: true as const,
              tabs: [tab("it-b", "sk-b", "SK B"), tab("ib", "other", "Other B")],
            } as unknown as TabGroup,
          ],
        },
      } as unknown as TabInstance,
      tab("plain-tab", "other", "Plain"),
    ] as unknown as TabInstance[],
  };
}

const floatOf = (tree: LayoutNode, tag = "fg-1"): TabFloatingWindow => {
  const host = findGroup(tree, "outer-g")!.tabs.find((t) => t.id === "host-tab")!;
  return host.floats!.find((f) => f.id === tag)!;
};

const createdFloatingIds: string[] = [];
const createdLabels: string[] = [];

function makeFloatingWithLayout(): string {
  const id = addFloatingPanel(floatingGroupWithLayout() as any, 40, 40, 600, 400);
  createdFloatingIds.push(id);
  return id;
}

beforeEach(() => {
  resetLayout();
  ensurePanels();
  createdFloatingIds.length = 0;
  createdLabels.length = 0;
  setNativeWindowCloserForTest(async () => {});
  setTree({ type: "group", id: "main-group", tabs: [], activeTabId: null });
});

afterEach(() => {
  // 计时器别漏：否则后续用例的假计时器/真计时器可能收到已变形的组
  for (const id of ["fg-1-group", "inner-a", "inner-group"]) cancelAutoCollapse(id);
  while (createdFloatingIds.length) removeFloatingPanel(createdFloatingIds.pop()!);
  while (createdLabels.length) removeTauriWindow(createdLabels.pop()!);
});

// ════════════════════════════════════════════════════════════════════════
//  票 54 — 主树宿主 tab.floats 最小化 + autoExpandOnUpdate + collapsed
// ════════════════════════════════════════════════════════════════════════

describe("票 54 — handlePanelDataUpdate 命中 tab.floats 时取消 minimized", () => {
  it("最小化的浮窗组 collapsed + autoExpand → 返回 true、minimized 被清、float group activeTabId=ft-plan、宿主组=host-tab", () => {
    setTree(mainTreeFloat());
    expect(floatOf(getTree()).minimized).toBe(true);

    expect(handlePanelDataUpdate("sk-b")).toBe(true);

    const tree = getTree();
    const float = floatOf(tree);
    // 最小化被清 = 字段删除（不是置 false）
    expect("minimized" in float).toBe(false);
    expect(float.minimized).toBeUndefined();
    // float group 展开 + 激活到目标标签
    expect((float.group as TabGroup).visibility ?? "expanded").toBe("expanded");
    expect((float.group as TabGroup).activeTabId).toBe("ft-plan");
    // 宿主组切到 host-tab（带 floats 的标签不是活动标签时浮窗自身是 display:none）
    expect(findGroup(tree, "outer-g")!.activeTabId).toBe("host-tab");
    cancelAutoCollapse("fg-1-group");
  });

  it("未最小化时同路径正常：返回 true、float group 展开 + activeTabId=ft-plan、宿主组=host-tab、不含 minimized", () => {
    setTree(mainTreeFloat({ minimized: false }));
    expect("minimized" in floatOf(getTree())).toBe(false);

    expect(handlePanelDataUpdate("sk-b")).toBe(true);

    const tree = getTree();
    const float = floatOf(tree);
    expect("minimized" in float).toBe(false);
    expect((float.group as TabGroup).visibility ?? "expanded").toBe("expanded");
    expect((float.group as TabGroup).activeTabId).toBe("ft-plan");
    expect(findGroup(tree, "outer-g")!.activeTabId).toBe("host-tab");
    cancelAutoCollapse("fg-1-group");
  });

  it("浮窗宿主标签已是活动标签时也清 minimized 并激活 float group", () => {
    setTree(mainTreeFloat({ hostActive: true }));
    expect(handlePanelDataUpdate("sk-b")).toBe(true);
    const tree = getTree();
    const float = floatOf(tree);
    expect("minimized" in float).toBe(false);
    expect((float.group as TabGroup).activeTabId).toBe("ft-plan");
    cancelAutoCollapse("fg-1-group");
  });

  it("仍 scheduleAutoCollapse(fg-1-group)：5 秒后 float group 收回（minimized 保持已清）", async () => {
    vi.useFakeTimers();
    try {
      setTree(mainTreeFloat());
      expect(handlePanelDataUpdate("sk-b")).toBe(true);
      expect(findGroupAnyRoot("fg-1-group")!.visibility ?? "expanded").toBe("expanded");
      vi.advanceTimersByTime(AUTO_COLLAPSE_DELAY_MS);
      expect(findGroupAnyRoot("fg-1-group")!.visibility).toBe("collapsed");
      // 自动收回只收展开态，不把 minimized 设回去
      expect("minimized" in floatOf(getTree())).toBe(false);
    } finally {
      vi.useRealTimers();
      cancelAutoCollapse("fg-1-group");
    }
  });

  it("float group 未开 autoExpandOnUpdate 时不处理（返回 false、minimized 保持 true）", () => {
    const tree = mainTreeFloat() as any;
    tree.children[0].tabs[0].floats[0].group.autoExpandOnUpdate = undefined;
    setTree(tree);
    expect(handlePanelDataUpdate("sk-b")).toBe(false);
    expect(floatOf(getTree()).minimized).toBe(true);
    expect((floatOf(getTree()).group as TabGroup).visibility).toBe("collapsed");
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 49 场景回归 — floats 内层 layout 的折叠组仍展开 + 两层激活 + 清 minimized
// ════════════════════════════════════════════════════════════════════════

describe("票 54 — 票 49 场景（tab.floats 内层 layout 的折叠组）不回归", () => {
  it("最小化浮窗 + 内层 layout 折叠组：两层宿主激活 + 内层组展开/激活 + minimized 被清", () => {
    setTree(nestedFloatTree());
    expect(handlePanelDataUpdate("sk-a")).toBe(true);

    const tree = getTree();
    // 两层宿主：outer-g → host-tab，fg-1-group → ft-host
    expect(findGroup(tree, "outer-g")!.activeTabId).toBe("host-tab");
    const float = floatOf(tree);
    expect((float.group as TabGroup).activeTabId).toBe("ft-host");
    // 内层 layout 组展开 + 激活到 ia
    const inner = findGroup(tree, "inner-a")!;
    expect(inner.visibility ?? "expanded").toBe("expanded");
    expect(inner.activeTabId).toBe("ia");
    // 票 54：浮窗也要被还原，否则整块不可见
    expect("minimized" in float).toBe(false);
    // 自动收回按命中组（inner-a）安排
    cancelAutoCollapse("inner-a");
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 33 回归 — 非 tabFloatId 命中路径不变
// ════════════════════════════════════════════════════════════════════════

describe("票 54 回归 — 非 tabFloatId 命中路径不变（票 33）", () => {
  it("主树内部布局：外层组切到宿主标签、内层组展开 + 激活到 ia", () => {
    setTree(mainTreeLayout());
    expect(handlePanelDataUpdate("sk-a")).toBe(true);
    const tree = getTree();
    expect(findGroup(tree, "outer-g")!.activeTabId).toBe("host-tab");
    const inner = findGroup(tree, "inner-a")!;
    expect(inner.visibility ?? "expanded").toBe("expanded");
    expect(inner.activeTabId).toBe("ia");
    cancelAutoCollapse("inner-a");
  });

  it("浮窗内层 layout：float group 展开 + 内层组展开 + 内层激活", () => {
    makeFloatingWithLayout();
    expect(handlePanelDataUpdate("sk-b")).toBe(true);
    const fp = getFloatingPanels()[0];
    const outer = findGroupAnyRoot("float-group")!;
    expect(outer.visibility ?? "expanded").toBe("expanded");
    expect(outer.activeTabId).toBe("host-tab");
    const inner = findGroupAnyRoot("inner-group")!;
    expect(inner.visibility ?? "expanded").toBe("expanded");
    expect(inner.activeTabId).toBe("it-b");
    // 浮窗根对象引用不变（走多根写回时会替换 fp.group，这里只断言内容）
    expect(fp.group.activeTabId).toBe("host-tab");
    cancelAutoCollapse("inner-group");
  });

  it("主树普通折叠组命中（无 tabFloatId / 无 outer）：组展开 + 激活", () => {
    setTree({
      type: "split", id: "root", direction: "horizontal", sizes: [100],
      children: [{
        type: "group", id: "outer-g", activeTabId: "t-other",
        visibility: "collapsed", autoExpandOnUpdate: true,
        tabs: [tab("t-other", "ft-other-p", "Other"), tab("t-sk", "sk-b", "SK B")],
      } as unknown as TabGroup],
    } as unknown as LayoutNode);
    expect(handlePanelDataUpdate("sk-b")).toBe(true);
    const g = findGroup(getTree(), "outer-g")!;
    expect(g.visibility ?? "expanded").toBe("expanded");
    expect(g.activeTabId).toBe("t-sk");
    cancelAutoCollapse("outer-g");
  });
});