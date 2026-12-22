// ── Batch 25：tab.floats[].group 兼容 split 根（票 57 + 票 58）──
//
// 契约不一致（已实测）：store 多处（`removeTabFromFloatGroup` / `mapTabFloatGroup` /
// `pullTitle` / `pruneEmptyGroups` / `filterEphemeralTabInstance` 的注释）都写
// 「`tab.floats[].group` 兼容 split 根」，但：
//  · 票 57：`filterEphemeralTabInstance` 的 float 分支做 `group.tabs.length === 0`
//    → split 根没有 `tabs` → `serializeLayout()` 抛 TypeError（持久化整体崩）。
//  · 票 58：`deserializeTabFloats` 里 `group.type !== "group" || group.tabs.length === 0`
//    → split 根 float 被静默丢弃（`findPanelLocation("sk-a")` 为 null）。
//
// 验收见 .scratch/layout-system-fixes/issues/57、58，逐条落在下面的 it 里。

import { describe, it, expect, beforeEach } from "vitest";
import {
  resetLayout, setTree, serializeLayout, deserializeLayout, restoreLayout,
  findPanelLocation, getTree, findGroup,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";
import type { LayoutNode } from "../types/layout";

const mkm = (id: string, userManaged = true) => ({
  id, title: id, icon: "default" as const, defaultView: "main",
  views: [{ id: "main", title: id, render: () => null }],
  ...(userManaged ? {} : { userManaged: false }),
});

const ensurePanels = () => {
  // settings 是系统管理（userManaged:false）→ ephemeral，不写持久化
  if (!getPanel("settings")) registerPanel(mkm("settings", false));
  for (const id of ["host", "sk-a", "sk-b", "other"]) {
    if (!getPanel(id)) registerPanel(mkm(id));
  }
};

/**
 * split 根 float（票 57 的实测形状）：
 *   inner-split → fg-a(sk-a|settings) | fg-b(sk-b)
 * 即一个 split 根 float，其中 fg-a 里混着 1 个 normal + 1 个 ephemeral 标签。
 * 宿主是 outer-g 的 host-tab；宿主自己另有 inner layout（inner-a/inner-b，用 `other` 占位）。
 */
function splitRootFloatTree(): LayoutNode {
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "outer-g", activeTabId: "host-tab",
      tabs: [{
        id: "host-tab", panelId: "host", title: "Host",
        layout: {
          type: "split", id: "inner-split", direction: "horizontal", sizes: [50, 50],
          children: [
            // 宿主自己的内部布局用占位面板 `other` —— 让 sk-a / sk-b **只**出现在 split 根 float 里
            // （否则前序遍历先命中 inner-a 的 sk-a，定位不到 tabFloatId）。
            { type: "group", id: "inner-a", activeTabId: "ia", tabs: [{ id: "ia", panelId: "other", title: "IA" }] },
            { type: "group", id: "inner-b", activeTabId: "ib", tabs: [{ id: "ib", panelId: "other", title: "IB" }] },
          ],
        },
        floats: [{
          type: "floating", id: "fg-1", x: 10, y: 10, width: 300, height: 200, zIndex: 11,
          group: {
            type: "split", id: "fg-1-split", direction: "horizontal", sizes: [50, 50],
            children: [
              {
                type: "group", id: "fg-a", activeTabId: "ft-a",
                tabs: [
                  { id: "ft-a", panelId: "sk-a", title: "A in float" },
                  { id: "ft-settings", panelId: "settings", title: "设置" },
                ],
              },
              {
                type: "group", id: "fg-b", activeTabId: "ft-b",
                tabs: [{ id: "ft-b", panelId: "sk-b", title: "B in float" }],
              },
            ],
          },
        }],
      }],
    }],
  } as any;
}

/** split 根 float，两个组里都只有 ephemeral（settings）→ 整 float 应被丢。 */
function allEphemeralSplitFloatTree(): LayoutNode {
  const t = splitRootFloatTree() as any;
  t.children[0].tabs[0].floats[0].group = {
    type: "split", id: "fg-e-split", direction: "horizontal", sizes: [50, 50],
    children: [
      { type: "group", id: "fg-e-a", activeTabId: "ft-ea", tabs: [{ id: "ft-ea", panelId: "settings", title: "设置" }] },
      { type: "group", id: "fg-e-b", activeTabId: "ft-eb", tabs: [{ id: "ft-eb", panelId: "settings", title: "设置2" }] },
    ],
  };
  return t;
}

/** 传统 group 根 float（不回归的对照组）。 */
function groupRootFloatTree(): LayoutNode {
  const t = splitRootFloatTree() as any;
  t.children[0].tabs[0].floats[0].group = {
    type: "group", id: "fg-group", activeTabId: "ft-a",
    tabs: [{ id: "ft-a", panelId: "sk-a", title: "A in float" }],
  };
  return t;
}

/** 旧持久化数据（legacy）：split 根 float，直接喂 deserializeLayout / restoreLayout。 */
function legacySplitRootData() {
  const tree = splitRootFloatTree() as any;
  return {
    version: 2,
    tree: { type: "split", id: "root", direction: "horizontal", sizes: [100], children: tree.children },
    floatingPanels: [],
    tauriWindows: [],
  };
}

