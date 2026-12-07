// ── Tab 自带布局（Ticket 1）：模型 + 树遍历递归 ──
//
// 一个标签可以自带一棵布局子树（`TabInstance.layout`）。所有按 id 寻址的
// 既有操作（查找组、按面板查找、切分、关闭、移动、可见性、比例、临时面板
// 过滤、标题刷新、插件面板移除）都必须同样作用在内部布局上。
//
// 断言只走公开 API 与序列化结果 —— 不断言内部辅助函数。

import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  resetLayout, getTree, setTree, findSplit, serializeLayout, deserializeLayout, restoreLayout,
  findGroup, findFirstGroup, findTabByPanelId, findParentSplit, findCollapsibleWrapper,
  removeTab, moveTab, splitGroup, closeGroup, setActiveTab, setActiveChild,
  updateSizes, toggleGroupCollapse, toggleGroupHidden, findPanelLocation, activatePanel,
  LAYOUT_SCHEMA_VERSION, migrateLayoutData, runLayoutMigrations,
} from "./layoutStore";
import { removePanelsFromTree } from "./pluginLayout";
import type { LayoutNode, TabInstance, TabGroup, SplitNode } from "../types/layout";
import { registerPanel } from "./panelRegistry";

const mk = (id: string, userManaged = true) => ({
  id,
  title: id,
  icon: "default" as const,
  defaultView: "main",
  views: [{ id: "main", title: id, render: () => null }],
  ...(userManaged ? {} : { userManaged: false }),
});

beforeEach(() => {
  resetLayout();
  for (const p of ["sessions", "notes", "terminal", "sk-outer", "sk-left", "sk-right"]) registerPanel(mk(p));
  registerPanel(mk("settings", false)); // ephemeral
});

const tab = (panelId: string, id = `tab-${panelId}-x`): TabInstance => ({ id, panelId, title: panelId, icon: "default" });

function group(id: string, tabs: TabInstance[], activeTabId = tabs[0]?.id ?? null): TabGroup {
  return { type: "group", id, tabs, activeTabId };
}
function split(id: string, children: LayoutNode[], direction: "horizontal" | "vertical" = "horizontal"): SplitNode {
  return { type: "split", id, direction, children, sizes: children.map(() => 100 / children.length) };
}

/** 外层标签 "tab-sk-outer" 自带内部布局：左 sk-left / 右 sk-right。 */
function tabWithLayout(): TabInstance {
  return {
    ...tab("sk-outer", "tab-sk-outer"),
    layout: split("inner-split", [group("inner-a", [tab("sk-left", "in-a")]), group("inner-b", [tab("sk-right", "in-b")])]),
  };
}
/** 只有这一个外层标签的树 —— 方便断言整棵树的形状 */
function treeWithLayout(): LayoutNode {
  return split("root", [group("outer-g", [tabWithLayout()])]);
}

/** 找某个外层组里 id 为 tabId 的 tab */
function outerTab(tree: LayoutNode, groupId: string, tabId: string): TabInstance | undefined {
  return findGroup(tree, groupId)?.tabs.find((t) => t.id === tabId);
}

