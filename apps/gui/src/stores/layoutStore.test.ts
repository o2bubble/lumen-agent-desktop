// ── layoutStore — icon IconKey 持久化 round-trip ──
// icon 现在是可序列化 IconKey，序列化→反序列化必须直通一致。
// 旧版持久化数据没有 icon 字段 → 回退到 registry 图标。

import { beforeEach, describe, it, expect } from "vitest";
import { resetLayout, serializeLayout, deserializeLayout, addFloatingPanel, addTab, mergeIntoTab, removeChildFromCompound, dissolveCompoundGroup, getTree, findGroup, setTree, toggleLeftColumn, minimizeFloating, restoreFloating, getMinimizedFloatingPanels, getFloatingPanels, bringFloatingToFront } from "./layoutStore";
import { registerPanel } from "./panelRegistry";
import { openPanelInTree, togglePanelInTree, isPanelOpenInTree, removeFloatingPanel } from "./layoutStore";
import type { TabGroup, TabInstance } from "../types/layout";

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
