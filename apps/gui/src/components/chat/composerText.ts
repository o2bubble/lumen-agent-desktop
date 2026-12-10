// ── 输入框（contenteditable）内容的提取与「是否算内容」判定 ──
//
// 从 InputArea 抽出来单独成模块：判定语义有坑（见 ZERO_WIDTH_CHARS），
// 需要能脱离整个组件做单测。

/** contenteditable 遍历：文本节点 → 文本，chip → 其 @ref 文本，<br> → 换行 */
export function extractContent(container: HTMLElement): string {
  let result = "";
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      result += (node.textContent || "").replace(/\u00A0/g, " ");
    } else if (node instanceof HTMLElement) {
      if (node.dataset.ref) {
        result += node.dataset.ref;
      } else if (node.tagName === "BR") {
        result += "\n";
      } else {
        for (const child of node.childNodes) walk(child);
      }
    }
  };
  for (const child of container.childNodes) walk(child);
  return result.trim();
}

/**
 * 零宽字符：零宽空格 / 零宽连接符 / 词连接符。
 *
 * 它们**不是** JS 的空白字符（`trim()` 不会去掉 \u200B），却完全不可见。
 * 从别处粘贴富文本、或某些输入法回填时会把它们带进 composer —— 于是
 * 「看起来是空的」输入框被当成有内容（回复引用前多插一个空行，用户实测）。
 */
const ZERO_WIDTH_CHARS = /[\u200B-\u200D\u2060]/g;

/** 输入框是否有**可见**内容（非空白的文字，或任意 chip） */
export function hasContent(container: HTMLElement): boolean {
  return /\S/.test(extractContent(container).replace(ZERO_WIDTH_CHARS, ""));
}