beforeEach(() => {
  resetLayout();
  ensurePanels();
});

describe("票 57 — filterEphemeralTabInstance 的 float 分支兼容 split 根（serializeLayout 不崩）", () => {
  it("split 根 float（正常 + ephemeral 混合）→ serializeLayout 不抛，保留 split 根、正常标签保留、无 settings", () => {
    setTree(splitRootFloatTree());
    // 修复前：这里直接 TypeError: Cannot read properties of undefined (reading 'length')
    const saved: any = serializeLayout();
    const tab = saved.tree.children[0].tabs[0];
    expect(tab.floats).toHaveLength(1);
    expect(tab.floats[0].id).toBe("fg-1");
    expect(tab.floats[0].group.type).toBe("split");
    // fg-a 剔掉 settings、留下 sk-a；fg-b（sk-b）照旧
    const [a, b] = tab.floats[0].group.children;
    expect(a.tabs.map((x: any) => x.panelId)).toEqual(["sk-a"]);
    expect(a.tabs[0].id).toBe("ft-a");
    expect(b.tabs.map((x: any) => x.panelId)).toEqual(["sk-b"]);
    // 整份持久化串里没有 settings 浮窗
    expect(JSON.stringify(saved)).not.toContain("settings");
    expect(JSON.stringify(saved)).not.toContain("ft-settings");
  });

  it("split 根 float 里的 fg-a 原本 activeTabId 指向被剔掉的 settings → 激活回落到留下的标签", () => {
    const t = splitRootFloatTree() as any;
    t.children[0].tabs[0].floats[0].group.children[0].activeTabId = "ft-settings";
    setTree(t);
    const saved: any = serializeLayout();
    const a = saved.tree.children[0].tabs[0].floats[0].group.children[0];
    expect(a.tabs.map((x: any) => x.id)).toEqual(["ft-a"]);
    expect(a.activeTabId).toBe("ft-a");
  });

  it("split 根全是 ephemeral → 整 float 被丢（host-tab 无 floats 字段）", () => {
    setTree(allEphemeralSplitFloatTree());
    const saved: any = serializeLayout();
    const tab = saved.tree.children[0].tabs[0];
    expect("floats" in tab).toBe(false);
    expect(JSON.stringify(saved)).not.toContain("fg-1");
    expect(JSON.stringify(saved)).not.toContain("fg-e-split");
  });

  it("group 根普通情形不回归：正常 float 照写，ephemeral float 照丢", () => {
    const t = splitRootFloatTree() as any;
    // 一个正常 group 根 float + 一个 ephemeral group 根 float
    t.children[0].tabs[0].floats = [
      {
        type: "floating", id: "fg-ok", x: 20, y: 20, width: 120, height: 120, zIndex: 12,
        group: { type: "group", id: "fg-ok-group", activeTabId: "ft-sk-b", tabs: [{ id: "ft-sk-b", panelId: "sk-b", title: "B in float" }] },
      },
      {
        type: "floating", id: "fg-eph", x: 10, y: 10, width: 100, height: 100, zIndex: 11,
        group: { type: "group", id: "fg-eph-group", activeTabId: "ft-settings", tabs: [{ id: "ft-settings", panelId: "settings", title: "设置" }] },
      },
    ];
    setTree(t);
    const saved: any = serializeLayout();
    const tab = saved.tree.children[0].tabs[0];
    expect(tab.floats).toHaveLength(1);
    expect(tab.floats[0].id).toBe("fg-ok");
    expect(tab.floats[0].group.type).toBe("group");
    expect(tab.floats[0].group.tabs.map((x: any) => x.panelId)).toEqual(["sk-b"]);
    expect(JSON.stringify(saved)).not.toContain("fg-eph");
  });

  it("serialize 不就地改内存树（split 根 float 仍两份标签）", () => {
    setTree(splitRootFloatTree());
    serializeLayout();
    const mem = findGroup(getTree(), "outer-g")!.tabs[0];
    expect(mem.floats).toHaveLength(1);
    expect((mem.floats![0].group as any).children[0].tabs).toHaveLength(2);
  });

  it("unpruned 空 split 根（children 全是空组）→ pruneEmptyGroups 的 float 分支也丢该 float", () => {
    const t = splitRootFloatTree() as any;
    t.children[0].tabs[0].floats[0].group = {
      type: "split", id: "fg-empty-split", direction: "horizontal", sizes: [50, 50],
      children: [
        { type: "group", id: "fg-e1", activeTabId: null, tabs: [] },
        { type: "group", id: "fg-e2", activeTabId: null, tabs: [] },
      ],
    };
    setTree(t);
    const saved: any = serializeLayout();
    expect("floats" in saved.tree.children[0].tabs[0]).toBe(false);
    expect(JSON.stringify(saved)).not.toContain("fg-empty-split");
  });
});

