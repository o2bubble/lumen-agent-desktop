// ── 标签右键菜单 — 内部布局相关项（Ticket 4）──
// 通过公开的 buildTabMenu 观察：哪些项出现、disabled 状态、action 的效果。
// 预览环境没有 DOM，跳过 ContextMenu 的渲染细节，只测菜单数据。

import { beforeEach, describe, it, expect } from "vitest";
import { buildTabMenu, buildChipMoreMenu } from "./LayoutRenderer";
import {
  resetLayout, setTree, findGroup, getTree,
  createTabLayout, createEmptyTabLayout, closeGroup, isTabInsideLayout, setGroupHoverExpand,
} from "../stores/layoutStore";
import { registerPanel, getPanel } from "../stores/panelRegistry";
import type { TabGroup, TabInstance, SplitNode } from "../types/layout";

const GID = "sidebar-left";

function ensurePanels() {
  const defs: [string, string][] = [["sessions", "会话"], ["files", "文件"], ["plan", "计划"]];
  for (const [id, title] of defs) {
    if (!getPanel(id)) registerPanel({ id, title, icon: "default", defaultView: "main", views: [{ id: "main", title, render: () => null }] });
  }
}

function tab(id: string, panelId: string, extra: Partial<TabInstance> = {}): TabInstance {
  return { id, panelId, title: getPanel(panelId)?.title ?? panelId, icon: "default", ...extra };
}

function makeTree(tabs: TabInstance[]): void {
  const group: TabGroup = { type: "group", id: GID, tabs, activeTabId: tabs[0]?.id ?? null };
  setTree(group);
}

function tabById(id: string) { return findGroup(getTree(), GID)!.tabs.find((t) => t.id === id)!; }

/** 递归找 label 含关键字的项 */
function findItem(items: ReturnType<typeof buildTabMenu>, label: string): (typeof items)[number] | undefined {
  return items.find((i) => i.label?.includes(label));
}

beforeEach(() => {
  resetLayout();
  ensurePanels();
});

