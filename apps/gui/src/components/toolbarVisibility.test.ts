// @vitest-environment happy-dom
//
// 票 24：工具栏「切换右侧面板」按钮的激活态（isVisible）。
//
// 旧实现：findParentSplit(getTree(), LAYOUT_GROUP_IDS.chatSplit) → chat-split 在三套
// 预设里都不在树里 → 返回 null → `if (!parent) return true` → 按钮永远高亮；
// 而且隐藏右栏后也不变灰（它问的是不存在的 chat-split 的父级槽位）。
//
// 新实现：先经 resolveRightPanelGroup() 解析为树里实际 id（default/dense →
// chat-messages-group，chat → editor-area 或消息所在的内部组），再走父 split 槽位 /
// 自身 visibility 判据；解析不到 → false。

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { isVisible } from "./Toolbar";
import { LAYOUT_GROUP_IDS } from "../stores/layoutAnchors";
import {
  resetLayout, applyLayoutPreset, getTree, findGroup, setTree, toggleRightPanel,
} from "../stores/layoutStore";
import type { LayoutNode } from "../types/layout";

beforeEach(() => {
  resetLayout();
});
afterEach(() => {
  resetLayout();
});

describe("Toolbar isVisible — 右侧面板按钮（chatSplit 语义 id）", () => {
  it("default 预设：chatSplit → true（解析到 chat-messages-group）", () => {
    applyLayoutPreset("default");
    expect(isVisible(LAYOUT_GROUP_IDS.chatSplit)).toBe(true);
  });

  it("chat 预设：chatSplit → true（经 editor-area）", () => {
    applyLayoutPreset("chat");
    expect(isVisible(LAYOUT_GROUP_IDS.chatSplit)).toBe(true);
  });

  it("default 预设：隐藏 chat-messages-group 后 → false（按钮不再恒高亮）", () => {
    applyLayoutPreset("default");
    expect(isVisible(LAYOUT_GROUP_IDS.chatSplit)).toBe(true);

    toggleRightPanel(); // 隐藏右栏
    expect(findGroup(getTree(), "chat-messages-group")?.visibility).toBe("hidden");
    expect(isVisible(LAYOUT_GROUP_IDS.chatSplit)).toBe(false);

    toggleRightPanel(); // 恢复
    expect(isVisible(LAYOUT_GROUP_IDS.chatSplit)).toBe(true);
  });

  it("chat 预设：隐藏 editor-area 后 → false；恢复后 → true", () => {
    applyLayoutPreset("chat");
    expect(isVisible(LAYOUT_GROUP_IDS.chatSplit)).toBe(true);

    toggleRightPanel(); // chat 预设下目标 = editor-area
    expect(findGroup(getTree(), "editor-area")?.visibility).toBe("hidden");
    expect(isVisible(LAYOUT_GROUP_IDS.chatSplit)).toBe(false);

    toggleRightPanel();
    expect(isVisible(LAYOUT_GROUP_IDS.chatSplit)).toBe(true);
  });

  it("树里没有 chat-messages 面板 → 解析为 null → false", () => {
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
    expect(isVisible(LAYOUT_GROUP_IDS.chatSplit)).toBe(false);
  });
});