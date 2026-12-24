// ── Batch 48（2026-12-24）— 票 93：嵌套内部浮窗里直命中标签关闭后，摘空的内层浮窗不删 ──
//
// 形状（Batch 41 / 票 84-85 的嵌套浮窗形状）：
//   outer-g → host-tab.floats[fg-1] → fg-1-group → ft-host.floats[nfg-1 → nfg-1-group[nt1(sk-c), nt2(sk-d)]]
//                                                → ft-other(ft-other-p)
//
// 根因：`findPanelLocation("sk-c")`（直命中内层浮窗 `nfg-1` 的 group 的标签 `nt1`）返回
//   `{ groupId:"nfg-1-group", tabId:"nt1", outerTabId:"ft-host", outerGroupId:"fg-1-group",
//      tabFloatId:"nfg-1", floatHostTabId:"host-tab", floatHostGroupId:"outer-g" }`
//   —— 带 `floatHostTabId`（来自更外一层 `host-tab` 的 floats 分支）→ `closeTabFloatPanel` 走
//   「票 49 内层 layout 组」分支：只 `removeTab(innerGroupId, loc.tabId)`，摘空后没有像普通分支
//   （`removeTabFromFloatGroup` 摘空 → `removeTabFloat`）那样删掉浮动窗口本身 →
//   `ft-host.floats = [{ id:"nfg-1", tabs:[], visibility:"hidden" }]` 残留（TabFloatsLayer 仍挂
//   空白 `FloatingPanelView`）。
//   单层对照 `outer-g → host-tab.floats[fg-1 → fg-1-group[ft-other, ft-two]]` 关完两个 → `host.floats` 0。
//
// 票 93「验收」清单：
//   - 嵌套 shape：`findPanelLocation("sk-c")` 的 `tabFloatId === "nfg-1"`、`outerTabId === "ft-host"`、
//     `floatHostTabId === "host-tab"`；
//   - close nt1 → `nfg-1-group.tabs = ["nt2"]`、`ft-host.floats` 仍 1 个（含 nfg-1）；
//   - 再 close nt2 → `ft-host.floats` 为 undefined / 0 个；`fg-1-group` 仍 `["ft-host","ft-other"]`；
//   - 单层对照关完 → `host.floats` 0（不回归）；
//   - `togglePanelInTree("sk-c")` 同路径：全关后 `ft-host.floats` 0；
//   - `collectIconChoices` 不再列空浮窗内的 nt 面板（`iconChoices` 认 floats）。
//
// 说明：面板标题按 registry 取（`panelMetaOf` → `getPanel(panelId).title`）：
//   `sk-c` → "SK-C-T"、`sk-d` → "SK-D-T"...

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  resetLayout, getTree, setTree, findGroup, findPanelLocation, closePanelLocation,
  togglePanelInTree, isPanelOpenInTree, serializeLayout,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";
import { clearStatusMessages } from "./statusMsgStore";
import { collectIconChoices } from "../components/iconChoices";
import type { IconSpec, LayoutNode, TabGroup, TabInstance, TabFloatingWindow } from "../types/layout";

// 测试环境没有 __TAURI_INTERNALS__：invoke 会 reject 并打噪声 → mock 成永不 settle 的 Promise。
vi.mock("@tauri-apps/api/core", () => ({
  invoke: () => new Promise(() => {}),
}));

