// ── Tab 自带布局（Ticket 3）：内容区递归渲染 + 保持挂载 ──
//
// 带 `layout` 的标签在内容区渲染自己的子树；切走时**保持挂载**（display:none），
// 而不是卸载 —— 切回来滚动位置 / 编辑器状态 / iframe 都不丢。
//
// 这里验证「实际渲染出来的 DOM 结构」（react-dom/server 静态渲染，node 环境）：
// 内部布局的组/面板确实渲染、非活动时藏在 display:none 后面、单面板标签不额外挂载。
// 滚动保持需要真 DOM，只在 dev 真机验证。

import { describe, it, expect, beforeEach, beforeAll, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import React from "react";
import LayoutRenderer, { resolveTabContentMode, tabHasInnerLayout, resolveCollapsedView, buildTabMenu, setHoverOpenGroup } from "./LayoutRenderer";
import { collectIconChoices, canOverrideIcon } from "./iconChoices";
import { resetLayout, setTree, setActiveTab, getTree, findGroup, setGroupTabStyle, isGroupBarVertical, setGroupAlwaysShowTabBar, isRightmostColumn, setGroupHoverExpand, setTabIconOverride, handlePanelDataUpdate, cancelAutoCollapse, setGroupAutoExpandOnUpdate, AUTO_COLLAPSE_DELAY_MS, hideGroup, serializeLayout, deserializeLayout, refreshAllTitles, toggleGroupCollapse } from "../stores/layoutStore";
import { registerPanel } from "../stores/panelRegistry";
import { getStatusMessages } from "../stores/statusMsgStore";
import { layoutMode } from "../stores/layoutMode";
import type { LayoutNode, TabInstance, TabGroup, SplitNode } from "../types/layout";

const mk = (id: string) => ({
  id,
  title: id,
  icon: "default" as const,
  defaultView: "main",
  views: [{ id: "main", title: id, render: () => React.createElement("span", null, `CONTENT_${id.toUpperCase()}`) }],
});

beforeAll(() => {
  for (const p of ["sk-a", "sk-b", "sk-host"]) registerPanel(mk(p));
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

describe("LayoutRenderer — 复合标签的内容区（回归）", () => {
  it("活动复合标签：渲染其活动子面板的内容", () => {
    // 复合标签（children）与自带布局是两种形态。Ticket 3 加「带布局标签保持挂载」
    // 时把 contentRender 的守卫写成了「没有 children 且没有 layout」，于是复合标签
    // 永远拿不到渲染函数 —— 底部「输入 | 终端」的内容区一片空白（用户实测）。
    const compound: TabInstance = {
      id: "cmp", panelId: "", title: "compound",
      children: [tab("sk-a", "c1"), tab("sk-b", "c2")],
      activeChildId: "c1",
    };
    const { tree } = outerTree([compound], "cmp");
    setTree(tree);
    const html = render();
    expect(html).toContain("CONTENT_SK-A");   // 活动子面板
    expect(html).not.toContain("CONTENT_SK-B"); // 非活动子面板不渲染
  });

  it("切换复合标签的活动子项 → 渲染跟随", () => {
    const compound: TabInstance = {
      id: "cmp2", panelId: "", title: "compound",
      children: [tab("sk-a", "c1"), tab("sk-b", "c2")],
      activeChildId: "c2",
    };
    const { tree } = outerTree([compound], "cmp2");
    setTree(tree);
    const html = render();
    expect(html).toContain("CONTENT_SK-B");
    expect(html).not.toContain("CONTENT_SK-A");
  });

  it("activeChildId 指向无效 id（历史数据）→ 回退第一个子面板，不空白", () => {
    const compound: TabInstance = {
      id: "cmp3", panelId: "", title: "compound",
      children: [tab("sk-a", "c1"), tab("sk-b", "c2")],
      activeChildId: "cmp3", // 非法：指向父标签自己（用户在 settings.json 里的实际数据）
    };
    const { tree } = outerTree([compound], "cmp3");
    setTree(tree);
    expect(render()).toContain("CONTENT_SK-A");
  });
});

describe("LayoutRenderer — 自带布局的角标（Ticket 6）", () => {
  it("tabHasInnerLayout：有 layout → true；有 children → false；都没有 → false", () => {
    expect(tabHasInnerLayout(tabWithLayout("x"))).toBe(true);
    const soloGroup: TabGroup = { type: "group", id: "ig", tabs: [tab("sk-a", "a")], activeTabId: "a" };
    expect(tabHasInnerLayout({ layout: soloGroup })).toBe(true);
    expect(tabHasInnerLayout({ layout: soloGroup, children: [tab("sk-b", "c")] })).toBe(false);
    expect(tabHasInnerLayout(tab("sk-a"))).toBe(false);
  });

  it("带布局的标签在标签条上渲染 data-tab-layout-badge 角标；单面板不渲染", () => {
    // 单标签组不显示标签条（只有内容），所以同一组里放一个带布局 + 一个单面板才有图标可看
    const mixed: TabGroup = {
      type: "group", id: "mixed", tabs: [tabWithLayout("L"), tab("sk-b", "plain")], activeTabId: "L",
    };
    setTree({ type: "split", id: "root2", direction: "vertical", children: [mixed], sizes: [100] });
    const html = render();
    // 标签条上有两个标签图标，但只有带布局的那个带角标
    expect(html).toContain('data-group-id="mixed"');
    // 标签条上有两个标签（sk-a / sk-b 都在），角标只挂在带布局那个的图标上
    expect(html).toContain("<span>sk-a</span>");
    expect(html).toContain("<span>sk-b</span>");
    const count = (html.match(/data-tab-layout-badge/g) ?? []).length;
    expect(count).toBe(1);
  });
});

describe("LayoutRenderer — 角标在 activity 图标栏（Ticket 6）", () => {
  it("activity 风格组的图标栏里，带布局标签的图标带角标、单面板不带", () => {
    const act: TabGroup = {
      type: "group", id: "act", tabStyle: "activity",
      tabs: [tabWithLayout("L"), tab("sk-b", "plain")], activeTabId: "L",
    };
    setTree({ type: "split", id: "root3", direction: "vertical", children: [act], sizes: [100] });
    const html = render();
    expect(html).toContain('data-group-id="act"');
    const count = (html.match(/data-tab-layout-badge/g) ?? []).length;
    expect(count).toBe(1);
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

// ── 布局模式下：单标签也要露出标签栏 ──
//
// 为什么：默认布局里「只有一个标签的组」会把标签栏藏起来。但布局模式是可编辑
// 状态，藏着就没有标签可右键 —— 「在标签内新建布局」这类操作的入口就没了
// （用户实测反馈）。离开布局模式后恢复原样（藏起来）。

describe("浮窗固定态：拖拽/缩放入口全部关闭", () => {
  const floatGroup = () => ({
    type: "group" as const, id: "fg-t", tabs: [{ id: "ft-t", panelId: "sk-a", title: "a" }], activeTabId: "ft-t",
  });
  const hostWithFloat = (pinned: boolean): TabInstance => ({
    id: "host-f", panelId: "sk-host", title: "host",
    layout: { type: "group", id: "inner-only", tabs: [tab("sk-a", "ia")], activeTabId: "ia" },
    floats: [{
      type: "floating" as const, id: "fp-t", x: 10, y: 10, width: 200, height: 150, zIndex: 11,
      group: floatGroup(), ...(pinned ? { pinned: true } : {}),
    }],
  });

  it("未固定：渲染 8 个缩放手柄（位置/尺寸可改）", () => {
    const { tree } = outerTree([hostWithFloat(false)], "host-f");
    setTree(tree);
    const count = (render().match(/data-float-resize=/g) ?? []).length;
    expect(count).toBe(8);
  });

  it("未固定：标题栏带 data-float-drag（可拖动）", () => {
    const { tree } = outerTree([hostWithFloat(false)], "host-f");
    setTree(tree);
    expect(render()).toContain('data-float-drag=""');
  });

  it("已固定：标题栏不挂 data-float-drag（拖动入口从结构上就不存在）", () => {
    const { tree } = outerTree([hostWithFloat(true)], "host-f");
    setTree(tree);
    expect(render()).not.toContain('data-float-drag=""');
  });

  it("已固定：一个缩放手柄都不渲染（位置与尺寸锁死）", () => {
    const { tree } = outerTree([hostWithFloat(true)], "host-f");
    setTree(tree);
    expect(render()).not.toContain("data-float-resize=");
  });
});

describe("组折叠（收成图标条）—— 沿**标签栏自身的朝向**收", () => {
  // 用户能看到的唯一线索是标签栏长什么样：横排标签条就该收成横条（垂直方向折叠），
  // 竖排图标栏就该收成竖条（水平方向折叠）。曾经按「父 split 方向」决定，
  // 结果横排标签的组在左右并排里收成 48px 竖列 —— 完全不像它原来的样子。
  const collapsedGroup = (style?: "activity" | "activity-bottom" | "activity-right"): TabGroup => ({
    type: "group", id: "cg", visibility: "collapsed", activeTabId: "t1",
    tabs: [tab("sk-a", "t1"), tab("sk-b", "t2")],
    ...(style ? { tabStyle: style } : {}),
  });
  const wrap = (g: TabGroup, dir: "horizontal" | "vertical"): LayoutNode => ({
    type: "split", id: "root", direction: dir, sizes: [30, 70],
    children: [g, { type: "group", id: "sib", tabs: [tab("sk-b", "s1")], activeTabId: "s1" }],
  });

  it("横排标签条（tabs）：无论父级方向都收成横条（垂直方向折叠）", () => {
    for (const dir of ["horizontal", "vertical"] as const) {
      setTree(wrap(collapsedGroup(), dir));
      expect(render()).toContain('data-collapsed-strip="horizontal"');
    }
  });

  it("竖排图标栏（activity）：收成竖条（水平方向折叠）", () => {
    for (const dir of ["horizontal", "vertical"] as const) {
      setTree(wrap(collapsedGroup("activity"), dir));
      expect(render()).toContain('data-collapsed-strip="vertical"');
    }
  });

  it("底部横排图标栏（activity-bottom）：收成横条", () => {
    setTree(wrap(collapsedGroup("activity-bottom"), "horizontal"));
    expect(render()).toContain('data-collapsed-strip="horizontal"');
  });

  it("横条要撑满整行宽度（否则 shrink-to-fit 只有图标那么宽，实测 44px）", () => {
    const tree: LayoutNode = {
      type: "split", id: "root", direction: "vertical", sizes: [30, 70],
      children: [collapsedGroup(), { type: "group", id: "sib", tabs: [tab("sk-b", "s1")], activeTabId: "s1" }],
    };
    setTree(tree);
    const html = render();
    // 折叠组容器上应带 width:100%
    const m = html.match(/data-group-id="cg"[^>]*style="([^"]*)"/);
    expect(m).not.toBeNull();
    expect(m![1]).toContain("width:100%");
  });

  it("竖条（activity）要撑满整列高度", () => {
    const act: TabGroup = {
      type: "group", id: "cg", tabStyle: "activity", visibility: "collapsed",
      tabs: [tab("sk-a", "t1"), tab("sk-b", "t2")], activeTabId: "t1",
    };
    setTree({ type: "split", id: "root", direction: "horizontal", sizes: [30, 70],
      children: [act, { type: "group", id: "sib", tabs: [tab("sk-b", "s1")], activeTabId: "s1" }] });
    const m = render().match(/data-group-id="cg"[^>]*style="([^"]*)"/);
    expect(m![1]).toContain("height:100%");
  });

  it("未折叠 → 没有图标条标记（内容照常渲染）", () => {
    const g: TabGroup = { type: "group", id: "cg", activeTabId: "t1", tabs: [tab("sk-a", "t1")] };
    setTree({ type: "split", id: "root", direction: "horizontal", sizes: [100], children: [g] });
    const html = render();
    expect(html).not.toContain("data-collapsed-strip=");
    expect(html).toContain("CONTENT_SK-A");
  });

  it("折叠态不渲染布局操作胶囊（它会盖住图标，实测点不到）", () => {
    const tree: LayoutNode = {
      type: "split", id: "root", direction: "horizontal", sizes: [30, 70],
      children: [
        collapsedGroup(),
        { type: "group", id: "sib", tabs: [tab("sk-b", "s1")], activeTabId: "s1" },
      ],
    };
    setTree(tree);
    // 两个组，折叠组不渲染胶囊 → 全页只有 1 个（兄弟组的）
    const count = (render().match(/data-od-id="lm-chip"/g) ?? []).length;
    expect(count).toBe(1);
  });

  it("折叠后内容**保持挂载**（display:none），兄弟组照常", () => {
    const tree: LayoutNode = {
      type: "split", id: "root", direction: "horizontal", sizes: [30, 70],
      children: [
        collapsedGroup(),
        // 兄弟组故意用**另一个**面板，否则两个组渲染同一段内容，断言分不清是谁的
        { type: "group", id: "sib", tabs: [tab("sk-b", "s1")], activeTabId: "s1" },
      ],
    };
    setTree(tree);
    const html = render();
    // 用户实测：收缩/展开一次面板就重新渲染一遍（插件 iframe 重载）。内容必须
    // 仍在 DOM 里、只是被 display:none 藏起来 —— 展开时同一个节点直接可见。
    expect(html).toContain("CONTENT_SK-A");
    const m = html.match(/data-group-id="cg"[\s\S]*?<div data-tab-content="true" style="([^"]*)"/);
    expect(m).not.toBeNull();
    expect(m![1]).toContain("display:none");
    expect(html).toContain("CONTENT_SK-B");       // 兄弟组照常
  });
});

describe("activity 组折叠 —— 竖排图标栏就收竖条", () => {
  const actCollapsed = (style: "activity" | "activity-bottom" = "activity"): TabGroup => ({
    type: "group", id: "act-c", tabStyle: style, visibility: "collapsed",
    tabs: [tab("sk-a", "a1"), tab("sk-b", "a2")], activeTabId: "a1",
  });
  const wrap = (g: TabGroup, dir: "horizontal" | "vertical"): LayoutNode => ({
    type: "split", id: "root", direction: dir, sizes: [50, 50],
    children: [g, { type: "group", id: "sib", tabs: [tab("sk-b", "s1")], activeTabId: "s1" }],
  });

  it("竖排图标栏（activity）→ 收成竖条，**无论父级方向**", () => {
    for (const dir of ["horizontal", "vertical"] as const) {
      setTree(wrap(actCollapsed(), dir));
      const m = render().match(/data-group-id="act-c"[^>]*style="([^"]*)"/);
      expect(m).not.toBeNull();
      expect(m![1]).toContain("width:48px");
      expect(m![1]).toContain("height:100%");
    }
  });

  it("底部横排图标栏（activity-bottom）→ 收成横条", () => {
    for (const dir of ["horizontal", "vertical"] as const) {
      setTree(wrap(actCollapsed("activity-bottom"), dir));
      const m = render().match(/data-group-id="act-c"[^>]*style="([^"]*)"/);
      expect(m![1]).toContain("height:35px");
      expect(m![1]).toContain("width:100%");
    }
  });
});

describe("标签栏方向切换（setGroupTabStyle）", () => {
  it("默认（无 tabStyle）→ 横排；切到 activity → 竖排；再切回 → 横排", () => {
    const g: TabGroup = { type: "group", id: "sw", tabs: [tab("sk-a", "a")], activeTabId: "a" };
    setTree({ type: "split", id: "root", direction: "vertical", sizes: [100], children: [g] });

    expect(isGroupBarVertical("sw")).toBe(false);
    setGroupTabStyle("sw", "activity");
    expect(isGroupBarVertical("sw")).toBe(true);
    expect(findGroup(getTree(), "sw")!.tabStyle).toBe("activity");

    setGroupTabStyle("sw", undefined);
    expect(isGroupBarVertical("sw")).toBe(false);
    // 切回默认要把字段**删掉**（不是留 undefined 键）——与「从未设过」等价
    expect("tabStyle" in findGroup(getTree(), "sw")!).toBe(false);
  });

  it("activity-bottom **是横排**，不该算进竖排系（否则菜单文案反掉）", () => {
    const g: TabGroup = { type: "group", id: "ab", tabStyle: "activity-bottom", tabs: [tab("sk-a", "a")], activeTabId: "a" };
    setTree({ type: "split", id: "root", direction: "vertical", sizes: [100], children: [g] });
    expect(isGroupBarVertical("ab")).toBe(false);
  });

  it("activity-right 是竖排", () => {
    const g: TabGroup = { type: "group", id: "ar", tabStyle: "activity-right", tabs: [tab("sk-a", "a")], activeTabId: "a" };
    setTree({ type: "split", id: "root", direction: "vertical", sizes: [100], children: [g] });
    expect(isGroupBarVertical("ar")).toBe(true);
  });

  it("切到竖排后渲染出图标栏（两个标签才会显示 —— 单个标签在非布局模式下省空间）", () => {
    const g: TabGroup = { type: "group", id: "sw2", tabs: [tab("sk-a", "a"), tab("sk-b", "b")], activeTabId: "a" };
    setTree({ type: "split", id: "root", direction: "vertical", sizes: [100], children: [g] });
    setGroupTabStyle("sw2", "activity");
    expect(render()).toContain('data-tab-strip="true"');
  });
});

describe("图标覆盖（iconOverride）", () => {
  const hostWithLayout = (extra: Record<string, unknown> = {}): TabInstance => ({
    id: "host-i", panelId: "sk-host", title: "host", ...extra,
    layout: { type: "split", id: "inner", direction: "horizontal", sizes: [50, 50], children: [
      { type: "group", id: "ia", tabs: [tab("sk-a", "ia1")], activeTabId: "ia1" },
      { type: "group", id: "ib", tabs: [tab("sk-b", "ib1")], activeTabId: "ib1" },
    ] },
  });

  it("默认：标题/图标取**标签自己的面板**（不是内层活动面板）", () => {
    // 用户实测：把「计划」拖进「消息」标签后，标签改名成「计划」——
    // 外层才是主体，内层只是内容之一。
    const { tree } = outerTree([hostWithLayout()], "host-i");
    setTree(tree);
    refreshAllTitles();
    const t = findGroup(getTree(), "outer-g")!.tabs[0];
    expect(t.title).toBe("sk-host");   // 自身面板（注册表里的 title）
    expect(t.icon).toBe("default");    // 自身面板的图标
  });

  it("显式 titleSource=active 时才跟随内层活动面板", () => {
    const { tree } = outerTree([hostWithLayout({ titleSource: "active" })], "host-i");
    setTree(tree);
    refreshAllTitles();
    // 启发性判据取右侧组（sk-b）的活动标签
    expect(findGroup(getTree(), "outer-g")!.tabs[0].title).toBe("sk-b");
  });

  it("设了 iconOverride：镜像不再覆盖它", () => {
    const { tree } = outerTree([hostWithLayout({ iconOverride: "database" })], "host-i");
    setTree(tree);
    refreshAllTitles();
    expect(findGroup(getTree(), "outer-g")!.tabs[0].icon).toBe("database");
    // 切内层活动面板也不该把它改掉
    setActiveTab("ib", "ib1");
    expect(findGroup(getTree(), "outer-g")!.tabs[0].icon).toBe("database");
  });

  it("设置覆盖后**立即**更新渲染用的 icon（不用等标题刷新）", () => {
    // 用户实测：菜单里已显示 ✓，但标签图标不变 —— 因为只写了 iconOverride，
    // 而标签条渲染的是 tab.icon（由镜像在标题刷新时维护）。
    const { tree } = outerTree([hostWithLayout()], "host-i");
    setTree(tree);
    refreshAllTitles();
    setTabIconOverride("outer-g", "host-i", "database");
    expect(findGroup(getTree(), "outer-g")!.tabs[0].icon).toBe("database");
  });

  it("清除覆盖时，带布局的标签立即回到镜像图标", () => {
    const { tree } = outerTree([hostWithLayout({ iconOverride: "database", icon: "database" })], "host-i");
    setTree(tree);
    setTabIconOverride("outer-g", "host-i", undefined);
    const t = findGroup(getTree(), "outer-g")!.tabs[0];
    expect("iconOverride" in t).toBe(false);
    // 缺省来源是**自身面板**（sk-host，注册表里 icon=default）
    expect(t.icon).toBe("default");
  });

  it("titleSource 随标签持久化；缺省（自身）不写字段", () => {
    const inner: TabInstance = { id: "i1", panelId: "sk-a", title: "a", icon: "default" };
    const host: TabInstance = {
      ...tab("sk-host", "host-src"), titleSource: "active",
      layout: { type: "group", id: "ig", activeTabId: "i1", tabs: [inner] },
    };
    setTree({ type: "split", id: "root", direction: "vertical", sizes: [100],
      children: [{ type: "group", id: "g", tabs: [host], activeTabId: "host-src" }] });

    const saved: any = serializeLayout();
    expect(saved.tree.children[0].tabs[0].titleSource).toBe("active");
    const back = deserializeLayout(JSON.parse(JSON.stringify(saved)));
    expect((back.tree as any).children[0].tabs[0].titleSource).toBe("active");

    // 缺省不写 —— 不增加持久化噪音
    const plain: TabInstance = { ...tab("sk-a", "plain"), layout: { type: "group", id: "ig2", activeTabId: "p1", tabs: [{ id: "p1", panelId: "sk-b", title: "b" }] } };
    setTree({ type: "split", id: "root2", direction: "vertical", sizes: [100],
      children: [{ type: "group", id: "g2", tabs: [plain], activeTabId: "plain" }] });
    expect("titleSource" in (serializeLayout() as any).tree.children[0].tabs[0]).toBe(false);
  });

  it("清除覆盖后回到自动", () => {
    const { tree } = outerTree([hostWithLayout({ iconOverride: "database" })], "host-i");
    setTree(tree);
    setTabIconOverride("outer-g", "host-i", undefined);
    expect("iconOverride" in findGroup(getTree(), "outer-g")!.tabs[0]).toBe(false);
  });

  it("序列化保留覆盖；内部布局里的标签也保留", () => {
    const innerTab: TabInstance = { ...tab("sk-b", "ib1"), iconOverride: "combine" };
    const host: TabInstance = {
      ...tab("sk-a", "host-j"), iconOverride: "gitBranch",
      layout: { type: "group", id: "ig", tabs: [innerTab], activeTabId: "ib1" },
    };
    setTree({ type: "split", id: "root", direction: "vertical", sizes: [100],
      children: [{ type: "group", id: "g", tabs: [host], activeTabId: "host-j" }] });
    const saved: any = serializeLayout();
    const savedHost = saved.tree.children[0].tabs[0];
    expect(savedHost.iconOverride).toBe("gitBranch");
    expect(savedHost.layout.tabs[0].iconOverride).toBe("combine");

    const back = deserializeLayout(JSON.parse(JSON.stringify(saved)));
    const backHost = (back.tree as any).children[0].tabs[0];
    expect(backHost.iconOverride).toBe("gitBranch");
    expect(backHost.layout.tabs[0].iconOverride).toBe("combine");
  });

  it("非字符串的覆盖值被丢弃（旧数据/垃圾）", () => {
    const bad = {
      version: 2,
      tree: { type: "group", id: "g", activeTabId: "a", tabs: [
        { id: "a", panelId: "sk-a", title: "a", iconOverride: { foo: 1 } },
        { id: "b", panelId: "sk-b", title: "b", iconOverride: 42 },
      ] },
      floatingPanels: [], tauriWindows: [],
    };
    const back = deserializeLayout(bad);
    expect("iconOverride" in (back.tree as any).tabs[0]).toBe(false);
    expect("iconOverride" in (back.tree as any).tabs[1]).toBe(false);
  });
});

describe("单标签是否显示标签栏（用户可控）", () => {
  const single = (extra: Record<string, unknown> = {}): TabGroup => ({
    type: "group", id: "one", tabs: [tab("sk-a", "a")], activeTabId: "a", ...extra,
  });
  const wrap = (g: TabGroup): LayoutNode =>
    ({ type: "split", id: "root", direction: "vertical", sizes: [100], children: [g] });

  it("默认（非布局模式）：单标签不显示标签栏", () => {
    layoutMode.set(false);
    setTree(wrap(single()));
    expect(render()).not.toContain('data-tab-strip="true"');
  });

  it("alwaysShowTabBar = true：单标签也显示标签栏", () => {
    layoutMode.set(false);
    setTree(wrap(single({ alwaysShowTabBar: true })));
    expect(render()).toContain('data-tab-strip="true"');
  });

  it("activity 风格同样受控：默认不显示、打开后显示图标栏", () => {
    layoutMode.set(false);
    setTree(wrap(single({ tabStyle: "activity" })));
    expect(render()).not.toContain('data-tab-strip="true"');
    setTree(wrap(single({ tabStyle: "activity", alwaysShowTabBar: true })));
    expect(render()).toContain('data-tab-strip="true"');
  });

  it("开关持久化：序列化 → 反序列化后保留；关闭时字段被删掉", () => {
    setTree(wrap(single()));
    setGroupAlwaysShowTabBar("one", true);
    expect(findGroup(getTree(), "one")!.alwaysShowTabBar).toBe(true);

    const saved: any = serializeLayout();
    expect(saved.tree.children[0].alwaysShowTabBar).toBe(true);
    const back = deserializeLayout(JSON.parse(JSON.stringify(saved)));
    expect((back.tree as any).children[0].alwaysShowTabBar).toBe(true);

    setGroupAlwaysShowTabBar("one", false);
    expect("alwaysShowTabBar" in findGroup(getTree(), "one")!).toBe(false);
  });

  it("内部布局里的组同样保留该字段（那条路径走 serializeNode，与主树不同）", () => {
    // serializeLayout 的 tree 直接返回活对象（只过滤临时面板），主树字段天然在；
    // 但 tab.layout 内部要经过 serializeNode，是另一条路径，必须单独锁。
    const inner: TabGroup = { type: "group", id: "inner-g", tabs: [tab("sk-b", "i1")], activeTabId: "i1", alwaysShowTabBar: true };
    const host: TabInstance = { ...tab("sk-a", "host"), layout: inner };
    setTree({ type: "split", id: "root", direction: "vertical", sizes: [100],
      children: [{ type: "group", id: "outer", tabs: [host], activeTabId: "host" }] });
    const saved: any = serializeLayout();
    expect(saved.tree.children[0].tabs[0].layout.alwaysShowTabBar).toBe(true);

    const back = deserializeLayout(JSON.parse(JSON.stringify(saved)));
    const backInner = (back.tree as any).children[0].tabs[0].layout;
    expect(backInner.alwaysShowTabBar).toBe(true);
  });

  it("没有开启的组不写出该字段（不增加持久化噪音）", () => {
    setTree(wrap(single()));
    const saved: any = serializeLayout();
    expect("alwaysShowTabBar" in saved.tree.children[0]).toBe(false);
  });

  it("垃圾值（非 true）不会打开该开关", () => {
    const bad = {
      version: 2,
      tree: { type: "group", id: "g", activeTabId: "a", alwaysShowTabBar: "yes",
        tabs: [{ id: "a", panelId: "sk-a", title: "a" }] },
      floatingPanels: [], tauriWindows: [],
    };
    const back = deserializeLayout(bad);
    expect("alwaysShowTabBar" in (back.tree as any)).toBe(false);
  });
});

describe("最小化的标签内部浮窗：还原入口（票 07 / 2026-12-18）", () => {
  // 最小化 = 只藏不卸（浮窗仍在 DOM 但 display:none）。没有还原入口就再也点不回来。
  const hostWithFloat = (minimized: boolean): TabInstance => ({
    id: "host-min", panelId: "sk-host", title: "host",
    layout: { type: "group", id: "inner-min", tabs: [tab("sk-a", "ia")], activeTabId: "ia" },
    floats: [{
      type: "floating" as const, id: "fp-min", x: 10, y: 10, width: 200, height: 150, zIndex: 11,
      group: { type: "group" as const, id: "fg-min", activeTabId: "ft-min",
        tabs: [{ id: "ft-min", panelId: "sk-a", title: "a-panel" }] },
      ...(minimized ? { minimized: true } : {}),
    }],
  });

  it("有 minimized 浮窗 → 渲染 data-tab-float-minimized 还原入口（图标+标题）", () => {
    const { tree } = outerTree([hostWithFloat(true)], "host-min");
    setTree(tree);
    const html = render();
    expect(html).toContain("data-tab-float-minimized=");
    expect(html).toContain('data-tab-float-minimized="fp-min"');
    expect(html).toContain("a-panel"); // 标题
  });

  it("浮窗未最小化 → 不渲染还原入口", () => {
    const { tree } = outerTree([hostWithFloat(false)], "host-min");
    setTree(tree);
    expect(render()).not.toContain("data-tab-float-minimized=");
  });
});

describe("折叠不应把整列收成空白（用户实测）", () => {
  it("横排标签组折叠：只把自己收成横条，**不连带收起外层列**", () => {
    const chat: TabGroup = {
      type: "group", id: "chat", visibility: "collapsed", activeTabId: "c1",
      tabs: [tab("sk-a", "c1"), tab("sk-b", "c2")],
    };
    setTree({ type: "split", id: "col", direction: "vertical", sizes: [100], children: [chat] });
    const html = render();
    // 组还在（收成横条），列也在
    expect(html).toContain('data-group-id="chat"');
    expect(html).toContain('data-collapsed-strip="horizontal"');
    // 列没被标成折叠
    const colMatch = html.match(/data-group-id="col"|id="col"/);
    expect(html).not.toMatch(/data-collapsed-strip="(horizontal|vertical)"[^>]*>[^<]*$/);
  });

  it("toggleGroupCollapse：列里还有兄弟收空间时，tabs 组折叠不动包装列", () => {
    const mk = (style?: "activity"): void => {
      const g: TabGroup = { type: "group", id: "g1", tabs: [tab("sk-a", "a1")], activeTabId: "a1", ...(style ? { tabStyle: style } : {}) };
      setTree({
        type: "split", id: "root", direction: "horizontal", sizes: [30, 70],
        children: [
          {
            type: "split", id: "wrap", direction: "vertical", sizes: [50, 50],
            children: [
              g,
              { type: "group", id: "sib-in-wrap", tabs: [tab("sk-b", "s2")], activeTabId: "s2" },
            ],
          },
          { type: "group", id: "sib", tabs: [tab("sk-b", "s1")], activeTabId: "s1" },
        ],
      });
      toggleGroupCollapse("g1");
    };

    mk();
    expect(findGroup(getTree(), "g1")!.visibility).toBe("collapsed");
    // 兄弟组吸收空间 → 外层 wrap 保持展开（不会「折叠后整列变空白」）
    const wrap = (getTree() as any).children[0];
    expect(wrap.visibility ?? "expanded").toBe("expanded");

    // activity 组：竖排图标栏折叠时连带收起整列（既有行为）
    mk("activity");
    expect(findGroup(getTree(), "g1")!.visibility).toBe("collapsed");
    expect((getTree() as any).children[0].visibility).toBe("collapsed");
  });

  it("列里**没有**兄弟收空间时，折叠上移到包装列（不再剩空白）", () => {
    const g: TabGroup = { type: "group", id: "g1", tabs: [tab("sk-a", "a1")], activeTabId: "a1" };
    setTree({
      type: "split", id: "root", direction: "horizontal", sizes: [30, 70],
      children: [
        { type: "split", id: "wrap", direction: "vertical", sizes: [100], children: [g] },
        { type: "group", id: "sib", tabs: [tab("sk-b", "s1")], activeTabId: "s1" },
      ],
    });
    toggleGroupCollapse("g1");
    // 折不出空间的组：整列收成条（CollapsedColumnBar），而不是「展开列 + 一条横条 + 空白」
    expect((getTree() as any).children[0].visibility).toBe("collapsed");
  });
});

describe("包装列折叠时不能是空白条（旧版用户看到「折叠的啥也没有」）", () => {
  it("列里没有 activity 组时，用第一个有标签的组渲染图标条", () => {
    const inner: TabGroup = {
      type: "group", id: "ig", tabs: [tab("sk-a", "i1"), tab("sk-b", "i2")], activeTabId: "i1",
    };
    // 包装 split 自己 collapsed（历史数据/连带收起留下的状态）
    const tree: LayoutNode = {
      type: "split", id: "root", direction: "horizontal", sizes: [30, 70],
      children: [
        { type: "split", id: "wrap", direction: "vertical", sizes: [100], visibility: "collapsed", children: [inner] } as any,
        { type: "group", id: "sib", tabs: [tab("sk-b", "s1")], activeTabId: "s1" },
      ],
    };
    setTree(tree);
    const html = render();
    // 应当渲染图标（title=面板标题），而不是一条什么都没有的空 div
    expect(html).toContain('title="sk-a"');
    expect(html).toContain('title="sk-b"');
  });
});

describe("折叠后标签栏样式与展开态一致（用户实测：样式不该变）", () => {
  const g: TabGroup = {
    type: "group", id: "cg", activeTabId: "t1",
    tabs: [tab("sk-a", "t1"), tab("sk-b", "t2")],
  };
  const wrap = (grp: TabGroup): LayoutNode =>
    ({ type: "split", id: "root", direction: "vertical", sizes: [50, 50],
       children: [grp, { type: "group", id: "sib", tabs: [tab("sk-b", "s1")], activeTabId: "s1" }] });

  it("折叠后仍然渲染标签条（data-tab-strip），不是换成图标条", () => {
    setTree(wrap({ ...g, visibility: "collapsed" }));
    const html = render();
    expect(html).toContain('data-group-id="cg"');
    expect(html).toContain('data-tab-strip="true"');
  });

  it("折叠后标签仍带文字标题（与展开态同一套 TAB_ITEM）", () => {
    setTree(wrap({ ...g, visibility: "collapsed" }));
    const html = render();
    // 标签标题 "sk-a" 应作为标签文字出现（而不是只剩图标）
    expect(html).toContain("<span>sk-a</span>");
    expect(html).toContain("<span>sk-b</span>");
  });

  it("折叠后内容区只是隐藏（display:none），面板仍挂载", () => {
    setTree(wrap({ ...g, visibility: "collapsed" }));
    const html = render();
    expect(html).toContain("CONTENT_SK-A");
    const m = html.match(/data-group-id="cg"[\s\S]*?<div data-tab-content="true" style="([^"]*)"/);
    expect(m).not.toBeNull();
    expect(m![1]).toContain("display:none");
  });

  it("折叠态是横条（data-collapsed-strip=horizontal）", () => {
    setTree(wrap({ ...g, visibility: "collapsed" }));
    expect(render()).toContain('data-collapsed-strip="horizontal"');
  });
});

describe("折叠/展开保持面板挂载（用户实测：每次收缩展开都要重新渲染）", () => {
  // 折叠态曾是独立的一棵 JSX（没有内容区），切换时内容子树卸载→展开时重挂：
  // 插件面板 iframe 重载、编辑器/终端状态全丢。现在折叠只把内容区 display:none，
  // 两种状态下内容区都占**同一个子槽位**（根 div 的第 3 个孩子），React 不重建。
  const wrap = (grp: TabGroup): LayoutNode =>
    ({ type: "split", id: "root", direction: "vertical", sizes: [50, 50],
       children: [grp, { type: "group", id: "sib", tabs: [tab("sk-b", "s1")], activeTabId: "s1" }] });

  it("单标签 tabs 组（展开态不显示标签条）：折叠后内容仍在 DOM、藏在 display:none 后", () => {
    // 用户看到的正是这个形态：git 面板单标签，折叠时标签条出现、内容隐藏；
    // 展开时标签条消失。槽位数不变，内容区的位置就不变。
    const g: TabGroup = { type: "group", id: "cg", activeTabId: "t1", tabs: [tab("sk-a", "t1")] };
    setTree(wrap({ ...g, visibility: "collapsed" }));
    const collapsedHtml = render();
    expect(collapsedHtml).toContain("CONTENT_SK-A");
    const mc = collapsedHtml.match(/data-group-id="cg"[\s\S]*?<div data-tab-content="true" style="([^"]*)"/);
    expect(mc).not.toBeNull();
    expect(mc![1]).toContain("display:none");

    setTree(wrap(g));
    const expandedHtml = render();
    expect(expandedHtml).toContain("CONTENT_SK-A");
    const me = expandedHtml.match(/data-group-id="cg"[\s\S]*?<div data-tab-content="true" style="([^"]*)"/);
    expect(me).not.toBeNull();
    expect(me![1]).not.toContain("display:none");
  });

  it("activity 组（侧边栏）折叠：内容列 display:none，内容不卸载", () => {
    const g: TabGroup = { type: "group", id: "cg", tabStyle: "activity", activeTabId: "t1",
      tabs: [tab("sk-a", "t1"), tab("sk-b", "t2")] };
    setTree(wrap({ ...g, visibility: "collapsed" }));
    const html = render();
    expect(html).toContain("CONTENT_SK-A");
    const m = html.match(/data-group-id="cg"[\s\S]*?<div data-tab-content="true" style="([^"]*)"/);
    expect(m).not.toBeNull();
    expect(m![1]).toContain("display:none");
  });
});

