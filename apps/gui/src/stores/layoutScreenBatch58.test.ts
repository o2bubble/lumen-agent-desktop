// ── Batch 58（2026-12-24）— 票 103：dissolveCompoundGroup 解散带 tab.floats 的复合标签时静默丢 floats ──
//
// 形状（探针实测）：
//   win-group → comp(panelId:"", children:[ca(sk-a), cb(sk-b)], activeChildId:"ca",
//                    floats:[fg-1 → fg-1-group[ft1(sk-c)]])
//   `findPanelLocation("sk-c")` → `{ where:"tree", groupId:"fg-1-group", tabId:"ft1",
//     outerTabId:"comp", outerGroupId:"win-group", tabFloatId:"fg-1" }`。
//
// 根因：`dissolveCompoundGroup`（layoutStore.ts 约 3869）用
//   `singles = comp.children.map(...)` 新建标签替换 `comp`，只复制 children 的 panelId/title/icon
//   —— `comp.floats` 没搬 → 解散后 `fg-1`/`ft1` 静默消失、`findPanelLocation("sk-c")` 变 null。
//   修复：`let singles` + 在 `tabs.splice(idx, 1, ...singles)` 之前，若 `comp.floats?.length`
//   就把 `comp.floats` 搬到 `newActiveId` 对应的 single 上（找不到用 idx 0）。
//
// 票 103「验收」清单：
//   - T1 活动 ca：`dissolveCompoundGroup("win-group","comp")` → 2 个 single；
//     newActiveId 那个 single `floats` 1 个（fg-1）、另一个 0；
//     `findPanelLocation("sk-c")` 仍存在（`tabFloatId === "fg-1"`，`outerTabId` = 该 single id）；
//     `fg-1-group.tabs` 仍 `["ft1"]`；
//   - T2 活动子项不是第一个（activeChildId:"cb"）→ floats 搬到 cb 对应的 single 上（不是 ca）；
//   - C1 对照：无 floats 复合解散 → 行为不变（不回归）；
//   - C2 对照：`dissolveTabLayout` 对带 floats 的单标签「解散内部布局」仍保留 floats（票 70 已锁）；
//   - C3 对照：`createFloatingFromTab` / `createTauriWindowFromTab` 克隆带 floats 的标签仍保留 floats。
//
// 说明：面板标题按 registry 取（`panelMetaOf` → `getPanel(panelId).title`）：
//   `host` → "HostT"、`sk-a` → "SK-A-T"、`sk-b` → "SK-B-T"、`sk-c` → "SK-C-T"、`other` → "OtherT"。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  resetLayout, getTree, setTree, findGroup, dissolveCompoundGroup, dissolveTabLayout,
  findPanelLocation, createFloatingFromTab, createTauriWindowFromTab,
  getFloatingPanels, removeFloatingPanel, getTauriWindows, removeTauriWindow,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";
import { clearStatusMessages } from "./statusMsgStore";
import type { IconSpec, LayoutNode, TabGroup, TabFloatingWindow, TabInstance } from "../types/layout";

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

/** comp 自带的 floats：fg-1 → fg-1-group[ft1(sk-c)]（票 103 实测形状）。 */
function compFloats(): TabFloatingWindow[] {
  return [{
    type: "floating", id: "fg-1", x: 20, y: 30, width: 300, height: 200, zIndex: 10,
    group: {
      type: "group", id: "fg-1-group", activeTabId: "ft1",
      tabs: [tab("ft1", "sk-c", "SK-C-T")],
    } as unknown as TabGroup,
  }] as unknown as TabFloatingWindow[];
}

/** 复合标签 comp（children ca(sk-a)/cb(sk-b)，activeChildId 可指定，可带 floats）。 */
function compTab(activeChildId: string, withFloats: boolean): TabInstance {
  const comp: TabInstance = {
    id: "comp", panelId: "", title: "SK-A-T",
    children: [
      tab("ca", "sk-a", "SK-A-T"),
      tab("cb", "sk-b", "SK-B-T"),
    ],
    activeChildId,
  } as unknown as TabInstance;
  if (withFloats) (comp as unknown as { floats?: TabFloatingWindow[] }).floats = compFloats();
  return comp;
}

/** 主树：win-group → comp + plain(other)。 */
function compoundTree(activeChildId: string, withFloats: boolean): LayoutNode {
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "win-group", activeTabId: "comp",
      tabs: [compTab(activeChildId, withFloats), tab("plain", "other", "OtherT")],
    }],
  } as unknown as LayoutNode;
}

