import { useState, type CSSProperties } from "react";
import type { PlanNode, PlanWarning } from "../../types/plan";

/** 警告文案（规格 D2 只做这三个）。 */
const WARNING_LABEL: Record<PlanWarning, string> = {
  "full-scan": "全表扫描",
  filesort: "文件排序",
  "temp-table": "临时表",
};

/** 警告的固定顺序：同一节点多个警告时顺序稳定，不随服务端数组顺序抖动。 */
const WARNING_ORDER: PlanWarning[] = ["full-scan", "filesort", "temp-table"];

function orderedWarnings(warnings: readonly PlanWarning[]): PlanWarning[] {
  const set = new Set(warnings);
  return WARNING_ORDER.filter((w) => set.has(w));
}

/** 警告色：`--warn` 宿主不一定提供，必须带兜底（规格「样式」）。 */
const WARN_COLOR = "var(--warn, #d97706)";
/** 连接线颜色。 */
const GUIDE_COLOR = "var(--border-medium)";
const ROW_HEIGHT = 22;
const INDENT = 16;

const caretStyle: CSSProperties = { width: 12, flexShrink: 0, color: "var(--fg-muted)" };
const warnTagStyle: CSSProperties = {
  color: WARN_COLOR,
  border: `1px solid ${WARN_COLOR}`,
  borderRadius: 4,
  padding: "0 4px",
  fontSize: 11,
  lineHeight: "16px",
  whiteSpace: "nowrap",
};

/**
 * 缩进导轨：每层一条竖线，最内层在行中部向右拐一小段 —— 纯 CSS 边框画的
 * 「├─」/「└─」风格，不用字符画（非等宽上下文里字符会错位，也跟不上主题色）。
 */
function Guides({ depth }: { depth: number }) {
  if (depth === 0) return null;
  return (
    <span style={{ display: "inline-flex", alignSelf: "stretch", flexShrink: 0 }} aria-hidden>
      {Array.from({ length: depth }, (_, i) => (
        <span
          key={i}
          style={{
            width: i === depth - 1 ? INDENT / 2 : INDENT,
            boxSizing: "border-box",
            borderLeft: `1px solid ${GUIDE_COLOR}`,
            ...(i === depth - 1 ? { borderBottom: `1px solid ${GUIDE_COLOR}` } : {}),
            alignSelf: i === depth - 1 ? "center" : "stretch",
            height: i === depth - 1 ? undefined : "100%",
          }}
        />
      ))}
    </span>
  );
}

/**
 * 树的一个节点。有 children 的可点击折叠/展开，**默认全展开**（D4）——
 * state 里只记「被折叠了没有」。
 */
function PlanNodeRow({ node, depth }: { node: PlanNode; depth: number }) {
  const [collapsed, setCollapsed] = useState(false);
  const hasChildren = node.children.length > 0;
  const warnings = orderedWarnings(node.warnings);

  return (
    <div>
      <div
        className="plan-row"
        data-plan-id={node.id}
        data-has-children={hasChildren ? "1" : undefined}
        data-warnings={warnings.join(" ") || undefined}
        onClick={hasChildren ? () => setCollapsed((c) => !c) : undefined}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          minHeight: ROW_HEIGHT,
          // 警告节点：左侧色条（D4 色条 + 标签）
          boxShadow: warnings.length > 0 ? `inset 3px 0 0 0 ${WARN_COLOR}` : undefined,
          paddingLeft: warnings.length > 0 ? 8 : 2,
          cursor: hasChildren ? "pointer" : "default",
        }}
      >
        <Guides depth={depth} />
        <span className="plan-caret" style={caretStyle}>
          {hasChildren ? (collapsed ? "▸" : "▾") : ""}
        </span>
        <span style={{ color: "var(--fg-primary)" }}>{node.label}</span>
        {node.detail && <span style={{ color: "var(--fg-muted)" }}>{node.detail}</span>}
        {typeof node.rows === "number" && (
          <span style={{ color: "var(--fg-secondary)" }}>扫描 {node.rows} 行</span>
        )}
        {warnings.map((w) => (
          <span key={w} className="plan-warn-tag" data-warning={w} style={warnTagStyle}>
            {WARNING_LABEL[w]}
          </span>
        ))}
      </div>
      {hasChildren && (
        <div
          className="plan-children"
          data-parent-id={node.id}
          style={{ display: collapsed ? "none" : undefined }}
        >
          {node.children.map((child) => (
            <PlanNodeRow key={child.id} node={child} depth={depth + 1} />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * 计划树。
 *
 * 数据由 `PlanView` 拖进来，这里只渲染 + 折叠；容器限高内滚动，
 * 深/宽计划不撑爆面板（D4）。
 */
export function PlanTree({ root }: { root: PlanNode }) {
  return (
    <div
      className="plan-tree"
      style={{
        maxHeight: "60vh",
        overflowY: "auto",
        overflowX: "auto",
        padding: "8px 12px",
        background: "var(--bg-root)",
        border: "1px solid var(--border-light)",
        borderRadius: 6,
        fontFamily: "var(--font-sans)",
        fontSize: 12,
        lineHeight: `${ROW_HEIGHT}px`,
        color: "var(--fg-primary)",
      }}
    >
      <PlanNodeRow node={root} depth={0} />
    </div>
  );
}
