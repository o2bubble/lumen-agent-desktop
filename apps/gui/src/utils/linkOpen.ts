/**
 * linkOpen — 外部链接打开裁决
 *
 * 全应用唯一决策点：给定链接 href + 事件修饰，裁决应如何处理。
 * 点击委托（左键/Ctrl/中键）与右键菜单共用，避免逻辑散落多处。
 * 只处理 http(s) 绝对外部链接；mailto:/相对/本地路径一律忽略
 * （GUI 防替换由 Rust on_navigation 守卫兜底）。
 */

export type LinkAction =
  | { kind: "open_window"; url: string } // 应用内置原生窗口渲染
  | { kind: "open_browser"; url: string } // 系统默认浏览器
  | { kind: "context_menu"; url: string } // 右键菜单（内置/浏览器/复制）
  | { kind: "ignore" }; // 不处理

export interface LinkModifiers {
  ctrl: boolean; // Ctrl（Windows/Linux）
  meta: boolean; // Cmd/Meta（macOS）
  middle: boolean; // 鼠标中键
  right: boolean; // 右键（contextmenu）
}

/** 是否 http(s) 绝对外部链接（大小写不敏感） */
export function isExternalHttpUrl(href: string): boolean {
  return /^https?:\/\//i.test(href.trim());
}

/**
 * 文本中的 http(s) 链接片段（含起止偏移，供路径检测排除用）。
 *
 * 末尾的标点/引号/括号不属于链接 —— `见 https://a.com/x。` 的句号要剥掉，
 * 否则会带进浏览器地址栏。中文标点与全角括号同样处理。
 */
// 中文字符/中文标点/全角字符不属于链接本体 —— 否则「https://a.com/x，然后」会把
// 整句吞进去（URL 按理是 punycode / 百分号编码，不会裸着带中文）
const URL_IN_TEXT = /https?:\/\/[^\s<>"'`\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]+/gi;
const URL_TRAILING_PUNCT = /[.,;:!?()\]}）】」』。，、！？；：]+$/;

export function findExternalUrlSpans(text: string): { url: string; start: number; end: number }[] {
  const out: { url: string; start: number; end: number }[] = [];
  const re = new RegExp(URL_IN_TEXT.source, "gi");
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const raw = m[0].replace(URL_TRAILING_PUNCT, "");
    if (!isExternalHttpUrl(raw)) continue;
    out.push({ url: raw, start: m.index, end: m.index + raw.length });
  }
  return out;
}

/** 文本里第一个 http(s) 链接（选区含链接时用它走链接动作）。 */
export function findExternalUrl(text: string): string | null {
  return findExternalUrlSpans(text)[0]?.url ?? null;
}

/**
 * 该 href 点击后是否会导致顶层导航（http(s) 或路径）。
 * 相对/绝对路径会解析到应用自身 origin → 必须 preventDefault，防主 GUI 被替换。
 * `mailto:`/`tel:`/`data:`/`javascript:`/`#`/空 不导航，交给浏览器默认。
 */
export function isNavigableHref(href: string | null | undefined): boolean {
  if (!href) return false;
  const h = href.trim();
  if (!h) return false;
  if (/^(mailto:|tel:|data:|javascript:|#)/i.test(h)) return false;
  return true;
}

/**
 * 本地文件链接的 href → 可交给 `openPathInEditor` 的原始路径；不是本地文件链接 → null。
 *
 * 「本地文件链接」= Markdown 里 `[文档](./guide/intro.md)` 这种指向工作区文件的
 * 相对/绝对路径。与 `isNavigableHref` 的区别：那个只回答「会不会导航」，
 * 这个回答「值不值得去打开一个本地文件」—— 锚点、mailto、javascript 等一律排除。
 *
 * 刻意不在这里解析相对路径：调用方才知道链接是相对**哪个文件**（md 所在目录）。
 * 解析用 `resolveLocalPath(href, mdPath)`。
 */
export function localLinkPath(href: string | null | undefined): string | null {
  if (!href) return null;
  const h = href.trim();
  if (!h) return null;
  if (isExternalHttpUrl(h)) return null; // 归 resolveLinkAction
  // 这些有各自的语义（发邮件 / 脚本 / 数据 / 应用内部协议），不是"打开文件"
  if (/^(mailto:|tel:|javascript:|data:|blob:|tauri:|asset:|about:)/i.test(h)) return null;
  if (h.startsWith("#")) return null; // 页内锚点
  return h;
}

/** 裁决：href + 修饰 → 打开动作 */
export function resolveLinkAction(
  href: string | null | undefined,
  mods: LinkModifiers
): LinkAction {
  if (!href) return { kind: "ignore" };
  const url = href.trim();
  if (!isExternalHttpUrl(url)) return { kind: "ignore" };
  if (mods.right) return { kind: "context_menu", url };
  if (mods.ctrl || mods.meta || mods.middle) return { kind: "open_browser", url };
  return { kind: "open_window", url };
}
