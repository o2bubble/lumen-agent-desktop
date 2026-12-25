// ── Batch 57（2026-12-24）— 票 102：mergeIntoTab 合并带 tab.floats 的标签时静默丢 floats ──
//
// 形状（探针实测）：
//   win-group → host-tab(floats: fg-1 → fg-1-group[ft1(sk-c)]) + plain(other)
//
// 根因：`mergeIntoTab`（layoutStore.ts 约 3816）的互斥守卫
//   `if (targetTab?.layout || sourceTab?.layout) return;`
// 注释写「来源带 layout：把来源整个并进别人的 children 会丢掉它自己的内部布局」，
// **同样的理由对 `floats` 成立**（来源整个并进 children 后 `floats` 随来源对象一起丢掉），
// 但守卫没检查 `floats` → `host-tab` 并进 `plain` 后 `fg-1`/`ft1` 静默消失、
// `findPanelLocation("sk-c")` 变 null。
//
// 票 102「验收」清单（5 条）：
//   - T1 来源带 floats：`mergeIntoTab("win-group","plain","win-group","host-tab")` → 树不变
//     （深比较：host-tab 仍在、floats 仍 1、fg-1/ft1 仍在；loc.tabFloatId === "fg-1"；
//      plain 仍未复合）；warn 0 条（静默拒绝，与来源带 layout 一致）；
//   - C1 对照（目标带 floats）：`mergeIntoTab(...,"host-tab",...,"plain")` → host-tab.children 2 项、
//     host-tab.floats 仍 1（目标 floats 不回归）；
//   - C2 对照：两普通标签无 floats 合并 → 正常生成复合标签（不回归）；
//   - C3 对照：来源带 `layout` 仍拒绝（既有行为，不回归）；
//   - C4 对照：复合来源（comp children[ca,cb] 无 floats）合并进普通标签 → 正常展开 2 个 child。
//
// 说明：面板标题按 registry 取（`panelMetaOf` → `getPanel(panelId).title`）：
//   `host` → "HostT"、`sk-a` → "SK-A-T"、`sk-b` → "SK-B-T"、`sk-c` → "SK-C-T"、`other` → "OtherT"。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  resetLayout, getTree, setTree, findGroup, mergeIntoTab, findPanelLocation,
  getFloatingPanels, removeFloatingPanel, getTauriWindows, removeTauriWindow,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";
import { clearStatusMessages, getStatusMessages } from "./statusMsgStore";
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

/** host-tab 自带的 floats：fg-1 → fg-1-group[ft1(sk-c)]。 */
function hostFloats(): TabFloatingWindow[] {
  return [{
    type: "floating", id: "fg-1", x: 20, y: 30, width: 300, height: 200, zIndex: 10,
    group: {
      type: "group", id: "fg-1-group", activeTabId: "ft1",
      tabs: [tab("ft1", "sk-c", "SK-C-T")],
    } as unknown as TabGroup,
  }] as unknown as TabFloatingWindow[];
}

function hostTabWithFloats(): TabInstance {
  return {
    id: "host-tab", panelId: "host", title: "HostT", icon: "svg:icon-host",
    floats: hostFloats(),
  } as unknown as TabInstance;
}

/** win-group → host-tab(floats) + plain(other)。 */
function floatsHostTree(): LayoutNode {
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "win-group", activeTabId: "host-tab",
      tabs: [hostTabWithFloats(), tab("plain", "other", "OtherT")],
    } as unknown as TabGroup],
  } as unknown as LayoutNode;
}

const tabOf = (groupId: string, tabId: string) =>
  findGroup(getTree(), groupId)!.tabs.find((t) => t.id === tabId)!;

const warnCount = () => getStatusMessages().filter((m) => m.level === "warn").length;

// ════════════════════════════════════════════════════════════════════════
//  T1 — 票 102 主用例：来源带 floats 的标签被合并 → 整次不改树、静默拒绝
// ════════════════════════════════════════════════════════════════════════

