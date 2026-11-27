// 给 TS 侧的类型声明（实现见 connection-tree.cjs，测试见 connection-tree.test.mjs）

export function parseNameList(text: string | null | undefined): string[];
export function filterTables(tables: string[], query: string | null | undefined): string[];
export function pickDatabase(databases: string[] | null | undefined, preferred?: string | null): string | null;
export function tableSelectSql(table: string, database: string | null | undefined): string;

export interface RequestGuard {
  next(): number;
  isCurrent(token: number): boolean;
}
export function createRequestGuard(): RequestGuard;
