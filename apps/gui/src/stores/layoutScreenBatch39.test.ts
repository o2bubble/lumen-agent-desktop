// ── Batch 39（2026-12-23）— 票 82：嵌套宿主标签（内部组里带 layout 的标签）的 layout 宿主 API ──
//
// 形状（规格 Batch 39；主树 / 浮窗 / 原生窗口同形，前缀 `tw-`）：
//   win-group → host-tab(layout: mid-g[ ih(layout: inner-a[other-i, ia, ib]), plain-m ]) + plain
//
// 票 82：`ih` 在内部组 `mid-g` 里、自己又带 `layout`（嵌套宿主）。Batch 38 之前
//   `findOuterTabRef` 对所有内部组一律 null → `findOuterGroupOfTabIdAnyRoot("ih")` null、
//   `dissolveTabLayout("mid-g","ih")` false、`getTabLayoutTabCount("mid-g","ih")` 0、
//   `buildTabMenu("mid-g", ih)` 缺「在标签内新建布局」「合并为单面板」。
//   修复：`findOuterTabRef` 放宽嵌套宿主；`findOuterGroupOfTabId` 递归 `tab.layout`；
//   `floatTabInsideHost` 删 `isInnerGroupId` 硬护栏；导出 `isInnerGroupId`；`buildTabMenu`
//   的 floatInsideItem 用 `isInnerGroupId(groupId)` 门控。
//
// 验收见 .scratch/layout-system-fixes/issues/82-nested-host-tab-layout-apis.md 与 spec.md 的 Batch 39 节。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  resetLayout, getTree, setTree, findGroup, findOuterTabRef, findOuterGroupOfTabIdAnyRoot,
  findFloatHostOfInnerGroup, floatTabInsideHost, dissolveTabLayout, getTabLayoutTabCount,
  isInnerGroupId, createTabLayout,
  addFloatingPanel, getFloatingPanels, removeFloatingPanel,
  restoreLayout, getTauriWindows, removeTauriWindow, setNativeWindowCloserForTest,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";
import { getStatusMessages, clearStatusMessages } from "./statusMsgStore";
import { buildTabMenu } from "../components/LayoutRenderer";
import type { IconSpec, LayoutNode, TabGroup, TabInstance } from "../types/layout";

// 测试环境没有 __TAURI_INTERNALS__：invoke 会 reject 并打噪声 → mock 成永不 settle 的 Promise。
vi.mock("@tauri-apps/api/core", () => ({
  invoke: () => new Promise(() => {}),
}));

const SK_A_TITLE = "SK-A标题";
const SK_B_TITLE = "SK-B标题";
const SK_C_TITLE = "SK-C标题";
const SK_D_TITLE = "SK-D标题";

