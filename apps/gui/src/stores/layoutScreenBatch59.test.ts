// ── Batch 59（2026-12-24）— 票 104：mergeIntoTab 绕过内部布局「最后标签」保护 ──
//
// 形状（探针 __b59_probe.test.ts 实测）：
//   win-group → host-tab(layout inner-a[ia(sk-a) sole]) + plain(other)
//   `isLastInnerTab("inner-a","ia") === true`
//
// 根因：`mergeIntoTab`（layoutStore.ts 约 3820）自己从源组 filter 摘标签
//   （`mapGroupAcrossRoots(sourceGroupId, … filter …)`），不走 `removeTab` →
//   `removeTab` 开头的 `isLastInnerTab` 保护完全绕开：
//   `mergeIntoTab("win-group","plain","inner-a","ia")` → `inner-a = { tabs: [] }`（无 warn）、
//   `plain.children = ["other", "sk-a"]`。
//   同样：`mergeIntoTab("inner-b","ib","inner-a","ia")`（同一内部 layout 的两组之间合并）
//   → spread 根 split 下 inner-a 空、无 hideGroup。
//
// 票 104「验收」清单（5 条）：
//   - T1 形状 `win-group → host-tab(layout inner-a[ia(sk-a) sole]) + plain(other)`：
//     `mergeIntoTab("win-group","plain","inner-a","ia")` → 树不变（`inner-a.tabs` 仍 `["ia"]`、
//     `plain` 无 children）；warn 1 条（`layout.lastInnerTabBlocked`）；
//   - T2 同形状 inner layout 在 split 下两组合并：`inner-split[inner-a[ia(sk-a) sole], inner-b[ib(sk-b)]]`，
//     `mergeIntoTab("inner-b","ib","inner-a","ia")` → 被拦、`inner-a.tabs` 仍 `["ia"]`、warn 1；
//   - C1 对照：内层组 2 标签 `inner-a[ia, ib]` → `mergeIntoTab("win-group","plain","inner-a","ia")`
//     → 正常：`inner-a.tabs = ["ib"]`、`plain.children` 含 sk-a、warn 0；
//   - C2 对照：外层标签（`isLastInnerTab` 非内层组 → 返回 false）合并进别的标签 → 正常（不回归）；
//   - C3 对照：来源/目标带 layout 或来源带 floats 的既有拒绝（Batch 57）不回归。
//
// 说明：面板标题按 registry 取（`panelMetaOf` → `getPanel(panelId).title`）：
//   `host` → "HostT"、`sk-a` → "SK-A-T"、`sk-b` → "SK-B-T"、`sk-c` → "SK-C-T"、`other` → "OtherT"。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  resetLayout, getTree, setTree, findGroup, mergeIntoTab, findPanelLocation,
  isLastInnerTab, removeTab, getFloatingPanels, removeFloatingPanel, getTauriWindows, removeTauriWindow,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";
import { clearStatusMessages, getStatusMessages } from "./statusMsgStore";
import { t } from "../i18n";
import type { IconSpec, LayoutNode, TabGroup, TabFloatingWindow, TabInstance } from "../types/layout";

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

const warnMessages = () => getStatusMessages().filter((m) => m.level === "warn");
const warnCount = () => warnMessages().length;

/** host-tab 的 layout：单组 inner-a[ia(sk-a) sole]（票 104 探针同形）。 */
function soleInnerLayout(): LayoutNode {
  return {
    type: "group", id: "inner-a", activeTabId: "ia",
    tabs: [tab("ia", "sk-a", "SK-A-T")],
  } as unknown as LayoutNode;
}

/** win-group → host-tab(layout inner-a[ia(sk-a) sole]) + plain(other)。 */
function soleInnerTree(): LayoutNode {
  const host: TabInstance = {
    id: "host-tab", panelId: "host", title: "HostT", icon: "svg:icon-host",
    layout: soleInnerLayout(),
  } as unknown as TabInstance;
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "win-group", activeTabId: "host-tab",
      tabs: [host, tab("plain", "other", "OtherT")],
    } as unknown as TabGroup],
  } as unknown as LayoutNode;
}

