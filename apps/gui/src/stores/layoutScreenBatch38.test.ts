// ── Batch 38（2026-12-23）— 票 80 + 票 81 ──
//
// 形状（规格 Batch 38；主树 / 浮窗 / 原生窗口同形，前缀 `tw-`）：
//   win-group
//     host-tab（panelId host，title "Host"，带 layout: mid-g）
//       mid-g（activeTabId = plain-m）
//         ih（panelId sk-d，title "Inner Host"，带 layout: inner-a）
//         plain-m（other）
//     plain（other）
//   inner-a（activeTabId = other-i）→ other-i（sk-c）, ia（sk-a）, ib（sk-b）
//
// 票 80：嵌套 tab.layout 下「浮到本标签内」静默吃掉标签 / 胶囊「浮动」飞出全局。
//   `findOwnerOfInnerGroupAnyRoot("inner-a")` = `{ mid-g, ih }`（Batch 37 最近宿主），但 `mid-g`
//   是内部组 → `findOuterTabRef("mid-g", "ih")` 为 null → `floatTabInsideHost` 返回 null，
//   旧实现无条件 `removeTab` → `ia` 被删而没有浮窗。
//   修复：`findFloatHostOfInnerGroup`（链上实测 `findOuterTabRef` 非 null 的那层）；
//   `floatTabInsideHost` 入口 `isInnerGroupId(hostGroupId)` → null；
//   `buildTabMenu` 的 `floatInsideItem` 失败时不删、给 warn；`LayoutChip` / `executeDrop` 回退。
// 票 81：`isLastNonEmptyInnerGroup` 嵌套内部布局漏判（关掉最后非空内部组不拦）。
//   修复：沿 owner 链取直接宿主 layout（嵌套下是 `ih.layout`，不是外层 `host-tab.layout`）。
//
// 验收见 .scratch/layout-system-fixes/issues/80、81 与 spec.md 的 Batch 38 节。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  resetLayout, getTree, setTree, findGroup, findOuterTabRef, findOuterGroupOfTabIdAnyRoot,
  findOwnerOfInnerGroupAnyRoot, findFloatHostOfInnerGroup, floatTabInsideHost, closeGroup,
  addFloatingPanel, getFloatingPanels, removeFloatingPanel,
  restoreLayout, getTauriWindows, removeTauriWindow, setNativeWindowCloserForTest,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";
import { getStatusMessages, clearStatusMessages } from "./statusMsgStore";
import { buildTabMenu } from "../components/LayoutRenderer";
import type { IconSpec, LayoutNode, TabGroup, TabInstance, TabFloatingWindow } from "../types/layout";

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
const warnCount = () => getStatusMessages().filter((m) => m.level === "warn").length;

/**
 * 双层嵌套内部布局（票 80 形状，带前缀）：
 *   win-group → host-tab(layout: mid-g[ ih(layout: inner-a[other-i, ia, ib]), plain-m ]) + plain
 */
function nestedLayoutTabGroup(prefix = ""): TabGroup {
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

/** 单层内部布局（不回归对照）：win-group → host-tab(layout: inner-a[ia, ib]) + plain。 */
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

/** floats 内层 layout（票 42/47 语义，不回归）：outer-g → host-tab.floats → fg-1-group → ft-host(layout: inner-a[ia]) */
function floatsInnerLayoutTree(): LayoutNode {
  const hostTab = {
    id: "host-tab", panelId: "host", title: "Host",
    floats: [{
      type: "floating", id: "fg-1", x: 10, y: 10, width: 300, height: 200, zIndex: 10,
      group: {
        type: "group", id: "fg-1-group", activeTabId: "ft-host",
        tabs: [{
          id: "ft-host", panelId: "sk-c", title: "FT",
          layout: {
            type: "group", id: "inner-a", activeTabId: "ft-ia",
            tabs: [tab("ft-ia", "sk-a", "A")],
          },
        }],
      },
    } as TabFloatingWindow],
  } as unknown as TabInstance;
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{ type: "group", id: "outer-g", activeTabId: "host-tab", tabs: [hostTab] }],
  } as LayoutNode;
}

