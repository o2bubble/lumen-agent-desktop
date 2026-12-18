// ── Batch 12 / 票 31：across-roots 查找（导出给渲染层用）──
//
// 背景：Batch 11 让 store 支持多根寻址（tree + floatingPanels[].group + tauriWindows[].group），
// 但 any-root 查找没有导出，`LayoutRenderer` 仍走纯函数 `findXxx(getTree(), id)` —— 只搜主树 →
// 浮窗/原生窗口里 tab.layout 的内层组经这些查找找不到（分隔条拖不动、菜单缺项、拖拽 scope 错）。
//
// 这里锁两件事：
//  1. 导出的 any-root 函数对浮窗 / 原生窗口里的内层组命中。
//  2. 纯函数 `findGroup(root, id)` / `findSplit(root, id)` / `findParentSplit(root, id)` /
//     `isRightmostColumn(root, id)` 的签名与语义不变 —— 只处理传入 root（主树查不到就是 null/false）。

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  resetLayout, getTree, setTree, addFloatingPanel, getFloatingPanels, removeFloatingPanel,
  createTauriWindowFromTab, getTauriWindows, removeTauriWindow,
  findGroup, findSplit, findParentSplit, findOwnerOfInnerGroup, findOuterGroupOfTabId, isRightmostColumn,
  findGroupAnyRoot, findSplitAnyRoot, findParentSplitAnyRoot,
  findOwnerOfInnerGroupAnyRoot, findOuterGroupOfTabIdAnyRoot, isRightmostColumnAnyRoot,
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
 * 带内部布局的宿主标签（与 layoutFloatingNested.test.ts 同一形状）：
 *   host-tab (host)
 *     └ layout: inner-split (vertical, [50,50])
 *         ├ inner-a: it-a, ia      active = it-a
 *         └ inner-group: it-b, ib  active = it-b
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

/** 浮窗组：host-tab + plain-tab；外层组 id 可指定（树内/浮窗里用不同 id，避免命名冲突）。 */
function windowGroup(groupId: string, hostId = "host-tab") {
  return {
    type: "group" as const,
    id: groupId,
    activeTabId: hostId,
    tabs: [
      hostTab(hostId),
      { id: "plain-tab", panelId: "other", title: "Plain", icon: "default" as const },
    ] as any[],
  };
}

function emptyTree() {
  setTree({ type: "group", id: "main-group", tabs: [], activeTabId: null });
}

const createdFloatingIds: string[] = [];
const createdLabels: string[] = [];

function makeFloating(): string {
  const id = addFloatingPanel(windowGroup("float-group"), 40, 40, 600, 400);
  createdFloatingIds.push(id);
  return id;
}

function makeTauri(): string {
  const label = `anyroot-ticket31-${crypto.randomUUID().slice(0, 8)}`;
  createdLabels.push(label);
  createTauriWindowFromTab({ _customLabel: label, ...hostTab("host-tab") } as any);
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
  while (createdFloatingIds.length) removeFloatingPanel(createdFloatingIds.pop()!);
  while (createdLabels.length) removeTauriWindow(createdLabels.pop()!);
});

describe("票 31 — any-root 查找对浮窗内层组命中", () => {
  it("findGroupAnyRoot / findSplitAnyRoot / findParentSplitAnyRoot", () => {
    makeFloating();

    const g = findGroupAnyRoot("inner-group");
    expect(g).toBeTruthy();
    expect(g!.id).toBe("inner-group");

    const s = findSplitAnyRoot("inner-split");
    expect(s).toBeTruthy();
    expect(s!.direction).toBe("vertical");

    const p = findParentSplitAnyRoot("inner-group");
    expect(p).toBeTruthy();
    expect(p!.split.id).toBe("inner-split");
    expect(p!.index).toBe(1);
  });

  it("findOwnerOfInnerGroupAnyRoot / findOuterGroupOfTabIdAnyRoot", () => {
    makeFloating();

    expect(findOwnerOfInnerGroupAnyRoot("inner-group")).toEqual({
      groupId: "float-group", tabId: "host-tab",
    });
    // 外层组本身不是「内部组」→ null
    expect(findOwnerOfInnerGroupAnyRoot("float-group")).toBeNull();

    const outer = findOuterGroupOfTabIdAnyRoot("host-tab");
    expect(outer).toBeTruthy();
    expect(outer!.groupId).toBe("float-group");
    expect(outer!.tab.id).toBe("host-tab");
  });

  it("isRightmostColumnAnyRoot：浮窗组本身是根 → false；根 split 方向是 vertical 也 → false", () => {
    makeFloating();
    // 浮窗组本身是根 → 没有「右侧」概念
    expect(isRightmostColumnAnyRoot("float-group")).toBe(false);
    // inner-group 的父 split 是 vertical → 没有横向分割 → 不是最右
    expect(isRightmostColumnAnyRoot("inner-group")).toBe(false);
  });

  it("找不到的 id 一律返回 null / false", () => {
    makeFloating();
    expect(findGroupAnyRoot("nope")).toBeNull();
    expect(findSplitAnyRoot("nope")).toBeNull();
    expect(findParentSplitAnyRoot("nope")).toBeNull();
    expect(findOwnerOfInnerGroupAnyRoot("nope")).toBeNull();
    expect(findOuterGroupOfTabIdAnyRoot("nope")).toBeNull();
    expect(isRightmostColumnAnyRoot("nope")).toBe(false);
  });
});

