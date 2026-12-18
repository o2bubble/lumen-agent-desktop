// ── Batch 13 / 票 34：findTabByPanelIdAnyRoot（跨所有根找面板） ──
//
// 背景：纯函数 findTabByPanelId(root, panelId) 已按 root 参数工作，但调用方
// （referenceActions 的 panel/desktop/desktop-item/note、ChatInputPanel 的 /面板）都传 getTree()
// → 面板在浮窗/原生窗口内层布局时返回 null（「面板未找到」而不是激活浮窗）。
// 新增导出 findTabByPanelIdAnyRoot(panelId)：遍历 allLayoutRoots()，第一处命中即返回。
// 返回的 groupId 可能是内层组 id —— 调用方 ensureGroupVisible/setActiveTab 已走多根寻址。

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  resetLayout, getTree, setTree, addFloatingPanel, getFloatingPanels, removeFloatingPanel,
  createTauriWindowFromTab, getTauriWindows, removeTauriWindow,
  findTabByPanelId, findTabByPanelIdAnyRoot,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";

const PANEL_IDS = ["host", "sk-a", "sk-b", "other"] as const;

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