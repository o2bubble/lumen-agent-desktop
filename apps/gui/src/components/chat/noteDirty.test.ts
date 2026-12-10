// ── noteDirty：笔记「有未保存改动吗」的唯一判定 ──
//
// 三处消费者（防抖短路 / 远端覆盖保护 / 保存 changed 计算）都用它 ——
// 任一字段漏判都会表现为「看着保存了其实没发」或「别人的写入被静默忽略」。

import { describe, it, expect } from "vitest";
import { isNoteDirty } from "./noteDirty";

const base = { title: "标题", content: "正文", scope: "global", tags: ["a", "b"] };

describe("isNoteDirty", () => {
  it("完全相同 → false", () => {
    expect(isNoteDirty({ ...base }, { ...base })).toBe(false);
  });

  it.each([
    ["title", { title: "新标题" }],
    ["content", { content: "改过的正文" }],
    ["scope", { scope: "proj:notes" }],
  ])("%s 不同 → true", (_n, patch) => {
    expect(isNoteDirty({ ...base, ...patch }, base)).toBe(true);
  });

  it("tags 内容不同 → true", () => {
    expect(isNoteDirty({ ...base, tags: ["a"] }, base)).toBe(true);
    expect(isNoteDirty({ ...base, tags: ["a", "c"] }, base)).toBe(true);
  });

  it("tags 仅顺序不同 → true（内容数组，顺序不同就要发保存）", () => {
    expect(isNoteDirty({ ...base, tags: ["b", "a"] }, base)).toBe(true);
  });

  it("任一侧缺失 → false（没有可比较的基线）", () => {
    expect(isNoteDirty(null, base)).toBe(false);
    expect(isNoteDirty(base, null)).toBe(false);
    expect(isNoteDirty(undefined, undefined)).toBe(false);
  });
});
