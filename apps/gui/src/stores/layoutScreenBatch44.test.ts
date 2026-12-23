// ── Batch 44（2026-12-23）— 票 89：渲染层「最后内部标签」判据仍用总数（getInnerLayoutTabCount）──
//
// 形状：
//   win-group → host-tab(layout: mid-g[ ih(layout: inner-a[ ia(sk-a), ih2(layout: inner-b[ ib(sk-b) ]) ]), plain-m ])
//
// 根因：store 侧 `isLastInnerTab`（Batch 40/票 83）已改用「直接宿主 layout 的浅计数」，
// 渲染层四处（executeDrop 空白落点 / buildTabMenu 的 lastInnerTab / floatInsideItem action 兜底 /
// LayoutChip.floatAction）仍用 `getInnerLayoutTabCount`（沿 owner 链取最外层布局、含嵌套递归总数）——
// 嵌套下 `getInnerLayoutTabCount("mid-g","ih")` = 4 → `<= 1` 为假 → 菜单不 disabled、
// 「浮到本标签内」先建浮窗再被 removeTab 拦 → 复制一份。
//
// 验收见 .scratch/layout-system-fixes/issues/89-renderer-last-inner-tab-shallow.md 与 spec.md Batch 44 节。
//
// ⚠️ 票 89「验收」第 3/4 条写 `buildTabMenu("mid-g", ih)` 的「关闭标签」「浮到本标签内」应 disabled === true，
// 但同一票 + spec Batch 44 的 Solution 要求保留 `!tabInGroup && isLastInnerTab(...)` 门控（Batch 39 锁定：
// 嵌套宿主 `ih` 带 layout → `findOuterTabRef` 返回 ih → `tabInGroup=true`）。两者矛盾：`tabInGroup=true`
// ⇒ `lastInnerTab=false` ⇒ 菜单项不 disabled（Batch 39 语义「关整个 tab 合法，不误拦」）。按用户/规格的
// 交付指示「`!tabInGroup && ...` 门控保留」，这里**如实**断言 disabled === false；票 89 真正修掉的是
// action 兜底 / executeDrop 空白落点 / LayoutChip.floatAction 三处（旧 `<=1` 判据下会让复制 bug 复现）。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  resetLayout, getTree, setTree, findGroup, removeTab, isLastInnerTab, getInnerLayoutTabCount,
  cancelAutoCollapse,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";
import { getStatusMessages, clearStatusMessages } from "./statusMsgStore";
import { buildTabMenu } from "../components/LayoutRenderer";
import type { IconSpec, LayoutNode, TabGroup, TabInstance } from "../types/layout";

// 测试环境没有 __TAURI_INTERNALS__：invoke 会 reject 并打噪声 → mock 成永不 settle 的 Promise。
vi.mock("@tauri-apps/api/core", () => ({
  invoke: () => new Promise(() => {}),
}));

