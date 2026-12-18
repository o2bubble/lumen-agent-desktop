// @vitest-environment happy-dom
//
// 浮窗右键的优先级：**面板自己的上下文菜单优先**，没命中才轮到浮窗管理菜单。
//
// 背景（用户实测）：快捷消息项有它自己的右键菜单（发送/插入/编辑…），但在子布局
// 里的浮动标签中右键，弹出来的是浮窗管理菜单（固定/最小化/关闭组），面板菜单被
// 顶掉。浮窗根节点原本对所有右键兜底开管理菜单，且面板处理器不一定
// stopPropagation —— 必须显式让位。

import { describe, it, expect, beforeEach, beforeAll, afterEach, vi } from "vitest";
import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { FloatingPanelView, clampContainerResize } from "./FloatingRenderer";
import { registerPanel } from "../stores/panelRegistry";
import { showCtxMenu, hideCtxMenu, peekCtxMenu } from "./ContextMenu";
import type { TabFloatingWindow } from "../types/layout";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

/** 面板内容：一个「有自己右键菜单」的条目 + 一块空白区域。 */
function MenuPanel() {
  return (
    <div>
      <div
        data-test-item=""
        onContextMenu={(e) => {
          // 故意**不** stopPropagation —— 与 QuickPromptPanel 现有写法一致。
          // 浮窗必须靠「不能让」而不是「不冒泡」来判断是否让位。
          e.preventDefault();
          showCtxMenu(e.clientX, e.clientY, [{ label: "PANEL_ITEM" }]);
        }}
      >
        item
      </div>
      {/* 更脆的形态：开了菜单却没 preventDefault（靠版本号检测） */}
      <div
        data-test-item-noprevent=""
        onContextMenu={(e) => {
          showCtxMenu(e.clientX, e.clientY, [{ label: "PANEL_ITEM_NP" }]);
        }}
      >
        item-noprevent
      </div>
      <div data-test-empty="" style={{ height: 40 }}>blank</div>
    </div>
  );
}

beforeAll(() => {
  registerPanel({
    id: "menu-panel", title: "menu", icon: "default", defaultView: "main",
    views: [{ id: "main", title: "menu", render: () => <MenuPanel /> }],
  });
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  hideCtxMenu();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  hideCtxMenu();
});

function floatPanel(): TabFloatingWindow {
  return {
    type: "floating", id: "f1", x: 20, y: 20, width: 320, height: 240, zIndex: 10,
    // titleBar: false —— 没有标题栏时根节点的右键兜底才会生效（用户遇到的正是这种）
    chrome: { titleBar: false },
    group: {
      type: "group", id: "g1", activeTabId: "t1",
      tabs: [{ id: "t1", panelId: "menu-panel", title: "menu", icon: "default" }],
    },
  };
}

function renderFloat() {
  act(() => {
    root.render(
      <FloatingPanelView panel={floatPanel()} anchor="container"
        onUpdate={() => {}} onClose={() => {}} onMinimize={() => {}} />,
    );
  });
}

function fireContextMenu(el: Element) {
  act(() => {
    el.dispatchEvent(new MouseEvent("contextmenu", {
      bubbles: true, cancelable: true, clientX: 60, clientY: 60,
    }));
  });
}

const isFloatingMenu = (items: { label?: string }[]) =>
  items.length >= 2 && !items.some((i) => (i.label ?? "").startsWith("PANEL_ITEM"));

