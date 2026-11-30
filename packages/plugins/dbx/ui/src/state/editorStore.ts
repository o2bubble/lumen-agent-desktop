import { create } from "zustand";

/** 编辑器方言。与后端 `dbx_query_panel` 的 dialectOf 保持同一套取值。 */
export type Dialect = "mysql" | "pg" | "sqlite" | null;

/** 标签种类：SQL 编辑器 / ER 图 / 结构对比。 */
export type EditorTabKind = "sql" | "er" | "diff";

export interface EditorTab {
  id: string;
  /** 标签标题，用户可改；未改时用「查询 1」「ER 图 1」这样自动编号。 */
  title: string;
  /** 缺省视为 `"sql"`。 */
  kind: EditorTabKind;
  sql: string;
  /** 该标签绑定的连接与库 —— 多标签的意义就在这里：一个标签对着一个库。 */
  connectionId: string | null;
  database: string | null;
  /** 仅对比标签用：右侧的库（左侧沿用 connectionId / database）。 */
  rightConnectionId: string | null;
  rightDatabase: string | null;
}

let seq = 0;

const TITLE_PREFIX: Record<EditorTabKind, string> = { sql: "查询", er: "ER 图", diff: "对比" };

/**
 * 自动编号：取同种标签里「当前最大编号 + 1」，避免关闭后再新建时撞名。
 * SQL 与 ER 各自编号 —— 两种标签标题前缀不同。
 */
function nextIndex(kind: EditorTabKind, tabs: EditorTab[]): number {
  const re = new RegExp(`^${TITLE_PREFIX[kind]} (\\d+)$`);
  return (
    tabs.reduce((max, t) => {
      const m = re.exec(t.title);
      return m ? Math.max(max, Number(m[1])) : max;
    }, 0) + 1
  );
}

function newTab(kind: EditorTabKind, index: number): EditorTab {
  return {
    id: `tab-${++seq}-${Math.random().toString(36).slice(2, 7)}`,
    title: `${TITLE_PREFIX[kind]} ${index}`,
    kind,
    sql: "",
    connectionId: null,
    database: null,
    rightConnectionId: null,
    rightDatabase: null,
  };
}

interface EditorState {
  tabs: EditorTab[];
  activeId: string;
  /** 新建标签。命名按「查询 N」/「ER 图 N」递增，但**不复用已关闭的编号**（用户会记混）。 */
  addTab: (
    init?: Partial<Pick<EditorTab, "sql" | "connectionId" | "database" | "title" | "kind">>,
  ) => string;
  closeTab: (id: string) => void;
  renameTab: (id: string, title: string) => void;
  setActive: (id: string) => void;
  setSql: (id: string, sql: string) => void;
  /** 把某标签的 SQL 换掉并激活它（从查询历史填回时用）。 */
  loadIntoActive: (sql: string) => void;
  /**
   * 给**当前标签**绑定连接/库。
   *
   * 只改当前标签，不是全部 —— 多标签的意义正是「一个标签对着一个库」，
   * 全部一起改等于所有标签永远同步，那多标签就没意义了。
   */
  bindConnection: (connectionId: string | null, database: string | null) => void;
  /** 对比标签的右侧（同样只改当前标签）。 */
  bindRight: (connectionId: string | null, database: string | null) => void;
  active: () => EditorTab | undefined;
}

export const useEditorStore = create<EditorState>((set, get) => {
  const first = newTab("sql", 1);
  return {
    tabs: [first],
    activeId: first.id,

    addTab: (init) => {
      const tabs = get().tabs;
      const kind = init?.kind ?? "sql";
      const t = { ...newTab(kind, nextIndex(kind, tabs)), ...init, kind };
      set({ tabs: [...tabs, t], activeId: t.id });
      return t.id;
    },

    closeTab: (id) => {
      const { tabs, activeId } = get();
      if (tabs.length === 1) {
        // 最后一个标签不真关，只清空 —— 面板永远得有一个编辑区。
        // ER / 对比标签的「清空」就是收掉内容：换回同 id 的 SQL 标签（id 不变 →
        // 选中项跟着走），并把只有对比标签才用的右侧选择清掉。
        const only = tabs[0];
        set({
          tabs: [
            only.kind === "sql"
              ? { ...only, sql: "" }
              : {
                  ...only,
                  kind: "sql",
                  title: `查询 ${nextIndex("sql", tabs)}`,
                  sql: "",
                  rightConnectionId: null,
                  rightDatabase: null,
                },
          ],
        });
        return;
      }
      const idx = tabs.findIndex((t) => t.id === id);
      const next = tabs.filter((t) => t.id !== id);
      set({
        tabs: next,
        activeId: activeId === id ? next[Math.max(0, idx - 1)].id : activeId,
      });
    },

    renameTab: (id, title) =>
      set((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? { ...t, title: title.trim() || t.title } : t)) })),

    setActive: (id) => set({ activeId: id }),

    setSql: (id, sql) => set((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? { ...t, sql } : t)) })),

    loadIntoActive: (sql) => {
      const { activeId, tabs } = get();
      const cur = tabs.find((t) => t.id === activeId);
      // ER / 对比标签没有编辑器：SQL 塞进去等于写进一个看不见的地方。
      // 这时新开一个 SQL 标签承接（在 ER/对比标签上从历史/表树填回就会撞上）。
      if (cur && cur.kind !== "sql") {
        get().addTab({ sql, connectionId: cur.connectionId, database: cur.database });
        return;
      }
      set((s) => ({ tabs: s.tabs.map((t) => (t.id === activeId ? { ...t, sql } : t)) }));
    },

    bindConnection: (connectionId, database) =>
      set((s) => ({
        tabs: s.tabs.map((t) =>
          t.id === s.activeId ? { ...t, connectionId, database } : t,
        ),
      })),

    bindRight: (connectionId, database) =>
      set((s) => ({
        tabs: s.tabs.map((t) =>
          t.id === s.activeId ? { ...t, rightConnectionId: connectionId, rightDatabase: database } : t,
        ),
      })),

    active: () => get().tabs.find((t) => t.id === get().activeId),
  };
});
