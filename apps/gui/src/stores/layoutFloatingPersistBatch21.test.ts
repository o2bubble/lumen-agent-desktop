// ── Batch 21 / 票 52 + 53：浮窗 / 原生窗口根的嵌套 ephemeral 过滤与 pruneEmptyGroups ──
//
// 背景（已实测）：`serializeLayout` / `restoreLayout` 对浮窗 / 原生窗口根只剔顶层 ephemeral
// 再 refreshTitles；`tab.layout` / `tab.floats` 里的 ephemeral（settings）照常落盘，
// 「隐藏空组」（inner-junk）也不会被清。
//
// 修复：`cleanRootGroup(group)` —— 组级 ephemeral 过滤（`filterEphemeralTabInstance` +
// 剔顶层 ephemeral tab + activeTabId 修正）再 `pruneEmptyGroups`；null → 丢弃该浮窗/窗口。
// 主树路径（`filterEphemeralTab` + `pruneEmptyGroups`）不变；顶层 ephemeral 整窗丢弃语义不变。
//
// 验收见 .scratch/layout-system-fixes/issues/52-* 与 53-*、spec.md 的 Batch 21 节。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  resetLayout, setTree, getTree, serializeLayout, deserializeLayout, restoreLayout,
  addFloatingPanel, getFloatingPanels, removeFloatingPanel,
  getTauriWindows, removeTauriWindow, setNativeWindowCloserForTest,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";
import type { IconSpec, LayoutNode, TabGroup, TabInstance, WindowTabGroup } from "../types/layout";

// 测试环境没有 __TAURI_INTERNALS__：invoke 会 reject 并打噪声 → mock 成永不 settle 的 Promise。
vi.mock("@tauri-apps/api/core", () => ({
  invoke: () => new Promise(() => {}),
}));

const mkm = (id: string, userManaged = true) => ({
  id, title: id, icon: "default" as IconSpec, defaultView: "main",
  views: [{ id: "main", title: id, render: () => null }],
  ...(userManaged ? {} : { userManaged: false }),
});

const ensurePanels = () => {
  // settings 是系统管理（userManaged:false）→ ephemeral，不写持久化
  if (!getPanel("settings")) registerPanel(mkm("settings", false));
  for (const id of ["host", "sk-a", "sk-b"]) {
    if (!getPanel(id)) registerPanel(mkm(id));
  }
};

const t = (panelId: string, id: string, title = panelId): TabInstance => ({ id, panelId, title });

/** 内层 split：a(1 tab sk-a) | junk(hidden 空组) —— 带 sizes [30, 70]。 */
const innerWithHiddenJunk = (): LayoutNode => ({
  type: "split", id: "inner-split", direction: "horizontal", sizes: [30, 70],
  children: [
    { type: "group", id: "inner-a", activeTabId: "ia", tabs: [t("sk-a", "ia", "A")] } as TabGroup,
    { type: "group", id: "inner-junk", visibility: "hidden", activeTabId: null, tabs: [] } as TabGroup,
  ],
});

/** 内层 split：a(sk-a) | b(sk-b)，无 junk。 */
const innerClean = (): LayoutNode => ({
  type: "split", id: "inner-split", direction: "horizontal", sizes: [50, 50],
  children: [
    { type: "group", id: "inner-a", activeTabId: "ia", tabs: [t("sk-a", "ia", "A")] } as TabGroup,
    { type: "group", id: "inner-b", activeTabId: "ib", tabs: [t("sk-b", "ib", "B")] } as TabGroup,
  ],
});

/** 浮窗 group：host-tab（带 layout = innerWithHiddenJunk）+ tails 正常标签。 */
const fgWithJunk = (): WindowTabGroup => ({
  type: "group", id: "fg-group", activeTabId: "host-tab",
  tabs: [
    { id: "host-tab", panelId: "host", title: "Host", layout: innerWithHiddenJunk() } as TabInstance,
    t("sk-b", "tail-b", "B tail"),
  ],
} as WindowTabGroup);

