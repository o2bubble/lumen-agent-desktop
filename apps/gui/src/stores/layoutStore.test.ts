// ── layoutStore — icon IconKey 持久化 round-trip ──
// icon 现在是可序列化 IconKey，序列化→反序列化必须直通一致。
// 旧版持久化数据没有 icon 字段 → 回退到 registry 图标。

import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import { resetLayout, serializeLayout, deserializeLayout, addFloatingPanel, addTab, mergeIntoTab, removeChildFromCompound, dissolveCompoundGroup, getTree, findGroup, setTree, toggleLeftColumn, minimizeFloating, restoreFloating, getMinimizedFloatingPanels, getFloatingPanels, bringFloatingToFront, isRightmostColumn } from "./layoutStore";
import { registerPanel, getPanel, resolveTabRender } from "./panelRegistry";
import { openPanelInTree, togglePanelInTree, isPanelOpenInTree, removeFloatingPanel, closePanelLocation, moveChildBetweenTabs, activatePanel } from "./layoutStore";
import { createTauriWindowFromTab, getTauriWindows, removeTauriWindow, restoreLayout, setNativeWindowCloserForTest, applyLayoutPreset, resolveRootEdgeGroup } from "./layoutStore";
import type { TabGroup, TabInstance } from "../types/layout";

// 测试环境没有 __TAURI_INTERNALS__：createTauriWindowFromTab 内部的 `invoke("create_floating_window")`
// 会 reject 并打 console.error 噪声。mock 成永不 settle 的 Promise —— 既不报错也不落
// 「新窗口已打开」之类的 status 消息，store 层断言不受影响。
vi.mock("@tauri-apps/api/core", () => ({
  invoke: () => new Promise(() => {}),
}));

beforeEach(() => {
  resetLayout();
});

function collectIcons(node: any): string[] {
  if (node.type === "group") {
    return node.tabs.flatMap((t: any) => [
      ...(t.icon ? [t.icon] : []),
      ...(t.children ? t.children.flatMap((c: any) => (c.icon ? [c.icon] : [])) : []),
    ]);
  }
  return (node.children || []).flatMap(collectIcons);
}

describe("layout icon round-trip", () => {
  it("default tree icons survive serialize → deserialize", () => {
    const data = serializeLayout() as any;
    const restored = deserializeLayout(data);
    expect(collectIcons(restored.tree)).toEqual(collectIcons(data.tree));
    expect(collectIcons(data.tree).length).toBeGreaterThan(0);
  });

  it("custom compound-group icon key persists through round-trip", () => {
    const compoundTab: TabInstance = {
      id: "cmp", panelId: "", title: "Group",
      icon: "grid3x3",
      children: [
        { id: "c1", panelId: "plan", title: "Plan", icon: "plan" },
        { id: "c2", panelId: "files", title: "Files", icon: "files" },
      ],
      activeChildId: "c1",
    };
    const group: TabGroup = { type: "group", id: "g", tabs: [compoundTab], activeTabId: "cmp", tabStyle: "tabs" };
    addFloatingPanel(group, 10, 10, 400, 300);

    const data = serializeLayout() as any;
    expect(data.floatingPanels[0].group.tabs[0].icon).toBe("grid3x3");
    const restored = deserializeLayout(data);
    expect(restored.floatingPanels[0].group.tabs[0].icon).toBe("grid3x3");
    expect(restored.floatingPanels[0].group.tabs[0].children?.[0].icon).toBe("plan");
  });

  it("floating panel containing a compound tab survives deserialize (not treated as ephemeral)", () => {
    // 回归 e136511: deserializeLayout 的 ephemeral 过滤曾用 `!getPanel(panelId)?.userManaged`,
    // 复合 tab 的 panelId="" → getPanel("") undefined → 整个浮窗被丢弃。改为 `=== false` 语义后应保留。
    const legacy = {
      tree: { type: "group", id: "g", tabs: [], activeTabId: null },
      floatingPanels: [{
        type: "floating", id: "fp1", x: 0, y: 0, width: 400, height: 300, zIndex: 1000,
        group: {
          type: "group", id: "g1",
          tabs: [{
            id: "cmp", panelId: "", title: "Group", icon: "compoundGroup",
            children: [{ id: "c1", panelId: "plan", title: "Plan", icon: "plan" }],
            activeChildId: "c1",
          }],
          activeTabId: "cmp", tabStyle: "tabs",
        },
      }],
      tauriWindows: [],
    };
    const restored = deserializeLayout(legacy);
    expect(restored.floatingPanels).toHaveLength(1);
    expect(restored.floatingPanels[0].group.tabs[0].panelId).toBe("");
    expect(restored.floatingPanels[0].group.tabs[0].icon).toBe("compoundGroup");
  });

  it("legacy tab with ReactNode-serialized icon object falls back to registry icon", () => {
    registerPanel({
      id: "test-panel", title: "Test", icon: "editor", defaultView: "main",
      views: [{ id: "main", title: "Test", render: () => null }],
    });
    // 早期版本把 ReactNode 序列化进了 layoutTree — icon 是对象不是字符串，必须丢弃回退 registry
    const legacy = {
      tree: {
        type: "group", id: "g",
        tabs: [{ id: "t1", panelId: "test-panel", title: "Test", icon: { _owner: null, key: null, props: { size: 18 }, ref: null, type: { displayName: "History" } } }],
        activeTabId: "t1",
      },
      floatingPanels: [],
      tauriWindows: [],
    };
    const restored = deserializeLayout(legacy);
    const tab = (restored.tree as TabGroup).tabs[0];
    expect(tab.icon).toBe("editor");
  });

  it("legacy tab without icon field falls back to registry icon", () => {
    registerPanel({
      id: "test-panel", title: "Test", icon: "editor", defaultView: "main",
      views: [{ id: "main", title: "Test", render: () => null }],
    });
    // 模拟旧版持久化数据：tab 无 icon 字段
    const legacy = {
      tree: {
        type: "group", id: "g", tabs: [{ id: "t1", panelId: "test-panel", title: "Test" }], activeTabId: "t1",
      },
      floatingPanels: [],
      tauriWindows: [],
    };
    const restored = deserializeLayout(legacy);
    const tab = (restored.tree as TabGroup).tabs[0];
    expect(tab.icon).toBe("editor");
  });
});

// ── 复合组解散：图标/标题回归 + 右键「解散分组」 ──
describe("compound group dissolve", () => {
  // 在 bottom-panel 里构造一个 2 子面板的复合组，返回其 tab id（保留原 id "t-a"）
  function makeCompound(): string {
    addTab("bottom-panel", { id: "t-a", panelId: "plan", title: "Plan", icon: "plan" });
    addTab("bottom-panel", { id: "t-b", panelId: "files", title: "Files", icon: "files" });
    mergeIntoTab("bottom-panel", "t-a", "bottom-panel", "t-b");
    return "t-a";
  }

  it("auto-dissolve to last child reverts icon/title to that child (not compoundGroup)", () => {
    const compoundId = makeCompound();
    const g = findGroup(getTree(), "bottom-panel")!;
    const comp = g.tabs.find((t) => t.id === compoundId)!;
    expect(comp.panelId).toBe("");
    expect(comp.icon).toBe("compoundGroup");
    expect(comp.children?.length).toBe(2);

    const filesChild = comp.children!.find((c) => c.panelId === "files")!;
    removeChildFromCompound("bottom-panel", compoundId, filesChild.id);

    const after = findGroup(getTree(), "bottom-panel")!;
    const tab = after.tabs.find((t) => t.id === compoundId)!;
    expect(tab.children).toBeUndefined();
    expect(tab.panelId).toBe("plan");
    expect(tab.icon).toBe("plan"); // 不再保留 layers(compoundGroup) 图标
    expect(tab.title).toBe("Plan");
  });

  it("dissolveCompoundGroup splits a compound into independent tabs in the same group", () => {
    makeCompound();
    const before = findGroup(getTree(), "bottom-panel")!.tabs.length;
    dissolveCompoundGroup("bottom-panel", "t-a");

    const after = findGroup(getTree(), "bottom-panel")!;
    expect(after.tabs.length).toBe(before + 1); // 1 个复合组 → 2 个独立 tab
    const plans = after.tabs.filter((t) => t.panelId === "plan");
    const files = after.tabs.filter((t) => t.panelId === "files");
    expect(plans).toHaveLength(1);
    expect(files).toHaveLength(1);
    expect(plans[0].icon).toBe("plan");
    expect(files[0].icon).toBe("files");
    expect(after.tabs.some((t) => t.children?.length)).toBe(false);
  });

  it("dissolveCompoundGroup is a no-op on a plain (non-compound) tab", () => {
    addTab("bottom-panel", { id: "t-x", panelId: "plan", title: "Plan", icon: "plan" });
    const before = findGroup(getTree(), "bottom-panel")!.tabs.length;
    dissolveCompoundGroup("bottom-panel", "t-x");
    expect(findGroup(getTree(), "bottom-panel")!.tabs.length).toBe(before);
  });
});

