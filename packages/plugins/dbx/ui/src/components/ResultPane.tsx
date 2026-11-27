import { useMemo, useState } from "react";
import {
  useResultStore,
  type FilterOp,
  type SortSpec,
  type TableResult,
} from "../state/resultStore";

/** 单页行数选项。下限 20 是服务端的 clampPageSize 决定的。 */
const PAGE_SIZES = [50, 100, 200, 500, 1000];

/** 单元格显示文本。 */
function cellText(v: unknown): string {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "object") {
    try {
      return JSON.stringify(v);
    } catch {
      return String(v);
    }
  }
  return String(v);
}

function isNull(v: unknown): boolean {
  return v === null || v === undefined;
}

/** 超过这个长度就截断显示，避免一行撑爆横向滚动。 */
const CELL_TRUNCATE = 120;

const FILTER_OPS: { op: FilterOp; label: string }[] = [
  { op: "eq", label: "等于" },
  { op: "ne", label: "不等于" },
  { op: "contains", label: "包含" },
  { op: "startsWith", label: "开头是" },
  { op: "gt", label: "大于" },
  { op: "gte", label: "大于等于" },
  { op: "lt", label: "小于" },
  { op: "lte", label: "小于等于" },
  { op: "isNull", label: "为空" },
  { op: "isNotNull", label: "不为空" },
];

/** 不需要输入值的操作符。 */
const NO_VALUE_OPS: FilterOp[] = ["isNull", "isNotNull"];

/** 单元格详情弹层（长值展开）。 */
function CellDetail({ value, onClose }: { value: unknown; onClose: () => void }) {
  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-title">单元格内容</div>
        <pre
          style={{
            margin: 0,
            maxHeight: "50vh",
            overflow: "auto",
            fontFamily: "var(--font-mono)",
            fontSize: 12,
            whiteSpace: "pre-wrap",
            wordBreak: "break-all",
            background: "var(--bg-root)",
            border: "1px solid var(--border-light)",
            borderRadius: 6,
            padding: 10,
          }}
        >
          {cellText(value)}
        </pre>
        <div className="modal-actions">
          <button
            onClick={() => {
              void navigator.clipboard.writeText(cellText(value));
              onClose();
            }}
          >
            复制
          </button>
          <button className="primary" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}

