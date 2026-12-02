import { create } from "zustand";
import { post, get } from "../api/client";
import type { ScriptResult } from "../types/script";
import { pagedModeNotice } from "../lib/page-mode.cjs";

/** 列定义。类型来自引擎（可为空，某些驱动不报）。 */
export interface ResultColumn {
  name: string;
  type?: string | null;
}

/**
 * 结果区的数据来源模式（spec P0）：
 *   · `local`（默认）—— 取回前 9000 行，排序过滤作用在缓存行上
 *   · `paged` —— 每次排序/过滤/翻页都下推到库，作用在**全表**
 */
export type ResultMode = "local" | "paged";

/** 表格形态的结果：分页视图 + 缓存 id。 */
export interface TableResult {
  kind: "table";
  /** paged 模式的下推结果没有缓存（每页都是一次新查询），因此可选。 */
  cacheId?: string;
  /** 回显数据来源。缺省按 local 处理（旧形状兼容）。 */
  mode?: ResultMode;
  columns: ResultColumn[];
  rows: unknown[][];
  rowOffset: number;
  /** paged 模式下惰性计算前为 null（「行数未知」）。 */
  totalRows: number | null;
  page: number;
  pageSize: number;
  /** paged 模式下总数未知 → 页数未知 → null。 */
  totalPages: number | null;
  elapsedMs?: number;
  truncated?: boolean;
  rowCap?: number;
  /** 过滤前的行数。过滤后 totalRows 会变小，这个说明「原本有多少」。 */
  unfilteredRows?: number;
  sort?: SortSpec[];
  filters?: FilterSpec[];
}

/** 非表格结果（DDL / 写入语句）的文本形态。 */
export interface MessageResult {
  kind: "message";
  text: string;
  affectedRows?: number | null;
  elapsedMs?: number;
}

/** 多语句（或走 batch）的结构化结果：每条语句一个 StatementResult。 */
export type { ScriptResult } from "../types/script";

/**
 * 服务端在每种查询结果上都附带 `canPage`（`isProbablySelect` 的判定）。
 * 前端用它决定是否显示「改用数据库分页」入口 —— **不在本地复制那份规则**。
 */
export type QueryResult = (TableResult | MessageResult | ScriptResult) & {
  canPage?: boolean;
};

/** 执行选项。「出错后继续」「包在事务里」任一为真时服务端改走 execute_batch（spec D1b）。 */
export interface RunOptions {
  continueOnError?: boolean;
  useTransaction?: boolean;
}

/** 排序条件。服务端两种列引用都认，这里统一用列名。 */
export interface SortSpec {
  column: string;
  dir: "asc" | "desc";
}

export type FilterOp =
  | "eq"
  | "ne"
  | "contains"
  | "startsWith"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "isNull"
  | "isNotNull";

export interface FilterSpec {
  column: string;
  op: FilterOp;
  value?: unknown;
}

interface ResultState {
  result: QueryResult | null;
  phase: "idle" | "running" | "done" | "error";
  error: string | null;
  /** 当前生效的排序与过滤 —— 翻页、清除都要带上它们。 */
  sort: SortSpec[];
  filters: FilterSpec[];
  /** 数据来源模式。切换**保留**排序/过滤（用户往往因排序不对才切）。 */
  mode: ResultMode;
  /** 分页模式下正在重取一页（每次下推都是一个往返）。 */
  paging: boolean;
  /** 「算总数」请求进行中。总数惰性，不能挂在翻页上。 */
  counting: boolean;
  /** 「算总数」的错误（如非 SELECT 包装失败），原样显示库的报错。 */
  countError: string | null;
  /**
   * 最近一次成功查询的来源（分页模式下每次翻页都要带上）。
   *
   * `canPage` 由**服务端**判定（`isProbablySelect`）—— 前端不在本地复制那份规则，
   * 两份实现一旦漂移就会出现「服务端拒绝分页、前端却给了入口」。
   */
  lastRun: {
    connectionId: string;
    sql: string;
    database: string | null;
    canPage: boolean;
  } | null;
  /**
   * 模式切换前后表格会换成另一批行 → 未提交的单元格改动已不再指向可见的行。
   * 由 TableView 注册一个「放弃改动」回调；本 store 不 import editStore，
   * 避免 state 模块互相依赖。
   */
  beforeModeChange: (() => void) | null;
  /** 切换模式后的一次性提示；`seq` 让同一文案重复出现时也能触发 dismiss。 */
  modeNotice: { text: string; seq: number } | null;
  /** 脚本执行开关（用户偏好，跨结果保留）。默认都关 = 现行为。 */
  continueOnError: boolean;
  useTransaction: boolean;