// ── 复合子标签：纯移除语义（票 01）──
//
// removeChildFromCompound 早先把被移除的子项 push 成新的独立 tab（「拆出」语义），
// 但所有调用点（关闭标签 / 拖出建浮窗 / closePanelLocation / 跨组拖动）都是关闭/移除。
// 修复后只从 children 摘掉子项、不再新增独立 tab；剩 ≤1 时自动解散。
describe("removeChildFromCompound — 纯移除（票 01）", () => {
  /** 3 子面板复合组 [plan, files, notes]，返回复合 tab id 与原子项 id。 */
  function makeCompound3(): { compoundId: string; childIds: Record<string, string> } {
    addTab("bottom-panel", { id: "t-a", panelId: "plan", title: "Plan", icon: "plan" });
    addTab("bottom-panel", { id: "t-b", panelId: "files", title: "Files", icon: "files" });
    addTab("bottom-panel", { id: "t-c", panelId: "notes", title: "Notes", icon: "notes" });
    mergeIntoTab("bottom-panel", "t-a", "bottom-panel", "t-b");
    mergeIntoTab("bottom-panel", "t-a", "bottom-panel", "t-c");
    const comp = findGroup(getTree(), "bottom-panel")!.tabs.find((t) => t.id === "t-a")!;
    const childIds: Record<string, string> = {};
    for (const c of comp.children!) childIds[c.panelId] = c.id;
    return { compoundId: "t-a", childIds };
  }

  it("2 子面板复合组关掉 files：组内 tab 数量不变，plan 成为单标签，不新增独立 files tab", () => {
    addTab("bottom-panel", { id: "t-a", panelId: "plan", title: "Plan", icon: "plan" });
    addTab("bottom-panel", { id: "t-b", panelId: "files", title: "Files", icon: "files" });
    mergeIntoTab("bottom-panel", "t-a", "bottom-panel", "t-b");
    const before = findGroup(getTree(), "bottom-panel")!.tabs.length;
    const filesChild = findGroup(getTree(), "bottom-panel")!.tabs.find((t) => t.id === "t-a")!.children!.find((c) => c.panelId === "files")!;
    removeChildFromCompound("bottom-panel", "t-a", filesChild.id);

    const after = findGroup(getTree(), "bottom-panel")!;
    expect(after.tabs.length).toBe(before);           // ← 不新增独立 tab
    expect(after.tabs.filter((t) => t.panelId === "files")).toHaveLength(0); // 没有残留独立 files
    const tab = after.tabs.find((t) => t.id === "t-a")!;
    expect(tab.children).toBeUndefined();
    expect(tab.panelId).toBe("plan");
    expect(tab.title).toBe("Plan");
  });

  it("3 子面板复合组关掉 files：剩下 plan,notes 仍在同一复合 tab 里，不新增独立 tab", () => {
    const { compoundId, childIds } = makeCompound3();
    const before = findGroup(getTree(), "bottom-panel")!.tabs.length;
    removeChildFromCompound("bottom-panel", compoundId, childIds.files);

    const after = findGroup(getTree(), "bottom-panel")!;
    expect(after.tabs.length).toBe(before);
    const tab = after.tabs.find((t) => t.id === compoundId)!;
    expect(tab.children?.map((c) => c.panelId)).toEqual(["plan", "notes"]);
    // 被移除的 files 在任何 tab 的 children / 独立 tab 里都不存在
    expect(after.tabs.some((t) => t.panelId === "files")).toBe(false);
    expect(after.tabs.some((t) => t.children?.some((c) => c.panelId === "files"))).toBe(false);
  });

  it("被移除的是 activeChildId → 活跃子项回退到剩余第一个", () => {
    const { compoundId, childIds } = makeCompound3();
    const g = findGroup(getTree(), "bottom-panel")!;
    expect(g.tabs.find((t) => t.id === compoundId)!.activeChildId).toBe(childIds.plan);
    removeChildFromCompound("bottom-panel", compoundId, childIds.plan);
    const tab = findGroup(getTree(), "bottom-panel")!.tabs.find((t) => t.id === compoundId)!;
    expect(tab.activeChildId).toBe(childIds.files);
  });

  it("closePanelLocation 命中复合子标签：不新增独立 tab，只摘掉子项", () => {
    const { compoundId, childIds } = makeCompound3();
    const before = findGroup(getTree(), "bottom-panel")!.tabs.length;
    const filesChild = findGroup(getTree(), "bottom-panel")!.tabs.find((t) => t.id === compoundId)!.children!.find((c) => c.panelId === "files")!;
    closePanelLocation({
      where: "tree", groupId: "bottom-panel", tabId: compoundId, childTabId: filesChild.id, hidden: false,
    });
    const after = findGroup(getTree(), "bottom-panel")!;
    expect(after.tabs.length).toBe(before);
    expect(after.tabs.some((t) => t.panelId === "files")).toBe(false);
    expect(after.tabs.find((t) => t.id === compoundId)!.children?.map((c) => c.panelId)).toEqual(["plan", "notes"]);
    void childIds;
  });
});

describe("toggleLeftColumn — 整列隐藏(2026-09-09 修复)", () => {
  it("根第一个 child 是 split(内部切分后) → split visibility=hidden, 空间回收", () => {
    // 构造: 根 split children=["sidebar", "center"](sidebar 是含两组的 split)
    const sidebar: any = {
      type: "split", id: "sidebar-column", direction: "vertical",
      children: [
        { type: "group", id: "sidebar-left", tabs: [], activeTabId: null, visibility: "expanded" },
        { type: "group", id: "group-plan", tabs: [], activeTabId: null, visibility: "expanded" },
      ],
      sizes: [50, 50],
    };
    const root: any = {
      type: "split", id: "root", direction: "horizontal",
      children: [
        sidebar,
        { type: "group", id: "center", tabs: [], activeTabId: null, visibility: "expanded" },
      ],
      sizes: [25, 75],
    };
    setTree(root);
    toggleLeftColumn();
    const after = getTree() as any;
    // 根第一个 child(sidebar-column) visibility=hidden
    expect(after.children[0].visibility).toBe("hidden");
    // 尺寸归 0(redistribute 把空间给兄弟)
    expect(after.sizes[0]).toBe(0);
    // toggle 回来 → expanded
    toggleLeftColumn();
    const after2 = getTree() as any;
    expect(after2.children[0].visibility).toBeUndefined();
  });
});

// ── 合并/转移子标签时守住「children 与 layout 互斥」（票 03）──
//
// mergeIntoTab 早先把目标带 layout 的标签加上 children（同一 TabInstance 同时
// 有 children 与 layout），来源带 layout 时则把来源的内部布局整个丢弃；重启反序列化
// 时 layout 被丢弃 → 内部布局凭空消失。moveChildBetweenTabs 同理会污染目标。
describe("mergeIntoTab / moveChildBetweenTabs — 与内部布局互斥（票 03）", () => {
  const innerLayout = () => ({
    type: "split" as const, id: "inner-split", direction: "horizontal" as const, sizes: [50, 50],
    children: [
      { type: "group" as const, id: "in-a", tabs: [{ id: "ia", panelId: "sessions", title: "sessions" }], activeTabId: "ia" },
      { type: "group" as const, id: "in-b", tabs: [{ id: "ib", panelId: "plan", title: "plan" }], activeTabId: "ib" },
    ],
  });

  /** 一组的树：普通标签 t-plain + 带内部布局的标签 t-layout（layout 里两个组）。 */
  function mixedTree() {
    return {
      type: "split" as const, id: "root", direction: "horizontal" as const, sizes: [100],
      children: [{
        type: "group" as const, id: "g1", activeTabId: "t-plain",
        tabs: [
          { id: "t-plain", panelId: "notes", title: "notes" } as TabInstance,
          { id: "t-layout", panelId: "files", title: "files", layout: innerLayout() } as TabInstance,
        ],
      }],
    };
  }

  it("目标带内部布局：mergeIntoTab 树不变（深比较，含来源仍在原组）", () => {
    setTree(mixedTree() as any);
    const before = JSON.stringify(getTree());
    mergeIntoTab("g1", "t-layout", "g1", "t-plain");
    expect(JSON.stringify(getTree())).toBe(before);
    // 来源没被先摘走；目标没有 children
    const g = findGroup(getTree(), "g1")!;
    expect(g.tabs.map((t) => t.id)).toEqual(["t-plain", "t-layout"]);
    expect(g.tabs.find((t) => t.id === "t-layout")!.children).toBeUndefined();
    expect(g.tabs.find((t) => t.id === "t-layout")!.layout).toBeDefined();
  });

  it("来源带内部布局：mergeIntoTab 树不变（强标签的内部布局不被丢掉）", () => {
    setTree(mixedTree() as any);
    const before = JSON.stringify(getTree());
    mergeIntoTab("g1", "t-plain", "g1", "t-layout");
    expect(JSON.stringify(getTree())).toBe(before);
    const g = findGroup(getTree(), "g1")!;
    expect(g.tabs.find((t) => t.id === "t-layout")!.layout).toBeDefined();
    expect(g.tabs.find((t) => t.id === "t-plain")!.children).toBeUndefined();
  });

  it("moveChildBetweenTabs 目标带内部布局：树不变", () => {
    setTree({
      type: "split" as const, id: "root", direction: "horizontal" as const, sizes: [100],
      children: [{
        type: "group" as const, id: "g1", activeTabId: "t-cmp",
        tabs: [
          {
            id: "t-cmp", panelId: "", title: "cmp", icon: "compoundGroup",
            children: [
              { id: "c1", panelId: "plan", title: "plan" },
              { id: "c2", panelId: "notes", title: "notes" },
              { id: "c3", panelId: "sessions", title: "sessions" },
            ],
            activeChildId: "c1",
          } as TabInstance,
          { id: "t-layout", panelId: "files", title: "files", layout: innerLayout() } as TabInstance,
        ],
      }],
    } as any);
    const before = JSON.stringify(getTree());
    moveChildBetweenTabs("g1", "t-cmp", "c3", "t-layout");
    expect(JSON.stringify(getTree())).toBe(before);
    const g = findGroup(getTree(), "g1")!;
    const target = g.tabs.find((t) => t.id === "t-layout")!;
    expect(target.children).toBeUndefined();
    expect(target.layout).toBeDefined();
    expect(g.tabs.find((t) => t.id === "t-cmp")!.children?.map((c) => c.id)).toEqual(["c1", "c2", "c3"]);
  });

  it("正常合并（目标普通、来源普通）：得到预期复合组，children 与 layout 不并存", () => {
    addTab("bottom-panel", { id: "t-a", panelId: "plan", title: "Plan", icon: "plan" });
    addTab("bottom-panel", { id: "t-b", panelId: "files", title: "Files", icon: "files" });
    mergeIntoTab("bottom-panel", "t-a", "bottom-panel", "t-b");
    const g = findGroup(getTree(), "bottom-panel")!;
    const merged = g.tabs.find((t) => t.id === "t-a")!;
    expect(merged.children?.map((c) => c.panelId)).toEqual(["plan", "files"]);
    expect(merged.layout).toBeUndefined();
    expect(g.tabs.some((t) => t.id === "t-b")).toBe(false);
  });

  it("children 与 layout 不并存：经过 merge/move 后的树里没有两者同时存在的 TabInstance", () => {
    setTree(mixedTree() as any);
    mergeIntoTab("g1", "t-layout", "g1", "t-plain");
    mergeIntoTab("g1", "t-plain", "g1", "t-layout");
    const check = (node: any): void => {
      if (node.type === "split") { node.children.forEach(check); return; }
      for (const t of node.tabs) {
        expect(t.children && t.layout, `tab ${t.id} 同时有 children 与 layout`).toBeFalsy();
        if (t.layout) check(t.layout);
      }
    };
    check(getTree());
  });
});

