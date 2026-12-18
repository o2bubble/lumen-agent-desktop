// ── Ticket 6：激活路径 + 标题镜像 ──
//
// findPanelLocation 命中内部布局时要带「属于哪个外层标签/外层组」；
// activatePanel / openPanelInTree / togglePanelInTree / isPanelOpenInTree
// 经由它自动获得「先切到外层标签、再激活内层」的能力。
// 标题镜像：带 layout 的标签，其 panelId/title/icon 跟随当前活动的内部面板。

import { describe, it, expect, beforeEach } from "vitest";
import {
  resetLayout, getTree, setTree, serializeLayout, restoreLayout, findGroup,
  findPanelLocation, activatePanel, openPanelInTree, togglePanelInTree, isPanelOpenInTree,
  setActiveTab, toggleGroupHidden, refreshAllTitles,
} from "./layoutStore";
import type { LayoutNode, TabInstance, TabGroup } from "../types/layout";
import { registerPanel } from "./panelRegistry";

const mk = (id: string) => ({
  id,
  title: id,
  icon: "default" as const,
  defaultView: "main",
  views: [{ id: "main", title: id, render: () => null }],
});

beforeEach(() => {
  resetLayout();
  for (const p of ["sessions", "notes", "terminal", "sk-outer", "sk-left", "sk-right"]) registerPanel(mk(p));
});

const tab = (panelId: string, id = `tab-${panelId}-x`): TabInstance => ({ id, panelId, title: panelId, icon: "default" });

// 用箭头函数（const）而非 function 声明：function 会被提升，而 `group.tabs` 这类
// 属性访问落在同一块里 —— 两者混用时「哪个 group」在体内外可能指向不同东西。
const group = (id: string, tabs: TabInstance[], activeTabId: string | null = tabs[0]?.id ?? null): TabGroup =>
  ({ type: "group", id, tabs, activeTabId });
const split = (id: string, children: LayoutNode[]): LayoutNode =>
  ({ type: "split", id, direction: "horizontal", children, sizes: children.map(() => 100 / children.length) });

/** 外层组 op-g 里两个标签：tab-A（自带内部布局，左 sk-left / 右 sk-right）+ tab-B（普通），默认激活 tab-B。 */
function outerTreeTwoTabs(): LayoutNode {
  const layoutTab: TabInstance = {
    ...tab("sk-outer", "tab-A"),
    // 这些用例验证「跟随活动内层面板」这条**可选项**；默认已改为跟随自身面板
    titleSource: "active",
    layout: split("inner-split", [
      group("inner-a", [tab("sk-left", "in-a")], "in-a"),
      group("inner-b", [tab("sk-right", "in-b")], "in-b"),
    ]),
  };
  return split("root", [group("op-g", [layoutTab, tab("notes", "tab-B")], "tab-B")]);
}

describe("findPanelLocation 带外层标签信息", () => {
  it("命中内部布局时返回外层标签与外层组", () => {
    setTree(outerTreeTwoTabs());
    const loc = findPanelLocation("sk-right");
    expect(loc).toMatchObject({
      where: "tree",
      groupId: "inner-b",
      tabId: "in-b",
      outerTabId: "tab-A",
      outerGroupId: "op-g",
    });
    expect(typeof (loc as any).onReveal).toBe("function");
  });

  it("外层面板（不在任何内部布局）不带外层标签字段", () => {
    setTree(outerTreeTwoTabs());
    const loc: any = findPanelLocation("notes");
    expect(loc).toMatchObject({ where: "tree", groupId: "op-g", tabId: "tab-B" });
    expect("outerTabId" in loc).toBe(false);
  });

  it("隐藏内层某个组不影响同布局里其它组：sk-left 仍算打开、sk-right 算隐藏", () => {
    setTree(outerTreeTwoTabs());
    toggleGroupHidden("inner-b");
    expect(findPanelLocation("sk-right")?.hidden).toBe(true);  // 它自己在被隐藏的组里
    expect(findPanelLocation("sk-left")?.hidden).toBe(false);  // 同外层标签，内层组未隐藏
  });

  it("外层组被隐藏 → 内部命中算隐藏", () => {
    setTree(outerTreeTwoTabs());
    toggleGroupHidden("op-g");
    expect(findPanelLocation("sk-left")?.hidden).toBe(true);
  });

  it("onReveal：展开外层组、切到外层标签、激活内层组与标签", () => {
    setTree(outerTreeTwoTabs());
    toggleGroupHidden("op-g");
    const loc = findPanelLocation("sk-right")!;
    expect(loc.where).toBe("tree");
    if (loc.where === "tree") loc.onReveal?.();

    const g = findGroup(getTree(), "op-g")!;
    expect(g.visibility).toBeUndefined();   // 外层组已展开
    expect(g.activeTabId).toBe("tab-A");    // 外层切到带布局的标签
    expect(findGroup(getTree(), "inner-b")?.activeTabId).toBe("in-b"); // 内层切到目标
  });

  it("onReveal：外层标签布局根收起为单组时也能激活内层", () => {
    const only: TabInstance = {
      ...tab("sk-outer", "tab-A"),
      layout: group("solo-inner", [tab("sk-left", "in-a"), tab("sk-right", "in-b")], "in-a"),
    };
    setTree(split("root", [group("op-g", [only, tab("notes", "tab-B")], "tab-B")]));
    const loc = findPanelLocation("sk-right")!;
    if (loc.where === "tree") loc.onReveal?.();
    expect(findGroup(getTree(), "op-g")?.activeTabId).toBe("tab-A");
    expect(findGroup(getTree(), "solo-inner")?.activeTabId).toBe("in-b");
  });

  it("serializeLayout 不写出 onReveal（函数不是持久化数据）", () => {
    setTree(outerTreeTwoTabs());
    findPanelLocation("sk-right");
    expect(JSON.stringify(serializeLayout())).not.toContain("onReveal");
  });
});

