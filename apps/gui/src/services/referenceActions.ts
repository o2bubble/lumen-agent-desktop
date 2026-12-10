import type { Reference } from "../types/reference";
import { editorStore, isPreviewable } from "../stores/editorStore";
import { getTree, findTabByPanelId, findGroup, ensureGroupVisible, setActiveTab, setActiveChild } from "../stores/layoutStore";
import { switchSession } from "../components/chat/useChatBridge";
import { addStatusMessage } from "../stores/statusMsgStore";
import { fileService } from "./fileService";

/**
 * 把相对路径解析成实际存在的绝对路径；解析不到就原样返回。
 *
 * 后端 `resolve_open_path` 会先按工作区拼，找不到再沿祖先目录找
 * （AI 有时按仓库根给相对路径，而工作区可能只是仓库的子目录）。
 * 非 Tauri 环境（浏览器内跑组件）没有后端，直接用原值。
 */
async function resolveOpenPath(path: string): Promise<string> {
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    const resolved = await invoke<string | null>("resolve_open_path", { path });
    return resolved ?? path;
  } catch {
    return path;
  }
}

/**
 * 在编辑器里打开一个路径 —— **全应用唯一的入口**，按类型分流：
 * - 插件声明的文件类型（Office 文档等，见 `pluginFileTypes`）→ `openPreview`，
 *   由 PreviewSurface 路由到插件面板渲染（与文件树双击同一条路）
 * - 图片 / PDF（`isPreviewable`）→ `openPreview`（由 FilePreview 用 read_bytes 加载）
 * - 其它（文本）→ 读内容后 `openFile`
 * - 读失败（二进制 / 超大 / 特殊文件）→ **回退到资源管理器**并提示，不让用户"点了没反应"
 *
 * 插件类型必须**排在文本读取之前**：.docx 当文本读必然失败，最后落到
 * 资源管理器兜底 —— 用户明明装了 office-preview、点交付卡片却只弹资源管理器
 * （2026-12-10 用户实测）。文件树（FileBrowserPanel）早就走插件分流了，这里漏了。
 *
 * 抽成公开函数是因为这条分流逻辑被多处需要（消息里的路径链接、划词工具栏、
 * 引用跳转…）。各写一份的话，改了一处忘了另一处就会出现"这里能开、那里打不开"
 * 的不一致 —— 之前 MessageItem 就踩过（只走 readFile，图片读出乱码被静默吞掉）。
 *
 * @returns 是否成功打开（回退到资源管理器也算成功）
 */
export async function openPathInEditor(originalPath: string, opts?: {
  /** 需要额外提示的使用场景（默认静默成功 —— 打开本身已是反馈） */
  silent?: boolean;
}): Promise<boolean> {
  if (!originalPath) return false;
  // 先解析成**实际存在的绝对路径**再打开，后续 tab/保存/签名全用这个。
  // 为什么要在这一层做：AI 给的相对路径未必以工作区为基准（工作区可能只是
  // 仓库的子目录），Rust 侧会沿祖先目录找回。但若 tab 仍存原始相对路径，
  // 「打开成功 → 编辑 → 保存」会写到工作区下的错误位置（save_file 不解析）。
  const path = await resolveOpenPath(originalPath);
  const name = path.split(/[/\\]/).pop() || path;
  // 插件声明的文件类型优先（与 FileBrowserPanel 的 openFileAt 同序）
  let pluginHandled = false;
  try {
    const { findFileTypeHandler } = await import("./pluginFileTypes");
    pluginHandled = !!findFileTypeHandler(path);
  } catch {
    pluginHandled = false; // 插件清单不可用 → 按原分流走
  }
  if (pluginHandled || isPreviewable(path)) {
    editorStore.openPreview(path, name);
    return true;
  }
  try {
    const content = await fileService.readFile(path);
    editorStore.openFile(path, name, content);
    return true;
  } catch {
    // 编辑器打不开 → 回退资源管理器（至少让用户能定位到文件）
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("open_in_explorer", { path });
      if (!opts?.silent) {
        addStatusMessage(`无法在编辑器打开 ${name}，已在资源管理器中打开`, "info");
      }
      return true;
    } catch {
      addStatusMessage(`Cannot open: ${path}`, "error");
      return false;
    }
  }
}

/**
 * Execute the action for a reference — open file, locate panel, switch session, etc.
 */
export async function openReference(ref: Reference): Promise<boolean> {
  switch (ref.type) {
    case "file":
      return openFileAtLine(ref.path, ref.startLine);
    case "dir":
      // TODO: expand file tree to this directory; for now show status
      addStatusMessage(`Navigate to: ${ref.path}`, "info");
      return true;
    case "line":
      return openFileAtLine(ref.path, ref.startLine);
    case "panel": {
      const tree = getTree();
      const found = findTabByPanelId(tree, ref.path);
      if (found) {
        ensureGroupVisible(found.groupId);
        setActiveTab(found.groupId, found.tabId);
        if (found.childTabId) {
          setActiveChild(found.groupId, found.tabId, found.childTabId);
        }
        return true;
      }
      addStatusMessage(`Panel "${ref.path}" not found`, "warn");
      return false;
    }
    case "session":
      if (ref.path) {
        switchSession(ref.path);
        return true;
      }
      return false;
    case "paste":
      return true; // expand/collapse handled inline in ReferenceLink
    case "desktop": {
      const tree = getTree();
      const found = findTabByPanelId(tree, "super-desktop");
      if (found) {
        ensureGroupVisible(found.groupId);
        setActiveTab(found.groupId, found.tabId);
        return true;
      }
      addStatusMessage("Super Desktop panel not found", "warn");
      return false;
    }
    case "desktop-item": {
      // Activate the desktop panel first
      const tree = getTree();
      const found = findTabByPanelId(tree, "super-desktop");
      if (found) {
        ensureGroupVisible(found.groupId);
        setActiveTab(found.groupId, found.tabId);
      }
      // Emit event to focus the item
      const { windowBus } = await import("./windowBus");
      const { Events } = await import("./events");
      const itemId = ref.path.includes("/") ? ref.path.split("/").slice(1).join("/") : ref.path;
      windowBus.emit(Events.DESKTOP_ITEM_SELECTED, { itemId });
      return true;
    }
    case "note": {
      // Activate Notes panel
      const tree = getTree();
      const found = findTabByPanelId(tree, "notes");
      if (found) {
        ensureGroupVisible(found.groupId);
        setActiveTab(found.groupId, found.tabId);
      }
      // Emit event to load the note
      const { windowBus } = await import("./windowBus");
      const { Events } = await import("./events");
      windowBus.emit(Events.NOTE_SELECTED, { noteId: ref.path });
      return true;
    }
    default:
      addStatusMessage(`Unknown reference type: ${(ref as any).type}`, "warn");
      return false;
  }
}

async function openFileAtLine(path: string, line?: number): Promise<boolean> {
  const ok = await openPathInEditor(path, { silent: !line });
  if (ok && line) {
    const name = path.split(/[/\\]/).pop() || path;
    addStatusMessage(`Opened ${name} (line ${line})`, "info");
  }
  return ok;
}