describe("票 102 — T1 来源带 floats：mergeIntoTab(plain ← host-tab) → 树不变、loc 仍在、warn 0", () => {
  it("host-tab 的 floats（fg-1/sk-c）不丢；plain 仍未复合；findPanelLocation('sk-c').tabFloatId === 'fg-1'", () => {
    setTree(floatsHostTree());
    const before = JSON.stringify(getTree());
    expect(findPanelLocation("sk-c")?.tabFloatId).toBe("fg-1");

    mergeIntoTab("win-group", "plain", "win-group", "host-tab");

    // 树深比较不变（来源没被摘掉、目标没被改成复合组）
    expect(JSON.stringify(getTree())).toBe(before);
    const g = findGroup(getTree(), "win-group")!;
    expect(g.tabs.map((t) => t.id)).toEqual(["host-tab", "plain"]);
    // host-tab 仍在、floats 仍 1、fg-1/ft1 仍在
    const host = tabOf("win-group", "host-tab");
    expect(host.floats).toHaveLength(1);
    expect(host.floats![0].id).toBe("fg-1");
    expect(findGroup(getTree(), "fg-1-group")?.tabs.map((t) => t.id)).toEqual(["ft1"]);
    // plain 仍未复合
    expect(tabOf("win-group", "plain").children).toBeUndefined();
    expect(tabOf("win-group", "plain").panelId).toBe("other");
    // 面板仍可定位到 floats 里
    expect(findPanelLocation("sk-c")?.tabFloatId).toBe("fg-1");
    expect(findPanelLocation("sk-c")?.tabId).toBe("ft1");
    // 静默拒绝：与「来源带 layout」一致，没有 warn
    expect(warnCount()).toBe(0);
  });
});

// ════════════════════════════════════════════════════════════════════════
//  C1 — 对照：目标带 floats → 允许合并，目标 floats 保留
// ════════════════════════════════════════════════════════════════════════

describe("票 102 — C1 对照：目标带 floats（plain 合并进 host-tab）仍允许、host-tab.floats 仍 1", () => {
  it("host-tab.children 2 项（host + other）、floats 仍 1（fg-1/sk-c 不回归）", () => {
    setTree(floatsHostTree());

    mergeIntoTab("win-group", "host-tab", "win-group", "plain");

    const g = findGroup(getTree(), "win-group")!;
    expect(g.tabs.map((t) => t.id)).toEqual(["host-tab"]);
    const host = tabOf("win-group", "host-tab");
    expect(host.children).toHaveLength(2);
    expect(host.children!.map((c) => c.panelId)).toEqual(["host", "other"]);
    expect(host.floats).toHaveLength(1);
    expect(host.floats![0].id).toBe("fg-1");
    expect(findGroup(getTree(), "fg-1-group")?.tabs.map((t) => t.id)).toEqual(["ft1"]);
    expect(findPanelLocation("sk-c")?.tabFloatId).toBe("fg-1");
  });
});

// ════════════════════════════════════════════════════════════════════════
//  C2 — 对照：两普通标签无 floats 合并 → 正常生成复合标签
// ════════════════════════════════════════════════════════════════════════

describe("票 102 — C2 对照：两普通标签无 floats 合并 → 正常复合（不回归）", () => {
  it("plain2 合并进 plain1 → plain1.children 2 项、来源被摘掉", () => {
    setTree({
      type: "split", id: "root", direction: "horizontal", sizes: [100],
      children: [{
        type: "group", id: "win-group", activeTabId: "plain1",
        tabs: [tab("plain1", "other", "OtherT"), tab("plain2", "sk-a", "SK-A-T")],
      } as unknown as TabGroup],
    } as unknown as LayoutNode);

    mergeIntoTab("win-group", "plain1", "win-group", "plain2");

    const g = findGroup(getTree(), "win-group")!;
    expect(g.tabs.map((t) => t.id)).toEqual(["plain1"]);
    const merged = tabOf("win-group", "plain1");
    expect(merged.children).toHaveLength(2);
    expect(merged.children!.map((c) => c.panelId)).toEqual(["other", "sk-a"]);
    expect(merged.children!.map((c) => c.title)).toEqual(["OtherT", "SK-A-T"]);
    expect(merged.panelId).toBe("");
    expect(merged.icon).toBe("compoundGroup");
    expect(merged.layout).toBeUndefined();
    expect(warnCount()).toBe(0);
  });
});

