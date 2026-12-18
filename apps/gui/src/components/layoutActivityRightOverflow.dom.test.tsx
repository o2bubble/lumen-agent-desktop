// @vitest-environment happy-dom
//
// 票 10 / Batch 2（2026-12-18）：右侧活动栏（activity-right）图标条接入 IconOverflowBar。
//
// 旧实现直接 `node.tabs.flatMap(... IconBtn ...)`，没走 IconOverflowBar →
// 标签多/窗口矮时被父容器 overflow:hidden 裁掉，没有「…」菜单可选被藏起来的标签。
//
// 现在 activity-right 复用 IconOverflowBar，并给 IconOverflowBar 加了 `side`：
//   · side="left"（默认，左侧/底部活动栏）：溢出弹层从左侧 `left: 52` 向右展开
//   · side="right"（activity-right）：溢出弹层在条左侧 `right: 52` 向左展开，不越右缘
//
// 真 DOM 挂载 + 覆写 clientHeight（100）触发溢出判定。

import { describe, it, expect, beforeEach, beforeAll, afterEach } from "vitest";
import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import LayoutRenderer from "./LayoutRenderer";
import { registerPanel } from "../stores/panelRegistry";
import { setTree, resetLayout, findGroup, getTree } from "../stores/layoutStore";
import { t } from "../i18n";
import type { LayoutNode, TabGroup, TabInstance } from "../types/layout";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  for (const id of ["ar-a", "ar-b", "ar-c", "ar-d", "ar-center"]) {
    registerPanel({
      id, title: id, icon: "default", defaultView: "main",
      views: [{ id: "main", title: id, render: () => React.createElement("span", null, `CONTENT_${id}`) }],
    });
  }
});

const tab = (panelId: string, id = `t-${panelId}`): TabInstance =>
  ({ id, panelId, title: id, icon: "default" });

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

function render() { act(() => { root.render(<LayoutRenderer />); }); }
function click(el: Element) {
  act(() => { el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })); });
}

const setClientSize = (h: number, w: number) => {
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => h });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => w });
};

/** 高度 100 → slot=38 → raw=floor(100/38)=2 → 4 个标签放不下 → n=1, 3 个进「…」菜单 */
const rightGroup = (n = 4): TabGroup => ({
  type: "group", id: "r", tabStyle: "activity-right", activeTabId: "t-ar-a",
  tabs: [tab("ar-a", "t-ar-a"), tab("ar-b", "t-ar-b"), tab("ar-c", "t-ar-c"), tab("ar-d", "t-ar-d")].slice(0, n),
});

const treeWith = (g: TabGroup): LayoutNode => ({
  type: "split", id: "root", direction: "horizontal", sizes: [70, 30],
  children: [{ type: "group", id: "center", tabs: [tab("ar-center", "tc")], activeTabId: "tc" }, g],
});

const stripOf = (gid: string) =>
  container.querySelector(`[data-group-id="${gid}"] [data-tab-strip="true"]`) as HTMLElement | null;

const overflowBtn = (gid: string) =>
  stripOf(gid)?.querySelector(`[title="${t("layout.tabOverflow")}"]`) as HTMLElement | null;

/**
 * 溢出弹层：strip 内带 position:absolute 且含「被隐藏标签的 button」的 div。
 * 注意 IconBtn 的激活指示器也是 position:absolute —— 不能只按 position 找。
 */
const popupOf = (gid: string) => {
  const strip = stripOf(gid);
  if (!strip) return null;
  return (
    Array.from(strip.querySelectorAll("div")).find(
      (d) => d.style.position === "absolute" && d.querySelector("button") !== null,
    ) as HTMLElement | null
  ) ?? null;
};

