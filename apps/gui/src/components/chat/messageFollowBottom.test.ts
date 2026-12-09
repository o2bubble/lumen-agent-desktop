// ── 消息列表「跟随底部」判定 ──
//
// 用户实测：下部的计划面板展开后，消息列表的滚动数值受影响（这本身可接受），
// 但副作用是**自动滚动被解除** —— 之后新消息不再自动滚到底。
//
// 根因：面板展开/收起改变消息列表的 clientHeight，浏览器把 scrollTop 夹到新的
// max。夹到**底部**时 scrollTop 仍会变小（视口变大时），旧逻辑只看
// 「scrollTop 减小」就判定用户上滚，永久停止跟随。
//
// 判定规则抽成纯函数 nextFollowAfterScroll：
//  · 落点在底部            → 跟随
//  · 上滚且不在底部        → 停止跟随
//  · 内容收缩 / 视口变化夹取 → 保持原状态（除非落点回到了底部）

import { describe, it, expect } from "vitest";
import { nextFollowAfterScroll as next } from "./MessageList";

const atBottom = (height: number, viewport: number) => ({ top: height - viewport, height, viewport });

describe("nextFollowAfterScroll", () => {
  it("正常上滚（scrollTop 减小、不在底部）→ 停止跟随", () => {
    const prev = { top: 1000, height: 2000 };
    const cur = { top: 900, height: 2000, viewport: 600 };
    expect(next(true, prev, cur)).toBe(false);
  });

  it("上滚后回到真正的底部 → 恢复跟随", () => {
    const cur = atBottom(2000, 600); // top = 1400
    expect(next(false, { top: 900, height: 2000 }, cur)).toBe(true);
  });

  it("【本次 bug】下方面板收起 → 视口变大 → 浏览器夹取 scrollTop，落点仍在底部 → 继续跟随", () => {
    // 面板收起前：视口 400，滚到底 top = 1200（height 1600）
    // 面板收起后：视口 600，max top = 1000 → 浏览器把 1200 夹到 1000（仍到底）
    const prev = { top: 1200, height: 1600 };
    const cur = { top: 1000, height: 1600, viewport: 600 };
    expect(next(true, prev, cur)).toBe(true);
  });

  it("内容收缩（流式结束折叠工具输出）导致 scrollTop 被夹取 → 保持跟随", () => {
    const prev = { top: 1400, height: 2000 };
    const cur = { top: 900, height: 1500, viewport: 600 }; // 新 max = 900
    expect(next(true, prev, cur)).toBe(true);
  });

  it("未跟随时，内容收缩不会凭空开启跟随（仍不在底部）", () => {
    const prev = { top: 300, height: 2000 };
    const cur = { top: 200, height: 1900, viewport: 600 };
    expect(next(false, prev, cur)).toBe(false);
  });

  it("未跟随时，视口缩小（下方面板展开）不影响跟随状态", () => {
    const prev = { top: 300, height: 2000 };
    const cur = { top: 300, height: 2000, viewport: 400 };
    expect(next(false, prev, cur)).toBe(false);
  });

  it("已在底部时，任何事件都保持跟随（幂等）", () => {
    const bottom = atBottom(2000, 600);
    expect(next(true, bottom, bottom)).toBe(true);
    const shrunk = atBottom(1800, 600);
    expect(next(true, bottom, shrunk)).toBe(true);
  });

  it("2px 容差：夹取后的取整误差不算上滚", () => {
    const cur = { top: 1399, height: 2000, viewport: 600 }; // 差 1px 到底
    expect(next(true, { top: 1400, height: 2000 }, cur)).toBe(true);
  });

  it("上滚超过容差、但 scrollHeight 未变 → 停止跟随", () => {
    const cur = { top: 1395, height: 2000, viewport: 600 }; // 差 5px
    expect(next(true, { top: 1400, height: 2000 }, cur)).toBe(false);
  });
});
