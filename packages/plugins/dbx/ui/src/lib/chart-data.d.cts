// 给 TS 侧的类型声明（实现见 chart-data.cjs，测试见 chart-data.test.mjs）

export type ChartType = "bar" | "line" | "pie";

export interface ChartConfig {
  type: ChartType;
  xColumn: string;
  yColumns: string[];
}

export interface ChartSeries {
  name: string;
  /** 与 categories 等长；null = 断点 */
  values: (number | null)[];
}

export interface ChartAxis {
  min: number;
  max: number;
  ticks: number[];
}

export interface PieSlice {
  label: string;
  value: number;
}

export interface PieData {
  slices: PieSlice[];
  total: number;
  pieOther?: { count: number; sum: number };
}

export interface ChartData {
  categories: string[];
  rawX: unknown[];
  series: ChartSeries[];
  axis: ChartAxis;
  /** 超过 MAX_POINTS 未画的行数 */
  truncatedRows: number;
  /** 「非空但解析不出数字」的单元格数 */
  gaps: number;
  notes: string[];
  /** 仅饼图 */
  pie?: PieData;
}

export const MAX_POINTS: number;
export const MAX_SERIES: number;
export const MAX_PIE_SLICES: number;
export const EMPTY_LABEL: string;

export function toNumber(v: unknown): number | null;
export function labelOf(v: unknown): string;
export function columnIsNumeric(rows: unknown[][], idx: number): boolean;
export function numericColumns(columns: { name: string }[], rows: unknown[][]): string[];
export function defaultConfig(columns: { name: string }[], rows: unknown[][]): ChartConfig;
export function niceTicks(min: number, max: number, count?: number): ChartAxis;
export function buildChartData(input: {
  columns: { name: string }[];
  rows: unknown[][];
  config: ChartConfig;
}): ChartData;
