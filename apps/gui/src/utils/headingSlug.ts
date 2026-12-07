// ── 标题锚点 slug ──
//
// 为什么需要：marked **不给标题生成 id**，于是 md 里的页内跳转
// `[见第二节](#第二节)` 渲染成 `<a href="#第二节">` 后无处可跳 —— 点了没反应。
//
// 规则对齐 GitHub（GFM 的 slugger），因为大多数 md 是按 GitHub 预览写的：
//   · 转小写
//   · 去掉标点（保留字母/数字/中文/连字符/下划线）
//   · 空格 → 连字符
//   · 同名标题递增后缀 `-1`、`-2`…
//
// 刻意不引 `github-slugger` 依赖：规则就这么几条，自己实现省一个包，
// 也避免在打包后的 WebView 里多一条依赖链。

/** 标点/符号：保留 Unicode 字母、数字、`-` 和 `_`，其余按分隔符处理。 */
const DROP_RE = /[^\p{L}\p{N}\s_-]/gu;

/**
 * 单次 slug 化（**不含**去重）。
 *
 * `text` 应是标题的纯文本（已剥掉 `**加粗**` 这类行内标记）。
 */
export function slugifyHeading(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(DROP_RE, "")
    .replace(/\s+/g, "-");
}

/**
 * 标题 slug 生成器 —— 每次渲染新开一个，因为去重要在**同一篇文档内**生效。
 *
 * 例：三个「## 说明」→ `说明`、`说明-1`、`说明-2`（与 GitHub 一致）。
 */
export function createHeadingSlugger(): (text: string) => string {
  const seen = new Map<string, number>();
  return (text: string): string => {
    const base = slugifyHeading(text);
    const n = seen.get(base);
    if (n === undefined) {
      seen.set(base, 0);
      return base;
    }
    const next = n + 1;
    seen.set(base, next);
    return `${base}-${next}`;
  };
}

/**
 * 把链接的 `#片段` 规整成用于比较的形式。
 *
 * md 里的锚点写法五花八门：`#第二节`、`#%E7%AC%AC%E4%BA%8C%E8%8A%82`（URL 编码）、
 * `#第二节`（GitHub 会把中文原样保留）、`#第二节-1`。比较前统一解码 + 小写。
 */
export function normalizeAnchor(fragment: string): string {
  const raw = fragment.startsWith("#") ? fragment.slice(1) : fragment;
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    /* 非法编码（比如真的含有 %）—— 原样用 */
  }
  return decoded.trim().toLowerCase();
}
