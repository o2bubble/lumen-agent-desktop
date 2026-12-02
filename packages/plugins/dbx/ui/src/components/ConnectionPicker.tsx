import { useState } from "react";
import { useConnectionStore } from "../state/connectionStore";
import { AddConnectionDialog } from "./AddConnectionDialog";
import { Confirm } from "./Confirm";
import { post } from "../api/client";
import type { TunnelSetPayload } from "../lib/tunnel-ui.cjs";

/**
 * 侧栏头部：连接下拉 + 新增 + 删除。
 *
 * `compact` 模式下只渲染「连接」小标题 + 一行下拉 + 两个图标按钮 ——
 * 顶栏的上下文胶囊负责「当前是谁」，这里只负责「增删连接」。
 * 新增/删除后都重新拉列表，无需刷新面板。
 */
export function ConnectionPicker({ compact = false }: { compact?: boolean }) {
  const connections = useConnectionStore((s) => s.connections);
  const currentId = useConnectionStore((s) => s.currentId);
  const connPhase = useConnectionStore((s) => s.connPhase);
  const connError = useConnectionStore((s) => s.connError);
  const selectConnection = useConnectionStore((s) => s.selectConnection);
  const addConnection = useConnectionStore((s) => s.addConnection);
  const removeConnection = useConnectionStore((s) => s.removeConnection);

  const [adding, setAdding] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const current = connections.find((c) => c.id === currentId) ?? null;

  return (
    <>
      {compact && (
        <div className="side-head">
          <span className="side-title">连接</span>
          <span className="side-btns">
            <button
              type="button"
              className="icon-btn"
              onClick={() => setAdding(true)}
              title="新增连接"
              aria-label="新增连接"
            >
              +
            </button>
            <button
              type="button"
              className="icon-btn"
              disabled={!current}
              onClick={() => setConfirmingDelete(true)}
              title="删除当前连接（会一并清除保存的密码）"
              aria-label="删除当前连接"
            >
              ×
            </button>
          </span>
        </div>
      )}
      <div className={compact ? "conn-row" : "toolbar"}>
        <select
          className="conn-select"
          value={currentId ?? ""}
          disabled={connections.length === 0}
          onChange={(e) => {
            const id = e.target.value;
            if (id) void selectConnection(id);
          }}
          title="切换连接"
        >
          {connections.length === 0 && <option value="">（还没有连接）</option>}
          {connections.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name} ({c.type})
            </option>
          ))}
        </select>
        {!compact && (
          <>
            <button type="button" onClick={() => setAdding(true)} title="新增连接">
              + 连接
            </button>
            <button
              type="button"
              disabled={!current}
              onClick={() => setConfirmingDelete(true)}
              title="删除当前连接（会一并清除保存的密码）"
            >
              删除
            </button>
          </>
        )}
      </div>

      {connError && <div className="side-error">读取连接失败：{connError}</div>}
      {connPhase === "ready" && connections.length === 0 && (
        <div className="side-empty">还没有连接。点「+」添加第一个数据库。</div>
      )}
      {actionError && <div className="side-error">{actionError}</div>}
      {notice && <div className="side-notice">{notice}</div>}

      {adding && (
        <AddConnectionDialog
          onCancel={() => setAdding(false)}
          onSubmit={(c) => addConnection(c)}
          onSetTunnel={async (payload: TunnelSetPayload) => {
            // 失败时 api/client 抛 ApiError（带后端的 error 文案）—— 交给对话框
            // 按「两步分开报错」显示；这里不吞、不改写。
            await post<{ applied: boolean }>("/api/connection-tunnel/set", payload);
          }}
          onDone={(message) => {
            setAdding(false);
            setNotice(message);
          }}
        />
      )}

      {confirmingDelete && current && (
        <Confirm
          title="删除连接"
          body={`确定删除「${current.name}」？存下的密码会一并清除，此操作不可撤销。`}
          okText="删除"
          danger
          onCancel={() => setConfirmingDelete(false)}
          onOk={async () => {
            setConfirmingDelete(false);
            setActionError(null);
            try {
              await removeConnection(current.id);
            } catch (e) {
              setActionError(`删除失败：${(e as Error).message}`);
            }
          }}
        />
      )}
    </>
  );
}