describe("activity-right：竖排条贴在组右侧", () => {
  const g: TabGroup = {
    type: "group", id: "rg", tabStyle: "activity-right", activeTabId: "a",
    tabs: [tab("sk-a", "a"), tab("sk-b", "b")],
  };
  it("组容器是 row，且图标条渲染为**第二个**子节点（内容在前、条在后 = 靠右）", () => {
    setTree({ type: "split", id: "root", direction: "horizontal", sizes: [70, 30],
      children: [{ type: "group", id: "l", tabs: [tab("sk-a", "l1")], activeTabId: "l1" }, g] });
    const html = render();
    expect(html).toContain('data-tab-strip="true"');
    // 内容区必须出现在图标条之前 —— 顺序决定左右
    const contentIdx = html.indexOf('data-group-id="rg"');
    const barIdx = html.indexOf('data-tab-strip="true"', contentIdx);
    expect(contentIdx).toBeGreaterThan(-1);
    expect(barIdx).toBeGreaterThan(contentIdx);
  });
});

describe("折叠入口 —— 标签条上的按钮", () => {
  it("有父 split 的组：标签条上出现折叠按钮", () => {
    const { tree } = outerTree([tab("sk-a", "a"), tab("sk-b", "b")], "a");
    setTree(tree);
    expect(render()).toContain('data-od-id="lm-collapse-group"');
  });

  it("根组（没有父 split）：不出现折叠按钮（折叠没有兄弟可让空间）", () => {
    const rootGroup: TabGroup = {
      type: "group", id: "only", activeTabId: "a",
      tabs: [tab("sk-a", "a"), tab("sk-b", "b")],
    };
    setTree(rootGroup);
    expect(render()).not.toContain('data-od-id="lm-collapse-group"');
  });
});