/**
 * split 形态的 inner layout，关键是整棵 split 只剩 1 个标签位（这才是 `isLastInnerTab`
 * 判据成立的情形 —— 票 83 的浅计数 `shallowLayoutTabCount(split)` 数的是整棵 split 的
 * 标签数；两个组都非空时为 2，`isLastInnerTab` 返回 false，那是既有语义不受本票约束）。
 * 形状：
 *   inner-split[ inner-a[ia(sk-a) sole], inner-b[](空) ]
 * 真实可达路径：`removeTab("inner-b","ib")` 把 inner-b 摘空（inner-b 变 hidden），
 * 此后 `isLastInnerTab("inner-a","ia") === true`。
 */
function splitSoleInnerTree(): LayoutNode {
  const inner: LayoutNode = {
    type: "split", id: "inner-split", direction: "horizontal", sizes: [50, 50],
    children: [
      { type: "group", id: "inner-a", activeTabId: "ia", tabs: [tab("ia", "sk-a", "SK-A-T")] },
      { type: "group", id: "inner-b", activeTabId: null, tabs: [] },
    ],
  } as unknown as LayoutNode;
  const host: TabInstance = {
    id: "host-tab", panelId: "host", title: "HostT", icon: "svg:icon-host",
    layout: inner,
  } as unknown as TabInstance;
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "win-group", activeTabId: "host-tab",
      tabs: [host, tab("plain", "other", "OtherT")],
    } as unknown as TabGroup],
  } as unknown as LayoutNode;
}

/** 同款但两个组都非空：inner-split[inner-a[ia sole], inner-b[ib]]（用于走 removeTab 摘空路径）。 */
function splitSoleInnerTreeWithTwoGroups(): LayoutNode {
  const inner: LayoutNode = {
    type: "split", id: "inner-split", direction: "horizontal", sizes: [50, 50],
    children: [
      { type: "group", id: "inner-a", activeTabId: "ia", tabs: [tab("ia", "sk-a", "SK-A-T")] },
      { type: "group", id: "inner-b", activeTabId: "ib", tabs: [tab("ib", "sk-b", "SK-B-T")] },
    ],
  } as unknown as LayoutNode;
  const host: TabInstance = {
    id: "host-tab", panelId: "host", title: "HostT", icon: "svg:icon-host",
    layout: inner,
  } as unknown as TabInstance;
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "win-group", activeTabId: "host-tab",
      tabs: [host, tab("plain", "other", "OtherT")],
    } as unknown as TabGroup],
  } as unknown as LayoutNode;
}

const tabOf = (groupId: string, tabId: string) =>
  findGroup(getTree(), groupId)!.tabs.find((t) => t.id === tabId)!;

// ════════════════════════════════════════════════════════════════════════
//  T1 — 票 104 主用例：内层唯一标签合并 → 被拦、树不变、warn 1 条
// ════════════════════════════════════════════════════════════════════════

describe("票 104 — T1 sole inner 合并：mergeIntoTab(plain ← inner-a/ia) → inner-a 仍 [ia]、plain 无 children、warn 1", () => {
  it("isLastInnerTab('inner-a','ia') === true；合并被拒；warn 文案为 layout.lastInnerTabBlocked", () => {
    setTree(soleInnerTree());
    expect(isLastInnerTab("inner-a", "ia")).toBe(true);
    const before = JSON.stringify(getTree());

    mergeIntoTab("win-group", "plain", "inner-a", "ia");

    // 树深比较不变
    expect(JSON.stringify(getTree())).toBe(before);
    // 内部组仍剩 ia；目标 plain 仍未复合
    expect(findGroup(getTree(), "inner-a")?.tabs.map((t) => t.id)).toEqual(["ia"]);
    const plain = tabOf("win-group", "plain");
    expect(plain.children).toBeUndefined();
    expect(plain.panelId).toBe("other");
    // warn 1 条，且文案正确
    expect(warnCount()).toBe(1);
    expect(warnMessages()[0].text).toBe(t("layout.lastInnerTabBlocked"));
  });
});

// ════════════════════════════════════════════════════════════════════════
//  T2 — 同形状：split 下两组之间合并，被拦
// ════════════════════════════════════════════════════════════════════════

