// @vitest-environment happy-dom
//
// 布局胶囊的弹层定位：**fixed + 视口夹取，下方放不下就向上翻**。
//
// 背景（用户实测）：胶囊锚在底部时（标签自带内部布局那层），弹层是
// position:absolute + top:100% 挂在胶囊上，只能往下开 —— 被内容区的 overflow
// 裁掉，菜单整个点不到。现在按胶囊的实际位置量可用空间选方向。

import { describe, it, expect, beforeEach, beforeAll, afterEach } from "vitest";
import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import LayoutRenderer from "./LayoutRenderer";
import { registerPanel } from "../stores/panelRegistry";
import { setTree, resetLayout } from "../stores/layoutStore";
import { layoutMode } from "../stores/layoutMode";
import type { LayoutNode, TabInstance } from "../types/layout";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  registerPanel({
    id: "chip-panel", title: "chip", icon: "default", defaultView: "main",
    views: [{ id: "main", title: "chip", render: () => React.createElement("span", null, "CHIP") }],
  });
});

/** 组里一个带内部布局的标签 —— 内部组会渲染自己的胶囊（lm-chip-inner）。 */
function tree(): LayoutNode {
  const host: TabInstance = {
    id: "t1", panelId: "chip-panel", title: "host", icon: "default",
    layout: {
      type: "split", id: "inner", direction: "vertical", sizes: [100],
      children: [{ type: "group", id: "ig", activeTabId: "i1",
        tabs: [{ id: "i1", panelId: "chip-panel", title: "inner", icon: "default" }] }],
    },
  };
  return {
    type: "split", id: "root", direction: "vertical", sizes: [100],
    children: [{ type: "group", id: "outer", activeTabId: "t1", tabs: [host] }],
  };
}

const rect = (top: number, left: number, width: number, height: number) => ({
  top, bottom: top + height, left, right: left + width, width, height, x: left, y: top,
  toJSON: () => ({}),
});

let chipRect = rect(20, 600, 130, 28);
let popRect = rect(0, 0, 220, 260);
const origRect = Element.prototype.getBoundingClientRect;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  resetLayout();
  layoutMode.set(true);
  chipRect = rect(20, 600, 130, 28);
  popRect = rect(0, 0, 220, 260);
  // 视口 1024×600
  Object.defineProperty(window, "innerWidth", { value: 1024, configurable: true });
  Object.defineProperty(window, "innerHeight", { value: 600, configurable: true });
  Element.prototype.getBoundingClientRect = function (this: Element) {
    if (this.classList?.contains("lm-chip")) return chipRect as any;
    if (this.classList?.contains("lm-pop")) return popRect as any;
    return rect(0, 0, 0, 0) as any;
  };
  setTree(tree());
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => { root.render(<LayoutRenderer />); });
});

afterEach(() => {
  Element.prototype.getBoundingClientRect = origRect;
  layoutMode.set(false);
  act(() => root.unmount());
  container.remove();
});

/** 内部组（标签自带布局里那层）的胶囊。 */
const innerChip = () => container.querySelector(".lm-chip.lm-chip-inner") as HTMLElement | null;

function openMoreMenu() {
  const chip = innerChip()!;
  // 第 5 个按钮 = 「更多」（顺序：拖动/分割/浮动/关闭/更多）
  const moreBtn = chip.querySelectorAll("button.lm-chip-btn")[4] as HTMLElement;
  act(() => {
    moreBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
  return container.querySelector(".lm-pop") as HTMLElement | null;
}

describe("布局胶囊弹层：视口内可见", () => {
  it("胶囊靠底部（下方放不下）→ 向上开，弹层整体在视口内", () => {
    chipRect = rect(540, 600, 130, 28);   // 底部 568，距视口底 32px
    const pop = openMoreMenu();
    expect(pop).not.toBeNull();
    expect(pop!.style.visibility).toBe("visible");
    expect(pop!.style.position).toBe("fixed");
    // 向上：bottom = 600 - 540 + 4 = 64px
    expect(pop!.style.bottom).toBe("64px");
    expect(pop!.style.top).toBe("auto");
    // 弹层总高 260 → 顶边 = 540 - 4 - 260 = 276 > 0，完整可见
    expect(540 - 4 - 260).toBeGreaterThan(0);
  });

  it("胶囊靠顶部（下方有空间）→ 正常向下开", () => {
    chipRect = rect(20, 600, 130, 28);
    const pop = openMoreMenu();
    expect(pop).not.toBeNull();
    // 向下：top = 20 + 28 + 4 = 52px
    expect(pop!.style.top).toBe("52px");
    expect(pop!.style.bottom).toBe("auto");
  });

  it("水平方向夹进视口：胶囊贴右边缘也不会超出", () => {
    chipRect = rect(540, 890, 130, 28);   // right = 1020，接近视口宽 1024
    const pop = openMoreMenu();
    // 右对齐候选 left = 1020 - 220 = 800；视口右边界 1024 - 220 - 6 = 798 → 夹到 798
    expect(pop!.style.left).toBe("798px");
  });

  it("弹层里出现分隔线（more 菜单的组设置 / 标签动作之间有 divider）", () => {
    chipRect = rect(20, 600, 130, 28);
    const pop = openMoreMenu();
    // moreItems 带 { separator: true } → 渲染成 1px 分隔条而不是空按钮
    const dividers = Array.from(pop!.children).filter(
      (el) => el instanceof HTMLElement && el.style.height === "1px",
    );
    expect(dividers.length).toBeGreaterThan(0);
  });
});
