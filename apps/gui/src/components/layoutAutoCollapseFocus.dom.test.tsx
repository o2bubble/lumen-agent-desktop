// @vitest-environment happy-dom
//
// 数据更新自动展开的面板必须 5 秒后收回 —— 即便焦点在组内（2026-12-09 用户实测）。
//
// 现场：dense 布局的底部输入区（activity-bottom, collapsed + hoverExpand +
// autoExpandOnUpdate）。插入文字 →
//   1. CHAT_INSERT_TEXT 的处理器会程序化 `el.focus()` 输入框；
//   2. 桥转发 PANEL_UPDATED → handlePanelDataUpdate 展开面板并起 5 秒定时器；
//   3. 定时器到点看到「焦点在组内」→ 旧实现直接 return，永不收回；
//   4. 即便定时器收了，渲染层的焦点 hold（isGroupHeldOpen）也会把它按展开渲染。
//
// 新语义：「打字不收」只保护**悬停展开**；自动展开的收回承诺（Toast）不可被
// 焦点冻住。isGroupHeldOpen 的焦点保持改为「焦点 + hoverOpen 同时成立」。

import { describe, it, expect, beforeEach, beforeAll, afterEach, vi } from "vitest";
import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import LayoutRenderer, {
  HOVER_EXPAND_DELAY_MS, setHoverOpenGroup, setHoverFocusGroup, setHoverPinnedGroup,
} from "./LayoutRenderer";
import { registerPanel } from "../stores/panelRegistry";
import {
  setTree, resetLayout, findGroup, getTree, handlePanelDataUpdate,
  setGroupAutoExpandOnUpdate, AUTO_COLLAPSE_DELAY_MS, resumePendingAutoCollapse,
} from "../stores/layoutStore";
import type { LayoutNode } from "../types/layout";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  registerPanel({
    id: "chat-input", title: "输入", icon: "input", defaultView: "main",
    views: [{
      id: "main", title: "输入",
      render: () => React.createElement("input", { "data-test-input": "" }),
    }],
  });
  registerPanel({
    id: "notes", title: "笔记", icon: "default", defaultView: "main",
    views: [{ id: "main", title: "x", render: () => React.createElement("span", null, "N") }],
  });
});

const tab = (panelId: string, id: string) => ({ id, panelId, title: id });

/** 用户现场：底部输入区折叠 + 悬停展开 + 更新时自动展开。 */
const tree = (): LayoutNode => ({
  type: "split", id: "root", direction: "vertical", sizes: [70, 30],
  children: [
    { type: "group", id: "editor", tabs: [tab("notes", "e1")], activeTabId: "e1" },
    {
      type: "group", id: "bottom-panel", tabStyle: "activity-bottom",
      visibility: "collapsed", hoverExpand: true, autoExpandOnUpdate: true,
      tabs: [tab("chat-input", "ci1")], activeTabId: "ci1",
    } as any,
  ],
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  resetLayout();
  vi.useFakeTimers();
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 400 });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 800 });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  setHoverOpenGroup(null);
  setHoverFocusGroup(null);
  setHoverPinnedGroup(null);
  vi.useRealTimers();
});

const groupEl = () => container.querySelector('[data-group-id="bottom-panel"]') as HTMLElement | null;
const inputEl = () => container.querySelector("[data-test-input]") as HTMLInputElement | null;
/** 折叠态渲染：整组上有 data-collapsed-strip 标记 */
const renderedCollapsed = () => !!groupEl()?.getAttribute("data-collapsed-strip");

function render() { act(() => { root.render(<LayoutRenderer />); }); }

