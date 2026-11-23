import { describe, expect, it } from "vitest";
import { parseCrossSessionMessage } from "./CrossSessionMessage";

// 跨会话消息的识别规则。
//
// 后端广播的 `content` 和 transcript 里存的文本是同一个形状，所以实时渲染
// 与重载会话走同一套解析 —— 这组用例锁的就是"两条路径都能认出来"。
describe("parseCrossSessionMessage", () => {
  it("认出基本格式，取出发件人和正文", () => {
    const r = parseCrossSessionMessage(
      '<cross-session-message from="session-30704">\n收到，第二次链路测试通过\n</cross-session-message>',
    );
    expect(r).toEqual({ from: "session-30704", body: "收到，第二次链路测试通过" });
  });

  it("没有前后换行也能认（不同 entrypoint 生成的文本可能不带换行）", () => {
    const r = parseCrossSessionMessage(
      '<cross-session-message from="session-1">hi</cross-session-message>',
    );
    expect(r).toEqual({ from: "session-1", body: "hi" });
  });

  it("正文里的多行原样保留", () => {
    const r = parseCrossSessionMessage(
      '<cross-session-message from="session-1">\n第一行\n第二行\n</cross-session-message>',
    );
    expect(r?.body).toBe("第一行\n第二行");
  });

  it("正文里出现 XML 尖括号不会截断", () => {
    const r = parseCrossSessionMessage(
      '<cross-session-message from="session-1">\n看这个 <div> 标签\n</cross-session-message>',
    );
    expect(r?.body).toBe("看这个 <div> 标签");
  });

  it("普通用户消息返回 null（不能误判成来信）", () => {
    expect(parseCrossSessionMessage("帮我改一下这个函数")).toBeNull();
    expect(parseCrossSessionMessage("<system-reminder>hi</system-reminder>")).toBeNull();
    expect(parseCrossSessionMessage("")).toBeNull();
    expect(parseCrossSessionMessage(undefined)).toBeNull();
  });

  it("只有开标签没有闭合 → null（半截文本不该被当成完整来信）", () => {
    expect(
      parseCrossSessionMessage('<cross-session-message from="session-1">没写完'),
    ).toBeNull();
  });

  it("发件人缺失时返回空串而不是崩（from 是可选容错）", () => {
    const r = parseCrossSessionMessage(
      '<cross-session-message from="">\n匿名\n</cross-session-message>',
    );
    expect(r?.from).toBe("");
    expect(r?.body).toBe("匿名");
  });
});
