/**
 * 布局折叠/展开的 FLIP 动画数学 —— 纯函数，供单测。
 *
 * ## 为什么需要 FLIP
 *
 * 折叠/展开改的是 **flex 比例**（`flex: 0 1 40%` ↔ `0 0 auto`）。
 * CSS `transition` 对 `flex-basis` 这类布局值**不生效**（不是可插值属性），
 * 所以只靠 CSS 做不出过渡。
 *
 * FLIP 的做法：
 *  1. **F**irst —— 变化前量一遍各子节点的矩形；
 *  2. **L**ast —— 让浏览器按新布局排好，再量一遍；
 *  3. **I**nvert —— 用 `transform` 把每个子节点"拉回"旧位置；
 *  4. **P**lay —— 下一帧去掉 transform，配合 transition 过渡回零。
 *
 * 这样动画只发生在合成层（transform），不触发布局重排。
 */

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FlipDelta {
  /** 平移补偿（像素）：加到 transform 上能把元素"拉回"旧位置 */
  dx: number;
  dy: number;
  /** 缩放补偿：旧尺寸 / 新尺寸（某维为 0 时该维取 1，避免除零） */
  sx: number;
  sy: number;
}

/**
 * 算出「从 last 拉回 first」所需的补偿。
 *
 * 用左上角对齐 + 缩放（而不是只做平移）—— 因为面板本身是往一个方向伸缩，
 * 只平移会让内容瞬间变形；缩放能让内容跟着"长/缩"。
 *
 * 尺寸变化为 0（或新尺寸为 0）时该维不做缩放。
 */
export function flipDelta(first: Rect, last: Rect): FlipDelta {
  const sx = last.width > 0 ? first.width / last.width : 1;
  const sy = last.height > 0 ? first.height / last.height : 1;
  return {
    dx: first.x - last.x,
    dy: first.y - last.y,
    sx: Number.isFinite(sx) && sx > 0 ? sx : 1,
    sy: Number.isFinite(sy) && sy > 0 ? sy : 1,
  };
}

/** 补偿是否小到不值得播动画（避免 1px 抖动也走一遍 rAF）。 */
export function isNegligible(delta: FlipDelta, pxThreshold = 2): boolean {
  const scaleNoise = Math.abs(delta.sx - 1) < 0.01 && Math.abs(delta.sy - 1) < 0.01;
  return Math.abs(delta.dx) < pxThreshold && Math.abs(delta.dy) < pxThreshold && scaleNoise;
}

/** 补偿量转成 CSS transform 字符串（以左上角为原点）。 */
export function flipTransform(delta: FlipDelta): string {
  const scale = delta.sx !== 1 || delta.sy !== 1 ? ` scale(${delta.sx}, ${delta.sy})` : "";
  const move = delta.dx !== 0 || delta.dy !== 0 ? ` translate(${delta.dx}px, ${delta.dy}px)` : "";
  return `${move}${scale}`.trim() || "none";
}

/** 折叠/展开动画时长（毫秒）。用户要求"稍微长一点"，取 260ms。 */
export const COLLAPSE_ANIM_MS = 260;

/** 动画曲线 —— 先快后缓，收尾柔和不突兀。 */
export const COLLAPSE_ANIM_EASING = "cubic-bezier(0.22, 1, 0.36, 1)";

// ── flex 动画（折叠/展开）──
//
// 布局值（flex-basis）不能靠 CSS transition 过渡 `auto` ↔ 百分比；
// 但 Web Animations API 用**两端都给像素**的关键帧可以平滑插值。
// 触发条件严格限定为「某个子节点的折叠/隐藏/悬停展开状态变了」——
// 窗口缩放、分隔条拖动都不走这条路径（那些必须即时跟手）。

/** 一个子节点的可见性签名，用来判断这次渲染是否发生了折叠类变化。 */
export function visibilitySignature(entries: {
  id: string;
  visibility?: string;
  hoverOpened: boolean;
}[]): string {
  return entries.map((e) => `${e.id}:${e.visibility ?? "expanded"}:${e.hoverOpened ? 1 : 0}`).join("|");
}

/** 这次渲染是否该播 flex 动画。prev 为 null（首次挂载）时不播。 */
export function shouldAnimateFlex(prevSig: string | null, nextSig: string): boolean {
  return prevSig !== null && prevSig !== nextSig;
}

/**
 * 生成 flex-basis 关键帧。
 *
 * 两端都给像素 → 浏览器逐帧插值布局值；动画结束后（fill:none）
 * 回落到 CSS 的最终值（与目标像素一致，无跳动）。
 * 变化小于 2px 的不生成（避免抖动）。
 */
export function flexKeyframes(fromPx: number, toPx: number): { flexBasis: string }[] | null {
  if (!Number.isFinite(fromPx) || !Number.isFinite(toPx)) return null;
  if (Math.abs(toPx - fromPx) < 2) return null;
  return [{ flexBasis: `${fromPx}px` }, { flexBasis: `${toPx}px` }];
}

/** 是否尊重系统的「减少动态效果」。 */
export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