// ── 浮窗最小化（2026-11-18）──
//
// 语义：最小化 ≠ 关闭。面板**不卸载**（渲染层 display:none），
// 所以"收起来还能收消息、还原不用重新渲染"靠的就是这条。
describe("浮窗最小化", () => {
  const group = (): TabGroup => ({
    type: "group",
    id: "g1",
    tabs: [{ id: "t1", panelId: "settings", title: "设置" }],
    activeTabId: "t1",
  });

  it("最小化后仍留在列表里（不删除）", () => {
    const id = addFloatingPanel(group(), 10, 10, 400, 300);
    minimizeFloating(id);
    expect(getFloatingPanels().some((fp) => fp.id === id)).toBe(true);
    expect(getMinimizedFloatingPanels().map((fp) => fp.id)).toEqual([id]);
  });

  it("还原后从最小化列表里移除", () => {
    const id = addFloatingPanel(group(), 10, 10, 400, 300);
    minimizeFloating(id);
    restoreFloating(id);
    expect(getMinimizedFloatingPanels()).toHaveLength(0);
    expect(getFloatingPanels().find((fp) => fp.id === id)?.minimized).toBeUndefined();
  });

  it("bringFloatingToFront 会顺带还原（工具栏按钮点已最小化的面板要能看见）", () => {
    const id = addFloatingPanel(group(), 10, 10, 400, 300);
    minimizeFloating(id);
    bringFloatingToFront(id);
    expect(getFloatingPanels().find((fp) => fp.id === id)?.minimized).toBeUndefined();
  });

  it("最小化状态跨重启保留", () => {
    const id = addFloatingPanel(group(), 10, 10, 400, 300);
    minimizeFloating(id);
    const data: any = serializeLayout();
    expect(data.floatingPanels.find((fp: any) => fp.id === id).minimized).toBe(true);
    const restored = deserializeLayout(data);
    expect(restored.floatingPanels.find((fp) => fp.id === id)?.minimized).toBe(true);
  });

  it("未最小化的面板不写 minimized 字段（不给存量数据添噪音）", () => {
    const id = addFloatingPanel(group(), 10, 10, 400, 300);
    const data: any = serializeLayout();
    expect("minimized" in data.floatingPanels.find((fp: any) => fp.id === id)).toBe(false);
  });

  it("反序列化只认严格的 true（垃圾值不该让面板凭空消失）", () => {
    const id = addFloatingPanel(group(), 10, 10, 400, 300);
    const data: any = serializeLayout();
    data.floatingPanels[0].minimized = "yes";
    const restored = deserializeLayout(data);
    expect(restored.floatingPanels[0].minimized).toBeUndefined();
  });
});

// ── 面板默认落点（2026-11-26）──
//
// 背景：此前打开位置由一张硬编码表决定，插件不在表里就一律塞侧边栏。
// 内容宽的面板（表格/编辑器）挤在 240px 里没法看。现在面板定义可以自己声明。
describe("面板默认落点", () => {
  const mkPanel = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    title: id,
    icon: "grid3x3" as const,
    defaultView: "main",
    views: [{ id: "main", title: "主", render: () => null }],
    ...extra,
  });

  it("声明 center → 挂进 editor-area 而不是侧边栏", () => {
    resetLayout();
    registerPanel(mkPanel("probe-center", { defaultArea: "center" }) as any);
    expect(openPanelInTree("probe-center")).toBe(true);
    const g = findGroup(getTree(), "editor-area");
    expect(g?.tabs.some((t) => t.panelId === "probe-center")).toBe(true);
    const sidebar = findGroup(getTree(), "sidebar-left");
    expect(sidebar?.tabs.some((t) => t.panelId === "probe-center")).toBe(false);
  });

  it("声明 bottom → 挂底部", () => {
    resetLayout();
    registerPanel(mkPanel("probe-bottom", { defaultArea: "bottom" }) as any);
    openPanelInTree("probe-bottom");
    expect(findGroup(getTree(), "bottom-panel")?.tabs.some((t) => t.panelId === "probe-bottom")).toBe(true);
  });

  it("没声明 → 仍走侧边栏（老插件行为不变）", () => {
    resetLayout();
    registerPanel(mkPanel("probe-default") as any);
    openPanelInTree("probe-default");
    expect(findGroup(getTree(), "sidebar-left")?.tabs.some((t) => t.panelId === "probe-default")).toBe(true);
  });

  it("声明 floating → 开成浮窗，不进布局树", () => {
    resetLayout();
    registerPanel(mkPanel("probe-float", {
      defaultArea: "floating",
      defaultSize: { width: 900, height: 600 },
    }) as any);
    openPanelInTree("probe-float");
    const fp = getFloatingPanels().find((f) => f.group.tabs.some((t) => t.panelId === "probe-float"));
    expect(fp).toBeTruthy();
    expect(fp!.width).toBe(900);
    expect(findGroup(getTree(), "sidebar-left")?.tabs.some((t) => t.panelId === "probe-float")).toBe(false);
  });

  it("声明 floating → 新浮窗的 activeTabId 指向刚建的 tab（否则浮窗空白）", () => {
    resetLayout();
    registerPanel(mkPanel("probe-float-active", { defaultArea: "floating" }) as any);
    openPanelInTree("probe-float-active");
    const fp = getFloatingPanels().find((f) => f.group.tabs.some((t) => t.panelId === "probe-float-active"))!;
    const tab = fp.group.tabs.find((t) => t.panelId === "probe-float-active")!;
    // FloatingRenderer 用 tabs.find(t => t.id === activeTabId) 解析内容与标题，
    // 对不上 → 标题空 + 内容区「无内容」。单 tab 时不显示 tab 栏，用户无从点选。
    expect(fp.group.activeTabId).toBe(tab.id);
  });

  it("浮窗形态也算「已打开」——否则工具栏永远显示未开、点一下又开一个", () => {
    resetLayout();
    registerPanel(mkPanel("probe-float2", { defaultArea: "floating" }) as any);
    expect(isPanelOpenInTree("probe-float2")).toBe(false);
    openPanelInTree("probe-float2");
    expect(isPanelOpenInTree("probe-float2")).toBe(true);
  });

  it("再点一次浮窗形态 → 关掉（与树里 toggle 同语义）", () => {
    resetLayout();
    registerPanel(mkPanel("probe-float3", { defaultArea: "floating" }) as any);
    togglePanelInTree("probe-float3");
    expect(getFloatingPanels().some((f) => f.group.tabs.some((t) => t.panelId === "probe-float3"))).toBe(true);
    togglePanelInTree("probe-float3");
    expect(getFloatingPanels().some((f) => f.group.tabs.some((t) => t.panelId === "probe-float3"))).toBe(false);
  });

  it("重复打开不会开第二个浮窗", () => {
    resetLayout();
    registerPanel(mkPanel("probe-float4", { defaultArea: "floating" }) as any);
    openPanelInTree("probe-float4");
    openPanelInTree("probe-float4");
    const count = getFloatingPanels().filter((f) => f.group.tabs.some((t) => t.panelId === "probe-float4")).length;
    expect(count).toBe(1);
  });
});

