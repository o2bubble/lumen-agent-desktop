import { useEffect, useRef, useState } from "react";
import {
  toCsv,
  toJson,
  toSqlInsert,
  toSqlUpdate,
  toSqlWhere,
  toSqlIn,
} from "../lib/clipboard-formats.cjs";
import type { ResultColumn } from "../state/resultStore";

type Dialect = "mysql" | "pg" | "sqlite";

export interface CopyExportContext {
  columns: ResultColumn[];
  /** 复制的行（选中行或当前页全部）。 */
  rows: unknown[][];
  /** 导出用的是整个结果集，走服务端，这里只需要缓存 id。 */
  cacheId: string;
  /** 表名 —— SQL 语句与导出文件名要用。没有就不给 SQL 类格式。 */
  table: string | null;
  dialect: Dialect | null;
  pkCols: string[];
}

/** 复制成功后的短暂提示（不弹窗打断）。 */
function useFlash() {
  const [msg, setMsg] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flash = (m: string) => {
    setMsg(m);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setMsg(null), 1600);
  };
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  return { msg, flash };
}

const MENU_STYLE: React.CSSProperties = {
  position: "absolute",
  top: "100%",
  left: 0,
  marginTop: 2,
  zIndex: 50,
  minWidth: 180,
  background: "var(--bg-root)",
  border: "1px solid var(--border-medium)",
  borderRadius: 8,
  boxShadow: "0 6px 20px rgba(0,0,0,0.2)",
  padding: 4,
};
const ITEM_STYLE: React.CSSProperties = {
  display: "block",
  width: "100%",
  textAlign: "left",
  border: "none",
  background: "transparent",
  color: "var(--fg-primary)",
  padding: "5px 10px",
  fontSize: 12,
  borderRadius: 5,
  cursor: "pointer",
};

/**
 * 复制菜单。
 *
 * 作用对象是**选中行；没选就是当前页全部**。这是最常用的两种意图，
 * 不必强制先选。
 *
 * SQL 类格式需要表名与方言 —— 手写 SQL 的结果不知道来自哪张表，
 * 那几项直接禁用并说明原因，而不是生成一段可能错的 SQL。
 */
export function CopyMenu({ ctx }: { ctx: CopyExportContext }) {
  const [open, setOpen] = useState(false);
  const { msg, flash } = useFlash();
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  const hasTable = !!ctx.table && !!ctx.dialect;
  const hasPk = ctx.pkCols.length > 0;

  const copy = async (label: string, gen: () => string) => {
    try {
      await navigator.clipboard.writeText(gen());
      flash(`已复制${label}`);
    } catch (e) {
      flash(`复制失败：${(e as Error).message}`);
    }
    setOpen(false);
  };

  return (
    <div ref={ref} style={{ position: "relative" }}>
      <button onClick={() => setOpen((v) => !v)} title="复制选中行（未选则复制当前页）">
        复制 ▾
      </button>
      {open && (
        <div style={MENU_STYLE}>
          <button style={ITEM_STYLE} onClick={() => copy(" CSV", () => toCsv(ctx.columns, ctx.rows))}>
            CSV
          </button>
          <button style={ITEM_STYLE} onClick={() => copy(" JSON", () => toJson(ctx.columns, ctx.rows))}>
            JSON
          </button>
          <button
            style={{ ...ITEM_STYLE, opacity: hasTable ? 1 : 0.4 }}
            disabled={!hasTable}
            title={hasTable ? undefined : "手写 SQL 的结果不知道来自哪张表，无法生成 SQL"}
            onClick={() =>
              ctx.table &&
              ctx.dialect &&
              copy(" SQL INSERT", () =>
                toSqlInsert({
                  table: ctx.table!,
                  dialect: ctx.dialect!,
                  columns: ctx.columns,
                  rows: ctx.rows,
                }),
              )
            }
          >
            SQL INSERT
          </button>
          <button
            style={{ ...ITEM_STYLE, opacity: hasTable && hasPk ? 1 : 0.4 }}
            disabled={!hasTable || !hasPk}
            title={!hasPk ? "没有主键，无法生成 UPDATE" : undefined}
            onClick={() =>
              ctx.table &&
              ctx.dialect &&
              copy(" SQL UPDATE", () =>
                toSqlUpdate({
                  table: ctx.table!,
                  dialect: ctx.dialect!,
                  pkCols: ctx.pkCols,
                  columns: ctx.columns,
                  rows: ctx.rows,
                }),
              )
            }
          >
            SQL UPDATE
          </button>
          <button
            style={{ ...ITEM_STYLE, opacity: hasTable && hasPk ? 1 : 0.4 }}
            disabled={!hasTable || !hasPk}
            title={!hasPk ? "没有主键，无法生成 WHERE 条件" : undefined}
            onClick={() =>
              ctx.dialect &&
              copy(" WHERE 条件", () =>
                toSqlWhere({
                  dialect: ctx.dialect!,
                  pkCols: ctx.pkCols,
                  columns: ctx.columns,
                  rows: ctx.rows,
                }),
              )
            }
          >
            WHERE 条件
          </button>
          <button
            style={{ ...ITEM_STYLE, opacity: hasTable && hasPk ? 1 : 0.4 }}
            disabled={!hasTable || !hasPk}
            onClick={() =>
              ctx.dialect &&
              copy(" IN 条件", () =>
                toSqlIn({
                  dialect: ctx.dialect!,
                  pkCols: ctx.pkCols,
                  columns: ctx.columns,
                  rows: ctx.rows,
                }),
              )
            }
          >
            IN 条件
          </button>
        </div>
      )}
      {msg && (
        <span
          style={{
            position: "absolute",
            top: "100%",
            left: 0,
            marginTop: 4,
            fontSize: 11,
            color: "var(--semantic-success)",
            whiteSpace: "nowrap",
          }}
        >
          {msg}
        </span>
      )}
    </div>
  );
}

