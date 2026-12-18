// ── Batch 14 / 票 37：tab.floats 的 ephemeral 过滤 ──
//
// 背景（已实测）：`filterEphemeralTabInstance` 只递归 `t.layout` → `serializeLayout`
// 仍把 `tab.floats` 里的 ephemeral 面板（如 settings，`userManaged: false`）写进持久化。
//
// 验收：
//  · serializeLayout 不再写出 `tab.floats` 里的 ephemeral 面板（该 float 被丢）；
//  · 正常面板的 float 仍写出（且可经 deserializeLayout 还原）；
//  · 混合 floats：ephemeral float 被丢、正常 float 照写。

import { describe, it, expect, beforeEach } from "vitest";
import {
  resetLayout, setTree, serializeLayout, deserializeLayout, findGroup, getTree,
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
  for (const id of ["host", "sk-a", "sk-b"]) {
    if (!getPanel(id)) registerPanel(mkm(id));
  }
};

/** 宿主标签带内部布局 + 两个 floats：一个 ephemeral（settings）、一个正常（sk-b）。 */
function hostTree(): LayoutNode {
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "outer-g", activeTabId: "host-tab",
      tabs: [{
        id: "host-tab", panelId: "host", title: "Host",
        layout: {
          type: "split", id: "inner-split", direction: "horizontal", sizes: [50, 50],
          children: [
            { type: "group", id: "inner-a", activeTabId: "ia", tabs: [{ id: "ia", panelId: "sk-a", title: "A" }] },
            { type: "group", id: "inner-b", activeTabId: "ib", tabs: [{ id: "ib", panelId: "sk-b", title: "B" }] },
          ],
        },
        floats: [
          {
            type: "floating", id: "fg-eph", x: 10, y: 10, width: 100, height: 100, zIndex: 11,
            group: { type: "group", id: "fg-eph-group", activeTabId: "ft-settings", tabs: [{ id: "ft-settings", panelId: "settings", title: "设置" }] },
          },
          {
            type: "floating", id: "fg-ok", x: 20, y: 20, width: 120, height: 120, zIndex: 12,
            group: { type: "group", id: "fg-ok-group", activeTabId: "ft-sk-b", tabs: [{ id: "ft-sk-b", panelId: "sk-b", title: "B in float" }] },
          },
        ],
      }],
    }],
  } as any;
}

beforeEach(() => {
  resetLayout();
  ensurePanels();
});

describe("票 37 — serializeLayout 要剔掉 tab.floats 里的 ephemeral 面板", () => {
  it("ephemeral 的 float 被丢弃（整 float），正常的 float 仍写出", () => {
    setTree(hostTree());
    const saved: any = serializeLayout();
    const tab = saved.tree.children[0].tabs[0];
    expect(tab.floats).toHaveLength(1);
    expect(tab.floats[0].id).toBe("fg-ok");
    // 整个持久化串里不再出现 settings 浮窗的标识
    expect(JSON.stringify(saved)).not.toContain("fg-eph");
    expect(JSON.stringify(saved)).not.toContain("ft-settings");
  });

  it("反序列化后只剩正常 float，数值原样", () => {
    setTree(hostTree());
    const saved: any = serializeLayout();
    const back = deserializeLayout(JSON.parse(JSON.stringify(saved)));
    const tab = (back.tree as any).children[0].tabs[0];
    expect(tab.floats).toHaveLength(1);
    expect(tab.floats[0].id).toBe("fg-ok");
    expect(tab.floats[0].x).toBe(20);
    expect(tab.floats[0].group.tabs.map((x: any) => x.panelId)).toEqual(["sk-b"]);
  });

  it("floats 全是 ephemeral → `floats` 字段整个删掉（不写空数组 / undefined）", () => {
    const t = hostTree() as any;
    t.children[0].tabs[0].floats = t.children[0].tabs[0].floats.filter((f: any) => f.id === "fg-eph");
    setTree(t);
    const saved: any = serializeLayout();
    const tab = saved.tree.children[0].tabs[0];
    expect("floats" in tab).toBe(false);
  });

  it("同一 float 里 mixed（ephemeral + 正常）→ 只剔 ephemeral，float 留下且只剩正常 tab", () => {
    const t = hostTree() as any;
    t.children[0].tabs[0].floats = [{
      type: "floating", id: "fg-mix", x: 1, y: 1, width: 50, height: 50, zIndex: 10,
      group: {
        type: "group", id: "fg-mix-group", activeTabId: "ft-settings",
        tabs: [
          { id: "ft-settings", panelId: "settings", title: "设置" },
          { id: "ft-sk-a", panelId: "sk-a", title: "A" },
        ],
      },
    }];
    setTree(t);
    const saved: any = serializeLayout();
    const tab = saved.tree.children[0].tabs[0];
    expect(tab.floats).toHaveLength(1);
    expect(tab.floats[0].id).toBe("fg-mix");
    expect(tab.floats[0].group.tabs.map((x: any) => x.panelId)).toEqual(["sk-a"]);
    expect(tab.floats[0].group.activeTabId).toBe("ft-sk-a");
  });

  it("没有 floats 的标签行为不变（不写出 floats 字段）", () => {
    const t = hostTree() as any;
    delete t.children[0].tabs[0].floats;
    setTree(t);
    const saved: any = serializeLayout();
    expect("floats" in saved.tree.children[0].tabs[0]).toBe(false);
  });

  it("持久化不影响内存里的树（serialize 是纯清理，不是就地改）", () => {
    setTree(hostTree());
    serializeLayout();
    const mem = findGroup(getTree(), "outer-g")!.tabs[0];
    expect(mem.floats).toHaveLength(2);
  });
});