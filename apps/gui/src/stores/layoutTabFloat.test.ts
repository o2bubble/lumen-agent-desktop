// ── 标签内部浮窗（Tab-scoped floats）──
//
// 与全局浮窗的关键差别只有三条，全部锁在这里：
//   1. 坐标相对**标签内容区**（不是视口）
//   2. 位置被夹在内容区内（用户要求：裁切不能超过标签显示范围）
//   3. 生命周期跟随标签 —— 切走随挂载层隐藏、标签没了它也没了

import { describe, it, expect, beforeEach } from "vitest";
import {
  resetLayout, getTree, setTree, findGroup,
  addTabFloat, updateTabFloat, removeTabFloat, bringTabFloatToFront,
  createTabFloatFromTab, floatTabInsideHost, clampTabFloatToArea, findOuterGroupOfTabId,
  serializeLayout, deserializeLayout, refreshAllTitles,
} from "./layoutStore";
import { registerPanel } from "./panelRegistry";
import type { LayoutNode } from "../types/layout";

const mk = (id: string) => ({
  id, title: id, icon: "default" as const, defaultView: "main",
  views: [{ id: "main", title: id, render: () => null }],
});

/** 外层一个组，组里一个带内部布局的标签（内部布局 root-h 左 | 右）。 */
function hostTree(): LayoutNode {
  return {
    type: "split", id: "root", direction: "horizontal", sizes: [100],
    children: [{
      type: "group", id: "outer-g", activeTabId: "host-tab",
      tabs: [{
        id: "host-tab", panelId: "sk-host", title: "host",
        layout: {
          type: "split", id: "inner-split", direction: "horizontal", sizes: [50, 50],
          children: [
            { type: "group", id: "inner-a", activeTabId: "ia", tabs: [{ id: "ia", panelId: "sk-a", title: "a" }] },
            { type: "group", id: "inner-b", activeTabId: "ib", tabs: [{ id: "ib", panelId: "sk-b", title: "b" }] },
          ],
        },
      }],
    }],
  };
}

const floatGroup = () => ({
  type: "group" as const, id: "fg", tabs: [{ id: "ft", panelId: "sk-a", title: "a" }], activeTabId: "ft",
});

const floatsOf = (tabId = "host-tab") =>
  findGroup(getTree(), "outer-g")!.tabs.find((t) => t.id === tabId)?.floats ?? [];

beforeEach(() => {
  for (const p of ["sk-host", "sk-a", "sk-b"]) registerPanel(mk(p));
  resetLayout();
});

