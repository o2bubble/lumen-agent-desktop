// ── 审批弹层 = 聊天输入区的一次数据更新 ──
//
// 用户要求（2026-12-09）：
//  · AI 发起的审批弹出层在聊天面板里 —— 出现时补发 PANEL_UPDATED，折叠的输入区
//    面板要自动展开（否则审批弹层藏在 display:none 里，AI 看起来像卡死）；
//  · 弹层展示期间阻止面板自动收回（布局侧 DOM 判定），消失后恢复收回逻辑。
//
// 本文件验证事件侧：pendingControlRequest 的 null→非空转换发一次
// PANEL_UPDATED(chat-input)；重复写入同一请求不重复发；清除时不发。
// （「清除 → resumePendingAutoCollapse」的路径需要 DOM，见
//  layoutAutoCollapseFocus.dom.test 的阻塞用例。）

import { describe, it, expect, beforeEach } from "vitest";
import { windowBus } from "../services/windowBus";
import { Events } from "../services/events";
import { getChatState, replaceState, updateChatState } from "./chatStore";
import { emptyChatState } from "../chat/chatReduce";

const req = (id: string) => ({
  request_id: id,
  tool_name: "Bash",
  tool_input: { command: "ls" },
  description: "Bash",
});

let seen: string[];
let off: (() => void) | null = null;

beforeEach(() => {
  replaceState(emptyChatState());
  seen = [];
  off?.();
  off = windowBus.on(Events.PANEL_UPDATED, (d: { panelId: string }) => seen.push(d.panelId));
});

describe("审批弹层出现 → 补发 PANEL_UPDATED(chat-input)", () => {
  it("replaceState（reducer 的 control_request 路径）→ 发一次", () => {
    replaceState({ ...getChatState(), pendingControlRequest: req("r1") });
    expect(seen).toEqual(["chat-input"]);
  });

  it("updateChatState（跨窗 leaf 同步路径）→ 发一次", () => {
    updateChatState({ pendingControlRequest: req("r1") });
    expect(seen).toEqual(["chat-input"]);
  });

  it("同一请求的重复状态更新 → 不重复发", () => {
    updateChatState({ pendingControlRequest: req("r1") });
    updateChatState({ pendingControlRequest: req("r1") });
    updateChatState({ streaming: true });
    expect(seen).toEqual(["chat-input"]);
  });

  it("另一个请求替换（连续两次审批）→ 再发一次", () => {
    updateChatState({ pendingControlRequest: req("r1") });
    updateChatState({ pendingControlRequest: req("r2") });
    expect(seen).toEqual(["chat-input", "chat-input"]);
  });

  it("审批被清掉 → 不发 PANEL_UPDATED", () => {
    updateChatState({ pendingControlRequest: req("r1") });
    seen = [];
    updateChatState({ pendingControlRequest: null });
    expect(seen).toEqual([]);
  });

  it("普通状态更新（无审批变化）→ 不发", () => {
    updateChatState({ streaming: true });
    updateChatState({ connected: true });
    expect(seen).toEqual([]);
  });
});