describe("票 104 — T2 split 下 sole 组合并：mergeIntoTab(plain ← inner-a/ia) → inner-a 仍 [ia]、warn 1", () => {
  it("inner-split[inner-a[ia sole], inner-b[](空)]；isLastInnerTab 为 true，merge 被拦，树不变", () => {
    setTree(splitSoleInnerTree());
    expect(isLastInnerTab("inner-a", "ia")).toBe(true);
    const before = JSON.stringify(getTree());

    mergeIntoTab("win-group", "plain", "inner-a", "ia");

    expect(JSON.stringify(getTree())).toBe(before);
    expect(findGroup(getTree(), "inner-a")?.tabs.map((t) => t.id)).toEqual(["ia"]);
    expect(tabOf("win-group", "plain").children).toBeUndefined();
    expect(warnCount()).toBe(1);
    expect(warnMessages()[0].text).toBe(t("layout.lastInnerTabBlocked"));
  });

  it("同款真实可达路径：先 removeTab('inner-b','ib') 把 inner-b 摘空，再 mergeIntoTab('win-group','plain','inner-a','ia') → 被拦", () => {
    setTree(splitSoleInnerTreeWithTwoGroups());
    // 把 inner-b 的 ib 摘掉（split 里两组都非空时 isLastInnerTab 为 false，摘空后变 true）
    removeTab("inner-b", "ib");
    expect(findGroup(getTree(), "inner-b")?.tabs).toEqual([]);
    expect(isLastInnerTab("inner-a", "ia")).toBe(true);
    clearStatusMessages();
    const before = JSON.stringify(getTree());

    mergeIntoTab("win-group", "plain", "inner-a", "ia");

    expect(JSON.stringify(getTree())).toBe(before);
    expect(findGroup(getTree(), "inner-a")?.tabs.map((t) => t.id)).toEqual(["ia"]);
    expect(tabOf("win-group", "plain").children).toBeUndefined();
    expect(warnCount()).toBe(1);
    expect(warnMessages()[0].text).toBe(t("layout.lastInnerTabBlocked"));
  });
});

// ════════════════════════════════════════════════════════════════════════
//  C1 — 对照：内层组 2 标签 → 合并正常（isLastInnerTab 为 false）
// ════════════════════════════════════════════════════════════════════════

describe("票 104 — C1 对照：内层组 2 标签 inner-a[ia, ib] → mergeIntoTab(plain ← inner-a/ia) 正常", () => {
  it("isLastInnerTab('inner-a','ia') === false；inner-a.tabs = ['ib']、plain.children 含 sk-a、warn 0", () => {
    const inner: LayoutNode = {
      type: "group", id: "inner-a", activeTabId: "ia",
      tabs: [tab("ia", "sk-a", "SK-A-T"), tab("ib", "sk-b", "SK-B-T")],
    } as unknown as LayoutNode;
    const host: TabInstance = {
      id: "host-tab", panelId: "host", title: "HostT", icon: "svg:icon-host",
      layout: inner,
    } as unknown as TabInstance;
    setTree({
      type: "split", id: "root", direction: "horizontal", sizes: [100],
      children: [{
        type: "group", id: "win-group", activeTabId: "host-tab",
        tabs: [host, tab("plain", "other", "OtherT")],
      } as unknown as TabGroup],
    } as unknown as LayoutNode);
    expect(isLastInnerTab("inner-a", "ia")).toBe(false);

    mergeIntoTab("win-group", "plain", "inner-a", "ia");

    // 内层组仍剩 ib；来源被摘掉
    expect(findGroup(getTree(), "inner-a")?.tabs.map((t) => t.id)).toEqual(["ib"]);
    // 目标 plain 复合，children 含 other + sk-a
    const plain = tabOf("win-group", "plain");
    expect(plain.children).toHaveLength(2);
    expect(plain.children!.map((c) => c.panelId)).toEqual(["other", "sk-a"]);
    expect(plain.children!.map((c) => c.title)).toEqual(["OtherT", "SK-A-T"]);
    expect(plain.panelId).toBe("");
    expect(plain.icon).toBe("compoundGroup");
    expect(warnCount()).toBe(0);
  });
});

// ════════════════════════════════════════════════════════════════════════
//  C2 — 对照：外层标签（isLastInnerTab 非内层组 → false）合并进别的标签 → 正常
// ════════════════════════════════════════════════════════════════════════

