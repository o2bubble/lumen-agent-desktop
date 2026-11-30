import { useState, type CSSProperties } from "react";
import type {
  ScriptResult,
  StatementResult,
  StatementStatus,
} from "../../types/script";
import { defaultStatementIndex, stoppedHint, capNotice } from "../../lib/script-result.cjs";
import { cellText, isNull, CELL_TRUNCATE } from "../resultCells";

const STATUS_ICON: Record<StatementStatus, string> = {
  ok: "✓",
  error: "✗",
  skipped: "—",
};

const STATUS_COLOR: Record<StatementStatus, string> = {
  ok: "var(--semantic-success)",
  error: "var(--semantic-error)",
  skipped: "var(--fg-muted)",
};

/** 表格语句：与单条查询结果表一致的行号 + 列头的观感（不提供翻页/排序 —— 脚本结果不走缓存）。 */
function StatementTable({ statement }: { statement: StatementResult }) {
  const columns = statement.columns ?? [];
  const rows = statement.rows ?? [];
  return (
    <div className="grid-scroll">
      <table className="result-grid">
        <thead>
          <tr>
            <th className="row-num" />
            {columns.map((c) => (
              <th key={c.name} title={c.type ?? undefined}>
                <span className="th-name">{c.name}</span>
                {c.type && <span className="th-type">{c.type}</span>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, ri) => (
            <tr key={ri}>
              <td className="row-num">{ri + 1}</td>
              {columns.map((c, ci) => {
                const v = row[ci];
                const text = cellText(v);
                const long = text.length > CELL_TRUNCATE;
                return (
                  <td
                    key={c.name}
                    className={isNull(v) ? "null" : undefined}
                    title={long ? text : undefined}
                  >
                    {long ? `${text.slice(0, CELL_TRUNCATE)}…` : text}
                  </td>
                );
              })}
            </tr>
          ))}
          {rows.length === 0 && (
            <tr>
              <td colSpan={columns.length + 1} className="empty-row">
                没有数据
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

function StatementBody({ statement, cap }: { statement: StatementResult; cap: number }) {
  if (statement.kind === "error") {
    const msg = statement.error?.message || "执行出错";
    return (
      <div className="pane-placeholder result-error">
        <pre className="pending-sql">{msg}</pre>
        {statement.error?.code && (
          <div className="rows-info">错误码：{statement.error.code}</div>
        )}
      </div>
    );
  }
  if (statement.kind === "message") {
    return (
      <div className="pane-placeholder message-result">
        <div className="rows-info">
          {typeof statement.affectedRows === "number"
            ? `影响 ${statement.affectedRows} 行`
            : "执行完成"}
        </div>
      </div>
    );
  }
  const notice = capNotice(statement, cap);
  return (
    <>
      {notice && <div className="result-scope-hint">{notice}</div>}
      <StatementTable statement={statement} />
    </>
  );
}

/**
 * 多语句脚本结果的逐条视图（spec P2 / D7）。
 *
 * 顶部一行语句选择器；点哪条看哪条。默认停在**第一条出错**的语句上，
 * 全成功则选第 1 条（spec D2）。
 *
 * 三条必须遵守：
 *   · 导出 / 图表对这个整体不可用 —— 它不是一张表。本视图不渲染导出/复制菜单；
 *     图表与执行计划由 ChartView / App 按 kind === "script" 给出原因。
 *   · 顶部恒定说明「脚本内每条查询最多 N 行」（引擎硬限制），否则用户以为数据只有这么多。
 *   · stoppedAtIndex 非空时只说「在第 N 条处停止，后面未执行」，**不编造剩余条数**。
 */
export function ScriptResultView({ result }: { result: ScriptResult }) {
  const { statements, stoppedAtIndex, rowCapPerStatement, elapsedMs } = result;
  const [selected, setSelected] = useState(() =>
    defaultStatementIndex(statements, stoppedAtIndex),
  );

  // 选了越界的下标（结果换了）就回落到默认，避免读 undefined
  const activeIdx = selected >= 0 && selected < statements.length ? selected : 0;
  const current = statements[activeIdx];

  const stopMsg = stoppedHint(stoppedAtIndex);

  return (
    <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
      <div className="result-toolbar" style={{ flexWrap: "wrap" }}>
        <span className="rows-info" style={{ whiteSpace: "nowrap" }}>
          脚本 · 共 {statements.length} 条结果
        </span>
        {typeof elapsedMs === "number" && (
          <span className="rows-info">{elapsedMs}ms</span>
        )}
        <span style={{ flex: 1 }} />
        {/* D7：导出 / 图表 / 执行计划对脚本整体不可用，这里给出理由（不渲染这三项） */}
        <span
          className="rows-info"
          style={{ color: "var(--fg-muted)", whiteSpace: "nowrap" }}
          title="脚本结果由多条语句组成，不是一张表：导出一张表 / 出图都无意义；执行计划只能针对单条语句。"
        >
          导出 / 图表 / 执行计划在脚本上不可用（请切到单条语句执行）
        </span>
      </div>

      <div className="result-scope-hint">
        脚本内每条查询最多 {rowCapPerStatement} 行；要看全量请单独执行这条语句
      </div>
      {stopMsg && <div className="result-scope-hint truncate-warn">{stopMsg}</div>}

      {/* 语句选择器：按钮一律 type="button"，面板 iframe 是 sandbox 且没有 allow-forms，
          这里**绝不**用 <form>，否则提交会被浏览器静默丢弃。 */}
      <div
        className="filter-bar"
        role="tablist"
        aria-label="脚本语句"
        style={{ flexWrap: "wrap" }}
      >
        {statements.map((s, i) => {
          // 停止时引擎只返回已执行的语句、不会补一条 error —— 被标 error 才是 ✗
          const status: StatementStatus = s.kind === "error" ? "error" : "ok";
          const on = i === activeIdx;
          const style: CSSProperties = {
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
            padding: "3px 8px",
            fontSize: 12,
            borderRadius: 5,
            border: `1px solid ${on ? "var(--accent)" : "var(--border-light)"}`,
            background: on ? "var(--bg-selected, transparent)" : "transparent",
            color: "var(--fg-primary)",
            cursor: "pointer",
          };
          return (
            <button
              key={i}
              type="button"
              role="tab"
              aria-selected={on}
              style={style}
              onClick={() => setSelected(i)}
            >
              语句 {i + 1}
              <span style={{ color: STATUS_COLOR[status] }}>{STATUS_ICON[status]}</span>
            </button>
          );
        })}
      </div>

      <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0, overflow: "auto" }}>
        {current ? (
          <StatementBody statement={current} cap={rowCapPerStatement} />
        ) : (
          <div className="pane-placeholder">这条脚本没有返回任何结果</div>
        )}
      </div>
    </div>
  );
}