describe("新增 / 修改 / 删除", () => {
  it("在标签内容区里建浮窗，坐标原样保存（相对内容区，不是视口）", () => {
    setTree(hostTree());
    const id = addTabFloat("outer-g", "host-tab", floatGroup(), 30, 40, 300, 200);
    expect(id).toBeTruthy();
    const fp = floatsOf()[0];
    expect(fp.x).toBe(30);
    expect(fp.y).toBe(40);
    expect(fp.width).toBe(300);
    expect(fp.group.tabs[0].panelId).toBe("sk-a");
  });

  it("多个浮窗的 zIndex 递增（后建的在前）", () => {
    setTree(hostTree());
    addTabFloat("outer-g", "host-tab", floatGroup(), 0, 0, 100, 100);
    addTabFloat("outer-g", "host-tab", floatGroup(), 10, 10, 100, 100);
    const [a, b] = floatsOf();
    expect(b.zIndex).toBeGreaterThan(a.zIndex);
  });

  it("置顶把 zIndex 抬到最高", () => {
    setTree(hostTree());
    const a = addTabFloat("outer-g", "host-tab", floatGroup(), 0, 0, 100, 100)!;
    addTabFloat("outer-g", "host-tab", floatGroup(), 10, 10, 100, 100);
    bringTabFloatToFront("outer-g", "host-tab", a);
    const list = floatsOf();
    expect(list.find((f) => f.id === a)!.zIndex).toBeGreaterThan(Math.min(...list.map((f) => f.zIndex)));
  });

  it("改坐标 / 尺寸 / 标题栏 / 最小化", () => {
    setTree(hostTree());
    const id = addTabFloat("outer-g", "host-tab", floatGroup(), 0, 0, 100, 100)!;
    updateTabFloat("outer-g", "host-tab", id, { x: 12, y: 34 });
    expect(floatsOf()[0]).toMatchObject({ x: 12, y: 34 });
    updateTabFloat("outer-g", "host-tab", id, { chrome: { titleBar: false } });
    expect(floatsOf()[0].chrome).toEqual({ titleBar: false });
    updateTabFloat("outer-g", "host-tab", id, { minimized: true });
    expect(floatsOf()[0].minimized).toBe(true);
    // 取消最小化要真的**删掉**字段（不是留 undefined 键）
    updateTabFloat("outer-g", "host-tab", id, { minimized: false });
    expect("minimized" in floatsOf()[0]).toBe(false);
  });

  it("删除浮窗；删最后一个时 floats 字段整个清掉", () => {
    setTree(hostTree());
    const id = addTabFloat("outer-g", "host-tab", floatGroup(), 0, 0, 100, 100)!;
    expect(removeTabFloat("outer-g", "host-tab", id)).toBe(true);
    expect(floatsOf()).toHaveLength(0);
    expect("floats" in findGroup(getTree(), "outer-g")!.tabs[0]).toBe(false);
  });

  it("标签不存在 → 不创建（返回 null）", () => {
    setTree(hostTree());
    expect(addTabFloat("outer-g", "no-such-tab", floatGroup(), 0, 0, 10, 10)).toBeNull();
  });

  it("内部布局里的组不能当宿主（addTabFloat 必须拒绝）", () => {
    setTree(hostTree());
    // inner-a 是内部组：findOuterTabRef 对它返回 null，任何浮窗都不该被创建
    expect(addTabFloat("inner-a", "ia", floatGroup(), 0, 0, 100, 100)).toBeNull();
    expect(floatsOf()).toHaveLength(0);
  });

  it("不会误加到内部布局里的同名标签上（只认外层那一份）", () => {
    setTree(hostTree());
    addTabFloat("outer-g", "host-tab", floatGroup(), 0, 0, 100, 100);
    const inner = findGroup(getTree(), "inner-a")!;
    expect("floats" in inner.tabs[0]).toBe(false);
  });
});

describe("clampTabFloatToArea — 严格夹在标签显示范围内", () => {
  const area = { width: 800, height: 600 };

  it("正常位置原样返回", () => {
    expect(clampTabFloatToArea({ x: 100, y: 50, width: 300, height: 200 }, area)).toEqual({ x: 100, y: 50 });
  });

  it("拖出右边 → 右沿贴齐容器（不是留一小截在外面）", () => {
    const { x } = clampTabFloatToArea({ x: 2000, y: 0, width: 300, height: 200 }, area);
    expect(x).toBe(area.width - 300);
    expect(x + 300).toBe(area.width);
  });

  it("拖出左边 → 左沿贴齐零", () => {
    expect(clampTabFloatToArea({ x: -5000, y: 0, width: 300, height: 200 }, area).x).toBe(0);
  });

  it("拖出下方 → 下沿贴齐容器", () => {
    const { y } = clampTabFloatToArea({ x: 0, y: 5000, width: 300, height: 200 }, area);
    expect(y).toBe(area.height - 200);
    expect(y + 200).toBe(area.height);
  });

  it("拖出上方 → 顶边贴齐零", () => {
    expect(clampTabFloatToArea({ x: 0, y: -999, width: 300, height: 200 }, area).y).toBe(0);
  });

  it("浮窗比容器还大 → 贴左上（其余部分由内容区裁掉）", () => {
    expect(clampTabFloatToArea({ x: 100, y: 100, width: 2000, height: 1500 }, area)).toEqual({ x: 0, y: 0 });
  });
});

