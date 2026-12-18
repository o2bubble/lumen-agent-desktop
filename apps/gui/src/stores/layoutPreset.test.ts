// ── 布局预设注册表 — 每个预设必须能构建出可序列化/反序列化的合法布局树 ──
// 预设替代旧的「恢复默认布局」：从预设里选一套面板排布（默认/聊天为主/信息密度最高）。

import { beforeEach, describe, it, expect } from "vitest";
import { resetLayout, LAYOUT_PRESETS, applyLayoutPreset, getLayoutPreset, serializeLayout, deserializeLayout, getTree, findGroup, findParentSplit, togglePanelInTree, toggleRightPanel, resolveRightPanelGroup, setTree } from "./layoutStore";
import type { LayoutNode } from "../types/layout";
import { registerPanel } from "./panelRegistry";

// togglePanelInTree 以 registry 里存在该面板为前提
registerPanel({
  id: "chat-input", title: "输入", icon: "input", defaultView: "main",
  views: [{ id: "main", title: "输入", render: () => null }],
});

beforeEach(() => {
  resetLayout();
});

/** 收集树上所有 group id + tab 的 panelId */
function collectGroups(node: any): string[] {
  if (node.type === "group") {
    return [node.id, ...(node.tabs || []).map((t: any) => t.panelId)];
  }
  return (node.children || []).flatMap(collectGroups);
}

