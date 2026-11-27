import { useEffect, useState } from "react";
import { useHistoryStore, type HistoryEntry } from "../state/historyStore";
import { useEditorStore } from "../state/editorStore";

/** 时间显示：今天只给时分秒，更早给日期。 */
function when(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  if (sameDay) return `${hh}:${mm}:${ss}`;
  return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
}

/** 单行摘要：把多行 SQL 压成一行，供列表显示。 */
function summary(sql: string, max = 80): string {
  const one = sql.replace(/\s+/g, " ").trim();
  return one.length > max ? one.slice(0, max) + "…" : one;
}

function Item({ entry, onPick }: { entry: HistoryEntry; onPick: (sql: string) => void }) {
  return (
    <div
      className={`history-item${entry.ok ? "" : " failed"}`}
      onClick={() => onPick(entry.sql)}
      title="点击填入编辑器（不会自动执行）"
    >
      <div className="history-sql">{summary(entry.sql)}</div>
      <div className="history-meta">
        <span>{when(entry.at)}</span>
        {entry.connectionName && <span>{entry.connectionName}</span>}
        <span>{entry.elapsedMs}ms</span>
        <span>{entry.rowCount} 行</span>
        {!entry.ok && <span className="history-err-code">{entry.error?.code ?? "失败"}</span>}
      </div>
    </div>
  );
}

/**
 * 查询历史抽屉。
 *
 * 点一条只**填回编辑器**，不自动执行 —— 历史里的 SQL 常常要改一改再跑，
 * 自动执行会让人来不及改（而且可能是危险的写语句）。
 */
export function HistoryPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const entries = useHistoryStore((s) => s.entries);
  const phase = useHistoryStore((s) => s.phase);
  const error = useHistoryStore((s) => s.error);
  const load = useHistoryStore((s) => s.load);
  const clear = useHistoryStore((s) => s.clear);

  const loadIntoActive = useEditorStore((s) => s.loadIntoActive);
  const [confirmClear, setConfirmClear] = useState(false);

  // 每次打开都重拉：历史可能在别处（别的标签页/别的实例）变了
  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  if (!open) return null;

  return (
    <div className="history-drawer">
      <div className="history-head">
        <strong>查询历史</strong>
        <span style={{ flex: 1 }} />
        {entries.length > 0 && (
          <button onClick={() => setConfirmClear(true)} title="清空全部历史">
            清空
          </button>
        )}
        <button onClick={onClose} title="关闭">
          ×
        </button>
      </div>

      {phase === "loading" && <div className="history-empty">加载中…</div>}
      {error && <div className="history-empty side-error">{error}</div>}
      {phase !== "loading" && !error && entries.length === 0 && (
        <div className="history-empty">还没有查询记录。执行一条 SQL 后这里会出现。</div>
      )}

      <div className="history-list">
        {entries.map((e, i) => (
          <Item
            key={`${e.at}-${i}`}
            entry={e}
            onPick={(sql) => {
              loadIntoActive(sql);
              onClose();
            }}
          />
        ))}
      </div>

      {confirmClear && (
        <div className="modal-mask" onClick={() => setConfirmClear(false)}>
          <div className="modal" onClick={(ev) => ev.stopPropagation()}>
            <div className="modal-title">清空查询历史</div>
            <div className="modal-body">
              将删除全部 {entries.length} 条记录。这个操作不能撤销。
            </div>
            <div className="modal-actions">
              <button onClick={() => setConfirmClear(false)}>取消</button>
              <button
                className="danger"
                onClick={async () => {
                  await clear();
                  setConfirmClear(false);
                }}
              >
                清空
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