describe("浮窗右键：面板自己的菜单优先", () => {
  it("命中面板条目（preventDefault）→ 显示面板菜单，浮窗管理菜单不覆盖", () => {
    renderFloat();
    fireContextMenu(container.querySelector("[data-test-item]")!);
    const ctx = peekCtxMenu();
    expect(ctx).not.toBeNull();
    expect(ctx!.items.map((i) => i.label)).toEqual(["PANEL_ITEM"]);
  });

  it("命中面板条目但**没有** preventDefault → 依旧显示面板菜单（靠菜单版本号让位）", () => {
    renderFloat();
    fireContextMenu(container.querySelector("[data-test-item-noprevent]")!);
    const ctx = peekCtxMenu();
    expect(ctx!.items.map((i) => i.label)).toEqual(["PANEL_ITEM_NP"]);
  });

  it("点在空白处（面板没接管）→ 显示浮窗管理菜单", () => {
    renderFloat();
    fireContextMenu(container.querySelector("[data-test-empty]")!);
    const ctx = peekCtxMenu();
    expect(ctx).not.toBeNull();
    expect(isFloatingMenu(ctx!.items)).toBe(true);
  });

  it("同一会话里先开面板菜单、再点空白：管理菜单正常出现（版本号不会误伤）", () => {
    renderFloat();
    fireContextMenu(container.querySelector("[data-test-item]")!);
    fireContextMenu(container.querySelector("[data-test-empty]")!);
    expect(isFloatingMenu(peekCtxMenu()!.items)).toBe(true);
  });
});

// ── 票 07：容器浮窗的置顶 + 缩放夹取（2026-12-18）──

describe("FloatingPanelView（anchor=container）— onBringToFront", () => {
  it("根节点 mousedown → 调 onBringToFront（容器浮窗由所属标签的 store 置顶）", () => {
    const onBringToFront = vi.fn();
    act(() => {
      root.render(
        <FloatingPanelView panel={floatPanel()} anchor="container"
          onUpdate={() => {}} onClose={() => {}} onMinimize={() => {}}
          onBringToFront={onBringToFront} />,
      );
    });
    const rootEl = container.querySelector('[data-floating-id="f1"]')!;
    act(() => { rootEl.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true })); });
    expect(onBringToFront).toHaveBeenCalledTimes(1);

    // 缩放手柄的 mousedown 也要置顶（拖动/缩放开始路径）
    onBringToFront.mockClear();
    const handle = container.querySelector('[data-float-resize="se"]')!;
    act(() => { handle.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true })); });
    expect(onBringToFront).toHaveBeenCalledTimes(1);
  });
});

describe("clampContainerResize — 纯函数", () => {
  const area = { width: 1000, height: 800 };

  it("向右/右下拉出边界 → 尺寸夹回容器（右/下边不越界）", () => {
    // 从 (100,100) 宽 900 高 700 再拉大 → 不能超过容器
    const r = clampContainerResize({ x: 100, y: 100, width: 1200, height: 900 }, area);
    expect(r.width).toBeLessThanOrEqual(area.width);
    expect(r.height).toBeLessThanOrEqual(area.height);
    expect(r.x + r.width).toBeLessThanOrEqual(area.width);
    expect(r.y + r.height).toBeLessThanOrEqual(area.height);
  });

  it("向左/上拉出边界 → x/y 不小于 0（左/上边不越界）", () => {
    const r = clampContainerResize({ x: -40, y: -30, width: 300, height: 200 }, area);
    expect(r.x).toBe(0);
    expect(r.y).toBe(0);
    expect(r.width).toBe(300);
    expect(r.height).toBe(200);
  });

  it("浮窗比容器大 → 尺寸夹到容器尺寸，位置贴左上", () => {
    const small = { width: 150, height: 100 };
    const r = clampContainerResize({ x: 10, y: 10, width: 400, height: 300 }, small);
    expect(r.width).toBe(150);
    expect(r.height).toBe(100);
    expect(r.x).toBe(0);
    expect(r.y).toBe(0);
  });

  it("最小尺寸 200×150 与容器取小者（容器比最小尺寸小时不苛求 200×150）", () => {
    const tiny = { width: 120, height: 90 };
    const r = clampContainerResize({ x: 0, y: 0, width: 50, height: 40 }, tiny);
    expect(r.width).toBe(120);
    expect(r.height).toBe(90);
  });

  it("完全在容器内的合法矩形原样保留", () => {
    const r = clampContainerResize({ x: 50, y: 60, width: 300, height: 200 }, area);
    expect(r).toEqual({ x: 50, y: 60, width: 300, height: 200 });
  });
});
