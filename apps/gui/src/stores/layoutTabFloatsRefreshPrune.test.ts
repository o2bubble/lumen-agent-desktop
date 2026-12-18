// ── Batch 16：refreshTitles / pruneEmptyGroups 递归 tab.floats ──
//
// 背景：Batch 14/15 把 `tab.floats`（标签内部浮窗）接进了渲染、定位、ephemeral 过滤与
// findTabByPanelId，但 `layoutStore.ts` 里还剩两处树遍历只递归 `t.layout`、不递归 `t.floats`：
//  · 票 39：`refreshTitles` —— 内部浮窗里的旧标题永远不被 registry 覆盖；且 group/split
//    分支总造新对象 → `layout === t.layout` 永假（不幂等）。
//  · 票 40：`pruneEmptyGroups` —— 藏在 `tab.floats` 内部布局里的 hidden 空组不被清理，
//    serializeLayout / restoreLayout 原样落盘/恢复。
//
// 验收（见 .scratch/layout-system-fixes/issues/39、40）逐条落在下面的 it 里。

import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  resetLayout, getTree, setTree, findGroup, findSplit,
  serializeLayout, restoreLayout, refreshAllTitles, pruneEmptyGroups,
  getFloatingPanels, getTauriWindows, setNativeWindowCloserForTest,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";
import type { LayoutNode } from "../types/layout";

// 测试环境没有 __TAURI_INTERNALS__：restoreLayout 对原生窗口的 invoke 会 reject 并打噪声。
// mock 成永不 settle 的 Promise（同 layoutStore.test.ts）。
vi.mock("@tauri-apps/api/core", () => ({
  invoke: () => new Promise(() => {}),
}));

const PROBE_TITLE = "PROBE中文";

/** 注册探针面板（registry 标题 = PROBE中文），其余面板用于占位/兄弟。 */
function ensurePanels() {
  if (!getPanel("probe-p")) {
    registerPanel({
      id: "probe-p", title: PROBE_TITLE, icon: "default", defaultView: "main",
      views: [{ id: "main", title: PROBE_TITLE, render: () => null }],
    });
  }
  for (const id of ["host", "sk-a", "sk-b"]) {
    if (!getPanel(id)) {
      registerPanel({
        id, title: id, icon: "default", defaultView: "main",
        views: [{ id: "main", title: id, render: () => null }],
      });
    }
  }
}

const tab = (panelId: string, id = `tab-${panelId}-p`, title = panelId) => ({ id, panelId, title });

/** floats 里藏着一个 probe-p 标签、标题写成旧值 "STALE" 的宿主树。 */
function staleFloatTree(layout?: LayoutNode): LayoutNode {
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "outer-g", activeTabId: "host-tab",
      tabs: [{
        id: "host-tab", panelId: "host", title: "Host",
        ...(layout ? { layout } : {}),
        floats: [{
          type: "floating", id: "fg-1", x: 10, y: 10, width: 200, height: 150, zIndex: 10,
          group: {
            type: "group", id: "fg-1-group", activeTabId: "ft-p",
            tabs: [{ id: "ft-p", panelId: "probe-p", title: "STALE" }],
          },
        }],
      }],
    }],
  } as any;
}

/** 宿主带内部布局：inner-a 里是正常标签；inner-b 里是一个带 floats 的宿主（内层 tab 再带 floats）。 */
function nestedFloatTree(): LayoutNode {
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
            {
              type: "group", id: "inner-b", activeTabId: "ib-host",
              tabs: [{
                id: "ib-host", panelId: "sk-b", title: "B host",
                floats: [{
                  type: "floating", id: "fg-deep", x: 5, y: 5, width: 120, height: 100, zIndex: 10,
                  group: {
                    type: "group", id: "fg-deep-group", activeTabId: "ft-deep",
                    tabs: [{ id: "ft-deep", panelId: "probe-p", title: "STALE-DEEP" }],
                  },
                }],
              }],
            },
          ],
        },
      }],
    }],
  } as any;
}

beforeEach(() => {
  resetLayout();
  ensurePanels();
  setNativeWindowCloserForTest(async () => {});
});