describe("布局操作胶囊按层级上色", () => {
  it("外层组的胶囊不带 inner 类；内部布局里的组带 inner 类", () => {
    const { tree } = outerTree([tab("sk-a", "solo"), tabWithLayout("L")], "L");
    setTree(tree);
    const html = render();
    // 外层组一个胶囊 + 内部布局两个组各一个
    const outerChips = (html.match(/data-od-id="lm-chip"/g) ?? []).length;
    const innerChips = (html.match(/lm-chip lm-chip-inner/g) ?? []).length;
    expect(outerChips).toBe(3);
    expect(innerChips).toBe(2); // 内部的两个组
  });

  it("没有内部布局时不存在 inner 胶囊", () => {
    const { tree } = outerTree([tab("sk-a", "a"), tab("sk-b", "b")], "a");
    setTree(tree);
    expect(render()).not.toContain("lm-chip-inner");
  });
});

describe("布局模式下单标签组的标签栏", () => {
  it("平时：单标签组不渲染标签栏", () => {
    layoutMode.set(false);
    const { tree } = outerTree([tab("sk-a", "solo")], "solo");
    setTree(tree);
    expect(render()).not.toContain('data-tab-strip="true"');
  });

  it("布局模式：同一个单标签组会渲染标签栏（右键菜单因此可达）", () => {
    layoutMode.set(true);
    const { tree } = outerTree([tab("sk-a", "solo")], "solo");
    setTree(tree);
    expect(render()).toContain('data-tab-strip="true"');
    layoutMode.set(false);
  });

  it("activity 风格的单标签组：布局模式也显示图标栏", () => {
    const group: TabGroup = { type: "group", id: "act-g", tabStyle: "activity", tabs: [tab("sk-a", "solo")], activeTabId: "solo" };
    const tree: LayoutNode = { type: "split", id: "root", direction: "horizontal", children: [group], sizes: [100] };

    setTree(tree);
    layoutMode.set(false);
    expect(render()).not.toContain('data-tab-strip="true"');

    layoutMode.set(true);
    expect(render()).toContain('data-tab-strip="true"');
    layoutMode.set(false);
  });

  it("多标签组：两种模式都显示（不受影响）", () => {
    const { tree } = outerTree([tab("sk-a", "a"), tab("sk-b", "b")], "a");
    setTree(tree);
    layoutMode.set(false);
    expect(render()).toContain('data-tab-strip="true"');
  });
});

