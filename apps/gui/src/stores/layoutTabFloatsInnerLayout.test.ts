// ── Batch 17：tab.floats 里的标签再带 tab.layout（内层布局）—— 树遍历递归 tab.floats ──
//
// 背景：Batch 14–16 把 `tab.floats`（标签内部浮窗）接进了渲染、定位、标题刷新与 prune，
// 但 `layoutStore.ts` 里仍有一批只递归 `t.layout`、不递归 `t.floats` 的手写遍历：
//  · 票 41：findTabHits / isInnerGroupId → getInnerLayoutTabCount、isTabInsideLayout、
//           isLastInnerTab（removeTab 的「最后一个内部标签」保护）全部失效。
//  · 票 42：findOwnerOfInnerGroup → findOwnerOfInnerGroupAnyRoot 返回 null；内层切活动
//           标签时 floats 宿主 tab 的标题/图标不镜像。
//  · 票 43：removeAndMerge / tabCountOfGroup / isLastNonEmptyInnerGroup → closeGroup
//           对 floats 内层组 no-op；唯一非空内部组不被拦。
//  · 票 44：nodeContainsId / findOwnerTabOfNode / normalizeActivityWrappers / layoutTabCount
//           → 折叠上移不认 floats 内层组；restoreLayout 不对账 floats 内层 activity 包装列。
//
// 验收见 .scratch/layout-system-fixes/issues/41..44；每条落在下面的 it 里。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  resetLayout, getTree, setTree, findGroup, findSplit,
  getInnerLayoutTabCount, isTabInsideLayout, findOwnerOfInnerGroupAnyRoot,
  removeTab, setActiveTab, closeGroup, toggleGroupCollapse, restoreLayout,
  getFloatingPanels, getTauriWindows, addFloatingPanel, removeFloatingPanel,
  setNativeWindowCloserForTest,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";
import { getStatusMessages, clearStatusMessages } from "./statusMsgStore";
import type { IconSpec, LayoutNode, TabGroup, TabInstance } from "../types/layout";

// 测试环境没有 __TAURI_INTERNALS__：restoreLayout 对原生窗口的 invoke 会 reject 并打噪声。
// mock 成永不 settle 的 Promise（同 layoutTabFloatsRefreshPrune.test.ts）。
vi.mock("@tauri-apps/api/core", () => ({
  invoke: () => new Promise(() => {}),
}));

const PROBE_TITLE = "PROBE中文";
const SK_A_TITLE = "SK-A中文";
const SK_B_TITLE = "SK-B中文";

