import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useResultStore } from "../../state/resultStore";
import { useChartStore } from "../../state/chartStore";
import { buildChartData, MAX_SERIES, numericColumns, type ChartType } from "../../lib/chart-data.cjs";
import type { ChartData } from "../../types/chart";
import { chartBlockedReason } from "../../lib/page-mode.cjs";
import { ChartSvg } from "./ChartSvg";
import { useHostTheme } from "../../theme";

const TYPES: { type: ChartType; label: string }[] = [
  { type: "bar", label: "柱状图" },
  { type: "line", label: "折线图" },
  { type: "pie", label: "饼图" },
];

/**
 * 容器尺寸（SVG 按像素绘制，必须先知道宽高）。
 *
 * 必须用**回调 ref**：加载中这个容器是早退分支之外的，但一旦 `!data` 早退，
 * 容器就根本没挂载过 —— 用 `useRef + useEffect([])` 时 effect 只跑一次、
 * 拿到 null 就再也不观察，等数据到了 div 才出现，size 永远是 0，图渲染成空白。
 * 回调 ref 在元素挂上/摘下的那一刻执行，不存在这个时序问题。
 */
function useSize<T extends HTMLElement>() {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const observerRef = useRef<ResizeObserver | null>(null);

  const ref = useCallback((el: T | null) => {
    observerRef.current?.disconnect();
    observerRef.current = null;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      setSize({ width: el.clientWidth, height: el.clientHeight });
    });
    ro.observe(el);
    observerRef.current = ro;
    setSize({ width: el.clientWidth, height: el.clientHeight });
  }, []);

  useEffect(() => () => observerRef.current?.disconnect(), []);

  return { ref, size };
}

/**
 * 图表标签页。
 *
 * 数据来自 `/api/result-data`（全量行 + 当前排序过滤），不是当前页 ——
 * 拿一页画图会把「第 1 页」冒充全量，是最容易让人得出错误结论的误导。
 *
 * 三条零启发式规则见 `src/lib/chart-data.cjs` 文件头：X 取第一个非数值列、
 * Y 取数值列（≤3）、**绘制顺序 = 结果表行顺序**（想排序就点表头）。
 */