/** 收集所有 `{id}` 字段值（JSON 走一遍，含嵌套 layout / floats / tauriWindows）。 */
function collectIds(obj: unknown): string[] {
  const ids: string[] = [];
  JSON.stringify(obj, (k, v) => {
    if (k === "id" && typeof v === "string") ids.push(v);
    return v;
  });
  return ids;
}

const createdFloatingIds: string[] = [];
const createdLabels: string[] = [];

/** 通过 restoreLayout 造原生窗口（tauriWindows[] 持久化形状）。 */
function makeTauri(group: TabGroup): string {
  const label = `float-b21-${crypto.randomUUID().slice(0, 8)}`;
  createdLabels.push(label);
  restoreLayout({
    version: 2,
    tree: { type: "group", id: "main-group", tabs: [], activeTabId: null },
    floatingPanels: [],
    tauriWindows: [{
      type: "tauri", id: "tw1", label, x: 100, y: 100, width: 500, height: 400, group,
    }],
  });
  return label;
}

beforeEach(() => {
  resetLayout();
  ensurePanels();
  setNativeWindowCloserForTest(async () => {});
  while (getTauriWindows().length) removeTauriWindow(getTauriWindows()[0].label);
  createdFloatingIds.length = 0;
  createdLabels.length = 0;
  setTree({ type: "group", id: "main-group", tabs: [], activeTabId: null });
});

afterEach(() => {
  while (createdFloatingIds.length) removeFloatingPanel(createdFloatingIds.pop()!);
  while (createdLabels.length) removeTauriWindow(createdLabels.pop()!);
});

// ════════════════════════════════════════════════════════════════════════
//  票 52 — 浮窗 / 原生窗口组的嵌套 ephemeral 过滤
// ════════════════════════════════════════════════════════════════════════

