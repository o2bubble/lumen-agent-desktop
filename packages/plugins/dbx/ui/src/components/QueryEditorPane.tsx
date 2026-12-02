import { useEffect, useRef, useState } from "react";
import { SqlEditor } from "./SqlEditor";
import { DangerSqlConfirm } from "./DangerSqlConfirm";
// 危险判定：与 server.cjs 共用 lib/sql-danger.cjs 同一份（别在 ui/ 里再抄）
import { findDangerousStatements, type DangerousStatement } from "@shared/sql-danger.cjs";
import {
  buildPickFileRequest,
  createPickFileWaiter,
  TIMEOUT_MESSAGE,
} from "../lib/sql-file-ui.cjs";
import { post } from "../api/client";
import { useEditorStore, type Dialect } from "../state/editorStore";
import { useResultStore, type QueryResult, type RunOptions } from "../state/resultStore";
import { useHostTheme } from "../theme";

/** `/api/sql-file/preview` 的 result（见 server.cjs 同名端点）。 */
interface SqlFilePreview {
  path: string;
  size: number;
  sha256: string;
  head: string;
  statementCount: number;
  dangerous: DangerousStatement[];
}

/** 编辑区右上角的方言标识。 */
const DIALECT_LABEL: Record<string, string> = {
  mysql: "MySQL",
  pg: "PostgreSQL",
  sqlite: "SQLite",
};

/** 已预览、等待用户确认（或直接执行）的 .sql 文件。 */
interface PendingFile {
  preview: SqlFilePreview;
  /** 有危险语句时才弹 DangerSqlConfirm；无危险直接执行。 */
  dangerous: DangerousStatement[];
}

/**
 * 编辑区：标签栏 + 编辑器 + 执行 / 执行计划按钮。
 *
 * 方言与补全候选由**上层**传进来（连接树知道当前连接与库），这里只负责编辑与执行。
 * `onRun` 也由上层提供 —— 执行要带着连接/库/标签语境，编辑器不该知道这些。
 */