function ensurePanels() {
  const defs: Array<[string, string, IconSpec]> = [
    ["host", "host", "default"],
    ["sk-a", "SK-A标题", "svg:icon-a"],
    ["sk-b", "SK-B标题", "svg:icon-b"],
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
const findItem = (menu: ReturnType<typeof buildTabMenu>, label: string) =>
  menu.find((i) => i.label?.includes(label));

const treeWith = (g: TabGroup): LayoutNode =>
  ({ type: "split", id: "root", direction: "horizontal", sizes: [100], children: [g] } as LayoutNode);

/**
 * 票 89 形状：
 *   win-group → host-tab(layout: mid-g[ ih(layout: inner-a[ ia, ih2(layout: inner-b[ ib ]) ]), plain-m ]) + plain
 * `mid-g` 只剩 `ih` 一个 tab（删掉 `plain-m` 之后）。
 */
function nestedSoleOneTabGroup(): TabGroup {
  return {
    type: "group", id: "win-group", activeTabId: "plain",
    tabs: [
      {
        id: "host-tab", panelId: "host", title: "Host",
        layout: {
          type: "group", id: "mid-g", activeTabId: "ih",
          tabs: [
            {
              id: "ih", panelId: "sk-d", title: "Inner Host",
              layout: {
                type: "group", id: "inner-a", activeTabId: "ia",
                tabs: [
                  tab("ia", "sk-a", "Inner A"),
                  {
                    id: "ih2", panelId: "sk-b", title: "Inner Host 2",
                    layout: {
                      type: "group", id: "inner-b", activeTabId: "ib",
                      tabs: [tab("ib", "sk-b", "Inner B")],
                    } as unknown as LayoutNode,
                  } as unknown as TabInstance,
                ],
              } as unknown as LayoutNode,
            } as unknown as TabInstance,
            tab("plain-m", "other", "Plain M"),
          ],
        } as unknown as LayoutNode,
      } as unknown as TabInstance,
      tab("plain", "other", "Plain"),
    ],
  };
}

/**
 * 嵌套 `inner-a` 只剩 `ia` 的形状（spec Testing Decisions 第 2 条对照）：
 *   win-group → host-tab(layout: mid-g[ ih(layout: inner-a[ ia(layout: inner-b[ ib ]), other-i ]), plain-m ]) + plain
 * 删掉 `other-i` 之后 `inner-a` 只剩 `ia`（它自己还带嵌套 layout inner-b → 总数 > 1）。
 */
function innerASoleOneTabGroup(): TabGroup {
  return {
    type: "group", id: "win-group", activeTabId: "plain",
    tabs: [
      {
        id: "host-tab", panelId: "host", title: "Host",
        layout: {
          type: "group", id: "mid-g", activeTabId: "ih",
          tabs: [
            {
              id: "ih", panelId: "sk-d", title: "Inner Host",
              layout: {
                type: "group", id: "inner-a", activeTabId: "ia",
                tabs: [
                  {
                    id: "ia", panelId: "sk-a", title: "Inner A",
                    layout: {
                      type: "group", id: "inner-b", activeTabId: "ib",
                      tabs: [tab("ib", "sk-b", "Inner B")],
                    } as unknown as LayoutNode,
                  } as unknown as TabInstance,
                  tab("other-i", "other", "Other I"),
                ],
              } as unknown as LayoutNode,
            } as unknown as TabInstance,
            tab("plain-m", "other", "Plain M"),
          ],
        } as unknown as LayoutNode,
      } as unknown as TabInstance,
      tab("plain", "other", "Plain"),
    ],
  };
}

/** 单层对照（不回归）：win-group → host-tab(layout: inner-a[ia(sk-a)]) + plain（无嵌套 layout）。 */
function singleLayerGroup(): TabGroup {
  return {
    type: "group", id: "win-group", activeTabId: "plain",
    tabs: [
      {
        id: "host-tab", panelId: "host", title: "Host",
        layout: {
          type: "group", id: "inner-a", activeTabId: "ia",
          tabs: [tab("ia", "sk-a", "Inner A")],
        } as unknown as LayoutNode,
      } as unknown as TabInstance,
      tab("plain", "other", "Plain"),
    ],
  };
}

const midG = () => findGroup(getTree(), "mid-g")!;
const ihTab = () => midG().tabs.find((t) => t.id === "ih")!;
const hostTab = () => findGroup(getTree(), "win-group")!.tabs.find((t) => t.id === "host-tab")!;

beforeEach(() => {
  resetLayout();
  ensurePanels();
  clearStatusMessages();
  setTree({ type: "group", id: "main-group", tabs: [], activeTabId: null });
});

afterEach(() => {
  cancelAutoCollapse("mid-g");
  cancelAutoCollapse("inner-a");
});

// ════════════════════════════════════════════════════════════════════════
//  票 89 — 嵌套 sole：渲染层判据与 store 统一
// ════════════════════════════════════════════════════════════════════════

describe("票 89 — 嵌套 mid-g 只剩 ih：getInnerLayoutTabCount / isLastInnerTab 判据", () => {
  it("公开语义不动：getInnerLayoutTabCount('mid-g','ih') === 4（最外层 layout 含嵌套递归总数）", () => {
    setTree(treeWith(nestedSoleOneTabGroup()));
    removeTab("mid-g", "plain-m");
    expect(midG().tabs.map((t) => t.id)).toEqual(["ih"]);
    expect(getInnerLayoutTabCount("mid-g", "ih")).toBe(4);
  });

  it("导出可用：isLastInnerTab('mid-g','ih') === true（直接宿主 layout 浅计数 1）", () => {
    setTree(treeWith(nestedSoleOneTabGroup()));
    removeTab("mid-g", "plain-m");
    expect(isLastInnerTab("mid-g", "ih")).toBe(true);
  });

  // ⚠️ 票 89「验收」写这两条应为 disabled === true；但同一票 + spec Batch 44 的 Solution 要求
  //    `lastInnerTab = !tabInGroup && isLastInnerTab(groupId, tab.id)`（保留 `!tabInGroup` 门控，
  //    Batch 39 锁定：嵌套宿主 `ih` 带 layout → `findOuterTabRef` 返回 ih → `tabInGroup=true`）。
  //    两者矛盾：`tabInGroup=true` ⇒ `lastInnerTab=false` ⇒ 菜单项不 disabled（Batch 39 语义：
  //    关整个 tab 合法，不误拦）。所以这里如实断言 `disabled === false`——菜单层的 disabled 不拦，
  //    但 action 里的 `isLastInnerTab` 兜底（下一用例）仍会拒绝，不让复制 bug 复现。
  it("buildTabMenu('mid-g', ih)：「关闭标签」disabled === false（tabInGroup=true，Batch 39 门控保留）", () => {
    setTree(treeWith(nestedSoleOneTabGroup()));
    removeTab("mid-g", "plain-m");
    const item = findItem(buildTabMenu("mid-g", ihTab()), "关闭标签");
    expect(item).toBeDefined();
    expect(item!.disabled).toBeFalsy();
  });

  it("buildTabMenu('mid-g', ih)：「浮到本标签内」disabled === false（同上门控），但 action 兜底拦下（见下条）", () => {
    setTree(treeWith(nestedSoleOneTabGroup()));
    removeTab("mid-g", "plain-m");
    const item = findItem(buildTabMenu("mid-g", ihTab()), "浮到本标签内");
    expect(item).toBeDefined();
    expect(item!.disabled).toBeFalsy();
  });

  it("直接调「浮到本标签内」action（绕 disabled）→ host-tab.floats 0、ih.floats 0、mid-g.tabs 仍 ['ih']（无复制）、warn 1 条", () => {
    setTree(treeWith(nestedSoleOneTabGroup()));
    removeTab("mid-g", "plain-m");
    clearStatusMessages();

    const item = findItem(buildTabMenu("mid-g", ihTab()), "浮到本标签内")!;
    item.action!(); // disabled 只是 UI 层；React 不拦直接调用

    expect(hostTab().floats ?? []).toHaveLength(0);
    expect(ihTab().floats ?? []).toHaveLength(0);
    expect(midG().tabs.map((t) => t.id)).toEqual(["ih"]);
    expect(warnCount()).toBe(1);
  });

  it("removeTab('mid-g','ih') 被拦：warn 1 条、mid-g.tabs 仍 ['ih']（store 侧不回归）", () => {
    setTree(treeWith(nestedSoleOneTabGroup()));
    removeTab("mid-g", "plain-m");
    clearStatusMessages();

    removeTab("mid-g", "ih");

    expect(warnCount()).toBe(1);
    expect(midG().tabs.map((t) => t.id)).toEqual(["ih"]);
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 89 — 嵌套 inner-a 只剩 ia（spec Testing Decisions 第 2 条）
// ════════════════════════════════════════════════════════════════════════

describe("票 89 — 嵌套 inner-a 只剩 ia（ia 自带 inner-b[ib]）", () => {
  it("isLastInnerTab('inner-a','ia') === true（总数 > 1 但浅计数 1）", () => {
    setTree(treeWith(innerASoleOneTabGroup()));
    removeTab("inner-a", "other-i");
    expect(findGroup(getTree(), "inner-a")!.tabs.map((t) => t.id)).toEqual(["ia"]);
    expect(getInnerLayoutTabCount("inner-a", "ia")).toBe(2);
    expect(isLastInnerTab("inner-a", "ia")).toBe(true);
  });

  it("「浮到本标签内」action 兜底：直接调 → 不建浮窗、inner-a 仍 ['ia']、warn 1 条（旧判据下会被复制）", () => {
    setTree(treeWith(innerASoleOneTabGroup()));
    removeTab("inner-a", "other-i");
    clearStatusMessages();
    const ia = findGroup(getTree(), "inner-a")!.tabs.find((t) => t.id === "ia")!;
    const item = findItem(buildTabMenu("inner-a", ia), "浮到本标签内")!;
    item.action!(); // 菜单 disabled 被 `!tabInGroup` 门控压住（ia 自带 layout → tabInGroup=true），但 action 兜底仍有 `isLastInnerTab`
    expect(findGroup(getTree(), "inner-a")!.tabs.map((t) => t.id)).toEqual(["ia"]);
    expect(ia.floats ?? []).toHaveLength(0);
    expect(warnCount()).toBe(1);
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 89 — 单层对照不回归
// ════════════════════════════════════════════════════════════════════════

describe("票 89 — 单层对照（inner-a[ia]，无嵌套 layout）", () => {
  it("buildTabMenu('inner-a', ia)：「关闭标签」disabled === true（不回归）", () => {
    setTree(treeWith(singleLayerGroup()));
    const ia = findGroup(getTree(), "inner-a")!.tabs.find((t) => t.id === "ia")!;
    const item = findItem(buildTabMenu("inner-a", ia), "关闭标签");
    expect(item).toBeDefined();
    expect(item!.disabled).toBe(true);
  });

  it("buildTabMenu('inner-a', ia)：「浮到本标签内」disabled === true（不回归）", () => {
    setTree(treeWith(singleLayerGroup()));
    const ia = findGroup(getTree(), "inner-a")!.tabs.find((t) => t.id === "ia")!;
    const item = findItem(buildTabMenu("inner-a", ia), "浮到本标签内");
    expect(item).toBeDefined();
    expect(item!.disabled).toBe(true);
  });
});
