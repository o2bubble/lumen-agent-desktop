// 给 TS 侧的类型声明（实现见 er-layout.cjs，测试见 er-layout.test.mjs）

export interface ErColumn {
  name: string;
  type?: string;
  nullable?: boolean;
  pk?: boolean;
}

export interface ErTable {
  name: string;
  schema?: string;
  columns?: ErColumn[];
}

export interface ErEndpoint {
  table: string;
  column?: string;
}

export interface ErEdge {
  from: ErEndpoint;
  to: ErEndpoint;
  name?: string;
  cardinality?: "1:1" | "N:1";
}

export interface ErGraph {
  tables?: ErTable[];
  edges?: ErEdge[];
}

export interface LayoutOptions {
  tableWidth?: number;
  headerHeight?: number;
  rowHeight?: number;
  gapX?: number;
  gapY?: number;
}

export interface TablePosition {
  x: number;
  y: number;
}

export declare const DEFAULT_LAYOUT: Readonly<Required<LayoutOptions>>;

/** 每张表的层号（导出只为测试/调试，业务侧用 layoutLayers）。 */
export function computeLayers(tables: ErTable[], edges: ErEdge[]): Map<string, number>;

/** 分层布局：输入 ER 图，输出每张表左上角坐标。确定性纯函数。 */
export function layoutLayers(
  graph: ErGraph | null | undefined,
  opts?: LayoutOptions,
): Record<string, TablePosition>;
