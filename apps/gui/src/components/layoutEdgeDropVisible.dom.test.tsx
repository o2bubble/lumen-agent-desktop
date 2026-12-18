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
import { setTree, resetLayout, ensureGroupVisible, addTab, applyLayoutPreset, findGroup, getTree } from "../stores/layoutStore";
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

// ── 票 23：chat 预设（没有 chat-messages-group）拖到窗口右缘 → 标签不能凭空消失 ──
//
// 现场：chat 预设的右侧消息区在 editor-area 标签的内部布局里，树里没有
// chat-messages-group。旧实现 addTab("chat-messages-group") 静默失败（mapGroup 找不到组）
// 然后 cleanSource 照样删源 → 标签丢了。
// 这里走真实落点路径：在 editor-area 的标签条上 mousedown → mousemove 到窗口右缘
// （isOverRootIndicator 的判定区）→ mouseup → 源组少一个 tab，且新 tab 出现在
// resolveRootEdgeGroup("right") 解析出的目标组里。
describe("root-edge 落点：chat 预设右缘（票 23）", () => {
  const rect = (left: number, top: number, width: number, height: number) => ({
    top, bottom: top + height, left, right: left + width, width, height, x: left, y: top,
    toJSON: () => ({}),
  });

  let origRect: typeof Element.prototype.getBoundingClientRect;

  beforeEach(() => {
    origRect = Element.prototype.getBoundingClientRect;
    // 布局根（.lm-root）铺满 1200×800；其余元素不给矩形（groupRegs 命中不到 → 不会变成组内落点）
    Element.prototype.getBoundingClientRect = function (this: Element) {
      if (this.classList?.contains("lm-root")) return rect(0, 0, 1200, 800) as any;
      return rect(0, 0, 0, 0) as any;
    };
  });

  afterEach(() => {
    Element.prototype.getBoundingClientRect = origRect;
  });

  /** 在指定组的标签条上拖一个标签到窗口右缘中点（right-indicator 判定区）。 */
  function dragTabToRightEdge(groupId: string, tabTitle: string) {
    const groupEl = container.querySelector(`[data-group-id="${groupId}"]`) as HTMLElement | null;
    if (!groupEl) throw new Error(`no group element for ${groupId}`);
    const tabEl = Array.from(groupEl.querySelectorAll("[data-tab-strip] div"))
      .find((d) => (d as HTMLElement).getAttribute("title") === tabTitle) as HTMLElement | undefined;
    if (!tabEl) throw new Error(`no tab element titled ${tabTitle}`);
    const startX = 300, startY = 100;
    // 窗口右缘中点：isOverRootIndicator 的判定区（right 边厚 46px、垂直中心 ±15%）
    const edgeX = 1200 - 12, edgeY = 400;
    act(() => { tabEl.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, clientX: startX, clientY: startY })); });
    act(() => { document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, cancelable: true, clientX: edgeX, clientY: edgeY })); });
    act(() => { document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, clientX: edgeX, clientY: edgeY })); });
  }

  it("chat 预设：把 editor-area 的 notes 标签拖到右缘 → 源组少一个 tab 且新 tab 落在解析后的目标组", () => {
    applyLayoutPreset("chat");
    render();

    // 记录源组（editor-area）拖前状态
    const srcBefore = findGroup(getTree(), "editor-area")!.tabs.map((t) => t.id);
    expect(srcBefore).toContain("tab-notes");

    dragTabToRightEdge("editor-area", "notes");

    const srcAfter = findGroup(getTree(), "editor-area")!.tabs.map((t) => t.id);
    // 源组少了 notes
    expect(srcAfter).not.toContain("tab-notes");
    expect(srcAfter.length).toBe(srcBefore.length - 1);
    // 新 tab 出现在解析出的 target 组里（chat 预设无 chat-messages-group → sidebar-left）
    const target = findGroup(getTree(), "sidebar-left")!;
    expect(target.tabs.some((t) => t.panelId === "notes")).toBe(true);
    // 标签没有凭空消失：whole tree 里 notes 的数目没变（原来 editor-area 1 个 → 现在 sidebar-left 1 个）
    const countNotes = (n: any): number =>
      n.type === "group"
        ? n.tabs.reduce((acc: number, t: any) => acc + (t.panelId === "notes" ? 1 : 0) + (t.layout ? countNotes(t.layout) : 0), 0)
        : n.children.reduce((acc: number, c: any) => acc + countNotes(c), 0);
    expect(countNotes(getTree())).toBe(1);
  });
});
