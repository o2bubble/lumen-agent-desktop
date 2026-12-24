// ── Batch 46（2026-12-24）— 票 91：mapGroupAcrossRoots 写回不调用 withSyncedOwnerTitle ──
//
// 形状（主树同形）：
//   win-group → host-tab(titleSource:"active", layout: inner-a[ia(sk-a), ib(sk-b)]) + plain
//
// 根因：`changeGroupAcrossRoots`（layoutStore.ts 约 989）三个分支都套了
// `withSyncedOwnerTitle(mapGroup(...), groupId)` —— `setActiveTab` 走它，所以内层组切活动标签时
// 外层宿主标签的 title/icon 会镜像。但 `mapGroupAcrossRoots`（约 1036）三个分支没套 →
// 所有经它改内层组的操作（removeTab / addTab / mergeIntoTab / removeChildFromCompound …）
// 在活动内层标签变化后，外层宿主 title/icon 停在旧值。
//
// 票 91「验收」第 1 条：
//   - 主树 `setActiveTab("inner-a","ib")` → host title `SK-B-T`、icon `svg:icon-b`；
//     - `removeTab("inner-a","ib")` → inner active `ia`、host title `SK-A-T`、icon `svg:icon-a`；
//     - `addTab("inner-a", ic=sk-c)`（新活动 ic）→ host title `SK-C-T`；
//     - `mergeIntoTab("win-group","plain","inner-a","ia")` → 新活动 ib → host title `SK-B-T`；
//     - `removeChildFromCompound("inner-a","comp","ca")` → host title `SK-B-T`；
//     - 浮窗（`addFloatingPanel`，`fg-root → host-tab` 同形）`removeTab("inner-a","ib")` → host title `SK-A-T`；
//     - 对照：`setActiveTab("inner-a","ia")` 仍 `SK-A-T`；默认 `titleSource`（无）的宿主标签不被改写；
//     - 对照：单层 `host-tab.layout = inner-a[ia, ib]` 下 `removeTab` 后 `host-tab.title` 正确（不回归）。
//
// 说明：面板标题按 registry 取（`panelMetaOf` → `getPanel(panelId).title`）：
//   `host` → "HostT"、`sk-a` → "SK-A-T"、`sk-b` → "SK-B-T"、`sk-c` → "SK-C-T"。
//   `titleSource` 缺省的宿主默认显示**自己的面板**（"HostT"），不跟内层。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  resetLayout, getTree, setTree, findGroup, setActiveTab, removeTab, addTab,
  mergeIntoTab, removeChildFromCompound, addFloatingPanel, getFloatingPanels,
  removeFloatingPanel, getTauriWindows, restoreLayout, removeTauriWindow,
  setTabIcon,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";
import { clearStatusMessages } from "./statusMsgStore";
import type { IconSpec, LayoutNode, TabGroup, TabInstance } from "../types/layout";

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
    ["sk-d", "SK-D-T", "svg:icon-d"],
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

/** 主树 host-tab 的当前对象（title/icon 取这里）。 */
const hostTab = (groupId = "win-group") =>
  findGroup(getTree(), groupId)!.tabs.find((t) => t.id === "host-tab")!;

/**
 * 主树形状（票 91 同形）：
 *   win-group → host-tab(titleSource:"active", layout: inner-a[ia(sk-a), ib(sk-b)]) + plain
 *
 * `titleSource` 传 `null` 显式表示「不带 titleSource」（缺省 = 各自面板）。
 * ⚠️ 别写成 `titleSource: undefined` 的默认参数 —— JS 默认参数对 undefined 生效，
 * 会静默回落到 "active"。
 */
function hostTree(titleSource: string | null = "active"): LayoutNode {
  const inner: TabGroup = {
    type: "group", id: "inner-a", activeTabId: "ib",
    tabs: [tab("ia", "sk-a"), tab("ib", "sk-b")],
  };
  const host: TabInstance = {
    id: "host-tab", panelId: "host", title: "Host", icon: "svg:icon-host",
    layout: inner as unknown as LayoutNode,
  } as unknown as TabInstance;
  if (titleSource !== null) (host as unknown as { titleSource?: string }).titleSource = titleSource;
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "win-group", activeTabId: "host-tab",
      tabs: [host, tab("plain", "other")],
    }],
  } as LayoutNode;
}

/** 浮窗形状：addFloatingPanel 的 fg-root → host-tab（layout inner-a[ia, ib]）。 */
function addFloatHostFlow(titleSource: string | null = "active"): string {
  const inner: TabGroup = {
    type: "group", id: "inner-a", activeTabId: "ib",
    tabs: [tab("ia", "sk-a"), tab("ib", "sk-b")],
  };
  const host: TabInstance = {
    id: "host-tab", panelId: "host", title: "Host", icon: "svg:icon-host",
    layout: inner as unknown as LayoutNode,
  } as unknown as TabInstance;
  if (titleSource !== null) (host as unknown as { titleSource?: string }).titleSource = titleSource;
  return addFloatingPanel({
    type: "group", id: "fg-root", activeTabId: "host-tab",
    tabs: [host],
  } as unknown as TabGroup, 10, 10, 300, 200);
}

