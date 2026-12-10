// ── 收起/显示的空间只给**同方向相邻**的兄弟 ──
//
// 用户实测：展开/收缩一个组时，其他不相干的布局区域也会尺寸跳变。
// 根因是 redistribute 把收回的空间给「最大的兄弟」—— 大块面板（比如编辑器）
// 往往不是相邻的那个，空间就跨过中间区域飞过去了。
//
// 现在的规则：先看后一个（右/下），没有再看前一个（左/上），且尺寸 > 0。

import { describe, it, expect, beforeEach } from "vitest";
import {
  setTree, getTree, resetLayout, hideGroup, setGroupCollapsed, ensureGroupVisible,
} from "./layoutStore";
import type { LayoutNode } from "../types/layout";

const tab = (panelId: string, id = `tab-${panelId}`) => ({ id, panelId, title: panelId });

const threeCol = (): LayoutNode => ({
  type: "split", id: "root", direction: "horizontal", sizes: [50, 20, 30],
  children: [
    { type: "group", id: "a", tabs: [tab("notes", "ta")], activeTabId: "ta" },
    { type: "group", id: "b", tabs: [tab("files", "tb")], activeTabId: "tb" },
    { type: "group", id: "c", tabs: [tab("skills", "tc")], activeTabId: "tc" },
  ],
});

const sizes = () => ((getTree() as any).sizes as number[]).map((v) => Math.round(v * 10) / 10);

beforeEach(() => resetLayout());

describe("hideGroup：收回的空间给相邻兄弟（不是最大的）", () => {
  it("收起最后一个（c 30）→ 前一个 b 接空间；最大的 a 不动", () => {
    act_set(threeCol());
    hideGroup("c");
    // a 保持 50；b = 20+30 = 50；c = 0
    expect(sizes()).toEqual([50, 50, 0]);
  });

  it("收起第一个（a 50）→ 后一个 b 接空间；c 不动", () => {
    act_set(threeCol());
    hideGroup("a");
    // b = 20+50 = 70；c 保持 30
    expect(sizes()).toEqual([0, 70, 30]);
  });

  it("收起中间（b 20）→ 后一个 c 优先接空间；a 不动", () => {
    act_set(threeCol());
    hideGroup("b");
    // c = 30+20 = 50；a 保持 50
    expect(sizes()).toEqual([50, 0, 50]);
  });
});

describe("恢复显示：从相邻兄弟取回", () => {
  it("显示 c → 从相邻的 b 取（不是从最大的 a）", () => {
    act_set(threeCol());
    hideGroup("c");           // [50,0,50]
    ensureGroupVisible("c");  // 从 b 取 25：b=25, c=25 → 归一 [50,25,25]
    expect(sizes()).toEqual([50, 25, 25]);
  });
});

describe("setGroupCollapsed 只动自身可见性（尺寸由渲染层吸收）", () => {
  it("折叠不重排 sizes（相邻吸收发生在 SplitView）", () => {
    act_set(threeCol());
    setGroupCollapsed("c");
    // 树里的 sizes 保持原样 —— 视觉上的吸收由渲染层按 absorb 计算
    expect(sizes()).toEqual([50, 20, 30]);
    expect((getTree() as any).children[2].visibility).toBe("collapsed");
  });
});

// setTree 包一层，免得每处都写 act（这里没有 React）
function act_set(tree: LayoutNode) { setTree(tree); }
