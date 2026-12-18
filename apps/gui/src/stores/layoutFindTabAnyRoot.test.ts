// ── Batch 13 / 票 34：findTabByPanelIdAnyRoot（跨所有根找面板） ──
// ── Batch 15 / 票 38：findTabByPanelId 的 group 分支递归 tab.floats[].group ──
//
// 背景：纯函数 findTabByPanelId(root, panelId) 已按 root 参数工作，但调用方
// （referenceActions 的 panel/desktop/desktop-item/note、ChatInputPanel 的 /面板）都传 getTree()
// → 面板在浮窗/原生窗口内层布局时返回 null（「面板未找到」而不是激活浮窗）。
// 新增导出 findTabByPanelIdAnyRoot(panelId)：遍历 allLayoutRoots()，第一处命中即返回。
// 返回的 groupId 可能是内层组 id —— 调用方 ensureGroupVisible/setActiveTab 已走多根寻址。
//
// 票 38：`findTabByPanelId` 的 group 分支此前只递归 `tab.layout`，不查 `tab.floats[].group`
// （Batch 14 让 `findPanelLocation` 能查 tab.floats，但 findTabByPanelId 没同步）→
// 面板只在标签内部浮窗里时 findTabByPanelId / findTabByPanelIdAnyRoot 都返回 null。
// 修复后按 `tab.layout` 同样递归 `tab.floats ?? []` 的每个 `fp.group`（返回形状不变）。

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  resetLayout, getTree, setTree, addFloatingPanel, getFloatingPanels, removeFloatingPanel,
  createTauriWindowFromTab, getTauriWindows, removeTauriWindow,
  findTabByPanelId, findTabByPanelIdAnyRoot,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";

const PANEL_IDS = ["host", "sk-a", "sk-b", "sk-c", "sk-d", "other"] as const;

function ensurePanels() {
  for (const id of PANEL_IDS) {
    if (!getPanel(id)) {
      registerPanel({
        id, title: id, icon: "default", defaultView: "main",
        views: [{ id: "main", title: id, render: () => null }],
      });
    }
  }
}

/** 主树宿主：outer-g 里 host-tab 带一个内部浮窗 fg-1（fg-1 的 group 里是 sk-c）。主树里没有 sk-c。 */
function hostTreeWithFloat() {
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "outer-g", activeTabId: "host-tab",
      tabs: [{
        id: "host-tab", panelId: "host", title: "HostTitle",
        floats: [{
          type: "floating", id: "fg-1", x: 30, y: 40, width: 300, height: 200, zIndex: 10,
          group: {
            type: "group", id: "fg-1-group", activeTabId: "ft-c",
            tabs: [
              { id: "ft-c", panelId: "sk-c", title: "SK C" },
              { id: "ft-x", panelId: "other", title: "Other" },
            ],
          },
        }],
      }],
    }],
  };
}

/** 浮窗内层宿主：浮窗 float-group 里的 host-tab 带内部浮窗 nfg-1（nfg-1 的 group 里是 sk-d）。 */
function floatingGroupWithNestedFloat() {
  return {
    type: "group" as const, id: "float-group", activeTabId: "host-tab",
    tabs: [
      {
        id: "host-tab", panelId: "host", title: "FloatHost",
        floats: [{
          type: "floating" as const, id: "nfg-1", x: 10, y: 10, width: 200, height: 150, zIndex: 10,
          group: {
            type: "group" as const, id: "nfg-1-group", activeTabId: "nft-d",
            tabs: [{ id: "nft-d", panelId: "sk-d", title: "SK D" }],
          },
        }],
      },
      { id: "plain-tab", panelId: "other", title: "Plain" },
    ] as any[],
  };
}

/**
 * 带内部布局的宿主标签（与 layoutFloatingNested.test.ts 同形）：
 *   host-tab (host) → inner-split
 *     ├ inner-a: it-a(sk-a), ia(other)      active = it-a
 *     └ inner-group: it-b(sk-b), ib(other)  active = it-b
 */
