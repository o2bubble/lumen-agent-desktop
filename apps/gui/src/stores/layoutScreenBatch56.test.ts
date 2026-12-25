// ── Batch 56（2026-12-24）— 票 101：setGroupCollapsed 不上移折叠 ──
//
// 背景（已实测）：`setGroupCollapsed`（layoutStore.ts 约 3672）的注释写「规则与
// toggleGroupCollapse 一致」，但实现只 `applyVisibility(groupId, "collapsed")` +
// activity 包装列连带，**没走 computeCollapsePath 的折叠上移**。
// `toggleGroupCollapse` 的折叠分支有上移（唯一可见子节点折叠 → 折宿主组 / 折包装列）。
//
// 调用方：`scheduleAutoCollapse`（handlePanelDataUpdate 自动展开 5 秒后收回）走
// `setGroupCollapsed(groupId)` —— 命中内部布局唯一组时留下「一条折叠条 + 空白」。
//
// 票 101「验收」清单（8 组）：
//   - T1 内部布局根单组 `only-inner`：setGroupCollapsed → only-inner expanded（undefined）、host-g collapsed；
//   - T2 split 内部布局 `inner-split[inner-a, inner-b(hidden)]` 折 inner-a → inner-a undefined、host-g collapsed；
//   - T3 顶层 `left-g`（有可见右兄弟）→ left-g collapsed（不误上移）；
//   - T4 activity 组 + 包装列：sidebar-left collapsed、col collapsed（原连带保留）；
//   - T5 `tab.floats` 组（fg-1-group）→ 自身 collapsed、宿主 outer-g / host-tab 不动（票 54 行为，不回归）；
//   - T6 自动收回复现路径（fake timers）：handlePanelDataUpdate("sk-b") → inner-a 展开 → 5 秒后
//        inner-a expanded（undefined）、host-g collapsed；
//   - T7 幂等对照：对上移后的 host-g 再 setGroupCollapsed("host-g") → host-g collapsed（无意外）；
//   - T8 对照：toggleGroupCollapse 的折叠分支与 setGroupCollapsed 现行为一致（「与 toggle 一致」对齐）。
//
// 说明：面板标题按 registry 取，ensurePanels 注册 `host` / `sk-a` / `sk-b` / `sk-c` / `other`。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  resetLayout, getTree, setTree, findGroup, findGroupAnyRoot, findSplit, findSplitAnyRoot,
  getFloatingPanels, removeFloatingPanel, getTauriWindows, removeTauriWindow,
  setGroupCollapsed, toggleGroupCollapse, handlePanelDataUpdate, cancelAutoCollapse,
  AUTO_COLLAPSE_DELAY_MS,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";
import { clearStatusMessages } from "./statusMsgStore";
import type { IconSpec, LayoutNode, SplitNode, TabGroup, TabInstance } from "../types/layout";

// 测试环境没有 __TAURI_INTERNALS__：invoke 会 reject 并打噪声 → mock 成永不 settle 的 Promise。
vi.mock("@tauri-apps/api/core", () => ({
  invoke: () => new Promise(() => {}),
}));

function ensurePanels() {
  const defs: Array<[string, string, IconSpec]> = [
    ["host", "HostT", "svg:icon-host"],
    ["sk-a", "SK-A-T", "svg:icon-a"],
    ["sk-b", "SK-B-T", "svg:icon-b"],
    ["sk-c", "SK-C-T", "svg:icon-c"],
    ["other", "OtherT", "default"],
  ];
  for (const [id, title, icon] of defs) {
    if (!getPanel(id)) {
      registerPanel({
        id, title, icon, defaultView: "main",
        views: [{ id: "main", title, render: () => null }],
      });
    }
  }
}

const tab = (id: string, panelId: string, title = panelId): TabInstance => ({ id, panelId, title });

/** 缺省 = expanded（= undefined），断言展开态用 `?? "expanded"` 归一（与既有测试同款）。 */
const visOf = (id: string): string => {
  const g = findGroupAnyRoot(id);
  if (g) return g.visibility ?? "expanded";
  const s = findSplitAnyRoot(id);
  if (s) return s.visibility ?? "expanded";
  // 测试断言用：找不到节点 = 与「展开」等价且不应发生（让断言自己说话）
  return "missing";
};

/** 顶层组（`findGroupAnyRoot` 也查内部布局，这里只取顶层根组做精确断言）。 */
const topGroup = (id: string): TabGroup | null => findGroup(getTree(), id);

