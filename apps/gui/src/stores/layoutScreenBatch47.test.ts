// ── Batch 47（2026-12-24）— 票 92：closeGroup 后外层宿主标题/图标不镜像 ──
//
// 形状（主树同形）：
//   win-group → host-tab(titleSource:"active",
//     layout: inner-split[ inner-a[ia(sk-a), ib(sk-b) active ib], inner-b[ic(sk-c)] ])
//
// 根因：`closeGroup`（layoutStore.ts 约 4897）——
//   - tree 分支 `setTree(withSyncedOwnerTitle(removeAndMerge(tree, groupId), groupId))`：
//     删完组后 `groupId` 已不在树里 → `findOwnerOfInnerGroup(root, groupId)` 返回 null →
//     `withSyncedOwnerTitle` 直接 return root（那个包装从来没起过作用）；
//   - floating / tauri 分支 `removeAndMerge(...)` 后没套 `withSyncedOwnerTitle`。
//   `mirrorInnerMeta` 的 "active" 走 `guessActiveInnerTab`（启发式：从右往左第一个非空组）——
//   删掉最右组 inner-b 后，旧值 SK-C-T 恰好来自它；新逻辑按「宿主 layout 里先序遍历第一个组的
//   activeTabId」精确取值（与 withSyncedOwnerTitle 的 floats 分支同款）。
//
// 票 92「验收」清单：
//   - T1 主树：`setActiveTab("inner-a","ib")` 后 `closeGroup("inner-b")` → layout 只剩 `inner-a` active `ib`、
//     host title `SK-B-T`、icon `svg:icon-b`（幸存最左组，启发式会错，靠传 innerGroupId 精确取值）；
//   - T2 主树：活动 `ia` 时 `closeGroup("inner-b")` → host `SK-A-T` / `svg:icon-a`；
//   - T3 浮窗（`addFloatingPanel`，`fg-root → host-tab` 同形）`closeGroup("inner-b")` → host `SK-A-T`；
//   - T4 原生窗口（`restoreLayout` tauriWindows，`tw-root → host-tab`）`closeGroup("inner-b")` → host `SK-A-T`；
//   - T5 嵌套：`host-layout(host-split)[ mid-g[ ih(titleSource:"active", layout inner-split[inner-a[ia], inner-b[ib]]) , plain-m ] , mid-2 ]`
//     → `closeGroup("inner-b")` → ih title 从 `IH` 同步为 `SK-A-T`（旧代码停在 `IH`）；
//   - F1 对照（owner 在 tab.floats 里）：`outer-g → host-tab.floats[fg-1-group → ft-host(titleSource:"active", layout inner-split[inner-a[ia], inner-b[ib]])]`
//     → `closeGroup("inner-b")` → `ft-host.title` 从 `Host` 同步为 `SK-A-T`（旧代码停在 `Host`）；
//   - T6 对照（不回归）：外层 `host-tab`（无 titleSource）`closeGroup("inner-b")` → host title 保持 `HostT`；
//   - T7 对照（不回归）：`toggleGroupCollapse("inner-a")` 后再 `closeGroup("inner-b")` → 行为不变（title 仍同步、不改 collapse）。
//
// ⚠️ 别在 closeGroup 前断言 `setActiveTab` 后的 host title：`setActiveTab` 走 `changeGroupAcrossRoots` →
// `withSyncedOwnerTitle` → `mirrorInnerMeta` 的启发式（inner-split 最右组 = inner-b → SK-C-T），
// 即使 inner-a 的活动标签已换成 ia，host 也还是 SK-C-T；这是既有的 mirrorInnerMeta 行为（Batch 47
// 的 Out of Scope 明确不改 `mirrorInnerMeta`）。**closeGroup 之后**才由精确取值变成 SK-A-T / SK-B-T。
//
// 说明：面板标题按 registry 取（`panelMetaOf` → `getPanel(panelId).title`）：
//   `host` → "HostT"、`sk-a` → "SK-A-T"、`sk-b` → "SK-B-T"、`sk-c` → "SK-C-T"、`other` → "OtherT"。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  resetLayout, getTree, setTree, findGroup, setActiveTab, closeGroup,
  addFloatingPanel, getFloatingPanels, removeFloatingPanel,
  getTauriWindows, restoreLayout, removeTauriWindow, toggleGroupCollapse,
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