describe("buildTabMenu — 在标签内新建布局", () => {
  it("普通外层标签：出现子菜单，列出候选面板，选择后创建布局", () => {
    makeTree([tab("t-sessions", "sessions"), tab("t-files", "files")]);
    const menu = buildTabMenu(GID, tabById("t-sessions"));
    const item = findItem(menu, "新建布局");
    expect(item).toBeDefined();
    expect(item!.disabled).toBeFalsy();
    const labels = (item!.children ?? []).map((c) => c.label);
    expect(labels).toContain(getPanel("files")!.title);
    expect(labels).not.toContain(getPanel("sessions")!.title);

    const filesChild = item!.children!.find((c) => c.label === getPanel("files")!.title)!;
    filesChild.action!();
    const layout = findGroup(getTree(), GID)!.tabs.find((t) => t.id === "t-sessions")!.layout;
    expect(layout).toBeDefined();
    expect((layout as SplitNode).sizes).toEqual([50, 50]);
    expect((layout as SplitNode).direction).toBe("horizontal");
  });

  it("子菜单选中「非第一个」候选时，加入的是该候选而不是第一个", () => {
    makeTree([tab("t-sessions", "sessions")]);
    const menu = buildTabMenu(GID, tabById("t-sessions"));
    const children = findItem(menu, "新建布局")!.children!;
    // 子菜单现在分两段：面板候选 + 空白布局四向。候选取**分隔线之前**那段。
    const sepIdx = children.findIndex((c) => c.separator);
    const candidates = sepIdx >= 0 ? children.slice(0, sepIdx) : children;
    expect(candidates.length).toBeGreaterThanOrEqual(2);
    const chosen = candidates[candidates.length - 1];
    chosen.action!();
    const layout = findGroup(getTree(), GID)!.tabs[0].layout as SplitNode;
    const right = (layout.children[1] as TabGroup).tabs[0];
    expect(right.title).toBe(chosen.label);
    expect(right.title).not.toBe(candidates[0].label);
  });

  it("复合标签（children）：不出现 / 禁用「新建布局」", () => {
    makeTree([tab("t-compound", "sessions", { children: [tab("c1", "sessions"), tab("c2", "files")], activeChildId: "c1" })]);
    const menu = buildTabMenu(GID, tabById("t-compound"));
    const item = findItem(menu, "新建布局");
    if (item) expect(item.disabled).toBe(true);
  });

  it("内部布局里的标签：不出现「新建布局」", () => {
    makeTree([tab("t-sessions", "sessions")]);
    createTabLayout(GID, "t-sessions", "files");
    const layout = findGroup(getTree(), GID)!.tabs[0].layout as SplitNode;
    const inner = layout.children[1] as TabGroup;
    const innerTab = inner.tabs[0];
    const menu = buildTabMenu(inner.id, innerTab);
    expect(findItem(menu, "新建布局")).toBeUndefined();
  });

  it("带布局的标签：出现「合并为单面板」，执行后 layout 清掉", () => {
    makeTree([tab("t-sessions", "sessions")]);
    createTabLayout(GID, "t-sessions", "files");
    const menu = buildTabMenu(GID, tabById("t-sessions"));
    const item = findItem(menu, "合并为单面板");
    expect(item).toBeDefined();
    expect(item!.disabled).toBeFalsy();
    item!.action!();
    expect(findGroup(getTree(), GID)!.tabs[0].layout).toBeUndefined();
  });

  it("无布局的普通标签：不出现「合并为单面板」", () => {
    makeTree([tab("t-sessions", "sessions")]);
    const menu = buildTabMenu(GID, tabById("t-sessions"));
    expect(findItem(menu, "合并为单面板")).toBeUndefined();
  });

  it("内部布局唯一的标签：「关闭标签」禁用", () => {
    makeTree([tab("t-sessions", "sessions")]);
    createTabLayout(GID, "t-sessions", "files");
    const layout = findGroup(getTree(), GID)!.tabs[0].layout as SplitNode;
    // 关掉右组（合法，还剩左组的一个标签）→ split 收起为单组
    const right = layout.children[1] as TabGroup;
    closeGroup(right.id);
    // 内部布局根已收起为单组；内层同一 id 的那份不是「外层标签」
    const sole = findGroup(getTree(), GID)!.tabs[0].layout as TabGroup;
    expect(sole.id).not.toBe(GID);
    const menu = buildTabMenu(sole.id, sole.tabs[0]);
    expect(findItem(menu, "关闭标签")!.disabled).toBe(true);
  });

  it("内部布局里不止一个标签时，「关闭标签」可用", () => {
    makeTree([tab("t-sessions", "sessions")]);
    createTabLayout(GID, "t-sessions", "files");
    const layout = findGroup(getTree(), GID)!.tabs[0].layout as SplitNode;
    const left = layout.children[0] as TabGroup;
    const menu = buildTabMenu(left.id, left.tabs[0]);
    expect(findItem(menu, "关闭标签")!.disabled).toBeFalsy();
  });

  it("外层标签带单标签内部布局：「关闭标签」**不**禁用（票 04）", () => {
    // 旧判据拿 getInnerLayoutTabCount 直接拦 → 外层标签也被禁用（关不掉）。
    // 保护只适用于内部布局里的标签。
    // 注意：GID="sidebar-left" 是 PINNED_GROUPS 成员，单标签时会被 pinned 规则拦；
    // 这里用**非 pinned 组**隔离 lastInnerTab 判据。
    const ngid = "g-outer-not-pinned";
    setTree({ type: "group", id: ngid, tabs: [tab("t-sessions", "sessions")], activeTabId: "t-sessions" });
    createTabLayout(ngid, "t-sessions", "files");
    const layout = findGroup(getTree(), ngid)!.tabs[0].layout as SplitNode;
    const right = layout.children[1] as TabGroup;
    closeGroup(right.id); // 内部布局只剩 1 个内层标签
    const outerTab = findGroup(getTree(), ngid)!.tabs[0];
    const menu = buildTabMenu(ngid, outerTab);
    expect(findItem(menu, "关闭标签")!.disabled).toBeFalsy();
  });
});

// ── 「浮到本标签内」：最后一个内部标签不能浮出（票 14）──
//
// 现场（2026-12-18）：内部布局只剩 1 个标签时，「浮到本标签内」先
// `floatTabInsideHost` 建好浮窗、再 `removeTab` —— removeTab 被「最后内部标签
// 保护」拦下，但浮窗已经建好 → 同一面板同时在内部布局和浮窗里出现。
// 修法：先判再建 —— 菜单项 disabled；action 里再兜底（disabled 不拦直接调用）。

