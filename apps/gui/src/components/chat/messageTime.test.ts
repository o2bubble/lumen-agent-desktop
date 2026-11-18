import { describe, it, expect } from "vitest";
import { formatMessageTime, formatSessionDate, formatFullDateTime } from "./messageTime";

const now = new Date(2026, 7, 13, 12, 0, 0).getTime(); // 2026-08-13 12:00 本地

describe("formatMessageTime", () => {
  it("今天 → 只显示时分", () => {
    expect(formatMessageTime(new Date(2026, 7, 13, 9, 5).getTime(), now)).toBe("09:05");
  });

  it("昨天 → 昨天 + 时分", () => {
    expect(formatMessageTime(new Date(2026, 7, 12, 23, 40).getTime(), now)).toBe("昨天 23:40");
  });

  it("今年其他天 → MM-DD + 时分", () => {
    expect(formatMessageTime(new Date(2026, 7, 1, 8, 30).getTime(), now)).toBe("08-01 08:30");
  });

  it("跨年 → YYYY-MM-DD + 时分", () => {
    expect(formatMessageTime(new Date(2025, 11, 31, 20, 15).getTime(), now)).toBe("2025-12-31 20:15");
  });

  it("yesterdayLabel 可自定义", () => {
    expect(formatMessageTime(new Date(2026, 7, 12, 10, 0).getTime(), now, "Yesterday")).toBe("Yesterday 10:00");
  });
});

// ── 会话列表用的紧凑日期（2026-11-17）──
//
// 侧栏窄，放不下「昨天 23:40」这种。目的是"扫一眼区分新旧"，
// 精确到分钟对找会话没帮助。
describe("formatSessionDate", () => {
  it("今天 → 只给时分", () => {
    expect(formatSessionDate(new Date(2026, 7, 13, 9, 5).getTime(), now)).toBe("09:05");
  });

  it("昨天 → 只给「昨天」，不带时分", () => {
    expect(formatSessionDate(new Date(2026, 7, 12, 23, 40).getTime(), now)).toBe("昨天");
  });

  it("今年其他天 → MM-DD", () => {
    expect(formatSessionDate(new Date(2026, 7, 1, 8, 30).getTime(), now)).toBe("08-01");
  });

  it("跨年 → YYYY-MM-DD", () => {
    expect(formatSessionDate(new Date(2025, 11, 31, 20, 15).getTime(), now)).toBe("2025-12-31");
  });

  it("yesterdayLabel 可自定义", () => {
    expect(formatSessionDate(new Date(2026, 7, 12, 10, 0).getTime(), now, "Yesterday")).toBe("Yesterday");
  });

  it("长度可控：最长的跨年格式也只有 10 个字符", () => {
    expect(formatSessionDate(new Date(2025, 0, 1, 0, 0).getTime(), now).length).toBe(10);
  });
});

describe("formatFullDateTime", () => {
  it("悬浮提示给完整年月日时分", () => {
    expect(formatFullDateTime(new Date(2026, 7, 13, 9, 5).getTime())).toBe("2026-08-13 09:05");
  });
});
