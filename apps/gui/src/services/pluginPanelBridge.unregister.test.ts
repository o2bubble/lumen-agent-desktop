// ── Batch 13 / 票 32：unregisterPluginPanels 要覆盖浮窗内层布局与原生窗口里的插件面板 ──
//
// 背景（已实测）：unregisterPluginPanels 只对主树 setTree(removePanelsFromTree(getTree(), ...))；
// 浮窗那段的命中检测只看浮窗组的顶层 tab 的 panelId/children（不递归 tab.layout）；tauriWindows
// 完全没查。于是：
//   · 浮窗内层布局里有 plugin:foo:bar → unregisterPluginPanels("foo") 后浮窗仍在；
//   · 原生窗口里有该面板 → 窗口仍挂着。
// 修复：浮窗/原生窗口都用纯函数 removePanelsFromTree(group, panelIds) 判断「有无变化」
// （它递归进 tab.layout），有变化 → 关整个浮窗/原生窗口（保持「命中即关」语义）。

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  resetLayout, getTree, setTree, getFloatingPanels, removeFloatingPanel,
  addFloatingPanel, getTauriWindows, removeTauriWindow,
} from "../stores/layoutStore";
import { registerPanel, unregisterPanel, getPanel } from "../stores/panelRegistry";
import { registerPluginPanels, unregisterPluginPanels } from "./pluginPanelBridge";
import type { PluginManifest } from "./pluginRegistry";

const PLUGIN = "b13unreg";

// 造一个插件清单：2 个面板（一个放顶层 / 一个放内层布局用）。
function manifest(): PluginManifest {
  return {
    pluginName: PLUGIN,
    displayName: "B13",
    version: "0.1.0",
    contributes: {
      panels: [
        { id: "top", title: "Top", panelKind: "in-main", views: [{ id: "main", title: "M" }] },
        { id: "inner", title: "Inner", panelKind: "in-main", views: [{ id: "main", title: "M" }] },
      ],
      commands: [], events: [], mcpTools: [], skills: [], fileTypes: [], hooks: {},
    },
    processes: [],
    category: "tool",
    dependencies: [],
    installType: "standard",
    runtimes: [],
    platforms: [],
    settings: {},
  };
}

function ensurePluginPanels() {
  registerPluginPanels([manifest()]);
}

const PLUGIN_TOP = `plugin:${PLUGIN}:top`;
const PLUGIN_INNER = `plugin:${PLUGIN}:inner`;

/** 其它内置面板（普通 tab），避免浮窗里全是被摘的面板 */
function ensureOther() {
  if (!getPanel("other")) {
    registerPanel({
      id: "other", title: "Other", icon: "default", defaultView: "main",
      views: [{ id: "main", title: "O", render: () => null }],
    });
  }
}

const createdFloatingIds: string[] = [];
const createdLabels: string[] = [];

function makeFloating(group: any): string {
  const id = addFloatingPanel(group, 40, 40, 600, 400);
  createdFloatingIds.push(id);
  return id;
}

function makeTauri(group: any, label: string): string {
  // 没有直接 setter —— getTauriWindows() 返回内部数组，直接 push（测试结束后 removeTauriWindow 清）。
  getTauriWindows().push({
    type: "tauri", id: crypto.randomUUID().slice(0, 8), label,
    x: 100, y: 100, width: 500, height: 400, group,
  } as any);
  createdLabels.push(label);
  return label;
}

beforeEach(() => {
  resetLayout();
  ensureOther();
  ensurePluginPanels();
  // 干净的「空」主树
  setTree({ type: "group", id: "main-group", tabs: [], activeTabId: null });
});

afterEach(() => {
  while (createdFloatingIds.length) removeFloatingPanel(createdFloatingIds.pop()!);
  while (createdLabels.length) removeTauriWindow(createdLabels.pop()!);
  // unregisterPluginPanels 会 unregisterPanel —— 重注册，避免污染后续文件。
  ensurePluginPanels();
});

