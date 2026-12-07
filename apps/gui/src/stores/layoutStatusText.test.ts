// ── 用户可见提示必须走 i18n ──
//
// 判据不是「代码里调了 t()」—— 那是实现细节。判据是：**换个语言，提示要跟着变**。
// 这条测试锁住「不能关闭内部布局最后一个标签」这条提示（历史上它被硬编码过中文，
// 英文用户看到的是中文）。

import { describe, it, expect, vi, beforeEach } from "vitest";

const messages: { text: string; level: string }[] = [];
vi.mock("./statusMsgStore", () => ({
  addStatusMessage: (text: string, level: string) => { messages.push({ text, level }); },
}));

import { resetLayout, setTree, removeTab, getTree, refreshAllTitles } from "./layoutStore";
import { setLanguage } from "../i18n";
import { registerPanel } from "./panelRegistry";
import en from "../i18n/en";
import zh from "../i18n/zh";

const mk = (id: string) => ({
  id, title: id, icon: "default" as const, defaultView: "main",
  views: [{ id: "main", title: id, render: () => null }],
});

/** 一棵「内部布局只有一个标签」的树：关掉它会清空内部布局。 */
function singleInnerTree(): any {
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "g1", activeTabId: "outer",
      tabs: [{
        id: "outer", panelId: "sk-outer", title: "outer",
        layout: { type: "group", id: "only-inner", activeTabId: "i1", tabs: [{ id: "i1", panelId: "solo", title: "solo" }] },
      }],
    }],
  };
}

beforeEach(() => {
  for (const p of ["sk-outer", "solo"]) registerPanel(mk(p));
  resetLayout();
  messages.length = 0;
});

describe("提示文案跟随语言", () => {
  it("中文环境 → 中文提示", () => {
    setLanguage("zh");
    setTree(singleInnerTree());
    removeTab("only-inner", "i1");
    expect(messages).toHaveLength(1);
    expect(messages[0].text).toBe(zh.layout.lastInnerTabBlocked);
    expect(messages[0].level).toBe("warn");
  });

  it("英文环境 → 英文提示（不是硬编码中文）", () => {
    setLanguage("en");
    setTree(singleInnerTree());
    removeTab("only-inner", "i1");
    expect(messages).toHaveLength(1);
    expect(messages[0].text).toBe(en.layout.lastInnerTabBlocked);
    // 反过来再确认一次：不是恰好与中文相同（防止 key 没生效却「碰巧通过」）
    expect(messages[0].text).not.toBe(zh.layout.lastInnerTabBlocked);
  });

  it("被拦截后内部布局真的没变（提示只是表象）", () => {
    setLanguage("en");
    setTree(singleInnerTree());
    const before = JSON.stringify(getTree());
    removeTab("only-inner", "i1");
    expect(JSON.stringify(getTree())).toBe(before);
  });
});
