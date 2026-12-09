/**
 * 领域事件 → 通用「面板数据更新」信号的**桥**。
 *
 * ## 为什么需要它
 *
 * 布局组的「更新时自动展开」只听 `Events.PANEL_UPDATED`。改面板数据的地方
 * 天然会发自己的领域事件（`FILE_CHANGED` / `NOTES_CHANGED` …），让每个发射点
 * 都额外补一句 `PANEL_UPDATED` 有两个问题：
 *
 *  1. **发射点分散** —— `FILE_CHANGED` 有 4 处、`NOTES_CHANGED` 有 2 处，
 *     漏一处就是「某个操作路径下不展开」这种难查的 bug。
 *  2. **语义重复** —— 「数据变了」已经被领域事件表达过一次了。
 *
 * 桥把它收敛成**一张表**：订阅领域事件，翻译成 `PANEL_UPDATED` 转发。
 * 加一个新面板 = 表里加一行。
 *
 * ## 设计取舍
 *
 * - 桥**不做去抖**：布局侧只在组**折叠着**时才动手（已展开的直接忽略），
 *   高频事件（终端输出、文件保存）不会造成视觉抖动。
 * - 表里刻意**不包含** `TERMINAL_CHANGED` / `EDITOR_CHANGED`：前者每行输出
 *   都发（每秒几十次），后者是用户正在编辑的面板 —— 都不该触发「弹开让我看」。
 *   需要时在表里加一行即可，但请先想清楚频率。
 * - 面板 id 必须与 `services/panelDefs.tsx` 的注册 id 一致。
 */

import { windowBus } from "./windowBus";
import { Events } from "./events";

/** 领域事件 → 面板 id。加新面板在这里加一行。 */
const BRIDGE: { event: (typeof Events)[keyof typeof Events]; panelId: string }[] = [
  { event: Events.FILE_CHANGED, panelId: "files" },
  { event: Events.NOTES_CHANGED, panelId: "notes" },
  { event: Events.DESKTOP_CHANGED, panelId: "super-desktop" },
  // 「插入到输入框」的各条通路（快捷提示 / 命令面板 / 划词发送 / 文件引用 / MCP）。
  // 对输入区面板来说这就是数据更新 —— 组折叠着时应展开让用户看到插入了什么。
  // 只在**程序化插入**时发（不是每敲一个字），频率与用户操作同级。
  { event: Events.CHAT_INSERT_TEXT, panelId: "chat-input" },
  { event: Events.CHAT_ADD_REFERENCE, panelId: "chat-input" },
];

let installed = false;
let disposers: (() => void)[] = [];

/** 安装桥。幂等 —— 重复调用只有第一次生效。 */
export function installPanelUpdateBridge(): void {
  if (installed) return;
  installed = true;
  for (const { event, panelId } of BRIDGE) {
    disposers.push(windowBus.on(event, () => {
      windowBus.emit(Events.PANEL_UPDATED, { panelId });
    }));
  }
}

/** 测试用：拆掉已安装的桥（真的退订）并复位标记。 */
export function _uninstallPanelUpdateBridge(): void {
  disposers.forEach((off) => off());
  disposers = [];
  installed = false;
}

/** 测试用：读取桥表（断言映射完整性用）。 */
export function _panelUpdateBridgeEntries(): readonly { event: string; panelId: string }[] {
  return BRIDGE;
}
