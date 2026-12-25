// ── Batch 61 / 票 106：pluginLayout.removeTab 宿主标签自身 panelId 命中 + layout 也变化时未被删 ──
// 语义：宿主标签自己的面板（tab.panelId）被卸载 → 整条 tab 删除（与普通 tab 同语义）；
// 「内部布局被清空时标签退化为单面板」只适用于宿主面板仍活着、仅 layout 被清空的情形。

import { describe, it, expect } from "vitest";
import { removePanelsFromTree } from "./pluginLayout";
import type { LayoutNode, TabInstance, TabGroup } from "../types/layout";

function tab(id: string, panelId: string): TabInstance {
  return { id, panelId, title: "" };
}

function group(id: string, tabs: TabInstance[]): LayoutNode {
  return { type: "group", id, tabs, activeTabId: tabs[0]?.id ?? null };
}

function split(id: string, children: LayoutNode[], sizes: number[] = children.map(() => 1)): LayoutNode {
  return { type: "split", id, direction: "horizontal", children, sizes };
}

/** g1 → host 标签（自带 layout），旁边保留一个普通 tab(other) 便于断言「整个删掉」。 */
function hostTree(host: TabInstance): LayoutNode {
  return group("g1", [host, tab("other-t", "other")]);
}

function tabsOf(tree: LayoutNode): TabInstance[] {
  return (tree as TabGroup).tabs;
}

describe("removePanelsFromTree — Batch 61 宿主标签 panelId 被卸载（票 106）", () => {
  it("P1：宿主 panelId plugin:p1 命中 + layout 内 plugin:p2 也被摘 → 宿主标签整个删掉", () => {
    const host: TabInstance = {
      ...tab("h", "plugin:p1"),
      layout: group("inner", [tab("p2", "plugin:p2"), tab("o", "other")]),
    };
    const out = removePanelsFromTree(hostTree(host), ["plugin:p1", "plugin:p2"]);
    expect(tabsOf(out).map((t) => t.id)).toEqual(["other-t"]);
    expect(JSON.stringify(out)).not.toContain("plugin:p1");
    expect(JSON.stringify(out)).not.toContain("plugin:p2");
  });

  it("P1b：宿主 panelId plugin:p1 命中 + layout 被摘空（只剩 plugin:p2）→ 宿主标签整个删掉", () => {
    const host: TabInstance = {
      ...tab("h", "plugin:p1"),
      layout: group("inner", [tab("p2", "plugin:p2")]),
    };
    const out = removePanelsFromTree(hostTree(host), ["plugin:p1", "plugin:p2"]);
    expect(tabsOf(out).map((t) => t.id)).toEqual(["other-t"]);
    expect(JSON.stringify(out)).not.toContain("plugin:p1");
  });

  it("P1c：只摘内层 plugin:p2（宿主 plugin:p1 仍活着）→ 宿主保留、layout 丢弃、panelId 仍 plugin:p1（退化语义不回归）", () => {
    const host: TabInstance = {
      ...tab("h", "plugin:p1"),
      layout: group("inner", [tab("p2", "plugin:p2")]),
    };
    const out = removePanelsFromTree(hostTree(host), ["plugin:p2"]);
    const kept = tabsOf(out).find((t) => t.id === "h");
    expect(kept).toBeTruthy();
    expect(kept!.panelId).toBe("plugin:p1");
    expect(kept!.layout).toBeUndefined();
    expect(tabsOf(out).map((t) => t.id)).toEqual(["h", "other-t"]);
  });

  it("对照 P2：layout 无变化、宿主 panelId plugin:p1 命中 → 宿主标签整个删掉（既有 else 分支不回归）", () => {
    const host: TabInstance = {
      ...tab("h", "plugin:p1"),
      layout: split("inner", [
        group("inner-a", [tab("a", "sk-outer")]),
        group("inner-b", [tab("b", "other")]),
      ]),
    };
    const out = removePanelsFromTree(hostTree(host), ["plugin:p1"]);
    expect(tabsOf(out).map((t) => t.id)).toEqual(["other-t"]);
  });

  it("对照：宿主 panelId sk-outer 不在 panelIds，layout 只剩 plugin:p2 → 宿主保留、layout 丢弃、panelId 仍 sk-outer（locked 用例不回归）", () => {
    const host: TabInstance = {
      ...tab("h", "sk-outer"),
      layout: group("inner", [tab("p2", "plugin:p2")]),
    };
    const out = removePanelsFromTree(hostTree(host), ["plugin:p2"]);
    const kept = tabsOf(out).find((t) => t.id === "h")!;
    expect(kept.panelId).toBe("sk-outer");
    expect(kept.layout).toBeUndefined();
    expect(tabsOf(out).map((t) => t.id)).toEqual(["h", "other-t"]);
  });

  it("对照：无 layout 普通 tab 精确命中 → 删；未命中保留", () => {
    const tree = group("g1", [tab("t1", "plugin:p1"), tab("t2", "other")]);
    const out = removePanelsFromTree(tree, ["plugin:p1"]);
    expect(tabsOf(out).map((t) => t.id)).toEqual(["t2"]);
  });

  it("对照：复合 tab（children）全部命中 → 删；部分命中 → 保留剩余 children", () => {
    const compAll: TabInstance = {
      id: "c1", panelId: "", title: "", activeChildId: "c1a",
      children: [tab("c1a", "plugin:p1"), tab("c1b", "plugin:p2")],
    };
    const outAll = removePanelsFromTree(group("g1", [compAll, tab("t", "other")]), ["plugin:p1", "plugin:p2"]);
    expect(tabsOf(outAll).map((t) => t.id)).toEqual(["t"]);

    const compSome: TabInstance = {
      id: "c1", panelId: "", title: "", activeChildId: "c1a",
      children: [tab("c1a", "plugin:p1"), tab("c1b", "other")],
    };
    const outSome = removePanelsFromTree(group("g1", [compSome]), ["plugin:p1"]);
    const kept = tabsOf(outSome)[0];
    expect(kept.children?.map((c) => c.id)).toEqual(["c1b"]);
    expect(kept.activeChildId).toBe("c1b");
  });
});
