// ── layoutStore — Tab 自带布局：创建 / 解散 / 最后一组保护 ──
// Ticket 4。只断言外部可观察的行为：树形状、拒绝时树不变、状态提示。

import { beforeEach, describe, it, expect } from "vitest";
import {
  resetLayout, getTree, setTree, findGroup,
  createTabLayout, dissolveTabLayout, getTabLayoutTabCount,
  canCreateTabLayout, getTabLayoutCandidates, isTabInsideLayout,
  removeTab, closeGroup,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";
import { getStatusMessages, clearStatusMessages } from "./statusMsgStore";
import type { LayoutNode, TabGroup, TabInstance, SplitNode } from "../types/layout";

const GID = "sidebar-left";

function ensurePanels() {
  const defs: [string, string][] = [
    ["sessions", "会话"], ["files", "文件"], ["plan", "计划"],
    ["quick-prompts", "快捷提示"], ["system-panel", "系统面板"],
  ];
  for (const [id, title] of defs) {
    if (!getPanel(id)) {
      registerPanel({ id, title, icon: "default", defaultView: "main", views: [{ id: "main", title, render: () => null }] });
    }
  }
}

/** 单组树，用于创建/解散的核心行为 */
function makeTree(tabs: TabInstance[], activeTabId?: string): void {
  const group: TabGroup = {
    type: "group",
    id: GID,
    tabs,
    activeTabId: activeTabId ?? tabs[0]?.id ?? null,
  };
  setTree(group);
}

function tab(id: string, panelId: string, extra: Partial<TabInstance> = {}): TabInstance {
  return { id, panelId, title: getPanel(panelId)?.title ?? panelId, icon: getPanel(panelId)?.icon ?? "default", ...extra };
}

function getGroup(): TabGroup {
  return findGroup(getTree(), GID)!;
}

function getTab(id: string): TabInstance {
  const t = getGroup().tabs.find((x) => x.id === id);
  if (!t) throw new Error(`tab ${id} missing`);
  return t;
}

function flatten(node: LayoutNode): LayoutNode[] {
  const out: LayoutNode[] = [node];
  if (node.type === "split") for (const c of node.children) out.push(...flatten(c));
  else for (const t of node.tabs) if (t.layout) out.push(...flatten(t.layout));
  return out;
}

beforeEach(() => {
  resetLayout();
  ensurePanels();
  clearStatusMessages();
  registerPanel({ id: "sys-x", title: "系统", icon: "default", defaultView: "main", userManaged: false, views: [{ id: "main", title: "系统", render: () => null }] });
});

describe("createTabLayout — 创建", () => {
  it("水平 split 两半：左=原面板所在组，右=新面板组，sizes [50,50]", () => {
    makeTree([tab("t-sessions", "sessions")]);
    expect(createTabLayout(GID, "t-sessions", "files")).toBe(true);

    const t = getTab("t-sessions");
    expect(t.layout).toBeDefined();
    const root = t.layout!;
    expect(root.type).toBe("split");
    const split = root as SplitNode;
    expect(split.direction).toBe("horizontal");
    expect(split.sizes).toEqual([50, 50]);
    expect(split.children).toHaveLength(2);

    const [left, right] = split.children as TabGroup[];
    expect(left.type).toBe("group");
    expect(right.type).toBe("group");
    // 左 = 原面板（同一 tab 实例，保持活跃标签）
    expect(left.tabs.map((x) => x.panelId)).toEqual(["sessions"]);
    expect(left.tabs[0].id).toBe("t-sessions");
    expect(right.tabs.map((x) => x.panelId)).toEqual(["files"]);
    // 新组是空组，活动 tab 为新面板
    const newTab = right.tabs[0];
    expect(right.activeTabId).toBe(newTab.id);
    expect(left.activeTabId).toBe("t-sessions");

    // 组 id 全局唯一，且不是外层组
    expect(left.id).not.toBe(GID);
    expect(right.id).not.toBe(GID);
    expect(left.id).not.toBe(right.id);
  });

  it("拒绝：复合标签（children）不能创建 —— 复合与 layout 互斥", () => {
    const compound = tab("t-compound", "chat-input", {
      children: [tab("c1", "chat-input"), tab("c2", "terminal")],
      activeChildId: "c1",
    });
    makeTree([compound]);
    const before = getTree();
    expect(createTabLayout(GID, "t-compound", "files")).toBe(false);
    expect(getTree()).toBe(before);
    expect(getTab("t-compound").layout).toBeUndefined();
  });

  it("拒绝：标签已在内部布局里（只做一层嵌套）", () => {
    makeTree([tab("t-sessions", "sessions")]);
    createTabLayout(GID, "t-sessions", "files");
    const innerGroupId = ((getTab("t-sessions").layout as SplitNode).children[0] as TabGroup).id;
    const before = getTree();
    expect(createTabLayout(innerGroupId, "t-sessions", "plan")).toBe(false);
    expect(getTree()).toBe(before);
  });

  it("拒绝：目标面板就是该标签本身", () => {
    makeTree([tab("t-sessions", "sessions")]);
    const before = getTree();
    expect(createTabLayout(GID, "t-sessions", "sessions")).toBe(false);
    expect(getTree()).toBe(before);
  });

  it("拒绝：不存在的标签或未注册面板", () => {
    makeTree([tab("t-sessions", "sessions")]);
    const before = getTree();
    expect(createTabLayout(GID, "t-missing", "files")).toBe(false);
    expect(createTabLayout(GID, "t-sessions", "not-a-panel")).toBe(false);
    expect(getTree()).toBe(before);
  });

  it("canCreateTabLayout：普通外层标签 true；复合 / 内部布局标签 false", () => {
    makeTree([
      tab("t-compound", "chat-input", { children: [tab("c1", "chat-input"), tab("c2", "terminal")], activeChildId: "c1" }),
      tab("t-sessions", "sessions"),
    ]);
    expect(canCreateTabLayout(GID, "t-compound")).toBe(false);
    expect(canCreateTabLayout(GID, "t-sessions")).toBe(true);
    createTabLayout(GID, "t-sessions", "files");
    expect(canCreateTabLayout(GID, "t-sessions")).toBe(false);
  });
});

describe("候选面板列表", () => {
  it("列出用户可管理、且未在该标签里的面板", () => {
    const p1 = tab("t-sessions", "sessions");
    makeTree([p1]);
    const ids = getTabLayoutCandidates(GID, "t-sessions").map((p) => p.id);
    expect(ids).toContain("files");
    expect(ids).toContain("plan");
    // 自己所在的面板排除
    expect(ids).not.toContain("sessions");
    // 系统面板（userManaged=false）排除
    registerPanel({ id: "sys-x", title: "系统", icon: "default", defaultView: "main", userManaged: false, views: [{ id: "main", title: "系统", render: () => null }] });
    expect(getTabLayoutCandidates(GID, "t-sessions").map((p) => p.id)).not.toContain("sys-x");
  });

  it("面板已在同一组的其它标签里 → 仍算候选（每个标签独立）", () => {
    makeTree([tab("t-sessions", "sessions"), tab("t-files", "files")]);
    const ids = getTabLayoutCandidates(GID, "t-sessions").map((p) => p.id);
    expect(ids).toContain("files");
  });

  it("复合标签 / 内部布局里的标签 → 无候选（不出现在菜单）", () => {
    makeTree([
      tab("t-compound", "chat-input", { children: [tab("c1", "chat-input"), tab("c2", "terminal")], activeChildId: "c1" }),
      tab("t-sessions", "sessions"),
    ]);
    expect(getTabLayoutCandidates(GID, "t-compound")).toEqual([]);
    createTabLayout(GID, "t-sessions", "files");
    const innerGroupId = ((getSingleLayout("t-sessions") as SplitNode).children[0] as TabGroup).id;
    expect(getTabLayoutCandidates(innerGroupId, "t-sessions")).toEqual([]);
  });
});

describe("isTabInsideLayout", () => {
  it("外层标签 → false；内部布局里的标签 → true", () => {
    makeTree([tab("t-sessions", "sessions"), tab("t-files", "files")]);
    expect(isTabInsideLayout("t-sessions")).toBe(false);
    createTabLayout(GID, "t-sessions", "files");
    const innerGroupId = ((getSingleLayout("t-sessions") as SplitNode).children[1] as TabGroup).id;
    const innerTabId = ((getSingleLayout("t-sessions") as SplitNode).children[1] as TabGroup).tabs[0].id;
    // 外层标签仍是外层（原标签被移进内部布局后与外层同 id —— 外层优先）
    expect(isTabInsideLayout("t-sessions")).toBe(false);
    // 右组的新标签 id 唯一 → 只在内部布局里
    expect(isTabInsideLayout(innerTabId)).toBe(true);
    expect(innerGroupId).toBeTruthy();
  });
});

describe("dissolveTabLayout — 解散", () => {
  it("清掉 layout，panelId/title/icon 取当前活动的内部面板", () => {
    makeTree([tab("t-sessions", "sessions")]);
    createTabLayout(GID, "t-sessions", "files");
    const layout = getSingleLayout("t-sessions") as SplitNode;
    const right = layout.children[1] as TabGroup;
    const filesTab = right.tabs[0];
    right.activeTabId = filesTab.id;

    expect(dissolveTabLayout(GID, "t-sessions")).toBe(true);
    const t = getTab("t-sessions");
    expect(t.layout).toBeUndefined();
    expect(t.panelId).toBe("files");
    expect(t.title).toBe(getPanel("files")!.title);
    expect(t.icon).toBe(getPanel("files")!.icon);
    // 标签仍在原组，且是活动标签（原组只有它）
    expect(getGroup().tabs.map((x) => x.id)).toEqual(["t-sessions"]);
  });

  it("活动面板是右侧新面板（默认）时保留它", () => {
    makeTree([tab("t-sessions", "sessions")]);
    createTabLayout(GID, "t-sessions", "files");
    expect(dissolveTabLayout(GID, "t-sessions")).toBe(true);
    expect(getTab("t-sessions").panelId).toBe("files");
  });

  it("没有 layout 的标签 → 无操作 false", () => {
    makeTree([tab("t-sessions", "sessions")]);
    const before = getTree();
    expect(dissolveTabLayout(GID, "t-sessions")).toBe(false);
    expect(getTree()).toBe(before);
    dissolveTabLayout(GID, "t-missing");
  });
});

describe("getTabLayoutTabCount — 最后一组保护", () => {
  it("统计内部布局所有组的标签数（含嵌套重复计）", () => {
    makeTree([tab("t-sessions", "sessions")]);
    expect(getTabLayoutTabCount(GID, "t-sessions")).toBe(0);
    createTabLayout(GID, "t-sessions", "files");
    // 左组 1 + 右组 1
    expect(getTabLayoutTabCount(GID, "t-sessions")).toBe(2);
  });

  it("内部布局最后一个标签被关闭 → 拒绝 + 状态提示，树不变", () => {
    makeTree([tab("t-sessions", "sessions")]);
    createTabLayout(GID, "t-sessions", "files");
    // 拆掉左组 —— 内部布局只剩右组一个标签（split 收起为单组）
    const left = (getSingleLayout("t-sessions") as SplitNode).children[0] as TabGroup;
    closeGroup(left.id);
    const right = getSingleLayout("t-sessions") as TabGroup;
    const ids = flatten(getTree()).map((n) => n.id).join(",");
    const before = getTree();
    removeTab(right.id, right.tabs[0].id);
    expect(getTree()).toBe(before);
    expect(flatten(getTree()).map((n) => n.id).join(",")).toBe(ids);
    expect(getStatusMessages().some((m) => /最后一个/.test(m.text))).toBe(true);
  });

  it("内部布局有其它标签时，关闭其中一个合法", () => {
    makeTree([tab("t-sessions", "sessions")]);
    createTabLayout(GID, "t-sessions", "files");
    const layout = getSingleLayout("t-sessions") as SplitNode;
    const right = layout.children[1] as TabGroup;
    removeTab(right.id, right.tabs[0].id);
    expect(getTabLayoutTabCount(GID, "t-sessions")).toBe(1);
  });

  it("closeGroup 关掉内部布局唯一的组 → 拒绝 + 提示", () => {
    makeTree([tab("t-sessions", "sessions")]);
    createTabLayout(GID, "t-sessions", "files");
    const layout = getSingleLayout("t-sessions") as SplitNode;
    // 先拆掉左组 → 内部布局只剩右组（只剩一个非空组）→ 再关就被拒绝
    const left = layout.children[0] as TabGroup;
    closeGroup(left.id);
    const sole = getSingleLayout("t-sessions") as TabGroup;
    const before = getTree();
    closeGroup(sole.id);
    expect(getTree()).toBe(before);
    expect(getStatusMessages().some((m) => /最后一个/.test(m.text))).toBe(true);
    // 反过来：先关右组（合法，左组还有标签）
    makeTree([tab("t-sessions", "sessions")]);
    createTabLayout(GID, "t-sessions", "files");
    const l2 = (getSingleLayout("t-sessions") as SplitNode).children[0] as TabGroup;
    closeGroup(l2.id);
    expect(getTabLayoutTabCount(GID, "t-sessions")).toBe(1);
  });

  it("外层组只有最后一个标签 → 不受保护（保持现状）", () => {
    makeTree([tab("t-sessions", "sessions")]);
    removeTab(GID, "t-sessions");
    expect(getGroup().tabs).toEqual([]);
  });

  // ── 票 04：「最后一个内部标签」保护只拦内部布局里的组，不拦外层标签 ──
  it("外层标签带单标签内部布局 → removeTab 能正常移除整个外层标签（不被最后标签保护拦）", () => {
    makeTree([tab("t-sessions", "sessions")]);
    createTabLayout(GID, "t-sessions", "files");
    // 拆掉左组 → 内部布局只剩右组 1 个标签
    const left = (getSingleLayout("t-sessions") as SplitNode).children[0] as TabGroup;
    closeGroup(left.id);
    expect(getTabLayoutTabCount(GID, "t-sessions")).toBe(1);

    // 外层标签（连带内部布局）整块拿掉 —— 不该被拦截
    const before = getTree();
    removeTab(GID, "t-sessions");
    expect(getTree()).not.toBe(before);
    expect(getGroup().tabs.find((t) => t.id === "t-sessions")).toBeUndefined();
    // 拒绝提示一次都没出
    expect(getStatusMessages().some((m) => /最后一个/.test(m.text))).toBe(false);
  });

  it("内部布局只剩 1 个内层标签 → removeTab 仍被拦截、树不变、有提示", () => {
    makeTree([tab("t-sessions", "sessions"), tab("t-other", "plan")]);
    createTabLayout(GID, "t-sessions", "files");
    const left = (getSingleLayout("t-sessions") as SplitNode).children[0] as TabGroup;
    closeGroup(left.id);
    const sole = getSingleLayout("t-sessions") as TabGroup;
    expect(sole.tabs).toHaveLength(1);

    const before = getTree();
    removeTab(sole.id, sole.tabs[0].id);
    expect(getTree()).toBe(before);
    expect(getStatusMessages().some((m) => /最后一个/.test(m.text))).toBe(true);
  });
});

/** 读取标签的 layout（测试辅助，避免非空断言的重复样板） */
function getSingleLayout(tabId: string): LayoutNode {
  const l = getTab(tabId).layout;
  if (!l) throw new Error(`tab ${tabId} has no layout`);
  return l;
}
