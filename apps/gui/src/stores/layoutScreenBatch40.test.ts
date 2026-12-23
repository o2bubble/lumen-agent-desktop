// ── Batch 40（2026-12-23）— 票 83：嵌套布局下「最后内部标签 / 最后非空内部组」保护用了含子 layout 的总计（该用直接宿主 layout 的浅计数）──
//
// 形状（规格 Batch 40）：
//   win-group → host-tab(layout: mid-g[ ih(layout: inner-a[ia, ib]), plain-m ]) + plain
//
// 票 83：`layoutTabCount` 递归统计 `t.layout`（公开语义「含嵌套重复计」），但保护判据
//   （`isLastInnerTab` / `isLastNonEmptyInnerGroup`）拿它当「这块布局还剩几个标签」用：
//   - 嵌套 `mid-g[ ih(layout inner-a[ia, ib]), plain-m ]`：删 `plain-m` 后 `removeTab("mid-g","ih")`
//     不拦（`mid-g` 变空 hidden）—— `getInnerLayoutTabCount` 沿 owner 链取到最外层布局、又递归子 layout；
//   - 同病：单层宿主 + 内层标签带嵌套 layout（`inner-a[ia, ih(layout inner-b[ib])]`）；
//   - `isLastNonEmptyInnerGroup`：`closeGroup("mid-g")`（`mid-g` 是唯一组）不拦。
//   修复：新增内部 helper `shallowLayoutTabCount(node)`（递归 split、不递归 t.layout / t.floats）；
//   `isLastInnerTab` 用 `nearestInnerLayoutOfGroup` 取直接宿主 layout 后 shallow 判 <= 1；
//   `isLastNonEmptyInnerGroup` 的直接宿主分支与 visit/checkInner fallback 都换 shallow。
//   **不改** `layoutTabCount` / `getTabLayoutTabCount` / `getInnerLayoutTabCount` 公开语义。
//
// 验收见 .scratch/layout-system-fixes/issues/83-nested-last-inner-tab-count-shallow.md 与 spec.md 的 Batch 40 节。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  resetLayout, getTree, setTree, findGroup, findGroupAnyRoot, removeTab, closeGroup,
  addFloatingPanel, getFloatingPanels, removeFloatingPanel,
  restoreLayout, getTauriWindows, removeTauriWindow, setNativeWindowCloserForTest,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";
import { getStatusMessages, clearStatusMessages } from "./statusMsgStore";
import type { IconSpec, LayoutNode, TabGroup, TabInstance, TabFloatingWindow } from "../types/layout";

// 测试环境没有 __TAURI_INTERNALS__：invoke 会 reject 并打噪声 → mock 成永不 settle 的 Promise。
vi.mock("@tauri-apps/api/core", () => ({
  invoke: () => new Promise(() => {}),
}));