// ── 原生子窗口：关闭复合子标签要回退父标签面板（票 09）──
//
// 早先 closePanelLocation 的 where:"tauri" + childTabId 分支摘掉子项后，剩 ≤1 时
// 只把 children/activeChildId 置空，**没有**把父标签 panelId/title/icon 回退到
// 剩余子面板 → panelId 变空串 → resolveTabRender 返回 undefined → 内容区白屏。
// tree（removeChildFromCompound）与 floating（removeChildFromFloatingTab）分支都正确回退。
describe("closePanelLocation — 原生窗口复合子标签关闭（票 09）", () => {
  // resetLayout（applyLayoutPreset）只清 floatingPanels，**不清 tauriWindows**；
  // 所以每个用例用唯一 label，并在 afterEach 里按 label 删掉 —— 否则上一个用例
  // 留下的窗口（label 相同）会被下一个用例的 `find(label)` 命中。
  const createdLabels: string[] = [];

  /** 注册带 render 的面板并构造一个原生窗口：复合组 [plan, files(, notes)]。 */
  function setupTauriCompound(panels: Array<{ panelId: string; childId: string; title: string; icon: string }>) {
    const label = `float-ticket09-${crypto.randomUUID().slice(0, 8)}`;
    createdLabels.push(label);
    for (const p of panels) {
      // 同一注册表跨用例共享；重复 register 只打 warn 不覆盖，这里只在未注册时注册
      if (!getPanel(p.panelId)) {
        registerPanel({
          id: p.panelId, title: p.title, icon: "default" as const, defaultView: "main",
          views: [{ id: "main", title: p.title, render: (() => null) as any }],
        });
      }
    }
    const compound: TabInstance = {
      _customLabel: label,
      id: "cmp",
      panelId: "",
      title: "Group",
      icon: "compoundGroup",
      children: panels.map((p) => ({ id: p.childId, panelId: p.panelId, title: p.title, icon: p.icon as any })),
      activeChildId: panels[0].childId,
    } as TabInstance;
    createTauriWindowFromTab(compound);
    // createTauriWindowFromTab 克隆时保留了 children，activeChildId 也保留
    const tw = getTauriWindows().find((w) => w.label === label)!;
    return { label, parent: tw.group.tabs[0] };
  }

  const getTab = (label: string) =>
    getTauriWindows().find((w) => w.label === label)!.group.tabs[0];

  afterEach(() => {
    while (createdLabels.length) removeTauriWindow(createdLabels.pop()!);
  });

  it("2 子项关 1 个 → 解散：父标签 panelId/title/icon 回退到剩下的子面板，children 清空，resolveTabRender 可解析", () => {
    const { label, parent } = setupTauriCompound([
      { panelId: "plan", childId: "c-plan", title: "Plan", icon: "plan" },
      { panelId: "files", childId: "c-files", title: "Files", icon: "files" },
    ]);
    expect(parent.children).toHaveLength(2);

    closePanelLocation({ where: "tauri", label, tabId: parent.id, childTabId: "c-files", hidden: false });

    const after = getTab(label);
    expect(after.children).toBeUndefined();
    expect(after.activeChildId).toBeUndefined();
    // 回退到剩余的子面板（不是被删的 files，不是空串，不是 compoundGroup 图标）
    expect(after.panelId).toBe("plan");
    expect(after.title).toBe("Plan");
    expect(after.icon).toBe("plan");
    // 修复前 panelId === "" → getPanel("") undefined → resolveTabRender 返回 undefined
    expect(resolveTabRender(after)).toBeTypeOf("function");
  });

  it("3 子项关 1 个 → 仍是复合组，children 剩 2 个，父标签仍无单一面板", () => {
    const { label, parent } = setupTauriCompound([
      { panelId: "plan", childId: "c-plan", title: "Plan", icon: "plan" },
      { panelId: "files", childId: "c-files", title: "Files", icon: "files" },
      { panelId: "notes", childId: "c-notes", title: "Notes", icon: "notes" },
    ]);

    closePanelLocation({ where: "tauri", label, tabId: parent.id, childTabId: "c-files", hidden: false });

    const after = getTab(label);
    expect(after.children?.map((c) => c.panelId)).toEqual(["plan", "notes"]);
    // 复合组本身仍是 panelId=""、icon=compoundGroup（渲染走活动子项）
    expect(after.panelId).toBe("");
    expect(after.icon).toBe("compoundGroup");
    // 被删的不是活动子项（活动的是 c-plan）→ activeChildId 不变
    expect(after.activeChildId).toBe("c-plan");
    // 复合组此时仍解析到活动子项 plan
    expect(resolveTabRender(after)).toBeTypeOf("function");
  });

  it("被删的是活动子项 → activeChildId 回退到 remain[0]", () => {
    const { label, parent } = setupTauriCompound([
      { panelId: "plan", childId: "c-plan", title: "Plan", icon: "plan" },
      { panelId: "files", childId: "c-files", title: "Files", icon: "files" },
      { panelId: "notes", childId: "c-notes", title: "Notes", icon: "notes" },
    ]);
    expect(parent.activeChildId).toBe("c-plan");

    closePanelLocation({ where: "tauri", label, tabId: parent.id, childTabId: "c-plan", hidden: false });

    const after = getTab(label);
    expect(after.activeChildId).toBe("c-files");
    expect(after.children?.map((c) => c.panelId)).toEqual(["files", "notes"]);
  });

  it("2 子项关掉活动子项 → 依旧解散到剩下的子面板", () => {
    const { label, parent } = setupTauriCompound([
      { panelId: "plan", childId: "c-plan", title: "Plan", icon: "plan" },
      { panelId: "files", childId: "c-files", title: "Files", icon: "files" },
    ]);
    closePanelLocation({ where: "tauri", label, tabId: parent.id, childTabId: "c-plan", hidden: false });

    const after = getTab(label);
    expect(after.children).toBeUndefined();
    expect(after.activeChildId).toBeUndefined();
    expect(after.panelId).toBe("files");
    expect(after.title).toBe("Files");
    expect(after.icon).toBe("files");
    expect(resolveTabRender(after)).toBeTypeOf("function");
  });
});

// ── 原生子窗口：restoreLayout 的 tauri 窗口去重（票 12）──
//
// 早先按 `tw.group.tabs[0]?.panelId` 去重、`!pid` 直接丢：
//   · 复合标签（panelId === ""）的原生窗口恢复时被整条丢弃；
//   · desktop-item-view（createTauriWindowFromTab 特意允许多窗口、label 各不同）
//     重启后只剩第一个。
// 规则要与 createTauriWindowFromTab 一致：desktop-item-view / 复合标签不按 panelId
// 去重，其它按 panelId 去重；同 label 只保留一条。
describe("restoreLayout — tauri 窗口去重（票 12）", () => {
  // resetLayout 不清 tauriWindows → 每个用例自己记录并清理（参照票 09 的写法）
  const createdLabels: string[] = [];

  afterEach(() => {
    while (createdLabels.length) removeTauriWindow(createdLabels.pop()!);
  });

  /** 构造一份持久化快照（不经 store，直接 dump 结构；deserializeLayout 走正常链）。 */
  function snapshotWithTauri(tws: Array<{ label: string; tab: TabInstance }>) {
    const data = serializeLayout() as any;
    return {
      ...data,
      tauriWindows: tws.map(({ label, tab }, i) => ({
        type: "tauri",
        id: `tw-${i}`,
        label,
        x: 100, y: 100, width: 600, height: 400,
        group: { type: "group", id: `g-${label}`, tabs: [tab], activeTabId: tab.id },
      })),
    };
  }

  /** snapshot 里的所有 label，顺带登记给 afterEach 清理。 */
  function restoreAndTrack(snap: any): string[] {
    const labels = (snap.tauriWindows as any[]).map((w) => w.label);
    createdLabels.push(...labels);
    restoreLayout(snap);
    return labels;
  }

  it("2 个 desktop-item-view tauri 窗口（不同 label）→ 恢复后 2 个都在", () => {
    const snap = snapshotWithTauri([
      { label: "float-desktop-item-view--item--aaa", tab: { id: "t-a", panelId: "desktop-item-view", title: "Item A", icon: "default" } },
      { label: "float-desktop-item-view--item--bbb", tab: { id: "t-b", panelId: "desktop-item-view", title: "Item B", icon: "default" } },
    ]);
    const labels = restoreAndTrack(snap);

    const restored = getTauriWindows();
    expect(restored).toHaveLength(2);
    expect(restored.map((w) => w.label).sort()).toEqual([...labels].sort());
    expect(restored.every((w) => w.group.tabs[0]?.panelId === "desktop-item-view")).toBe(true);
  });

  it("1 个复合标签 tauri 窗口（panelId === ''、有 children）→ 恢复后仍在", () => {
    const snap = snapshotWithTauri([
      {
        label: "float-compound--cca",
        tab: {
          id: "cmp",
          panelId: "",
          title: "Group",
          icon: "compoundGroup",
          children: [
            { id: "c-plan", panelId: "plan", title: "Plan", icon: "plan" },
            { id: "c-files", panelId: "files", title: "Files", icon: "files" },
          ],
          activeChildId: "c-plan",
        } as TabInstance,
      },
    ]);
    restoreAndTrack(snap);

    const restored = getTauriWindows().find((w) => w.label === "float-compound--cca");
    expect(restored).toBeDefined();
    const tab = restored!.group.tabs[0];
    expect(tab.panelId).toBe("");
    expect(tab.children?.map((c) => c.panelId)).toEqual(["plan", "files"]);
  });

  it("同 panelId 的两个普通窗口（如 notes）→ 只保留一个", () => {
    const snap = snapshotWithTauri([
      { label: "float-notes--one", tab: { id: "n1", panelId: "notes", title: "Notes", icon: "notes" } },
      { label: "float-notes--two", tab: { id: "n2", panelId: "notes", title: "Notes", icon: "notes" } },
    ]);
    restoreAndTrack(snap);

    const restored = getTauriWindows().filter((w) => w.group.tabs[0]?.panelId === "notes");
    expect(restored).toHaveLength(1);
    // 保留第一个
    expect(restored[0].label).toBe("float-notes--one");
  });

  it("同 label 重复 → 只保留一条（即便 panelId 是 desktop-item-view / 复合标签）", () => {
    const dupDesktop = snapshotWithTauri([
      { label: "float-desktop-item-view--item--dup", tab: { id: "t-a", panelId: "desktop-item-view", title: "Item A", icon: "default" } },
      { label: "float-desktop-item-view--item--dup", tab: { id: "t-a2", panelId: "desktop-item-view", title: "Item A2", icon: "default" } },
    ]);
    restoreAndTrack(dupDesktop);
    expect(getTauriWindows().filter((w) => w.label === "float-desktop-item-view--item--dup")).toHaveLength(1);

    // 复合标签同 label 重复同理
    const dupCompound = snapshotWithTauri([
      {
        label: "float-compound--dup",
        tab: { id: "cmp1", panelId: "", title: "G1", icon: "compoundGroup", children: [{ id: "c1", panelId: "plan", title: "Plan", icon: "plan" }] } as TabInstance,
      },
      {
        label: "float-compound--dup",
        tab: { id: "cmp2", panelId: "", title: "G2", icon: "compoundGroup", children: [{ id: "c2", panelId: "files", title: "Files", icon: "files" }] } as TabInstance,
      },
    ]);
    restoreAndTrack(dupCompound);
    expect(getTauriWindows().filter((w) => w.label === "float-compound--dup")).toHaveLength(1);
  });
});

