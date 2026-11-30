import { useEffect, useMemo, useRef, useState } from "react";
import { useConnectionStore } from "../state/connectionStore";
import { useDiffStore } from "../state/diffStore";
import { useDatabases } from "../lib/use-databases";
import { pickDatabase } from "../lib/connection-tree.cjs";
import { requiresDatabase } from "../lib/dialect";
import { SidePicker } from "./diff/SidePicker";
import { DiffTableList } from "./diff/DiffTableList";
import { DiffTableDetail } from "./diff/DiffTableDetail";
import { SyncDialog } from "./diff/SyncDialog";
import { useSyncStore, type SyncParamsInput } from "../state/syncStore";
import type { SyncDirection } from "../types/sync";
import type { DiffCounts } from "../types/diff";

function countsText(label: string, c: DiffCounts | null): string {
  if (!c) return `${label} —`;
  return `${label} +${c.onlyRight} -${c.onlyLeft} ~${c.changed}`;
}

/**
 * 结构对比标签页。
 *
 * 左右两侧的选择是**标签自己的**（由 App 从 EditorTab 传入、回写），
 * 与 SQL/ER 标签「一个标签绑一个库」一致：开两个对比标签可以各看一对库。
 *
 * 自动对比的时机：两侧都够完整时自动跑一次（切标签回来不重拉，store 里按参数
 * 短路）；改参数会重新跑。「对比」按钮 = 强制刷新。
 */
