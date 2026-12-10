// ── chip → 原始文本 的映射（「还原为文本」用）──
//
// 用户要求（2026-12-10）：粘贴内容触发「转成 chip」时，在内存里保留一份原始
// raw text，并与 chip 一一对应；用户若不希望看到 chip，可以在 UI 上把它还原成
// 原本的文本。
//
// 设计要点：
// · **只存在内存**：这是输入框的编辑态，不落盘、不进撤销栈（撤销栈存的是
//   innerHTML，chip 带 data-chip-id，映射在模块里跨撤销/重做仍然有效）。
// · 映射按 chip id 而不是 DOM 节点 —— 撤销恢复 innerHTML 会重建节点，id 不变。
// · 有上限（FIFO）—— 输入框反复粘贴也只是一点字符串，但不能无限涨。
// · 删除 chip 时**不删映射**：用户可能 Ctrl+Z 撤销恢复；有上限兜底即可。

const chipRawById = new Map<string, string>();
const MAX_CHIP_RAW = 200;

export const CHIP_ID_ATTR = "data-chip-id";

let seq = 0;

/** 给 chip 分配稳定 id（已分配则复用 —— 撤销恢复的节点来自 innerHTML，id 已在） */
export function ensureChipId(chip: HTMLElement): string {
  const existing = chip.getAttribute(CHIP_ID_ATTR);
  if (existing) return existing;
  // crypto.randomUUID 在部分测试环境缺失 → 退化为序号
  const id = typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `chip-${++seq}`;
  chip.setAttribute(CHIP_ID_ATTR, id);
  return id;
}

/** 记录某 chip 的原始文本（粘贴转换时调用） */
export function registerChipRawText(chip: HTMLElement, rawText: string): void {
  if (!rawText) return;
  const id = ensureChipId(chip);
  chipRawById.delete(id); // 重新登记时挪到队尾
  chipRawById.set(id, rawText);
  while (chipRawById.size > MAX_CHIP_RAW) {
    const oldest = chipRawById.keys().next().value;
    if (oldest === undefined) break;
    chipRawById.delete(oldest);
  }
}

/** 该 chip 的原始文本（没有登记过 → null） */
export function chipRawTextOf(chip: HTMLElement): string | null {
  const id = chip.getAttribute(CHIP_ID_ATTR);
  if (!id) return null;
  return chipRawById.get(id) ?? null;
}

/**
 * 把 chip 就地还原成它原本的文本（多行粘贴 → 保持换行）。
 *
 * 用 `<br>` 表达换行 —— 与 contenteditable 的既有结构一致（extractContent 把
 * `<br>` 视为 `\n`）。光标放到还原文本的末尾。
 *
 * @returns 是否真的还原了（没登记过原始文本 → false，调用方据此不提供该菜单项）
 */
export function restoreChipToText(chip: HTMLElement): boolean {
  const raw = chipRawTextOf(chip);
  if (raw === null) return false;
  const parent = chip.parentNode;
  if (!parent) return false;

  const lines = raw.split("\n");
  const nodes: Node[] = [];
  lines.forEach((line, i) => {
    if (i > 0) nodes.push(document.createElement("br"));
    if (line) nodes.push(document.createTextNode(line));
  });
  for (const n of nodes) parent.insertBefore(n, chip);
  parent.removeChild(chip);

  // 光标放到最后一段文本之后
  const last = [...nodes].reverse().find((n) => n.nodeType === Node.TEXT_NODE) as Text | undefined;
  const sel = window.getSelection();
  if (last && sel) {
    const range = document.createRange();
    range.setStart(last, last.length);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
  }
  return true;
}