describe("票 52 — serializeLayout：浮窗里的嵌套 ephemeral", () => {
  it("浮窗 host-tab.layout 含 settings → floatingPanels 里不含 settings；正常标签仍在、可 round-trip", () => {
    const id = addFloatingPanel({
      type: "group", id: "fg-group", activeTabId: "host-tab",
      tabs: [{
        id: "host-tab", panelId: "host", title: "Host",
        layout: {
          type: "split", id: "inner-split", direction: "horizontal", sizes: [50, 50],
          children: [
            { type: "group", id: "inner-a", activeTabId: "ia", tabs: [t("sk-a", "ia", "A")] },
            { type: "group", id: "inner-e", activeTabId: "ie", tabs: [t("settings", "ie", "设置")] },
          ],
        },
      }],
    } as WindowTabGroup, 10, 10, 400, 300);
    createdFloatingIds.push(id);
    const saved: any = serializeLayout();
    expect(saved.floatingPanels).toHaveLength(1);
    expect(JSON.stringify(saved.floatingPanels)).not.toContain("settings");
    expect(JSON.stringify(saved.floatingPanels)).not.toContain("\"ie\"");
    // 正常标签（以及空组结构）仍在
    const back = deserializeLayout(JSON.parse(JSON.stringify(saved)));
    expect(back.floatingPanels).toHaveLength(1);
    const tabs = (back.floatingPanels[0].group as any).tabs;
    expect(tabs).toHaveLength(1);
    expect(tabs[0].id).toBe("host-tab");
    expect(tabs[0].layout.children[0].tabs.map((x: any) => x.panelId)).toEqual(["sk-a"]);
    expect(tabs[0].layout.children[1].tabs).toEqual([]);
  });

  it("浮窗 tab.floats 含 settings → 落盘无 settings（该 float 被丢；混合时只剔 ephemeral）", () => {
    const id = addFloatingPanel({
      type: "group", id: "fg-group", activeTabId: "host-tab",
      tabs: [{
        id: "host-tab", panelId: "host", title: "Host",
        floats: [
          {
            type: "floating", id: "fg-eph", x: 10, y: 10, width: 100, height: 100, zIndex: 11,
            group: { type: "group", id: "fg-eph-group", activeTabId: "ft-settings", tabs: [t("settings", "ft-settings", "设置")] },
          },
          {
            type: "floating", id: "fg-mix", x: 20, y: 20, width: 120, height: 120, zIndex: 12,
            group: {
              type: "group", id: "fg-mix-group", activeTabId: "ft-settings",
              tabs: [t("settings", "ft-settings", "设置"), t("sk-a", "ft-a", "A")],
            },
          },
        ],
      }],
    } as WindowTabGroup, 10, 10, 400, 300);
    createdFloatingIds.push(id);
    const saved: any = serializeLayout();
    expect(JSON.stringify(saved.floatingPanels)).not.toContain("ft-settings");
    expect(JSON.stringify(saved.floatingPanels)).not.toContain("fg-eph");
    const tabs = saved.floatingPanels[0].group.tabs;
    expect(tabs[0].floats).toHaveLength(1);
    expect(tabs[0].floats[0].id).toBe("fg-mix");
    expect(tabs[0].floats[0].group.tabs.map((x: any) => x.panelId)).toEqual(["sk-a"]);
    expect(tabs[0].floats[0].group.activeTabId).toBe("ft-a");
  });

  it("浮窗内 tab 既有正常嵌套 layout 又有 floats 时，正常部分完整 round-trip、activeTabId 修正", () => {
    const id = addFloatingPanel({
      type: "group", id: "fg-group", activeTabId: "host-tab",
      tabs: [
        {
          id: "host-tab", panelId: "host", title: "Host",
          layout: innerClean(),
          floats: [{
            type: "floating", id: "fg-mix", x: 20, y: 20, width: 120, height: 120, zIndex: 12,
            group: {
              type: "group", id: "fg-mix-group", activeTabId: "ft-settings",
              tabs: [t("settings", "ft-settings", "设置"), t("sk-b", "ft-b", "B")],
            },
          }],
        },
        {
          id: "host2-tab", panelId: "host", title: "Host2",
          floats: [{
            type: "floating", id: "fg-ok", x: 30, y: 30, width: 120, height: 120, zIndex: 13,
            group: { type: "group", id: "fg-ok-group", activeTabId: "ft-sk-b", tabs: [t("sk-b", "ft-sk-b", "B in float")] },
          }],
        },
      ],
    } as WindowTabGroup, 10, 10, 400, 300);
    createdFloatingIds.push(id);
    const saved: any = serializeLayout();
    const back = deserializeLayout(JSON.parse(JSON.stringify(saved)));
    const tabs: any[] = (back.floatingPanels[0].group as any).tabs;
    expect(tabs.map((x) => x.id)).toEqual(["host-tab", "host2-tab"]);
    expect(tabs[0].layout.children.map((c: any) => c.id)).toEqual(["inner-a", "inner-b"]);
    expect(tabs[0].floats).toHaveLength(1);
    expect(tabs[0].floats[0].id).toBe("fg-mix");
    expect(tabs[0].floats[0].group.tabs).toHaveLength(1);
    expect(tabs[1].floats).toHaveLength(1);
    expect(tabs[1].floats[0].id).toBe("fg-ok");
  });
});