// ── 原生子窗口：removeTauriWindow 要真的关窗（票 13）──
//
// 早先 removeTauriWindow 只 splice + notify，从不关原生窗口 → 面板管理里关闭原生
// 窗口 / togglePanelInTree 收原生窗口后，OS 窗口留在屏幕上成为僵尸窗口。
// 无 Tauri 环境（本测试环境）走真实实现不抛错；关窗实现可注入以便 spy 验证。
describe("removeTauriWindow — 关原生窗口（票 13）", () => {
  const createdLabels: string[] = [];

  afterEach(() => {
    setNativeWindowCloserForTest(null);
    while (createdLabels.length) removeTauriWindow(createdLabels.pop()!);
  });

  function makeTauriWindow(panelId = "notes"): string {
    const label = `float-ticket13-${crypto.randomUUID().slice(0, 8)}`;
    createdLabels.push(label);
    createTauriWindowFromTab({
      id: `tab-${panelId}`,
      panelId,
      title: panelId,
      icon: "notes",
      _customLabel: label,
    } as any);
    return label;
  }

  it("无 Tauri 环境调用不抛错，注册表移除成功且 notify 生效", () => {
    const label = makeTauriWindow();
    expect(getTauriWindows().some((w) => w.label === label)).toBe(true);

    expect(() => removeTauriWindow(label)).not.toThrow();
    expect(getTauriWindows().some((w) => w.label === label)).toBe(false);
  });

  it("注册表里没有该 label → 早退（不调用关窗函数）", () => {
    const closer = vi.fn(async () => {});
    setNativeWindowCloserForTest(closer);
    removeTauriWindow("float-does-not-exist");
    expect(closer).not.toHaveBeenCalled();
  });

  it("注册表里有该 label → 移除后调用关窗函数（传 label）", () => {
    const closer = vi.fn(async () => {});
    setNativeWindowCloserForTest(closer);
    const label = makeTauriWindow();

    removeTauriWindow(label);

    expect(closer).toHaveBeenCalledTimes(1);
    expect(closer).toHaveBeenCalledWith(label);
    expect(getTauriWindows().some((w) => w.label === label)).toBe(false);
  });

  it("关窗 Promise reject 时静默（不产生未处理拒绝、注册表已移除）", async () => {
    const closer = vi.fn(async () => { throw new Error("window already destroyed"); });
    setNativeWindowCloserForTest(closer);
    const label = makeTauriWindow();

    expect(() => removeTauriWindow(label)).not.toThrow();
    // 让 reject 的 microtask 排空，确认没有逃逸的未处理拒绝
    await Promise.resolve();
    await Promise.resolve();
    expect(getTauriWindows().some((w) => w.label === label)).toBe(false);
    expect(closer).toHaveBeenCalledWith(label);
  });
});

// ── 票 16：isRightmostColumn — 子树全 hidden 的 split 不算「右侧可见」──
describe("isRightmostColumn — 子树全 hidden 的 split 要按不可见处理（票 16）", () => {
  const grp = (id: string, extra: Record<string, unknown> = {}): TabGroup =>
    ({ type: "group", id, tabs: [{ id: `${id}-t`, panelId: "sessions", title: id }], activeTabId: `${id}-t`, ...extra });
  const spl = (id: string, dir: "horizontal" | "vertical", children: any[]): any =>
    ({ type: "split", id, direction: dir, children, sizes: children.map(() => 100 / children.length) });

  it("右侧是「split(expanded) + 唯一孩子 group hidden」→ 左侧组算最右", () => {
    setTree(spl("root", "horizontal", [
      grp("left"),
      spl("wrap", "vertical", [grp("hidden-col", { visibility: "hidden" })]),
    ]));
    expect(isRightmostColumn(getTree(), "left")).toBe(true);
  });

  it("右侧 split 自身 visibility 显式 expanded、孩子全 hidden → 仍算最右", () => {
    setTree(spl("root", "horizontal", [
      grp("left"),
      { ...spl("wrap", "vertical", [grp("h1", { visibility: "hidden" }), grp("h2", { visibility: "hidden" })]), visibility: "expanded" },
    ]));
    expect(isRightmostColumn(getTree(), "left")).toBe(true);
  });

  it("右侧 split 里有至少一个可见孩子 → 仍不是最右（不回归）", () => {
    setTree(spl("root", "horizontal", [
      grp("left"),
      spl("wrap", "vertical", [grp("h1", { visibility: "hidden" }), grp("vis")]),
    ]));
    expect(isRightmostColumn(getTree(), "left")).toBe(false);
  });

  it("右侧有可见组（直接兄弟）→ 不是最右（不回归）", () => {
    setTree(spl("root", "horizontal", [grp("left"), grp("right")]));
    expect(isRightmostColumn(getTree(), "left")).toBe(false);
  });

  it("右侧 split 自身 visibility hidden → 算最右", () => {
    setTree(spl("root", "horizontal", [
      grp("left"),
      { ...spl("wrap", "vertical", [grp("vis-in-hidden-split")]), visibility: "hidden" },
    ]));
    expect(isRightmostColumn(getTree(), "left")).toBe(true);
  });
});

