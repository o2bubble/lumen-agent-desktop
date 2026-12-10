// ── 笔记「有未保存改动吗」的唯一判定 ──
//
// 三处消费者：自动保存防抖的短路、AI/其他窗口写入时的覆盖保护、保存时的
// changed 计算。判定散成三份时，漏一个字段就会出现「看起来保存了其实没发」
// 或「别人的写入把我的输入覆盖了」——集中在这里。

export interface NoteDirtyFields {
  title: string;
  content: string;
  scope: string;
  tags: string[];
}

/**
 * 内容字段是否与上次保存的快照不同。
 *
 * 不做 id 比较 —— 调用方各自需要「同 id 且有差异」的语义（切笔记时冲刷
 * pending 保存要允许跨 id 判定 changed 字段）。任一侧缺失 → false（没有
 * 可比较的基线，不视为改动）。
 */
export function isNoteDirty(
  current: NoteDirtyFields | null | undefined,
  saved: NoteDirtyFields | null | undefined,
): boolean {
  if (!current || !saved) return false;
  return current.title !== saved.title
    || current.content !== saved.content
    || current.scope !== saved.scope
    || JSON.stringify(current.tags) !== JSON.stringify(saved.tags);
}