  setContinueOnError(v: boolean): void;
  setUseTransaction(v: boolean): void;

  run(
    connectionId: string,
    sql: string,
    database?: string | null,
    opts?: RunOptions,
  ): Promise<void>;
  /**
   * 直接采纳一份**不在编辑框里**的查询结果（.sql 文件执行，票 01）。
   *
   * 为什么不复用 `run()`：run 的入参是 SQL 文本、并且会自己发 `/api/query`；
   * .sql 文件的执行走 `/api/sql-file/execute`（带哈希校验），结果已经在手上。
   * 这里只做「写结果 + 状态收敛」，让 `ScriptResultView` 照常渲染。
   * `lastRun` 置空：这份结果不对应任何可重新下推的 SQL。
   */
  adopt(result: QueryResult): void;
  gotoPage(page: number): Promise<void>;
  setPageSize(size: number): Promise<void>;
  setSort(sort: SortSpec[]): Promise<void>;
  setFilters(filters: FilterSpec[]): Promise<void>;
  clearView(): Promise<void>;
  /** 切到全表分页：把已有排序/过滤带过去，按页重新下推。 */
  enterPagedMode(): Promise<void>;
  /** 切回本地：按已有排序/过滤重跑一遍，拿回可本地处理的 9000 行。 */
  exitPagedMode(): Promise<void>;
  /** 惰性算总数（带当前过滤；排序与总数无关）。 */
  countTotal(): Promise<void>;
  dismissModeNotice(): void;
  setBeforeModeChange(fn: (() => void) | null): void;
  reset(): void;
}

let noticeSeq = 0;