describe("图标候选集（collectIconChoices）—— 网格选择器的数据源", () => {
  // 两个内层面板用**不同图标** —— 同图标会按图标去重（刻意行为）
  const host: TabInstance = {
    id: "h", panelId: "sk-host", title: "host",
    layout: { type: "split", id: "i", direction: "horizontal", sizes: [50, 50], children: [
      { type: "group", id: "a", tabs: [{ id: "a1", panelId: "sk-a", title: "面板甲", icon: "files" }], activeTabId: "a1" },
      { type: "group", id: "b", tabs: [{ id: "b1", panelId: "sk-b", title: "面板乙", icon: "terminal" }], activeTabId: "b1" },
    ] },
  };

  it("能变图标的只有带布局/复合的标签", () => {
    expect(canOverrideIcon(host)).toBe(true);
    expect(canOverrideIcon({ id: "x", panelId: "sk-a", title: "a" })).toBe(false);
    expect(canOverrideIcon({ id: "c", panelId: "", title: "c", children: [tab("sk-a", "c1")] })).toBe(true);
  });

  it("内置图标段包含全部图标（含 database / gitBranch）", () => {
    const c = collectIconChoices(host);
    expect(c.builtin.length).toBeGreaterThan(20);
    const labels = c.builtin.map((x) => x.label);
    expect(labels).toContain("database");
    expect(labels).toContain("gitBranch");
  });

  it("内层面板段按面板标题列出，且用过的图标键不重复出现在内置段", () => {
    const c = collectIconChoices(host);
    // 面板标题以 registry 为准（生产里是 i18n 后的标题；测试夹具里 title=id）
    expect(c.inner.map((x) => x.label)).toEqual(["sk-a", "sk-b"]);
    const builtinLabels = c.builtin.map((x) => x.label);
    expect(builtinLabels).not.toContain("files");
    expect(builtinLabels).not.toContain("terminal");
  });

  it("与外层同面板的那份不算「内层面板」", () => {
    const t2: TabInstance = {
      ...host,
      layout: { type: "group", id: "ig", activeTabId: "self-copy", tabs: [
        { id: "self-copy", panelId: "sk-host", title: "自身副本", icon: "default" },
      ] },
    };
    expect(collectIconChoices(t2).inner).toHaveLength(0);
  });
});

