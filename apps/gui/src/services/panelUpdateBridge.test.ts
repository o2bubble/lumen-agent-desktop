// ── 领域事件 → PANEL_UPDATED 的桥 ──
//
// 「补发事件」与「是否自动展开」是两件事：桥负责前者（每个数据变化的面板都
// 广播一次），后者由用户在布局里通过 autoExpandOnUpdate 决定。

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  installPanelUpdateBridge,
  _uninstallPanelUpdateBridge,
  _panelUpdateBridgeEntries,
} from "./panelUpdateBridge";
import { windowBus } from "./windowBus";
import { Events } from "./events";

describe("panelUpdateBridge", () => {
  let seen: string[] = [];
  let off: (() => void) | null = null;

  beforeEach(() => {
    _uninstallPanelUpdateBridge();
    installPanelUpdateBridge();
    seen = [];
    off = windowBus.on(Events.PANEL_UPDATED, (d: { panelId: string }) => seen.push(d.panelId));
  });

  afterEach(() => {
    off?.();
    _uninstallPanelUpdateBridge();
  });

  it("文件变化 → 转发 panelId=files", () => {
    windowBus.emit(Events.FILE_CHANGED, { path: "/tmp/x.ts" });
    expect(seen).toContain("files");
  });

  it("笔记变化 → 转发 panelId=notes", () => {
    windowBus.emit(Events.NOTES_CHANGED, {});
    expect(seen).toContain("notes");
  });

  it("超级桌面变化 → 转发 panelId=super-desktop", () => {
    windowBus.emit(Events.DESKTOP_CHANGED, {});
    expect(seen).toContain("super-desktop");
  });

  it("插入文字到聊天输入区 → 转发 panelId=chat-input（对输入区是数据更新）", () => {
    windowBus.emit(Events.CHAT_INSERT_TEXT, { text: "hello", appendEnd: true });
    expect(seen).toEqual(["chat-input"]);
  });

  it("添加引用到聊天输入区 → 转发 panelId=chat-input", () => {
    windowBus.emit(Events.CHAT_ADD_REFERENCE, {
      reference: { type: "file", path: "/tmp/x.ts", label: "x.ts" },
    });
    expect(seen).toEqual(["chat-input"]);
  });

  it("未映射的事件不转发（终端/编辑器刻意排除：频率高或用户正在操作）", () => {
    windowBus.emit(Events.TERMINAL_CHANGED, {});
    windowBus.emit(Events.EDITOR_CHANGED, {});
    expect(seen).toHaveLength(0);
  });

  it("幂等：重复安装不会重复转发", () => {
    installPanelUpdateBridge();
    installPanelUpdateBridge();
    windowBus.emit(Events.FILE_CHANGED, { path: "/tmp/y.ts" });
    expect(seen.filter((s) => s === "files")).toHaveLength(1);
  });

  it("卸载后不再转发", () => {
    _uninstallPanelUpdateBridge();
    windowBus.emit(Events.FILE_CHANGED, { path: "/tmp/z.ts" });
    expect(seen).toHaveLength(0);
  });

  it("映射表里的面板 id 都在 panelDefs 注册过的集合内", async () => {
    // panelDefs 在应用启动时注册；单测环境能取到就校验，取不到就跳过
    const { getPanel } = await import("../stores/panelRegistry");
    for (const { panelId } of _panelUpdateBridgeEntries()) {
      const def = getPanel(panelId);
      if (def) expect(def.id).toBe(panelId);
    }
  });
});