describe("票 39 — refreshTitles 递归 tab.floats + 幂等", () => {
  it("tab.floats 里的 tab 旧标题 → refreshAllTitles() 后 = registry 标题", () => {
    setTree(staleFloatTree());
    expect((getTree() as any).children[0].tabs[0].floats[0].group.tabs[0].title).toBe("STALE");

    refreshAllTitles();
    const ft = (getTree() as any).children[0].tabs[0].floats[0].group.tabs[0];
    expect(ft.title).toBe(PROBE_TITLE);
    expect(ft.id).toBe("ft-p"); // 身份不变
  });

  it("restoreLayout 旧数据里 floats 的旧标题也被刷新", () => {
    const legacy = {
      version: 2,
      tree: {
        type: "group", id: "outer-g", activeTabId: "host-tab",
        tabs: [{
          id: "host-tab", panelId: "host", title: "Host",
          floats: [{
            type: "floating", id: "fg-1", x: 10, y: 10, width: 200, height: 150, zIndex: 10,
            group: {
              type: "group", id: "fg-1-group", activeTabId: "ft-p",
              tabs: [{ id: "ft-p", panelId: "probe-p", title: "STALE" }],
            },
          }],
        }],
      },
      floatingPanels: [{
        type: "floating", id: "fp-global", x: 1, y: 1, width: 300, height: 200, zIndex: 100,
        group: {
          type: "group", id: "fp-global-group", activeTabId: "g-tab",
          tabs: [{ id: "g-tab", panelId: "probe-p", title: "STALE-GLOBAL" }],
        },
      }],
      tauriWindows: [{
        type: "tauri", id: "tw-1", label: "tw-label-1", x: 2, y: 2, width: 300, height: 200,
        group: {
          type: "group", id: "tw-1-group", activeTabId: "tw-tab",
          tabs: [{ id: "tw-tab", panelId: "probe-p", title: "STALE-TAURI" }],
        },
      }],
    };
    restoreLayout(legacy);

    // 树内 floats
    const ft = (getTree() as any).tabs[0].floats[0].group.tabs[0];
    expect(ft.title).toBe(PROBE_TITLE);
    // 全局浮窗
    expect(getFloatingPanels()[0].group.tabs[0].title).toBe(PROBE_TITLE);
    // 原生窗口
    expect(getTauriWindows()[0].group.tabs[0].title).toBe(PROBE_TITLE);
  });

  it("内层 tab.layout 的 tab 再带 floats 也被刷新（递归）", () => {
    setTree(nestedFloatTree());
    expect((getTree() as any).children[0].tabs[0].layout.children[1].tabs[0].floats[0].group.tabs[0].title)
      .toBe("STALE-DEEP");

    refreshAllTitles();
    const deep = (getTree() as any).children[0].tabs[0].layout.children[1].tabs[0].floats[0];
    expect(deep.group.tabs[0].title).toBe(PROBE_TITLE);
    expect(deep.id).toBe("fg-deep");
  });

  it("refreshAllTitles() 连调两次 → float / group / tab 引用不变（幂等）", () => {
    setTree(staleFloatTree());
    refreshAllTitles();
    const t1 = getTree() as any;
    const tab1 = t1.children[0].tabs[0];
    const float1 = tab1.floats[0];
    const group1 = float1.group;
    const ft1 = group1.tabs[0];
    expect(ft1.title).toBe(PROBE_TITLE);

    refreshAllTitles();
    const t2 = getTree() as any;
    const tab2 = t2.children[0].tabs[0];
    const float2 = tab2.floats[0];
    expect(t2).toBe(t1);
    expect(tab2).toBe(tab1);
    expect(float2).toBe(float1);
    expect(float2.group).toBe(group1);
    expect(float2.group.tabs[0]).toBe(ft1);
  });

  it("无 floats 的树：值已一致时 refreshTitles 返回原节点（幂等、不多造引用）", () => {
    const tree: LayoutNode = {
      type: "split", id: "root", direction: "horizontal", sizes: [50, 50],
      children: [
        { type: "group", id: "g1", tabs: [tab("sk-a", "a1", "sk-a")], activeTabId: "a1" },
        { type: "group", id: "g2", tabs: [tab("sk-b", "b1", "sk-b")], activeTabId: "b1" },
      ],
    };
    setTree(tree);
    // 先把标题对齐（registry 标题就是 id），然后 refreshTitles 必须原样返回同一棵树。
    refreshAllTitles();
    const aligned = getTree();
    expect((aligned as any).children[0].tabs[0].title).toBe("sk-a");
    // 直接调纯函数也应是同一个引用
    expect(pruneEmptyGroups(aligned)).toBe(aligned);
    refreshAllTitles();
    expect(getTree()).toBe(aligned);
  });

  it("只有 floats 变了（其他字段一致）也要返回新 tab（floats 纳入幂等条件）", () => {
    setTree(staleFloatTree());
    refreshAllTitles();
    const before = (getTree() as any).children[0].tabs[0];
    expect(before.floats[0].group.tabs[0].title).toBe(PROBE_TITLE);

    // 只把 floats 里的标题改成旧值，其余字段一致 → refreshTitles 不能再原样返回旧 tab
    const tampered = {
      ...getTree(),
      children: [{
        ...(getTree() as any).children[0],
        tabs: [{
          ...before,
          floats: [{
            ...before.floats[0],
            group: {
              ...before.floats[0].group,
              tabs: [{ ...before.floats[0].group.tabs[0], title: "STALE-2" }],
            },
          }],
        }],
      }],
    } as LayoutNode;
    setTree(tampered);
    const staleTab = (getTree() as any).children[0].tabs[0];
    refreshAllTitles();
    const fixedTab = (getTree() as any).children[0].tabs[0];
    expect(fixedTab).not.toBe(staleTab);
    expect(fixedTab.floats[0].group.tabs[0].title).toBe(PROBE_TITLE);
    // 原有 float 里 title 没变时 fp 引用保持
    expect(fixedTab.floats[0]).not.toBe(staleTab.floats[0]);
  });
});

