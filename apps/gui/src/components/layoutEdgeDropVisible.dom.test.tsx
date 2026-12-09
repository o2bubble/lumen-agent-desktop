// @vitest-environment happy-dom
//
// 拖到窗口右边缘（root-edge）→ 落点列在 root 拿 0 尺寸 → 界面看不见（2026-12-09 用户实测）。
//
// 现场：root sizes [25, 75, 0]，第三列里才是 chat-messages-group（hidden + 空）。
// executeDrop 的 root-edge 分支 = ensureGroupVisible(目标组) + addTab。
// 旧实现只修直接父级 → 根第三槽仍 0 → SplitView 按 size<=0 直接 display:none。
//
// 这里走真实落点路径：ensureGroupVisible + addTab 之后，DOM 里该列必须被渲染
//（不是 display:none），内容可见。

import { describe, it, expect, beforeEach, beforeAll, afterEach } from "vitest";
import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import LayoutRenderer from "./LayoutRenderer";
import { registerPanel } from "../stores/panelRegistry";
import { setTree, resetLayout, ensureGroupVisible, addTab } from "../stores/layoutStore";
import type { LayoutNode } from "../types/layout";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  registerPanel({
    id: "chat-messages", title: "chat-messages", icon: "default", defaultView: "main",
    views: [{ id: "main", title: "x", render: () => React.createElement("span", { "data-test-chat": "" }, "CHAT_CONTENT") }],
  });
  registerPanel({
    id: "notes", title: "notes", icon: "default", defaultView: "main",
    views: [{ id: "main", title: "x", render: () => React.createElement("span", null, "NOTES") }],
  });
});

const tab = (panelId: string, id: string) => ({ id, panelId, title: id });

/** 用户现场：第三列 root 槽位 0；目标组 hidden + 空。
 *  （不勾 hoverExpand，避免脱靶到悬停逻辑） */
const zeroWidthRight = (): LayoutNode => ({
  type: "split", id: "root", direction: "horizontal", sizes: [25, 75, 0],
  children: [
    { type: "group", id: "sidebar-left", tabStyle: "activity", tabs: [tab("notes", "s1")], activeTabId: "s1" },
    { type: "group", id: "center", tabs: [tab("notes", "c1")], activeTabId: "c1" },
    {
      type: "split", id: "col", direction: "vertical", sizes: [0, 100],
      children: [
        { type: "group", id: "junk-hidden", visibility: "hidden", tabs: [], activeTabId: null } as any,
        {
          type: "split", id: "mid", direction: "vertical", sizes: [75, 25],
          children: [
            { type: "group", id: "junk-hidden-2", visibility: "hidden", tabs: [], activeTabId: null } as any,
            { type: "group", id: "chat-messages-group", tabStyle: "activity-right", visibility: "hidden", tabs: [], activeTabId: null } as any,
          ],
        },
      ],
    },
  ],
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  resetLayout();
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 400 });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 1200 });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function render() { act(() => { root.render(<LayoutRenderer />); }); }

/** 元素自身及所有祖先都没有 display:none → 真的可见 */
function trulyVisible(el: HTMLElement | null): boolean {
  if (!el) return false;
  for (let cur: HTMLElement | null = el; cur && cur !== container; cur = cur.parentElement) {
    if (cur.style.display === "none") return false;
  }
  return true;
}

describe("root-edge 落点：外层列 0 尺寸时也要把列还原出来", () => {
  it("基线：修复前该列整体 display:none（内容不在可见树上）", () => {
    act(() => setTree(zeroWidthRight()));
    render();
    const g = container.querySelector('[data-group-id="chat-messages-group"]') as HTMLElement | null;
    // 组本身可能因为 hidden 而不渲染；重点在落点后（下一用例）
    expect(trulyVisible(g)).toBe(false);
  });

  it("落点流程（ensureGroupVisible + addTab）后，右列被渲染且内容可见", () => {
    act(() => setTree(zeroWidthRight()));
    render();
    act(() => {
      ensureGroupVisible("chat-messages-group");
      addTab("chat-messages-group", tab("chat-messages", "moved-1"));
    });

    const content = container.querySelector('[data-test-chat]') as HTMLElement | null;
    expect(content).not.toBeNull();
    expect(trulyVisible(content)).toBe(true);

    // 该列在 root 里拿到正宽度（不是 display:none）
    const group = container.querySelector('[data-group-id="chat-messages-group"]') as HTMLElement;
    expect(trulyVisible(group)).toBe(true);
  });
});
