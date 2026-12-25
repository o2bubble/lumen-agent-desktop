import React, { useRef, useCallback, useState, useEffect, useLayoutEffect } from "react";
import { GripVertical, Split as SplitIcon, PictureInPicture2, X, MoreHorizontal, ChevronsLeftRight, ChevronsUpDown, Check } from "lucide-react";
import type { LayoutNode, SplitNode, TabGroup as TabGroupType, FloatingWindow } from "../types/layout";
import { isSubtreeHidden, firstTabInNode } from "../types/layout";
import type { ContextMenuItem } from "./ContextMenu";
import { showCtxMenu, peekCtxMenu } from "./ContextMenu";
import { t } from "../i18n";
import { getPanel, resolveTabRender } from "../stores/panelRegistry";
import { visibilitySignature, shouldAnimateFlex, flexKeyframes, prefersReducedMotion, COLLAPSE_ANIM_MS, COLLAPSE_ANIM_EASING } from "./layoutFlip";
import { getTree, findSplit, findSplitAnyRoot, findParentSplitAnyRoot, findOwnerOfInnerGroup, findOwnerOfInnerGroupAnyRoot, isRightmostColumn, isRightmostColumnAnyRoot, createEmptyTabLayout, setGroupHoverExpand, handlePanelDataUpdate, setGroupAutoExpandOnUpdate, setGroupTabStyle, isGroupBarVertical, setGroupAlwaysShowTabBar, setTabIconOverride, setTabTitleSource, listTitleSourceCandidates, findOuterGroupOfTabIdAnyRoot, createTabFloatFromTab, floatTabInsideHost, updateTabFloat, bringTabFloatToFront, removeTabFloat, updateSizes, setActiveTab, addTab, removeTab, splitGroup, setActiveChild, mergeIntoTab, removeChildFromCompound, ensureGroupVisible, moveTab, moveChild, moveChildBetweenTabs, findGroup, findGroupAnyRoot, splitGroupEmpty, closeGroup, hideGroup, toggleGroupCollapse, PINNED_GROUPS, getFloatingPanels, removeTabFromFloating, removeChildFromFloatingTab, createFloatingFromTab, createTauriWindowFromTab, dissolveCompoundGroup, createTabLayout, dissolveTabLayout, getTabLayoutCandidates, isLastInnerTab, findOuterTabRef, resolveRootEdgeGroup, findTabFloatIdOfGroup, findFloatHostOfInnerGroup, isInnerGroupId } from "../stores/layoutStore";
import { useEventHandler } from "../services/useService";
import { Events, type LayoutTreeChangedPayload, type PanelRegistryChangedPayload, type PanelUpdatedPayload } from "../services/events";
import type { Visibility } from "../types/layout";
import type { TabInstance } from "../types/layout";
import { iconFor } from "../utils/icons";
import type { IconSpec } from "../types/layout";
import { layoutMode } from "../stores/layoutMode";
import { addStatusMessage } from "../stores/statusMsgStore";
import { FloatingPanelView } from "./FloatingRenderer";
import IconPicker, { openIconPicker } from "./IconPicker";
import { canOverrideIcon } from "./iconChoices";
import { shouldAcceptTarget, pickInnermostGroup, resolveSourceScope, tabScope, ROOT_SCOPE, type DragScope } from "../stores/dragScope";
import { dragCrossScope } from "../stores/dragCrossScope";

// ── 布局模式样式（绿色身份色，组件内一次性注入，不改 tokens.css） ──

let lmStylesInjected = false;
function ensureLayoutModeStyles() {
  if (lmStylesInjected) return;
  lmStylesInjected = true;
  const style = document.createElement("style");
  style.textContent = `
.lm-root { --lm-accent: oklch(0.56 0.15 150); --lm-accent-strong: oklch(0.48 0.17 150); --lm-accent-soft: oklch(0.56 0.15 150 / 0.14); --lm-bar-bg: oklch(0.56 0.15 150 / 0.08); }
[data-theme="dark"] .lm-root { --lm-accent: oklch(0.72 0.14 150); --lm-accent-strong: oklch(0.78 0.12 150); --lm-accent-soft: oklch(0.72 0.14 150 / 0.18); --lm-bar-bg: oklch(0.72 0.14 150 / 0.12); }

.lm-root.lm-on .lm-block { outline: 1.5px solid var(--lm-accent-soft); outline-offset: -1.5px; }
.lm-root.lm-on .lm-block.dragging { outline: 2px solid var(--lm-accent); box-shadow: var(--shadow-lg); z-index: 30; }

.lm-chip { position: absolute; top: 6px; right: 6px; z-index: 40; display: flex; align-items: center; gap: 1px; padding: 2px; background: var(--lm-accent); border-radius: 7px; box-shadow: var(--shadow-md); }
/* 内部布局（标签自带布局）里的组：胶囊换一种底色，与外层区分开。
   位置都在各自容器的右上角，视觉上会挨在一起 —— 靠颜色分「这是哪一层」 */
.lm-chip-inner { background: oklch(0.50 0.14 262); }
[data-theme="dark"] .lm-chip-inner { background: oklch(0.62 0.15 262); }
.lm-chip-inner .lm-pop-it:hover { background: oklch(0.50 0.14 262 / 0.14); color: oklch(0.46 0.15 262); }
[data-theme="dark"] .lm-chip-inner .lm-pop-it:hover { background: oklch(0.62 0.15 262 / 0.18); color: oklch(0.72 0.13 262); }
.lm-chip-btn { width: 24px; height: 24px; border: none; background: transparent; color: var(--fg-inverse); cursor: pointer; display: grid; place-items: center; border-radius: 4px; padding: 0; }
.lm-chip-btn:hover { background: rgba(255, 255, 255, 0.22); }
.lm-chip-btn svg { width: 13px; height: 13px; }
/* 只放外观；位置由 LayoutChip 内联给出（fixed + 视口夹取，见那里的 useLayoutEffect） */
.lm-pop { z-index: 45; min-width: 140px; background: var(--bg-surface); border: 1px solid var(--border-light); border-radius: 8px; box-shadow: var(--shadow-md); padding: 4px; display: flex; flex-direction: column; }
.lm-pop-it { display: flex; align-items: center; gap: 6px; padding: 6px 9px; border: none; background: transparent; font-family: inherit; font-size: 11.5px; color: var(--fg-primary); cursor: pointer; border-radius: 5px; text-align: left; white-space: nowrap; }
.lm-pop-it:hover { background: var(--lm-accent-soft); color: var(--lm-accent); }
.lm-pop-it:disabled { opacity: 0.5; cursor: default; }

.lm-divider { position: relative; display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
.lm-divider.v { width: 8px; height: 100%; cursor: col-resize; }
.lm-divider.h { height: 8px; width: 100%; cursor: row-resize; }
.lm-divider .lm-line { display: block; background: var(--border-light); border-radius: 2px; transition: background-color .15s ease; }
.lm-divider.v .lm-line { width: 3px; height: 100%; }
.lm-divider.h .lm-line { height: 3px; width: 100%; }
.lm-divider:hover .lm-line { background: var(--border-focus); }
.lm-grip { display: none; position: absolute; background: var(--bg-surface); border: 1px solid var(--border-light); color: var(--lm-accent); align-items: center; justify-content: center; box-shadow: var(--shadow-sm); z-index: 12; }
.lm-divider.v .lm-grip { width: 14px; height: 34px; border-radius: 6px; }
.lm-divider.h .lm-grip { width: 34px; height: 14px; border-radius: 6px; }
.lm-grip svg { width: 12px; height: 12px; }
.lm-root.lm-on .lm-divider.v { width: 12px; }
.lm-root.lm-on .lm-divider.h { height: 12px; }
.lm-root.lm-on .lm-divider .lm-line { background: var(--lm-accent-soft); }
.lm-root.lm-on .lm-divider:hover .lm-line { background: var(--lm-accent); }
.lm-root.lm-on .lm-grip { display: flex; }
.lm-root.lm-on .lm-divider:hover .lm-grip { border-color: var(--lm-accent); box-shadow: var(--shadow-md); }

.lm-banner { display: none; align-items: center; gap: 8px; padding: 6px 12px; background: var(--lm-bar-bg); border-bottom: 1px solid var(--lm-accent-soft); color: var(--lm-accent); font-size: 12px; font-weight: 600; flex-shrink: 0; }
.lm-root.lm-on .lm-banner { display: flex; }
.lm-banner .hint { font-weight: 400; color: var(--fg-secondary); }
.lm-banner .key { font-family: var(--font-mono); font-size: 10px; border: 1px solid var(--lm-accent-soft); border-bottom-width: 2px; border-radius: 4px; padding: 0 4px; }

.lm-exit { display: none; position: fixed; right: 24px; bottom: 24px; z-index: 1000; align-items: center; gap: 8px; height: 40px; padding: 0 18px; border: none; border-radius: 20px; background: var(--lm-accent); color: var(--fg-inverse); font-family: inherit; font-size: 13px; font-weight: 650; cursor: pointer; box-shadow: var(--shadow-lg); transition: filter .14s ease, transform .14s ease; }
.lm-root.lm-on .lm-exit { display: inline-flex; }
.lm-exit:hover { filter: brightness(1.08); transform: translateY(-1px); }
.lm-exit svg { width: 15px; height: 15px; }

.lm-scope-badge { display: flex; align-items: center; gap: 6px; padding: 4px 12px; background: oklch(0.70 0.14 85 / 0.14); border-bottom: 1px solid oklch(0.70 0.14 85 / 0.45); color: oklch(0.52 0.12 75); font-size: 11.5px; font-weight: 600; flex-shrink: 0; }
[data-theme="dark"] .lm-scope-badge { color: oklch(0.82 0.13 88); background: oklch(0.82 0.13 88 / 0.12); border-bottom-color: oklch(0.82 0.13 88 / 0.4); }

@media (prefers-reduced-motion: reduce) { .lm-exit, .lm-chip, .lm-divider .lm-line, .lm-grip { transition: none; } }
`;
  document.head.appendChild(style);
}

// ── Module-level static styles ──

const TAB_BAR = {
  display: "flex",
  alignItems: "center",
  height: 28,
  borderBottom: "1px solid var(--border-medium)",
  flexShrink: 0,
  overflow: "hidden",
  transition: "background-color 0.1s",
} as const;

const TAB_ITEM_BASE = {
  display: "flex",
  alignItems: "center",
  padding: "0 10px",
  height: "100%",
  cursor: "grab",
  fontSize: 11,
  fontFamily: "var(--font-sans)",
  gap: 4,
  userSelect: "none",
  whiteSpace: "nowrap",
} as const;

const CMP_TAB_ITEM_BASE = {
  display: "flex", alignItems: "center", padding: "0 10px", height: "100%",
  cursor: "grab", fontSize: 11, fontFamily: "var(--font-sans)",
  gap: 4, userSelect: "none", whiteSpace: "nowrap",
} as const;

const CMP_TAB_BAR = {
  display: "flex", height: 28,
  borderBottom: "1px solid var(--border-medium)", flexShrink: 0, overflow: "hidden",
  transition: "background-color 0.15s",
} as const;

const CONTENT_AREA = {
  flex: 1, overflow: "auto", minHeight: 0, position: "relative",
} as const;

const EMPTY_GROUP = {
  display: "flex", alignItems: "center", justifyContent: "center",
  height: "100%", color: "var(--fg-muted)", fontSize: 12,
  fontFamily: "var(--font-sans)",
} as const;

const SPLIT_CONTAINER = {
  display: "flex",
  flex: 1,
  minWidth: 0,
  minHeight: 0,
  overflow: "hidden",
} as const;

const ICON_BTN_BASE = {
  width: 36, height: 36, display: "flex", alignItems: "center",
  justifyContent: "center", cursor: "grab", borderRadius: 4, position: "relative",
  flexShrink: 0, // 空间不足时缩小自身，不压缩间距（溢出交给 … 菜单）
} as const;

const ROOT_EDGE_BADGE_BASE = {
  position: "absolute",
  width: 40,
  height: 40,
  borderRadius: "50%",
  backgroundColor: "rgba(0,122,204,0.18)",
  boxShadow: "0 0 18px rgba(0,122,204,0.25), 0 0 4px rgba(0,122,204,0.35)",
  zIndex: 9998,
  pointerEvents: "none",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
} as const;

const ROOT_EDGE_ARROW = {
  color: "rgba(0,122,204,0.9)",
  fontSize: 20,
  fontFamily: "var(--font-sans)",
  fontWeight: 700,
  pointerEvents: "none",
  lineHeight: 1,
} as const;

const WRAPPER_STYLE = {
  display: "flex", flexDirection: "column", flex: 1, overflow: "hidden", minWidth: 0, minHeight: 0, position: "relative",
} as const;

const GROUP_DEFAULT = {
  display: "flex", flexDirection: "column", flex: 1, minWidth: 0, minHeight: 0,
  position: "relative",
} as const;

const ICON_BAR_BASE = {
  display: "flex", alignItems: "center", paddingTop: 4, gap: 2,
  flexShrink: 0,
  transition: "background-color 0.1s",
} as const;

// (props intentionally empty — the renderer reads layout/panel state from stores)

// ── 分隔条拖动数学（纯函数, 供单测锁定回归）──

/** 拖动中：把 delta 施加到相邻两个可见面板, 返回归一化后的百分比数组。
 *  px[i] 与 children 索引对齐；hidden 的 px 为 0、visible 为 false(不参与)。
 *
 *  `totalSize`（容器总宽/高）—— 传了就用它当分母 = `flex: 0 0 X%` 的真实解析基准。
 *  不传时退回「参与节点像素和」(旧语义)。折叠条(48px)/分隔条(8px)这些固定像素
 *  不在参与和里 → 分母偏小 → 拖动时 pct 偏大；松手回写又按另一套分母算
 *  → 用户实测「松手后侧边栏比松手位置窄一截」。
 *  返回 null = 本次 delta 不可应用(相邻面板不可见/分母为 0)。 */
export function applyDividerDelta(
  px: number[],
  dividerIndex: number,
  delta: number,
  visible: boolean[],
  totalSize?: number,
): number[] | null {
  // 相邻不可见 → 不拖动(否则空间会"分"给隐藏节点, 松手比例错乱)
  if (!visible[dividerIndex] || !visible[dividerIndex + 1]) return null;
  const a = px[dividerIndex];
  const b = px[dividerIndex + 1];
  const min = 80;
  // 相邻两面板此消彼长, 各自保留最小宽度。
  // 夹 delta 而不是分别夹两边: 分别夹会让 a + b 的总和漂移(拖动就溢出/留白)。
  const d = Math.max(min - a, Math.min(b - min, delta));
  const next = [...px];
  next[dividerIndex] = a + d;
  next[dividerIndex + 1] = b - d;
  // 归一化到 100% 的分母：`flex: 0 0 X%` 的百分比解析基准是**容器总宽**。
  // 传了 totalSize 就必须用它 —— 除以「参与节点像素和」会漏掉折叠条/分隔条
  // 这些固定像素；没传（旧调用形态）才退回参与和。
  const partTotal = next.reduce((s, v, i) => (visible[i] ? s + v : s), 0);
  const denom = totalSize != null && totalSize > 0 ? totalSize : partTotal;
  if (denom <= 0) return null;
  return next.map((v, i) => (visible[i] ? (v / denom) * 100 : 0));
}

/** 松手回写用的额外信息 —— 见 sizesFromDomPx 注释。 */
export interface DividerDropOptions {
  /** 与 children 对齐：折叠条（DOM 尺寸是内容条宽，不是布局份额） */
  collapsed?: boolean[];
  /** 与 children 对齐：渲染时的 flex-grow 权重（absorb，与 SplitView 同一份计算） */
  absorb?: number[];
  /** 容器尺寸（offsetWidth/offsetHeight）—— 有折叠条时用来扣掉吸收者将分走的 grow */
  totalSize?: number;
}

/** 松手时：用 DOM 实测像素反算百分比, 写回完整 sizes(隐藏位归 0)。
 *  index 与 children 对齐——曾用顺序游标, 隐藏节点不占位时游标错位,
 *  把可见面板的尺寸写到隐藏节点上。
 *
 *  `collapsed`（与 children 对齐）标出**折叠条**子节点：它们的 DOM 宽度
 *  是内容条尺寸（~48px），不是布局份额 —— 若按 px 摊进归一化，折叠条会把
 *  「虚拟权重」压成几个 percent（实测 C 折叠后 30 → 6.3，展开时只成一条窄缝）。
 *  折叠条保留 `originalSizes[i]`，其余参与节点按 `keepTotal = 100 - 折叠份额` 归一化。
 *
 *  ⚠️ 折叠条在场时，重排会把**回收的空间按 absorb 权重 grow 给相邻兄弟**
 *  （SplitView 的 `flex: ${absorb[i]} 1 ${normPct}%`）。直接把像素按 keepTotal
 *  折算等于没扣掉这份 grow：吸收者重排后会多涨 `free`，另一侧少 `free`
 *  → 松手后右侧面板比松手位置窄一截（用户实测，1920 宽约 57px）。
 *  所以要先把 grow 份额从目标像素里扣掉再归一化：
 *      s_i = (t_i - free * absorb_i / Σabsorb) * 100 / W
 *      free = Σt - keepTotal/100 * W（重排时的剩余空间，即吸收者分走的总量）
 *  没有折叠条 / 没提供 totalSize 时与旧行为逐位一致。 */
export function sizesFromDomPx(
  finalPx: number[],
  visible: boolean[],
  originalSizes: number[],
  opts: DividerDropOptions = {},
): number[] | null {
  const total = finalPx.reduce((a, b) => a + b, 0);
  if (total <= 0) return null;
  const coll = opts.collapsed ?? [];
  const collTotal = originalSizes.reduce((a, v, i) => (coll[i] ? a + v : a), 0);
  const keepTotal = Math.max(0, 100 - collTotal);
  const partTotal = finalPx.reduce((a, v, i) => (visible[i] && !coll[i] ? a + v : a), 0);
  // 只有折叠条参与（没有可拖动的展开节点）：没有比例可写，保留原值
  if (partTotal <= 0) return [...originalSizes];

  const absorb = opts.absorb ?? [];
  const absorbTotal = absorb.reduce((a, v, i) => (visible[i] && !coll[i] ? a + v : a), 0);
  const W = opts.totalSize ?? 0;
  // 重排后的剩余空间（被吸收者用 flex-grow 分走的份额）；没折叠条时不存在
  const free = collTotal > 0 && W > 0 ? partTotal - (keepTotal * W) / 100 : 0;
  if (free > 0 && absorbTotal > 0) {
    const raw = originalSizes.map((orig, i) => {
      if (coll[i]) return orig;
      if (!visible[i]) return 0;
      const growShare = (free * (absorb[i] ?? 0)) / absorbTotal;
      return Math.max(0, ((finalPx[i] - growShare) * 100) / W);
    });
    // 正常情况 sum(非折叠) 恰好 = keepTotal；(finalPx - growShare) < 0 的极端位置
    // 被夹到 0 后差额要再摊回，否则 sizes 总和不再是 100。
    const sumNonColl = raw.reduce((s, v, i) => (coll[i] ? s : s + v), 0);
    if (sumNonColl > 0 && Math.abs(sumNonColl - keepTotal) > 1e-6) {
      return raw.map((v, i) => (coll[i] ? v : (v / sumNonColl) * keepTotal));
    }
    return raw;
  }
  return originalSizes.map((orig, i) =>
    coll[i] ? orig : visible[i] ? (finalPx[i] / partTotal) * keepTotal : 0,
  );
}

/** 折叠收回的空间由**同方向相邻**的兄弟吸收（用户实测：早先给「最大兄弟」，
 *  收起一个组会让隔着好几个位置的另一个区域跳变）。
 *
 *  absorb[i] = 相邻（优先后一个，否则前一个）折叠兄弟的尺寸之和；grow 权重
 *  用它 —— 有多个吸收者时 flex-grow 按各自吸收量比例分配剩余空间。
 *
 *  2026-12-18 修复：吸收者不能是 **hidden** 兄弟，也不能是另一个**折叠条**
 *  （它没有可涨的空间）—— 否则折叠收回的空间没人接，界面出空白。
 *  朝右逐格找最近的「非 hidden 且非折叠（含 hover 打开的判定）」兄弟；
 *  右边找不到再朝左找；都没有就不计（不配给折叠条自己）。
 *
 *  SplitView 渲染（flex-grow 权重）与 useSplitResize 的松手回写共用这一份 ——
 *  两处各算一遍就会漂移。 */
export function computeAbsorb(node: SplitNode): number[] {
  // 一个子节点此刻是否「可展开」（hidden 不算；折叠态除非正被 hover 打开也不算）
  const canAbsorb = (c: LayoutNode): boolean => {
    const v = getVis(c);
    if (v === "hidden") return false;
    if (v !== "collapsed") return true;
    return isChildHoverOpened(c);
  };
  return node.children.map((_, i) => {
    let w = 0;
    node.children.forEach((c, j) => {
      if (getVis(c) !== "collapsed") return;
      // 朝右找最近的可吸收兄弟
      let target = -1;
      for (let k = j + 1; k < node.children.length; k++) {
        if (canAbsorb(node.children[k])) { target = k; break; }
      }
      // 右边没有 → 朝左找
      if (target === -1) {
        for (let k = j - 1; k >= 0; k--) {
          if (canAbsorb(node.children[k])) { target = k; break; }
        }
      }
      if (target === i) w += node.sizes[j] ?? 0;
    });
    return w;
  });
}

