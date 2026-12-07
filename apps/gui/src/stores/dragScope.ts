/**
 * dragScope — 拖拽作用域裁决
 *
 * 布局树只有两类**作用域**：
 *  - 外层根（`ROOT_SCOPE`）：全局布局树；窗口四边的落点也属于它
 *  - 某个标签的内部布局根（`tabScope(tabId)`）：标签自带布局（Ticket 3）的子树
 *
 * 默认只接受**同作用域**落点；开关「跨层拖拽」后才放开跨作用域。
 * 只做裁决，不碰 DOM / 模块级注册表 —— 注册机制不变，作用域过滤加在
 * `computeDropTarget` 的候选筛选这一步。纯函数，供单测（先例：utils/linkOpen）。
 */

/** 当前拖拽模式 */
export type TargetMode = "same-scope" | "cross-scope";

/** 作用域标识。外层根用保留串，标签内部用 `tab:<tabId>`。 */
export type DragScope = string;

export const ROOT_SCOPE: DragScope = "root";

export function tabScope(tabId: string): DragScope {
  return `tab:${tabId}`;
}

export function isRootScope(scope: DragScope): boolean {
  return scope === ROOT_SCOPE;
}

export function sameScope(a: DragScope, b: DragScope): boolean {
  return a === b;
}

/**
 * 候选目标是否接受。
 *
 * @param mode        当前模式（same-scope = 默认；cross-scope = 跨层开关已开）
 * @param sourceScope 拖拽来源作用域；null = 不走布局树源的拖拽（如浮窗→树），
 *                    保持既有行为，一律接受
 * @param targetScope 候选目标的作用域（窗口四边 = ROOT_SCOPE）
 */
export function shouldAcceptTarget(
  mode: TargetMode,
  sourceScope: DragScope | null,
  targetScope: DragScope,
): boolean {
  if (sourceScope === null) return true;
  if (sameScope(sourceScope, targetScope)) return true;
  return mode === "cross-scope";
}

/**
 * 拖拽来源作用域 —— 纯函数，供 `prepareDrag` 调用。
 *
 * **不要用「渲染栈顶」推断**：React 的布局效应子先于父执行，根 LayoutRenderer
 * 会把 ROOT_SCOPE 压在子级 tabScope 之上；且隐藏的挂载层同样入栈。结果是
 * 来源总被记成 root ——「内部拖出」被当成同层放行、「外部拖进」被当成跨层拒绝，
 * 两个方向都错。
 *
 * 来源只能由**源组属于哪棵树**决定：在某个标签的内部布局里就是那个标签的作用域，
 * 否则是外层根；从浮窗发起的拖拽无作用域（null，一律放行）。
 */
export function resolveSourceScope(
  ownerTabId: string | null,
  fromFloating: boolean,
): DragScope | null {
  if (fromFloating) return null;
  return ownerTabId ? tabScope(ownerTabId) : ROOT_SCOPE;
}

/** 一个已知矩形的候选落点（组注册表里的一项）。 */
export interface GroupCandidate {
  groupId: string;
  scope: DragScope;
  rect: { left: number; top: number; width: number; height: number };
}

/**
 * 在候选组里挑**最内层**的那个（面积最小且包含鼠标点）。
 *
 * 为什么不用 `document.elementFromPoint` + `closest('[data-group-id]')`：
 * 拖拽开始时会把所有滚动容器的 `pointer-events` 置为 none（老逻辑，防止滚动面板
 * 挡住命中测试）。`pointer-events` 会**继承到后代** —— 内部布局整个嵌在外层标签
 * 的滚动内容区里，于是内部组全部不可命中，`closest` 永远落到外层组：
 * 高亮显示在外层、松手也落在外层（用户实测）。
 *
 * 按**注册矩形**做命中不碰 DOM 样式，嵌套时取面积最小者即可稳定选中内层。
 * 浮窗遮挡在调用方先处理（那一层仍需要 DOM 命中）。
 */
