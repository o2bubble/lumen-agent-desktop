// ── Batch 29 / 票 63：treeHasInnerLayout 不递归 tab.floats ──
//
// 背景（已实测）：主树只有 `host-tab.floats[...].tabs[].layout` 带内部布局（宿主自己
// 无 layout）时 `treeHasInnerLayout(tree)` → false（`tab.layout` / 复合子 `layout`
// 对照 → true）。后果：布局编辑模式的跨层拖拽开关（`lm-scope-toggle`）不出现；
// 该形态可经 `dissolveTabLayout`（floats 仍在标签上）到达。
//
// 修复（Batch 29）：group 分支除 `!!tab.layout || children.some(!!c.layout)` 外，
// 加 `(tab.floats ?? []).some((fp) => treeHasInnerLayout(fp.group))`。
//
// 验收见 .scratch/layout-system-fixes/issues/63-tree-has-inner-layout-tab-floats.md 与
// spec.md 的 Batch 29 节。

import { describe, it, expect } from "vitest";
import { treeHasInnerLayout } from "./LayoutRenderer";
import type { LayoutNode, TabInstance, TabFloatingWindow } from "../types/layout";

const g = (id: string, tabs: any[]): LayoutNode => ({
  type: "group", id, tabs, activeTabId: tabs[0]?.id ?? null,
});

const rootWith = (tabs: any[]): LayoutNode => ({
  type: "split", id: "root", direction: "horizontal", sizes: [100], children: [g("a", tabs)],
});

const tab = (id: string, panelId = "p"): TabInstance => ({
  id, panelId, title: panelId,
});

const floatWith = (id: string, group: TabFloatingWindow["group"]): TabFloatingWindow => ({
  type: "floating", id, x: 0, y: 0, width: 300, height: 200, zIndex: 10, group,
});

describe("票 63 — treeHasInnerLayout 递归 tab.floats", () => {
  it("layout 只在 tab.floats 里（宿主自己无 layout）→ true", () => {
    const host: TabInstance = {
      ...tab("host-tab", "host"),
      floats: [floatWith("fg-1", {
        type: "group", id: "fg-1-group", activeTabId: "ft-host",
        tabs: [{
          ...tab("ft-host", "sk-a"),
          layout: g("inner", [tab("i1", "q")]),
        }],
      })],
    };
    expect(treeHasInnerLayout(rootWith([host]))).toBe(true);
  });

  it("layout 在 split 根 float 的子组里 → true（递归走 children）", () => {
    const host: TabInstance = {
      ...tab("host-tab", "host"),
      floats: [floatWith("fg-1", {
        type: "split", id: "fg-split", direction: "horizontal", sizes: [50, 50],
        children: [
          { type: "group", id: "fg-a", activeTabId: "t1", tabs: [tab("t1", "sk-a")] },
          {
            type: "group", id: "fg-b", activeTabId: "t2",
            tabs: [{
              ...tab("t2", "sk-b"),
              layout: g("inner", [tab("i1", "q")]),
            }],
          },
        ],
      } as unknown as TabFloatingWindow["group"])],
    };
    expect(treeHasInnerLayout(rootWith([host]))).toBe(true);
  });

  it("floats 存在但里面没有任何 layout → false", () => {
    const host: TabInstance = {
      ...tab("host-tab", "host"),
      floats: [floatWith("fg-1", {
        type: "group", id: "fg-1-group", activeTabId: "t1",
        tabs: [tab("t1", "sk-a"), tab("t2", "sk-b")],
      })],
    };
    expect(treeHasInnerLayout(rootWith([host]))).toBe(false);
  });

  it("无 floats、无 layout 的普通树 → false（不回归）", () => {
    expect(treeHasInnerLayout(rootWith([tab("t1")]))).toBe(false);
  });

  it("既有三种形态（tab.layout / 复合子 layout / 嵌套 split）→ true（不回归）", () => {
    expect(treeHasInnerLayout(rootWith([{ ...tab("t1"), layout: g("inner", []) }]))).toBe(true);
    expect(treeHasInnerLayout(rootWith([{
      id: "c", panelId: "", title: "c",
      children: [{ ...tab("c1"), layout: g("inner", []) }],
    }]))).toBe(true);
    const nested: LayoutNode = {
      type: "split", id: "root", direction: "horizontal", sizes: [100],
      children: [g("a", [{
        ...tab("t1"),
        layout: { type: "split", id: "s", direction: "horizontal", sizes: [50, 50], children: [g("x", []), g("y", [])] },
      }])],
    };
    expect(treeHasInnerLayout(nested)).toBe(true);
  });

  it("深层：嵌套 split 某个子组里的标签带 floats(layout) → true", () => {
    const host: TabInstance = {
      ...tab("host-tab", "host"),
      floats: [floatWith("fg-1", {
        type: "group", id: "fg-1-group", activeTabId: "t1",
        tabs: [{ ...tab("t1", "sk-a"), layout: g("inner", []) }],
      })],
    };
    const nested: LayoutNode = {
      type: "split", id: "root", direction: "horizontal", sizes: [50, 50],
      children: [g("empty", [tab("e1")]), g("a", [host])],
    };
    expect(treeHasInnerLayout(nested)).toBe(true);
  });
});