describe("buildTabMenu — 最后一个内部标签不能「浮到本标签内」（票 14）", () => {
  /** 外层 GID 里一个带内部布局的标签（内部布局 split 左右两组各一个标签）。 */
  function twoInnerTabs() {
    makeTree([tab("t-host", "sessions")]);
    createTabLayout(GID, "t-host", "files");
    const layout = findGroup(getTree(), GID)!.tabs[0].layout as SplitNode;
    return {
      left: layout.children[0] as TabGroup,
      right: layout.children[1] as TabGroup,
    };
  }

  function soleInnerTab() {
    const { left, right } = twoInnerTabs();
    closeGroup(right.id); // 内部布局只剩左组 1 个内层标签
    const sole = findGroup(getTree(), GID)!.tabs[0].layout as TabGroup;
    // split 收起后根直接是组，id 与 GID 不同
    expect(sole.id).not.toBe(GID);
    return { gid: sole.id, tab: sole.tabs[0] };
  }

  it("内部布局只剩 1 个标签时「浮到本标签内」disabled", () => {
    const { gid, tab: innerTab } = soleInnerTab();
    const menu = buildTabMenu(gid, innerTab);
    const item = findItem(menu, "浮到本标签内");
    expect(item).toBeDefined();
    expect(item!.disabled).toBe(true);
  });

  it("内部布局有 2 个标签时「浮到本标签内」可用", () => {
    const { left } = twoInnerTabs();
    const item = findItem(buildTabMenu(left.id, left.tabs[0]), "浮到本标签内");
    expect(item).toBeDefined();
    expect(item!.disabled).toBeFalsy();
  });

  it("兜底：直接调 action（绕过 disabled）也不建浮窗、源标签仍在原组", () => {
    const { gid, tab: innerTab } = soleInnerTab();
    const innerTabId = innerTab.id;
    const item = findItem(buildTabMenu(gid, innerTab), "浮到本标签内")!;
    item.action!(); // disabled 只是 UI 层；React 不拦直接调用
    expect(findGroup(getTree(), gid)!.tabs.map((t) => t.id)).toContain(innerTabId);
    expect(findGroup(getTree(), GID)!.tabs[0].floats ?? []).toHaveLength(0);
  });

  it("有 2 个标签时调 action：源组少一个、浮窗多一个", () => {
    const { left } = twoInnerTabs();
    const innerTab = left.tabs[0];
    const item = findItem(buildTabMenu(left.id, innerTab), "浮到本标签内")!;
    item.action!();
    const layout = findGroup(getTree(), GID)!.tabs[0].layout as SplitNode;
    const allInnerTabs = (layout.children as TabGroup[]).flatMap((g) => g.tabs.map((t) => t.id));
    expect(allInnerTabs).not.toContain(innerTab.id);
    expect(findGroup(getTree(), GID)!.tabs[0].floats ?? []).toHaveLength(1);
  });

  it("外层标签自己带单标签内部布局时：外层标签不出「浮到本标签内」（保护只适用内部标签）", () => {
    // 复用上面票 04 的场景：外层标签不是内层标签，菜单不给「浮到本标签内」
    const ngid = "g-outer-not-pinned-14";
    setTree({ type: "group", id: ngid, tabs: [tab("t-sessions", "sessions")], activeTabId: "t-sessions" });
    createTabLayout(ngid, "t-sessions", "files");
    const layout = findGroup(getTree(), ngid)!.tabs[0].layout as SplitNode;
    closeGroup((layout.children[1] as TabGroup).id);
    const menu = buildTabMenu(ngid, findGroup(getTree(), ngid)!.tabs[0]);
    expect(findItem(menu, "浮到本标签内")).toBeUndefined();
  });
});

// ── 更换图标：带内部布局的标签也必须有入口 ──
//
// 2026-12-08 用户实测报「内部包含布局的这个标签我现在怎么更换图标呢」——
// 图标选择只加在了「复合标签」菜单和胶囊的「更多」里，漏了普通标签这条主路径
// （带内部布局的标签走的正是 buildTabMenu）。