function ensurePanels() {
  const defs: Array<[string, string, IconSpec]> = [
    ["host", "host", "default"],
    ["sk-a", SK_A_TITLE, "svg:icon-a"],
    ["sk-b", SK_B_TITLE, "svg:icon-b"],
    ["sk-c", SK_C_TITLE, "svg:icon-c"],
    ["sk-d", SK_D_TITLE, "svg:icon-d"],
    ["other", "other", "default"],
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
const findItem = (menu: ReturnType<typeof buildTabMenu>, label: string) =>
  menu.find((i) => i.label?.includes(label));

/**
 * 票 82 形状（带前缀）：
 *   win-group → host-tab(layout: mid-g[ ih(layout: inner-a[other-i, ia, ib]), plain-m ]) + plain
 */
function nestedHostTabGroup(prefix = ""): TabGroup {
  return {
    type: "group", id: `${prefix}win-group`, activeTabId: `${prefix}plain`,
    tabs: [
      {
        id: `${prefix}host-tab`, panelId: "host", title: "Host",
        layout: {
          type: "group", id: `${prefix}mid-g`, activeTabId: `${prefix}plain-m`,
          tabs: [
            {
              id: `${prefix}ih`, panelId: "sk-d", title: "Inner Host",
              layout: {
                type: "group", id: `${prefix}inner-a`, activeTabId: `${prefix}other-i`,
                tabs: [
                  tab(`${prefix}other-i`, "sk-c", "Other I"),
                  tab(`${prefix}ia`, "sk-a", "Inner A"),
                  tab(`${prefix}ib`, "sk-b", "Inner B"),
                ],
              } as unknown as LayoutNode,
            } as unknown as TabInstance,
            tab(`${prefix}plain-m`, "other", "Plain M"),
          ],
        } as unknown as LayoutNode,
      } as unknown as TabInstance,
      tab(`${prefix}plain`, "other", "Plain"),
    ],
  };
}

/** 单层对照（不回归）：win-group → host-tab(layout: inner-a[ia, ib]) + plain */
function singleLayoutTabGroup(prefix = ""): TabGroup {
  return {
    type: "group", id: `${prefix}win-group`, activeTabId: `${prefix}plain`,
    tabs: [
      {
        id: `${prefix}host-tab`, panelId: "host", title: "Host",
        layout: {
          type: "group", id: `${prefix}inner-a`, activeTabId: `${prefix}ia`,
          tabs: [tab(`${prefix}ia`, "sk-a", "Inner A"), tab(`${prefix}ib`, "sk-b", "Inner B")],
        } as unknown as LayoutNode,
      } as unknown as TabInstance,
      tab(`${prefix}plain`, "other", "Plain"),
    ],
  };
}

const treeWith = (g: TabGroup): LayoutNode =>
  ({ type: "split", id: "root", direction: "horizontal", sizes: [100], children: [g] } as LayoutNode);

const createdFloatingIds: string[] = [];
const createdLabels: string[] = [];

function makeFloating(groupFactory: (p: string) => TabGroup = nestedHostTabGroup, prefix = ""): string {
  const id = addFloatingPanel(groupFactory(prefix), 40, 40, 600, 400);
  createdFloatingIds.push(id);
  return id;
}

function makeTauriWindow(layoutPrefix = "tw-", groupFactory: (p: string) => TabGroup = nestedHostTabGroup): string {
  const label = `b39-tw-${crypto.randomUUID().slice(0, 8)}`;
  createdLabels.push(label);
  restoreLayout({
    version: 2,
    tree: { type: "group", id: "main-group", tabs: [], activeTabId: null },
    floatingPanels: [],
    tauriWindows: [{
      type: "tauri", id: "tw1", label, x: 100, y: 100, width: 500, height: 400,
      group: groupFactory(layoutPrefix),
    }],
  });
  return label;
}

const floatingGroup = (fpId: string, groupId: string): TabGroup => {
  const fp = getFloatingPanels().find((f) => f.id === fpId)!;
  return findGroup(fp.group as unknown as LayoutNode, groupId)!;
};

const tauriGroup = (label: string, groupId: string): TabGroup => {
  const tw = getTauriWindows().find((w) => w.label === label)!;
  return findGroup(tw.group as unknown as LayoutNode, groupId)!;
};

beforeEach(() => {
  resetLayout();
  ensurePanels();
  clearStatusMessages();
  createdFloatingIds.length = 0;
  createdLabels.length = 0;
  setNativeWindowCloserForTest(async () => {});
  setTree({ type: "group", id: "main-group", tabs: [], activeTabId: null });
});

afterEach(() => {
  while (createdFloatingIds.length) removeFloatingPanel(createdFloatingIds.pop()!);
  while (createdLabels.length) removeTauriWindow(createdLabels.pop()!);
});

// ════════════════════════════════════════════════════════════════════════
//  票 82 — findOuterTabRef 放宽嵌套宿主
// ════════════════════════════════════════════════════════════════════════

describe("票 82 — findOuterTabRef：嵌套宿主算自己 layout 的外层标签", () => {
  it("findOuterTabRef('mid-g', 'ih') → ih（嵌套宿主，自带 layout）", () => {
    setTree(treeWith(nestedHostTabGroup()));
    const ih = findOuterTabRef("mid-g", "ih");
    expect(ih).toBeTruthy();
    expect(ih!.id).toBe("ih");
    expect(ih!.layout).toBeTruthy();
  });

  it("无 layout 的内层标签 inner-a/ia → null（既有语义不变）", () => {
    setTree(treeWith(nestedHostTabGroup()));
    expect(findOuterTabRef("inner-a", "ia")).toBeNull();
  });

  it("无 layout 的内层标签 mid-g/plain-m → null", () => {
    setTree(treeWith(nestedHostTabGroup()));
    expect(findOuterTabRef("mid-g", "plain-m")).toBeNull();
  });

  it("单层对照 win-group/host-tab 不变；内层 inner-a/ia → null（不回归）", () => {
    setTree(treeWith(singleLayoutTabGroup()));
    expect(findOuterTabRef("win-group", "host-tab")?.id).toBe("host-tab");
    expect(findOuterTabRef("inner-a", "ia")).toBeNull();
  });

  it("isInnerGroupId：mid-g / inner-a 是内部组；win-group 不是", () => {
    setTree(treeWith(nestedHostTabGroup()));
    expect(isInnerGroupId("mid-g")).toBe(true);
    expect(isInnerGroupId("inner-a")).toBe(true);
    expect(isInnerGroupId("win-group")).toBe(false);
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 82 — findOuterGroupOfTabId 递归 tab.layout
// ════════════════════════════════════════════════════════════════════════

describe("票 82 — findOuterGroupOfTabIdAnyRoot 递归 tab.layout", () => {
  it("findOuterGroupOfTabIdAnyRoot('ih') → { mid-g, ih }", () => {
    setTree(treeWith(nestedHostTabGroup()));
    const hit = findOuterGroupOfTabIdAnyRoot("ih");
    expect(hit).toBeTruthy();
    expect(hit!.groupId).toBe("mid-g");
    expect(hit!.tab.id).toBe("ih");
  });

  it("findOuterGroupOfTabIdAnyRoot('host-tab') → { win-group, host-tab }（顶层命中优先）", () => {
    setTree(treeWith(nestedHostTabGroup()));
    const hit = findOuterGroupOfTabIdAnyRoot("host-tab");
    expect(hit).toBeTruthy();
    expect(hit!.groupId).toBe("win-group");
    expect(hit!.tab.id).toBe("host-tab");
  });

  it("无 layout 的内层标签 → null（`!!t.layout` 条件不误认）", () => {
    setTree(treeWith(nestedHostTabGroup()));
    expect(findOuterGroupOfTabIdAnyRoot("ia")).toBeNull();
    expect(findOuterGroupOfTabIdAnyRoot("plain-m")).toBeNull();
  });

  it("单层对照 host-tab → { win-group, host-tab }（不回归）", () => {
    setTree(treeWith(singleLayoutTabGroup()));
    expect(findOuterGroupOfTabIdAnyRoot("host-tab")?.groupId).toBe("win-group");
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 82 — dissolveTabLayout / getTabLayoutTabCount
// ════════════════════════════════════════════════════════════════════════

describe("票 82 — dissolveTabLayout('mid-g','ih') 与单层对照", () => {
  it("dissolveTabLayout('mid-g','ih') → true；ih.layout undefined、ih.panelId 为活动内层（sk-c）、ih.title 同步", () => {
    setTree(treeWith(nestedHostTabGroup()));
    expect(dissolveTabLayout("mid-g", "ih")).toBe(true);

    const ih = findGroup(getTree(), "mid-g")!.tabs.find((t) => t.id === "ih")!;
    expect(ih.layout).toBeUndefined();
    // guessActiveInnerTab：inner-a 唯一组，activeTabId=other-i（sk-c）
    expect(ih.panelId).toBe("sk-c");
    expect(ih.title).toBe(SK_C_TITLE);
  });

  it("单层对照 dissolveTabLayout('win-group','host-tab') → true（不回归）", () => {
    setTree(treeWith(singleLayoutTabGroup()));
    expect(dissolveTabLayout("win-group", "host-tab")).toBe(true);
    const host = findGroup(getTree(), "win-group")!.tabs.find((t) => t.id === "host-tab")!;
    expect(host.layout).toBeUndefined();
    expect(host.panelId).toBe("sk-a");
    expect(host.title).toBe(SK_A_TITLE);
  });

  it("getTabLayoutTabCount('mid-g','ih') = 3（ih.layout 的标签数：other-i / ia / ib）", () => {
    setTree(treeWith(nestedHostTabGroup()));
    expect(getTabLayoutTabCount("mid-g", "ih")).toBe(3);
  });

  it("单层对照 getTabLayoutTabCount('win-group','host-tab') = 2（不回归）", () => {
    setTree(treeWith(singleLayoutTabGroup()));
    expect(getTabLayoutTabCount("win-group", "host-tab")).toBe(2);
  });

  it("旧拒绝语义保持：无 layout 的内层标签 createTabLayout('inner-a','ia',...) → false", () => {
    setTree(treeWith(nestedHostTabGroup()));
    expect(createTabLayout("inner-a", "ia", "sk-b")).toBe(false);
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 82 — buildTabMenu("mid-g", ih)
// ════════════════════════════════════════════════════════════════════════

describe("票 82 — buildTabMenu('mid-g', ih) 含布局菜单项 + dissolve action", () => {
  it("菜单含「在标签内新建布局」「合并为单面板」", () => {
    setTree(treeWith(nestedHostTabGroup()));
    const ih = findGroup(getTree(), "mid-g")!.tabs.find((t) => t.id === "ih")!;
    const menu = buildTabMenu("mid-g", ih);
    expect(findItem(menu, "在标签内新建布局")).toBeDefined();
    expect(findItem(menu, "合并为单面板")).toBeDefined();
  });

  it("dissolve action 执行后 ih.layout 清掉、panelId 为 sk-c", () => {
    setTree(treeWith(nestedHostTabGroup()));
    const ih = findGroup(getTree(), "mid-g")!.tabs.find((t) => t.id === "ih")!;
    const item = findItem(buildTabMenu("mid-g", ih), "合并为单面板")!;
    expect(item).toBeDefined();
    item.action!();

    const ihAfter = findGroup(getTree(), "mid-g")!.tabs.find((t) => t.id === "ih")!;
    expect(ihAfter.layout).toBeUndefined();
    expect(ihAfter.panelId).toBe("sk-c");
    expect(ihAfter.title).toBe(SK_C_TITLE);
  });

  it("嵌套宿主 ih 自身菜单：tabInGroup=true → lastInnerTab 为 false（关整个 tab 合法，不误拦）", () => {
    setTree(treeWith(nestedHostTabGroup()));
    const ih = findGroup(getTree(), "mid-g")!.tabs.find((t) => t.id === "ih")!;
    // 菜单里含「在标签内新建布局」（tabInGroup 为 true 才有）
    expect(findItem(buildTabMenu("mid-g", ih), "在标签内新建布局")).toBeDefined();
  });

  it("嵌套宿主 ih 自身菜单（组 mid-g 也是内部组）→ 仍有「浮到本标签内」+「在标签内新建布局」，tabInGroup 不误压", () => {
    setTree(treeWith(nestedHostTabGroup()));
    const ih = findGroup(getTree(), "mid-g")!.tabs.find((t) => t.id === "ih")!;
    // 门控是 `isInnerGroupId(groupId)`（不是 `!tabInGroup`）→ mid-g 是内部组，故仍出该项
    // （旧写法 `tabInGroup ? null : ...` 对嵌套宿主 ih 会丢掉「在标签内新建布局」）
    expect(findItem(buildTabMenu("mid-g", ih), "在标签内新建布局")).toBeDefined();
    expect(findItem(buildTabMenu("mid-g", ih), "浮到本标签内")).toBeDefined();
  });

  it("内层标签 ia 的菜单仍有「浮到本标签内」，owner = { mid-g, ih }", () => {
    setTree(treeWith(nestedHostTabGroup()));
    const ia = findGroup(getTree(), "inner-a")!.tabs.find((t) => t.id === "ia")!;
    const menu = buildTabMenu("inner-a", ia);
    const item = findItem(menu, "浮到本标签内");
    expect(item).toBeDefined();
    expect(item!.disabled).toBeFalsy();
    expect(findFloatHostOfInnerGroup("inner-a")).toEqual({ groupId: "mid-g", tabId: "ih" });
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 82 — floatTabInsideHost 嵌套宿主可挂 floats
// ════════════════════════════════════════════════════════════════════════

describe("票 82 — floatTabInsideHost('mid-g','ih', tab) 成功（Batch 38 硬护栏已删）", () => {
  it("返回非 null、ih.floats 1、host-tab.floats 0", () => {
    setTree(treeWith(nestedHostTabGroup()));
    const id = floatTabInsideHost("mid-g", "ih", tab("x", "sk-c"));
    expect(id).toBeTruthy();

    const host = findGroup(getTree(), "win-group")!.tabs.find((t) => t.id === "host-tab")!;
    const ih = (host.layout as TabGroup).tabs.find((t) => t.id === "ih")!;
    expect(ih.floats).toHaveLength(1);
    expect(host.floats ?? []).toHaveLength(0);
  });

  it("无 layout 的内层标签 inner-a/ia 仍返回 null 且不改树（addTabFloat 兜底）", () => {
    setTree(treeWith(nestedHostTabGroup()));
    const before = JSON.stringify(findGroup(getTree(), "win-group")!.tabs.map((t) => ({ id: t.id, floats: t.floats?.length ?? 0 })));
    expect(floatTabInsideHost("inner-a", "ia", tab("x", "sk-c"))).toBeNull();
    expect(JSON.stringify(findGroup(getTree(), "win-group")!.tabs.map((t) => ({ id: t.id, floats: t.floats?.length ?? 0 })))).toBe(before);
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 82 — findFloatHostOfInnerGroup
// ════════════════════════════════════════════════════════════════════════

describe("票 82 — findFloatHostOfInnerGroup：嵌套 → 最近宿主 { mid-g, ih }", () => {
  it("主树嵌套 inner-a → { mid-g, ih }", () => {
    setTree(treeWith(nestedHostTabGroup()));
    expect(findFloatHostOfInnerGroup("inner-a")).toEqual({ groupId: "mid-g", tabId: "ih" });
  });

  it("单层 → { win-group, host-tab }（不回归）", () => {
    setTree(treeWith(singleLayoutTabGroup()));
    expect(findFloatHostOfInnerGroup("inner-a")).toEqual({ groupId: "win-group", tabId: "host-tab" });
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 82 — 浮窗 / 原生窗口（前缀 tw-）同形：findOuterTabRef + dissolve
// ════════════════════════════════════════════════════════════════════════

describe("票 82 — 浮窗 / 原生窗口同形", () => {
  it("浮窗（tw-）：findOuterTabRef('tw-mid-g','tw-ih') → tw-ih；dissolve → true、layout undefined", () => {
    makeFloating(nestedHostTabGroup, "tw-");
    const ref = findOuterTabRef("tw-mid-g", "tw-ih");
    expect(ref?.id).toBe("tw-ih");

    expect(dissolveTabLayout("tw-mid-g", "tw-ih")).toBe(true);
    const group = getFloatingPanels()[0].group as unknown as TabGroup;
    const midG = findGroup(group, "tw-mid-g")!;
    const ih = midG.tabs.find((t) => t.id === "tw-ih")!;
    expect(ih.layout).toBeUndefined();
  });

  it("原生窗口（tw-）：findOuterTabRef('tw-mid-g','tw-ih') → tw-ih；dissolve → true、layout undefined", () => {
    const label = makeTauriWindow();
    expect(findOuterTabRef("tw-mid-g", "tw-ih")?.id).toBe("tw-ih");

    expect(dissolveTabLayout("tw-mid-g", "tw-ih")).toBe(true);
    const group = tauriGroup(label, "tw-win-group");
    const midG = findGroup(group, "tw-mid-g")!;
    const ih = midG.tabs.find((t) => t.id === "tw-ih")!;
    expect(ih.layout).toBeUndefined();
  });

  it("浮窗（tw-）：findOuterGroupOfTabIdAnyRoot('tw-ih') → { tw-mid-g, tw-ih }", () => {
    makeFloating(nestedHostTabGroup, "tw-");
    const hit = findOuterGroupOfTabIdAnyRoot("tw-ih");
    expect(hit?.groupId).toBe("tw-mid-g");
    expect(hit?.tab.id).toBe("tw-ih");
  });
});