describe("激活路径：面板下拉 / 聊天引用走同一路径", () => {
  it("activatePanel：命中内部面板 → 外层标签切过去、内层切到目标", () => {
    setTree(outerTreeTwoTabs());
    expect(activatePanel("sk-left")).toBe(true);
    expect(findGroup(getTree(), "op-g")?.activeTabId).toBe("tab-A");
    expect(findGroup(getTree(), "inner-a")?.activeTabId).toBe("in-a");
  });

  it("openPanelInTree：命中内部面板 → 同上，且不另开一份", () => {
    setTree(outerTreeTwoTabs());
    expect(openPanelInTree("sk-right")).toBe(true);
    const g = findGroup(getTree(), "op-g")!;
    expect(g.tabs.filter((t) => t.panelId === "sk-right")).toHaveLength(0);
    expect(g.activeTabId).toBe("tab-A");
    expect(findGroup(getTree(), "inner-b")?.activeTabId).toBe("in-b");
  });

  it("isPanelOpenInTree：内部面板算打开", () => {
    setTree(outerTreeTwoTabs());
    expect(isPanelOpenInTree("sk-right")).toBe(true);
    expect(isPanelOpenInTree("sk-left")).toBe(true);
    expect(isPanelOpenInTree("no-such")).toBe(false);
  });

  it("togglePanelInTree：内部面板已打开 → 从内层移除（不是再开一份），且不把用户切走", () => {
    const layoutTab: TabInstance = {
      ...tab("sk-outer", "tab-A"),
      layout: split("inner-split", [
        group("inner-a", [tab("sk-left", "in-a"), tab("sk-right", "in-b")], "in-a"),
        group("inner-b2", [tab("notes", "in-n")]),
      ]),
    };
    setTree(split("root", [group("op-g", [layoutTab, tab("terminal", "tab-B")], "tab-B")]));
    expect(togglePanelInTree("sk-right")).toBe(true);
    // 从内层移除
    expect(findGroup(getTree(), "inner-a")?.tabs.map((t) => t.panelId)).toEqual(["sk-left"]);
    // 外层没有多开、活动标签没被切走（用户原本停在 tab-B）
    expect(findGroup(getTree(), "op-g")?.tabs.map((t) => t.panelId)).not.toContain("sk-right");
    expect(findGroup(getTree(), "op-g")?.activeTabId).toBe("tab-B");
  });

  it("togglePanelInTree：内部面板所在组被隐藏 → 激活（走同一条路径，含切到外层标签）", () => {
    setTree(outerTreeTwoTabs());
    toggleGroupHidden("inner-b");
    expect(togglePanelInTree("sk-right")).toBe(true);
    expect(findGroup(getTree(), "inner-b")?.visibility).toBeUndefined();
    expect(findGroup(getTree(), "op-g")?.activeTabId).toBe("tab-A");
    expect(findGroup(getTree(), "inner-b")?.activeTabId).toBe("in-b");
  });

  it("onReveal：内部布局命中 + 复合子标签 → 内层组 activeTabId 切到复合父标签，activeChildId 切到目标子项（票 26）", () => {
    // 外层组 op-g：tab-A（带内部布局）+ tab-B（普通），活动 tab-B。
    // 内层组 inner-c：t-other（活动）+ 复合 cmp[plan(c1), files(c2)]。
    const innerGroup: TabGroup = {
      type: "group", id: "inner-c", activeTabId: "t-other",
      tabs: [
        tab("notes", "t-other"),
        {
          id: "cmp", panelId: "", title: "Group", icon: "compoundGroup",
          children: [
            { id: "c1", panelId: "plan", title: "Plan", icon: "plan" },
            { id: "c2", panelId: "files", title: "Files", icon: "files" },
          ],
          activeChildId: "c1",
        } as TabInstance,
      ],
    };
    const layoutTab: TabInstance = { ...tab("sk-outer", "tab-A"), layout: innerGroup };
    setTree(split("root", [group("op-g", [layoutTab, tab("terminal", "tab-B")], "tab-B")]));

    // 先用 onReveal 直接验：内层组要切到 cmp + c2（修复前只 setActiveChild，activeTabId 还是 t-other）
    const loc = findPanelLocation("files")!;
    expect(loc).toMatchObject({ where: "tree", groupId: "inner-c", tabId: "cmp", childTabId: "c2" });
    if (loc.where === "tree") loc.onReveal?.();
    let inner = findGroup(getTree(), "inner-c")!;
    expect(inner.activeTabId).toBe("cmp");
    expect(inner.tabs.find((t) => t.id === "cmp")!.activeChildId).toBe("c2");
    expect(findGroup(getTree(), "op-g")?.activeTabId).toBe("tab-A");

    // 复位后用 activatePanel 走同一条路径（activateLocation → onReveal）
    setTree(split("root", [
      group("op-g", [{ ...tab("sk-outer", "tab-A"), layout: innerGroup }, tab("terminal", "tab-B")], "tab-B"),
    ]));
    expect(activatePanel("files")).toBe(true);
    inner = findGroup(getTree(), "inner-c")!;
    expect(inner.activeTabId).toBe("cmp");
    expect(inner.tabs.find((t) => t.id === "cmp")!.activeChildId).toBe("c2");
    expect(findGroup(getTree(), "op-g")?.activeTabId).toBe("tab-A");
  });
});