describe("模型 + 持久化", () => {
  it("带内部布局的标签 serialize → deserialize 后深比较等价", () => {
    setTree(treeWithLayout());
    const saved: any = serializeLayout();
    // 序列化结果里带着 layout 子树
    expect(saved.tree.children[0].tabs[0].layout.type).toBe("split");
    const back = deserializeLayout(JSON.parse(JSON.stringify(saved)));
    expect(back.tree).toEqual(saved.tree);
  });

  it("结构指纹：内部 tab 的 id/panelId/title/activeTabId 与内部 sizes 原样写进序列化结果", () => {
    // 不靠往返比较 —— 往返两边都不写 layout 时会「等价」通过（M9 变异验证发现的空洞）。
    // 再塞一个 ephemeral tab：同时覆盖「剔除 ephemeral」与「layout 必须写进输出」两件事
    // （早先 serializeTab 是死代码 —— 持久化主路径直接透传内存对象，见 layoutStore 注释）。
    setTree(split("root", [group("outer-g", [tabWithLayout(), tab("settings", "ephemeral-tab")])]));
    const saved: any = serializeLayout();
    const g = saved.tree.children[0] as TabGroup;
    expect(g.tabs.map((t) => t.id)).toEqual(["tab-sk-outer"]); // ephemeral 已被剔除 → 证明走了序列化
    const inner = g.tabs[0].layout as SplitNode;
    expect(inner).toMatchObject({
      type: "split", id: "inner-split", direction: "horizontal", sizes: [50, 50],
    });
    expect(inner.children.map((c: any) => [c.id, c.tabs.map((t: any) => t.id), c.activeTabId])).toEqual([
      ["inner-a", ["in-a"], "in-a"],
      ["inner-b", ["in-b"], "in-b"],
    ]);
  });

  it("不带 layout 的标签序列化结果里没有 layout 字段（不增加持久化噪音）", () => {
    setTree(treeWithLayout());
    const plain = group("plain-g", [tab("sessions", "t-plain")]);
    setTree(split("root", [group("outer-g", [tabWithLayout()]), plain]));
    const saved: any = serializeLayout();
    const plainTab = saved.tree.children[1].tabs[0];
    expect("layout" in plainTab).toBe(false);
  });

  it("反序列化：layout 不是树节点（缺 tree 结构 / 非对象）时回退成单面板，不崩", () => {
    for (const junk of [42, "x", null, {}, { type: "split", id: "s", direction: "horizontal", sizes: [100], children: [] }]) {
      const out = deserializeLayout({
        version: 1,
        tree: { type: "group", id: "g", tabs: [{ id: "t", panelId: "sk-outer", title: "o", layout: junk }], activeTabId: "t" },
        floatingPanels: [], tauriWindows: [],
      });
      expect((out.tree as TabGroup).tabs[0].layout, JSON.stringify(junk)).toBeUndefined();
    }
  });

  it("复合标签与 layout 互斥：反序列化时丢弃 layout 并 warn", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const data = {
      version: 1,
      tree: {
        type: "group", id: "g",
        tabs: [{
          id: "cmp", panelId: "", title: "组",
          children: [{ id: "c1", panelId: "sessions", title: "s" }],
          activeChildId: "c1",
          layout: {
            type: "split", id: "bad-inner", direction: "horizontal", sizes: [50, 50],
            children: [
              { type: "group", id: "ig1", tabs: [{ id: "x1", panelId: "notes", title: "n" }], activeTabId: "x1" },
              { type: "group", id: "ig2", tabs: [], activeTabId: null },
            ],
          },
        }],
        activeTabId: "cmp",
      },
      floatingPanels: [], tauriWindows: [],
    };
    const out = deserializeLayout(data);
    const t = (out.tree as TabGroup).tabs[0];
    expect(t.children?.length).toBe(1); // 复合结构保留
    expect(t.layout).toBeUndefined();   // layout 被丢弃
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

// ── Ticket 2：持久化 v2 + 迁移 ──
//
// v1→v2 是恒等迁移（存量数据没有 layout，结构不变），v2 的**唯一**区别是
// 标签可以自带 layout。这些测试钉住两件事：
//   · 新格式（带内部布局）能无损往返，且内部 sizes 经既有归一化后仍守恒；
//   · 旧格式（v0 / v1）升级到 v2 时**除了版本号，结构一个字节都不许变**。

describe("持久化 v2：带内部布局的往返", () => {
  it("内部 sizes 非等分也能深比较等价地往返（sizes 原样写、原样读）", () => {
    const inner = split("inner-split", [
      group("inner-a", [tab("sk-left", "in-a")]),
      group("inner-b", [tab("sk-right", "in-b")]),
    ]);
    inner.sizes = [30, 70];
    setTree(split("root", [group("outer-g", [{ ...tab("sk-outer", "tab-sk-outer"), layout: inner }])]));
    const saved: any = serializeLayout();
    expect(LAYOUT_SCHEMA_VERSION).toBe(2);
    expect(saved.version).toBe(2);
    const before = JSON.parse(JSON.stringify(saved));
    const back = deserializeLayout(JSON.parse(JSON.stringify(saved)));
    expect(back.version).toBe(2);
    expect(back.tree).toEqual(before.tree);
    const rt = ((back.tree as SplitNode).children[0] as TabGroup).tabs[0].layout as SplitNode;
    expect(rt.sizes).toEqual([30, 70]);
  });

  it("多层嵌套的内部结构（split 里套 split、activeTabId 不在首项）往返不丢", () => {
    const nested: SplitNode = {
      type: "split", id: "n-root", direction: "vertical", sizes: [25, 75],
      children: [
        group("n-top", [tab("notes", "n-t1")]),
        {
          type: "split", id: "n-h", direction: "horizontal", sizes: [40, 60],
          children: [
            group("n-l", [tab("sk-left", "n-l1"), tab("sk-right", "n-l2")], "n-l2"),
            group("n-r", [tab("terminal", "n-r1")]),
          ],
        },
      ],
    };
    setTree(split("root", [group("outer-g", [{ ...tab("sk-outer", "tab-sk-outer"), layout: nested }])]));
    const saved: any = serializeLayout();
    // 结构指纹先行 —— 往返两边都写不出 layout 时会「等价」通过（M9 的教训）
    expect(saved.tree.children[0].tabs[0].layout).toMatchObject({ type: "split", id: "n-root", sizes: [25, 75] });
    const back = deserializeLayout(JSON.parse(JSON.stringify(saved)));
    expect(back.tree).toEqual(saved.tree);
    const inner = ((back.tree as SplitNode).children[0] as TabGroup).tabs[0].layout as SplitNode;
    expect(inner.sizes).toEqual([25, 75]);
    const rightSplit = inner.children[1] as SplitNode;
    expect(rightSplit.sizes).toEqual([40, 60]);
    expect(rightSplit.children[0]).toMatchObject({ id: "n-l", activeTabId: "n-l2" });
  });

  it("内部 sizes 和不为 100 时经归一化（守恒），其余结构不变", () => {
    const data = {
      version: 2,
      tree: {
        type: "group", id: "g",
        tabs: [{
          id: "t", panelId: "sk-outer", title: "o",
          layout: {
            type: "split", id: "is", direction: "horizontal", sizes: [2, 6],
            children: [group("a", [tab("sk-left", "a1")]), group("b", [tab("sk-right", "b1")])],
          },
        }],
        activeTabId: "t",
      },
      floatingPanels: [], tauriWindows: [],
    };
    const out = deserializeLayout(data);
    const s = (out.tree as TabGroup).tabs[0].layout as SplitNode;
    expect(s.sizes).toEqual([25, 75]);
    expect((s.children[0] as TabGroup).tabs[0].id).toBe("a1");
    expect((s.children[1] as TabGroup).tabs[0].id).toBe("b1");
  });
});

describe("迁移 v0 / v1 → v2：结构与内容不变，只有版本号变", () => {
  // 一份没有 layout 的 v1 数据（存量用户的典型形态）
  const legacyTree = {
    type: "split", id: "root", direction: "horizontal", sizes: [30, 70],
    children: [
      { type: "group", id: "sidebar-left", tabs: [{ id: "t1", panelId: "sessions", title: "会话" }], activeTabId: "t1" },
      { type: "group", id: "chat-messages-group", tabs: [], activeTabId: null },
    ],
  };
  const rest = { floatingPanels: [], tauriWindows: [] };

  it("无 version（v0）→ 迁移后结构不变、version=2，from=0", () => {
    const raw: any = { tree: legacyTree, ...rest };
    const r = migrateLayoutData(JSON.parse(JSON.stringify(raw)));
    expect(r.from).toBe(0);
    expect(r.ok).toBe(true);
    expect(r.data.version).toBe(2);
    const { version, ...withoutVersion } = r.data;
    expect(withoutVersion).toEqual(raw);
  });

  it("version:1 → 迁移后结构不变、version=2，from=1", () => {
    const raw: any = { version: 1, tree: legacyTree, ...rest };
    const r = migrateLayoutData(JSON.parse(JSON.stringify(raw)));
    expect(r.from).toBe(1);
    expect(r.ok).toBe(true);
    expect(r.data.version).toBe(2);
    const { version, ...withoutVersion } = r.data;
    expect(withoutVersion).toEqual({ tree: legacyTree, ...rest });
  });

  it("v0 → v2 走**两条**迁移（0→1、1→2），每一级都被调用且顺序正确", () => {
    const trace: number[] = [];
    const chain = {
      0: (d: any) => { trace.push(0); return { ...d, version: 1 }; },
      1: (d: any) => { trace.push(1); return { ...d, version: 2 }; },
    };
    const r = runLayoutMigrations({ tree: legacyTree }, 0, 2, chain);
    expect(r.ok).toBe(true);
    expect(trace).toEqual([0, 1]);
    expect(r.data.version).toBe(2);
    expect(r.data.tree).toEqual(legacyTree);
  });

  it("从 v0 和 v1 迁移到 v2 的结果相同（v1 只是打了戳）", () => {
    const fromV0 = migrateLayoutData({ tree: legacyTree, ...rest }).data;
    const fromV1 = migrateLayoutData({ version: 1, tree: legacyTree, ...rest }).data;
    expect(fromV0).toEqual(fromV1);
  });

  it("真实迁移链在 v0→v2 上无断点（不是靠注入的假链）", () => {
    // 与 migrateLayoutData 走同一条真实链：结果 ok 且版本为 2
    const r = migrateLayoutData({ tree: legacyTree, ...rest });
    expect(r.ok).toBe(true);
    expect(r.data.version).toBe(2);
  });
});

describe("损坏数据兜底：内部 layout 非法 → 回退单面板，不崩", () => {
  it("垃圾 layout（字符串/数字/数组/缺 type/空 split）一律丢弃", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const junk = [
      "garbage", 42, [], [1, 2], {}, { type: "nope" }, { type: "split", id: "s", children: [] },
      { type: "group" }, // 缺 tabs
    ];
    for (const j of junk) {
      const out = deserializeLayout({
        version: 2,
        tree: { type: "group", id: "g", tabs: [{ id: "t", panelId: "sk-outer", title: "o", layout: j }], activeTabId: "t" },
        floatingPanels: [], tauriWindows: [],
      });
      const t = (out.tree as TabGroup).tabs[0];
      expect(t.layout, JSON.stringify(j)).toBeUndefined();
      expect(t.panelId).toBe("sk-outer");
    }
    warn.mockRestore();
  });

  it("垃圾 layout 不影响同组其他合法标签", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const out = deserializeLayout({
      version: 2,
      tree: {
        type: "group", id: "g",
        tabs: [
          { id: "bad", panelId: "sk-outer", title: "x", layout: "oops" },
          { id: "good", panelId: "sk-left", title: "y", layout: group("ig", [tab("notes", "it")]) },
        ],
        activeTabId: "bad",
      },
      floatingPanels: [], tauriWindows: [],
    });
    const tabs = (out.tree as TabGroup).tabs;
    expect(tabs[0].layout).toBeUndefined();
    expect(tabs[1].layout?.type).toBe("group");
    warn.mockRestore();
  });
});

describe("查找递归进内部布局", () => {
  it("内部组能被 findGroup 找到", () => {
    setTree(treeWithLayout());
    expect(findGroup(getTree(), "inner-a")?.tabs.map((t) => t.panelId)).toEqual(["sk-left"]);
    expect(findGroup(getTree(), "inner-b")?.tabs.map((t) => t.panelId)).toEqual(["sk-right"]);
    expect(findGroup(getTree(), "no-such")).toBeNull();
  });

  it("内部面板能被 findTabByPanelId 找到（groupId 指向内部组）", () => {
    setTree(treeWithLayout());
    expect(findTabByPanelId(getTree(), "sk-right")).toEqual({ groupId: "inner-b", tabId: "in-b" });
    expect(findTabByPanelId(getTree(), "not-anywhere")).toBeNull();
  });

  it("内部 split 的父关系能被 findParentSplit 找到", () => {
    setTree(treeWithLayout());
    const p = findParentSplit(getTree(), "inner-a");
    expect(p?.split.id).toBe("inner-split");
    expect(p?.index).toBe(0);
  });

  it("findFirstGroup 在内部组出现在外层之前时先返回外层组（深度优先外层优先）", () => {
    // 外层组外层-g 自带 layout，内部组先出现在深度优先序里 ——
    // 但 findFirstGroup 的语义是「第一个存在的组」，外层根的子节点就是外层-g。
    setTree(treeWithLayout());
    expect(findFirstGroup(getTree())?.id).toBe("outer-g");
  });

  it("findCollapsibleWrapper 在内部布局里按内部 split 结构计算", () => {
    // 内部：outer-split(h) > [ wrapper(v) > [ target-g, sibling-g ] , other-g ]
    const inner: LayoutNode = split("inner-h", [
      split("inner-wrapper", [
        group("target-g", [tab("sk-left", "tg")]),
        group("sibling-g", [tab("notes", "sg")]),
      ], "vertical"),
      group("other-g", [tab("sk-right", "og")]),
    ]);
    setTree(split("root", [group("outer-g", [{ ...tab("sk-outer", "t"), layout: inner }])]));
    expect(findCollapsibleWrapper(getTree(), "target-g")).toBe("inner-wrapper");
  });
});

describe("操作递归进内部布局", () => {
  it("对内部组切分生效", () => {
    setTree(treeWithLayout());
    splitGroup("inner-a", "right", tab("terminal", "in-term"));
    const g = findGroup(getTree(), "inner-a");
    // 切分把 inner-a 组包进一个新 split：原组仍在，新组带着 terminal
    expect(g).toBeTruthy();
    const parent = findParentSplit(getTree(), "inner-a");
    expect(parent?.split.children.length).toBe(2);
    expect(findGroup(getTree(), parent!.split.children[1].id)?.tabs.map((t) => t.panelId)).toEqual(["terminal"]);
  });

  it("关闭内部组生效（removeAndMerge 递归；剩下的那个顶替）", () => {
    setTree(treeWithLayout());
    closeGroup("inner-a");
    expect(findGroup(getTree(), "inner-a")).toBeNull();
    // 内部 split 只剩一个孩子 → 收敛成那个组
    const outer = outerTab(getTree(), "outer-g", "tab-sk-outer")!;
    expect(outer.layout?.type).toBe("group");
    expect((outer.layout as TabGroup).id).toBe("inner-b");
  });

  it("从内部组移除标签生效", () => {
    setTree(treeWithLayout());
    removeTab("inner-b", "in-b");
    expect(findGroup(getTree(), "inner-b")?.tabs).toHaveLength(0);
  });

  it("在内部组内移动标签 / 切换活跃标签生效", () => {
    const g = group("inner-a", [tab("sk-left", "in-1"), tab("notes", "in-2")], "in-1");
    setTree(split("root", [group("outer-g", [{ ...tab("sk-outer", "t"), layout: split("inner-s", [g, group("o", [])]) }])]));
    moveTab("inner-a", "in-1", null);
    expect(findGroup(getTree(), "inner-a")?.tabs.map((t) => t.id)).toEqual(["in-2", "in-1"]);
    setActiveTab("inner-a", "in-2");
    expect(findGroup(getTree(), "inner-a")?.activeTabId).toBe("in-2");
  });

  it("复合子 tab 切分在内部组生效", () => {
    const c = { id: "cmp", panelId: "", title: "c", children: [tab("sk-left", "c1"), tab("notes", "c2")], activeChildId: "c1" };
    setTree(split("root", [group("outer-g", [{ ...tab("sk-outer", "t"), layout: group("inner-a", [c], "cmp") }])]));
    setActiveChild("inner-a", "cmp", "c2");
    expect(findGroup(getTree(), "inner-a")?.tabs[0].activeChildId).toBe("c2");
  });

  it("内部 split 的比例可更新", () => {
    setTree(treeWithLayout());
    updateSizes("inner-split", [30, 70]);
    const outer = outerTab(getTree(), "outer-g", "tab-sk-outer")!;
    expect((outer.layout as SplitNode).sizes).toEqual([30, 70]);
  });

  it("内部组可以折叠 / 隐藏", () => {
    setTree(treeWithLayout());
    toggleGroupCollapse("inner-a");
    expect(findGroup(getTree(), "inner-a")?.visibility).toBe("collapsed");

    const outerHiddenBefore = findGroup(getTree(), "outer-g")?.visibility;
    toggleGroupHidden("inner-b");
    expect(findGroup(getTree(), "inner-b")?.visibility).toBe("hidden");
    // 内部操作不该波及外层组
    expect(findGroup(getTree(), "outer-g")?.visibility).toBe(outerHiddenBefore);
    // 内部 split 比例和仍为 100
    const inner = outerTab(getTree(), "outer-g", "tab-sk-outer")!.layout as SplitNode;
    expect(inner.sizes.reduce((a, b) => a + b, 0)).toBeCloseTo(100, 5);
  });

  it("通过公开 API 能激活内部面板", () => {
    setTree(treeWithLayout());
    expect(findPanelLocation("sk-right")?.where).toBe("tree");
    expect(activatePanel("sk-right")).toBe(true);
    expect(findGroup(getTree(), "inner-b")?.activeTabId).toBe("in-b");
  });
});

describe("临时面板过滤递归进内部布局", () => {
  it("内部布局里的 ephemeral 面板不进持久化；组保留（空组合法）", () => {
    const inner = split("inner-split", [
      group("inner-a", [tab("sk-left", "in-a"), tab("settings", "in-set")], "in-set"),
      group("inner-b", [tab("settings", "in-set2")], "in-set2"),
    ]);
    setTree(split("root", [group("outer-g", [{ ...tab("sk-outer", "t"), layout: inner }])]));
    const saved: any = serializeLayout();
    const savedLayout = saved.tree.children[0].tabs[0].layout;
    expect(savedLayout.children[0].tabs.map((t: any) => t.panelId)).toEqual(["sk-left"]);
    expect(savedLayout.children[0].activeTabId).toBe("in-a"); // 活跃 tab 回退
    expect(savedLayout.children[1].tabs).toEqual([]);           // 全 ephemeral 的组保留但清空
    expect(savedLayout.children[1].id).toBe("inner-b");
  });
});

describe("标题刷新递归进内部布局", () => {
  it("restore 后内部 tab 的标题从 registry 刷新", () => {
    registerPanel({ id: "sk-renamed", title: "新标题", icon: "default", defaultView: "main", views: [{ id: "main", title: "新标题", render: () => null }] });
    const data = {
      version: 1,
      tree: {
        type: "group", id: "outer-g",
        tabs: [{
          id: "t", panelId: "sk-outer", title: "sk-outer",
          layout: {
            type: "split", id: "inner-split", direction: "horizontal", sizes: [100],
            children: [{ type: "group", id: "inner-a", tabs: [{ id: "ia", panelId: "sk-renamed", title: "stale" }], activeTabId: "ia" }],
          },
        }],
        activeTabId: "t",
      },
      floatingPanels: [], tauriWindows: [],
    };
    restoreLayout(data);
    expect(findGroup(getTree(), "inner-a")?.tabs[0].title).toBe("新标题");
  });
});

describe("互斥：复合标签与 layout", () => {
  it("反序列化：children 与 layout 同时存在 → layout 被丢弃，复合结构保留", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const data = {
      version: 1,
      tree: {
        type: "group", id: "g",
        tabs: [{
          id: "cmp", panelId: "", title: "组",
          children: [{ id: "c1", panelId: "sessions", title: "s" }, { id: "c2", panelId: "notes", title: "n" }],
          activeChildId: "c1",
          layout: group("ig", [tab("terminal", "it")]),
        }],
        activeTabId: "cmp",
      },
      floatingPanels: [], tauriWindows: [],
    };
    const out = deserializeLayout(data);
    const t = (out.tree as TabGroup).tabs[0];
    expect(t.children?.map((c) => c.id)).toEqual(["c1", "c2"]);
    expect(t.layout).toBeUndefined();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("反序列化：只有 layout、无 children → layout 保留", () => {
    const data = {
      version: 1,
      tree: { type: "group", id: "g", tabs: [{ id: "t", panelId: "sk-outer", title: "o", layout: group("ig", [tab("notes", "it")]) }], activeTabId: "t" },
      floatingPanels: [], tauriWindows: [],
    };
    const out = deserializeLayout(data);
    expect((out.tree as TabGroup).tabs[0].layout?.type).toBe("group");
  });
});

describe("插件面板移除递归（removePanelsFromTree）", () => {
  it("面板位于内部布局时也会被移除，内部 split 收敛", () => {
    const inner = split("inner-split", [
      group("inner-a", [tab("plugin:a:p1", "x1")]),
      group("inner-b", [tab("sk-right", "x2")]),
    ]);
    const tree = split("root", [group("outer-g", [{ ...tab("sk-outer", "t"), layout: inner }])]);
    const out = removePanelsFromTree(tree, ["plugin:a:p1"]);
    const inst = (findGroup(out, "outer-g") as TabGroup).tabs[0];
    // inner-a 清空被删 → 内部 split 只剩 inner-b，收敛成该组
    expect(inst.layout?.type).toBe("group");
    expect((inst.layout as TabGroup).id).toBe("inner-b");
  });

  it("内部布局被整个清空时，标签退化为单面板（丢弃 layout），不删标签", () => {
    const inner = group("inner-a", [tab("plugin:a:p1", "x1")]);
    const tree = split("root", [group("outer-g", [{ ...tab("sk-outer", "t"), layout: inner }])]);
    const out = removePanelsFromTree(tree, ["plugin:a:p1"]);
    const inst = (findGroup(out, "outer-g") as TabGroup).tabs[0];
    expect(inst).toBeTruthy();
    expect(inst.layout).toBeUndefined();
    expect(inst.panelId).toBe("sk-outer");
  });
});

describe("不变量：mapGroup / mapTree 不触碰内部布局（无目标 id 时）", () => {
  it("对外层组做无关切分后，带布局标签的 layout 内部（含内部 sizes）原样保留", () => {
    const outer: TabInstance = {
      ...tab("sk-outer", "t"),
      layout: split("inner-s", [
        split("inner-h", [group("ia", [tab("sk-left", "x")]), group("ib", [tab("sk-right", "y")])]),
        group("ic", [tab("notes", "z")]),
      ]),
    };
    const before = JSON.parse(JSON.stringify(outer));
    setTree(split("root", [group("outer-g", [outer]), group("other-g", [tab("sessions", "s")])]));
    // 冒烟：构造的初始内部 sizes 和 = 100
    toggleGroupCollapse("outer-g");
    toggleGroupCollapse("outer-g");
    updateSizes("root", [40, 60]);
    const after = outerTab(getTree(), "outer-g", "t");
    expect(JSON.parse(JSON.stringify(after))).toEqual(before);
  });
});

describe("不变量：内部存储结构不产生 NaN / 越界", () => {
  it("内部 split 的 sizes 经反序列化后被净化归一（与既有 split 同一套规则）", () => {
    const data = {
      version: 1,
      tree: {
        type: "group", id: "g",
        tabs: [{
          id: "t", panelId: "sk-outer", title: "o",
          layout: {
            type: "split", id: "is", direction: "horizontal", sizes: ["x", NaN],
            children: [group("a", []), group("b", [])],
          },
        }],
        activeTabId: "t",
      },
      floatingPanels: [], tauriWindows: [],
    };
    const out = deserializeLayout(data);
    const s = (out.tree as TabGroup).tabs[0].layout as SplitNode;
    expect(s.sizes).toHaveLength(2);
    expect(s.sizes.every((v) => Number.isFinite(v))).toBe(true);
    expect(s.sizes.reduce((a, b) => a + b, 0)).toBeCloseTo(100, 5);
  });
});

describe("遍历函数覆盖清单（PRD「任何新增的树遍历都必须递归进 tab.layout」）", () => {
  it("PRD 点名的每个遍历函数都能到达内部布局", () => {
    // 构造一个内部结构复杂的布局：内部组 + 内部 split + 内部 ephemeral
    const inner = split("inner-split", [
      group("inner-a", [tab("sk-left", "in-a"), tab("settings", "in-set")], "in-a"),
      split("inner-nested", [group("inner-b", [tab("sk-right", "in-b")]), group("inner-empty", [])]),
    ]);
    setTree(split("root", [group("outer-g", [{ ...tab("sk-outer", "t"), layout: inner }])]));

    // 查找组（含内部嵌套 split 里的组）
    expect(findGroup(getTree(), "inner-empty")?.id).toBe("inner-empty");
    // 按面板查找（含内部嵌套）
    expect(findTabByPanelId(getTree(), "sk-right")?.groupId).toBe("inner-b");
    // 父 split
    expect(findParentSplit(getTree(), "inner-b")?.split.id).toBe("inner-nested");

    // removeAndMerge：关闭嵌套内部组 → 该组从内部消失
    closeGroup("inner-b");
    let inst = outerTab(getTree(), "outer-g", "t")!;
    expect(findGroup(inst.layout!, "inner-b")).toBeNull();
    expect(findGroup(inst.layout!, "inner-empty")).toBeTruthy();

    // 再关掉嵌套 split 里最后一个组 → 嵌套 split 失去两个孩子，父层维持合法形状
    closeGroup("inner-empty");
    inst = outerTab(getTree(), "outer-g", "t")!;
    expect(findGroup(inst.layout!, "inner-empty")).toBeNull();
    // 内部布局仍可用：根还在、还能找到第一个组
    expect(inst.layout).toBeTruthy();
    expect(findFirstGroup(inst.layout!)).toBeTruthy();
  });

  it("内部 split 的可见性（toggleGroupHidden 走 mapTree 的 split 分支）也能找到", () => {
    const inner = split("inner-split", [
      group("inner-a", [tab("sk-left", "in-a")]),
      group("inner-b", [tab("sk-right", "in-b")]),
    ]);
    setTree(split("root", [group("outer-g", [{ ...tab("sk-outer", "t"), layout: inner }])]));
    toggleGroupHidden("inner-split");
    const inst = outerTab(getTree(), "outer-g", "t")!;
    expect((inst.layout as SplitNode).visibility).toBe("hidden");
  });
});

describe("内部布局的分隔条：查找 split 与改比例", () => {
  /** 树：外层一个组，组里一个带内部布局的标签（内部是 split[t6a | t6b]）。 */
  const treeWithInnerSplit = () => ({
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "outer-g", activeTabId: "outer-tab",
      tabs: [{
        id: "outer-tab", panelId: "sk-outer", title: "outer",
        layout: {
          type: "split", id: "inner-split", direction: "vertical", sizes: [50, 50],
          children: [
            { type: "group", id: "inner-a", activeTabId: "ia", tabs: [{ id: "ia", panelId: "sk-a", title: "a" }] },
            { type: "group", id: "inner-b", activeTabId: "ib", tabs: [{ id: "ib", panelId: "sk-b", title: "b" }] },
          ],
        },
      }],
    }],
  });

  it("findSplit 能按 id 找到内部布局里的 split（分隔条拖拽的入口）", () => {
    setTree(treeWithInnerSplit() as any);
    const s = findSplit(getTree(), "inner-split");
    expect(s).not.toBeNull();
    expect(s!.id).toBe("inner-split");
    expect(s!.direction).toBe("vertical");
    expect(s!.sizes).toEqual([50, 50]);
  });

  it("findSplit 找不到时返回 null（不误报）", () => {
    setTree(treeWithInnerSplit() as any);
    expect(findSplit(getTree(), "no-such-split")).toBeNull();
  });

  it("updateSizes 能改内部布局的比例（松手后写回）", () => {
    setTree(treeWithInnerSplit() as any);
    updateSizes("inner-split", [30, 70]);
    expect(findSplit(getTree(), "inner-split")!.sizes).toEqual([30, 70]);
  });

  it("外层 split 仍能被找到和修改（没有回归）", () => {
    setTree(treeWithInnerSplit() as any);
    expect(findSplit(getTree(), "root")).not.toBeNull();
    updateSizes("root", [100]);
    expect(findSplit(getTree(), "root")!.sizes).toEqual([100]);
  });
});
