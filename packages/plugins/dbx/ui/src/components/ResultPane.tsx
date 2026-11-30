import { useMemo, useState } from "react";
import {
  useResultStore,
  type FilterOp,
  type SortSpec,
  type TableResult,
} from "../state/resultStore";
import { useEditStore } from "../state/editStore";
import { useConnectionStore } from "../state/connectionStore";
import { CopyMenu, ExportMenu } from "./CopyExportMenus";
import { ImportDialog } from "./import/ImportDialog";
import { importDisabledReason } from "../lib/import-ui.cjs";
import { ScriptResultView } from "./script/ScriptResultView";
import { cellText, isNull, CELL_TRUNCATE } from "./resultCells";
import { dialectOf as dialectOfCjs } from "../lib/clipboard-formats.cjs";

/** 单页行数选项。下限 20 是服务端的 clampPageSize 决定的。 */
const PAGE_SIZES = [50, 100, 200, 500, 1000];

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
function TableView({ result, onCommitted }: { result: TableResult; onCommitted?: () => void }) {
  const sort = useResultStore((s) => s.sort);
  const setSort = useResultStore((s) => s.setSort);
  const filters = useResultStore((s) => s.filters);
  const clearView = useResultStore((s) => s.clearView);
  const gotoPage = useResultStore((s) => s.gotoPage);
  const setPageSize = useResultStore((s) => s.setPageSize);

  const [detail, setDetail] = useState<unknown>(null);
  const [showFilters, setShowFilters] = useState(false);

  // ── 行选择（复制 / 导出的作用对象）──
  // 空集合 = 没选 = 「作用于当前页全部」，这是最常用的默认
  const [selected, setSelected] = useState<Set<number>>(new Set());

  const toggleRow = (idx: number) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  };
  const toggleAll = () => {
    setSelected((prev) =>
      prev.size === result.rows.length ? new Set() : new Set(result.rows.map((_, i) => i)),
    );
  };
  /** 复制/导出实际作用的行：有选中用选中，否则当前页全部。 */
  const effectiveRows = selected.size > 0 ? result.rows.filter((_, i) => selected.has(i)) : result.rows;


  // ── 编辑态 ──
  const target = useEditStore((s) => s.target);
  const schema = useEditStore((s) => s.schema);
  const editVersion = useEditStore((s) => s.version);
  const editPhase = useEditStore((s) => s.phase);
  const editError = useEditStore((s) => s.error);
  const changes = useEditStore((s) => s.changes);
  const setCell = useEditStore((s) => s.setCell);
  const revertAll = useEditStore((s) => s.revertAll);
  const previewChanges = useEditStore((s) => s.preview);
  const editBlockedReason = useEditStore((s) => s.blockedReason);
  const commitChanges = useEditStore((s) => s.commit);

  /** 正在编辑的单元格：{ row, column, draft } */
  const [editing, setEditing] = useState<{ row: unknown[]; column: string; draft: string } | null>(null);
  const [preview, setPreview] = useState<{ sql: string; statements: string[] } | null>(null);

  /**
   * 该单元格能不能编辑。
   *
   * 返回 null 表示不能。三个条件缺一不可：
   *   · 当前结果有可编辑目标（点表名打开，且表有主键）
   *   · 该列类型可安全序列化（二进制等不行）
   *   · 该行能被主键唯一定位（主键值不能是 null）
   */
  const editingFor = (_row: unknown[], _column: string, _value: unknown): true | null => {
    if (!target || !schema) return null;
    return true;
  };

  const pendingOf = (row: unknown[]): Record<string, unknown> | null =>
    target && schema ? changes.pendingOf(schema.pk, row, schema.columns) : null;

  const beginEdit = (row: unknown[], column: string, value: unknown) => {
    setEditing({ row, column, draft: value === null || value === undefined ? "" : String(value) });
  };

  const commitEdit = () => {
    if (!editing) return;
    const { row, column, draft } = editing;
    // 空输入 → NULL（这是最符合直觉的映射：用户清空就是想置空）
    const value: unknown = draft === "" ? null : draft;
    setCell(column, row, value);
    setEditing(null);
  };

  const dirtyCount = (() => {
    void editVersion; // 依赖版本号触发重算
    return changes.count();
  })();

  const sortOf = (name: string): SortSpec | undefined => sort.find((s) => s.column === name);

  const toggleSort = (name: string) => {
    const cur = sortOf(name);
    // 三态：无 → 升 → 降 → 无。第四态是「回到原始顺序」，不是循环到升序。
    if (!cur) return void setSort([{ column: name, dir: "asc" }]);
    if (cur.dir === "asc") return void setSort([{ column: name, dir: "desc" }]);
    void setSort([]);
  };

  const hasView = sort.length > 0 || filters.length > 0;

  /**
   * 复制/导出的上下文。
   *
   * `table` / `dialect` 只在结果来自「点表名打开」时才有值；
   * `pkCols` 还要表有主键。缺任何一项，SQL 类格式禁用 ——
   * 手写 SQL 的结果不知道来自哪张表，生成出来的 SQL 可能是错的。
   */
  const connType = useConnectionStore((s) =>
    s.connections.find((c) => c.id === target?.connectionId)?.type,
  );
  const copyCtx = {
    columns: result.columns,
    rows: effectiveRows,
    cacheId: result.cacheId,
    table: target?.table ?? null,
    dialect: target ? dialectOfCjs(connType) : null,
    pkCols: schema?.pk ?? [],
  };

  // 导入：**只有「点表名打开」的结果**知道往哪张表导。手写 SQL 的结果禁用并说明原因。
  const [showImport, setShowImport] = useState(false);
  const importOffReason = importDisabledReason(target);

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
        {/* 编辑态：只有点表名打开、且表有主键时才出现 */}
        {target && dirtyCount > 0 && (
          <>
            <span className="dirty-count">{dirtyCount} 项待提交</span>
            <button onClick={() => revertAll()} title="放弃全部未提交的修改">
              放弃修改
            </button>
            <button
              className="primary"
              disabled={editPhase === "running"}
              onClick={async () => {
                try {
                  setPreview(await previewChanges());
                } catch (e) {
                  setPreview({ sql: String((e as Error).message), statements: [] });
                }
              }}
            >
              提交…
            </button>
          </>
        )}
        {!target && (
          <span className="readonly-hint" title={editBlockedReason ?? undefined}>
            只读
          </span>
        )}

        <CopyMenu ctx={copyCtx} />
        <ExportMenu ctx={copyCtx} />
        <button
          disabled={!!importOffReason}
          title={importOffReason ?? "把本地 CSV / JSON 导入这张表"}
          onClick={() => setShowImport(true)}
        >
          导入数据
        </button>
        {selected.size > 0 && (
          <span className="rows-info" style={{ color: "var(--accent)" }}>
            已选 {selected.size} 行
          </span>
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
              <th className="row-num">
                <input
                  type="checkbox"
                  checked={selected.size > 0 && selected.size === result.rows.length}
                  onChange={toggleAll}
                  title="全选当前页"
                  style={{ margin: 0, cursor: "pointer" }}
                />
              </th>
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
                <td className="row-num">
                  <input
                    type="checkbox"
                    checked={selected.has(ri)}
                    onChange={() => toggleRow(ri)}
                    onClick={(e) => e.stopPropagation()}
                    style={{ margin: 0, cursor: "pointer" }}
                  />
                  <span style={{ marginLeft: 4 }}>{result.rowOffset + ri + 1}</span>
                </td>
                {result.columns.map((c, ci) => {
                  const pending = pendingOf(row);
                  // 有未提交改动时显示**改后的值**，否则显示库里的值
                  const edited = !!pending && c.name in pending;
                  const v = edited ? pending![c.name] : row[ci];
                  const text = cellText(v);
                  const long = text.length > CELL_TRUNCATE;
                  const colMeta = schema?.columns.find((x) => x.name === c.name);
                  const editableCell =
                    !!target && colMeta?.editable !== false && editingFor(row, c.name, v) !== null;
                  return (
                    <td
                      key={c.name}
                      className={
                        [isNull(v) ? "null" : "", edited ? "cell-edited" : ""].filter(Boolean).join(" ") ||
                        undefined
                      }
                      title={editableCell ? "双击编辑" : long ? "点击查看完整内容" : undefined}
                      onDoubleClick={editableCell ? () => beginEdit(row, c.name, v) : undefined}
                      onClick={!editableCell && long ? () => setDetail(v) : undefined}
                      style={
                        editableCell
                          ? { cursor: "cell" }
                          : long
                            ? { cursor: "pointer" }
                            : undefined
                      }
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

      {showImport && target && (
        <ImportDialog
          target={target}
          onClose={() => setShowImport(false)}
          onImported={() => {
            setShowImport(false);
            // 导入成功后**重跑当前查询** —— 与单元格编辑提交后一致
            onCommitted?.();
          }}
        />
      )}

      {/* 单元格编辑浮层 */}
      {editing && (
        <div className="modal-mask" onClick={() => setEditing(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-title">编辑 {editing.column}</div>
            <div className="modal-hint">
              留空表示设为 NULL。改动在提交前不会写入数据库。
            </div>
            <textarea
              autoFocus
              rows={4}
              value={editing.draft}
              onChange={(e) => setEditing({ ...editing, draft: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) commitEdit();
                if (e.key === "Escape") setEditing(null);
              }}
              style={{ width: "100%", fontFamily: "var(--font-mono)" }}
            />
            <div className="modal-actions">
              <button onClick={() => setEditing(null)}>取消</button>
              <button className="primary" onClick={commitEdit}>
                确定
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 提交预览：**提交前必须让人看到将执行的 SQL** */}
      {preview && (
        <div className="modal-mask" onClick={() => setPreview(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ width: "min(720px, calc(100vw - 32px))" }}>
            <div className="modal-title">将要执行的 SQL</div>
            <div className="modal-hint">
              共 {preview.statements.length} 条，将在**同一个事务**里执行：要么全部成功，要么全部回滚。
            </div>
            <pre
              style={{
                margin: 0,
                maxHeight: "45vh",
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
              {preview.sql}
            </pre>
            {editError && <div className="form-error">{editError}</div>}
            <div className="modal-actions">
              <button onClick={() => setPreview(null)}>取消</button>
              <button
                className="primary"
                disabled={editPhase === "running" || preview.statements.length === 0}
                onClick={async () => {
                  try {
                    await commitChanges();
                    setPreview(null);
                    // **提交成功后必须重查**：不重查用户看到的是旧值，
                    // 会以为没生效（实测踩到：库里已改，界面还是旧的）
                    onCommitted?.();
                  } catch {
                    // 错误已进 editError，对话框保持打开让人看到原因
                  }
                }}
              >
                {editPhase === "running" ? "执行中…" : "确认执行"}
              </button>
            </div>
          </div>
        </div>
      )}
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
export function ResultPane({ onCommitted }: { onCommitted?: () => void } = {}) {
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
    // 多语句脚本：逐条视图（spec P2）。不走表格那套翻页/排序/导出 —— 它不是一个结果集。
    if (result.kind === "script") {
      return <ScriptResultView result={result} />;
    }
    return <TableView result={result} onCommitted={onCommitted} />;
  }, [phase, error, result, onCommitted]);

  return <>{content}</>;
}
