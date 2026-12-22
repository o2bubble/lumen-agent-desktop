// ── Batch 29 / 票 64：split 根 tab.float 子组关掉最后一个标签后空组未 hidden ──
//
// 背景（已实测）：split 根 float `fg-a(a1,a2) | fg-b(b1)`，
// `closePanelLocation(findPanelLocation("sk-b"))` → `fg-b.tabs = []` 但 `fg-b.visibility`
// 仍 undefined（`closeTabFloatPanel` 走 `removeTabFromFloatGroup` 纯函数，不回 hiding；
// 主树对照组同样操作 → `visibility === "hidden"`）。`serializeLayout` 的
// `pruneEmptyGroups` 只清 **hidden** 空组 → 空壳留在持久化里。
//
// 修复（Batch 29）：`removeTabFromFloatGroup` group 分支摘完标签后 `tabs.length === 0`
// → 返回 `{ ...root, tabs, activeTabId: null, visibility: "hidden" }`。
// group 根 float 摘空仍由 `closeTabFloatPanel` 的 `!nodeHasAnyTab(res.node)` → `removeTabFloat`
// 整个删 float（不回归）；split 根子组清空 → `nodeHasAnyTab(split)` 仍 true → 留 hidden 空壳
// 由后续 `pruneEmptyGroups` 清。
//
// 验收见 .scratch/layout-system-fixes/issues/64-split-root-float-empty-subgroup-hidden.md 与
// spec.md 的 Batch 29 节。

import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  resetLayout, getTree, setTree, findGroup, findPanelLocation,
  closePanelLocation, serializeLayout, pruneEmptyGroups,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";
import type { LayoutNode, TabGroup, TabInstance, TabFloatingWindow } from "../types/layout";

// 测试环境没有 __TAURI_INTERNALS__：invoke 会 reject 并打噪声 → mock 成永不 settle 的 Promise。
vi.mock("@tauri-apps/api/core", () => ({
  invoke: () => new Promise(() => {}),
}));

function ensurePanels() {
  for (const id of ["host", "sk-a", "sk-b", "sk-c", "sk-d"]) {
    if (!getPanel(id)) {
      registerPanel({
        id, title: id, icon: "default", defaultView: "main",
        views: [{ id: "main", title: id, render: () => null }],
      });
    }
  }
}

const tab = (panelId: string, id: string, title = panelId): TabInstance => ({
  id, panelId, title,
});

/**
 * 票 64 的实测形状：
 *   root → outer-g → host-tab（带 floats）
 *     host-tab.floats[0]（fg-1）.group = split(fg-split) → fg-a(a1=sk-a, a2=sk-c) | fg-b(b1=sk-b)
 * 宿主自己无 layout（这个形态经 dissolveTabLayout 到达）。
 */
function splitRootFloatTree(): LayoutNode {
  const fgA: TabGroup = {
    type: "group", id: "fg-a", activeTabId: "a1",
    tabs: [tab("sk-a", "a1", "A1"), tab("sk-c", "a2", "A2")],
  };
  const fgB: TabGroup = {
    type: "group", id: "fg-b", activeTabId: "b1",
    tabs: [tab("sk-b", "b1", "B1")],
  };
  const hostTab = {
    id: "host-tab", panelId: "host", title: "Host",
    floats: [{
      type: "floating", id: "fg-1", x: 10, y: 10, width: 300, height: 200, zIndex: 10,
      group: {
        type: "split", id: "fg-split", direction: "horizontal", sizes: [50, 50],
        children: [fgA, fgB],
      } as unknown as TabFloatingWindow["group"],
    } as TabFloatingWindow],
  } as unknown as TabInstance;
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{ type: "group", id: "outer-g", activeTabId: "host-tab", tabs: [hostTab] }],
  } as LayoutNode;
}

/** 主树对照组：host-tab.layout 带 inner-a / inner-b（同 shape，子组是主树组 → removeTab → hideGroup）。 */
function mainTreeControl(): LayoutNode {
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "outer-g", activeTabId: "host-tab",
      tabs: [{
        id: "host-tab", panelId: "host", title: "Host",
        layout: {
          type: "split", id: "inner-split", direction: "horizontal", sizes: [50, 50],
          children: [
            { type: "group", id: "inner-a", activeTabId: "ia", tabs: [tab("sk-a", "ia", "A")] },
            { type: "group", id: "inner-b", activeTabId: "ib", tabs: [tab("sk-b", "ib", "B")] },
          ],
        },
      }],
    }],
  } as LayoutNode;
}