const fpHost = () =>
  (getFloatingPanels()[0].group as TabGroup).tabs.find((t) => t.id === "host-tab")!;

/** 复合内层形状：host-tab.layout = inner-a[comp(ca=sk-a, cb=sk-b), ic=sk-c]。 */
function compoundInnerTree(): LayoutNode {
  const comp: TabInstance = {
    id: "comp", panelId: "", title: "Comp",
    children: [tab("ca", "sk-a"), tab("cb", "sk-b")], activeChildId: "ca",
  };
  const inner: TabGroup = {
    type: "group", id: "inner-a", activeTabId: "comp",
    tabs: [comp, tab("ic", "sk-c")],
  };
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "win-group", activeTabId: "host-tab",
      tabs: [{
        id: "host-tab", panelId: "host", title: "Host", icon: "svg:icon-host",
        titleSource: "active",
        layout: inner as unknown as LayoutNode,
      } as unknown as TabInstance],
    }],
  } as LayoutNode;
}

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
//  票 91 — 主树：mapGroupAcrossRoots 写回后 host title/icon 镜像
// ════════════════════════════════════════════════════════════════════════

describe("票 91 — 主树 removeTab 活动内层标签 → host title/icon 同步", () => {
  it("setActiveTab('inner-a','ib') → host SK-B-T / svg:icon-b；removeTab('inner-a','ib') → 活动 ia、host SK-A-T / svg:icon-a", () => {
    setTree(hostTree());
    setActiveTab("inner-a", "ib");
    expect(hostTab().title).toBe("SK-B-T");
    expect(hostTab().icon).toBe("svg:icon-b");

    removeTab("inner-a", "ib");

    expect(findGroup(getTree(), "inner-a")?.activeTabId).toBe("ia");
    expect(hostTab().title).toBe("SK-A-T");
    expect(hostTab().icon).toBe("svg:icon-a");
  });
});

describe("票 91 — 主树 addTab 新活动内层标签 → host title 同步", () => {
  it("setActiveTab('inner-a','ib') 后 addTab('inner-a', ic=sk-c) → 新活动 ic、host SK-C-T", () => {
    setTree(hostTree());
    setActiveTab("inner-a", "ib");
    expect(hostTab().title).toBe("SK-B-T");

    addTab("inner-a", tab("ic", "sk-c"));

    expect(findGroup(getTree(), "inner-a")?.activeTabId).toBe("ic");
    expect(hostTab().title).toBe("SK-C-T");
  });
});

describe("票 91 — 主树 mergeIntoTab 活动内层标签被并走 → host title 同步", () => {
  it("setActiveTab('inner-a','ia') 后 mergeIntoTab('win-group','plain','inner-a','ia') → 新活动 ib、host SK-B-T", () => {
    setTree(hostTree());
    setActiveTab("inner-a", "ia");
    expect(hostTab().title).toBe("SK-A-T");

    mergeIntoTab("win-group", "plain", "inner-a", "ia");

    expect(findGroup(getTree(), "inner-a")?.activeTabId).toBe("ib");
    expect(hostTab().title).toBe("SK-B-T");
  });
});

