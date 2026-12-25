// ── Batch 60（2026-12-24）— 票 105：createTabLayout / createEmptyTabLayout 把带 tab.floats 的原标签整份移进内部布局 ──
//
// 形状（探针 __b60_probe5/6.test.ts 实测）：
//   win-group → host-tab(floats: fg-1 → fg-1-group[ft1(sk-c)]) + plain(other)
//   `host-tab` 无 layout、无 children
//
// 根因：`createTabLayout`（layoutStore.ts 约 4269）/ `createEmptyTabLayout`（约 4313）
//   用 `const original = { ...ref }` —— 内部布局里那份 `host-tab` 副本也带 floats:1
//   （外层 `host-tab` 仍 floats:1）→ `findAllPanelLocations("sk-c")` 返回 2 条
//   （内部 group 一份 + win-group 一份），`findPanelLocation` 取第一处（内部）。
//   修法：`const { floats: _f, ...original } = ref` —— 外层标签保留 floats，内部副本不带。
//
// 票 105「验收」清单：
//   - T1 形状带 floats：`createTabLayout("win-group","host-tab","sk-a") === true`
//     → 外层 `host-tab.floats` 仍 1；内部副本 `floats === undefined / 0`；
//     `findAllPanelLocations("sk-c")` 只 1 条（`outerGroupId === "win-group"`）；
//     `findPanelLocation("sk-c")?.tabFloatId === "fg-1"`；
//   - T2 同形状：`createEmptyTabLayout("win-group","host-tab","left") === true`
//     → 同上（内部副本无 floats、外层仍 1）；
//   - C1 对照：无 floats 的 `host-tab` `createTabLayout` / `createEmptyTabLayout` 仍正常（不回归）；
//   - C2 对照：`createTabLayout` 对已有 layout / 复合标签 / 同 panelId / 未注册面板 / 缺标签仍 false（不回归）。
//
// 说明：面板标题按 registry 取（`panelMetaOf` → `getPanel(panelId).title`）：
//   `host` → "HostT"、`sk-a` → "SK-A-T"、`sk-b` → "SK-B-T"、`sk-c` → "SK-C-T"、`other` → "OtherT"。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  resetLayout, getTree, setTree, findGroup, createTabLayout, createEmptyTabLayout,
  findAllPanelLocations, findPanelLocation,
  getFloatingPanels, removeFloatingPanel, getTauriWindows, removeTauriWindow,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";
import { clearStatusMessages } from "./statusMsgStore";
import type { IconSpec, LayoutNode, TabFloatingWindow, TabGroup, TabInstance } from "../types/layout";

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

/** host-tab 自带的 floats：fg-1 → fg-1-group[ft1(sk-c)]（票 105 探针同形）。 */
function hostFloats(): TabFloatingWindow[] {
  return [{
    type: "floating", id: "fg-1", x: 20, y: 30, width: 300, height: 200, zIndex: 10,
    group: {
      type: "group", id: "fg-1-group", activeTabId: "ft1",
      tabs: [tab("ft1", "sk-c", "SK-C-T")],
    } as unknown as TabGroup,
  }] as unknown as TabFloatingWindow[];
}

/** 主树形状：win-group → host-tab(可选带 floats) + plain(other)。 */
function hostTree(withFloats: boolean): LayoutNode {
  const host: TabInstance = {
    id: "host-tab", panelId: "host", title: "HostT", icon: "svg:icon-host",
  } as TabInstance;
  if (withFloats) (host as unknown as { floats?: TabFloatingWindow[] }).floats = hostFloats();
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "win-group", activeTabId: "host-tab",
      tabs: [host, tab("plain", "other", "OtherT")],
    } as unknown as TabGroup],
  } as unknown as LayoutNode;
}

const outerHost = () => findGroup(getTree(), "win-group")!.tabs.find((t) => t.id === "host-tab")!;

/** 收集内部 layout 里所有 host-tab 副本（内部组里的那份）。 */
function innerHostCopies(): TabInstance[] {
  const out: TabInstance[] = [];
  const walk = (n: LayoutNode | undefined) => {
    if (!n) return;
    if (n.type === "split") { n.children.forEach(walk); return; }
    for (const t of n.tabs) {
      if (t.id === "host-tab") out.push(t);
      walk(t.layout);
    }
  };
  walk(outerHost().layout);
  return out;
}

