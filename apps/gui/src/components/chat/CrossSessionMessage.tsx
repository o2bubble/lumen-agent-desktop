// CrossSessionMessage — 同机另一个 Claude 会话发来的消息。
//
// 为什么需要单独渲染（2026-11-23 用户实测）：这类消息的角色是 `user`
// （对模型而言就是一轮用户输入），但**不是用户本人打的**。用普通的蓝色用户
// 气泡显示会有两个问题：
//   ① 视觉上冒充用户发言，回看历史时分不清哪句是自己说的
//   ② 原始 XML 标签直接露在气泡里（`<cross-session-message from="...">`）
//
// 所以单独做成一张「来信」样式：左侧对齐、描边卡片、顶部标出发信会话。

import React, { useMemo } from "react";
import { Inbox } from "lucide-react";
import { t } from "../../i18n";

/** `<cross-session-message from="X">正文</cross-session-message>` */
const CROSS_SESSION_RE =
  /<cross-session-message\s+from="([^"]*)"\s*>\s*\n?([\s\S]*?)\n?\s*<\/cross-session-message>/;

export interface ParsedCrossSession {
  from: string;
  body: string;
}

/**
 * 解析跨会话消息；不是这种格式返回 null。
 *
 * 实时推送和重载会话两条路径都靠这个识别 —— 后端广播的 `content`
 * 与 transcript 里存的文本是同一个形状（见 ideMode 的
 * `formatCrossSessionMessage`），所以这里只需要认文本，不需要额外字段。
 */
export function parseCrossSessionMessage(text: string | undefined | null): ParsedCrossSession | null {
  if (!text) return null;
  const m = CROSS_SESSION_RE.exec(text);
  if (!m) return null;
  return { from: m[1] ?? "", body: (m[2] ?? "").trim() };
}

export function CrossSessionMessage({ from, body }: ParsedCrossSession) {
  const label = useMemo(() => {
    // `session-1234` → 只显示编号太抽象，保留完整地址方便直接回发。
    return from || t("message.crossSessionUnknownSender");
  }, [from]);

  return (
    <div
      style={{
        maxWidth: "85%",
        minWidth: 0,
        border: "1px solid var(--border-medium)",
        borderLeft: "3px solid var(--accent)",
        borderRadius: 8,
        background: "var(--bg-surface)",
        overflow: "hidden",
      }}
    >
      {/* 发信人条 —— 明确「这不是你说的」 */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          padding: "4px 10px",
          background: "var(--bg-hover)",
          borderBottom: "1px solid var(--border-light)",
          fontSize: 10,
          color: "var(--fg-secondary)",
          fontFamily: "var(--font-sans)",
          lineHeight: 1.4,
        }}
      >
        <Inbox size={11} style={{ flexShrink: 0, opacity: 0.75 }} />
        <span style={{ flexShrink: 0 }}>{t("message.crossSessionFrom")}</span>
        <span
          style={{
            fontFamily: "'Cascadia Code', 'Fira Code', 'Consolas', monospace",
            color: "var(--fg-muted)",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {label}
        </span>
      </div>
      <div
        style={{
          padding: "8px 12px",
          fontSize: "calc(var(--font-scale, 1) * 13px)",
          fontFamily: "var(--font-sans)",
          lineHeight: 1.5,
          color: "var(--fg-primary)",
          whiteSpace: "pre-wrap",
          wordBreak: "break-word",
          overflowWrap: "anywhere",
        }}
      >
        {body}
      </div>
    </div>
  );
}
