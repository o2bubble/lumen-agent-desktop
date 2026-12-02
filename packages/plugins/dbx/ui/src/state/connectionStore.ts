import { create } from "zustand";
import { get, post } from "../api/client";
import { useObjectStore } from "./objectStore";
import { createRequestGuard, parseNameList, pickDatabase, tableSelectSql } from "../lib/connection-tree.cjs";

/** `/api/connections` 的一行（字段名来自服务端解析 markdown 表头，原样保留）。 */
export interface Connection {
  id: string;
  name: string;
  type: string;
  host?: string;
  port?: string;
  database?: string;
  note?: string;
  "group path"?: string;
}

export interface StatusResult {
  engine: string;
  version: string | null;
  error: string | null;
  dataDir: string;
}

export interface NewConnection {
  name: string;
  dbType: string;
  host: string;
  port: number | string;
  database: string;
  username: string;
  password: string;
}

/** 两级加载状态：「加载中 / 就绪 / 出错」互斥，出错时绝不留在「加载中」。 */
type Phase = "idle" | "loading" | "ready" | "error";

export interface ConnectionState {
  status: StatusResult | null;
  statusError: string | null;

  connections: Connection[];
  connPhase: Phase;
  connError: string | null;
  currentId: string | null;

  databases: string[];
  dbPhase: Phase;
  dbError: string | null;
  currentDb: string | null;

  tables: string[];
  tablePhase: Phase;
  tableError: string | null;

  /** 点表名生成的 SQL —— 编辑器 ticket 消费。 */
  pendingSql: string | null;

  /**
   * 最近一次「从表名打开」的表。
   *
   * **可编辑性判定只认这条路**：手写 SQL 的结果一律只读，因为对任意 SQL
   * 反推来源表与主键不可靠（别名、CTE、多表连接、聚合）。
   * 手写 SQL 时清空。
   */
  openedTable: { connectionId: string; database: string | null; table: string } | null;

  loadStatus(): Promise<void>;
  loadConnections(selectId?: string): Promise<void>;
  selectConnection(id: string): Promise<void>;
  selectDatabase(db: string): Promise<void>;
  /** 添加连接，**返回新连接 id** —— 隧道配置是第二步，需要它。（id 从新增前后的列表差集里取。） */
  addConnection(c: NewConnection): Promise<string>;
  removeConnection(id: string): Promise<void>;
  openTable(table: string): void;
  clearPendingSql(): void;
}

// 守卫分开建：连接 switch 与库 switch 各自防乱序，互不干扰。
const connGuard = createRequestGuard();
const dbGuard = createRequestGuard();
const tableGuard = createRequestGuard();

function msg(e: unknown): string {
  return (e as Error)?.message || String(e);
}

