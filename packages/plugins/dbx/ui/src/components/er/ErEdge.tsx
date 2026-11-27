import type { ErCardinality } from "../../types/er";

export interface ErEdgeGeometry {
  /** 源表（外键所在表）右侧出边点。 */
  x1: number;
  y1: number;
  /** 目标表（被引用表）左侧入边点。 */
  x2: number;
  y2: number;
  /**
   * 目标点在左、源点在右（正常情况）。用户把表拖到反方向时为 `false`，
   * 只有这时才需要画弧度让开。
   */
  forward: boolean;
}

interface Props {
  geometry: ErEdgeGeometry;
  cardinality: ErCardinality;
  name?: string;
  dimmed: boolean;
}

/** 同一条边上的多根线做一点偏移，避免粗细叠成一团时看不出有几条。 */
const EDGE_WIDTH = 1.4;

/** 用三次贝塞尔做「出边点 → 入边点」的平滑连线；水平控制点保证出入口与边框垂直。 */
export function edgePath({ x1, y1, x2, y2, forward }: ErEdgeGeometry): string {
  const dx = Math.max(40, Math.abs(x2 - x1) / 2);
  // 反向（目标在左）时把控制点往外拉，弧线从两张表外侧绕过
  const c1x = forward ? x1 + dx : x1 + dx * 0.6;
  const c2x = forward ? x2 - dx : x2 - dx * 0.6;
  const c1y = forward ? y1 : y1 + Math.max(40, Math.abs(y2 - y1) / 2 + 60);
  const c2y = forward ? y2 : y2 + Math.max(40, Math.abs(y2 - y1) / 2 + 60);
  return `M ${x1} ${y1} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${x2} ${y2}`;
}

/**
 * 一条外键（贝塞尔连线）。
 *
 * 标记：源端画一个 `<`（箭头朝目标），上面标基数 `1:1` / `N:1`。
 * 颜色统一用 `var(--accent)`，弱化时同样降透明度。
 */
export function ErEdge({ geometry, cardinality, name, dimmed }: Props) {
  const d = edgePath(geometry);
  const opacity = dimmed ? 0.15 : 0.75;
  // 基数标签放在曲线的中点附近 —— 取贝塞尔 t=0.5 的位置
  const { x1, y1, x2, y2, forward } = geometry;
  const dx = Math.max(40, Math.abs(x2 - x1) / 2);
  const c1x = forward ? x1 + dx : x1 + dx * 0.6;
  const c2x = forward ? x2 - dx : x2 - dx * 0.6;
  const c1y = forward ? y1 : y1 + Math.max(40, Math.abs(y2 - y1) / 2 + 60);
  const c2y = forward ? y2 : y2 + Math.max(40, Math.abs(y2 - y1) / 2 + 60);
  const mx = (x1 + 3 * c1x + 3 * c2x + x2) / 8;
  const my = (y1 + 3 * c1y + 3 * c2y + y2) / 8;

  return (
    <g opacity={dimmed ? 0.25 : 1}>
      {name && <title>{name}</title>}
      <path
        d={d}
        fill="none"
        stroke="var(--accent)"
        strokeWidth={EDGE_WIDTH}
        strokeOpacity={opacity}
        markerEnd="url(#er-arrow)"
      />
      <g pointerEvents="none">
        <rect
          x={mx - cardinality.length * 3 - 3}
          y={my - 8}
          width={cardinality.length * 6 + 6}
          height={14}
          rx={3}
          fill="var(--bg-root)"
          fillOpacity={0.8}
        />
        <text
          x={mx}
          y={my + 3}
          textAnchor="middle"
          fontSize={9}
          fill="var(--accent)"
          fillOpacity={opacity}
          style={{ fontFamily: "var(--font-mono)", userSelect: "none" }}
        >
          {cardinality}
        </text>
      </g>
    </g>
  );
}

/** 箭头 marker 的定义 —— 挂在画布 `<defs>` 里，所有边共用。 */
export function ErEdgeArrow() {
  return (
    <marker id="er-arrow" viewBox="0 0 10 10" refX={9} refY={5} markerWidth={7} markerHeight={7} orient="auto">
      <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--accent)" />
    </marker>
  );
}
