import { create } from "zustand";
import { post } from "../api/client";
import { createChangeSet } from "../lib/pending-changes.cjs";

/**
 * 当前结果的可编辑性。
 *
 * **只有「点表名浏览」打开的结果可编辑** —— 那时系统知道连接/库/表。
 * 手写 SQL 的结果一律只读：对任意 SQL 反推来源表与主键不可靠
 * （别名、CTE、多表连接、聚合），做不好会改错行。
 */
export interface EditTarget {
  connectionId: string;
  database: string | null;
  table: string;
}

export interface TableSchema {
  editable: boolean;
  reason?: string;
  columns: { name: string; type: string; nullable: boolean; key: string; editable?: boolean }[];
  pk: string[];
}

type ChangeSet = ReturnType<typeof createChangeSet>;

interface EditState {
  /** 当前可编辑目标；null = 只读（手写 SQL、无主键、非表浏览）。 */
  target: EditTarget | null;
  schema: TableSchema | null;
  /** 不可编辑的原因（给界面显示）。可编辑时为空。 */
  blockedReason: string | null;

  /** 变更集每次修改后递增，用来触发 React 重渲染（变更集本身不是响应式对象）。 */
  version: number;

  phase: "idle" | "running" | "error";
  error: string | null;

  changes: ChangeSet;

  /** 判定某表是否可编辑并加载结构。不可编辑时 target 置空。 */
  prepare(target: EditTarget): Promise<void>;
  /** 退出编辑模式（切连接、手写 SQL 时调用）。有未提交改动时由调用方先确认。 */
  detach(): void;

  setCell(column: string, row: unknown[], value: unknown): boolean;
  addRow(values: Record<string, unknown>): void;
  removeRow(pk: Record<string, unknown>): void;
  revertAll(): void;

  /** 预览将执行的 SQL —— 提交前必须让用户看到。 */
  preview(): Promise<{ sql: string; statements: string[] }>;
  commit(): Promise<{ affectedRows?: number | null; elapsedMs?: number }>;
}

export const useEditStore = create<EditState>((set, get) => ({
  target: null,
  schema: null,
  blockedReason: null,
  version: 0,
  phase: "idle",
  error: null,
  changes: createChangeSet(),

  async prepare(target) {
    set({ phase: "idle", error: null });
    try {
      const r = await post<{ schema: TableSchema }>("/api/table-schema", {
        connectionId: target.connectionId,
        database: target.database ?? undefined,
        table: target.table,
      });
      const schema = r.schema;
      if (!schema.editable) {
        set({
          target: null,
          schema,
          blockedReason: schema.reason ?? "这张表不支持直接编辑",
          changes: createChangeSet(),
          version: 0,
        });
        return;
      }
      set({
        target,
        schema,
        blockedReason: null,
        changes: createChangeSet(),
        version: 0,
        error: null,
      });
    } catch (e) {
      set({ target: null, schema: null, blockedReason: (e as Error).message });
    }
  },

  detach() {
    set({ target: null, schema: null, blockedReason: null, changes: createChangeSet(), version: 0, error: null });
  },

  setCell(column, row, value) {
    const { changes, schema } = get();
    if (!schema?.editable) return false;
    const bumped = changes.setCell({
      pkCols: schema.pk,
      row,
      columns: schema.columns,
      column,
      value,
    });
    set((s) => ({ version: s.version + 1 }));
    return bumped;
  },

  addRow(values) {
    const { changes } = get();
    changes.insert(`tmp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, values);
    set((s) => ({ version: s.version + 1 }));
  },

  removeRow(pk) {
    const { changes } = get();
    changes.remove(pk);
    set((s) => ({ version: s.version + 1 }));
  },

  revertAll() {
    set((s) => ({ changes: createChangeSet(), version: s.version + 1, error: null }));
  },

  async preview() {
    const { target, changes } = get();
    if (!target) throw new Error("当前结果不可编辑");
    const r = await post<{ preview: { sql: string; statements: string[] } }>("/api/mutate/preview", {
      connectionId: target.connectionId,
      database: target.database ?? undefined,
      table: target.table,
      changes: changes.toPayload(),
    });
    return r.preview;
  },

  async commit() {
    const { target, changes } = get();
    if (!target) throw new Error("当前结果不可编辑");
    const payload = changes.toPayload();
    if (payload.length === 0) throw new Error("没有待提交的改动");

    set({ phase: "running", error: null });
    try {
      // 服务端回 `{ ok, result }`，client.ts 已把 result 解包 —— `r` 就是结果本身。
      const r = await post<{ affectedRows?: number | null; elapsedMs?: number }>(
        "/api/mutate",
        {
          connectionId: target.connectionId,
          database: target.database ?? undefined,
          table: target.table,
          changes: payload,
        },
      );
      // 提交成功 → 清空变更集。**不在这里刷新表格**：
      // 重新查询要带上原 SQL（调用方知道），这一层不该猜。
      set({
        changes: createChangeSet(),
        version: 0,
        phase: "idle",
        error: null,
      });
      return r;
    } catch (e) {
      set({ phase: "error", error: (e as Error).message });
      throw e;
    }
  },
}));