const winTabs = () => findGroup(getTree(), "win-group")!.tabs;
const singleOf = (panelId: string) => winTabs().find((t) => t.panelId === panelId)!;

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

// ════════════════════════════════════════════════════════════════════════
//  票 103 — T1 活动 ca：dissolveCompoundGroup → floats 搬到活动 single
// ════════════════════════════════════════════════════════════════════════

describe("票 103 — T1 活动 ca：dissolveCompoundGroup('win-group','comp') → 活动 single 带 floats、loc 仍命中 fg-1", () => {
  it("2 个 single；newActiveId 那个 single floats 1 个（fg-1）、另一个 0；findPanelLocation('sk-c') 仍存在且 tabFloatId==='fg-1'；fg-1-group.tabs 仍 ['ft1']", () => {
    setTree(compoundTree("ca", true));

    // 前置：comp 还活着，floats 可定位
    const before = findPanelLocation("sk-c");
    expect(before?.tabFloatId).toBe("fg-1");
    expect(before?.tabId).toBe("ft1");

    dissolveCompoundGroup("win-group", "comp");

    // comp 被拆成两个 single（+ 原有 plain）
    const singles = winTabs().filter((t) => t.panelId === "sk-a" || t.panelId === "sk-b");
    expect(singles).toHaveLength(2);
    expect(winTabs().map((t) => t.panelId)).toEqual(["sk-a", "sk-b", "other"]);

    // 活动标签（win-group.activeTabId）是 newActiveId，且它带 floats 1 个（fg-1）
    const activeId = findGroup(getTree(), "win-group")!.activeTabId!;
    const activeSingle = winTabs().find((t) => t.id === activeId)!;
    expect(activeSingle.panelId).toBe("sk-a"); // 活动子项 ca → sk-a
    expect(activeSingle.floats).toHaveLength(1);
    expect(activeSingle.floats![0].id).toBe("fg-1");

    // 另一个 single 不带 floats（或 0 个）
    const otherSingle = winTabs().find((t) => t.panelId === "sk-b")!;
    expect(otherSingle.floats?.length ?? 0).toBe(0);

    // 面板 sk-c 仍可定位，且外层宿主是活动 single
    const loc = findPanelLocation("sk-c");
    expect(loc).not.toBeNull();
    expect(loc!.where).toBe("tree");
    expect(loc!.tabFloatId).toBe("fg-1");
    expect(loc!.tabId).toBe("ft1");
    expect(loc!.outerTabId).toBe(activeSingle.id);

    // floats 里的 group 原样保留
    expect(findGroup(getTree(), "fg-1-group")?.tabs.map((t) => t.id)).toEqual(["ft1"]);
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 103 — T2 活动子项不是第一个（activeChildId:"cb"）→ floats 搬到 cb single
// ════════════════════════════════════════════════════════════════════════

describe("票 103 — T2 活动 cb：dissolveCompoundGroup → floats 搬到 cb 的 single 上（不是 ca）", () => {
  it("activeSingle.panelId==='sk-b' 且带 floats 1 个（fg-1）；ca 的 single 不带 floats；loc.outerTabId === cb single id", () => {
    setTree(compoundTree("cb", true));

    dissolveCompoundGroup("win-group", "comp");

    const activeId = findGroup(getTree(), "win-group")!.activeTabId!;
    const activeSingle = winTabs().find((t) => t.id === activeId)!;
    expect(activeSingle.panelId).toBe("sk-b");
    expect(activeSingle.floats).toHaveLength(1);
    expect(activeSingle.floats![0].id).toBe("fg-1");

    const caSingle = winTabs().find((t) => t.panelId === "sk-a")!;
    expect(caSingle.floats?.length ?? 0).toBe(0);

    const loc = findPanelLocation("sk-c");
    expect(loc).not.toBeNull();
    expect(loc!.tabFloatId).toBe("fg-1");
    expect(loc!.tabId).toBe("ft1");
    expect(loc!.outerTabId).toBe(activeSingle.id);
    expect(findGroup(getTree(), "fg-1-group")?.tabs.map((t) => t.id)).toEqual(["ft1"]);
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 103 — C1 对照（不回归）：无 floats 复合解散 → 行为不变
// ════════════════════════════════════════════════════════════════════════

describe("票 103 — C1 对照：无 floats 复合解散 → 行为不变", () => {
  it("win-group 3 个标签（sk-a/sk-b/other）；所有 single 无 floats；sk-c 本来就不存在（loc null）", () => {
    setTree(compoundTree("ca", false));
    expect(findPanelLocation("sk-c")).toBeNull();

    dissolveCompoundGroup("win-group", "comp");

    expect(winTabs().map((t) => t.panelId)).toEqual(["sk-a", "sk-b", "other"]);
    for (const t of winTabs()) expect(t.floats?.length ?? 0).toBe(0);
    const activeId = findGroup(getTree(), "win-group")!.activeTabId!;
    expect(winTabs().find((t) => t.id === activeId)!.panelId).toBe("sk-a");
    expect(findPanelLocation("sk-c")).toBeNull();
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 103 — C2 对照（票 70 已锁）：dissolveTabLayout 对带 floats 的单标签仍保留 floats
// ════════════════════════════════════════════════════════════════════════

describe("票 103 — C2 对照：dissolveTabLayout 解散带 floats 的单标签内部布局 → floats 仍保留（票 70 不回归）", () => {
  it("host-tab(layout inner-a[ia], floats fg-1) → dissolveTabLayout 后 host-tab.floats 仍 1（fg-1）、layout 没了", () => {
    const host: TabInstance = {
      id: "host-tab", panelId: "host", title: "HostT", icon: "svg:icon-host",
      layout: {
        type: "group", id: "inner-a", activeTabId: "ia",
        tabs: [tab("ia", "sk-a", "SK-A-T")],
      } as unknown as LayoutNode,
      floats: compFloats(),
    } as unknown as TabInstance;
    setTree({
      type: "split", id: "root", direction: "horizontal", sizes: [100],
      children: [{ type: "group", id: "win-group", activeTabId: "host-tab", tabs: [host] }],
    } as unknown as LayoutNode);
    expect(findPanelLocation("sk-c")?.tabFloatId).toBe("fg-1");

    const ok = dissolveTabLayout("win-group", "host-tab");
    expect(ok).toBe(true);

    const after = findGroup(getTree(), "win-group")!.tabs.find((t) => t.id === "host-tab")!;
    expect(after.layout).toBeUndefined();
    expect(after.floats).toHaveLength(1);
    expect(after.floats![0].id).toBe("fg-1");
    expect(findPanelLocation("sk-c")?.tabFloatId).toBe("fg-1");
    expect(findGroup(getTree(), "fg-1-group")?.tabs.map((t) => t.id)).toEqual(["ft1"]);
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 103 — C3 对照（既有）：createFloatingFromTab / createTauriWindowFromTab 克隆保留 floats
// ════════════════════════════════════════════════════════════════════════

describe("票 103 — C3 对照：createFloatingFromTab / createTauriWindowFromTab 克隆带 floats 的标签仍保留 floats", () => {
  it("createFloatingFromTab(hostWithFloats) → 浮窗里的克隆标签保留 floats 1（fg-1）", () => {
    const host: TabInstance = {
      id: "host-tab", panelId: "host", title: "HostT", icon: "svg:icon-host",
      floats: compFloats(),
    } as unknown as TabInstance;

    createFloatingFromTab(host);

    expect(getFloatingPanels()).toHaveLength(1);
    const clone = (getFloatingPanels()[0].group as TabGroup).tabs[0];
    expect(clone.floats).toHaveLength(1);
    expect(clone.floats![0].id).toBe("fg-1");
    expect(clone.floats![0].group.id).toBe("fg-1-group");
  });

  it("createTauriWindowFromTab(hostWithFloats) → 原生窗口里的克隆标签保留 floats 1（fg-1）", () => {
    const host: TabInstance = {
      id: "host-tab", panelId: "host", title: "HostT", icon: "svg:icon-host",
      floats: compFloats(),
    } as unknown as TabInstance;

    createTauriWindowFromTab({ ...host, _customLabel: "tw-b58" } as any);

    expect(getTauriWindows()).toHaveLength(1);
    const clone = (getTauriWindows()[0].group as TabGroup).tabs[0];
    expect(clone.floats).toHaveLength(1);
    expect(clone.floats![0].id).toBe("fg-1");
    expect(clone.floats![0].group.id).toBe("fg-1-group");
  });
});
