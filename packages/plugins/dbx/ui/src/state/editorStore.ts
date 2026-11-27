import { create } from "zustand";

/** 编辑器方言。与后端 `dbx_query_panel` 的 dialectOf 保持同一套取值。 */
export type Dialect = "mysql" | "pg" | "sqlite" | null;

export interface EditorTab {
  id: string;
  /** 标签标题，用户可改；未改时用「查询 1」「查询 2」这样自动编号。 */
  title: string;
  sql: string;
  /** 该标签绑定的连接与库 —— 多标签的意义就在这里：一个标签对着一个库。 */
  connectionId: string | null;
  database: string | null;
}

let seq = 0;
function newTab(index: number): EditorTab {
  return {
    id: `tab-${++seq}-${Math.random().toString(36).slice(2, 7)}`,
    title: `查询 ${index}`,
    sql: "",
    connectionId: null,
    database: null,
  };
}

interface EditorState {
  tabs: EditorTab[];
  activeId: string;
  /** 新建标签。命名按「查询 N」递增，但**不复用已关闭的编号**（用户会记混）。 */
  addTab: (init?: Partial<Pick<EditorTab, "sql" | "connectionId" | "database" | "title">>) => string;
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
  active: () => EditorTab | undefined;
}

export const useEditorStore = create<EditorState>((set, get) => {
  const first = newTab(1);
  return {
    tabs: [first],
    activeId: first.id,

    addTab: (init) => {
      const tabs = get().tabs;
      // 编号取「当前最大编号 + 1」，避免关闭后再新建时撞名
      const nextIndex = tabs.reduce((max, t) => {
        const m = /^查询 (\d+)$/.exec(t.title);
        return m ? Math.max(max, Number(m[1])) : max;
      }, 0) + 1;
      const t = { ...newTab(nextIndex), ...init };
      set({ tabs: [...tabs, t], activeId: t.id });
      return t.id;
    },

    closeTab: (id) => {
      const { tabs, activeId } = get();
      if (tabs.length === 1) {
        // 最后一个标签不真关，只清空 —— 面板永远得有一个编辑区
        set({ tabs: [{ ...tabs[0], sql: "" }] });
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
      const { activeId } = get();
      set((s) => ({ tabs: s.tabs.map((t) => (t.id === activeId ? { ...t, sql } : t)) }));
    },

    bindConnection: (connectionId, database) =>
      set((s) => ({
        tabs: s.tabs.map((t) =>
          t.id === s.activeId ? { ...t, connectionId, database } : t,
        ),
      })),

    active: () => get().tabs.find((t) => t.id === get().activeId),
  };
});