function hostTab(id = "host-tab", title = "Host") {
  return {
    id, panelId: "host", title, icon: "default" as const,
    layout: {
      type: "split" as const, id: "inner-split", direction: "vertical" as const, sizes: [50, 50],
      children: [
        {
          type: "group" as const, id: "inner-a", activeTabId: "it-a",
          tabs: [
            { id: "it-a", panelId: "sk-a", title: "SK A", icon: "default" as const },
            { id: "ia", panelId: "other", title: "Other A", icon: "default" as const },
          ],
        },
        {
          type: "group" as const, id: "inner-group", activeTabId: "it-b",
          tabs: [
            { id: "it-b", panelId: "sk-b", title: "SK B", icon: "default" as const },
            { id: "ib", panelId: "other", title: "Other B", icon: "default" as const },
          ],
        },
      ],
    },
  };
}

const createdFloatingIds: string[] = [];
const createdLabels: string[] = [];

function makeFloating(): string {
  const id = addFloatingPanel({
    type: "group", id: "float-group", activeTabId: "host-tab",
    tabs: [hostTab(), { id: "plain-tab", panelId: "other", title: "Plain", icon: "default" }] as any[],
  }, 40, 40, 600, 400);
  createdFloatingIds.push(id);
  return id;
}

function makeTauri(): string {
  const label = `b13-findtab-${crypto.randomUUID().slice(0, 8)}`;
  createdLabels.push(label);
  createTauriWindowFromTab({ _customLabel: label, ...hostTab("host-tab") } as any);
  const tw = getTauriWindows().find((w) => w.label === label)!;
  tw.group.tabs[0].id = "host-tab";
  tw.group.activeTabId = "host-tab";
  tw.group.tabs.push({ id: "plain-tab", panelId: "other", title: "Plain", icon: "default" });
  return label;
}

beforeEach(() => {
  resetLayout();
  ensurePanels();
  setTree({ type: "group", id: "main-group", tabs: [], activeTabId: null });
});

afterEach(() => {
  while (createdFloatingIds.length) removeFloatingPanel(createdFloatingIds.pop()!);
  while (createdLabels.length) removeTauriWindow(createdLabels.pop()!);
});

describe("票 34 — findTabByPanelIdAnyRoot", () => {
  it("主树命中（含复合子标签的 childTabId 透传）", () => {
    setTree({
      type: "split", id: "root", direction: "vertical", sizes: [50, 50],
      children: [
        { type: "group", id: "g1", activeTabId: "t1", tabs: [{ id: "t1", panelId: "sk-a", title: "A" }] },
        {
          type: "group", id: "g2", activeTabId: "cmp",
          tabs: [{
            id: "cmp", panelId: "", title: "Cmp",
            children: [
              { id: "c1", panelId: "other", title: "c1" },
              { id: "c2", panelId: "sk-b", title: "c2" },
            ],
          } as any],
        },
      ],
    } as any);

    expect(findTabByPanelIdAnyRoot("sk-a")).toEqual({ groupId: "g1", tabId: "t1" });
    expect(findTabByPanelIdAnyRoot("sk-b")).toEqual({ groupId: "g2", tabId: "cmp", childTabId: "c2" });
  });

  it("浮窗内层布局命中 → 返回内层 groupId（纯函数 getTree() 仍 null）", () => {
    makeFloating();
    expect(findTabByPanelId(getTree(), "sk-b")).toBeNull();
    expect(findTabByPanelIdAnyRoot("sk-b")).toEqual({ groupId: "inner-group", tabId: "it-b" });
    expect(findTabByPanelIdAnyRoot("sk-a")).toEqual({ groupId: "inner-a", tabId: "it-a" });
    // 传入浮窗自己的 root → 纯函数命中（签名语义保持）
    const fp = getFloatingPanels()[0];
    expect(findTabByPanelId(fp.group as any, "sk-b")).toEqual({ groupId: "inner-group", tabId: "it-b" });
  });

  it("原生窗口内层布局命中 → 返回内层 groupId（纯函数 getTree() 仍 null）", () => {
    makeTauri();
    expect(findTabByPanelId(getTree(), "sk-b")).toBeNull();
    expect(findTabByPanelIdAnyRoot("sk-b")).toEqual({ groupId: "inner-group", tabId: "it-b" });
  });

  it("找不到返回 null（主树/浮窗/原生窗口都没有）", () => {
    makeFloating();
    makeTauri();
    expect(findTabByPanelIdAnyRoot("not-anywhere")).toBeNull();
  });

  it("主树有同名面板时优先返回主树（allLayoutRoots 顺序：tree → floating → tauri）", () => {
    setTree({
      type: "group", id: "main-group", activeTabId: "t-main",
      tabs: [{ id: "t-main", panelId: "sk-a", title: "Main A" }],
    } as any);
    makeFloating();
    expect(findTabByPanelIdAnyRoot("sk-a")).toEqual({ groupId: "main-group", tabId: "t-main" });
  });
});

