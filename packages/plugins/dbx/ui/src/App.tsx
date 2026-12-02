import { useEffect, useMemo, useRef, useState } from "react";
import { useHostTheme, hostControlsTheme, toggleTheme } from "./theme";
import { useConnectionStore } from "./state/connectionStore";
import { useEditorStore } from "./state/editorStore";
import { useResultStore } from "./state/resultStore";
import { useEditStore } from "./state/editStore";
import { usePlanStore } from "./state/planStore";
import { PlanView } from "./components/plan/PlanView";
import { ChartView } from "./components/chart/ChartView";
import { Sidebar } from "./components/Sidebar";
import { ContextPill } from "./components/ContextPill";
import { QueryEditorPane } from "./components/QueryEditorPane";
import { ErPane } from "./components/ErPane";
import { DiffPane } from "./components/DiffPane";
import { TabBar } from "./components/TabBar";
import { ResultPane } from "./components/ResultPane";
import { HistoryDrawer } from "./components/HistoryPanel";
import { AiApprovalDrawer } from "./components/AiApprovalDialog";
import { startApprovalPolling, useAiSafetyStore } from "./state/aiSafetyStore";
import { dialectOf } from "./lib/dialect";

/**
 * 应用外壳。
 *
 *   顶栏（上下文条）—— 品牌 · 连接/库胶囊 · 视图 · 主题 · 引擎 · AI 审批
 *   左侧栏 —— 连接头 / 对象类型分段 / 搜索 / 对象树
 *   工作区 —— 查询标签 → 编辑区（上） → 水平分隔条 → 结果区（下）
 */