describe("layout presets", () => {
  it("registers 3 presets: default / chat / dense", () => {
    expect(LAYOUT_PRESETS.map((p) => p.id)).toEqual(["default", "chat", "dense"]);
  });

  it("each preset build() round-trips serialize → deserialize without throwing", () => {
    for (const p of LAYOUT_PRESETS) {
      resetLayout();
      applyLayoutPreset(p.id);
      const data = serializeLayout() as any;
      expect(() => deserializeLayout(data)).not.toThrow();
    }
  });

  it("default preset（2026-12-09 三列）：左栏图标栏 + 中栏编辑器/底部输入 + 右栏聊天组", () => {
    applyLayoutPreset("default");
    const root = getTree() as any;
    expect(root.children).toHaveLength(3);
    expect(root.sizes).toEqual([19, 51, 30]);

    const left = root.children[0];
    expect(left.id).toBe("sidebar-left");
    expect(left.tabStyle).toBe("activity");
    expect(left.tabs.map((t: any) => t.panelId)).toEqual(
      ["sessions", "files", "workers", "plugin-market", "quick-prompts", "skills"],
    );

    const center = root.children[1];
    expect(center.id).toBe("center-column");
    expect(center.sizes).toEqual([65, 35]);
    expect(center.children[0].id).toBe("editor-area");
    expect(center.children[0].tabs.map((t: any) => t.panelId)).toEqual(
      ["super-desktop", "editor", "notes"],
    );
    expect(center.children[1].id).toBe("bottom-panel");
    expect(center.children[1].tabStyle).toBe("activity-bottom");
    expect(center.children[1].tabs.map((t: any) => t.panelId)).toEqual(["chat-input", "terminal"]);

    const right = root.children[2];
    expect(right.id).toBe("chat-messages-group");
    expect(right.tabStyle).toBe("activity-right");
    expect(right.tabs.map((t: any) => t.panelId)).toEqual(["chat-messages", "plan", "subagents"]);

    // 不再有 chat-split / chat-input-group 包装
    const groups = collectGroups(getTree());
    expect(groups).not.toContain("chat-split");
    expect(groups).not.toContain("chat-input-group");
  });

  it("default preset：关掉输入区再打开，落回底部面板而不是侧边栏", () => {
    applyLayoutPreset("default");
    togglePanelInTree("chat-input");            // 关
    expect(findGroup(getTree(), "bottom-panel")?.tabs.map((t) => t.panelId)).not.toContain("chat-input");
    togglePanelInTree("chat-input");            // 再开
    expect(findGroup(getTree(), "bottom-panel")?.tabs.map((t) => t.panelId)).toContain("chat-input");
  });

  it("default preset：切换右栏命令工作（树里没有 chat-split 时兜底到 chat-messages-group）", () => {
    applyLayoutPreset("default");
    toggleRightPanel();
    expect(findGroup(getTree(), "chat-messages-group")?.visibility).toBe("hidden");
    toggleRightPanel();
    expect(findGroup(getTree(), "chat-messages-group")?.visibility ?? "expanded").toBe("expanded");
  });

  it("chat preset（纯聊天）：左栏收成图标条；聊天标签占中央且自带内部布局；输入区在底部", () => {
    applyLayoutPreset("chat");
    const root = getTree() as any;
    expect(root.children).toHaveLength(2);

    // 左列：整列折叠 + 图标条（悬停展开）
    const sidebarColumn = root.children[0];
    expect(sidebarColumn.id).toBe("sidebar-column");
    expect(sidebarColumn.visibility).toBe("collapsed");
    const sidebarLeft = sidebarColumn.children[0];
    expect(sidebarLeft.id).toBe("sidebar-left");
    expect(sidebarLeft.tabStyle).toBe("activity");
    expect(sidebarLeft.visibility).toBe("collapsed");
    expect(sidebarLeft.hoverExpand).toBe(true);
    expect(sidebarLeft.tabs.map((t: any) => t.panelId)).toEqual(
      ["sessions", "files", "plugin-market", "workers", "skills"],
    );

    // 中央列：editor-area（聊天标签带内部布局）+ 输入区
    const center = root.children[1];
    expect(center.id).toBe("center-column");
    const editorArea = center.children[0];
    expect(editorArea.id).toBe("editor-area");
    const chatTab = editorArea.tabs.find((t: any) => t.panelId === "chat-messages");
    expect(chatTab?.layout).toBeTruthy();
    const innerBottom = chatTab.layout.children[1];
    expect(innerBottom.visibility).toBe("collapsed");
    expect(innerBottom.hoverExpand).toBe(true);
    expect(innerBottom.autoExpandOnUpdate).toBe(true);
    expect(innerBottom.tabs.map((t: any) => t.panelId)).toEqual(["quick-prompts", "plan", "subagents"]);
    // 上部是消息本体（镜像标签）
    expect(chatTab.layout.children[0].tabs[0].panelId).toBe("chat-messages");

    const bottom = center.children[1];
    expect(bottom.id).toBe("bottom-panel");
    expect(bottom.tabStyle).toBe("activity-bottom");
    expect(bottom.tabs.map((t: any) => t.panelId)).toEqual(["chat-input"]);

    // 不再有独立的右侧聊天列
    const groups = collectGroups(getTree());
    expect(groups).not.toContain("chat-split");
  });

  it("dense preset（2026-12-09 工作区）：左栏收起图标条、中栏编辑器/收起输入区、右栏聊天带内部布局", () => {
    applyLayoutPreset("dense");
    const root = getTree() as any;
    expect(root.sizes).toEqual([21, 46, 33]);

    // 左列整列收起 + 图标条
    const leftCol = root.children[0];
    expect(leftCol.id).toBe("sidebar-column");
    expect(leftCol.visibility).toBe("collapsed");
    const sidebarLeft = leftCol.children[0];
    expect(sidebarLeft.id).toBe("sidebar-left");
    expect(sidebarLeft.visibility).toBe("collapsed");
    expect(sidebarLeft.hoverExpand).toBe(true);
    expect(sidebarLeft.tabs.map((t: any) => t.panelId)).toEqual(
      ["sessions", "files", "plugin-market", "workers", "skills"],
    );

    // 中列：编辑器（含终端）+ 收起的底部输入区
    const center = root.children[1];
    expect(center.id).toBe("center-column");
    expect(center.sizes).toEqual([66, 34]);
    expect(center.children[0].id).toBe("editor-area");
    expect(center.children[0].tabs.map((t: any) => t.panelId)).toEqual(
      ["super-desktop", "editor", "notes", "terminal"],
    );
    const bottom = center.children[1];
    expect(bottom.id).toBe("bottom-panel");
    expect(bottom.visibility).toBe("collapsed");
    expect(bottom.hoverExpand).toBe(true);
    // 用户要求写进预设：输入区数据更新时自动展开（预览 5 秒）
    expect(bottom.autoExpandOnUpdate).toBe(true);
    expect(bottom.tabs.map((t: any) => t.panelId)).toEqual(["chat-input"]);

    // 右列：聊天标签带内部布局（上部消息 + 下部折叠的计划/子代理/快捷提示）
    const right = root.children[2];
    expect(right.id).toBe("chat-messages-group");
    expect(right.tabStyle).toBe("activity-right");
    const chatTab = right.tabs.find((t: any) => t.panelId === "chat-messages");
    expect(chatTab?.layout).toBeTruthy();
    const innerBottom = chatTab.layout.children[1];
    expect(innerBottom.visibility).toBe("collapsed");
    expect(innerBottom.hoverExpand).toBe(true);
    expect(innerBottom.autoExpandOnUpdate).toBe(true);
    expect(innerBottom.tabs.map((t: any) => t.panelId)).toEqual(["quick-prompts", "plan", "subagents"]);

    // 当时的 sidebar-bottom 空组已清理，不进预设
    const groups = collectGroups(getTree());
    expect(groups).not.toContain("quick-prompts-panel");
    expect(groups).not.toContain("plan-panel");
  });

  it("unknown preset id is rejected", () => {
    expect(applyLayoutPreset("nope")).toBe(false);
    expect(getLayoutPreset("nope")).toBeUndefined();
  });
});

