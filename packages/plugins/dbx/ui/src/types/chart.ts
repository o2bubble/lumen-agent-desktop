/**
 * 结果出图的类型 —— 与 `src/lib/chart-data.d.cts` 同源（那里是权威定义）。
 *
 * 服务端不产生这些字段：`/api/result-data` 只返回 `columns` / `rows`，
 * 图表数据完全由前端 `buildChartData` 计算。所以「两层形状」的风险点在这里
 * 只有一对：**端点响应的字段名 ↔ chartStore 读的名字**，
 * 由 `server.chart.test.cjs` 里那组 UI_FIELDS 断言钉住。
 */

export type { ChartType, ChartConfig, ChartSeries, ChartAxis, ChartData, PieData, PieSlice } from "../lib/chart-data.cjs";

/** `/api/result-data` 的响应（图表的数据源）。 */
export interface ResultData {
  cacheId: string;
  columns: { name: string; type?: string | null }[];
  rows: unknown[][];
  totalRows: number;
  unfilteredRows: number;
  /** 引擎已按 9000 行上限截断 —— 图只反映前 N 行 */
  truncated: boolean;
}
