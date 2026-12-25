// ── Batch 55（2026-12-24）— 票 100：布局胶囊「更多」菜单「关闭标签」对内部布局最后标签未 disabled ──
//
// 形状：
//   win-group → host-tab(layout: inner-a[ia(sk-a) sole]) + plain(other)
//   `isLastInnerTab("inner-a", "ia") === true`。
//
// 根因：`buildChipMoreMenu({ groupId:"inner-a", dragTab:ia, isPinned:false })` 的「关闭标签」
//   disabled 只判 `!dragTab || (isPinned && !!singleTab)` → 启用；点击 → `removeTab` 被
//   `isLastInnerTab` 拦（warn 1、标签仍在、无复制），但同菜单「在新窗口打开」（Batch 50）
//   与 `buildTabMenu` 的「关闭标签」（Batch 44/票 89）都已 disabled —— 两条菜单不一致。
//
// 票 100「验收」清单：
//   - 形状 `inner-a[ia(sk-a) sole]`：`buildChipMoreMenu`「关闭标签」`disabled === true`；
//     直接调 action → `inner-a.tabs` 仍 `["ia"]`、warn 1 条；
//   - 对照：`inner-a[ia, ib]` 2 标签 → chip 菜单「关闭标签」`disabled` falsy → action →
//     `inner-a.tabs` 少一个（不回归）；
//   - 对照：pinned 单标签（`isPinned && !!singleTab`）chips 菜单「关闭标签」仍 disabled；
//   - 对照：`isLastInnerTab("inner-a","ia")===false` 时（外层标签）chip 菜单「关闭标签」不变。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  resetLayout, setTree, getTree, findGroup, isLastInnerTab,
  getFloatingPanels, getTauriWindows, removeFloatingPanel, removeTauriWindow,
  setNativeWindowCloserForTest,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";
import { clearStatusMessages, getStatusMessages } from "./statusMsgStore";
import { buildChipMoreMenu, buildTabMenu } from "../components/LayoutRenderer";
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
//  票 100 — 内层最后标签：chip 菜单「关闭标签」disabled + action 兜底
// ════════════════════════════════════════════════════════════════════════

describe("票 100 — 内层最后标签（inner-a 只有 ia）", () => {
  it("前置：isLastInnerTab('inner-a','ia') === true", () => {
    setTree(innerTree(false));
    expect(isLastInnerTab("inner-a", "ia")).toBe(true);
  });

  it("buildChipMoreMenu 的「关闭标签」disabled === true", () => {
    setTree(innerTree(false));
    const ia = findGroup(getTree(), "inner-a")!.tabs[0];
    const more = buildChipMoreMenu({ groupId: "inner-a", dragTab: ia, isPinned: false });
    expect(itemOf(more as any, "关闭标签")?.disabled).toBe(true);
  });

  it("直接调 chip 菜单「关闭标签」action → inner-a 仍 ['ia']、warn 1 条（lastInnerTabBlocked）", () => {
    setTree(innerTree(false));
    const ia = findGroup(getTree(), "inner-a")!.tabs[0];
    const item = itemOf(buildChipMoreMenu({ groupId: "inner-a", dragTab: ia, isPinned: false }) as any, "关闭标签");
    item?.action?.();
    expect(innerTabs()).toEqual(["ia"]);
    expect(warns().length).toBe(1);
  });

  it("一致性：buildTabMenu('inner-a', ia) 的「关闭标签」同样 disabled === true", () => {
    setTree(innerTree(false));
    const ia = findGroup(getTree(), "inner-a")!.tabs[0];
    const menu = buildTabMenu("inner-a", ia);
    expect(itemOf(menu as any, "关闭标签")?.disabled).toBe(true);
  });
});

// ════════════════════════════════════════════════════════════════════════
//  对照（不回归）：内层 2 标签 → 启用、action 照常关掉
// ════════════════════════════════════════════════════════════════════════

