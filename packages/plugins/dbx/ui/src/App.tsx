import { useEffect, useMemo } from "react";
import { useHostTheme } from "./theme";
import { useConnectionStore } from "./state/connectionStore";
import { useEditorStore } from "./state/editorStore";
import { useResultStore } from "./state/resultStore";
import { Sidebar } from "./components/Sidebar";
import { QueryEditorPane } from "./components/QueryEditorPane";
import { ResultPane } from "./components/ResultPane";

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
    // 只在 pendingSql 变化时触发 —— active/bindConnection 的引用变化不该重跑
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingSql]);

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
            <ResultPane />
          </div>
        </section>
      </div>
    </div>
  );
}