// ════════════════════════════════════════════════════════════════════════
//  T1 — 内部布局根单组 only-inner
// ════════════════════════════════════════════════════════════════════════
// 形状：host-g → host-tab.layout = only-inner[ia(sk-a), ib(sk-b)]（layout 根就是单个组）
// 期望：setGroupCollapsed("only-inner") 上移到宿主 host-g → only-inner 恢复 expanded、
//       host-g collapsed（与 toggleGroupCollapse 折叠分支一致）。

function onlyInnerTree(): LayoutNode {
  const hostTab: TabInstance = {
    id: "host-tab", panelId: "host", title: "Host", icon: "svg:icon-host",
    layout: {
      type: "group", id: "only-inner", activeTabId: "ib",
      tabs: [tab("ia", "sk-a"), tab("ib", "sk-b")],
    } as unknown as TabGroup,
  } as unknown as TabInstance;
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "host-g", activeTabId: "host-tab",
      tabs: [hostTab, tab("plain", "other")],
    } as unknown as TabGroup],
  } as unknown as LayoutNode;
}

describe("票 101 — T1 内部布局根单组 only-inner：setGroupCollapsed → 上移交宿主 host-g", () => {
  it("only-inner 恢复 expanded（undefined）、host-g collapsed", () => {
    setTree(onlyInnerTree());
    expect(visOf("only-inner")).toBe("expanded");
    expect(visOf("host-g")).toBe("expanded");

    setGroupCollapsed("only-inner");

    expect(visOf("only-inner")).toBe("expanded");
    expect(visOf("host-g")).toBe("collapsed");
  });
});

// ════════════════════════════════════════════════════════════════════════
//  T2 — split 内部布局，折 inner-a（兄弟 inner-b hidden＝无可见兄弟接空间）
// ════════════════════════════════════════════════════════════════════════
// 形状：host-g → host-tab.layout = inner-split[inner-a[ia(sk-a)], inner-b[ic(sk-c)](hidden)]
// 期望：inner-a expanded、host-g collapsed。

function hiddenSiblingTree(): LayoutNode {
  const hostTab: TabInstance = {
    id: "host-tab", panelId: "host", title: "Host", icon: "svg:icon-host",
    layout: {
      type: "split", id: "inner-split", direction: "horizontal", sizes: [50, 50],
      children: [
        { type: "group", id: "inner-a", activeTabId: "ia", tabs: [tab("ia", "sk-a")] },
        {
          type: "group", id: "inner-b", activeTabId: "ic", visibility: "hidden",
          tabs: [tab("ic", "sk-c")],
        },
      ],
    } as unknown as SplitNode,
  } as unknown as TabInstance;
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "host-g", activeTabId: "host-tab",
      tabs: [hostTab],
    } as unknown as TabGroup],
  } as unknown as LayoutNode;
}

describe("票 101 — T2 split 内部布局（兄弟 hidden）折 inner-a：上移交宿主 host-g", () => {
  it("inner-a expanded（undefined）、host-g collapsed", () => {
    setTree(hiddenSiblingTree());
    expect(visOf("inner-b")).toBe("hidden");

    setGroupCollapsed("inner-a");

    expect(visOf("inner-a")).toBe("expanded");
    expect(visOf("host-g")).toBe("collapsed");
  });
});

// ════════════════════════════════════════════════════════════════════════
//  T3 — 顶层组 left-g（有可见右兄弟）→ 不误上移
// ════════════════════════════════════════════════════════════════════════
// 形状：root[ left-g[la(sk-a)], right-g[lb(sk-b)] ]
// 期望：setGroupCollapsed("left-g") → left-g collapsed、right-g 不动。

describe("票 101 — T3 顶层 left-g（有可见右兄弟）：只折自己，不误上移", () => {
  it("left-g collapsed、right-g 保持 expanded", () => {
    setTree({
      type: "split", id: "root", direction: "horizontal", sizes: [50, 50],
      children: [
        { type: "group", id: "left-g", activeTabId: "la", tabs: [tab("la", "sk-a")] },
        { type: "group", id: "right-g", activeTabId: "lb", tabs: [tab("lb", "sk-b")] },
      ],
    } as unknown as LayoutNode);

    setGroupCollapsed("left-g");

    expect(visOf("left-g")).toBe("collapsed");
    expect(visOf("right-g")).toBe("expanded");
    expect(findSplit(getTree(), "root")?.visibility).toBeUndefined();
  });
});

// ════════════════════════════════════════════════════════════════════════
//  T4 — activity 组 + 包装列：原连带保留
// ════════════════════════════════════════════════════════════════════════
// 形状：root[ col(vertical)[ sidebar-left(activity), side-extra ], center ]
// 期望：sidebar-left collapsed、col collapsed（applyVisibility 的 normalizeActivityWrappers
//       连带收列；setGroupCollapsed 末尾 wrapper 分支同样指向 col）。

