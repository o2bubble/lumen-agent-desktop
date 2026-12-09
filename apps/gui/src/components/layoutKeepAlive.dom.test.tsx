// @vitest-environment happy-dom
//
// 真 DOM 回归：折叠/展开**不能重建**面板子树。
//
// SSR 测试只能证明「内容还在 HTML 里」；这条必须用 ReactDOM 客户端渲染看
// 两件事：① 面板组件只挂载过一次（没被卸载重挂）② 跨折叠 toggle 存活的是
// 同一个 DOM 节点。背景：折叠态曾是独立的一棵 JSX，收一次就整棵内容子树卸载，
// 展开时重挂 —— 插件面板（iframe）重载、编辑器/终端状态全丢（用户实测）。

import { describe, it, expect, beforeEach, beforeAll, afterEach } from "vitest";
import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import LayoutRenderer from "./LayoutRenderer";
import { registerPanel } from "../stores/panelRegistry";
import { setTree, toggleGroupCollapse, resetLayout } from "../stores/layoutStore";
import type { LayoutNode, TabGroup, TabInstance } from "../types/layout";

// React 18 的 act 环境标记（不然每次 act 都打 console.error）
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let mounts = 0;
let unmounts = 0;
function Probe() {
  React.useEffect(() => {
    mounts += 1;
    return () => { unmounts += 1; };
  }, []);
  return <span>PROBE_CONTENT</span>;
}

beforeAll(() => {
  registerPanel({
    id: "probe-panel", title: "probe", icon: "default", defaultView: "main",
    views: [{ id: "main", title: "probe", render: () => <Probe /> }],
  });
  // 兄弟组用**另一个**面板：probe 的挂载计数只统计被测组那一份
  registerPanel({
    id: "probe-sibling", title: "sib", icon: "default", defaultView: "main",
    views: [{ id: "main", title: "sib", render: () => React.createElement("span", null, "SIB") }],
  });
});

const tab = (id: string, panelId = "probe-panel"): TabInstance =>
  ({ id, panelId, title: "probe", icon: "default" });

