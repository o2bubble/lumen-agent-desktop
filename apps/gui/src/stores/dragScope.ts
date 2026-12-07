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
