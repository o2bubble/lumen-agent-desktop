// ── 拖到窗口右边缘（root-edge）后目标列拿 0 尺寸 → 界面看不到落点 ──
//
// 2026-12-09 用户实测：把「消息」标签拖到右边界触发 edge hint 松手，Toast 提示
// 已移动，但界面上找不到它。
//
// 现场：root 的第三列（旧的右侧列）在早先的布局调整里被收成了 **0 宽**：
//   root [horizontal] sizes [25, 75, 0]
//     └─ 第三列 split [0,100] → [0,100] → [75,25] → chat-messages-group
// 边缘落点 = ensureGroupVisible("chat-messages-group") + addTab。
// 旧实现只 redistributeSizes 直接父级：组自己有 25% 了，但**根这一层的第三槽
// 仍是 0** → SplitView 按 size<=0 直接 display:none，整列看不见。
//
// 修法：ensurePositiveSizesAlongPath —— 沿组→根逐层把「本分支槽位为 0」的
// split 补正（从最大兄弟取 25，归一化回 100）。

import { describe, it, expect, beforeEach } from "vitest";
import {
  resetLayout, setTree, getTree, findGroup, findSplit,
  ensureGroupVisible, addTab, serializeLayout,
} from "./layoutStore";
import type { LayoutNode } from "../types/layout";

const tab = (panelId: string, id = `tab-${panelId}-e`) => ({ id, panelId, title: panelId });

/** 用户现场：第三列在 root 拿 0；目标组藏在三层 split 里且自身 hidden + 空。 */
const zeroWidthRightColumn = (): LayoutNode => ({
  type: "split", id: "root", direction: "horizontal", sizes: [25, 75, 0],
  children: [
    { type: "group", id: "sidebar-left", tabStyle: "activity", tabs: [tab("sessions", "s1")], activeTabId: "s1" },
    { type: "group", id: "center", tabs: [tab("notes", "c1")], activeTabId: "c1" },
    {
      type: "split", id: "col", direction: "vertical", sizes: [0, 100],
      children: [
        { type: "group", id: "junk-hidden", visibility: "hidden", tabs: [], activeTabId: null } as any,
        {
          type: "split", id: "mid", direction: "vertical", sizes: [0, 100],
          children: [
            { type: "group", id: "junk-hidden-2", visibility: "hidden", tabs: [], activeTabId: null } as any,
            {
              type: "split", id: "inner", direction: "vertical", sizes: [75, 25],
              children: [
                { type: "group", id: "junk-hidden-3", visibility: "hidden", tabs: [], activeTabId: null } as any,
                { type: "group", id: "chat-messages-group", tabStyle: "activity-right", visibility: "hidden", tabs: [], activeTabId: null } as any,
              ],
            },
          ],
        },
      ],
    },
  ],
});

const rootSizes = (): number[] => (getTree() as any).sizes;
const sizeOf = (splitId: string): number[] => (findSplit(getTree(), splitId) as any)?.sizes ?? [];

beforeEach(() => resetLayout());

describe("ensureGroupVisible：沿路径修尺寸（root-edge 落点看不见）", () => {
  it("第三列根槽位为 0 → 修成 >0，sizes 仍归一为 100", () => {
    setTree(zeroWidthRightColumn());
    ensureGroupVisible("chat-messages-group");

    expect(rootSizes()[2]).toBeGreaterThan(0);
    const sum = rootSizes().reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(100, 5);
    // 中间层本来是好的（0/100），不应被乱动
    expect(sizeOf("mid")[1]).toBeGreaterThan(0);
    expect(sizeOf("inner")[1]).toBeGreaterThan(0);
  });

  it("组自身槽位为 0 且父级正常（hideGroup 过）→ 补正", () => {
    setTree({
      type: "split", id: "root", direction: "horizontal", sizes: [50, 50],
      children: [
        { type: "group", id: "a", tabs: [tab("notes", "a1")], activeTabId: "a1" },
        {
          type: "split", id: "col", direction: "vertical", sizes: [100, 0],
          children: [
            { type: "group", id: "top", tabs: [tab("files", "t1")], activeTabId: "t1" },
            { type: "group", id: "chat-messages-group", visibility: "hidden", tabs: [], activeTabId: null } as any,
          ],
        },
      ],
    });
    ensureGroupVisible("chat-messages-group");
    const colSizes = sizeOf("col");
    expect(colSizes[1]).toBeGreaterThan(0);
    expect(colSizes[0] + colSizes[1]).toBeCloseTo(100, 5);
  });

  it("两个正常尺寸的兄弟都保持正数（不被过度挤压）", () => {
    setTree(zeroWidthRightColumn());
    ensureGroupVisible("chat-messages-group");
    const [a, b, c] = rootSizes();
    expect(a).toBeGreaterThan(0);
    expect(b).toBeGreaterThan(0);
    expect(c).toBeGreaterThan(0);
  });

  it("边缘落点全流程：ensureGroupVisible + addTab → 持久化有该 tab 且路径尺寸全正", () => {
    setTree(zeroWidthRightColumn());
    // 与 executeDrop 的 root-edge 分支同序
    ensureGroupVisible("chat-messages-group");
    addTab("chat-messages-group", tab("chat-messages", "moved-1"));

    const g = findGroup(getTree(), "chat-messages-group")!;
    expect(g.tabs.map((t) => t.id)).toContain("moved-1");
    expect(g.visibility ?? "expanded").toBe("expanded");

    // 序列化后同样保持（用户重启后还能看到）
    const saved: any = serializeLayout();
    const root = saved.tree;
    expect(root.sizes[2]).toBeGreaterThan(0);
  });
});