describe("isRightmostColumn — 竖排条该靠哪边", () => {
  const g = (id: string, extra: Record<string, unknown> = {}): TabGroup =>
    ({ type: "group", id, tabs: [tab("sk-a", `${id}-t`)], activeTabId: `${id}-t`, ...extra });
  const split = (id: string, dir: "horizontal" | "vertical", children: LayoutNode[]): LayoutNode =>
    ({ type: "split", id, direction: dir, children, sizes: children.map(() => 100 / children.length) });

  it("根级横向 split 的最后一列 → 最右", () => {
    setTree(split("root", "horizontal", [g("a"), g("b"), g("c")]));
    expect(isRightmostColumn(getTree(), "c")).toBe(true);
    expect(isRightmostColumn(getTree(), "b")).toBe(false);
    expect(isRightmostColumn(getTree(), "a")).toBe(false);
  });

  it("右侧的兄弟被隐藏 → 剩下那个算最右", () => {
    setTree(split("root", "horizontal", [g("a"), g("b"), g("c", { visibility: "hidden" })]));
    expect(isRightmostColumn(getTree(), "b")).toBe(true);
  });

  it("嵌套：纵向列里、该列本身是最右列 → 里面的组也算最右", () => {
    setTree(split("root", "horizontal", [g("a"), split("col2", "vertical", [g("x"), g("y")])]));
    expect(isRightmostColumn(getTree(), "x")).toBe(true);
    expect(isRightmostColumn(getTree(), "y")).toBe(true);
  });

  it("纯纵向堆叠（从没经过横向分割）→ 没有「右侧」概念", () => {
    setTree(split("root", "vertical", [g("a"), g("b")]));
    expect(isRightmostColumn(getTree(), "b")).toBe(false);
  });

  it("根就是单个组 → false（左右都贴）", () => {
    setTree(g("solo"));
    expect(isRightmostColumn(getTree(), "solo")).toBe(false);
  });
});

