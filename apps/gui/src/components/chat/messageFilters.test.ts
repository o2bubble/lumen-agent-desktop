import { describe, it, expect } from "vitest";
import { filterMessages, nextFilter } from "./messageFilters";
import type { ChatMessage, ToolUse } from "../../stores/chatStore";

const tool = (id: string, name: string): ToolUse =>
  ({ id, index: 0, name, input: {}, status: "done" });

const userMsg = (id: string, content = "hi"): ChatMessage =>
  ({ id, role: "user", content, timestamp: 1 });
const assistantMsg = (id: string, opts: Partial<ChatMessage> = {}): ChatMessage =>
  ({ id, role: "assistant", content: "reply", timestamp: 2, ...opts });

describe("nextFilter", () => {
  it("点同一个模式两次 → 回到全部", () => {
    expect(nextFilter("user", "user")).toBe("all");
    expect(nextFilter("deliver", "deliver")).toBe("all");
  });

  it("点另一个模式 → 直接切换（互斥，不叠加）", () => {
    expect(nextFilter("user", "deliver")).toBe("deliver");
    expect(nextFilter("all", "deliver")).toBe("deliver");
  });
});

describe("filterMessages", () => {
  const messages = [
    userMsg("u1"),
    assistantMsg("a1", { content: "看看这个" }),
    assistantMsg("a2", {
      content: "交付了两个文件",
      thinking: "想想",
      toolUses: [tool("t1", "gui_deliver")],
    }),
    assistantMsg("a3", { toolUses: [tool("t2", "Bash"), tool("t3", "Read")] }),
    assistantMsg("a4", {
      content: "混合",
      toolUses: [tool("t4", "mcp__super-desktop__gui_deliver"), tool("t5", "Bash")],
    }),
  ];

  it("all → 原样返回（同一个数组引用，避免无谓重渲染）", () => {
    expect(filterMessages(messages, "all")).toBe(messages);
  });

  it("user → 只剩用户消息", () => {
    expect(filterMessages(messages, "user").map((m) => m.id)).toEqual(["u1"]);
  });

  it("deliver → 只剩带交付卡片的消息", () => {
    // a2 是裸名 gui_deliver；a4 是 MCP 前缀的 mcp__<server>__gui_deliver —— 两种都要认
    expect(filterMessages(messages, "deliver").map((m) => m.id)).toEqual(["a2", "a4"]);
  });

  it("deliver → 剥掉文字和思考，只留交付卡片", () => {
    const [m] = filterMessages(messages, "deliver");
    expect(m.content).toBe("");
    expect(m.thinking).toBeUndefined();
    expect(m.toolUses?.map((t) => t.id)).toEqual(["t1"]);
  });

  it("deliver → 同一消息里的其它工具不会带进来（否则又是一屏噪声）", () => {
    const out = filterMessages(messages, "deliver");
    const a4 = out.find((m) => m.id === "a4")!;
    expect(a4.toolUses?.map((t) => t.name)).toEqual(["mcp__super-desktop__gui_deliver"]);
  });

  it("deliver → 不修改原消息对象（过滤要幂等，不能被反复调用搞坏）", () => {
    filterMessages(messages, "deliver");
    expect(messages[2].content).toBe("交付了两个文件");
    expect(messages[4].toolUses).toHaveLength(2);
  });

  it("deliver → 没有交付卡片时返回空数组（而不是抛错）", () => {
    expect(filterMessages([userMsg("x")], "deliver")).toEqual([]);
  });
});
