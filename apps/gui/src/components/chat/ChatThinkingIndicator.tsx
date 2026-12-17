// ── 消息面板底部的「思考中」状态条 ──
//
// 背景（2026-12-09 用户要求；2026-12-17 反馈「不好看、遮挡消息」后重做）：
// 推理引擎的思考状态原本只显示在输入区的状态条（ChatStatusBar）。用了
// hoverExpand（输入区折叠成条）的布局后，那条状态条被藏起来，用户看不到模型
// 是否还在工作。
//
// 现在在消息面板底部放一条**占布局高度**的细状态条（不是悬浮层 —— 之前是
// absolute 居中的玻璃胶囊，会压在最后几条消息上，流光/光晕也太花）：
//  · 同一数据源 —— CHAT_STATE_CHANGED（streaming / connected /
//    awaitingFirstChunk / lastStreamEventAt），与状态条完全一致；
//  · 样式沿用 ChatStatusBar：22px 高、11px 字号、语义色圆点，平时只有一个小
//    脉动圆点 + 文案，安静不抢消息；
//  · 设置 messageThinkingIndicator 可整体关闭（默认开）。

import React, { useEffect, useRef, useState } from "react";
import { useEvent } from "../../services/useService";
import { Events, type ChatStateChangedPayload, type SettingsChangedPayload } from "../../services/events";
import { getChatState, type ChatState } from "../../stores/chatStore";
import { getSettings } from "../../stores/settingsStore";
import { computeStreamStall } from "../../chat/chatReduce";
import { ENTER_DECISION_SECS } from "../../utils/streamStallDecision";
import { t } from "../../i18n";

export type ThinkingKind = "thinking" | "waiting" | "stalled" | "disconnected" | "idle";

export interface ThinkingView {
  kind: ThinkingKind;
  label: string;
  /** 语义色 token —— 圆点用它；文字保持普通前景色，不抢消息 */
  color: string;
}

type ThinkingState = Pick<ChatState,
  "connected" | "streaming" | "awaitingFirstChunk" | "lastStreamEventAt">;

/**
 * 视图判定（纯函数，单测直接断言）。
 *
 * 优先级：断开 > 卡顿 > 等待首包 > 思考中 > 空闲（隐藏）。
 * 卡顿阈值与状态条/决策条共用 ENTER_DECISION_SECS，避免两处提示错位
 *（状态条那边踩过：提示 30s 但决策条 60s 才弹）。
 */
export function resolveThinkingView(state: ThinkingState, now: number): ThinkingView {
  if (!state.connected) {
    return { kind: "disconnected", label: t("chat.disconnected"), color: "var(--semantic-error)" };
  }
  if (!state.streaming) {
    return { kind: "idle", label: "", color: "var(--semantic-success)" };
  }
  const secs = computeStreamStall(
    state.lastStreamEventAt, now, true, ENTER_DECISION_SECS * 1000,
  );
  if (secs > 0) {
    return { kind: "stalled", label: t("chat.streamStalled", { secs }), color: "var(--semantic-error)" };
  }
  if (state.awaitingFirstChunk) {
    return { kind: "waiting", label: t("chat.awaitingFirstChunk"), color: "var(--semantic-warning)" };
  }
  return { kind: "thinking", label: t("chat.streaming"), color: "var(--semantic-warning)" };
}

const KEYFRAMES = `
@keyframes cti-dot-pulse {
  0%, 100% { opacity: .45; transform: scale(.85); }
  50%      { opacity: 1;   transform: scale(1.1); }
}
@media (prefers-reduced-motion: reduce) {
  .cti-dot { animation: none !important; }
}
`;

export function ChatThinkingIndicator() {
  const payload = useEvent<ChatStateChangedPayload>(Events.CHAT_STATE_CHANGED);
  const settingsPayload = useEvent<SettingsChangedPayload>(Events.SETTINGS_CHANGED);
  const state = payload?.state ?? getChatState();
  const enabled = settingsPayload?.settings?.messageThinkingIndicator
    ?? getSettings().messageThinkingIndicator
    ?? true;
  const [now, setNow] = useState(() => Date.now());

  // 启动瞬间 connected=false（后端还没连上）—— 这不是「断了」，别让红色
  // 「未连接」在消息面板底部闪一下。只有**连上过之后**再断才提示。
  const everConnectedRef = useRef(false);
  if (state.connected) everConnectedRef.current = true;

  // 流式期间每秒重算一次 —— 卡顿时长要实时走字（与状态条同一节奏）
  useEffect(() => {
    if (!state.streaming) return;
    setNow(Date.now());
    const iv = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(iv);
  }, [state.streaming]);

  const view = resolveThinkingView(state, now);
  const visible = enabled
    && view.kind !== "idle"
    && !(view.kind === "disconnected" && !everConnectedRef.current);

  return (
    <div
      data-thinking-indicator={visible ? "visible" : "hidden"}
      data-thinking-kind={view.kind}
      aria-live="polite"
      style={{
        // 占布局高度（flexShrink:0）而不是 absolute 叠在消息上 —— 出现/消失
        // 只改变滚动区高度，不遮住最后几条消息。
        flexShrink: 0,
        height: visible ? 22 : 0,
        overflow: "hidden",
        opacity: visible ? 1 : 0,
        pointerEvents: "none",
        transition: "height 160ms ease, opacity 160ms ease",
      }}
    >
      <div
        style={{
          height: 22,
          boxSizing: "border-box",
          display: "flex",
          alignItems: "center",
          gap: 6,
          padding: "0 10px",
          borderTop: "1px solid var(--border-light)",
          backgroundColor: "var(--bg-surface)",
          fontSize: "calc(var(--font-scale, 1) * 11px)",
          fontFamily: "var(--font-sans)",
          color: "var(--fg-secondary)",
        }}
      >
        <span
          className="cti-dot"
          style={{
            width: 6, height: 6, borderRadius: "50%", flexShrink: 0,
            backgroundColor: view.color,
            animation: view.kind === "stalled"
              ? "cti-dot-pulse 0.9s ease-in-out infinite"
              : view.kind === "disconnected"
              ? undefined
              : "cti-dot-pulse 1.5s ease-in-out infinite",
          }}
        />
        <span style={{ whiteSpace: "nowrap" }}>{view.label}</span>
      </div>
      <style>{KEYFRAMES}</style>
    </div>
  );
}
