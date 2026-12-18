// ── Batch 13 / 票 33：handlePanelDataUpdate 的遍历覆盖所有根（浮窗/原生窗口内层布局） ──
//
// 背景（已实测）：handlePanelDataUpdate 只 `locateAllTabsInTree(tree, panelId)` → 浮窗 /
// 原生窗口里带 tab.layout 的组开了 autoExpandOnUpdate + 折叠时，面板更新不触发自动展开
// （返回 false、仍 collapsed）。
// 修复：遍历 allLayoutRoots()（主树 + 各浮窗 group + 各原生窗口 group），对每个 root 调
// locateAllTabsInTree；用 findGroupAnyRoot 取组（不是 findGroup(tree)）。展开/激活沿用
// ensureGroupVisible / setActiveTab / setActiveChild（已多根寻址，Batch 11）。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  resetLayout, getTree, setTree, findGroup, findGroupAnyRoot, addFloatingPanel, getFloatingPanels,
  removeFloatingPanel, createTauriWindowFromTab, getTauriWindows, removeTauriWindow,
  handlePanelDataUpdate, cancelAutoCollapse, AUTO_COLLAPSE_DELAY_MS,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";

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
 * 带内部布局的宿主标签（与 layoutFloatingNested.test.ts 同形）：
 *   host-tab (host)
 *     └ layout: inner-split (vertical, [50,50])
 *         ├ inner-a: it-a(sk-a), ia(other)      active = it-a
 *         └ inner-group: it-b(sk-b), ib(other)  active = it-b
 *
 * 票 33 构造：inner-group 折叠 + autoExpandOnUpdate + 活动标签不是 it-b（it-b 是 sk-b）。
 */
function hostTab(id = "host-tab", title = "Host", innerGroupExtra: Record<string, unknown> = {}) {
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
          type: "group" as const, id: "inner-group", activeTabId: "ib",
          ...innerGroupExtra,
          tabs: [
            { id: "it-b", panelId: "sk-b", title: "SK B", icon: "default" as const },
            { id: "ib", panelId: "other", title: "Other B", icon: "default" as const },
          ],
        },
      ],
    },
  };
}

function floatingGroup(innerExtra: Record<string, unknown> = {}) {
  return {
    type: "group" as const,
    id: "float-group",
    activeTabId: "host-tab",
    tabs: [
      hostTab("host-tab", "Host", innerExtra),
      { id: "plain-tab", panelId: "other", title: "Plain", icon: "default" as const },
    ] as any[],
  };
}

function emptyTree() {
  setTree({ type: "group", id: "main-group", tabs: [], activeTabId: null });
}

const createdFloatingIds: string[] = [];
const createdLabels: string[] = [];

function makeFloating(innerExtra: Record<string, unknown> = {}): string {
  const id = addFloatingPanel(floatingGroup(innerExtra) as any, 40, 40, 600, 400);
  createdFloatingIds.push(id);
  return id;
}

function makeTauri(innerExtra: Record<string, unknown> = {}): string {
  const label = `b13-autoexpand-${crypto.randomUUID().slice(0, 8)}`;
  createdLabels.push(label);
  createTauriWindowFromTab({ _customLabel: label, ...hostTab("host-tab", "Host", innerExtra) } as any);
  const tw = getTauriWindows().find((w) => w.label === label)!;
  tw.group.tabs[0].id = "host-tab";
  tw.group.activeTabId = "host-tab";
  tw.group.tabs.push({ id: "plain-tab", panelId: "other", title: "Plain", icon: "default" });
  return label;
}

beforeEach(() => {
  resetLayout();
  ensurePanels();
  emptyTree();
});

afterEach(() => {
  // 计时器别漏：否则后续用例的假计时器/真计时器可能收到已变形的组
  for (const id of ["inner-group", "inner-a"]) cancelAutoCollapse(id);
  while (createdFloatingIds.length) removeFloatingPanel(createdFloatingIds.pop()!);
  while (createdLabels.length) removeTauriWindow(createdLabels.pop()!);
});