/** group 根 float：fg-1.group = group(fg-1-group) 里只有一个标签（sk-b）。 */
function groupRootFloatTree(): LayoutNode {
  const hostTab = {
    id: "host-tab", panelId: "host", title: "Host",
    floats: [{
      type: "floating", id: "fg-1", x: 10, y: 10, width: 300, height: 200, zIndex: 10,
      group: {
        type: "group", id: "fg-1-group", activeTabId: "ft-b",
        tabs: [tab("sk-b", "ft-b", "B in float")],
      },
    } as TabFloatingWindow],
  } as unknown as TabInstance;
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{ type: "group", id: "outer-g", activeTabId: "host-tab", tabs: [hostTab] }],
  } as LayoutNode;
}

const hostTabOf = () => findGroup(getTree(), "outer-g")!.tabs.find((t) => t.id === "host-tab")!;
const floatGroupRoot = (floatId = "fg-1") => hostTabOf().floats!.find((f) => f.id === floatId)!.group as LayoutNode;

beforeEach(() => {
  resetLayout();
  ensurePanels();
  setTree({ type: "group", id: "main-group", tabs: [], activeTabId: null });
});

// ════════════════════════════════════════════════════════════════════════
//  票 64 — split 根 float 子组关掉最后一个标签 → 空组 hidden
// ════════════════════════════════════════════════════════════════════════