export function pickInnermostGroup(
  mouse: { x: number; y: number },
  candidates: readonly GroupCandidate[],
  accept: (scope: DragScope) => boolean,
): GroupCandidate | null {
  let best: GroupCandidate | null = null;
  let bestArea = Infinity;
  for (const c of candidates) {
    const r = c.rect;
    if (r.width <= 0 || r.height <= 0) continue;          // 折叠 / 隐藏的组没有面积
    if (mouse.x < r.left || mouse.x > r.left + r.width) continue;
    if (mouse.y < r.top || mouse.y > r.top + r.height) continue;
    if (!accept(c.scope)) continue;                        // 先看几何，再问作用域
    const area = r.width * r.height;
    if (area < bestArea) { best = c; bestArea = area; }
  }
  return best;
}

// ── 浮窗贴边吸附 ──
//
// 用户把浮窗拖到容器边缘附近松开 → 吸附到那条边并收成一条窄条；悬停展开。
// 纯几何判定，不碰 DOM —— 贴哪条边、贴在哪，都能直接单测。

import type { EdgeSide } from "../types/layout";
export type { EdgeSide };

/** 浮窗矩形（左上角 + 尺寸）。 */
export interface FloatRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * 判定该不该吸附、吸到哪。
 *
 * 规则：
 *  - 距某条边 **≤ threshold** 才吸附；四条边里取最近的那条
 *  - 比 threshold 远 → 不吸附（返回 null）
 *  - 吸附后沿边方向的位置会被夹进容器（条不能在角上露出去）
 *
 * 左右两边吸附时保留 `y`，上下两边吸附时保留 `x` —— 只有垂直方向的那条边
 * 才把浮窗贴到边上，另一维保持用户拖到的位置。
 */
export function snapToEdge(
  rect: FloatRect,
  area: { width: number; height: number },
  threshold = 24,
): { edge: EdgeSide; x: number; y: number } | null {
  const dists: { edge: EdgeSide; d: number; x: number; y: number }[] = [
    { edge: "left",   d: rect.x,                            x: 0,                              y: rect.y },
    { edge: "right",  d: area.width - (rect.x + rect.width), x: area.width - rect.width,       y: rect.y },
    { edge: "top",    d: rect.y,                             x: rect.x,                         y: 0 },
    { edge: "bottom", d: area.height - (rect.y + rect.height), x: rect.x,                      y: area.height - rect.height },
  ];
  // 越界（d < 0）按 0 处理 —— 拖拽过程中浮窗可能已经被夹到边界上，
  // 此时「距离」算出来是负的，但它明明就贴在边上，该吸附。
  const dist = (d: number) => Math.max(0, d);
  let best: (typeof dists)[number] | null = null;
  for (const c of dists) {
    const d = dist(c.d);
    if (d > threshold) continue;                    // 这一边不够近
    if (!best || d < best.d) { best = { ...c, d }; }
  }
  if (!best) return null;
  return {
    edge: best.edge,
    x: Math.max(0, Math.min(area.width - rect.width, best.x)),
    y: Math.max(0, Math.min(area.height - rect.height, best.y)),
  };
}

/** 收缩成条时的厚度（像素）。够窄不挡事，又够宽能点中。 */
export const EDGE_STRIP_PX = 10;

/**
 * 贴边收缩态的矩形。
 *
 * 左右两条边：宽度变条宽、高度保持；上下两条边：高度变条宽、宽度保持。
 * 位置贴在那条边上，并沿边夹进容器。
 */
export function edgeStripRect(
  rect: FloatRect,
  edge: EdgeSide,
  area: { width: number; height: number },
): FloatRect {
  if (edge === "left" || edge === "right") {
    return {
      x: edge === "left" ? 0 : Math.max(0, area.width - EDGE_STRIP_PX),
      y: Math.max(0, Math.min(area.height - rect.height, rect.y)),
      width: EDGE_STRIP_PX,
      height: Math.min(area.height, rect.height),
    };
  }
  return {
    x: Math.max(0, Math.min(area.width - rect.width, rect.x)),
    y: edge === "top" ? 0 : Math.max(0, area.height - EDGE_STRIP_PX),
    width: Math.min(area.width, rect.width),
    height: EDGE_STRIP_PX,
  };
}