describe("buildTabMenu — 更换图标 / 主面板", () => {
  it("单面板标签**没有**「更换图标」（图标来自面板定义，改了没意义）", () => {
    makeTree([tab("t1", "sessions"), tab("t2", "files")]);
    expect(findItem(buildTabMenu(GID, tabById("t1")), "更换图标")).toBeUndefined();
  });

  it("带内部布局的标签有「更换图标」（点开网格选择器，不再是子菜单列表）", () => {
    makeTree([tab("t1", "sessions"), tab("t2", "files")]);
    createTabLayout(GID, "t1", "files");
    const item = findItem(buildTabMenu(GID, tabById("t1")), "更换图标");
    expect(item).toBeDefined();
    expect(typeof item!.action).toBe("function");
    expect(item!.children).toBeUndefined();
  });

  it("带内部布局的标签有「标签主面板」，默认勾选自身、并列出跟随活动与内层项", () => {
    makeTree([tab("t1", "sessions"), tab("t2", "files")]);
    createTabLayout(GID, "t1", "files");
    const item = findItem(buildTabMenu(GID, tabById("t1")), "标签主面板");
    expect(item).toBeDefined();
    const labels = (item!.children ?? []).map((c) => c.label ?? "");
    expect(labels[0]).toContain("✓");                 // 默认 = 自身
    expect(labels.some((l) => l.includes("跟随当前内层面板"))).toBe(true);
  });

  it("主面板选「跟随活动内层」后，标题/图标立即跟随内层", () => {
    makeTree([tab("t1", "sessions"), tab("t2", "files")]);
    createTabLayout(GID, "t1", "files");
    const item = findItem(buildTabMenu(GID, tabById("t1")), "标签主面板")!;
    const activeItem = (item.children ?? []).find((c) => (c.label ?? "").includes("跟随当前内层面板"))!;
    activeItem.action?.();
    expect(tabById("t1").titleSource).toBe("active");
  });

  it("选择内层标签作为主面板后，标题变成它的面板标题", () => {
    makeTree([tab("t1", "sessions"), tab("t2", "files")]);
    createTabLayout(GID, "t1", "files");
    const item = findItem(buildTabMenu(GID, tabById("t1")), "标签主面板")!;
    // 内层项里找「文件」
    const innerItem = (item.children ?? []).find((c) => !c.label?.includes("跟随") && !c.label?.includes("✓") && (c.label ?? "").includes("文件"))!;
    expect(innerItem).toBeDefined();
    innerItem.action?.();
    const t = tabById("t1");
    expect(t.titleSource).toBeTruthy();
    expect(t.title).toContain("文件");
  });
});

// ── 胶囊「更多」菜单：不该有「更换图标」 ──
//
// 用户实测问「布局还需要图标么？」—— 胶囊是组级操作，图标是标签级概念。
// 放进来时：多标签组改的是「当前活动标签」（不知道改谁）、空组时没有对象。

describe("buildChipMoreMenu — 只放组级/容器级动作", () => {
  it("不含「更换图标」", () => {
    const items = buildChipMoreMenu({ groupId: GID, dragTab: tab("t1", "sessions"), isPinned: false });
    expect(items.some((i) => (i.label ?? "").includes("更换图标"))).toBe(false);
  });

  it("标签级动作（新窗口 / 关闭标签）在分隔线之后，无标签时禁用", () => {
    const withTab = buildChipMoreMenu({ groupId: GID, dragTab: tab("t1", "sessions"), isPinned: false });
    const sep = withTab.findIndex((i) => i.separator);
    expect(sep).toBeGreaterThan(-1);
    const tabActions = withTab.slice(sep + 1);
    expect(tabActions).toHaveLength(2);
    expect(tabActions.every((i) => i.disabled === false)).toBe(true);

    const empty = buildChipMoreMenu({ groupId: GID, dragTab: undefined, isPinned: false });
    expect(empty.slice(sep + 1).every((i) => i.disabled === true)).toBe(true);
  });
});

// ── 组级设置住胶囊，不住标签菜单 ──
//
// 用户实测：「这三个选项应该都在布局胶囊工具栏里添加吧，因为一个布局块内部
// 只有一个 bar（除非是内部的子布局），那么在这里设置很合理」。

