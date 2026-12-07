// ── Markdown 里的图片路径解析 ──
//
// 编辑器预览里 `<img src="a.png">` 是**相对 WebView 的 URL** 去请求的
// （dev 是 http://localhost:1420/，打包后是 tauri://localhost/），所以相对路径
// 必然 404，绝对路径也不会被 Tauri 放行。唯一可行的方式是读盘转 data URL
// （与 FilePreview / 桌面 ImageItem 同一套 read_bytes）。
//
// 这个文件只做**纯计算**：从 HTML 里挑出需要本地读取的图片，并算出绝对路径。
// 读盘在组件层（要 await invoke），这样这里的规则可以单测。

/** 一个需要从本地磁盘读取的图片。 */
export interface LocalImageRef {
  /** 渲染后的 HTML 里 `<img src>` 的原值，用作替换锚点 */
  src: string;
  /** 解析后的绝对路径（已处理 ..、正反斜杠、编码） */
  absPath: string;
}

/** 明确的远程协议 —— 这些不读盘，交给浏览器。 */
const REMOTE_RE = /^(?:https?:|data:|blob:|file:|tauri:|asset:)/i;

/** 从 `<img ... src="...">` 里抓 src 属性值（单/双引号都认）。 */
const IMG_SRC_RE = /<img\b[^>]*?\bsrc\s*=\s*("([^"]*)"|'([^']*)')/gi;

/** Windows 盘符路径（C:\ / C:/）。 */
const WIN_ABS_RE = /^[a-zA-Z]:[\\/]/;

/** UNC 路径（\\server\share）。 */
const UNC_RE = /^\\\\/;

/** 是否「不需要读本地文件」。导出供测试。 */
export function isRemoteOrDataUrl(src: string): boolean {
  const s = src.trim();
  if (!s) return true; // 空 src 无意义
  if (REMOTE_RE.test(s)) return true;
  if (s.startsWith("#")) return true; // 锚点
  return false;
}

/** 把 URL 里的 `%20` 这类编码还原成文件名（中文路径常被编码）。 */
function decodeUrlPath(p: string): string {
  try {
    return decodeURIComponent(p);
  } catch {
    return p; // 非法编码（比如文件名里真的有 %）—— 原样用
  }
}

/**
 * 从「markdown 里写的本地路径」算出实际要读的路径。
 *
 * 图片（`![](img/a.png)`）和文件链接（`[文档](./a.md)`）共用同一套规则 ——
 * 两者都是相对 md 文件所在目录解析。
 *
 * 规则（顺序很重要）：
 *   1. Windows 盘符 / UNC → 已经是绝对路径，只统一分隔符
 *   2. md 自身是相对路径 → **结果也保持相对**。
 *      `@ref` chip 与搜索结果传进来的是相对工作区的路径（后端 read_file /
 *      read_bytes 会按 work_dir 解析）。这种上下文下绝不能补前导 `/` ——
 *      那会被当成磁盘根，后端就找不到工作区里那个文件了。
 *   3. POSIX 且 md 是绝对路径，src 以 `/` 开头 → 真·绝对路径，原样用
 *   4. 其余 → 相对 md 所在目录，消解 `.` / `..`
 *
 * 分隔符：Windows 上下文统一成 `\`（后端走 std::fs，统一更省心）。
 */
export function resolveLocalPath(src: string, mdFilePath: string): string {
  const raw = decodeUrlPath(src.trim().split("#")[0].split("?")[0]);
  if (!raw) return "";

  const isWin = WIN_ABS_RE.test(mdFilePath) || mdFilePath.includes("\\");
  /** md 路径本身是不是相对的（相对工作区，由后端按 work_dir 解析） */
  const mdIsRelative = isWin
    ? !WIN_ABS_RE.test(mdFilePath) && !UNC_RE.test(mdFilePath)
    : !mdFilePath.startsWith("/");

  // 1) src 已经是绝对路径
  if (WIN_ABS_RE.test(raw) || UNC_RE.test(raw)) return isWin ? raw.replace(/\//g, "\\") : raw;
  if (!isWin && !mdIsRelative && raw.startsWith("/")) return raw; // 真·POSIX 绝对路径

  // 2) 拿 md 所在目录
  const sep = isWin ? "\\" : "/";
  const normMd = isWin ? mdFilePath.replace(/\//g, "\\") : mdFilePath;
  const idx = normMd.lastIndexOf(sep);
  const dir = idx >= 0 ? normMd.slice(0, idx) : "";

  // 3) 拼接 + 消解 . / ..
  const parts = (dir ? dir.split(sep) : []).concat(raw.replace(/\\/g, "/").split("/"));
  const out: string[] = [];
  for (const seg of parts) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      // 越过根就停住（路径已经无效，交给后端报 File not found）
      if (out.length > 0 && !/^[a-zA-Z]:$/.test(out[out.length - 1])) out.pop();
      continue;
    }
    out.push(seg);
  }
  if (isWin) {
    // 还原盘符分隔：["C:", "dir", "a.png"] → "C:\dir\a.png"
    return out.join("\\").replace(/^([a-zA-Z]:)\\?/, "$1\\");
  }
  // 相对 md → 相对结果（交给后端按 work_dir 解析）；绝对 md → POSIX 绝对路径
  return mdIsRelative ? out.join("/") : "/" + out.join("/");
}

/**
 * 从渲染后的 HTML 里挑出所有**需要读本地磁盘**的图片。
 *
 * 远程 URL / data URL / 锚点一律跳过 —— 它们交给浏览器自己处理。
 * 同一路径只返回一次（同一张图在文中出现多次时不必读两遍）。
 */
export function collectLocalImages(html: string, mdFilePath: string): LocalImageRef[] {
  const out: LocalImageRef[] = [];
  const seen = new Set<string>();
  IMG_SRC_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = IMG_SRC_RE.exec(html)) !== null) {
    const src = m[2] ?? m[3] ?? "";
    if (isRemoteOrDataUrl(src)) continue;
    const absPath = resolveLocalPath(src, mdFilePath);
    if (!absPath || seen.has(absPath)) continue;
    seen.add(absPath);
    out.push({ src, absPath });
  }
  return out;
}

/** 扩展名 → MIME。与 FilePreview / ImageItem 的映射保持一致。 */
const MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  ico: "image/x-icon",
  svg: "image/svg+xml",
  avif: "image/avif",
};

export function imageMimeOf(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return MIME[ext] ?? "image/png";
}

/**
 * 把 HTML 里所有指向 `src` 的 `<img src="src">` 换成给定的 data URL。
 *
 * 用**属性级**替换而不是全局字符串替换：`src` 可能出现在正文里
 * （比如代码块里贴了同样的路径），替换到正文会改坏内容。
 */
export function replaceImageSrc(html: string, src: string, dataUrl: string): string {
  const escaped = src.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // 只匹配 img 标签内、引号包住的完整 src 值
  const re = new RegExp(`(<img\\b[^>]*?\\bsrc\\s*=\\s*)("${escaped}"|'${escaped}')`, "gi");
  return html.replace(re, (_all, prefix: string) => `${prefix}"${dataUrl}"`);
}
