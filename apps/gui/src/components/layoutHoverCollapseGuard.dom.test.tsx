// @vitest-environment happy-dom
//
// 悬停展开的收回：1.5s 宽限期 + 「正在交互」不收回（2026-12-17 用户要求）。
//
// 现场（用户实测）：在悬停展开的会话面板里
//   · 右键点会话 → 弹出右键菜单（ContextMenu 渲染在 App 根，不在组的 DOM 里）
//   · 或点「编辑消息…」→ 弹出会话消息编辑对话框（渲染在组的子树里）
// 只要指针一离开组 DOM（移到菜单 / 对话框），旧逻辑立即 setHoverOpenGroup(null)
// → 面板收回 → 对话框跟着 display:none 一起被藏掉 →「正在用的东西自己没了」。
//
// 新语义：
//   1. 指针离开后**不立即**收回，等 HOVER_COLLAPSE_DELAY_MS（1500ms）宽限期；
//   2. 到点时若「有交互进行中」→ 继续等（每 500ms 重查）：
//        · 右键菜单开着（peekCtxMenu() 非空，或 [data-ctx-menu] 存在）
//        · 模态对话框开着（[data-modal-root] 存在）
//        · 焦点仍在组的 DOM 里
//   3. 交互结束后再给一个完整宽限期，然后才收回。

import { describe, it, expect, beforeEach, beforeAll, afterEach, vi } from "vitest";
import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import LayoutRenderer, {
  HOVER_EXPAND_DELAY_MS, HOVER_COLLAPSE_DELAY_MS, HOVER_COLLAPSE_RECHECK_MS, setHoverOpenGroup,
  setHoverPinnedGroup, setHoverFocusGroup, clearHoverSuppression, cancelHoverCollapse,
} from "./LayoutRenderer";
import { registerPanel } from "../stores/panelRegistry";
import { setTree, resetLayout, findGroup, getTree } from "../stores/layoutStore";
import { showCtxMenu, hideCtxMenu } from "./ContextMenu";
import type { LayoutNode, TabGroup, TabInstance } from "../types/layout";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  registerPanel({
    id: "hcg-panel", title: "hcg-panel", icon: "default", defaultView: "main",
    views: [{ id: "main", title: "x", render: () => React.createElement("div", { "data-test-content": "" }, "C") }],
  });
  registerPanel({
    id: "hcg-sib", title: "hcg-sib", icon: "default", defaultView: "main",
    views: [{ id: "main", title: "x", render: () => React.createElement("span", null, "SIB") }],
  });
});

const tab = (panelId: string, id: string): TabInstance => ({ id, panelId, title: id, icon: "default" });

/** 会话面板的缩影：横向根 → 侧边栏列(已连带收起) → activity 组(折叠 + 悬停展开) → 内容。 */
const userLikeTree = (): LayoutNode => ({
  type: "split", id: "root", direction: "horizontal", sizes: [20, 80],
  children: [
    {
      type: "split", id: "sidebar-column", direction: "vertical", sizes: [100],
      visibility: "collapsed",
      children: [
        {
          type: "group", id: "sidebar-left", tabStyle: "activity",
          visibility: "collapsed", hoverExpand: true,
          activeTabId: "t1", tabs: [tab("hcg-panel", "t1")],
        } as TabGroup,
      ],
    },
    { type: "group", id: "center", activeTabId: "tc", tabs: [tab("hcg-sib", "tc")] },
  ],
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  resetLayout();
  hideCtxMenu();
  cancelHoverCollapse();
  setHoverOpenGroup(null);
  setHoverPinnedGroup(null);
  setHoverFocusGroup(null);
  clearHoverSuppression("sidebar-left");
  vi.useFakeTimers();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  hideCtxMenu();
  document.querySelectorAll("[data-modal-root]").forEach((el) => el.remove());
  cancelHoverCollapse();
  setHoverOpenGroup(null);
  setHoverPinnedGroup(null);
  setHoverFocusGroup(null);
  vi.useRealTimers();
});

const groupEl = () => container.querySelector('[data-group-id="sidebar-left"]') as HTMLElement | null;
/** 挂鼠标监听的折叠列 wrapper（flex 为 0 0 auto 的那个） */
function columnWrapper(): HTMLElement {
  let el: HTMLElement | null = groupEl()!.parentElement;
  while (el && el !== container) {
    if ((el.style?.flex ?? "").startsWith("0 0 auto")) return el;
    el = el.parentElement;
  }
  throw new Error("no wrapper");
}
function fireOver(el: Element) {
  act(() => { el.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, cancelable: true })); });
}
function fireOut(el: Element) {
  act(() => {
    el.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, cancelable: true, relatedTarget: document.body }));
  });
}
const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