/**
 * 导出菜单。
 *
 * 与复制的区别：导出**走服务端取全量**，不是当前页也不是选中行。
 * 按钮文案要让人看出这一点（「导出全部」而不是「导出」）。
 */
export function ExportMenu({ ctx }: { ctx: CopyExportContext }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  const download = (format: "csv" | "json" | "sql") => {
    // 直接交给浏览器下载 —— 服务端会带 Content-Disposition
    const qs = new URLSearchParams({
      cacheId: ctx.cacheId,
      format,
      table: ctx.table ?? "query",
    });
    const a = document.createElement("a");
    a.href = `/api/export?${qs.toString()}`;
    // href 是相对路径 —— 面板在 plugins.localhost 下，必须拼上后端绝对地址
    a.href = `${backendBase()}${a.href}`;
    a.download = "";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setOpen(false);
  };

  const sqlDisabled = !ctx.table || !ctx.dialect;

  return (
    <div ref={ref} style={{ position: "relative" }}>
      <button onClick={() => setOpen((v) => !v)} title="导出整个结果集（不只是当前页）">
        导出全部 ▾
      </button>
      {open && (
        <div style={{ ...MENU_STYLE, right: 0, left: "auto" }}>
          <button style={ITEM_STYLE} onClick={() => download("csv")}>
            CSV（{ctx.rows.length >= 0 ? "全部行" : ""}）
          </button>
          <button style={ITEM_STYLE} onClick={() => download("json")}>
            JSON（全部行）
          </button>
          <button
            style={{ ...ITEM_STYLE, opacity: sqlDisabled ? 0.4 : 1 }}
            disabled={sqlDisabled}
            title={sqlDisabled ? "手写 SQL 的结果不知道来自哪张表，无法生成 INSERT" : undefined}
            onClick={() => download("sql")}
          >
            SQL INSERT（全部行）
          </button>
        </div>
      )}
    </div>
  );
}

/** 后端绝对地址。iframe 里相对路径会打到 plugins.localhost，那是静态资源主机。 */
function backendBase(): string {
  const p = new URLSearchParams(location.search).get("port");
  return p ? `http://127.0.0.1:${p}` : "";
}