describe("票 100 — 对照：内层 2 标签（inner-a[ia, ib]）不误拦", () => {
  it("前置：isLastInnerTab('inner-a','ia') === false；chip 菜单「关闭标签」disabled 为 falsy", () => {
    setTree(innerTree(true));
    expect(isLastInnerTab("inner-a", "ia")).toBe(false);
    const ia = findGroup(getTree(), "inner-a")!.tabs[0];
    const item = itemOf(buildChipMoreMenu({ groupId: "inner-a", dragTab: ia, isPinned: false }) as any, "关闭标签");
    expect(item?.disabled).toBeFalsy();
  });

  it("调 chip 菜单「关闭标签」→ inner-a 少 ia、剩 ['ib']；warn 0", () => {
    setTree(innerTree(true));
    const ia = findGroup(getTree(), "inner-a")!.tabs[0];
    itemOf(buildChipMoreMenu({ groupId: "inner-a", dragTab: ia, isPinned: false }) as any, "关闭标签")?.action?.();
    expect(innerTabs()).toEqual(["ib"]);
    expect(warns().length).toBe(0);
  });
});

// ════════════════════════════════════════════════════════════════════════
//  对照（不回归）：pinned 单标签 → 既有判据保留
// ════════════════════════════════════════════════════════════════════════

describe("票 100 — 对照：pinned 单标签", () => {
  it("isPinned && !!singleTab → chip 菜单「关闭标签」仍 disabled === true（外层组）", () => {
    setTree(innerTree(false));
    const host = findGroup(getTree(), "win-group")!.tabs.find((t) => t.id === "host-tab")!;
    const item = itemOf(
      buildChipMoreMenu({ groupId: "win-group", dragTab: host, isPinned: true, singleTab: host }) as any,
      "关闭标签",
    );
    expect(item?.disabled).toBe(true);
  });

  it("isPinned 但无 singleTab（多标签组）→「关闭标签」不因 pinned 而 disabled", () => {
    const multi: LayoutNode = {
      type: "group", id: "win-group", activeTabId: "host-tab",
      tabs: [tab("host-tab", "host"), tab("plain", "other")],
    } as unknown as LayoutNode;
    setTree(multi);
    const host = findGroup(getTree(), "win-group")!.tabs.find((t) => t.id === "host-tab")!;
    const item = itemOf(
      buildChipMoreMenu({ groupId: "win-group", dragTab: host, isPinned: true }) as any,
      "关闭标签",
    );
    expect(item?.disabled).toBeFalsy();
  });
});

// ════════════════════════════════════════════════════════════════════════
//  对照（不回归）：isLastInnerTab === false 的外层标签 → chip 菜单不变
// ════════════════════════════════════════════════════════════════════════

describe("票 100 — 对照：外层标签（win-group 的 host-tab / plain）chip 菜单「关闭标签」不变", () => {
  it("isLastInnerTab('win-group','host-tab') === false；「关闭标签」disabled 为 falsy", () => {
    setTree(innerTree(false));
    expect(isLastInnerTab("win-group", "host-tab")).toBe(false);
    const host = findGroup(getTree(), "win-group")!.tabs.find((t) => t.id === "host-tab")!;
    const item = itemOf(buildChipMoreMenu({ groupId: "win-group", dragTab: host, isPinned: false }) as any, "关闭标签");
    expect(item?.disabled).toBeFalsy();
  });

  it("plain（外层普通标签）chip 菜单「关闭标签」disabled 为 falsy；action 照常关掉", () => {
    setTree(innerTree(false));
    const plain = findGroup(getTree(), "win-group")!.tabs.find((t) => t.id === "plain")!;
    const item = itemOf(buildChipMoreMenu({ groupId: "win-group", dragTab: plain, isPinned: false }) as any, "关闭标签");
    expect(item?.disabled).toBeFalsy();
    item?.action?.();
    expect(findGroup(getTree(), "win-group")!.tabs.map((t) => t.id)).toEqual(["host-tab"]);
    expect(warns().length).toBe(0);
  });
});
