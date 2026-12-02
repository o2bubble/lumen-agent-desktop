import { create } from "zustand";
import { post } from "../api/client";
import { createAsyncResource } from "../lib/async-state.cjs";
import type { SchemaDiff } from "../types/diff";

export interface DiffSideParams {
  connectionId: string | null;
  database: string | null;
}

export interface DiffParams {
  left: DiffSideParams;
  right: DiffSideParams;
}

interface DiffState {
  status: "idle" | "loading" | "done" | "error";
  error: string | null;
  result: SchemaDiff | null;
  /** 上一次成功/正在请求的参数键 —— 相同参数切标签回来不重拉 */
  key: string | null;

  /**
   * 发起对比。两侧缺连接 → 落到 idle（不发请求）。
   * `force` 为真时忽略「参数没变」的短路（「对比」按钮 = 手动刷新）。
   */
  load(params: DiffParams, opts?: { force?: boolean }): Promise<void>;
  reset(): void;
}

const resource = createAsyncResource<SchemaDiff>({ value: "result" });

function keyOf(p: DiffParams): string {
  return [p.left.connectionId, p.left.database, p.right.connectionId, p.right.database]
    .map((v) => (v === null ? "\u0000" : String(v)))
    .join("\u0001");
}

export const useDiffStore = create<DiffState>((set, get) => ({
  status: "idle",
  error: null,
  result: null,
  key: null,

  async load(params, opts = {}) {
    const { left, right } = params;
    if (!left.connectionId || !right.connectionId) {
      // 推进守卫：在途请求的响应随后到达也不能把结果填回来
      resource.cancel();
      set({ status: "idle", error: null, result: null, key: null });
      return;
    }

    const key = keyOf(params);
    if (!opts.force && key === get().key && get().status === "done" && get().result) {
      return; // 参数没变、已有结果 —— 切标签回来不闪
    }

    // 失败时 key 保留（fail 里不覆盖）：用户改参再回来不会误命中，同参数重试仍会重发
    await resource.load(
      set,
      async () => {
        // client 解包 `result` 后拿到的是整个 body（端点是 `{ ok:true, diff }`）
        const res = await post<{ diff?: SchemaDiff }>("/api/schema-diff", {
          left: {
            connectionId: left.connectionId,
            database: left.database ?? undefined,
          },
          right: {
            connectionId: right.connectionId,
            database: right.database ?? undefined,
          },
        });
        const diff = res?.diff;
        if (!diff || !Array.isArray(diff.tables)) throw new Error("结构对比端点没有返回结果");
        return diff;
      },
      { start: { key } },
    );
  },

  reset() {
    resource.cancel();
    set({ status: "idle", error: null, result: null, key: null });
  },
}));
