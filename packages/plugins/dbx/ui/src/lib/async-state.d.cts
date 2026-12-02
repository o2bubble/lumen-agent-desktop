// 给 TS 侧的类型声明（实现见 async-state.cjs，测试见 async-state.test.mjs）

/** 统一的错误文案：Error#message 优先，其余 String()。 */
export function messageOf(e: unknown): string;

export interface RequestGuard {
  next(): number;
  isCurrent(token: number): boolean;
}
export function createRequestGuard(): RequestGuard;

/** zustand 的 set 在调用点的状态类型各不相同，这里只约束「接受一个对象」。 */
export type AnySet = (partial: any) => void;

export interface AsyncResourceOptions {
  /** 状态字段名（默认 "status"） */
  status?: string;
  /** 错误字段名（默认 "error"） */
  error?: string;
  /** 成功数据写入的字段名；null/省略 = 不自动写 */
  value?: string | null;
  /** 进行中状态字段的值（默认 "loading"；syncStore 的执行用 "running"） */
  busyStatus?: string;
  /** 成功时状态字段的值（默认 "done"） */
  doneStatus?: string;
  /** 外部传入的守卫（多个资源共用一个时用）；缺省新建 */
  guard?: RequestGuard;
}

export interface LoadHooks<T> {
  /** 进入 loading 时额外写下的字段 */
  start?: Record<string, unknown>;
  /** 失败时额外写下的字段（在 value:null 之后合并，可覆盖） */
  fail?: Record<string, unknown>;
  /** 成功时额外写下的字段（在 value 之后合并，可覆盖） */
  done?: ((value: T) => Record<string, unknown>) | Record<string, unknown>;
}

/**
 * ok=false 表示「失败或已被更新的请求取代」—— 调用方不该再跑副作用。
 * 不要用 `value === undefined` 判失败（fetcher 可以合法返回 undefined）。
 */
export interface LoadResult<T> {
  ok: boolean;
  value?: T;
}

export interface AsyncResource<T = unknown> {
  readonly guard: RequestGuard;
  /** 让在途请求作废（reset / clear / 参数变空时用）。 */
  cancel(): void;
  load(set: AnySet, fetcher: () => Promise<T>, hooks?: LoadHooks<T>): Promise<LoadResult<T>>;
}

export function createAsyncResource<T = unknown>(options?: AsyncResourceOptions): AsyncResource<T>;
