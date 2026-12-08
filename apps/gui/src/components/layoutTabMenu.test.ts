// ── 标签右键菜单 — 内部布局相关项（Ticket 4）──
// 通过公开的 buildTabMenu 观察：哪些项出现、disabled 状态、action 的效果。
// 预览环境没有 DOM，跳过 ContextMenu 的渲染细节，只测菜单数据。

import { beforeEach, describe, it, expect } from "vitest";
import { buildTabMenu, buildChipMoreMenu } from "./LayoutRenderer";
import {
  resetLayout, setTree, findGroup, getTree,
  createTabLayout, closeGroup, isTabInsideLayout,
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
    expect(children.length).toBeGreaterThanOrEqual(2);
    const chosen = children[children.length - 1];
    chosen.action!();
    const layout = findGroup(getTree(), GID)!.tabs[0].layout as SplitNode;
    const right = (layout.children[1] as TabGroup).tabs[0];
    expect(right.title).toBe(chosen.label);
    expect(right.title).not.toBe(children[0].label);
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
});

// ── 更换图标：带内部布局的标签也必须有入口 ──
//
// 2026-12-08 用户实测报「内部包含布局的这个标签我现在怎么更换图标呢」——
// 图标选择只加在了「复合标签」菜单和胶囊的「更多」里，漏了普通标签这条主路径
// （带内部布局的标签走的正是 buildTabMenu）。

describe("buildTabMenu — 更换图标", () => {
  it("普通标签：菜单里有「更换图标」，且带子菜单", () => {
    makeTree([tab("t1", "sessions"), tab("t2", "files")]);
    const item = findItem(buildTabMenu(GID, tabById("t1")), "更换图标");
    expect(item).toBeDefined();
    expect(item!.children?.length).toBeGreaterThan(20);
  });

  it("带内部布局的标签：同样有「更换图标」，且包含内层面板快捷项", () => {
    makeTree([tab("t1", "sessions"), tab("t2", "files")]);
    createTabLayout(GID, "t1", "files");
    const withLayout = tabById("t1");
    expect(withLayout.layout).toBeDefined();

    const item = findItem(buildTabMenu(GID, withLayout), "更换图标");
    expect(item).toBeDefined();
    const labels = (item!.children ?? []).filter((c) => !c.separator).map((c) => c.label ?? "");
    // 第一项是「跟随自动」
    expect(labels[0]).toContain("跟随自动");
    // 内层面板的标题也在（快捷项）
    expect(labels.some((l) => l.includes("文件") || l.includes("会话"))).toBe(true);
  });

  it("选择某项后写进 iconOverride，且镜像不再覆盖它", () => {
    makeTree([tab("t1", "sessions"), tab("t2", "files")]);
    const item = findItem(buildTabMenu(GID, tabById("t1")), "更换图标")!;
    const dbItem = (item.children ?? []).find((c) => !c.separator && (c.label ?? "").includes("database"))!;
    expect(dbItem).toBeDefined();
    dbItem.action?.();
    expect(tabById("t1").iconOverride).toBe("database");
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

  it("保留新窗口打开 / 关闭标签，并在无标签时禁用", () => {
    const withTab = buildChipMoreMenu({ groupId: GID, dragTab: tab("t1", "sessions"), isPinned: false });
    expect(withTab).toHaveLength(2);
    expect(withTab.every((i) => i.disabled === false)).toBe(true);

    const empty = buildChipMoreMenu({ groupId: GID, dragTab: undefined, isPinned: false });
    expect(empty.every((i) => i.disabled === true)).toBe(true);
  });
});