describe("resolveCollapsedView — 这一帧是否按折叠渲染", () => {
  it("未折叠 → 永远 false（展开态没有「临时收起」的概念）", () => {
    expect(resolveCollapsedView({ visibility: "expanded", hoverExpand: false, hoverOpen: false })).toBe(false);
    expect(resolveCollapsedView({ visibility: undefined, hoverExpand: true, hoverOpen: true })).toBe(false);
  });

  it("折叠且未开 hoverExpand → true（悬停无效）", () => {
    expect(resolveCollapsedView({ visibility: "collapsed", hoverExpand: false, hoverOpen: false })).toBe(true);
    expect(resolveCollapsedView({ visibility: "collapsed", hoverExpand: false, hoverOpen: true })).toBe(true);
  });

  it("折叠 + 开了 hoverExpand：未悬停仍折叠，悬停时**展开**", () => {
    expect(resolveCollapsedView({ visibility: "collapsed", hoverExpand: true, hoverOpen: false })).toBe(true);
    expect(resolveCollapsedView({ visibility: "collapsed", hoverExpand: true, hoverOpen: true })).toBe(false);
  });

  it("hoverExpand 非 true 的垃圾值不生效", () => {
    expect(resolveCollapsedView({ visibility: "collapsed", hoverExpand: undefined, hoverOpen: true })).toBe(true);
  });
});

describe("hoverExpand —— 折叠组悬停展开", () => {
  const g = (extra: Record<string, unknown> = {}): TabGroup => ({
    type: "group", id: "hc", visibility: "collapsed", activeTabId: "a",
    tabs: [tab("sk-a", "a"), tab("sk-b", "b")], ...extra,
  });
  const wrap = (grp: TabGroup): LayoutNode =>
    ({ type: "split", id: "root", direction: "vertical", sizes: [50, 50],
       children: [grp, { type: "group", id: "sb", tabs: [tab("sk-b", "s1")], activeTabId: "s1" }] });

  it("未开启：静态渲染是折叠条（内容隐藏但保持挂载）", () => {
    setTree(wrap(g()));
    const html = render();
    expect(html).toContain('data-collapsed-strip="horizontal"');
    // 折叠不卸载内容 —— 展开时同一 DOM 节点直接可见（用户实测要求）
    expect(html).toContain("CONTENT_SK-A");
    expect(html).toMatch(/data-group-id="hc"[\s\S]*?data-tab-content="true" style="[^"]*display:none/);
  });

  it("开启 hoverExpand：静态渲染仍是折叠态（悬停是运行时交互）", () => {
    setTree(wrap(g({ hoverExpand: true })));
    const html = render();
    expect(html).toContain('data-collapsed-strip="horizontal"');
    expect(html).toContain("CONTENT_SK-A");
    expect(html).toMatch(/data-group-id="hc"[\s\S]*?data-tab-content="true" style="[^"]*display:none/);
  });

  it("持久化：序列化 → 反序列化保留；关闭时删字段", () => {
    setTree(wrap(g({ hoverExpand: true })));
    const saved: any = serializeLayout();
    expect(saved.tree.children[0].hoverExpand).toBe(true);
    const back = deserializeLayout(JSON.parse(JSON.stringify(saved)));
    expect((back.tree as any).children[0].hoverExpand).toBe(true);

    setGroupHoverExpand("hc", false);
    expect("hoverExpand" in findGroup(getTree(), "hc")!).toBe(false);
  });

  it("非 true 的垃圾值不开启", () => {
    const bad = {
      version: 2,
      tree: { type: "group", id: "g", activeTabId: "a", hoverExpand: "yes",
        tabs: [{ id: "a", panelId: "sk-a", title: "a" }] },
      floatingPanels: [], tauriWindows: [],
    };
    const back = deserializeLayout(bad);
    expect("hoverExpand" in (back.tree as any)).toBe(false);
  });
});

