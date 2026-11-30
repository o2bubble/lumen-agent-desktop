import type { Connection } from "../../state/connectionStore";

/**
 * 一侧的选择器：连接 + 库。
 *
 * 库列表由调用方（DiffPane 的 useDatabases）给 —— 这里只负责渲染与回传，
 * 不自己发请求（两侧各一个，请求归属必须清楚）。
 */
export function SidePicker(props: {
  label: string;
  connections: Connection[];
  connectionId: string | null;
  database: string | null;
  databases: string[];
  dbPhase: "idle" | "loading" | "ready" | "error";
  dbError: string | null;
  onConnection(id: string | null): void;
  onDatabase(db: string | null): void;
}) {
  const { label, connections, connectionId, database, databases, dbPhase, dbError } = props;
  const conn = connections.find((c) => c.id === connectionId);

  return (
    <div className="diff-side">
      <span className="diff-side-label">{label}</span>
      <select
        className="conn-select"
        value={connectionId ?? ""}
        onChange={(e) => props.onConnection(e.target.value || null)}
        title="选择连接"
      >
        <option value="">（选择连接）</option>
        {connections.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
      <select
        className="conn-select"
        value={database ?? ""}
        onChange={(e) => props.onDatabase(e.target.value || null)}
        disabled={!connectionId || dbPhase === "loading"}
        title={
          dbPhase === "error"
            ? `库列表读取失败：${dbError ?? "未知错误"}`
            : dbPhase === "loading"
              ? "正在读取库列表…"
              : conn
                ? `选择 ${conn.name} 里的库`
                : "先选连接"
        }
      >
        <option value="">{dbPhase === "loading" ? "读取中…" : "（默认库）"}</option>
        {databases.map((db) => (
          <option key={db} value={db}>
            {db}
          </option>
        ))}
      </select>
    </div>
  );
}
