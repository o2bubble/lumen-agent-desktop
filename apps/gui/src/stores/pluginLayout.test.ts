// ── pluginLayout 纯函数测试 ──
// T2: removePanelsFromTree — 插件停用/卸载时从布局树递归移除其面板(决策#5)。
// 纯递归, 无 I/O/react 依赖, 可单测。

import { describe, it, expect } from "vitest";
import { removePanelsFromTree } from "./pluginLayout";
import type { LayoutNode, TabInstance } from "../types/layout";

function tab(id: string, panelId: string, children?: TabInstance["children"]): TabInstance {
  return children
    ? { id, panelId: "", title: "", activeChildId: children[0]?.id ?? null, children }
    : { id, panelId, title: "" };
}

function group(id: string, tabs: TabInstance[]): LayoutNode {
  return { type: "group", id, tabs, activeTabId: tabs[0]?.id ?? null };
}

function split(id: string, children: LayoutNode[], sizes: number[] = children.map(() => 1)): LayoutNode {
  return { type: "split", id, direction: "horizontal", children, sizes };
}

describe("removePanelsFromTree — 移除插件面板", () => {
  it("removes a single-panel tab from a group", () => {
    const tree: LayoutNode = group("g1", [tab("t1", "plugin:a:p1"), tab("t2", "chat")]);
    const out = removePanelsFromTree(tree, ["plugin:a:p1"]);
    expect(out).toEqual(group("g1", [tab("t2", "chat")]));
  });

  it("removes empty groups from a split (prunes empty children)", () => {
    const tree: LayoutNode = split("s1", [
      group("g1", [tab("t1", "plugin:a:p1")]),
      group("g2", [tab("t2", "chat")]),
    ]);
    const out = removePanelsFromTree(tree, ["plugin:a:p1"]);
    // g1 清空成叶子后, split 里应移除 g1(空组) — 递归后 split 只剩 g2
    expect(out).toEqual(group("g2", [tab("t2", "chat")]));
  });

  it("removes compound tab when all its children match", () => {
    const tree: LayoutNode = group("g1", [
      tab("c1", "", [
        { id: "c1a", panelId: "plugin:a:p1", title: "" },
        { id: "c1b", panelId: "plugin:a:p2", title: "" },
      ]),
      tab("t2", "chat"),
    ]);
    const out = removePanelsFromTree(tree, ["plugin:a:p1", "plugin:a:p2"]);
    expect(out).toEqual(group("g1", [tab("t2", "chat")]));
  });

  it("keeps compound tab with remaining children after partial removal", () => {
    // 内联构造（明确 children 传入，避免 helper 传递歧义）
    const tree: LayoutNode = {
      type: "group", id: "g1", activeTabId: "c1", tabs: [
        { id: "c1", panelId: "", title: "", activeChildId: "c1a", children: [
          { id: "c1a", panelId: "plugin:a:p1", title: "" },
          { id: "c1b", panelId: "chat", title: "" },
        ] },
      ],
    };
    const out = removePanelsFromTree(tree, ["plugin:a:p1"]);
    const c1 = (out as any).tabs[0];
    expect(c1.children.map((c: any) => c.id)).toEqual(["c1b"]);
    expect(c1.activeChildId).toBe("c1b");
  });

  it("returns unchanged tree when no panels match", () => {
    const tree: LayoutNode = group("g1", [tab("t1", "chat")]);
    expect(removePanelsFromTree(tree, ["plugin:x:y"])).toEqual(tree);
  });

  it("handles nested splits (two levels)", () => {
    const tree: LayoutNode = split("s1", [
      split("s2", [group("g1", [tab("t1", "plugin:a:p1")])]),
      group("g2", [tab("t2", "chat")]),
    ]);
    const out = removePanelsFromTree(tree, ["plugin:a:p1"]);
    expect(out).toEqual(group("g2", [tab("t2", "chat")]));
  });

  // ── 票 37：tab.floats（标签内部浮窗）里的插件面板也要清掉 ──

  const mkFloat = (id: string, groupId: string, tabs: TabInstance[]) => ({
    type: "floating" as const, id, x: 0, y: 0, width: 100, height: 80, zIndex: 10,
    group: { type: "group" as const, id: groupId, activeTabId: tabs[0]?.id ?? null, tabs },
  });

  const hostWithFloats = (floats: any[]): LayoutNode => ({
    type: "group", id: "g1", activeTabId: "host",
    tabs: [{
      id: "host", panelId: "chat", title: "Host",
      layout: split("inner", [
        group("inner-a", [tab("ia", "plugin:other:z")]),
        group("inner-b", [tab("ib", "chat")]),
      ]),
      floats,
    }] as TabInstance[],
  } as LayoutNode);

  it("removes the plugin panel from tab.floats → 整 float 被丢弃、floats 字段被清掉", () => {
    const tree = hostWithFloats([mkFloat("f1", "fg1", [tab("ft1", "plugin:a:p1")])]);
    const out = removePanelsFromTree(tree, ["plugin:a:p1"]);
    const host = (out as any).tabs[0];
    expect(host.id).toBe("host");
    expect("floats" in host).toBe(false);
    expect(JSON.stringify(out)).not.toContain("plugin:a:p1");
    expect(JSON.stringify(out)).not.toContain("fg1");
  });

  it("floats 里有多标签的 float → 只摘掉插件标签，float 与剩余标签保留（activeTabId 指向剩余）", () => {
    const tree = hostWithFloats([
      mkFloat("f1", "fg1", [tab("ft1", "plugin:a:p1"), tab("ft2", "sk-a")]),
    ]);
    const out = removePanelsFromTree(tree, ["plugin:a:p1"]);
    const host = (out as any).tabs[0];
    expect(host.floats).toHaveLength(1);
    expect(host.floats[0].id).toBe("f1");
    expect(host.floats[0].group.tabs.map((x: any) => x.id)).toEqual(["ft2"]);
    expect(host.floats[0].group.activeTabId).toBe("ft2");
  });

  it("多个 floats：只有含插件的那个被丢，不含插件且无变化的那个引用不变", () => {
    const safeFloat = mkFloat("safe", "fg-safe", [tab("ft-safe", "sk-a")]);
    const tree = hostWithFloats([
      mkFloat("hit", "fg-hit", [tab("ft-hit", "plugin:a:p1")]),
      safeFloat,
    ]);
    const out = removePanelsFromTree(tree, ["plugin:a:p1"]);
    const host = (out as any).tabs[0];
    expect(host.floats).toHaveLength(1);
    expect(host.floats[0]).toBe(safeFloat); // 无变化的 float 引用不变（=== 同一对象）
    expect(host.floats[0].id).toBe("safe");
  });

  it("不含插件面板的 floats：该 float 引用不变、树内容不变", () => {
    const safeFloat = mkFloat("f1", "fg1", [tab("ft1", "sk-a")]);
    const tree = hostWithFloats([safeFloat]);
    const out = removePanelsFromTree(tree, ["plugin:a:p1"]);
    expect((out as any).tabs[0].floats[0]).toBe(safeFloat);
    expect(out).toEqual(tree);
  });

  it("浮窗 group 里是 split（非单 group 根）也能递归摘掉", () => {
    const tree = hostWithFloats([{
      type: "floating", id: "f-split", x: 0, y: 0, width: 100, height: 80, zIndex: 10,
      group: {
        type: "split", id: "fg-split", direction: "vertical", sizes: [50, 50],
        children: [
          group("fg-split-a", [tab("sa", "plugin:a:p1")]),
          group("fg-split-b", [tab("sb", "sk-a")]),
        ],
      },
    }]);
    const out = removePanelsFromTree(tree, ["plugin:a:p1"]);
    const host = (out as any).tabs[0];
    // split 剩一个子 → 顶替成那个 group；float 仍在
    expect(host.floats).toHaveLength(1);
    expect(host.floats[0].group.tabs.map((x: any) => x.id)).toEqual(["sb"]);
    expect(JSON.stringify(out)).not.toContain("plugin:a:p1");
  });
});