export function DiffPane(props: {
  leftConnectionId: string | null;
  leftDatabase: string | null;
  rightConnectionId: string | null;
  rightDatabase: string | null;
  onLeft(connectionId: string | null, database: string | null): void;
  onRight(connectionId: string | null, database: string | null): void;
}) {
  const { leftConnectionId, leftDatabase, rightConnectionId, rightDatabase } = props;
  const connections = useConnectionStore((s) => s.connections);
  const status = useDiffStore((s) => s.status);
  const error = useDiffStore((s) => s.error);
  const result = useDiffStore((s) => s.result);
  const load = useDiffStore((s) => s.load);

  const leftDbs = useDatabases(leftConnectionId);
  const rightDbs = useDatabases(rightConnectionId);

  const [onlyDiff, setOnlyDiff] = useState(true);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<string | null>(null);

  // 结构同步（spec P0 / D1）。方向**默认不选**，用户显式点了才进对话框。
  const resetSync = useSyncStore((s) => s.reset);
  const [syncParams, setSyncParams] = useState<SyncParamsInput | null>(null);

  // 是否有任何「只在一侧」的差异 —— 决定同步入口是否可点（否则没什么可补的）
  const syncableCount = result
    ? result.summary.tables.onlyLeft +
      result.summary.tables.onlyRight +
      (result.summary.columns?.onlyLeft ?? 0) +
      (result.summary.columns?.onlyRight ?? 0) +
      (result.summary.indexes?.onlyLeft ?? 0) +
      (result.summary.indexes?.onlyRight ?? 0) +
      (result.summary.foreignKeys?.onlyLeft ?? 0) +
      (result.summary.foreignKeys?.onlyRight ?? 0)
    : 0;

  function startSync(direction: SyncDirection) {
    setSyncParams({
      direction,
      left: { connectionId: leftConnectionId, database: leftDatabase },
      right: { connectionId: rightConnectionId, database: rightDatabase },
    });
  }
  function closeSync() {
    setSyncParams(null);
    resetSync();
  }
  function afterExecute() {
    // 执行完（无论成败）自动重跑对比，让用户看到差异消失 / 部分补上
    void load(
      {
        left: { connectionId: leftConnectionId, database: leftDatabase },
        right: { connectionId: rightConnectionId, database: rightDatabase },
      },
      { force: true },
    );
  }

  const connOf = (id: string | null) => connections.find((c) => c.id === id) ?? null;
  const leftConn = connOf(leftConnectionId);
  const rightConn = connOf(rightConnectionId);

  // 连接**真的换了**才把库清空（首挂载不清：标签自带的库要留着）。
  // 库列表回来后：连接自带默认库优先，其次「只有一个库」自动选；
  // 多库且没有默认库时**不猜**（可预测性优先，交给用户选）。
  const prevLeftConn = useRef<string | null>(leftConnectionId);
  const prevRightConn = useRef<string | null>(rightConnectionId);
  useEffect(() => {
    if (prevLeftConn.current === leftConnectionId) return;
    prevLeftConn.current = leftConnectionId;
    props.onLeft(leftConnectionId, null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leftConnectionId]);
  useEffect(() => {
    if (prevRightConn.current === rightConnectionId) return;
    prevRightConn.current = rightConnectionId;
    props.onRight(rightConnectionId, null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rightConnectionId]);

  useEffect(() => {
    if (!leftConnectionId || leftDatabase !== null || leftDbs.phase !== "ready") return;
    const auto = pickDatabase(leftDbs.databases, leftConn?.database ?? null);
    if (auto) props.onLeft(leftConnectionId, auto);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leftConnectionId, leftDatabase, leftDbs.phase, leftDbs.databases]);
  useEffect(() => {
    if (!rightConnectionId || rightDatabase !== null || rightDbs.phase !== "ready") return;
    const auto = pickDatabase(rightDbs.databases, rightConn?.database ?? null);
    if (auto) props.onRight(rightConnectionId, auto);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rightConnectionId, rightDatabase, rightDbs.phase, rightDbs.databases]);

  const ready =
    !!leftConnectionId &&
    !!rightConnectionId &&
    // 连接列表还没到 → 不知道方言，先别自动比（否则会拿着空库名发一次必然失败的请求）
    !!leftConn &&
    !!rightConn &&
    (!requiresDatabase(leftConn.type) || !!leftDatabase) &&
    (!requiresDatabase(rightConn.type) || !!rightDatabase);

  // 参数齐了就自动比一次。store 里按参数短路，切标签回来不会重复请求。
  useEffect(() => {
    if (!ready) return;
    void load({
      left: { connectionId: leftConnectionId, database: leftDatabase },
      right: { connectionId: rightConnectionId, database: rightDatabase },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, leftConnectionId, leftDatabase, rightConnectionId, rightDatabase]);

  // 结果换了（或首次出结果）→ 默认选中第一张「有差异」的表
  useEffect(() => {
    if (!result) {
      setSelected(null);
      return;
    }
    setSelected((prev) => {
      if (prev && result.tables.some((t) => t.name === prev)) return prev;
      const firstChanged = result.tables.find((t) => t.status === "changed");
      return (firstChanged ?? result.tables[0])?.name ?? null;
    });
  }, [result]);

  // 「仅显示差异」打开时，选中的表被过滤掉了 → 自动挪到第一张可见的差异表
  useEffect(() => {
    if (!onlyDiff || !result) return;
    const cur = result.tables.find((t) => t.name === selected);
    if (!cur || cur.status !== "same") return;
    const next = result.tables.find((t) => t.status !== "same");
    setSelected(next?.name ?? null);
  }, [onlyDiff, result, selected]);

  const selectedTable = useMemo(
    () => result?.tables.find((t) => t.name === selected) ?? null,
    [result, selected],
  );

  return (
    <div className="diff-pane">
      <div className="diff-toolbar">
        <SidePicker
          label="左"
          connections={connections}
          connectionId={leftConnectionId}
          database={leftDatabase}
          databases={leftDbs.databases}
          dbPhase={leftDbs.phase}
          dbError={leftDbs.error}
          onConnection={(id) => props.onLeft(id, null)}
          onDatabase={(db) => props.onLeft(leftConnectionId, db)}
        />
        <span className="diff-arrow">↔</span>
        <SidePicker
          label="右"
          connections={connections}
          connectionId={rightConnectionId}
          database={rightDatabase}
          databases={rightDbs.databases}
          dbPhase={rightDbs.phase}
          dbError={rightDbs.error}
          onConnection={(id) => props.onRight(id, null)}
          onDatabase={(db) => props.onRight(rightConnectionId, db)}
        />
        <button
          onClick={() =>
            void load(
              {
                left: { connectionId: leftConnectionId, database: leftDatabase },
                right: { connectionId: rightConnectionId, database: rightDatabase },
              },
              { force: true },
            )
          }
          disabled={!ready || status === "loading"}
          title={ready ? "重新对比" : "左右各选好连接（MySQL/PG 还要选库）"}
        >
          对比
        </button>
        <label className="diff-check">
          <input type="checkbox" checked={onlyDiff} onChange={(e) => setOnlyDiff(e.target.checked)} />
          仅显示差异
        </label>
        <input
          className="diff-search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={result ? `搜索表名（共 ${result.tables.length} 张）` : "搜索表名"}
        />
      </div>

      {result && (
        <div className="diff-summary">
          <span>
            表 +{result.summary.tables.onlyRight} -{result.summary.tables.onlyLeft} ~
            {result.summary.tables.changed} 同 {result.summary.tables.same}
          </span>
          <span>{countsText("列", result.summary.columns)}</span>
          <span>{countsText("索引", result.summary.indexes)}</span>
          <span>{countsText("外键", result.summary.foreignKeys)}</span>
          <span className="dim">
            {result.left.database ?? "默认库"} ↔ {result.right.database ?? "默认库"}
          </span>
          {/* 结构同步入口（D1：方向由用户显式选，默认都不选中）。
              只对 MySQL 两侧可用；没有「只在一侧」的差异时禁用。 */}
          <span className="diff-sync-actions">
            <button
              type="button"
              disabled={!ready || syncableCount === 0}
              title={
                syncableCount === 0
                  ? "两侧没有「只在一侧」的差异，无需同步"
                  : "把右侧独有的表/列/索引/外键补到左侧"
              }
              onClick={() => startSync("rightToLeft")}
            >
              把右侧的补到左侧
            </button>
            <button
              type="button"
              disabled={!ready || syncableCount === 0}
              title={
                syncableCount === 0
                  ? "两侧没有「只在一侧」的差异，无需同步"
                  : "把左侧独有的表/列/索引/外键补到右侧"
              }
              onClick={() => startSync("leftToRight")}
            >
              把左侧的补到右侧
            </button>
          </span>
        </div>
      )}

      {result && (result.truncated || result.notes.length > 0) ? (
        <div
          className="app-banner"
          style={{
            color: "var(--semantic-warning)",
            background: "color-mix(in srgb, var(--semantic-warning) 12%, transparent)",
            borderBottom: "1px solid var(--border-light)",
          }}
        >
          {result.truncated && <div>列信息被截断（超过单次查询上限），差异可能不完整。</div>}
          {result.notes.map((n, i) => (
            <div key={i}>{n}</div>
          ))}
        </div>
      ) : null}

      {status === "error" && <div className="app-banner error">结构对比失败：{error}</div>}

      <div className="diff-body">
        {!ready ? (
          <div className="side-empty" style={{ padding: 24 }}>
            左右各选一个连接（MySQL / PG 还要选库），然后会自动对比。
          </div>
        ) : status === "loading" && !result ? (
          <div className="side-empty" style={{ padding: 24 }}>
            正在读取两侧表结构…
          </div>
        ) : result && result.tables.length === 0 ? (
          <div className="side-empty" style={{ padding: 24 }}>
            两个库都没有表。
          </div>
        ) : result ? (
          <>
            <DiffTableList
              tables={result.tables}
              selected={selected}
              onlyDiff={onlyDiff}
              search={search}
              onSelect={setSelected}
            />
            {selectedTable ? (
              <DiffTableDetail table={selectedTable} coverage={result.coverage} />
            ) : (
              <div className="side-empty" style={{ padding: 24 }}>
                左侧选一张表查看明细。
              </div>
            )}
          </>
        ) : (
          <div className="side-empty" style={{ padding: 24 }}>
            {status === "loading" ? "正在读取两侧表结构…" : "还没有对比结果。"}
          </div>
        )}
      </div>

      {syncParams && (
        <SyncDialog params={syncParams} onClose={closeSync} onExecuted={afterExecute} />
      )}
    </div>
  );
}
