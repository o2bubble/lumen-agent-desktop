// ── Batch 50（2026-12-24）— 票 95：标签菜单「浮动标签」「在新窗口打开」对内部布局最后标签未 disabled ──
//
// 形状：
//   win-group → host-tab(layout: inner-a[ia(sk-a) sole]) + plain(other)
//   `isLastInnerTab("inner-a", "ia") === true`。
//
// 根因：`buildTabMenu("inner-a", ia)` 里 `lastInnerTab` 已让「关闭标签」「浮到本标签内」disabled，
//   但「浮动标签」没给 disabled、「在新窗口打开」只看 `isCompoundChild` → 两个都启用；
//   直接调 action（绕 disabled / 菜单建好后布局变过）→ 先 `createFloatingFromTab` /
//   `createTauriWindowFromTab` 建好，再 `removeTab` 被 `isLastInnerTab` 拦（warn 1）→
//   **同一面板同时在浮窗和原组 = 复制**（票 14 同款）。
//   `buildChipMoreMenu` 的「在新窗口打开」也只判 `!dragTab` → 内部最后标签时同款（窗口已建、源组仍在）。
//
// 票 95「验收」清单：
//   - 内层只有 ia：`buildTabMenu("inner-a", ia)` 的「浮动标签」「在新窗口打开」「关闭标签」
//     「浮到本标签内」全 disabled === true；
//   - 直接调「浮动标签」action → `getFloatingPanels().length === 0`、`inner-a.tabs` 仍 `["ia"]`、warn 1；
//   - 直接调「在新窗口打开」action → `getTauriWindows().length === 0`、`inner-a.tabs` 仍 `["ia"]`、warn 1；
//   - `buildChipMoreMenu({ groupId:"inner-a", dragTab:ia, isPinned:false })` 的「在新窗口打开」
//     disabled === true；直接调 action → `getTauriWindows().length === 0`、warn 1；
//   - 对照（不回归）内层 2 标签 `inner-a[ia, ib]`：「浮动标签」「在新窗口打开」disabled 为 falsy；
//     action「浮动标签」→ `floatingPanels` +1、`inner-a` 少 `ia`；「在新窗口打开」→ `tauriWindows` +1、
//     `inner-a` 少 `ia`；
//   - 对照（不回归）外层标签（`win-group` 的 host-tab / plain）：菜单项 disabled 不变
//     （「浮动标签」不 disabled）。
//
// ⚠️ 触发 floor：`createFloatingFromTab` 用 `window.innerWidth/innerHeight`（node 环境无 `window`）
//    → 在本文件顶部 stub `globalThis.window`（探针同款）。新窗口 action 需要
//    `setNativeWindowCloserForTest(() => Promise.resolve())` 以免 reject 噪声。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  resetLayout, setTree, getTree, findGroup, isLastInnerTab,
  getFloatingPanels, getTauriWindows, removeFloatingPanel, removeTauriWindow,
  setNativeWindowCloserForTest,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";
import { clearStatusMessages, getStatusMessages } from "./statusMsgStore";
import { buildTabMenu, buildChipMoreMenu } from "../components/LayoutRenderer";
import type { IconSpec, LayoutNode, TabGroup, TabInstance } from "../types/layout";

// 测试环境没有 __TAURI_INTERNALS__：invoke 会 reject 并打噪声 → mock 成永不 settle 的 Promise。
vi.mock("@tauri-apps/api/core", () => ({
  invoke: () => new Promise(() => {}),
}));

// `createFloatingFromTab` 读 `window.innerWidth/innerHeight` —— node 环境没有 `window`。
if (typeof (globalThis as any).window === "undefined") {
  (globalThis as any).window = { innerWidth: 1280, innerHeight: 800 };
}

function ensurePanels() {
  const defs: Array<[string, string, IconSpec]> = [
    ["host", "HostT", "svg:icon-host"],
    ["sk-a", "SK-A-T", "svg:icon-a"],
    ["sk-b", "SK-B-T", "svg:icon-b"],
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

/** 内层 group `inner-a`（默认只有 ia；传 extra 变成 `inner-a[ia, ib]`）。 */
function innerGroup(withSecond: boolean): TabGroup {
  return {
    type: "group", id: "inner-a", activeTabId: "ia",
    tabs: withSecond ? [tab("ia", "sk-a"), tab("ib", "sk-b")] : [tab("ia", "sk-a")],
  } as TabGroup;
}

/** 主树：win-group → host-tab(layout inner-a) + plain(other) */
function innerTree(withSecond: boolean): LayoutNode {
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "win-group", activeTabId: "host-tab",
      tabs: [
        { id: "host-tab", panelId: "host", title: "Host", layout: innerGroup(withSecond) as unknown as LayoutNode } as unknown as TabInstance,
        tab("plain", "other"),
      ],
    }],
  } as LayoutNode;
}

