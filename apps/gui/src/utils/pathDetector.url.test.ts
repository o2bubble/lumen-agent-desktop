// ── URL 不再被当成「本地路径」 ──
//
// 用户实测：消息区划词选中一个链接，工具栏给出「在编辑器打开 / 资源管理器打开」——
// 走的是路径逻辑。根因：PATH_REGEX 把 `https://example.com/foo/bar` 匹配成
// `s://example.com/foo/bar`（`s:` 当盘符），`http://host:port/path` 还会被拆成
// `//host` + `port/path` 两段。链接应走链接动作（内置窗口/浏览器/复制）。

import { describe, it, expect } from "vitest";
import { findPathsWithWorkspace, findPathsInText } from "./pathDetector";
import { findExternalUrl, findExternalUrlSpans } from "./linkOpen";

describe("findExternalUrl / findExternalUrlSpans", () => {
  it("提取文本中的第一个链接；中文标点从末尾剥掉", () => {
    expect(findExternalUrl("见 https://example.com/a/b。 这里")).toBe("https://example.com/a/b");
    expect(findExternalUrl("https://a.com/x，然后")).toBe("https://a.com/x");
    expect(findExternalUrl("(https://a.com/x)")).toBe("https://a.com/x");
  });

  it("没有链接 → null", () => {
    expect(findExternalUrl("src/components/Foo.tsx")).toBeNull();
    expect(findExternalUrl("mailto:a@b.com")).toBeNull();
  });

  it("多个链接 → spans 全给，start/end 与原文对应", () => {
    const text = "甲 https://a.com/x 乙 http://b.org/y";
    const spans = findExternalUrlSpans(text);
    expect(spans.map((s) => s.url)).toEqual(["https://a.com/x", "http://b.org/y"]);
    for (const s of spans) expect(text.slice(s.start, s.end)).toBe(s.url);
  });
});

describe("路径检测排除 URL", () => {
  it("单个链接不再匹配出路径", () => {
    expect(findPathsWithWorkspace("https://example.com/foo/bar")).toEqual([]);
    expect(findPathsWithWorkspace("见 https://github.com/a/b/blob/main/README.md 这里")).toEqual([]);
  });

  it("带端口的链接也不再拆出 `//host` / `port/path` 碎片", () => {
    expect(findPathsWithWorkspace("http://192.168.186.96:8765/api/updates")).toEqual([]);
  });

  it("同一段文字里的真实路径仍然照常匹配", () => {
    const got = findPathsWithWorkspace("见 https://example.com/a/b 和 src/components/Foo.tsx");
    expect(got).toEqual(["src/components/Foo.tsx"]);
  });

  it("findPathsInText 同样排除 URL（偏移仍指向原文）", () => {
    const text = "https://a.com/x 之后 src/a.ts 再 C:\\work\\b.ts";
    const paths = findPathsInText(text);
    expect(paths.map((p) => p.path)).toEqual(["src/a.ts", "C:\\work\\b.ts"]);
    for (const p of paths) expect(text.slice(p.start, p.end)).toBe(p.path);
  });

  it("工作区含空格时，链接旁的路径仍能整段匹配", () => {
    const ws = "C:\\Users\\张三\\我的工作 空间";
    const got = findPathsWithWorkspace(
      "https://a.com/x 以及 C:\\Users\\张三\\我的工作 空间\\src\\app.tsx",
      ws,
    );
    expect(got).toEqual(["C:\\Users\\张三\\我的工作 空间\\src\\app.tsx"]);
  });
});
