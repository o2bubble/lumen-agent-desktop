// messageTime.ts — 消息时间显示的智能格式化（今天只显示时分，跨天带日期）

export function formatMessageTime(
  timestamp: number,
  now: number = Date.now(),
  yesterdayLabel: string = "昨天"
): string {
  const d = new Date(timestamp);
  const n = new Date(now);
  const pad = (x: number) => String(x).padStart(2, "0");
  const hhmm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const sameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

  if (sameDay(d, n)) return hhmm;
  const yesterday = new Date(n.getFullYear(), n.getMonth(), n.getDate() - 1);
  if (sameDay(d, yesterday)) return `${yesterdayLabel} ${hhmm}`;
  if (d.getFullYear() === n.getFullYear()) return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hhmm}`;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hhmm}`;
}

/**
 * 会话列表用的**紧凑**日期（侧栏窄，没法像消息那样带完整时分）。
 *
 *   今天   → 14:32
 *   昨天   → 昨天
 *   今年   → 11-16
 *   更早   → 2025-11-16
 *
 * 目的是「扫一眼就能区分新旧」，精确到分钟对找会话没帮助，反而占宽度。
 * 完整时间放 `title` 悬浮提示里（见 SessionPanel）。
 */
export function formatSessionDate(
  timestamp: number,
  now: number = Date.now(),
  yesterdayLabel: string = "昨天"
): string {
  const d = new Date(timestamp);
  const n = new Date(now);
  const pad = (x: number) => String(x).padStart(2, "0");
  const sameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

  if (sameDay(d, n)) return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const yesterday = new Date(n.getFullYear(), n.getMonth(), n.getDate() - 1);
  if (sameDay(d, yesterday)) return yesterdayLabel;
  if (d.getFullYear() === n.getFullYear()) return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 悬浮提示用的完整时间：YYYY-MM-DD HH:MM。 */
export function formatFullDateTime(timestamp: number): string {
  const d = new Date(timestamp);
  const pad = (x: number) => String(x).padStart(2, "0");
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}`
  );
}