// ── Resize hook（DOM 直写 + RAF，松手同步，保证 60fps） ──

/**
 * 正在拖分隔条（按下 → 松手）。
 *
 * 悬停展开的折叠列被拖它的分隔条时，指针停在分隔条上（在组 DOM 之外）→ mouseleave
 * 安排 1.5s 收回；不阻塞收回的话拖到一半列自己收起、wrapper 变回 `0 0 auto`，
 * 拖动被打断（用户实测拖不动/拖一下就断）。`hoverCollapseBlocked` 把这段算「正在交互」。
 */
let dividerDragActive = false;

function useSplitResize(
  splitId: string,
  dividerIndex: number,
  containerRef: React.RefObject<HTMLDivElement | null>,
  direction: "horizontal" | "vertical",
  childRefs: React.MutableRefObject<(HTMLDivElement | null)[]>,
  /** split 子节点此刻是否折叠成条（与 children 对齐）。
   *  折叠条的 DOM 宽度是内容条尺寸、不是份额 —— 见 sizesFromDomPx 的 collapsed 说明。 */
  collapsedFlagsRef: React.MutableRefObject<boolean[]>,
) {
  const stateRef = useRef({
    startPos: 0,
    initialPx: [] as number[],
    rafId: 0,
  });

  const onMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const container = containerRef.current;
    if (!container) return;

    const totalSize = direction === "horizontal" ? container.offsetWidth : container.offsetHeight;
    if (totalSize <= 0) return;

    // 用 layoutStore 的 findSplitAnyRoot —— 跨根查找并递归进 tab.layout，
    // 内部布局（含浮窗/原生窗口里的）分隔条才认得到
    // （本地那份只走 split.children，导致内部布局的分隔条拖不动）。
    const split = findSplitAnyRoot(splitId);
    if (!split) return;

    const elA = childRefs.current[dividerIndex];
    const elB = childRefs.current[dividerIndex + 1];
    if (!elA || !elB) return;
    dividerDragActive = true;

    // ⚠️ 不能用 filter(Boolean) —— 有隐藏子节点时它把数组压缩, 索引整体前移,
    // 而 dividerIndex 是**原始 children 索引** → px[dividerIndex+1] 取到 undefined
    // → Math.max(80, undefined - delta) = NaN → flex:"0 0 NaN%" 被浏览器忽略
    // → 隐藏一侧后另一侧分隔条完全拖不动(用户实测)。保留空洞, 索引与 children 对齐。
    const allEls = childRefs.current;
    // 可见元素才量尺寸(隐藏的 ref 为 null; 塌缩的 flex:0 0 auto 量出来是真实宽高,
    // 不参与拖动——见下方 px 计算)
    const initialPx = allEls.map((el) =>
      el ? (direction === "horizontal" ? el.offsetWidth : el.offsetHeight) : 0
    );

    // 参与 px 归一化的节点：有 DOM 且**不是折叠条**。
    //   · hidden 子节点无 DOM（ref=null）→ 不参与
    //   · collapsed 折叠条的 offsetWidth 是 48px 条宽而不是布局份额 →
    //     摊进归一化会被压成几个 percent（C 折叠后 30 → 6.3；展开只成窄缝），
    //     且 onMove 把它写成 `0 0 4.8%` 会让条在拖动瞬间被压扁（用户实测）。
    // 冻结一份快照：拖动期间折叠态不变；onMove 只写参与节点，折叠条保持 `0 0 auto`。
    const collapsedFlags = split.children.map((_, i) => !!collapsedFlagsRef.current[i]);
    const participates = allEls.map((el, i) => !!el && !collapsedFlags[i]);

    const st = stateRef.current;
    st.startPos = direction === "horizontal" ? e.clientX : e.clientY;
    st.initialPx = initialPx;

    const prevUserSelect = document.body.style.userSelect;
    document.body.style.userSelect = "none";

    // 拖动期间禁用面板内 iframe 的指针事件: iframe 有自己的事件域(鼠标进入 iframe
    // 后宿主 document 收不到 mousemove/mouseup → 松手后拖动状态不退出 + 不跟手。
    // VS Code 同款做法)。松手恢复。
    const iframes = Array.from(container.querySelectorAll("iframe"));
    iframes.forEach((f) => { (f as HTMLElement).style.pointerEvents = "none"; });

    // 保存原始 sizes（包含隐藏节点），用于松手时恢复完整数组
    const originalSizes = split.sizes;
    // 渲染时的 flex-grow 权重（与 SplitView 用同一份计算）—— 松手回写要扣掉这部分
    const absorb = computeAbsorb(split);

    function onMove(ev: MouseEvent) {
      if (st.rafId) return;
      st.rafId = requestAnimationFrame(() => {
        st.rafId = 0;
        const currentPos = direction === "horizontal" ? ev.clientX : ev.clientY;
        const delta = currentPos - st.startPos;

        // 分母用容器总宽 → 写进去的 % 解析出来正好是目标像素（见 applyDividerDelta）
        const pcts = applyDividerDelta(st.initialPx, dividerIndex, delta, participates, totalSize);
        if (!pcts) return;
        allEls.forEach((el, i) => {
          if (!el || !participates[i]) return; // 折叠条保持 `0 0 auto`（不被写成百分比）；hidden 无 DOM
          el.style.flex = `0 0 ${pcts[i].toFixed(2)}%`;
        });
      });
    }

    function onUp() {
      if (st.rafId) {
        cancelAnimationFrame(st.rafId);
        st.rafId = 0;
      }
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      document.body.style.userSelect = prevUserSelect;
      iframes.forEach((f) => { (f as HTMLElement).style.pointerEvents = ""; });
      dividerDragActive = false;

      // 用 DOM 最终尺寸反算百分比, 写回完整的 sizes(含隐藏节点)。
      // 折叠条保留 originalSizes；吸收者要扣掉重排时 flex-grow 会分走的部分（见 sizesFromDomPx）。
      const finalPx = allEls.map((el) =>
        el ? (direction === "horizontal" ? el.offsetWidth : el.offsetHeight) : 0
      );
      const fullSizes = sizesFromDomPx(finalPx, participates, originalSizes, {
        collapsed: collapsedFlags,
        absorb,
        totalSize,
      });
      if (fullSizes) updateSizes(splitId, fullSizes);
    }

    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp, { once: true });
  }, [splitId, dividerIndex, containerRef, direction, childRefs, collapsedFlagsRef]);

  return { onMouseDown };
}

/**
 * 折叠/展开的 flex 过渡动画。
 *
 * 只在「某个子节点的折叠/隐藏/悬停展开状态变了」时播 —— 窗口缩放、分隔条拖动
 * 必须即时跟手，不能走动画。
 *
 * 用 Web Animations API 而非 CSS transition：折叠态是 `flex: 0 0 auto`（内容尺寸），
 * 展开态是 `flex: 0 1 40%`（百分比），两者不可插值。WAAPI 两端都给**像素**
 * 关键帧就能平滑过渡，且 fill:none 让动画结束后回落到 CSS 的最终值。
 */
function useCollapseAnimation(
  node: SplitNode,
  childRefs: React.MutableRefObject<(HTMLDivElement | null)[]>,
) {
  const prevSig = useRef<string | null>(null);
  const prevPx = useRef<number[]>([]);

  const sig = visibilitySignature(node.children.map((c) => ({
    id: c.id,
    visibility: c.visibility,
    hoverOpened: isChildHoverOpened(c),
  })));

  const measure = () => {
    const horizontal = node.direction === "horizontal";
    return childRefs.current.map((el) => (el && el.offsetParent !== null
      ? (horizontal ? el.offsetWidth : el.offsetHeight)
      : 0));
  };

  // 顺序很重要：先「用 prevPx 播动画」，后「把 prevPx 刷成本次的值」。
  // 反过来会让动画永远从当前尺寸开始（等于没有动画）。
  useLayoutEffect(() => {
    const curPx = measure();
    if (shouldAnimateFlex(prevSig.current, sig) && !prefersReducedMotion()) {
      childRefs.current.forEach((el, i) => {
        if (!el) return;
        const frames = flexKeyframes(prevPx.current[i] ?? curPx[i], curPx[i]);
        if (!frames) return;
        try {
          el.animate(frames, { duration: COLLAPSE_ANIM_MS, easing: COLLAPSE_ANIM_EASING, fill: "none" });
        } catch { /* 老环境不支持 WAAPI：静默降级为无动画 */ }
      });
    }
    prevSig.current = sig;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig]);

  // 每次渲染都刷新基线 —— 否则布局模式横幅出现/消失这类「非折叠引起」的
  // 尺寸变化会让 prevPx 过时，下一次折叠会从错误的起点播动画（实测首帧 490
  // 而实际折叠前是 472）。
  useLayoutEffect(() => {
    prevPx.current = measure();
  });
}

// ── Split 节点 ──

/** 子树是否完全隐藏（group 全部 hidden；split 递归判所有 child）。
 *  修复2026-09-09: 嵌套 split 下 group 隐藏后 subtree 全 hidden 仍占父 split
 *  尺寸 → 空间不回收（用户实测点隐藏左侧边栏后空区不消失）。
 *  纯函数, 供 getVis / 归一化消费 —— 导出供单测锁定回归。 */
/**
 * 这一帧该不该按**折叠态**渲染 —— 纯函数，供单测。
 *
 * collapsed 是持久状态；`hoverExpand` 打开且鼠标停在条上时临时按展开渲染
 * （悬停是瞬时交互，不写 store、不产生持久化写入）。
 */
export function resolveCollapsedView(opts: {
  visibility: string | undefined;
  hoverExpand: boolean | undefined;
  hoverOpen: boolean;
  /** 被 hold（点击钉住 / 焦点在组内）—— 即使没有悬停也保持展开 */
  hold?: boolean;
}): boolean {
  const persistent = (opts.visibility || "expanded") === "collapsed";
  if (!persistent) return false;
  // hold 只对开了悬停展开的组有意义（click-to-pin / 焦点保持）
  if (opts.hold && opts.hoverExpand === true) return false;
  return !(opts.hoverExpand === true && opts.hoverOpen);
}

// 实现搬到 types/layout.ts —— store 侧的折叠路径判定也要用它，两边不能各留一份。
export { isSubtreeHidden } from "../types/layout";

/** 找子树里第一个 activity 组（图标栏宿主）。折叠的包装列渲染它 = 整列收成图标条。 */
export function findActivityGroup(node: LayoutNode): TabGroupType | null {
  if (node.type === "group") {
    return node.tabStyle?.startsWith("activity") ? node : null;
  }
  for (const c of node.children) {
    const g = findActivityGroup(c);
    if (g) return g;
  }
  return null;
}

/** 折叠的包装列 — 整列收成 activity 图标条。
 *  内部切割产生的包装 split 自身折叠时, 只渲染内部 activity 组的图标栏
 *  (48px 宽/35px 高), 内容不渲染 → 上层按 collapsed 回收宽度/高度。 */
/** 列里第一个**有标签**的组 —— 折叠成条时用它渲染图标（找不到 activity 组时的退路）。 */
function findFirstGroupWithTabs(node: LayoutNode): TabGroupType | null {
  if (node.type === "group") return node.tabs.length > 0 ? node : null;
  for (const c of node.children) {
    const g = findFirstGroupWithTabs(c);
    if (g) return g;
  }
  return null;
}

/**
 * 折叠的包装列里，悬停展开要还原的组 id —— 纯函数，供单测。
 *
 * 为什么需要：activity 侧边栏折叠时会连带收起外层包装列（`toggleGroupCollapse`），
 * 之后这条列由 `CollapsedColumnBar` 渲染、组本身藏在 display:none 的子树里。
 * 悬停事件只能挂在**包装列**上，而展开态又要靠组的 id 驱动（TabGroupView 的
 * resolveCollapsedView、SplitView 的 wrapper 尺寸）。
 *
 * 目标必须与 `CollapsedColumnBar` 用的是**同一个组**（列里第一个 activity 组，
 * 退而求其次第一个有标签的组）—— 不能深搜整棵子树：
 *  - 深搜会命中标签**内部布局**里的折叠悬停组（如聊天标签里的「计划 | 子代理」），
 *    结果鼠标悬停在整块中心区域上 300ms 就会把那个内层组展开；
 *  - `findActivityGroup` / `findFirstGroupWithTabs` 不进入 tab.layout，
 *    正好只覆盖「这条折叠条代表的那一层」。
 */
export function hoverExpandTargetId(node: LayoutNode): string | null {
  const g = findActivityGroup(node) ?? findFirstGroupWithTabs(node);
  return g && g.hoverExpand === true && (g.visibility || "expanded") === "collapsed"
    ? g.id
    : null;
}

/**
 * 这个 split 子节点此刻是否正被悬停展开。
 *
 * 组：它的 id 就是悬停目标；包装 split：目标藏在里面（hoverExpandTargetId）。
 * **单一实现**：动画签名（useCollapseAnimation）与渲染分支（SplitView）必须
 * 给出同一个答案，各写一份时最容易出现「动画算了、渲染没算」的漂移。
 */
function isChildHoverOpened(child: LayoutNode): boolean {
  const target = child.type === "group" ? child.id : hoverExpandTargetId(child);
  // hold（钉住 / 焦点在内）在 SplitView 眼里与「悬停展开」同义：wrapper 都要把尺寸还给它
  return target !== null && (getHoverOpenGroupId() === target || isGroupHeldOpen(target));
}

/**
 * 一个 split 是否「只剩折叠条」：所有可见子节点都是折叠条（或嵌套的 strip-only）。
 *
 * 用途：布局调整后折叠某个底/侧面板，若它被包进了一层 split、而 split 里没有
 * 其它展开的兄弟，split 自身仍占着分配比例 → 只剩一条标签条 + 一大片空白
 * （用户实测「收缩后高度没有回收」）。这种 split 应在父级按内容尺寸收缩
 * （flex: 0 0 auto），而不是维持比例。
 */
export function isStripOnly(node: LayoutNode): boolean {
  if (node.type === "group") {
    return (node.visibility || "expanded") === "collapsed" && !isChildHoverOpened(node);
  }
  if ((node.visibility || "expanded") === "collapsed") return true; // 折叠的包装列本身就是条
  const visible = node.children.filter((c) => !isSubtreeHidden(c));
  if (visible.length === 0) return false;
  return visible.every(isStripOnly);
}

function CollapsedColumnBar({ split, scope, parentDir }: {
  split: SplitNode; scope: DragScope;
  /** 父 split 的方向 —— 折叠成条时沿哪个轴收（同普通组/activity 组） */
  parentDir?: "horizontal" | "vertical";
}) {
  const activity = findActivityGroup(split);
  // 优先用 activity 组；没有就用列里**第一个有标签的组**。
  // 绝不画空白占位条 —— 那会让用户以为「折叠出来什么都没有」（实测）。
  const barGroup = activity ?? findFirstGroupWithTabs(split);
  const horizontal = barGroup
    ? barGroup.tabStyle === "activity-bottom"
    : parentDir === "vertical";
  if (!barGroup) {
    // 整列都是空组：确实没东西可显示，给一条细的视觉痕迹即可
    return horizontal
      ? <div style={{ width: "100%", height: 8, flexShrink: 0, backgroundColor: "var(--bg-hover)", borderBottom: "1px solid var(--border-medium)" }} />
      : <div style={{ width: 8, height: "100%", flexShrink: 0, backgroundColor: "var(--bg-hover)", borderRight: "1px solid var(--border-medium)" }} />;
  }
  const activityBar = barGroup;
  const bar: React.CSSProperties = horizontal
    ? { width: "100%", height: 35, flexDirection: "row", borderBottom: "1px solid var(--border-medium)" }
    : { width: 48, flexDirection: "column", borderRight: "1px solid var(--border-medium)" };
  const indicator: React.CSSProperties = horizontal
    ? { top: 0, left: 6, right: 6, height: 2 }
    : { left: 0, top: 6, bottom: 6, width: 2 };
  return (
    <div style={{ display: "flex", flexDirection: horizontal ? "column" : "row", flex: 1, minWidth: 0, minHeight: 0, overflow: "hidden" }}>
      <IconOverflowBar node={activityBar}
        barStyle={{ ...ICON_BAR_BASE, backgroundColor: "var(--bg-hover)", ...bar } as React.CSSProperties}
        indicator={indicator} isActivityBottom={horizontal}
        // 条上的图标代表整列：点任意一个 = 激活它并展开（组 + 包装列一起）
        onItemClick={(tabId) => {
          setActiveTab(activityBar.id, tabId);
          ensureGroupVisible(activityBar.id);
        }}
        dropIsReorder={false} scope={scope} />
    </div>
  );
}

function getVis(child: LayoutNode): Visibility {
  if (child.type !== "group") {
    // split child: 自带 visibility(hidden/collapsed, 2026-09-09 整列隐藏) 优先,
    // 否则内部全 hidden → hidden(上轮修复: 嵌套子 split 塌缩)
    const self = child.visibility || "expanded";
    if (self === "hidden" || self === "collapsed") return self;
    return isSubtreeHidden(child) ? "hidden" : "expanded";
  }
  return child.visibility || "expanded";
}

function SplitView({ node, probe, scope, hidden }: { node: SplitNode; probe?: (tab: TabInstance, branch: string) => void; scope: DragScope; hidden?: boolean }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const childRefs = useRef<(HTMLDivElement | null)[]>([]);
  /** 子节点是否折叠成条（与 children 对齐）—— 每次渲染刷新，drag 起始时快照。
   *  折叠条不参与分隔条拖动的 px 归一化（见 useSplitResize / sizesFromDomPx）。
   *  ⚠️ 悬停展开 / 钉住（hold）的折叠列此刻渲染的是正常面板（`0 1 X%`），
   *  不再是一条 48px 的条 —— 必须按参与节点算，否则拖它旁边的分隔条时
   *  applyDividerDelta 第一行就因 participates[A]=false 直接 return null（用户实测拖不动）。 */
  const collapsedFlagsRef = useRef<boolean[]>([]);
  collapsedFlagsRef.current = node.children.map(
    (c) => getVis(c) === "collapsed" && !isChildHoverOpened(c),
  );
  /** 折叠包装列的悬停计时器（每个子列一个）—— 与组内的 hoverTimer 同一套 300ms 语义 */
  const colHoverTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  useCollapseAnimation(node, childRefs);
  const isHoriz = node.direction === "horizontal";

  childRefs.current = node.children.map((_, i) => childRefs.current[i] ?? null);

  useEffect(() => {
    const timers = colHoverTimers.current;
    return () => { timers.forEach(clearTimeout); timers.clear(); };
  }, []);

  return (
    <div
      ref={containerRef}
      style={{
        ...SPLIT_CONTAINER,
        // 折叠的包装列：子树保持挂载（展开时同一批 DOM 节点直接回来，不重建）
        ...(hidden ? { display: "none" } : null),
        flexDirection: isHoriz ? "row" : "column",
      }}
    >
      {(() => {
      const anyCollapsed = node.children.some(c => getVis(c) === "collapsed");
      const absorb = computeAbsorb(node);
      // Normalize visible sizes to 100% when some children are hidden
      const visibleTotal = node.children.reduce((sum, c, i) =>
        getVis(c) !== "hidden" ? sum + node.sizes[i] : sum, 0
      );
      return node.children.map((child, i) => {
        const size = node.sizes[i];
        const isLast = i === node.children.length - 1;
        const vis = getVis(child);
        const collapsed = vis === "collapsed";
        /**
         * 这个 collapsed 子节点此刻是否被**悬停展开**。
         *
         * 悬停展开必须连外层 wrapper 的尺寸一起还给它 —— 否则 wrapper 仍是
         * `flex: 0 0 auto`（折叠列尺寸），内部 `flex: 1` 会把内容撑满整块
         * （用户实测：「展开占了整个子面板的所有高度」）。
         *
         * 尺寸取**布局里分配给它的比例**（normPct）＝「正常非收缩态的大小」。
         *
         * 两种被展开的对象：
         *  · 组本身（tabs 组、直接挂在 split 下的 activity 组）
         *  · **折叠的包装列**——activity 侧边栏折叠时会连带收起外层列，此时悬停
         *    命中的是列上的 CollapsedColumnBar，组藏在 display:none 里。列上挂
         *    监听、用组 id 驱动（hoverExpandTargetId）。
         */
        const hoverTargetId = collapsed && child.type === "split" ? hoverExpandTargetId(child) : null;
        // 与 useCollapseAnimation 的签名共用同一判定（isChildHoverOpened）
        const hoverOpened = collapsed && isChildHoverOpened(child);

        if (vis === "hidden") return null;

        const nextSize = node.sizes[i + 1] ?? 0;
        // 折叠组后面仍渲染分隔条（可拖），不再因 collapsed 隐藏——否则折叠后兄弟面板
        // 在该 split 内失去唯一可拖手柄（如 sidebar-left 折叠后快捷提示无法调整）。
        // 隐藏(display:none)由上方 vis==="hidden" return null 处理。
        const showDivider = !isLast && size > 0 && nextSize > 0;
        const normPct = visibleTotal > 0 ? (size / visibleTotal * 100) : size;
        // 只剩折叠条的 split（布局调整后常见）→ 按内容收缩，回收它占着的高度/宽度
        const stripOnly = !collapsed && child.type === "split" && isStripOnly(child);

        /** 折叠包装列的悬停监听：条上 300ms 触发；移开走延时 + 交互阻塞（同组内语义） */
        const colHoverHandlers = hoverTargetId
          ? {
              onMouseEnter: () => {
                // 指针回到列内 → 取消待执行的收回。
                // ⚠️ 只在**本列的悬停目标就是当前悬停展开的组**时取消 —— 鼠标扫过
                // 别的折叠列（不到 300ms 不会展开）不该把那个组的收回计时器清掉，
                // 否则它永远卡在展开态（2026-12-18 自省修复）。
                if (getHoverOpenGroupId() === hoverTargetId) cancelHoverCollapse();
                const timers = colHoverTimers.current;
                const prev = timers.get((child as SplitNode).id);
                if (prev) clearTimeout(prev);
                if (isHoverExpandSuppressed(hoverTargetId)) return;
                timers.set((child as SplitNode).id, setTimeout(() => {
                  timers.delete((child as SplitNode).id);
                  setHoverOpenGroup(hoverTargetId);
                }, HOVER_EXPAND_DELAY_MS));
              },
              onMouseLeave: () => {
                const timers = colHoverTimers.current;
                const prev = timers.get((child as SplitNode).id);
                if (prev) { clearTimeout(prev); timers.delete((child as SplitNode).id); }
                clearHoverSuppression(hoverTargetId);
                if (getHoverOpenGroupId() === hoverTargetId) {
                  // 延后收回（1.5s 宽限 + 菜单/对话框/焦点在组内则继续等）——
                  // 侧边栏的标签/内容就在这列里，右键菜单和「编辑消息」弹窗都从这弹出。
                  scheduleHoverCollapse(hoverTargetId, childRefs.current[i]);
                }
              },
            }
          : {};

        return (
          <React.Fragment key={child.type === "group" ? child.id : (child as SplitNode).id}>
            <div
              ref={(el) => { childRefs.current[i] = el; }}
              {...colHoverHandlers}
              style={size <= 0 && !(collapsed && !hoverOpened) && !stripOnly
                ? { display: "none" }
                : (collapsed && !hoverOpened) || stripOnly
                ? { flex: "0 0 auto", overflow: "hidden", display: "flex" }
                : ({
                        // 折叠收回的空间只由**相邻**兄弟吸收（absorb 见上）。
                        flex: anyCollapsed && absorb[i] > 0
                          ? `${absorb[i].toFixed(1)} 1 ${normPct.toFixed(1)}%`
                          : `0 1 ${normPct.toFixed(1)}%`,
                        overflow: "hidden",
                        display: "flex",
                        minWidth: 0,
                        minHeight: 0,
                      })
              }
            >
              {/* 折叠的包装列(内部切割产生): 整列收成 activity 图标条 —— 不能
                  落到 LayoutNodeView 的可见分支(它会按正常 split 铺开, 宽度收不回来)。
                  但子树**照样挂载**（display:none）：展开时同一批 DOM/组件直接回来，
                  插件面板不重载。图标条只是盖在它上面的替身。
                  悬停展开时不渲染替身，直接露出子树。 */}
              {collapsed && child.type === "split" && !hoverOpened && (
                <CollapsedColumnBar split={child} scope={scope} parentDir={node.direction} />
              )}
              <LayoutNodeView node={child} probe={probe} scope={scope}
                hidden={collapsed && child.type === "split" && !hoverOpened} />
            </div>
            {showDivider && (
              <ResizeDivider
                splitId={node.id}
                dividerIndex={i}
                containerRef={containerRef}
                direction={node.direction}
                childRefs={childRefs}
                collapsedFlagsRef={collapsedFlagsRef}
              />
            )}
          </React.Fragment>
        );
      });
      })()}
    </div>
  );
}