/** 单层 split 内部布局（票 81 单层对照）：win-group → host-tab(layout: inner-split[inner-a(ia), inner-b(ib)]) + plain */
function singleInnerSplitTree(prefix = ""): LayoutNode {
  const innerSplit: LayoutNode = {
    type: "split", id: `${prefix}inner-split`, direction: "horizontal", sizes: [50, 50],
    children: [
      { type: "group", id: `${prefix}inner-a`, activeTabId: `${prefix}ia`, tabs: [tab(`${prefix}ia`, "sk-a")] },
      { type: "group", id: `${prefix}inner-b`, activeTabId: `${prefix}ib`, tabs: [tab(`${prefix}ib`, "sk-b")] },
    ],
  };
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: `${prefix}win-group`, activeTabId: `${prefix}plain`,
      tabs: [
        { id: `${prefix}host-tab`, panelId: "host", title: "Host", layout: innerSplit } as unknown as TabInstance,
        tab(`${prefix}plain`, "other"),
      ],
    }],
  } as LayoutNode;
}

/**
 * 嵌套 split 内部布局（票 81 形状）：
 *   win-group → host-tab(layout: mid-g[ ih(layout: inner-split[inner-a(ia), inner-b(ib)]), plain-m ]) + plain
 */
function nestedInnerSplitTree(prefix = ""): LayoutNode {
  const innerSplit: LayoutNode = {
    type: "split", id: `${prefix}inner-split`, direction: "horizontal", sizes: [50, 50],
    children: [
      { type: "group", id: `${prefix}inner-a`, activeTabId: `${prefix}ia`, tabs: [tab(`${prefix}ia`, "sk-a")] },
      { type: "group", id: `${prefix}inner-b`, activeTabId: `${prefix}ib`, tabs: [tab(`${prefix}ib`, "sk-b")] },
    ],
  };
  const midG: TabGroup = {
    type: "group", id: `${prefix}mid-g`, activeTabId: `${prefix}ih`,
    tabs: [
      { id: `${prefix}ih`, panelId: "sk-d", title: "Inner Host", layout: innerSplit } as unknown as TabInstance,
      tab(`${prefix}plain-m`, "other"),
    ],
  };
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: `${prefix}win-group`, activeTabId: `${prefix}plain`,
      tabs: [
        { id: `${prefix}host-tab`, panelId: "host", title: "Host", layout: midG as unknown as LayoutNode } as unknown as TabInstance,
        tab(`${prefix}plain`, "other"),
      ],
    }],
  } as LayoutNode;
}

const treeWith = (g: TabGroup): LayoutNode =>
  ({ type: "split", id: "root", direction: "horizontal", sizes: [100], children: [g] } as LayoutNode);

const createdFloatingIds: string[] = [];
const createdLabels: string[] = [];

function makeFloating(groupFactory: (p: string) => TabGroup = nestedLayoutTabGroup, prefix = ""): string {
  const id = addFloatingPanel(groupFactory(prefix), 40, 40, 600, 400);
  createdFloatingIds.push(id);
  return id;
}