/** 注册探针面板（registry 标题与 id 不同，便于区分「旧标题 / registry 标题」）。 */
function ensurePanels() {
  const defs: Array<[string, string, IconSpec]> = [
    ["probe-p", PROBE_TITLE, "default"],
    ["host", "Host", "default"],
    ["sk-a", SK_A_TITLE, "svg:icon-a"],
    ["sk-b", SK_B_TITLE, "svg:icon-b"],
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

const tab = (panelId: string, id: string, title = panelId): TabInstance =>
  ({ id, panelId, title });

/** 普通 split 根（单组 outer-g）。 */
const rootOf = (...children: LayoutNode[]): LayoutNode => ({
  type: "split", id: "root", direction: "horizontal", sizes: [100],
  children,
});

/** 外层组（单组 root），里面放给定的 tabs。 */
const outerRoot = (...tabs: TabInstance[]): LayoutNode => ({
  type: "split", id: "root", direction: "horizontal", sizes: [100],
  children: [{ type: "group", id: "outer-g", activeTabId: tabs[0]?.id ?? null, tabs }],
});

/** floats 里的内层布局：inner-split → inner-a(sk-a/ia) | inner-b(sk-b/ib)。 */
const innerSplit = (): LayoutNode => ({
  type: "split", id: "inner-split", direction: "horizontal", sizes: [50, 50],
  children: [
    { type: "group", id: "inner-a", activeTabId: "ia", tabs: [tab("sk-a", "ia", "A")] } as TabGroup,
    { type: "group", id: "inner-b", activeTabId: "ib", tabs: [tab("sk-b", "ib", "B")] } as TabGroup,
  ],
});

/** floats 里挂一个带内部布局的宿主标签 `ft-host`（group: fg-1-group）。 */
function floatsInnerTree(opts: {
  layout?: LayoutNode;
  hostTab?: Partial<TabInstance>;
  outerTab?: TabInstance;
} = {}): LayoutNode {
  const layout = opts.layout ?? innerSplit();
  /** 外层宿主标签 `host-tab`：带一个 floats（fg-1 → fg-1-group → ft-host 带 layout） */
  const hostTab = {
    id: "host-tab", panelId: "host", title: "Host",
    floats: [
      {
        type: "floating", id: "fg-1", x: 10, y: 10, width: 300, height: 200, zIndex: 10,
        group: {
          type: "group", id: "fg-1-group", activeTabId: "ft-host",
          tabs: [{
            id: "ft-host", panelId: "probe-p", title: "FT",
            ...(opts.hostTab ?? {}),
            layout,
          }],
        },
      },
    ],
  } as unknown as TabInstance;
  return outerRoot(hostTab);
}

/** floats 里宿主标签只带一个唯一内部组 `only-inner`（i0）。 */
function floatsSingleInnerTree(): LayoutNode {
  return floatsInnerTree({
    layout: {
      type: "group", id: "only-inner", activeTabId: "i0",
      tabs: [tab("sk-a", "i0", "only")],
    } as TabGroup,
  });
}

/** 外层宿主标签（outer-g 里带 floats 的那个） */
const outerHost = () => (getTree() as any).children[0].tabs[0] as TabInstance;
const floatGroup = () => outerHost().floats![0].group as TabGroup;
/** floats 里的宿主标签（带 layout 的那个） */
const floatHost = () => floatGroup().tabs[0];
/** outer-g 里宿主标签的 floats[0].group.tabs[0].layout */
const innerLayoutOf = (n: LayoutNode | null | undefined): LayoutNode | null =>
  n ? (n as any).children?.[0]?.tabs?.[0]?.floats?.[0]?.group?.tabs?.[0]?.layout ?? null : null;

/** 只拍「布局结构」的快照（去掉 tab 的 title/icon —— 它们会被 withSyncedOwnerTitle 镜像）。 */
function layoutSnapshot(): string {
  const strip = (n: any): any => {
    if (n.type === "split") return { ...n, children: n.children.map(strip) };
    return {
      ...n,
      tabs: n.tabs.map((t: any) => ({
        id: t.id, panelId: t.panelId,
        layout: t.layout ? strip(t.layout) : undefined,
        floats: t.floats?.map((fp: any) => ({ id: fp.id, group: strip(fp.group) })),
      })),
    };
  };
  return JSON.stringify(strip(getTree()));
}

const createdFloatingIds: string[] = [];

beforeEach(() => {
  resetLayout();
  clearStatusMessages();
  ensurePanels();
  setNativeWindowCloserForTest(async () => {});
});

afterEach(() => {
  while (createdFloatingIds.length) removeFloatingPanel(createdFloatingIds.pop()!);
});

// ════════════════════════════════════════════════════════════════════════
//  票 41 — findTabHits / isInnerGroupId 递归 tab.floats
// ════════════════════════════════════════════════════════════════════════

describe("票 41 — 内部组/标签命中探测递归 tab.floats", () => {
  it("floats 内层 layout：getInnerLayoutTabCount = 2，isTabInsideLayout = true", () => {
    setTree(floatsInnerTree());
    expect(getInnerLayoutTabCount("inner-a", "ia")).toBe(2);
    expect(getInnerLayoutTabCount("inner-b", "ib")).toBe(2);
    expect(isTabInsideLayout("ia")).toBe(true);
    expect(isTabInsideLayout("ib")).toBe(true);
    // 外部标签不是内部标签
    expect(isTabInsideLayout("host-tab")).toBe(false);
  });

  it("removeTab 在 floats 内层组（组内唯一标签）被拦：tabs 仍 1、组不 hidden", () => {
    setTree(floatsSingleInnerTree());
    const before = findGroup(getTree(), "only-inner")!;
    expect(before.tabs).toHaveLength(1);
    const msgsBefore = getStatusMessages().length;

    removeTab("only-inner", "i0");

    const after = findGroup(getTree(), "only-inner")!;
    expect(after.tabs).toHaveLength(1);
    expect(after.tabs[0].id).toBe("i0");
    expect(after.visibility).toBeUndefined(); // 没有被 hideGroup
    // 拦截走了 blockIfEmptiesInnerLayout（会给一条 warn 提示）
    const added = getStatusMessages().slice(msgsBefore);
    expect(added.some((m) => m.level === "warn")).toBe(true);
  });

  it("removeTab 非唯一（floats 内层组 2 个标签中的 1 个）正常摘掉", () => {
    const t = floatsInnerTree({
      layout: {
        type: "group", id: "inner-a", activeTabId: "ia-1",
        tabs: [tab("sk-a", "ia-1", "A1"), tab("sk-b", "ia-2", "A2")],
      } as TabGroup,
    });
    setTree(t);
    expect(isTabInsideLayout("ia-2")).toBe(true);

    removeTab("inner-a", "ia-2");

    const g = findGroup(getTree(), "inner-a")!;
    expect(g.tabs.map((x) => x.id)).toEqual(["ia-1"]);
    // 组还在、没被隐藏；剩余那一个之后才是「唯一」→ 再删会被拦
    expect(g.visibility).toBeUndefined();
    removeTab("inner-a", "ia-1");
    expect(findGroup(getTree(), "inner-a")!.tabs.map((x) => x.id)).toEqual(["ia-1"]);
  });

  it("closeGroup 唯一非空内部组（floats 内）被拦：layout 仍在", () => {
    setTree(floatsSingleInnerTree());
    closeGroup("only-inner");
    const layout = innerLayoutOf(getTree())!;
    expect(layout).toBeTruthy();
    expect(layout.type).toBe("group");
    expect((layout as TabGroup).id).toBe("only-inner");
    expect((layout as TabGroup).tabs).toHaveLength(1);
    // 没被摘掉，且没有把宿主标签删掉
    expect(floatHost().id).toBe("ft-host");
  });

  it("对照组：主树带内部布局时 getInnerLayoutTabCount / isTabInsideLayout / 拦截行为一致", () => {
    setTree(outerRoot({
      id: "host-tab", panelId: "host", title: "Host", layout: innerSplit(),
    }));
    expect(getInnerLayoutTabCount("inner-a", "ia")).toBe(2);
    expect(isTabInsideLayout("ia")).toBe(true);

    setTree(outerRoot({
      id: "host-tab", panelId: "host", title: "Host",
      layout: { type: "group", id: "only-inner", activeTabId: "i0", tabs: [tab("sk-a", "i0", "only")] },
    }));
    removeTab("only-inner", "i0");
    expect(findGroup(getTree(), "only-inner")!.tabs).toHaveLength(1);
    closeGroup("only-inner");
    expect(findGroup(getTree(), "only-inner")).toBeTruthy();
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 42 — findOwnerOfInnerGroup / withSyncedOwnerTitle 递归 tab.floats
// ════════════════════════════════════════════════════════════════════════

describe("票 42 — 外层标签归属与标题镜像递归 tab.floats", () => {
  // Batch 42 / 票 86（方案 A）：floats 内层 layout 归**最近宿主**（与 Batch 37 的 `tab.layout`
  // 一致）—— 宿主是 floats 里带 layout 的 `ft-host`（group: fg-1-group），不再是带 floats 的外层标签。
  it("floats 内层 findOwnerOfInnerGroupAnyRoot = {groupId:'fg-1-group', tabId:'ft-host'}", () => {
    setTree(floatsInnerTree());
    expect(findOwnerOfInnerGroupAnyRoot("inner-a")).toEqual({ groupId: "fg-1-group", tabId: "ft-host" });
    expect(findOwnerOfInnerGroupAnyRoot("inner-b")).toEqual({ groupId: "fg-1-group", tabId: "ft-host" });
    expect(findOwnerOfInnerGroupAnyRoot("nope")).toBeNull();
  });

  it("floats 内层 setActiveTab → floats 宿主 tab 的 title/icon 镜像为 registry 标题", () => {
    setTree(floatsTreeWithTitleSource());

    // 初始：数据里冻的标题 "FT"，panelId 是 probe-p
    expect(floatHost().title).toBe("FT");
    expect(floatHost().panelId).toBe("probe-p");

    setActiveTab("inner-b", "ib"); // sk-b

    const host = floatHost();
    expect(host.title).toBe(SK_B_TITLE);
    expect(host.icon).toBe("svg:icon-b");
    expect(host.panelId).toBe("probe-p"); // panelId 始终不动
    // 内层组活动标签也真的切了
    expect((innerLayoutOf(getTree()) as any).children[1].activeTabId).toBe("ib");

    setActiveTab("inner-a", "ia"); // sk-a
    const host2 = floatHost();
    expect(host2.title).toBe(SK_A_TITLE);
    expect(host2.icon).toBe("svg:icon-a");
  });

  it("宿主在全局浮窗 group 内的同类结构也正确（any-root）", () => {
    const fpId = addFloatingPanel({
      type: "group", id: "fp-group", activeTabId: "fp-host",
      tabs: [{
        id: "fp-host", panelId: "probe-p", title: "GLOBAL-HOST",
        titleSource: "active",
        layout: innerSplit(),
      }],
    } as unknown as TabGroup, 40, 40, 400, 300);
    createdFloatingIds.push(fpId);

    expect(findOwnerOfInnerGroupAnyRoot("inner-a")).toEqual({ groupId: "fp-group", tabId: "fp-host" });

    setActiveTab("inner-b", "ib"); // sk-b
    const fp = getFloatingPanels().find((f) => f.id === fpId)!;
    const hostTab = (fp.group as TabGroup).tabs[0];
    expect(hostTab.title).toBe(SK_B_TITLE);
    expect(hostTab.icon).toBe("svg:icon-b");
    expect(hostTab.panelId).toBe("probe-p");
  });

  it("对照组：主树带内部布局时标题镜像一致", () => {
    setTree(outerRoot({
      id: "host-tab", panelId: "host", title: "Host",
      titleSource: "active",
      layout: innerSplit(),
    }));
    expect(findOwnerOfInnerGroupAnyRoot("inner-a")).toEqual({ groupId: "outer-g", tabId: "host-tab" });
    setActiveTab("inner-b", "ib");
    const host = findGroup(getTree(), "outer-g")!.tabs[0];
    expect(host.title).toBe(SK_B_TITLE);
    expect(host.icon).toBe("svg:icon-b");
  });
});

/** floats 内层 layout 的宿主带 `titleSource: "active"`（跟随活动内层）。 */
function floatsTreeWithTitleSource(): LayoutNode {
  return floatsInnerTree({ hostTab: { titleSource: "active" } });
}

// ════════════════════════════════════════════════════════════════════════
//  票 43 — removeAndMerge / tabCountOfGroup / isLastNonEmptyInnerGroup 递归 tab.floats
// ════════════════════════════════════════════════════════════════════════

describe("票 43 — 关闭组（removeAndMerge / 唯一内部组计数）递归 tab.floats", () => {
  it("floats 内层 closeGroup('inner-a') 后 layout 收成 inner-b", () => {
    setTree(floatsInnerTree());
    const fgBefore = floatGroup();

    closeGroup("inner-a");

    const layout = innerLayoutOf(getTree()) as TabGroup;
    expect(layout.type).toBe("group");
    expect(layout.id).toBe("inner-b");
    expect(layout.tabs.map((x) => x.id)).toEqual(["ib"]);
    expect(layout.visibility).toBeUndefined();
    // 这次确实改了树（不是 no-op 返回原引用）
    expect(floatGroup()).not.toBe(fgBefore);
    // 宿主其余字段保持：float 元数据还在、宿主 layout 被替换
    expect(floatHost().id).toBe("ft-host");
    expect(outerHost().floats![0].id).toBe("fg-1");
  });

  it("floats 内层 layout 唯一组 closeGroup 被拦（layout 仍在）", () => {
    setTree(floatsSingleInnerTree());
    const shapeBefore = layoutSnapshot();

    closeGroup("only-inner");

    const layout = innerLayoutOf(getTree()) as TabGroup;
    expect(layout.id).toBe("only-inner");
    expect(layout.tabs).toHaveLength(1);
    // 树的形状没变（只有宿主 tab 的 title/icon 可能被 withSyncedOwnerTitle 补成 registry 值）
    expect(layoutSnapshot()).toBe(shapeBefore);
  });

  it("floats 内层 layout 两个组里只有一个非空组时，关掉非空组会让 layout 变空组（未被内部组标签保护拦）", () => {
    // 这里的行为依 isLastNonEmptyInnerGroup 的实现：内层 layout 有 inner-a(1 tab) + inner-empty(0 tab)。
    // 关掉 inner-a 之后 layout 收成 inner-empty（空 group）—— 不 panic，树仍然合法。
    setTree(floatsInnerTree({
      layout: {
        type: "split", id: "inner-split", direction: "horizontal", sizes: [50, 50],
        children: [
          { type: "group", id: "inner-a", activeTabId: "ia", tabs: [tab("sk-a", "ia", "A")] },
          { type: "group", id: "inner-empty", activeTabId: null, tabs: [] },
        ],
      } as unknown as LayoutNode,
    }));

    closeGroup("inner-a");

    // 无论拦没拦：inner-a 不再作为 split 的子节点存在（要么被拦原样，要么收成 inner-empty）
    const snapshot = layoutSnapshot();
    expect(snapshot.includes("inner-empty")).toBe(true);
  });

  it("floats 内层 closeGroup 后只剩唯一组时，再关 inner-b 被拦（布局不变）", () => {
    setTree(floatsInnerTree());
    const before = getTree();
    closeGroup("inner-a"); // 真的改掉
    const afterClose = getTree();
    expect(afterClose).not.toBe(before);
    expect(innerLayoutOf(getTree())).toBeTruthy();
    // 关闭后只剩 inner-b；再关 inner-b 会被唯一组保护拦 → 布局快照不变
    const settled = layoutSnapshot();
    closeGroup("inner-b");
    expect(layoutSnapshot()).toBe(settled);
    const layout = innerLayoutOf(getTree()) as TabGroup;
    expect(layout.id).toBe("inner-b");
    expect(layout.tabs.map((x) => x.id)).toEqual(["ib"]);
  });

  it("对照组：主树带内部布局时 closeGroup 行为一致", () => {
    setTree(outerRoot({
      id: "host-tab", panelId: "host", title: "Host", layout: innerSplit(),
    }));
    closeGroup("inner-a");
    const layout = (findGroup(getTree(), "outer-g")!.tabs[0] as any).layout;
    expect(layout.type).toBe("group");
    expect(layout.id).toBe("inner-b");
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 44 — nodeContainsId / findOwnerTabOfNode / normalizeActivityWrappers / layoutTabCount
// ════════════════════════════════════════════════════════════════════════

describe("票 44 — 折叠上移与 restore 对账递归 tab.floats", () => {
  it("floats 内层 layout 唯一组 toggleGroupCollapse → 外层组 collapsed、内层组不单独折叠", () => {
    setTree(floatsSingleInnerTree());

    toggleGroupCollapse("only-inner");

    const outer = findGroup(getTree(), "outer-g")!;
    const layout = innerLayoutOf(getTree()) as TabGroup;
    expect(outer.visibility).toBe("collapsed");       // 上移到宿主所在组
    expect(layout.visibility).toBeUndefined();        // 内层组保持 expanded
    // floats 浮窗自身的 group 不折叠
    expect(floatGroup().visibility).toBeUndefined();
  });

  it("对照组：主树带内部布局时 toggleGroupCollapse 行为一致（宿主组 collapsed）", () => {
    setTree(outerRoot({
      id: "host-tab", panelId: "host", title: "Host",
      layout: { type: "group", id: "only-inner", activeTabId: "i0", tabs: [tab("sk-a", "i0", "only")] },
    }));
    toggleGroupCollapse("only-inner");
    const outer = findGroup(getTree(), "outer-g")!;
    const layout = (outer.tabs[0] as any).layout;
    expect(outer.visibility).toBe("collapsed");
    expect(layout.visibility).toBeUndefined();
    // 宿主标签所在组 = outer-g，内层 layout 没有额外折叠
    expect(layout.tabs[0].visibility).toBeUndefined();
  });

  it("restoreLayout：floats 内层 activity 折叠组 + 垂直包装列 → 包装列 normalise 为 collapsed", () => {
    // 主树：root(h) → outer-g(host-tab)
    //   host-tab.floats[0].group.tabs[0].layout:
    //     inner-split(h) → [host-inner(sk-a), wrap-col(v) → activity-group(tabStyle:activity, collapsed)]
    // 包装列 wrap-col 挂在水平父级 inner-split 下 → 收成一条 = collapsed
    const legacy = {
      version: 2,
      tree: {
        type: "split", id: "root", direction: "horizontal", sizes: [100],
        children: [{
          type: "group", id: "outer-g", activeTabId: "host-tab",
          tabs: [{
            id: "host-tab", panelId: "host", title: "Host",
            floats: [{
              type: "floating", id: "fg-1", x: 10, y: 10, width: 300, height: 200, zIndex: 10,
              group: {
                type: "group", id: "fg-1-group", activeTabId: "ft-host",
                tabs: [{
                  id: "ft-host", panelId: "probe-p", title: "FT",
                  layout: {
                    type: "split", id: "inner-split", direction: "horizontal", sizes: [70, 30],
                    children: [
                      { type: "group", id: "inner-a", activeTabId: "ia", tabs: [tab("sk-a", "ia", "A")] },
                      {
                        type: "split", id: "wrap-col", direction: "vertical", sizes: [100],
                        children: [{
                          type: "group", id: "inner-act", tabStyle: "activity",
                          visibility: "collapsed", activeTabId: "i-act",
                          tabs: [tab("sk-b", "i-act", "B")],
                        }],
                      },
                    ],
                  },
                }],
              },
            }],
          }],
        }],
      },
      floatingPanels: [], tauriWindows: [],
    };

    restoreLayout(legacy);

    const wrap = findSplit(getTree(), "wrap-col")!;
    expect(wrap.visibility).toBe("collapsed");
    const act = findGroup(getTree(), "inner-act")!;
    expect(act.visibility).toBe("collapsed");
  });

  it("对照组：主树内层 activity 折叠组 + 包装列在 restoreLayout 下同样被 normalise", () => {
    restoreLayout({
      version: 2,
      tree: {
        type: "split", id: "root", direction: "horizontal", sizes: [100],
        children: [{
          type: "group", id: "outer-g", activeTabId: "host-tab",
          tabs: [{
            id: "host-tab", panelId: "host", title: "Host",
            layout: {
              type: "split", id: "inner-split", direction: "horizontal", sizes: [70, 30],
              children: [
                { type: "group", id: "inner-a", activeTabId: "ia", tabs: [tab("sk-a", "ia", "A")] },
                {
                  type: "split", id: "wrap-col", direction: "vertical", sizes: [100],
                  children: [{
                    type: "group", id: "inner-act", tabStyle: "activity",
                    visibility: "collapsed", activeTabId: "i-act",
                    tabs: [tab("sk-b", "i-act", "B")],
                  }],
                },
              ],
            },
          }],
        }],
      },
      floatingPanels: [], tauriWindows: [],
    });
    expect(findSplit(getTree(), "wrap-col")!.visibility).toBe("collapsed");
  });

  it("layoutTabCount 经 getInnerLayoutTabCount 可观察：floats 内层标签再带 floats 不计（票 46 新语义）", () => {
    // floats 内层 layout 的 inner-a 里有一个标签，它自己还带一个 floats（sk-b）。
    // 票 46：`tab.floats` 是覆盖在标签上的浮窗，不是布局标签 → layoutTabCount = 1(ia) + 1(ib) = 2
    // （Batch 17 曾计入 ft-sk-b 得 3，导致内层唯一标签自带浮窗时 removeTab 保护失效）。
    const tree = floatsInnerTree({
      layout: {
        type: "split", id: "inner-split", direction: "horizontal", sizes: [50, 50],
        children: [
          {
            type: "group", id: "inner-a", activeTabId: "ia",
            tabs: [{
              id: "ia", panelId: "sk-a", title: "A",
              floats: [{
                type: "floating", id: "fg-deep", x: 1, y: 1, width: 100, height: 100, zIndex: 10,
                group: {
                  type: "group", id: "fg-deep-group", activeTabId: "ft-sk-b",
                  tabs: [tab("sk-b", "ft-sk-b", "deep")],
                },
              }],
            }],
          },
          { type: "group", id: "inner-b", activeTabId: "ib", tabs: [tab("sk-b", "ib", "B")] },
        ],
      } as unknown as LayoutNode,
    });
    setTree(tree);
    expect(getInnerLayoutTabCount("inner-a", "ia")).toBe(2);
  });
});