function ensurePanels() {
  const defs: Array<[string, string, IconSpec]> = [
    ["host", "host", "default"],
    ["sk-a", "SK-A标题", "svg:icon-a"],
    ["sk-b", "SK-B标题", "svg:icon-b"],
    ["sk-c", "SK-C标题", "svg:icon-c"],
    ["sk-d", "SK-D标题", "svg:icon-d"],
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
const warnCount = () => getStatusMessages().filter((m) => m.level === "warn").length;

const treeWith = (g: TabGroup): LayoutNode =>
  ({ type: "split", id: "root", direction: "horizontal", sizes: [100], children: [g] } as LayoutNode);

/**
 * 嵌套形状（票 83）：
 *   win-group → host-tab(layout: mid-g[ ih(layout: inner-a[ia, ib]), plain-m ]) + plain
 */
function nestedMidGroup(prefix = ""): TabGroup {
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
                type: "group", id: `${prefix}inner-a`, activeTabId: `${prefix}ia`,
                tabs: [tab(`${prefix}ia`, "sk-a", "Inner A"), tab(`${prefix}ib`, "sk-b", "Inner B")],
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
function singleLayoutGroup(prefix = ""): TabGroup {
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

/** 单层宿主 + 嵌套 tab：win-group → host-tab(layout: inner-a[ia, ih(layout: inner-b[ib])]) + plain */
function singleHostNestedTabGroup(prefix = ""): TabGroup {
  return {
    type: "group", id: `${prefix}win-group`, activeTabId: `${prefix}plain`,
    tabs: [
      {
        id: `${prefix}host-tab`, panelId: "host", title: "Host",
        layout: {
          type: "group", id: `${prefix}inner-a`, activeTabId: `${prefix}ia`,
          tabs: [
            tab(`${prefix}ia`, "sk-a", "Inner A"),
            {
              id: `${prefix}ih`, panelId: "sk-d", title: "Inner Host",
              layout: {
                type: "group", id: `${prefix}inner-b`, activeTabId: `${prefix}ib`,
                tabs: [tab(`${prefix}ib`, "sk-b", "Inner B")],
              } as unknown as LayoutNode,
            } as unknown as TabInstance,
          ],
        } as unknown as LayoutNode,
      } as unknown as TabInstance,
      tab(`${prefix}plain`, "other", "Plain"),
    ],
  };
}

/** Batch 38 票 81 场景：win-group → host-tab(layout: mid-g[ ih(layout: inner-split[inner-a(ia), inner-b(ib)]), plain-m ]) + plain */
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

/** 对照（不误拦）：host-tab.layout = split[mid-g(ih(layout inner-a[ia,ib]), plain-m), other-g(other)] */
function nestedWithOtherGroupTree(): LayoutNode {
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "win-group", activeTabId: "plain",
      tabs: [
        {
          id: "host-tab", panelId: "host", title: "Host",
          layout: {
            type: "split", id: "host-split", direction: "horizontal", sizes: [50, 50],
            children: [
              {
                type: "group", id: "mid-g", activeTabId: "plain-m",
                tabs: [
                  {
                    id: "ih", panelId: "sk-d", title: "Inner Host",
                    layout: {
                      type: "group", id: "inner-a", activeTabId: "ia",
                      tabs: [tab("ia", "sk-a", "Inner A"), tab("ib", "sk-b", "Inner B")],
                    } as unknown as LayoutNode,
                  } as unknown as TabInstance,
                  tab("plain-m", "other", "Plain M"),
                ],
              },
              { type: "group", id: "other-g", activeTabId: "other", tabs: [tab("other", "other")] },
            ],
          } as unknown as LayoutNode,
        } as unknown as TabInstance,
        tab("plain", "other", "Plain"),
      ],
    }],
  } as LayoutNode;
}

/** 单层 split 内部布局的 closeGroup 对照：win-group → host-tab(layout: inner-split[inner-a(ia), inner-b(ib)]) + plain */
function singleInnerSplitTree(): LayoutNode {
  const innerSplit: LayoutNode = {
    type: "split", id: "inner-split", direction: "horizontal", sizes: [50, 50],
    children: [
      { type: "group", id: "inner-a", activeTabId: "ia", tabs: [tab("ia", "sk-a")] },
      { type: "group", id: "inner-b", activeTabId: "ib", tabs: [tab("ib", "sk-b")] },
    ],
  };
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "win-group", activeTabId: "plain",
      tabs: [
        { id: "host-tab", panelId: "host", title: "Host", layout: innerSplit } as unknown as TabInstance,
        tab("plain", "other"),
      ],
    }],
  } as LayoutNode;
}

/**
 * fallback 路径（`nearestInnerLayoutOfGroup` 返回 null，走原 `visit/checkInner`）：
 *   outer-g → host-tab.floats[0].group → ft-host(layout: inner-split[only-nonempty(ia, ih(layout inner-b[ib])), other-g(ob)])
 * 内部组位于 `tab.floats[].group` 里 `ft-host` 的 layout → owner 链只到外层标签 host-tab（票 42 语义），
 * 直接宿主找不到（null）→ `isLastNonEmptyInnerGroup` 走 fallback `checkInner(t.layout)`（`inner` = inner-split，
 * 含子 layout → 旧 `layoutTabCount` 会被灌大不拦；shallow 才拦）。
 */