function openByHover() {
  act(() => setTree(userLikeTree()));
  act(() => { root.render(<LayoutRenderer />); });
  const wrapper = columnWrapper();
  const target = wrapper.firstElementChild ?? wrapper;
  fireOver(target);
  advance(HOVER_EXPAND_DELAY_MS);
  return { wrapper, target };
}

describe("悬停收回：1.5 秒宽限期", () => {
  it("指针离开后 1500ms 内仍展开；期满才收回", () => {
    const { target } = openByHover();
    expect(groupEl()!.hasAttribute("data-collapsed-strip")).toBe(false);

    fireOut(target);
    advance(HOVER_COLLAPSE_DELAY_MS - 1);
    expect(groupEl()!.hasAttribute("data-collapsed-strip")).toBe(false); // 还在宽限期

    advance(1);
    expect(groupEl()!.hasAttribute("data-collapsed-strip")).toBe(true);  // 期满收回
  });

  it("宽限期内指针回到组内 → 取消收回（不会闪）", () => {
    const { target } = openByHover();
    fireOut(target);
    advance(800);
    fireOver(target);
    advance(HOVER_COLLAPSE_DELAY_MS * 2);
    expect(groupEl()!.hasAttribute("data-collapsed-strip")).toBe(false);
  });
});

describe("悬停收回：交互进行中不收回", () => {
  it("右键菜单开着（peekCtxMenu 非空）→ 推迟收回；关掉菜单 → 再等一个宽限期才收", () => {
    const { target } = openByHover();
    fireOut(target);

    // 用户在面板里右键 → 菜单渲染在 App 根（不在组内）
    act(() => { showCtxMenu(100, 100, [{ label: "编辑消息…" }]); });
    advance(HOVER_COLLAPSE_DELAY_MS + 2000);
    expect(groupEl()!.hasAttribute("data-collapsed-strip")).toBe(false); // 菜单开着，不收

    // 用户选完 / 关掉菜单 → 下一次重查（≤500ms）发现阻塞解除 → 重新给一个完整宽限期
    act(() => { hideCtxMenu(); });
    advance(HOVER_COLLAPSE_RECHECK_MS);
    advance(HOVER_COLLAPSE_DELAY_MS - 1);
    expect(groupEl()!.hasAttribute("data-collapsed-strip")).toBe(false); // 完整宽限期内仍在
    advance(1);
    expect(groupEl()!.hasAttribute("data-collapsed-strip")).toBe(true);
  });

  it("模态对话框开着（[data-modal-root]）→ 推迟收回；对话框关掉 → 宽限期后收回", () => {
    const { target } = openByHover();
    fireOut(target);

    const modal = document.createElement("div");
    modal.setAttribute("data-modal-root", "");
    document.body.appendChild(modal);

    advance(HOVER_COLLAPSE_DELAY_MS + 3000);
    expect(groupEl()!.hasAttribute("data-collapsed-strip")).toBe(false); // 对话框开着，不收

    modal.remove();
    advance(HOVER_COLLAPSE_RECHECK_MS);
    advance(HOVER_COLLAPSE_DELAY_MS - 1);
    expect(groupEl()!.hasAttribute("data-collapsed-strip")).toBe(false);
    advance(1);
    expect(groupEl()!.hasAttribute("data-collapsed-strip")).toBe(true);
  });

  it("对话框挂在组的子树里也不受影响（旧实现会被 display:none 连坐藏掉）", () => {
    const { target } = openByHover();
    fireOut(target);
    const modal = document.createElement("div");
    modal.setAttribute("data-modal-root", "");
    groupEl()!.appendChild(modal);

    advance(HOVER_COLLAPSE_DELAY_MS + 3000);
    // 组仍展开 → 子树里的对话框仍可见
    expect(groupEl()!.hasAttribute("data-collapsed-strip")).toBe(false);
    modal.remove();
    advance(HOVER_COLLAPSE_RECHECK_MS + HOVER_COLLAPSE_DELAY_MS);
    expect(groupEl()!.hasAttribute("data-collapsed-strip")).toBe(true);
  });

  it("焦点在组的 DOM 里（输入框被点中）→ 不收回；失焦后宽限期收回", () => {
    const { target } = openByHover();
    const input = document.createElement("input");
    groupEl()!.appendChild(input);
    act(() => { input.focus(); });

    fireOut(target);
    advance(HOVER_COLLAPSE_DELAY_MS * 3);
    expect(groupEl()!.hasAttribute("data-collapsed-strip")).toBe(false);

    act(() => { input.blur(); });
    advance(HOVER_COLLAPSE_RECHECK_MS + HOVER_COLLAPSE_DELAY_MS);
    expect(groupEl()!.hasAttribute("data-collapsed-strip")).toBe(true);
  });
});