describe("createTabFloatFromTab — 视口鼠标点换算成内容区坐标", () => {
  it("鼠标落在容器中心 → 浮窗以鼠标为中心", () => {
    setTree(hostTree());
    const rect = { left: 400, top: 100, width: 800, height: 600 };
    createTabFloatFromTab("outer-g", "host-tab", { id: "x", panelId: "sk-a", title: "a" }, rect, 800, 400);
    const fp = floatsOf()[0];
    expect(fp.x).toBe(400 - 420 / 2);   // 鼠标 x=800 → 相对 400 → 再减半个宽度
    expect(fp.y).toBe(300 - 320 / 2);
  });

  it("鼠标在容器右下角 → 浮窗被夹在容器内（不越界）", () => {
    setTree(hostTree());
    const rect = { left: 0, top: 0, width: 500, height: 400 };
    createTabFloatFromTab("outer-g", "host-tab", { id: "x", panelId: "sk-a", title: "a" }, rect, 500, 400);
    const fp = floatsOf()[0];
    expect(fp.x).toBeGreaterThanOrEqual(0);
    expect(fp.x).toBeLessThanOrEqual(500 - 420);
    expect(fp.y).toBeGreaterThanOrEqual(0);
    expect(fp.y).toBeLessThanOrEqual(400 - 320);
  });
});

describe("持久化", () => {
  it("浮窗随标签序列化 → 反序列化后原样恢复（含坐标与外壳）", () => {
    setTree(hostTree());
    const id = addTabFloat("outer-g", "host-tab", floatGroup(), 33, 44, 320, 240, { titleBar: false })!;
    updateTabFloat("outer-g", "host-tab", id, { minimized: true });

    const saved: any = serializeLayout();
    const tab = saved.tree.children[0].tabs[0];
    expect(tab.floats).toHaveLength(1);
    expect(tab.floats[0]).toMatchObject({ x: 33, y: 44, width: 320, height: 240, minimized: true });
    expect(tab.floats[0].chrome).toEqual({ titleBar: false });

    const back = deserializeLayout(JSON.parse(JSON.stringify(saved)));
    const backTab = (back.tree as any).children[0].tabs[0];
    expect(backTab.floats[0]).toMatchObject({ x: 33, y: 44, width: 320, height: 240, minimized: true });
  });

  it("损坏的浮窗条目被丢弃，其余保留（不影响标签本身）", () => {
    const bad = {
      version: 2,
      tree: {
        type: "group", id: "g", activeTabId: "t",
        tabs: [{
          id: "t", panelId: "sk-host", title: "h",
          floats: [
            { id: "ok", x: 1, y: 2, width: 100, height: 80, zIndex: 5, group: { type: "group", id: "fg2", tabs: [{ id: "x", panelId: "sk-a", title: "a" }], activeTabId: "x" } },
            { id: "no-group" },
            null,
          ],
        }],
      },
      floatingPanels: [], tauriWindows: [],
    };
    const back = deserializeLayout(bad);
    const tab = (back.tree as any).tabs[0];
    expect(tab.panelId).toBe("sk-host");
    expect(tab.floats).toHaveLength(1);
    expect(tab.floats[0].id).toBe("ok");
  });

  it("吸附边随标签浮窗一起持久化；取消吸附后不再写出", () => {
    setTree(hostTree());
    const id = addTabFloat("outer-g", "host-tab", floatGroup(), 0, 0, 100, 100)!;
    updateTabFloat("outer-g", "host-tab", id, { edge: "right" });

    const saved: any = serializeLayout();
    expect(saved.tree.children[0].tabs[0].floats[0].edge).toBe("right");
    const back = deserializeLayout(JSON.parse(JSON.stringify(saved)));
    expect((back.tree as any).children[0].tabs[0].floats[0].edge).toBe("right");

    updateTabFloat("outer-g", "host-tab", id, { edge: undefined });
    expect("edge" in floatsOf()[0]).toBe(false);
    expect("edge" in (serializeLayout() as any).tree.children[0].tabs[0].floats[0]).toBe(false);
  });

  it("非法的 edge 值被丢弃（不会带进渲染）", () => {
    const bad = {
      version: 2,
      tree: { type: "group", id: "g", activeTabId: "t", tabs: [{
        id: "t", panelId: "sk-host", title: "h",
        floats: [{ id: "f", x: 0, y: 0, width: 100, height: 100, zIndex: 5, edge: "diagonal",
          group: { type: "group", id: "fg", tabs: [{ id: "x", panelId: "sk-a", title: "a" }], activeTabId: "x" } }],
      }] },
      floatingPanels: [], tauriWindows: [],
    };
    const back = deserializeLayout(bad);
    expect("edge" in (back.tree as any).tabs[0].floats[0]).toBe(false);
  });

  it("没有浮窗的标签不写出 floats 字段（不增加持久化噪音）", () => {
    setTree(hostTree());
    const saved: any = serializeLayout();
    expect("floats" in saved.tree.children[0].tabs[0]).toBe(false);
  });
});