describe("标题镜像：带 layout 的标签跟随当前活动的内部面板", () => {
  it("restore 后带布局标签的 title/icon 来自活动内部面板，panelId 保持原值", () => {
    const data = {
      version: 2,
      tree: {
        type: "group", id: "op-g",
        tabs: [{
          id: "tab-A", panelId: "stale", title: "Stale", icon: "files" as const,
          titleSource: "active",
          layout: split("inner-split", [
            group("inner-a", [tab("sk-left", "in-a")]),
            group("inner-b", [tab("sk-right", "in-b")]),
          ]),
        }],
        activeTabId: "tab-A",
      },
      floatingPanels: [], tauriWindows: [],
    };
    restoreLayout(data);
    const t = findGroup(getTree(), "op-g")!.tabs[0];
    // title/icon 走镜像（跨组判据：「最后一个非空子节点」的活动标签 → sk-right）
    expect(t.title).toBe("sk-right");
    expect(t.icon).toBe("default");
    // **panelId 不镜像**：它是标识。镜像它会让「按 panelId 找」先命中外层标签，
    // 内层面板永远定位不到（见 mirrorInnerMeta 注释）。
    expect(t.panelId).toBe("stale");
  });

  it("镜像不改变 layout 自身内容", () => {
    setTree(outerTreeTwoTabs());
    const before = JSON.parse(JSON.stringify(findGroup(getTree(), "op-g")!.tabs[0].layout));
    refreshAllTitles();
    const after = findGroup(getTree(), "op-g")!.tabs[0].layout;
    expect(JSON.parse(JSON.stringify(after))).toEqual(before);
  });

  it("panelId 不镜像：按内部活动面板找，命中的是内层（带 outerTabId）", () => {
    // 这是本项目最容易踩的一个坑：镜像 panelId 会让外层标签与内层面板同 id，
    // 于是前序遍历先命中外层、永远进不到内层。断言「不镜像」后语义恢复正确。
    setTree(outerTreeTwoTabs());
    setActiveTab("op-g", "tab-A"); // 外层切到带布局的标签
    refreshAllTitles();
    const outer = findGroup(getTree(), "op-g")!.tabs[0];
    expect(outer.panelId).toBe("sk-outer"); // ← 不镜像
    expect(outer.title).toBe("sk-right");   // ← 只镜像展示字段

    const loc = findPanelLocation("sk-right")!;
    expect(loc.where).toBe("tree");
    if (loc.where === "tree") {
      // 命中内层组，并带上外层标签信息 —— 激活时先切外层、再落内层
      expect(loc.groupId).toBe("inner-b");
      expect(loc.outerTabId).toBe("tab-A");
      expect(loc.outerGroupId).toBe("op-g");
    }
  });

  it("镜像后未命中外层时仍能下钻到内部：镜像目标先被隐藏时才命中内部（带 outerTabId）", () => {
    // 构造反例：把「外层镜像 panelId」所属的外层标签从树里拿掉以后，剩下的是内部那份。
    // 这里用一个**只**在内部存在、外层没有对应标签的树验证下钻与 outerTabId 都正确。
    const only: TabInstance = {
      ...tab("sk-outer", "tab-A"),
      // 外层 panelId 故意不镜像（保持 sk-outer）—— 模拟「尚未刷新」的中间态
      layout: split("inner-split", [
        group("inner-a", [tab("sk-left", "in-a")]),
        group("inner-b", [tab("sk-right", "in-b")]),
      ]),
    };
    setTree(split("root", [group("op-g", [only], "tab-A")]));
    const loc = findPanelLocation("sk-right")!;
    expect(loc.where).toBe("tree");
    if (loc.where === "tree") {
      expect(loc.groupId).toBe("inner-b");
      expect(loc.outerTabId).toBe("tab-A");
      expect(loc.hidden).toBe(false);
    }
  });

  it("序列化结果里 title 镜像、panelId 保持原值（降级渲染按原面板）", () => {
    setTree(outerTreeTwoTabs());
    const saved: any = serializeLayout();
    const outerTab = saved.tree.children[0].tabs[0];
    expect(outerTab.id).toBe("tab-A");
    expect(outerTab.panelId).toBe("sk-outer"); // 标识不镜像
    expect(outerTab.title).toBe("sk-right");   // 展示镜像
    expect(outerTab.layout).toBeTruthy();
  });

  it("切换内部活动标签后 title 镜像跟着变（panelId 仍不动）", () => {
    setTree(split("root", [group("op-g", [{
      ...tab("sk-outer", "tab-A"),
      titleSource: "active",   // 本用例验证「跟随活动内层」可选项
      layout: split("inner-s", [
        group("ga", [tab("sk-left", "x1")]),
        group("gb", [tab("notes", "x2"), tab("sk-right", "x3")], "x2"),
      ]),
    }])]));
    refreshAllTitles();
    expect(findGroup(getTree(), "op-g")!.tabs[0].title).toBe("notes");
    setActiveTab("gb", "x3"); // sk-right
    refreshAllTitles();
    expect(findGroup(getTree(), "op-g")!.tabs[0].title).toBe("sk-right");
    expect(findGroup(getTree(), "op-g")!.tabs[0].panelId).toBe("sk-outer");
  });

  it("运行时切换内部活动标签，外层 title 立刻跟着变（无需重新 refreshAllTitles）", () => {
    setTree(split("root", [group("op-g", [{
      ...tab("sk-outer", "tab-A"),
      titleSource: "active",   // 本用例验证「跟随活动内层」可选项
      layout: split("inner-s", [
        group("ga", [tab("sk-left", "x1")]),
        group("gb", [tab("notes", "x2"), tab("sk-right", "x3")], "x2"),
      ]),
    }])]));
    refreshAllTitles();
    const titleOf = () => findGroup(getTree(), "op-g")!.tabs[0].title;
    const idOf = () => findGroup(getTree(), "op-g")!.tabs[0].panelId;
    expect(titleOf()).toBe("notes");   // 启发式：最后一个非空组的活动标签

    setActiveTab("gb", "x3");          // 只在内部组上切活跃标签 —— 不调用 refreshAllTitles
    expect(titleOf()).toBe("sk-right"); // 外层 title 立刻跟上
    expect(idOf()).toBe("sk-outer");    // panelId 始终不动
  });

  it("单面板标签不因镜像改变 panelId", () => {
    setTree(outerTreeTwoTabs());
    refreshAllTitles();
    expect(findGroup(getTree(), "op-g")!.tabs[1].panelId).toBe("notes");
  });
});
