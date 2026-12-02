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
    <>
      <div className="scrim on" onClick={onClose} />
      <aside className="drawer on" role="dialog" aria-label="AI 操作审批">
        <div className="drawer-head">
          <span className="t">AI 操作审批</span>
          <span className="s">
            {pending.length > 0 ? `${pending.length} 条等待确认` : "暂无待确认"}
          </span>
          <span style={{ flex: 1 }} />
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => setShowSettings((v) => !v)}
          >
            {showSettings ? "返回审批" : "安全策略"}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            onClick={onClose}
            title="关闭"
            aria-label="关闭"
          >
            ×
          </button>
        </div>

        <div className="drawer-body">
          {showSettings ? (
            <AiSafetySettings />
          ) : groups.length === 0 ? (
            <div className="drawer-empty">
              AI 执行写/危险操作时会在这里请求确认。你可以关掉此抽屉，需要时会再弹出来。
            </div>
          ) : (
            groups.map((g) => (
              <div key={g.connectionId} style={{ marginBottom: 12 }}>
                <div className="drawer-group-head">
                  {g.connectionName}（{g.items.length}）
                </div>
                {g.items.map((item) => (
                  <AiApprovalCard key={item.id} item={item} now={now} onResolve={resolve} />
                ))}
              </div>
            ))
          )}
        </div>

        <div className="drawer-foot">
          批准后 AI 需要重新执行一次同一条命令（批准 5 分钟内有效）；
          「总是允许」只对<strong>当前连接</strong>生效；到期未处理按拒绝处理。
        </div>
      </aside>
    </>
  );
}

/** App 侧的导入名：审批入口已从遮罩弹窗改为右侧抽屉。 */
export const AiApprovalDrawer = AiApprovalDialog;
