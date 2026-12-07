// ── 标题 slug（GitHub 风格）──
//
// 为什么要有：marked **不给标题生成 id**，于是 `[见第二节](#第二节)` 点了没反应。
// 规则对齐 GitHub，因为大多数 md 是按 GitHub 预览写的。

import { describe, it, expect } from "vitest";
import { slugifyHeading, createHeadingSlugger, normalizeAnchor } from "./headingSlug";
import { renderMarkdownPreview } from "./markdownPreview";

describe("slugifyHeading", () => {
  it("转小写、空格变连字符", () => {
    expect(slugifyHeading("Hello World")).toBe("hello-world");
    expect(slugifyHeading("  Multiple   Spaces  ")).toBe("multiple-spaces");
  });

  it("保留中文（GitHub 的行为）", () => {
    expect(slugifyHeading("小节 A")).toBe("小节-a");
    expect(slugifyHeading("第二部分")).toBe("第二部分");
  });

  it("去掉标点，保留中文 / 连字符 / 下划线", () => {
    expect(slugifyHeading("What's new?")).toBe("whats-new");
    // 标点被删后两侧空白合并成一个连字符（与 GitHub 一致）
    expect(slugifyHeading("API v1.2 — 升级")).toBe("api-v12-升级");
    expect(slugifyHeading("a_b-c")).toBe("a_b-c");
  });

  it("空串 → 空", () => {
    expect(slugifyHeading("")).toBe("");
    expect(slugifyHeading("   ")).toBe("");
  });
});

describe("createHeadingSlugger — 同文档内去重", () => {
  it("同名标题递增编号（与 GitHub 一致）", () => {
    const s = createHeadingSlugger();
    expect([s("说明"), s("说明"), s("说明")]).toEqual(["说明", "说明-1", "说明-2"]);
  });

  it("不同标题互不影响", () => {
    const s = createHeadingSlugger();
    expect([s("A"), s("B"), s("A")]).toEqual(["a", "b", "a-1"]);
  });

  it("每次新开一个 slugger 从零开始（跨文档隔离）", () => {
    const s1 = createHeadingSlugger();
    s1("说明");
    const s2 = createHeadingSlugger();
    expect(s2("说明")).toBe("说明");
  });
});

describe("normalizeAnchor — 比较前统一形态", () => {
  it("去 # 前缀 + 转小写", () => {
    expect(normalizeAnchor("#Hello-World")).toBe("hello-world");
    expect(normalizeAnchor("hello-world")).toBe("hello-world");
  });

  it("还原 URL 编码（中文锚点常被编码）", () => {
    expect(normalizeAnchor("#%E7%AC%AC%E4%BA%8C%E9%83%A8%E5%88%86")).toBe("第二部分");
  });

  it("非法编码不抛错", () => {
    expect(() => normalizeAnchor("#100%")).not.toThrow();
  });
});

describe("renderMarkdownPreview 给标题加 id", () => {
  it("h2 带 slug id", () => {
    expect(renderMarkdownPreview("## 小节 A")).toContain('<h2 id="小节-a">');
  });

  it("同名标题编号递增", () => {
    const html = renderMarkdownPreview("## 说明\n\n## 说明");
    expect(html).toContain('id="说明"');
    expect(html).toContain('id="说明-1"');
  });

  it("行内标记（加粗/链接/代码）不重复计入 slug", () => {
    // 曾经把容器 token 的 text 和子 token 文本都加上 → 「粗体粗体标题」
    expect(renderMarkdownPreview("### **粗体** 标题")).toContain('id="粗体-标题"');
    expect(renderMarkdownPreview("## 带 [链接](https://x.com) 的标题")).toContain('id="带-链接-的标题"');
    expect(renderMarkdownPreview("## 用 `code` 的标题")).toContain('id="用-code-的标题"');
  });

  it("两次渲染互不影响（slugger 按文档隔离）", () => {
    renderMarkdownPreview("## 说明");
    expect(renderMarkdownPreview("## 说明")).toContain('id="说明"');
    expect(renderMarkdownPreview("## 说明")).not.toContain('id="说明-1"');
  });
});