function floatsFallbackTree(): LayoutNode {
  const innerSplit: LayoutNode = {
    type: "split", id: "inner-split", direction: "horizontal", sizes: [50, 50],
    children: [
      {
        type: "group", id: "only-nonempty", activeTabId: "ia",
        tabs: [
          tab("ia", "sk-a"),
          {
            id: "ih", panelId: "sk-d", title: "Inner Host",
            layout: {
              type: "group", id: "inner-b", activeTabId: "ib",
              tabs: [tab("ib", "sk-b")],
            } as unknown as LayoutNode,
          } as unknown as TabInstance,
        ],
      },
      { type: "group", id: "other-g", activeTabId: "ob", tabs: [tab("ob", "other")] },
    ],
  };
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "outer-g", activeTabId: "host-tab",
      tabs: [{
        id: "host-tab", panelId: "host", title: "Host",
        floats: [{
          type: "floating", id: "fg-1", x: 10, y: 10, width: 300, height: 200, zIndex: 10,
          group: {
            type: "group", id: "fg-1-group", activeTabId: "ft-host",
            tabs: [{ id: "ft-host", panelId: "host", title: "FT", layout: innerSplit }],
          },
        } as TabFloatingWindow],
      } as unknown as TabInstance],
    }],
  } as unknown as LayoutNode;
}

const createdFloatingIds: string[] = [];
const createdLabels: string[] = [];

function makeFloating(groupFactory: (p: string) => TabGroup = nestedMidGroup, prefix = ""): string {
  const id = addFloatingPanel(groupFactory(prefix), 40, 40, 600, 400);
  createdFloatingIds.push(id);
  return id;
}

