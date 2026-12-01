import { useEffect, useState } from "react";
import { useAiSafetyStore } from "../state/aiSafetyStore";
import { AiSafetySettings } from "./AiSafetySettings";
import { groupPending } from "../lib/approval-view.cjs";
import { AiApprovalCard, useNow } from "./AiApprovalCard";

/**
 * AI 危险操作审批弹窗（主面板里的入口）。
 *
 * 卡片与时钟抽到 `AiApprovalCard` —— 独立的审批浮窗面板（AI 危险操作时由宿主
 * 自动弹出）用同一套卡片，两处外观必须一致。
 */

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
                    <AiApprovalCard key={item.id} item={item} now={now} onResolve={resolve} />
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
