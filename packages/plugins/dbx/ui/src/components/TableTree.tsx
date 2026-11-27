import { useMemo, useState } from "react";
import { useConnectionStore } from "../state/connectionStore";
import { filterTables } from "../lib/connection-tree.cjs";

/**
 * 表一级。过滤是**输入即筛**（本地过滤，不发请求）。
 *
 * 显示规则：
 *   · 没选连接 / 库列表出错 → 什么都不显示（错误已由上一层给出）
 *   · 多库未选库 → 提示先选库，**不去请求**（引擎会报 No database selected）
 *   · 加载中 / 出错 → 各自的明确状态，出错时绝不留在「加载中」
 */
export function TableTree() {
  const currentId = useConnectionStore((s) => s.currentId);
  const databases = useConnectionStore((s) => s.databases);
  const currentDb = useConnectionStore((s) => s.currentDb);
  const tables = useConnectionStore((s) => s.tables);
  const tablePhase = useConnectionStore((s) => s.tablePhase);
  const tableError = useConnectionStore((s) => s.tableError);
  const openTable = useConnectionStore((s) => s.openTable);

  const [query, setQuery] = useState("");
  const shown = useMemo(() => filterTables(tables, query), [tables, query]);

  if (!currentId) return null;

  const needDbPick = databases.length > 1 && !currentDb;

  return (
    <section className="tree-section tree-section-table">
      <div className="tree-head">表{tablePhase === "ready" ? ` · ${tables.length}` : ""}</div>

      {needDbPick ? (
        <div className="side-empty">先在上方选择一个数据库。</div>
      ) : tablePhase === "loading" ? (
        <div className="side-empty">读取表…</div>
      ) : tablePhase === "error" ? (
        <div className="side-error">读取表失败：{tableError}</div>
      ) : tablePhase === "idle" ? (
        <div className="side-empty">选择数据库后列出表。</div>
      ) : tables.length === 0 ? (
        <div className="side-empty">这个库下没有表。</div>
      ) : (
        <>
          <input
            className="table-filter"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={`过滤表名（共 ${tables.length} 张）`}
          />
          {shown.length === 0 ? (
            <div className="side-empty">没有匹配「{query.trim()}」的表。</div>
          ) : (
            <ul className="table-list">
              {shown.map((t) => (
                <li
                  key={t}
                  className="table-item"
                  onClick={() => openTable(t)}
                  title={`SELECT * FROM ${currentDb ? `${currentDb}.` : ""}${t} LIMIT 100`}
                >
                  {t}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
