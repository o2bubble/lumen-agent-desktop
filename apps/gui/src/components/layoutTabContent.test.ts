// ── Tab 自带布局（Ticket 3）：内容区递归渲染 + 保持挂载 ──
//
// 带 `layout` 的标签在内容区渲染自己的子树；切走时**保持挂载**（display:none），
// 而不是卸载 —— 切回来滚动位置 / 编辑器状态 / iframe 都不丢。
//
// 这里验证「实际渲染出来的 DOM 结构」（react-dom/server 静态渲染，node 环境）：
// 内部布局的组/面板确实渲染、非活动时藏在 display:none 后面、单面板标签不额外挂载。
// 滚动保持需要真 DOM，只在 dev 真机验证。

import { describe, it, expect, beforeEach, beforeAll } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import React from "react";
import LayoutRenderer, { resolveTabContentMode } from "./LayoutRenderer";
import { resetLayout, setTree, setActiveTab } from "../stores/layoutStore";
import { registerPanel } from "../stores/panelRegistry";
import type { LayoutNode, TabInstance, TabGroup, SplitNode } from "../types/layout";

const mk = (id: string) => ({
  id,
  title: id,
  icon: "default" as const,
  defaultView: "main",
  views: [{ id: "main", title: id, render: () => React.createElement("span", null, `CONTENT_${id.toUpperCase()}`) }],
});

beforeAll(() => {
  for (const p of ["sk-a", "sk-b"]) registerPanel(mk(p));
});

beforeEach(() => {
  resetLayout();
});

const tab = (panelId: string, id = `t-${panelId}`): TabInstance => ({ id, panelId, title: panelId, icon: "default" });

function tabWithLayout(id: string): TabInstance {
  const inner: SplitNode = {
    type: "split", id: `inner-${id}`, direction: "horizontal",
    children: [
      { type: "group", id: `ig-left-${id}`, tabs: [tab("sk-a", `ia-${id}`)], activeTabId: `ia-${id}` },
      { type: "group", id: `ig-right-${id}`, tabs: [tab("sk-b", `ib-${id}`)], activeTabId: `ib-${id}` },
    ],
    sizes: [50, 50],
  };
  return { ...tab("sk-a", id), layout: inner };
}

function outerTree(tabs: TabInstance[], activeTabId: string): { tree: LayoutNode; groupId: string } {
  const group: TabGroup = { type: "group", id: "outer-g", tabs, activeTabId };
  return { tree: { type: "split", id: "root", direction: "horizontal", children: [group], sizes: [100] }, groupId: group.id };
}

function render(): string {
  return renderToStaticMarkup(React.createElement(LayoutRenderer));
}

describe("resolveTabContentMode — 纯函数", () => {
  it("单面板标签: 单层渲染", () => {
    expect(resolveTabContentMode(tab("sk-a"))).toBe("single");
  });

  it("带布局的标签: 有 layout 且无 children → nested", () => {
    expect(resolveTabContentMode(tabWithLayout("x"))).toBe("nested");
  });

  it("复合标签优先 children（与 layout 互斥, 即便数据损坏同时存在）", () => {
    const t: TabInstance = {
      ...tabWithLayout("y"),
      children: [tab("sk-b", "c1")],
      activeChildId: "c1",
    };
    expect(resolveTabContentMode(t)).toBe("compound");
  });
});

describe("LayoutRenderer — 带布局的标签渲染内部子树", () => {
  it("活动带布局标签: 两个内部组的面板内容都渲染出来", () => {
    const { tree } = outerTree([tab("sk-a", "solo"), tabWithLayout("L")], "L");
    setTree(tree);
    const html = render();
    expect(html).toContain("CONTENT_SK-A");
    expect(html).toContain("CONTENT_SK-B");
  });

  it("内部布局的组注册为拖拽目标(data-group-id)", () => {
    const { tree } = outerTree([tabWithLayout("L")], "L");
    setTree(tree);
    const html = render();
    expect(html).toContain('data-group-id="ig-left-L"');
    expect(html).toContain('data-group-id="ig-right-L"');
  });

  it("单面板活动标签: 自己的内容渲染, 不挂内部布局", () => {
    const { tree } = outerTree([tabWithLayout("L"), tab("sk-b", "solo")], "solo");
    setTree(tree);
    const html = render();
    expect(html).toContain("CONTENT_SK-B");
    // 非活动的带布局标签仍保持挂载 → 内部内容仍在 DOM 里（但藏在 display:none 后面）
    expect(html).toContain("CONTENT_SK-A");
  });
});

describe("LayoutRenderer — 保持挂载", () => {
  it("外层切到别的标签: 带布局标签的内部内容仍在 DOM（不卸载）", () => {
    const { tree, groupId } = outerTree([tabWithLayout("L"), tab("sk-b", "solo")], "solo");
    setTree(tree);
    setActiveTab(groupId, "L");
    expect(render()).toContain("CONTENT_SK-A");

    setActiveTab(groupId, "solo");
    // 切走后仍在
    expect(render()).toContain("CONTENT_SK-A");
    expect(render()).toContain("CONTENT_SK-B");
  });

  it("非活动时该挂载层带 display: none（被藏起来而非移除）", () => {
    const { tree, groupId } = outerTree([tabWithLayout("L"), tab("sk-b", "solo")], "L");
    setTree(tree);
    const activeHtml = render();
    // 活动时不隐藏
    expect(activeHtml).not.toMatch(/data-tab-layout="L"[^>]*display:\s*none/);

    setActiveTab(groupId, "solo");
    const hiddenHtml = render();
    // 非活动时同一挂载层带 display:none
    expect(hiddenHtml).toMatch(/data-tab-layout="L"[^>]*display:\s*none/);
  });

  it("同一标签每次渲染都从同一支挂载（换到另一支 = React 换位置 = 卸载重挂）", () => {
    // 保持挂载硬约束：带布局标签**始终**只从内容区的统一挂载列表（branch "layout"）
    // 渲染。若把活动/非活动拆到两个位置，React 看到的是「旧位置消失 + 新位置出现」，
    // 会把内部子树当新子树重建 —— 节点身份（滚动/编辑器/iframe 状态）随之丢失。
    const { tree, groupId } = outerTree([tabWithLayout("L"), tab("solo", "solo")], "L");
    setTree(tree);
    const seen: Array<{ t: TabInstance; branch: string }> = [];
    const probe = () => renderToStaticMarkup(
      React.createElement(LayoutRenderer as React.ComponentType<{ __tabLayoutProbe?: (t: TabInstance, b: string) => void }>, {
        __tabLayoutProbe: (t: TabInstance, b: string) => seen.push({ t, branch: b }),
      }),
    );
    expect(probe()).toContain("CONTENT_SK-A"); // L 活动
    setActiveTab(groupId, "solo");
    probe(); // L 非活动（仍在挂载）
    setActiveTab(groupId, "L");
    probe(); // L 又活动
    const forL = seen.filter((s) => s.t.id === "L");
    expect(forL.length).toBe(3);
    expect(new Set(forL.map((s) => s.branch)), JSON.stringify(forL.map((s) => s.branch))).toEqual(new Set(["layout"]));
  });

  it("单面板标签不额外挂载（切走后内容消失）", () => {
    const { tree, groupId } = outerTree([tab("sk-a", "solo-a"), tab("sk-b", "solo-b")], "solo-a");
    setTree(tree);
    expect(render()).toContain("CONTENT_SK-A");
    setActiveTab(groupId, "solo-b");
    const html = render();
    expect(html).not.toContain("CONTENT_SK-A");
    expect(html).not.toContain('data-tab-layout="solo-a"');
  });
});