// ── 票 18：createTauriWindowFromTab 替换同面板旧原生窗口时要关掉旧窗口 ──
//
// 早先对同 panelId 的已有窗口直接 `tauriWindows.splice(existingIdx, 1)` —— 不走
// removeTauriWindow → 不关旧 OS 窗口（僵尸窗口，注册表里只剩新的）。
describe("createTauriWindowFromTab — 替换同面板旧窗口（票 18）", () => {
  // resetLayout（applyLayoutPreset）只清 floatingPanels，**不清 tauriWindows** → 用例自己清理
  const createdLabels: string[] = [];

  afterEach(() => {
    setNativeWindowCloserForTest(null);
    while (createdLabels.length) removeTauriWindow(createdLabels.pop()!);
  });

  function create(panelId: string, label: string) {
    createdLabels.push(label);
    createTauriWindowFromTab({
      id: `tab-${panelId}`,
      panelId,
      title: panelId,
      icon: "notes",
      _customLabel: label,
    } as any);
    return label;
  }

  it("连续两次同 panelId → registry 只剩新 label，旧 label 的 closer 被调用（只旧不新）", () => {
    const closer = vi.fn(async () => {});
    setNativeWindowCloserForTest(closer);

    const oldLabel = create("notes", "float-ticket18-old");
    expect(getTauriWindows().filter((w) => w.group.tabs[0]?.panelId === "notes").map((w) => w.label))
      .toEqual([oldLabel]);

    const newLabel = create("notes", "float-ticket18-new");

    // 注册表里只剩新窗口（旧的已被替换掉）
    const notesWindows = getTauriWindows().filter((w) => w.group.tabs[0]?.panelId === "notes");
    expect(notesWindows.map((w) => w.label)).toEqual([newLabel]);

    // 旧窗口走了 removeTauriWindow → closer(oldLabel) 被调用一次；新窗口不关
    expect(closer).toHaveBeenCalledTimes(1);
    expect(closer).toHaveBeenCalledWith(oldLabel);
    expect(closer).not.toHaveBeenCalledWith(newLabel);
  });

  it("desktop-item-view 不去重：连续两次都保留，且都不触发关窗", () => {
    const closer = vi.fn(async () => {});
    setNativeWindowCloserForTest(closer);

    const a = create("desktop-item-view", "float-desktop-item-view--item--a");
    const b = create("desktop-item-view", "float-desktop-item-view--item--b");

    const desktop = getTauriWindows().filter((w) => w.group.tabs[0]?.panelId === "desktop-item-view");
    expect(desktop.map((w) => w.label)).toEqual([a, b]);
    expect(closer).not.toHaveBeenCalled();
  });

  it("替换的是「第一个同 panelId 窗口」时的其他 panelId 窗口不受影响", () => {
    const closer = vi.fn(async () => {});
    setNativeWindowCloserForTest(closer);

    const notesOld = create("notes", "float-ticket18-notes-old");
    const other = create("terminal", "float-ticket18-terminal");
    create("notes", "float-ticket18-notes-new");

    const labels = getTauriWindows().map((w) => w.label);
    expect(labels).not.toContain(notesOld);
    expect(labels).toContain(other);
    expect(labels).toContain("float-ticket18-notes-new");
    expect(closer).toHaveBeenCalledTimes(1);
    expect(closer).toHaveBeenCalledWith(notesOld);
  });
});

// ── 票 19：applyLayoutPreset 保留 tauriWindows（原生窗口不属于预设） ──
describe("applyLayoutPreset — 保留 tauriWindows（票 19）", () => {
  const createdLabels: string[] = [];

  afterEach(() => {
    while (createdLabels.length) removeTauriWindow(createdLabels.pop()!);
  });

  function create(panelId: string, label: string) {
    createdLabels.push(label);
    createTauriWindowFromTab({
      id: `tab-${panelId}`, panelId, title: panelId, icon: "notes", _customLabel: label,
    } as any);
    return label;
  }

  it("applyLayoutPreset(\"dense\") 后 1 个 tauri 窗口仍在；浮窗被清空", () => {
    const label = create("notes", "float-ticket19-dense");
    const grp: TabGroup = {
      type: "group", id: "g-fp19",
      tabs: [{ id: "t-fp19", panelId: "terminal", title: "Terminal", icon: "terminal" }],
      activeTabId: "t-fp19", tabStyle: "tabs",
    };
    addFloatingPanel(grp, 0, 0, 300, 200);

    const ok = applyLayoutPreset("dense");
    expect(ok).toBe(true);

    expect(getTauriWindows().map((w) => w.label)).toContain(label);
    expect(getFloatingPanels()).toHaveLength(0);
  });

  it("resetLayout() 后 tauri 窗口仍在（不抛错）", () => {
    const label = create("notes", "float-ticket19-reset");
    expect(() => resetLayout()).not.toThrow();
    expect(getTauriWindows().map((w) => w.label)).toContain(label);
  });

  it("applyLayoutPreset 切换不调关窗（原生窗口是独立 OS 窗口，不属于预设）", () => {
    const closer = vi.fn(async () => {});
    setNativeWindowCloserForTest(closer);
    const label = create("notes", "float-ticket19-noclose");

    applyLayoutPreset("dense");
    resetLayout();

    expect(getTauriWindows().map((w) => w.label)).toContain(label);
    expect(closer).not.toHaveBeenCalled();
    setNativeWindowCloserForTest(null);
  });
});

// ── 票 20：畸形 zIndex 不能让 _floatingZCounter 变 NaN ──
describe("畸形浮窗 zIndex 容错（票 20）", () => {
  const floatingSnapshot = (zIndex: unknown) => ({
    tree: { type: "group", id: "g", tabs: [{ id: "t1", panelId: "notes", title: "notes" }], activeTabId: "t1" },
    floatingPanels: [{
      type: "floating", id: "fp-z", x: 0, y: 0, width: 400, height: 300, zIndex,
      group: { type: "group", id: "g-fp", tabs: [{ id: "t-fp", panelId: "terminal", title: "Terminal" }], activeTabId: "t-fp" },
    }],
    tauriWindows: [],
  });

  it("deserializeLayout 浮窗 zIndex: \"bad\" / null / undefined / {} → 10", () => {
    for (const bad of ["bad", null, undefined, {}, [], true]) {
      const r = deserializeLayout(floatingSnapshot(bad) as any);
      expect(r.floatingPanels, `zIndex=${JSON.stringify(bad)}`).toHaveLength(1);
      expect(r.floatingPanels[0].zIndex, `zIndex=${JSON.stringify(bad)}`).toBe(10);
    }
  });

  it("正常 zIndex（1005）保持原值，不被改成 10", () => {
    const r = deserializeLayout(floatingSnapshot(1005) as any);
    expect(r.floatingPanels[0].zIndex).toBe(1005);
  });

  it("restoreLayout 畸形 zIndex 快照后 addFloatingPanel 得到有限 zIndex（不是 NaN），且恢复的浮窗 zIndex=10", () => {
    restoreLayout(floatingSnapshot("bad") as any);
    expect(getFloatingPanels()[0].zIndex).toBe(10);

    const grp: TabGroup = {
      type: "group", id: "g-new20",
      tabs: [{ id: "t-new20", panelId: "terminal", title: "Terminal", icon: "terminal" }],
      activeTabId: "t-new20", tabStyle: "tabs",
    };
    addFloatingPanel(grp, 0, 0, 300, 200);
    const added = getFloatingPanels()[getFloatingPanels().length - 1];
    expect(Number.isFinite(added.zIndex)).toBe(true);
    expect(added.zIndex).toBeGreaterThan(1000);
  });

  it("restoreLayout 正常高 zIndex（2000）→ 新浮窗 zIndex 有限且大于旧值", () => {
    restoreLayout(floatingSnapshot(2000) as any);
    expect(getFloatingPanels()[0].zIndex).toBe(2000);
    addFloatingPanel({
      type: "group", id: "g-new20b",
      tabs: [{ id: "t-new20b", panelId: "terminal", title: "Terminal", icon: "terminal" }],
      activeTabId: "t-new20b",
    }, 0, 0, 300, 200);
    const added = getFloatingPanels()[getFloatingPanels().length - 1];
    expect(added.zIndex).toBe(2001);
  });
});