// ── 分割线 ──

function ResizeDivider({
  splitId,
  dividerIndex,
  containerRef,
  direction,
  childRefs,
  collapsedFlagsRef,
}: {
  splitId: string;
  dividerIndex: number;
  containerRef: React.RefObject<HTMLDivElement | null>;
  direction: "horizontal" | "vertical";
  childRefs: React.MutableRefObject<(HTMLDivElement | null)[]>;
  collapsedFlagsRef: React.MutableRefObject<boolean[]>;
}) {
  const resize = useSplitResize(splitId, dividerIndex, containerRef, direction, childRefs, collapsedFlagsRef);
  const isHoriz = direction === "horizontal";

  return (
    <div
      className={"lm-divider " + (isHoriz ? "v" : "h")}
      style={{ zIndex: 10 }}
      {...resize}
    >
      <span className="lm-line" />
      <span className="lm-grip">{isHoriz ? <ChevronsLeftRight size={12} /> : <ChevronsUpDown size={12} />}</span>
    </div>
  );
}

// ── 拖拽状态（模块级，5px 阈值 + 全局 mousemove 启动） ──

interface DragState {
  active: boolean;
  sourceGroupId: string;
  sourceFloatingId: string | null; // 从浮窗拖拽时的浮窗 id
  tab: TabInstance | null;
  ghostEl: HTMLDivElement | null;
  startX: number;
  startY: number;
  compoundParentId: string | null; // 复合组子标签拖拽时的父 tab id
  /** 拖拽来源作用域（Ticket 5）：外层根或某标签的内部布局根。
   *  null = 不是从布局树发起的拖拽（如浮窗→树），作用域过滤一律放行。 */
  sourceScope: DragScope | null;
}
const DRAG_THRESHOLD = 5;
const dragState: DragState = { active: false, sourceGroupId: "", sourceFloatingId: null, tab: null, ghostEl: null, startX: 0, startY: 0, compoundParentId: null, sourceScope: null };

// 拖拽状态订阅（供 LayoutRenderer 响应 hiddenDuringDrag）
const dragStateListeners = new Set<() => void>();
function notifyDragStateChange() { dragStateListeners.forEach(fn => fn()); }
export function subscribeDragState(fn: () => void) { dragStateListeners.add(fn); return () => { dragStateListeners.delete(fn); }; }

export function prepareDrag(groupId: string, tab: TabInstance, x: number, y: number, compoundParentId?: string, sourceFloatingId?: string) {
  dragDidStart = false;
  dragState.sourceGroupId = groupId;
  // 票 66（Batch 31）：split 根 `tab.floats` 的标签条由 `TabGroupView` 渲染（经 `LayoutNodeView`），
  // 调用方不带 `sourceFloatingId`；而 `findOwnerOfInnerGroupAnyRoot`（票 42 起）把 `tab.floats` 的组
  // 也归到宿主标签 → `sourceScope = tabScope(宿主)` → 拖到主树被 same-scope 拒绝。
  // 与 group 根 float（`FloatingPanelView` 传 `panel.id` → `sourceScope = null` 一律放行）对齐：
  // 来源组位于某标签的 `tab.floats` 里 → 按浮窗来源处理。`tab.layout` 里的组不受影响（helper 只查 floats）。
  let srcFloatingId = sourceFloatingId ?? null;
  if (!srcFloatingId) srcFloatingId = findTabFloatIdOfGroup(groupId);
  dragState.sourceFloatingId = srcFloatingId;
  dragState.tab = tab;
  dragState.startX = x;
  dragState.startY = y;
  dragState.compoundParentId = compoundParentId ?? null;
  // 来源作用域由**源组属于哪棵树**反查 —— 不能读渲染栈（子先于父入栈、
  // 隐藏的挂载层也会入栈，栈顶恒为 root，两个方向的跨层都会被判反）。
  const owner = srcFloatingId ? null : findOwnerOfInnerGroupAnyRoot(groupId);
  dragState.sourceScope = resolveSourceScope(owner?.tabId ?? null, !!srcFloatingId);
}

let dragDidStart = false; // onClick 用，防止拖拽误触发 tab 切换
const dragDisabledElements: HTMLElement[] = []; // 拖拽时暂禁用的元素，endDrag 时精确恢复

function startDragIfMoved(x: number, y: number) {
  if (dragState.active) return;
  if (!dragState.tab) return;
  const dx = Math.abs(x - dragState.startX);
  const dy = Math.abs(y - dragState.startY);
  if (dx < DRAG_THRESHOLD && dy < DRAG_THRESHOLD) return;
  dragState.active = true;
  dragDidStart = true;
  notifyDragStateChange();

  // 全局禁用选中 + 交互
  const root = document.getElementById("root");
  if (root) {
    root.style.userSelect = "none";
    const panels = root.querySelectorAll('[style*="overflow: auto"]');
    panels.forEach((el) => {
      (el as HTMLElement).style.pointerEvents = "none";
      dragDisabledElements.push(el as HTMLElement);
    });
    // 也禁用浮窗 pointer-events，让 elementFromPoint 穿透
    const floatings = document.querySelectorAll('[data-floating-id]');
    floatings.forEach((el) => {
      (el as HTMLElement).style.pointerEvents = "none";
      dragDisabledElements.push(el as HTMLElement);
    });
  }
  const ghost = document.createElement("div");
  ghost.style.cssText =
    "position:fixed;z-index:99999;pointer-events:none;" +
    "background:var(--accent);color:var(--fg-inverse);padding:4px 12px;border-radius:4px;" +
    "font-size:13px;font-family:var(--font-sans);white-space:nowrap;";
  ghost.textContent = dragState.tab!.title;
  ghost.style.left = x + 10 + "px";
  ghost.style.top = y - 20 + "px";
  document.body.appendChild(ghost);
  dragState.ghostEl = ghost;
}

function endDrag() {
  const wasActive = dragState.active;
  dragState.active = false;
  dragState.sourceGroupId = "";
  dragState.sourceFloatingId = null;
  dragState.tab = null;
  dragState.startX = 0;
  dragState.startY = 0;
  dragState.compoundParentId = null;
  dragState.sourceScope = null;
  setScopeRejected(false);
  if (dragState.ghostEl) {
    dragState.ghostEl.remove();
    dragState.ghostEl = null;
  }
  if (!wasActive) return false;
  notifyDragStateChange();
  // 恢复交互（精确恢复被禁用的元素，不用字符串匹配）
  const root = document.getElementById("root");
  if (root) {
    root.style.userSelect = "";
  }
  dragDisabledElements.forEach((el) => { el.style.pointerEvents = ""; });
  dragDisabledElements.length = 0;
  return true;
}

// ═══════════════════════════════════════════════════════════
// 统一 DropTarget 系统 — 单次 compute → 单一结果 → 视觉+执行
// ═══════════════════════════════════════════════════════════

type DropTarget =
  | { kind: "root-edge"; side: "left" | "right" | "top" | "bottom" }
  | { kind: "group"; groupId: string; zone: ZoneType; targetTabId?: string; reorderBeforeTabId?: string; isReorder?: boolean; compoundBar?: boolean }
  | null;

/** 折叠条悬停展开的延时 —— 防抖动（鼠标划过不该触发展开）。 */
export const HOVER_EXPAND_DELAY_MS = 300;

/**
 * 悬停展开收起的宽限期（用户要求 2026-12-17）。
 *
 * 指针离开组后等这么久才真正收回 —— 给「移到组外弹出的菜单 / 对话框」留反应时间。
 * 期间指针回到组内立即取消；**交互阻塞**（见 `hoverCollapseBlocked`）时继续等。
 */
export const HOVER_COLLAPSE_DELAY_MS = 1500;
/** 悬停收回被阻塞时，重新检查的间隔。 */
export const HOVER_COLLAPSE_RECHECK_MS = 500;

/**
 * 悬停收回前的「正在交互」阻塞判定。
 *
 * 用户实测（2026-12-17）：在悬停展开的会话面板里右键开菜单、或打开「编辑消息」
 * 对话框后，只要指针一离开组 DOM（菜单/对话框是 App 根或独立浮层，不在组 DOM 里），
 * 旧逻辑立即收回 → 对话跟着 `display:none` 消失。
 *
 * 三道判据（任何一条成立都推迟收回）：
 *  1. 右键菜单开着（`peekCtxMenu()` 非空 —— 菜单是 App 根渲染的，不在组的 DOM 里，
 *     不能靠「指针是否在组内」判断）；
 *  2. 有模态对话框开着（`[data-modal-root]` 元素存在 —— 各对话框根节点统一打的标记）；
 *  3. 焦点仍在组的 DOM 里（输入框 / 弹层里的表单）；
 *  4. 正在拖分隔条（用户实测：悬停展开的侧栏，指针移到分隔条上就 mouseleave，
 *     1.5s 后自己收起 → 拖到一半被收回打断）。
 */
export function hoverCollapseBlocked(groupEl: Element | null): boolean {
  if (typeof document === "undefined") return false;
  if (peekCtxMenu() !== null) return true;
  if (document.querySelector("[data-modal-root]")) return true;
  if (dividerDragActive) return true;
  return !!groupEl && groupEl.contains(document.activeElement);
}

/**
 * 悬停展开的收回器：指针离开组后**延时** `HOVER_COLLAPSE_DELAY_MS` 再收，
 * 期间有交互阻塞就继续等（每 `HOVER_COLLAPSE_RECHECK_MS` 重查）。
 *
 * 替代旧逻辑里「mouseleave 立即 `setHoverOpenGroup(null)`」—— 立即收把自己弹出
 * 的菜单/对话框全连坐了。返回 `cancel()` 供「指针回到组内 / 钉住 / 手动点收」
 * 取消等待。
 *
 * 模块级单例：同一时刻只有一个悬停展开的组（`hoverOpenGroupId`）。
 */
let hoverCollapseTimer: ReturnType<typeof setTimeout> | null = null;

export function cancelHoverCollapse() {
  if (hoverCollapseTimer !== null) {
    clearTimeout(hoverCollapseTimer);
    hoverCollapseTimer = null;
  }
}

/** 给某个组安排一次（延时的）悬停收回；`groupId` 已变化/不再展开时自然 no-op。 */
export function scheduleHoverCollapse(groupId: string, groupEl: Element | null): void {
  cancelHoverCollapse();
  let wasBlocked = false;
  const tick = () => {
    // 已被别的组接管 / 已被钉住 / 已收 → 结束
    if (getHoverOpenGroupId() !== groupId) { hoverCollapseTimer = null; return; }
    if (isGroupHeldOpen(groupId)) { hoverCollapseTimer = null; return; }
    if (hoverCollapseBlocked(groupEl)) {
      // 正在交互（菜单/对话框开着/焦点在组内）→ 继续等，每 500ms 重查
      wasBlocked = true;
      hoverCollapseTimer = setTimeout(tick, HOVER_COLLAPSE_RECHECK_MS);
      return;
    }
    if (wasBlocked) {
      // 交互刚结束 → 重新给一个**完整**宽限期（「关掉菜单 1.5 秒后收回」）
      wasBlocked = false;
      hoverCollapseTimer = setTimeout(tick, HOVER_COLLAPSE_DELAY_MS);
      return;
    }
    hoverCollapseTimer = null;
    setHoverOpenGroup(null);
  };
  hoverCollapseTimer = setTimeout(tick, HOVER_COLLAPSE_DELAY_MS);
}

/**
 * 当前正被「悬停展开」的组 id（同一时刻至多一个）。
 *
 * 必须是**模块级**而不是 TabGroupView 的局部 state：悬停展开时，除了组内部
 * 要渲染成展开态，**外层 SplitView 的 wrapper 也要把尺寸还给它** ——
 * 否则 wrapper 仍是 `flex: 0 0 auto`（折叠列的尺寸），而组内部 `flex: 1`
 * 去撑，结果内容撑满整块（用户实测：「展开占了整个子面板的所有高度」）。
 */
let hoverOpenGroupId: string | null = null;
let hoverOpenListeners: (() => void)[] = [];

export function getHoverOpenGroupId(): string | null {
  return hoverOpenGroupId;
}

export function subscribeHoverOpen(fn: () => void) {
  hoverOpenListeners.push(fn);
  return () => { hoverOpenListeners = hoverOpenListeners.filter((l) => l !== fn); };
}

/** 设置悬停展开的组（null = 全部收起）。测试导出以便直接驱动。 */
export function setHoverOpenGroup(id: string | null) {
  if (id !== null) cancelHoverCollapse(); // 重新打开 / 换了组 → 旧的收回计时作废
  if (hoverOpenGroupId === id) return;
  hoverOpenGroupId = id;
  hoverOpenListeners.forEach((fn) => fn());
}

/**
 * 「刚被用户显式收起」的组 —— 抑制它的悬停预览，直到鼠标真正离开。
 *
 * 场景：悬停展开的条上点图标要收起（或点折叠按钮）。收起后条还在鼠标底下，
 * 元素结构变了（展开树 ↔ 折叠树），浏览器可能对新元素补发 mouseover →
 * onMouseEnter 重新计时 → 300ms 后又自己弹开。表现就是「点了不收回」。
 * 记下这个组，onMouseEnter 直接跳过；onMouseLeave 时清掉。
 */
let hoverSuppressedGroupId: string | null = null;
export function isHoverExpandSuppressed(id: string): boolean {
  return hoverSuppressedGroupId === id;
}
export function suppressHoverExpand(id: string) {
  hoverSuppressedGroupId = id;
}
export function clearHoverSuppression(id: string) {
  if (hoverSuppressedGroupId === id) hoverSuppressedGroupId = null;
}

/**
 * 「hold」——开了悬停展开的组，被用户**钉住**或**焦点在组内**时，鼠标移开也不收回。
 *
 * 两个来源：
 *  · 点击钉住（用户要求）：悬停预览中或折叠条上点图标 = 暂时钉住；再点活动图标取消。
 *  · 焦点在组内：正在输入框里打字（含输入法组合中）时绝不收回 —— 否则
 *    「我还在输入呢就自己收缩了」。
 *
 * 与 hoverOpen 分开：hoverOpen 是瞬时预览（移开即清），hold 必须由显式动作解除。
 * 变化要通知渲染方（SplitView 的 wrapper 尺寸也依赖它）。
 */
let hoverPinnedGroupId: string | null = null;
let hoverFocusGroupId: string | null = null;

export function getHoverPinnedGroupId(): string | null {
  return hoverPinnedGroupId;
}
export function setHoverPinnedGroup(id: string | null) {
  if (hoverPinnedGroupId === id) return;
  hoverPinnedGroupId = id;
  hoverOpenListeners.forEach((fn) => fn());
}
export function getHoverFocusGroupId(): string | null {
  return hoverFocusGroupId;
}
export function setHoverFocusGroup(id: string | null) {
  if (hoverFocusGroupId === id) return;
  hoverFocusGroupId = id;
  hoverOpenListeners.forEach((fn) => fn());
}
/** 这个组此刻是否被 hold（钉住、或焦点保持着悬停预览）→ 应按展开态渲染 */
export function isGroupHeldOpen(id: string): boolean {
  if (hoverPinnedGroupId === id) return true;
  // 焦点保持**只对悬停展开生效** —— 它防的是「鼠标移开时把正在输入的面板收走」。
  // 数据更新引起的自动展开由 5 秒定时器负责收回，不能被焦点冻住
  //（用户实测：插入文字 → 输入框获得焦点 → 面板再也不收，Toast 承诺的 5 秒落空）。
  return hoverFocusGroupId === id && getHoverOpenGroupId() === id;
}

const lastMousePos = { x: 0, y: 0 };
let currentTarget: DropTarget = null;

/**
 * 本轮 compute 是否「因为作用域被拒、且没有别的可接受落点」。
 *
 * 两个用途：
 *  1. 视觉反馈 —— 悬停在禁投区域时给「跨层被禁用」的提示，而不是静默无反应；
 *  2. executeDrop —— **被拒区域松手不能变成开浮窗**（见那里的注释）。
 */
let scopeRejected = false;
let scopeRejectedListeners: (() => void)[] = [];

function setScopeRejected(v: boolean) {
  if (scopeRejected === v) return;
  scopeRejected = v;
  scopeRejectedListeners.forEach((fn) => fn());
}

export function subscribeScopeRejected(fn: () => void) {
  scopeRejectedListeners.push(fn);
  return () => { scopeRejectedListeners = scopeRejectedListeners.filter((l) => l !== fn); };
}

export function getScopeRejected(): boolean {
  return scopeRejected;
}
let targetListeners: (() => void)[] = [];
let layoutRef: { current: HTMLDivElement | null } = { current: null };

// ── 边界拖放后的目标组高亮 ──
//
// 「拖到左边界 = 移进左侧边栏」是对的语义（用户确认），但结果太隐蔽：
// 面板从原处消失、只变成侧边栏里一个 36px 图标，看着像什么都没发生。
// 这里让目标组在一次拖放后**短暂高亮**，配合状态栏提示，明确「东西去哪了」。

let flashGroupId: string | null = null;
let flashTimer: ReturnType<typeof setTimeout> | null = null;
let flashListeners: (() => void)[] = [];

export function getFlashGroupId(): string | null {
  return flashGroupId;
}

function subscribeFlash(fn: () => void) {
  flashListeners.push(fn);
  return () => { flashListeners = flashListeners.filter((l) => l !== fn); };
}

function flashGroup(id: string) {
  flashGroupId = id;
  flashListeners.forEach((fn) => fn());
  if (flashTimer) clearTimeout(flashTimer);
  flashTimer = setTimeout(() => {
    flashGroupId = null;
    flashListeners.forEach((fn) => fn());
  }, 1400);
}

function subscribeTarget(fn: () => void) {
  targetListeners.push(fn);
  return () => { targetListeners = targetListeners.filter(l => l !== fn); };
}

