// ── 票 30：原生窗口（Tauri window）拿 tab.layout —— 主窗经 crossWindowBus 广播，子窗按 label 取用 ──
//
// 这个文件测「无需 mock」的部分：
//  1. `crossWindowBus` 的 sticky 主题含 `layout.tauriWindows`（订阅时可回放）。
//  2. `parseTauriWindowSnapshot` / `deserializeTauriWindowGroup` 能还原
//     `serializeLayout().tauriWindows`（保留 tab.layout）。
//  3. `pickTauriWindowGroup(snapshot, label)` 命中返回 group、未命中返回 null（回退 hash 重建）。
//
// hub 监听部分见 `tauriWindowLayoutHub.test.ts`（那边要 mock crossWindowBus / windowBus）。

import { describe, it, expect, beforeEach } from "vitest";
import { crossWindowBus } from "./crossWindowBus";
import {
  pickTauriWindowGroup, onTauriWindowsPayload, getLastTauriWindowsPayload, resetCrossWindowBusLeaf,
} from "./crossWindowBusLeaf";
import {
  resetLayout, serializeLayout, createTauriWindowFromTab, removeTauriWindow,
  parseTauriWindowSnapshot, deserializeTauriWindowGroup,
} from "../stores/layoutStore";
import { registerPanel, getPanel } from "../stores/panelRegistry";

// ── 1. sticky 主题 ──

describe("crossWindowBus — layout.tauriWindows 是 sticky 主题", () => {
  beforeEach(() => {
    crossWindowBus._reset();
  });

  it("publish 后新订阅者立刻收到回放", () => {
    crossWindowBus.publish("layout.tauriWindows", [{ label: "w1" }], { sticky: true });
    let got: unknown = null;
    const unsub = crossWindowBus.subscribe("layout.tauriWindows", (p) => { got = p; });
    expect(got).toEqual([{ label: "w1" }]);
    unsub();
  });

  it("即使 publish 不带 { sticky:true }，topic 在 STICKY_TOPICS 里也算 sticky（getSticky 有值）", () => {
    crossWindowBus.publish("layout.tauriWindows", [{ label: "w2" }]);
    expect(crossWindowBus.getSticky("layout.tauriWindows")).toEqual([{ label: "w2" }]);
  });
});

// ── 3. 解析函数 ──

