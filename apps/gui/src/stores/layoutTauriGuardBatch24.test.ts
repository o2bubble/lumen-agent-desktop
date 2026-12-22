// @vitest-environment happy-dom
// ── Batch 24 / 票 56：无 Tauri 运行时（`__TAURI_INTERNALS__` 不存在）时
//    createTauriWindowFromTab / restoreLayout 不得 fire-and-forget 调 invoke ──
//
// 背景（已实测）：happy-dom / node 测试里没有 `window.__TAURI_INTERNALS__`，
//   dynamic `import("@tauri-apps/api/core")` → `invoke("create_floating_window")` 抛
//   `TypeError: Cannot read properties of undefined (reading 'invoke')` → `.catch` 吞掉后
//   仍异步落一条「新窗口打开失败：…」status —— 迟到的那条会落到下一条用例的
//   addStatusMessage 断言上（chatInputPanel.slashPanel.test.tsx 既有 flake 的根因）。
//   restoreLayout 对每个保留的 tauriWindows 条目同样 fire-and-forget 调 invoke（无 catch）。
//
// 本文件**不 mock** `@tauri-apps/api/core`：真实模块在无 `__TAURI_INTERNALS__`（或 stub 了
// 但 `invoke` 不是函数）时都会 reject，正好用来观察「有没有触发 invoke」。
//
// 验收见 .scratch/layout-system-fixes/issues/56-tauri-runtime-guard.md 与 spec.md Batch 24 节。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  resetLayout, createTauriWindowFromTab, getTauriWindows, removeTauriWindow,
  restoreLayout, setTree, setNativeWindowCloserForTest,
} from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";
import { getStatusMessages, clearStatusMessages } from "./statusMsgStore";
import type { LayoutNode, TabGroup, TabInstance } from "../types/layout";

// 直接打 `addStatusMessage` 调用次数：layoutStore 是用 ESM 静态 import 绑定的同一函数引用，
// spyOn 模块导出对这个可变绑定不一定生效 → 全局 mock 同时记次数并透传真实实现。
const addStatusSpy = vi.fn();
vi.mock("./statusMsgStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./statusMsgStore")>();
  return {
    ...actual,
    addStatusMessage: (...args: Parameters<typeof actual.addStatusMessage>) => {
      addStatusSpy(...args);
      return actual.addStatusMessage(...args);
    },
  };
});

const PANEL_IDS = ["host", "sk-a", "sk-b"] as const;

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

const t = (panelId: string, id: string, title = panelId): TabInstance => ({ id, panelId, title });

/** 等 n 个 macrotask（动态 import + async invoke 的 catch 链都要走完）。 */
const flush = async (ms = 50) => {
  await new Promise((r) => setTimeout(r, ms));
  await new Promise((r) => setTimeout(r, 0));
};

const WINDOW_KEY = "__TAURI_INTERNALS__";
const setTauriInternals = (v: unknown) => {
  (window as unknown as Record<string, unknown>)[WINDOW_KEY] = v;
};
const clearTauriInternals = () => {
  delete (window as unknown as Record<string, unknown>)[WINDOW_KEY];
};

let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  clearTauriInternals(); // 默认「无 Tauri 运行时」；需要的用例自己 stub
  resetLayout();
  ensurePanels();
  setNativeWindowCloserForTest(async () => {});
  // 清掉上一个文件/上一个用例可能留下的原生窗口与 status
  while (getTauriWindows().length) removeTauriWindow(getTauriWindows()[0].label);
  clearStatusMessages();
  addStatusSpy.mockClear();
  setTree({ type: "group", id: "main-group", tabs: [], activeTabId: null } as LayoutNode);
  consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  while (getTauriWindows().length) removeTauriWindow(getTauriWindows()[0].label);
  setNativeWindowCloserForTest(async () => {});
  clearTauriInternals();
  clearStatusMessages();
  consoleErrorSpy.mockRestore();
});

// ════════════════════════════════════════════════════════════════════════
//  无 __TAURI_INTERNALS__
// ════════════════════════════════════════════════════════════════════════

