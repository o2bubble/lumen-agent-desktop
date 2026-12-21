// ── Batch 18：tab.floats 内层布局的 4 条残留 / 回归 ──
//
//  · 票 45：isLastNonEmptyInnerGroup 的 floats 分支直接 checkInner(fp.group) → 宿主标签自己
//           被算进内层计数（3 - 1 <= 0 恒假）→ floats 内唯一非空组 closeGroup 不拦。
//  · 票 46：layoutTabCount 计入 tab.floats → 内层布局唯一标签自带浮窗时计数变 2，
//           removeTab 最后一个内部标签保护失效。
//  · 票 47：isInnerGroupId / findTabHits / findOuterGroupOfTabId 把 floats 组当成「内部」
//           → floats 里带 layout 的宿主标签找不回外层标签（右键缺项、拖拽找不到宿主）。
//  · 票 48：withSyncedOwnerTitle 的 floats 分支无视 titleSource → 默认 titleSource 下
//           floats 宿主 tab 被强制镜像内层。
//
// 验收见 .scratch/layout-system-fixes/issues/45..48 与 spec.md 的 Batch 18 节。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  resetLayout, getTree, setTree, findGroup,
  getInnerLayoutTabCount, isTabInsideLayout, removeTab, setActiveTab, closeGroup,
  findOuterTabRef, getTabLayoutCandidates, dissolveTabLayout,
  findOuterGroupOfTabIdAnyRoot, setNativeWindowCloserForTest,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";
import { getStatusMessages, clearStatusMessages } from "./statusMsgStore";
import type { IconSpec, LayoutNode, TabGroup, TabInstance } from "../types/layout";

// 测试环境没有 __TAURI_INTERNALS__：invoke 会 reject 并打噪声 → mock 成永不 settle 的 Promise。
vi.mock("@tauri-apps/api/core", () => ({
  invoke: () => new Promise(() => {}),
}));

const PROBE_TITLE = "PROBE中文";
const HOST_TITLE = "Host";
const SK_A_TITLE = "SK-A中文";
const SK_B_TITLE = "SK-B中文";
const SK_C_TITLE = "SK-C中文";

