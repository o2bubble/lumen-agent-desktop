// @vitest-environment happy-dom
//
// 票 11：拖动分隔条不能把折叠条的宽度写进 sizes，也不能在拖动中把折叠条压扁。
//
// 现场（2026-12-18 自省审查实测）：三列 [A 50, B 20, C 30]，C 折叠成 48px 的条。
// 拖 A|B 分隔条松手后 sizes 变成 [67.3, 26.4, 6.3] —— C 的 30%「虚拟权重」被压成
// 48px 折出来的 6.3%，之后展开 / 悬停展开只成一条窄缝；onMove 还会把折叠条临时
// 设成 `flex: 0 0 4.8%`（折叠条在拖动瞬间被压扁）。
//
// 修法：折叠条不参与 px 归一化（保留 originalSizes），其余参与节点按
// keepTotal = 100 - 折叠份额 归一化；onMove 只写参与节点的 style.flex。
// 纯函数层的用例在 layoutDividerMath.test.ts；这里走真实 DOM 事件链。

import { describe, it, expect, beforeEach, beforeAll, afterEach } from "vitest";
import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import LayoutRenderer from "./LayoutRenderer";
import { registerPanel } from "../stores/panelRegistry";
import { setTree, resetLayout, getTree } from "../stores/layoutStore";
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

/** 水平三列 [50, 20, 30]；C 是折叠成条的 activity 组。 */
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
let rafOrig: typeof requestAnimationFrame;
let crafOrig: typeof cancelAnimationFrame;

beforeEach(() => {
  resetLayout();
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 600 });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 1000 });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  // happy-dom 的 rAF 是异步计时器（不随同步 dispatch 跑）——换成立即执行，让
  // mousemove 的 onMove 回调在同一个 act 里落地，测试不必等真实帧。
  rafOrig = globalThis.requestAnimationFrame;
  crafOrig = globalThis.cancelAnimationFrame;
  (globalThis as any).requestAnimationFrame = (cb: FrameRequestCallback) => { cb(0); return 1; };
  (globalThis as any).cancelAnimationFrame = () => {};
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  globalThis.requestAnimationFrame = rafOrig;
  globalThis.cancelAnimationFrame = crafOrig;
});

/** 找到根 split 容器（第一个分隔条的父元素）及其 5 个直接子节点：
 *  [wrapperA, divider(0: A|B), wrapperB, divider(1: B|C), wrapperC]。 */
function splitParts() {
  const divider = container.querySelector(".lm-divider") as HTMLElement | null;
  if (!divider) throw new Error("no .lm-divider rendered");
  const split = divider.parentElement as HTMLElement;
  const kids = Array.from(split.children) as HTMLElement[];
  return { divider, split, kids };
}

/** 给各子节点与容器挂上可变的 offsetWidth（happy-dom 默认 0，布局算不出来）。
 *  返回 setter：改 widths 只需 `set([...])`（getter 闭包读取可变数组，不能重绑数组）。 */
function mockWidths(kids: HTMLElement[], split: HTMLElement, init: number[]) {
  const state = { widths: init };
  kids.forEach((k, i) =>
    Object.defineProperty(k, "offsetWidth", { configurable: true, get: () => state.widths[i] }));
  Object.defineProperty(split, "offsetWidth", { configurable: true, get: () => 1000 });
  return (next: number[]) => { state.widths = next; };
}

function mousedown(el: Element, clientX: number) {
  act(() => { el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, clientX, clientY: 0 })); });
}
function mousemove(clientX: number) {
  act(() => { document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX, clientY: 0 })); });
}
function mouseup(clientX: number) {
  act(() => { document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX, clientY: 0 })); });
}

describe("拖动 A|B 分隔条时折叠条 C 的份额不被写进 sizes", () => {
  it("拖完：sizes[2] 仍 = 30，A/B 还原拖动位置（吸收者扣掉 flex-grow 的 free），总和 100", () => {
    act(() => setTree(tree()));
    act(() => { root.render(<LayoutRenderer />); });

    const { divider, split, kids } = splitParts();
    // 浏览器实际渲染（容器 1000px，TAG 条 48、分隔条 2×8）：
    //   A basis 50% = 500；B basis 20% = 200、grow 30（absorb）分走 free 236 → 436
    //   → 初始 [500, 436, 48]
    // 拖 100px：onMove 写 A=60.00%、B=33.60%（百分比按**容器总宽** 1000）：
    //   → 最终 [600, 336, 48]（600+336+48+16 = 1000，不溢出）
    const setWidths = mockWidths(kids, split, [500, 0, 436, 0, 48]);

    mousedown(divider, 500);
    setWidths([600, 0, 336, 0, 48]);
    mousemove(600);
    mouseup(600);

    const sizes = (getTree() as any).sizes as number[];
    // 折叠条份额原样保留（旧实现被压成 48/(600+300+48)*100 ≈ 5.07 或实测场景的 6.3）
    expect(sizes[2]).toBe(30);
    // 回写：A 600px → 60%；B (336 - 236 free) → 10%；重渲染 B=100+236=336 == 松手位置
    expect(sizes[0]).toBeCloseTo(60, 1);
    expect(sizes[1]).toBeCloseTo(10, 1);
    expect(sizes.reduce((a, b) => a + b, 0)).toBeCloseTo(100, 5);
  });

  it("拖动过程中（mousemove）折叠条的 style.flex 没被写成百分比（仍是 `0 0 auto`）", () => {
    act(() => setTree(tree()));
    act(() => { root.render(<LayoutRenderer />); });

    const { divider, split, kids } = splitParts();
    expect(kids[4].style.flex).toBe("0 0 auto"); // 折叠条 C 的 wrapper

    const widths = [500, 0, 200, 0, 48];
    mockWidths(kids, split, widths);

    mousedown(divider, 500);
    mousemove(600);
    // 旧实现会把 C 也写一遍 → `0 0 5.07%`（实测 4.8%），折叠条在拖动瞬间被压扁
    expect(kids[4].style.flex).toBe("0 0 auto");
    // 参与节点照常被写（拖动跟手没坏）
    expect(kids[0].style.flex).toMatch(/^0 0 \d+(\.\d+)?%$/);
    expect(kids[2].style.flex).toMatch(/^0 0 \d+(\.\d+)?%$/);
    mouseup(600);
  });

  it("既有语义保持：B|C 分隔条紧邻折叠条 → 不可拖（sizes 不变）", () => {
    act(() => setTree(tree()));
    act(() => { root.render(<LayoutRenderer />); });

    const { split, kids } = splitParts();
    const dividerBC = container.querySelectorAll(".lm-divider")[1] as HTMLElement;
    const widths = [500, 0, 200, 0, 48];
    mockWidths(kids, split, widths);

    mousedown(dividerBC, 700);
    mousemove(800);
    expect(kids[4].style.flex).toBe("0 0 auto");
    mouseup(800);

    // B 紧邻折叠条 C 的那一侧不可拖 → 全部保持原值
    expect((getTree() as any).sizes).toEqual([50, 20, 30]);
  });
});