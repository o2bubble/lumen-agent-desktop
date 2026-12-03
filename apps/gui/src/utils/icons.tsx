import type { ReactNode } from "react";
import { FolderOpen, Search, ListTree, Code2, Layers, FolderKanban, Package, Grid3X3, LayoutGrid, Combine, File, Box, Settings, Terminal, ClipboardList, Wrench, Bot, MessageSquare, Pencil, History, Zap, Sparkles, LayoutDashboard, HelpCircle, Monitor, UserCog, User, Folder, Bug, StickyNote, Download, Stethoscope, GitBranch, Trash2, Megaphone, Database } from "lucide-react";
import type { IconKey, IconSpec } from "../types/layout";

const SIZE = 18;

/** IconKey → ReactNode 映射 — 布局里只存键，渲染时才取组件 */
export const Icons: Record<IconKey, ReactNode> = {
  // Panels
  editor: <Code2 size={SIZE} />,
  workers: <Wrench size={SIZE} />,
  plan: <ClipboardList size={SIZE} />,
  subagents: <Bot size={SIZE} />,
  messages: <MessageSquare size={SIZE} />,
  input: <Pencil size={SIZE} />,
  sessions: <History size={SIZE} />,
  skills: <Sparkles size={SIZE} />,
  files: <Folder size={SIZE} />,
  settings: <Settings size={SIZE} />,
  terminal: <Terminal size={SIZE} />,
  superDesktop: <LayoutDashboard size={SIZE} />,
  askQuestion: <HelpCircle size={SIZE} />,
  desktopItemView: <Monitor size={SIZE} />,
  profileManager: <UserCog size={SIZE} />,
  feedback: <Bug size={SIZE} />,
  update: <Download size={SIZE} />,
  announcement: <Megaphone size={SIZE} />,
  // Misc
  explorer: <FolderOpen size={SIZE} />,
  search: <Search size={SIZE} />,
  outline: <ListTree size={SIZE} />,
  compoundGroup: <Layers size={SIZE} />,
  file: <File size={SIZE} />,
  notes: <StickyNote size={SIZE} />,
  quickPrompts: <Zap size={SIZE} />,
  help: <HelpCircle size={SIZE} />,
  diagnostics: <Stethoscope size={SIZE} />,
  // 复合组图标候选池用
  folderKanban: <FolderKanban size={SIZE} />,
  package: <Package size={SIZE} />,
  grid3x3: <Grid3X3 size={SIZE} />,
  layoutGrid: <LayoutGrid size={SIZE} />,
  combine: <Combine size={SIZE} />,
  gitBranch: <GitBranch size={SIZE} />,
  user: <User size={SIZE} />,
  broom: <Trash2 size={SIZE} />,
  // 数据库类插件（数据库工作台）—— 圆柱体是数据库的通用符号，
  // 比 grid3x3 这种通用网格更能一眼看出是什么
  database: <Database size={SIZE} />,
  default: <Box size={SIZE} />,
};

/** 复合组图标候选池，右键循环切换 */
export const GROUP_ICON_POOL: IconKey[] = ["compoundGroup", "folderKanban", "package", "grid3x3", "layoutGrid", "combine"];

/**
 * 内置图标键的**运行时**白名单（TypeScript 的 IconKey 只是类型，校验 manifest
 * 需要一份值）。与 types/layout.ts 的联合类型同步 —— 加内置键时两处都要加。
 */
export const ICON_KEYS: ReadonlySet<string> = new Set<string>([
  "editor", "workers", "plan", "subagents", "messages", "input",
  "sessions", "skills", "files", "settings", "terminal", "superDesktop",
  "askQuestion", "desktopItemView", "profileManager", "feedback", "update",
  "explorer", "search", "outline", "compoundGroup", "file", "notes",
  "quickPrompts", "help", "diagnostics", "default", "user",
  "folderKanban", "package", "grid3x3", "layoutGrid", "combine", "gitBranch",
  "broom", "announcement", "database",
]);

export function isIconKey(v: string | undefined): v is IconKey {
  return !!v && ICON_KEYS.has(v);
}

/**
 * 插件自带的 SVG 图标：`svg:<viewBox>|<path 的 d>`。
 *
 * 白名单校验（只放行 SVG path 语法里会出现的字符）：
 *   · viewBox：数字、点、负号、空格
 *   · d：path 命令字母与数字/逗号/点/正负号/指数符号
 *
 * 只渲染 **一个 `<path>`**，不解析 HTML、不执行脚本、不引外部资源 ——
 * 与内置图标同等安全。不合规一律返回 null（调用方回退默认图标）。
 */
const SVG_SPEC = /^svg:([0-9.\- ]{1,40})\|([MmLlHhVvCcSsQqTtAaZz0-9.,\s+\-eE]{1,2000})$/;

/** 类型守卫：`svg:` 说明符（`startsWith` 本身不缩窄模板字面量联合类型） */
export function isSvgIconSpec(spec: IconSpec): spec is `svg:${string}` {
  return spec.startsWith("svg:");
}

export function parseSvgIcon(spec: string): { viewBox: string; path: string } | null {
  const m = SVG_SPEC.exec(spec);
  if (!m) return null;
  const viewBox = m[1].trim();
  const path = m[2].trim();
  if (!viewBox || !path) return null;
  return { viewBox, path };
}

/**
 * manifest.icon → 可持久化的图标说明符。
 *
 *   · 内置键（"gitBranch" 等）→ 原样
 *   · `svg:<viewBox>|<path>`   → 校验通过才采纳（防止插件塞进任意字符串）
 *   · 其他/缺失                → "grid3x3"（与改造前的兜底一致）
 */
export function resolveManifestIcon(raw: string | undefined): IconSpec {
  if (isIconKey(raw)) return raw;
  if (raw && raw.startsWith("svg:") && parseSvgIcon(raw)) return raw as IconSpec;
  return "grid3x3";
}

/** 把 IconSpec 渲染成节点：内置键查表，`svg:` 解析成 path，其余回退 default。 */
export function iconFor(spec?: IconSpec | null): ReactNode {
  if (!spec) return Icons.default;
  if (spec.startsWith("svg:")) {
    const p = parseSvgIcon(spec);
    if (!p) return Icons.default;
    return (
      // 与 lucide 同样的绘制约定：24 网格、描边、颜色跟随文字
      <svg
        viewBox={p.viewBox}
        width={SIZE}
        height={SIZE}
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <path d={p.path} />
      </svg>
    );
  }
  return Icons[spec as IconKey] ?? Icons.default;
}
