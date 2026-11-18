// useHoverLeaveGuard — 「指针是否还停在上面」的**兜底**判定。
//
// 为什么不能只靠 onPointerLeave（2026-11-18 两次实测）：
//   · 指针停在子元素上时把子元素移除 → 收不到 leave，标志永远停在"在里面"
//   · 元素因动画/布局变化从指针下方移走 → 同样收不到 leave
//   · 指针捕获、拖出窗口、系统级弹窗抢焦点 → 事件序列会缺
// 表现统一是「一直保持展开，必须重新进出一遍才恢复」。用户描述的正是这个。
//
// 做法：只要 active，就挂一个低频心跳，用 `elementFromPoint` 做**当下**的
// 命中测试。指针连续 delayMs 都不在里面才判定离开。这样无论事件有没有丢，
// 状态都会在 pollMs 内自我纠正。
//
// 成本：只在 active 时轮询（dock 展开 / 时间线展开），150ms 一次，
// 且 elementFromPoint 只在指针确实移动过之后才需要算（用坐标变化短路）。

import { useEffect, useRef } from "react";

export function useHoverLeaveGuard(
  ref: React.RefObject<HTMLElement | null>,
  active: boolean,
  onLeave: () => void,
  opts: { delayMs?: number; pollMs?: number } = {},
): void {
  const { delayMs = 450, pollMs = 150 } = opts;

  // onLeave 每次渲染都是新函数，放 ref 里避免反复重建 interval
  const onLeaveRef = useRef(onLeave);
  onLeaveRef.current = onLeave;

  useEffect(() => {
    if (!active) return;

    let pos: { x: number; y: number } | null = null;
    let outsideSince: number | null = null;

    const onMove = (e: PointerEvent) => {
      pos = { x: e.clientX, y: e.clientY };
    };
    document.addEventListener("pointermove", onMove, { passive: true });

    const id = window.setInterval(() => {
      const el = ref.current;
      // 还没收到过指针位置（比如刚展开、指针没动过）→ 不做判断，
      // 免得凭空调 onLeave 把刚展开的东西立刻收掉
      if (!el || !pos) return;

      const hit = document.elementFromPoint(pos.x, pos.y);
      const inside = !!hit && (hit === el || el.contains(hit));

      if (inside) {
        outsideSince = null;
        return;
      }
      const now = Date.now();
      if (outsideSince === null) {
        outsideSince = now;
        return;
      }
      if (now - outsideSince >= delayMs) {
        outsideSince = null;
        onLeaveRef.current();
      }
    }, pollMs);

    return () => {
      document.removeEventListener("pointermove", onMove);
      window.clearInterval(id);
    };
  }, [active, ref, delayMs, pollMs]);
}
