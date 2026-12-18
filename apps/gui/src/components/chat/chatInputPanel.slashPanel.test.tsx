// @vitest-environment happy-dom
//
// ── Batch 13 / 票 34：ChatInputPanel 的 /面板 slash 命令找不到浮窗/原生窗口里的面板 ──
//
// 背景：handleRoutedSend 里 `findTabByPanelId(tree, decision.panelId)` 只搜主树；
// 面板挂在浮窗/原生窗口（含 tab.layout 内层）时找不到 → 提示「面板未打开」而不是激活浮窗。
// 修复后走 findTabByPanelIdAnyRoot(decision.panelId)。
//
// 这里用真 layoutStore + 真 ChatInputPanel；mock 掉与 slash 面板跳转无关的重依赖。
// 驱动：往 contenteditable 里写 "/plan" → 按 Enter → routeCommand("plan") 是 B 类
// （PANEL_MAP.plan = "plan"）→ 走 handleRoutedSend。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";

const sendMessage = vi.fn();
vi.mock("./useChatBridge", () => ({
  useChatBridge: () => ({
    sendMessage: (...a: unknown[]) => sendMessage(...a),
    respondToPermission: vi.fn(), interrupt: vi.fn(), compact: vi.fn(), wakeStream: vi.fn(),
  }),
  requestPluginRefresh: vi.fn(),
}));
vi.mock("../../services/backendService", () => ({ useBackend: () => ({ port: null, ready: false }) }));
vi.mock("../../components/Toolbar", () => ({ openSettingsFloat: vi.fn() }));
vi.mock("../../services/crossWindowBus", () => ({ crossWindowBus: { on: () => () => {}, emit: vi.fn() } }));
// 输入区换成极简受控版：一个 contenteditable + Enter 触发 onSend（真实 InputArea 的
// 文本/斜率逻辑与本次测试无关，避免牵动 clipboard / chip / 下拉等重依赖）。
vi.mock("./InputArea", () => ({
  InputArea: ({ onSend }: { onSend: (content: string) => void }) => {
    React.useEffect(() => {
      const onKey = (e: KeyboardEvent) => {
        if (e.key === "Enter") onSend("/plan");
      };
      window.addEventListener("keydown", onKey);
      return () => window.removeEventListener("keydown", onKey);
    }, [onSend]);
    return React.createElement("div", { "data-test-input": "" }, "composer");
  },
}));
vi.mock("./TasksPanel", () => ({ TasksPanel: () => null }));
vi.mock("./MsgQueuePanel", () => ({
  MsgQueuePanel: () => null, MsgQueueFooterCapsule: () => null,
  useQueuePosition: () => "top",
  useMsgQueueCollapse: () => ({ display: "expanded", toggle: vi.fn() }),
}));
vi.mock("./StreamStallDecisionBar", () => ({ StreamStallDecisionBar: () => null }));
vi.mock("./AskQuestionFloating", () => ({
  setAskQuestionCallbacks: vi.fn(), clearAskQuestionCallbacks: vi.fn(),
}));
vi.mock("./ChatStatusBar", () => ({ ChatStatusBar: () => null }));
vi.mock("../../stores/statusMsgStore", () => ({
  addStatusMessage: (...a: unknown[]) => addStatusMessage(...a),
}));
const addStatusMessage = vi.fn();

import {
  resetLayout, setTree, getTree, addFloatingPanel, getFloatingPanels, removeFloatingPanel,
  createTauriWindowFromTab, getTauriWindows, removeTauriWindow, findGroup,
} from "../../stores/layoutStore";
import { registerPanel, getPanel } from "../../stores/panelRegistry";
import { ChatInputPanel } from "./ChatInputPanel";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const PANEL_IDS = ["host", "plan", "other"] as const;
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

let container: HTMLDivElement;
let root: Root;

const createdFloatingIds: string[] = [];
const createdLabels: string[] = [];

/** 带内部布局的宿主标签：host-tab(host) → inner-split → [inner-a, inner-group(plan 在最里面)] */
function hostTabWithPlanInner() {
  return {
    id: "host-tab", panelId: "host", title: "Host", icon: "default",
    layout: {
      type: "split", id: "inner-split", direction: "vertical", sizes: [50, 50],
      children: [
        { type: "group", id: "inner-a", activeTabId: "it-other", tabs: [{ id: "it-other", panelId: "other", title: "Other" }] },
        { type: "group", id: "inner-group", activeTabId: "it-other2", tabs: [
          { id: "it-other2", panelId: "other", title: "Other 2" },
          { id: "it-plan", panelId: "plan", title: "Plan" },
        ] },
      ],
    },
  };
}

function makeFloating(): string {
  const id = addFloatingPanel({
    type: "group", id: "float-group", activeTabId: "plain-tab",
    tabs: [hostTabWithPlanInner(), { id: "plain-tab", panelId: "other", title: "Plain" }] as any[],
  }, 40, 40, 600, 400);
  createdFloatingIds.push(id);
  return id;
}

function makeTauri(): string {
  const label = `b13-slash-${crypto.randomUUID().slice(0, 8)}`;
  createdLabels.push(label);
  createTauriWindowFromTab({ _customLabel: label, ...hostTabWithPlanInner() } as any);
  const tw = getTauriWindows().find((w) => w.label === label)!;
  tw.group.tabs[0].id = "host-tab";
  tw.group.activeTabId = "plain-tab";
  tw.group.tabs.push({ id: "plain-tab", panelId: "other", title: "Plain" });
  return label;
}