function activityTree(): LayoutNode {
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [25, 75],
    children: [
      {
        type: "split", id: "col", direction: "vertical", sizes: [50, 50],
        children: [
          {
            type: "group", id: "sidebar-left", tabStyle: "activity", activeTabId: "sb-a",
            tabs: [tab("sb-a", "sk-a")],
          },
          { type: "group", id: "side-extra", activeTabId: "sb-b", tabs: [tab("sb-b", "sk-b")] },
        ],
      },
      { type: "group", id: "center", activeTabId: "ce", tabs: [tab("ce", "other")] },
    ],
  } as unknown as LayoutNode;
}

describe("票 101 — T4 activity 组 + 包装列：setGroupCollapsed 连带收列", () => {
  it("sidebar-left collapsed、col collapsed、center 不动", () => {
    setTree(activityTree());
    expect(visOf("sidebar-left")).toBe("expanded");
    expect(visOf("col")).toBe("expanded");

    setGroupCollapsed("sidebar-left");

    expect(visOf("sidebar-left")).toBe("collapsed");
    expect(visOf("col")).toBe("collapsed");
    expect(visOf("center")).toBe("expanded");
  });
});

// ════════════════════════════════════════════════════════════════════════
//  T5 — tab.floats 组（内部浮窗的组）：只折自己，不上移（票 54 行为不容回归）
// ════════════════════════════════════════════════════════════════════════
// 形状（票 54 同形）：outer-g → host-tab.floats[fg-1 → fg-1-group(autoExpandOnUpdate, collapsed)]
// 期望：setGroupCollapsed("fg-1-group") → fg-1-group collapsed、outer-g / host-tab 不动。

function floatHostTree(): LayoutNode {
  const hostTab: TabInstance = {
    id: "host-tab", panelId: "host", title: "HostT",
    floats: [{
      type: "floating", id: "fg-1",
      x: 30, y: 40, width: 300, height: 200, zIndex: 10,
      group: {
        type: "group", id: "fg-1-group", activeTabId: "ft-other",
        autoExpandOnUpdate: true,
        tabs: [tab("ft-other", "other", "FT Other"), tab("ft-plan", "sk-b", "FT Plan")],
      } as unknown as TabGroup,
    }],
  } as unknown as TabInstance;
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "outer-g", activeTabId: "host-tab",
      tabs: [hostTab, tab("plain", "other", "Plain")],
    } as unknown as TabGroup],
  } as unknown as LayoutNode;
}

describe("票 101 — T5 tab.floats 组（fg-1-group）：只折自己，宿主不动（防票 54 回归）", () => {
  it("fg-1-group collapsed、outer-g 与 host-tab 保持 expanded", () => {
    setTree(floatHostTree());
    expect(visOf("fg-1-group")).toBe("expanded");

    setGroupCollapsed("fg-1-group");

    expect(visOf("fg-1-group")).toBe("collapsed");
    expect(visOf("outer-g")).toBe("expanded");
    // host-tab 是标签（不是 group 节点）→ 断言它的宿主组 outer-g 没被上移折叠即可；
    // 同时 host-tab 仍留在 outer-g 的 tabs 里（floats 宿主标签没被摘/改）。
    expect(topGroup("outer-g")!.tabs.some((t) => t.id === "host-tab")).toBe(true);
    expect(topGroup("outer-g")!.tabs[0].floats![0].group.id).toBe("fg-1-group");
  });
});

// ════════════════════════════════════════════════════════════════════════
//  T6 — 自动收回复现（票 101 的原始症状）：handlePanelDataUpdate → 5 秒收回 → 上移
// ════════════════════════════════════════════════════════════════════════
// 形状：host-g → host-tab.layout = inner-a(visibility collapsed, autoExpandOnUpdate,
//       [ia(sk-a), ib(sk-b)])（layout 根就是 inner-a 单组）
// 期望：handlePanelDataUpdate("sk-b") 返回 true、inner-a 展开 → 5 秒后 inner-a expanded（undefined）、
//       host-g collapsed。

function autoCollapseTree(): LayoutNode {
  const hostTab: TabInstance = {
    id: "host-tab", panelId: "host", title: "Host", icon: "svg:icon-host",
    layout: {
      type: "group", id: "inner-a", activeTabId: "ia",
      visibility: "collapsed", autoExpandOnUpdate: true,
      tabs: [tab("ia", "sk-a"), tab("ib", "sk-b")],
    } as unknown as TabGroup,
  } as unknown as TabInstance;
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "host-g", activeTabId: "host-tab",
      tabs: [hostTab, tab("plain", "other")],
    } as unknown as TabGroup],
  } as unknown as LayoutNode;
}

