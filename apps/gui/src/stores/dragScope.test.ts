// ── dragScope — 拖拽作用域裁决纯函数 ──
// 给定当前模式、拖拽来源作用域、候选目标作用域，裁决这个落点接不接受。
// 只有「同作用域」与「开了跨层模式」两种放行条件；拖动中还没有来源作用域
// （= 不是从布局树里发起的拖拽，例如浮窗→布局树）一律放行，保持既有行为。
// 不依赖 DOM / 模块级注册表，供单测。先例：utils/linkOpen。

import { describe, it, expect } from "vitest";
import { sameScope, shouldAcceptTarget, isRootScope, tabScope, ROOT_SCOPE, resolveSourceScope, pickInnermostGroup, snapToEdge, edgeStripRect, EDGE_STRIP_PX, type TargetMode } from "./dragScope";

const normal: TargetMode = "same-scope";
const cross: TargetMode = "cross-scope";

describe("scope 工具", () => {
  it("tabScope 用标签 id 区分各标签的内部布局，与外层根互不相等", () => {
    expect(tabScope("tab-a")).not.toBe(tabScope("tab-b"));
    expect(tabScope("tab-a")).not.toBe(ROOT_SCOPE);
    expect(isRootScope(ROOT_SCOPE)).toBe(true);
    expect(isRootScope(tabScope("tab-a"))).toBe(false);
  });
  it("sameScope 比较字符串作用域名", () => {
    expect(sameScope(tabScope("a"), tabScope("a"))).toBe(true);
    expect(sameScope(tabScope("a"), ROOT_SCOPE)).toBe(false);
    expect(sameScope(ROOT_SCOPE, ROOT_SCOPE)).toBe(true);
  });
});

describe("shouldAcceptTarget — 同作用域", () => {
  it("外层根 → 外层根：默认接受", () => {
    expect(shouldAcceptTarget(normal, ROOT_SCOPE, ROOT_SCOPE)).toBe(true);
  });
  it("某标签内部 → 同一标签内部：默认接受", () => {
    expect(shouldAcceptTarget(normal, tabScope("t1"), tabScope("t1"))).toBe(true);
  });
  it("同作用域在跨层模式下也接受", () => {
    expect(shouldAcceptTarget(cross, ROOT_SCOPE, ROOT_SCOPE)).toBe(true);
    expect(shouldAcceptTarget(cross, tabScope("t1"), tabScope("t1"))).toBe(true);
  });
});

describe("shouldAcceptTarget — 跨作用域默认拒绝", () => {
  it("内部 → 另一个标签的内部：默认拒绝", () => {
    expect(shouldAcceptTarget(normal, tabScope("t1"), tabScope("t2"))).toBe(false);
  });
  it("内部 → 外层根：默认拒绝", () => {
    expect(shouldAcceptTarget(normal, tabScope("t1"), ROOT_SCOPE)).toBe(false);
  });
  it("窗口四边落点属于外层 → 从内部拖动时默认拒绝", () => {
    // 四边落点一律映射成 ROOT_SCOPE
    expect(shouldAcceptTarget(normal, tabScope("t1"), ROOT_SCOPE)).toBe(false);
  });
  it("外层根 → 某标签内部：默认拒绝", () => {
    expect(shouldAcceptTarget(normal, ROOT_SCOPE, tabScope("t1"))).toBe(false);
  });
});

describe("shouldAcceptTarget — 跨层模式放宽跨作用域", () => {
  it("内部 → 外层根：跨层模式接受", () => {
    expect(shouldAcceptTarget(cross, tabScope("t1"), ROOT_SCOPE)).toBe(true);
  });
  it("外层根 → 内部：跨层模式接受", () => {
    expect(shouldAcceptTarget(cross, ROOT_SCOPE, tabScope("t1"))).toBe(true);
  });
  it("内部 → 另一个内部：跨层模式接受", () => {
    expect(shouldAcceptTarget(cross, tabScope("t1"), tabScope("t2"))).toBe(true);
  });
});

