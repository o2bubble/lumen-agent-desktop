import { create } from "zustand";
import { post } from "../api/client";
import { createAsyncResource, messageOf } from "../lib/async-state.cjs";
import { tableKey, type ObjectGroups } from "../lib/object-tree.cjs";

/**
 * 左栏结构树的对象层：分组（表/视图/例程/触发器）+ 单表展开缓存。
 *
 * 与连接 store 分开是刻意的（spec）：连接 store 管「连到哪、选了哪个库」，
 * 这里只管「这个库有哪些对象、展开到哪」。唯一耦合点是切连接/切库时调用
 * `clear()` —— 结构绝不允许跨库残留。
 */

export interface TableDetail {
  columns: Array<{
    name: string;
    type: string;
    nullable: boolean;
    pk: boolean;
    unique?: boolean;
    default?: unknown;
  }>;
  indexes: Array<{ name: string; unique: boolean; columns: string[] }>;
  foreignKeys: Array<{
    name: string;
    columns: string[];
    refTable: string;
    refColumns: string[];
    column?: string;
    refColumn?: string;
  }>;
}

/** 展开缓存值：结构 / 加载中 / 错误文本。 */
export type ExpandedEntry = TableDetail | "loading" | { error: string };

type Phase = "idle" | "loading" | "ready" | "error";

export interface ObjectState {
  groups: ObjectGroups | null;
  phase: Phase;
  error: string | null;

  expanded: Record<string, ExpandedEntry>;

  /** 拉取当前连接 + 库的对象分组。 */
  load(connectionId: string, database: string | null): Promise<void>;
  /** 点箭头：未展开 → 取结构；已展开 → 收起。 */
  toggleTable(connectionId: string, database: string | null, table: string): Promise<void>;
  /** 「刷新」/ 错误后「重试」：丢缓存并重取。 */
  refreshTable(connectionId: string, database: string | null, table: string): Promise<void>;
  /** 切连接/切库/删连接时调用。 */
  clear(): void;
}

// 对象列表的请求序号守卫：切库瞬间「上一条 / 新一条」两组请求乱序返回时只认最新。
// 单表结构不需要守卫 —— 缓存按连接+库+表 的 key 写回，不会串到别的表。
const groupsResource = createAsyncResource<ObjectGroups | null>({
  status: "phase",
  error: "error",
  value: "groups",
  doneStatus: "ready",
});

export const useObjectStore = create<ObjectState>((set, getState) => {
  /** 取一张表的结构并入缓存。key 在发出请求前定好，响应回来按 key 覆盖。 */
  async function fetchDetail(connectionId: string, database: string | null, table: string) {
    const key = tableKey(connectionId, database, table);
    set((s) => ({ expanded: { ...s.expanded, [key]: "loading" } }));
    try {
      const res = await post<{ detail?: TableDetail }>("/api/table-detail", {
        connectionId,
        database: database || undefined,
        table,
      });
      // client 解包 `result` 后若端点字段在顶层会拿到信封本身；两种都认
      const detail = (res as TableDetail & { detail?: TableDetail }).detail ?? (res as TableDetail);
      set((s) => ({ expanded: { ...s.expanded, [key]: detail } }));
    } catch (e) {
      set((s) => ({ expanded: { ...s.expanded, [key]: { error: messageOf(e) } } }));
    }
  }

  return {
    groups: null,
    phase: "idle",
    error: null,
    expanded: {},

    async load(connectionId, database) {
      await groupsResource.load(
        set,
        async () => {
          const res = await post<{ groups?: ObjectGroups }>("/api/objects", {
            connectionId,
            database: database || undefined,
          });
          return res.groups ?? null;
        },
        // 进 loading 时先清掉上一份分组（换库瞬间不能显示旧树）
        { start: { groups: null } },
      );
    },

    async toggleTable(connectionId, database, table) {
      const key = tableKey(connectionId, database, table);
      const cur = getState().expanded[key];
      if (cur !== undefined && cur !== "loading" && !("error" in (cur as object))) {
        // 已展开 → 收起
        set((s) => {
          const next = { ...s.expanded };
          delete next[key];
          return { expanded: next };
        });
        return;
      }
      if (cur === "loading") return;
      await fetchDetail(connectionId, database, table);
    },

    async refreshTable(connectionId, database, table) {
      const key = tableKey(connectionId, database, table);
      set((s) => {
        const next = { ...s.expanded };
        delete next[key];
        return { expanded: next };
      });
      // 缓存按 key 写回，别的表在途的请求不会盖掉本表
      await fetchDetail(connectionId, database, table);
    },

    clear() {
      groupsResource.cancel();
      set({ groups: null, phase: "idle", error: null, expanded: {} });
    },
  };
});
