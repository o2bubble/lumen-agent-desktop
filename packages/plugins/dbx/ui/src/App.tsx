import { useEffect, useMemo, useState } from "react";
import { useHostTheme } from "./theme";
import { useConnectionStore } from "./state/connectionStore";
import { useEditorStore } from "./state/editorStore";
import { useResultStore } from "./state/resultStore";
import { useEditStore } from "./state/editStore";
import { Sidebar } from "./components/Sidebar";
import { QueryEditorPane } from "./components/QueryEditorPane";
import { ResultPane } from "./components/ResultPane";
import { HistoryPanel } from "./components/HistoryPanel";

/** 连接类型 → 编辑器方言。与服务端 dialectOf 同一套归类。 */
function dialectOf(dbType: string | undefined | null): "mysql" | "pg" | "sqlite" | null {
  if (!dbType) return null;
  const t = dbType.toLowerCase();
  if (["mysql", "mariadb", "tidb", "oceanbase"].some((x) => t.includes(x))) return "mysql";
  if (["postgres", "opengauss", "gaussdb", "cockroach"].some((x) => t.includes(x))) return "pg";
  if (t.includes("sqlite")) return "sqlite";
  return null;
}

/**
 * 应用外壳：三栏。
 *
 *   左：连接 / 库 / 表树
 *   中：SQL 编辑器（多标签）
 *   右：结果（分页 / 排序 / 过滤）
 */
export function App() {
  useHostTheme();
  const [historyOpen, setHistoryOpen] = useState(false);
  const status = useConnectionStore((s) => s.status);
  const statusError = useConnectionStore((s) => s.statusError);
  const currentId = useConnectionStore((s) => s.currentId);
  const currentDb = useConnectionStore((s) => s.currentDb);
  const connections = useConnectionStore((s) => s.connections);
  const tables = useConnectionStore((s) => s.tables);
  const pendingSql = useConnectionStore((s) => s.pendingSql);
  const loadStatus = useConnectionStore((s) => s.loadStatus);
  const loadConnections = useConnectionStore((s) => s.loadConnections);

  const tabs = useEditorStore((s) => s.tabs);
  const activeId = useEditorStore((s) => s.activeId);
  const setSql = useEditorStore((s) => s.setSql);
  const bindConnection = useEditorStore((s) => s.bindConnection);

  const runQuery = useResultStore((s) => s.run);
  const resultPhase = useResultStore((s) => s.phase);

  const openedTable = useConnectionStore((s) => s.openedTable);
  const prepareEdit = useEditStore((s) => s.prepare);
  const detachEdit = useEditStore((s) => s.detach);
  const editChanges = useEditStore((s) => s.changes);
  const editVersion = useEditStore((s) => s.version);

  const active = tabs.find((t) => t.id === activeId);

  useEffect(() => {
    // 状态失败也要拉连接：引擎异常时连接列表往往仍然可读，
    // 两件事互相独立，不该一条失败就挡住另一条。
    void loadStatus().then(() => loadConnections());
  }, [loadStatus, loadConnections]);

  // 点表名 → 把生成的 SQL 填进当前标签，并绑定到当前连接/库。
  // **不自动执行**：自动跑会让人来不及看清将要执行什么。
  useEffect(() => {
    if (!pendingSql) return;
    if (active && active.sql !== pendingSql) setSql(active.id, pendingSql);
    bindConnection(currentId, currentDb);
    // 从表名打开 → 检查这张表能不能编辑（有主键 + 方言认识）
    if (openedTable) void prepareEdit(openedTable);
    // 只在 pendingSql 变化时触发 —— active/bindConnection 的引用变化不该重跑
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingSql]);

  // 执行时的可编辑性判定：
  //   · 查询内容与「从表名打开」的那条一致 → 可编辑（系统知道表）
  //   · 否则一律只读（手写 SQL、改过的 SQL、聚合查询……）
  // 这是安全边界的入口，不能放宽成「结果列名对得上就认」——那样会改错行。
  useEffect(() => {
    if (resultPhase !== "done") return;
    const fromTable = !!openedTable && !!active && active.sql.trim() === pendingSql?.trim();
    if (fromTable) {
      void prepareEdit(openedTable!);
    } else {
      // ⚠️ 必须**无条件** detach。
      // 早先写成 `else if (!openedTable)`，于是「openedTable 存在但 SQL 被改过」
      // 两个分支都不走 —— 编辑目标停留在上一次的表上，界面显示的却是新查询结果。
      // 用户此时改单元格，会拿新结果的 id 去 UPDATE 旧表，**改错数据**。
      detachEdit();
    }
    // 故意不依赖 openedTable —— 它只在点表名时变，重复 prepare 会清掉用户已有的改动
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resultPhase]);

  // 有未提交改动时，切连接/切库要提示（数据会指向另一张表）
  const dirtyCount = (() => {
    void editVersion;
    return editChanges.count();
  })();
  useEffect(() => {
    if (dirtyCount === 0) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirtyCount]);

  // 方言跟着**当前标签绑定的连接**走（标签可以绑不同连接）
  const dialect = useMemo(() => {
    const cid = active?.connectionId ?? currentId;
    const conn = connections.find((c) => c.id === cid);
    return dialectOf(conn?.type);
  }, [active?.connectionId, currentId, connections]);

  const engineOk = status?.engine === "running";
  const engineLabel = statusError
    ? "服务不可达"
    : !status
      ? "启动中…"
      : engineOk
        ? `引擎就绪 v${status.version ?? "?"}`
        : "引擎异常";

  return (
    <div className="app">
      <header className="app-header">
        <strong style={{ fontSize: 13 }}>数据库工作台</strong>
        <button onClick={() => setHistoryOpen((v) => !v)} title="查询历史">
          历史
        </button>
        <span style={{ flex: 1 }} />
        <span className="engine-status" title={status?.error ?? statusError ?? undefined}>
          <span
            className="engine-dot"
            style={{
              background: statusError
                ? "var(--semantic-error)"
                : !status
                  ? "var(--fg-muted)"
                  : engineOk
                    ? "var(--semantic-success)"
                    : "var(--semantic-error)",
            }}
          />
          {engineLabel}
        </span>
      </header>

      {statusError && <div className="app-banner error">{statusError}</div>}
      {!statusError && status?.error && <div className="app-banner error">{status.error}</div>}

      <div className="app-body">
        <Sidebar />

        <main className="pane pane-editor">
          <QueryEditorPane
            dialect={dialect}
            // 补全候选只给表名：列名要先选中表才知道，本期不做表级上下文
            tables={tables}
            columns={[]}
            running={resultPhase === "running"}
            hint={currentId ? undefined : "先在上方选一个连接"}
            onRun={(tabId, sql, selected) => {
              const text = (selected || sql).trim();
              if (!text || !currentId) return;
              void runQuery(currentId, text, currentDb);
              if (tabId === activeId) bindConnection(currentId, currentDb);
            }}
          />
        </main>

        <section className="pane pane-result">
          <div className="pane-head">结果</div>
          <div className="pane-body pane-body-grid">
            <ResultPane
              onCommitted={() => {
                // 提交成功后**重跑原查询**：表格要给的是库里的真实状态，
                // 不是本地算出来的"应该长这样"
                if (!currentId) return;
                const sql = (active?.sql ?? "").trim();
                if (sql) void runQuery(currentId, sql, currentDb);
              }}
            />
          </div>
        </section>
      </div>

      <HistoryPanel open={historyOpen} onClose={() => setHistoryOpen(false)} />
    </div>
  );
}