/** 单标签组（展开态不显示标签条）+ 兄弟组 —— 用户看到的 git 面板就是这形态。 */
function treeWith(visibility?: "collapsed"): LayoutNode {
  const g: TabGroup = {
    type: "group", id: "g", activeTabId: "t1", tabs: [tab("t1")],
    ...(visibility ? { visibility } : {}),
  };
  return {
    type: "split", id: "root", direction: "vertical", sizes: [50, 50],
    children: [g, { type: "group", id: "sib", activeTabId: "s1", tabs: [tab("s1", "probe-sibling")] }],
  };
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  mounts = 0;
  unmounts = 0;
  resetLayout();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function renderTree() {
  act(() => { root.render(<LayoutRenderer />); });
}

const contentEl = () => container.querySelector('[data-group-id="g"] [data-tab-content]') as HTMLElement | null;

describe("折叠/展开保持面板挂载（真 DOM）", () => {
  it("收起 → 展开：面板组件只挂载 1 次，内容 DOM 节点是同一个", () => {
    act(() => setTree(treeWith()));
    renderTree();
    expect(mounts).toBe(1);
    const before = contentEl();
    expect(before).not.toBeNull();
    expect((before as HTMLElement).style.display).not.toBe("none");

    // 收起：内容还挂在 DOM 里，只是 display:none
    act(() => toggleGroupCollapse("g"));
    const collapsed = contentEl();
    expect(collapsed).toBe(before);            // 同一个节点，没有被卸载重建
    expect((collapsed as HTMLElement).style.display).toBe("none");
    expect(mounts).toBe(1);
    expect(unmounts).toBe(0);

    // 展开：还是同一个节点，组件状态原样
    act(() => toggleGroupCollapse("g"));
    const expanded = contentEl();
    expect(expanded).toBe(before);
    expect((expanded as HTMLElement).style.display).not.toBe("none");
    expect(mounts).toBe(1);
    expect(unmounts).toBe(0);
  });

  it("alwaysShowTabBar（单标签常显）的组：收起/展开也不重建（标签条常驻）", () => {
    const g: TabGroup = {
      type: "group", id: "g", activeTabId: "t1", tabs: [tab("t1")],
      alwaysShowTabBar: true,
    };
    const tree: LayoutNode = {
      type: "split", id: "root", direction: "vertical", sizes: [50, 50],
      children: [g, { type: "group", id: "sib", activeTabId: "s1", tabs: [tab("s1", "probe-sibling")] }],
    };
    act(() => setTree(tree));
    renderTree();
    expect(mounts).toBe(1);
    const before = contentEl();

    act(() => toggleGroupCollapse("g"));
    expect(contentEl()).toBe(before);
    expect(mounts).toBe(1);
    expect(unmounts).toBe(0);

    act(() => toggleGroupCollapse("g"));
    expect(contentEl()).toBe(before);
    expect(mounts).toBe(1);
  });

  it("初始就是折叠态（持久化的布局）→ 展开：也只挂载 1 次", () => {
    act(() => setTree(treeWith("collapsed")));
    renderTree();
    expect(mounts).toBe(1);
    const before = contentEl();
    expect((before as HTMLElement).style.display).toBe("none");

    act(() => toggleGroupCollapse("g"));
    expect(contentEl()).toBe(before);
    expect(mounts).toBe(1);
    expect(unmounts).toBe(0);
  });

  it("activity 组（侧边栏）：收起 → 展开同样不重建", () => {
    const g: TabGroup = {
      type: "group", id: "g", tabStyle: "activity", activeTabId: "t1", tabs: [tab("t1")],
    };
    const tree: LayoutNode = {
      type: "split", id: "root", direction: "vertical", sizes: [50, 50],
      children: [g, { type: "group", id: "sib", activeTabId: "s1", tabs: [tab("s1", "probe-sibling")] }],
    };
    act(() => setTree(tree));
    renderTree();
    expect(mounts).toBe(1);
    const before = contentEl();

    act(() => toggleGroupCollapse("g"));
    expect(contentEl()).toBe(before);
    expect((contentEl() as HTMLElement).style.display).toBe("none");
    expect(mounts).toBe(1);

    act(() => toggleGroupCollapse("g"));
    expect(contentEl()).toBe(before);
    expect(mounts).toBe(1);
    expect(unmounts).toBe(0);
  });

  it("侧边栏折叠时，标签内部布局里的面板也不重建（用户实际布局：会话标签里的 git 面板）", () => {
    // 用户布局：sidebar-left 是 activity 组，sessions 标签自带内部布局，
    // 布局下再分一个 git-viewer 组。折叠侧边栏不能把内层整棵重建。
    const host: TabInstance = {
      id: "t1", panelId: "probe-panel", title: "host", icon: "default",
      layout: {
        type: "split", id: "inner", direction: "vertical", sizes: [100],
        children: [{ type: "group", id: "ig", activeTabId: "it1", tabs: [tab("it1")] }],
      },
    };
    const g: TabGroup = {
      type: "group", id: "g", tabStyle: "activity", activeTabId: "t1", tabs: [host],
    };
    const tree: LayoutNode = {
      type: "split", id: "root", direction: "vertical", sizes: [50, 50],
      children: [g, { type: "group", id: "sib", activeTabId: "s1", tabs: [tab("s1", "probe-sibling")] }],
    };
    act(() => setTree(tree));
    renderTree();
    expect(mounts).toBe(1);
    const mountEl = container.querySelector('[data-tab-layout="t1"]');
    expect(mountEl).not.toBeNull();

    act(() => toggleGroupCollapse("g"));
    expect(container.querySelector('[data-tab-layout="t1"]')).toBe(mountEl);
    expect(mounts).toBe(1);
    expect(unmounts).toBe(0);

    act(() => toggleGroupCollapse("g"));
    expect(container.querySelector('[data-tab-layout="t1"]')).toBe(mountEl);
    expect(mounts).toBe(1);
  });

  it("侧边栏整列折叠（activity 连带包装列）：子树 display:none，不卸载", () => {
    // 用户布局：root(横) > sidebar-column(竖) > sidebar-left(activity)，activity 折叠会
    // 连带把包装列收成图标条（CollapsedColumnBar 替换整棵子树）。现在替换条只是替身，
    // 子树本身照常挂载 —— 展开时同一批节点直接回来。
    const host: TabInstance = {
      id: "t1", panelId: "probe-sibling", title: "host", icon: "default",
      layout: {
        type: "split", id: "inner", direction: "vertical", sizes: [60, 40],
        children: [
          { type: "group", id: "ig-top", activeTabId: "a", tabs: [tab("a", "probe-sibling")] },
          { type: "group", id: "ig-git", activeTabId: "b", tabs: [tab("b")] },
        ],
      },
    };
    const sidebarLeft: TabGroup = {
      type: "group", id: "sidebar-left", tabStyle: "activity", activeTabId: "t1", tabs: [host],
    };
    const tree: LayoutNode = {
      type: "split", id: "root", direction: "horizontal", sizes: [30, 70],
      children: [
        { type: "split", id: "sidebar-column", direction: "vertical", sizes: [70, 30],
          children: [sidebarLeft, { type: "group", id: "sidebar-bottom", activeTabId: "x", tabs: [tab("x", "probe-sibling")] }] },
        { type: "group", id: "center", activeTabId: "c", tabs: [tab("c", "probe-sibling")] },
      ],
    };
    act(() => setTree(tree));
    renderTree();
    expect(mounts).toBe(1);
    const groupEl = () => container.querySelector('[data-group-id="sidebar-left"]');
    const before = groupEl();
    expect(before).not.toBeNull();

    act(() => toggleGroupCollapse("sidebar-left"));
    // 子树没有消失 —— 只是被 display:none 藏着
    expect(groupEl()).toBe(before);
    expect(mounts).toBe(1);
    expect(unmounts).toBe(0);
    // 沿祖先找 display:none（隐藏的是包装列 split 的根）
    let el: HTMLElement | null = before as HTMLElement;
    let hiddenByAncestor = false;
    while (el) { if (el.style?.display === "none") { hiddenByAncestor = true; break; } el = el.parentElement; }
    expect(hiddenByAncestor).toBe(true);

    act(() => toggleGroupCollapse("sidebar-left"));
    expect(groupEl()).toBe(before);
    expect(mounts).toBe(1);
  });

  it("标签内布局里的子组折叠（git 面板本身）：收起 → 展开不重建", () => {
    const host: TabInstance = {
      id: "t1", panelId: "probe-sibling", title: "host", icon: "default",
      layout: {
        type: "split", id: "inner", direction: "vertical", sizes: [60, 40],
        children: [
          { type: "group", id: "ig-top", activeTabId: "a", tabs: [tab("a", "probe-sibling")] },
          // 被测的「git 面板」组
          { type: "group", id: "ig-git", activeTabId: "b", tabs: [tab("b")] },
        ],
      },
    };
    const g: TabGroup = { type: "group", id: "host-group", activeTabId: "t1", tabs: [host] };
    const tree: LayoutNode = {
      type: "split", id: "root", direction: "vertical", sizes: [50, 50],
      children: [g, { type: "group", id: "sib", activeTabId: "s1", tabs: [tab("s1", "probe-sibling")] }],
    };
    act(() => setTree(tree));
    renderTree();
    expect(mounts).toBe(1);
    const gitContent = () => container.querySelector('[data-group-id="ig-git"] [data-tab-content]');
    const before = gitContent();
    expect(before).not.toBeNull();

    act(() => toggleGroupCollapse("ig-git"));
    expect(gitContent()).toBe(before);
    expect((gitContent() as HTMLElement).style.display).toBe("none");
    expect(mounts).toBe(1);
    expect(unmounts).toBe(0);

    act(() => toggleGroupCollapse("ig-git"));
    expect(gitContent()).toBe(before);
    expect(mounts).toBe(1);
  });
});