beforeEach(() => {
  resetLayout();
  ensurePanels();
  addStatusMessage.mockClear();
  sendMessage.mockClear();
  setTree({ type: "group", id: "main-group", tabs: [], activeTabId: null });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => { root.render(React.createElement(ChatInputPanel)); });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  while (createdFloatingIds.length) removeFloatingPanel(createdFloatingIds.pop()!);
  while (createdLabels.length) removeTauriWindow(createdLabels.pop()!);
});

async function pressEnterSlashPlan() {
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await Promise.resolve();
  });
}

describe("票 34 — ChatInputPanel 的 /plan（/面板）slash 命令覆盖浮窗/原生窗口内层面板", () => {
  it("plan 面板在浮窗内层布局 → 切到内层组 activeTabId = it-plan，不提示「未打开」", async () => {
    const fpId = makeFloating();
    await pressEnterSlashPlan();
    const fp = getFloatingPanels().find((f) => f.id === fpId)!;
    expect(findGroup(fp.group as any, "inner-group")!.activeTabId).toBe("it-plan");
    // 不是走 backend send
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("plan 面板在原生窗口内层布局 → 内层组 activeTabId = it-plan", async () => {
    const label = makeTauri();
    await pressEnterSlashPlan();
    const tw = getTauriWindows().find((w) => w.label === label)!;
    expect(findGroup(tw.group as any, "inner-group")!.activeTabId).toBe("it-plan");
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("主树里 plan 面板照旧生效（回归）", async () => {
    setTree({
      type: "split", id: "root", direction: "vertical", sizes: [50, 50],
      children: [
        { type: "group", id: "g-plan", activeTabId: "t-other", tabs: [
          { id: "t-other", panelId: "other", title: "Other" },
          { id: "t-plan", panelId: "plan", title: "Plan" },
        ] },
        { type: "group", id: "g-o", activeTabId: "t-o2", tabs: [{ id: "t-o2", panelId: "other", title: "Other2" }] },
      ],
    } as any);
    await pressEnterSlashPlan();
    const got = getTree();
    expect(findGroup(got, "g-plan")!.activeTabId).toBe("t-plan");
  });

  it("面板完全不存在 → 提示「面板未打开」（回归）", async () => {
    // 不建 plan 面板的树；但整体 plan 面板在面板注册表可以存在，只是没打开 → 报未打开
    await pressEnterSlashPlan();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(addStatusMessage).toHaveBeenCalled();
  });
});

// ════════════════════════════════════════════════════════════════════════
//  Batch 15 / 票 38：/面板 命中 tab.floats（标签内部浮窗）里的面板
// ════════════════════════════════════════════════════════════════════════

/** 主树：outer-g 的 host-tab 带内部浮窗 fg-1（fg-1.group 里是 plan；minimized；activeTabId 指到别的标签）。 */
function hostTreeWithFloatPlan() {
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "outer-g", activeTabId: "host-tab",
      tabs: [{
        id: "host-tab", panelId: "host", title: "HostTitle",
        floats: [{
          type: "floating", id: "fg-1", x: 30, y: 40, width: 300, height: 200, zIndex: 10,
          minimized: true,
          group: {
            type: "group", id: "fg-1-group", activeTabId: "ft-other",
            tabs: [
              { id: "ft-other", panelId: "other", title: "Other" },
              { id: "ft-plan", panelId: "plan", title: "Plan" },
            ],
          },
        }],
      }],
    }],
  };
}

describe("票 38 — ChatInputPanel 的 /plan（/面板）slash 命令覆盖 tab.floats（标签内部浮窗）里的面板", () => {
  it("plan 面板在 tab.floats → 内部浮窗 group.activeTabId = ft-plan、minimized 被清、不提示未打开", async () => {
    setTree(hostTreeWithFloatPlan() as any);
    await pressEnterSlashPlan();
    const host = findGroup(getTree(), "outer-g")!.tabs[0];
    const float = host.floats![0];
    expect(float.group.activeTabId).toBe("ft-plan");
    expect("minimized" in float).toBe(false);
    expect(float.minimized).toBeUndefined();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(addStatusMessage).not.toHaveBeenCalled();
  });

  it("浮窗内层宿主带 tab.floats：外层浮窗的 host-tab 里内部浮窗是 plan → 激活内部浮窗", async () => {
    const fpId = addFloatingPanel({
      type: "group", id: "float-group", activeTabId: "plain-tab",
      tabs: [{
        id: "host-tab", panelId: "host", title: "FloatHost",
        floats: [{
          type: "floating", id: "nfg-1", x: 10, y: 10, width: 200, height: 150, zIndex: 10,
          minimized: true,
          group: {
            type: "group", id: "nfg-1-group", activeTabId: "nft-other",
            tabs: [
              { id: "nft-other", panelId: "other", title: "Other" },
              { id: "nft-plan", panelId: "plan", title: "Plan" },
            ],
          },
        }],
      }, { id: "plain-tab", panelId: "other", title: "Plain" }] as any[],
    }, 40, 40, 600, 400);
    createdFloatingIds.push(fpId);

    await pressEnterSlashPlan();
    const fp = getFloatingPanels().find((f) => f.id === fpId)!;
    const innerFloat = fp.group.tabs.find((t) => t.id === "host-tab")!.floats![0];
    expect(innerFloat.group.activeTabId).toBe("nft-plan");
    expect("minimized" in innerFloat).toBe(false);
    expect(fp.group.activeTabId).toBe("host-tab");
    expect(addStatusMessage).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("宿主标签原先不是活动标签 → 激活后外层组切到宿主标签", async () => {
    setTree(hostTreeWithFloatPlan() as any);
    const t = getTree() as any;
    t.children[0].activeTabId = "other-host";
    setTree(t);
    await pressEnterSlashPlan();
    expect(findGroup(getTree(), "outer-g")!.activeTabId).toBe("host-tab");
  });
});