describe("票 104 — C2 对照：外层标签（非内层组）合并 → 正常（不回归）", () => {
  it("win-group[t1, t2]：isLastInnerTab('win-group','t1') === false；mergeIntoTab(t2 ← t1) 正常复合、warn 0", () => {
    setTree({
      type: "split", id: "root", direction: "horizontal", sizes: [100],
      children: [{
        type: "group", id: "win-group", activeTabId: "t2",
        tabs: [tab("t1", "sk-a", "SK-A-T"), tab("t2", "other", "OtherT")],
      } as unknown as TabGroup],
    } as unknown as LayoutNode);
    expect(isLastInnerTab("win-group", "t1")).toBe(false);

    mergeIntoTab("win-group", "t2", "win-group", "t1");

    const g = findGroup(getTree(), "win-group")!;
    expect(g.tabs.map((t) => t.id)).toEqual(["t2"]);
    const merged = tabOf("win-group", "t2");
    expect(merged.children).toHaveLength(2);
    expect(merged.children!.map((c) => c.panelId)).toEqual(["other", "sk-a"]);
    expect(warnCount()).toBe(0);
  });
});

// ════════════════════════════════════════════════════════════════════════
//  C3 — 对照：Batch 57 既有拒绝不回归（来源/目标带 layout 或来源带 floats）
// ════════════════════════════════════════════════════════════════════════

describe("票 104 — C3 对照：Batch 57 既有拒绝不回归", () => {
  it("来源带 layout（host-tab）→ 仍拒绝、树不变、warn 0", () => {
    // host-tab 带 layout 但内部还有两个标签（isLastInnerTab 不介入，靠既有 layout 守卫）
    const inner: LayoutNode = {
      type: "group", id: "inner-a", activeTabId: "ia",
      tabs: [tab("ia", "sk-a", "SK-A-T"), tab("ib", "sk-b", "SK-B-T")],
    } as unknown as LayoutNode;
    const host: TabInstance = {
      id: "host-tab", panelId: "host", title: "HostT", icon: "svg:icon-host",
      layout: inner,
    } as unknown as TabInstance;
    setTree({
      type: "split", id: "root", direction: "horizontal", sizes: [100],
      children: [{
        type: "group", id: "win-group", activeTabId: "host-tab",
        tabs: [host, tab("plain", "other", "OtherT")],
      } as unknown as TabGroup],
    } as unknown as LayoutNode);
    const before = JSON.stringify(getTree());

    mergeIntoTab("win-group", "plain", "win-group", "host-tab");

    expect(JSON.stringify(getTree())).toBe(before);
    expect(tabOf("win-group", "plain").children).toBeUndefined();
    expect(warnCount()).toBe(0);
  });

  it("来源带 floats 的标签 → 仍拒绝、树不变、warn 0（Batch 57）", () => {
    const floats = [{
      type: "floating", id: "fg-1", x: 20, y: 30, width: 300, height: 200, zIndex: 10,
      group: {
        type: "group", id: "fg-1-group", activeTabId: "ft1",
        tabs: [tab("ft1", "sk-c", "SK-C-T")],
      } as unknown as TabGroup,
    }] as unknown as TabFloatingWindow[];
    const host: TabInstance = {
      id: "host-tab", panelId: "host", title: "HostT", icon: "svg:icon-host",
      floats,
    } as unknown as TabInstance;
    setTree({
      type: "split", id: "root", direction: "horizontal", sizes: [100],
      children: [{
        type: "group", id: "win-group", activeTabId: "host-tab",
        tabs: [host, tab("plain", "other", "OtherT")],
      } as unknown as TabGroup],
    } as unknown as LayoutNode);
    const before = JSON.stringify(getTree());
    expect(findPanelLocation("sk-c")?.tabFloatId).toBe("fg-1");

    mergeIntoTab("win-group", "plain", "win-group", "host-tab");

    expect(JSON.stringify(getTree())).toBe(before);
    expect(tabOf("win-group", "host-tab").floats).toHaveLength(1);
    expect(tabOf("win-group", "plain").children).toBeUndefined();
    expect(warnCount()).toBe(0);
  });
});

// ════════════════════════════════════════════════════════════════════════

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
