// ── 分隔条拖动数学测试 ──
// 回归锁: 隐藏一侧子节点后, 另一侧分隔条必须仍可拖动。
// 曾因 childRefs.current.filter(Boolean) 压缩数组(索引前移) + 顺序游标回写,
// 导致 px[dividerIndex+1] 取到 undefined → NaN → flex 无效 → 完全拖不动(用户实测)。

import { describe, it, expect } from "vitest";
import { applyDividerDelta, sizesFromDomPx } from "./LayoutRenderer";

describe("applyDividerDelta — 拖动中", () => {
  it("全部可见: 相邻两面板此消彼长, 归一化到 100%", () => {
    const out = applyDividerDelta([200, 800], 0, 100, [true, true])!;
    expect(out).toEqual([30, 70]); // (200+100)/1000, (800-100)/1000
  });

  it("首个子节点隐藏(idx0): 索引仍与 children 对齐, 拖动可用(核心回归)", () => {
    // children = [隐藏, A, B], dividerIndex=1(A|B 之间)
    // 修复前: filter(Boolean) 压缩 → px[2]=undefined → NaN → 完全拖不动
    const out = applyDividerDelta([0, 300, 700], 1, 50, [false, true, true])!;
    expect(out).toEqual([0, 35, 65]); // (300+50)/1000, (700-50)/1000
  });

  it("归一化只算可见元素(隐藏节点不稀释比例)", () => {
    // 隐藏的 0 若被计入 total, 可见两panel 之和会 <100 → 容器留白
    const out = applyDividerDelta([0, 500, 500], 1, 0, [false, true, true])!;
    expect(out[1] + out[2]).toBeCloseTo(100, 5);
  });

  it("相邻面板隐藏 → 返回 null(不可拖动, 不把空间分给隐藏节点)", () => {
    expect(applyDividerDelta([500, 0, 500], 0, 50, [true, false, true])).toBeNull();
    expect(applyDividerDelta([500, 500, 0], 1, 50, [true, true, false])).toBeNull();
  });

  it("保留 80px 最小宽度(拖到极端不塌缩)", () => {
    const out = applyDividerDelta([200, 200], 0, -10_000, [true, true])!;
    expect(out[0]).toBeGreaterThan(0); // 未被拖成 0 或负数
    expect(out[0] + out[1]).toBeCloseTo(100, 5);
  });
});

describe("sizesFromDomPx — 松手回写", () => {
  it("索引与 children 对齐: 隐藏位写 0, 可见位按实测比例", () => {
    const out = sizesFromDomPx([0, 250, 750], [false, true, true], [20, 20, 60])!;
    expect(out).toEqual([0, 25, 75]);
  });

  it("回归: 不用顺序游标——隐藏节点不占位时不会把可见尺寸写错位", () => {
    // 旧实现 finalPx[vi++] 会把 25 写给 idx0(隐藏), 75 写给 idx1 → 完全错位
    const out = sizesFromDomPx([0, 250, 750], [false, true, true], [20, 20, 60])!;
    expect(out[0]).toBe(0);
    expect(out[1]).toBe(25);
    expect(out[2]).toBe(75);
  });

  it("全隐藏/总量 0 → null(不写入无意义尺寸)", () => {
    expect(sizesFromDomPx([0, 0], [false, false], [50, 50])).toBeNull();
  });

  it("恢复可见后尺寸总和仍为 100(隐藏期间拖动的结果可继续编辑)", () => {
    const out = sizesFromDomPx([300, 700], [true, true], [0, 30, 70])!;
    expect(out.reduce((a, b) => a + b, 0)).toBeCloseTo(100, 5);
  });
});

// ── 折叠条不参与 px 归一化（票 11 / 2026-12-18 自省修复）──
//
// 旧实现把 collapsed 折叠条的 DOM 宽度（~48px 内容条）也摊进归一化：
//   三列 [50,20,30] 里 C 折叠成 48px 条，拖 A|B 后 sizes 变成 [67.3, 26.4, 6.3]——
//   C 的 30% 虚拟权重被压成 6.3%，展开时只成一条窄缝。
// 新规则：折叠条保留 originalSizes[i]，其余可见节点按 keepTotal = 100 - 折叠份额 归一化。
// 未传 collapsed（旧调用形态）时行为逐位不变。

