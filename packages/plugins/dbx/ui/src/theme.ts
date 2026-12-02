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
 * 主题是否由宿主接管。
 *
 * 宿主打开插件面板时**一定**会在 iframe URL 上带 `?theme=`；独立打开
 * （开发时直接开 dist/index.html）则没有。用这个判定，而不是探测
 * `window.parent` —— 后者在开发工具里也可能不相等，不可靠。
 */
export function hostControlsTheme(): boolean {
  const p = new URLSearchParams(location.search);
  const t = p.get("theme");
  return t === "light" || t === "dark";
}

/* ── 主题存储 ────────────────────────────────────────────────
   两种来源：
     · 宿主接管（iframe 带 ?theme=）：URL 首帧 + postMessage 中途推送
     · 独立运行：读 localStorage，顶栏按钮可切换
   用模块级订阅而不是把状态塞进某个组件，是因为面板里有多处要读主题
   （编辑器、图表、审批浮窗），它们必须始终一致。 */

const STANDALONE_KEY = "dbx-theme";

let current: Theme = initialTheme();
const listeners = new Set<(t: Theme) => void>();

function emit(next: Theme) {
  current = next;
  document.body.classList.toggle("theme-light", next === "light");
  listeners.forEach((fn) => fn(next));
}

/** 独立运行时的初始值：有存档用存档，否则暗色。 */
function initStandalone(): void {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(STANDALONE_KEY);
  } catch {
    /* 隐私模式读不了 localStorage —— 退回默认暗色 */
  }
  emit(saved === "light" ? "light" : "dark");
}

/**
 * 独立运行时的切换入口。宿主接管时是**无操作** ——
 * 主题归宿主所有，插件自己再切就是打架。
 */
export function toggleTheme(): void {
  if (hostControlsTheme()) return;
  const next: Theme = current === "dark" ? "light" : "dark";
  emit(next);
  try {
    localStorage.setItem(STANDALONE_KEY, next);
  } catch {
    /* 存不下就算了，本次会话仍然生效 */
  }
}

/**
 * 宿主的主题推送。形状是插件协议的一部分：`{source:"plugin:host",
 * kind:"theme", payload:{theme}}`。只认这个形状，别猜别的字段名。
 */
function onHostTheme(ev: MessageEvent): void {
  const d = ev.data as { source?: string; kind?: string; payload?: { theme?: unknown } } | null;
  if (!d || d.source !== "plugin:host" || d.kind !== "theme") return;
  // 宿主推送优先于本地状态：内嵌形态下主题永远归宿主
  emit(normalize(d.payload?.theme));
}

/** 模块级只初始化一次 —— 逐个组件挂载时再初始化会把中途切的主题冲回去。 */
let initialized = false;

function ensureInitialized(): void {
  if (initialized) return;
  initialized = true;
  if (hostControlsTheme()) emit(initialTheme());
  else initStandalone();
  window.addEventListener("message", onHostTheme);
}

/**
 * 主题跟随宿主 / 独立运行。
 *
 * 面板里**多个组件**都会读主题（主面板、图表、编辑器、审批浮窗），它们必须
 * 始终一致。所以初始化与宿主监听都放在模块级、只做一次（`ensureInitialized`）：
 * 早先每个 useHostTheme 各自跑一遍初始化，后挂载的组件（比如第一次打开图表
 * 标签）会用 URL 里的**初始**主题覆盖掉宿主中途推过来的新主题。
 */
export function useHostTheme(): Theme {
  const [theme, setTheme] = useState<Theme>(() => current);

  useEffect(() => {
    listeners.add(setTheme);
    ensureInitialized();
    setTheme(current);
    document.body.classList.toggle("theme-light", current === "light");
    return () => {
      listeners.delete(setTheme);
    };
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
