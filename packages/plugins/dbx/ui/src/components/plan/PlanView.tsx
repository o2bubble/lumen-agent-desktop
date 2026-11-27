import type { PlanResponse } from "../../types/plan";
import { PlanTree } from "./PlanTree";

/**
 * 执行计划视图（规格 D5：结果区一个独立标签，不覆盖结果集）。
 *
 * 只负责展示一个已经拿到的 `PlanResponse` —— 取数（`/api/explain`）与
 * 标签接线在 ticket 06，这里不 fetch。
 */
export function PlanView({ plan }: { plan: PlanResponse }) {
  return (
    <div
      className="pane-placeholder"
      style={{ alignItems: "stretch", justifyContent: "flex-start", textAlign: "left", gap: 10, padding: 12 }}
    >
      {plan.dialect === null ? (
        // 方言不支持：不报错、不空屏（用户故事 6）
        <div style={{ textAlign: "center", padding: 24 }}>这个数据库暂不支持执行计划</div>
      ) : plan.root === null ? (
        plan.note ? (
          // 优化器旁路：note 本身就是答案（如 "no matching row in const table"）
          <div style={{ textAlign: "center", padding: 24 }}>{plan.note}</div>
        ) : (
          <div style={{ textAlign: "center", padding: 24 }}>没有可显示的计划</div>
        )
      ) : (
        <>
          {plan.note && <div style={{ color: "var(--fg-muted)" }}>{plan.note}</div>}
          {/* 树的滚动容器，别被外层占位样式挤压 */}
          <div style={{ minHeight: 0 }}>
            <PlanTree root={plan.root} />
          </div>
        </>
      )}

      {plan.raw && (
        <details style={{ marginTop: 4 }}>
          <summary style={{ cursor: "pointer", color: "var(--fg-secondary)", fontSize: 12 }}>
            原始输出
          </summary>
          <pre
            style={{
              margin: "6px 0 0",
              maxHeight: "40vh",
              overflow: "auto",
              fontFamily: "var(--font-mono)",
              fontSize: 12,
              whiteSpace: "pre",
              background: "var(--bg-surface)",
              border: "1px solid var(--border-light)",
              borderRadius: 6,
              padding: 10,
              color: "var(--fg-primary)",
            }}
          >
            {plan.raw}
          </pre>
        </details>
      )}
    </div>
  );
}