describe("票 91 — 主树 removeChildFromCompound 复合活动标签子项被摘 → host title 同步", () => {
  it("inner-a[comp(ca, cb), ic]，活动 comp（ca 活动子项），removeChildFromCompound('inner-a','comp','ca') → host SK-B-T", () => {
    setTree(compoundInnerTree());
    setActiveTab("inner-a", "comp");
    expect(hostTab().title).toBe("SK-A-T");

    removeChildFromCompound("inner-a", "comp", "ca");

    // 复合标签只剩 cb → 自动解散为单标签面板（sk-b）
    expect(hostTab().title).toBe("SK-B-T");
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 91 — 浮窗根：mapGroupAcrossRoots 的 floating 分支同样同步
// ════════════════════════════════════════════════════════════════════════

describe("票 91 — 浮窗内组 removeTab → host title 同步", () => {
  it("addFloatingPanel(fg-root → host-tab layout inner-a[ia, ib])，setActiveTab('inner-a','ib')，removeTab('inner-a','ib') → host SK-A-T", () => {
    addFloatHostFlow();
    setActiveTab("inner-a", "ib");
    expect(fpHost().title).toBe("SK-B-T");

    removeTab("inner-a", "ib");

    expect(fpHost().title).toBe("SK-A-T");
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 91 — 原生窗口根：mapGroupAcrossRoots 的 tauri 分支同样同步
// ════════════════════════════════════════════════════════════════════════

describe("票 91 — 原生窗口内组 removeTab → host title 同步", () => {
  it("restoreLayout(tauriWindows: tw-root → host-tab layout inner-a[ia, ib])，setActiveTab('inner-a','ib')，removeTab('inner-a','ib') → host SK-A-T", () => {
    const inner: TabGroup = {
      type: "group", id: "inner-a", activeTabId: "ib",
      tabs: [tab("ia", "sk-a"), tab("ib", "sk-b")],
    };
    restoreLayout({
      version: 2,
      tree: { type: "group", id: "main-group", tabs: [], activeTabId: null },
      floatingPanels: [],
      tauriWindows: [{
        type: "tauri", id: "tw1", label: "tw-b46", x: 100, y: 100, width: 500, height: 400,
        group: {
          type: "group", id: "tw-root", activeTabId: "host-tab",
          tabs: [{
            id: "host-tab", panelId: "host", title: "Host", icon: "svg:icon-host",
            titleSource: "active",
            layout: inner as unknown as LayoutNode,
          } as unknown as TabInstance],
        },
      }],
    });
    const twHost = () =>
      (getTauriWindows()[0].group as TabGroup).tabs.find((t) => t.id === "host-tab")!;

    setActiveTab("inner-a", "ib");
    expect(twHost().title).toBe("SK-B-T");

    removeTab("inner-a", "ib");

    expect(twHost().title).toBe("SK-A-T");
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 91 — 对照（不回归）
// ════════════════════════════════════════════════════════════════════════

describe("票 91 — 对照：setActiveTab 仍镜像（changeGroupAcrossRoots 路径不回归）", () => {
  it("setActiveTab('inner-a','ia') → host SK-A-T / svg:icon-a", () => {
    setTree(hostTree());
    setActiveTab("inner-a", "ia");
    expect(hostTab().title).toBe("SK-A-T");
    expect(hostTab().icon).toBe("svg:icon-a");
  });
});

describe("票 91 — 对照：默认 titleSource（无）的宿主标签不被改写", () => {
  it("host-tab 无 titleSource（title=Host），setActiveTab 后仍 HostT（不跟内层）；removeTab 后仍 HostT", () => {
    setTree(hostTree(null));
    setActiveTab("inner-a", "ib");
    expect(hostTab().title).toBe("HostT");

    removeTab("inner-a", "ib");
    expect(hostTab().title).toBe("HostT");
    expect(hostTab().icon).toBe("svg:icon-host");
  });
});

describe("票 91 — 对照：单层 host-tab.layout = inner-a[ia, ib] 下 removeTab 后 host title 正确", () => {
  it("setActiveTab('inner-a','ib') 后 removeTab('inner-a','ib') → inner active ia、host title SK-A-T（单层同样走 mapGroupAcrossRoots）", () => {
    // hostTree() 的 layout 就是单层 inner-a[ia, ib]（group 根）
    setTree(hostTree());
    setActiveTab("inner-a", "ib");
    expect(hostTab().title).toBe("SK-B-T");

    removeTab("inner-a", "ib");

    expect(findGroup(getTree(), "inner-a")?.tabs.map((t) => t.id)).toEqual(["ia"]);
    expect(hostTab().title).toBe("SK-A-T");
  });
});

describe("票 91 — 对照：withSyncedOwnerTitle 不误改无关标签 / 不改内层 tab 自身", () => {
  it("removeTab('inner-a','ib') 后 plain 标签的 title 不变、内层 ia 的 title 仍为 sk-a 的标题", () => {
    setTree(hostTree());
    setActiveTab("inner-a", "ib");
    removeTab("inner-a", "ib");

    const winGroup = findGroup(getTree(), "win-group")!;
    const plain = winGroup.tabs.find((t) => t.id === "plain")!;
    expect(plain.title).toBe("other");
    const ia = findGroup(getTree(), "inner-a")!.tabs.find((t) => t.id === "ia")!;
    // 内层标签自身不被 title 同步改写：初始 title 就是 "sk-a"（= panelMetaOf 的 registry 标题）
    expect(ia.title).toBe("sk-a");
  });

  it("setTabIcon('inner-a','ib', svg:icon-c) 未改活动内层标签 → host 仍 SK-B-T / svg:icon-b", () => {
    setTree(hostTree());
    setActiveTab("inner-a", "ib");
    expect(hostTab().title).toBe("SK-B-T");
    expect(hostTab().icon).toBe("svg:icon-b");

    // 非活动内层标签：ia 的 icon 变了，host 不应跟着变（title 仍 SK-B-T）
    setTabIcon("inner-a", "ia", "svg:icon-c");
    expect(hostTab().title).toBe("SK-B-T");
    expect(hostTab().icon).toBe("svg:icon-b");
  });
});
