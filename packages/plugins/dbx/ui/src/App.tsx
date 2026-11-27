import { useEffect } from "react";
import { useHostTheme } from "./theme";
import { useConnectionStore } from "./state/connectionStore";
import { Sidebar } from "./components/Sidebar";

/**
 * 应用外壳：三栏骨架。
 *
 *   左：连接 / 库 / 表树（本 ticket）
 *   中：SQL 编辑器 —— 占位，编辑器 ticket 填入
 *   右：结果表格 —— 占位，结果 ticket 填入
 *
 * 中/右只放容器，不实现任何编辑或表格逻辑。
 */
export function App() {
  useHostTheme();
  const status = useConnectionStore((s) => s.status);
  const statusError = useConnectionStore((s) => s.statusError);
  const pendingSql = useConnectionStore((s) => s.pendingSql);
  const loadStatus = useConnectionStore((s) => s.loadStatus);
  const loadConnections = useConnectionStore((s) => s.loadConnections);

  useEffect(() => {
    // 状态失败也要拉连接：引擎异常时连接列表往往仍然可读，
    // 两件事互相独立，不该一条失败就挡住另一条。
    void loadStatus().then(() => loadConnections());
  }, [loadStatus, loadConnections]);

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
          <div className="pane-head">SQL 编辑器</div>
          <div className="pane-body pane-placeholder">
            {pendingSql ? (
              <>
                <div className="placeholder-label">已选表，将打开：</div>
                <pre className="pending-sql">{pendingSql}</pre>
              </>
            ) : (
              <span>SQL 编辑器占位（后续 ticket 填入）</span>
            )}
          </div>
        </main>

        <section className="pane pane-result">
          <div className="pane-head">结果</div>
          <div className="pane-body pane-placeholder">
            <span>结果表格占位（后续 ticket 填入）</span>
          </div>
        </section>
      </div>
    </div>
  );
}