describe("activity-right：高度不足时溢出走「…」菜单", () => {
  it("高度 100 → 出现「更多面板」按钮，只渲染前 1 个图标（其余进菜单）", () => {
    setClientSize(100, 1200);
    act(() => setTree(treeWith(rightGroup(4))));
    render();

    const strip = stripOf("r");
    expect(strip).not.toBeNull();
    expect(overflowBtn("r")).not.toBeNull();
    // 直接渲染在条上的图标只有 1 个（放不下）
    expect(strip!.querySelectorAll(`[title^="t-ar-"]`).length).toBe(1);
  });

  it("点「…」列出被隐藏的 3 个标签；点其中一项 → activeTabId 切过去", () => {
    setClientSize(100, 1200);
    act(() => setTree(treeWith(rightGroup(4))));
    render();

    // 初始不显示弹层
    expect(popupOf("r")).toBeNull();
    click(overflowBtn("r")!);

    const pop = popupOf("r");
    expect(pop).not.toBeNull();
    const items = Array.from(pop!.querySelectorAll("button"));
    expect(items.length).toBe(3);
    // 隐藏项是 t-ar-b / t-ar-c / t-ar-d
    const hiddenTitles = items.map((b) => b.textContent);
    expect(hiddenTitles.some((s) => s!.includes("t-ar-b"))).toBe(true);
    expect(hiddenTitles.some((s) => s!.includes("t-ar-c"))).toBe(true);
    expect(hiddenTitles.some((s) => s!.includes("t-ar-d"))).toBe(true);

    // 点被隐藏的 t-ar-c
    const target = items.find((b) => b.textContent!.includes("t-ar-c"))!;
    click(target);
    expect(findGroup(getTree(), "r")!.activeTabId).toBe("t-ar-c");
    // 选完自动收起
    expect(popupOf("r")).toBeNull();
  });

  it("溢出弹层用 right 定位（向左展开、不越右缘）：style.right 有值且 style.left 为空", () => {
    setClientSize(100, 1200);
    act(() => setTree(treeWith(rightGroup(4))));
    render();
    click(overflowBtn("r")!);

    const pop = popupOf("r")!;
    expect(pop).not.toBeNull();
    expect(pop.style.right).toBe("52px");
    expect(pop.style.left).toBe("");
  });

  it("高度足够（400）→ 不显示「…」按钮，4 个图标全在条上", () => {
    setClientSize(400, 1200);
    act(() => setTree(treeWith(rightGroup(4))));
    render();

    expect(overflowBtn("r")).toBeNull();
    expect(stripOf("r")!.querySelectorAll(`[title^="t-ar-"]`).length).toBe(4);
  });
});

describe("左侧 / 底部活动栏弹层仍是 left 定位（不回归）", () => {
  it("activity（左侧栏）：溢出弹层 style.left 有值、style.right 为空", () => {
    setClientSize(100, 1200);
    const g: TabGroup = {
      type: "group", id: "l", tabStyle: "activity", activeTabId: "t-ar-a",
      tabs: [tab("ar-a", "t-ar-a"), tab("ar-b", "t-ar-b"), tab("ar-c", "t-ar-c")],
    };
    act(() => setTree({
      type: "split", id: "root", direction: "horizontal", sizes: [30, 70],
      children: [g, { type: "group", id: "center", tabs: [tab("ar-center", "tc")], activeTabId: "tc" }],
    }));
    render();

    click(overflowBtn("l")!);
    const pop = popupOf("l")!;
    expect(pop).not.toBeNull();
    expect(pop.style.left).toBe("52px");
    expect(pop.style.right).toBe("");
  });

  it("activity-bottom（底部栏）：弹层是 bottom/right 定位，不走 left/right:52 分支", () => {
    setClientSize(1200, 100);
    const g: TabGroup = {
      type: "group", id: "b", tabStyle: "activity-bottom", activeTabId: "t-ar-a",
      tabs: [tab("ar-a", "t-ar-a"), tab("ar-b", "t-ar-b"), tab("ar-c", "t-ar-c")],
    };
    act(() => setTree({
      type: "split", id: "root", direction: "vertical", sizes: [70, 30],
      children: [{ type: "group", id: "center", tabs: [tab("ar-center", "tc")], activeTabId: "tc" }, g],
    }));
    render();

    click(overflowBtn("b")!);
    const pop = popupOf("b")!;
    expect(pop).not.toBeNull();
    expect(pop.style.bottom).toBe("40px");
    expect(pop.style.left).toBe("");
  });
});