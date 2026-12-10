// ── 等元素真正可见后再放光标 ──
//
// 场景（用户实测回归）：聊天输入区在折叠面板里时，内容区是 display:none。
// 从消息里「回复」会插入引用并把光标放到「」中间 —— 但此刻面板还没展开，
// Chromium 里 focus() 对不可渲染元素是 no-op、选区也渲染不出来。
// 布局侧的「更新时自动展开」是在同一个事件之后异步完成的（React flush），
// 插入时的光标定位因此落空：面板打开了、文字预填了，光标却不在括号里。
//
// 做法：可见就立即定位（无回归）；不可见则逐帧重试，直到：
//  · 元素可见 → focus + 设选区；
//  · 超过期限（默认 2s）→ 放弃；
//  · 节点已从 DOM 移除（重渲染替换）→ 放弃；
//  · 用户已经聚焦到别处 → 放弃（不能事后抢焦点）。

export interface CaretWhenVisibleOptions {
  /** 等待上限（毫秒），默认 2000 */
  deadlineMs?: number;
  /** 帧调度器，默认 requestAnimationFrame；测试可注入 */
  raf?: (cb: () => void) => void;
  /** 时钟，默认 Date.now；测试可注入 */
  now?: () => number;
}

/**
 * 把光标放到 `node` 的 `offset` 处；元素当前不可见时等它可见再放。
 *
 * 可见性用 `getClientRects().length > 0` 判定 —— display:none 的子树恒为空，
 * 比 offsetParent 可靠（后者在有 fixed 定位祖先时会误判）。
 */
export function setCaretWhenVisible(
  el: HTMLElement,
  node: Node,
  offset: number,
  opts: CaretWhenVisibleOptions = {},
): void {
  const deadlineMs = opts.deadlineMs ?? 2000;
  const raf = opts.raf ?? ((cb: () => void) => { requestAnimationFrame(cb); });
  const now = opts.now ?? Date.now;
  const deadline = now() + deadlineMs;
  // 触发本次插入时谁有焦点（通常是刚点的「回复」按钮）——它随后可能被移除，
  // activeElement 会落回 body。只有**换成了别的新元素**才说明用户主动去了别处。
  const baseline = typeof document !== "undefined" ? document.activeElement : null;

  const attempt = (): boolean => {
    if (!el.isConnected || !el.contains(node)) return true; // 没救了，放弃
    if (el.getClientRects().length === 0) return false;     // 还被折叠着（display:none）
    const ae = document.activeElement;
    if (ae && ae !== baseline && ae !== document.body && ae !== document.documentElement
      && ae !== el && !el.contains(ae)) {
      return true; // 用户已经去别处了，别抢
    }
    el.focus();
    const sel = window.getSelection();
    const range = document.createRange();
    try {
      range.setStart(node, offset);
    } catch {
      return true; // 节点被重渲染替换
    }
    range.collapse(true);
    sel?.removeAllRanges();
    sel?.addRange(range);
    return true;
  };

  if (attempt()) return;
  const tick = () => {
    if (now() > deadline) return;
    if (attempt()) return;
    raf(tick);
  };
  raf(tick);
}
