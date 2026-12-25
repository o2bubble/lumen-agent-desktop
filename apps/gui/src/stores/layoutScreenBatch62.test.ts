// ── Batch 62（2026-12-24）— 票 107：setTabIconOverride 清除覆盖时只恢复带 layout 的标签 ──
//
// 背景（已实测）：`setTabIconOverride(groupId, tabId, undefined)` 清除覆盖时，只对
// `t.layout && !t.children?.length` 跑 `mirrorInnerMeta`；其它标签只删 `iconOverride`
// 字段、`icon` 仍停在上一轮的覆盖值 → 界面（渲染 `iconFor(tab.icon)`）不变：
//   · P1 floats-only 标签（host-tab icon "svg:icon-host"，floats fg-1）：设 svg:new-icon → 清
//     → icon 仍 svg:new-icon（应回 svg:icon-host）；canOverrideIcon 对 floats-only 为 true（票 70），UI 能走到；
//   · P2 复合标签（children:[ca, cb]，icon "compoundGroup"）：设/清 → 应回 "compoundGroup"；
//   · P3 对照：带 layout 的标签清除后回 mirrorInnerMeta（既有测试 layoutTabContent.test.ts 锁定，这里再验一次不回归）；
//   · P4 普通单面板（无 layout/children/floats）：设/清 → 应回自己面板的 registry 图标；
//   · 设-清-再设：icon 依次为 覆盖 / 自动 / 覆盖。
//
// 修复：清除分支分三路：layout → mirrorInnerMeta；children → "compoundGroup"；
// 其余 → `getPanel(t.panelId)?.icon ?? t.icon`（票 107「交付」）。

import { describe, it, expect, beforeEach, vi } from "vitest";
import { resetLayout, getTree, setTree, findGroup, setTabIconOverride } from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";
import { clearStatusMessages } from "./statusMsgStore";
import type { IconSpec, LayoutNode, TabFloatingWindow, TabGroup, TabInstance } from "../types/layout";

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
    ["sk-plain", "PlainT", "files"],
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

const tab = (id: string, panelId: string, title = panelId, icon?: IconSpec): TabInstance => ({
  id, panelId, title, ...(icon ? { icon } : {}),
});

/** floats-only 标签用：`fg-1 → fg-1-group[t1(sk-a)]`（group 根 float）。 */
function floatsOnlyHost(): TabInstance {
  const fg1: TabGroup = {
    type: "group", id: "fg-1-group", activeTabId: "t1",
    tabs: [tab("t1", "sk-a", "SK-A-T", "svg:icon-a")],
  };
  const fp: TabFloatingWindow = {
    type: "floating", id: "fg-1", x: 0, y: 0, width: 300, height: 200, zIndex: 10,
    group: fg1 as unknown as TabFloatingWindow["group"],
  };
  return {
    ...tab("host-tab", "host", "HostT", "svg:icon-host"),
    floats: [fp],
  } as TabInstance;
}

/** 主树：outer-g → hostTab（+ 可选同组其它标签）。 */
function treeWith(hostTabs: TabInstance[]): LayoutNode {
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{ type: "group", id: "outer-g", activeTabId: hostTabs[0]?.id ?? null, tabs: hostTabs }],
  } as unknown as LayoutNode;
}

const tabOf = (tabId: string, groupId = "outer-g") =>
  findGroup(getTree(), groupId)!.tabs.find((t) => t.id === tabId)!;

beforeEach(() => {
  resetLayout();
  ensurePanels();
  clearStatusMessages();
  setTree({ type: "group", id: "main-group", tabs: [], activeTabId: null });
});

// ════════════════════════════════════════════════════════════════════════
//  票 107 — P1 floats-only 标签
// ════════════════════════════════════════════════════════════════════════