/**
 * 内层 layout（票 92 同形）：
 *   inner-split[ inner-a[ia(sk-a), ib(sk-b) active ib], inner-b[ic(sk-c)] ]
 */
function innerSplit(): LayoutNode {
  return {
    type: "split", id: "inner-split", direction: "horizontal", sizes: [50, 50],
    children: [
      { type: "group", id: "inner-a", activeTabId: "ib", tabs: [tab("ia", "sk-a"), tab("ib", "sk-b")] },
      { type: "group", id: "inner-b", activeTabId: "ic", tabs: [tab("ic", "sk-c")] },
    ],
  } as unknown as LayoutNode;
}

/** 宿主 tab（titleSource 传 `null` 显式表示不带 titleSource）。 */
function hostTabOf(titleSource: string | null = "active"): TabInstance {
  const host: TabInstance = {
    id: "host-tab", panelId: "host", title: "Host", icon: "svg:icon-host",
    layout: innerSplit(),
  } as unknown as TabInstance;
  if (titleSource !== null) (host as unknown as { titleSource?: string }).titleSource = titleSource;
  return host;
}

/** 主树形状：win-group → host-tab(layout inner-split) + plain。 */
function hostTree(titleSource: string | null = "active"): LayoutNode {
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "win-group", activeTabId: "host-tab",
      tabs: [hostTabOf(titleSource), tab("plain", "other")],
    }],
  } as LayoutNode;
}

const hostTab = (groupId = "win-group") =>
  findGroup(getTree(), groupId)!.tabs.find((t) => t.id === "host-tab")!;

/** 浮窗形状：addFloatingPanel 的 fg-root → host-tab（layout inner-split）。 */
function addFloatHostFlow(titleSource: string | null = "active"): string {
  return addFloatingPanel({
    type: "group", id: "fg-root", activeTabId: "host-tab",
    tabs: [hostTabOf(titleSource)],
  } as unknown as TabGroup, 10, 10, 300, 200);
}

const fpHost = () =>
  (getFloatingPanels()[0].group as TabGroup).tabs.find((t) => t.id === "host-tab")!;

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
//  票 92 — 主树：closeGroup 后 host title/icon 跟随幸存的内部组
// ════════════════════════════════════════════════════════════════════════

describe("票 92 — T1 主树：setActiveTab('inner-a','ib') 后 closeGroup('inner-b') → host SK-B-T / svg:icon-b", () => {
  it("删掉 inner-b（最右组）→ 幸存 inner-a active ib，host 精确取 SK-B-T（启发式 guessActiveInnerTab 会给错的 SK-C-T）", () => {
    setTree(hostTree());
    setActiveTab("inner-a", "ib");

    closeGroup("inner-b");

    // layout 只剩 inner-a（split 收起为单组），active 仍是 ib
    expect(hostTab().layout!.type).toBe("group");
    expect(hostTab().layout!.id).toBe("inner-a");
    expect(findGroup(getTree(), "inner-a")?.activeTabId).toBe("ib");
    expect(findGroup(getTree(), "inner-b")).toBeNull();
    expect(hostTab().title).toBe("SK-B-T");
    expect(hostTab().icon).toBe("svg:icon-b");
  });
});

