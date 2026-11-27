import { create } from "zustand";
import { post, get } from "../api/client";

/** 列定义。类型来自引擎（可为空，某些驱动不报）。 */
export interface ResultColumn {
  name: string;
  type?: string | null;
}

/** 表格形态的结果：分页视图 + 缓存 id。 */
export interface TableResult {
  kind: "table";
  cacheId: string;
  columns: ResultColumn[];
  rows: unknown[][];
  rowOffset: number;
  totalRows: number;
  page: number;
  pageSize: number;
  totalPages: number;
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

export type QueryResult = TableResult | MessageResult;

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

  run(connectionId: string, sql: string, database?: string | null): Promise<void>;
  gotoPage(page: number): Promise<void>;
  setPageSize(size: number): Promise<void>;
  setSort(sort: SortSpec[]): Promise<void>;
  setFilters(filters: FilterSpec[]): Promise<void>;
  clearView(): Promise<void>;
  reset(): void;
}

export const useResultStore = create<ResultState>((set, getState) => {
  const tableOf = (): TableResult | null => {
    const r = getState().result;
    return r && r.kind === "table" ? r : null;
  };

  /** 重取一页（保持当前排序过滤与页码约束）。 */
  const refetch = async (page: number, pageSize?: number) => {
    const t = tableOf();
    if (!t) return;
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

  return {
    result: null,
    phase: "idle",
    error: null,
    sort: [],
    filters: [],

    async run(connectionId, sql, database) {
      set({ phase: "running", error: null });
      try {
        const { sort, filters } = getState();
        const result = await post<QueryResult>("/api/query", {
          connectionId,
          sql,
          database: database ?? undefined,
          sort: sort.length ? sort : undefined,
          filters: filters.length ? filters : undefined,
        });
        set({ result, phase: "done" });
      } catch (e) {
        set({ error: (e as Error).message, phase: "error", result: null });
      }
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
      await refetch(0);
    },

    async clearView() {
      set({ sort: [], filters: [] });
      await refetch(0);
    },

    reset() {
      set({ result: null, phase: "idle", error: null, sort: [], filters: [] });
    },
  };
});