export function ChartView() {
  const theme = useHostTheme();
  const result = useResultStore((s) => s.result);
  const sort = useResultStore((s) => s.sort);
  const filters = useResultStore((s) => s.filters);

  const status = useChartStore((s) => s.status);
  const error = useChartStore((s) => s.error);
  const data = useChartStore((s) => s.data);
  const config = useChartStore((s) => s.config);
  const load = useChartStore((s) => s.load);
  const setConfig = useChartStore((s) => s.setConfig);
  const exitPagedMode = useResultStore((s) => s.exitPagedMode);

  const cacheId = result && result.kind === "table" ? result.cacheId : null;

  // 结果 / 排序 / 过滤任一变化都要重拉：端点会应用同一套条件，
  // 保证「表格显示什么，图就画什么」。
  useEffect(() => {
    if (!cacheId) return;
    void load({ cacheId, sort, filters });
  }, [cacheId, sort, filters, load]);

  const { ref, size } = useSize<HTMLDivElement>();

  const chart = useMemo<{ data?: ChartData; error?: string }>(() => {
    if (!data || !config.xColumn) return {};
    try {
      return { data: buildChartData({ columns: data.columns, rows: data.rows, config }) };
    } catch (e) {
      return { error: (e as Error)?.message || String(e) };
    }
  }, [data, config]);

  if (result?.kind === "table" && result.mode === "paged") {
    // D7：分页模式没有「完整结果集」，画图只能画当前页 —— 那会把一页当成全量
    return (
      <div className="pane-placeholder chart-blocked" title={chartBlockedReason("paged") ?? undefined}>
        {chartBlockedReason("paged")}
        <button className="primary" onClick={() => void exitPagedMode()}>
          切回本地模式
        </button>
      </div>
    );
  }
  if (!result || result.kind !== "table") {
    // D7：脚本结果不是一张表，出图无意义 —— 说清原因，别让人以为是没数据
    if (result?.kind === "script") {
      return (
        <div className="pane-placeholder">
          脚本结果是多条语句的集合，没有一张可画的表；请单独执行需要出图的那条语句
        </div>
      );
    }
    return <div className="pane-placeholder">执行一条有结果集的查询后，这里可以画图</div>;
  }
  if (status === "error") {
    return <div className="pane-placeholder result-error">读取图表数据失败：{error}</div>;
  }
  if (!data) {
    return <div className="pane-placeholder">正在读取结果…</div>;
  }

  const cols = data.columns;
  const numeric = new Set(numericColumns(cols, data.rows));
  const isPie = config.type === "pie";

  const toggleY = (name: string) => {
    const cur = config.yColumns;
    if (cur.includes(name)) {
      setConfig({ yColumns: cur.filter((n) => n !== name) });
      return;
    }
    // 饼图只画第一个 Y；柱/折线最多 MAX_SERIES 个。到顶了就不加（按钮已是 disabled）
    if (cur.length >= (isPie ? 1 : MAX_SERIES)) return;
    setConfig({ yColumns: [...cur, name] });
  };

  return (
    <div className="chart-pane">
      <div className="chart-toolbar">
        <span className="chart-group">
          {TYPES.map((t) => (
            <button
              key={t.type}
              className={config.type === t.type ? "chart-type active" : "chart-type"}
              onClick={() => setConfig({ type: t.type })}
            >
              {t.label}
            </button>
          ))}
        </span>
        <label className="chart-field">
          X 轴
          <select value={config.xColumn} onChange={(e) => setConfig({ xColumn: e.target.value })}>
            {cols.map((c) => (
              <option key={c.name} value={c.name}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <span className="chart-field chart-y">
          Y 轴
          {cols.map((c) => {
            const checked = config.yColumns.includes(c.name);
            const full = config.yColumns.length >= (isPie ? 1 : MAX_SERIES);
            const disabled = !checked && full;
            return (
              <label
                key={c.name}
                className={disabled ? "chart-y-item disabled" : "chart-y-item"}
                title={
                  numeric.has(c.name)
                    ? "数值列"
                    : "非数值列：认不出的值会被画成断点"
                }
              >
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={disabled}
                  onChange={() => toggleY(c.name)}
                />
                {c.name}
                {numeric.has(c.name) ? "" : " *"}
              </label>
            );
          })}
        </span>
        <span style={{ flex: 1 }} />
        <span className="chart-meta">
          按结果表行顺序绘制 · 共 {data.totalRows} 行
          {data.totalRows !== data.unfilteredRows ? `（原始 ${data.unfilteredRows} 行）` : ""}
          {data.truncated ? " · 结果已达 9000 行上限" : ""}
        </span>
      </div>

      {isPie && (
        <div className="chart-hint">饼图只画第一个勾选的 Y 列；同名 X 会按标签合并占比。</div>
      )}
      {data.truncated && (
        <div className="chart-warn">
          结果已被引擎截断到 9000 行，图只反映前 9000 行 —— 结论可能不完整。
        </div>
      )}
      {(chart.error || (chart.data && chart.data.notes.length > 0)) && (
        <div className="chart-notes">
          {chart.error ?? chart.data!.notes.join("；")}
        </div>
      )}

      <div className="chart-canvas" ref={ref}>
        {chart.error ? (
          <div className="pane-placeholder">{chart.error}</div>
        ) : !chart.data ? (
          <div className="pane-placeholder">请选择 X 轴与至少一个 Y 轴列</div>
        ) : chart.data.categories.length === 0 ? (
          <div className="pane-placeholder">没有可画的数据</div>
        ) : size.width > 0 && size.height > 0 ? (
          <ChartSvg
            data={chart.data}
            type={config.type}
            width={size.width}
            height={size.height}
            dark={theme === "dark"}
          />
        ) : null}
      </div>
    </div>
  );
}