describe("shouldAcceptTarget — 无来源作用域（浮窗等非布局树拖拽）", () => {
  it("sourceScope 为 null：两种模式都接受（保持既有行为）", () => {
    expect(shouldAcceptTarget(normal, null, ROOT_SCOPE)).toBe(true);
    expect(shouldAcceptTarget(normal, null, tabScope("t1"))).toBe(true);
    expect(shouldAcceptTarget(cross, null, ROOT_SCOPE)).toBe(true);
  });
});

describe("resolveSourceScope — 拖拽来源作用域由源组反查（不看渲染栈）", () => {
  it("源组在某个标签的内部布局里 → 那个标签的作用域", () => {
    expect(resolveSourceScope("tab-host", false)).toBe(tabScope("tab-host"));
  });

  it("源组在外层 → 根作用域", () => {
    expect(resolveSourceScope(null, false)).toBe(ROOT_SCOPE);
  });

  it("从浮窗拖拽 → 无作用域（一律放行）", () => {
    expect(resolveSourceScope(null, true)).toBeNull();
    expect(resolveSourceScope("tab-host", true)).toBeNull();
  });
});

describe("pickInnermostGroup — 嵌套时选最内层（内部布局不被外层矩形吞掉）", () => {
  const outer = { groupId: "outer", scope: ROOT_SCOPE, rect: { left: 0, top: 0, width: 1000, height: 800 } };
  const inner = { groupId: "inner", scope: tabScope("host"), rect: { left: 400, top: 300, width: 500, height: 400 } };
  const acceptAll = () => true;

  it("鼠标同时落在内外两层 → 选内层", () => {
    const hit = pickInnermostGroup({ x: 600, y: 500 }, [outer, inner], acceptAll);
    expect(hit?.groupId).toBe("inner");
  });

  it("鼠标只在外层 → 选外层", () => {
    const hit = pickInnermostGroup({ x: 100, y: 100 }, [outer, inner], acceptAll);
    expect(hit?.groupId).toBe("outer");
  });

  it("鼠标谁都不在 → null", () => {
    expect(pickInnermostGroup({ x: 2000, y: 2000 }, [outer, inner], acceptAll)).toBeNull();
  });

  it("内层被作用域拒绝 → 退回外层（响应接受者）", () => {
    const accept = (s: string) => s === ROOT_SCOPE; // 只接受外层
    const hit = pickInnermostGroup({ x: 600, y: 500 }, [outer, inner], accept);
    expect(hit?.groupId).toBe("outer");
  });

  it("全部被拒 → null", () => {
    const hit = pickInnermostGroup({ x: 600, y: 500 }, [outer, inner], () => false);
    expect(hit).toBeNull();
  });

  it("零面积（折叠/隐藏）的组不参与命中，避免抢走真实目标", () => {
    const ghost = { groupId: "ghost", scope: ROOT_SCOPE, rect: { left: 0, top: 0, width: 0, height: 0 } };
    expect(pickInnermostGroup({ x: 0, y: 0 }, [outer, ghost], acceptAll)?.groupId).toBe("outer");
    expect(pickInnermostGroup({ x: 0, y: 0 }, [ghost], acceptAll)).toBeNull();
  });

  it("面积更小的兄弟（非包含）不会被选中", () => {
    const sibling = { groupId: "sib", scope: ROOT_SCOPE, rect: { left: 2000, top: 0, width: 10, height: 10 } };
    expect(pickInnermostGroup({ x: 600, y: 500 }, [outer, sibling], acceptAll)?.groupId).toBe("outer");
  });
});