function setDropTarget(t: DropTarget) {
  if (t === null && currentTarget === null) return;
  if (t !== null && currentTarget !== null &&
      t.kind === currentTarget.kind &&
      (t.kind === "root-edge" ? t.side === (currentTarget as any).side
       : t.groupId === (currentTarget as any).groupId && t.zone === (currentTarget as any).zone && t.targetTabId === (currentTarget as any).targetTabId && t.reorderBeforeTabId === (currentTarget as any).reorderBeforeTabId && t.isReorder === (currentTarget as any).isReorder && t.compoundBar === (currentTarget as any).compoundBar)) return;
  currentTarget = t;
  targetListeners.forEach(fn => fn());
}

// 注册项上的 `scope` 是**附加标注**（Ticket 5）：注册/注销逻辑不变，只在
// computeDropTarget 的候选筛选阶段用 shouldAcceptTarget 裁决是否接受。

interface IconTarget { getRect: () => DOMRect | null; groupId: string; tabId: string; scope: DragScope; }
const iconTargets: IconTarget[] = [];
function registerIconTarget(t: IconTarget) { iconTargets.push(t); return () => { const i = iconTargets.indexOf(t); if (i >= 0) iconTargets.splice(i, 1); }; }

interface ReorderTarget { getRect: () => DOMRect | null; groupId: string; beforeTabId: string | null; scope: DragScope; }
const reorderTargets: ReorderTarget[] = [];
function registerReorderTarget(t: ReorderTarget) { reorderTargets.push(t); return () => { const i = reorderTargets.indexOf(t); if (i >= 0) reorderTargets.splice(i, 1); }; }

// ── group 注册（供 compute 遍历）──

interface GroupReg {
  getRect: () => DOMRect | null;
  tabStyle: string | undefined;
  getFilterCtx: () => ZoneFilterCtx;
  /** 本组所属作用域（外层根 / 某标签内部布局根）。 */
  scope: DragScope;
}

const groupRegs = new Map<string, GroupReg>();

function registerGroup(id: string, reg: GroupReg) {
  groupRegs.set(id, reg);
  return () => { groupRegs.delete(id); };
}

// ── root-edge 指示器判定 ──

export { ROOT_EDGE_GROUPS } from "../stores/layoutAnchors";

/**
 * 是否落在窗口四边的「拖到这里拆分整个窗口」区域。
 *
 * 原实现只在**正中 40px**（±20）判定 —— 用户实测「面板拖到四个边界怎么也没法
 * 触发」，因为要精确命中那个小徽章。改为**中间 30% 跨度**都算：
 *  · 1920 宽的窗口，顶部/底部可触发宽度 ≈ 576px（原 40px）
 *  · 左右边界同理按高度 30%
 * 仍不铺满整条边 —— 组的标签条两端要留给「拖到组边缘拆出面板」，不能全被抢走。
 */
function isOverRootIndicator(mx: number, my: number): "left" | "right" | "top" | "bottom" | null {
  const el = layoutRef.current;
  if (!el) return null;
  const rect = el.getBoundingClientRect();
  const badgeSize = 40, offset = 6, thick = offset + badgeSize;   // 46px 厚
  const spanX = (rect.width * 0.3) / 2;    // 水平方向：中心 ±15%
  const spanY = (rect.height * 0.3) / 2;   // 垂直方向：中心 ±15%
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;

  if (my >= rect.top && my <= rect.top + thick &&
      mx >= cx - spanX && mx <= cx + spanX) return "top";
  if (my <= rect.bottom && my >= rect.bottom - thick &&
      mx >= cx - spanX && mx <= cx + spanX) return "bottom";
  if (mx >= rect.left && mx <= rect.left + thick &&
      my >= cy - spanY && my <= cy + spanY) return "left";
  if (mx <= rect.right && mx >= rect.right - thick &&
      my >= cy - spanY && my <= cy + spanY) return "right";
  return null;
}

// ── 统一 compute（mousemove / mouseup 双调）──

/**
 * 统一 compute（mousemove / mouseup 双调）。
 *
 * 包一层「作用域被拒」的统计：只要有候选因作用域被跳过、且最终**没有**找到可接受的
 * 落点，就记 `scopeRejected = true` —— 供视觉反馈与 executeDrop（不能退化成开浮窗）。
 */
export function computeDropTarget(): DropTarget {
  let rejectedByScope = false;
  const accept = (scope: DragScope) => {
    const ok = shouldAcceptTarget(dragCrossScope.mode, dragState.sourceScope, scope);
    if (!ok) rejectedByScope = true;
    return ok;
  };
  const target = computeDropTargetWith(accept);
  setScopeRejected(rejectedByScope && target === null);
  return target;
}

function computeDropTargetWith(accept: (scope: DragScope) => boolean): DropTarget {
  const mx = lastMousePos.x, my = lastMousePos.y;

  // 1) root-edge（窗口四边落点属于外层根作用域）
  const indicator = isOverRootIndicator(mx, my);
  if (indicator && accept(ROOT_SCOPE)) return { kind: "root-edge", side: indicator };

  // 2) 排序把手（先几何、后作用域 —— 否则远处其它作用域的目标会污染 rejectedByScope）
  for (const rt of reorderTargets) {
    const r = rt.getRect();
    if (!(r && mx >= r.left && mx <= r.right && my >= r.top && my <= r.bottom)) continue;
    if (!accept(rt.scope)) continue;
    return { kind: "group", groupId: rt.groupId, zone: "bar", isReorder: true, reorderBeforeTabId: rt.beforeTabId ?? undefined };
  }

  // 3) 图标子目标
  for (const it of iconTargets) {
    const r = it.getRect();
    if (!(r && mx >= r.left && mx <= r.right && my >= r.top && my <= r.bottom)) continue;
    if (!accept(it.scope)) continue;
    return { kind: "group", groupId: it.groupId, zone: "bar", targetTabId: it.tabId };
  }

  // 4) 组命中：**按注册矩形取最内层**，不走 elementFromPoint。
  //
  // 拖拽开始时滚动容器会被置 pointer-events:none（防滚动面板挡住命中），而该属性
  // 会继承到后代 —— 内部布局整个嵌在外层标签的滚动内容区里，DOM 命中会直接穿透到
  // 外层组。按矩形命中不依赖样式，嵌套时面积最小者即内层。
  const el = document.elementFromPoint(mx, my);
  // 浮窗遮挡仍然要看 DOM（浮窗不在 groupRegs 里）：v1 不支持拖入浮窗
  if (el?.closest('[data-floating-id]')) return null;

  const candidates = [];
  for (const [gid, reg] of groupRegs) {
    const r = reg.getRect();
    if (!r) continue;
    candidates.push({ groupId: gid, scope: reg.scope, rect: { left: r.left, top: r.top, width: r.width, height: r.height } });
  }
  const hit = pickInnermostGroup({ x: mx, y: my }, candidates, accept);
  if (hit) {
    const reg = groupRegs.get(hit.groupId)!;
    // 4a) 复合 tab 栏 → bar zone（仅当 DOM 命中确实在该组的复合栏内；
    //     内部布局的复合栏因上述 pointer-events 不可命中，退化为几何 zone ——
    //     内部布局里的复合标签极少，先如实记录这一取舍）
    const hitGroupId = el?.closest('[data-compound-bar]')?.closest('[data-group-id]')?.getAttribute('data-group-id');
    if (hitGroupId === hit.groupId) {
      const filtered = filterZone("bar", reg.getFilterCtx());
      if (filtered) return { kind: "group", groupId: hit.groupId, zone: "bar", compoundBar: true };
    }
    // 4b) 几何 zone 检测
    const r = hit.rect;
    const xPct = (mx - r.left) / r.width * 100;
    const yPct = (my - r.top) / r.height * 100;
    const zone = detectZone(xPct, yPct, reg.tabStyle);
    const filtered = filterZone(zone, reg.getFilterCtx());
    if (filtered) return { kind: "group", groupId: hit.groupId, zone: filtered };
  }

  return null;
}

// ── 统一执行（mouseup 调用）──

/**
 * 没有落点时该怎么办 —— 纯函数，可单测。
 *
 * 三个分支的优先级不能换：
 *  1. **被作用域拒绝** → 保持原样（用户在往禁投区域放，什么都不该发生）
 *  2. 从浮窗拖来的 → 什么都不做（v1 不支持拖进浮窗，松手即放弃）
 *  3. 树里/浮窗里的标签拖到空白 → 开浮窗（这是「拖出去」的正常语义）
 */
export function decideDropWithoutTarget(opts: {
  scopeRejected: boolean;
  hasTab: boolean;
  fromFloating: boolean;
}): "keep-in-place" | "do-nothing" | "make-floating" {
  if (opts.scopeRejected) return "keep-in-place";
  if (!opts.hasTab || opts.fromFloating) return "do-nothing";
  return "make-floating";
}

function executeDrop(explicitTarget?: DropTarget) {
  const target = explicitTarget ?? currentTarget;
  const tab = dragState.tab;

  // ── null target ──
  if (!target) {
    const action = decideDropWithoutTarget({
      scopeRejected,
      hasTab: !!tab,
      fromFloating: !!dragState.sourceFloatingId,
    });
    // 被拒 / 无源标签：保持原样，**不能**落到下面的「创建浮窗」分支 ——
    // 用户是想放进内部布局、被默认规则挡住，凭空多出一个浮窗是最糟的结果。
    if (action !== "make-floating") {
      dragState.tab = null;
      return;
    }

    // 来源在**某个标签的内部布局**里 → 变成该标签的**内部浮窗**（不飞出标签范围）。
    // 这是内部浮窗的创建入口：把内部布局里的标签拖到空白处。
    const ownerTabId = dragState.sourceScope?.startsWith("tab:")
      ? dragState.sourceScope.slice("tab:".length)
      : null;
    // 票 80（Batch 38）：同 `LayoutChip.floatAction` —— 嵌套下回退 `findFloatHostOfInnerGroup`
    // （`findOuterGroupOfTabIdAnyRoot` 在嵌套宿主上返回 null → 旧实现落到「飞出全局」分支）。
    // `findFloatHostOfInnerGroup` 返回 `{ groupId, tabId }` → 归一成 `{ groupId, tab }`。
    const owner = (ownerTabId ? findOuterGroupOfTabIdAnyRoot(ownerTabId) : null)
      ?? (() => {
        const h = ownerTabId ? findFloatHostOfInnerGroup(ownerTabId) : null;
        if (!h) return null;
        const t = findGroupAnyRoot(h.groupId)?.tabs.find((x) => x.id === h.tabId);
        return t ? { groupId: h.groupId, tab: t } : null;
      })();
    const hostEl = ownerTabId
      ? (document.querySelector(`[data-tab-layout="${ownerTabId}"]`) as HTMLElement | null)
      : null;
    if (tab && owner && hostEl) {
      // 票 14：内部布局只剩 1 个标签时不能「拖到空白 → 变内部浮窗」——
      // 先判再建（`removeTab` 的保护在创建之后，建完再被拦 = 复制一份）。
      // compound 子标签的浮出不在本保护适用范围（走 removeChildFromCompound，不清空内部布局）。
      // 票 89（Batch 44）：判据与 store 的 `isLastInnerTab`（直接宿主浅计数）统一，
      // 不再用 `getInnerLayoutTabCount`（最外层布局含嵌套递归总数，嵌套下恒 > 1）。
      if (!dragState.compoundParentId) {
        if (isLastInnerTab(dragState.sourceGroupId, tab.id)) {
          addStatusMessage(t("layout.lastInnerTabBlocked"), "warn");
          dragState.tab = null;
          return;
        }
      }
      const r = hostEl.getBoundingClientRect();
      const newId = createTabFloatFromTab(
        owner.groupId, owner.tab.id, tab,
        { left: r.left, top: r.top, width: r.width, height: r.height },
        lastMousePos.x, lastMousePos.y,
      );
      if (newId) {
        // 从内部的组里摘掉（源组与宿主标签分开处理：compound 子标签走另一个分支）
        if (dragState.compoundParentId) {
          removeChildFromCompound(dragState.sourceGroupId, dragState.compoundParentId, tab.id);
        } else {
          removeTab(dragState.sourceGroupId, tab.id);
        }
        dragState.tab = null;
        return;
      }
    }

    if (tab && !dragState.sourceFloatingId) {
      if (dragState.compoundParentId) {
        removeChildFromCompound(dragState.sourceGroupId, dragState.compoundParentId, tab.id);
      } else {
        removeTab(dragState.sourceGroupId, tab.id);
      }
      createFloatingFromTab(tab, lastMousePos.x - 300, lastMousePos.y - 50);
    }
    dragState.tab = null;
    return;
  }

  if (!tab) return;

  // 票 94（Batch 49）：有落点的跨组/边界路径都是「先建目标、再 cleanSource()」——
  // 内部布局只剩这一个标签时 removeTab 被 isLastInnerTab 拦，目标已建好 → 复制一份。
  // 先判后建：目标「离开源组」直接拦下（同组 bar reorder / 同组 content 不动源组 → 不拦）。
  if (!dragState.sourceFloatingId && !dragState.compoundParentId && isLastInnerTab(dragState.sourceGroupId, tab.id)) {
    const leavesSource = target.kind === "root-edge"
      || target.groupId !== dragState.sourceGroupId
      || target.zone.startsWith("edge-");
    if (leavesSource) {
      addStatusMessage(t("layout.lastInnerTabBlocked"), "warn");
      dragState.tab = null;
      return;
    }
  }

  // ── cleanSource: 区分 tree 和 floating 源 ──
  const cleanSource = () => {
    if (dragState.sourceFloatingId) {
      if (dragState.compoundParentId) {
        removeChildFromFloatingTab(dragState.sourceFloatingId, dragState.compoundParentId, tab.id);
      } else {
        removeTabFromFloating(dragState.sourceFloatingId, tab.id);
      }
    } else {
      if (dragState.compoundParentId) {
        removeChildFromCompound(dragState.sourceGroupId, dragState.compoundParentId, tab.id);
      } else {
        removeTab(dragState.sourceGroupId, tab.id);
      }
    }
  };
  const newTab = () => ({
    ...tab,
    id: `${tab.panelId}-${crypto.randomUUID().slice(0, 8)}`,
    icon: tab.icon ?? getPanel(tab.panelId)?.icon ?? "default",
    children: tab.children ? tab.children.map((c) => ({ ...c })) : undefined,
  });

  if (target.kind === "root-edge") {
    // 票 23：锚点组可能不在树里（chat 预设没有 chat-messages-group）——
    // 必须解析到实际存在的组；解析不到（空树）就保持原样，绝不能 addTab 静默失败后
    // 还 cleanSource 把标签删掉。
    const gid = resolveRootEdgeGroup(target.side);
    if (!gid) { dragState.tab = null; return; }
    ensureGroupVisible(gid);
    addTab(gid, newTab());
    cleanSource();
    dragState.tab = null;
    // 语义是「移进那片区域」，但目标常是图标栏 —— 不提示的话看着像什么都没发生
    flashGroup(gid);
    // 必须用 success（info 级别只进历史日志、不弹 Toast，用户看不到）
    addStatusMessage(
      t("layout.movedToRegion", {
        panel: tab.title,
        region: t(`layout.region.${target.side}`),
      }),
      "success",
    );
    return;
  }

  const { groupId, zone } = target;
  // floating source 永远不能是 sameGroup
  const sameGroup = !dragState.sourceFloatingId && dragState.sourceGroupId === groupId;

  if (zone === "bar") {
    if (sameGroup) {
      if (target.isReorder && dragState.compoundParentId) {
        moveChild(groupId, dragState.compoundParentId, tab.id, target.reorderBeforeTabId ?? null);
      }
      else if (dragState.compoundParentId && target.targetTabId && target.targetTabId !== dragState.compoundParentId) {
        moveChildBetweenTabs(groupId, dragState.compoundParentId, tab.id, target.targetTabId);
      }
      else if (dragState.compoundParentId) { cleanSource(); }
      else if (target.isReorder) {
        moveTab(groupId, tab.id, target.reorderBeforeTabId ?? null);
      }
      else if (target.targetTabId && target.targetTabId !== tab.id) {
        mergeIntoTab(groupId, target.targetTabId, dragState.sourceGroupId, tab.id);
      }
    } else {
      addTab(groupId, newTab());
      cleanSource();
    }
    dragState.tab = null;
    return;
  }
  if (zone === "content") {
    if (sameGroup) {
      if (dragState.compoundParentId) {
        cleanSource();
      } else {
        const liveActiveTabId = findGroupAnyRoot(groupId)?.activeTabId;
        if (tab.id !== (liveActiveTabId ?? "") && liveActiveTabId) {
          mergeIntoTab(groupId, liveActiveTabId, dragState.sourceGroupId, tab.id);
        }
      }
    } else {
      addTab(groupId, newTab());
      cleanSource();
    }
    dragState.tab = null;
    return;
  }
  if (zone.startsWith("edge-")) {
    if (sameGroup) { dragState.tab = null; return; }
    const side = zone.replace("edge-", "") as "left" | "right" | "top" | "bottom";
    splitGroup(groupId, side, newTab());
    cleanSource();
    dragState.tab = null;
    return;
  }
}

// 全局 mousemove / mouseup（挂载一次）
let globalListenersInstalled = false;
export function ensureGlobalDragListeners() {
  if (globalListenersInstalled) return;
  globalListenersInstalled = true;
  document.addEventListener("mousemove", (e) => {
    lastMousePos.x = e.clientX;
    lastMousePos.y = e.clientY;
    startDragIfMoved(e.clientX, e.clientY);
    if (dragState.active) {
      if (dragState.ghostEl) {
        dragState.ghostEl.style.left = e.clientX + 10 + "px";
        dragState.ghostEl.style.top = e.clientY - 20 + "px";
      }
      setDropTarget(computeDropTarget());
    }
  });
  document.addEventListener("mouseup", (e) => {
    if (!dragState.active) { endDrag(); return; }
    lastMousePos.x = e.clientX;
    lastMousePos.y = e.clientY;
    const finalTarget = computeDropTarget();
    setDropTarget(finalTarget);
    executeDrop(finalTarget);
    const wasDrag = endDrag();
    if (wasDrag) setDropTarget(null);
  });
}


// ═══════════════════════════════════════════════════════════
// Zone 系统 — 位置 → Zone 类型 → 视觉 / 动作 三层解耦
// ═══════════════════════════════════════════════════════════

/** Zone 类型：对鼠标位置区域的语义描述，不与具体动作绑定 */
type ZoneType = "bar" | "content" | "edge-left" | "edge-right" | "edge-top" | "edge-bottom";

const EDGE = 3;

// ── Layer 1: Zone 检测规则（按 GroupStyle 分组，优先级从上到下）──

interface ZoneRule {
  zone: ZoneType;
  /** xPct / yPct 为鼠标在容器内的百分比位置 */
  match: (xPct: number, yPct: number) => boolean;
}

const ZONE_RULES: Record<string, ZoneRule[]> = {
  tabs: [
    { zone: "edge-top",    match: (_x, y) => y < EDGE },
    { zone: "bar",         match: (_x, y) => y < 10 },
    { zone: "edge-left",   match: (x, _y) => x < EDGE },
    { zone: "edge-right",  match: (x, _y) => x > 100 - EDGE },
    { zone: "edge-bottom", match: (_x, y) => y > 100 - EDGE },
    { zone: "content",     match: () => true },
  ],
  activity: [
    { zone: "bar",         match: (x, _y) => x < 12 },
    { zone: "edge-right",  match: (x, _y) => x > 100 - EDGE },
    { zone: "content",     match: () => true },
  ],
  "activity-right": [
    { zone: "bar",         match: (x, _y) => x > 88 },
    { zone: "edge-left",   match: (x, _y) => x < EDGE },
    { zone: "content",     match: () => true },
  ],
  "activity-bottom": [
    { zone: "bar",         match: (_x, y) => y < 10 },
    { zone: "edge-bottom", match: (_x, y) => y > 100 - EDGE },
    { zone: "content",     match: () => true },
  ],
};

/** 纯几何判定：位置 + 风格 → Zone */
function detectZone(xPct: number, yPct: number, tabStyle: string | undefined): ZoneType {
  const rules = ZONE_RULES[tabStyle ?? "tabs"] ?? ZONE_RULES.tabs;
  for (const rule of rules) {
    if (rule.match(xPct, yPct)) return rule.zone;
  }
  return "content";
}

// ── Layer 2: 上下文过滤（拖拽元信息滤掉无意义的 zone）──

interface ZoneFilterCtx {
  groupId: string;
  sourceGroupId: string;
  compoundParentId: string | null;
}

function filterZone(zone: ZoneType, ctx: ZoneFilterCtx): ZoneType | null {
  if (ctx.sourceGroupId !== ctx.groupId) return zone; // 跨组：全部允许

  const isCompoundChild = !!ctx.compoundParentId;

  // bar → 始终显示（合并自判由 executeDrop 处理）
  if (zone === "bar") { return zone; }

  // content → 始终显示（同组切换 tab / 复合子拆出由 executeDrop 处理）
  if (zone === "content") { return zone; }

  // edge-* → 同组不可拆分自己
  return null;
}

// ── Layer 3: 统一入口（位置 → 有效 zone）──

function resolveDropZone(
  rect: DOMRect,
  mx: number,
  my: number,
  tabStyle: string | undefined,
  filterCtx: ZoneFilterCtx,
): ZoneType | null {
  if (mx < rect.left || mx > rect.right || my < rect.top || my > rect.bottom) return null;
  const xPct = ((mx - rect.left) / rect.width) * 100;
  const yPct = ((my - rect.top) / rect.height) * 100;
  const zone = detectZone(xPct, yPct, tabStyle);
  return filterZone(zone, filterCtx);
}