/** 带内层布局的浮窗组：外层 tab(host) 内部 layout 里的 inner-a 含 plugin:foo:inner。 */
function floatingWithInnerPlugin() {
  return {
    type: "group", id: `fg-${crypto.randomUUID().slice(0, 8)}`, activeTabId: "host-tab",
    tabs: [
      {
        id: "host-tab", panelId: "other", title: "Host", icon: "default",
        layout: {
          type: "split", id: `inner-split-${crypto.randomUUID().slice(0, 8)}`, direction: "vertical", sizes: [50, 50],
          children: [
            { type: "group", id: "inner-a", activeTabId: "it-inner", tabs: [{ id: "it-inner", panelId: PLUGIN_INNER, title: "Inner", icon: "default" }] },
            { type: "group", id: "inner-b", activeTabId: "it-other", tabs: [{ id: "it-other", panelId: "other", title: "Other", icon: "default" }] },
          ],
        },
      },
      { id: "plain-tab", panelId: "other", title: "Plain", icon: "default" },
    ],
  };
}

function floatingWithTopPlugin() {
  return {
    type: "group", id: `fg-top-${crypto.randomUUID().slice(0, 8)}`, activeTabId: "t-plugin",
    tabs: [
      { id: "t-plugin", panelId: PLUGIN_TOP, title: "Top", icon: "default" },
      { id: "t-other", panelId: "other", title: "Other", icon: "default" },
    ],
  };
}