describe("票 107 — P1 floats-only 标签：设覆盖 → 清覆盖 → 回到自己面板的 registry 图标", () => {
  it("host-tab(icon:'svg:icon-host', floats:[fg-1 → fg-1-group[t1=sk-a]]) 设/清：icon 回 svg:icon-host、无 iconOverride", () => {
    setTree(treeWith([floatsOnlyHost()]));

    setTabIconOverride("outer-g", "host-tab", "svg:new-icon");
    expect(tabOf("host-tab").icon).toBe("svg:new-icon");
    expect(tabOf("host-tab").iconOverride).toBe("svg:new-icon");

    setTabIconOverride("outer-g", "host-tab", undefined);
    const t = tabOf("host-tab");
    expect(t.icon).toBe("svg:icon-host");
    expect("iconOverride" in t).toBe(false);
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 107 — P2 复合标签
// ════════════════════════════════════════════════════════════════════════

describe("票 107 — P2 复合标签：设覆盖 → 清覆盖 → 回到 compoundGroup", () => {
  it("cmp(children:[ca(sk-a), cb(sk-b)], icon:'compoundGroup') 设/清：icon 回 compoundGroup、无 iconOverride", () => {
    const cmp: TabInstance = {
      id: "cmp", panelId: "", title: "SK-A-T", icon: "compoundGroup",
      activeChildId: "ca",
      children: [
        tab("ca", "sk-a", "SK-A-T", "svg:icon-a"),
        tab("cb", "sk-b", "SK-B-T", "svg:icon-b"),
      ],
    } as TabInstance;
    setTree(treeWith([cmp]));

    setTabIconOverride("outer-g", "cmp", "svg:new-icon");
    expect(tabOf("cmp").icon).toBe("svg:new-icon");

    setTabIconOverride("outer-g", "cmp", undefined);
    const t = tabOf("cmp");
    expect(t.icon).toBe("compoundGroup");
    expect("iconOverride" in t).toBe(false);
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 107 — P3 对照：带 layout 的标签（既有行为不回归）
// ════════════════════════════════════════════════════════════════════════

describe("票 107 — P3 对照：带 layout 的标签清除后回到 mirrorInnerMeta 图标（既有行为不回归）", () => {
  it("host-layout 设/清：清除后回到 mirrorInnerMeta —— titleSource 缺省取**自身面板** host 的图标（svg:icon-host）、无 iconOverride", () => {
    // mirrorInnerMeta 的缺省来源是自身面板（`mirrorInnerMeta` 的 titleSource 缺省分支）→
    // 这里图标回 `host` 的 registry 图标；带 titleSource:"active" 才会取内层活动面板（下方第二条）。
    const host: TabInstance = {
      ...tab("host-layout", "host", "HostT", "svg:icon-host"),
      layout: {
        type: "split", id: "inner-split", direction: "horizontal", sizes: [50, 50],
        children: [
          { type: "group", id: "inner-a", activeTabId: "ib", tabs: [tab("ia", "sk-a", "SK-A-T", "svg:icon-a"), tab("ib", "sk-b", "SK-B-T", "svg:icon-b")] },
          { type: "group", id: "inner-b", activeTabId: "ic", tabs: [tab("ic", "sk-c", "SK-C-T", "svg:icon-c")] },
        ],
      } as unknown as LayoutNode,
    } as TabInstance;
    setTree(treeWith([host]));

    setTabIconOverride("outer-g", "host-layout", "svg:new-icon");
    expect(tabOf("host-layout").icon).toBe("svg:new-icon");

    setTabIconOverride("outer-g", "host-layout", undefined);
    const t = tabOf("host-layout");
    expect(t.icon).toBe("svg:icon-host");
    expect("iconOverride" in t).toBe(false);
  });

  it("host-layout（titleSource:'active'）设/清：清除后回到 mirrorInnerMeta —— 内层活动面板的镜像图标（启发式取最右组 inner-b 的 ic → svg:icon-c）", () => {
    // ⚠️ mirrorInnerMeta 的 "active" 走 guessActiveInnerTab（从右往左第一个非空组）——
    //    inner-split 最右组是 inner-b（ic=sk-c）→ svg:icon-c；这是既有行为（Batch 47 Out of Scope）。
    const host: TabInstance = {
      ...tab("host-layout", "host", "HostT", "svg:icon-host"),
      titleSource: "active",
      layout: {
        type: "split", id: "inner-split", direction: "horizontal", sizes: [50, 50],
        children: [
          { type: "group", id: "inner-a", activeTabId: "ib", tabs: [tab("ia", "sk-a", "SK-A-T", "svg:icon-a"), tab("ib", "sk-b", "SK-B-T", "svg:icon-b")] },
          { type: "group", id: "inner-b", activeTabId: "ic", tabs: [tab("ic", "sk-c", "SK-C-T", "svg:icon-c")] },
        ],
      } as unknown as LayoutNode,
    } as TabInstance;
    setTree(treeWith([host]));

    setTabIconOverride("outer-g", "host-layout", "svg:new-icon");
    expect(tabOf("host-layout").icon).toBe("svg:new-icon");

    setTabIconOverride("outer-g", "host-layout", undefined);
    const t = tabOf("host-layout");
    expect(t.icon).toBe("svg:icon-c");
    expect("iconOverride" in t).toBe(false);
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 107 — P4 普通单面板标签
// ════════════════════════════════════════════════════════════════════════

describe("票 107 — P4 普通单面板：设覆盖 → 清覆盖 → 回到自己面板的 registry 图标", () => {
  it("sk-plain（无 layout/children/floats）设/清：icon 回 getPanel('sk-plain')?.icon、无 iconOverride", () => {
    setTree(treeWith([tab("plain-t", "sk-plain", "PlainT", "files")]));

    setTabIconOverride("outer-g", "plain-t", "svg:new-icon");
    expect(tabOf("plain-t").icon).toBe("svg:new-icon");

    setTabIconOverride("outer-g", "plain-t", undefined);
    const t = tabOf("plain-t");
    expect(t.icon).toBe(getPanel("sk-plain")?.icon);
    expect(t.icon).toBe("files");
    expect("iconOverride" in t).toBe(false);
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 107 — 对照：设了覆盖后再清 / 再设（icon 依次 覆盖 / 自动 / 覆盖）
// ════════════════════════════════════════════════════════════════════════

describe("票 107 — 设覆盖 → 清 → 再设：icon 依次 覆盖 / 自动 / 覆盖", () => {
  it("floats-only 标签：svg:new-icon → svg:icon-host → svg:new-icon", () => {
    setTree(treeWith([floatsOnlyHost()]));

    setTabIconOverride("outer-g", "host-tab", "svg:new-icon");
    expect(tabOf("host-tab").icon).toBe("svg:new-icon");
    expect(tabOf("host-tab").iconOverride).toBe("svg:new-icon");

    setTabIconOverride("outer-g", "host-tab", undefined);
    expect(tabOf("host-tab").icon).toBe("svg:icon-host");
    expect("iconOverride" in tabOf("host-tab")).toBe(false);

    setTabIconOverride("outer-g", "host-tab", "svg:new-icon");
    expect(tabOf("host-tab").icon).toBe("svg:new-icon");
    expect(tabOf("host-tab").iconOverride).toBe("svg:new-icon");
  });

  it("复合标签：svg:new-icon → compoundGroup → svg:new-icon", () => {
    const cmp: TabInstance = {
      id: "cmp", panelId: "", title: "SK-A-T", icon: "compoundGroup",
      activeChildId: "ca",
      children: [tab("ca", "sk-a", "SK-A-T", "svg:icon-a"), tab("cb", "sk-b", "SK-B-T", "svg:icon-b")],
    } as TabInstance;
    setTree(treeWith([cmp]));

    setTabIconOverride("outer-g", "cmp", "svg:new-icon");
    expect(tabOf("cmp").icon).toBe("svg:new-icon");

    setTabIconOverride("outer-g", "cmp", undefined);
    expect(tabOf("cmp").icon).toBe("compoundGroup");

    setTabIconOverride("outer-g", "cmp", "svg:new-icon");
    expect(tabOf("cmp").icon).toBe("svg:new-icon");
  });
});
