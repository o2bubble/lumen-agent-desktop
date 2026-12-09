import { describe, it, expect } from "vitest";
import {
  visibilitySignature, shouldAnimateFlex, flexKeyframes,
  flipDelta, isNegligible, flipTransform,
  COLLAPSE_ANIM_MS,
} from "./layoutFlip";

describe("visibilitySignature / shouldAnimateFlex", () => {
  it("签名随折叠状态与悬停变化", () => {
    const a = visibilitySignature([{ id: "g1", visibility: "collapsed", hoverOpened: false }]);
    const b = visibilitySignature([{ id: "g1", visibility: "expanded", hoverOpened: false }]);
    const c = visibilitySignature([{ id: "g1", visibility: "collapsed", hoverOpened: true }]);
    expect(a).not.toBe(b);
    expect(a).not.toBe(c);
  });

  it("首次挂载（prev=null）不播动画", () => {
    expect(shouldAnimateFlex(null, "g1:expanded:0")).toBe(false);
  });

  it("签名变化才播", () => {
    expect(shouldAnimateFlex("g1:expanded:0", "g1:collapsed:0")).toBe(true);
    expect(shouldAnimateFlex("g1:expanded:0", "g1:expanded:0")).toBe(false);
  });
});

describe("flexKeyframes", () => {
  it("两端都是像素", () => {
    expect(flexKeyframes(400, 29)).toEqual([{ flexBasis: "400px" }, { flexBasis: "29px" }]);
  });

  it("变化 < 2px 不生成（避免抖动）", () => {
    expect(flexKeyframes(100, 100.5)).toBeNull();
    expect(flexKeyframes(100, 101)).toBeNull();
    expect(flexKeyframes(100, 103)).not.toBeNull();
  });

  it("非法输入不生成", () => {
    expect(flexKeyframes(NaN, 100)).toBeNull();
    expect(flexKeyframes(100, Infinity)).toBeNull();
  });
});

describe("时长与曲线", () => {
  it("动画时长 >= 200ms（用户要求稍微长一点）", () => {
    expect(COLLAPSE_ANIM_MS).toBeGreaterThanOrEqual(200);
  });
});

describe("FLIP 数学（保留的通用工具）", () => {
  it("flipDelta 计算位移与缩放", () => {
    const d = flipDelta({ x: 0, y: 0, width: 400, height: 300 }, { x: 0, y: 0, width: 200, height: 300 });
    expect(d.dx).toBe(0);
    expect(d.sx).toBe(2);
    expect(d.sy).toBe(1);
  });

  it("isNegligible 对微小变化返回 true", () => {
    expect(isNegligible({ dx: 0.5, dy: 0, sx: 1, sy: 1 })).toBe(true);
    expect(isNegligible({ dx: 40, dy: 0, sx: 1, sy: 1 })).toBe(false);
  });

  it("flipTransform 无补偿时返回 none", () => {
    expect(flipTransform({ dx: 0, dy: 0, sx: 1, sy: 1 })).toBe("none");
  });
});