// ── 票 23：root-edge 落点目标组不存在时回退（chat 预设右缘 → 别丢标签） ──
describe("resolveRootEdgeGroup — root-edge 落点回退（票 23）", () => {
  it("default 预设：right → chat-messages-group（锚点组存在，原样返回）", () => {
    applyLayoutPreset("default");
    expect(resolveRootEdgeGroup("right")).toBe("chat-messages-group");
  });

  it("dense 预设：right → chat-messages-group（锚点组存在）", () => {
    applyLayoutPreset("dense");
    expect(resolveRootEdgeGroup("right")).toBe("chat-messages-group");
  });

  it("chat 预设：right → 非 chat-messages-group，且返回的组在树里真实存在", () => {
    applyLayoutPreset("chat");
    const gid = resolveRootEdgeGroup("right");
    expect(gid).not.toBe("chat-messages-group");
    expect(gid).toBeTruthy();
    expect(findGroup(getTree(), gid!)).not.toBeNull();
    // chat 预设没有 activity-right 组 → 退到第一个 activity 组（sidebar-left）
    expect(findGroup(getTree(), gid!)?.tabStyle).toBe("activity");
  });

  it("chat 预设：解析出的组 addTab 之后新 tab 真的在树里（不再静默丢）", () => {
    applyLayoutPreset("chat");
    const gid = resolveRootEdgeGroup("right")!;
    const before = findGroup(getTree(), gid)!.tabs.length;
    addTab(gid, { id: "moved-tab-23", panelId: "notes", title: "Notes" });

    const after = findGroup(getTree(), gid)!;
    expect(after.tabs.map((t) => t.id)).toContain("moved-tab-23");
    expect(after.tabs.length).toBe(before + 1);

    // 对照：旧的锚点组 addTab 仍是静默 no-op（证明上面的解析确实必要）
    addTab("chat-messages-group", { id: "ghost-tab-23", panelId: "notes", title: "Notes" });
    expect(findGroup(getTree(), "chat-messages-group")).toBeNull();
  });

  it("其它侧别：锚点缺失时退到树里第一个组；空树返回 null", () => {
    applyLayoutPreset("chat");
    // chat 预设有 sidebar-left / editor-area / bottom-panel → 照常命中锚点
    expect(resolveRootEdgeGroup("left")).toBe("sidebar-left");
    expect(resolveRootEdgeGroup("top")).toBe("editor-area");
    expect(resolveRootEdgeGroup("bottom")).toBe("bottom-panel");

    // 只含一个普通组的树：left 锚点(sidebar-left)缺失 → findFirstGroup
    setTree({
      type: "split", id: "root", direction: "horizontal", sizes: [100],
      children: [{ type: "group", id: "only-group", tabs: [{ id: "t1", panelId: "notes", title: "Notes" }], activeTabId: "t1" }],
    });
    expect(resolveRootEdgeGroup("left")).toBe("only-group");
    expect(resolveRootEdgeGroup("right")).toBe("only-group");
  });

  it("right 兜底顺序：无 activity-right → activity；两者都没有 → findFirstGroup", () => {
    // 只有 activity 组（无 activity-right、无 chat-messages-group）
    setTree({
      type: "split", id: "root", direction: "horizontal", sizes: [100],
      children: [
        { type: "group", id: "plain-first", tabs: [{ id: "t1", panelId: "notes", title: "Notes" }], activeTabId: "t1" },
        { type: "group", id: "act", tabStyle: "activity", tabs: [{ id: "t2", panelId: "files", title: "Files" }], activeTabId: "t2" },
      ],
    });
    expect(resolveRootEdgeGroup("right")).toBe("act");

    // 两者都没有 → 第一个组
    setTree({
      type: "split", id: "root", direction: "horizontal", sizes: [100],
      children: [{ type: "group", id: "plain-first", tabs: [{ id: "t1", panelId: "notes", title: "Notes" }], activeTabId: "t1" }],
    });
    expect(resolveRootEdgeGroup("right")).toBe("plain-first");
  });

  it("right 兜底会递归进 tab.layout（内部布局里的 activity-right 组也算）", () => {
    setTree({
      type: "split", id: "root", direction: "horizontal", sizes: [100],
      children: [
        { type: "group", id: "outer", tabs: [
          { id: "t1", panelId: "notes", title: "Notes" },
          {
            id: "t-host", panelId: "", title: "host",
            layout: {
              type: "split", id: "in-root", direction: "horizontal", sizes: [100],
              children: [
                { type: "group", id: "inner-plain", tabs: [{ id: "it1", panelId: "files", title: "Files" }], activeTabId: "it1" },
                { type: "group", id: "inner-right", tabStyle: "activity-right", tabs: [{ id: "it2", panelId: "plan", title: "Plan" }], activeTabId: "it2" },
              ],
            },
          },
        ], activeTabId: "t1" },
      ],
    });
    expect(resolveRootEdgeGroup("right")).toBe("inner-right");
  });
});

// ── 票 25：restoreLayout 替换 tauriWindows 时要关掉不再存在的旧原生窗口 ──
//
// 早先 restoreLayout 整体替换 tauriWindows 并只对新窗口 invoke create_floating_window，
// 从不关旧 OS 窗口 → 切工作区（WORKSPACE_BOUND → restoreLayout）后旧窗留在屏幕上成为僵尸。
describe("restoreLayout — 关掉不再存在的旧原生窗口（票 25）", () => {
  const createdLabels: string[] = [];

  afterEach(() => {
    setNativeWindowCloserForTest(null);
    while (createdLabels.length) removeTauriWindow(createdLabels.pop()!);
  });

  /** 构造一份含 1 个 tauri 窗口的快照（default 空树 + 该窗口）。 */
  function snapshotWithOneTauri(label: string, panelId: string, title: string) {
    const data = serializeLayout() as any;
    return {
      ...data,
      tauriWindows: [
        {
          type: "tauri",
          id: `tw-${label}`,
          label,
          x: 100, y: 100, width: 600, height: 400,
          group: {
            type: "group",
            id: `g-${label}`,
            tabs: [{ id: `t-${label}`, panelId, title, icon: "default" }],
            activeTabId: `t-${label}`,
          },
        },
      ],
    };
  }

  it("snapA（notes L1）→ snapB（sessions L2）：旧 label L1 被关、新 label L2 不关，registry 只剩 L2", () => {
    const closer = vi.fn(async () => {});
    setNativeWindowCloserForTest(closer);

    const snapA = snapshotWithOneTauri("float-notes--aaa", "notes", "Notes");
    const snapB = snapshotWithOneTauri("float-sessions--bbb", "sessions", "Sessions");
    createdLabels.push("float-notes--aaa", "float-sessions--bbb");

    // 先恢复 snapA（首次：prev 空 → 不关）
    restoreLayout(snapA);
    expect(closer).not.toHaveBeenCalled();
    expect(getTauriWindows().map((w) => w.label)).toEqual(["float-notes--aaa"]);

    // 再恢复 snapB：旧 label L1 不在 next 里 → 关它；L2 是新窗口不关
    restoreLayout(snapB);

    expect(closer).toHaveBeenCalledTimes(1);
    expect(closer).toHaveBeenCalledWith("float-notes--aaa");
    expect(closer).not.toHaveBeenCalledWith("float-sessions--bbb");

    // registry 只剩新的 L2
    expect(getTauriWindows().map((w) => w.label)).toEqual(["float-sessions--bbb"]);
  });

  it("对同一 snap 连续两次 restoreLayout → closer 不被调用（同 label 已在新列表，启动双调不能关自己的窗）", () => {
    const closer = vi.fn(async () => {});
    setNativeWindowCloserForTest(closer);

    const snap = snapshotWithOneTauri("float-notes--same", "notes", "Notes");
    createdLabels.push("float-notes--same");

    restoreLayout(snap);
    restoreLayout(snap);

    expect(closer).not.toHaveBeenCalled();
    expect(getTauriWindows().map((w) => w.label)).toEqual(["float-notes--same"]);
  });

  it("首次 restore（无旧窗口）→ closer 不被调用", () => {
    const closer = vi.fn(async () => {});
    setNativeWindowCloserForTest(closer);

    // 先清掉可能残留的 tauriWindows（resetLayout 不清 tauriWindows → 这里显式 ensure 空）
    while (getTauriWindows().length) removeTauriWindow(getTauriWindows()[0].label);

    const snap = snapshotWithOneTauri("float-notes--first", "notes", "Notes");
    createdLabels.push("float-notes--first");

    restoreLayout(snap);

    expect(closer).not.toHaveBeenCalled();
    expect(getTauriWindows().map((w) => w.label)).toEqual(["float-notes--first"]);
  });

  it("旧窗口含 2 个、新窗口只留 1 个（同 label + 另 1 个新的）→ 只关那个不在 next 里的旧 label", () => {
    const closer = vi.fn(async () => {});
    setNativeWindowCloserForTest(closer);

    const snapTwo = {
      ...(serializeLayout() as any),
      tauriWindows: [
        {
          type: "tauri", id: "tw-keep", label: "float-notes--keep", x: 0, y: 0, width: 600, height: 400,
          group: { type: "group", id: "g-keep", tabs: [{ id: "t-keep", panelId: "notes", title: "Notes", icon: "default" }], activeTabId: "t-keep" },
        },
        {
          type: "tauri", id: "tw-drop", label: "float-sessions--drop", x: 60, y: 60, width: 600, height: 400,
          group: { type: "group", id: "g-drop", tabs: [{ id: "t-drop", panelId: "sessions", title: "Sessions", icon: "default" }], activeTabId: "t-drop" },
        },
      ],
    };
    const snapOne = snapshotWithOneTauri("float-notes--keep", "notes", "Notes");
    createdLabels.push("float-notes--keep", "float-sessions--drop");

    restoreLayout(snapTwo);
    closer.mockClear();

    restoreLayout(snapOne);

    expect(closer).toHaveBeenCalledTimes(1);
    expect(closer).toHaveBeenCalledWith("float-sessions--drop");
    expect(closer).not.toHaveBeenCalledWith("float-notes--keep");
    expect(getTauriWindows().map((w) => w.label)).toEqual(["float-notes--keep"]);
  });
});

