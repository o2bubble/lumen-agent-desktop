// ── 隐藏空组清理（pruneEmptyGroups）──
//
// 背景（2026-12-09 用户实测布局）：removeTab 移除组里最后一个标签时只是
// hideGroup —— 组留在树里、size 归零。拖拽/关面板反复之后积累了一堆看不见的
// 空壳（用户布局里 6 个：侧栏底部 2 个 + 右列包装链 4 个）。
//
// 清理规则（保守）：
//  · 只清 hidden 的空组；collapsed 空组可能是正要拖入的容器 → 保留
//  · 不动 PINNED_GROUPS；有标签的 hidden 组保留
//  · 清空的 split 递归移除、sizes 归一；标签内部布局同样清理
//  · 持久化（serializeLayout）与恢复（restoreLayout）各清一次

import { describe, it, expect, beforeEach } from "vitest";
import {
  pruneEmptyGroups, restoreLayout, serializeLayout, setTree, getTree,
  findGroup, findSplit, resetLayout, removeTab,
} from "./layoutStore";
import type { LayoutNode } from "../types/layout";

const tab = (panelId: string, id = `tab-${panelId}-p`) => ({ id, panelId, title: panelId });

describe("pruneEmptyGroups —— 基本规则", () => {
  it("hidden 空组被移除，兄弟 sizes 重新归一", () => {
    const tree: LayoutNode = {
      type: "split", id: "root", direction: "horizontal", sizes: [30, 70],
      children: [
        { type: "group", id: "junk", visibility: "hidden", tabs: [], activeTabId: null } as any,
        { type: "group", id: "keep", tabs: [tab("notes")], activeTabId: "tab-notes-p" },
      ],
    };
    const out = pruneEmptyGroups(tree) as any;
    expect(out.children.map((c: any) => c.id)).toEqual(["keep"]);
    expect(out.sizes).toEqual([100]);
  });

  it("hidden 但**有标签**的组保留（用户隐藏的面板）", () => {
    const tree: LayoutNode = {
      type: "split", id: "root", direction: "horizontal", sizes: [50, 50],
      children: [
        { type: "group", id: "hidden-with-tab", visibility: "hidden", tabs: [tab("notes")], activeTabId: "tab-notes-p" } as any,
        { type: "group", id: "keep", tabs: [tab("files")], activeTabId: "tab-files-p" },
      ],
    };
    const out = pruneEmptyGroups(tree) as any;
    expect(out.children.map((c: any) => c.id)).toContain("hidden-with-tab");
  });

  it("collapsed 空组保留（可能是正要拖入的容器）", () => {
    const tree: LayoutNode = {
      type: "split", id: "root", direction: "horizontal", sizes: [50, 50],
      children: [
        { type: "group", id: "collapsed-empty", visibility: "collapsed", tabs: [], activeTabId: null } as any,
        { type: "group", id: "keep", tabs: [tab("files")], activeTabId: "tab-files-p" },
      ],
    };
    const out = pruneEmptyGroups(tree) as any;
    expect(out.children.map((c: any) => c.id)).toContain("collapsed-empty");
  });

  it("展开的空组保留", () => {
    const tree: LayoutNode = {
      type: "split", id: "root", direction: "horizontal", sizes: [50, 50],
      children: [
        { type: "group", id: "expanded-empty", tabs: [], activeTabId: null } as any,
        { type: "group", id: "keep", tabs: [tab("files")], activeTabId: "tab-files-p" },
      ],
    };
    const out = pruneEmptyGroups(tree) as any;
    expect(out.children.map((c: any) => c.id)).toContain("expanded-empty");
  });

  it("PINNED 组即使是 hidden 空组也不动", () => {
    const tree: LayoutNode = {
      type: "split", id: "root", direction: "horizontal", sizes: [50, 50],
      children: [
        { type: "group", id: "editor-area", visibility: "hidden", tabs: [], activeTabId: null } as any,
        { type: "group", id: "keep", tabs: [tab("files")], activeTabId: "tab-files-p" },
      ],
    };
    const out = pruneEmptyGroups(tree) as any;
    expect(out.children.map((c: any) => c.id)).toContain("editor-area");
  });

  it("整棵 split 的子节点都被清掉 → split 本身也移除（逐层向上）", () => {
    const tree: LayoutNode = {
      type: "split", id: "root", direction: "horizontal", sizes: [20, 80],
      children: [
        {
          type: "split", id: "junk-col", direction: "vertical", sizes: [50, 50],
          children: [
            { type: "group", id: "j1", visibility: "hidden", tabs: [], activeTabId: null } as any,
            { type: "group", id: "j2", visibility: "hidden", tabs: [], activeTabId: null } as any,
          ],
        },
        { type: "group", id: "keep", tabs: [tab("files")], activeTabId: "tab-files-p" },
      ],
    };
    const out = pruneEmptyGroups(tree) as any;
    expect(out.children.map((c: any) => c.id)).toEqual(["keep"]);
    expect(out.sizes).toEqual([100]);
  });

  it("标签内部布局里的隐藏空组也清理", () => {
    const host: any = {
      id: "t-host", panelId: "notes", title: "主机",
      layout: {
        type: "split", id: "inner", direction: "vertical", sizes: [70, 30],
        children: [
          { type: "group", id: "inner-keep", tabs: [tab("notes", "n1")], activeTabId: "n1" },
          { type: "group", id: "inner-junk", visibility: "hidden", tabs: [], activeTabId: null },
        ],
      },
    };
    const tree: LayoutNode = {
      type: "split", id: "root", direction: "horizontal", sizes: [100],
      children: [{ type: "group", id: "outer", tabs: [host], activeTabId: "t-host" } as any],
    };
    const out = pruneEmptyGroups(tree) as any;
    const inner = out.children[0].tabs[0].layout;
    expect(inner.children.map((c: any) => c.id)).toEqual(["inner-keep"]);
    expect(inner.sizes).toEqual([100]);
  });

  it("无改动时返回原对象（幂等、不多造引用）", () => {
    const tree: LayoutNode = {
      type: "split", id: "root", direction: "horizontal", sizes: [100],
      children: [{ type: "group", id: "g", tabs: [tab("notes")], activeTabId: "tab-notes-p" }],
    };
    expect(pruneEmptyGroups(tree)).toBe(tree);
  });
});

