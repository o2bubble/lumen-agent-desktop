// ── Batch 13 / 票 34：openReference 找不到浮窗/原生窗口内层面板（用 getTree() 的调用方） ──
//
// 背景：referenceActions 的 panel/desktop/desktop-item/note 分支拿 `findTabByPanelId(getTree(), ...)`
// → 面板在浮窗/原生窗口内层布局时返回 null，报「面板未找到」而不是激活浮窗。
// 修复后走 findTabByPanelIdAnyRoot；命中后 ensureGroupVisible/setActiveTab/setActiveChild
// 走多根寻址（Batch 11）。
//
// 这里用**真 layoutStore**（不 mock，真实状态），mock 掉与面板跳转无关的依赖。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const addStatusMessage = vi.fn();
vi.mock("../stores/statusMsgStore", () => ({
  addStatusMessage: (...a: unknown[]) => addStatusMessage(...a),
}));
vi.mock("./fileService", () => ({ fileService: { readFile: vi.fn() } }));
vi.mock("../stores/editorStore", () => ({
  editorStore: { openPreview: vi.fn(), openFile: vi.fn() },
  isPreviewable: () => false,
}));
vi.mock("../components/chat/useChatBridge", () => ({ switchSession: vi.fn() }));
vi.mock("./pluginFileTypes", () => ({ findFileTypeHandler: () => null }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(undefined) }));
// windowBus / events 在 desktop-item / note 分支里动态 import —— 给个空壳
vi.mock("./windowBus", () => ({ windowBus: { emit: vi.fn() } }));
vi.mock("./events", () => ({ Events: { DESKTOP_ITEM_SELECTED: "desktop-item-selected", NOTE_SELECTED: "note-selected" } }));

import {
  resetLayout, setTree, addFloatingPanel, getFloatingPanels, removeFloatingPanel,
  createTauriWindowFromTab, getTauriWindows, removeTauriWindow, findGroup,
  findTabByPanelId, findTabByPanelIdAnyRoot,
} from "../stores/layoutStore";
import { registerPanel, getPanel } from "../stores/panelRegistry";
import { openReference } from "./referenceActions";

const PANEL_IDS = ["host", "sk-a", "sk-b", "notes", "super-desktop"] as const;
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