// ── 复合子标签的激活要切父标签；toggle 不能删掉整个父标签/窗口（票 26）──
//
// 背景（已实测复现）：
//   1. activateLocation / revealTreeLocation 的 tree 分支命中 childTabId 时只
//      setActiveChild，不把父标签设为该组 activeTabId → 父标签不是当前活动 tab 时
//      用户看不到命中（group.activeTabId 仍是别的标签）。
//   2. togglePanelInTree 的「开着就关」直接 removeTab(loc.groupId, loc.tabId)——
//      命中复合子标签时 loc.tabId 是父复合 tab → 整个复合 tab（含其它子项）被删；
//      浮窗/原生窗口命中复合子标签时同理把整个窗口关掉。
describe("复合子标签激活 / toggle（票 26）", () => {
  const createdLabels: string[] = [];

  /** 保证测试面板已注册（同一注册表跨用例共享；重复 register 只打 warn 不覆盖）。 */
  function ensurePanel(id: string, title = id) {
    if (!getPanel(id)) {
      registerPanel({
        id, title, icon: "default" as const, defaultView: "main",
        views: [{ id: "main", title, render: (() => null) as any }],
      });
    }
  }

  /** 一个组：t-other（活动）+ 复合 cmp[plan, files]（cmp.activeChildId=c1）。 */
  function treeOtherPlusCompound(): TabGroup {
    ensurePanel("t-other"); ensurePanel("plan"); ensurePanel("files");
    return {
      type: "group",
      id: "g-cmp",
      tabs: [
        { id: "t-other", panelId: "t-other", title: "other", icon: "default" },
        {
          id: "cmp", panelId: "", title: "Group", icon: "compoundGroup",
          children: [
            { id: "c1", panelId: "plan", title: "Plan", icon: "plan" },
            { id: "c2", panelId: "files", title: "Files", icon: "files" },
          ],
          activeChildId: "c1",
        } as TabInstance,
      ],
      activeTabId: "t-other",
    };
  }

  afterEach(() => {
    while (createdLabels.length) removeTauriWindow(createdLabels.pop()!);
  });

  it("activatePanel：命中复合子标签 → 父标签 cmp 成为活动 tab，且 activeChildId 切到 c2", () => {
    setTree(treeOtherPlusCompound());
    expect(activatePanel("files")).toBe(true);
    const g = findGroup(getTree(), "g-cmp")!;
    expect(g.activeTabId).toBe("cmp");
    const cmp = g.tabs.find((t) => t.id === "cmp")!;
    expect(cmp.activeChildId).toBe("c2");
    // 别的标签没被动
    expect(g.tabs.map((t) => t.id)).toEqual(["t-other", "cmp"]);
  });

  it("openPanelInTree：命中复合子标签 → 同 activatePanel（切父标签 + activeChildId）", () => {
    setTree(treeOtherPlusCompound());
    expect(openPanelInTree("files")).toBe(true);
    const g = findGroup(getTree(), "g-cmp")!;
    expect(g.activeTabId).toBe("cmp");
    expect(g.tabs.find((t) => t.id === "cmp")!.activeChildId).toBe("c2");
    expect(g.tabs.some((t) => t.panelId === "files")).toBe(false); // 没另开一份
  });

  it("togglePanelInTree：可见复合子标签 → 只摘 files，plan 仍在 cmp 里（不删整个 tab）", () => {
    setTree(treeOtherPlusCompound());
    expect(togglePanelInTree("files")).toBe(true);
    const g = findGroup(getTree(), "g-cmp")!;
    const cmp = g.tabs.find((t) => t.id === "cmp")!;
    expect(cmp, "复合 tab 不该被整个删掉").toBeTruthy();
    // 2 子项关 1 个 → 自动解散到剩余子面板
    expect(cmp.children).toBeUndefined();
    expect(cmp.panelId).toBe("plan");
    expect(cmp.title).toBe("Plan");
    // 另一个标签 t-other 仍在
    expect(g.tabs.map((t) => t.id)).toEqual(["t-other", "cmp"]);
    expect(isPanelOpenInTree("plan")).toBe(true);
    expect(isPanelOpenInTree("files")).toBe(false);
  });

  it("复合 3 子项关 1 个 → 剩 2 子项仍复合；2 子项关 1 个 → 自动解散到剩余子面板", () => {
    ensurePanel("plan"); ensurePanel("files"); ensurePanel("notes");
    setTree({
      type: "group", id: "g-cmp", activeTabId: "cmp",
      tabs: [{
        id: "cmp", panelId: "", title: "Group", icon: "compoundGroup",
        children: [
          { id: "c1", panelId: "plan", title: "Plan", icon: "plan" },
          { id: "c2", panelId: "files", title: "Files", icon: "files" },
          { id: "c3", panelId: "notes", title: "Notes", icon: "notes" },
        ],
        activeChildId: "c1",
      } as TabInstance],
    });
    // 3 → 2：仍是复合
    expect(togglePanelInTree("files")).toBe(true);
    let cmp = findGroup(getTree(), "g-cmp")!.tabs.find((t) => t.id === "cmp")!;
    expect(cmp.children?.map((c) => c.panelId)).toEqual(["plan", "notes"]);
    expect(cmp.activeChildId).toBe("c1");
    expect(cmp.icon).toBe("compoundGroup");
    // 2 → 1：自动解散到剩余子面板
    expect(togglePanelInTree("notes")).toBe(true);
    cmp = findGroup(getTree(), "g-cmp")!.tabs.find((t) => t.id === "cmp")!;
    expect(cmp.children).toBeUndefined();
    expect(cmp.activeChildId).toBeUndefined();
    expect(cmp.panelId).toBe("plan");
    expect(cmp.title).toBe("Plan");
  });

  it("浮窗里复合子标签 toggle → 只摘子项、浮窗仍在", () => {
    ensurePanel("plan"); ensurePanel("files"); ensurePanel("notes");
    // 默认布局树里 sidebar-left 自带 files 标签，findPanelLocation 会先命中树 → 清空树，
    // 让「唯一挂载」落在浮窗（floating 分支）。
    setTree({ type: "group", id: "g-empty", tabs: [], activeTabId: null });
    const id = addFloatingPanel({
      type: "group", id: "g-float", activeTabId: "cmp",
      tabs: [{
        id: "cmp", panelId: "", title: "Group", icon: "compoundGroup",
        children: [
          { id: "c1", panelId: "plan", title: "Plan", icon: "plan" },
          { id: "c2", panelId: "files", title: "Files", icon: "files" },
          { id: "c3", panelId: "notes", title: "Notes", icon: "notes" },
        ],
        activeChildId: "c1",
      } as TabInstance],
    }, 10, 10, 400, 300);

    expect(togglePanelInTree("files")).toBe(true);
    const fp = getFloatingPanels().find((f) => f.id === id);
    expect(fp, "浮窗不该被整个关掉").toBeTruthy();
    const cmp = fp!.group.tabs[0];
    expect(cmp.children?.map((c) => c.panelId)).toEqual(["plan", "notes"]);
    expect(isPanelOpenInTree("files")).toBe(false);
    expect(isPanelOpenInTree("notes")).toBe(true);

    // 2 子项再关 1 个 → 解散到剩余子面板，浮窗仍在
    expect(togglePanelInTree("notes")).toBe(true);
    const fp2 = getFloatingPanels().find((f) => f.id === id);
    expect(fp2).toBeTruthy();
    expect(fp2!.group.tabs[0].children).toBeUndefined();
    expect(fp2!.group.tabs[0].panelId).toBe("plan");
  });

  it("原生窗口里复合子标签 toggle → 只摘子项、原生窗口仍在", () => {
    ensurePanel("plan"); ensurePanel("files"); ensurePanel("notes");
    // 同上：默认树里的 files 会抢先命中 tree 分支，清空树让唯一挂载落在原生窗口。
    setTree({ type: "group", id: "g-empty", tabs: [], activeTabId: null });
    const label = `float-ticket26-${crypto.randomUUID().slice(0, 8)}`;
    createdLabels.push(label);
    createTauriWindowFromTab({
      _customLabel: label,
      id: "cmp", panelId: "", title: "Group", icon: "compoundGroup",
      children: [
        { id: "c1", panelId: "plan", title: "Plan", icon: "plan" },
        { id: "c2", panelId: "files", title: "Files", icon: "files" },
        { id: "c3", panelId: "notes", title: "Notes", icon: "notes" },
      ],
      activeChildId: "c1",
    } as TabInstance);

    expect(togglePanelInTree("files")).toBe(true);
    const tw = getTauriWindows().find((w) => w.label === label);
    expect(tw, "原生窗口不该被整个关掉").toBeTruthy();
    expect(tw!.group.tabs[0].children?.map((c) => c.panelId)).toEqual(["plan", "notes"]);
    expect(isPanelOpenInTree("files")).toBe(false);
    expect(isPanelOpenInTree("plan")).toBe(true);

    // 2 子项再关 1 个 → 解散到剩余子面板，原生窗口仍在
    expect(togglePanelInTree("notes")).toBe(true);
    const tw2 = getTauriWindows().find((w) => w.label === label);
    expect(tw2).toBeTruthy();
    expect(tw2!.group.tabs[0].children).toBeUndefined();
    expect(tw2!.group.tabs[0].panelId).toBe("plan");
  });

  it("浮窗里复合子标签激活（回归保护）：activeTabId / activeChildId 都正确", () => {
    ensurePanel("plan"); ensurePanel("files");
    // 清空树 → findPanelLocation 的「唯一挂载」落在浮窗。
    setTree({ type: "group", id: "g-empty", tabs: [], activeTabId: null });
    addFloatingPanel({
      type: "group", id: "g-float2", activeTabId: "t-other",
      tabs: [
        { id: "t-other", panelId: "t-other", title: "other", icon: "default" },
        {
          id: "cmp", panelId: "", title: "Group", icon: "compoundGroup",
          children: [
            { id: "c1", panelId: "plan", title: "Plan", icon: "plan" },
            { id: "c2", panelId: "files", title: "Files", icon: "files" },
          ],
          activeChildId: "c1",
        } as TabInstance,
      ],
    }, 10, 10, 400, 300);
    expect(activatePanel("files")).toBe(true);
    const fp = getFloatingPanels().find((f) => f.group.id === "g-float2");
    expect(fp).toBeTruthy();
    expect(fp!.group.activeTabId).toBe("cmp");
    expect(fp!.group.tabs.find((t) => t.id === "cmp")!.activeChildId).toBe("c2");
  });
});