describe("票 52 — 原生窗口（tauriWindows）里的嵌套 ephemeral", () => {
  it("restoreLayout 带 tauriWindows（host-tab.layout 含 settings）→ 恢复后不含 settings，正常标签保留", () => {
    const label = `float-b21-${crypto.randomUUID().slice(0, 8)}`;
    createdLabels.push(label);
    restoreLayout({
      version: 2,
      tree: { type: "group", id: "main-group", tabs: [], activeTabId: null },
      floatingPanels: [],
      tauriWindows: [{
        type: "tauri", id: "tw1", label, x: 100, y: 100, width: 500, height: 400,
        group: {
          type: "group", id: "tw-group", activeTabId: "host-tab",
          tabs: [{
            id: "host-tab", panelId: "host", title: "Host",
            layout: {
              type: "split", id: "inner-split", direction: "horizontal", sizes: [50, 50],
              children: [
                { type: "group", id: "inner-a", activeTabId: "ia", tabs: [t("sk-a", "ia", "A")] },
                { type: "group", id: "inner-e", activeTabId: "ie", tabs: [t("settings", "ie", "设置")] },
              ],
            },
          }],
        },
      }],
    });
    const tws = getTauriWindows();
    expect(tws).toHaveLength(1);
    expect(JSON.stringify(tws)).not.toContain("settings");
    const tabs = (tws[0].group as any).tabs;
    expect(tabs).toHaveLength(1);
    expect(tabs[0].layout.children[0].tabs.map((x: any) => x.panelId)).toEqual(["sk-a"]);
  });

  it("原生窗口序列化同样剔嵌套 settings 与 floats 里的 settings", () => {
    const label = makeTauri({
      type: "group", id: "tw-group", activeTabId: "host-tab",
      tabs: [{
        id: "host-tab", panelId: "host", title: "Host",
        layout: {
          type: "split", id: "inner-split", direction: "horizontal", sizes: [100],
          children: [{ type: "group", id: "inner-e", activeTabId: "ie", tabs: [t("settings", "ie", "设置")] }],
        },
        floats: [{
          type: "floating", id: "fg-eph", x: 10, y: 10, width: 100, height: 100, zIndex: 11,
          group: { type: "group", id: "fg-eph-group", activeTabId: "ft-settings", tabs: [t("settings", "ft-settings", "设置")] },
        }],
      }],
    } as TabGroup);
    expect(label).toBeTruthy();
    const saved: any = serializeLayout();
    expect(saved.tauriWindows).toHaveLength(1);
    expect(JSON.stringify(saved.tauriWindows)).not.toContain("settings");
    expect(JSON.stringify(saved.tauriWindows)).not.toContain("fg-eph");
    const tab = saved.tauriWindows[0].group.tabs[0];
    expect(tab.layout.children[0].tabs).toEqual([]);
    expect("floats" in tab).toBe(false);
  });
});