// ── 票 24：chat 预设下「切换右侧面板」不能 no-op（旧兜底硬编码 chat-messages-group）──────
describe("resolveRightPanelGroup + toggleRightPanel — 预设无关的右栏目标", () => {
  /** 快照某组在树里的 visibility（缺省 = expanded） */
  const vis = (groupId: string) => findGroup(getTree(), groupId)?.visibility ?? "expanded";

  it("default 预设：解析为 chat-messages-group；toggleRightPanel 两次来回", () => {
    applyLayoutPreset("default");
    expect(resolveRightPanelGroup()).toBe("chat-messages-group");
    expect(vis("chat-messages-group")).toBe("expanded");

    toggleRightPanel();
    expect(vis("chat-messages-group")).toBe("hidden");

    toggleRightPanel();
    expect(vis("chat-messages-group")).toBe("expanded");
  });

  it("dense 预设：解析为 chat-messages-group；toggleRightPanel 两次来回", () => {
    applyLayoutPreset("dense");
    expect(resolveRightPanelGroup()).toBe("chat-messages-group");
    expect(vis("chat-messages-group")).toBe("expanded");

    toggleRightPanel();
    expect(vis("chat-messages-group")).toBe("hidden");

    toggleRightPanel();
    expect(vis("chat-messages-group")).toBe("expanded");
  });

  it("chat 预设：树里没有 chat-split / chat-messages-group，解析到消息区所在的 editor-area", () => {
    applyLayoutPreset("chat");
    // 前提：旧逻辑的两个目标都不存在（否则本票无从谈起）
    expect(findGroup(getTree(), "chat-split")).toBeNull();
    expect(findGroup(getTree(), "chat-messages-group")).toBeNull();
    expect(findParentSplit(getTree(), "chat-split")).toBeNull();

    expect(resolveRightPanelGroup()).toBe("editor-area");
    expect(findGroup(getTree(), "editor-area")).toBeTruthy();

    // 第一次 → notebook 组 hidden，且父 split 槽位被收回（树确实变了）
    const before = structuredClone(getTree());
    toggleRightPanel();
    expect(vis("editor-area")).toBe("hidden");
    expect(getTree()).not.toEqual(before);

    // 第二次 → 恢复
    toggleRightPanel();
    expect(vis("editor-area")).toBe("expanded");
  });

  it("不含 chat-messages 的自定义树：解析为 null，toggleRightPanel 不抛、不改树", () => {
    const custom: LayoutNode = {
      type: "split",
      id: "root",
      direction: "horizontal",
      sizes: [50, 50],
      children: [
        {
          type: "group",
          id: "notes-group",
          tabs: [{ id: "t-notes", panelId: "notes", title: "Notes", icon: "notes" }],
          activeTabId: "t-notes",
        },
        {
          type: "group",
          id: "editor-group",
          tabs: [{ id: "t-editor", panelId: "editor", title: "Editor", icon: "editor" }],
          activeTabId: "t-editor",
        },
      ],
    };
    setTree(custom);

    expect(resolveRightPanelGroup()).toBeNull();
    const snapshot = structuredClone(getTree());
    expect(() => toggleRightPanel()).not.toThrow();
    expect(getTree()).toEqual(snapshot);
  });
});