describe("票 92 — T2 主树：活动 ia 时 closeGroup('inner-b') → host SK-A-T / svg:icon-a", () => {
  it("先 setActiveTab('inner-a','ia')（closeGroup 前 host 仍是启发式的 SK-C-T —— mirrorInnerMeta 不改），删 inner-b 后 SK-A-T", () => {
    setTree(hostTree());
    setActiveTab("inner-a", "ia");
    // 既有 mirrorInnerMeta 启发式（Out of Scope，不改）：inner-split 最右组 inner-b → SK-C-T
    expect(hostTab().title).toBe("SK-C-T");

    closeGroup("inner-b");

    expect(findGroup(getTree(), "inner-a")?.activeTabId).toBe("ia");
    expect(hostTab().title).toBe("SK-A-T");
    expect(hostTab().icon).toBe("svg:icon-a");
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 92 — 浮窗根 / 原生窗口根：closeGroup 同样同步（之前没套 withSyncedOwnerTitle）
// ════════════════════════════════════════════════════════════════════════

describe("票 92 — T3 浮窗：addFloatingPanel(fg-root → host-tab layout inner-split)，活动 ia，closeGroup('inner-b') → host SK-A-T", () => {
  it("浮窗内组 closeGroup 后 host 标题跟随幸存 inner-a 活动标签", () => {
    addFloatHostFlow();
    setActiveTab("inner-a", "ia");

    closeGroup("inner-b");

    expect(findGroup(fpHost().layout!, "inner-b")).toBeNull();
    expect(findGroup(fpHost().layout!, "inner-a")?.activeTabId).toBe("ia");
    expect(fpHost().title).toBe("SK-A-T");
    expect(fpHost().icon).toBe("svg:icon-a");
  });
});

describe("票 92 — T4 原生窗口：restoreLayout(tauriWindows: tw-root → host-tab layout inner-split)，活动 ia，closeGroup('inner-b') → host SK-A-T", () => {
  it("原生窗口内组 closeGroup 后 host 标题跟随幸存 inner-a 活动标签", () => {
    restoreLayout({
      version: 2,
      tree: { type: "group", id: "main-group", tabs: [], activeTabId: null },
      floatingPanels: [],
      tauriWindows: [{
        type: "tauri", id: "tw1", label: "tw-b47", x: 100, y: 100, width: 500, height: 400,
        group: {
          type: "group", id: "tw-root", activeTabId: "host-tab",
          tabs: [hostTabOf("active")],
        },
      }],
    });
    const twHost = () =>
      (getTauriWindows()[0].group as TabGroup).tabs.find((t) => t.id === "host-tab")!;

    setActiveTab("inner-a", "ia");

    closeGroup("inner-b");

    expect(findGroup(twHost().layout!, "inner-b")).toBeNull();
    expect(twHost().title).toBe("SK-A-T");
    expect(twHost().icon).toBe("svg:icon-a");
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 92 — T5 嵌套：内层宿主 ih 的 title 跟随幸存组（不是外层 host-tab）
// ════════════════════════════════════════════════════════════════════════
// 用「ih.layout 是 inner-split[inner-a[ia], inner-b[ib]]，删 inner-b」这个形态 ——
// 删后 split 收起成 group 根，ih 的 title 要从旧值 IH 更新为 SK-A-T。
// （旧 closeGroup 的 tree 分支传的是被删 id → owner=null → 不同步 → ih.title 停在 IH。）

describe("票 92 — T5 嵌套：mid-g[ih(titleSource:'active', layout inner-split[inner-a[ia], inner-b[ib]])], closeGroup('inner-b') → ih SK-A-T", () => {
  it("closeGroup('inner-b') → 幸存 inner-a/ia，ih title 从 IH 同步为 SK-A-T（旧代码会停在 IH）", () => {
    // nested: host-tab.layout(host-split)[ mid-g[ ih(titleSource active, layout inner-split[inner-a[ia], inner-b[ib]]) , plain-m ], mid-2 ]
    const inner = {
      type: "split", id: "inner-split", direction: "horizontal", sizes: [50, 50],
      children: [
        { type: "group", id: "inner-a", activeTabId: "ia", tabs: [tab("ia", "sk-a")] },
        { type: "group", id: "inner-b", activeTabId: "ib", tabs: [tab("ib", "sk-b")] },
      ],
    } as unknown as LayoutNode;
    const ih: TabInstance = { id: "ih", panelId: "sk-a", title: "IH", titleSource: "active", layout: inner } as unknown as TabInstance;
    const midG: TabGroup = { type: "group", id: "mid-g", activeTabId: "ih", tabs: [ih, tab("plain-m", "other")] };
    const hostLayout: LayoutNode = {
      type: "split", id: "host-split", direction: "horizontal", sizes: [50, 50],
      children: [
        midG,
        { type: "group", id: "mid-2", activeTabId: "mid-2-tab", tabs: [tab("mid-2-tab", "sk-c")] },
      ],
    } as unknown as LayoutNode;
    setTree({
      type: "split", id: "root", direction: "horizontal", sizes: [100],
      children: [{
        type: "group", id: "win-group", activeTabId: "host-tab",
        tabs: [{ id: "host-tab", panelId: "host", title: "Host", icon: "svg:icon-host", titleSource: "active", layout: hostLayout } as unknown as TabInstance],
      }],
    } as unknown as LayoutNode);
    const ihFn = () => findGroup(getTree(), "mid-g")!.tabs.find((t) => t.id === "ih")!;

    expect(ihFn().title).toBe("IH");

    closeGroup("inner-b");

    expect(findGroup(getTree(), "inner-b")).toBeNull();
    expect(findGroup(getTree(), "inner-a")?.activeTabId).toBe("ia");
    expect(ihFn().title).toBe("SK-A-T");
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 92 — F1 对照：owner 在 tab.floats 里
// ════════════════════════════════════════════════════════════════════════
// 形状：outer-g → host-tab.floats[ fg-1-group → ft-host(titleSource:"active", layout inner-split[inner-a[ia], inner-b[ib]]) ]
// closeGroup("inner-b") 后，ft-host 的浮窗内 title 要从旧值 Host 同步为 SK-A-T。
// （旧 closeGroup 的 tree 分支不同步；且这个 owner 是 floats 内的宿主，走 floats 分支的精确取值。）

describe("票 92 — F1 对照：outer-g → host-tab.floats[fg-1-group → ft-host(titleSource:'active', layout inner-split)]，closeGroup('inner-b') → ft-host SK-A-T", () => {
  it("owner 在 tab.floats 里时，closeGroup('inner-b') → ft-host 从 Host 同步为 SK-A-T（旧代码会停在 Host）", () => {
    const inner = {
      type: "split", id: "inner-split", direction: "horizontal", sizes: [50, 50],
      children: [
        { type: "group", id: "inner-a", activeTabId: "ia", tabs: [tab("ia", "sk-a")] },
        { type: "group", id: "inner-b", activeTabId: "ib", tabs: [tab("ib", "sk-b")] },
      ],
    } as unknown as LayoutNode;
    const ftHost: TabInstance = {
      id: "ft-host", panelId: "host", title: "Host", icon: "svg:icon-host",
      titleSource: "active", layout: inner,
    } as unknown as TabInstance;
    const fg1: TabGroup = { type: "group", id: "fg-1-group", activeTabId: "ft-host", tabs: [ftHost] };
    const host: TabInstance = {
      id: "host-tab", panelId: "host", title: "HostT", icon: "svg:icon-host",
      floats: [{ id: "float-1", group: fg1, x: 0, y: 0, width: 300, height: 200, zIndex: 10 }],
    } as unknown as TabInstance;
    setTree({
      type: "split", id: "root", direction: "horizontal", sizes: [100],
      children: [{ type: "group", id: "outer-g", activeTabId: "host-tab", tabs: [host] }],
    } as unknown as LayoutNode);
    const ftHostFn = () =>
      findGroup(getTree(), "fg-1-group")!.tabs.find((t) => t.id === "ft-host")!;

    expect(ftHostFn().title).toBe("Host");

    closeGroup("inner-b");

    expect(findGroup(getTree(), "inner-b")).toBeNull();
    expect(findGroup(getTree(), "inner-a")?.activeTabId).toBe("ia");
    expect(ftHostFn().title).toBe("SK-A-T");
    expect(ftHostFn().icon).toBe("svg:icon-a");
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 92 — 对照（不回归）
// ════════════════════════════════════════════════════════════════════════

describe("票 92 — T6 对照：外层 host-tab 无 titleSource → closeGroup 后 title 保持自身面板 HostT", () => {
  it("关闭 inner-b 后 host title 不被改写（仍 HostT），icon 仍 svg:icon-host", () => {
    setTree(hostTree(null));
    expect(hostTab().title).toBe("Host");

    closeGroup("inner-b");

    expect(findGroup(getTree(), "inner-b")).toBeNull();
    expect(hostTab().title).toBe("HostT");
    expect(hostTab().icon).toBe("svg:icon-host");
  });
});

describe("票 92 — T7 对照：toggleGroupCollapse('inner-a') 后再 closeGroup → 行为不变", () => {
  it("collapse inner-a 后 closeGroup('inner-b') → title 仍同步到幸存的 inner-a（SK-A-T），collapse 状态不动", () => {
    setTree(hostTree());
    setActiveTab("inner-a", "ia");
    toggleGroupCollapse("inner-a");
    expect(findGroup(getTree(), "inner-a")?.visibility).toBe("collapsed");

    closeGroup("inner-b");

    expect(findGroup(getTree(), "inner-a")?.activeTabId).toBe("ia");
    expect(findGroup(getTree(), "inner-a")?.visibility).toBe("collapsed");
    expect(hostTab().title).toBe("SK-A-T");
  });
});