export function QueryEditorPane({
  dialect,
  tables,
  onRun,
  onExplain,
  running,
  hasConnection,
  hint,
}: {
  dialect: Dialect;
  tables: string[];
  onRun: (tabId: string, sql: string, selected: string, opts?: RunOptions) => void;
  /** 只取执行计划，**不执行**（上层负责带连接/库语境）。 */
  onExplain: (tabId: string, sql: string, selected: string) => void;
  running: boolean;
  /**
   * 当前标签有没有可用连接。由上层按「标签自己的连接优先，其次侧栏当前连接」
   * 计算后传进来 —— 组件自己读全局 currentId 会在标签已绑连接、但全局为空时误禁用。
   */
  hasConnection: boolean;
  hint?: string;
}) {
  const tabs = useEditorStore((s) => s.tabs);
  const activeId = useEditorStore((s) => s.activeId);
  const setSql = useEditorStore((s) => s.setSql);
  const theme = useHostTheme();
  const active = tabs.find((t) => t.id === activeId);
  const adopt = useResultStore((s) => s.adopt);
  // 弹窗确认/超时期间用户可能切标签 —— 执行时取「当时」的标签上下文
  const activeRef = useRef(active);
  activeRef.current = active;

  // 执行时的"选中内容"：空表示跑整段。编辑器把它写在这里，按钮读取。
  const [selection, setSelection] = useState("");
  // 脚本执行开关：默认都关（= 现行为）。任一打开时服务端改走 execute_batch（spec D1b）。
  const continueOnError = useResultStore((s) => s.continueOnError);
  const useTransaction = useResultStore((s) => s.useTransaction);
  const setContinueOnError = useResultStore((s) => s.setContinueOnError);
  const setUseTransaction = useResultStore((s) => s.setUseTransaction);
  // 标签切换时清掉残留选区（否则按按钮会跑上一个标签的选中内容）
  useEffect(() => {
    setSelection("");
  }, [activeId]);

  // 执行选项菜单：点外面或 Esc 关闭
  const [optsOpen, setOptsOpen] = useState(false);
  useEffect(() => {
    if (!optsOpen) return;
    const onDoc = (e: MouseEvent) => {
      const wrap = document.querySelector(".opts-wrap");
      if (!wrap?.contains(e.target as Node)) setOptsOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOptsOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [optsOpen]);

  // 危险 SQL 的待确认执行。按钮与 Ctrl/Cmd+Enter（都汇到这个 onRun）共用一条路：
  // 命中 → 弹窗 → 用户点「执行」才真正调上层 onRun；取消则丢弃，不留「执行中」态。
  const [pendingRun, setPendingRun] = useState<{
    sql: string;
    selected: string;
    dangerous: DangerousStatement[];
  } | null>(null);
  const doRun = (tabId: string, sql: string, selected: string) => {
    onRun(tabId, sql, selected, { continueOnError, useTransaction });
  };
  const guardedRun = (tabId: string, sql: string, selected: string) => {
    // 判「将执行的那段」：选中执行只看选中部分，整段执行看全文
    const target = selected && selected.trim() ? selected : sql;
    const dangerous = findDangerousStatements(target);
    if (dangerous.length > 0) {
      setPendingRun({ sql: target, selected, dangerous });
      return;
    }
    doRun(tabId, sql, selected);
  };
  // 弹窗里的确认用的是「按下的那一刻」的上下文；用 ref 存最新 active.id 防止标签已切走
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  const confirmPending = () => {
    const p = pendingRun;
    setPendingRun(null);
    if (!p) return;
    const tabId = activeIdRef.current;
    if (!tabId) return;
    doRun(tabId, p.sql, p.selected);
  };

  // ── 打开 .sql 文件（票 01）────────────────────────────────────
  //
  // iframe 读不了本地文件 → 让宿主弹原生对话框（pick-open-file）。
  // 老版本宿主不认这个 kind 会**静默丢弃**，所以必须有超时把按钮恢复，
  // 否则就是「点了没反应」。危险判定由服务端 preview 返回，这里只展示。
  const [picking, setPicking] = useState(false);
  const [fileBusy, setFileBusy] = useState(false);
  const [fileMsg, setFileMsg] = useState<string>("");
  const [pendingFile, setPendingFile] = useState<PendingFile | null>(null);
  const waiterRef = useRef<ReturnType<typeof createPickFileWaiter> | null>(null);
  // 卸载时把在等的 waiter 收尾（否则定时器还挂着，resolve 到已卸载的组件）
  useEffect(() => () => { waiterRef.current?.cancel(); waiterRef.current = null; }, []);

  const executeFile = async (p: PendingFile) => {
    // 与 onRun 同一判据：标签自己绑的连接优先（active 在上面已判非空）
    const { connectionId, database } = activeRef.current ?? {};
    if (!connectionId) {
      setFileMsg("当前标签还没有可用连接");
      return;
    }
    setFileBusy(true);
    setFileMsg("");
    try {
      // 服务端会重算 sha256 并与 preview 的比对；不符时**不执行**
      const result = await post<QueryResult>("/api/sql-file/execute", {
        connectionId,
        database: database ?? undefined,
        path: p.preview.path,
        expectedHash: p.preview.sha256,
        continueOnError: useResultStore.getState().continueOnError || undefined,
        useTransaction: useResultStore.getState().useTransaction || undefined,
      });
      adopt(result);
      setFileMsg(`已执行 ${p.preview.statementCount} 条语句（${p.preview.path}）`);
    } catch (e) {
      setFileMsg((e as Error).message);
    } finally {
      setFileBusy(false);
    }
  };

  const openSqlFile = async () => {
    if (picking || !hasConnection) return;
    setFileMsg("");
    setPicking(true);
    const waiter = createPickFileWaiter();
    waiterRef.current = waiter;
    const onMessage = (ev: MessageEvent) => waiter.handle(ev);
    window.addEventListener("message", onMessage);
    try {
      try {
        window.parent.postMessage(buildPickFileRequest({ requestId: waiter.requestId }), "*");
      } catch {
        // 父窗口不在（独立打开面板）→ 走超时分支给出统一的「不支持」提示
      }
      const outcome = await waiter.promise;
      if ("timeout" in outcome) {
        setFileMsg(TIMEOUT_MESSAGE);
        return;
      }
      if ("cancelled" in outcome) return;
      const path = outcome.path;
      if (!path) return; // 用户取消 —— 静默
      const preview = await post<SqlFilePreview>("/api/sql-file/preview", { path });
      // 服务端与面板现在是同一个形状（{keyword, reason, text}），不再需要适配
      const dangerous = Array.isArray(preview.dangerous) ? preview.dangerous : [];
      const pending: PendingFile = { preview, dangerous };
      if (dangerous.length > 0) {
        setPendingFile(pending);
      } else {
        await executeFile(pending);
      }
    } catch (e) {
      setFileMsg((e as Error).message);
    } finally {
      window.removeEventListener("message", onMessage);
      if (waiterRef.current === waiter) waiterRef.current = null;
      setPicking(false);
    }
  };

  if (!active) return null;

  return (
    // flex: 1 + minWidth: 0 —— 弹性父容器里要自己撑开，否则会塌成内容宽度
    // （CodeMirror 的宽度是 100%，父级不撑开它就只有一个字符宽）
    <div style={{ display: "flex", flexDirection: "column", flex: 1, minWidth: 0, minHeight: 0 }}>
      <div className="editor-tools">
        <button
          className="primary run-btn"
          disabled={running}
          onClick={() => guardedRun(active.id, active.sql, selection)}
          title="执行选中内容，没有选中则执行整段（Ctrl+Enter）"
        >
          <span className="run-icon" aria-hidden>
            ▶
          </span>
          <span className="run-label">{running ? "执行中…" : "执行"}</span>
          <span className="kbd">Ctrl ↵</span>
        </button>
        <button
          // 「选中了就用选中部分」与「执行」同一判据；没有连接或 SQL 为空时不可用
          disabled={!hasConnection || !(selection || active.sql).trim()}
          onClick={() => onExplain(active.id, active.sql, selection)}
          title={
            !hasConnection
              ? "当前标签还没有可用连接（在上方选一个连接或重新打开标签）"
              : !(selection || active.sql).trim()
                ? "编辑器里还没有 SQL"
                : "查看当前 SQL 的执行计划（不执行）"
          }
        >
          <span className="ex-label">执行计划</span>
        </button>

        {/* 脚本执行选项收进菜单：这些都是低频开关，平铺占满一行反而挤掉执行按钮 */}
        <div className="opts-wrap">
          <button
            className="btn btn-ghost opts-btn"
            onClick={() => setOptsOpen((v) => !v)}
            aria-haspopup="menu"
            aria-expanded={optsOpen}
            title="脚本执行选项"
          >
            选项 <span aria-hidden>▾</span>
          </button>
          {optsOpen && (
            <div className="menu opts-menu" role="menu">
              <div className="menu-label">脚本执行</div>
              <button
                className="menu-item"
                role="menuitemcheckbox"
                aria-checked={continueOnError}
                onClick={() => setContinueOnError(!continueOnError)}
                title="脚本里某条出错后继续执行后面的语句。默认遇错即停。"
              >
                <span className="tick">{continueOnError ? "✓" : ""}</span>
                <span className="menu-text">出错后继续</span>
              </button>
              <button
                className="menu-item"
                role="menuitemcheckbox"
                aria-checked={useTransaction}
                onClick={() => setUseTransaction(!useTransaction)}
                title="把整个脚本包在一个事务里，失败整体回滚。仅 MySQL 保证生效；含 DDL 时 DDL 会隐式提交。"
              >
                <span className="tick">{useTransaction ? "✓" : ""}</span>
                <span className="menu-text">包在事务里</span>
                <span className="menu-sub">仅 MySQL</span>
              </button>
              <div className="menu-sep" />
              <button
                className="menu-item"
                role="menuitem"
                disabled={picking || fileBusy || !hasConnection}
                onClick={() => {
                  setOptsOpen(false);
                  void openSqlFile();
                }}
                title={
                  !hasConnection
                    ? "当前标签还没有可用连接"
                    : "打开一个 .sql 文件并执行整份脚本（先预览，危险语句会再确认）"
                }
              >
                <span className="tick" />
                <span className="menu-text">{picking || fileBusy ? "打开中…" : "打开 .sql 文件…"}</span>
              </button>
            </div>
          )}
        </div>

        <span className="hint-text">
          {fileMsg || (selection ? "将执行选中部分" : hint ?? "")}
        </span>
        <span className="grow" />
        {dialect && <span className="lang-badge">{DIALECT_LABEL[dialect] ?? ""}</span>}
      </div>
      <div style={{ flex: 1, minHeight: 0 }}>
        <SqlEditor
          value={active.sql}
          dialect={dialect}
          dark={theme === "dark"}
          tables={tables}
          onChange={(text) => setSql(active.id, text)}
          onRun={(sel) => {
            setSelection(sel);
            guardedRun(active.id, active.sql, sel);
          }}
        />
      </div>
      {pendingRun ? (
        <DangerSqlConfirm
          statements={pendingRun.dangerous}
          sql={pendingRun.sql}
          onConfirm={confirmPending}
          onCancel={() => setPendingRun(null)}
        />
      ) : null}
      {pendingFile ? (
        <DangerSqlConfirm
          statements={pendingFile.dangerous}
          sql={pendingFile.preview.head}
          onConfirm={() => {
            const p = pendingFile;
            setPendingFile(null);
            void executeFile(p);
          }}
          onCancel={() => setPendingFile(null)}
        />
      ) : null}
    </div>
  );
}