describe("票 40 — pruneEmptyGroups 递归 tab.floats", () => {
  it("floats 里 tab 的内部布局 hidden 空组被 prune（sizes 归一、保留有标签的兄弟）", () => {
    const t = staleFloatTree({
      type: "split", id: "inner", direction: "vertical", sizes: [70, 30],
      children: [
        { type: "group", id: "inner-keep", tabs: [tab("sk-a", "ia")], activeTabId: "ia" } as any,
        { type: "group", id: "inner-junk", visibility: "hidden", tabs: [], activeTabId: null } as any,
      ],
    }) as any;
    t.children[0].tabs[0].floats[0].group.tabs[0].layout = t.children[0].tabs[0].layout;
    delete t.children[0].tabs[0].layout; // floats 里 tab 的内部布局（不是宿主自己的）

    const out = pruneEmptyGroups(t) as any;
    const inner = out.children[0].tabs[0].floats[0].group.tabs[0].layout;
    expect(inner.children.map((c: any) => c.id)).toEqual(["inner-keep"]);
    expect(inner.sizes).toEqual([100]);
  });

  it("内部浮窗 group 本身是 hidden 空组 → 丢弃该 float；floats 清空 → 删 `floats` 字段", () => {
    const t = staleFloatTree() as any;
    t.children[0].tabs[0].floats = [{
      type: "floating", id: "fg-dead", x: 1, y: 1, width: 100, height: 100, zIndex: 10,
      group: { type: "group", id: "fg-dead-group", visibility: "hidden", tabs: [], activeTabId: null },
    }];
    const out = pruneEmptyGroups(t) as any;
    const hostTab = out.children[0].tabs[0];
    expect("floats" in hostTab).toBe(false);
  });

  it("只有一个 float 是 hidden 空壳、另一个正常 → 只丢空壳，正常 float 保持同引用", () => {
    const t = staleFloatTree() as any;
    const good = t.children[0].tabs[0].floats[0];
    t.children[0].tabs[0].floats = [good, {
      type: "floating", id: "fg-dead", x: 1, y: 1, width: 100, height: 100, zIndex: 11,
      group: { type: "group", id: "fg-dead-group", visibility: "hidden", tabs: [], activeTabId: null },
    }];
    const out = pruneEmptyGroups(t) as any;
    const floats = out.children[0].tabs[0].floats;
    expect(floats.map((f: any) => f.id)).toEqual(["fg-1"]);
    expect(floats[0]).toBe(good);
  });

  it("正常 float 无改动时引用不变（幂等）", () => {
    const t = staleFloatTree() as any;
    const out = pruneEmptyGroups(t) as any;
    expect(out).toBe(t);
    expect(out.children[0].tabs[0].floats[0]).toBe(t.children[0].tabs[0].floats[0]);
  });

  it("serializeLayout 不写出 floats 里的 hidden 空壳", () => {
    const t = staleFloatTree({
      type: "split", id: "inner", direction: "vertical", sizes: [70, 30],
      children: [
        { type: "group", id: "inner-keep", tabs: [tab("sk-a", "ia")], activeTabId: "ia" } as any,
        { type: "group", id: "inner-junk", visibility: "hidden", tabs: [], activeTabId: null } as any,
      ],
    }) as any;
    t.children[0].tabs[0].floats[0].group.tabs[0].layout = t.children[0].tabs[0].layout;
    delete t.children[0].tabs[0].layout;
    setTree(t);

    const saved: any = serializeLayout();
    const inner = saved.tree.children[0].tabs[0].floats[0].group.tabs[0].layout;
    expect(inner.children.map((c: any) => c.id)).toEqual(["inner-keep"]);
    expect(inner.sizes).toEqual([100]);
    expect(JSON.stringify(saved)).not.toContain("inner-junk");

    // 整 float 是 hidden 空壳的也不写出
    const t2 = staleFloatTree() as any;
    t2.children[0].tabs[0].floats = [{
      type: "floating", id: "fg-dead", x: 1, y: 1, width: 100, height: 100, zIndex: 10,
      group: { type: "group", id: "fg-dead-group", visibility: "hidden", tabs: [], activeTabId: null },
    }];
    setTree(t2);
    const saved2: any = serializeLayout();
    expect(JSON.stringify(saved2)).not.toContain("fg-dead");
    expect(JSON.stringify(saved2)).not.toContain("fg-dead-group");
  });

  it("restoreLayout 清掉 legacy 数据里 floats 内的 hidden 空壳", () => {
    restoreLayout({
      version: 2,
      tree: {
        type: "group", id: "outer-g", activeTabId: "host-tab",
        tabs: [{
          id: "host-tab", panelId: "host", title: "Host",
          floats: [{
            type: "floating", id: "fg-1", x: 10, y: 10, width: 200, height: 150, zIndex: 10,
            group: {
              type: "group", id: "fg-1-group", activeTabId: "ft-p",
              tabs: [{
                id: "ft-p", panelId: "probe-p", title: "STALE",
                layout: {
                  type: "split", id: "inner", direction: "vertical", sizes: [70, 30],
                  children: [
                    { type: "group", id: "inner-keep", tabs: [tab("sk-a", "ia")], activeTabId: "ia" },
                    { type: "group", id: "inner-junk", visibility: "hidden", tabs: [], activeTabId: null },
                  ],
                },
              }],
            },
          }, {
            type: "floating", id: "fg-dead", x: 1, y: 1, width: 100, height: 100, zIndex: 11,
            group: { type: "group", id: "fg-dead-group", visibility: "hidden", tabs: [], activeTabId: null },
          }],
        }],
      },
      floatingPanels: [], tauriWindows: [],
    });

    const floats = (getTree() as any).tabs[0].floats;
    expect(floats.map((f: any) => f.id)).toEqual(["fg-1"]);
    const inner = floats[0].group.tabs[0].layout;
    expect(inner.children.map((c: any) => c.id)).toEqual(["inner-keep"]);
    expect(inner.sizes).toEqual([100]);
    expect(findGroup(getTree(), "inner-junk")).toBeNull();
    expect(findSplit(getTree(), "inner")).toBeTruthy();
  });
});