describe("票 56 — 无 __TAURI_INTERNALS__：不触发 invoke、不发 status", () => {
  it("createTauriWindowFromTab：注册项照常写入（去重/notify 语义不变），但无 status / console.error（立刻 + 等 50ms 后）", async () => {
    expect((window as any)[WINDOW_KEY]).toBeUndefined();
    const before = getStatusMessages().length;

    const label = createTauriWindowFromTab({ id: "t1", panelId: "host", title: "H" } as TabInstance);
    expect(label).toMatch(/^float-host--/);
    // 注册表有该项（label 对应）
    const tws = getTauriWindows();
    expect(tws).toHaveLength(1);
    expect(tws[0].label).toBe(label);
    expect(tws[0].group.tabs[0].panelId).toBe("host");
    expect(tws[0].group.tabs[0].title).toBe("H");

    // 立刻：不产生任何 status（连「正在打开新窗口」info 都不发）
    expect(getStatusMessages().length).toBe(before);
    expect(addStatusSpy).not.toHaveBeenCalled();
    expect(consoleErrorSpy).not.toHaveBeenCalled();

    // 等动态 import + 异步 catch 链走完：不得冒出迟到的「新窗口打开失败」error /「新窗口已打开」
    await flush(50);
    expect(getStatusMessages().length).toBe(before);
    expect(addStatusSpy).not.toHaveBeenCalled();
    expect(consoleErrorSpy).not.toHaveBeenCalled();
  });

  it("createTauriWindowFromTab 同 panelId 去重语义不变（旧窗口被替换、只剩新 label）", async () => {
    // label 的 `--<Date.now().toString(36)>` 同一毫秒内会撞（既有行为，不是本票范围）→ 用 _customLabel 区分
    const l1 = createTauriWindowFromTab({ _customLabel: "float-guard-dedup--1", id: "t1", panelId: "host", title: "H1" } as any);
    const l2 = createTauriWindowFromTab({ _customLabel: "float-guard-dedup--2", id: "t2", panelId: "host", title: "H2" } as any);
    expect(l1).toBe("float-guard-dedup--1");
    expect(l2).toBe("float-guard-dedup--2");
    const tws = getTauriWindows();
    expect(tws).toHaveLength(1);
    expect(tws[0].label).toBe(l2);
    expect(tws[0].group.tabs[0].title).toBe("H2");
    await flush(50);
    expect(addStatusSpy).not.toHaveBeenCalled();
    expect(consoleErrorSpy).not.toHaveBeenCalled();
  });

  it("restoreLayout 带 tauriWindows（保留项）：无 status / 无 console.error（含等 50ms 后）", async () => {
    const label = "float-guard-restore--1";
    const group: TabGroup = {
      type: "group", id: `group-${label}`, activeTabId: "rt1",
      tabs: [t("host", "rt1", "Host")],
    };
    const before = getStatusMessages().length;

    restoreLayout({
      version: 2,
      tree: { type: "group", id: "main-group", tabs: [], activeTabId: null },
      floatingPanels: [],
      tauriWindows: [{ type: "tauri", id: "tw1", label, x: 100, y: 100, width: 500, height: 400, group }],
    });

    const tws = getTauriWindows();
    expect(tws).toHaveLength(1);
    expect(tws[0].label).toBe(label);
    expect(tws[0].group.tabs[0].panelId).toBe("host");

    expect(getStatusMessages().length).toBe(before);
    expect(addStatusSpy).not.toHaveBeenCalled();
    expect(consoleErrorSpy).not.toHaveBeenCalled();

    await flush(50);
    expect(getStatusMessages().length).toBe(before);
    expect(addStatusSpy).not.toHaveBeenCalled();
    expect(consoleErrorSpy).not.toHaveBeenCalled();
  });

  it("restoreLayout 连续两次（同批 label）：不关旧窗、不 invoke、无 status/console.error", async () => {
    const label = "float-guard-twice--1";
    const data = {
      version: 2,
      tree: { type: "group", id: "main-group", tabs: [], activeTabId: null },
      floatingPanels: [],
      tauriWindows: [{
        type: "tauri", id: "tw1", label, x: 10, y: 10, width: 500, height: 400,
        group: { type: "group", id: `group-${label}`, activeTabId: "rt1", tabs: [t("host", "rt1", "Host")] },
      }],
    };
    const closed: string[] = [];
    setNativeWindowCloserForTest(async (l: string) => { closed.push(l); });
    restoreLayout(data);
    restoreLayout(data);
    expect(getTauriWindows().map((tw) => tw.label)).toEqual([label]);
    expect(closed).toEqual([]);
    await flush(50);
    expect(addStatusSpy).not.toHaveBeenCalled();
    expect(consoleErrorSpy).not.toHaveBeenCalled();
  });
});

