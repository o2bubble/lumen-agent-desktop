// @vitest-environment happy-dom
//
// 浮动思考指示器：真 DOM 行为。
//
// 数据源与状态条相同（CHAT_STATE_CHANGED）。这里验证：
//  · 流式开始 → 指示器可见并显示「思考中...」；
//  · 流式结束 → 隐藏（opacity 0，保留在 DOM 里做淡出过渡）；
//  · 等首包 / 卡顿 → kind 变化（颜色与文案不同）；
//  · pointer-events: none（不能挡住消息选中复制）。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { ChatThinkingIndicator } from "./ChatThinkingIndicator";
import { windowBus } from "../../services/windowBus";
import { Events } from "../../services/events";
import { emptyChatState } from "../../chat/chatReduce";
import { ENTER_DECISION_SECS } from "../../utils/streamStallDecision";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-09T12:00:00Z"));
  // sticky 值跨用例残留 —— 不清的话上一用例的 connected=true 会在挂载时回放
  windowBus.clearSticky(Events.CHAT_STATE_CHANGED);
  windowBus.clearSticky(Events.SETTINGS_CHANGED);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

function emitState(partial: Record<string, unknown>) {
  act(() => {
    windowBus.emit(
      Events.CHAT_STATE_CHANGED,
      { state: { ...emptyChatState(), connected: true, ...partial } },
      { sticky: true },
    );
  });
}

function indicator() {
  return container.querySelector("[data-thinking-indicator]") as HTMLElement | null;
}

describe("ChatThinkingIndicator", () => {
  it("流式开始 → visible + 显示「思考中」，出现态带过渡（opacity 1）", () => {
    act(() => { root.render(<ChatThinkingIndicator />); });
    emitState({ streaming: true, lastStreamEventAt: Date.now() });
    const el = indicator()!;
    expect(el.dataset.thinkingKind).toBe("thinking");
    expect(el.dataset.thinkingIndicator).toBe("visible");
    expect(el.style.opacity).toBe("1");
    expect(el.textContent).toContain("思考中");
  });

  it("流式结束 → hidden（opacity 0，淡出保留 DOM）", () => {
    act(() => { root.render(<ChatThinkingIndicator />); });
    emitState({ streaming: true, lastStreamEventAt: Date.now() });
    emitState({ streaming: false });
    const el = indicator()!;
    expect(el.dataset.thinkingKind).toBe("idle");
    expect(el.dataset.thinkingIndicator).toBe("hidden");
    expect(el.style.opacity).toBe("0");
  });

  it("等首包 → waiting；超阈值 → stalled 且秒数实时更新", () => {
    act(() => { root.render(<ChatThinkingIndicator />); });
    const started = Date.now();
    emitState({ streaming: true, awaitingFirstChunk: true, lastStreamEventAt: started });
    expect(indicator()!.dataset.thinkingKind).toBe("waiting");

    // 时间越过阈值 → 每秒 ticker 把卡顿秒数顶上来
    act(() => { vi.advanceTimersByTime((ENTER_DECISION_SECS + 3) * 1000); });
    const el = indicator()!;
    expect(el.dataset.thinkingKind).toBe("stalled");
    expect(el.textContent).toContain(String(ENTER_DECISION_SECS + 3));
  });

  it("启动未连接过 → 不显示红色「未连接」（防启动闪烁）；连过再断 → 显示", () => {
    act(() => { root.render(<ChatThinkingIndicator />); });
    // 初始 connected=false（后端未连）→ 保持隐藏
    act(() => {
      windowBus.emit(
        Events.CHAT_STATE_CHANGED,
        { state: { ...emptyChatState(), connected: false } },
        { sticky: true },
      );
    });
    expect(indicator()!.dataset.thinkingIndicator).toBe("hidden");

    // 连上过 → 断开 → 显示 disconnected
    emitState({ connected: true });
    act(() => {
      windowBus.emit(
        Events.CHAT_STATE_CHANGED,
        { state: { ...emptyChatState(), connected: false } },
        { sticky: true },
      );
    });
    expect(indicator()!.dataset.thinkingKind).toBe("disconnected");
    expect(indicator()!.dataset.thinkingIndicator).toBe("visible");
  });

  it("不挡鼠标：容器 pointer-events 为 none", () => {
    act(() => { root.render(<ChatThinkingIndicator />); });
    emitState({ streaming: true, lastStreamEventAt: Date.now() });
    expect(indicator()!.style.pointerEvents).toBe("none");
  });

  it("占布局高度而非悬浮叠层：可见时高度 22px，隐藏时收成 0（不遮消息）", () => {
    act(() => { root.render(<ChatThinkingIndicator />); });
    emitState({ streaming: true, lastStreamEventAt: Date.now() });
    expect(indicator()!.style.position).toBe("");
    expect(indicator()!.style.height).toBe("22px");
    emitState({ streaming: false });
    expect(indicator()!.style.height).toBe("0px");
  });

  it("设置 messageThinkingIndicator=false → 流式中也隐藏（可整体关闭）", () => {
    act(() => { root.render(<ChatThinkingIndicator />); });
    act(() => {
      windowBus.emit(
        Events.SETTINGS_CHANGED,
        { settings: { ...({} as any), messageThinkingIndicator: false } },
        { sticky: true },
      );
    });
    emitState({ streaming: true, lastStreamEventAt: Date.now() });
    expect(indicator()!.dataset.thinkingIndicator).toBe("hidden");
    expect(indicator()!.style.height).toBe("0px");

    // 改回开启 → 立即恢复显示
    act(() => {
      windowBus.emit(
        Events.SETTINGS_CHANGED,
        { settings: { ...({} as any), messageThinkingIndicator: true } },
        { sticky: true },
      );
    });
    expect(indicator()!.dataset.thinkingIndicator).toBe("visible");
    expect(indicator()!.style.height).toBe("22px");
  });
});