describe("持久化与恢复都清一次", () => {
  beforeEach(() => resetLayout());

  it("serializeLayout：关掉组里最后一个标签（hideGroup 留下的空壳）不会写进持久化", () => {
    setTree({
      type: "split", id: "root", direction: "horizontal", sizes: [50, 50],
      children: [
        { type: "group", id: "left", tabs: [tab("notes", "n1")], activeTabId: "n1" },
        { type: "group", id: "mid", tabs: [tab("files", "f1")], activeTabId: "f1" },
      ],
    });
    removeTab("mid", "f1"); // → 组被 hideGroup：hidden + 空
    expect(findGroup(getTree(), "mid")).toBeTruthy(); // 内存里还在
    const saved: any = serializeLayout();
    const ids: string[] = [];
    JSON.stringify(saved.tree, (k, v) => {
      if (k === "id" && typeof v === "string") ids.push(v);
      return v;
    });
    expect(ids).not.toContain("mid");
  });

  it("restoreLayout：历史数据里的隐藏空壳在恢复时被清掉，sizes 归一", () => {
    restoreLayout({
      version: 2,
      tree: {
        type: "split", id: "root", direction: "horizontal", sizes: [30, 40, 30],
        children: [
          { type: "group", id: "junk1", visibility: "hidden", tabs: [], activeTabId: null },
          { type: "group", id: "keep", tabs: [tab("notes", "n1")], activeTabId: "n1" },
          {
            type: "split", id: "inner-col", direction: "vertical", sizes: [50, 50],
            children: [
              { type: "group", id: "junk2", visibility: "hidden", tabs: [], activeTabId: null },
              { type: "group", id: "junk3", visibility: "hidden", tabs: [], activeTabId: null },
            ],
          },
        ],
      },
      floatingPanels: [],
      tauriWindows: [],
    });
    expect(findGroup(getTree(), "junk1")).toBeNull();
    expect(findSplit(getTree(), "inner-col")).toBeNull();
    expect(findGroup(getTree(), "keep")).toBeTruthy();
    const root = getTree() as any;
    expect(root.children).toHaveLength(1);
    expect(root.sizes).toEqual([100]);
  });

  it("restoreLayout：整棵树都是空壳 → 回退默认布局，而不是空白界面", () => {
    resetLayout();
    const defaultTree = getTree();
    restoreLayout({
      version: 2,
      tree: { type: "group", id: "only-junk", visibility: "hidden", tabs: [], activeTabId: null },
      floatingPanels: [], tauriWindows: [],
    });
    expect(findGroup(getTree(), "only-junk")).toBeNull();
    // 默认布局的锚点都在
    expect(findGroup(getTree(), "sidebar-left")).toBeTruthy();
    expect(getTree().type).toBe(defaultTree.type);
  });
});