/** 注册探针面板（registry 标题与 id 不同，便于区分「旧标题 / registry 标题」）。 */
function ensurePanels() {
  const defs: Array<[string, string, IconSpec]> = [
    ["probe-p", PROBE_TITLE, "default"],
    ["host", HOST_TITLE, "default"],
    ["sk-a", SK_A_TITLE, "svg:icon-a"],
    ["sk-b", SK_B_TITLE, "svg:icon-b"],
    ["sk-c", SK_C_TITLE, "svg:icon-c"],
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

/** 外层组（单组 root），里面放给定的 tabs。 */
const outerRoot = (...tabs: TabInstance[]): LayoutNode => ({
  type: "split", id: "root", direction: "horizontal", sizes: [100],
  children: [{ type: "group", id: "outer-g", activeTabId: tabs[0]?.id ?? null, tabs }],
});

/** 内层布局：inner-split → inner-a(sk-a/ia) | inner-b(sk-b/ib)。 */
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
} = {}): LayoutNode {
  const layout = opts.layout ?? innerSplit();
  const hostTab = {
    id: "host-tab", panelId: "host", title: HOST_TITLE,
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

/** 外层宿主标签（outer-g 里带 floats 的那个） */
const outerHost = () => (getTree() as any).children[0].tabs[0] as TabInstance;
const floatGroup = () => outerHost().floats![0].group as TabGroup;
/** floats 里的宿主标签（带 layout 的那个） */
const floatHost = () => floatGroup().tabs[0];
/** floats 内层 layout */
const innerLayoutOf = (): LayoutNode => floatHost().layout!;

const createdFloatingIds: string[] = [];

beforeEach(() => {
  resetLayout();
  clearStatusMessages();
  ensurePanels();
  setNativeWindowCloserForTest(async () => {});
});

// ════════════════════════════════════════════════════════════════════════
//  票 45 — isLastNonEmptyInnerGroup 的 floats 分支不走 checkInner(fp.group)
// ════════════════════════════════════════════════════════════════════════

describe("票 45 — floats 内层唯一非空组 closeGroup 被拦", () => {
  /** inner-split → only-nonempty(1 tab) | empty-g(0 tab) */
  const onlyNonEmptySplit = (): LayoutNode => ({
    type: "split", id: "inner-split", direction: "horizontal", sizes: [50, 50],
    children: [
      { type: "group", id: "only-nonempty", activeTabId: "ia", tabs: [tab("sk-a", "ia", "A")] } as TabGroup,
      { type: "group", id: "empty-g", activeTabId: null, tabs: [] } as TabGroup,
    ],
  });

  it("floats 里 closeGroup(only-nonempty) 被拦：layout 仍是 inner-split、children 两项", () => {
    setTree(floatsInnerTree({ layout: onlyNonEmptySplit() }));
    const msgsBefore = getStatusMessages().length;

    closeGroup("only-nonempty");

    const layout = innerLayoutOf() as any;
    expect(layout.type).toBe("split");
    expect(layout.id).toBe("inner-split");
    expect(layout.children).toHaveLength(2);
    expect(layout.children.map((c: any) => c.id)).toEqual(["only-nonempty", "empty-g"]);
    expect(findGroup(layout, "only-nonempty")!.tabs).toHaveLength(1);
    // 拦截走了 blockIfEmptiesInnerLayout（会给一条 warn 提示）
    const added = getStatusMessages().slice(msgsBefore);
    expect(added.some((m) => m.level === "warn")).toBe(true);
  });

  it("对照组：主树同样形状 closeGroup(only-nonempty) 被拦", () => {
    setTree(outerRoot({
      id: "host-tab", panelId: "host", title: HOST_TITLE, layout: onlyNonEmptySplit(),
    }));
    closeGroup("only-nonempty");
    const layout = (findGroup(getTree(), "outer-g")!.tabs[0] as any).layout;
    expect(layout.type).toBe("split");
    expect(layout.id).toBe("inner-split");
    expect(layout.children).toHaveLength(2);
    expect(layout.children.map((c: any) => c.id)).toEqual(["only-nonempty", "empty-g"]);
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 46 — layoutTabCount 不计 tab.floats
// ════════════════════════════════════════════════════════════════════════

describe("票 46 — 内层布局的标签带 floats 不计入标签数", () => {
  /** 主树内层布局 inner-a，唯一标签 `ia` 自带一个 floats（里面一个标签 `d1`）。 */
  const singleTabWithFloats = (withFloats: boolean): LayoutNode =>
    outerRoot({
      id: "host-tab", panelId: "host", title: HOST_TITLE,
      layout: {
        type: "group", id: "inner-a", activeTabId: "ia",
        tabs: [{
          id: "ia", panelId: "sk-a", title: "A",
          ...(withFloats
            ? {
                floats: [{
                  type: "floating", id: "fg-d1", x: 1, y: 1, width: 100, height: 100, zIndex: 10,
                  group: {
                    type: "group", id: "fg-d1-group", activeTabId: "d1",
                    tabs: [tab("sk-b", "d1", "deep")],
                  },
                }],
              }
            : {}),
        }],
      } as TabGroup,
    });

  it("内层 layout 唯一标签自带 floats → getInnerLayoutTabCount = 1；removeTab 被拦（tabs 仍 1、不 hidden）", () => {
    setTree(singleTabWithFloats(true));
    expect(getInnerLayoutTabCount("inner-a", "ia")).toBe(1);

    const msgsBefore = getStatusMessages().length;
    removeTab("inner-a", "ia");

    const g = findGroup(getTree(), "inner-a")!;
    expect(g.tabs.map((x) => x.id)).toEqual(["ia"]);
    expect(g.visibility).toBeUndefined(); // 没有被 hideGroup
    const added = getStatusMessages().slice(msgsBefore);
    expect(added.some((m) => m.level === "warn")).toBe(true);
  });

  it("对照组：无 floats 的唯一标签内层 layout 行为不变", () => {
    setTree(singleTabWithFloats(false));
    expect(getInnerLayoutTabCount("inner-a", "ia")).toBe(1);
    removeTab("inner-a", "ia");
    const g = findGroup(getTree(), "inner-a")!;
    expect(g.tabs.map((x) => x.id)).toEqual(["ia"]);
    expect(g.visibility).toBeUndefined();
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 47 — floats 组是独立外层作用域
// ════════════════════════════════════════════════════════════════════════

describe("票 47 — floats 里带 layout 的宿主标签找得回外层标签", () => {
  it("floats 宿主 ft-host：findOuterTabRef / candidates / dissolve / isTabInsideLayout / findOuterGroupOfTabId", () => {
    setTree(floatsInnerTree());

    // 浮窗组是独立外层作用域 → ft-host 是外层标签
    expect(isTabInsideLayout("ft-host")).toBe(false);
    expect(isTabInsideLayout("ia")).toBe(true); // 它才是真的内部标签

    const ref = findOuterTabRef("fg-1-group", "ft-host");
    expect(ref).toBeTruthy();
    expect(ref!.id).toBe("ft-host");

    const found = findOuterGroupOfTabIdAnyRoot("ft-host");
    expect(found).not.toBeNull();
    expect(found!.groupId).toBe("fg-1-group");
    expect(found!.tab.id).toBe("ft-host");
    expect(found!.tab.layout).toBeTruthy();

    // dissolve：保留活动内层面板，清掉 layout → 之后 isTabInsideLayout 仍 false、外组只剩自己
    expect(dissolveTabLayout("fg-1-group", "ft-host")).toBe(true);
    const host = floatHost();
    expect(host.layout).toBeUndefined();
    // 启发式「最右非空组」活动标签 = inner-b/ib → sk-b
    expect(host.panelId).toBe("sk-b");
    expect(host.title).toBe(SK_B_TITLE);
    expect(isTabInsideLayout("ft-host")).toBe(false);
  });

  it("floats 里无 layout 的宿主标签：getTabLayoutCandidates > 0（可新建内部布局）", () => {
    // 上一用例的 dissolve 已清掉 layout；这里用新鲜树里无 layout 的同类宿主
    setTree(outerRoot({
      id: "host-tab", panelId: "host", title: HOST_TITLE,
      floats: [{
        type: "floating", id: "fg-1", x: 10, y: 10, width: 300, height: 200, zIndex: 10,
        group: {
          type: "group", id: "fg-1-group", activeTabId: "ft-host",
          tabs: [tab("probe-p", "ft-host", "FT")],
        },
      }],
    } as unknown as TabInstance));
    expect(isTabInsideLayout("ft-host")).toBe(false);
    expect(findOuterTabRef("fg-1-group", "ft-host")).toBeTruthy();
    // 外层标签面板是 probe-p；候选 = 其它（未标 userManaged:false 的）面板
    const cands = getTabLayoutCandidates("fg-1-group", "ft-host");
    expect(cands.length).toBeGreaterThan(0);
    expect(cands.some((p) => p.id === "probe-p")).toBe(false);
    expect(cands.some((p) => p.id === "sk-a")).toBe(true);
    // findOuterGroupOfTabId 只认带 layout 的那一份（无 layout → null）
    expect(findOuterGroupOfTabIdAnyRoot("ft-host")).toBeNull();
  });

  it("不回归：floats 内层 getInnerLayoutTabCount = 2 与 removeTab 最后标签保护", () => {
    setTree(floatsInnerTree());
    expect(getInnerLayoutTabCount("inner-a", "ia")).toBe(2);
    expect(getInnerLayoutTabCount("inner-b", "ib")).toBe(2);

    // 关掉 inner-b → inner-a 成唯一 → removeTab("inner-a","ia") 被拦
    closeGroup("inner-b");
    expect((innerLayoutOf() as any).id).toBe("inner-a");
    expect(getInnerLayoutTabCount("inner-a", "ia")).toBe(1);

    const msgsBefore = getStatusMessages().length;
    removeTab("inner-a", "ia");
    const g = findGroup(getTree(), "inner-a")!;
    expect(g.tabs.map((x) => x.id)).toEqual(["ia"]);
    expect(g.visibility).toBeUndefined();
    expect(getStatusMessages().slice(msgsBefore).some((m) => m.level === "warn")).toBe(true);
  });

  it("对照组：主树带 layout 的宿主标签行为一致", () => {
    setTree(outerRoot({
      id: "host-tab", panelId: "host", title: HOST_TITLE, layout: innerSplit(),
    }));
    expect(isTabInsideLayout("host-tab")).toBe(false);
    expect(isTabInsideLayout("ia")).toBe(true);
    expect(findOuterTabRef("outer-g", "host-tab")).toBeTruthy();
    // 已有 layout → 候选为空（与 floats 宿主一致）；无 layout 的标签才有候选
    expect(getTabLayoutCandidates("outer-g", "host-tab")).toEqual([]);
    expect(findOuterGroupOfTabIdAnyRoot("host-tab")?.groupId).toBe("outer-g");
    expect(dissolveTabLayout("outer-g", "host-tab")).toBe(true);
    expect((findGroup(getTree(), "outer-g")!.tabs[0] as any).layout).toBeUndefined();
  });

  });

// ════════════════════════════════════════════════════════════════════════
//  票 48 — withSyncedOwnerTitle 的 floats 分支按 titleSource 走
// ════════════════════════════════════════════════════════════════════════

describe("票 48 — floats 宿主 tab 的标题镜像按 titleSource 决定", () => {
  it("默认 titleSource（undefined）：不镜像内层，保持自己面板的 registry 标题（幂等）", () => {
    setTree(floatsInnerTree()); // hostTab 无 titleSource → 默认

    setActiveTab("inner-b", "ib"); // 内层活动切到 sk-b
    const host = floatHost();
    expect(host.panelId).toBe("probe-p"); // panelId 始终不动
    expect(host.title).toBe(PROBE_TITLE); // 自己面板（probe-p）的 registry 标题，不是 sk-b
    expect(host.title).not.toBe(SK_B_TITLE);

    setActiveTab("inner-a", "ia");
    expect(floatHost().title).toBe(PROBE_TITLE);

    // 幂等：多次切活动内层，title/icon 稳定不变（不漂移成内层标题）
    setActiveTab("inner-a", "ia");
    expect(floatHost().title).toBe(PROBE_TITLE);
    setActiveTab("inner-b", "ib");
    expect(floatHost().title).toBe(PROBE_TITLE);
    setActiveTab("inner-a", "ia");
    expect(floatHost().title).toBe(PROBE_TITLE);
  });

  it('titleSource:"active"：随活动内层切换（按组内 activeTabId）', () => {
    setTree(floatsInnerTree({ hostTab: { titleSource: "active" } }));

    setActiveTab("inner-b", "ib"); // sk-b
    expect(floatHost().title).toBe(SK_B_TITLE);
    expect(floatHost().icon).toBe("svg:icon-b");

    setActiveTab("inner-a", "ia"); // sk-a
    expect(floatHost().title).toBe(SK_A_TITLE);
    expect(floatHost().icon).toBe("svg:icon-a");
    expect(floatHost().panelId).toBe("probe-p"); // panelId 始终不动
  });

  it("指定内层 tab id：镜像该 tab（不随活动内层切换）", () => {
    // titleSource = ia → 固定跟随 ia（sk-a），即便活动组切到 inner-b/ib
    setTree(floatsInnerTree({ hostTab: { titleSource: "ia" } }));

    setActiveTab("inner-b", "ib");
    expect(floatHost().title).toBe(SK_A_TITLE);
    expect(floatHost().icon).toBe("svg:icon-a");

    setActiveTab("inner-a", "ia");
    expect(floatHost().title).toBe(SK_A_TITLE);
  });

  it("指定内层 tab id 已不存在 → 回退自己面板（registry 标题）", () => {
    setTree(floatsInnerTree({ hostTab: { titleSource: "no-such-tab" } }));
    setActiveTab("inner-b", "ib");
    expect(floatHost().title).toBe(PROBE_TITLE);
  });

  it("对照组：主树带 layout 的宿主标签 titleSource 语义一致", () => {
    // 默认
    setTree(outerRoot({
      id: "host-tab", panelId: "host", title: HOST_TITLE, layout: innerSplit(),
    }));
    setActiveTab("inner-b", "ib");
    expect(findGroup(getTree(), "outer-g")!.tabs[0].title).toBe(HOST_TITLE);

    // active
    setTree(outerRoot({
      id: "host-tab", panelId: "host", title: HOST_TITLE, titleSource: "active", layout: innerSplit(),
    }));
    setActiveTab("inner-b", "ib");
    expect(findGroup(getTree(), "outer-g")!.tabs[0].title).toBe(SK_B_TITLE);

    // 指定 id
    setTree(outerRoot({
      id: "host-tab", panelId: "host", title: HOST_TITLE, titleSource: "ia", layout: innerSplit(),
    }));
    setActiveTab("inner-b", "ib");
    expect(findGroup(getTree(), "outer-g")!.tabs[0].title).toBe(SK_A_TITLE);
  });
});