describe("组级设置放胶囊、不放标签菜单", () => {
  const labelsOf = (items: ReturnType<typeof buildChipMoreMenu>) => items.filter((i) => !i.separator).map((i) => i.label ?? "");

  /** 让 GID 处在一个**有父 split** 的树里 —— 折叠项才会出现。 */
  function makeTreeWithParent(): void {
    makeTree([tab("t1", "sessions"), tab("t2", "files")]);
    const g = findGroup(getTree(), GID)!;
    setTree({ type: "split", id: "root-x", direction: "horizontal", sizes: [50, 50],
      children: [g, { type: "group", id: "sib-x", tabs: [tab("s-x", "files")], activeTabId: "s-x" }] });
  }

  it("胶囊「更多」包含：折叠 / 标签栏横竖 / 单标签常显", () => {
    makeTreeWithParent();
    const labels = labelsOf(buildChipMoreMenu({ groupId: GID, dragTab: tabById("t1"), isPinned: false }));
    expect(labels.some((l) => l.includes("折叠这一组"))).toBe(true);
    expect(labels.some((l) => l.includes("标签栏：竖排"))).toBe(true);
    expect(labels.some((l) => l.includes("单标签时也显示"))).toBe(true);
  });

  it("胶囊里这三项排在最前（组级设置优先于标签动作）", () => {
    makeTreeWithParent();
    const items = buildChipMoreMenu({ groupId: GID, dragTab: tabById("t1"), isPinned: false });
    const firstSep = items.findIndex((i) => i.separator);
    const before = items.slice(0, firstSep).map((i) => i.label ?? "");
    expect(before.length).toBeGreaterThanOrEqual(2);
    expect(before[0]).toContain("折叠这一组");
  });

  it("标签右键菜单里**没有**这三项", () => {
    makeTree([tab("t1", "sessions"), tab("t2", "files")]);
    const labels = buildTabMenu(GID, tabById("t1")).map((i) => i.label ?? "");
    expect(labels.some((l) => l.includes("折叠这一组"))).toBe(false);
    expect(labels.some((l) => l.includes("标签栏：竖排"))).toBe(false);
    expect(labels.some((l) => l.includes("单标签时也显示"))).toBe(false);
  });

  it("根组（无父 split）不提供折叠（胶囊里也不给）", () => {
    // makeTree 把组设成树根 —— 没有父 split
    makeTree([tab("t1", "sessions"), tab("t2", "files")]);
    const labels = labelsOf(buildChipMoreMenu({ groupId: GID, dragTab: tabById("t1"), isPinned: false }));
    expect(labels.some((l) => l.includes("折叠这一组"))).toBe(false);
  });

  it("点击胶囊里的折叠项真的会收起该组", () => {
    const group: TabGroup = { type: "group", id: "cg2", tabs: [tab("g-a", "a"), tab("g-b", "b")], activeTabId: "a" };
    setTree({ type: "split", id: "root", direction: "horizontal", sizes: [50, 50],
      children: [group, { type: "group", id: "sib", tabs: [tab("g-c", "c")], activeTabId: "c" }] });
    const items = buildChipMoreMenu({ groupId: "cg2", dragTab: undefined, isPinned: false, singleTab: tab("g-c", "c") });
    const collapse = items.find((i) => (i.label ?? "").includes("折叠这一组"))!;
    collapse.action?.();
    expect(findGroup(getTree(), "cg2")!.visibility).toBe("collapsed");
  });
});

// ── 「在标签内新建布局」：也能建**空白**的四向分割 ──
//
// 用户要求：「应该除了现在的面板的选项 还应该包含空白的布局哦」
// 「可以朝四个方向建立空白布局 然后建立好后 就可以把其他的面板拖入进去了」