describe("票 38 — findTabByPanelId 递归 tab.floats[].group", () => {
  it("主树宿主带 tab.floats：findTabByPanelId(getTree(), 'sk-c') 命中 floats 里的面板（groupId 是浮窗 group）", () => {
    setTree(hostTreeWithFloat() as any);
    // 面板只在 tab.floats[0].group 里
    expect(getTree()).toBeTruthy();
    expect(findTabByPanelId(getTree(), "sk-c")).toEqual({ groupId: "fg-1-group", tabId: "ft-c" });
    expect(findTabByPanelId(getTree(), "sk-c")?.groupId).toBe("fg-1-group");
  });

  it("findTabByPanelIdAnyRoot 同样命中 tab.floats 里的面板", () => {
    setTree(hostTreeWithFloat() as any);
    expect(findTabByPanelIdAnyRoot("sk-c")).toEqual({ groupId: "fg-1-group", tabId: "ft-c" });
  });

  it("findTabByPanelId 的 group 分支：floats 内命中与 panelId / children / layout 同一优先级（返回形状不变）", () => {
    setTree({
      type: "group", id: "outer-g", activeTabId: "host-tab",
      tabs: [
        { id: "t-comp", panelId: "", title: "Cmp", children: [{ id: "c1", panelId: "sk-a", title: "c1" }] } as any,
        {
          id: "host-tab", panelId: "host", title: "Host",
          layout: { type: "group", id: "inner-g", activeTabId: "it-b", tabs: [{ id: "it-b", panelId: "sk-b", title: "SK B" }] },
          floats: [{
            type: "floating", id: "fg-1", x: 0, y: 0, width: 100, height: 100, zIndex: 10,
            group: { type: "group", id: "fg-1-group", activeTabId: "ft-c", tabs: [{ id: "ft-c", panelId: "sk-c", title: "SK C" }] },
          }],
        },
      ],
    } as any);
    // 普通 / 复合 / 内部布局不回归
    expect(findTabByPanelId(getTree(), "host")).toEqual({ groupId: "outer-g", tabId: "host-tab" });
    expect(findTabByPanelId(getTree(), "sk-a")).toEqual({ groupId: "outer-g", tabId: "t-comp", childTabId: "c1" });
    expect(findTabByPanelId(getTree(), "sk-b")).toEqual({ groupId: "inner-g", tabId: "it-b" });
    // floats 命中
    expect(findTabByPanelId(getTree(), "sk-c")).toEqual({ groupId: "fg-1-group", tabId: "ft-c" });
  });

  it("浮窗内层宿主带 tab.floats：纯函数传该浮窗 root 能命中，any-root 也能命中", () => {
    const fpId = addFloatingPanel(floatingGroupWithNestedFloat() as any, 40, 40, 600, 400);
    createdFloatingIds.push(fpId);
    const fp = getFloatingPanels().find((f) => f.id === fpId)!;
    expect(findTabByPanelId(fp.group as any, "sk-d")).toEqual({ groupId: "nfg-1-group", tabId: "nft-d" });
    expect(findTabByPanelId(getTree(), "sk-d")).toBeNull(); // 主树为空
    expect(findTabByPanelIdAnyRoot("sk-d")).toEqual({ groupId: "nfg-1-group", tabId: "nft-d" });
  });

  it("floats 里也没有 → 返回 null（原语义保持）", () => {
    setTree(hostTreeWithFloat() as any);
    expect(findTabByPanelId(getTree(), "no-such-panel")).toBeNull();
    expect(findTabByPanelIdAnyRoot("no-such-panel")).toBeNull();
  });
});