describe("跟随标签", () => {
  it("findOuterGroupOfTabId 只找带 layout 的外层那份", () => {
    setTree(hostTree());
    const hit = findOuterGroupOfTabId(getTree(), "host-tab");
    expect(hit?.groupId).toBe("outer-g");
    expect(hit?.tab.id).toBe("host-tab");
  });

  it("标签标题刷新后浮窗不丢", () => {
    setTree(hostTree());
    addTabFloat("outer-g", "host-tab", floatGroup(), 5, 5, 100, 100);
    refreshAllTitles();
    expect(floatsOf()).toHaveLength(1);
  });
});

describe("可达入口：按钮 / 菜单（内部布局铺满、没有空白可拖）", () => {
  it("floatTabInsideHost 用默认位置建浮窗（不依赖鼠标落点）", () => {
    setTree(hostTree());
    const id = floatTabInsideHost("outer-g", "host-tab", {
      id: "inner-tab", panelId: "sk-a", title: "a",
    });
    expect(id).toBeTruthy();
    const fp = floatsOf()[0];
    expect(fp.x).toBe(40);
    expect(fp.y).toBe(40);
    expect(fp.width).toBe(420);
    expect(fp.group.tabs[0].panelId).toBe("sk-a");
    // 浮窗里的 tab id 必须重新生成，否则与树里那份撞 id
    expect(fp.group.tabs[0].id).not.toBe("inner-tab");
  });

  it("宿主标签不存在 → 不创建", () => {
    setTree(hostTree());
    expect(floatTabInsideHost("outer-g", "no-such", { id: "x", panelId: "sk-a", title: "a" })).toBeNull();
  });

  it("连续浮两个：叠放进内容区，zIndex 递增", () => {
    setTree(hostTree());
    floatTabInsideHost("outer-g", "host-tab", { id: "t1", panelId: "sk-a", title: "a" });
    floatTabInsideHost("outer-g", "host-tab", { id: "t2", panelId: "sk-b", title: "b" });
    const list = floatsOf();
    expect(list).toHaveLength(2);
    expect(list[1].zIndex).toBeGreaterThan(list[0].zIndex);
  });
});

describe("固定（pin）—— 位置与尺寸锁定", () => {
  it("标记固定 / 取消固定（取消时把字段删掉而不是留 false）", () => {
    setTree(hostTree());
    const id = addTabFloat("outer-g", "host-tab", floatGroup(), 0, 0, 100, 100)!;
    updateTabFloat("outer-g", "host-tab", id, { pinned: true });
    expect(floatsOf()[0].pinned).toBe(true);
    updateTabFloat("outer-g", "host-tab", id, { pinned: false });
    expect("pinned" in floatsOf()[0]).toBe(false);
  });

  it("固定状态跨序列化往返保留", () => {
    setTree(hostTree());
    const id = addTabFloat("outer-g", "host-tab", floatGroup(), 10, 20, 300, 200)!;
    updateTabFloat("outer-g", "host-tab", id, { pinned: true });

    const saved: any = serializeLayout();
    expect(saved.tree.children[0].tabs[0].floats[0].pinned).toBe(true);

    const back = deserializeLayout(JSON.parse(JSON.stringify(saved)));
    expect((back.tree as any).children[0].tabs[0].floats[0].pinned).toBe(true);
  });

  it("非 true 的垃圾值被忽略（旧数据不该凭空锁住浮窗）", () => {
    const bad = {
      version: 2,
      tree: { type: "group", id: "g", activeTabId: "t", tabs: [{
        id: "t", panelId: "sk-host", title: "h",
        floats: [{ id: "f", x: 0, y: 0, width: 100, height: 100, zIndex: 5, pinned: "yes",
          group: { type: "group", id: "fg", tabs: [{ id: "x", panelId: "sk-a", title: "a" }], activeTabId: "x" } }],
      }] },
      floatingPanels: [], tauriWindows: [],
    };
    const back = deserializeLayout(bad);
    expect("pinned" in (back.tree as any).tabs[0].floats[0]).toBe(false);
  });
});
