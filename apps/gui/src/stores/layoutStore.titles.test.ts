// ── layoutStore — 布局恢复时的标题刷新 ──
// 旧版本(i18n 全量覆盖 7c567b0 之前)把面板标题硬编码英文存进 layoutTree。
// restoreLayout 通过 refreshTitles 从 panel registry 覆盖单 tab 标题,但复合 tab
// 的 children 曾被遗漏 → 客户合并面板组的 bar 上一直显示英文。回归测试锁定两者。

import { beforeEach, describe, it, expect } from "vitest";
import { resetLayout, restoreLayout, getTree, refreshAllTitles, setTree } from "./layoutStore";
import { registerPanel, getPanel } from "./panelRegistry";

beforeEach(() => {
  resetLayout();
  // 模拟真实 registry：i18n 化后的中文标题
  if (!getPanel("sessions")) registerPanel({ id: "sessions", title: "会话", icon: "sessions", defaultView: "list", views: [{ id: "list", title: "会话", render: () => null }] });
  if (!getPanel("files")) registerPanel({ id: "files", title: "文件", icon: "files", defaultView: "browse", views: [{ id: "browse", title: "文件", render: () => null }] });
});

describe("refreshTitles — 客户旧英文标题布局", () => {
  it("普通 tab：英文持久化标题在 restore 后被 registry 中文覆盖", () => {
    const legacy = {
      tree: {
        type: "group", id: "g",
        tabs: [
          { id: "t-sessions", panelId: "sessions", title: "Sessions" },
          { id: "t-files", panelId: "files", title: "Files" },
        ],
        activeTabId: "t-sessions",
      },
      floatingPanels: [], tauriWindows: [],
    };
    restoreLayout(legacy);
    const tabs = (getTree() as any).tabs;
    expect(tabs.find((t: any) => t.panelId === "sessions").title).toBe("会话");
    expect(tabs.find((t: any) => t.panelId === "files").title).toBe("文件");
  });

  it("复合 tab：children 的英文标题在 restore 后也被 registry 中文覆盖", () => {
    const legacy = {
      tree: {
        type: "group", id: "g",
        tabs: [{
          id: "cmp", panelId: "", title: "Sessions",
          children: [
            { id: "c1", panelId: "sessions", title: "Sessions" },
            { id: "c2", panelId: "files", title: "Files" },
          ],
          activeChildId: "c2",
        }],
        activeTabId: "cmp",
      },
      floatingPanels: [], tauriWindows: [],
    };
    restoreLayout(legacy);
    const cmp = (getTree() as any).tabs[0];
    expect(cmp.title).toBe("文件"); // 顶层标题跟随活跃子面板(activeChildId=c2 → Files)
    expect(cmp.children.find((c: any) => c.panelId === "sessions").title).toBe("会话");
    expect(cmp.children.find((c: any) => c.panelId === "files").title).toBe("文件");
  });
});

// ── 票 17：refreshTitles 对复合子标签也刷新 icon（registry 优先）──
describe("refreshTitles — 复合子标签 icon 刷新（票 17）", () => {
  it("子标签 icon 是旧值/未知键、registry 有图标 → refreshAllTitles 后 icon 等于 registry 图标，title 同步刷新", () => {
    const legacy = {
      tree: {
        type: "group", id: "g",
        tabs: [{
          id: "cmp", panelId: "", title: "OldName",
          children: [
            // 旧版持久化：旧图键 + 硬编码英文标题
            { id: "c1", panelId: "sessions", title: "Sessions", icon: "deprecated-old-key" },
            { id: "c2", panelId: "files", title: "Files" }, // 缺 icon
          ],
          activeChildId: "c1",
        }],
        activeTabId: "cmp",
      },
      floatingPanels: [], tauriWindows: [],
    };
    restoreLayout(legacy);
    const before = (getTree() as any).tabs[0].children;
    const after = (getTree() as any).tabs[0].children;
    // restore 阶段 refreshTitles 已刷新过一次
    expect(after.find((c: any) => c.panelId === "sessions").icon).toBe(getPanel("sessions")!.icon);
    expect(after.find((c: any) => c.panelId === "files").icon).toBe(getPanel("files")!.icon);
    expect(after.find((c: any) => c.panelId === "sessions").title).toBe("会话");

    // 再调一次 refreshAllTitles：值已一致 → children item 引用不变（幂等）
    refreshAllTitles();
    const after2 = (getTree() as any).tabs[0].children;
    expect(after2[0]).toBe(after[0]);
    expect(after2[1]).toBe(after[1]);
    expect(before.length).toBe(2);
  });

  it("直接改树成旧 icon 后 refreshAllTitles → icon 更新并保持幂等", () => {
    setTree({
      type: "group", id: "g",
      tabs: [{
        id: "cmp", panelId: "", title: "组",
        children: [
          { id: "c1", panelId: "sessions", title: "会话", icon: "stale-icon" as any },
        ],
        activeChildId: "c1",
      }],
      activeTabId: "cmp",
    } as any);
    const stale = (getTree() as any).tabs[0].children[0];
    expect(stale.icon).toBe("stale-icon");

    refreshAllTitles();
    const first = (getTree() as any).tabs[0].children[0];
    expect(first.icon).toBe(getPanel("sessions")!.icon);
    expect(first.title).toBe("会话");

    refreshAllTitles();
    const second = (getTree() as any).tabs[0].children[0];
    expect(second).toBe(first);
  });

  it("幂等：值一致时顶层标签（复合 tab）也返回原对象", () => {
    const legacy = {
      tree: {
        type: "group", id: "g",
        tabs: [{
          id: "cmp", panelId: "", title: "OldName",
          children: [
            { id: "c1", panelId: "sessions", title: "Sessions", icon: "deprecated-old-key" },
          ],
          activeChildId: "c1",
        }],
        activeTabId: "cmp",
      },
      floatingPanels: [], tauriWindows: [],
    };
    restoreLayout(legacy);
    // restore 时 refreshTitles 已把 title/icon/children 刷新到位（值已一致）
    const tabBefore = (getTree() as any).tabs[0];
    refreshAllTitles();
    const tabAfter = (getTree() as any).tabs[0];
    expect(tabAfter).toBe(tabBefore);
    expect(tabAfter.children[0].icon).toBe(getPanel("sessions")!.icon);
  });
});
