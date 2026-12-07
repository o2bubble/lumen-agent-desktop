// ── 编辑器 Markdown 渲染预览 — 纯函数，可单测 ──
// 接缝：renderMarkdownPreview / isMarkdownFile（无 DOM 依赖）

import { marked } from "marked";
import { highlightCode } from "./highlight";
import { createHeadingSlugger } from "./headingSlug";

/**
 * 渲染器**每次渲染都新建** —— 标题 slug 的去重状态必须按文档隔离
 * （同一份 renderer 复用会让第二篇文档的「说明」变成「说明-1」）。
 */
function makeRenderer() {
  const slug = createHeadingSlugger();
  const r = new marked.Renderer();
  r.code = ({ text, lang }) => {
    const langCls = lang ? ` language-${lang}` : "";
    return `<pre><code class="hljs${langCls}">${highlightCode(text, lang || "")}</code></pre>`;
  };
  // 给标题加 id —— 否则 `[跳](#小节)` 无处可跳（marked 默认不生成）。
  // text 已是行内渲染后的 HTML，交给 marked 自己剥掉标签太绕：
  // 用 tokens 拼回纯文本更可控。
  r.heading = ({ tokens, depth }) => {
    const plain = plainTextOf(tokens);
    const id = slug(plain);
    const inner = marked.parseInline(plain) as string;
    return `<h${depth} id="${escapeAttr(id)}">${inner}</h${depth}>`;
  };
  return r;
}

/** 把 heading 的 token 列表还原成纯文本（用于生成 slug）。 */
function plainTextOf(tokens: { type?: string; text?: string; tokens?: unknown[] }[] | undefined): string {
  if (!tokens) return "";
  let out = "";
  for (const t of tokens) {
    const kids = t.tokens as typeof tokens | undefined;
    // 有子 token 就只递归 —— 容器 token（strong/em/link）的 `text` 是整段
    // 子串原文，和子节点重复：`**粗体** 标题` 会拼成「粗体粗体标题」。
    if (kids && kids.length > 0) {
      out += plainTextOf(kids);
    } else if (typeof t.text === "string" && t.type !== "html") {
      out += t.text;
    }
  }
  return out;
}

/** 属性值转义（id 里可能出现引号，虽然 slug 规则已去掉它们，防御性保留）。 */
function escapeAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

/** 把 markdown 渲染为 HTML（代码块 hljs 高亮，失败回退转义）。
 *  渲染选项与消息区 assistant markdown 对齐(gfm, breaks 默认 false), 视觉一致。 */
export function renderMarkdownPreview(content: string): string {
  const html = marked.parse(content, { renderer: makeRenderer(), gfm: true });
  return typeof html === "string" ? html : "";
}

const MD_EXT = new Set(["md", "markdown", "mdx"]);

/** 是否 markdown 系列文件（决定编辑器是否显示预览切换） */
export function isMarkdownFile(filename: string): boolean {
  const ext = filename.split(".").pop()?.toLowerCase() ?? "";
  return MD_EXT.has(ext);
}