describe("自动展开的收回不受焦点冻结", () => {
  it("基线：无焦点时 5 秒后收回（树与渲染都是折叠态）", () => {
    act(() => setTree(tree()));
    render();
    act(() => { expect(handlePanelDataUpdate("chat-input")).toBe(true); });
    expect(findGroup(getTree(), "bottom-panel")!.visibility ?? "expanded").toBe("expanded");
    expect(renderedCollapsed()).toBe(false);

    act(() => { vi.advanceTimersByTime(AUTO_COLLAPSE_DELAY_MS); });
    expect(findGroup(getTree(), "bottom-panel")!.visibility).toBe("collapsed");
    expect(renderedCollapsed()).toBe(true);
  });

  it("【用户现场】焦点在组内（插入文字程序化聚焦）→ 仍然 5 秒收回", () => {
    act(() => setTree(tree()));
    render();
    act(() => { handlePanelDataUpdate("chat-input"); });

    // 插入通路会 el.focus()；焦点落进组内
    act(() => { inputEl()!.focus(); });
    expect(document.activeElement).toBe(inputEl());

    act(() => { vi.advanceTimersByTime(AUTO_COLLAPSE_DELAY_MS); });
    expect(findGroup(getTree(), "bottom-panel")!.visibility).toBe("collapsed");
    // 渲染层也不能被焦点 hold 冻在展开态（旧实现这里会失败）
    expect(renderedCollapsed()).toBe(true);
  });

  it("焦点保持不冻住自动展开：悬停预览中聚焦 → hoverOpen 被别处接管 → 数据更新自动展开 → 5 秒仍收回", () => {
    act(() => setTree(tree()));
    render();
    // 悬停预览 → 聚焦输入框（此刻组仍持久折叠，焦点捕获处理器已挂载）
    act(() => { groupEl()!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
    act(() => { vi.advanceTimersByTime(HOVER_EXPAND_DELAY_MS); });
    act(() => { inputEl()!.focus(); });

    // hoverOpen 被「别处」接管（悬停别的 hoverExpand 组时全局只有一个 hoverOpen）
    act(() => { setHoverOpenGroup(null); });

    // 数据更新 → 持久展开 + 5 秒定时器
    act(() => { expect(handlePanelDataUpdate("chat-input")).toBe(true); });
    act(() => { vi.advanceTimersByTime(AUTO_COLLAPSE_DELAY_MS); });
    expect(findGroup(getTree(), "bottom-panel")!.visibility).toBe("collapsed");
    // 旧实现：hoverFocusGroupId 仍在 → isGroupHeldOpen 恒真 → 渲染层冻在展开态
    expect(renderedCollapsed()).toBe(true);
  });

  it("输入框有内容 → 推迟收回；清空 + resume → 重新计时 5 秒后收回", () => {
    act(() => setTree(tree()));
    render();
    act(() => { handlePanelDataUpdate("chat-input"); });

    // 输入框有内容（InputArea 打的标记）
    const marker = document.createElement("div");
    marker.setAttribute("data-chat-input-has-content", "1");
    groupEl()!.appendChild(marker);

    act(() => { vi.advanceTimersByTime(AUTO_COLLAPSE_DELAY_MS); });
    expect(findGroup(getTree(), "bottom-panel")!.visibility ?? "expanded").toBe("expanded");

    // 错过一个轮询刻度后再清空：resume 必须从**清空时刻**重新起算 5 秒
    //（没有 resume 的话，上一轮排好的轮询会在清空后 4 秒就收回 → 下面断言变红）
    act(() => { vi.advanceTimersByTime(1000); });
    act(() => {
      marker.setAttribute("data-chat-input-has-content", "0");
      resumePendingAutoCollapse();
    });
    act(() => { vi.advanceTimersByTime(AUTO_COLLAPSE_DELAY_MS - 1); });
    expect(findGroup(getTree(), "bottom-panel")!.visibility ?? "expanded").toBe("expanded");
    act(() => { vi.advanceTimersByTime(1); });
    expect(findGroup(getTree(), "bottom-panel")!.visibility).toBe("collapsed");
  });

  it("审批弹层在 → 推迟收回；弹层消失 + resume → 5 秒后收回", () => {
    act(() => setTree(tree()));
    render();
    act(() => { handlePanelDataUpdate("chat-input"); });

    const prompt = document.createElement("div");
    prompt.setAttribute("data-permission-prompt", "");
    groupEl()!.appendChild(prompt);

    act(() => { vi.advanceTimersByTime(AUTO_COLLAPSE_DELAY_MS * 2); });
    expect(findGroup(getTree(), "bottom-panel")!.visibility ?? "expanded").toBe("expanded");

    act(() => {
      prompt.remove();
      resumePendingAutoCollapse();
    });
    act(() => { vi.advanceTimersByTime(AUTO_COLLAPSE_DELAY_MS); });
    expect(findGroup(getTree(), "bottom-panel")!.visibility).toBe("collapsed");
  });

  it("没有 resume 事件也靠轮询兜底：阻塞解除后一个周期内收回", () => {
    act(() => setTree(tree()));
    render();
    act(() => { handlePanelDataUpdate("chat-input"); });

    const marker = document.createElement("div");
    marker.setAttribute("data-chat-input-has-content", "1");
    groupEl()!.appendChild(marker);
    act(() => { vi.advanceTimersByTime(AUTO_COLLAPSE_DELAY_MS); });
    expect(findGroup(getTree(), "bottom-panel")!.visibility ?? "expanded").toBe("expanded");

    // 直接移除标记（模拟没有 transition 事件的路径）
    act(() => { marker.remove(); });
    act(() => { vi.advanceTimersByTime(AUTO_COLLAPSE_DELAY_MS); });
    expect(findGroup(getTree(), "bottom-panel")!.visibility).toBe("collapsed");
  });

  it("焦点保持仍保护**悬停**预览：悬停展开 + 焦点在内，移开鼠标不收", () => {
    act(() => setTree(tree()));
    render();
    // 悬停 → 300ms 预览
    act(() => { groupEl()!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
    act(() => { vi.advanceTimersByTime(HOVER_EXPAND_DELAY_MS); });
    act(() => { inputEl()!.focus(); });
    // 移开鼠标 → 焦点在内 → 保持
    act(() => {
      groupEl()!.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }));
    });
    act(() => { vi.advanceTimersByTime(HOVER_EXPAND_DELAY_MS * 2); });
    expect(renderedCollapsed()).toBe(false);
  });
});
