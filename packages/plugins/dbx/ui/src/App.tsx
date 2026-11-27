import { useEffect, useState } from "react";
import { useHostTheme } from "./theme";
import { API_BASE, get } from "./api/client";

interface StatusResult {
  engine: string;
  version: string | null;
  error: string | null;
  dataDir: string;
}

/**
 * 应用外壳。
 *
 * 这一版只做两件事：验证工程链路（构建产物能被宿主加载、主题跟随、能连通
 * 后端）以及把引擎状态如实呈现出来。真正的三栏布局（连接树 / 编辑器 /
 * 结果表格）由后续 ticket 填进来。
 */
export function App() {
  useHostTheme();
  const [status, setStatus] = useState<StatusResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    get<StatusResult>("/api/status")
      .then((s) => {
        if (!cancelled) setStatus(s);
      })
      .catch((e) => {
        if (!cancelled) setError((e as Error).message);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const engineOk = status?.engine === "running";

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      <header
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "6px 10px",
          borderBottom: "1px solid var(--border-light)",
          flexShrink: 0,
        }}
      >
        <strong style={{ fontSize: 13 }}>数据库工作台</strong>
        <span style={{ flex: 1 }} />
        <span style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 11, color: "var(--fg-muted)" }}>
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: "50%",
              background: error
                ? "var(--semantic-error)"
                : engineOk
                  ? "var(--semantic-success)"
                  : "var(--fg-muted)",
            }}
          />
          {error ? "服务不可达" : !status ? "启动中…" : engineOk ? `引擎就绪 v${status.version ?? "?"}` : "引擎异常"}
        </span>
      </header>

      <main style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", padding: 24 }}>
        <div style={{ textAlign: "center", color: "var(--fg-muted)", fontSize: 12, lineHeight: 1.8, maxWidth: 520 }}>
          {error ? (
            <div style={{ color: "var(--semantic-error)" }}>{error}</div>
          ) : status?.error ? (
            <div style={{ color: "var(--semantic-error)" }}>{status.error}</div>
          ) : (
            <>
              <div>面板工程已就绪（React + Vite）</div>
              <div style={{ fontFamily: "var(--font-mono)", fontSize: 11, marginTop: 6 }}>
                {API_BASE || "（未拿到服务端口）"}
              </div>
              <div style={{ marginTop: 6 }}>连接树、SQL 编辑器、结果表格由后续改动填入</div>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
