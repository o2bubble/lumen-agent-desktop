// @vitest-environment happy-dom
//
// 交付卡片：每个子项都有「打开所在文件夹」按钮（2026-12-10 用户要求）。
//
// 背景：交付里常是「同目录下多个文件」，头部按钮只打开第一个 —— 想知道
// 第二个文件在哪，只能先点开它（如果可预览）再从编辑器定位。每个子项右侧
// 补一个资源管理器按钮，且**不能**顺带触发整行点击（打开文件）。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";

const openReference = vi.fn();
const invoke = vi.fn();

vi.mock("../../services/referenceActions", () => ({
  openReference: (...a: unknown[]) => openReference(...a),
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...a: unknown[]) => invoke(...a),
}));
vi.mock("../../stores/statusMsgStore", () => ({
  addStatusMessage: vi.fn(),
}));

import { DeliverCard } from "./DeliverCard";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  openReference.mockReset();
  openReference.mockResolvedValue(true);
  invoke.mockReset();
  invoke.mockResolvedValue(undefined);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const INPUT = {
  summary: "交付了两个文件",
  items: [
    { path: "C:/w/示例文档.docx", action: "created", note: "Word" },
    { path: "C:/w/示例表格.xlsx", action: "created", note: "Excel" },
  ],
};

function render() {
  act(() => { root.render(<DeliverCard input={INPUT} />); });
}

/** 子项行：以路径出现在 title 里识别 */
function rowOf(path: string): HTMLElement {
  const rows = [...container.querySelectorAll<HTMLElement>("div[title]")]
    .filter((el) => el.getAttribute("title")?.startsWith(path));
  expect(rows.length).toBe(1);
  return rows[0];
}

function explorerBtnIn(row: HTMLElement): HTMLButtonElement {
  const btn = [...row.querySelectorAll("button")]
    .find((b) => (b.getAttribute("title") ?? "").includes("文件夹") || (b.getAttribute("title") ?? "").includes("folder"));
  expect(btn).toBeTruthy();
  return btn as HTMLButtonElement;
}

describe("DeliverCard — 子项资源管理器按钮", () => {
  it("两个子项各自有资源管理器按钮；点哪个打开哪个路径", async () => {
    render();
    const row2 = rowOf("C:/w/示例表格.xlsx");
    // openInExplorer 内部是动态 import + await —— 等微任务把 invoke 派发出去
    await act(async () => { explorerBtnIn(row2).click(); await Promise.resolve(); });
    // 打开的是**第二个**条目自己的路径
    expect(invoke).toHaveBeenCalledWith("open_in_explorer", { path: "C:/w/示例表格.xlsx" });
  });

  it("点资源管理器按钮不会顺带打开文件（stopPropagation）", async () => {
    render();
    const row1 = rowOf("C:/w/示例文档.docx");
    await act(async () => { explorerBtnIn(row1).click(); await Promise.resolve(); });
    expect(openReference).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledWith("open_in_explorer", { path: "C:/w/示例文档.docx" });
  });

  it("整行点击仍是「打开」——走 openReference", () => {
    render();
    const row1 = rowOf("C:/w/示例文档.docx");
    act(() => { row1.click(); });
    expect(openReference).toHaveBeenCalledWith(expect.objectContaining({ type: "file", path: "C:/w/示例文档.docx" }));
    expect(invoke).not.toHaveBeenCalledWith("open_in_explorer", expect.anything());
  });
});
