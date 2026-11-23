// SessionMirrorPanel — 只读镜像一个**后台运行**的会话。
//
// 用户点会话列表里带运行标记的会话时，弹出这个浮动面板：实时看到它在说什么，
// 但**不能发消息、不能打断**。关掉面板不影响那个会话。
//
// ## 数据从哪来
//
// 直连**那个后台进程自己的 WebSocket**（端口在 `~/.claude/sessions/<pid>.json`
// 的 `idePort`）。不走文件轮询 —— transcript 只在**回合结束**时落盘
//（ideMode 的 finally 块），轮询文件看不到正在流式输出的内容。
//
// ## 怎么保证只读
//
// 靠**后端**而不是前端自觉：连上先发 `{type:'client_role', role:'observer'}`，
// ideMode 会把这条连接记为观察者，之后除 `load_session_messages` 之外的
// 消息一律丢弃（见 ideMode 的 allowObserverMessage）。
// 所以就算这个面板将来被改坏、误发了一条 user 消息，也不会污染那个会话。
//
// 观察者**不算"有界面"**：后台会话需要审批时仍然投给唤醒它的窗口，
// 不会因为有人围观就把审批弹给一个只能看的窗口然后干等超时。

import { useCallback, useEffect, useRef, useState } from "react";
import { MessageList } from "./MessageList";
import { chatReduce, emptyChatState } from "../../chat/chatReduce";
import type { ChatState } from "../../chat/types";
import type { RunningSession } from "../../stores/runningSessionsStore";
import { t } from "../../i18n";

export interface MirrorTarget {
  sessionId: string;
  title: string;
  port: number;
  pid: number;
}

// ── 当前镜像目标（模块级，恰好一个浮动面板）──
let current: MirrorTarget | null = null;
let listeners: Array<() => void> = [];

function notify() {
  for (const fn of listeners) fn();
}

/** 切换镜像目标；同一个会话重复调用是幂等的（只把面板提到前面）。 */
export function setMirrorTarget(target: MirrorTarget | null) {
  if (
    current &&
    target &&
    current.sessionId === target.sessionId &&
    current.port === target.port
  ) {
    return;
  }
  current = target;
  notify();
}

export function getMirrorTarget(): MirrorTarget | null {
  return current;
}

export function useMirrorTarget(): MirrorTarget | null {
  const [, force] = useState(0);
  useEffect(() => {
    const fn = () => force((n) => n + 1);
    listeners.push(fn);
    return () => {
      listeners = listeners.filter((l) => l !== fn);
    };
  }, []);
  return current;
}

const MAX_BACKOFF_MS = 10_000;

export function SessionMirrorPanel() {
  const target = useMirrorTarget();
  const [state, setState] = useState<ChatState>(() => emptyChatState());
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // chatReduce 是纯函数，但 setState 的回调形态要求同步返回新值 —
  // 用 ref 存最新 state，事件到来时算一次再 set。
  const stateRef = useRef(state);
  stateRef.current = state;

  const wsRef = useRef<WebSocket | null>(null);
  const retryRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const connect = useCallback((tg: MirrorTarget) => {
    const ws = new WebSocket(`ws://127.0.0.1:${tg.port}/ws`);
    wsRef.current = ws;

    ws.onopen = () => {
      retryRef.current = 0;
      setConnected(true);
      setError(null);
      // 必须先声明身份 —— 后端据此把这条连接设为只读观察者
      ws.send(JSON.stringify({ type: "client_role", role: "observer" }));
      ws.send(JSON.stringify({ type: "load_session_messages", session_id: tg.sessionId }));
    };

    ws.onmessage = (e) => {
      let msg: any;
      try {
        msg = JSON.parse(e.data);
      } catch {
        return;
      }
      // 历史是 `session_messages` 形状，chatReduce 认的是 `session_loaded`
      // （里面带 messages 数组）。包一层复用同一条合并/渲染路径。
      if (msg.type === "session_messages") {
        // 只喂对话条目。`load_session_messages` 返回的是**原始 transcript 条目**，
        // 里面混着 queue-operation / file-history-snapshot / last-prompt。
        // 不过滤的话 mergeSessionMessages 会把它们当成消息 —— 实测
        // queue-operation（带着用户原话）变成一条"assistant 消息"，
        // 于是同一个「说 ok」在面板里出现两次（深色卡片 + 蓝色气泡各一）。
        const messages = (msg.entries ?? []).filter(
          (e: { type?: string }) => e?.type === "user" || e?.type === "assistant",
        );
        const { nextState } = chatReduce(stateRef.current, {
          type: "session_loaded",
          session_id: msg.session_id,
          messages,
        });
        setState(nextState);
        return;
      }
      const { nextState } = chatReduce(stateRef.current, msg);
      setState(nextState);
    };

    ws.onclose = () => {
      setConnected(false);
      if (wsRef.current !== ws) return; // 已被替换
      // 会话结束了就别再重连 —— 面板会显示"已结束"
      const retry = Math.min(MAX_BACKOFF_MS, 500 * 2 ** retryRef.current);
      retryRef.current += 1;
      timerRef.current = setTimeout(() => connect(tg), retry);
    };

    ws.onerror = () => {
      setError(t("mirror.connectFailed"));
    };
  }, []);

  useEffect(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    wsRef.current?.close();
    wsRef.current = null;
    setState(emptyChatState());
    setConnected(false);
    setError(null);
    if (!target) return;
    connect(target);

    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [target?.sessionId, target?.port, connect]);

  if (!target) {
    return (
      <div style={{ padding: 16, color: "var(--fg-secondary)", fontSize: 13 }}>
        {t("mirror.noTarget")}
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}>
      {/* 只读横幅 —— 让"这不是对话窗口"一眼可见 */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "6px 12px",
          borderBottom: "1px solid var(--border-light)",
          background: "var(--bg-hover)",
          fontSize: 11,
          color: "var(--fg-secondary)",
          flexShrink: 0,
        }}
      >
        <span
          style={{
            width: 7,
            height: 7,
            borderRadius: "50%",
            background: connected ? "var(--semantic-success, #46a758)" : "var(--fg-muted)",
            flexShrink: 0,
          }}
        />
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {connected ? t("mirror.live") : t("mirror.disconnected")}
        </span>
        <span style={{ opacity: 0.6, fontFamily: "'Cascadia Code', Consolas, monospace" }}>
          PID {target.pid}
        </span>
        <span style={{ marginLeft: "auto", flexShrink: 0, opacity: 0.8 }}>
          {t("mirror.readOnlyHint")}
        </span>
      </div>

      {error && !connected && (
        <div style={{ padding: "6px 12px", fontSize: 11, color: "var(--semantic-warning)" }}>
          {error}
        </div>
      )}

      {/* 不要把 MessageList 套进 overflow:auto 的外层 —— MessageList 自己
          维护滚动容器并"跟随底部"，外层一旦能滚，滚动就发生在外面，
          内部的跟随逻辑失效：新消息来了面板不自动往下走（实测踩到，
          镜像最核心的「实时跟着看」就废了）。 */}
      <div style={{ flex: 1, minHeight: 0 }}>
        <MessageList messages={state.messages} scrollTarget={null} />
      </div>
    </div>
  );
}