const innerTabs = () => findGroup(getTree(), "inner-a")!.tabs.map((t) => t.id);
const warns = () => getStatusMessages().filter((m) => m.level === "warn");
const itemOf = (menu: Array<{ label?: string; disabled?: boolean; action?: () => void }>, label: string) =>
  menu.find((m) => m.label === label);

beforeEach(() => {
  resetLayout();
  ensurePanels();
  clearStatusMessages();
  setNativeWindowCloserForTest(() => Promise.resolve());
  setTree({ type: "group", id: "main-group", tabs: [], activeTabId: null });
});

afterEach(() => {
  for (const fp of [...getFloatingPanels()]) removeFloatingPanel(fp.id);
  for (const tw of [...getTauriWindows()]) removeTauriWindow(tw.label);
  setNativeWindowCloserForTest(null);
});

// ════════════════════════════════════════════════════════════════════════
//  票 95 — 内层最后标签：菜单项全 disabled + action 兜底不再复制
// ════════════════════════════════════════════════════════════════════════

describe("票 95 — 内层最后标签（inner-a 只有 ia）", () => {
  it("前置：isLastInnerTab('inner-a','ia') === true", () => {
    setTree(innerTree(false));
    expect(isLastInnerTab("inner-a", "ia")).toBe(true);
  });

  it("buildTabMenu('inner-a', ia)：浮动标签 / 在新窗口打开 / 关闭标签 / 浮到本标签内 全 disabled === true", () => {
    setTree(innerTree(false));
    const ia = findGroup(getTree(), "inner-a")!.tabs[0];
    const menu = buildTabMenu("inner-a", ia);
    expect(itemOf(menu as any, "浮动标签")?.disabled).toBe(true);
    expect(itemOf(menu as any, "在新窗口打开")?.disabled).toBe(true);
    expect(itemOf(menu as any, "关闭标签")?.disabled).toBe(true);
    expect(itemOf(menu as any, "浮到本标签内")?.disabled).toBe(true);
  });

  it("直接调「浮动标签」action → floatingPanels 0、inner-a 仍 ['ia']、warn 1", () => {
    setTree(innerTree(false));
    const ia = findGroup(getTree(), "inner-a")!.tabs[0];
    const item = itemOf(buildTabMenu("inner-a", ia) as any, "浮动标签");
    item?.action?.();
    expect(getFloatingPanels().length).toBe(0);
    expect(innerTabs()).toEqual(["ia"]);
    expect(warns().length).toBe(1);
  });

  it("直接调「在新窗口打开」action → tauriWindows 0、inner-a 仍 ['ia']、warn 1", () => {
    setTree(innerTree(false));
    const ia = findGroup(getTree(), "inner-a")!.tabs[0];
    const item = itemOf(buildTabMenu("inner-a", ia) as any, "在新窗口打开");
    item?.action?.();
    expect(getTauriWindows().length).toBe(0);
    expect(innerTabs()).toEqual(["ia"]);
    expect(warns().length).toBe(1);
  });

  it("buildChipMoreMenu 的「在新窗口打开」disabled === true；直接调 action → tauriWindows 0、warn 1", () => {
    setTree(innerTree(false));
    const ia = findGroup(getTree(), "inner-a")!.tabs[0];
    const more = buildChipMoreMenu({ groupId: "inner-a", dragTab: ia, isPinned: false });
    const item = itemOf(more as any, "在新窗口打开");
    expect(item?.disabled).toBe(true);
    item?.action?.();
    expect(getTauriWindows().length).toBe(0);
    expect(innerTabs()).toEqual(["ia"]);
    expect(warns().length).toBe(1);
  });
});

// ════════════════════════════════════════════════════════════════════════
//  对照（不回归）：内层 2 标签 → 两项启用、动作照常生效
// ════════════════════════════════════════════════════════════════════════