// ════════════════════════════════════════════════════════════════════════
//  设了 window.__TAURI_INTERNALS__（stub，不 mock 模块）：走原路径
// ════════════════════════════════════════════════════════════════════════

describe("票 56 — 设了 __TAURI_INTERNALS__：仍走原路径（不静默跳过、不同步崩）", () => {
  it("createTauriWindowFromTab 同步返回非空 label + 注册项存在 + 立刻发「正在打开新窗口」info", async () => {
    // stub 不带 invoke 函数 → 真实模块 async invoke 会 reject（async 函数 → Promise reject），
    // 由 .catch 吞掉并落一条「新窗口打开失败」error —— 证明守卫放行、原路径照走。
    setTauriInternals({});
    let label = "";
    expect(() => {
      label = createTauriWindowFromTab({ id: "t1", panelId: "host", title: "H" } as TabInstance);
    }).not.toThrow();
    expect(label).toBeTruthy();
    expect(getTauriWindows().some((tw) => tw.label === label)).toBe(true);
    // 同步的「正在打开新窗口」info 立刻可见（Tauri 文案不变）
    expect(getStatusMessages().some((m) => m.text === "正在打开新窗口：H..." && m.level === "info")).toBe(true);

    // 异步失败路径：等它走完，断言它确实走到了 error（被守卫放行）；不因 console.error 污染
    await vi.waitFor(() => {
      expect(getStatusMessages().some((m) => m.level === "error" && m.text.startsWith("新窗口打开失败："))).toBe(true);
    }, { timeout: 2000, interval: 10 });
    expect(consoleErrorSpy).toHaveBeenCalled();
  });

  it("createTauriWindowFromTab 成功路径（stub 带 invoke 函数）：落「新窗口已打开」success", async () => {
    const calls: Array<[string, unknown]> = [];
    setTauriInternals({
      invoke: (cmd: string, args: unknown) => { calls.push([cmd, args]); return Promise.resolve(); },
    });
    const label = createTauriWindowFromTab({ _customLabel: "float-guard-ok--1", id: "t1", panelId: "host", title: "OK" } as any);
    expect(label).toBe("float-guard-ok--1");
    await vi.waitFor(() => {
      expect(getStatusMessages().some((m) => m.level === "success" && m.text === "新窗口已打开：OK")).toBe(true);
    }, { timeout: 2000, interval: 10 });
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe("create_floating_window");
    expect(calls[0][1]).toMatchObject({ label, panelId: "host", title: "OK", width: 600, height: 400 });
    expect(getStatusMessages().filter((m) => m.level === "error")).toEqual([]);
  });

  it("restoreLayout 带 tauriWindows：守卫放行 → 动态 import 后真的 invoke 了 create_floating_window", async () => {
    const label = "float-guard-tauri--1";
    // stub 带 invoke 函数记录调用：真实 `@tauri-apps/api/core` 的 invoke 就是转调
    // `window.__TAURI_INTERNALS__.invoke(cmd, args, options)`。守卫若误挡，calls 恒空。
    const calls: Array<[string, unknown]> = [];
    setTauriInternals({
      invoke: (cmd: string, args: unknown) => { calls.push([cmd, args]); return Promise.resolve(); },
    });
    restoreLayout({
      version: 2,
      tree: { type: "group", id: "main-group", tabs: [], activeTabId: null },
      floatingPanels: [],
      tauriWindows: [{
        type: "tauri", id: "tw1", label, x: 10, y: 10, width: 500, height: 400,
        group: { type: "group", id: `group-${label}`, activeTabId: "rt1", tabs: [t("host", "rt1", "Host")] },
      }],
    });
    await vi.waitFor(() => { expect(calls.length).toBe(1); }, { timeout: 2000, interval: 10 });
    expect(calls[0][0]).toBe("create_floating_window");
    // title 是 refreshTitles 从 registry 刷新后的值（"host"，不是持久化里的 "Host"）—— 与本票无关的既有行为
    expect(calls[0][1]).toMatchObject({ label, panelId: "host", title: "host", width: 500, height: 400 });
    await flush(50);
    // restoreLayout 路径本来就不发 status → 无新增 status
    expect(addStatusSpy).not.toHaveBeenCalled();
  });
});