// @vitest-environment happy-dom
//
// 最小化的标签内部浮窗：还原入口（票 07 / 2026-12-18）。
//
// 最小化 = 只藏不卸（浮窗仍在 DOM，`display:none`）。没有还原入口，
// 点最小化后浮窗就永远找不回来（用户实测）。
// 这里用真 DOM 挂载 LayoutRenderer：出现 `[data-tab-float-minimized]` 入口，
// 点击后 store 里该浮窗 `minimized` 被删除、zIndex 升高。

import { describe, it, expect, beforeEach, beforeAll, afterEach } from "vitest";
import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import LayoutRenderer from "./LayoutRenderer";
import { registerPanel } from "../stores/panelRegistry";
import { resetLayout, setTree, findGroup, getTree } from "../stores/layoutStore";
import type { LayoutNode, TabGroup, TabInstance, TabFloatingWindow } from "../types/layout";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  for (const id of ["mfs-a", "mfs-host"]) {
    registerPanel({
      id, title: id, icon: "default", defaultView: "main",
      views: [{ id: "main", title: id, render: () => React.createElement("span", null, id) }],
    });
  }
});

const tab = (panelId: string, id: string): TabInstance => ({ id, panelId, title: id, icon: "default" });

const floatGroup = (): TabGroup => ({
  type: "group", id: "fg", tabs: [tab("mfs-a", "ft")], activeTabId: "ft",
});

const makeFloat = (id: string, zIndex: number, minimized: boolean): TabFloatingWindow => ({
  type: "floating", id, x: 10, y: 10, width: 240, height: 180, zIndex,
  group: floatGroup(),
  ...(minimized ? { minimized: true } : {}),
});

function hostTree(floats: TabFloatingWindow[]): LayoutNode {
  const host: TabInstance = {
    id: "host-tab", panelId: "mfs-host", title: "host",
    layout: { type: "group", id: "inner-g", tabs: [tab("mfs-a", "ia")], activeTabId: "ia" },
    floats,
  };
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{ type: "group", id: "outer-g", tabs: [host], activeTabId: "host-tab" }],
  };
}

const floatsOf = () => findGroup(getTree(), "outer-g")!.tabs[0].floats ?? [];

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  resetLayout();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("最小化的标签内部浮窗还原入口", () => {
  it("渲染 data-tab-float-minimized 入口；点击后 minimized 清除且 zIndex 升高", () => {
    // 两个浮窗：fp-min 最小化（zIndex 11），fp-front 在前面（zIndex 20）
    act(() => setTree(hostTree([makeFloat("fp-min", 11, true), makeFloat("fp-front", 20, false)])));
    act(() => { root.render(<LayoutRenderer />); });

    const entry = container.querySelector('[data-tab-float-minimized="fp-min"]') as HTMLElement | null;
    expect(entry).not.toBeNull();
    // 还原入口带图标 + 标题 + 「还原」文案
    expect(entry!.textContent).toContain("ft");
    expect(entry!.textContent).toContain("还原");

    const before = floatsOf().find((f) => f.id === "fp-min")!;
    expect(before.minimized).toBe(true);
    const zBefore = before.zIndex;

    act(() => { entry!.click(); });

    const after = floatsOf().find((f) => f.id === "fp-min")!;
    expect(after.minimized).toBeUndefined();
    expect(after.zIndex).toBeGreaterThan(zBefore);
    expect(after.zIndex).toBeGreaterThan(floatsOf().find((f) => f.id === "fp-front")!.zIndex);
    // 还原入口消失
    expect(container.querySelector('[data-tab-float-minimized="fp-min"]')).toBeNull();
  });

  it("最小化态浮窗仍保持挂载（display:none，只藏不卸）", () => {
    act(() => setTree(hostTree([makeFloat("fp-min", 11, true)])));
    act(() => { root.render(<LayoutRenderer />); });

    const panelEl = container.querySelector('[data-floating-id="fp-min"]') as HTMLElement | null;
    expect(panelEl).not.toBeNull();
    expect(panelEl!.style.display).toBe("none");
  });
});