/** 内部 layout 里所有组（按出现顺序）。 */
function innerGroups(): TabGroup[] {
  const out: TabGroup[] = [];
  const walk = (n: LayoutNode | undefined) => {
    if (!n) return;
    if (n.type === "split") { n.children.forEach(walk); return; }
    out.push(n);
    for (const t of n.tabs) walk(t.layout);
  };
  walk(outerHost().layout);
  return out;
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
//  票 105 — T1 createTabLayout：内部副本不带 floats，外层保留
// ════════════════════════════════════════════════════════════════════════

describe("票 105 — T1 createTabLayout（host-tab 带 floats）→ 外层 floats 1、内部副本无 floats、loc 只 1 条", () => {
  it("createTabLayout === true；外层 host-tab.floats 1 个；内部 host-tab 副本无 floats；findAllPanelLocations('sk-c') 仅 1 条且 outerGroupId==='win-group'；findPanelLocation('sk-c')?.tabFloatId==='fg-1'", () => {
    setTree(hostTree(true));

    // 前置：只有外层一份（floats 挂在 host-tab 上）
    expect(findAllPanelLocations("sk-c")).toHaveLength(1);
    expect(outerHost().floats).toHaveLength(1);

    expect(createTabLayout("win-group", "host-tab", "sk-a")).toBe(true);

    // 外层标签仍保留 floats 1 个
    expect(outerHost().floats).toHaveLength(1);
    expect(outerHost().floats![0].id).toBe("fg-1");

    // 内部布局里那份 host-tab 副本不能带 floats
    const copies = innerHostCopies();
    expect(copies.length).toBeGreaterThanOrEqual(1);
    for (const c of copies) {
      expect(c.floats?.length ?? 0).toBe(0);
    }

    // 内部布局是 split：原面板组 + 新面板组
    expect(outerHost().layout!.type).toBe("split");
    expect(innerGroups().some((g) => g.tabs.some((t) => t.panelId === "sk-a"))).toBe(true);

    // 同一 float 不得被算成两处
    const locs = findAllPanelLocations("sk-c");
    expect(locs).toHaveLength(1);
    expect(locs[0].where).toBe("tree");
    expect("outerGroupId" in locs[0] ? locs[0].outerGroupId : undefined).toBe("win-group");

    // findPanelLocation 取第一处：仍命中外层那份（tabFloatId fg-1）
    expect(findPanelLocation("sk-c")?.tabFloatId).toBe("fg-1");
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 105 — T2 createEmptyTabLayout：同款
// ════════════════════════════════════════════════════════════════════════

describe("票 105 — T2 createEmptyTabLayout（host-tab 带 floats）→ 外层 floats 1、内部副本无 floats、loc 只 1 条", () => {
  it("createEmptyTabLayout('win-group','host-tab','left') === true；外层 host-tab.floats 1 个；内部副本无 floats；findAllPanelLocations('sk-c') 仅 1 条（outerGroupId==='win-group'）；findPanelLocation('sk-c')?.tabFloatId==='fg-1'", () => {
    setTree(hostTree(true));

    expect(findAllPanelLocations("sk-c")).toHaveLength(1);

    expect(createEmptyTabLayout("win-group", "host-tab", "left")).toBe(true);

    // 外层标签仍保留 floats 1 个
    expect(outerHost().floats).toHaveLength(1);
    expect(outerHost().floats![0].id).toBe("fg-1");

    // 内部布局里那份 host-tab 副本不能带 floats
    const copies = innerHostCopies();
    expect(copies.length).toBeGreaterThanOrEqual(1);
    for (const c of copies) {
      expect(c.floats?.length ?? 0).toBe(0);
    }

    // 朝左：children = [emptyGroup, originalGroup]
    const layout = outerHost().layout!;
    expect(layout.type).toBe("split");
    const children = (layout as unknown as { children: LayoutNode[] }).children;
    expect(children).toHaveLength(2);
    expect((children[0] as unknown as TabGroup).tabs.length).toBe(0);
    expect((children[1] as unknown as TabGroup).tabs.some((t) => t.id === "host-tab")).toBe(true);

    // 同一 float 不得被算成两处
    const locs = findAllPanelLocations("sk-c");
    expect(locs).toHaveLength(1);
    expect(locs[0].where).toBe("tree");
    expect("outerGroupId" in locs[0] ? locs[0].outerGroupId : undefined).toBe("win-group");

    // findPanelLocation 取第一处：仍命中外层那份（tabFloatId fg-1）
    expect(findPanelLocation("sk-c")?.tabFloatId).toBe("fg-1");
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 105 — C1 对照（不回归）：无 floats 的 host-tab 正常
// ════════════════════════════════════════════════════════════════════════

describe("票 105 — C1 对照（不回归）：无 floats 的 host-tab createTabLayout / createEmptyTabLayout 仍正常", () => {
  it("createTabLayout：split 两半、内部 host-tab 副本无 floats、findAllPanelLocations('sk-a') 1 条", () => {
    setTree(hostTree(false));

    expect(createTabLayout("win-group", "host-tab", "sk-a")).toBe(true);

    expect(outerHost().layout!.type).toBe("split");
    const children = (outerHost().layout as unknown as { children: LayoutNode[] }).children;
    expect(children).toHaveLength(2);
    expect((children[0] as unknown as TabGroup).tabs.some((t) => t.id === "host-tab")).toBe(true);
    expect((children[1] as unknown as TabGroup).tabs.some((t) => t.panelId === "sk-a")).toBe(true);
    expect(outerHost().floats?.length ?? 0).toBe(0);
    for (const c of innerHostCopies()) expect(c.floats?.length ?? 0).toBe(0);
    expect(findAllPanelLocations("sk-a")).toHaveLength(1);
  });

  it("createEmptyTabLayout：空组 + 原标签组、内部 host-tab 副本无 floats", () => {
    setTree(hostTree(false));

    expect(createEmptyTabLayout("win-group", "host-tab", "right")).toBe(true);

    const layout = outerHost().layout!;
    expect(layout.type).toBe("split");
    const children = (layout as unknown as { children: LayoutNode[] }).children;
    expect(children).toHaveLength(2);
    expect((children[0] as unknown as TabGroup).tabs.some((t) => t.id === "host-tab")).toBe(true);
    expect((children[1] as unknown as TabGroup).tabs.length).toBe(0);
    expect(outerHost().floats?.length ?? 0).toBe(0);
    for (const c of innerHostCopies()) expect(c.floats?.length ?? 0).toBe(0);
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 105 — C2 对照（不回归）：createTabLayout 既有拒绝条件不变
// ════════════════════════════════════════════════════════════════════════

describe("票 105 — C2 对照（不回归）：createTabLayout 对已有 layout / 复合标签 / 同 panelId / 未注册面板 / 缺标签仍 false", () => {
  it("已有 layout → false；复合标签 → false；同 panelId → false；未注册面板 → false；缺标签 → false", () => {
    setTree(hostTree(true));
    expect(createTabLayout("win-group", "host-tab", "sk-a")).toBe(true);
    // 已有 layout：不重建
    expect(createTabLayout("win-group", "host-tab", "sk-b")).toBe(false);
    expect(createTabLayout("win-group", "host-tab", "host")).toBe(false);

    // 复合标签
    const comp: TabInstance = {
      id: "comp", panelId: "", title: "Comp",
      children: [tab("ca", "sk-a", "SK-A-T"), tab("cb", "sk-b", "SK-B-T")],
      activeChildId: "ca",
    } as unknown as TabInstance;
    const tree: LayoutNode = {
      type: "group", id: "win-group", activeTabId: "host-tab",
      tabs: [tab("host-tab", "host", "HostT"), comp],
    } as unknown as LayoutNode;
    setTree(tree);
    expect(createTabLayout("win-group", "comp", "sk-c")).toBe(false);
    // 同 panelId 拒绝
    expect(createTabLayout("win-group", "host-tab", "host")).toBe(false);
    // 未注册面板拒绝
    expect(createTabLayout("win-group", "host-tab", "not-a-panel")).toBe(false);
    // 缺标签 / 缺组拒绝
    expect(createTabLayout("win-group", "no-such-tab", "sk-a")).toBe(false);
    expect(createTabLayout("no-such-group", "host-tab", "sk-a")).toBe(false);
    // 全部拒绝后 host-tab 仍无 layout（树不变）
    expect(outerHost().layout).toBeUndefined();
  });
});