describe("票 58 — deserializeTabFloats 接受 split 根", () => {
  it("deserializeLayout 收到 split 根 float → 保留（floats.length === 1、group.type === split）", () => {
    const back = deserializeLayout(legacySplitRootData());
    const tab = (back.tree as any).children[0].tabs[0];
    expect(tab.floats).toHaveLength(1);
    expect(tab.floats[0].id).toBe("fg-1");
    expect(tab.floats[0].group.type).toBe("split");
    expect(tab.floats[0].group.children).toHaveLength(2);
    expect(tab.floats[0].group.children[0].id).toBe("fg-a");
    expect(tab.floats[0].group.children[1].id).toBe("fg-b");
  });

  it("restoreLayout 收到 split 根 float → 保留，findPanelLocation(\"sk-a\") 非 null", () => {
    resetLayout();
    // 先把主树清成不含 sk-a/sk-b 的空布局，让命中只能来自浮窗
    setTree({ type: "group", id: "outer-g", activeTabId: null, tabs: [] } as any);
    restoreLayout(legacySplitRootData());
    const tab = (getTree() as any).children[0].tabs[0];
    expect(tab.floats).toHaveLength(1);
    expect(tab.floats[0].group.type).toBe("split");
    const loc = findPanelLocation("sk-a");
    expect(loc).not.toBeNull();
    expect(loc!.where).toBe("tree");
    expect((loc as any).tabFloatId).toBe("fg-1");
    // split 根两个子组里的面板也都能定位到
    expect((findPanelLocation("sk-b") as any).tabFloatId).toBe("fg-1");
  });

  it("空 split / 空 group float → 被丢弃", () => {
    const data = legacySplitRootData() as any;
    const tab = data.tree.children[0].tabs[0];
    tab.floats = [
      {
        type: "floating", id: "fg-empty-split", x: 1, y: 1, width: 100, height: 100, zIndex: 10,
        group: {
          type: "split", id: "fg-es-split", direction: "horizontal", sizes: [50, 50],
          children: [
            { type: "group", id: "fg-es-a", activeTabId: null, tabs: [] },
            { type: "group", id: "fg-es-b", activeTabId: null, tabs: [] },
          ],
        },
      },
      {
        type: "floating", id: "fg-empty-group", x: 1, y: 1, width: 100, height: 100, zIndex: 11,
        group: { type: "group", id: "fg-eg", activeTabId: null, tabs: [] },
      },
    ];
    const back = deserializeLayout(data);
    const outTab = (back.tree as any).children[0].tabs[0];
    expect("floats" in outTab).toBe(false);
  });

  it("split 根 float 混有空子组 → 只要还有标签就保留（空子组不丢整个 float）", () => {
    const data = legacySplitRootData() as any;
    const tab = data.tree.children[0].tabs[0];
    tab.floats = [{
      type: "floating", id: "fg-mixed-empty", x: 1, y: 1, width: 100, height: 100, zIndex: 10,
      group: {
        type: "split", id: "fg-me-split", direction: "horizontal", sizes: [50, 50],
        children: [
          { type: "group", id: "fg-me-a", activeTabId: "ft-a", tabs: [{ id: "ft-a", panelId: "sk-a", title: "A" }] },
          { type: "group", id: "fg-me-b", activeTabId: null, tabs: [] },
        ],
      },
    }];
    const back = deserializeLayout(data);
    const outTab = (back.tree as any).children[0].tabs[0];
    expect(outTab.floats).toHaveLength(1);
    expect(outTab.floats[0].group.type).toBe("split");
  });

  it("group 根普通情形不回归：正常 float 照旧保留", () => {
    const data = legacySplitRootData() as any;
    const tab = data.tree.children[0].tabs[0];
    tab.floats = [{
      type: "floating", id: "fg-group", x: 20, y: 20, width: 120, height: 120, zIndex: 12,
      group: { type: "group", id: "fg-group", activeTabId: "ft-a", tabs: [{ id: "ft-a", panelId: "sk-b", title: "B" }] },
    }];
    const back = deserializeLayout(data);
    const outTab = (back.tree as any).children[0].tabs[0];
    expect(outTab.floats).toHaveLength(1);
    expect(outTab.floats[0].group.type).toBe("group");
    expect(outTab.floats[0].group.tabs.map((x: any) => x.panelId)).toEqual(["sk-b"]);
  });

  it("round-trip（serialize → deserialize）后 split 根结构一致：children 两项、标签 id 不变", () => {
    setTree(splitRootFloatTree());
    const saved: any = serializeLayout();
    const back = deserializeLayout(JSON.parse(JSON.stringify(saved)));
    const orig = saved.tree.children[0].tabs[0].floats[0];
    const rt = (back.tree as any).children[0].tabs[0].floats[0];
    expect(rt.id).toBe(orig.id);
    expect(rt.group.type).toBe("split");
    expect(rt.group.id).toBe(orig.group.id);
    expect(rt.group.children).toHaveLength(2);
    expect(rt.group.children.map((c: any) => c.id)).toEqual(["fg-a", "fg-b"]);
    expect(rt.group.children[0].tabs.map((x: any) => x.id)).toEqual(["ft-a"]);
    expect(rt.group.children[1].tabs.map((x: any) => x.id)).toEqual(["ft-b"]);
    expect(rt.group.sizes).toEqual(orig.group.sizes);
  });
});