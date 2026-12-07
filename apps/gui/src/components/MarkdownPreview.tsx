// ── 编辑器 Markdown 渲染预览 — 只读视图 ──
// 用 renderMarkdownPreview 纯函数渲染, 套 md-body 样式(与消息区 markdown 一致)。
//
// ## 本地图片为什么要单独处理
//
// WebView 里的 `<img src="a.png">` 是**相对页面 URL** 请求的（dev 是
// http://localhost:1420/，打包后是 tauri://localhost/），所以 md 里写的相对
// 路径必然 404；绝对路径也不会被 Tauri 放行。唯一可行的是读盘转 data URL ——
// 与 FilePreview / 桌面 ImageItem 同一套 `read_bytes`。
//
// 读盘是异步的，所以流程是「先渲染 HTML → 找出本地图片 → 逐张读 → 替换 src」。
// 读失败的图保留原 src（浏览器显示破图），并在控制台留一行原因。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { renderMarkdownPreview } from "../utils/markdownPreview";
import { collectLocalImages, imageMimeOf, replaceImageSrc, resolveLocalPath } from "../utils/mdImagePaths";
import { localLinkPath } from "../utils/linkOpen";
import { normalizeAnchor } from "../utils/headingSlug";
import { openPathInEditor } from "../services/referenceActions";

interface Props {
  content: string;
  /**
   * md 文件自身的绝对路径 —— 用来解析图片的相对路径。
   *
   * 缺省时跳过本地图片解析：没有基准目录就无从解析，硬猜只会读错文件。
   * （只渲染一段 markdown 字符串、没有文件上下文的场景就是这么用的。）
   */
  path?: string;
}

export default function MarkdownPreview({ content, path }: Props) {
  const html = useMemo(() => renderMarkdownPreview(content), [content]);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  // 已解析出来的图片：原 src → data URL；读失败记 null
  const [images, setImages] = useState<Record<string, string | null>>({});
  const inflight = useRef<Set<string>>(new Set());

  // 内容或文件变了 → 丢掉旧的解析结果
  useEffect(() => {
    setImages({});
    inflight.current = new Set();
  }, [html, path]);

  useEffect(() => {
    if (!path) return;
    const refs = collectLocalImages(html, path);
    if (refs.length === 0) return;

    let cancelled = false;
    void (async () => {
      const mod = await import("@tauri-apps/api/core").catch(() => null);
      if (!mod || cancelled) return;
      for (const ref of refs) {
        if (cancelled) return;
        if (inflight.current.has(ref.src)) continue;
        inflight.current.add(ref.src);
        try {
          const b64: string = await mod.invoke("read_bytes", { path: ref.absPath });
          if (cancelled) return;
          setImages((prev) => ({
            ...prev,
            [ref.src]: `data:${imageMimeOf(ref.absPath)};base64,${b64}`,
          }));
        } catch (e) {
          if (cancelled) return;
          // 保留原 src（浏览器显示破图），但留一条线索便于排查路径写错
          console.warn(`[MarkdownPreview] 图片读取失败: ${ref.absPath}`, e);
          setImages((prev) => ({ ...prev, [ref.src]: null }));
          inflight.current.delete(ref.src); // 允许后续重试（文件稍后创建）
        }
      }
    })();
    return () => { cancelled = true; };
  }, [html, path]);

  // 把已解析的图注入 HTML；没解析出来的保持原样
  const finalHtml = useMemo(() => {
    let out = html;
    for (const [src, dataUrl] of Object.entries(images)) {
      if (dataUrl) out = replaceImageSrc(out, src, dataUrl);
    }
    return out;
  }, [html, images]);

  /**
   * 页内锚点跳转（`[见第二节](#第二节)`）。
   *
   * marked 默认不给标题生成 id，所以这类链接原本点了没反应；
   * markdownPreview 现在按 GitHub 规则给每个标题加了 id，这里负责滚动过去。
   * 找到 → 滚过去；找不到 → 什么也不做（比跳到页顶更不意外）。
   */
  const scrollToAnchor = useCallback((fragment: string) => {
    const root = scrollRef.current;
    if (!root) return;
    const want = normalizeAnchor(fragment);
    if (!want) return;
    for (const h of root.querySelectorAll<HTMLElement>("h1[id],h2[id],h3[id],h4[id],h5[id],h6[id]")) {
      if (normalizeAnchor(h.id) === want) {
        h.scrollIntoView({ block: "start", behavior: "smooth" });
        return;
      }
    }
  }, []);

  /**
   * 链接点击：本地文件 → 在编辑器打开。
   *
   * 为什么需要：App 的全局链接处理器只认 http(s)；本地路径它只 `preventDefault`
   * 防止主 GUI 被导航替换，**但不做任何事** —— 表现就是"点了没反应"。
   *
   * 分工：http(s) 与锚点留给全局处理器（它有内置窗口 / 系统浏览器 / 右键菜单
   * 三档），这里只接管「指向本地文件」的那一类。
   */
  const handleClick = useCallback(
    (e: React.MouseEvent) => {
      if (!path) return;
      const anchor = (e.target as Element | null)?.closest?.("a[href]");
      if (!anchor) return;
      const href = anchor.getAttribute("href") ?? "";
      // 页内锚点：滚到对应标题（全局处理器对 # 什么都不做）
      if (href.startsWith("#")) {
        e.preventDefault();
        scrollToAnchor(href);
        return;
      }
      const local = localLinkPath(href);
      if (!local) return; // 外链 / mailto… 交给全局处理器
      // 全局处理器挂在 document 的 **capture 阶段**，此刻已先跑过一遍：它对本地
      // 路径只 preventDefault（防主 GUI 被导航替换）、不做别的。这里再调一次是
      // 自保 —— 万一将来全局处理器被移除，点链接也不会把 GUI 导走。
      e.preventDefault();
      // 相对**本 md 所在目录**解析（与图片同一套规则），再交给统一打开入口
      void openPathInEditor(resolveLocalPath(local, path));
    },
    [path, scrollToAnchor],
  );

  // 外层撑满编辑区(bg-root 填满, 两侧不露出编辑器残留), 文字在内层保持阅读宽度居中
  return (
    <div
      ref={scrollRef}
      style={{ height: "100%", overflow: "auto", backgroundColor: "var(--bg-root)" }}
      onClick={handleClick}
    >
      <div
        className="md-body"
        style={{
          maxWidth: 820,
          margin: "0 auto",
          padding: "12px 24px",
          color: "var(--fg-primary)",
          fontFamily: "var(--font-sans)",
          fontSize: "calc(var(--font-scale, 1) * 14px)",
          lineHeight: 1.6,
        }}
        dangerouslySetInnerHTML={{ __html: finalHtml }}
      />
    </div>
  );
}
