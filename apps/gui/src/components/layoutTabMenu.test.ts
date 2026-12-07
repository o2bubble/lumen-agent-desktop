// ── 标签右键菜单 — 内部布局相关项（Ticket 4）──
// 通过公开的 buildTabMenu 观察：哪些项出现、disabled 状态、action 的效果。
// 预览环境没有 DOM，跳过 ContextMenu 的渲染细节，只测菜单数据。

import { beforeEach, describe, it, expect } from "vitest";
import { buildTabMenu } from "./LayoutRenderer";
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
