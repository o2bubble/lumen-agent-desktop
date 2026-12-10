// @vitest-environment happy-dom
//
// chip ↔ 原始文本映射（「还原为文本」）。
//
// 用户要求：粘贴内容被转成 chip 时，内存里保留原文并按 chip 一一映射；
// 不想以 chip 展示时可在 UI 上还原成原本的文本。

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  ensureChipId, registerChipRawText, chipRawTextOf, restoreChipToText, CHIP_ID_ATTR,
} from "./chipRawText";
import { extractContent } from "./composerText";

let container: HTMLDivElement;

beforeEach(() => {
  window.getSelection()?.removeAllRanges();
  container = document.createElement("div");
  container.contentEditable = "true";
  document.body.appendChild(container);
});

afterEach(() => {
  container.remove();
});

function makeChip(ref = "@ref{paste:abc}"): HTMLSpanElement {
  const chip = document.createElement("span");
  chip.contentEditable = "false";
  chip.dataset.ref = ref;
  chip.textContent = "📋 粘贴内容";
  container.appendChild(chip);
  return chip;
}

describe("ensureChipId", () => {
  it("首次分配，之后复用（撤销恢复的节点 id 不变）", () => {
    const chip = makeChip();
    const id = ensureChipId(chip);
    expect(id.length).toBeGreaterThan(0);
    expect(ensureChipId(chip)).toBe(id);
    expect(chip.getAttribute(CHIP_ID_ATTR)).toBe(id);
  });
});

describe("registerChipRawText / chipRawTextOf", () => {
  it("登记后可取回；未登记 → null", () => {
    const a = makeChip();
    const b = makeChip();
    registerChipRawText(a, "原始文本 A");
    expect(chipRawTextOf(a)).toBe("原始文本 A");
    expect(chipRawTextOf(b)).toBeNull();
  });

  it("一一对应：不同 chip 各存各的", () => {
    const a = makeChip();
    const b = makeChip();
    registerChipRawText(a, "A");
    registerChipRawText(b, "B");
    expect(chipRawTextOf(a)).toBe("A");
    expect(chipRawTextOf(b)).toBe("B");
  });

  it("空字符串不登记（没东西可还原）", () => {
    const chip = makeChip();
    registerChipRawText(chip, "");
    expect(chipRawTextOf(chip)).toBeNull();
  });
});

describe("restoreChipToText", () => {
  it("把 chip 还原成原文，光标停在文本末尾", () => {
    container.insertBefore(document.createTextNode("前面 "), container.firstChild);
    const chip = makeChip();
    registerChipRawText(chip, "C:\\Users\\me\\a.ts");

    const ok = restoreChipToText(chip);
    expect(ok).toBe(true);
    // chip 消失、原文出现、周围结构不动
    expect(container.querySelector("[data-ref]")).toBeNull();
    expect(extractContent(container)).toBe("前面 C:\\Users\\me\\a.ts");

    const sel = window.getSelection()!;
    expect(sel.rangeCount).toBe(1);
    expect(sel.getRangeAt(0).collapsed).toBe(true);
    expect(sel.getRangeAt(0).startOffset).toBe("C:\\Users\\me\\a.ts".length);
  });

  it("多行原文用 <br> 还原（与 composer 的换行表达一致）", () => {
    const chip = makeChip();
    registerChipRawText(chip, "第一行\n第二行\n\n第四行");
    expect(restoreChipToText(chip)).toBe(true);
    // extractContent 把 <br> 视作 \n
    expect(extractContent(container)).toBe("第一行\n第二行\n\n第四行");
    expect(container.querySelectorAll("br").length).toBe(3);
  });

  it("没登记过原文 → 不还原（返回 false，chip 保留）", () => {
    const chip = makeChip();
    expect(restoreChipToText(chip)).toBe(false);
    expect(container.querySelector("[data-ref]")).not.toBeNull();
  });

  it("同一段话里两个 chip 各还原各的", () => {
    const a = makeChip("@ref{file:a.ts}");
    registerChipRawText(a, "原文A");
    const b = makeChip("@ref{file:b.ts}");
    registerChipRawText(b, "原文B");

    // 未还原的 chip 在 extractContent 里贡献的是它的 @ref 文本（不是可见文字）
    expect(restoreChipToText(b)).toBe(true);
    expect(container.querySelectorAll("[data-ref]").length).toBe(1);
    expect(extractContent(container)).toBe("@ref{file:a.ts}原文B");

    expect(restoreChipToText(a)).toBe(true);
    expect(extractContent(container)).toBe("原文A原文B");
  });
});