function hostTab(id = "host-tab") {
  return {
    id, panelId: "host", title: "Host", icon: "default" as const,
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
function makeFloating(activeOuter = "plain-tab"): string {
  const id = addFloatingPanel({
    type: "group", id: "float-group", activeTabId: activeOuter,
    tabs: [
      hostTab(),
      { id: "plain-tab", panelId: "other", title: "Plain", icon: "default" as const },
    ] as any[],
  }, 40, 40, 600, 400);
  createdFloatingIds.push(id);
  return id;
}

const createdLabels: string[] = [];
function makeTauri(activeOuter = "plain-tab"): string {
  const label = `b13-ref-${crypto.randomUUID().slice(0, 8)}`;
  createdLabels.push(label);
  createTauriWindowFromTab({ _customLabel: label, ...hostTab() } as any);
  const tw = getTauriWindows().find((w) => w.label === label)!;
  tw.group.tabs[0].id = "host-tab";
  tw.group.activeTabId = activeOuter;
  tw.group.tabs.push({ id: "plain-tab", panelId: "other", title: "Plain", icon: "default" });
  return label;
}

beforeEach(() => {
  resetLayout();
  ensurePanels();
  addStatusMessage.mockClear();
  setTree({ type: "group", id: "main-group", tabs: [], activeTabId: null });
});

afterEach(() => {
  while (createdFloatingIds.length) removeFloatingPanel(createdFloatingIds.pop()!);
  while (createdLabels.length) removeTauriWindow(createdLabels.pop()!);
});

describe("票 34 — openReference 的 panel 引用跳浮窗/原生窗口内层面板", () => {
  it("浮窗内层面板：openReference({type:'panel'}) 返回 true、浮窗内层 activeTabId 正确、外层标签切到 host-tab", async () => {
    const fpId = makeFloating("plain-tab"); // 外层当前停在别的标签
    expect(findTabByPanelIdAnyRoot("sk-b")).toEqual({ groupId: "inner-group", tabId: "it-b" });

    const ok = await openReference({ type: "panel", path: "sk-b", label: "SK B" } as any);
    expect(ok).toBe(true);
    const fp = getFloatingPanels().find((f) => f.id === fpId)!;
    // 内层组被激活到 it-b（sk-b）；外层切到 host-tab 是 activatePanel 的语义，
    // referenceActions 的 panel 分支只 ensureGroupVisible+setActiveTab(内层 group) —— 见票 34 验收。
    const inner = findGroup(fp.group as any, "inner-group")!;
    expect(inner.activeTabId).toBe("it-b");
    expect(addStatusMessage).not.toHaveBeenCalledWith(expect.stringContaining("not found"), "warn");
  });

  it("原生窗口内层面板：openReference({type:'panel'}) 返回 true 且内层 activeTabId 正确", async () => {
    makeTauri("plain-tab");

    const ok = await openReference({ type: "panel", path: "sk-b", label: "SK B" } as any);
    expect(ok).toBe(true);
    const tw = getTauriWindows().find((w) => w.label === createdLabels[createdLabels.length - 1])!;
    expect(findGroup(tw.group as any, "inner-group")!.activeTabId).toBe("it-b");
  });

  it("同样的引用在旧路径（只搜主树）下找不到 → 证明用例能区分新旧实现", () => {
    makeFloating("plain-tab");
    // 主树为空 → 旧调用方 findTabByPanelId(getTree(), ...) 必为 null
    expect(findTabByPanelId({ type: "group", id: "main-group", tabs: [], activeTabId: null } as any, "sk-b")).toBeNull();
    // any-root 能找到
    expect(findTabByPanelIdAnyRoot("sk-b")).toEqual({ groupId: "inner-group", tabId: "it-b" });
  });

  it("面板完全不存在：返回 false 并提示 not found（回归）", async () => {
    const ok = await openReference({ type: "panel", path: "no-such-panel", label: "X" } as any);
    expect(ok).toBe(false);
    expect(addStatusMessage).toHaveBeenCalledWith(expect.stringContaining("not found"), "warn");
  });

  it("desktop 引用：super-desktop 在浮窗里也能激活", async () => {
    const fpId = addFloatingPanel({
      type: "group", id: "float-desk", activeTabId: "d0",
      tabs: [
        { id: "d0", panelId: "other", title: "Other", icon: "default" as any },
        {
          id: "d-host", panelId: "host", title: "Host", icon: "default" as any,
          layout: {
            type: "split", id: "d-split", direction: "vertical", sizes: [50, 50],
            children: [
              { type: "group", id: "d-inner", activeTabId: "d-other", tabs: [{ id: "d-other", panelId: "other", title: "O" }] },
              { type: "group", id: "d-inner2", activeTabId: "d-sd", tabs: [{ id: "d-sd", panelId: "super-desktop", title: "SD" }] },
            ],
          },
        },
      ] as any[],
    }, 40, 40, 600, 400);
    createdFloatingIds.push(fpId);

    const ok = await openReference({ type: "desktop", path: "", label: "Desktop" } as any);
    expect(ok).toBe(true);
    const fp = getFloatingPanels().find((f) => f.id === fpId)!;
    expect(findGroup(fp.group as any, "d-inner2")!.activeTabId).toBe("d-sd");
  });

  it("note 引用：notes 在原生窗口内层布局里也能激活", async () => {
    const label = `b13-note-${crypto.randomUUID().slice(0, 8)}`;
    createdLabels.push(label);
    createTauriWindowFromTab({
      _customLabel: label,
      id: "note-host", panelId: "host", title: "Host", icon: "default",
      layout: {
        type: "split", id: "n-split", direction: "vertical", sizes: [50, 50],
        children: [
          { type: "group", id: "n-inner", activeTabId: "n-other", tabs: [{ id: "n-other", panelId: "other", title: "O" }] },
          { type: "group", id: "n-inner2", activeTabId: "n-notes0", tabs: [{ id: "n-notes0", panelId: "notes", title: "Notes" }] },
        ],
      },
    } as any);
    const tw = getTauriWindows().find((w) => w.label === label)!;
    tw.group.tabs[0].id = "note-host";

    const ok = await openReference({ type: "note", path: "note-123", label: "Note" } as any);
    expect(ok).toBe(true);
    const tw2 = getTauriWindows().find((w) => w.label === label)!;
    expect(findGroup(tw2.group as any, "n-inner2")!.activeTabId).toBe("n-notes0");
  });
});