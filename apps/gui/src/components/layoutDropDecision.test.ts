// ── 跨层拖拽的用户可见行为 ──
//
// 这里锁的是**用户能感知到的**规则，不是实现细节：
//   1. 没有落点时，什么情况下开浮窗、什么情况下什么都不做
//   2. 跨层开关在哪儿（全局，不在标签菜单里）
//   3. 什么时候才显示这个开关

import { describe, it, expect } from "vitest";
import { decideDropWithoutTarget, treeHasInnerLayout } from "./LayoutRenderer";
import { shouldAcceptTarget, ROOT_SCOPE, tabScope } from "../stores/dragScope";
import type { LayoutNode } from "../types/layout";

describe("decideDropWithoutTarget — 松手时没有落点", () => {
  it("被作用域拒绝 → 保持原样（不能凭空开出浮窗）", () => {
    expect(decideDropWithoutTarget({ scopeRejected: true, hasTab: true, fromFloating: false }))
      .toBe("keep-in-place");
  });

  it("被拒时优先级高于一切（即使来源是浮窗也一样保持原样）", () => {
    expect(decideDropWithoutTarget({ scopeRejected: true, hasTab: true, fromFloating: true }))
      .toBe("keep-in-place");
  });

  it("正常拖到空白处 → 开浮窗（原有语义不变）", () => {
    expect(decideDropWithoutTarget({ scopeRejected: false, hasTab: true, fromFloating: false }))
      .toBe("make-floating");
  });

  it("从浮窗拖出来但没落到任何地方 → 什么都不做", () => {
    expect(decideDropWithoutTarget({ scopeRejected: false, hasTab: true, fromFloating: true }))
      .toBe("do-nothing");
  });

  it("没有源标签 → 什么都不做", () => {
    expect(decideDropWithoutTarget({ scopeRejected: false, hasTab: false, fromFloating: false }))
      .toBe("do-nothing");
  });
});

describe("shouldAcceptTarget — 跨层开关同时管「进」和「出」", () => {
  const root = ROOT_SCOPE;
  const inner = tabScope("tabA");

  it("默认：同层互拖接受", () => {
    expect(shouldAcceptTarget("same-scope", root, root)).toBe(true);
    expect(shouldAcceptTarget("same-scope", inner, inner)).toBe(true);
  });

  it("默认：跨层两个方向都拒绝（出不去、也进不来）", () => {
    expect(shouldAcceptTarget("same-scope", root, inner)).toBe(false); // 外层 → 内部
    expect(shouldAcceptTarget("same-scope", inner, root)).toBe(false); // 内部 → 外层
  });

  it("开启后：两个方向同时放开", () => {
    expect(shouldAcceptTarget("cross-scope", root, inner)).toBe(true);
    expect(shouldAcceptTarget("cross-scope", inner, root)).toBe(true);
  });

  it("浮窗来源（无作用域）不受影响，始终接受", () => {
    expect(shouldAcceptTarget("same-scope", null, root)).toBe(true);
    expect(shouldAcceptTarget("same-scope", null, inner)).toBe(true);
  });
});

describe("treeHasInnerLayout — 何时显示跨层开关", () => {
  const g = (id: string, tabs: any[]): LayoutNode => ({ type: "group", id, tabs, activeTabId: tabs[0]?.id ?? null });

  it("没有内部布局 → false（开关不出现，避免无操作的控制项）", () => {
    const tree: LayoutNode = { type: "split", id: "root", direction: "horizontal", sizes: [100], children: [g("a", [{ id: "t1", panelId: "p", title: "p" }])] };
    expect(treeHasInnerLayout(tree)).toBe(false);
  });

  it("有带内部布局的标签 → true", () => {
    const tree: LayoutNode = {
      type: "split", id: "root", direction: "horizontal", sizes: [100],
      children: [g("a", [{ id: "t1", panelId: "p", title: "p", layout: g("inner", [{ id: "i1", panelId: "q", title: "q" }]) }])],
    };
    expect(treeHasInnerLayout(tree)).toBe(true);
  });

  it("内部布局再深一层（split）也能发现", () => {
    const tree: LayoutNode = {
      type: "split", id: "root", direction: "horizontal", sizes: [100],
      children: [g("a", [{
        id: "t1", panelId: "p", title: "p",
        layout: { type: "split", id: "s", direction: "horizontal", sizes: [50, 50], children: [g("x", []), g("y", [])] },
      }])],
    };
    expect(treeHasInnerLayout(tree)).toBe(true);
  });

  it("复合标签的子标签带布局也算（虽然当前不可达，判据要一致）", () => {
    const tree: LayoutNode = {
      type: "split", id: "root", direction: "horizontal", sizes: [100],
      children: [g("a", [{ id: "t1", panelId: "", title: "c", children: [{ id: "c1", panelId: "p", title: "p", layout: g("inner", []) }] }])],
    };
    expect(treeHasInnerLayout(tree)).toBe(true);
  });
});