describe("票 31 — any-root 查找对原生窗口内层组命中", () => {
  it("全部 6 个 any-root 函数对 tauri 窗口内的内部布局生效", () => {
    const label = makeTauri();
    const tw = getTauriWindows().find((w) => w.label === label)!;

    expect(findGroupAnyRoot("inner-group")!.id).toBe("inner-group");
    expect(findSplitAnyRoot("inner-split")!.id).toBe("inner-split");
    expect(findParentSplitAnyRoot("inner-group")!.split.id).toBe("inner-split");
    expect(findParentSplitAnyRoot("inner-group")!.index).toBe(1);
    // tauri 窗口组 id 由 createTauriWindowFromTab 生成（group-<label>）
    expect(findOwnerOfInnerGroupAnyRoot("inner-group")).toEqual({
      groupId: tw.group.id, tabId: "host-tab",
    });
    const outer = findOuterGroupOfTabIdAnyRoot("host-tab");
    expect(outer).toBeTruthy();
    expect(outer!.groupId).toBe(tw.group.id);
    expect(outer!.tab.id).toBe("host-tab");
    expect(isRightmostColumnAnyRoot("inner-group")).toBe(false);
  });
});

describe("票 31 — 纯函数语义不变（只处理传入 root）", () => {
  it("主树 getTree() 查浮窗内层 id：仍 null（纯函数不跨根）", () => {
    makeFloating();
    expect(findGroup(getTree(), "inner-group")).toBeNull();
    expect(findSplit(getTree(), "inner-split")).toBeNull();
    expect(findParentSplit(getTree(), "inner-group")).toBeNull();
    expect(findOwnerOfInnerGroup(getTree(), "inner-group")).toBeNull();
    expect(findOuterGroupOfTabId(getTree(), "host-tab")).toBeNull();
    expect(isRightmostColumn(getTree(), "inner-group")).toBe(false);
  });

  it("传入浮窗自己的 root → 纯函数命中（签名与语义保持）", () => {
    makeFloating();
    const fp = getFloatingPanels()[0];
    expect(findGroup(fp.group as any, "inner-group")).toBeTruthy();
    expect(findSplit(fp.group as any, "inner-split")).toBeTruthy();
    expect(findParentSplit(fp.group as any, "inner-group")!.split.id).toBe("inner-split");
    expect(findOwnerOfInnerGroup(fp.group as any, "inner-group")).toEqual({
      groupId: "float-group", tabId: "host-tab",
    });
    expect(findOuterGroupOfTabId(fp.group as any, "host-tab")!.groupId).toBe("float-group");
  });

  it("根 split 横向 [left, right] 时 isRightmostColumnAnyRoot 对主树行为与纯函数一致", () => {
    setTree({
      type: "split", id: "root-h", direction: "horizontal", sizes: [50, 50],
      children: [
        { type: "group", id: "left", activeTabId: "l1", tabs: [{ id: "l1", panelId: "sk-a", title: "L" }] },
        { type: "group", id: "right", activeTabId: "r1", tabs: [{ id: "r1", panelId: "sk-b", title: "R" }] },
      ],
    } as any);
    expect(isRightmostColumn(getTree(), "right")).toBe(true);
    expect(isRightmostColumn(getTree(), "left")).toBe(false);
    expect(isRightmostColumnAnyRoot("right")).toBe(true);
    expect(isRightmostColumnAnyRoot("left")).toBe(false);
  });
});