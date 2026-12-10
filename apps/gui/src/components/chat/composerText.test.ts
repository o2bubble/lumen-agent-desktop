// @vitest-environment happy-dom
//
// composerText —— 输入框内容判定。
//
// 用户实测：回复引用前「若当前有内容先换行」的判断，有时输入框里只有一点
// 空白（不可见字符）也会多插一个空行 —— 没必要。hasContent 必须是
// 「有没有**看得见**的东西」，而不是「字符串非空」。

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { extractContent, hasContent } from "./composerText";

let el: HTMLDivElement;

beforeEach(() => {
  el = document.createElement("div");
  el.contentEditable = "true";
  document.body.appendChild(el);
});

afterEach(() => {
  el.remove();
});

const setHTML = (html: string) => { el.innerHTML = html; };

describe("hasContent —— 只有看得见的东西才算内容", () => {
  it("普通文字 → true", () => {
    setHTML("hello");
    expect(hasContent(el)).toBe(true);
  });

  it("空元素 → false", () => {
    setHTML("");
    expect(hasContent(el)).toBe(false);
  });

  it("纯空格 / 换行 / &nbsp; → false", () => {
    setHTML("   ");
    expect(hasContent(el)).toBe(false);
    setHTML("<br>");
    expect(hasContent(el)).toBe(false);
    setHTML("<div><br></div>");
    expect(hasContent(el)).toBe(false);
    setHTML("&nbsp; &nbsp;");
    expect(hasContent(el)).toBe(false);
  });

  it("零宽字符（\\u200B，trim 去不掉）→ false（本次修复的核心）", () => {
    setHTML("\u200B");
    expect(hasContent(el)).toBe(false);
    setHTML(" \u200B\u200B \u2060 ");
    expect(hasContent(el)).toBe(false);
  });

  it("零宽 + 真实文字 → true", () => {
    setHTML("\u200Bhi\u200B");
    expect(hasContent(el)).toBe(true);
  });

  it("只有 chip（引用卡片）→ true（chip 是内容）", () => {
    setHTML('<span data-ref="@ref{file:src/a.ts}">📄 a.ts</span>');
    expect(hasContent(el)).toBe(true);
  });

  it("chip 之外只有空白 → 仍算有内容（chip 本身可见）", () => {
    setHTML('<span data-ref="@ref{file:a.ts}">a</span> &nbsp;');
    expect(hasContent(el)).toBe(true);
  });
});

describe("extractContent 基线行为不变", () => {
  it("文本 / br / chip 的提取规则保持原样", () => {
    setHTML('a<br><span data-ref="@ref{file:x.ts}">x</span>');
    expect(extractContent(el)).toBe("a\n@ref{file:x.ts}");
  });
});
