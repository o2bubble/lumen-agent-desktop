// @vitest-environment happy-dom
//
// 右侧活动栏：链中间包装列折叠 → 图标条点不开（2026-12-09 用户实测）。
//
// 现场数据：root(horizontal) → col(vertical) → mid(vertical) → inner-wrap(vertical,
// **collapsed**) → chat(activity-right, expanded, 两个标签)。
// inner-wrap 是被旧折叠逻辑折掉的**中间层**（沿高度收缩成顶部一小块图标 + 空白）。
// 点图标走 CollapsedColumnBar → ensureGroupVisible(chat)，旧实现只展开「顶层列」
// （findCollapsibleWrapper 返回 col，本来就展开），inner-wrap 岿然不动 → 点不开。
//
// 修复：ensureGroupVisible 逐层展开路径上所有折叠的祖先 split。
// 本测试直接从这种坏数据开始（用户升级后磁盘上就是它），点一下必须能展开。

import { describe, it, expect, beforeEach, beforeAll, afterEach } from "vitest";
import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import LayoutRenderer from "./LayoutRenderer";
import { registerPanel } from "../stores/panelRegistry";
import { setTree, resetLayout, findGroup, findSplit, getTree } from "../stores/layoutStore";
import type { LayoutNode, TabGroup } from "../types/layout";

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

/** 用户现场：中间层 inner-wrap 已折叠，chat 组本身是展开的。 */
const brokenTree = (): LayoutNode => ({
  type: "split", id: "root", direction: "horizontal", sizes: [60, 40],
  children: [
    { type: "group", id: "center", tabs: [tab("notes", "c1")], activeTabId: "c1" },
    {
      type: "split", id: "col", direction: "vertical", sizes: [100],
      children: [{
        type: "split", id: "mid", direction: "vertical", sizes: [100],
        children: [{
          type: "split", id: "inner-wrap", direction: "vertical", sizes: [100],
          visibility: "collapsed",
          children: [{
            type: "group", id: "chat", tabStyle: "activity-right",
            tabs: [tab("chat-messages", "ch1"), tab("chat-messages", "ch2")], activeTabId: "ch1",
          } as TabGroup],
        }],
      }],
    },
  ],
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  resetLayout();
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 400 });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 800 });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function render() { act(() => { root.render(<LayoutRenderer />); }); }
function click(el: Element) {
  act(() => { el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })); });
}

/** 内容真的可见 = 自身及**所有祖先**都没有 display:none（折叠包装列藏的是祖先） */
const chatContentVisible = () => {
  let el = container.querySelector('[data-group-id="chat"] [data-tab-content]') as HTMLElement | null;
  if (!el) return false;
  for (let cur: HTMLElement | null = el; cur && cur !== container; cur = cur.parentElement) {
    if (cur.style.display === "none") return false;
  }
  return true;
};
const chatIcon = () =>
  container.querySelector('[data-group-id="chat"] [title="ch1"], [title="ch1"]') as HTMLElement | null;

describe("链中间包装列折叠：图标条点一下就能展开", () => {
  it("坏数据现场：chat 内容不可见，但图标条上有它的图标", () => {
    act(() => setTree(brokenTree()));
    render();
    expect(chatContentVisible()).toBe(false);
    expect(chatIcon()).not.toBeNull();
  });

  it("点图标 → inner-wrap 展开、内容可见（旧实现这里毫无反应）", () => {
    act(() => setTree(brokenTree()));
    render();
    click(chatIcon()!);
    expect(findSplit(getTree(), "inner-wrap")?.visibility ?? "expanded").toBe("expanded");
    expect(findGroup(getTree(), "chat")?.visibility ?? "expanded").toBe("expanded");
    expect(chatContentVisible()).toBe(true);
  });

  it("点图标后不会把组翻成折叠（旧 IconBtn 的歧义）", () => {
    act(() => setTree(brokenTree()));
    render();
    click(chatIcon()!);
    expect(findGroup(getTree(), "chat")?.visibility ?? "expanded").toBe("expanded");
  });
});