describe("autoExpandOnUpdate —— 面板更新时自动展开、5 秒后收回", () => {
  const mkCollapsed = (extra: Record<string, unknown> = {}): TabGroup => ({
    type: "group", id: "ag", visibility: "collapsed", activeTabId: "a1", ...extra,
    tabs: [tab("sk-a", "a1"), tab("sk-b", "a2")],
  });
  const wrap = (grp: TabGroup): LayoutNode =>
    ({ type: "split", id: "root", direction: "vertical", sizes: [50, 50],
       children: [grp, { type: "group", id: "sib", tabs: [tab("sk-b", "s1")], activeTabId: "s1" }] });

  it("开启 + 折叠：更新时展开并激活该标签，返回 true", () => {
    setTree(wrap(mkCollapsed({ autoExpandOnUpdate: true })));
    expect(handlePanelDataUpdate("sk-b")).toBe(true);
    const g = findGroup(getTree(), "ag")!;
    expect(g.visibility ?? "expanded").toBe("expanded");
    expect(g.activeTabId).toBe("a2");   // sk-b 对应的标签
    cancelAutoCollapse("ag");
  });

  it("未开启：不处理", () => {
    setTree(wrap(mkCollapsed()));
    expect(handlePanelDataUpdate("sk-b")).toBe(false);
    expect(findGroup(getTree(), "ag")!.visibility).toBe("collapsed");
  });

  it("已展开：不处理（不该强行把用户切到别的标签）", () => {
    setTree(wrap(mkCollapsed({ autoExpandOnUpdate: true, visibility: "expanded" })));
    expect(handlePanelDataUpdate("sk-b")).toBe(false);
  });

  it("自动展开时发一条「数据有变动，预览 5 秒」提示（success 级才进 Toast）", () => {
    setTree(wrap(mkCollapsed({ autoExpandOnUpdate: true })));
    const before = getStatusMessages().length;
    expect(handlePanelDataUpdate("sk-b")).toBe(true);
    const added = getStatusMessages().slice(before);
    expect(added).toHaveLength(1);
    expect(added[0].text).toContain("预览 5 秒");
    expect(added[0].text).toContain("sk-b");     // 面板标题
    expect(added[0].level).toBe("success");      // info 只进历史、不弹 Toast
    cancelAutoCollapse("ag");
  });

  it("不处理的情况（已展开 / 未开启）不发提示", () => {
    setTree(wrap(mkCollapsed({ autoExpandOnUpdate: true, visibility: "expanded" })));
    let before = getStatusMessages().length;
    handlePanelDataUpdate("sk-b");
    expect(getStatusMessages().length).toBe(before);

    setTree(wrap(mkCollapsed()));
    before = getStatusMessages().length;
    handlePanelDataUpdate("sk-b");
    expect(getStatusMessages().length).toBe(before);
  });

  it("树里没有该面板：不处理", () => {
    setTree(wrap(mkCollapsed({ autoExpandOnUpdate: true })));
    expect(handlePanelDataUpdate("no-such-panel")).toBe(false);
  });

  it("5 秒后自动收回（假计时器）", async () => {
    vi.useFakeTimers();
    try {
      setTree(wrap(mkCollapsed({ autoExpandOnUpdate: true })));
      handlePanelDataUpdate("sk-b");
      expect(findGroup(getTree(), "ag")!.visibility ?? "expanded").toBe("expanded");

      vi.advanceTimersByTime(AUTO_COLLAPSE_DELAY_MS - 1);
      expect(findGroup(getTree(), "ag")!.visibility ?? "expanded").toBe("expanded");

      vi.advanceTimersByTime(1);
      expect(findGroup(getTree(), "ag")!.visibility).toBe("collapsed");
    } finally {
      vi.useRealTimers();
    }
  });

  it("用户手动折叠/展开会取消待执行的自动收回", () => {
    vi.useFakeTimers();
    try {
      setTree(wrap(mkCollapsed({ autoExpandOnUpdate: true })));
      handlePanelDataUpdate("sk-b");
      // 用户自己收起（此时是展开态 → toggle 变折叠）
      toggleGroupCollapse("ag");
      expect(findGroup(getTree(), "ag")!.visibility).toBe("collapsed");

      // 再手动展开，计时器已取消 → 5 秒后不该被强制收起
      toggleGroupCollapse("ag");
      vi.advanceTimersByTime(AUTO_COLLAPSE_DELAY_MS);
      expect(findGroup(getTree(), "ag")!.visibility ?? "expanded").toBe("expanded");
    } finally {
      vi.useRealTimers();
    }
  });

  it("期间用户把组**隐藏**了：5 秒后不得把它变回折叠条（那会让隐藏的面板重新出现）", () => {
    vi.useFakeTimers();
    try {
      setTree(wrap(mkCollapsed({ autoExpandOnUpdate: true })));
      handlePanelDataUpdate("sk-b");
      expect(findGroup(getTree(), "ag")!.visibility ?? "expanded").toBe("expanded");

      hideGroup("ag");   // 用户彻底隐藏该组（不是折叠）
      expect(findGroup(getTree(), "ag")!.visibility).toBe("hidden");

      vi.advanceTimersByTime(AUTO_COLLAPSE_DELAY_MS);
      // 保持 hidden —— 定时器只在「仍然展开着」时才收起
      expect(findGroup(getTree(), "ag")!.visibility).toBe("hidden");
    } finally {
      vi.useRealTimers();
    }
  });

  it("持久化：往返保留；关闭时删字段", () => {
    setTree(wrap(mkCollapsed({ autoExpandOnUpdate: true })));
    const saved: any = serializeLayout();
    expect(saved.tree.children[0].autoExpandOnUpdate).toBe(true);
    const back = deserializeLayout(JSON.parse(JSON.stringify(saved)));
    expect((back.tree as any).children[0].autoExpandOnUpdate).toBe(true);

    setGroupAutoExpandOnUpdate("ag", false);
    expect("autoExpandOnUpdate" in findGroup(getTree(), "ag")!).toBe(false);
  });

  it("标签右键菜单里有该开关，开启后带 ✓", () => {
    setTree(wrap(mkCollapsed()));
    const before = buildTabMenu("ag", findGroup(getTree(), "ag")!.tabs[0]);
    const item = before.find((i) => (i.label ?? "").includes("面板更新时自动展开"))!;
    expect(item).toBeDefined();
    expect(item.label!.startsWith("  ")).toBe(true);

    item.action?.();
    const after = buildTabMenu("ag", findGroup(getTree(), "ag")!.tabs[0]);
    expect(after.find((i) => (i.label ?? "").includes("面板更新时自动展开"))!.label!.startsWith("✓ ")).toBe(true);
  });

  // ── Ticket 21：命中复合子标签时切到对应 activeChildId ──
  const mkCompound = (activeChildId: string): TabGroup => ({
    type: "group", id: "cg", visibility: "collapsed", activeTabId: "cmp",
    autoExpandOnUpdate: true,
    tabs: [{
      id: "cmp", panelId: "", title: "复合标签",
      children: [tab("sk-a", "c-a"), tab("sk-b", "c-b")],
      activeChildId,
    }],
  });
  const wrapCompound = (activeChildId: string): LayoutNode =>
    ({ type: "split", id: "root", direction: "vertical", sizes: [50, 50],
       children: [mkCompound(activeChildId),
                  { type: "group", id: "sib", tabs: [tab("sk-a", "s1")], activeTabId: "s1" }] });
  const activeChildOf = (): string | null | undefined =>
    findGroup(getTree(), "cg")!.tabs[0].activeChildId;

  it("复合子标签：命中的不是当前 activeChildId 子项 → 展开 + activeChildId 切到命中子项", () => {
    setTree(wrapCompound("c-a"));
    expect(handlePanelDataUpdate("sk-b")).toBe(true);
    const g = findGroup(getTree(), "cg")!;
    expect(g.visibility ?? "expanded").toBe("expanded");
    expect(g.activeTabId).toBe("cmp");
    expect(activeChildOf()).toBe("c-b");
    cancelAutoCollapse("cg");
  });

  it("复合子标签：命中就是当前 activeChildId → 同样展开、activeChildId 不变", () => {
    setTree(wrapCompound("c-b"));
    expect(handlePanelDataUpdate("sk-b")).toBe(true);
    const g = findGroup(getTree(), "cg")!;
    expect(g.visibility ?? "expanded").toBe("expanded");
    expect(g.activeTabId).toBe("cmp");
    expect(activeChildOf()).toBe("c-b");
    cancelAutoCollapse("cg");
  });

  // ── Ticket 22：命中内部布局的折叠组时把外层标签也激活 ──
  const mkOuter = (outerActiveId: string): LayoutNode => ({
    type: "group", id: "outer", tabs: [
      tab("sk-a", "other-tab"),
      {
        ...tab("sk-a", "host-tab"),
        layout: {
          type: "split", id: "inner-root", direction: "horizontal", sizes: [50, 50],
          children: [
            { type: "group", id: "ig-top", tabs: [tab("sk-b", "in-top")], activeTabId: "in-top" },
            { type: "group", id: "ig-bottom", visibility: "collapsed", autoExpandOnUpdate: true,
              tabs: [tab("sk-a", "in-a"), tab("sk-b", "in-b")], activeTabId: "in-a" },
          ],
        },
      },
    ],
    activeTabId: outerActiveId,
  });

  it("内部布局命中 + 外层标签未激活 → 外层切到 host-tab 且内层折叠组展开", () => {
    setTree(mkOuter("other-tab"));
    expect(handlePanelDataUpdate("sk-b")).toBe(true);
    expect(findGroup(getTree(), "outer")!.activeTabId).toBe("host-tab");
    const ig = findGroup(getTree(), "ig-bottom")!;
    expect(ig.visibility ?? "expanded").toBe("expanded");
    expect(ig.activeTabId).toBe("in-b");
    cancelAutoCollapse("ig-bottom");
  });

  it("内部布局命中 + 外层标签已在 host-tab → 行为不变（不回归）", () => {
    setTree(mkOuter("host-tab"));
    expect(handlePanelDataUpdate("sk-b")).toBe(true);
    expect(findGroup(getTree(), "outer")!.activeTabId).toBe("host-tab");
    const ig = findGroup(getTree(), "ig-bottom")!;
    expect(ig.visibility ?? "expanded").toBe("expanded");
    expect(ig.activeTabId).toBe("in-b");
    cancelAutoCollapse("ig-bottom");
  });
});