describe("sizesFromDomPx — 折叠条份额保留", () => {
  it("C 折叠：A|B 拖到 700/300 → A=49 B=21，C 仍 30，总和 100（旧实现 67.3/26.4/6.3）", () => {
    // finalPx: A 700、B 300、C 折叠条 48；collapsed=[false,false,true]
    const out = sizesFromDomPx([700, 300, 48], [true, true, true], [50, 20, 30], { collapsed: [false, false, true] })!;
    // 参与节点 = A、B；keepTotal = 70；A = 700/1000*70 = 49，B = 300/1000*70 = 21
    expect(out[0]).toBeCloseTo(49, 5);
    expect(out[1]).toBeCloseTo(21, 5);
    expect(out[2]).toBe(30); // 折叠份额原样保留
    expect(out.reduce((a, b) => a + b, 0)).toBeCloseTo(100, 5);
  });

  it("只有折叠条 + 两个展开节点：折叠条宽度不稀释展开节点比例（折叠条宽 48 与 480 结果相同）", () => {
    const narrow = sizesFromDomPx([500, 500, 48], [true, true, true], [40, 30, 30], { collapsed: [false, false, true] })!;
    const wide = sizesFromDomPx([500, 500, 480], [true, true, true], [40, 30, 30], { collapsed: [false, false, true] })!;
    expect(narrow).toEqual(wide);
    expect(narrow[0]).toBeCloseTo(35, 5); // 500/1000*70
    expect(narrow[1]).toBeCloseTo(35, 5);
    expect(narrow[2]).toBe(30);
  });

  it("hidden 位写 0，折叠位保留，其余展开节点按 100 - 折叠份额 归一化", () => {
    // children = [A(展开), B(hidden), C(折叠), D(展开)]；原 sizes [30, 10, 25, 35]
    const out = sizesFromDomPx(
      [600, 0, 48, 200], [true, false, true, true], [30, 10, 25, 35], { collapsed: [false, false, true, false] },
    )!;
    expect(out[1]).toBe(0); // hidden → 0
    expect(out[2]).toBe(25); // 折叠 → originalSizes[2]
    // keepTotal = 100 - 25 = 75；参与总 px = 600+200 = 800
    expect(out[0]).toBeCloseTo((600 / 800) * 75, 5);
    expect(out[3]).toBeCloseTo((200 / 800) * 75, 5);
    expect(out.reduce((a, b) => a + b, 0)).toBeCloseTo(100, 5);
  });

  it("没有可拖动展开节点（只剩折叠条）→ 原样返回，不改写 sizes", () => {
    const original = [50, 50];
    const out = sizesFromDomPx([48, 48], [true, true], original, { collapsed: [true, true] })!;
    expect(out).toEqual(original);
  });

  it("不传 collapsed 时与旧行为逐位一致（向后兼容）", () => {
    expect(sizesFromDomPx([250, 750], [true, true], [50, 50])).toEqual([25, 75]);
  });
});

// ── 拖动分母 = 容器总宽（修复「松手后侧边栏比松手位置窄一截」）──
//
// 旧实现：拖动中 pct 除以「参与节点像素和」（漏掉折叠条 48px、分隔条 8px）；
// 松手回写又按 keepTotal 归一化，且没扣掉吸收者重排时 flex-grow 会分走的 free
// → 松手后中心面板比拖动位置窄 ~57px（1920 宽实测）、右侧面板跟着变窄。

describe("applyDividerDelta — totalSize 作分母", () => {
  it("带折叠条：pct 按容器总宽，解析回像素 + 固定项 = 容器宽（不溢出不留白）", () => {
    // 三列 [折叠条 48, A 1297.18, B 558.82]，W=1920，两条分隔条各 8
    const out = applyDividerDelta([48, 1297.18, 558.82], 1, 100, [false, true, true], 1920)!;
    expect(out[0]).toBe(0);
    expect(out[1]).toBeCloseTo((1297.18 + 100) / 1920 * 100, 3);
    expect(out[2]).toBeCloseTo((558.82 - 100) / 1920 * 100, 3);
    expect(((out[1] + out[2]) / 100) * 1920 + 48 + 16).toBeCloseTo(1920, 3);
  });

  it("不传 totalSize：退回参与节点和（旧语义）", () => {
    const out = applyDividerDelta([200, 800], 0, 100, [true, true])!;
    expect(out).toEqual([30, 70]);
  });
});

describe("sizesFromDomPx — 折叠条 + absorb：松手回写复现拖动位置", () => {
  const orig = [21, 49.89473684210526, 29.105263157894736];
  const W = 1920;

  it("吸收者扣掉 flex-grow 分走的 free 再归一化（重渲染后位置 == 松手位置）", () => {
    // 拖动到 center=1397.18、chat=458.82（和 1856 + 折叠条 48 + 分隔条 16 = 1920）
    const out = sizesFromDomPx([48, 1397.18, 458.82], [false, true, true], orig, {
      collapsed: [true, false, false],
      absorb: [0, 21, 0], // center 吸收折叠条让出的 21 份额
      totalSize: W,
    })!;
    expect(out[0]).toBe(21); // 折叠条份额原样保留
    expect(out[1]).toBeCloseTo(55.103, 2);
    expect(out[2]).toBeCloseTo(23.897, 2);
    expect(out.reduce((a, b) => a + b, 0)).toBeCloseTo(100, 5);
    // 重渲染：basis + grow 分走的 free 还原出松手位置
    const basis1 = (out[1] / 100) * W;
    const basis2 = (out[2] / 100) * W;
    const free = W - 48 - 16 - basis1 - basis2;
    expect(basis1 + free).toBeCloseTo(1397.18, 1);
    expect(basis2).toBeCloseTo(458.82, 1);
  });

  it("没有提供 absorb / totalSize 时退回旧公式（向后兼容）", () => {
    const out = sizesFromDomPx([700, 300, 48], [true, true, true], [50, 20, 30], {
      collapsed: [false, false, true],
    })!;
    expect(out[0]).toBeCloseTo(49, 5);
    expect(out[1]).toBeCloseTo(21, 5);
    expect(out[2]).toBe(30);
  });

  it("(finalPx - growShare) 被夹到 0 时总和仍为 100（差额摊回）", () => {
    // 吸收者（idx0）的 finalPx 50 < growShare 81.6 → 夹到 0；差额 4.88 摊回 idx2
    const out = sizesFromDomPx([50, 48, 550], [true, true, true], [10, 20, 70], {
      collapsed: [false, true, false],
      absorb: [20, 0, 0],
      totalSize: 648,
    })!;
    expect(out[0]).toBe(0);
    expect(out[1]).toBe(20);
    expect(out[2]).toBeCloseTo(80, 5);
    expect(out.reduce((a, b) => a + b, 0)).toBeCloseTo(100, 5);
    expect(out.every((v) => v >= 0)).toBe(true);
  });
});