describe("票 101 — T6 自动收回复现：5 秒后上移交宿主 host-g（不留一条折叠条 + 空白）", () => {
  it("handlePanelDataUpdate('sk-b') → true、inner-a 展开；advanceTimersByTime → inner-a expanded、host-g collapsed", async () => {
    vi.useFakeTimers();
    try {
      setTree(autoCollapseTree());
      // 前置：初始 collapsed
      expect(visOf("inner-a")).toBe("collapsed");
      expect(visOf("host-g")).toBe("expanded");

      expect(handlePanelDataUpdate("sk-b")).toBe(true);
      expect(visOf("inner-a")).toBe("expanded");
      expect(findGroupAnyRoot("inner-a")!.activeTabId).toBe("ib");

      vi.advanceTimersByTime(AUTO_COLLAPSE_DELAY_MS);

      expect(visOf("inner-a")).toBe("expanded");
      expect(visOf("host-g")).toBe("collapsed");
    } finally {
      vi.useRealTimers();
      cancelAutoCollapse("inner-a");
    }
  });
});

// ════════════════════════════════════════════════════════════════════════
//  T7 — 幂等对照：对上移后的 host-g 再 setGroupCollapsed("host-g") → host-g collapsed
// ════════════════════════════════════════════════════════════════════════

describe("票 101 — T7 幂等对照：host-g 已 collapsed 时再 setGroupCollapsed('host-g') → 仍 collapsed", () => {
  it("第二次调用结果不变、inner-a 仍 expanded", () => {
    setTree(onlyInnerTree());
    setGroupCollapsed("only-inner");
    expect(visOf("host-g")).toBe("collapsed");
    expect(visOf("only-inner")).toBe("expanded");

    // 对已上移后的宿主组再调用：宿主组有可见右兄弟……这里 host-g 是根下唯一 child，
    // 走 computeCollapsePath 会被判「无兄弟」再上移一步到根 split → 但根没法再折 → 就地折叠。
    setGroupCollapsed("host-g");

    expect(visOf("host-g")).toBe("collapsed");
    expect(visOf("only-inner")).toBe("expanded");
    // 根 split 不被折掉（computeCollapsePath 不折根；applyVisibility 的 target 是 host-g 自身或根）
    expect(findSplit(getTree(), "root")?.visibility).toBeUndefined();
  });

  it("对已有右兄弟的 collapsed 宿主组再 setGroupCollapsed → 只折它自己，兄弟不动", () => {
    setTree({
      type: "split", id: "root", direction: "horizontal", sizes: [50, 50],
      children: [
        { type: "group", id: "left-g", activeTabId: "la", tabs: [tab("la", "sk-a")] },
        { type: "group", id: "right-g", activeTabId: "lb", tabs: [tab("lb", "sk-b")] },
      ],
    } as unknown as LayoutNode);
    setGroupCollapsed("left-g");
    setGroupCollapsed("left-g");

    expect(visOf("left-g")).toBe("collapsed");
    expect(visOf("right-g")).toBe("expanded");
  });
});

// ════════════════════════════════════════════════════════════════════════
//  T8 — 对照：setGroupCollapsed 与 toggleGroupCollapse 折叠分支对齐
// ════════════════════════════════════════════════════════════════════════

describe("票 101 — T8 对照：setGroupCollapsed 与 toggleGroupCollapse 折叠结果一致（only-inner / inner-a）", () => {
  it("only-inner：两者都 → only-inner expanded、host-g collapsed", () => {
    setTree(onlyInnerTree());
    toggleGroupCollapse("only-inner");
    expect(visOf("only-inner")).toBe("expanded");
    expect(visOf("host-g")).toBe("collapsed");

    setTree(onlyInnerTree());
    setGroupCollapsed("only-inner");
    expect(visOf("only-inner")).toBe("expanded");
    expect(visOf("host-g")).toBe("collapsed");
  });

  it("split 内部布局（hidden 兄弟）：两者都 → inner-a expanded、host-g collapsed", () => {
    setTree(hiddenSiblingTree());
    toggleGroupCollapse("inner-a");
    expect(visOf("inner-a")).toBe("expanded");
    expect(visOf("host-g")).toBe("collapsed");

    setTree(hiddenSiblingTree());
    setGroupCollapsed("inner-a");
    expect(visOf("inner-a")).toBe("expanded");
    expect(visOf("host-g")).toBe("collapsed");
  });
});

beforeEach(() => {
  resetLayout();
  ensurePanels();
  clearStatusMessages();
  setTree({ type: "group", id: "main-group", tabs: [], activeTabId: null });
});

afterEach(() => {
  for (const fp of [...getFloatingPanels()]) removeFloatingPanel(fp.id);
  for (const tw of [...getTauriWindows()]) removeTauriWindow(tw.label);
});