describe("票 95 — 对照：内层 2 标签（inner-a[ia, ib]）不误拦", () => {
  it("前置：isLastInnerTab('inner-a','ia') === false；菜单两项 disabled 为 falsy", () => {
    setTree(innerTree(true));
    expect(isLastInnerTab("inner-a", "ia")).toBe(false);
    const ia = findGroup(getTree(), "inner-a")!.tabs[0];
    const menu = buildTabMenu("inner-a", ia);
    expect(itemOf(menu as any, "浮动标签")?.disabled).toBeFalsy();
    expect(itemOf(menu as any, "在新窗口打开")?.disabled).toBeFalsy();
  });

  it("调「浮动标签」→ floatingPanels +1、inner-a 少 ia；warn 0", () => {
    setTree(innerTree(true));
    const ia = findGroup(getTree(), "inner-a")!.tabs[0];
    itemOf(buildTabMenu("inner-a", ia) as any, "浮动标签")?.action?.();
    expect(getFloatingPanels().length).toBe(1);
    expect(innerTabs()).toEqual(["ib"]);
    expect(warns().length).toBe(0);
  });

  it("调「在新窗口打开」→ tauriWindows +1、inner-a 少 ia；warn 0", () => {
    setTree(innerTree(true));
    const ia = findGroup(getTree(), "inner-a")!.tabs[0];
    itemOf(buildTabMenu("inner-a", ia) as any, "在新窗口打开")?.action?.();
    expect(getTauriWindows().length).toBe(1);
    expect(innerTabs()).toEqual(["ib"]);
    expect(warns().length).toBe(0);
  });

  it("buildChipMoreMenu 的「在新窗口打开」（内层 2 标签）→ disabled 为 falsy、tauriWindows +1、inner-a 少 ia", () => {
    setTree(innerTree(true));
    const ia = findGroup(getTree(), "inner-a")!.tabs[0];
    const item = itemOf(buildChipMoreMenu({ groupId: "inner-a", dragTab: ia, isPinned: false }) as any, "在新窗口打开");
    expect(item?.disabled).toBeFalsy();
    item?.action?.();
    expect(getTauriWindows().length).toBe(1);
    expect(innerTabs()).toEqual(["ib"]);
    expect(warns().length).toBe(0);
  });
});

// ════════════════════════════════════════════════════════════════════════
//  对照（不回归）：外层标签菜单不变
// ════════════════════════════════════════════════════════════════════════

describe("票 95 — 对照：外层标签（win-group 的 host-tab / plain）菜单 disabled 不变", () => {
  it("host-tab（外层带 layout）：「浮动标签」「关闭标签」不 disabled；「浮到本标签内」不出现", () => {
    setTree(innerTree(false));
    const host = findGroup(getTree(), "win-group")!.tabs.find((t) => t.id === "host-tab")!;
    const menu = buildTabMenu("win-group", host);
    expect(itemOf(menu as any, "浮到本标签内")).toBeUndefined();
    expect(itemOf(menu as any, "浮动标签")?.disabled).toBeFalsy();
    expect(itemOf(menu as any, "关闭标签")?.disabled).toBeFalsy();
    expect(itemOf(menu as any, "在新窗口打开")?.disabled).toBeFalsy();
  });

  it("plain（外层普通标签）：「浮动标签」「在新窗口打开」「关闭标签」不 disabled", () => {
    setTree(innerTree(false));
    const plain = findGroup(getTree(), "win-group")!.tabs.find((t) => t.id === "plain")!;
    const menu = buildTabMenu("win-group", plain);
    expect(itemOf(menu as any, "浮动标签")?.disabled).toBeFalsy();
    expect(itemOf(menu as any, "在新窗口打开")?.disabled).toBeFalsy();
    expect(itemOf(menu as any, "关闭标签")?.disabled).toBeFalsy();
  });

  it("buildChipMoreMenu（外层组 win-group，dragTab host-tab）：「在新窗口打开」不 disabled", () => {
    setTree(innerTree(false));
    const host = findGroup(getTree(), "win-group")!.tabs.find((t) => t.id === "host-tab")!;
    const item = itemOf(buildChipMoreMenu({ groupId: "win-group", dragTab: host, isPinned: false }) as any, "在新窗口打开");
    expect(item?.disabled).toBeFalsy();
  });
});
