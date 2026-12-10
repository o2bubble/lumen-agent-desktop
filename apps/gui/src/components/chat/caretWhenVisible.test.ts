// @vitest-environment happy-dom
//
// setCaretWhenVisible —— 折叠面板里插入文字后的光标定位。
//
// 用户实测回归：从消息「回复」→ 面板被「更新时自动展开」打开、文字预填，
// 但光标不在「」里。根因是插入发生时内容区还是 display:none：focus() 是
// no-op、选区渲染不出来；展开是随后异步完成的。
//
// 这里用一个可控的假帧调度器验证「不可见 → 等 → 可见后才放光标」的时序，
// 以及三个放弃条件：超期 / 节点被替换 / 用户去了别处。

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { setCaretWhenVisible } from "./caretWhenVisible";

let container: HTMLDivElement;
let rafQueue: (() => void)[];
let clock: number;

const raf = (cb: () => void) => { rafQueue.push(cb); };
const now = () => clock;
const flushFrame = () => {
  const q = rafQueue;
  rafQueue = [];
  q.forEach((cb) => cb());
};

/** 模拟 display:none 前后：visible 标志切换 getClientRects */
function setVisible(el: HTMLElement, visible: boolean) {
  (el as any).getClientRects = () => (visible ? ([{}] as any) : ([] as any));
}

function selectionInfo(el: HTMLElement) {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const r = sel.getRangeAt(0);
  return {
    inside: el.contains(r.startContainer),
    offset: r.startOffset,
    collapsed: r.collapsed,
    text: sel.toString(),
  };
}

beforeEach(() => {
  rafQueue = [];
  clock = 1_000_000;
  // 选区是**全局**的：不清的话会串到下一个用例（上一用例的元素已被移除，
  // selectionInfo 会读到一份 inside:false 的残留选区）
  window.getSelection()?.removeAllRanges();
  container = document.createElement("div");
  document.body.appendChild(container);
});

afterEach(() => {
  container.remove();
});

describe("setCaretWhenVisible", () => {
  it("元素可见 → 立即 focus + 把光标放到指定位置（同步，无回归）", () => {
    const el = document.createElement("div");
    el.contentEditable = "true";
    container.appendChild(el);
    setVisible(el, true);
    const node = document.createTextNode("引用「");
    el.appendChild(node);

    setCaretWhenVisible(el, node, node.length, { raf, now });

    const info = selectionInfo(el)!;
    expect(info.inside).toBe(true);
    expect(info.collapsed).toBe(true);
    expect(info.offset).toBe(node.length); // 「」之前
    expect(rafQueue.length).toBe(0);       // 不需要任何帧
  });

  it("元素折叠（display:none）→ 不放光标；展开后的下一帧才放", () => {
    const el = document.createElement("div");
    el.contentEditable = "true";
    container.appendChild(el);
    setVisible(el, false); // 折叠：getClientRects 为空
    const node = document.createTextNode("引用「");
    el.appendChild(node);

    setCaretWhenVisible(el, node, node.length, { raf, now });
    expect(selectionInfo(el)).toBeNull();  // 还没放
    expect(rafQueue.length).toBe(1);       // 已排一帧

    // 仍然折叠 → 继续排队
    clock += 16;
    flushFrame();
    expect(selectionInfo(el)).toBeNull();
    expect(rafQueue.length).toBe(1);

    // 布局侧展开了 → 下一帧放光标
    setVisible(el, true);
    clock += 16;
    flushFrame();
    const info = selectionInfo(el)!;
    expect(info.inside).toBe(true);
    expect(info.offset).toBe(node.length);
    expect(rafQueue.length).toBe(0);       // 完成即停
  });

  it("超过期限 → 放弃（不无限重试）", () => {
    const el = document.createElement("div");
    el.contentEditable = "true";
    container.appendChild(el);
    setVisible(el, false);
    const node = document.createTextNode("x");
    el.appendChild(node);

    setCaretWhenVisible(el, node, 1, { raf, now, deadlineMs: 100 });
    clock += 200;
    flushFrame();
    expect(selectionInfo(el)).toBeNull();
    expect(rafQueue.length).toBe(0);
  });

  it("节点被重渲染替换（不在元素内）→ 放弃", () => {
    const el = document.createElement("div");
    el.contentEditable = "true";
    container.appendChild(el);
    setVisible(el, true);
    const detached = document.createTextNode("gone");

    setCaretWhenVisible(el, detached, 0, { raf, now });
    expect(selectionInfo(el)).toBeNull();
    expect(rafQueue.length).toBe(0);
  });

  it("等待期间用户聚焦到别处 → 放弃，不抢焦点", () => {
    const el = document.createElement("div");
    el.contentEditable = "true";
    container.appendChild(el);
    setVisible(el, false);
    const node = document.createTextNode("x");
    el.appendChild(node);

    setCaretWhenVisible(el, node, 1, { raf, now });

    // 用户点了别处（新建一个可获得焦点的元素并聚焦）
    const other = document.createElement("input");
    container.appendChild(other);
    other.focus();

    setVisible(el, true); // 面板随后才展开
    clock += 16;
    flushFrame();
    expect(selectionInfo(el)?.inside).not.toBe(true); // 光标没有被抢过来
    expect(rafQueue.length).toBe(0);
  });
});
