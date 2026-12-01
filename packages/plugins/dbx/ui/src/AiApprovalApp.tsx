import { useEffect } from "react";
import { startApprovalPolling, useAiSafetyStore } from "./state/aiSafetyStore";
import { groupPending } from "./lib/approval-view.cjs";
import { AiApprovalCard, useNow } from "./components/AiApprovalCard";
import { useHostTheme } from "./theme";

/**
 * 独立的「AI 审批」浮窗面板。
 *
 * 为什么要有它：审批若只挂在数据库工作台里，用户不开那个面板就永远收不到询问。
 * 插件在闸门判定 `ask` 时会返回 host 动作 `open-panel`，宿主把**这个**面板弹出来
 * （见 server.cjs 的 openApprovalPanelAction），所以它必须能被单独打开、不依赖
 * 主工作台。
 *
 * 与主面板里的弹窗共用 `AiApprovalCard`，外观一致。
 */

export function AiApprovalApp() {
  useHostTheme();
  const pending = useAiSafetyStore((s) => s.pending);
  const resolve = useAiSafetyStore((s) => s.resolve);
  const now = useNow();

  useEffect(() => startApprovalPolling(), []);

  const groups = groupPending(pending);

  return (
    <div className="app" style={{ padding: 12, minHeight: "100vh", boxSizing: "border-box" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
        <strong style={{ fontSize: 13 }}>AI 操作审批</strong>
        <span style={{ fontSize: 11.5, color: "var(--fg-muted)" }}>
          {pending.length > 0 ? `${pending.length} 条等待确认` : "暂无待确认操作"}
        </span>
        <span style={{ flex: 1 }} />
        <span style={{ fontSize: 11, color: "var(--fg-muted)" }} title="到期未处理按拒绝处理">
          打开期间自动刷新
        </span>
      </div>

      {groups.length === 0 ? (
        <div className="pane-placeholder" style={{ padding: "28px 12px" }}>
          AI 执行写/危险操作时会在这里请求确认。你可以关掉此窗口，需要时会再弹出来。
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

      <div style={{ fontSize: 11, color: "var(--fg-muted)", marginTop: 8, lineHeight: 1.6 }}>
        批准后 AI 需要重新执行一次同一条命令（批准 5 分钟内有效）；
        「总是允许」只对<strong>这一个连接</strong>生效。策略在数据库工作台面板里可改。
      </div>
    </div>
  );
}
