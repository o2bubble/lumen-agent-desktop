// ── 消息面板底部的浮动「思考中」指示器 ──
//
// 背景（2026-12-09 用户要求）：推理引擎的思考状态原本只显示在输入区的状态条
// （ChatStatusBar 的「思考中...」）。用了 hoverExpand（输入区折叠成条）的布局后，
// 那条状态条被藏起来，用户看不到模型是否还在工作。
//
// 这里在**消息面板**底部放一个浮动指示器：
//  · 同一数据源 —— CHAT_STATE_CHANGED（chatStore 的 streaming / connected /
//    awaitingFirstChunk / lastStreamEventAt），与状态条完全一致；
//  · 半透明玻璃底 + 语义色标识（思考=琥珀、等待首包=琥珀、卡顿/断开=红）；
//  · 丝滑动画：脉动圆点 + 流光扫过 + 呼吸光晕；出现/消失用透明度+位移过渡；
//  · pointer-events: none —— 不挡消息选中/复制。

import React, { useEffect, useRef, useState } from "react";
import { useEvent } from "../../services/useService";
import { Events, type ChatStateChangedPayload } from "../../services/events";
import { getChatState, type ChatState } from "../../stores/chatStore";
import { computeStreamStall } from "../../chat/chatReduce";
import { ENTER_DECISION_SECS } from "../../utils/streamStallDecision";
import { t } from "../../i18n";

export type ThinkingKind = "thinking" | "waiting" | "stalled" | "disconnected" | "idle";

export interface ThinkingView {
  kind: ThinkingKind;
  label: string;
  /** 语义色 token —— 半透明底色/边框/光晕都由它派生 */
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
  0%, 100% { opacity: .5; transform: scale(.8); }
  50%      { opacity: 1;  transform: scale(1.15); }
}
@keyframes cti-halo {
  0%, 100% { box-shadow: 0 6px 22px -8px color-mix(in srgb, var(--cti-color) 30%, transparent); }
  50%      { box-shadow: 0 6px 30px -4px color-mix(in srgb, var(--cti-color) 55%, transparent); }
}
@keyframes cti-sheen {
  0%        { transform: translateX(-140%) skewX(-16deg); }
  55%, 100% { transform: translateX(260%) skewX(-16deg); }
}
@media (prefers-reduced-motion: reduce) {
  .cti-animated * { animation: none !important; }
}
`;

export function ChatThinkingIndicator() {
  const payload = useEvent<ChatStateChangedPayload>(Events.CHAT_STATE_CHANGED);
  const state = payload?.state ?? getChatState();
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
  const visible = view.kind !== "idle"
    && !(view.kind === "disconnected" && !everConnectedRef.current);

  return (
    <div
      data-thinking-indicator={visible ? "visible" : "hidden"}
      data-thinking-kind={view.kind}
      aria-live="polite"
      style={{
        position: "absolute",
        left: "50%",
        bottom: 14,
        zIndex: 9,
        // 出现：淡入 + 上浮；消失：淡出 + 下坠。指针穿透，不挡选中文案。
        transform: `translate(-50%, ${visible ? 0 : 10}px)`,
        opacity: visible ? 1 : 0,
        transition: "opacity 280ms ease, transform 280ms cubic-bezier(.2,.8,.2,1)",
        pointerEvents: "none",
        willChange: "opacity, transform",
      }}
    >
      <div
        className={"cti-animated" + (view.kind === "stalled" ? " cti-stalled" : "")}
        style={{
          // 半透明玻璃胶囊：底色由语义色混出，保证暗/亮主题都吃语义色
          position: "relative",
          overflow: "hidden",
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "6px 14px 6px 11px",
          borderRadius: 999,
          background: "color-mix(in srgb, var(--cti-color) 12%, rgba(20,22,30,0.28))",
          backdropFilter: "blur(10px) saturate(1.25)",
          WebkitBackdropFilter: "blur(10px) saturate(1.25)",
          border: "1px solid color-mix(in srgb, var(--cti-color) 40%, transparent)",
          animation: "cti-halo 2.6s ease-in-out infinite",
          // 自定义属性供 keyframes 用
          ["--cti-color" as string]: view.color,
        } as React.CSSProperties}
      >
        {/* 脉动圆点 */}
        <span
          style={{
            width: 8, height: 8, borderRadius: "50%", flexShrink: 0,
            backgroundColor: "var(--cti-color)",
            boxShadow: "0 0 10px color-mix(in srgb, var(--cti-color) 65%, transparent)",
            animation: `cti-dot-pulse ${view.kind === "stalled" ? "0.9s" : "1.5s"} ease-in-out infinite`,
          }}
        />
        {/* 文字 */}
        <span
          style={{
            fontSize: 12,
            fontFamily: "var(--font-sans)",
            letterSpacing: "0.2px",
            color: "color-mix(in srgb, var(--cti-color) 62%, var(--fg-primary))",
            whiteSpace: "nowrap",
          }}
        >
          {view.label}
        </span>
        {/* 流光扫过（装饰层） */}
        <span
          aria-hidden
          style={{
            position: "absolute",
            top: 0, bottom: 0, left: 0,
            width: "45%",
            background:
              "linear-gradient(100deg, transparent 15%, color-mix(in srgb, var(--cti-color) 24%, transparent) 50%, transparent 85%)",
            animation: "cti-sheen 2.8s cubic-bezier(.4,0,.2,1) infinite",
            pointerEvents: "none",
          }}
        />
      </div>
      <style>{KEYFRAMES}</style>
    </div>
  );
}