describe("票 64 — split 根 float 空子组 hidden（对齐主树 hideGroup）", () => {
  it("closePanelLocation(findPanelLocation('sk-b')) → fg-b.visibility === 'hidden'、tabs === []、activeTabId null", () => {
    setTree(splitRootFloatTree());
    const loc = findPanelLocation("sk-b")!;
    expect(loc).not.toBeNull();
    // 命中应为标签内部浮窗里的 sk-b
    expect((loc as any).where).toBe("tree");
    expect((loc as any).tabFloatId).toBe("fg-1");
    expect((loc as any).outerTabId).toBe("host-tab");

    closePanelLocation(loc);

    // 整个 float 仍在（另一侧 fg-a 还有标签）→ split 结构不动
    const root = floatGroupRoot();
    expect(root.type).toBe("split");
    expect((root as any).children.map((c: any) => c.id)).toEqual(["fg-a", "fg-b"]);
    const fgB = findGroup(root, "fg-b")!;
    expect(fgB.tabs).toEqual([]);
    expect(fgB.activeTabId).toBeNull();
    // 本票核心：空组要标 hidden（修复前是 undefined）
    expect(fgB.visibility).toBe("hidden");
    // 另一侧不动
    const fgA = findGroup(root, "fg-a")!;
    expect(fgA.tabs.map((t) => t.id)).toEqual(["a1", "a2"]);
    expect(fgA.visibility ?? "expanded").toBe("expanded");
  });

  it("主树对照组：closePanelLocation(findPanelLocation('sk-b'))（inner-b 里的最后一个标签）→ inner-b.visibility === 'hidden'", () => {
    setTree(mainTreeControl());
    const loc = findPanelLocation("sk-b")!;
    expect(loc).not.toBeNull();
    closePanelLocation(loc);
    const innerB = findGroup(getTree(), "inner-b")!;
    expect(innerB.tabs).toEqual([]);
    expect(innerB.visibility).toBe("hidden");
    // 对侧不动
    const innerA = findGroup(getTree(), "inner-a")!;
    expect(innerA.tabs.map((t) => t.id)).toEqual(["ia"]);
    expect(innerA.visibility ?? "expanded").toBe("expanded");
  });

  it("serializeLayout 后 hidden 空子组被 pruneEmptyGroups 清掉（持久化里不含 fg-b 空壳）", () => {
    setTree(splitRootFloatTree());
    closePanelLocation(findPanelLocation("sk-b")!);
    const saved: any = serializeLayout();
    const floats = saved.tree.children[0].tabs[0].floats;
    expect(floats).toHaveLength(1);
    const group = floats[0].group;
    expect(group.type).toBe("split");
    expect(group.children.map((c: any) => c.id)).toEqual(["fg-a"]);
    expect(group.children[0].tabs.map((t: any) => t.id)).toEqual(["a1", "a2"]);
    // 整份持久化串里没有空壳 fg-b
    expect(JSON.stringify(saved)).not.toContain("fg-b");
  });

  it("pruneEmptyGroups 对 hidden 空子组直接返回清掉的 tree（与上面同效，纯函数验证）", () => {
    setTree(splitRootFloatTree());
    closePanelLocation(findPanelLocation("sk-b")!);
    const pruned = pruneEmptyGroups(getTree()) as any;
    const root = pruned.children[0].tabs[0].floats[0].group;
    expect(root.type).toBe("split");
    expect(root.children.map((c: any) => c.id)).toEqual(["fg-a"]);
  });

  it("再关掉另一侧（fg-a 的两个标签）→ 空子组各自 hidden，整 float 被删（nodeHasAnyTab 仍否）", () => {
    setTree(splitRootFloatTree());
    // 关 fg-a 的 a2（非活动 → 移除后 fg-a 仍有 a1）
    closePanelLocation(findPanelLocation("sk-c")!);
    // 关 fg-b 的 b1 → fg-b hidden
    closePanelLocation(findPanelLocation("sk-b")!);
    // 关 fg-a 的 a1 → fg-a 空 → hidden；split 里两侧都空 → nodeHasAnyTab(split) false → 删整 float
    closePanelLocation(findPanelLocation("sk-a")!);
    expect(hostTabOf().floats).toBeUndefined();
    expect("floats" in hostTabOf()).toBe(false);
    // 宿主标签 / 宿主组仍在
    expect(findGroup(getTree(), "outer-g")!.tabs.map((t) => t.id)).toEqual(["host-tab"]);
  });

  it("group 根 float 单标签关闭 → 整个 float 被删（不回归：closeTabFloatPanel 的 !nodeHasAnyTab → removeTabFloat）", () => {
    setTree(groupRootFloatTree());
    expect(hostTabOf().floats).toHaveLength(1);
    const loc = findPanelLocation("sk-b")!;
    expect((loc as any).tabFloatId).toBe("fg-1");
    closePanelLocation(loc);
    expect(hostTabOf().floats).toBeUndefined();
    expect("floats" in hostTabOf()).toBe(false);
    expect(findGroup(getTree(), "outer-g")!.tabs.map((t) => t.id)).toEqual(["host-tab"]);
  });

  it("group 根 float 多标签：关最后一个同理；先关非最后一个 → group 不标 hidden（不误伤）", () => {
    const hostTab = {
      id: "host-tab", panelId: "host", title: "Host",
      floats: [{
        type: "floating", id: "fg-1", x: 10, y: 10, width: 300, height: 200, zIndex: 10,
        group: {
          type: "group", id: "fg-1-group", activeTabId: "ft-a",
          tabs: [tab("sk-a", "ft-a", "A"), tab("sk-b", "ft-b", "B")],
        },
      } as TabFloatingWindow],
    } as unknown as TabInstance;
    setTree({
      type: "split", id: "root", direction: "horizontal", sizes: [100],
      children: [{ type: "group", id: "outer-g", activeTabId: "host-tab", tabs: [hostTab] }],
    } as LayoutNode);
    // 关 b1（非活动）→ group 还有 a，不该 hidden
    closePanelLocation(findPanelLocation("sk-b")!);
    const fg = floatGroupRoot() as TabGroup;
    expect(fg.tabs.map((t) => t.id)).toEqual(["ft-a"]);
    expect(fg.visibility).toBeUndefined();
    // 关最后一个 → 整 float 被删
    closePanelLocation(findPanelLocation("sk-a")!);
    expect(hostTabOf().floats).toBeUndefined();
  });

  it("split 根 float 另一侧还有标签时，空组 hidden 后仍可经 findPanelLocation 找到另一侧标签（结构不坏）", () => {
    setTree(splitRootFloatTree());
    closePanelLocation(findPanelLocation("sk-b")!);
    const locA = findPanelLocation("sk-a");
    expect(locA).not.toBeNull();
    expect((locA as any).tabFloatId).toBe("fg-1");
    expect((locA as any).outerTabId).toBe("host-tab");
  });
});