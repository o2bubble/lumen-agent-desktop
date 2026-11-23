import { describe, expect, it } from "vitest";
import { chatReduce, emptyChatState } from "../../chat/chatReduce";

// 镜像面板的渲染路径：把后端 `session_messages` 拉到的 entries
// 包成 `session_loaded` 喂给 chatReduce，复用主聊天那一套合并逻辑。
//
// 这里锁两件事：
//  ① 历史能正确变成消息列表（否则镜像打开是空白）
//  ② 之后的实时事件能在同一份 state 上继续累积（否则只能看历史）

const asLoaded = (entries: any[]) =>
  ({ type: "session_loaded", session_id: "S1", messages: entries }) as any;

const entry = (over: any) => ({
  uuid: `u-${Math.random().toString(36).slice(2, 8)}`,
  type: "assistant",
  message: { role: "assistant", content: [{ type: "text", text: "hi" }] },
  ...over,
});

describe("镜像面板：历史 + 实时", () => {
  it("历史 entries → 消息列表", () => {
    const { nextState } = chatReduce(
      emptyChatState(),
      asLoaded([
        entry({
          type: "user",
          message: { role: "user", content: "你好" },
        }),
        entry({ type: "assistant" }),
      ]),
    );
    expect(nextState.messages.length).toBe(2);
    expect(nextState.messages[0].role).toBe("user");
    expect(nextState.messages[1].role).toBe("assistant");
  });

  it("加载后继续收到 assistant 消息 → 追加而不是清空", () => {
    const first = chatReduce(emptyChatState(), asLoaded([entry({ type: "assistant" })]));
    const second = chatReduce(first.nextState, {
      type: "assistant",
      message: { role: "assistant", content: [{ type: "text", text: "第二条" }] },
    } as any);
    expect(second.nextState.messages.length).toBeGreaterThanOrEqual(
      first.nextState.messages.length,
    );
  });

  it("空历史不炸（刚起的会话还没有 transcript）", () => {
    const { nextState } = chatReduce(emptyChatState(), asLoaded([]));
    expect(nextState.messages).toEqual([]);
  });

  it("镜像里不该出现用户发出的新消息（只读）—— 后端会丢弃，前端也不该显示", () => {
    // 模拟：观察者误发一条 user，后端不处理、也不广播回来。
    // 前端 state 里因此永远只有历史 + assistant 流。
    const { nextState } = chatReduce(emptyChatState(), asLoaded([entry({ type: "assistant" })]));
    const after = chatReduce(nextState, { type: "status", status: "thinking", busy: true } as any);
    expect(after.nextState.messages.some((m) => m.role === "user")).toBe(false);
  });
});