// ════════════════════════════════════════════════════════════════════════
//  C3 — 对照：来源带 layout 仍拒绝（既有行为不回归）
// ════════════════════════════════════════════════════════════════════════

describe("票 102 — C3 对照：来源带 layout 仍拒绝（既有行为不回归）", () => {
  it("host-tab.layout(inner-a[ia(sk-a)]) 被并进 plain → 树不变、layout 仍在、plain 未复合", () => {
    const hostWithLayout: TabInstance = {
      id: "host-tab", panelId: "host", title: "HostT", icon: "svg:icon-host",
      layout: {
        type: "group", id: "inner-a", activeTabId: "ia",
        tabs: [tab("ia", "sk-a", "SK-A-T")],
      } as unknown as TabGroup,
    } as unknown as TabInstance;
    setTree({
      type: "split", id: "root", direction: "horizontal", sizes: [100],
      children: [{
        type: "group", id: "win-group", activeTabId: "host-tab",
        tabs: [hostWithLayout, tab("plain", "other", "OtherT")],
      } as unknown as TabGroup],
    } as unknown as LayoutNode);
    const before = JSON.stringify(getTree());

    mergeIntoTab("win-group", "plain", "win-group", "host-tab");

    expect(JSON.stringify(getTree())).toBe(before);
    expect(tabOf("win-group", "host-tab").layout).toBeDefined();
    expect(tabOf("win-group", "plain").children).toBeUndefined();
    expect(warnCount()).toBe(0);
  });
});

// ════════════════════════════════════════════════════════════════════════
//  C4 — 对照：复合来源（comp children[ca,cb]，无 floats）合并进普通标签 → 展开 2 个 child
// ════════════════════════════════════════════════════════════════════════

describe("票 102 — C4 对照：复合来源 comp(children[ca,cb] 无 floats) 合并进普通标签 → 展开 2 个 child", () => {
  it("comp 并进 plain → plain.children 3 项（other + ca + cb）、comp 被摘掉", () => {
    const comp: TabInstance = {
      id: "comp", panelId: "", title: "Comp", icon: "compoundGroup",
      children: [tab("ca", "sk-a", "SK-A-T"), tab("cb", "sk-b", "SK-B-T")],
      activeChildId: "ca",
    } as unknown as TabInstance;
    setTree({
      type: "split", id: "root", direction: "horizontal", sizes: [100],
      children: [{
        type: "group", id: "win-group", activeTabId: "plain",
        tabs: [tab("plain", "other", "OtherT"), comp],
      } as unknown as TabGroup],
    } as unknown as LayoutNode);
    expect(findGroup(getTree(), "win-group")!.tabs.find((t) => t.id === "comp")!.floats).toBeUndefined();

    mergeIntoTab("win-group", "plain", "win-group", "comp");

    const g = findGroup(getTree(), "win-group")!;
    expect(g.tabs.map((t) => t.id)).toEqual(["plain"]);
    const merged = tabOf("win-group", "plain");
    expect(merged.children).toHaveLength(3);
    expect(merged.children!.map((c) => c.panelId)).toEqual(["other", "sk-a", "sk-b"]);
    expect(merged.panelId).toBe("");
    expect(merged.icon).toBe("compoundGroup");
    expect(merged.layout).toBeUndefined();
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