function makeTauriWindow(layoutPrefix = "tw-", groupFactory: (p: string) => TabGroup = nestedLayoutTabGroup): string {
  const label = `b38-tw-${crypto.randomUUID().slice(0, 8)}`;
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
//  票 80 — findFloatHostOfInnerGroup / floatTabInsideHost 护栏 / buildTabMenu
// ════════════════════════════════════════════════════════════════════════

describe("票 80 — findFloatHostOfInnerGroup 沿 owner 链实测找到真正能挂 floats 的外层标签", () => {
  // 票 82（Batch 39）语义细化：嵌套宿主 `ih` 现在也算「能挂 floats 的外层标签」
  // （`findOuterTabRef("mid-g","ih")` 非 null）→ 沿 owner 链**最近**层 = `{ mid-g, ih }`。
  it("主树双层嵌套 → { mid-g, ih }（最近宿主，票 82 语义细化）", () => {
    setTree(treeWith(nestedLayoutTabGroup()));
    expect(findOwnerOfInnerGroupAnyRoot("inner-a")).toEqual({ groupId: "mid-g", tabId: "ih" });
    expect(findFloatHostOfInnerGroup("inner-a")).toEqual({ groupId: "mid-g", tabId: "ih" });
  });

  it("浮窗双层嵌套 → { tw-mid-g, tw-ih }（票 82 语义细化）", () => {
    makeFloating(nestedLayoutTabGroup, "tw-");
    expect(findFloatHostOfInnerGroup("tw-inner-a")).toEqual({ groupId: "tw-mid-g", tabId: "tw-ih" });
  });

  it("原生窗口双层嵌套 → { tw-mid-g, tw-ih }（票 82 语义细化）", () => {
    makeTauriWindow();
    expect(findFloatHostOfInnerGroup("tw-inner-a")).toEqual({ groupId: "tw-mid-g", tabId: "tw-ih" });
  });

  it("单层对照 → { win-group, host-tab }（不回归）", () => {
    setTree(treeWith(singleLayoutTabGroup()));
    expect(findFloatHostOfInnerGroup("inner-a")).toEqual({ groupId: "win-group", tabId: "host-tab" });
  });

  // Batch 42 / 票 86（方案 A）：floats 内层 layout 的最近宿主是 `fg-1-group/ft-host`
  // （findOuterTabRef 对带 layout 的内层标签也非 null，票 82 准入）→ 链上最近层就是它。
  it("floats 内层 layout → 其外层标签 { fg-1-group, ft-host }（Batch 42 方案 A）", () => {
    setTree(floatsInnerLayoutTree());
    expect(findFloatHostOfInnerGroup("inner-a")).toEqual({ groupId: "fg-1-group", tabId: "ft-host" });
  });

  it("不存在的组 → null", () => {
    setTree(treeWith(nestedLayoutTabGroup()));
    expect(findFloatHostOfInnerGroup("nope")).toBeNull();
  });

  it("返回的宿主 findOuterTabRef 非 null（契约：真的能挂 tab.floats）", () => {
    setTree(treeWith(nestedLayoutTabGroup()));
    const host = findFloatHostOfInnerGroup("inner-a")!;
    expect(findOuterTabRef(host.groupId, host.tabId)).toBeTruthy();
  });
});

describe("票 80 — floatTabInsideHost 入口硬护栏（票 82 语义细化：嵌套宿主可用 / 无 layout 内层标签仍 null）", () => {
  // 票 82（Batch 39）：`isInnerGroupId(hostGroupId)` 硬护栏已删 —— 内部组里带 layout 的
  // 嵌套宿主 `ih` 能挂 floats（`findOuterTabRef("mid-g","ih")` 非 null）。
  it("嵌套宿主 mid-g/ih → 成功建 float（ih.floats 1、host-tab.floats 0）", () => {
    setTree(treeWith(nestedLayoutTabGroup()));
    const id = floatTabInsideHost("mid-g", "ih", tab("x", "sk-c"));
    expect(id).toBeTruthy();
    const ih = (findGroup(getTree(), "win-group")!.tabs.find((t) => t.id === "host-tab")!.layout as TabGroup)
      .tabs.find((t) => t.id === "ih")!;
    expect(ih.floats).toHaveLength(1);
    expect(findGroup(getTree(), "win-group")!.tabs.find((t) => t.id === "host-tab")!.floats ?? []).toHaveLength(0);
  });

  it("无 layout 的内层标签作宿主（inner-a/ia）→ 返回 null；floats 0 / tabs 不变", () => {
    setTree(treeWith(nestedLayoutTabGroup()));
    const before = findGroup(getTree(), "inner-a")!.tabs.map((t) => t.id);
    const ia = findGroup(getTree(), "inner-a")!.tabs.find((t) => t.id === "ia")!;

    // 票 82 后由 `addTabFloat` 的 `findOuterTabRef` 兜底：ia 无 layout、在内部组 → 接不住
    expect(floatTabInsideHost("inner-a", "ia", ia)).toBeNull();
    expect(findGroup(getTree(), "inner-a")!.tabs.map((t) => t.id)).toEqual(before);
    expect(findGroup(getTree(), "win-group")!.tabs.find((t) => t.id === "host-tab")!.floats ?? []).toHaveLength(0);
  });

  it("外层组对照 → 成功建 float 并返回 id", () => {
    setTree(treeWith(nestedLayoutTabGroup()));
    const id = floatTabInsideHost("win-group", "host-tab", tab("x", "sk-c"));
    expect(id).toBeTruthy();
    expect(findGroup(getTree(), "win-group")!.tabs.find((t) => t.id === "host-tab")!.floats).toHaveLength(1);
  });

  it("无 layout 的内层标签（mid-g/plain-m）→ 返回 null 且不改树（findOuterTabRef 兜底）", () => {
    setTree(treeWith(nestedLayoutTabGroup()));
    const snapshot = JSON.stringify(findGroup(getTree(), "win-group")!.tabs.map((t) => ({ id: t.id, floats: t.floats?.length ?? 0 })));

    expect(floatTabInsideHost("mid-g", "plain-m", tab("x", "sk-c"))).toBeNull();

    expect(JSON.stringify(findGroup(getTree(), "win-group")!.tabs.map((t) => ({ id: t.id, floats: t.floats?.length ?? 0 })))).toBe(snapshot);
  });
});

describe("票 80 — buildTabMenu「浮到本标签内」嵌套下不再静默吃标签", () => {
  // 票 82（Batch 39）语义细化：owner = `findFloatHostOfInnerGroup("inner-a")` = `{ mid-g, ih }`
  // → action 落到 `ih.floats`。
  it("嵌套：action → ih.floats 1、host-tab.floats 0、inner-a.tabs 少 ia", () => {
    setTree(treeWith(nestedLayoutTabGroup()));
    const ia = findGroup(getTree(), "inner-a")!.tabs.find((t) => t.id === "ia")!;
    const item = findItem(buildTabMenu("inner-a", ia), "浮到本标签内");
    expect(item).toBeDefined();
    expect(item!.disabled).toBeFalsy();

    item!.action!();

    const host = findGroup(getTree(), "win-group")!.tabs.find((t) => t.id === "host-tab")!;
    const ih = (host.layout as TabGroup).tabs.find((t) => t.id === "ih")!;
    expect(ih.floats).toHaveLength(1);
    expect(host.floats ?? []).toHaveLength(0);
    expect(findGroup(getTree(), "inner-a")!.tabs.map((t) => t.id)).toEqual(["other-i", "ib"]);
    expect(warnCount()).toBe(0);
  });

  it("嵌套：菜单项的 owner 是 { mid-g, ih }（findFloatHostOfInnerGroup，票 82 语义细化）", () => {
    setTree(treeWith(nestedLayoutTabGroup()));
    const ia = findGroup(getTree(), "inner-a")!.tabs.find((t) => t.id === "ia")!;
    expect(findFloatHostOfInnerGroup("inner-a")).toEqual({ groupId: "mid-g", tabId: "ih" });
    expect(findItem(buildTabMenu("inner-a", ia), "浮到本标签内")).toBeDefined();
  });

  it("单层对照：action → host-tab.floats +1、inner-a.tabs 少 ia（不回归）", () => {
    setTree(treeWith(singleLayoutTabGroup()));
    const ia = findGroup(getTree(), "inner-a")!.tabs.find((t) => t.id === "ia")!;
    const item = findItem(buildTabMenu("inner-a", ia), "浮到本标签内")!;
    expect(item.disabled).toBeFalsy();

    item.action!();

    expect(findGroup(getTree(), "win-group")!.tabs.find((t) => t.id === "host-tab")!.floats).toHaveLength(1);
    expect(findGroup(getTree(), "inner-a")!.tabs.map((t) => t.id)).toEqual(["ib"]);
    expect(warnCount()).toBe(0);
  });

  it("失败路径：菜单建好后 mid-g 被整体移除 → owner `{ mid-g, ih }` 失效 → warn 1 条、不删源标签", () => {
    setTree(treeWith(nestedLayoutTabGroup()));
    const ia = findGroup(getTree(), "inner-a")!.tabs.find((t) => t.id === "ia")!;
    const item = findItem(buildTabMenu("inner-a", ia), "浮到本标签内")!;
    // 点击前用 setTree 换树：win-group 只剩 plain（host-tab 不带 layout 了，**mid-g 整体消失**）；
    // inner-a 仍挂在另一个组 `other-g` 的 ih 下面（但那一份没有 layout 的父链）。
    // → 菜单 owner 已固化为 { mid-g, ih } → floatTabInsideHost("mid-g","ih") 找不回 → null。
    setTree({
      type: "split", id: "root", direction: "horizontal", sizes: [100],
      children: [
        { type: "group", id: "win-group", activeTabId: "plain", tabs: [tab("plain", "other")] },
        {
          type: "group", id: "other-g", activeTabId: "ih",
          tabs: [{
            id: "ih", panelId: "sk-d", title: "Inner Host",
            layout: {
              type: "group", id: "inner-a", activeTabId: "other-i",
              tabs: [tab("other-i", "sk-c", "Other I"), tab("ia", "sk-a", "Inner A"), tab("ib", "sk-b", "Inner B")],
            },
          } as unknown as TabInstance],
        },
      ],
    } as unknown as LayoutNode);
    const innerTabsBefore = findGroup(getTree(), "inner-a")!.tabs.map((t) => t.id);

    item.action!();

    // 关键：返回 null → 给 warn、**不**调 `removeTab`（旧实现无条件删 → 标签消失）
    expect(warnCount()).toBe(1);
    expect(findGroup(getTree(), "inner-a")!.tabs.map((t) => t.id)).toEqual(innerTabsBefore);
    expect(findGroup(getTree(), "other-g")!.tabs.find((t) => t.id === "ih")!.floats ?? []).toHaveLength(0);
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 81 — isLastNonEmptyInnerGroup 嵌套内部布局
// ════════════════════════════════════════════════════════════════════════

describe("票 81 — isLastNonEmptyInnerGroup 嵌套内部布局：最后非空内部组被拦", () => {
  it("嵌套：closeGroup('inner-a') → 合并到 inner-b、不拦截（无 warn）", () => {
    setTree(nestedInnerSplitTree());
    const beforeWarns = warnCount();

    closeGroup("inner-a");

    const ih = findGroup(getTree(), "mid-g")!.tabs.find((t) => t.id === "ih")!;
    const layout = ih.layout as TabGroup;
    expect(layout.type).toBe("group");
    expect(layout.id).toBe("inner-b");
    expect(layout.tabs.map((t) => t.id)).toEqual(["ib"]);
    expect(warnCount()).toBe(beforeWarns);
  });

  it("嵌套：随后 closeGroup('inner-b') → 被拦（warn 1 条、ih.layout 仍是 inner-b、tabs [ib]）", () => {
    setTree(nestedInnerSplitTree());
    closeGroup("inner-a");
    clearStatusMessages();

    closeGroup("inner-b");

    expect(warnCount()).toBe(1);
    const ih = findGroup(getTree(), "mid-g")!.tabs.find((t) => t.id === "ih")!;
    const layout = ih.layout as TabGroup;
    expect(layout.id).toBe("inner-b");
    expect(layout.tabs.map((t) => t.id)).toEqual(["ib"]);
  });

  it("单层对照：closeGroup('inner-a') 合并、再 closeGroup('inner-b') 被拦（不回归）", () => {
    setTree(singleInnerSplitTree());
    closeGroup("inner-a");
    const host = findGroup(getTree(), "win-group")!.tabs.find((t) => t.id === "host-tab")!;
    expect((host.layout as TabGroup).id).toBe("inner-b");
    clearStatusMessages();

    closeGroup("inner-b");

    expect(warnCount()).toBe(1);
    const hostAfter = findGroup(getTree(), "win-group")!.tabs.find((t) => t.id === "host-tab")!;
    expect((hostAfter.layout as TabGroup).id).toBe("inner-b");
    expect((hostAfter.layout as TabGroup).tabs.map((t) => t.id)).toEqual(["ib"]);
  });

  it("浮窗内层对照（票 51 形状，Batch 20）：唯一非空内部组 closeGroup 被拦（不回归）", () => {
    /** inner-split → only-nonempty(1 tab) | empty-g(0 tab) */
    const onlyNonEmptySplit: LayoutNode = {
      type: "split", id: "inner-split", direction: "horizontal", sizes: [50, 50],
      children: [
        { type: "group", id: "only-nonempty", activeTabId: "ia", tabs: [tab("ia", "sk-a")] },
        { type: "group", id: "empty-g", activeTabId: null, tabs: [] },
      ],
    };
    const fpId = addFloatingPanel({
      type: "group", id: "fg-group", activeTabId: "host-tab",
      tabs: [{ id: "host-tab", panelId: "host", title: "Host", layout: onlyNonEmptySplit }],
    } as unknown as TabGroup, 10, 10, 400, 300);
    createdFloatingIds.push(fpId);

    closeGroup("only-nonempty");

    const fp = getFloatingPanels().find((f) => f.id === fpId)!;
    const layout = (fp.group.tabs[0] as any).layout as any;
    expect(layout.type).toBe("split");
    expect(layout.id).toBe("inner-split");
    expect(layout.children.map((c: any) => c.id)).toEqual(["only-nonempty", "empty-g"]);
    expect(warnCount()).toBeGreaterThanOrEqual(1);
  });

  it("tab.floats 内层对照（票 45 形状，Batch 18）：唯一非空组 closeGroup 被拦（不回归）", () => {
    const tree = {
      type: "split", id: "root", direction: "horizontal", sizes: [100],
      children: [{
        type: "group", id: "outer-g", activeTabId: "host-tab",
        tabs: [{
          id: "host-tab", panelId: "host", title: "Host",
          floats: [{
            type: "floating", id: "fg-1", x: 10, y: 10, width: 300, height: 200, zIndex: 10,
            group: {
              type: "group", id: "fg-1-group", activeTabId: "ft-host",
              tabs: [{
                id: "ft-host", panelId: "host", title: "FT",
                layout: {
                  type: "split", id: "inner-split", direction: "horizontal", sizes: [50, 50],
                  children: [
                    { type: "group", id: "only-nonempty", activeTabId: "ia", tabs: [tab("ia", "sk-a")] },
                    { type: "group", id: "empty-g", activeTabId: null, tabs: [] },
                  ],
                },
              }],
            },
          } as TabFloatingWindow],
        } as unknown as TabInstance],
      }],
    } as unknown as LayoutNode;
    setTree(tree);

    closeGroup("only-nonempty");

    const ftGroup = (getTree() as any).children[0].tabs[0].floats[0].group as TabGroup;
    const layout = (ftGroup.tabs[0] as any).layout as any;
    expect(layout.type).toBe("split");
    expect(layout.id).toBe("inner-split");
    expect(layout.children.map((c: any) => c.id)).toEqual(["only-nonempty", "empty-g"]);
    expect(warnCount()).toBeGreaterThanOrEqual(1);
  });
});