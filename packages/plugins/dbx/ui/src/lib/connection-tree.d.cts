// 给 TS 侧的类型声明（实现见 connection-tree.cjs，测试见 connection-tree.test.mjs）

export function parseNameList(text: string | null | undefined): string[];
export function filterTables(tables: string[], query: string | null | undefined): string[];
export function pickDatabase(databases: string[] | null | undefined, preferred?: string | null): string | null;
export function tableSelectSql(table: string, database: string | null | undefined): string;

// createRequestGuard 已迁到 async-state.cjs（与「取数 → 状态」资源放在一起）
