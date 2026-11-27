import type React from "react";
import type { ErTable as ErTableModel } from "../../types/er";
import { DEFAULT_LAYOUT } from "../../lib/er-layout.cjs";

export const TABLE_WIDTH = DEFAULT_LAYOUT.tableWidth;
export const HEADER_HEIGHT = DEFAULT_LAYOUT.headerHeight;
export const ROW_HEIGHT = DEFAULT_LAYOUT.rowHeight;

/** 字段行之间的分隔线：标题栏之下，每行一条（最后一行不画，边框已封口）。 */
function tableHeight(columns: number): number {
  return HEADER_HEIGHT + columns * ROW_HEIGHT;
}

export interface ErTableMark {
  /** 这条边落在本表的哪个字段上（`from` 端 —— 外键所在列）。 */
  column: string;
  cardinality: "1:1" | "N:1";
}

interface Props {
  table: ErTableModel;
  /** 方框左上角（世界坐标）。 */
  x: number;
  y: number;
  /** 搜索命中判定（false → 整体变淡）。 */
  dimmed: boolean;
  /** 本表作为外键源端的字段 → 引出几条边。 */
  fkMarks: Record<string, ErTableMark[]>;
  /** 本表字段被其它外键指向的次数。 */
  referencedColumns: Set<string>;
  onOpen(): void;
  onDragStart(e: React.MouseEvent): void;
}

/**
 * 一张表的方框。**纯展示**：位置、拖动、打开都由画布决定，
 * 这里只负责把表名与字段画对（PK / FK / 被引用三种标记）。
 */
export function ErTable({ table, x, y, dimmed, fkMarks, referencedColumns, onOpen, onDragStart }: Props) {
  const h = tableHeight(table.columns.length);
  return (
    <g
      transform={`translate(${x},${y})`}
      opacity={dimmed ? 0.25 : 1}
      onMouseDown={onDragStart}
      style={{ cursor: "grab" }}
      data-er-table={table.name}
    >
      <rect
        width={TABLE_WIDTH}
        height={h}
        rx={6}
        fill="var(--bg-surface)"
        stroke="var(--border-medium)"
        strokeWidth={1}
      />
      {/* 表名：点击跳回数据。stopPropagation 防止同时触发拖动 */}
      <g
        onClick={(e) => {
          e.stopPropagation();
          onOpen();
        }}
        style={{ cursor: "pointer" }}
      >
        <title>{`打开 ${table.name}`}</title>
        <rect width={TABLE_WIDTH} height={HEADER_HEIGHT} rx={6} fill="var(--bg-hover)" />
        <rect y={HEADER_HEIGHT - 6} width={TABLE_WIDTH} height={6} fill="var(--bg-hover)" />
        <text
          x={10}
          y={HEADER_HEIGHT / 2 + 4}
          fill="var(--fg-primary)"
          fontSize={13}
          fontWeight={600}
          style={{ fontFamily: "var(--font-sans)", userSelect: "none" }}
        >
          {/* 表名可能很长：截断到方框内 */}
          {table.name.length > 26 ? `${table.name.slice(0, 25)}…` : table.name}
        </text>
      </g>
      <line
        x1={0}
        y1={HEADER_HEIGHT}
        x2={TABLE_WIDTH}
        y2={HEADER_HEIGHT}
        stroke="var(--border-medium)"
        strokeWidth={1}
      />

      {table.columns.map((c, i) => {
        const rowY = HEADER_HEIGHT + i * ROW_HEIGHT;
        const marks = fkMarks[c.name] ?? [];
        const referenced = referencedColumns.has(c.name);
        return (
          <g key={c.name}>
            {i > 0 && (
              <line
                x1={1}
                y1={rowY}
                x2={TABLE_WIDTH - 1}
                y2={rowY}
                stroke="var(--border-light)"
                strokeWidth={1}
              />
            )}
            {/* 主键：左侧金色小圆点；外键：左侧强调色竖条 */}
            {c.pk && <circle cx={9} cy={rowY + ROW_HEIGHT / 2} r={3} fill="var(--semantic-warning)" />}
            {!c.pk && marks.length > 0 && (
              <rect x={6} y={rowY + 4} width={3} height={ROW_HEIGHT - 8} rx={1.5} fill="var(--accent)" />
            )}
            <text
              x={16}
              y={rowY + ROW_HEIGHT / 2 + 4}
              fill="var(--fg-primary)"
              fontSize={11}
              style={{ fontFamily: "var(--font-mono)", userSelect: "none" }}
            >
              {c.name.length > 18 ? `${c.name.slice(0, 17)}…` : c.name}
            </text>
            <text
              x={TABLE_WIDTH - 10}
              y={rowY + ROW_HEIGHT / 2 + 4}
              fill="var(--fg-muted)"
              fontSize={10}
              textAnchor="end"
              style={{ fontFamily: "var(--font-mono)", userSelect: "none" }}
            >
              {/* 类型在右侧，截断到大约一半宽度 */}
              {c.type.length > 16 ? `${c.type.slice(0, 15)}…` : c.type}
            </text>
            <title>
              {`${c.name} ${c.type}${c.nullable ? "" : " NOT NULL"}` +
                (c.pk ? "  PK" : "") +
                (marks.length > 0
                  ? `  FK(${marks.map((m) => `${m.column} ${m.cardinality}`).join(", ")})`
                  : "") +
                (referenced ? "  被引用" : "")}
            </title>
          </g>
        );
      })}
    </g>
  );
}

/** 字段行中心的相对坐标（连线端点用）。 */
export function rowCenter(columnIndex: number): number {
  return HEADER_HEIGHT + columnIndex * ROW_HEIGHT + ROW_HEIGHT / 2;
}
