// messageFilters.ts — 消息列表的过滤模式（纯函数，便于单测）
//
// 三种模式互斥，不是两个独立开关：同时开「只看我发的」和「只看交付卡片」
// 必然得到空列表，没有意义。

import type { ChatMessage } from "../../stores/chatStore";
import { isDeliverTool } from "../../services/deliverSpec";

export type MessageFilter = "all" | "user" | "deliver";

/** 点同一个按钮两次 = 回到全部。 */
export function nextFilter(current: MessageFilter, clicked: Exclude<MessageFilter, "all">): MessageFilter {
  return current === clicked ? "all" : clicked;
}

/**
 * 按模式产出**面板实际渲染**的数组。
 *
 * 「只看交付」会把消息剥成只剩交付卡片：
 *   content 清空、thinking 去掉、toolUses 只留 deliver。
 *
 * 这样 `MessageItem` 不用加任何"精简模式"参数 —— 它本来就是
 * `{text && ...}` / `{message.thinking && ...}` 条件渲染，空值自然不画，
 * 剩下的正好是 `DeliverCard`。
 */
export function filterMessages(messages: ChatMessage[], mode: MessageFilter): ChatMessage[] {
  if (mode === "user") return messages.filter((m) => m.role === "user");
  if (mode !== "deliver") return messages;

  const out: ChatMessage[] = [];
  for (const m of messages) {
    const toolUses = (m.toolUses ?? []).filter((t) => isDeliverTool(t.name));
    if (toolUses.length === 0) continue;
    out.push({ ...m, content: "", thinking: undefined, toolUses });
  }
  return out;
}
