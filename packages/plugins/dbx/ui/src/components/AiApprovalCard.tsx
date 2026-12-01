import { useEffect, useState } from "react";
import { formatRemaining, remainingMs, type PendingItem } from "../lib/approval-view.cjs";

/**
 * 单条待批项卡片 —— 主面板弹窗与独立审批面板共用。
 *
 * **自绘**：沙箱 iframe 里原生 confirm/prompt/alert 静默失效（点了没反应），
 * 审批又恰恰是「点错就丢表」的处 —— 不能依赖它。
 */

/** 每秒推进一次的「现在」，同一列表的卡片共用一个时钟。 */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return now;
}

function copyText(text: string): void {
  // 沙箱 iframe 里 navigator.clipboard 可能被权限策略拒绝；失败时静默 ——
  // 文本本身可选可复制，用户还有 Ctrl+C。
  void navigator.clipboard?.writeText(text).catch(() => undefined);
}

export function AiApprovalCard({
  item,
  now,
  onResolve,
}: {
  item: PendingItem;
  now: number;
  onResolve: (id: string, action: "allow_once" | "allow_always" | "deny") => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const left = remainingMs(item, now);
  const expired = left <= 0;

  const click = (action: "allow_once" | "allow_always" | "deny") => {
    if (busy || expired) return;
    setBusy(action);
    onResolve(item.id, action);
  };

  return (
    <div
      className="ai-approval-card"
      style={{
        border: "1px solid var(--border-medium)",
        borderRadius: 8,
        padding: 10,
        marginBottom: 10,
        background: "var(--bg-base)",
        opacity: expired ? 0.6 : 1,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12 }}>
        <strong>{item.connectionName || item.connectionId}</strong>
        {item.database && <span style={{ color: "var(--fg-muted)" }}>· {item.database}</span>}
        <span style={{ color: "var(--fg-muted)", fontSize: 11 }}>{item.tool}</span>
        <span style={{ flex: 1 }} />
        <span
          style={{ color: expired ? "var(--semantic-error)" : "var(--semantic-warning)", fontSize: 11.5 }}
          title="到期未处理会按拒绝处理"
        >
          {expired ? "已超时" : `${formatRemaining(left)}后失效`}
        </span>
      </div>

      <div style={{ display: "flex", alignItems: "flex-start", gap: 6, marginTop: 6 }}>
        <pre
          className="pending-sql"
          style={{ flex: 1, margin: 0, maxHeight: 140, overflow: "auto", whiteSpace: "pre-wrap" }}
        >
          {item.detail}
        </pre>
        <button type="button" onClick={() => copyText(item.detail)} title="复制命令/语句">
          复制
        </button>
      </div>

      <div style={{ display: "flex", justifyContent: "flex-end", gap: 6, marginTop: 8 }}>
        <button type="button" className="danger" disabled={!!busy || expired} onClick={() => click("deny")}>
          拒绝
        </button>
        <button type="button" disabled={!!busy || expired} onClick={() => click("allow_always")}>
          总是允许
        </button>
        <button
          type="button"
          className="primary"
          disabled={!!busy || expired}
          onClick={() => click("allow_once")}
          autoFocus
        >
          允许一次
        </button>
      </div>
    </div>
  );
}