describe("票 52 — restoreLayout 旧数据自愈 & 顶层语义不变", () => {
  it("restoreLayout 收到旧数据（浮窗 / 窗口内嵌套 settings）→ 恢复后不含 settings", () => {
    const label = `float-b21-${crypto.randomUUID().slice(0, 8)}`;
    createdLabels.push(label);
    restoreLayout({
      version: 2,
      tree: { type: "group", id: "main-group", tabs: [], activeTabId: null },
      floatingPanels: [{
        type: "floating", id: "fp-legacy", x: 10, y: 10, width: 400, height: 300, zIndex: 10,
        group: {
          type: "group", id: "fg-group", activeTabId: "host-tab",
          tabs: [{
            id: "host-tab", panelId: "host", title: "Host",
            layout: {
              type: "split", id: "inner-split", direction: "horizontal", sizes: [50, 50],
              children: [
                { type: "group", id: "inner-a", activeTabId: "ia", tabs: [t("sk-a", "ia", "A")] },
                { type: "group", id: "inner-e", activeTabId: "ie", tabs: [t("settings", "ie", "设置")] },
              ],
            },
            floats: [{
              type: "floating", id: "fg-eph", x: 1, y: 1, width: 50, height: 50, zIndex: 5,
              group: { type: "group", id: "fg-eph-group", tabs: [t("settings", "ft-settings", "设置")], activeTabId: "ft-settings" },
            }],
          }],
        },
      }],
      tauriWindows: [{
        type: "tauri", id: "tw-legacy", label, x: 100, y: 100, width: 500, height: 400,
        group: {
          type: "group", id: "tw-group", activeTabId: "host-tab",
          tabs: [{
            id: "host-tab", panelId: "host", title: "Host",
            layout: {
              type: "split", id: "inner-split", direction: "horizontal", sizes: [100],
              children: [{ type: "group", id: "inner-e", activeTabId: "ie", tabs: [t("settings", "ie", "设置")] }],
            },
          }],
        },
      }],
    });
    const fps = getFloatingPanels();
    const tws = getTauriWindows();
    expect(fps).toHaveLength(1);
    expect(tws).toHaveLength(1);
    expect(JSON.stringify(fps)).not.toContain("settings");
    expect(JSON.stringify(tws)).not.toContain("settings");
    // 正常标签仍在
    expect((fps[0].group as any).tabs[0].layout.children[0].tabs.map((x: any) => x.panelId)).toEqual(["sk-a"]);
    expect((tws[0].group as any).tabs[0].layout.children[0].tabs).toEqual([]);
  });

  it("浮窗顶层混入 ephemeral → 整窗丢弃（既有语义不变）", () => {
    const id = addFloatingPanel({
      type: "group", id: "fg-group", activeTabId: "tt-1",
      tabs: [t("settings", "tt-1", "设置"), t("sk-a", "tt-2", "A")],
    } as WindowTabGroup, 10, 10, 400, 300);
    createdFloatingIds.push(id);
    const saved: any = serializeLayout();
    expect(saved.floatingPanels).toEqual([]);
  });

  it("主树对照组：浮窗 / 窗口已存在时主树的嵌套 ephemeral 仍被剔（不回归）", () => {
    setTree({
      type: "split", id: "root", direction: "horizontal", sizes: [100],
      children: [
        {
          type: "group", id: "outer-g", activeTabId: "host-tab",
          tabs: [{
            id: "host-tab", panelId: "host", title: "Host",
            layout: {
              type: "split", id: "inner-split", direction: "horizontal", sizes: [50, 50],
              children: [
                { type: "group", id: "inner-a", activeTabId: "ia", tabs: [t("sk-a", "ia", "A")] },
                { type: "group", id: "inner-e", activeTabId: "ie", tabs: [t("settings", "ie", "设置")] },
              ],
            },
          }],
        },
      ],
    } as LayoutNode);
    const saved: any = serializeLayout();
    expect(JSON.stringify(saved.tree)).not.toContain("settings");
    expect(saved.tree.children[0].tabs[0].layout.children[1].tabs).toEqual([]);
  });

  it("顶层正常标签 + 嵌套正常标签的浮窗整体 round-trip（对照，不该被误删）", () => {
    const id = addFloatingPanel({
      type: "group", id: "fg-group", activeTabId: "host-tab",
      tabs: [
        { id: "host-tab", panelId: "host", title: "Host", layout: innerClean() } as TabInstance,
        t("sk-b", "tail-b", "B tail"),
      ],
    } as WindowTabGroup, 10, 10, 400, 300);
    createdFloatingIds.push(id);
    const saved: any = serializeLayout();
    expect(saved.floatingPanels).toHaveLength(1);
    const back = deserializeLayout(JSON.parse(JSON.stringify(saved)));
    expect((back.floatingPanels[0].group as any).tabs.map((x: any) => x.id)).toEqual(["host-tab", "tail-b"]);
    expect((back.floatingPanels[0].group as any).tabs[0].layout.children.map((c: any) => c.id)).toEqual(["inner-a", "inner-b"]);
  });
});

// ════════════════════════════════════════════════════════════════════════
//  票 53 — 浮窗 / 原生窗口组的 pruneEmptyGroups
// ════════════════════════════════════════════════════════════════════════

