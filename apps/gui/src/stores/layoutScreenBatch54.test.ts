// ── Batch 54（2026-12-24）— 票 99：refreshAllTitles 只刷主树，不刷 floatingPanels / tauriWindows ──
//
// 场景：插件面板注册晚于布局恢复（App.tsx 在 reloadPlugins 之后调 refreshAllTitles 收敛标题）。
//   - 浮窗 `fp.group.tabs` 的标签：旧英文标题停在持久化值；
//   - 原生窗口 `tw.group.tabs` 的标签：同款；
//   - 浮窗里 `tab.layout` / `tab.floats` 的内层标签：同款（refreshTitles 本身已递归它们，只是没被调用）；
//   - 主树对照：`tree` 内标签照常刷新（不回归）；
//   - 幂等：标题已一致时再 refreshAllTitles() → fp.group / tw.group 引用不变（===）；
//   - 空对照：无浮窗/无窗口时 refreshAllTitles() 不抛。
//
// 被测：layoutStore.refreshAllTitles —— tree = refreshTitles(tree) + emit 之后，
// 遍历 floatingPanels / tauriWindows，`!==` 才写回 + notifyFloatingChange / notifyTauriWindowsChange。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  resetLayout, getTree, setTree, findGroup,
  addFloatingPanel, getFloatingPanels, removeFloatingPanel,
  getTauriWindows, restoreLayout, removeTauriWindow,
  refreshAllTitles,
} from "./layoutStore";
import { registerPanel, getPanel, unregisterPanel } from "./panelRegistry";
import { clearStatusMessages } from "./statusMsgStore";
import type { IconSpec, LayoutNode, TabFloatingWindow, TabGroup, TabInstance } from "../types/layout";

// 测试环境没有 __TAURI_INTERNALS__：invoke 会 reject 并打噪声 → mock 成永不 settle 的 Promise。
vi.mock("@tauri-apps/api/core", () => ({
  invoke: () => new Promise(() => {}),
}));

/**
 * 注册测试面板。注意：要模拟「面板注册晚于布局恢复」，先注册的旧面板不能占掉这些 id ——
 * 带 `late` 前缀的面板由各用例在「恢复之后」单独 registerPanel。
 */
