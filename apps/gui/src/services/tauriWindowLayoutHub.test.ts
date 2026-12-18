// ── 票 30（hub 部分）：主窗监听 LAYOUT_FLOATING_CHANGED → 发布 layout.tauriWindows sticky ──
//
// 与 `tauriWindowLayoutTransport.test.ts` 分开：那个文件不 mock 模块；这个文件要 mock
// crossWindowBus / windowBus / events / layoutStore.serializeLayout。

import { describe, it, expect, beforeEach, vi } from "vitest";

const publishes: Array<{ topic: string; payload: unknown; opts?: unknown }> = [];
let floatingHandler: (() => void) | null = null;

vi.mock("./crossWindowBus", () => ({
  crossWindowBus: {
    publish: (topic: string, payload: unknown, opts?: unknown) => { publishes.push({ topic, payload, opts }); },
    flush: vi.fn(),
    subscribe: vi.fn(),
    setBridgeOut: vi.fn(),
    getAllSticky: () => ({}),
  },
}));

vi.mock("./windowBus", () => ({
  windowBus: {
    on: vi.fn((evt: string, h: () => void) => {
      if (evt === "layout.floating.changed") floatingHandler = h;
      return () => {};
    }),
    emit: vi.fn(),
  },
}));

vi.mock("./events", () => ({
  Events: new Proxy({}, {
    get: (_t, k) => (k === "LAYOUT_FLOATING_CHANGED" ? "layout.floating.changed" : `evt.${String(k)}`),
  }),
}));

vi.mock("../stores/settingsStore", () => ({ getSettings: () => ({}) }));
vi.mock("../stores/desktopStore", () => ({ syncDesktopsFromBus: vi.fn(), getActiveDesktopId: () => "" }));

/** 假 layoutStore：serializeLayout().tauriWindows 返回测试可控内容。 */
let fakeTauriWindows: unknown[] = [];
vi.mock("../stores/layoutStore", () => ({
  serializeLayout: () => ({ tauriWindows: fakeTauriWindows }),
}));

describe("crossWindowBusHub — 发布 layout.tauriWindows（票 30）", () => {
  beforeEach(() => {
    publishes.length = 0;
    floatingHandler = null;
    fakeTauriWindows = [{ type: "tauri", id: "tw-1", label: "float-a--1", group: { type: "group", id: "g", tabs: [], activeTabId: null } }];
  });

  async function startHub() {
    vi.resetModules();
    const { startCrossWindowBusHub } = await import("./crossWindowBusHub");
    startCrossWindowBusHub();
  }

  it("启动时 publish 一次 layout.tauriWindows（sticky: true）", async () => {
    await startHub();
    const call = publishes.find((p) => p.topic === "layout.tauriWindows");
    expect(call, "启动时应发布 layout.tauriWindows").toBeTruthy();
    expect(call!.payload).toEqual(fakeTauriWindows);
    expect(call!.opts).toEqual({ sticky: true });
  });

  it("监听 LAYOUT_FLOATING_CHANGED → 再 publish layout.tauriWindows（带最新快照）", async () => {
    await startHub();
    expect(floatingHandler, "应注册 LAYOUT_FLOATING_CHANGED 监听").toBeTruthy();
    publishes.length = 0;
    fakeTauriWindows = [{ type: "tauri", id: "tw-2", label: "float-b--2", group: { type: "group", id: "g2", tabs: [], activeTabId: null } }];
    floatingHandler!();
    const call = publishes.find((p) => p.topic === "layout.tauriWindows");
    expect(call, "事件后应重发 layout.tauriWindows").toBeTruthy();
    expect(call!.payload).toEqual(fakeTauriWindows);
    expect(call!.opts).toEqual({ sticky: true });
  });
});