export const useResultStore = create<ResultState>((set, getState) => {
  const tableOf = (): TableResult | null => {
    const r = getState().result;
    return r && r.kind === "table" ? r : null;
  };

  /** 当前结果的来源模式（结果上回显的权威，store.mode 只是意图）。 */
  const modeOf = (t: TableResult): ResultMode => t.mode ?? "local";

  /**
   * 数据库分页：每次排序/过滤/翻页都下推、重新请求（spec D0 三者一起下推）。
   *
   * 不缓存：每页都是一次新查询，翻页本来就要重查。
   * `totalRows` 只沿用**已经算过的**值（点击「算总数」之后），否则保持 null
   * —— 不能挂在每次翻页上（百万行 COUNT(*) 可能几秒）。
   */
  const fetchPaged = async (page: number, pageSize?: number) => {
    const { lastRun, sort, filters } = getState();
    const t = tableOf();
    if (!lastRun || !t) return;
    const size = pageSize ?? t.pageSize;
    set({ paging: true, error: null });
    try {
      const next = await post<TableResult>("/api/page", {
        connectionId: lastRun.connectionId,
        database: lastRun.database ?? undefined,
        userSql: lastRun.sql,
        page,
        pageSize: size,
        sort: sort.length ? sort : undefined,
        filters: filters.length ? filters : undefined,
      });
      // 翻页会覆盖结果，旧的截断标记属于上一次查询 → 不带过去。
      //
      // 但**总数要带过去**：它取决于 (sql, 过滤)，与页码无关。用户点了「算总数」
      // 在百万行表上可能等了几秒，翻一页就变回「行数未知」等于白等。
      // 过滤一变这里会被 refetch 前的 setFilters 重置，所以不会串。
      const carryTotal = t.totalRows;
      set({
        result: {
          ...next,
          mode: "paged",
          totalRows: typeof carryTotal === "number" ? carryTotal : null,
          totalPages:
            typeof carryTotal === "number"
              ? Math.max(1, Math.ceil(carryTotal / next.pageSize))
              : null,
        },
        paging: false,
        countError: null,
        phase: "done",
      });
    } catch (e) {
      set({ paging: false, error: (e as Error).message, phase: "error" });
    }
  };

  /** 清掉已算出的总数（条件变了它就不再成立）。 */
  const dropTotal = () => {
    const t = tableOf();
    if (!t || typeof t.totalRows !== "number") return;
    set({ result: { ...t, totalRows: null, totalPages: null } });
  };

  /** 重取一页。按当前模式分流：paged 下推、local 从缓存切片。 */
  const refetch = async (page: number, pageSize?: number) => {
    const t = tableOf();
    if (!t) return;
    if (modeOf(t) === "paged") {
      await fetchPaged(page, pageSize);
      return;
    }
    if (!t.cacheId) return;
    const size = pageSize ?? t.pageSize;
    // 页码夹在有效范围内：排序/过滤一变，原来的页码可能已经不存在
    const totalPages = Math.max(1, Math.ceil((t.totalRows || 0) / size));
    const target = Math.min(Math.max(page, 0), totalPages - 1);
    const qs = new URLSearchParams({
      cacheId: t.cacheId,
      page: String(target),
      pageSize: String(size),
    });
    const { sort, filters } = getState();
    if (sort.length) qs.set("sort", JSON.stringify(sort));
    if (filters.length) qs.set("filters", JSON.stringify(filters));

    const next = await get<TableResult>(`/api/result-page?${qs.toString()}`);
    // 翻页响应没有截断标记（它只在首次查询时已知），保留旧值
    set({
      result: { ...next, truncated: t.truncated, rowCap: t.rowCap },
      phase: "done",
    });
  };

  const notice = (mode: ResultMode) => {
    set({ modeNotice: { text: pagedModeNotice(mode), seq: ++noticeSeq } });
  };

  return {
    result: null,
    phase: "idle",
    error: null,
    sort: [],
    filters: [],
    mode: "local",
    paging: false,
    counting: false,
    countError: null,
    lastRun: null,
    beforeModeChange: null,
    modeNotice: null,
    continueOnError: false,
    useTransaction: false,

    setContinueOnError(v) {
      set({ continueOnError: v });
    },
    setUseTransaction(v) {
      set({ useTransaction: v });
    },

    async run(connectionId, sql, database, opts) {
      set({ phase: "running", error: null });
      try {
        const { sort, filters, mode } = getState();
        // 记住来源：切到分页后翻页要用同一条 SQL 重新下推。
        // canPage 要等响应回来才知道（服务端判定），先占位为 false 保守处理。
        const base = { connectionId, sql, database: database ?? null, canPage: false };
        set({ lastRun: base });
        const result = await post<QueryResult>("/api/query", {
          connectionId,
          sql,
          database: database ?? undefined,
          sort: sort.length ? sort : undefined,
          filters: filters.length ? filters : undefined,
          // 两个开关只影响「走哪条引擎 API」，缺省即现在的行为，逐字节不变
          continueOnError: opts?.continueOnError || undefined,
          useTransaction: opts?.useTransaction || undefined,
        });
        set({ lastRun: { ...base, canPage: result.canPage === true } });
        set({
          result,
          phase: "done",
          // 新结果默认回到本地模式：本地在 9000 行内是瞬时的（spec Out of Scope：
          // 分页不做默认）。用户要全表语义，看到截断横幅再显式切换。
          mode: "local",
          counting: false,
          countError: null,
        });
        // 用户本来就在分页模式里重跑（改了 SQL）→ 立刻按页下推，保持模式
        if (mode === "paged" && result.kind === "table" && result.columns.length > 0) {
          set({ result: { ...result, mode: "paged" } });
          await fetchPaged(0);
        }
      } catch (e) {
        set({ error: (e as Error).message, phase: "error", result: null });
      }
    },

    adopt(result) {
      set({
        result,
        phase: "done",
        error: null,
        mode: "local",
        paging: false,
        counting: false,
        countError: null,
        lastRun: null,
        sort: [],
        filters: [],
      });
    },

    async gotoPage(page) {
      await refetch(page);
    },

    async setPageSize(size) {
      // 改每页行数后回到第 0 页：原来的页码在新分页下意义不同
      await refetch(0, size);
    },

    async setSort(sort) {
      set({ sort });
      // 排序变了，页码回到 0 —— 否则会落在"新排序下不存在的页"上
      await refetch(0);
    },

    async setFilters(filters) {
      set({ filters });
      // 过滤会改变总数 → 先清掉，否则 fetchPaged 会把过滤前的数带过来
      dropTotal();
      await refetch(0);
    },

    async clearView() {
      set({ sort: [], filters: [] });
      dropTotal();
      await refetch(0);
    },

    async enterPagedMode() {
      const t = tableOf();
      if (!t || !getState().lastRun) return;
      // **不清空**排序/过滤：用户往往正是因为刚排序发现不对才切过来
      getState().beforeModeChange?.();
      // ⚠️ 必须清掉总页数/总数：本地模式的「共 9000 行 / 45 页」是**缓存里**的行数，
      // 分页模式面对的是全表。带过去会让用户以为全表只有 9000 行
      // （真机验收踩到：paged 页脚显示「共 9000 行」而全表其实 50000 行）。
      set({
        mode: "paged",
        result: { ...t, mode: "paged", totalRows: null, totalPages: null },
        countError: null,
      });
      await fetchPaged(0, t.pageSize);
      // 下推失败（如 SELECT ... FOR UPDATE）时已经切到 error 页，就不再说「已切换」
      if (getState().phase !== "error") notice("paged");
    },

    async exitPagedMode() {
      const t = tableOf();
      const { lastRun, sort, filters } = getState();
      if (!t || !lastRun) return;
      getState().beforeModeChange?.();
      set({ mode: "local", phase: "running", error: null, countError: null });
      try {
        // 本地模式基于缓存：重跑拿回 9000 行缓存，排序/过滤一并带上
        const result = await post<QueryResult>("/api/query", {
          connectionId: lastRun.connectionId,
          sql: lastRun.sql,
          database: lastRun.database ?? undefined,
          sort: sort.length ? sort : undefined,
          filters: filters.length ? filters : undefined,
        });
        set({ result: result.kind === "table" ? { ...result, mode: "local" } : result, phase: "done" });
        notice("local");
      } catch (e) {
        set({ error: (e as Error).message, phase: "error" });
      }
    },

    async countTotal() {
      const { lastRun, filters } = getState();
      const t = tableOf();
      if (!lastRun || !t) return;
      set({ counting: true, countError: null });
      try {
        // 过滤必须一起带 —— 否则「分页有过滤、总数没过滤」两个数字对不上
        const { total } = await post<{ total: number }>("/api/count", {
          connectionId: lastRun.connectionId,
          database: lastRun.database ?? undefined,
          userSql: lastRun.sql,
          filters: filters.length ? filters : undefined,
        });
        const cur = tableOf();
        const size = cur?.pageSize ?? t.pageSize;
        set({
          counting: false,
          result: cur
            ? {
                ...cur,
                totalRows: total,
                totalPages: Math.max(1, Math.ceil(total / size)),
              }
            : cur,
        });
      } catch (e) {
        // 非 SELECT 等包装失败：原样显示数据库的错误（spec P0 非 SELECT）
        set({ counting: false, countError: (e as Error).message });
      }
    },

    dismissModeNotice() {
      set({ modeNotice: null });
    },

    setBeforeModeChange(fn) {
      set({ beforeModeChange: fn });
    },

    reset() {
      set({
        result: null,
        phase: "idle",
        error: null,
        sort: [],
        filters: [],
        mode: "local",
        paging: false,
        counting: false,
        countError: null,
        lastRun: null,
        modeNotice: null,
      });
    },
  };
});