describe("悬停展开要还原「正常分配尺寸」而不是撑满", () => {
  const collapsedInVertical = (): LayoutNode => ({
    type: "split", id: "root-hv", direction: "vertical", sizes: [40, 60],
    children: [
      {
        type: "group", id: "hv", visibility: "collapsed", hoverExpand: true, activeTabId: "a",
        tabs: [tab("sk-a", "a"), tab("sk-b", "b")],
      },
      { type: "group", id: "sib", tabs: [tab("sk-b", "s1")], activeTabId: "s1" },
    ],
  });

  const wrapperStyleOf = (gid: string): string => {
    const html = render();
    const m = html.match(new RegExp(`data-group-id="${gid}"`));
    if (!m || m.index === undefined) return "";
    // 往左找最近的父 div 的 style（wrapper 在组外层）
    const before = html.slice(0, m.index);
    const lastDiv = before.lastIndexOf("<div style=\"");
    return html.slice(lastDiv, m.index);
  };

  it("未悬停：外层 wrapper 是 flex:0 0 auto（折叠列尺寸），组渲染成条", () => {
    vi.stubGlobal("window", globalThis);
    setTree(collapsedInVertical());
    setHoverOpenGroup(null);
    const html = render();
    expect(html).toContain('data-collapsed-strip="horizontal"');
    // 内容保持挂载、只是藏着 —— 悬停展开时不用重新挂载
    expect(html).toContain("CONTENT_SK-A");
    expect(html).toMatch(/data-group-id="hv"[\s\S]*?data-tab-content="true" style="[^"]*display:none/);
  });

  it("悬停：wrapper 拿回该列的比例（0 1 40%），组渲染出内容", () => {
    vi.stubGlobal("window", globalThis);
    setTree(collapsedInVertical());
    setHoverOpenGroup("hv");
    try {
      const html = render();
      expect(html).not.toContain('data-collapsed-strip="horizontal"');
      expect(html).toContain("CONTENT_SK-A");
      // wrapper 的 flex 应为按比例的 0 1 40%
      expect(html).toMatch(/flex:0 1 40\.0%/);
    } finally {
      setHoverOpenGroup(null);
    }
  });

  it("悬停的组不参与空间吸收（它只要自己的比例）；相邻兄弟吸收折叠空间", () => {
    vi.stubGlobal("window", globalThis);
    setTree(collapsedInVertical());
    setHoverOpenGroup("hv");
    try {
      const html = render();
      // 兄弟是折叠组的相邻兄弟 → 吸收（grow 权重 = 折叠组尺寸 40），基础比例仍 60%
      expect(html).toMatch(/flex:40\.0 1 60\.0%/);
      // 悬停展开的组 wrapper 只拿回自己的比例，不带 grow
      expect(html).toMatch(/flex:0 1 40\.0%/);
    } finally {
      setHoverOpenGroup(null);
    }
  });
});

describe("默认 tabs 风格的复合子标签条：图标走 iconFor 而不是字面字符串（票 08 / 2026-12-18）", () => {
  // 复合组展开的「子标签条」里 `{ct.icon && <span>{ct.icon}</span>}` 直接把 IconKey
  // 渲染成文字 → DOM 出现字面量 `<span>plan</span>` / `<span>files</span>`。
  // activity 分支（同文件）与浮窗都用 iconFor()，只有默认 tabs 分支漏了。
  const compound = (): TabInstance => ({
    id: "cmp-icon", panelId: "", title: "compound",
    children: [
      { id: "c-plan", panelId: "sk-a", title: "子计划", icon: "plan" },
      { id: "c-files", panelId: "sk-b", title: "子文件", icon: "files" },
    ],
    activeChildId: "c-plan",
  });

  it("复合子标签条里出现 SVG 图标（含 <svg），不是字面量图标键文本", () => {
    const { tree } = outerTree([compound()], "cmp-icon");
    setTree(tree);
    const html = render();
    // 定位到子标签条（data-compound-bar）那一段，只看它
    const barStart = html.indexOf("data-compound-bar");
    expect(barStart).toBeGreaterThan(-1);
    const bar = html.slice(barStart);
    expect(bar).toContain("<svg");
    // 图标键不再作为独立文本节点出现（`<span>plan</span>` / `<span>files</span>`）
    expect(bar).not.toContain("<span>plan</span>");
    expect(bar).not.toContain("<span>files</span>");
    // 标题文本保留
    expect(bar).toContain("子计划");
    expect(bar).toContain("子文件");
  });

  it("`iconFor` 产物在子标签条里：icon 键为未知值时也不渲染字面量（回退 default 图标）", () => {
    const c: TabInstance = {
      id: "cmp-unknown", panelId: "", title: "compound",
      children: [{ id: "c-x", panelId: "sk-a", title: "未知图标", icon: "not-an-icon" as any }],
      activeChildId: "c-x",
    };
    const { tree } = outerTree([c], "cmp-unknown");
    setTree(tree);
    const html = render();
    const bar = html.slice(html.indexOf("data-compound-bar"));
    expect(bar).not.toContain("<span>not-an-icon</span>");
    expect(bar).toContain("<svg"); // 回退到 default 图标
    expect(bar).toContain("未知图标");
  });
});
