import { useEffect, useState } from "react";
import { post } from "../api/client";
import { parseNameList } from "./connection-tree.cjs";

export interface DatabaseList {
  databases: string[];
  phase: "idle" | "loading" | "ready" | "error";
  error: string | null;
}

/**
 * 拉某个连接的库列表。
 *
 * **不经过 connectionStore**：那个 store 的 currentId/databases 是侧栏的状态，
 * 对比面板改它会把用户正在看的表树带跑。这里只读 `/api/databases`，
 * 用 cancelled 标记丢弃过期响应（换连接时旧请求可能晚到）。
 */
export function useDatabases(connectionId: string | null): DatabaseList {
  const [state, setState] = useState<DatabaseList>({ databases: [], phase: "idle", error: null });

  useEffect(() => {
    if (!connectionId) {
      setState({ databases: [], phase: "idle", error: null });
      return;
    }
    let cancelled = false;
    setState({ databases: [], phase: "loading", error: null });
    void post<string>("/api/databases", { connectionId })
      .then((text) => {
        if (cancelled) return;
        setState({ databases: parseNameList(text), phase: "ready", error: null });
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setState({
          databases: [],
          phase: "error",
          error: (e as Error)?.message || String(e),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [connectionId]);

  return state;
}