describe("createEmptyTabLayout — 四向空白布局", () => {
  const outer = (): void => {
    makeTree([tab("t1", "sessions"), tab("t2", "files")]);
  };
  const tabOf = () => findGroup(getTree(), GID)!.tabs.find((t) => t.id === "t1")!;

  it("向右：horizontal，原标签在前、空组在后", () => {
    outer();
    expect(createEmptyTabLayout(GID, "t1", "right")).toBe(true);
    const layout = tabOf().layout as any;
    expect(layout.direction).toBe("horizontal");
    expect(layout.children[0].tabs[0].id).toBe("t1");   // 原标签留在左
    expect(layout.children[1].tabs).toHaveLength(0);    // 右边是空组
  });

  it("向左：horizontal，空组在前", () => {
    outer();
    createEmptyTabLayout(GID, "t1", "left");
    const layout = tabOf().layout as any;
    expect(layout.direction).toBe("horizontal");
    expect(layout.children[0].tabs).toHaveLength(0);
    expect(layout.children[1].tabs[0].id).toBe("t1");
  });

  it("向下：vertical，原标签在上", () => {
    outer();
    createEmptyTabLayout(GID, "t1", "bottom");
    const layout = tabOf().layout as any;
    expect(layout.direction).toBe("vertical");
    expect(layout.children[0].tabs[0].id).toBe("t1");
    expect(layout.children[1].tabs).toHaveLength(0);
  });

  it("向上：vertical，空组在上", () => {
    outer();
    createEmptyTabLayout(GID, "t1", "top");
    const layout = tabOf().layout as any;
    expect(layout.direction).toBe("vertical");
    expect(layout.children[0].tabs).toHaveLength(0);
    expect(layout.children[1].tabs[0].id).toBe("t1");
  });

  it("已有内部布局 → 拒绝（与 createTabLayout 一致，不重建）", () => {
    outer();
    createEmptyTabLayout(GID, "t1", "right");
    expect(createEmptyTabLayout(GID, "t1", "left")).toBe(false);
  });

  it("复合标签 → 拒绝（与内部布局互斥）", () => {
    makeTree([{ ...tab("t1", "sessions"), children: [tab("c1", "files")], activeChildId: "c1" }, tab("t2", "files")]);
    expect(createEmptyTabLayout(GID, "t1", "right")).toBe(false);
  });

  it("菜单里有四个方向的空白项（且与面板候选之间有分隔线）", () => {
    outer();
    const item = findItem(buildTabMenu(GID, tabOf()), "在标签内新建布局");
    expect(item).toBeDefined();
    const kids = item!.children ?? [];
    const labels = kids.filter((c) => !c.separator).map((c) => c.label ?? "");
    expect(labels.some((l) => l.includes("空白布局 →"))).toBe(true);
    expect(labels.some((l) => l.includes("空白布局 ↓"))).toBe(true);
    expect(labels.some((l) => l.includes("空白布局 ←"))).toBe(true);
    expect(labels.some((l) => l.includes("空白布局 ↑"))).toBe(true);
    expect(kids.some((c) => c.separator)).toBe(true);
  });

  it("点「空白布局 →」真的建出空组（可随后拖面板进来）", () => {
    outer();
    const item = findItem(buildTabMenu(GID, tabOf()), "在标签内新建布局")!;
    const right = (item.children ?? []).find((c) => (c.label ?? "").includes("空白布局 →"))!;
    right.action?.();
    const layout = findGroup(getTree(), GID)!.tabs.find((t) => t.id === "t1")!.layout as any;
    expect(layout).toBeTruthy();
    expect(layout.children.some((c: any) => c.tabs.length === 0)).toBe(true);
  });
});

// ── switch 类菜单项：带 ✓ 状态标识 + 悬停展开选项 ──
//
// 用户要求：「这些 switch 类型的选项 最好先去有对号或者其他的标识代表它是打开的」

describe("胶囊菜单的 switch 标识", () => {
  function withParentG(): void {
    makeTree([tab("t1", "sessions"), tab("t2", "files")]);
    const g = findGroup(getTree(), GID)!;
    setTree({ type: "split", id: "root-sw", direction: "horizontal", sizes: [50, 50],
      children: [g, { type: "group", id: "sib-sw", tabs: [tab("s-x", "files")], activeTabId: "s-x" }] });
  }
  const items = () => buildChipMoreMenu({ groupId: GID, dragTab: undefined, isPinned: false });
  const find = (kw: string) => items().find((i) => (i.label ?? "").includes(kw));

  it("所有 switch 项都带 ✓ / 空格前缀（文案固定）", () => {
    withParentG();
    const switches = items().filter((i) => !i.separator && !i.disabled)
      .filter((i) => /折叠这一组|标签栏：竖排|图标条：靠右|单标签时也显示|悬停时自动展开/.test(i.label ?? ""));
    expect(switches.length).toBeGreaterThanOrEqual(4);
    for (const s of switches) expect(/^✓ |^  /.test(s.label ?? "")).toBe(true);
  });

  it("展开的组：「折叠这一组」**未**勾；点一下收起后勾上（文案不变）", () => {
    withParentG();
    const before = find("折叠这一组")!;
    expect(before.label!.startsWith("  ")).toBe(true);

    before.action?.();
    const after = find("折叠这一组")!;
    expect(after.label!.startsWith("✓ ")).toBe(true);
  });

  it("横排组：「标签栏：竖排」未勾；切换后勾上（文案不变）", () => {
    withParentG();
    const before = find("标签栏：竖排")!;
    expect(before.label!.startsWith("  ")).toBe(true);

    before.action?.();
    expect(find("标签栏：竖排")!.label!.startsWith("✓ ")).toBe(true);
  });

  it("「悬停时自动展开」默认不勾，点一次勾上", () => {
    withParentG();
    expect(find("悬停时自动展开")!.label!.startsWith("  ")).toBe(true);
    find("悬停时自动展开")!.action?.();
    expect(find("悬停时自动展开")!.label!.startsWith("✓ ")).toBe(true);
    expect(findGroup(getTree(), GID)!.hoverExpand).toBe(true);
  });
});
