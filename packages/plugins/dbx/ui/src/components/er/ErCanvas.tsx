import { useCallback, useMemo, useRef, useState } from "react";
import type React from "react";
import { useErStore } from "../../state/erStore";
import { layoutLayers } from "../../lib/er-layout.cjs";
import type { ErEdge as ErEdgeModel, ErFilter, ErGraph } from "../../types/er";
import { ErTable, TABLE_WIDTH, rowCenter, type ErTableMark } from "./ErTable";
import { ErEdge, ErEdgeArrow, type ErEdgeGeometry } from "./ErEdge";

const MIN_ZOOM = 0.2;
const MAX_ZOOM = 3;
const ZOOM_STEP = 1.15;

/** 光标锚定缩放：保持光标下的世界坐标点不动（原点 `0 0`，见规格 D4 备注）。 */
export function anchorPan(
  pan: { x: number; y: number },
  cursor: { x: number; y: number },
  ratio: number,
): { x: number; y: number } {
  return { x: cursor.x - (cursor.x - pan.x) * ratio, y: cursor.y - (cursor.y - pan.y) * ratio };
}

type Drag =
  | { kind: "table"; table: string; ox: number; oy: number; moved: boolean }
  | { kind: "pan"; sx: number; sy: number; px: number; py: number; moved: boolean };

interface Props {
  /** 点表名 → 打开这张表（07 接到现有「点表名打开」路径）。 */
  onOpenTable(table: string): void;
  /** 刷新按钮 → 重新拉元数据。 */
  onRefresh(): void;
}

/**
 * ER 图 SVG 画布。
 *
 * 数据全部来自 `erStore`（组件不直接 fetch）；这里只负责：
 *   工具栏（搜索 / related·all / 刷新）+ 视口（平移、缩放、拖表）。
 *
 * 坐标：`positions[table] ?? layoutLayers(graph)[table]` —— 用户拖过的优先。
 *
 * 事件用**原生监听**而非 React `onWheel`：React 把 wheel 挂在 root 上做被动
 * 监听，`preventDefault` 无效，拦不住 webview 的 Ctrl+滚轮页面缩放。
 */