describe("票 53 — serializeLayout：浮窗 / 原生窗口里的隐藏空组", () => {
  it("浮窗 host-tab.layout 有 inner-junk（hidden 空组）→ 序列化不含 inner-junk、sizes 归一", () => {
    const id = addFloatingPanel(fgWithJunk(), 10, 10, 400, 300);
    createdFloatingIds.push(id);
    const saved: any = serializeLayout();
    expect(saved.floatingPanels).toHaveLength(1);
    expect(collectIds(saved.floatingPanels)).not.toContain("inner-junk");
    const layout = saved.floatingPanels[0].group.tabs[0].layout;
    expect(layout.children.map((c: any) => c.id)).toEqual(["inner-a"]);
    expect(layout.sizes).toEqual([100]);
    // 正常标签仍在
    expect(saved.floatingPanels[0].group.tabs.map((x: any) => x.id)).toEqual(["host-tab", "tail-b"]);
  });

  it("原生窗口同样清掉 inner-junk、sizes 归一", () => {
    const label = makeTauri(fgWithJunk() as unknown as TabGroup);
    expect(label).toBeTruthy();
    const saved: any = serializeLayout();
    expect(saved.tauriWindows).toHaveLength(1);
    expect(collectIds(saved.tauriWindows)).not.toContain("inner-junk");
    const layout = saved.tauriWindows[0].group.tabs[0].layout;
    expect(layout.children.map((c: any) => c.id)).toEqual(["inner-a"]);
    expect(layout.sizes).toEqual([100]);
  });

  it("内层只有 hidden 空组（整棵 layout 空壳）→ 标签保留、layout 保原样（与主树同规则，不丢标签）", () => {
    const id = addFloatingPanel({
      type: "group", id: "fg-group", activeTabId: "host-tab",
      tabs: [{
        id: "host-tab", panelId: "host", title: "Host",
        layout: { type: "group", id: "only-junk", visibility: "hidden", activeTabId: null, tabs: [] },
      }],
    } as WindowTabGroup, 10, 10, 400, 300);
    createdFloatingIds.push(id);
    const saved: any = serializeLayout();
    expect(saved.floatingPanels).toHaveLength(1);
    expect(saved.floatingPanels[0].group.tabs).toHaveLength(1);
    expect(saved.floatingPanels[0].group.tabs[0].id).toBe("host-tab");
  });
});

describe("票 53 — restoreLayout：旧数据里的浮窗/窗口隐藏空壳被清", () => {
  it("restoreLayout 旧数据的浮窗 / 窗口内层 inner-junk 被清、sizes 归一", () => {
    const label = `float-b21-${crypto.randomUUID().slice(0, 8)}`;
    createdLabels.push(label);
    restoreLayout({
      version: 2,
      tree: { type: "group", id: "main-group", tabs: [], activeTabId: null },
      floatingPanels: [{
        type: "floating", id: "fp-legacy", x: 10, y: 10, width: 400, height: 300, zIndex: 10,
        group: {
          type: "group", id: "fg-group", activeTabId: "host-tab",
          tabs: [{
            id: "host-tab", panelId: "host", title: "Host",
            layout: {
              type: "split", id: "inner-split", direction: "horizontal", sizes: [30, 70],
              children: [
                { type: "group", id: "inner-a", activeTabId: "ia", tabs: [t("sk-a", "ia", "A")] },
                { type: "group", id: "inner-junk", visibility: "hidden", activeTabId: null, tabs: [] },
              ],
            },
          }],
        },
      }],
      tauriWindows: [{
        type: "tauri", id: "tw-legacy", label, x: 100, y: 100, width: 500, height: 400,
        group: {
          type: "group", id: "tw-group", activeTabId: "host-tab",
          tabs: [{
            id: "host-tab", panelId: "host", title: "Host",
            layout: {
              type: "split", id: "inner-split", direction: "horizontal", sizes: [30, 70],
              children: [
                { type: "group", id: "inner-a", activeTabId: "ia", tabs: [t("sk-a", "ia", "A")] },
                { type: "group", id: "inner-junk", visibility: "hidden", activeTabId: null, tabs: [] },
              ],
            },
          }],
        },
      }],
    });
    const fps = getFloatingPanels();
    const tws = getTauriWindows();
    expect(fps).toHaveLength(1);
    expect(tws).toHaveLength(1);
    const fpLayout = (fps[0].group as any).tabs[0].layout;
    const twLayout = (tws[0].group as any).tabs[0].layout;
    for (const layout of [fpLayout, twLayout]) {
      expect(layout.children.map((c: any) => c.id)).toEqual(["inner-a"]);
      expect(layout.sizes).toEqual([100]);
    }
    expect(collectIds(fps)).not.toContain("inner-junk");
    expect(collectIds(tws)).not.toContain("inner-junk");
  });

  it("整个浮窗 / 原生窗口组是 hidden 空组 → restoreLayout 丢弃该条目", () => {
    const label = `float-b21-${crypto.randomUUID().slice(0, 8)}`;
    createdLabels.push(label);
    restoreLayout({
      version: 2,
      tree: { type: "group", id: "main-group", tabs: [], activeTabId: null },
      floatingPanels: [{
        type: "floating", id: "fp-junk", x: 10, y: 10, width: 400, height: 300, zIndex: 10,
        group: { type: "group", id: "fg-junk", visibility: "hidden", activeTabId: null, tabs: [] },
      }],
      tauriWindows: [{
        type: "tauri", id: "tw-junk", label, x: 100, y: 100, width: 500, height: 400,
        group: { type: "group", id: "tw-junk-group", visibility: "hidden", activeTabId: null, tabs: [] },
      }],
    });
    expect(getFloatingPanels()).toEqual([]);
    expect(getTauriWindows()).toEqual([]);
  });
});