function ensurePanels() {
  const defs: Array<[string, string, IconSpec]> = [
    ["host", "HostT", "svg:icon-host"],
    ["sk-a", "SK-A-T", "svg:icon-a"],
    ["sk-b", "SK-B-T", "svg:icon-b"],
    ["sk-c", "SK-C-T", "svg:icon-c"],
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

/** 晚注册面板（恢复布局之后才 registerPanel，对应 App.tsx 的 late registration 路径）。 */
function registerLatePanel(id: string, title: string): void {
  unregisterPanel(id);
  registerPanel({
    id, title, icon: "default", defaultView: "main",
    views: [{ id: "main", title, render: () => null }],
  });
}

const tab = (id: string, panelId: string, title = panelId): TabInstance => ({ id, panelId, title });

beforeEach(() => {
  resetLayout();
  ensurePanels();
  clearStatusMessages();
  // 空主树（本文件测 floating / tauri 两条支路，主树只在 P3 对照里出现）
  setTree({ type: "group", id: "main-group", tabs: [], activeTabId: null });
});

afterEach(() => {
  for (const fp of [...getFloatingPanels()]) removeFloatingPanel(fp.id);
  for (const tw of [...getTauriWindows()]) removeTauriWindow(tw.label);
  for (const id of ["late-p", "late-p2", "late-p3"]) unregisterPanel(id);
});

// ════════════════════════════════════════════════════════════════════════
//  票 99 — P1 浮窗：addFloatingPanel 带旧英文标题 → 再 registerPanel 新标题 → refreshAllTitles
// ════════════════════════════════════════════════════════════════════════

describe("票 99 — P1 浮窗：addFloatingPanel(title 'OLD-EN'，panelId 未注册) → registerPanel('late-p','新标题') → refreshAllTitles → 标题变 '新标题'", () => {
  it("fp.group.tabs[0].title 从 'OLD-EN' 刷新为 registry 标题 '新标题'", () => {
    addFloatingPanel({
      type: "group", id: "fg-root", activeTabId: "lt",
      tabs: [tab("lt", "late-p", "OLD-EN")],
    } as unknown as TabGroup, 10, 10, 300, 200);
    const fpTitle = () => (getFloatingPanels()[0].group as TabGroup).tabs[0].title;
    expect(fpTitle()).toBe("OLD-EN");

    registerLatePanel("late-p", "新标题");
    refreshAllTitles();

    expect(fpTitle()).toBe("新标题");
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 99 — P1b 浮窗里 tab.layout / tab.floats 的内层标签同样被刷新
// ════════════════════════════════════════════════════════════════════════

describe("票 99 — P1b 浮窗内层：host-tab 带 layout inner-a[ia(late-p2, 'OLD-IN')] + floats[ft-host(ft(late-p2, 'OLD-FT'))] → refreshAllTitles 后两层都刷新", () => {
  it("inner-a.tabs[0].title 与 floats[0].group.tabs[0].title 都从旧标题刷新为 '新标题2'", () => {
    const inner: LayoutNode = {
      type: "group", id: "inner-a", activeTabId: "ia",
      tabs: [tab("ia", "late-p2", "OLD-IN")],
    } as unknown as LayoutNode;
    const ftGroup: TabGroup = {
      type: "group", id: "ft-g", activeTabId: "ft",
      tabs: [tab("ft", "late-p2", "OLD-FT")],
    } as unknown as TabGroup;
    const hostTab: TabInstance = {
      id: "host-tab", panelId: "host", title: "HostT", icon: "svg:icon-host",
      layout: inner,
      floats: [{ type: "floating", id: "float-inner", group: ftGroup, x: 0, y: 0, width: 200, height: 150, zIndex: 10 } as TabFloatingWindow],
    } as unknown as TabInstance;
    addFloatingPanel({
      type: "group", id: "fg-root", activeTabId: "host-tab",
      tabs: [hostTab],
    } as unknown as TabGroup, 10, 10, 300, 200);

    const fpGroup = () => getFloatingPanels()[0].group as TabGroup;
    const fpHost = () => fpGroup().tabs.find((t) => t.id === "host-tab")!;
    // 内层 layout / floats 走 findGroup（它已递归进 tab.layout / tab.floats —— 这里只验证「内容被刷新」）
    const innerTitle = () => findGroup(fpGroup(), "inner-a")!.tabs[0].title;
    const floatTitle = () => fpHost().floats![0].group.tabs[0].title;

    expect(innerTitle()).toBe("OLD-IN");
    expect(floatTitle()).toBe("OLD-FT");

    registerLatePanel("late-p2", "新标题2");
    refreshAllTitles();

    expect(innerTitle()).toBe("新标题2");
    expect(floatTitle()).toBe("新标题2");
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 99 — P2 原生窗口：restoreLayout(tauriWindows tw-root[t1(late-p3,'OLD-EN3')]) → 晚注册 → 刷新
// ════════════════════════════════════════════════════════════════════════

describe("票 99 — P2 原生窗口：restoreLayout(tauriWindows tw-root[t1(late-p3,'OLD-EN3')]) → registerPanel('late-p3','新标题3') → refreshAllTitles → 标题变 '新标题3'", () => {
  it("tw.group.tabs[0].title 从 'OLD-EN3' 刷新为 '新标题3'", () => {
    restoreLayout({
      version: 2,
      tree: { type: "group", id: "main-group", tabs: [], activeTabId: null },
      floatingPanels: [],
      tauriWindows: [{
        type: "tauri", id: "tw1", label: "tw-b54", x: 100, y: 100, width: 500, height: 400,
        group: { type: "group", id: "tw-root", activeTabId: "t1", tabs: [tab("t1", "late-p3", "OLD-EN3")] },
      }],
    });
    const twTitle = () => (getTauriWindows()[0].group as TabGroup).tabs[0].title;
    expect(twTitle()).toBe("OLD-EN3");

    registerLatePanel("late-p3", "新标题3");
    refreshAllTitles();

    expect(twTitle()).toBe("新标题3");
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 99 — P3 主树对照：不回归（tree 内的标签照常刷新）
// ════════════════════════════════════════════════════════════════════════

describe("票 99 — P3 主树对照：tree 内 t1(late-p3) 旧标题 → refreshAllTitles → 照常刷新（不回归）", () => {
  it("tree 里 main-group.tabs[0].title 从 'OLD-MAIN' 刷新为 '新标题3'", () => {
    setTree({
      type: "group", id: "main-group", activeTabId: "t1",
      tabs: [tab("t1", "late-p3", "OLD-MAIN")],
    } as unknown as LayoutNode);
    expect(findGroup(getTree(), "main-group")!.tabs[0].title).toBe("OLD-MAIN");

    registerLatePanel("late-p3", "新标题3");
    refreshAllTitles();

    expect(findGroup(getTree(), "main-group")!.tabs[0].title).toBe("新标题3");
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 99 — 幂等：标题已一致再 refreshAllTitles() → fp.group / tw.group 引用不变（===）
// ════════════════════════════════════════════════════════════════════════

describe("票 99 — 幂等：标题已一致再 refreshAllTitles() → fp.group / tw.group 引用不变", () => {
  it("第一次刷新后组引用写回；第二次调用时 fp.group 与 tw.group 仍旧引用（===，不造新对象）", () => {
    // 注意：restoreLayout 会整体替换 floatingPanels（设计如此）→ 浮窗也走持久化数据进，
    // 不能在 restore 之前 addFloatingPanel（会被 restore 冲掉）。
    restoreLayout({
      version: 2,
      tree: { type: "group", id: "main-group", tabs: [], activeTabId: null },
      floatingPanels: [{
        type: "floating", id: "fp-b54-idem", x: 10, y: 10, width: 300, height: 200, zIndex: 1010,
        group: { type: "group", id: "fg-root", activeTabId: "lt", tabs: [tab("lt", "late-p", "OLD-EN")] },
      }],
      tauriWindows: [{
        type: "tauri", id: "tw1", label: "tw-b54-idem", x: 100, y: 100, width: 500, height: 400,
        group: { type: "group", id: "tw-root", activeTabId: "t1", tabs: [tab("t1", "late-p3", "OLD-EN3")] },
      }],
    });
    registerLatePanel("late-p", "新标题");
    registerLatePanel("late-p3", "新标题3");

    refreshAllTitles();
    const fpGroupAfterFirst = getFloatingPanels()[0].group;
    const twGroupAfterFirst = getTauriWindows()[0].group;
    expect((fpGroupAfterFirst as TabGroup).tabs[0].title).toBe("新标题");
    expect((twGroupAfterFirst as TabGroup).tabs[0].title).toBe("新标题3");

    refreshAllTitles();
    expect(getFloatingPanels()[0].group).toBe(fpGroupAfterFirst);
    expect(getTauriWindows()[0].group).toBe(twGroupAfterFirst);
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 99 — 空对照：无浮窗/无窗口时 refreshAllTitles() 不抛
// ════════════════════════════════════════════════════════════════════════

describe("票 99 — 空对照：无浮窗 / 无原生窗口时 refreshAllTitles() 不抛", () => {
  it("空 floatingPanels + 空 tauriWindows → 调用正常返回，主树空组仍可用", () => {
    expect(getFloatingPanels()).toHaveLength(0);
    expect(getTauriWindows()).toHaveLength(0);
    expect(() => refreshAllTitles()).not.toThrow();
    expect(getTree().type).toBe("group");
  });
});
