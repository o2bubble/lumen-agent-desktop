import type { ChartData, ChartType } from "../../types/chart";

/**
 * 系列配色。**明暗各一套** —— 之前是一套硬编码色值两种主题共用，
 * 亮色下 #e8a33d 只有 2.16:1（图形元素需 3:1）。
 * 每套都已校验：与各自卡片背景的对比度均 ≥ 3:1。
 */
const SERIES_DARK = ["#3ac1f0", "#f4be4f", "#5ad696"];
const SERIES_LIGHT = ["#0071a5", "#9d6000", "#007645"];

/** 饼图扇区配色（比系列色多，饼图最多 13 片）。同样明暗各一套。 */
const PIE_DARK = [
  "#3ac1f0", "#f4be4f", "#5ad696", "#c9a0ff", "#ff8a72", "#5fe0d0",
  "#f0b072", "#8fb3ff", "#9ee27a", "#f39ba4", "#b9a3ff", "#7fd1e8", "#9399a1",
];
const PIE_LIGHT = [
  "#0071a5", "#9d6000", "#007645", "#8b3fbf", "#b3341f", "#0f766e",
  "#b45309", "#3b5fd9", "#4d7c0f", "#be123c", "#6d28d9", "#0e7490", "#646971",
];

const seriesOf = (dark: boolean) => (dark ? SERIES_DARK : SERIES_LIGHT);
const pieOf = (dark: boolean) => (dark ? PIE_DARK : PIE_LIGHT);

const PAD = { top: 12, right: 16, bottom: 30, left: 56 };
/** X 轴最多显示几个标签（再多就挤成一团墨）。 */
const MAX_X_LABELS = 12;

