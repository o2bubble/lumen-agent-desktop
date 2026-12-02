import { create } from "zustand";
import { get } from "../api/client";
import { createAsyncResource } from "../lib/async-state.cjs";
import { defaultConfig, type ChartConfig } from "../lib/chart-data.cjs";
import type { ResultData } from "../types/chart";
import type { FilterSpec, SortSpec } from "./resultStore";

interface ChartState {
  status: "idle" | "loading" | "done" | "error";
  error: string | null;
  /** 当前数据对应的 cacheId —— 换了结果要重拉，同一条结果切标签不重拉 */
  cacheId: string | null;
  /** 当前数据对应的排序/过滤（JSON）—— 改了条件必须重拉，否则画出旧顺序 */
  viewKey: string | null;
  data: ResultData | null;
  /** 用户选择的图表配置；cacheId 变化时按新数据重算默认值 */
  config: ChartConfig;

  /** 打开图表标签时调用。`force` 用来响应「排序/过滤变了」。 */
  load(params: {
    cacheId: string;
    sort: SortSpec[];
    filters: FilterSpec[];
    force?: boolean;
  }): Promise<void>;
  setConfig(patch: Partial<ChartConfig>): void;
  reset(): void;
}

const resource = createAsyncResource<ResultData>({ value: "data" });

export const useChartStore = create<ChartState>((set, getState) => ({
  status: "idle",
  error: null,
  cacheId: null,
  viewKey: null,
  data: null,
  config: { type: "bar", xColumn: "", yColumns: [] },

  async load({ cacheId, sort, filters, force }) {
    // 短路键必须含排序过滤：只比 cacheId 的话，改了排序再切回图表会画出**旧顺序**。
    const viewKey = JSON.stringify([sort, filters]);
    if (
      !force &&
      cacheId === getState().cacheId &&
      viewKey === getState().viewKey &&
      getState().status === "done" &&
      getState().data
    ) {
      return; // 同一条结果、同样的条件下切回来不重拉
    }
    // 先记下**上一次**的 cacheId：set 之后就读不到旧值了
    const prevCacheId = getState().cacheId;

    const qs = new URLSearchParams({ cacheId });
    if (sort.length) qs.set("sort", JSON.stringify(sort));
    if (filters.length) qs.set("filters", JSON.stringify(filters));

    await resource.load(
      set,
      async () => {
        const data = await get<ResultData>(`/api/result-data?${qs.toString()}`);
        if (!data || !Array.isArray(data.rows)) throw new Error("图表数据端点没有返回行");
        return data;
      },
      {
        start: { cacheId },
        done: (data) => {
          // 同一 cacheId 的重新加载（排序/过滤变化）保留用户选过的列；
          // 换了结果就按新数据重算默认配置
          const keep = prevCacheId === cacheId && getState().config.xColumn !== "";
          const config = keep ? getState().config : defaultConfig(data.columns, data.rows);
          return { config, viewKey };
        },
      },
    );
  },

  setConfig(patch) {
    set((s) => ({ config: { ...s.config, ...patch } }));
  },

  reset() {
    resource.cancel();
    set({
      status: "idle",
      error: null,
      cacheId: null,
      viewKey: null,
      data: null,
      config: { type: "bar", xColumn: "", yColumns: [] },
    });
  },
}));
