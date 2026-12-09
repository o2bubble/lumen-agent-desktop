// ── 超级桌面加载时机：不等 claude 后端 ──
//
// 用户实测：超级桌面打开时 loading 很久（「没存多少数据啊」）。
//
// 两个 bug 叠加：
//  1. loadDesktops 等的是 BACKEND_PORT_READY —— claude 后端实测 31s+ 才起完，
//     而桌面数据在 GUI 自己的 DB 里（Rust + gui-server），与后端无关。
//  2. **TDZ bug**：粘性回放是同步的（windowBus.on 注册时就调用 handler），
//     旧回调里 `off()` 引用了尚未赋值的 const → ReferenceError 被 EventBus
//     的 try/catch 吞掉 → fetchDesktops() 永远不触发 → 只能等 8 秒兜底定时器。
//     后端已就绪时打开面板必中（sticky 已存在 → 同步回放）。
//
// 修法：WORKSPACE_BOUND（bind_workspace 返回即发）与 BACKEND_PORT_READY 先到先得；
// 订阅注册前先设好兜底定时器，粘性回放同步触发也安全。

import { describe, it, expect, vi } from "vitest";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

vi.mock("../services/statusMsgStore", () => ({
  addStatusMessage: vi.fn(),
}));

import { loadDesktops, resetDesktopsLoad, getDesktops } from "./desktopStore";
import { windowBus } from "../services/windowBus";
import { Events } from "../services/events";

function rec(id: string, name: string) {
  const now = new Date().toISOString();
  return {
    id, name, pan_x: 0, pan_y: 0, zoom: 1, show_grid: true, grid_size: 20,
    snap_to_grid: false, created_at: now, updated_at: now, items: [], connections: [],
  };
}

/** 1 秒 race 守卫：正确实现毫秒级完成，旧实现（8s 兜底）在这里判红而不是干等。 */
function withFastGuard(p: Promise<void>): Promise<void> {
  return Promise.race([
    p,
    new Promise<void>((_, reject) => {
      setTimeout(() => reject(new Error("加载没有立即开始（疑似等 8s 兜底定时器）")), 1000);
    }),
  ]);
}

describe("loadDesktops 加载时机", () => {
  it("WORKSPACE_BOUND 单独即可触发加载（后端还在启动，不等端口）", async () => {
    resetDesktopsLoad();
    windowBus.clearSticky(Events.BACKEND_PORT_READY);
    windowBus.clearSticky(Events.WORKSPACE_BOUND);
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "db_get_desktops") return Promise.resolve([rec("d-1", "One"), rec("d-2", "Two")]);
      return Promise.resolve(undefined);
    });

    // 时序：绑定已完成（DB 指向工作区），claude 后端要 31s 后才就绪 → 此时只有 WORKSPACE_BOUND
    windowBus.emit(Events.WORKSPACE_BOUND, { workDir: "/ws" }, { sticky: true });
    await withFastGuard(loadDesktops());
    expect(getDesktops()).toHaveLength(2);
  });

  it("面板加载时事件已粘住（同步回放）→ 立刻拉取，不落入 8s 兜底", async () => {
    resetDesktopsLoad();
    windowBus.clearSticky(Events.BACKEND_PORT_READY);
    windowBus.clearSticky(Events.WORKSPACE_BOUND);
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "db_get_desktops") return Promise.resolve([rec("d-1", "One")]);
      return Promise.resolve(undefined);
    });

    // 后端早已就绪（BACKEND_PORT_READY sticky 已存在），用户此后才打开超级桌面。
    // 旧实现：sticky 同步回放 → 回调里 off() TDZ 抛错被吞 → fetch 永不执行。
    windowBus.emit(Events.BACKEND_PORT_READY, { port: 1 }, { sticky: true });
    await withFastGuard(loadDesktops());
    expect(getDesktops()).toHaveLength(1);

    // 防泄漏：加载完成后粘性事件再发一次不应触发第二次 fetch
    const callsBefore = invokeMock.mock.calls.filter((c) => c[0] === "db_get_desktops").length;
    windowBus.emit(Events.WORKSPACE_BOUND, { workDir: "/ws" }, { sticky: true });
    await new Promise((r) => setTimeout(r, 0));
    const callsAfter = invokeMock.mock.calls.filter((c) => c[0] === "db_get_desktops").length;
    expect(callsAfter).toBe(callsBefore);
  });

  it("两个事件都不来 → 兜底超时仍会拉取（不能永久转圈）", async () => {
    vi.useFakeTimers();
    try {
      resetDesktopsLoad();
      windowBus.clearSticky(Events.BACKEND_PORT_READY);
      windowBus.clearSticky(Events.WORKSPACE_BOUND);
      invokeMock.mockImplementation((cmd: string) => {
        if (cmd === "db_get_desktops") return Promise.resolve([rec("d-1", "One")]);
        return Promise.resolve(undefined);
      });
      const p = loadDesktops();
      await vi.advanceTimersByTimeAsync(8000);
      await p;
      expect(getDesktops()).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