describe("票 32 — unregisterPluginPanels 覆盖浮窗/原生窗口", () => {
  it("浮窗内层布局含 plugin:foo:inner → 卸载插件后该浮窗被关（getFloatingPanels 不含它）", () => {
    const fpId = makeFloating(floatingWithInnerPlugin());
    expect(getFloatingPanels().some((f) => f.id === fpId)).toBe(true);
    unregisterPluginPanels(PLUGIN);
    expect(getFloatingPanels().some((f) => f.id === fpId)).toBe(false);
  });

  it("原生窗口含该插件面板（内层布局）→ 卸载插件后该窗口不在 getTauriWindows()", () => {
    const label = `tw-b13-${crypto.randomUUID().slice(0, 8)}`;
    makeTauri({
      type: "group", id: `twg-${label}`, activeTabId: "host-tab",
      tabs: [{
        id: "host-tab", panelId: "other", title: "Host", icon: "default",
        layout: {
          type: "split", id: `tw-split-${label}`, direction: "vertical", sizes: [50, 50],
          children: [
            { type: "group", id: `tw-inner-${label}`, activeTabId: "tw-inner", tabs: [{ id: "tw-inner", panelId: PLUGIN_INNER, title: "Inner", icon: "default" }] },
            { type: "group", id: `tw-other-${label}`, activeTabId: "tw-other", tabs: [{ id: "tw-other", panelId: "other", title: "Other", icon: "default" }] },
          ],
        },
      }],
    }, label);
    expect(getTauriWindows().some((w) => w.label === label)).toBe(true);
    unregisterPluginPanels(PLUGIN);
    expect(getTauriWindows().some((w) => w.label === label)).toBe(false);
  });

  it("既有行为不回归：主树里的插件面板被移除", () => {
    setTree({
      type: "split", id: "root", direction: "vertical", sizes: [50, 50],
      children: [
        { type: "group", id: "g-plugin", activeTabId: "t1", tabs: [{ id: "t1", panelId: PLUGIN_TOP, title: "Top" }] },
        { type: "group", id: "g-other", activeTabId: "t2", tabs: [{ id: "t2", panelId: "other", title: "Other" }] },
      ],
    } as any);
    unregisterPluginPanels(PLUGIN);
    const json = JSON.stringify(getTree());
    expect(json).not.toContain(PLUGIN_TOP);
    expect(json).toContain("other");
  });

  it("既有行为不回归：浮窗顶层 tab 命中仍被关闭；不含该插件的浮窗/窗口不受影响", () => {
    const fpHit = makeFloating(floatingWithTopPlugin());
    const fpSafe = makeFloating({
      type: "group", id: `fg-safe-${crypto.randomUUID().slice(0, 8)}`, activeTabId: "s1",
      tabs: [{ id: "s1", panelId: "other", title: "Other", icon: "default" }],
    });
    const twSafeLabel = `tw-safe-${crypto.randomUUID().slice(0, 8)}`;
    makeTauri({
      type: "group", id: `twg-safe-${twSafeLabel}`, activeTabId: "ws1",
      tabs: [{ id: "ws1", panelId: "other", title: "Other", icon: "default" }],
    }, twSafeLabel);
    unregisterPluginPanels(PLUGIN);
    expect(getFloatingPanels().some((f) => f.id === fpHit)).toBe(false);
    expect(getFloatingPanels().some((f) => f.id === fpSafe)).toBe(true);
    expect(getTauriWindows().some((w) => w.label === twSafeLabel)).toBe(true);
  });

  it("插件没有面板（panelIds 为空）时早退：不误删浮窗/原生窗口", () => {
    const fpId = makeFloating({
      type: "group", id: `fg-e-${crypto.randomUUID().slice(0, 8)}`, activeTabId: "e1",
      tabs: [{ id: "e1", panelId: "other", title: "Other", icon: "default" }],
    });
    unregisterPluginPanels("no-such-plugin");
    expect(getFloatingPanels().some((f) => f.id === fpId)).toBe(true);
  });

  // ── 票 37：浮窗/原生窗口的**外层标签**内部浮窗（tab.floats）里有该插件面板 ──

  function floatingWithNestedFloatPlugin() {
    return {
      type: "group", id: `fg-nf-${crypto.randomUUID().slice(0, 8)}`, activeTabId: "host-tab",
      tabs: [
        {
          id: "host-tab", panelId: "other", title: "Host", icon: "default",
          floats: [{
            type: "floating", id: `nf-${crypto.randomUUID().slice(0, 8)}`,
            x: 10, y: 10, width: 200, height: 150, zIndex: 10,
            group: {
              type: "group", id: `nfg-${crypto.randomUUID().slice(0, 8)}`, activeTabId: "nft-inner",
              tabs: [{ id: "nft-inner", panelId: PLUGIN_INNER, title: "Inner", icon: "default" }],
            },
          }],
        },
        { id: "plain-tab", panelId: "other", title: "Plain", icon: "default" },
      ],
    };
  }

  it("票 37 — 浮窗外层标签的 tab.floats 里含插件面板 → 卸载后该浮窗被关", () => {
    const fpId = makeFloating(floatingWithNestedFloatPlugin());
    expect(getFloatingPanels().some((f) => f.id === fpId)).toBe(true);
    unregisterPluginPanels(PLUGIN);
    expect(getFloatingPanels().some((f) => f.id === fpId)).toBe(false);
  });

  it("票 37 — 原生窗口外层标签的 tab.floats 里含插件面板 → 卸载后该窗口被关", () => {
    const label = `tw-nf-${crypto.randomUUID().slice(0, 8)}`;
    makeTauri({
      type: "group", id: `twg-${label}`, activeTabId: "host-tab",
      tabs: [{
        id: "host-tab", panelId: "other", title: "Host", icon: "default",
        floats: [{
          type: "floating", id: `tw-nf-${label}`, x: 10, y: 10, width: 200, height: 150, zIndex: 10,
          group: {
            type: "group", id: `tw-nfg-${label}`, activeTabId: "tw-nft",
            tabs: [{ id: "tw-nft", panelId: PLUGIN_INNER, title: "Inner", icon: "default" }],
          },
        }],
      }],
    }, label);
    expect(getTauriWindows().some((w) => w.label === label)).toBe(true);
    unregisterPluginPanels(PLUGIN);
    expect(getTauriWindows().some((w) => w.label === label)).toBe(false);
  });

  it("票 37 — 主树里外层标签的 tab.floats 含插件面板 → 卸载后该 float 被摘（宿主标签仍在）", () => {
    setTree({
      type: "group", id: "g-host", activeTabId: "host-tab",
      tabs: [{
        id: "host-tab", panelId: "other", title: "Host",
        layout: {
          type: "split", id: "g-host-inner", direction: "vertical", sizes: [100],
          children: [{ type: "group", id: "g-host-inner-a", activeTabId: "ia", tabs: [{ id: "ia", panelId: "other", title: "IA" }] }],
        },
        floats: [{
          type: "floating", id: "g-host-nf", x: 10, y: 10, width: 200, height: 150, zIndex: 10,
          group: {
            type: "group", id: "g-host-nfg", activeTabId: "nft",
            tabs: [{ id: "nft", panelId: PLUGIN_INNER, title: "Inner" }],
          },
        }],
      }],
    } as any);
    unregisterPluginPanels(PLUGIN);
    const host = (getTree() as any).tabs[0];
    expect(host.id).toBe("host-tab");
    expect("floats" in host).toBe(false);
    expect(JSON.stringify(getTree())).not.toContain(PLUGIN_INNER);
  });
});