function ensurePanels() {
  const defs: Array<[string, string, IconSpec]> = [
    ["host", "HostT", "svg:icon-host"],
    ["sk-c", "SK-C-T", "svg:icon-c"],
    ["sk-d", "SK-D-T", "svg:icon-d"],
    ["other", "OtherT", "default"],
    ["ft-host-p", "FT Host T", "default"],
    ["ft-other-p", "FT Other T", "default"],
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

/** Batch 41 shape：outer-g → host-tab.floats[fg-1] → fg-1-group → ft-host.floats[nfg-1 → nfg-1-group[nt1, nt2]] , ft-other */
function nestedFloatTree(): LayoutNode {
  const nfg: TabFloatingWindow = {
    type: "floating", id: "nfg-1", x: 12, y: 14, width: 220, height: 160, zIndex: 10,
    group: { type: "group", id: "nfg-1-group", activeTabId: "nt1",
      tabs: [tab("nt1", "sk-c"), tab("nt2", "sk-d")] },
  };
  const fg: TabFloatingWindow = {
    type: "floating", id: "fg-1", x: 30, y: 40, width: 300, height: 200, zIndex: 10,
    group: { type: "group", id: "fg-1-group", activeTabId: "ft-host",
      tabs: [
        { id: "ft-host", panelId: "ft-host-p", title: "FT Host", floats: [nfg] } as unknown as TabInstance,
        tab("ft-other", "ft-other-p"),
      ] },
  };
  return { type: "split", id: "root", direction: "horizontal", sizes: [100], children: [
    { type: "group", id: "outer-g", activeTabId: "host-tab", tabs: [
      { id: "host-tab", panelId: "host", title: "Host", floats: [fg] } as unknown as TabInstance,
      tab("plain", "other"),
    ] },
  ] } as LayoutNode;
}

/** 单层对照：outer-g → host-tab.floats[fg-1 → fg-1-group[ft-other, ft-two]] */
function singleLayerFloatTree(): LayoutNode {
  const fg: TabFloatingWindow = {
    type: "floating", id: "fg-1", x: 30, y: 40, width: 300, height: 200, zIndex: 10,
    group: { type: "group", id: "fg-1-group", activeTabId: "ft-other",
      tabs: [tab("ft-other", "ft-other-p"), tab("ft-two", "sk-d")] },
  };
  return { type: "split", id: "root", direction: "horizontal", sizes: [100], children: [
    { type: "group", id: "outer-g", activeTabId: "host-tab", tabs: [
      { id: "host-tab", panelId: "host", title: "Host", floats: [fg] } as unknown as TabInstance,
    ] },
  ] } as LayoutNode;
}

function hostTab() {
  return findGroup(getTree(), "outer-g")!.tabs.find((t) => t.id === "host-tab")!;
}
function fgGroup(): TabGroup | undefined {
  const host = hostTab();
  return host.floats?.[0]?.group as TabGroup | undefined;
}
function ftHostTab() {
  return fgGroup()?.tabs.find((t) => t.id === "ft-host");
}
function innerFloatGroup(): TabGroup | undefined {
  return ftHostTab()?.floats?.[0]?.group as TabGroup | undefined;
}

beforeEach(() => {
  resetLayout();
  ensurePanels();
  clearStatusMessages();
  setTree({ type: "group", id: "main-group", tabs: [], activeTabId: null });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("Batch 48 / 票 93 — 嵌套内部浮窗里直命中标签关闭", () => {
  it("T1：嵌套 shape 的 findPanelLocation 字段（tabFloatId=nfg-1 / outerTabId=ft-host / floatHostTabId=host-tab）", () => {
    setTree(nestedFloatTree());
    const loc = findPanelLocation("sk-c");
    expect(loc).not.toBeNull();
    expect(loc!.where).toBe("tree");
    if (loc!.where !== "tree") return;
    expect(loc!.groupId).toBe("nfg-1-group");
    expect(loc!.tabId).toBe("nt1");
    expect(loc!.tabFloatId).toBe("nfg-1");
    expect(loc!.outerTabId).toBe("ft-host");
    expect(loc!.outerGroupId).toBe("fg-1-group");
    expect(loc!.floatHostTabId).toBe("host-tab");
    expect(loc!.floatHostGroupId).toBe("outer-g");
  });

  it("T2：close nt1 → nfg-1-group 剩 [nt2]，ft-host.floats 仍 1 个（含 nfg-1）", () => {
    setTree(nestedFloatTree());
    closePanelLocation(findPanelLocation("sk-c")!);
    expect(innerFloatGroup()!.tabs.map((t) => t.id)).toEqual(["nt2"]);
    expect(ftHostTab()!.floats).toHaveLength(1);
    expect(ftHostTab()!.floats![0].id).toBe("nfg-1");
  });

  it("T3：再 close nt2 → ft-host.floats 为 undefined/0 个（不再残留空 float），外层 fg-1-group 仍 [ft-host, ft-other]", () => {
    setTree(nestedFloatTree());
    closePanelLocation(findPanelLocation("sk-c")!);
    closePanelLocation(findPanelLocation("sk-d")!);
    expect(ftHostTab()!.floats ?? []).toHaveLength(0);
    expect(ftHostTab()!.floats).toBeUndefined();
    // 外层浮窗不动
    expect(fgGroup()!.tabs.map((t) => t.id)).toEqual(["ft-host", "ft-other"]);
    // 外层 fg-1 仍在 host-tab.floats 里
    expect(hostTab().floats).toHaveLength(1);
    expect(hostTab().floats![0].group.tabs?.length).toBe(2);
    // 两面板都已关闭、序列化里不再有 nfg-1
    expect(isPanelOpenInTree("sk-c")).toBe(false);
    expect(isPanelOpenInTree("sk-d")).toBe(false);
    expect(JSON.stringify(serializeLayout())).not.toContain("nfg-1");
  });

  it("C1：单层对照关完两个 → host.floats 0（不回归）", () => {
    setTree(singleLayerFloatTree());
    closePanelLocation(findPanelLocation("ft-other-p")!);
    closePanelLocation(findPanelLocation("sk-d")!);
    expect(hostTab().floats ?? []).toHaveLength(0);
    expect(hostTab().floats).toBeUndefined();
  });

  it("C2：togglePanelInTree 同路径：全关后 ft-host.floats 0", () => {
    setTree(nestedFloatTree());
    expect(togglePanelInTree("sk-c")).toBe(true);
    expect(innerFloatGroup()!.tabs.map((t) => t.id)).toEqual(["nt2"]);
    expect(togglePanelInTree("sk-d")).toBe(true);
    expect(ftHostTab()!.floats ?? []).toHaveLength(0);
    expect(ftHostTab()!.floats).toBeUndefined();
    expect(fgGroup()!.tabs.map((t) => t.id)).toEqual(["ft-host", "ft-other"]);
  });

  it("C3：collectIconChoices 不再列空浮窗内的 nt 面板（关前列、关后不列）", () => {
    // 单层 shape（图标去重：host 的 "default" 会盖掉 ft-host-p 的 "default" —— 用不同图标）。
    const fg: TabFloatingWindow = {
      type: "floating", id: "fg-1", x: 30, y: 40, width: 300, height: 200, zIndex: 10,
      group: { type: "group", id: "fg-1-group", activeTabId: "ft-other",
        tabs: [tab("ft-other", "ft-other-p"), tab("ft-two", "sk-d")] },
    };
    setTree({ type: "split", id: "root", direction: "horizontal", sizes: [100], children: [
      { type: "group", id: "outer-g", activeTabId: "host-tab", tabs: [
        { id: "host-tab", panelId: "host", title: "Host", floats: [fg] } as unknown as TabInstance,
      ] },
    ] } as LayoutNode);
    const before = collectIconChoices(hostTab()).inner.map((c) => c.label);
    expect(before).toContain("SK-D-T");
    closePanelLocation(findPanelLocation("ft-other-p")!);
    closePanelLocation(findPanelLocation("sk-d")!);
    const after = collectIconChoices(hostTab()).inner.map((c) => c.label);
    expect(after).not.toContain("SK-D-T");
    expect(after).toHaveLength(0);
  });
});