export function ErCanvas({ onOpenTable, onRefresh }: Props) {
  const graph = useErStore((s) => s.graph);
  const status = useErStore((s) => s.status);
  const error = useErStore((s) => s.error);
  const positions = useErStore((s) => s.positions);
  const viewport = useErStore((s) => s.viewport);
  const filter = useErStore((s) => s.filter);
  const search = useErStore((s) => s.search);
  const setPosition = useErStore((s) => s.setPosition);
  const setViewport = useErStore((s) => s.setViewport);
  const setFilter = useErStore((s) => s.setFilter);
  const setSearch = useErStore((s) => s.setSearch);

  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragRef = useRef<Drag | null>(null);
  // 指针按下后没怎么动 = 点击，不算拖动（避免「点一下表名」把表挪歪）
  const [grabbing, setGrabbing] = useState(false);

  // ── 坐标 ────────────────────────────────────────────────
  const layout = useMemo(() => layoutLayers(graph ?? undefined), [graph]);
  const posOf = useCallback(
    (table: string) => positions[table] ?? layout[table] ?? { x: 0, y: 0 },
    [positions, layout],
  );

  // ── 过滤：related 只留至少有边的表 ────────────────────────
  const { shownTables, shownEdges } = useMemo(() => {
    if (!graph) return { shownTables: [], shownEdges: [] as ErEdgeModel[] };
    const edgeTables = new Set<string>();
    for (const e of graph.edges) {
      edgeTables.add(e.from.table);
      edgeTables.add(e.to.table);
    }
    const keep = (name: string) => filter === "all" || edgeTables.has(name);
    const tables = graph.tables.filter((t) => keep(t.name));
    const names = new Set(tables.map((t) => t.name));
    const edges = graph.edges.filter((e) => names.has(e.from.table) && names.has(e.to.table));
    return { shownTables: tables, shownEdges: edges };
  }, [graph, filter]);

  // ── 搜索：命中判定（大小写不敏感；中文原样匹配，不做归一）──────
  const query = search.trim().toLowerCase();
  const isHit = useCallback(
    (name: string) => query === "" || name.toLowerCase().includes(query),
    [query],
  );
  const hasHit = useMemo(
    () => query === "" || shownTables.some((t) => t.name.toLowerCase().includes(query)),
    [query, shownTables],
  );

  // ── 字段标记：外键源列 / 被引用列 ─────────────────────────
  const { fkMarks, referenced } = useMemo(() => {
    const fk: Record<string, Record<string, ErTableMark[]>> = {};
    const ref: Record<string, Set<string>> = {};
    for (const e of shownEdges) {
      const marks = (fk[e.from.table] ??= {});
      (marks[e.from.column] ??= []).push({ column: e.to.column, cardinality: e.cardinality });
      (ref[e.to.table] ??= new Set()).add(e.to.column);
    }
    return { fkMarks: fk, referenced: ref };
  }, [shownEdges]);

  // ── 连线几何 ─────────────────────────────────────────────
  const edgeGeoms = useMemo(() => {
    const tableOf = new Map(shownTables.map((t) => [t.name, t]));
    const out: Array<{ edge: ErEdgeModel; geom: ErEdgeGeometry }> = [];
    for (const e of shownEdges) {
      const from = tableOf.get(e.from.table);
      const to = tableOf.get(e.to.table);
      if (!from || !to) continue; // 悬空边丢弃（自引用也让服务端不生成，这里兜底）
      const fp = posOf(from.name);
      const tp = posOf(to.name);
      const fi = from.columns.findIndex((c) => c.name === e.from.column);
      const ti = to.columns.findIndex((c) => c.name === e.to.column);
      const y1 = fp.y + (fi >= 0 ? rowCenter(fi) : 16);
      const y2 = tp.y + (ti >= 0 ? rowCenter(ti) : 16);
      const forward = tp.x + TABLE_WIDTH <= fp.x;
      out.push({
        edge: e,
        geom: forward
          ? { x1: fp.x, y1, x2: tp.x + TABLE_WIDTH, y2, forward }
          : // 反向：仍从源表左/右侧出，交给 edgePath 绕弧
            { x1: fp.x + TABLE_WIDTH, y1, x2: tp.x, y2, forward },
      });
    }
    return out;
  }, [shownEdges, shownTables, posOf]);

  // ── 视口：Ctrl/Cmd + wheel 缩放（原生监听）──────────────────
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  const setViewportRef = useRef(setViewport);
  setViewportRef.current = setViewport;

  const onWheel = useCallback((e: WheelEvent) => {
    if (!(e.ctrlKey || e.metaKey)) return; // 裸滚轮留给页面
    e.preventDefault();
    const el = svgRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const cursor = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    const v = viewportRef.current;
    const factor = e.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP;
    const nz = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, v.zoom * factor));
    if (nz === v.zoom) return;
    const pan = anchorPan(v, cursor, nz / v.zoom);
    setViewportRef.current({ zoom: nz, x: pan.x, y: pan.y });
  }, []);

  const attachSvg = useCallback(
    (el: SVGSVGElement | null) => {
      const prev = svgRef.current;
      if (prev) prev.removeEventListener("wheel", onWheel as EventListener);
      svgRef.current = el;
      if (el) el.addEventListener("wheel", onWheel as EventListener, { passive: false });
    },
    [onWheel],
  );

  // ── 鼠标：拖表 / 平移 ─────────────────────────────────────
  const onMouseDown = useCallback(
    (e: React.MouseEvent) => {
      if (e.button !== 0) return;
      const target = e.target as Element | null;
      const tableEl = target?.closest?.("[data-er-table]") as Element | null;
      if (tableEl) {
        const name = tableEl.getAttribute("data-er-table");
        if (!name) return;
        e.preventDefault();
        const p = posOf(name);
        dragRef.current = {
          kind: "table",
          table: name,
          ox: e.clientX - p.x,
          oy: e.clientY - p.y,
          moved: false,
        };
      } else {
        e.preventDefault();
        const v = viewportRef.current;
        dragRef.current = { kind: "pan", sx: e.clientX, sy: e.clientY, px: v.x, py: v.y, moved: false };
      }
      setGrabbing(true);
    },
    [posOf],
  );

  const onMouseMove = useCallback(
    (e: React.MouseEvent) => {
      const d = dragRef.current;
      if (!d) return;
      if (d.kind === "table") {
        const x = e.clientX - d.ox;
        const y = e.clientY - d.oy;
        d.moved = true;
        // setPosition 内部会落盘 —— 拖动过程中频繁写 localStorage 很贵，
        // 所以只在「真的动了」时写，且同值不重复写（zustand 合并相同对象会触发渲染，
        // 落盘由 erStore 自己做去抖之外的简单持久化；这里限制为移动超过 1px 才写）
        if (Math.abs(x - posOf(d.table).x) >= 1 || Math.abs(y - posOf(d.table).y) >= 1) {
          setPosition(d.table, { x, y });
        }
      } else {
        if (Math.abs(e.clientX - d.sx) + Math.abs(e.clientY - d.sy) > 2) d.moved = true;
        setViewport({ zoom: viewportRef.current.zoom, x: d.px + (e.clientX - d.sx), y: d.py + (e.clientY - d.sy) });
      }
    },
    [posOf, setPosition, setViewport],
  );

  const endDrag = useCallback(() => {
    dragRef.current = null;
    setGrabbing(false);
  }, []);

  // ── 空态 ─────────────────────────────────────────────────
  if (status === "loading" || status === "idle") {
    return (
      <div className="er-canvas" style={rootStyle}>
        <div className="side-empty" style={{ padding: 24 }}>
          {status === "idle" ? "选择库后生成 ER 图。" : "正在读取表结构…"}
        </div>
      </div>
    );
  }
  if (status === "error") {
    return (
      <div className="er-canvas" style={rootStyle}>
        <div className="app-banner error">生成 ER 图失败：{error}</div>
      </div>
    );
  }
  if (!graph || graph.tables.length === 0) {
    return (
      <div className="er-canvas" style={rootStyle}>
        <div className="side-empty" style={{ padding: 24 }}>这个库没有表。</div>
      </div>
    );
  }

  return (
    <div className="er-canvas" style={rootStyle} onMouseMove={onMouseMove} onMouseUp={endDrag} onMouseLeave={endDrag}>
      <div className="er-toolbar" style={toolbarStyle}>
        <input
          className="er-search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={`搜索表名（共 ${graph.tables.length} 张）`}
          style={{ width: 200 }}
        />
        {query !== "" && !hasHit && (
          <span style={{ fontSize: 12, color: "var(--fg-muted)" }}>没有匹配「{search.trim()}」的表</span>
        )}
        <span style={{ flex: 1 }} />
        <FilterButton active={filter === "related"} onClick={() => setFilter("related")} title="只显示至少有一条外键关系的表">
          仅有关联
        </FilterButton>
        <FilterButton active={filter === "all"} onClick={() => setFilter("all")} title="显示全部表（孤立表排在最后）">
          全部表
        </FilterButton>
        <button onClick={onRefresh} title="重新读取表结构">
          刷新
        </button>
      </div>

      {graph.partial && (
        <div className="app-banner" style={{ color: "var(--semantic-warning)", background: "color-mix(in srgb, var(--semantic-warning) 12%, transparent)", borderBottom: "1px solid var(--border-light)" }}>
          暂不支持关系提取，仅显示表与列
        </div>
      )}
      {graph.truncated && (
        <div className="app-banner" style={{ color: "var(--semantic-warning)", background: "color-mix(in srgb, var(--semantic-warning) 12%, transparent)", borderBottom: "1px solid var(--border-light)" }}>
          列信息被截断，图不完整
        </div>
      )}
      {graph.skippedTables > 0 && (
        <div className="app-banner" style={{ color: "var(--semantic-warning)", background: "color-mix(in srgb, var(--semantic-warning) 12%, transparent)", borderBottom: "1px solid var(--border-light)" }}>
          {graph.skippedTables} 张表的关系目标缺失，已跳过
        </div>
      )}

      <svg
        ref={attachSvg}
        style={{
          flex: 1,
          minHeight: 0,
          display: "block",
          background: "var(--bg-root)",
          cursor: grabbing ? "grabbing" : "grab",
          userSelect: "none",
        }}
        onMouseDown={onMouseDown}
      >
        <defs>
          <ErEdgeArrow />
        </defs>
        <rect
          width="100%"
          height="100%"
          fill="var(--bg-root)"
          // 空白处按下即开始平移；这个 rect 也是「点在空白上」的判定目标
          data-er-background=""
        />
        <g transform={`translate(${viewport.x},${viewport.y}) scale(${viewport.zoom})`}>
          {edgeGeoms.map(({ edge, geom }, i) => (
            <ErEdge
              key={`${edge.from.table}.${edge.from.column}->${edge.to.table}.${edge.to.column}#${i}`}
              geometry={geom}
              cardinality={edge.cardinality}
              name={edge.name}
              dimmed={query !== "" && !isHit(edge.from.table) && !isHit(edge.to.table)}
            />
          ))}
          {shownTables.map((t) => (
            <ErTable
              key={t.name}
              table={t}
              x={posOf(t.name).x}
              y={posOf(t.name).y}
              dimmed={!isHit(t.name)}
              fkMarks={fkMarks[t.name] ?? {}}
              referencedColumns={referenced[t.name] ?? EMPTY_SET}
              onOpen={() => onOpenTable(t.name)}
              onDragStart={() => {}}
            />
          ))}
        </g>
      </svg>

      {shownTables.length === 0 && (
        <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--fg-muted)", fontSize: 12, pointerEvents: "none" }}>
          这个库里的表之间没有外键关系 —— 切换到「全部表」查看孤立表
        </div>
      )}

      <div className="er-zoom-hint" style={{ position: "absolute", right: 10, bottom: 8, fontSize: 11, color: "var(--fg-muted)", pointerEvents: "none" }}>
        {Math.round(viewport.zoom * 100)}% · Ctrl/Cmd + 滚轮缩放
      </div>
    </div>
  );
}

const EMPTY_SET: Set<string> = new Set();

const rootStyle: React.CSSProperties = {
  position: "relative",
  display: "flex",
  flexDirection: "column",
  flex: 1,
  minHeight: 0,
  minWidth: 0,
  background: "var(--bg-root)",
};

const toolbarStyle: React.CSSProperties = {
  display: "flex",
  gap: 6,
  padding: 8,
  alignItems: "center",
  borderBottom: "1px solid var(--border-light)",
  flexShrink: 0,
};

function FilterButton(props: { active: boolean; onClick(): void; title: string; children: React.ReactNode }) {
  return (
    <button
      onClick={props.onClick}
      title={props.title}
      style={{
        background: props.active ? "var(--accent)" : undefined,
        color: props.active ? "#fff" : undefined,
        borderColor: props.active ? "var(--accent)" : undefined,
      }}
    >
      {props.children}
    </button>
  );
}

export type { ErFilter, ErGraph };