function fmtNum(n: number): string {
  if (!Number.isFinite(n)) return "";
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${(n / 1e9).toFixed(1)}G`;
  if (abs >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (abs >= 1e4) return `${(n / 1e3).toFixed(1)}k`;
  if (abs >= 100) return String(Math.round(n));
  if (abs >= 1) return String(Math.round(n * 100) / 100);
  return String(Number(n.toPrecision(3)));
}

function shortLabel(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function Axis(props: { data: ChartData; width: number; height: number }) {
  const { data, width, height } = props;
  const plotW = width - PAD.left - PAD.right;
  const plotH = height - PAD.top - PAD.bottom;
  const { axis } = data;
  const span = axis.max - axis.min || 1;
  const yOf = (v: number) => PAD.top + plotH - ((v - axis.min) / span) * plotH;

  return (
    <>
      {axis.ticks.map((t, i) => (
        <g key={i}>
          <line
            x1={PAD.left}
            y1={yOf(t)}
            x2={PAD.left + plotW}
            y2={yOf(t)}
            stroke="var(--border)"
            strokeWidth={1}
            // 0 线加重：柱状图的基线就是它
            strokeOpacity={t === 0 ? 0.9 : 0.45}
          />
          <text
            x={PAD.left - 6}
            y={yOf(t) + 3}
            textAnchor="end"
            fontSize={10}
            fill="var(--fg-3)"
            style={{ fontFamily: "var(--font-mono)" }}
          >
            {fmtNum(t)}
          </text>
        </g>
      ))}
    </>
  );
}

export function ChartSvg({
  data,
  type,
  width,
  height,
  dark = true,
}: {
  data: ChartData;
  /** 图表类型 —— 数据里只有「有没有饼」这一位，柱/折线共用同一份数据，
   *  所以类型必须由外面传进来，否则柱状图会顺带画出折线和点。 */
  type: ChartType;
  width: number;
  height: number;
  /** 明暗主题 —— 决定用哪一套系列色。 */
  dark?: boolean;
}) {
  const SERIES_COLORS = seriesOf(dark);
  const PIE_COLORS = pieOf(dark);
  const plotW = width - PAD.left - PAD.right;
  const plotH = height - PAD.top - PAD.bottom;
  const { axis, categories, series } = data;
  const span = axis.max - axis.min || 1;
  const yOf = (v: number) => PAD.top + plotH - ((v - axis.min) / span) * plotH;

  if (data.pie) {
    const { pie } = data;
    // 图例占右侧固定宽度，圆画在**剩下的**区域里居中。
    // 不能让两者各自按整个宽度摆 —— 圆会盖住图例文字（实测踩到）。
    const legendW = Math.min(220, Math.max(120, plotW * 0.45));
    const pieW = Math.max(60, plotW - legendW);
    const cx = PAD.left + pieW / 2;
    const cy = PAD.top + plotH / 2;
    const r = Math.max(20, Math.min(pieW, plotH) / 2 - 16);
    let angle = -Math.PI / 2; // 从 12 点方向开始
    const arcs = pie.slices.map((s, i) => {
      const frac = s.value / pie.total;
      const sweep = frac * Math.PI * 2;
      const x1 = cx + r * Math.cos(angle);
      const y1 = cy + r * Math.sin(angle);
      angle += sweep;
      const x2 = cx + r * Math.cos(angle);
      const y2 = cy + r * Math.sin(angle);
      const large = sweep > Math.PI ? 1 : 0;
      // 单片占满 100% 时起终点重合，弧画不出来 —— 用一个整圆代替
      const full = frac >= 0.9999;
      return (
        <g key={i}>
          {full ? (
            <circle cx={cx} cy={cy} r={r} fill={PIE_COLORS[i % PIE_COLORS.length]} />
          ) : (
            <path
              d={`M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2} Z`}
              fill={PIE_COLORS[i % PIE_COLORS.length]}
              stroke="var(--surface)"
              strokeWidth={1}
            />
          )}
          <title>{`${s.label}：${fmtNum(s.value)}（${(frac * 100).toFixed(1)}%）`}</title>
        </g>
      );
    });

    // 图例竖排在圆右侧，整体垂直居中；行数超过可用高度时按比例压缩行距
    const lineH = 16;
    const maxRows = Math.max(1, Math.floor(plotH / lineH));
    const rows = pie.slices.slice(0, maxRows);
    const hidden = pie.slices.length - rows.length;
    const legendX = PAD.left + pieW + 10;
    const legendY = cy - (rows.length * lineH) / 2;

    return (
      <svg width={width} height={height} role="img" aria-label="饼图">
        <g>{arcs}</g>
        <g>
          {rows.map((s, i) => (
            <g key={i} transform={`translate(${legendX}, ${legendY + i * lineH})`}>
              <rect width={8} height={8} y={-6} rx={2} fill={PIE_COLORS[i % PIE_COLORS.length]} />
              <text x={12} y={1} fontSize={10} fill="var(--fg-2)">
                {shortLabel(s.label, 14)}
              </text>
              <text
                x={legendW - 24}
                y={1}
                fontSize={10}
                fill="var(--fg-3)"
                textAnchor="end"
                style={{ fontFamily: "var(--font-mono)" }}
              >
                {((s.value / pie.total) * 100).toFixed(1)}%
              </text>
            </g>
          ))}
          {hidden > 0 && (
            <text x={legendX} y={legendY + rows.length * lineH} fontSize={10} fill="var(--fg-3)">
              另有 {hidden} 项未显示
            </text>
          )}
        </g>
      </svg>
    );
  }

  const n = Math.max(1, categories.length);
  const band = plotW / n;
  const labelStep = Math.max(1, Math.ceil(n / MAX_X_LABELS));

  return (
    <svg width={width} height={height} role="img" aria-label="结果图表">
      <Axis data={data} width={width} height={height} />

      {/* X 轴标签 */}
      {categories.map((c, i) =>
        i % labelStep === 0 ? (
          <text
            key={i}
            x={PAD.left + band * i + band / 2}
            y={height - PAD.bottom + 14}
            textAnchor="middle"
            fontSize={10}
            fill="var(--fg-3)"
          >
            {shortLabel(c, 12)}
          </text>
        ) : null,
      )}

      {/* 柱状图：每个 X 位置一组，组内按系列并排 */}
      {type === "bar" &&
        series.map((s, si) => {
          const inner = Math.min(band * 0.8, 40);
          const bw = Math.max(1, inner / series.length);
          return (
            <g key={s.name}>
              {s.values.map((v, i) => {
                if (v === null) return null;
                const y0 = yOf(0);
                const y1 = yOf(v);
                const x = PAD.left + band * i + band / 2 - inner / 2 + bw * si;
                return (
                  <rect
                    key={i}
                    x={x}
                    y={Math.min(y0, y1)}
                    width={Math.max(1, bw - 1)}
                    height={Math.max(1, Math.abs(y1 - y0))}
                    fill={SERIES_COLORS[si % SERIES_COLORS.length]}
                    rx={1}
                  >
                    <title>{`${categories[i]} · ${s.name}：${fmtNum(v)}`}</title>
                  </rect>
                );
              })}
            </g>
          );
        })}

      {/* 折线图：null 处断开成多段 */}
      {type === "line" && series.map((s, si) => {
        const segments: string[] = [];
        let cur: string[] = [];
        s.values.forEach((v, i) => {
          if (v === null) {
            if (cur.length > 1) segments.push(cur.join(" "));
            cur = [];
            return;
          }
          cur.push(`${PAD.left + band * i + band / 2},${yOf(v)}`);
        });
        if (cur.length > 1) segments.push(cur.join(" "));
        const color = SERIES_COLORS[si % SERIES_COLORS.length];
        return (
          <g key={s.name}>
            {segments.map((pts, i) => (
              <polyline key={i} points={pts} fill="none" stroke={color} strokeWidth={1.6} />
            ))}
            {s.values.map((v, i) =>
              v === null ? null : (
                <circle
                  key={i}
                  cx={PAD.left + band * i + band / 2}
                  cy={yOf(v)}
                  r={Math.min(2.5, band / 6)}
                  fill={color}
                >
                  <title>{`${categories[i]} · ${s.name}：${fmtNum(v)}`}</title>
                </circle>
              ),
            )}
          </g>
        );
      })}

      {/* 系列图例（多系列时） */}
      {series.length > 1 && (
        <g transform={`translate(${PAD.left}, ${PAD.top - 2})`}>
          {series.map((s, i) => (
            <g key={s.name} transform={`translate(${i * 110}, 0)`}>
              <rect width={8} height={8} y={-6} rx={2} fill={SERIES_COLORS[i % SERIES_COLORS.length]} />
              <text x={12} y={1} fontSize={10} fill="var(--fg-2)">
                {shortLabel(s.name, 12)}
              </text>
            </g>
          ))}
        </g>
      )}
    </svg>
  );
}