describe("票 33 — handlePanelDataUpdate 覆盖浮窗内层布局", () => {
  it("浮窗内层组 collapsed + autoExpandOnUpdate → 返回 true、组展开、内层 activeTabId 正确", () => {
    makeFloating({ visibility: "collapsed", autoExpandOnUpdate: true });
    expect(handlePanelDataUpdate("sk-b")).toBe(true);
    const fp = getFloatingPanels()[0];
    const g = findGroup(fp.group as any, "inner-group")!;
    expect(g).toBeTruthy();
    expect(g.visibility ?? "expanded").toBe("expanded");
    // 内层组激活到 it-b（sk-b），不是原来的 ib
    expect(g.activeTabId).toBe("it-b");
    cancelAutoCollapse("inner-group");
  });

  it("浮窗内层组未开 autoExpandOnUpdate → 不处理（返回 false）", () => {
    makeFloating({ visibility: "collapsed" });
    expect(handlePanelDataUpdate("sk-b")).toBe(false);
    const g = findGroup(getFloatingPanels()[0].group as any, "inner-group")!;
    expect(g.visibility).toBe("collapsed");
  });

  it("浮窗内层组已展开 → 不处理（不强行切标签）", () => {
    makeFloating({ autoExpandOnUpdate: true });
    expect(handlePanelDataUpdate("sk-b")).toBe(false);
  });

  it("外层标签本身命中（外层组 collapsed + autoExpandOnUpdate）同样生效", () => {
    // 外层组折叠 + 自动展开；外层有 host-tab 之外还有 plain-tab，折叠合法
    const grp = floatingGroup();
    (grp as any).visibility = "collapsed";
    (grp as any).autoExpandOnUpdate = true;
    const id = addFloatingPanel(grp as any, 40, 40, 600, 400);
    createdFloatingIds.push(id);
    expect(handlePanelDataUpdate("host")).toBe(true);
    const outer = findGroupAnyRoot("float-group")!;
    expect(outer.visibility ?? "expanded").toBe("expanded");
    expect(outer.activeTabId).toBe("host-tab");
    cancelAutoCollapse("float-group");
  });
});

describe("票 33 — handlePanelDataUpdate 覆盖原生窗口内层布局", () => {
  it("原生窗口内层组 collapsed + autoExpandOnUpdate → 返回 true、组展开、内层 activeTabId 正确", () => {
    const label = makeTauri({ visibility: "collapsed", autoExpandOnUpdate: true });
    expect(handlePanelDataUpdate("sk-b")).toBe(true);
    const tw = getTauriWindows().find((w) => w.label === label)!;
    const g = findGroup(tw.group as any, "inner-group")!;
    expect(g.visibility ?? "expanded").toBe("expanded");
    expect(g.activeTabId).toBe("it-b");
    cancelAutoCollapse("inner-group");
  });

  it("原生窗口内层组未开 autoExpandOnUpdate → 不处理", () => {
    const label = makeTauri({ visibility: "collapsed" });
    expect(handlePanelDataUpdate("sk-b")).toBe(false);
    const tw = getTauriWindows().find((w) => w.label === label)!;
    expect(findGroup(tw.group as any, "inner-group")!.visibility).toBe("collapsed");
  });

  it("主树不被打扰：只有浮窗内层命中时，主树引用不变", () => {
    makeFloating({ visibility: "collapsed", autoExpandOnUpdate: true });
    const before = getTree();
    handlePanelDataUpdate("sk-b");
    expect(getTree()).toBe(before);
    cancelAutoCollapse("inner-group");
  });
});

describe("票 33 — 自动收回定时器仍按组（any-root）生效", () => {
  it("浮窗内层自动展开后 5 秒收回该组（走 setGroupCollapsed → findGroupAnyRoot）", async () => {
    vi.useFakeTimers();
    try {
      makeFloating({ visibility: "collapsed", autoExpandOnUpdate: true });
      expect(handlePanelDataUpdate("sk-b")).toBe(true);
      expect(findGroupAnyRoot("inner-group")!.visibility ?? "expanded").toBe("expanded");
      vi.advanceTimersByTime(AUTO_COLLAPSE_DELAY_MS);
      expect(findGroupAnyRoot("inner-group")!.visibility).toBe("collapsed");
    } finally {
      vi.useRealTimers();
      cancelAutoCollapse("inner-group");
    }
  });
});