// ── Layer 4: Zone → 视觉样式映射 ──

interface ZoneVisual {
  border?: { side: "left" | "right" | "top" | "bottom"; active: boolean };
  barHighlight?: boolean;
  contentOverlay?: boolean;
}

function getZoneVisual(zone: ZoneType | null): ZoneVisual {
  if (!zone) return {};
  return {
    border: zone.startsWith("edge-")
      ? { side: zone.replace("edge-", "") as "left" | "right" | "top" | "bottom", active: true }
      : undefined,
    barHighlight: zone === "bar",
    contentOverlay: zone === "content",
  };
}

// ── 排序把手（图标间的间隔条，专门触发排序）──

function ReorderHandle({ groupId, beforeTabId, isActive, direction, scope }: {
  groupId: string; beforeTabId: string | null; isActive: boolean; direction?: "horizontal" | "vertical";
  scope: DragScope;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const globalDrag = dragState.active;
  const isH = direction === "horizontal";

  useLayoutEffect(() => {
    const t: ReorderTarget = { getRect: () => ref.current?.getBoundingClientRect() ?? null, groupId, beforeTabId, scope };
    return registerReorderTarget(t);
  }, [groupId, beforeTabId, scope]);

  const dim = isActive ? 6 : globalDrag ? 3 : 2;
  const bg = isActive ? "var(--accent)" : globalDrag ? "rgba(0,122,204,0.2)" : "transparent";

  return (
    <div ref={ref} style={{
      width: isH ? dim : "100%",
      height: isH ? "100%" : dim,
      flexShrink: 0,
      backgroundColor: bg,
      borderRadius: 1.5,
      transition: "background-color 0.15s, width 0.15s, height 0.15s",
    }} />
  );
}

// ── Tauri 原生窗口 — 由 layoutStore 统一管理（移除 tab + 创建 TauriWindow + 生成窗口） ──

// ── 「标签自带布局」角标 ──

/**
 * 该标签是否应在标签条上显示「自带内部布局」角标。
 *
 * 纯函数、只认 `layout` 字段：**不要**改成「看起来是复合标签就不显示」之类的推断 ——
 * 判据要与渲染分支（resolveTabContentMode）一致：有 children → 复合；否则有 layout → 嵌套。
 * 复合标签的 panelId 为空、不会带 layout，两个分支天然不冲突。
 */
export function tabHasInnerLayout(tab: Pick<TabInstance, "layout" | "children">): boolean {
  // 判据与渲染分支共用一处：有 children → 复合；否则有 layout → 嵌套。
  // 不各写一份 `!!layout && !children` —— 将来加第三种形态时漏改一处就会不一致。
  return resolveTabContentMode(tab) === "nested";
}

/** 角标：图标右下角的小方块点。克制 —— 不占布局空间（绝对定位），不加动画。 */
function TabLayoutBadge() {
  return (
    <span
      data-tab-layout-badge=""
      aria-hidden="true"
      style={{
        position: "absolute", right: 2, bottom: 2,
        width: 5, height: 5, borderRadius: 1.5,
        backgroundColor: "var(--accent)", pointerEvents: "none",
      }}
    />
  );
}

// ── 右键菜单构建 ──

/** 标签右键菜单。导出供测试直接断言菜单数据（渲染细节不做单测）。 */
export function buildTabMenu(groupId: string, tab: TabInstance, compoundParentId?: string): ContextMenuItem[] {
  const group = findGroupAnyRoot(groupId);
  const tabCount = group?.tabs.length ?? 0;
  const isPinned = PINNED_GROUPS.has(groupId);
  const isCompoundChild = !!compoundParentId;

  // 内部布局相关项：只对外层标签出现。原标签被移进内部布局后 id 与外层相同，
  // 单看标签无法区分 —— findOuterTabRef 按「它所在的组是不是内部组」判定。
  const outerTab = isCompoundChild ? null : findOuterTabRef(groupId, tab.id);
  const tabInGroup = !!outerTab;
  const outerTabId = outerTab?.id ?? tab.id;
  const isCompound = (tab.children?.length ?? 0) > 0;
  const candidates = tabInGroup && !isCompound ? getTabLayoutCandidates(groupId, outerTabId) : [];
  const showLayoutMenu = tabInGroup && !isCompoundChild;
  const layoutMenuItems: ContextMenuItem[] = !showLayoutMenu ? [] : isCompound
    ? [{
        label: t("layout.newTabLayout"),
        // 复合标签已能显示多个面板 —— 互斥，子项全部禁用没有意义，直接禁用父项
        disabled: true,
        children: [{ label: t("layout.newTabLayout"), disabled: true }],
      }]
    : [
        {
          label: t("layout.newTabLayout"),
          // 子菜单两段：面板候选 + 空白布局四向（用户要求能先建空块再拖面板进来）
          children: [
            ...candidates.map((p) => ({
              label: p.title,
              action: () => createTabLayout(groupId, outerTabId, p.id),
            })),
            ...(candidates.length > 0 ? [{ separator: true }] : []),
            { label: t("layout.emptyLayoutRight"), action: () => createEmptyTabLayout(groupId, outerTabId, "right") },
            { label: t("layout.emptyLayoutBottom"), action: () => createEmptyTabLayout(groupId, outerTabId, "bottom") },
            { label: t("layout.emptyLayoutLeft"), action: () => createEmptyTabLayout(groupId, outerTabId, "left") },
            { label: t("layout.emptyLayoutTop"), action: () => createEmptyTabLayout(groupId, outerTabId, "top") },
          ],
        },
        ...(tab.layout
          ? [{ label: t("layout.dissolveTabLayout"), action: () => dissolveTabLayout(groupId, outerTabId) }]
          : []),
      ];

  // 内部布局里最后一个标签不能被关闭（否则内部布局变空）。
  // 内部布局的根可能直接是一个组（split 收起后），所以按「所属外层标签」统计。
  //
  // ⚠️ 保护只适用于**内部布局里的**标签（所在组是内层组 → `!tabInGroup`）。
  // 外层标签自己带内部布局时，`getInnerLayoutTabCount` 也会返回内层数量，
  // 但如果拿它来拦外层标签，就会出现「内部只剩 1 个标签 → 外层标签也关不掉」
  // （用户实测：关外层标签是整块拿掉，不该被拦）。
  // 票 89（Batch 44）：直接用 store 的 `isLastInnerTab`（直接宿主 layout 浅计数），
  // 不再用 `getInnerLayoutTabCount`（最外层布局含嵌套递归总数，嵌套下恒 > 1 → 菜单不 disabled）。
  const lastInnerTab = !tabInGroup && isLastInnerTab(groupId, tab.id);

  // 内部布局里的标签：额外给一个「浮到本标签内」。内部布局的 split 铺满内容区、
  // 没有空白处可拖，拖拽当入口等于没有 —— 菜单必须给一条明确的路。
  // （owner 是它所属的外层标签，浮窗挂在那里、跟着那个标签一起隐藏/恢复。）
  // 票 80（Batch 38）：嵌套 `tab.layout` 下用 `findFloatHostOfInnerGroup` —— 取链上真正
  // 能挂 `tab.floats` 的那层（`findOwnerOfInnerGroupAnyRoot` 的最近宿主可能是内部组，接不住
  // floats）；单层结果相同。
  // 票 82（Batch 39）：嵌套宿主 `ih` 现在 `tabInGroup=true`（`findOuterTabRef` 放宽），但它仍是
  // 内层标签、应能「浮到本标签内」→ 用 `isInnerGroupId(groupId)` 门控（tab.floats 里的组
  // `inside=false` 不出该项）。
  const owner = isInnerGroupId(groupId) ? findFloatHostOfInnerGroup(groupId) : null;
  // ⚠️ 「浮到本标签内」的语义是「从内部布局搬进浮窗」—— 内部布局只剩 1 个标签时
  // 搬走会让内部布局清空：`removeTab` 的「最后内部标签保护」会拦下它，但浮窗已经
  // 建好了 → 同一面板同时出现在内部布局和浮窗里（票 14：实测 floats=1 且 inner-a
  // tabs 仍 1）。所以「先判再建」：菜单项 disabled，action 里再兜底。
  // disabled 只是 UI 层的事，React 不会拦直接调用 action → 兜底必须留。
  const floatInsideItem: ContextMenuItem[] = owner && !isCompoundChild
    ? [{
        label: t("layout.floatInsideTab"),
        disabled: lastInnerTab,
        action: () => {
          // 兜底：disabled 拦不住直接调用 action；且菜单建好到点击之间布局可能变过
          // （用户又往内部布局里拖了一个标签）→ 点击时按此刻的树重新判。
          // 票 89（Batch 44）：判据与 store / 菜单 disabled 统一走 `isLastInnerTab`。
          if (isLastInnerTab(groupId, tab.id)) {
            addStatusMessage(t("layout.lastInnerTabBlocked"), "warn");
            return;
          }
          // 票 80：`floatTabInsideHost` 返回 null（宿主接不住 / 树变过）→ 给 warn、**不**删源标签
          // （旧实现无条件 removeTab → 标签凭空消失，实测 host.floats=0）。
          const id = floatTabInsideHost(owner.groupId, owner.tabId, tab);
          if (!id) {
            addStatusMessage(t("layout.floatInsideFailed"), "warn");
            return;
          }
          removeTab(groupId, tab.id);
        },
      }]
    : [];

  /**
   * 主面板 —— 标签的标题/图标跟谁。
   *
   * 用户实测：把「计划」拖进「消息」标签后，标签改名成「计划」，但外层才是主体。
   * 默认已改成「自己的面板」，这里给到显式选择：自身 / 跟随活动内层 / 指定某个内层。
   */
  const titleSourceCandidates = tab.layout ? listTitleSourceCandidates(tab) : [];

  // 「面板更新时自动展开」—— 组级开关，但入口放标签菜单里（用户要求）：
  // 它只对**支持发送 PANEL_UPDATED 的面板**有效，放在标签上能顺带说明「这是哪个面板」。
  const autoExpandOnUpdate = group?.autoExpandOnUpdate === true;
  const canAutoExpand = findParentSplitAnyRoot(groupId) !== null;
  const primaryPanelItems: ContextMenuItem[] = titleSourceCandidates.length > 1
    ? [{
        label: t("layout.primaryPanel"),
        children: titleSourceCandidates.map((c) => ({
          label:
            (c.kind === "self" ? (tab.titleSource ? "  " : "✓ ") : tab.titleSource === c.value ? "✓ " : "  ") +
            (c.kind === "active" ? t("layout.primaryActive") : c.label),
          action: () => setTabTitleSource(groupId, tab.id, c.value),
        })),
      }]
    : [];

  return [
    ...layoutMenuItems,
    ...primaryPanelItems,
    // switch：✓ 表示已开启（固定文案 + 勾选，与胶囊菜单同一套约定）
    ...(canAutoExpand
      ? [{
          label: (autoExpandOnUpdate ? "✓ " : "  ") + t("layout.autoExpandOnUpdate"),
          action: () => setGroupAutoExpandOnUpdate(groupId, !autoExpandOnUpdate),
        }]
      : []),
    ...floatInsideItem,
    // 更换图标 —— **只对图标是自动推导的标签出现**（带内部布局 / 复合子面板）。
    // 单面板标签的图标来自面板定义本身，改它没有意义（用户反馈）。
    ...(canOverrideIcon(tab)
      ? [{ label: t("layout.changeIcon"), action: () => openIconPicker(groupId, tab) }]
      : []),
    {
      label: t("layout.floatTab"),
      // 票 95（Batch 50）：内部布局最后标签不能「先建浮窗、再 removeTab（被拦）」→ 同一面板
      // 同时在浮窗和原组 = 复制（票 14 同款）。disabled 只是 UI 层，action 里再兜底。
      disabled: lastInnerTab,
      action: () => {
        if (lastInnerTab) {
          addStatusMessage(t("layout.lastInnerTabBlocked"), "warn");
          return;
        }
        if (isCompoundChild && compoundParentId) {
          removeChildFromCompound(groupId, compoundParentId, tab.id);
        } else {
          removeTab(groupId, tab.id);
        }
        createFloatingFromTab(tab);
      },
    },
    {
      label: t("layout.openInNewWindow"),
      // 票 95（Batch 50）：同「浮动标签」——内部布局最后标签时先建窗口、removeTab 被拦 = 复制。
      disabled: isCompoundChild || lastInnerTab,
      action: () => {
        if (lastInnerTab) {
          addStatusMessage(t("layout.lastInnerTabBlocked"), "warn");
          return;
        }
        if (isCompoundChild && compoundParentId) {
          removeChildFromCompound(groupId, compoundParentId, tab.id);
        } else {
          removeTab(groupId, tab.id);
        }
        createTauriWindowFromTab(tab);
      },
    },
    {
      label: t("layout.closeTab"),
      action: () => {
        if (isCompoundChild && compoundParentId) {
          removeChildFromCompound(groupId, compoundParentId, tab.id);
        } else {
          removeTab(groupId, tab.id);
        }
      },
      disabled: lastInnerTab || (isPinned && tabCount <= 1 && !isCompoundChild),
    },
  ];
}

/**
 * 布局操作胶囊的「更多」菜单 —— **只放组级/标签容器级动作**。
 *
 * 刻意**不含「更换图标」**：胶囊是组级操作（拖动/分割/浮动/关闭组/折叠），
 * 图标是标签级概念。放进来的话有两处说不通 ——
 *  · 组里多个标签时它改的是「当前活动标签」，用户不知道改的是谁；
 *  · 空组时它根本没有作用对象（用户实测直接问「布局还需要图标么？」）。
 * 换图标的入口在标签自己的右键菜单（buildTabMenu / buildCompoundGroupMenu）。
 */
/**
 * 布局胶囊的「更多」菜单。
 *
 * 分两段：
 *  · **组级设置** —— 折叠 / 标签栏横竖 / 单标签常显。
 *    一个布局块内部只有一条 bar（除非是内部子布局），这些设置天然属于「块」，
 *    放在胶囊里最合理（用户实测反馈：散在标签右键菜单里找不到、也没道理）。
 *  · 标签级动作 —— 新窗口打开 / 关闭标签（作用于当前活动标签）。
 */
export function buildChipMoreMenu({ groupId, dragTab, isPinned, singleTab }: {
  groupId: string;
  dragTab: TabInstance | undefined;
  isPinned: boolean;
  singleTab?: TabInstance;
}): ContextMenuItem[] {
  const group = findGroupAnyRoot(groupId);
  const hasParentSplit = findParentSplitAnyRoot(groupId) !== null;
  const collapsed = group?.visibility === "collapsed";
  const barVertical = isGroupBarVertical(groupId);
  const barOnRight = group?.tabStyle === "activity-right";
  const atRightEdge = isRightmostColumnAnyRoot(groupId);
  const alwaysBar = group?.alwaysShowTabBar === true;
  const hoverExpand = group?.hoverExpand === true;

  /**
   * switch 类菜单项：**文案固定**，`✓` 表示「当前是打开的」。
   *
   * 用户要求：「这些 switch 类型的选项 最好先去有对号或者其他的标识代表它是打开的」。
   *
   * 早先写成动态文案（「已展开」/「已折叠」）+ 勾选，读起来自相矛盾 ——
   * 一个叫「已展开」的项没打勾，用户不知道是「展开是关的」还是「现在是展开」。
   * 固定文案 + 勾选 = 标准开关语义：`✓ 折叠这一组` 就表示「当前已折叠」。
   */
  const mark = (on: boolean) => (on ? "✓ " : "  ");

  return [
    // ── 组级设置（switch）──
    ...(hasParentSplit
      ? [{
          label: mark(collapsed) + t("layout.collapseToggle"),
          action: () => toggleGroupCollapse(groupId),
        }]
      : []),
    {
      label: mark(barVertical) + t("layout.barVerticalToggle"),
      action: () => setGroupTabStyle(
        groupId,
        barVertical ? undefined : (atRightEdge ? "activity-right" : "activity"),
      ),
    },
    ...(barVertical ? [{
      label: mark(barOnRight) + t("layout.barRightToggle"),
      action: () => setGroupTabStyle(groupId, barOnRight ? "activity" : "activity-right"),
    }] : []),
    {
      label: mark(alwaysBar) + t("layout.tabBarAlwaysToggle"),
      action: () => setGroupAlwaysShowTabBar(groupId, !alwaysBar),
    },
    ...(hasParentSplit
      ? [{
          label: mark(hoverExpand) + t("layout.hoverExpandToggle"),
          action: () => setGroupHoverExpand(groupId, !hoverExpand),
        }]
      : []),
    { separator: true },
    // ── 标签级动作 ──
    {
      label: t("layout.openInNewWindow"),
      // 票 95（Batch 50）：内部布局最后标签时同款 —— 先建窗口、removeTab 被拦 = 复制。
      disabled: !dragTab || isLastInnerTab(groupId, dragTab.id),
      action: () => {
        if (!dragTab) return;
        if (isLastInnerTab(groupId, dragTab.id)) {
          addStatusMessage(t("layout.lastInnerTabBlocked"), "warn");
          return;
        }
        removeTab(groupId, dragTab.id);
        createTauriWindowFromTab(dragTab);
      },
    },
    {
      label: t("layout.closeTab"),
      // 票 100（Batch 55）：内部布局最后标签不能关（`removeTab` 的 `isLastInnerTab` 会拦），
      // 与 `buildTabMenu` / 同菜单「在新窗口打开」一致 disabled；disabled 只是 UI 层，
      // action 里再兜底按此刻的树重判。
      action: () => {
        if (!dragTab) return;
        if (isLastInnerTab(groupId, dragTab.id)) {
          addStatusMessage(t("layout.lastInnerTabBlocked"), "warn");
          return;
        }
        removeTab(groupId, dragTab.id);
      },
      disabled: !dragTab || isLastInnerTab(groupId, dragTab.id) || (isPinned && !!singleTab),
    },
  ];
}

function buildCompoundGroupMenu(groupId: string, tab: TabInstance): ContextMenuItem[] {
  const group = findGroupAnyRoot(groupId);
  const tabCount = group?.tabs.length ?? 0;
  const isPinned = PINNED_GROUPS.has(groupId);
  // 票 96（Batch 51）：复合标签是内部布局最后标签时，「浮动标签」先建浮窗、removeTab 被拦 = 复制；
  // 「关闭标签」应同 buildTabMenu 一致 disabled。
  const lastInnerTab = isLastInnerTab(groupId, tab.id);

  return [
    {
      label: t("layout.floatTab"),
      disabled: lastInnerTab,
      action: () => {
        if (lastInnerTab) {
          addStatusMessage(t("layout.lastInnerTabBlocked"), "warn");
          return;
        }
        removeTab(groupId, tab.id);
        createFloatingFromTab(tab);
      },
    },
    {
      label: t("layout.openInNewWindow"),
      action: () => {
        removeTab(groupId, tab.id);
        createTauriWindowFromTab(tab);
      },
      disabled: true,
    },
    {
      label: t("layout.dissolveGroup"),
      action: () => dissolveCompoundGroup(groupId, tab.id),
      disabled: (tab.children?.length ?? 0) < 2,
    },
    {
      // 网格平铺 + 预览（用户反馈：竖排文字列表不好辨认）
      label: t("layout.changeIcon"),
      action: () => openIconPicker(groupId, tab),
    },
    {
      label: t("layout.closeTab"),
      action: () => {
        removeTab(groupId, tab.id);
      },
      disabled: lastInnerTab || (isPinned && tabCount <= 1),
    },
  ];
}

// ── 图标按钮（模块级，icon rect 注册）──

function IconBtn({ groupId, tab, indicatorStyle, isDropIcon, isActiveTab, scope, onItemClick }: {
  groupId: string; tab: TabInstance; indicatorStyle: React.CSSProperties;
  isDropIcon: boolean; isActiveTab: boolean; scope: DragScope;
  /**
   * 点击语义由**调用方**统一决定（见 TabGroupView.onItemClick）：
   * 折叠条上点图标 = 展开并激活；展开的图标栏上点活动图标 = 收起。
   * 早先 IconBtn 自己按「持久折叠」判断，悬停预览态下会把组翻成持久展开
   *（用户实测「点图标不收回」）。
   */
  onItemClick: (tabId: string) => void;
}) {
  const iconRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const t: IconTarget = { getRect: () => iconRef.current?.getBoundingClientRect() ?? null, groupId, tabId: tab.id, scope };
    return registerIconTarget(t);
  }, [groupId, tab.id, scope]);

  return (
    <div ref={iconRef} title={tab.title}
      onMouseDown={(e) => { ensureGlobalDragListeners(); prepareDrag(groupId, tab, e.clientX, e.clientY); }}
      onClick={() => onItemClick(tab.id)}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        showCtxMenu(e.clientX, e.clientY,
          tab.children?.length
            ? buildCompoundGroupMenu(groupId, tab)
            : buildTabMenu(groupId, tab));
      }}
      style={{
        ...ICON_BTN_BASE,
        backgroundColor: isDropIcon ? "rgba(0,122,204,0.3)" : isActiveTab ? "var(--border-light)" : "transparent",
        outline: isDropIcon ? "2px solid var(--accent)" : "none", outlineOffset: -2,
      }}
    >
      {isActiveTab && !isDropIcon && (
        <div style={{ position: "absolute", ...indicatorStyle, backgroundColor: "var(--accent)", borderRadius: 1 }} />
      )}
      {iconFor(tab.icon)}
      {tabHasInnerLayout(tab) && <TabLayoutBadge />}
    </div>
  );
}

