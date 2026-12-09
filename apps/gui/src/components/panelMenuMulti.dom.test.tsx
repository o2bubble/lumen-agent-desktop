// @vitest-environment happy-dom
//
// 面板管理二级菜单（多挂载）真 DOM 回归。
//
// 用户要求：「现在的面板是可以在多个布局里挂载的（允许不唯一），所以面板管理最好
// 有二级菜单来区分这些」；「如果一个面板当前没有在任何地方挂载过，那么打开它就按照
// 它默认的位置挂载」。
//
// 这里验证 PanelDropdown 的三种形态：
//  · 0 处 → 点击按默认位置挂载
//  · 1 处 → 点击开/关（原语义）
//  · N 处 → 悬停/点击展开二级菜单，逐处列出 + 「全部关闭」

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { PanelDropdown } from "./Toolbar";
import { registerPanel, unregisterPanel } from "../stores/panelRegistry";
import {
  resetLayout, setTree, findAllPanelLocations,
} from "../stores/layoutStore";
import type { LayoutNode } from "../types/layout";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

for (const id of ["m-sessions", "m-notes"]) {
  registerPanel({
    id, title: id, icon: "default", defaultView: "main",
    views: [{ id: "main", title: id, render: () => null }],
  });
}

const tab = (panelId: string, id = `tab-${panelId}`) => ({ id, panelId, title: panelId });

/** m-sessions 挂两处。 */
const twoGroups = (): LayoutNode => ({
  type: "split", id: "root", direction: "horizontal", sizes: [50, 50],
  children: [
    { type: "group", id: "left", tabs: [tab("m-sessions", "a1")], activeTabId: "a1" },
    { type: "group", id: "right", tabs: [tab("m-sessions", "a2")], activeTabId: "a2" },
  ],
});

const singleGroup = (): LayoutNode => ({
  type: "split", id: "root", direction: "horizontal", sizes: [100],
  children: [
    { type: "group", id: "left", tabs: [tab("m-sessions", "a1")], activeTabId: "a1" },
  ],
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  resetLayout();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function render() { act(() => { root.render(<PanelDropdown />); }); }
function click(el: Element) {
  act(() => { el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })); });
}
function hover(el: Element) {
  act(() => { el.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, cancelable: true })); });
}
const byText = (text: string): HTMLElement | null =>
  Array.from(container.querySelectorAll<HTMLElement>("div"))
    .find((d) => (d.textContent ?? "").trim() === text) ?? null;

const panelRow = (id: string): HTMLElement | null =>
  container.querySelector(`[data-panel-menu-row="${id}"]`);

/** 打开下拉（工具栏按钮是唯一带 aria-label 的那个）。 */
function openMenu() {
  const trigger = container.querySelector("button") as HTMLElement;
  click(trigger);
}

describe("面板下拉：多挂载二级菜单", () => {
  it("挂两处 → 行上显示处数；悬停展开二级菜单列出两处", () => {
    act(() => setTree(twoGroups()));
    render();
    openMenu();

    const row = panelRow("m-sessions");
    expect(row).not.toBeNull();
    // 显示「2 处」标记
    expect(row!.textContent ?? "").toContain("2 处");

    hover(row!);
    expect(container.querySelectorAll('[data-panel-menu-loc="m-sessions"]')).toHaveLength(2);
    expect(byText("全部关闭")).not.toBeNull();
    expect(byText("再打开一份")).not.toBeNull();
  });

  it("点「全部关闭」→ 该面板全部卸载", () => {
    act(() => setTree(twoGroups()));
    render();
    openMenu();
    hover(panelRow("m-sessions")!);
    const closeAll = byText("全部关闭")!;
    expect(closeAll).not.toBeNull();
    click(closeAll);
    expect(findAllPanelLocations("m-sessions")).toHaveLength(0);
  });

  it("挂 0 处 → 点击按默认位置挂载（m-sessions → sidebar-left）", () => {
    // 制造「没挂载过」
    act(() => setTree({
      type: "split", id: "root", direction: "horizontal", sizes: [100],
      children: [{ type: "group", id: "sidebar-left", tabs: [], activeTabId: null }],
    } as any));
    render();
    openMenu();
    const row = panelRow("m-sessions");
    expect(row).not.toBeNull();
    click(row!);
    const locs = findAllPanelLocations("m-sessions");
    expect(locs).toHaveLength(1);
    expect(locs[0].where === "tree" ? locs[0].groupId : "").toBe("sidebar-left");
  });

  it("挂 1 处 → 点击仍是开/关（直接移除，不弹二级菜单）", () => {
    act(() => setTree(singleGroup()));
    render();
    openMenu();
    click(panelRow("m-sessions")!);
    expect(findAllPanelLocations("m-sessions")).toHaveLength(0);
  });
});
