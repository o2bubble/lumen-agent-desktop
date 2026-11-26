import { describe, it, expect } from "vitest";
import { anchorPan } from "./useContentZoom";

// 变换式：s = O + pan + z·(q − O)
const screenOf = (
  q: { x: number; y: number },
  pan: { x: number; y: number },
  origin: { x: number; y: number },
  z: number,
) => ({ x: origin.x + pan.x + z * (q.x - origin.x), y: origin.y + pan.y + z * (q.y - origin.y) });

/** 光标下的那个点（缩放前）—— 缩放后必须还在同一屏幕位置。 */
const pointUnderCursor = (
  cursor: { x: number; y: number },
  pan: { x: number; y: number },
  origin: { x: number; y: number },
  z: number,
) => ({
  x: origin.x + (cursor.x - origin.x - pan.x) / z,
  y: origin.y + (cursor.y - origin.y - pan.y) / z,
});

describe("anchorPan", () => {
  const cases = [
    { name: "原点在左上角（旧行为）", origin: { x: 0, y: 0 } },
    { name: "原点在中心（查看器）", origin: { x: 400, y: 300 } },
  ];

  for (const c of cases) {
    it(`${c.name}：放大后，光标下的点停在原地`, () => {
      const pan = { x: 20, y: -10 };
      const cursor = { x: 333, y: 210 };
      const z = 1;
      const z2 = 1.5;
      const q = pointUnderCursor(cursor, pan, c.origin, z);
      const pan2 = anchorPan(pan, cursor, c.origin, z2 / z);
      const after = screenOf(q, pan2, c.origin, z2);
      expect(after.x).toBeCloseTo(cursor.x, 6);
      expect(after.y).toBeCloseTo(cursor.y, 6);
    });

    it(`${c.name}：缩小后同样锚定`, () => {
      const pan = { x: -40, y: 25 };
      const cursor = { x: 120, y: 460 };
      const z = 2;
      const z2 = 0.8;
      const q = pointUnderCursor(cursor, pan, c.origin, z);
      const pan2 = anchorPan(pan, cursor, c.origin, z2 / z);
      const after = screenOf(q, pan2, c.origin, z2);
      expect(after.x).toBeCloseTo(cursor.x, 6);
      expect(after.y).toBeCloseTo(cursor.y, 6);
    });
  }

  it("放大倍数不变（ratio=1）时平移量不变", () => {
    const pan = { x: 12, y: 34 };
    expect(anchorPan(pan, { x: 100, y: 200 }, { x: 50, y: 60 }, 1)).toEqual(pan);
  });

  it("原点(left,top) 的结果与原始公式逐字一致", () => {
    // 原始实现：pan' = m − (m − pan)·(nz/z)，不能因为这次改动而变化
    const pan = { x: 7, y: 9 };
    const m = { x: 55, y: 77 };
    const r = 1.15;
    const got = anchorPan(pan, m, { x: 0, y: 0 }, r);
    expect(got.x).toBe(m.x - (m.x - pan.x) * r);
    expect(got.y).toBe(m.y - (m.y - pan.y) * r);
  });

  it("原点在中心 + pan=0 时，缩放围绕中心进行（左右对称）", () => {
    // 光标恰在中心 → 无论缩放多少倍，pan 都应保持 0（中心不动）
    const origin = { x: 400, y: 300 };
    const got = anchorPan({ x: 0, y: 0 }, { x: 400, y: 300 }, origin, 2);
    expect(got.x).toBeCloseTo(0, 6);
    expect(got.y).toBeCloseTo(0, 6);
  });
});