describe("票 53 — serializeLayout：整组是 hidden 空组 → 丢弃该浮窗 / 窗口", () => {
  it("浮窗 group 自身 hidden 且无标签 → floatingPanels 不含它", () => {
    const id = addFloatingPanel({
      type: "group", id: "fg-junk", visibility: "hidden", activeTabId: null, tabs: [],
    } as WindowTabGroup, 10, 10, 400, 300);
    createdFloatingIds.push(id);
    const saved: any = serializeLayout();
    expect(saved.floatingPanels).toEqual([]);
    expect(collectIds(saved.floatingPanels)).not.toContain("fg-junk");
  });

  it("原生窗口 group 自身 hidden 且无标签 → tauriWindows 不含它", () => {
    const label = `float-b21-${crypto.randomUUID().slice(0, 8)}`;
    createdLabels.push(label);
    restoreLayout({
      version: 2,
      tree: { type: "group", id: "main-group", tabs: [], activeTabId: null },
      floatingPanels: [],
      tauriWindows: [{
        type: "tauri", id: "tw-junk", label, x: 100, y: 100, width: 500, height: 400,
        group: { type: "group", id: "tw-junk-group", visibility: "hidden", activeTabId: null, tabs: [] },
      }],
    });
    const saved: any = serializeLayout();
    expect(saved.tauriWindows).toEqual([]);
    expect(collectIds(saved.tauriWindows)).not.toContain("tw-junk");
  });
});

describe("票 53 — 主树对照组不回归", () => {
  it("主树内层 layout 的 hidden 空组仍被清、sizes 归一", () => {
    setTree({
      type: "split", id: "root", direction: "horizontal", sizes: [100],
      children: [
        {
          type: "group", id: "outer-g", activeTabId: "host-tab",
          tabs: [{
            id: "host-tab", panelId: "host", title: "Host",
            layout: innerWithHiddenJunk(),
          }],
        },
      ],
    } as LayoutNode);
    const saved: any = serializeLayout();
    expect(collectIds(saved.tree)).not.toContain("inner-junk");
    const layout = saved.tree.children[0].tabs[0].layout;
    expect(layout.children.map((c: any) => c.id)).toEqual(["inner-a"]);
    expect(layout.sizes).toEqual([100]);
    expect(collectIds(getTree())).toContain("inner-junk"); // 内存树不被就地改
  });
});