// ── Activity bar 图标溢出 ──
// 图标不再因空间不足而压缩间距(flexShrink:0)；放不下的 tab 收进末尾"…"菜单(点击切过去)。
function IconOverflowBar({ node, barStyle, indicator, isActivityBottom, iconDropTabId, dropIsReorder, dropReorderBeforeTabId, scope, onItemClick, side = "left" }: {
  node: TabGroupType;
  barStyle: React.CSSProperties;
  indicator: React.CSSProperties;
  isActivityBottom: boolean;
  iconDropTabId?: string;
  dropIsReorder: boolean;
  dropReorderBeforeTabId?: string;
  scope: DragScope;
  /** 见 IconBtn.onItemClick */
  onItemClick: (tabId: string) => void;
  /**
   * 图标条贴在哪一侧 —— 决定溢出的「…」菜单向哪边展开。
   * "left"（默认：左侧/底部活动栏）：弹层从条右侧 `left: 52` 向右展开；
   * "right"（activity-right 右侧栏）：弹层在条的左侧 `right: 52` 向左展开，
   *          否则弹层会越出窗口右缘被裁掉。
   */
  side?: "left" | "right";
}) {
  const barRef = useRef<HTMLDivElement>(null);
  const [vis, setVis] = useState<{ n: number; over: boolean }>({ n: node.tabs.length, over: false });
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const el = barRef.current;
    if (!el) return;
    const slot = 36 + 2; // IconBtn 36 + gap 2
    const compute = () => {
      const available = isActivityBottom ? el.clientWidth : el.clientHeight;
      const raw = Math.max(1, Math.floor(available / slot));
      if (node.tabs.length <= raw) setVis({ n: node.tabs.length, over: false });
      else setVis({ n: Math.max(1, raw - 1), over: true }); // 留一个槽位给 "…"
    };
    compute();
    const ro = new ResizeObserver(compute);
    ro.observe(el);
    return () => ro.disconnect();
  }, [node.tabs.length, isActivityBottom]);

  const hidden = node.tabs.slice(vis.n);
  const showMore = vis.over && hidden.length > 0;
  const rhDir = isActivityBottom ? "horizontal" : undefined;

  return (
    <div ref={barRef} style={{ ...ICON_BAR_BASE, position: "relative", ...barStyle } as React.CSSProperties}>
      {node.tabs.slice(0, vis.n).map((tab) => [
        <ReorderHandle key={`rh-before-${tab.id}`} groupId={node.id} beforeTabId={tab.id}
          isActive={dropIsReorder && dropReorderBeforeTabId === tab.id} direction={rhDir} scope={scope} />,
        <IconBtn key={tab.id} groupId={node.id} tab={tab} indicatorStyle={indicator}
          isDropIcon={iconDropTabId === tab.id} isActiveTab={tab.id === node.activeTabId} scope={scope}
          onItemClick={onItemClick} />,
      ])}
      <ReorderHandle key="rh-end" groupId={node.id} beforeTabId={null}
        isActive={dropIsReorder && dropReorderBeforeTabId === undefined} direction={rhDir} scope={scope} />
      {showMore && (
        <div title={t("layout.tabOverflow")} onClick={() => setOpen(v => !v)}
          style={{ width: 36, height: 36, display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", borderRadius: 4, flexShrink: 0, color: open ? "var(--fg-primary)" : "var(--fg-muted)", background: open ? "var(--border-light)" : "transparent" }}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="lucide lucide-ellipsis"><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /><circle cx="5" cy="12" r="1" /></svg>
        </div>
      )}
      {showMore && open && (
        <div style={{
          position: "absolute", zIndex: 60, minWidth: 150, maxHeight: 300, overflow: "auto",
          background: "var(--bg-surface)", border: "1px solid var(--border-medium)",
          borderRadius: 8, boxShadow: "var(--shadow-md)", padding: 4, display: "flex", flexDirection: "column", gap: 2,
          ...(isActivityBottom
            ? { bottom: 40, right: 4 }
            : side === "right"
              ? { right: 52, top: Math.min(200, vis.n * 38 + 4) }
              : { left: 52, top: Math.min(200, vis.n * 38 + 4) }),
        } as React.CSSProperties}>
          {hidden.map((tab) => (
            <button key={tab.id} type="button"
              onClick={() => { setActiveTab(node.id, tab.id); setOpen(false); }}
              onMouseEnter={(e) => { (e.currentTarget.style.background = "var(--bg-hover)"); }}
              onMouseLeave={(e) => { (e.currentTarget.style.background = "transparent"); }}
              style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 9px", background: "transparent", border: "none", borderRadius: 5, cursor: "pointer", textAlign: "left", whiteSpace: "nowrap", fontFamily: "inherit", fontSize: "calc(var(--font-scale,1)*11.5px)", color: "var(--fg-primary)" }}>
              <span style={{ display: "inline-flex", color: "var(--fg-muted)" }}>{iconFor(tab.icon)}</span>
              <span>{tab.title}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ── 分割按钮（模块级，group 右上角 ⊕ → 选择方向）──

function LayoutChip({ nodeId, groupId, singleTab, activeTab, scope, bottom }: {
  nodeId: string;
  groupId: string;
  singleTab?: TabInstance;
  activeTab?: TabInstance;
  /** 本组所属作用域：外层根 vs 某标签的内部布局 —— 决定胶囊的颜色（层级区分） */
  scope: DragScope;
  /**
   * 锚到内容区**底部**而不是顶部。
   *
   * 内容区里渲染的是标签自带的内部布局时，内部布局首行的标签条就在内容区顶部 ——
   * 胶囊（约 120px 宽）浮在 top:6 会盖住那一行右上角的折叠按钮（实测点不到）。
   * 挪到底部即可错开。
   */
  bottom?: boolean;
}) {
  // 内外层用不同底色：两者位置都锚在各自容器的右上角，视觉上会挨在一起，
  // 靠颜色一眼分出「这是外面那层」还是「这是标签内部那层」。
  const chipClass = scope === ROOT_SCOPE ? "lm-chip" : "lm-chip lm-chip-inner";
  // 底部锚点：覆盖 CSS 里的 top，改用 bottom
  const anchorStyle: React.CSSProperties | undefined = bottom ? { top: "auto", bottom: 6 } : undefined;
  const chipRef = useRef<HTMLDivElement>(null);
  /** 当前打开的弹层：null / "split" / "more" */
  const [openPop, setOpenPop] = useState<"split" | "more" | null>(null);
  const popRef = useRef<HTMLDivElement>(null);
  /** 弹层位置（fixed，视口坐标）。null = 还没量（先隐藏渲染，量完再显示）。 */
  const [popPos, setPopPos] = useState<React.CSSProperties | null>(null);
  const [, forceRender] = useState(0);
  const layoutModeActive = layoutMode.enabled;

  useEffect(() => { const unsub = layoutMode.subscribe(() => forceRender((v) => v + 1)); return () => { unsub(); }; }, []);

  // 点击 chip 外部关闭弹层
  useEffect(() => {
    if (!openPop) return;
    const h = (e: MouseEvent) => {
      const el = e.target as HTMLElement;
      if (!el.closest(".lm-chip")) setOpenPop(null);
    };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, [openPop]);

  /**
   * 弹层定位：**fixed + 夹进视口**，下方放不下就向上翻。
   *
   * 原来弹层是 `position:absolute; top:100%` 挂在胶囊上 —— 胶囊锚在底部时
   * （标签自带内部布局的那层），弹层只能往下开，被内容区的 overflow 裁掉，
   * 整个菜单点不到（用户实测）。改成 fixed 后不受祖先 overflow 裁切，
   * 再按可用空间选方向。
   *
   * 先渲染成 visibility:hidden 量真实尺寸，再定位 —— 与 ContextMenu 同一套
   * 「先量后定位」，菜单行数不固定（more 菜单随组状态伸缩），不能估算。
   */
  useLayoutEffect(() => {
    if (!openPop) { setPopPos(null); return; }
    const a = chipRef.current?.getBoundingClientRect();
    const el = popRef.current;
    if (!a || !el) return;
    const r = el.getBoundingClientRect();
    const M = 6;
    const vw = window.innerWidth, vh = window.innerHeight;
    const up = a.bottom + 4 + r.height > vh - M && a.top - 4 - r.height > M;
    // 右对齐胶囊（菜单右缘 ≈ 胶囊右缘），再夹进视口
    const left = Math.max(M, Math.min(a.right - r.width, vw - r.width - M));
    setPopPos(up
      ? { left, bottom: vh - a.top + 4, top: "auto" }
      : { left, top: a.bottom + 4, bottom: "auto" });
  }, [openPop]);

  const dragTab = singleTab ?? activeTab;
  const isPinned = PINNED_GROUPS.has(nodeId);

  const closeAction = () => { isPinned ? hideGroup(nodeId) : closeGroup(nodeId); };
  const floatAction = () => {
    if (!dragTab) return;
    // 内部布局里没有「空白处」可拖（split 铺满内容区），所以按钮就是主入口：
    // 在这里「浮到窗口」的语义应该是「浮到这个标签内部」，而不是飞到全局。
    if (scope !== ROOT_SCOPE) {
      const hostTabId = scope.slice("tab:".length);
      // 票 80（Batch 38）：嵌套下 `findOuterGroupOfTabIdAnyRoot` 找不到带 layout 的外层宿主
      // （它只认顶层组里的带 layout 标签）→ 回退 `findFloatHostOfInnerGroup` 取链上能挂 floats 的那层，
      // 否则下方会落到 `createFloatingFromTab` 飞出全局（实测嵌套下胶囊浮动飞出全局）。
      // `findFloatHostOfInnerGroup` 返回 `{ groupId, tabId }` → 归一成 `{ groupId, tab }`。
      const owner = findOuterGroupOfTabIdAnyRoot(hostTabId)
        ?? (() => {
          const h = findFloatHostOfInnerGroup(hostTabId);
          if (!h) return null;
          const t = findGroupAnyRoot(h.groupId)?.tabs.find((x) => x.id === h.tabId);
          return t ? { groupId: h.groupId, tab: t } : null;
        })();
      if (owner) {
        // 票 14：先判再建 —— 内部布局只剩 1 个标签时，`removeTab` 的保护会拦下移除，
        // 但浮窗已经建好了 → 复制一份。这里提前拒绝，不建浮窗、不调 removeTab。
        // 票 89（Batch 44）：判据统一走 store 的 `isLastInnerTab`（直接宿主浅计数）。
        if (isLastInnerTab(groupId, dragTab.id)) {
          addStatusMessage(t("layout.lastInnerTabBlocked"), "warn");
          return;
        }
        floatTabInsideHost(owner.groupId, owner.tab.id, dragTab);
        removeTab(groupId, dragTab.id);
        return;
      }
    }
    removeTab(groupId, dragTab.id);
    createFloatingFromTab(dragTab);
  };
  const moreItems: ContextMenuItem[] = buildChipMoreMenu({ groupId, dragTab, isPinned, singleTab });

  const togglePop = (which: "split" | "more") => (e: React.MouseEvent) => {
    e.stopPropagation();
    setOpenPop((cur) => (cur === which ? null : which));
    setPopPos(null);
  };

  return (
    <div ref={chipRef} className={chipClass} style={{ display: layoutModeActive ? "flex" : "none", ...anchorStyle }} data-od-id="lm-chip">
      <button
        type="button"
        className="lm-chip-btn"
        title={t("layout.dragPanel")}
        onMouseDown={(e) => {
          if (!dragTab) return;
          ensureGlobalDragListeners();
          prepareDrag(groupId, dragTab, e.clientX, e.clientY);
        }}
      >
        <GripVertical size={13} />
      </button>
      <button
        type="button"
        className="lm-chip-btn"
        title={t("layout.splitPanel")}
        onClick={togglePop("split")}
      >
        <SplitIcon size={13} />
      </button>
      <button type="button" className="lm-chip-btn" title={t("layout.floatPanel")} data-od-id="lm-chip-float" onClick={floatAction}>
        <PictureInPicture2 size={13} />
      </button>
      <button type="button" className="lm-chip-btn" title={isPinned ? t("layout.hide") : t("layout.closeGroup")} data-od-id="lm-chip-close" onClick={closeAction}>
        <X size={13} />
      </button>
      <button
        type="button"
        className="lm-chip-btn"
        title={t("layout.morePanel")}
        data-od-id="lm-chip-more"
        onClick={togglePop("more")}
      >
        <MoreHorizontal size={13} />
      </button>

      {openPop && (
        <div
          ref={popRef}
          className="lm-pop"
          style={{
            // 覆盖 CSS 里挂在胶囊上的绝对定位 —— 见上方 useLayoutEffect 的注释
            position: "fixed",
            visibility: popPos ? "visible" : "hidden",
            right: "auto",
            left: 0,
            top: 0,
            ...(popPos ?? {}),
          }}
          onClick={(e) => e.stopPropagation()}
        >
          {openPop === "split" ? (
            <>
              <button type="button" className="lm-pop-it" onClick={() => { splitGroupEmpty(nodeId, "right"); setOpenPop(null); }}>{t("layout.splitRight")} →</button>
              <button type="button" className="lm-pop-it" onClick={() => { splitGroupEmpty(nodeId, "bottom"); setOpenPop(null); }}>{t("layout.splitBottom")} ↓</button>
              <button type="button" className="lm-pop-it" onClick={() => { splitGroupEmpty(nodeId, "left"); setOpenPop(null); }}>{t("layout.splitLeft")} ←</button>
              <button type="button" className="lm-pop-it" onClick={() => { splitGroupEmpty(nodeId, "top"); setOpenPop(null); }}>{t("layout.splitTop")} ↑</button>
            </>
          ) : (
            moreItems.map((it, i) => it.separator ? (
              <div key={i} style={{ height: 1, backgroundColor: "var(--border-light)", margin: "3px 8px" }} />
            ) : (
              <button
                key={i}
                type="button"
                className="lm-pop-it"
                disabled={it.disabled}
                onClick={() => { it.action?.(); setOpenPop(null); }}
              >
                {it.label}
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}

// ── TabGroup 节点 ──

/** 一个标签的内容区该怎么渲染。
 *  - nested：自带布局子树（Ticket 3）—— 在内容区递归渲染 `tab.layout`
 *  - compound：复合子标签（children 优先；与 layout 互斥，损坏数据同时存在时以 children 为准）
 *  - single：单面板（现状）
 *  纯函数，供单测。 */
/**
 * 树里是否存在「带内部布局的标签」。
 *
 * 跨层拖拽开关只在有内部布局时才有意义 —— 没有它就没什么可跨的。
 * 用它决定全局开关是否出现，避免一个永久无操作的控制项。
 */
export function treeHasInnerLayout(node: LayoutNode): boolean {
  if (node.type === "group") {
    return node.tabs.some(
      (tab) =>
        !!tab.layout ||
        (tab.children ?? []).some((c) => !!c.layout) ||
        // 票 63：内部布局也可能只在标签的浮窗（`tab.floats[].group`）里 ——
        // 经 `dissolveTabLayout` 后 floats 仍留在标签上而宿主自己无 layout。
        (tab.floats ?? []).some((fp) => treeHasInnerLayout(fp.group as unknown as LayoutNode)),
    );
  }
  return node.children.some(treeHasInnerLayout);
}

export function resolveTabContentMode(
  tab: Pick<TabInstance, "layout" | "children">,
): "nested" | "compound" | "single" {
  if (tab.children?.length) return "compound";
  if (tab.layout) return "nested";
  return "single";
}

/**
 * 标签内部浮窗层（`tab.floats`）—— 可复用的渲染片段。
 *
 * 带内部布局的外层标签可能有挂在它上面的内部浮窗（`TabFloatingWindow[]`）：
 * 浮窗面板本身（`anchor="container"`，坐标相对本组件容器）＋最小化浮窗的还原入口。
 * 两个宿主共用：主树的 `TabLayoutMount` 与浮窗 nested 路径（`FloatingRenderer`，
 * 票 35）—— 抽出来避免两处漂移。
 *
 * 自带 hostRef + ResizeObserver：容器尺寸要等布局完成才知道，挂载后量一次，
 * 尺寸变化时再量；`containerSize` 用于拖拽/缩放的夹取。
 * 必须是 `position: relative; overflow: hidden` 的祖先，浮窗坐标才相对它且不越界。
 *
 * `groupId` 是宿主组的 id（主树内 = 外层组 id；浮窗 nested 内 = `panel.group.id`），
 * `updateTabFloat(groupId, tab.id, ...)` 已跨根寻址，传外层组 id 即可生效。
 */
export function TabFloatsLayer({ tab, groupId, scope }: {
  tab: TabInstance; groupId: string;
  /** 票 59（Batch 26）：传给 split 根 float 的 `LayoutNodeView`（所属标签的 `tabScope(tab.id)`）。
   *  缺省按 `tab.id` 推导 —— 容器浮窗 `anchor="container"` 嵌在哪个标签内容区，就属于哪个标签的作用域。 */
  scope?: DragScope;
}) {
  const floatScope = scope ?? tabScope(tab.id);
  const hostRef = useRef<HTMLDivElement>(null);
  const [, tick] = useState(0);
  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => tick((v) => v + 1));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const containerSize = {
    width: hostRef.current?.clientWidth ?? 0,
    height: hostRef.current?.clientHeight ?? 0,
  };
  return (
    <div
      ref={hostRef}
      data-tab-floats-layer={tab.id}
      style={{ position: "absolute", inset: 0, overflow: "hidden", pointerEvents: "none" }}
    >
      {/* 标签内部浮窗：覆盖在内部布局之上，坐标相对本容器，超出部分被裁掉 */}
      {tab.floats?.map((fp) => (
        <FloatingPanelView
          key={fp.id}
          panel={fp}
          anchor="container"
          scope={floatScope}
          containerSize={containerSize}
          onUpdate={(patch) => updateTabFloat(groupId, tab.id, fp.id, patch)}
          onChromeChange={(chrome) => updateTabFloat(groupId, tab.id, fp.id, { chrome })}
          onClose={() => removeTabFloat(groupId, tab.id, fp.id)}
          onMinimize={() => updateTabFloat(groupId, tab.id, fp.id, { minimized: true })}
          onEdgeChange={(edge) => updateTabFloat(groupId, tab.id, fp.id, { edge })}
          onTogglePin={(pinned2) => updateTabFloat(groupId, tab.id, fp.id, { pinned: pinned2 })}
          onBringToFront={() => bringTabFloatToFront(groupId, tab.id, fp.id)}
        />
      ))}
      {/* 最小化的内部浮窗还原入口 —— 最小化是「只藏不卸」（浮窗仍在 DOM 里
          但 display:none），没有这个入口就再也点不回来（用户实测）。
          放左下角，避开右下角的 LayoutChip（布局模式胶囊）。 */}
      {tab.floats?.filter((fp) => fp.minimized === true).map((fp) => {
        // 票 60（Batch 26）：`fp.group` 可为 split 根（tab.floats 契约，Batch 25）——
        // 直接 `fg.tabs.find` 是 `undefined.find` 崩；改用 firstTabInNode（group 根语义同原式）。
        const ft = firstTabInNode(fp.group as unknown as LayoutNode);
        return (
          <button
            key={`min-${fp.id}`}
            type="button"
            data-tab-float-minimized={fp.id}
            title={`${t("floating.restore")} · ${ft?.title ?? ""}`}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              updateTabFloat(groupId, tab.id, fp.id, { minimized: false });
              bringTabFloatToFront(groupId, tab.id, fp.id);
            }}
            style={{
              position: "absolute",
              left: 8,
              bottom: 8,
              zIndex: 12,
              display: "flex",
              alignItems: "center",
              gap: 4,
              maxWidth: "60%",
              pointerEvents: "auto",
              padding: "3px 8px",
              border: "1px solid var(--border-medium)",
              borderRadius: 999,
              background: "var(--bg-surface)",
              color: "var(--fg-primary)",
              fontFamily: "inherit",
              fontSize: 11,
              cursor: "pointer",
              boxShadow: "var(--shadow-md, 0 2px 6px rgba(0,0,0,0.2))",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            <span style={{ display: "inline-flex", flexShrink: 0 }}>{iconFor(ft?.icon)}</span>
            <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{ft?.title ?? ""}</span>
            <span style={{ color: "var(--accent)", flexShrink: 0 }}>{t("floating.restore")}</span>
          </button>
        );
      })}
    </div>
  );
}

/** 带布局标签的挂载容器 —— 标签生命周期内**保持挂载**，非活动时 display:none。
 *  与浮窗最小化同款（FloatingRenderer：`panel.minimized ? { display: "none" } : null`）：
 *  切走/切回不重置滚动位置、编辑器状态、iframe。千万不要改成 `return null`。 */
function TabLayoutMount({ tab, active, groupId, probe }: {
  tab: TabInstance; active: boolean; groupId: string;
  probe?: (tab: TabInstance, branch: string) => void;
}) {
  return (
    <div
      data-tab-layout={tab.id}
      style={{
        display: active ? "flex" : "none",
        flexDirection: "column",
        // 活动 = 撑满内容区。内容区（CONTENT_AREA）是 overflow:auto 的**块**容器，
        // 不是 flex 容器 —— flex-grow 在这里不生效，只写 grow 会以内容高度为底
        // （dev 实测只有 104px）。块容器里靠 height:100% 撑满。
        height: active ? "100%" : undefined,
        minWidth: 0,
        minHeight: 0,
        overflow: "hidden",
        // 内部浮窗的定位上下文：坐标相对这里，且被上面的 overflow 裁切
        position: "relative",
      }}
    >
      {/* 内部布局根是 split 时，其 children 由 SplitView 用 node.direction 传下去，
          折叠方向自然正确；根是单个 group 时没有父级可参考，按竖条处理。 */}
      <LayoutNodeView node={tab.layout!} probe={probe} scope={tabScope(tab.id)} />
      <TabFloatsLayer tab={tab} groupId={groupId} scope={tabScope(tab.id)} />
    </div>
  );
}

function TabGroupView({ node, probe, scope }: {
  node: TabGroupType; probe?: (tab: TabInstance, branch: string) => void; scope: DragScope;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [dropZone, setDropZone] = useState<ZoneType | null>(null);
  const [dropTargetTabId, setDropTargetTabId] = useState<string | undefined>(undefined);
  const [dropReorderBeforeTabId, setDropReorderBeforeTabId] = useState<string | undefined>(undefined);
  const [dropIsReorder, setDropIsReorder] = useState(false);
  const [dropCompoundBar, setDropCompoundBar] = useState(false);
  /**
   * 「折叠条悬停临时展开」—— 只影响渲染，不写 store。
   * 移开鼠标立即收回；关闭该选项时不监听。
   */
  // 悬停展开状态在模块级（见 setHoverOpenGroup 的注释）；重渲染由根组件的订阅驱动
  /**
   * 悬停展开要**延时 300ms** 再触发 —— 鼠标划过、抖动、来回移动都会命中
   * onMouseEnter，立即展开会让布局神经质地闪。
   * 收回则是立即的（留着也有害：鼠标已经离开，拖着不收起反而挡视线）。
   */
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelHoverTimer = useCallback(() => {
    if (hoverTimerRef.current) { clearTimeout(hoverTimerRef.current); hoverTimerRef.current = null; }
  }, []);
  const pointerInsideRef = useRef(false);
  const onHoverEnter = useCallback(() => {
    cancelHoverTimer();
    // 指针回到组内 → 取消待执行的收回。只在**本组就是当前悬停展开的组**时取消：
    // 鼠标扫过别的折叠条不该把那个组的收回计时器清掉（会永久卡展开）。
    if (getHoverOpenGroupId() === node.id) cancelHoverCollapse();
    pointerInsideRef.current = true;
    // 刚点了「收起」→ 鼠标还压在条上时不再预览，等真正离开后重新生效
    if (isHoverExpandSuppressed(node.id)) return;
    hoverTimerRef.current = setTimeout(() => {
      hoverTimerRef.current = null;
      setHoverOpenGroup(node.id);
    }, HOVER_EXPAND_DELAY_MS);
  }, [cancelHoverTimer, node.id]);
  const onHoverLeave = useCallback(() => {
    cancelHoverTimer();
    pointerInsideRef.current = false;
    clearHoverSuppression(node.id);
    // hold（钉住 / 正在组内输入）→ 移开也保持展开。用户要求：开了悬停展开时
    // 点击图标 = 暂时钉住；输入法组合/打字时也不许自己收缩。
    if (isGroupHeldOpen(node.id) || containerRef.current?.contains(document.activeElement)) return;
    // 延时收回（1.5s 宽限）：给「移到组外的右键菜单 / 对话框」留反应时间；
    // 菜单/对话框开着（hoverCollapseBlocked）时继续等，不会连坐。
    if (getHoverOpenGroupId() === node.id) {
      scheduleHoverCollapse(node.id, containerRef.current);
    }
  }, [cancelHoverTimer, node.id]);
  useEffect(() => cancelHoverTimer, [cancelHoverTimer]);
  // 组件卸载时清掉悬停抑制/焦点 hold —— 否则组被移出树/重建后，同 id 的组会
  // 永远无法悬停预览，或永远被 hold 住
  useEffect(() => () => {
    clearHoverSuppression(node.id);
    if (getHoverFocusGroupId() === node.id) setHoverFocusGroup(null);
    if (getHoverPinnedGroupId() === node.id) setHoverPinnedGroup(null);
  }, [node.id]);

  // 焦点在组内 = hold：输入框获得焦点（打字、输入法组合）期间鼠标怎么动都不收
  const onFocusCapture = useCallback(() => { setHoverFocusGroup(node.id); cancelHoverCollapse(); }, [node.id]);
  const onBlurCapture = useCallback((e: React.FocusEvent) => {
    const next = e.relatedTarget as Node | null;
    if (next && e.currentTarget.contains(next)) return; // 焦点仍在组内（子元素间移动）
    if (getHoverFocusGroupId() === node.id) setHoverFocusGroup(null);
    // 焦点离开后：「仅靠焦点保持」的展开若无悬停也应收起 —— 同样走延时+阻塞
    // （焦点可能只是落到刚弹出的菜单/对话框上）。
    if (!pointerInsideRef.current && getHoverOpenGroupId() === node.id
      && getHoverPinnedGroupId() !== node.id) {
      scheduleHoverCollapse(node.id, containerRef.current);
    }
  }, [node.id]);

  const activeTab = node.tabs.find((t) => t.id === node.activeTabId);

  /**
   * 这个组这一帧要不要**渲染成折叠态**。
   *
   * collapsed 是持久状态；hoverExpand 打开时，鼠标停在条上的那一瞬临时按展开渲染。
   * 用 `effectiveCollapsed` 而不是改 store —— 悬停是瞬时交互，不该产生持久化写入。
   */
  const persistentlyCollapsed = (node.visibility || "expanded") === "collapsed";
  // 抑制只服务于「点了收起、鼠标还压着条」的一小段窗口；一旦恢复持久展开（点图标、
  // 「打开面板」等路径不经过鼠标离开事件），它就失去意义，必须清掉 —— 否则下次
  // 折叠时悬停预览会被上次的残留标志挡住，表现为「第一次悬停没反应」。
  useEffect(() => {
    // 恢复持久展开、或用户关掉了悬停展开 → 钉住/抑制都失去意义
    if (!persistentlyCollapsed || node.hoverExpand !== true) {
      clearHoverSuppression(node.id);
      if (getHoverPinnedGroupId() === node.id) setHoverPinnedGroup(null);
      // 持久展开 / 关掉悬停展开后残留的「悬停展开」态也要清掉 —— 否则再折叠时
      // resolveCollapsedView 仍认为它被悬停打开，直接显示成展开而不是折叠条。
      if (getHoverOpenGroupId() === node.id) setHoverOpenGroup(null);
    }
  }, [persistentlyCollapsed, node.hoverExpand, node.id]);
  const hoverExpandable = node.hoverExpand === true && persistentlyCollapsed;
  const heldOpen = isGroupHeldOpen(node.id);
  const effectiveCollapsed = resolveCollapsedView({
    visibility: node.visibility,
    hoverExpand: node.hoverExpand,
    hoverOpen: getHoverOpenGroupId() === node.id,
    hold: heldOpen,
  });

  /**
   * 让这一组「收起」——不管当前显示靠的是持久展开、悬停预览还是 hold。
   *
   * 悬停预览/钉住时持久态本来就是折叠的，**不能**再调 toggleGroupCollapse（那会把
   * 组翻成持久展开 —— 用户实测「点图标不收回」）。清掉预览 + hold + 抑制悬停即可。
   */
  const collapseFromShown = () => {
    cancelHoverTimer();
    cancelHoverCollapse();
    if (persistentlyCollapsed) {
      if (getHoverPinnedGroupId() === node.id) setHoverPinnedGroup(null);
      if (getHoverFocusGroupId() === node.id) setHoverFocusGroup(null);
      suppressHoverExpand(node.id);
      // 外层包装列若也为悬停而临时展开，一并收回（列条的 hover 目标是本组）
      if (getHoverOpenGroupId() === node.id) setHoverOpenGroup(null);
      return;
    }
    toggleGroupCollapse(node.id);
  };

  /**
   * 点击标签/图标的统一语义（tab bar 与 activity bar 共用同一套状态机）：
   *   · 内容未显示（折叠/隐藏）→ 激活 + 展开
   *   · 内容已显示、点非活动项 → 只切换
   *   · 内容已显示、点**活动项** → 收起
   * 三种形态（展开的 tab 条、展开的图标栏、折叠成条）行为一致，只有外观不同。
   *
   * 开了**悬停展开**的组另有约定（用户要求）—— hold 语义只挂在**点活动项**上：
   *   · 点活动项：已钉住 → 收起（解除钉住）；否则展开 + 钉住（移开鼠标不回）
   *   · 点非活动项：始终只是**切换** —— 钉住就保持钉住、预览就保持预览
   *     （移开照常收回），不把「只是想换个面板」变成「把整组钉住」。
   *     「简单切换」的判定优先于钉住：两种状态下行为一致。
   */
  const onItemClick = (tabId: string) => {
    if (dragDidStart) return;
    const isActiveItem = tabId === node.activeTabId;
    if (hoverExpandable) {
      if (!isActiveItem) {
        // 简单切换：不碰钉住/预览的既有状态。唯一例外是内容此刻不可见
        //（折叠条上快速点击、悬停的 300ms 还没到）—— 亮成预览，移开照常收回。
        setActiveTab(node.id, tabId);
        if (effectiveCollapsed) setHoverOpenGroup(node.id);
        return;
      }
      if (getHoverPinnedGroupId() === node.id) {
        collapseFromShown();          // 已钉住 → 取消钉住并收起
        return;
      }
      setHoverPinnedGroup(node.id);   // 折叠条 / 悬停预览 → 展开并钉住
      setHoverOpenGroup(node.id);
      return;
    }
    if (effectiveCollapsed) {
      setActiveTab(node.id, tabId);
      toggleGroupCollapse(node.id);
      return;
    }
    if (!isActiveItem) {
      setActiveTab(node.id, tabId);
      return;
    }
    collapseFromShown();
  };

  // 解析要渲染的内容：单 panel / 复合组 / 自带布局
  let contentRender: (() => React.ReactNode) | undefined;
  let compoundTabs: TabInstance[] | undefined;

  if (activeTab) {
    if (activeTab.children?.length) {
      compoundTabs = activeTab.children;
    }
  }

  // 带布局的标签：在该组生命周期内保持挂载（非活动时 display:none）。
  // 单面板/复合标签维持现状 —— 只有活动标签渲染。
  //
  // ⚠️ 每个带布局标签**只渲染一处、且位置固定**（就在内容区里）。活动与否只改
  // `active` 属性。理由：保持挂载 = 同一个 DOM 节点从「活动」到「非活动」再到
  // 「活动」都必须存活（dev 实测用节点身份标记核对）。切成两处按活动/非活动分别
  // 渲染时，React 看到的是「旧位置消失 + 新位置出现」，会把整棵内部子树重建 ——
  // 即便 React 在某些旧形态下碰巧复用了节点，这也不是该依赖的行为。
  // 除「自带布局」外都要解析渲染函数 —— 复合标签由 resolveTabRender 内部
  // 走 activeChildOf 找到活动子面板。**不能**把 `children` 也排除掉：
  // 那是两种不同的形态（互斥），排除后复合标签的内容区会整块空白。
  if (activeTab && resolveTabContentMode(activeTab) !== "nested") {
    contentRender = resolveTabRender(activeTab);
  }

  // 票 70（Batch 34，方案 2）：floats 语义独立于 layout —— 单面板 / 复合标签也可能带
  // `tab.floats`（如「解散内部布局」后 layout 清掉、floats 仍挂在标签上）。
  // 仅当活动标签是非 nested 且带 floats 时才包一层宿主容器并挂 `TabFloatsLayer`；
  // 无 floats / 无活动标签 → 输出与原样完全一致（不回归）。
  const singleWithFloats = activeTab
    && resolveTabContentMode(activeTab) !== "nested"
    && (activeTab.floats?.length ?? 0) > 0;

  const renderTabContent = () => {
    const layoutTabs = node.tabs.filter((t) => resolveTabContentMode(t) === "nested");
    const renderSingle = () => contentRender ? contentRender() : null;
    if (layoutTabs.length === 0) {
      if (!singleWithFloats) return renderSingle();
      return (
        <div
          data-tab-floats-host=""
          style={{
            position: "relative",
            overflow: "hidden",
            flex: 1,
            minWidth: 0,
            minHeight: 0,
            display: "flex",
            flexDirection: "column",
          }}
        >
          {renderSingle()}
          <TabFloatsLayer tab={activeTab!} groupId={node.id} scope={tabScope(activeTab!.id)} />
        </div>
      );
    }
    const mounts = layoutTabs.map((t) => {
      probe?.(t, "layout");
      return <TabLayoutMount key={t.id} tab={t} active={t.id === node.activeTabId} groupId={node.id} probe={probe} />;
    });
    // 活动标签是单面板/复合时才渲染它的内容；带布局的由其挂载层渲染
    let activeContent: React.ReactNode = null;
    if (activeTab && resolveTabContentMode(activeTab) !== "nested" && contentRender) {
      activeContent = singleWithFloats ? (
        <div
          data-tab-floats-host=""
          style={{
            position: "relative",
            overflow: "hidden",
            flex: 1,
            minWidth: 0,
            minHeight: 0,
            display: "flex",
            flexDirection: "column",
          }}
        >
          {contentRender()}
          <TabFloatsLayer tab={activeTab} groupId={node.id} scope={tabScope(activeTab.id)} />
        </div>
      ) : contentRender();
    }
    // 探针只在测试里传 —— 不传时返回数组，生产路径不额外包一层 Fragment
    return probe ? <>{mounts}{activeContent}</> : [...mounts, activeContent];
  };

  const isEmpty = node.tabs.length === 0;
  const isActivity = node.tabStyle?.startsWith("activity") ?? false;
  const isActivityRight = node.tabStyle === "activity-right";
  const isActivityBottom = node.tabStyle === "activity-bottom";

  // ── 注册到统一 DropTarget 系统 ──

  useEffect(() => {
    const unreg = registerGroup(node.id, {
      getRect: () => containerRef.current?.getBoundingClientRect() ?? null,
      tabStyle: node.tabStyle,
      getFilterCtx: () => ({
        groupId: node.id,
        sourceGroupId: dragState.sourceGroupId,
        compoundParentId: dragState.compoundParentId,
      }),
      scope,
    });
    const unsub = subscribeTarget(() => {
      if (currentTarget?.kind === "group" && currentTarget.groupId === node.id) {
        setDropZone(currentTarget.zone);
        setDropTargetTabId(currentTarget.targetTabId);
        setDropReorderBeforeTabId(currentTarget.reorderBeforeTabId);
        setDropIsReorder(currentTarget.isReorder ?? false);
        setDropCompoundBar(currentTarget.compoundBar ?? false);
      } else {
        setDropZone(null);
        setDropTargetTabId(undefined);
        setDropReorderBeforeTabId(undefined);
        setDropIsReorder(false);
        setDropCompoundBar(false);
      }
    });
    return () => { unreg(); unsub(); };
  }, [node.id, node.tabStyle, scope]);

  // ── Zone → 视觉样式 ──

  const visual = getZoneVisual(dropZone);

  const hintBorder = (dir: string): React.CSSProperties | null => {
    if (!visual.border || visual.border.side !== dir) return null;
    const color = "3px solid var(--accent)";
    const boxShadowMap: Record<string, string> = {
      left: "inset 4px 0 8px rgba(0,122,204,0.15)",
      right: "inset -4px 0 8px rgba(0,122,204,0.15)",
      top: "inset 0 4px 8px rgba(0,122,204,0.15)",
      bottom: "inset 0 -4px 8px rgba(0,122,204,0.15)",
    };
    if (dir === "left") return { borderLeft: color, boxShadow: boxShadowMap.left };
    if (dir === "right") return { borderRight: color, boxShadow: boxShadowMap.right };
    if (dir === "top") return { borderTop: color, boxShadow: boxShadowMap.top };
    if (dir === "bottom") return { borderBottom: color, boxShadow: boxShadowMap.bottom };
    return null;
  };

  // 图标命中时只高亮单个图标，不亮整条 bar 背景
  const iconDropTabId = (dropZone === "bar") ? dropTargetTabId : undefined;
  const iconBarHighlight = (visual.barHighlight && !iconDropTabId && !dropIsReorder && !dropCompoundBar) ? "rgba(0,122,204,0.3)" : undefined;
  const compoundBarBg = dropCompoundBar ? "rgba(0,122,204,0.3)" : "var(--bg-hover)";
  const centerOverlay: React.CSSProperties | null = visual.contentOverlay
    ? {
        position: "absolute", inset: 0,
        backgroundColor: "rgba(0,122,204,0.08)",
        zIndex: 9, pointerEvents: "none",
      }
    : null;

  // ── Activity Bar 风格 ──

  if (isActivity) {
    const collapsed = effectiveCollapsed;
    // 布局模式下即使是单标签也露出图标栏 —— 否则没有标签可右键，
    // 「在标签内新建布局」等操作就没有入口（用户实测反馈）。
    // 悬停展开组只在**被钉住**时保留图标栏（解除钉住的唯一入口）；
    // 纯悬停预览 / 焦点保持是瞬态的、会自动收回，不额外显示（单标签默认无 bar）。
    const hoverPinned = getHoverPinnedGroupId() === node.id;
    const showIconBar = collapsed || node.tabs.length > 1 || dragState.active
      || layoutMode.enabled || node.alwaysShowTabBar === true || hoverPinned;

    /**
     * 折叠成条时沿哪个轴收 —— **跟标签栏自身的朝向**。
     *
     * 这是用户能看到的唯一线索：横排标签条（顶部横着排的那一行）就该收成横条，
     * 竖排图标栏（左侧那种）就该收成竖条。曾经试过「跟父 split 方向」，结果
     * 横排标签的组在左右并排里会收成竖条 —— 看着完全不像它原来的样子
     * （用户实测：`计划 | 子代理` 收成 48px 竖列）。
     *
     * 对 activity 系：只有显式配成 activity-bottom（底部横排图标栏）才是横条。
     */
    const stripHorizontal = isActivityBottom;

    const iconBar: React.CSSProperties = stripHorizontal
      ? { width: "100%", height: 35, flexDirection: "row", borderRight: "none", borderBottom: "1px solid var(--border-medium)" }
      : { width: 48, flexDirection: "column", borderRight: isActivityRight ? "none" : "1px solid var(--border-medium)", borderLeft: isActivityRight ? "1px solid var(--border-medium)" : "none" };

    const indicator: React.CSSProperties = stripHorizontal
      ? { top: 0, left: 6, right: 6, height: 2 }
      : isActivityRight
        ? { right: 0, top: 6, bottom: 6, width: 2 }
        : { left: 0, top: 6, bottom: 6, width: 2 };

    return (
      <div
        ref={containerRef}
        data-group-id={node.id}
        // 折叠成条时标出方向，与 tabs 分支同一套标记（测试与调试都按它断言）
        {...(collapsed ? { "data-collapsed-strip": stripHorizontal ? "horizontal" : "vertical" } : {})}
        className={"lm-block" + (dragState.active && dragState.sourceGroupId === node.id ? " dragging" : "")}
        // 悬停展开后渲染的是「展开」这棵子树，但监听必须一直在 ——
        // 早先只挂在 collapsed 分支上，展开后 onMouseLeave 丢了，**移开也不收回**
        //（用户实测「有时自己隐藏有时又不隐藏」）。
        {...(hoverExpandable
          ? {
              onMouseEnter: onHoverEnter, onMouseLeave: onHoverLeave,
              // 焦点在组内（输入中）= hold，鼠标移开也不收
              onFocusCapture, onBlurCapture,
            }
          : {})}
        style={{
          display: "flex",
          // 拖进侧边栏时，新面板只变成一个 36px 图标 —— 高亮目标组才看得出来
          ...(getFlashGroupId() === node.id ? { outline: "2px solid var(--accent)", outlineOffset: -2 } : null),
          flexDirection: stripHorizontal ? "column" : "row",
          flex: collapsed ? undefined : 1,
          ...(collapsed
            ? stripHorizontal
              ? { height: 35, flexShrink: 0, width: "100%" }
              : { width: 48, flexShrink: 0, height: "100%" }
            : { minWidth: 0, minHeight: 0 }),
          position: "relative",
          ...hintBorder("left"), ...hintBorder("right"),
          ...hintBorder("top"), ...hintBorder("bottom"),
        }}
      >
        {isActivityRight ? null : showIconBar && (
          <div data-tab-strip="true" style={{ display: "contents" }}>
          <IconOverflowBar node={node}
            barStyle={{ ...ICON_BAR_BASE, backgroundColor: iconBarHighlight ?? "var(--bg-hover)", ...iconBar }}
            indicator={indicator} isActivityBottom={stripHorizontal}
            onItemClick={onItemClick}
            iconDropTabId={iconDropTabId} dropIsReorder={dropIsReorder} dropReorderBeforeTabId={dropReorderBeforeTabId} scope={scope} />
          </div>
        )}
        {/* 折叠只隐藏内容列，**不卸载** —— 展开回来时面板保持挂载（插件 iframe 不重载）。
            与浮窗最小化、TabLayoutMount 同一套 display:none 保持挂载的语义。 */}
        <div data-tab-content="true" style={{ display: collapsed ? "none" : "flex", flexDirection: "column", flex: 1, minWidth: 0, minHeight: 0, position: "relative" }}>
          {centerOverlay && <div style={centerOverlay} />}
          {compoundTabs && (
            <div data-compound-bar="" style={{ ...CMP_TAB_BAR, backgroundColor: compoundBarBg }}>
              {compoundTabs.flatMap((ct, i) => [
                <ReorderHandle key={`rh-cmp-${ct.id}`} groupId={node.id} beforeTabId={ct.id}
                  isActive={dropIsReorder && dropReorderBeforeTabId === ct.id} direction="horizontal" scope={scope} />,
                (() => {
                  const childActive = ct.id === activeTab!.activeChildId;
                  return (
                    <div key={ct.id}
                      onMouseDown={(e) => {
                        ensureGlobalDragListeners();
                        prepareDrag(node.id, ct, e.clientX, e.clientY, activeTab!.id);
                      }}
                      onClick={(e) => {
                        if (!dragDidStart) setActiveChild(node.id, activeTab!.id, ct.id);
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        showCtxMenu(e.clientX, e.clientY, buildTabMenu(node.id, ct, activeTab!.id));
                      }}
                      style={{
                        ...CMP_TAB_ITEM_BASE,
                        color: childActive ? "var(--fg-primary)" : "var(--fg-secondary)",
                        backgroundColor: childActive ? "var(--bg-root)" : "transparent",
                        borderBottom: childActive ? "2px solid var(--accent)" : "none",
                      }}
                    >
                      <span>{iconFor(ct.icon)}</span>
                      <span>{ct.title}</span>
                    </div>
                  );
                })(),
              ])}
              <ReorderHandle key="rh-cmp-end" groupId={node.id} beforeTabId={null}
                isActive={dropIsReorder && dropReorderBeforeTabId === undefined} direction="horizontal" scope={scope} />
            </div>
          )}
          {isEmpty
            ? <div style={{ display: "flex", alignItems: "center", justifyContent: "center", flex: 1, color: "var(--fg-muted)", fontSize: 12, fontFamily: "var(--font-sans)" }}>{t("layout.emptyGroup")}</div>
            : renderTabContent()}
          {/* 折叠态不渲染胶囊（它会盖住图标，实测点不到） */}
          {!collapsed && (
            <LayoutChip nodeId={node.id} groupId={node.id} scope={scope} bottom={activeTab ? resolveTabContentMode(activeTab) === "nested" : false} singleTab={node.tabs.length === 1 ? node.tabs[0] : undefined} activeTab={node.tabs.find((tb) => tb.id === node.activeTabId)} />
          )}
        </div>
        {isActivityRight && showIconBar && (
          <div data-tab-strip="true" style={{ display: "contents" }}>
            <IconOverflowBar node={node}
              barStyle={{ ...ICON_BAR_BASE, backgroundColor: iconBarHighlight ?? "var(--bg-hover)", ...iconBar }}
              indicator={indicator} isActivityBottom={stripHorizontal}
              side="right"
              onItemClick={onItemClick}
              iconDropTabId={iconDropTabId} dropIsReorder={dropIsReorder} dropReorderBeforeTabId={dropReorderBeforeTabId} scope={scope} />
          </div>
        )}
      </div>
    );
  }

  // 有父 split 才有「折叠」的意义：根组折叠后没有兄弟可让空间。
  const hasParentSplit = findParentSplitAnyRoot(node.id) !== null;

  // ── 默认 tabs 风格 ──

  /**
   * 折叠与展开共用**同一棵 JSX** —— 这是「折叠/展开不重新挂载面板」的结构保证。
   *
   * 之前折叠态是一棵独立 JSX（只有标签条、没有内容区）：切到折叠时内容子树被
   * 卸载，展开时重新挂载 —— 插件面板的 iframe 重载、编辑器/终端状态全丢。
   * 用户实测就是「一收一展就得重新渲染一遍」。现在折叠只改样式：内容区
   * `display:none`（与浮窗最小化、TabLayoutMount 同一套语义），DOM 与组件状态
   * 全部保留；React 在同一位置看到同一元素，不会重建。
   *
   * ⚠️ 根 div 的**子元素位置必须恒定**：槽 0 = 标签条（或 drop 提示行 / null），
   * 槽 1 = 复合标签条（或 null），槽 2 = 内容区。条件渲染只能改元素自身的样式，
   * 不能把内容区从数组里拿掉 / 换位置 —— 索引一变 React 就会重建整棵子树。
   *
   * `flex: undefined` —— 容器（SplitView 里那层）对 collapsed 子节点给的是
   * `flex: 0 0 auto`，这里若保留 GROUP_DEFAULT 的 `flex: 1`，等于又要求撑满，
   * 宽度收不回来（activity 分支同样处理，见上面的 `flex: collapsed ? undefined : 1`）。
   */
  const collapsed = effectiveCollapsed;
  // 折叠时标签条是唯一可见物，必须显示；展开时单标签且没开布局模式才收起标签条。
  // 悬停展开组：**被钉住**时必须显示（解除钉住的唯一入口，否则锁死在展开态）；
  // 纯悬停预览 / 焦点保持是瞬态的、会自动收回，不额外显示 —— 单标签组在预览中
  // 冒出 bar 反而困惑（用户实测「我没勾选常显怎么还有 bar」）。
  const hoverPinned = getHoverPinnedGroupId() === node.id;
  const showTabBar = collapsed || node.tabs.length > 1 || dragState.active
    || layoutMode.enabled || node.alwaysShowTabBar === true || hoverPinned;
  const flash = getFlashGroupId() === node.id;
  return (
    <div
      ref={containerRef}
      data-group-id={node.id}
      {...(collapsed ? { "data-collapsed-strip": "horizontal" } : {})}
      className={"lm-block" + (dragState.active && dragState.sourceGroupId === node.id ? " dragging" : "")}
      // 悬停展开时渲染的也是**这棵**树（只是 collapsed=false），监听两侧都要挂：
      // 折叠→悬停展开→移开 的整个闭环都靠它。焦点在组内 = hold（输入中不收）。
      {...(hoverExpandable
        ? {
            onMouseEnter: onHoverEnter, onMouseLeave: onHoverLeave,
            onFocusCapture, onBlurCapture,
          }
        : {})}
      style={{
        ...GROUP_DEFAULT,
        // 刚被拖入的目标组短暂描边（配合状态栏提示，回答「东西去哪了」）
        ...(flash ? { outline: "2px solid var(--accent)", outlineOffset: -2 } : null),
        // 折叠收成标签条：SplitView 套的容器是 display:flex（默认 row），组在里面
        // 会 shrink-to-fit —— 条只占标签那点宽度（实测 44px）。
        ...(collapsed ? { flex: undefined, width: "100%" } : null),
        ...hintBorder("left"), ...hintBorder("right"),
        ...hintBorder("top"), ...hintBorder("bottom"),
      }}
    >
      {showTabBar ? (
        <div data-tab-strip="true" style={{ ...TAB_BAR, backgroundColor: iconBarHighlight ?? "var(--bg-hover)" }}>
          {node.tabs.flatMap((tab) => [
            collapsed ? null : (
              <ReorderHandle key={`rh-before-${tab.id}`} groupId={node.id} beforeTabId={tab.id}
                isActive={dropIsReorder && dropReorderBeforeTabId === tab.id} direction="horizontal" scope={scope} />
            ),
            (() => {
              const isActive = tab.id === node.activeTabId;
              return (
                <div
                  key={tab.id}
                  title={tab.title}
                  onMouseDown={(e) => {
                    ensureGlobalDragListeners();
                    prepareDrag(node.id, tab, e.clientX, e.clientY);
                  }}
                  // 统一点击语义：折叠态点标签 = 展开并切过去；展开态点活动标签 = 收起
                  onClick={() => onItemClick(tab.id)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    showCtxMenu(e.clientX, e.clientY,
                      tab.children?.length
                        ? buildCompoundGroupMenu(node.id, tab)
                        : buildTabMenu(node.id, tab));
                  }}
                  style={{
                    ...TAB_ITEM_BASE,
                    color: isActive ? "var(--fg-primary)" : "var(--fg-secondary)",
                    backgroundColor: isActive ? "var(--bg-root)" : "transparent",
                    borderBottom: isActive ? "2px solid var(--accent)" : "none",
                  }}
                >
                  <span style={{ position: "relative", display: "inline-flex" }}>
                    {iconFor(tab.icon)}
                    {tabHasInnerLayout(tab) && <TabLayoutBadge />}
                  </span>
                  <span>{tab.title}</span>
                </div>
              );
            })(),
          ])}
          {collapsed ? null : (
            <ReorderHandle key="rh-end" groupId={node.id} beforeTabId={null}
              isActive={dropIsReorder && dropReorderBeforeTabId === undefined} direction="horizontal" scope={scope} />
          )}
          {/*
            折叠这一组 —— 收成图标条，把空间让给兄弟面板。
            放在标签条末尾（marginLeft:auto 推到右边、flexShrink:0 不被压扁）。
            只在有父 split 时提供：根组折叠后没有兄弟可让空间，只会让自己变成一条
            图标栏却无收益（想收边栏请用「隐藏」而不是「折叠」）。
          */}
          {hasParentSplit && (
            <button
              type="button"
              data-od-id="lm-collapse-group"
              title={collapsed ? t("layout.expandGroup") : t("layout.collapseGroup")}
              aria-label={collapsed ? t("layout.expandGroup") : t("layout.collapseGroup")}
              onClick={(e) => {
                e.stopPropagation();
                // 悬停预览态下点「收起」也要真的收回（不能翻成持久展开）
                if (collapsed) toggleGroupCollapse(node.id);
                else collapseFromShown();
              }}
              style={{
                marginLeft: "auto", flexShrink: 0, width: 22, height: 22,
                display: "grid", placeItems: "center",
                border: "none", background: "transparent", borderRadius: 4,
                color: "var(--fg-muted)", cursor: "pointer", padding: 0,
              }}
              onMouseEnter={(e) => { e.currentTarget.style.backgroundColor = "var(--bg-hover)"; e.currentTarget.style.color = "var(--fg-primary)"; }}
              onMouseLeave={(e) => { e.currentTarget.style.backgroundColor = "transparent"; e.currentTarget.style.color = "var(--fg-muted)"; }}
            >
              {/* 图标跟着折叠后的形状：横条用上下箭头，竖条用左右箭头 */}
              <ChevronsUpDown size={12} />
            </button>
          )}
        </div>
      ) : dropZone === "bar" ? (
        <div style={{
          height: 3,
          backgroundColor: "var(--accent)",
          flexShrink: 0,
          transition: "opacity 0.1s",
        }} />
      ) : null}
      {compoundTabs && (
        <div data-compound-bar="" style={{ ...CMP_TAB_BAR, backgroundColor: compoundBarBg, ...(collapsed ? { display: "none" } : null) }}>
          {compoundTabs.flatMap((ct, i) => [
            <ReorderHandle key={`rh-cmp-${ct.id}`} groupId={node.id} beforeTabId={ct.id}
              isActive={dropIsReorder && dropReorderBeforeTabId === ct.id} direction="horizontal" scope={scope} />,
            (() => {
              const childActive = ct.id === activeTab!.activeChildId;
              return (
                <div key={ct.id}
                  onMouseDown={(e) => {
                    ensureGlobalDragListeners();
                    prepareDrag(node.id, ct, e.clientX, e.clientY, activeTab!.id);
                  }}
                  onClick={() => {
                    if (!dragDidStart) setActiveChild(node.id, activeTab!.id, ct.id);
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    showCtxMenu(e.clientX, e.clientY, buildTabMenu(node.id, ct, activeTab!.id));
                  }}
                  style={{
                    ...CMP_TAB_ITEM_BASE,
                    color: childActive ? "var(--fg-primary)" : "var(--fg-secondary)",
                    backgroundColor: childActive ? "var(--bg-root)" : "transparent",
                    borderBottom: childActive ? "2px solid var(--accent)" : "none",
                  }}
                >
                  <span>{iconFor(ct.icon)}</span>
                  <span>{ct.title}</span>
                </div>
              );
            })(),
          ])}
          <ReorderHandle key="rh-cmp-end" groupId={node.id} beforeTabId={null}
            isActive={dropIsReorder && dropReorderBeforeTabId === undefined} direction="horizontal" scope={scope} />
        </div>
      )}
      {/* 内容区恒定存在（槽 2），折叠只把它藏起来 —— 见上方注释。 */}
      <div data-tab-content="true" style={{ ...CONTENT_AREA, ...(collapsed ? { display: "none" } : null) }}>
        {centerOverlay && <div style={centerOverlay} />}
        {isEmpty
          ? <div style={EMPTY_GROUP}>{t("layout.emptyGroup")}</div>
          : renderTabContent()}
        {/* 折叠态不渲染胶囊：它会盖住图标（实测点不到），隐藏的内容里也没必要留 */}
        {!collapsed && (
          <LayoutChip nodeId={node.id} groupId={node.id} scope={scope} bottom={activeTab ? resolveTabContentMode(activeTab) === "nested" : false} singleTab={node.tabs.length === 1 ? node.tabs[0] : undefined} activeTab={node.tabs.find((tb) => tb.id === node.activeTabId)} />
        )}
      </div>
    </div>
  );
}

// ── 递归分发 ──

export function LayoutNodeView({ node, probe, scope, hidden }: {
  node: LayoutNode; probe?: (tab: TabInstance, branch: string) => void; scope: DragScope;
  /** 只给「折叠的包装列」用：整棵子树继续挂载、只是 display:none（不卸载）。 */
  hidden?: boolean;
}) {
  if (node.type === "split") {
    return <SplitView node={node} probe={probe} scope={scope} hidden={hidden} />;
  }
  return <TabGroupView node={node} probe={probe} scope={scope} />;
}

// ── 根边缘悬浮覆盖层 ──

function RootEdgeOverlay({ side }: { side: "left" | "right" | "top" | "bottom" }) {
  const badgeSize = 40;
  const arrowMap: Record<string, string> = { bottom: "↓", top: "↑", left: "←", right: "→" };

  const baseStyle: React.CSSProperties = { ...ROOT_EDGE_BADGE_BASE };
  const arrowStyle: React.CSSProperties = { ...ROOT_EDGE_ARROW };

  const offset = 6;
  switch (side) {
    case "left":   return <div style={{ ...baseStyle, left: offset, top: "50%", marginTop: -badgeSize / 2 }}><span style={arrowStyle}>{arrowMap.left}</span></div>;
    case "right":  return <div style={{ ...baseStyle, right: offset, top: "50%", marginTop: -badgeSize / 2 }}><span style={arrowStyle}>{arrowMap.right}</span></div>;
    case "top":    return <div style={{ ...baseStyle, top: offset, left: "50%", marginLeft: -badgeSize / 2 }}><span style={arrowStyle}>{arrowMap.top}</span></div>;
    case "bottom": return <div style={{ ...baseStyle, bottom: offset, left: "50%", marginLeft: -badgeSize / 2 }}><span style={arrowStyle}>{arrowMap.bottom}</span></div>;
  }
}

// ── 顶层 ──

export default function LayoutRenderer({ __tabLayoutProbe }: {
  /** 仅测试用：每次渲染带布局标签的挂载层时被调用。`mountBranch` 说明它出现在
   *  内容区的哪一支（"layout" = 统一挂载列表，"single" = 非布局标签的内容分支，
   *  "active"/"inactive" = 按活动与否拆在两个位置）。保持挂载要求同一标签**始终**
   *  只从 "layout" 这一支渲染 —— 换到别的支 = React 换位置 = 卸载重挂。
   *
   *  ⚠️ 为什么生产代码里留着这个测试钩子（而不是删掉）：「同一挂载点」是保持挂载的
   *  核心不变量，但它**只能靠渲染分支观察**——静态渲染下，即便拆成 active/inactive
   *  两处，DOM 里也只会出现活动那一份，测不出「切走时节点被重建」。拿掉探针等于
   *  这条回归保护彻底消失。成本是每层多传一个 undefined prop，运行时零开销。 */
  __tabLayoutProbe?: (tab: TabInstance, mountBranch: string) => void;
} = {}) {
  const [, setVersion] = useState(0);
  const wrapperRef = useRef<HTMLDivElement>(null);

  useEffect(() => { ensureLayoutModeStyles(); }, []);

  useEffect(() => {
    layoutRef.current = wrapperRef.current;
  });

  useEventHandler<LayoutTreeChangedPayload>(Events.LAYOUT_TREE_CHANGED, () => setVersion((v) => v + 1));

  // 作用域被拒的实时反馈（拖拽期间悬停在禁投区域）
  useEffect(() => subscribeScopeRejected(() => setVersion((v) => v + 1)), []);
  // 边界拖放后的目标组高亮
  useEffect(() => subscribeFlash(() => setVersion((v) => v + 1)), []);
  // 悬停展开状态变化（模块级；SplitView 与 TabGroupView 都要重渲染）
  useEffect(() => subscribeHoverOpen(() => setVersion((v) => v + 1)), []);
  useEventHandler<PanelRegistryChangedPayload>(Events.PANEL_REGISTRY_CHANGED, () => setVersion((v) => v + 1));
  /**
   * 面板数据更新 → 「更新时自动展开」。
   *
   * 订阅放在渲染树里（唯一的常驻组件），业务侧只发 `Events.PANEL_UPDATED`，
   * 不需要知道布局系统的存在。
   */
  useEventHandler<PanelUpdatedPayload>(Events.PANEL_UPDATED, (data) => {
    handlePanelDataUpdate(data.panelId);
  });

  useEffect(() => {
    const u3 = subscribeDragState(() => setVersion((v) => v + 1));
    const u4 = layoutMode.subscribe(() => setVersion((v) => v + 1));
    const u5 = dragCrossScope.subscribe(() => setVersion((v) => v + 1));
    return () => { u3(); u4(); u5(); };
  }, []);

  // Esc 退出布局模式
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === "Escape" && layoutMode.enabled) layoutMode.set(false);
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  // root-edge 视觉
  const [rootVisual, setRootVisual] = useState<DropTarget | null>(null);
  useEffect(() => subscribeTarget(() => {
    setRootVisual(currentTarget?.kind === "root-edge" ? currentTarget : null);
  }), []);

  const tree = getTree();
  const lm = layoutMode.enabled;
  const scopeRejectedActive = getScopeRejected();

  return (
    <div
      ref={wrapperRef}
      className={"lm-root" + (lm ? " lm-on" : "")}
      style={scopeRejectedActive ? { ...WRAPPER_STYLE, cursor: "not-allowed" } : WRAPPER_STYLE}
    >
      <div className="lm-banner" data-od-id="lm-banner">
        <span>{t("layout.layoutModeTitle")}</span>
        <span className="hint">{t("layout.lmBannerHint")}</span>
        {/* 跨层拖拽：不常用的高级开关，只在布局编辑模式出现（用户反馈：
            常驻太小看不清、也不该占地方） */}
        {treeHasInnerLayout(tree) && (
          <button
            type="button"
        data-od-id="lm-scope-toggle"
        aria-pressed={dragCrossScope.enabled}
        title={t("layout.crossScopeHint")}
        onClick={() => dragCrossScope.toggle()}
        style={{
          display: "flex", alignItems: "center", gap: 6,
          marginLeft: 12, padding: "4px 14px", borderRadius: 8,
          border: `1.5px solid ${dragCrossScope.enabled ? "var(--fg-inverse)" : "var(--lm-accent)"}`,
          backgroundColor: dragCrossScope.enabled ? "var(--lm-accent)" : "transparent",
          color: dragCrossScope.enabled ? "var(--fg-inverse)" : "var(--lm-accent)",
          cursor: "pointer", fontSize: "calc(var(--font-scale, 1) * 13px)",
          fontFamily: "var(--font-sans)", fontWeight: 700,
          boxShadow: dragCrossScope.enabled ? "var(--shadow-sm)" : "none",
          transition: "background-color .15s, color .15s",
        }}
      >
        <span aria-hidden="true">⇅</span>
        {t("layout.crossScopeToggle")}
        {dragCrossScope.enabled ? ` · ${t("layout.crossScopeOnShort")}` : ""}
      </button>
        )}
        <span style={{ flex: 1 }} />
        <span className="key">Esc</span>
        <span className="hint">{t("layout.lmEscHint")}</span>
      </div>

      {/* 拖拽时悬停在「跨层被禁用」区域 → 明确告诉用户为什么放不进去 */}
      {scopeRejectedActive && (
        <div
          data-od-id="lm-scope-rejected"
          style={{
            position: "absolute", left: "50%", top: 10, transform: "translateX(-50%)",
            zIndex: 40, padding: "5px 14px", borderRadius: 8,
            backgroundColor: "var(--bg-surface)", border: "1px solid var(--semantic-error, #e5484d)",
            color: "var(--semantic-error, #e5484d)", fontSize: "calc(var(--font-scale, 1) * 11.5px)",
            fontFamily: "var(--font-sans)", fontWeight: 600, pointerEvents: "none",
            boxShadow: "var(--shadow-sm)", whiteSpace: "nowrap",
          }}
        >
          {t("layout.crossScopeBlocked")}
        </div>
      )}
      <LayoutNodeView node={tree} probe={__tabLayoutProbe} scope={ROOT_SCOPE} />
      {rootVisual && rootVisual.kind === "root-edge" && <RootEdgeOverlay side={rootVisual.side} />}
      <IconPicker />
      <button type="button" className="lm-exit" onClick={() => layoutMode.set(false)} data-od-id="lm-exit">
        <Check size={15} /> {t("layout.exitLayout")}
      </button>
    </div>
  );
}