/** 过滤条件编辑器。 */
function FilterBar({ columns }: { columns: { name: string }[] }) {
  const filters = useResultStore((s) => s.filters);
  const setFilters = useResultStore((s) => s.setFilters);
  const [col, setCol] = useState("");
  const [op, setOp] = useState<FilterOp>("contains");
  const [val, setVal] = useState("");

  const add = () => {
    const column = col || columns[0]?.name;
    if (!column) return;
    const next = [...filters, { column, op, value: NO_VALUE_OPS.includes(op) ? undefined : val }];
    setFilters(next);
    setVal("");
  };

  return (
    <div className="filter-bar">
      <select value={col || columns[0]?.name || ""} onChange={(e) => setCol(e.target.value)}>
        {columns.map((c) => (
          <option key={c.name} value={c.name}>
            {c.name}
          </option>
        ))}
      </select>
      <select value={op} onChange={(e) => setOp(e.target.value as FilterOp)}>
        {FILTER_OPS.map((o) => (
          <option key={o.op} value={o.op}>
            {o.label}
          </option>
        ))}
      </select>
      {!NO_VALUE_OPS.includes(op) && (
        <input
          value={val}
          onChange={(e) => setVal(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && add()}
          placeholder="值"
          style={{ width: 120 }}
        />
      )}
      <button onClick={add}>添加</button>
      {filters.length > 0 && (
        <>
          <span className="filter-chips">
            {filters.map((f, i) => (
              <span key={i} className="filter-chip">
                {f.column} {FILTER_OPS.find((o) => o.op === f.op)?.label}
                {f.value !== undefined ? ` ${String(f.value)}` : ""}
                <span
                  className="filter-chip-x"
                  onClick={() => setFilters(filters.filter((_, j) => j !== i))}
                >
                  ×
                </span>
              </span>
            ))}
          </span>
          <button onClick={() => setFilters([])}>清除过滤</button>
        </>
      )}
    </div>
  );
}

/** 结果表格主体。 */
function TableView({ result }: { result: TableResult }) {
  const sort = useResultStore((s) => s.sort);
  const setSort = useResultStore((s) => s.setSort);
  const filters = useResultStore((s) => s.filters);
  const clearView = useResultStore((s) => s.clearView);
  const gotoPage = useResultStore((s) => s.gotoPage);
  const setPageSize = useResultStore((s) => s.setPageSize);

  const [detail, setDetail] = useState<unknown>(null);
  const [showFilters, setShowFilters] = useState(false);

  const sortOf = (name: string): SortSpec | undefined => sort.find((s) => s.column === name);

  const toggleSort = (name: string) => {
    const cur = sortOf(name);
    // 三态：无 → 升 → 降 → 无。第四态是「回到原始顺序」，不是循环到升序。
    if (!cur) return void setSort([{ column: name, dir: "asc" }]);
    if (cur.dir === "asc") return void setSort([{ column: name, dir: "desc" }]);
    void setSort([]);
  };

  const hasView = sort.length > 0 || filters.length > 0;

  return (
    <>
      <div className="result-toolbar">
        <button onClick={() => setShowFilters((v) => !v)}>
          过滤{filters.length ? ` (${filters.length})` : ""}
        </button>
        {hasView && (
          <button onClick={() => void clearView()} title="清除排序与过滤，回到原始结果">
            清除条件
          </button>
        )}
        <span style={{ flex: 1 }} />
        <select
          value={result.pageSize}
          onChange={(e) => void setPageSize(Number(e.target.value))}
          title="每页行数"
        >
          {PAGE_SIZES.map((n) => (
            <option key={n} value={n}>
              {n} 行/页
            </option>
          ))}
        </select>
      </div>

      {showFilters && <FilterBar columns={result.columns} />}

      {/* 作用域提示：排序过滤只作用于已取回的结果集，不是全表。
          不说清楚会让人以为「筛了就是全表筛了」。 */}
      {hasView && (
        <div className="result-scope-hint">
          排序与过滤只作用于本次已取回的 {result.unfilteredRows ?? "—"} 行，不影响数据库
        </div>
      )}

      <div className="grid-scroll">
        <table className="result-grid">
          <thead>
            <tr>
              <th className="row-num">#</th>
              {result.columns.map((c) => {
                const s = sortOf(c.name);
                return (
                  <th
                    key={c.name}
                    onClick={() => toggleSort(c.name)}
                    title={`${c.name}${c.type ? ` · ${c.type}` : ""}（点击排序）`}
                    className="sortable"
                  >
                    <span className="th-name">{c.name}</span>
                    {c.type && <span className="th-type">{c.type}</span>}
                    {s && <span className="sort-mark">{s.dir === "asc" ? "▲" : "▼"}</span>}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {result.rows.map((row, ri) => (
              <tr key={ri}>
                <td className="row-num">{result.rowOffset + ri + 1}</td>
                {result.columns.map((c, ci) => {
                  const v = row[ci];
                  const text = cellText(v);
                  const long = text.length > CELL_TRUNCATE;
                  return (
                    <td
                      key={c.name}
                      className={isNull(v) ? "null" : undefined}
                      title={long ? "点击查看完整内容" : undefined}
                      onClick={long ? () => setDetail(v) : undefined}
                      style={long ? { cursor: "pointer" } : undefined}
                    >
                      {long ? `${text.slice(0, CELL_TRUNCATE)}…` : text}
                    </td>
                  );
                })}
              </tr>
            ))}
            {result.rows.length === 0 && (
              <tr>
                <td colSpan={result.columns.length + 1} className="empty-row">
                  没有数据
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="result-footer">
        {result.totalPages > 1 ? (
          <>
            <button
              disabled={result.page <= 0}
              onClick={() => void gotoPage(result.page - 1)}
            >
              ‹ 上一页
            </button>
            <span className="pg">
              {result.page + 1} / {result.totalPages}
            </span>
            <button
              disabled={result.page >= result.totalPages - 1}
              onClick={() => void gotoPage(result.page + 1)}
            >
              下一页 ›
            </button>
          </>
        ) : (
          <span className="pg">1 / 1</span>
        )}
        <span className="rows-info">
          第 {result.totalRows === 0 ? 0 : result.rowOffset + 1}–
          {result.rowOffset + result.rows.length} 行 / 共 {result.totalRows} 行
          {typeof result.unfilteredRows === "number" && result.unfilteredRows !== result.totalRows
            ? `（原始 ${result.unfilteredRows} 行）`
            : ""}
        </span>
        {result.truncated && (
          <span className="truncate-warn">
            结果已达上限 {result.rowCap} 行，可能还有更多
          </span>
        )}
        {typeof result.elapsedMs === "number" && (
          <span className="rows-info">{result.elapsedMs}ms</span>
        )}
      </div>

      {detail !== null && <CellDetail value={detail} onClose={() => setDetail(null)} />}
    </>
  );
}

/**
 * 结果区。
 *
 * 三种状态各有各的显示，不能混成一句「无数据」：
 *   · 查询中  → 进度提示（长查询时这是唯一的反馈）
 *   · 文本结果 → DDL / 写入语句没有行，显示影响行数与原文
 *   · 表格结果 → 分页 + 排序过滤
 */
export function ResultPane() {
  const result = useResultStore((s) => s.result);
  const phase = useResultStore((s) => s.phase);
  const error = useResultStore((s) => s.error);

  const content = useMemo(() => {
    if (phase === "running") return <div className="pane-placeholder">执行中…</div>;
    if (error) return <div className="pane-placeholder result-error">{error}</div>;
    if (!result) return <div className="pane-placeholder">执行查询后，结果会显示在这里</div>;
    if (result.kind === "message") {
      return (
        <div className="pane-placeholder message-result">
          <pre className="pending-sql">{result.text || "(无输出)"}</pre>
          {typeof result.affectedRows === "number" && (
            <div className="rows-info">影响 {result.affectedRows} 行</div>
          )}
        </div>
      );
    }
    return <TableView result={result} />;
  }, [phase, error, result]);

  return <>{content}</>;
}