export function App() {
  const theme = useHostTheme();
  /** 宿主接管主题时不显示切换按钮 —— 内嵌形态下主题由主 GUI 决定。 */
  const canToggleTheme = !hostControlsTheme();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [approvalOpen, setApprovalOpen] = useState(false);
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const viewMenuRef = useRef<HTMLDivElement>(null);
  const pendingApprovals = useAiSafetyStore((s) => s.pending);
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
  const bindRight = useEditorStore((s) => s.bindRight);
  const addTab = useEditorStore((s) => s.addTab);

  const runQuery = useResultStore((s) => s.run);
  const resultPhase = useResultStore((s) => s.phase);
  const result = useResultStore((s) => s.result);

  const loadPlan = usePlanStore((s) => s.load);
  const resetPlan = usePlanStore((s) => s.reset);
  const planPhase = usePlanStore((s) => s.status);
  const plan = usePlanStore((s) => s.plan);
  const planError = usePlanStore((s) => s.error);
  /** 结果区当前标签。执行查询**不**自动切走 —— 用户自己选。 */
  const [resultTab, setResultTab] = useState<"result" | "plan" | "chart">("result");

  /**
   * 窄窗口侧栏状态。宽窗口下侧栏是常驻栏，不参与折叠；
   * 窄窗口（≤820）下变成覆盖式抽屉，默认收起，选中对象后自动收起。
   */
  const [narrow, setNarrow] = useState(
    () => typeof window !== "undefined" && window.matchMedia("(max-width: 820px)").matches,
  );
  const [sidebarCollapsed, setSidebarCollapsed] = useState(narrow);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 820px)");
    const on = () => {
      setNarrow(mq.matches);
      setSidebarCollapsed(mq.matches);
    };
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);

  /**
   * 编辑区 / 结果区的高度分配（百分比 = 编辑区占工作区高）。
   * 浮窗常被压得很矮，固定比例会让某一侧完全没法用，所以允许拖拽。
   */
  const [splitPct, setSplitPct] = useState(() => {
    let saved: number | null = null;
    try {
      const raw = localStorage.getItem("dbx-split-h");
      saved = raw ? Number(raw) : null;
    } catch {
      /* 读不了就用默认 */
    }
    return saved !== null && Number.isFinite(saved) && saved >= 20 && saved <= 75 ? saved : 38;
  });

  /** 拖动闭包里拿不到最新 state，用一个 ref 镜像它，松手时落盘。 */
  const splitPctRef = useRef(splitPct);
  splitPctRef.current = splitPct;

  const onSplitterMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    const bar = e.currentTarget as HTMLElement;
    const body = bar.parentElement;
    if (!body) return;
    bar.classList.add("dragging");
    document.body.style.cursor = "row-resize";
    document.body.style.userSelect = "none";

    const onMove = (ev: MouseEvent) => {
      const rect = body.getBoundingClientRect();
      const fromTop = ((ev.clientY - rect.top) / rect.height) * 100;
      setSplitPct(Math.max(20, Math.min(75, fromTop)));
    };
    const onUp = () => {
      bar.classList.remove("dragging");
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      // 松手才落盘：拖动过程中每帧写 localStorage 很贵
      try {
        localStorage.setItem("dbx-split-h", String(splitPctRef.current));
      } catch {
        /* 存不下不影响本次 */
      }
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  };

  const resetSplit = () => setSplitPct(38);

  /**
   * 键盘调分隔条：上下键每次 2%，并把结果落盘（与松手时同一份格式）。
   *
   * 方向必须与拖拽一致：splitPct 是**编辑区高度**，往下拖 → 编辑区变高。
   * 所以 ArrowDown = 变高、ArrowUp = 变矮（早先反了，键盘和鼠标手感相反）。
   */
  const onSplitterKeyDown = (e: React.KeyboardEvent) => {
    const next =
      e.key === "ArrowDown"
        ? Math.min(75, splitPct + 2)
        : e.key === "ArrowUp"
          ? Math.max(20, splitPct - 2)
          : null;
    if (next === null) return;
    e.preventDefault();
    setSplitPct(next);
    try {
      localStorage.setItem("dbx-split-h", String(next));
    } catch {
      /* 存不下不影响本次 */
    }
  };

  const openedTable = useConnectionStore((s) => s.openedTable);
  const prepareEdit = useEditStore((s) => s.prepare);
  const detachEdit = useEditStore((s) => s.detach);
  const editChanges = useEditStore((s) => s.changes);
  const editVersion = useEditStore((s) => s.version);

  const active = tabs.find((t) => t.id === activeId);
  // 「点表名打开」的消费方只认当前正在显示的 SQL 标签 —— ER 标签上的
  // `active` 就是 ER 标签（它没有 sql），此时填 SQL 等于写进看不见的地方。
  const activeSqlTab = active?.kind === "sql" ? active : undefined;

  useEffect(() => {
    // 状态失败也要拉连接：引擎异常时连接列表往往仍然可读，
    // 两件事互相独立，不该一条失败就挡住另一条。
    void loadStatus().then(() => loadConnections());
  }, [loadStatus, loadConnections]);

  // AI 待批轮询：挂载启动、卸载停止（面板被宿主重载时不残留定时器）
  useEffect(() => startApprovalPolling(), []);

  // 视图菜单：点外面或 Esc 关闭
  useEffect(() => {
    if (!viewMenuOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (!viewMenuRef.current?.contains(e.target as Node)) setViewMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setViewMenuOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [viewMenuOpen]);

  // 窄窗口：点到表名后把侧栏抽屉收起来 —— 抽屉是覆盖式的，不收就盖着
  // 刚打开的 SQL 编辑器，用户会以为点了没反应。
  useEffect(() => {
    if (narrow && pendingSql) setSidebarCollapsed(true);
  }, [narrow, pendingSql]);

  // 点表名 → 把生成的 SQL 填进当前标签，并绑定到当前连接/库。
  // **不自动执行**：自动跑会让人来不及看清将要执行什么。
  useEffect(() => {
    if (!pendingSql) return;
    if (active && active.kind !== "sql") {
      // 当前停在 ER / 对比标签上（没有编辑器）：开一个 SQL 标签承接这条查询，
      // 并绑定**来源**（连接+库）—— 库可能是那个标签自己绑的，
      // 和侧栏当前选中的不一定一样。
      addTab({
        sql: pendingSql,
        connectionId: openedTable?.connectionId ?? currentId,
        database: openedTable?.database ?? currentDb,
      });
    } else {
      if (active && active.sql !== pendingSql) setSql(active.id, pendingSql);
      bindConnection(currentId, currentDb);
    }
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
    const fromTable = !!openedTable && !!activeSqlTab && activeSqlTab.sql.trim() === pendingSql?.trim();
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

  // 换连接/换库 → 清掉已有计划：它属于上一个连接/库，留着就是张冠李戴。
  // 在途请求由 planStore 的守卫作废（reset 会推进序号）。
  useEffect(() => {
    resetPlan();
  }, [currentId, currentDb, resetPlan]);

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

  const resultRowCount = result?.kind === "table" ? result.rows.length : 0;

  const openEr = () => {
    setViewMenuOpen(false);
    // 新开一个 ER 标签，绑当前连接+库。之后切库它不会跟着变（与 SQL 标签一致）。
    addTab({
      kind: "er",
      title: currentDb ? `ER 图 · ${currentDb}` : undefined,
      connectionId: currentId,
      database: currentDb,
    });
  };
  const openDiff = () => {
    setViewMenuOpen(false);
    // 左侧默认用侧栏当前的连接+库；右侧留空由用户选（不猜该比谁）
    addTab({ kind: "diff", connectionId: currentId, database: currentDb });
  };

  return (
    <div className="app">
      <header className="topbar">
        {/* 窄窗口下侧栏是抽屉，需要一个入口把它拉出来 */}
        {narrow && (
          <button
            className="btn btn-ghost btn-icon"
            onClick={() => setSidebarCollapsed((v) => !v)}
            title={sidebarCollapsed ? "展开连接与对象树" : "收起侧栏"}
            aria-expanded={!sidebarCollapsed}
            aria-label={sidebarCollapsed ? "展开侧栏" : "收起侧栏"}
          >
            ☰
          </button>
        )}

        <div className="brand">
          <span className="brand-mark" aria-hidden>
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
            >
              <ellipse cx="12" cy="6" rx="7.5" ry="3" />
              <path d="M4.5 6v12c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3V6" />
              <path d="M4.5 12c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3" />
            </svg>
          </span>
          <span className="brand-name">数据库工作台</span>
          <span className="brand-env">dbx</span>
        </div>

        <ContextPill />

        <span className="topbar-spacer" />

        <div className="view-menu-wrap" ref={viewMenuRef}>
          <button
            className="btn btn-ghost view-btn"
            onClick={() => setViewMenuOpen((v) => !v)}
            aria-haspopup="menu"
            aria-expanded={viewMenuOpen}
            title="打开历史 / ER 图 / 结构对比"
          >
            <span className="vb-icon" aria-hidden>
              ▤
            </span>
            <span className="vb-label">视图</span>
            <span className="chev" aria-hidden>
              ▾
            </span>
          </button>
          {viewMenuOpen && (
            <div className="menu view-menu" role="menu">
              <div className="menu-label">面板</div>
              <button
                className="menu-item"
                role="menuitem"
                onClick={() => {
                  setViewMenuOpen(false);
                  // 两个都是右侧抽屉，同时开会叠在一起（各带一层遮罩，点外面只关一个）
                  setApprovalOpen(false);
                  setHistoryOpen(true);
                }}
              >
                <span className="tick" />
                <span className="menu-text">查询历史</span>
              </button>
              <button
                className="menu-item"
                role="menuitem"
                onClick={() => {
                  setViewMenuOpen(false);
                  setHistoryOpen(false);
                  setApprovalOpen(true);
                }}
              >
                <span className="tick" />
                <span className="menu-text">AI 审批</span>
                {pendingApprovals.length > 0 && (
                  <span className="menu-sub warn-text">{pendingApprovals.length}</span>
                )}
              </button>
              <div className="menu-sep" />
              <button
                className="menu-item"
                role="menuitem"
                disabled={!currentId || !currentDb}
                onClick={openEr}
              >
                <span className="tick" />
                <span className="menu-text">ER 图</span>
                <span className="menu-sub">新标签</span>
              </button>
              <button className="menu-item" role="menuitem" disabled={!currentId} onClick={openDiff}>
                <span className="tick" />
                <span className="menu-text">结构对比</span>
                <span className="menu-sub">新标签</span>
              </button>
            </div>
          )}
        </div>

        {canToggleTheme && (
          <button
            className="btn btn-ghost btn-icon"
            onClick={() => toggleTheme()}
            title={theme === "dark" ? "切换到亮色主题" : "切换到暗色主题"}
            aria-label={theme === "dark" ? "切换到亮色主题" : "切换到暗色主题"}
          >
            {theme === "dark" ? "☀" : "☾"}
          </button>
        )}

        <span className="engine" title={status?.error ?? statusError ?? undefined}>
          <span
            className="engine-dot"
            style={{
              background: statusError
                ? "var(--danger)"
                : !status
                  ? "var(--fg-3)"
                  : engineOk
                    ? "var(--ok)"
                    : "var(--danger)",
            }}
          />
          <span className="engine-txt">{engineLabel}</span>
        </span>

        <button
          className={`ai-entry${pendingApprovals.length > 0 ? " pending" : ""}`}
          onClick={() => {
            setHistoryOpen(false);
            setApprovalOpen(true);
          }}
          title={
            pendingApprovals.length > 0
              ? `${pendingApprovals.length} 条 AI 操作等待审批`
              : "AI 审批与安全策略"
          }
          aria-haspopup="dialog"
        >
          {pendingApprovals.length > 0 && <span className="pulse" aria-hidden />}
          <span className="ai-label">AI 审批</span>
          {pendingApprovals.length > 0 && (
            <span className="count">
              {pendingApprovals.length > 99 ? "99+" : pendingApprovals.length}
            </span>
          )}
        </button>
      </header>

      {statusError && <div className="app-banner error">{statusError}</div>}
      {!statusError && status?.error && <div className="app-banner error">{status.error}</div>}

      <div className="body">
        {/* 窄窗口下侧栏是覆盖式抽屉，需要一层遮罩承接「点外面关掉」 */}
        {narrow && !sidebarCollapsed && (
          <div className="sidebar-scrim on" onClick={() => setSidebarCollapsed(true)} />
        )}
        <Sidebar collapsed={narrow && sidebarCollapsed} />

        <main className="workspace">
          <TabBar />

          {/* ER / 结构对比没有结果区，独占整个工作区高度 */}
          {active && active.kind !== "sql" ? (
          <section className="editor-pane editor-pane-full">
            <div style={{ display: "flex", flexDirection: "column", flex: 1, minWidth: 0, minHeight: 0 }}>
              {active.kind === "diff" ? (
                <DiffPane
                  leftConnectionId={active.connectionId}
                  leftDatabase={active.database}
                  rightConnectionId={active.rightConnectionId}
                  rightDatabase={active.rightDatabase}
                  onLeft={(connectionId, database) => bindConnection(connectionId, database)}
                  onRight={(connectionId, database) => bindRight(connectionId, database)}
                />
              ) : (
              <ErPane
                // 标签自己绑死连接+库；没绑（旧标签/新建的空 ER 标签）时用侧栏当前的
                connectionId={active.connectionId ?? currentId}
                database={active.database ?? currentDb}
                onOpenTable={(table) => {
                  // 和左侧表树同一个入口（openTable → pendingSql）。
                  // openTable 用侧栏的 currentId/currentDb 组装语句与编辑目标，
                  // 所以先把侧栏切到**这张图自己的**连接+库，再打开。
                  const conn = active.connectionId ?? currentId;
                  const db = active.database ?? currentDb;
                  if (!conn) return;
                  void (async () => {
                    const cs = useConnectionStore.getState();
                    // 切库要等侧栏的库请求回来再发，否则可能被旧请求的守卫作废
                    if (conn !== cs.currentId) await cs.selectConnection(conn);
                    const after = useConnectionStore.getState();
                    if (db && db !== after.currentDb) await after.selectDatabase(db);
                    useConnectionStore.getState().openTable(table);
                  })();
                }}
              />
              )}
            </div>
          </section>
          ) : (
          <>
          <section className="editor-pane" style={{ height: `${splitPct}%` }}>
            <QueryEditorPane
              dialect={dialect}
              // 补全候选只给表名（进语言支持的 schema）；关键字由语言自带
              tables={tables}
              running={resultPhase === "running"}
              // 与下面 onRun/onExplain 取连接的判据同口径：标签自己绑的连接优先
              hasConnection={!!(active?.connectionId ?? currentId)}
              hint={currentId ? undefined : "先在上方选一个连接"}
              onRun={(tabId, sql, selected, opts) => {
                const text = (selected || sql).trim();
                if (!text || !currentId) return;
                void runQuery(currentId, text, currentDb, opts);
                if (tabId === activeId) bindConnection(currentId, currentDb);
              }}
              onExplain={(tabId, sql, selected) => {
                const text = (selected || sql).trim();
                if (!text || !currentId) return;
                // 只看计划，**不执行**；也不自动切标签，由用户点「执行计划」标签
                void loadPlan({ connectionId: currentId, database: currentDb, sql: text });
                if (tabId === activeId) bindConnection(currentId, currentDb);
              }}
            />
          </section>

          <div
            className="splitter"
            role="separator"
            aria-orientation="horizontal"
            aria-label="调整编辑器与结果区高度：拖动、上下方向键或双击复位"
            aria-valuenow={Math.round(splitPct)}
            aria-valuemin={20}
            aria-valuemax={75}
            tabIndex={0}
            title="拖动调整高度 · 双击复位"
            onMouseDown={onSplitterMouseDown}
            onDoubleClick={resetSplit}
            onKeyDown={onSplitterKeyDown}
          />

          <section className="result-pane">
            <div className="result-tabs" role="tablist" aria-label="结果视图">
              {(
                [
                  ["result", "结果"],
                  ["chart", "图表"],
                  ["plan", "执行计划"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  role="tab"
                  aria-selected={resultTab === id}
                  className="rtab"
                  onClick={() => setResultTab(id)}
                >
                  {label}
                  {id === "result" && resultRowCount > 0 && (
                    <span className="badge">{resultRowCount}</span>
                  )}
                  {id === "plan" && planPhase === "loading" ? " …" : ""}
                </button>
              ))}
            </div>
            <div className="result-body">
              {resultTab === "result" ? (
                <ResultPane
                  onCommitted={() => {
                    // 提交成功后**重跑原查询**：表格要给的是库里的真实状态，
                    // 不是本地算出来的"应该长这样"
                    if (!currentId) return;
                    const sql = (active?.sql ?? "").trim();
                    if (sql) void runQuery(currentId, sql, currentDb);
                  }}
                />
              ) : resultTab === "chart" ? (
                <ChartView />
              ) : planPhase === "loading" ? (
                <div className="pane-placeholder">正在获取执行计划…</div>
              ) : planPhase === "error" ? (
                <div
                  className="pane-placeholder"
                  style={{ color: "var(--danger)", whiteSpace: "pre-wrap" }}
                >
                  {planError}
                </div>
              ) : plan ? (
                <PlanView plan={plan} />
              ) : result?.kind === "script" ? (
                // D7：执行计划只能针对单条语句。刚跑的是多语句脚本时，说清为什么不给计划
                <div className="pane-placeholder">
                  执行计划只能针对单条语句；当前结果是脚本。请在编辑器里选中一条语句后再点「执行计划」。
                </div>
              ) : (
                <div className="pane-placeholder">在上方点「执行计划」查看当前 SQL 的计划</div>
              )}
            </div>
          </section>
          </>
          )}
        </main>
      </div>

      <HistoryDrawer open={historyOpen} onClose={() => setHistoryOpen(false)} />
      <AiApprovalDrawer open={approvalOpen} onClose={() => setApprovalOpen(false)} />
    </div>
  );
}