describe("snapToEdge — 拖到边缘吸附", () => {
  const area = { width: 1000, height: 800 };

  it("贴左边界内 24px → 吸附到 left，x 归零", () => {
    const r = snapToEdge({ x: 10, y: 200, width: 300, height: 200 }, area);
    expect(r).toEqual({ edge: "left", x: 0, y: 200 });
  });

  it("贴右边界内 → 吸附到 right，贴齐右沿", () => {
    const r = snapToEdge({ x: 690, y: 200, width: 300, height: 200 }, area); // 右沿 990，距 10
    expect(r).toEqual({ edge: "right", x: 700, y: 200 });
  });

  it("贴上边 → 吸附到 top，y 归零", () => {
    const r = snapToEdge({ x: 300, y: 5, width: 300, height: 200 }, area);
    expect(r).toEqual({ edge: "top", x: 300, y: 0 });
  });

  it("贴下边 → 吸附到 bottom", () => {
    const r = snapToEdge({ x: 300, y: 590, width: 300, height: 200 }, area); // 下沿 790，距 10
    expect(r).toEqual({ edge: "bottom", x: 300, y: 600 });
  });

  it("离所有边都远 → 不吸附", () => {
    expect(snapToEdge({ x: 300, y: 300, width: 300, height: 200 }, area)).toBeNull();
  });

  it("同时靠近两条边时取更近的那条", () => {
    // 左上角：距 left 6，距 top 12 → left
    const r = snapToEdge({ x: 6, y: 12, width: 300, height: 200 }, area);
    expect(r?.edge).toBe("left");
    // 反过来：距 left 12，距 top 6 → top
    const r2 = snapToEdge({ x: 12, y: 6, width: 300, height: 200 }, area);
    expect(r2?.edge).toBe("top");
  });

  it("已经越界（拖拽中已被夹到边界）仍算贴边 —— 距离按 0 处理", () => {
    // 拖拽过程中浮窗被夹在边界上，「距离」算出来是负数；它明明就贴在边上，
    // 不吸附会让用户永远拖不到边。
    expect(snapToEdge({ x: -50, y: 300, width: 300, height: 200 }, area)?.edge).toBe("left");
  });

  it("吸附后沿边位置被夹进容器（条不会从角上露出去）", () => {
    // y=700 且高 200 → 下沿 900 已越过 800。bottom 距离归零（0），比 left(5) 更近，
    // 所以这里吸到 bottom 才是对的；关键是沿边位置必须被夹回容器内。
    const r = snapToEdge({ x: 5, y: 700, width: 300, height: 200 }, area);
    expect(r).not.toBeNull();
    expect(r!.y).toBe(600);                    // 800 - 200，夹回容器
    expect(r!.y + 200).toBeLessThanOrEqual(area.height);
    expect(r!.x).toBeGreaterThanOrEqual(0);
  });

  it("threshold 可调：默认 24 不吸，传 40 就吸", () => {
    const rect = { x: 30, y: 300, width: 300, height: 200 };
    expect(snapToEdge(rect, area)).toBeNull();
    expect(snapToEdge(rect, area, 40)?.edge).toBe("left");
  });
});

describe("edgeStripRect — 收缩成一条", () => {
  const area = { width: 1000, height: 800 };
  const rect = { x: 700, y: 200, width: 300, height: 200 };

  it("右边 → 宽度变条宽、贴右沿、高度保持", () => {
    const s = edgeStripRect(rect, "right", area);
    expect(s.width).toBe(EDGE_STRIP_PX);
    expect(s.x).toBe(area.width - EDGE_STRIP_PX);
    expect(s.height).toBe(200);
    expect(s.y).toBe(200);
  });

  it("左边 → 贴零", () => {
    const s = edgeStripRect(rect, "left", area);
    expect(s.x).toBe(0);
    expect(s.width).toBe(EDGE_STRIP_PX);
  });

  it("下边 → 高度变条宽、贴下沿、宽度保持", () => {
    const s = edgeStripRect(rect, "bottom", area);
    expect(s.height).toBe(EDGE_STRIP_PX);
    expect(s.y).toBe(area.height - EDGE_STRIP_PX);
    expect(s.width).toBe(300);
  });

  it("上边 → 贴零", () => {
    expect(edgeStripRect(rect, "top", area).y).toBe(0);
  });

  it("沿边位置越界时被夹回容器", () => {
    const s = edgeStripRect({ x: 0, y: 900, width: 300, height: 200 }, "left", area);
    expect(s.y).toBe(600); // 800 - 200
  });
});
