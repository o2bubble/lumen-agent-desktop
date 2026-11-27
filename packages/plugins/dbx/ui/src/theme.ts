import { useEffect, useState } from "react";

export type Theme = "light" | "dark";

function normalize(t: unknown): Theme {
  return t === "light" ? "light" : "dark";
}

/** 首帧就定下来：URL 上的 ?theme= 优先，别等 postMessage（会先闪一下暗色）。 */
function initialTheme(): Theme {
  const p = new URLSearchParams(location.search);
  return normalize(p.get("theme"));
}

/**
 * 主题跟随宿主。
 *
 * 两条来源缺一不可：
 *   · URL 的 ?theme= —— 面板 iframe 首次加载时带，保证首帧正确
 *   · postMessage —— 用户中途切换主题时宿主推过来
 *
 * 宿主的消息形状是插件协议的一部分：`{source:"plugin:host", kind:"theme",
 * payload:{theme}}`。只认这个形状，别猜别的字段名。
 */
export function useHostTheme(): Theme {
  const [theme, setTheme] = useState<Theme>(initialTheme);

  useEffect(() => {
    document.body.classList.toggle("theme-light", theme === "light");
  }, [theme]);

  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      const d = ev.data as { source?: string; kind?: string; payload?: { theme?: unknown } } | null;
      if (!d || d.source !== "plugin:host" || d.kind !== "theme") return;
      setTheme(normalize(d.payload?.theme));
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  return theme;
}

/** 面板参数（端口等）也走 URL —— 与主题同一个来源，读一次即可。 */
export function panelParams() {
  const p = new URLSearchParams(location.search);
  return {
    port: p.get("port") ?? "",
    theme: normalize(p.get("theme")),
  };
}
