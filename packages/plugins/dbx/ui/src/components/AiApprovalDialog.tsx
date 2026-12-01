import { useEffect, useState } from "react";
import { useAiSafetyStore } from "../state/aiSafetyStore";
import { AiSafetySettings } from "./AiSafetySettings";
import {
  formatRemaining,
  groupPending,
  remainingMs,
  type PendingItem,
} from "../lib/approval-view.cjs";

/**
 * AI 危险操作审批弹窗（spec「面板 UI」节）。
 *
 * **自绘**：沙箱 iframe 里原生 confirm/prompt/alert 静默失效（点了没反应），
 * 审批又恰恰是「点错就丢表」的处 —— 不能依赖它。
 *
 * 列表来自 store 的 2s 轮询；倒计时每秒本地刷新（不额外请求）。
 */

/** 每秒推进一次的「现在」，所有卡片共用同一个时钟。 */
function useNow(): number {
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

function Card({ item, now, onResolve }: {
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

export function AiApprovalDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const pending = useAiSafetyStore((s) => s.pending);
  const resolve = useAiSafetyStore((s) => s.resolve);
  const now = useNow();
  const [showSettings, setShowSettings] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onClose]);

  if (!open) return null;

  const groups = groupPending(pending);

  return (
    <div className="modal-mask" onMouseDown={onClose}>
      <div
        className="modal"
        style={{ width: "min(640px, calc(100vw - 32px))" }}
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="AI 审批"
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <div className="modal-title" style={{ margin: 0, flex: 1 }}>
            AI 操作审批
          </div>
          <button type="button" onClick={() => setShowSettings((v) => !v)}>
            {showSettings ? "返回审批" : "安全策略"}
          </button>
          <button type="button" onClick={onClose} title="关闭">
            ×
          </button>
        </div>

        {showSettings ? (
          <AiSafetySettings />
        ) : (
          <>
            <div className="modal-hint" style={{ marginTop: 8 }}>
              AI 想执行的写/危险操作需要你确认。到期未处理按<strong>拒绝</strong>处理；
              「总是允许」只对<strong>这一个连接</strong>生效。
            </div>
            {groups.length === 0 ? (
              <div className="pane-placeholder" style={{ padding: "28px 12px" }}>
                暂无等待审批的 AI 操作
              </div>
            ) : (
              groups.map((g) => (
                <div key={g.connectionId} style={{ marginBottom: 12 }}>
                  <div style={{ fontSize: 11.5, color: "var(--fg-muted)", margin: "4px 0 6px" }}>
                    {g.connectionName}（{g.items.length}）
                  </div>
                  {g.items.map((item) => (
                    <Card key={item.id} item={item} now={now} onResolve={resolve} />
                  ))}
                </div>
              ))
            )}
          </>
        )}
      </div>
    </div>
  );
}