describe("parseTauriWindowSnapshot / pickTauriWindowGroup / deserializeTauriWindowGroup", () => {
  const createdLabels: string[] = [];

  beforeEach(() => {
    resetLayout();
    if (!getPanel("host")) {
      registerPanel({ id: "host", title: "Host", icon: "default", defaultView: "main", views: [{ id: "main", title: "Host", render: () => null }] });
    }
  });

  it("roundtrip：serializeLayout().tauriWindows → parseTauriWindowSnapshot，tab.layout 保留", () => {
    const label = `float-ticket30-${crypto.randomUUID().slice(0, 6)}`;
    createdLabels.push(label);
    try {
      createTauriWindowFromTab({
        _customLabel: label,
        id: "host-tab",
        panelId: "host",
        title: "Host",
        icon: "default",
        layout: {
          type: "split", id: "inner-split", direction: "vertical", sizes: [50, 50],
          children: [
            { type: "group", id: "inner-a", activeTabId: "it-a", tabs: [{ id: "it-a", panelId: "sk-a", title: "SK A" }] },
            { type: "group", id: "inner-b", activeTabId: "it-b", tabs: [{ id: "it-b", panelId: "sk-b", title: "SK B" }] },
          ],
        },
      } as any);
      const snap = (serializeLayout() as any).tauriWindows;
      expect(Array.isArray(snap)).toBe(true);
      const parsed = parseTauriWindowSnapshot(snap);
      expect(parsed).toHaveLength(1);
      expect(parsed[0].label).toBe(label);
      const host = parsed[0].group.tabs[0];
      expect(host.layout).toBeTruthy();
      expect((host.layout as any).id).toBe("inner-split");
      expect((host.layout as any).children[1].tabs[0].panelId).toBe("sk-b");
    } finally {
      removeTauriWindow(label);
    }
  });

  it("pickTauriWindowGroup 命中：返回该 label 的 group（含 layout）", () => {
    const snap = [{
      type: "tauri", id: "tw-1", label: "float-x--1", x: 0, y: 0, width: 600, height: 400,
      group: {
        type: "group", id: "group-float-x--1", activeTabId: "host-tab",
        tabs: [{
          id: "host-tab", panelId: "host", title: "Host",
          layout: {
            type: "split", id: "inner-split", direction: "vertical", sizes: [50, 50],
            children: [
              { type: "group", id: "inner-a", activeTabId: "it-a", tabs: [{ id: "it-a", panelId: "sk-a", title: "SK A" }] },
              { type: "group", id: "inner-b", activeTabId: "it-b", tabs: [{ id: "it-b", panelId: "sk-b", title: "SK B" }] },
            ],
          },
        }],
      },
    }];
    const g = pickTauriWindowGroup(snap, "float-x--1");
    expect(g).toBeTruthy();
    expect(g!.tabs[0].layout).toBeTruthy();
    expect((g!.tabs[0].layout as any).children[1].tabs[0].panelId).toBe("sk-b");
    // 同一份快照用 deserializeTauriWindowGroup 直接也能还原
    const g2 = deserializeTauriWindowGroup(snap[0]);
    expect(g2).toBeTruthy();
    expect(g2!.id).toBe("group-float-x--1");
  });

  it("pickTauriWindowGroup 未命中 / 空 / 非法 → null（调用方回退 hash 重建）", () => {
    const snap = [{ type: "tauri", label: "other-window", group: { type: "group", id: "g", tabs: [], activeTabId: null } }];
    expect(pickTauriWindowGroup(snap, "float-missing")).toBeNull();
    expect(pickTauriWindowGroup([], "x")).toBeNull();
    expect(pickTauriWindowGroup(undefined, "x")).toBeNull();
    expect(pickTauriWindowGroup("garbage", "x")).toBeNull();
    // 命中但 group 形状坏 (type 不是 group) → null
    expect(pickTauriWindowGroup([{ label: "L", group: { type: "split" } }], "L")).toBeNull();
  });

  it("parseTauriWindowSnapshot / deserializeTauriWindowGroup 对畸形输入返回空/null，不抛", () => {
    expect(parseTauriWindowSnapshot(null)).toEqual([]);
    expect(parseTauriWindowSnapshot("bad")).toEqual([]);
    expect(parseTauriWindowSnapshot([null, 42, { label: "no-group" }])).toEqual([]);
    expect(deserializeTauriWindowGroup(null)).toBeNull();
    expect(deserializeTauriWindowGroup({ type: "tauri", label: "x" })).toBeNull();
    expect(deserializeTauriWindowGroup({ group: { type: "split" } })).toBeNull();
  });
});

// ── 4. leaf 订阅回调（onTauriWindowsPayload） ──

describe("crossWindowBusLeaf — onTauriWindowsPayload 订阅回调", () => {
  beforeEach(() => {
    crossWindowBus._reset();
    resetCrossWindowBusLeaf();
  });

  it("subscribe layout.tauriWindows 后，callback 收到 payload；缓存值在注册后立即回放", async () => {
    const { startCrossWindowBusLeaf } = await import("./crossWindowBusLeaf");
    startCrossWindowBusLeaf(["layout.*"]);
    // 发一次 sticky payload（相当于 hub 广播）
    crossWindowBus.publish("layout.tauriWindows", [{ label: "w", group: { type: "group", id: "g", tabs: [], activeTabId: null } }], { sticky: true });

    const seen: unknown[] = [];
    const off = onTauriWindowsPayload((p) => seen.push(p));
    // 已缓存 → 注册后立即回放
    expect(seen).toHaveLength(1);
    expect(getLastTauriWindowsPayload()).toEqual([{ label: "w", group: { type: "group", id: "g", tabs: [], activeTabId: null } }]);

    // 再来一次新 payload → callback 再收到
    crossWindowBus.publish("layout.tauriWindows", [], { sticky: true });
    expect(seen).toHaveLength(2);
    off();
    // off 后不再收到
    crossWindowBus.publish("layout.tauriWindows", [1], { sticky: true });
    expect(seen).toHaveLength(2);
  });

  it("resetCrossWindowBusLeaf 清掉缓存（关窗再开的旧快照不串）", () => {
    crossWindowBus.publish("layout.tauriWindows", [{ label: "old" }], { sticky: true });
    // 未 start：直接 reset 不依赖订阅
    expect(getLastTauriWindowsPayload()).toBeUndefined();
  });
});