function makeTauriWindow(layoutPrefix = "tw-", groupFactory: (p: string) => TabGroup = nestedMidGroup): string {
  const label = `b40-tw-${crypto.randomUUID().slice(0, 8)}`;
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
//  票 83 — isLastInnerTab：嵌套下直接宿主浅计数
// ════════════════════════════════════════════════════════════════════════

describe("票 83 — isLastInnerTab：嵌套 mid-g 最后内部标签被拦", () => {
  it("嵌套 mid-g[ ih(layout inner-a[ia, ib]), plain-m ]：删 plain-m 后删 ih → 被拦（warn 1 条、mid-g 仍 [ih]、不 hidden）", () => {
    setTree(treeWith(nestedMidGroup()));

    removeTab("mid-g", "plain-m");
    expect(findGroup(getTree(), "mid-g")!.tabs.map((t) => t.id)).toEqual(["ih"]);
    clearStatusMessages();

    removeTab("mid-g", "ih");

    expect(warnCount()).toBe(1);
    const midG = findGroup(getTree(), "mid-g")!;
    expect(midG.tabs.map((t) => t.id)).toEqual(["ih"]);
    expect(midG.visibility).not.toBe("hidden");
    expect(midG.visibility).toBeUndefined();
  });

  it("单层对照 inner-a[ia, ib]：删 ia 后删 ib → 被拦（不回归）", () => {
    setTree(treeWith(singleLayoutGroup()));

    removeTab("inner-a", "ia");
    expect(findGroup(getTree(), "inner-a")!.tabs.map((t) => t.id)).toEqual(["ib"]);
    clearStatusMessages();

    removeTab("inner-a", "ib");

    expect(warnCount()).toBe(1);
    const innerA = findGroup(getTree(), "inner-a")!;
    expect(innerA.tabs.map((t) => t.id)).toEqual(["ib"]);
    expect(innerA.visibility).not.toBe("hidden");
  });

  it("单层宿主 + 嵌套 tab：inner-a[ia, ih(layout inner-b[ib])]，删 ia 后删 ih → 被拦（warn 1 条、inner-a 仍 [ih]）", () => {
    setTree(treeWith(singleHostNestedTabGroup()));

    removeTab("inner-a", "ia");
    expect(findGroup(getTree(), "inner-a")!.tabs.map((t) => t.id)).toEqual(["ih"]);
    clearStatusMessages();

    removeTab("inner-a", "ih");

    expect(warnCount()).toBe(1);
    const innerA = findGroup(getTree(), "inner-a")!;
    expect(innerA.tabs.map((t) => t.id)).toEqual(["ih"]);
    expect(innerA.visibility).not.toBe("hidden");
    // 嵌套的 inner-b 也原样在
    expect(findGroup(getTree(), "inner-b")!.tabs.map((t) => t.id)).toEqual(["ib"]);
  });

  it("无嵌套 tab 的对照（单层 inner-a[ia, ib]）：删 ia 后删 ib → 被拦（不回归）", () => {
    setTree(treeWith(singleLayoutGroup()));

    removeTab("inner-a", "ia");
    clearStatusMessages();
    removeTab("inner-a", "ib");

    expect(warnCount()).toBe(1);
    expect(findGroup(getTree(), "inner-a")!.tabs.map((t) => t.id)).toEqual(["ib"]);
  });

  it("不是最后一个内部标签时照常放行（嵌套 mid-g 还有 plain-m → 删 ih 不被拦）", () => {
    setTree(treeWith(nestedMidGroup()));

    removeTab("mid-g", "ih");

    expect(warnCount()).toBe(0);
    expect(findGroup(getTree(), "mid-g")!.tabs.map((t) => t.id)).toEqual(["plain-m"]);
  });

  it("外层标签（win-group / host-tab）仍不受内部保护拦截（不回归）", () => {
    setTree(treeWith(singleLayoutGroup()));
    removeTab("win-group", "host-tab");
    expect(warnCount()).toBe(0);
    expect(findGroup(getTree(), "win-group")!.tabs.map((t) => t.id)).toEqual(["plain"]);
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 83 — isLastNonEmptyInnerGroup：嵌套下直接宿主浅计数
// ════════════════════════════════════════════════════════════════════════

describe("票 83 — isLastNonEmptyInnerGroup：嵌套 closeGroup 最后非空组被拦", () => {
  it("嵌套 closeGroup('mid-g')（host-tab.layout 唯一组）→ 被拦（warn 1 条、mid-g 仍在）", () => {
    setTree(treeWith(nestedMidGroup()));

    closeGroup("mid-g");

    expect(warnCount()).toBe(1);
    const midG = findGroup(getTree(), "mid-g");
    expect(midG).toBeTruthy();
    expect(midG!.tabs.map((t) => t.id)).toEqual(["ih", "plain-m"]);
    // 外层 host-tab 仍在 win-group
    expect(findGroup(getTree(), "win-group")!.tabs.map((t) => t.id)).toEqual(["host-tab", "plain"]);
  });

  it("单层对照 closeGroup('inner-a') 唯一组 → 被拦（不回归）", () => {
    setTree(treeWith(singleLayoutGroup()));

    closeGroup("inner-a");

    expect(warnCount()).toBe(1);
    const innerA = findGroup(getTree(), "inner-a");
    expect(innerA).toBeTruthy();
    expect(innerA!.tabs.map((t) => t.id)).toEqual(["ia", "ib"]);
  });

  it("对照：host-tab.layout = split[mid-g(…), other-g(other)] 时 closeGroup('mid-g') → 不拦（不误拦）", () => {
    setTree(nestedWithOtherGroupTree());

    closeGroup("mid-g");

    expect(warnCount()).toBe(0);
    expect(findGroup(getTree(), "mid-g")).toBeNull();
    // other-g 合并为唯一子组、收成 host-tab.layout 根
    const hostLayout = findGroup(getTree(), "win-group")!.tabs.find((t) => t.id === "host-tab")!.layout as TabGroup;
    expect(hostLayout.id).toBe("other-g");
    expect(hostLayout.tabs.map((t) => t.id)).toEqual(["other"]);
  });

  it("嵌套 split 内部布局（票 81 场景）：先 closeGroup('inner-a') 合并到 inner-b 不拦，再 closeGroup('inner-b') 被拦（不回归）", () => {
    setTree(nestedInnerSplitTree());
    const beforeWarns = warnCount();

    closeGroup("inner-a");
    expect(warnCount()).toBe(beforeWarns);
    const ih = findGroup(getTree(), "mid-g")!.tabs.find((t) => t.id === "ih")!;
    const layout = ih.layout as TabGroup;
    expect(layout.type).toBe("group");
    expect(layout.id).toBe("inner-b");
    expect(layout.tabs.map((t) => t.id)).toEqual(["ib"]);

    clearStatusMessages();
    closeGroup("inner-b");

    expect(warnCount()).toBe(1);
    const ihAfter = findGroup(getTree(), "mid-g")!.tabs.find((t) => t.id === "ih")!;
    const layoutAfter = ihAfter.layout as TabGroup;
    expect(layoutAfter.id).toBe("inner-b");
    expect(layoutAfter.tabs.map((t) => t.id)).toEqual(["ib"]);
  });

  it("单层 split 内部布局对照：先 closeGroup('inner-a') 合并、再 closeGroup('inner-b') 被拦（不回归）", () => {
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

  it("fallback 路径（floats 内 ft-host.layout = inner-split[only-nonempty(ia, ih l. inner-b[ib]), other-g]）：关 other-g 后 closeGroup('only-nonempty') → 被拦（走 checkInner 也换 shallow）", () => {
    setTree(floatsFallbackTree());

    // 先关 other-g：合并成 inner-split 根（只剩 only-nonempty）
    closeGroup("other-g");
    expect(warnCount()).toBe(0);
    const ftGroup = findGroupAnyRoot("fg-1-group")!;
    expect((ftGroup.tabs[0].layout as TabGroup).id).toBe("only-nonempty");
    clearStatusMessages();

    closeGroup("only-nonempty");

    // 旧 `layoutTabCount(inner) - n` = (2 + 1) - 2 = 1 > 0 → 不拦；shallow (2) - 2 = 0 → 拦
    expect(warnCount()).toBe(1);
    expect(findGroupAnyRoot("only-nonempty")).toBeTruthy();
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 83 — 浮窗 / 原生窗口同形（前缀 tw-）
// ════════════════════════════════════════════════════════════════════════

describe("票 83 — 浮窗 / 原生窗口同形：嵌套最后内部标签 / 最后组也拦", () => {
  it("浮窗（tw-）：删 plain-m 后删 ih → 被拦（warn 1 条、tw-mid-g 仍 [tw-ih]）", () => {
    makeFloating(nestedMidGroup, "tw-");

    removeTab("tw-mid-g", "tw-plain-m");
    clearStatusMessages();
    removeTab("tw-mid-g", "tw-ih");

    expect(warnCount()).toBe(1);
    const midG = floatingGroup(createdFloatingIds[0], "tw-mid-g");
    expect(midG.tabs.map((t) => t.id)).toEqual(["tw-ih"]);
  });

  it("浮窗（tw-）：closeGroup('tw-mid-g') 唯一组 → 被拦（warn 1 条）", () => {
    makeFloating(nestedMidGroup, "tw-");

    closeGroup("tw-mid-g");

    expect(warnCount()).toBe(1);
    expect(floatingGroup(createdFloatingIds[0], "tw-mid-g")).toBeTruthy();
  });

  it("原生窗口（tw-）：删 plain-m 后删 ih → 被拦（warn 1 条、tw-mid-g 仍 [tw-ih]）", () => {
    const label = makeTauriWindow("tw-", nestedMidGroup);

    removeTab("tw-mid-g", "tw-plain-m");
    clearStatusMessages();
    removeTab("tw-mid-g", "tw-ih");

    expect(warnCount()).toBe(1);
    const midG = tauriGroup(label, "tw-mid-g");
    expect(midG.tabs.map((t) => t.id)).toEqual(["tw-ih"]);
  });

  it("原生窗口（tw-）：closeGroup('tw-mid-g') 唯一组 → 被拦（warn 1 条）", () => {
    const label = makeTauriWindow("tw-", nestedMidGroup);

    closeGroup("tw-mid-g");

    expect(warnCount()).toBe(1);
    expect(tauriGroup(label, "tw-mid-g")).toBeTruthy();
  });
});