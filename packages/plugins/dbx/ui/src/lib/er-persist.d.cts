// 给 TS 侧的类型声明（实现见 er-persist.cjs，测试见 er-persist.test.mjs）

export interface ErPosition {
  x: number;
  y: number;
}

export interface ErViewport {
  zoom: number;
  x: number;
  y: number;
}

/** 存进 localStorage 的内容 —— **不含 graph**（元数据会变，重开时要重新拉）。 */
export interface ErPersistedState {
  positions: Record<string, ErPosition>;
  viewport: ErViewport;
}

/** 只要能读写的 Storage 子集 —— 测试注入内存实现，运行时装的是 localStorage。 */
export interface ErStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface ErStorageKeyParams {
  connectionId: string;
  database: string;
  schema?: string | null;
}

export function defaultErState(): ErPersistedState;
export function erStorageKey(params: ErStorageKeyParams): string;
export function readErState(key: string, storage?: ErStorageLike | null): ErPersistedState;
export function writeErState(
  key: string,
  value: ErPersistedState,
  storage?: ErStorageLike | null,
): void;
