// ── MCP 工具名 → Tauri 命令名的映射 ──
//
// 两层命名不同，混了就是**运行时才炸**：
//   · MCP 工具名：`gui_note_list`（模型看到的名字，2026-12-03 起带 gui_ 前缀）
//   · Tauri 命令名：`note_list`（Rust #[tauri::command]，**没有** gui_ 前缀）
//
// 2026-12-03 统一工具名前缀时，批量替换把这层 `invoke("note_list")` 的字符串
// 也改了 → 笔记工具全部报 "Command gui_note_list not found"。当时 1546 条
// 测试全绿，因为没有一条测试走到 dispatch 的 invoke 分支。
//
// 这个文件补上守卫：**只要工具名和命令名被绑死在一起，就必须有测试穿过边界。**

import { describe, it, expect, vi, beforeEach } from "vitest";

const invoked: { cmd: string; args: unknown }[] = [];

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args?: unknown) => {
    invoked.push({ cmd, args });
    // 返回类型随便：这里只关心命令名
    return [];
  }),
}));

import { dispatchTool } from "./mcpBridge";

beforeEach(() => {
  invoked.length = 0;
});

describe("dispatchTool：MCP 工具名 → Tauri 命令名", () => {
  const cases: [string, Record<string, unknown>, string][] = [
    ["gui_note_list", { limit: 10 }, "note_list"],
    ["gui_note_search", { query: "x" }, "note_search"],
    ["gui_note_get", { id: "n1" }, "note_get"],
    ["gui_note_delete", { id: "n1" }, "note_delete"],
    ["gui_note_tags", {}, "note_tags"],
    ["gui_note_update", { id: "n1" }, "note_update"],
    ["gui_note_create", { title: "t", content: "c", action: "store" }, "note_create"],
  ];

  for (const [tool, params, expectedCmd] of cases) {
    it(`${tool} → invoke("${expectedCmd}")`, async () => {
      await dispatchTool(tool, params);
      const cmds = invoked.map((i) => i.cmd);
      expect(cmds).toContain(expectedCmd);
      // 反向断言：绝不能把带 gui_ 的工具名当命令名发出去
      expect(cmds).not.toContain(tool);
    });
  }

  it("不存在的工具名应当抛错，而不是静默返回", async () => {
    await expect(dispatchTool("gui_note_does_not_exist", {})).rejects.toThrow();
  });
});
