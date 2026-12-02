import { useEffect, useRef } from "react";
import type { DangerousStatement } from "@shared/sql-danger.cjs";

/**
 * 手动执行危险 SQL 前的确认弹窗（自绘）。
 *
 * **不要换成原生 `window.confirm`**：WebView2 / 沙箱 iframe 下它静默返回 false
 * （「删表」确认会变成「点了没反应」）。
 *
 * 与 `Confirm` 的区别在这里刻意的：
 *   - **[执行] 默认不聚焦、[取消] 默认聚焦** —— 危险操作不该一个回车就过；
 *   - Esc = 取消；
 *   - 只做「执行 / 取消」，不写策略、不进审批队列（AI 走审批面板，不是这条路）。
 */
export function DangerSqlConfirm(props: {
  statements: DangerousStatement[];
  /** 完整的「将执行的那段 SQL」，供滚动查看上下文。 */
  sql: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { statements, sql, onConfirm, onCancel } = props;
  const cancelRef = useRef<HTMLButtonElement>(null);

  // 回调用 ref 转一层，避免父组件每次渲染新建函数导致监听反复装卸/旧闭包
  const confirmRef = useRef(onConfirm);
  const cancelCbRef = useRef(onCancel);
  confirmRef.current = onConfirm;
  cancelCbRef.current = onCancel;

  useEffect(() => {
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        e.preventDefault();
        cancelCbRef.current();
      } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
        // Ctrl/Cmd+Enter 是「执行」的肌肉记忆；弹窗里也认它，但仍要求修饰键
        e.stopPropagation();
        e.preventDefault();
        confirmRef.current();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const MAX_LIST = 5;
  const head = statements.slice(0, MAX_LIST);
  const rest = statements.length - head.length;

  return (
    <div className="modal-mask" onMouseDown={onCancel}>
      <div
        className="modal"
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="确认执行危险 SQL"
        style={{ width: "min(620px, calc(100vw - 32px))" }}
      >
        <div className="modal-title">要执行危险 SQL</div>
        <div className="modal-hint">
          这是你手动执行的操作；AI 的同类操作走审批面板，不经过这里。
          确认后直接执行 —— 不可撤销的部分请先看清下面的语句。
        </div>
        <div
          style={{
            fontSize: 12,
            lineHeight: 1.6,
            marginBottom: 10,
            color: "var(--fg-secondary)",
          }}
        >
          将执行 {statements.length} 条危险语句：
          <ol style={{ margin: "4px 0 0", paddingLeft: 20 }}>
            {head.map((s, i) => (
              <li key={i} style={{ margin: "2px 0" }}>
                <code style={{ color: "var(--semantic-error)" }}>{s.reason}</code>
                <span style={{ margin: "0 6px", color: "var(--fg-muted)" }}>·</span>
                <span style={{ whiteSpace: "pre-wrap", wordBreak: "break-all" }}>
                  {firstLine(s.text)}
                </span>
              </li>
            ))}
          </ol>
          {rest > 0 ? (
            <div style={{ marginLeft: 20, fontSize: 11.5, color: "var(--fg-muted)" }}>
              还有 {rest} 条
            </div>
          ) : null}
        </div>
        <div
          style={{
            fontSize: 11.5,
            color: "var(--fg-muted)",
            marginBottom: 4,
          }}
        >
          原始 SQL：
        </div>
        <pre
          style={{
            margin: 0,
            maxHeight: 200,
            overflow: "auto",
            background: "var(--bg-code, rgba(127,127,127,0.1))",
            border: "1px solid var(--border-light)",
            borderRadius: 6,
            padding: "8px 10px",
            fontSize: 11.5,
            lineHeight: 1.5,
            whiteSpace: "pre-wrap",
            wordBreak: "break-all",
          }}
        >
          {sql}
        </pre>
        <div className="modal-actions">
          <button type="button" className="danger" onClick={onConfirm}>
            执行
          </button>
          <button type="button" ref={cancelRef} onClick={onCancel}>
            取消
          </button>
        </div>
      </div>
    </div>
  );
}

/** 列表里只显示首行（多行语句的第二行以后在下面原始 SQL 里看）。 */
function firstLine(s: string): string {
  const nl = s.indexOf("\n");
  const line = (nl === -1 ? s : s.slice(0, nl)).trim();
  return line.length > 200 ? line.slice(0, 200) + "…" : line;
}