export const useConnectionStore = create<ConnectionState>((set, getState) => ({
  status: null,
  statusError: null,

  connections: [],
  connPhase: "idle",
  connError: null,
  currentId: null,

  databases: [],
  dbPhase: "idle",
  dbError: null,
  currentDb: null,

  tables: [],
  tablePhase: "idle",
  tableError: null,

  pendingSql: null,
  openedTable: null,

  async loadStatus() {
    try {
      const s = await get<StatusResult>("/api/status");
      set({ status: s, statusError: null });
    } catch (e) {
      set({ status: null, statusError: msg(e) });
    }
  },

  async loadConnections(selectId) {
    const token = connGuard.next();
    set({ connPhase: "loading", connError: null });
    let list: Connection[];
    try {
      const res = await get<{ connections?: Connection[] }>("/api/connections");
      list = res.connections ?? [];
    } catch (e) {
      if (connGuard.isCurrent(token)) set({ connPhase: "error", connError: msg(e) });
      return;
    }
    if (!connGuard.isCurrent(token)) return;

    const prev = getState().currentId;
    const keep = selectId ?? (prev && list.some((c) => c.id === prev) ? prev : null);
    set({ connections: list, connPhase: "ready", connError: null });

    // 判据是「选中项是否真的变了」，「当前没有选中」也算需要加载 ——
    // 首屏 prev 和 next 都是 null 时若走「没变就跳过」，就永远不拉库和表。
    const next = keep ?? list[0]?.id ?? null;
    if (next) {
      await getState().selectConnection(next);
    } else {
      // 没有可用连接：把下游清成「空」而不是「加载中」
      set({ currentId: null, databases: [], dbPhase: "idle", dbError: null, currentDb: null, tables: [], tablePhase: "idle", tableError: null });
      useObjectStore.getState().clear();
    }
  },

  async selectConnection(id) {
    const state = getState();
    const conn = state.connections.find((c) => c.id === id) ?? null;

    // 先把下游**全部清空**再发请求 —— 这是「切换连接不留上一个连接的表」
    // 的直接保证：即使新连接的请求失败或很慢，界面上也已经是空的。
    //
    // 两个守卫各只推进**一次**，并且是这个请求自己的 token：推进两次会让
    // 本次请求在发出去之前就变成「过期」，响应永远被丢弃（首屏空表就是这么来的）。
    const token = dbGuard.next();
    tableGuard.next();
    set({
      currentId: conn?.id ?? null,
      databases: [],
      currentDb: null,
      dbPhase: conn ? "loading" : "idle",
      dbError: null,
      tables: [],
      tablePhase: "idle",
      tableError: null,
    });
    // 结构树的展开缓存与对象分组同属「上一个连接的」，一并清掉
    useObjectStore.getState().clear();
    if (!conn) return;

    let dbs: string[];
    try {
      // client 把 `{ok, text}` 信封**解包成裸字符串**（见 api/client.ts 的三种成功形状），
      // 所以这里拿到的是文本本身，不是 `{text}` 对象。
      const text = await post<string>("/api/databases", { connectionId: conn.id });
      dbs = parseNameList(text);
    } catch (e) {
      if (!dbGuard.isCurrent(token)) return;
      set({ dbPhase: "error", dbError: msg(e), tablePhase: "idle" });
      return;
    }
    if (!dbGuard.isCurrent(token)) return;

    set({ databases: dbs, dbPhase: "ready", dbError: null });

    const auto = pickDatabase(dbs, conn.database || null);
    if (auto) {
      // 单库（或自带默认库）→ 自动选中并列表；否则等用户先选库
      await getState().selectDatabase(auto);
    } else {
      set({ tables: [], tablePhase: "idle", tableError: null });
    }
  },

  async selectDatabase(db) {
    const { currentId } = getState();
    if (!currentId) return;

    const token = tableGuard.next();
    // 切库：结构树的展开缓存绝不留上一个库的结构
    useObjectStore.getState().clear();
    set({
      currentDb: db,
      tables: [],
      tablePhase: "loading",
      tableError: null,
    });

    let tables: string[];
    try {
      const text = await post<string>("/api/tables", {
        connectionId: currentId,
        database: db || undefined,
      });
      tables = parseNameList(text);
    } catch (e) {
      if (!tableGuard.isCurrent(token)) return;
      set({ tablePhase: "error", tableError: msg(e) });
      return;
    }
    if (!tableGuard.isCurrent(token)) return;
    set({ tables, tablePhase: "ready", tableError: null });
  },

  async addConnection(c) {
    const before = new Set(getState().connections.map((x) => x.id));
    await post<string>("/api/connections/add", c);
    await getState().loadConnections();
    // 新增回执只有文本，id 从「新增后多出来的那条」里取。找不到 → 报错而不是
    // 猜个空 id 去写隧道（那会得到「缺少 connectionId」，用户看不出是哪一步的问题）。
    const fresh = getState().connections.find((x) => !before.has(x.id));
    if (!fresh) {
      throw new Error("连接已提交，但刷新列表后没找到新连接（可能被并发删除）。请确认后在「引擎权限」页设置隧道。");
    }
    return fresh.id;
  },

  async removeConnection(id) {
    await post<string>("/api/connections/remove", { connectionId: id });
    // 删的可能正是当前连接：先清掉选中，再按默认规则重选
    const prev = getState().currentId;
    set({ currentId: prev === id ? null : prev });
    await getState().loadConnections();
  },

  openTable(table) {
    const { currentDb, currentId } = getState();
    set({
      pendingSql: tableSelectSql(table, currentDb),
      openedTable: currentId ? { connectionId: currentId, database: currentDb, table } : null,
    });
  },

  clearPendingSql() {
    set({ pendingSql: null });
  },
}));
