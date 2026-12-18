// @vitest-environment happy-dom
//
// 折叠收回的空间由**同方向相邻**的兄弟吸收（2026-12-10 用户实测）。
//
// 现场：水平三列 [A 50, B 20, C 30]，C 折叠成图标条。
// 旧实现选「最大的可见兄弟」吸收 → 是 A（50）不是相邻的 B（20）——
// 用户在左侧面板折叠时看到的是右边远处的聊天区跳变。
// 新实现：absorb[i] = 相邻折叠兄弟尺寸之和，grow 权重用它。

import { describe, it, expect, beforeEach, beforeAll, afterEach } from "vitest";
import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import LayoutRenderer from "./LayoutRenderer";
import { registerPanel } from "../stores/panelRegistry";
import { setTree, resetLayout } from "../stores/layoutStore";
import type { LayoutNode } from "../types/layout";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  for (const id of ["a-panel", "b-panel", "c-panel"]) {
    registerPanel({
      id, title: id, icon: "default", defaultView: "main",
      views: [{ id: "main", title: id, render: () => React.createElement("span", null, id) }],
    });
  }
});

const tab = (panelId: string, id: string) => ({ id, panelId, title: panelId });

const tree = (): LayoutNode => ({
  type: "split", id: "root", direction: "horizontal", sizes: [50, 20, 30],
  children: [
    { type: "group", id: "ga", tabs: [tab("a-panel", "ta")], activeTabId: "ta" },
    { type: "group", id: "gb", tabs: [tab("b-panel", "tb")], activeTabId: "tb" },
    {
      type: "group", id: "gc", tabStyle: "activity", visibility: "collapsed",
      tabs: [tab("c-panel", "tc")], activeTabId: "tc",
    } as any,
  ],
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  resetLayout();
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 600 });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 1000 });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

/** 组外层 wrapper 的 flex-grow（wrapper 是含 data-group-id 的 div 的父级） */
function wrapperFlexOf(groupId: string): { grow: number; basis: string } | null {
  const groupEl = container.querySelector(`[data-group-id="${groupId}"]`) as HTMLElement | null;
  if (!groupEl) return null;
  // 向上找带 flex-basis 的 wrapper（返回第一个 —— 折叠条 `0 0 auto` 也会命中，
  // 调用方按 grow 断言即可）
  let cur: HTMLElement | null = groupEl.parentElement;
  while (cur && cur !== container) {
    if (cur.style.flexBasis) {
      return { grow: Number(cur.style.flexGrow || 0), basis: cur.style.flexBasis };
    }
    cur = cur.parentElement;
  }
  return null;
}

describe("折叠吸收方向", () => {
  it("C 折叠 → 相邻的 B 吸收（grow>0）；最大的 A 不吸收（grow=0）", () => {
    act(() => setTree(tree()));
    act(() => { root.render(<LayoutRenderer />); });

    const a = wrapperFlexOf("ga")!;
    const b = wrapperFlexOf("gb")!;
    // A 是最大兄弟但**不是**相邻 —— 不能涨
    expect(a.grow).toBe(0);
    // B 与折叠的 C 相邻 → 承担吸收
    expect(b.grow).toBeGreaterThan(0);
  });

  it("A 折叠（首个）→ 相邻的 B 吸收；C 不动", () => {
    const t = tree() as any;
    t.children[0].visibility = "collapsed";
    t.children[0].tabStyle = "activity";
    t.children[2].visibility = undefined;
    t.children[2].tabStyle = undefined;
    act(() => setTree(t));
    act(() => { root.render(<LayoutRenderer />); });

    expect(wrapperFlexOf("ga")!.grow).toBe(0);
    expect(wrapperFlexOf("gb")!.grow).toBeGreaterThan(0);
    expect(wrapperFlexOf("gc")!.grow).toBe(0);
  });
});

// ── 吸收者跳过 hidden / 折叠条，找最近可展开兄弟（票 06 / 2026-12-18）──
//
// 旧实现按固定索引 j+1 / j-1 选吸收者，没排除 hidden 兄弟、也没跨过折叠条：
//   · 相邻是 hidden → 折叠组收回的空间没人接，界面出空白
//   · 连续两个折叠条 → 第一个的 j+1 是折叠条自己，照样没人接
// 新实现：朝右/朝左逐格找最近的「非 hidden 且可展开（含 hover 打开）」兄弟。

describe("折叠吸收：跳过 hidden 与折叠条", () => {
  it("C hidden 后折叠 B → 最近的可见兄弟 A 吸收（grow>0，值 = B 尺寸 20），不留空白", () => {
    const t = tree() as any;
    t.children[1].visibility = "collapsed"; // B 折叠
    t.children[1].tabStyle = "activity";
    t.children[2].visibility = "hidden";    // C 隐藏
    act(() => setTree(t));
    act(() => { root.render(<LayoutRenderer />); });

    // 固定索引会选 j+1 = hidden 的 C（它不渲染 → 没人吸收，A grow=0 留空白）；
    // 新实现跳过 hidden 找到 A，权重 = B 的尺寸 20。
    expect(wrapperFlexOf("ga")!.grow).toBeCloseTo(20, 1);
    expect(wrapperFlexOf("gb")!.grow).toBe(0); // 折叠条自己不吸收
  });

  it("连续折叠条：A 展开、B 折叠、C 折叠 → A 吸收两者尺寸", () => {
    const t = tree() as any;
    t.children[1].visibility = "collapsed";
    t.children[1].tabStyle = "activity";
    t.children[2].visibility = "collapsed"; // 已是 collapsed（tree() 默认）
    act(() => setTree(t));
    act(() => { root.render(<LayoutRenderer />); });

    // B（20）的右侧是折叠 C（跳过，不可吸收）→ 回到左侧 A；C（30）左侧折叠 B 跳过 → A；
    // A 合计吸收 20 + 30 = 50（固定索引只会算到 C 给 B，且 B 的 wrapper 是 0 0 auto）。
    expect(wrapperFlexOf("ga")!.grow).toBeCloseTo(50, 1);
  });

  it("没有可吸收兄弟（所有兄弟都 hidden / 折叠）→ 不计（不配给折叠条自己）", () => {
    const t = tree() as any;
    t.children[0].visibility = "hidden";    // A 隐藏
    t.children[1].visibility = "collapsed"; // B 折叠
    t.children[1].tabStyle = "activity";
    t.children[2].visibility = "collapsed"; // C 折叠
    act(() => setTree(t));
    act(() => { root.render(<LayoutRenderer />); });

    // 三列全是 hidden/collapsed → 没有任何子项承担 grow 权重（折叠条自身的 grow 也是 0）
    expect(wrapperFlexOf("ga")).toBeNull(); // hidden 不渲染
    expect(wrapperFlexOf("gb")?.grow ?? 0).toBe(0);
    expect(wrapperFlexOf("gc")?.grow ?? 0).toBe(0);
  });
});
