// ── 布局树不变量探针 ──
//
// 不是功能测试，而是**性质测试**：布局树的几条硬不变量，任何操作后都必须成立。
// 这些不变量一旦破掉，症状往往在很远处才显现（NaN flex → 面板全塌、ephemeral
// 面板被持久化 → 重启后设置面板自己蹦出来），所以值得逐条锁死。
//
// 本文件先作为探针跑一遍，找出当前破掉的项；修好后再固化为回归测试。

import { describe, it, expect, beforeEach } from "vitest";
import {
  resetLayout, getTree, setTree, serializeLayout, deserializeLayout, restoreLayout,
  addTab, removeTab, splitGroup, closeGroup, toggleGroupHidden, toggleGroupCollapse,
  applyLayoutPreset, LAYOUT_PRESETS, activatePanel, getFloatingPanels,
  LAYOUT_SCHEMA_VERSION, migrateLayoutData, runLayoutMigrations,
  findPanelLocation, openPanelInTree, togglePanelInTree, isPanelOpenInTree,
  addFloatingPanel, createTauriWindowFromTab, getTauriWindows,
} from "./layoutStore";
import { isCompoundTab, activeChildOf } from "../types/layout";
import { registerPanel, unregisterPanel } from "./panelRegistry";

// 最小面板注册集：isEphemeral 的判据来自注册表（userManaged === false），
// 不注册的话 getPanel() 返回 undefined → 所有面板都被当成"非 ephemeral"，
// 测出来的结论没有意义。
const mk = (id: string, userManaged = true) => ({
  id,
  title: id,
  icon: "default" as const,
  defaultView: "main",
  views: [{ id: "main", title: id, render: () => null }],
  ...(userManaged ? {} : { userManaged: false }),
});

beforeEach(() => {
  for (const p of ["sessions", "notes", "terminal"]) registerPanel(mk(p));
  registerPanel(mk("settings", false)); // ephemeral
  resetLayout();
});

const tab = (panelId: string, id = `tab-${panelId}-x`) => ({ id, panelId, title: panelId });

/** 收集所有 split 的 (id, children 数, sizes 长度, sizes 和) */
function collectSplits(node: any, out: any[] = []): any[] {
  if (node.type === "split") {
    out.push({
      id: node.id,
      children: node.children.length,
      sizesLen: node.sizes.length,
      sum: node.sizes.reduce((a: number, b: number) => a + b, 0),
    });
    node.children.forEach((c: any) => collectSplits(c, out));
  }
  return out;
}

/** 树里所有 tab 的 panelId */
function collectPanels(node: any, out: string[] = []): string[] {
  if (node.type === "group") {
    for (const t of node.tabs) {
      out.push(t.panelId);
      if (t.children) for (const c of t.children) out.push(c.panelId);
    }
  } else {
    node.children.forEach((c: any) => collectPanels(c, out));
  }
  return out;
}

describe("不变量：sizes 与 children 对齐", () => {
  it("默认树每个 split 的 sizes 长度都等于 children 数，且和为 100", () => {
    for (const s of collectSplits(getTree())) {
      expect(s.sizesLen, `${s.id} sizes 长度`).toBe(s.children);
      expect(s.sum, `${s.id} sizes 和`).toBeCloseTo(100, 5);
    }
  });

  it("splitGroup 之后仍然对齐", () => {
    splitGroup("chat-messages-group", "right", tab("notes", "t-new"));
    for (const s of collectSplits(getTree())) {
      expect(s.sizesLen, `${s.id}`).toBe(s.children);
    }
  });

  it("隐藏再显示一整列之后 sizes 和仍为 100", () => {
    toggleGroupHidden("sidebar-left");
    toggleGroupHidden("sidebar-left");
    const root = getTree() as any;
    expect(root.sizes.reduce((a: number, b: number) => a + b, 0)).toBeCloseTo(100, 5);
  });
});

describe("不变量：ephemeral 面板不进持久化", () => {
  it("组里只有 ephemeral 面板时，该组不应把它们写进序列化结果", () => {
    // 模拟：用户把设置面板拖进一个独立组（这里直接构造）
    const tree: any = {
      type: "split", id: "root", direction: "horizontal", sizes: [50, 50],
      children: [
        { type: "group", id: "g1", tabs: [tab("sessions", "t1")], activeTabId: "t1" },
        // settings 是 userManaged:false
        { type: "group", id: "g2", tabs: [tab("settings", "t2")], activeTabId: "t2" },
      ],
    };
    setTree(tree);
    const saved = serializeLayout() as any;
    const panels = collectPanels(saved.tree);
    expect(panels).not.toContain("settings");
  });

  it("混合组里 ephemeral 被剔除、普通面板保留", () => {
    const tree: any = {
      type: "split", id: "root", direction: "horizontal", sizes: [100],
      children: [
        {
          type: "group", id: "g1",
          tabs: [tab("sessions", "t1"), tab("settings", "t2")],
          activeTabId: "t2", // 活跃的恰好是 ephemeral
        },
      ],
    };
    setTree(tree);
    const saved = serializeLayout() as any;
    const g = saved.tree.children[0];
    expect(g.tabs.map((t: any) => t.panelId)).toEqual(["sessions"]);
    // 活跃 tab 必须回退到保留下来的那个 —— 否则恢复后没有选中项
    expect(g.activeTabId).toBe("t1");
  });
});

describe("不变量：持久化 round-trip 不丢结构", () => {
  it("任意预设 serialize → deserialize 后结构等价（深比较，不吃键顺序）", () => {
    for (const p of LAYOUT_PRESETS) {
      applyLayoutPreset(p.id);
      const a = serializeLayout();
      const b = deserializeLayout(JSON.parse(JSON.stringify(a)));
      // 深比较：JSON.stringify 受键顺序影响，用它做等价判定会假失败
      expect(b, `preset ${p.id}`).toEqual(a);
    }
  });

  // 2026-12-09 用户实测：activity 侧边栏折叠（连带收起的包装列是 **split**）后重启，
  // 整列变回展开 —— 只剩 48px 图标条 + 一大片空白。根因是 split 的 visibility
  // 只存不读（deserializeNode 丢了它），内部布局里 serializeNode 也不写。
  const collapsedColumnTree = (): any => ({
    type: "split", id: "root", direction: "horizontal", sizes: [20, 80],
    children: [
      {
        type: "split", id: "sidebar-column", direction: "vertical", sizes: [100],
        visibility: "collapsed",
        children: [{
          type: "group", id: "sidebar-left", tabStyle: "activity", visibility: "collapsed",
          tabs: [tab("sessions", "t1")], activeTabId: "t1",
        }],
      },
      { type: "group", id: "center", tabs: [tab("notes", "t2")], activeTabId: "t2" },
    ],
  });

  it("折叠的包装列（split.visibility）经 serialize → deserialize 仍是 collapsed", () => {
    setTree(collapsedColumnTree());
    const saved = serializeLayout() as any;
    const back = deserializeLayout(JSON.parse(JSON.stringify(saved)));
    const col = (back.tree as any).children[0];
    expect(col.id).toBe("sidebar-column");
    expect(col.visibility).toBe("collapsed");
  });

  it("hidden 的整列同样往返（2026-09-09 的「整列隐藏」也走 split.visibility）", () => {
    const tree = collapsedColumnTree();
    tree.children[0].visibility = "hidden";
    setTree(tree);
    const back = deserializeLayout(JSON.parse(JSON.stringify(serializeLayout())));
    expect((back.tree as any).children[0].visibility).toBe("hidden");
  });

  it("标签**内部布局**里的折叠列也往返（serializeNode 必须对称写 visibility）", () => {
    const host = {
      id: "host-tab", panelId: "sessions", title: "host",
      layout: {
        type: "split", id: "inner-root", direction: "vertical", sizes: [100],
        children: [{
          type: "split", id: "inner-col", direction: "horizontal", sizes: [100],
          visibility: "collapsed",
          children: [{ type: "group", id: "inner-g", tabs: [tab("notes", "i1")], activeTabId: "i1" }],
        }],
      },
    };
    setTree({
      type: "split", id: "root", direction: "horizontal", sizes: [100],
      children: [{ type: "group", id: "outer", tabs: [host as any], activeTabId: "host-tab" }],
    } as any);
    const saved = serializeLayout() as any;
    const back = deserializeLayout(JSON.parse(JSON.stringify(saved)));
    const backTab = (back.tree as any).children[0].tabs[0];
    expect(backTab.layout.children[0].id).toBe("inner-col");
    expect(backTab.layout.children[0].visibility).toBe("collapsed");
  });
});

describe("不变量：损坏数据不让界面塌掉", () => {
  it("sizes 比 children 短时，恢复后每个 split 的 sizes 长度仍与 children 对齐", () => {
    const bad = {
      tree: {
        type: "split", id: "root", direction: "horizontal", sizes: [100],
        children: [
          { type: "group", id: "a", tabs: [tab("sessions")], activeTabId: "tab-sessions-x" },
          { type: "group", id: "b", tabs: [tab("notes")], activeTabId: "tab-notes-x" },
        ],
      },
      floatingPanels: [], tauriWindows: [],
    };
    restoreLayout(bad);
    for (const s of collectSplits(getTree())) {
      expect(s.sizesLen, `${s.id} sizes 长度`).toBe(s.children);
      // 且不能有 NaN
      expect(Number.isFinite(s.sum)).toBe(true);
    }
  });

  it("sizes 里有 NaN/非数字时不会传播", () => {
    const bad = {
      tree: {
        type: "split", id: "root", direction: "horizontal", sizes: ["x", 50],
        children: [
          { type: "group", id: "a", tabs: [], activeTabId: null },
          { type: "group", id: "b", tabs: [], activeTabId: null },
        ],
      },
      floatingPanels: [], tauriWindows: [],
    };
    restoreLayout(bad);
    for (const s of collectSplits(getTree())) {
      expect(Number.isFinite(s.sum), `${s.id} sum=${s.sum}`).toBe(true);
    }
  });
});

describe("不变量：固定组不能被移除", () => {
  it("closeGroup 固定组应当是无效操作", () => {
    closeGroup("sidebar-left");
    const panels = collectPanels(getTree());
    expect(getTree()).toBeTruthy();
    // sidebar-left 是 PINNED：即使没有 tab 也应还在树里（不该整组消失）
    const ids: string[] = [];
    (function walk(n: any) { if (n.type === "group") ids.push(n.id); else n.children.forEach(walk); })(getTree());
    expect(ids).toContain("sidebar-left");
  });
});

describe("不变量：多开面板是允许的，唯一性只约束 tab.id", () => {
  it("addTab 允许同组再开一个同面板 tab（各自独立 id）", () => {
    const before = collectPanels(getTree()).filter((p) => p === "sessions").length;
    addTab("sidebar-left", tab("sessions", "t-dup"));
    const after = collectPanels(getTree()).filter((p) => p === "sessions").length;
    // 多开合法 —— 用户要的是同一个面板分两份看不同内容
    expect(after).toBe(before + 1);
    // 新开的那个成为活跃
    const g: any = (getTree() as any).children[0];
    expect(g.activeTabId).toBe("t-dup");
  });

  it("同一个 tab.id 重复 addTab 被忽略（真正该防的重复）", () => {
    const before = collectPanels(getTree()).filter((p) => p === "sessions").length;
    addTab("sidebar-left", tab("sessions", "tab-sessions")); // 已存在同 id
    const after = collectPanels(getTree()).filter((p) => p === "sessions").length;
    expect(after).toBe(before);
  });

  it("多开的实例可分别按 tabId 关闭，互不影响", () => {
    addTab("sidebar-left", tab("sessions", "t-second"));
    const g0: any = (getTree() as any).children[0];
    expect(g0.tabs.filter((t: any) => t.panelId === "sessions")).toHaveLength(2);

    removeTab("sidebar-left", "t-second");
    const g1: any = (getTree() as any).children[0];
    const left = g1.tabs.filter((t: any) => t.panelId === "sessions");
    expect(left).toHaveLength(1);
    expect(left[0].id).toBe("tab-sessions");
  });

  it("activatePanel 对已在树中的面板只激活，不新增副本", () => {
    const before = collectPanels(getTree()).filter((p) => p === "sessions").length;
    activatePanel("sessions");
    activatePanel("sessions");
    const after = collectPanels(getTree()).filter((p) => p === "sessions").length;
    expect(after).toBe(before);
  });
});

describe("不变量：可见性切换对称且与节点类型无关", () => {
  const visOf = (id: string): string => {
    let v = "";
    (function walk(n: any) {
      if (n.id === id) v = n.visibility || "expanded";
      if (n.type === "split") n.children.forEach(walk);
    })(getTree());
    return v;
  };

  it("toggle 两次回到 expanded（group 与 split 都一样）", () => {
    // 默认树 2026-12-09 起是三列直挂（无 chat-split / chat-input）——
    // 用树里真实存在的 group 与 split 各验一遍
    for (const id of ["sidebar-left", "chat-messages-group", "center-column"]) {
      toggleGroupHidden(id);
      expect(visOf(id), `${id} 一次 toggle 后应为 hidden`).toBe("hidden");
      toggleGroupHidden(id);
      expect(visOf(id), `${id} 两次 toggle 后应回到 expanded`).toBe("expanded");
    }
  });

  it("collapsed 状态下点「隐藏」应真的隐藏（不是变成 expanded）", () => {
    toggleGroupCollapse("sidebar-left");
    expect(visOf("sidebar-left")).toBe("collapsed");
    toggleGroupHidden("sidebar-left");
    expect(visOf("sidebar-left")).toBe("hidden");
  });

  it("隐藏时空间归还兄弟、恢复时取回（不是永久缩到 0）", () => {
    const rootSizes = (): number[] => ([...((getTree() as any).sizes)] as number[]);
    const before = rootSizes();
    toggleGroupHidden("sidebar-left");
    const hidden = rootSizes();
    expect(hidden[0], "隐藏后自身应为 0").toBe(0);
    expect(hidden[0], "隐藏后自身不应保留原宽度").not.toBe(before[0]);
    toggleGroupHidden("sidebar-left");
    const restored = rootSizes();
    expect(restored[0], "恢复后应重新拿到宽度").toBeGreaterThan(0);
  });

  it("隐藏再显示后，同层 sizes 仍归一化到 100", () => {
    for (const id of ["sidebar-left", "center-column", "chat-messages-group"]) {
      toggleGroupHidden(id);
      toggleGroupHidden(id);
    }
    (function walk(n: any) {
      if (n.type === "split") {
        const sum = n.sizes.reduce((a: number, b: number) => a + b, 0);
        expect(sum, `${n.id} sum`).toBeCloseTo(100, 5);
        n.children.forEach(walk);
      }
    })(getTree());
  });
});

describe("不变量：复合组判据只有一个来源", () => {
  it("isCompoundTab / activeChildOf 以 children 为准，不依赖 panelId 为空串", () => {
    const compound = {
      id: "c1", panelId: "", title: "组",
      children: [
        { id: "k1", panelId: "sessions", title: "a" },
        { id: "k2", panelId: "notes", title: "b" },
      ],
      activeChildId: "k2",
    };
    expect(isCompoundTab(compound)).toBe(true);
    expect(activeChildOf(compound)?.id).toBe("k2");

    // children 被清空但 panelId 还是空串 —— 以 children 为准，不算复合组
    const degraded = { id: "c2", panelId: "", title: "组", children: [] };
    expect(isCompoundTab(degraded)).toBe(false);
    expect(activeChildOf(degraded)).toBeUndefined();

    // 普通 tab
    expect(isCompoundTab({ panelId: "sessions" })).toBe(false);
    expect(isCompoundTab({ panelId: "sessions", children: undefined })).toBe(false);
  });

  it("activeChildId 指向不存在的子时回退到第一个（不是 undefined）", () => {
    const broken = {
      id: "c3", panelId: "", title: "组",
      children: [{ id: "k1", panelId: "sessions", title: "a" }],
      activeChildId: "gone",
    };
    expect(activeChildOf(broken)?.id).toBe("k1");
  });
});

describe("持久化格式：版本号与迁移链", () => {
  it("serializeLayout 写出当前版本号，deserializeLayout 回显同一版本", () => {
    const a = serializeLayout() as any;
    expect(a.version).toBe(LAYOUT_SCHEMA_VERSION);
    const b = deserializeLayout(JSON.parse(JSON.stringify(a)));
    expect(b.version).toBe(LAYOUT_SCHEMA_VERSION);
  });

  it("无版本字段的老数据（v0）能正常恢复，结构不丢", () => {
    const legacy = {
      // 注意：没有 version
      tree: {
        type: "split", id: "root", direction: "horizontal", sizes: [30, 70],
        children: [
          { type: "group", id: "sidebar-left", tabs: [tab("sessions", "t1")], activeTabId: "t1" },
          { type: "group", id: "chat-messages-group", tabs: [], activeTabId: null },
        ],
      },
      floatingPanels: [], tauriWindows: [],
    };
    const r = deserializeLayout(legacy);
    expect((r.tree as any).children[0].tabs[0].panelId).toBe("sessions");
    expect((r.tree as any).sizes).toEqual([30, 70]);
  });

  it("migrateLayoutData 报告源版本：v0 数据 → from=0，迁移后 version=当前", () => {
    const r = migrateLayoutData({ tree: { type: "group", id: "g", tabs: [], activeTabId: null } });
    expect(r.from).toBe(0);
    expect(r.ok).toBe(true);
    expect(r.data.version).toBe(LAYOUT_SCHEMA_VERSION);
  });

  it("迁移是幂等的：对已迁移数据再跑一次，结果相同", () => {
    const once = migrateLayoutData({ tree: { type: "group", id: "g", tabs: [], activeTabId: null } });
    const twice = migrateLayoutData(once.data);
    expect(twice.from).toBe(LAYOUT_SCHEMA_VERSION);
    expect(twice.data).toEqual(once.data);
  });

  it("非法版本值按 v0 处理（字符串 / 负数 / 小数 / null）", () => {
    for (const bad of ["abc", -1, 1.5, null, undefined]) {
      const r = migrateLayoutData({ version: bad, tree: { type: "group", id: "g", tabs: [], activeTabId: null } });
      expect(r.from, `version=${String(bad)}`).toBe(0);
      expect(r.ok).toBe(true);
    }
  });

  it("未来版本（降级场景）不崩：尽力解析，ok=false", () => {
    const future = {
      version: LAYOUT_SCHEMA_VERSION + 99,
      tree: {
        type: "group", id: "sidebar-left",
        tabs: [tab("sessions", "t1")], activeTabId: "t1",
      },
      floatingPanels: [], tauriWindows: [],
    };
    const r = migrateLayoutData(future);
    expect(r.ok).toBe(false);
    expect(r.from).toBe(LAYOUT_SCHEMA_VERSION + 99);
    // 尽力解析：结构仍在
    const d = deserializeLayout(future);
    expect((d.tree as any).tabs[0].panelId).toBe("sessions");
  });

  it("迁移链断裂（缺某一版迁移）→ 放弃数据，不让半懂半不懂的数据进界面", () => {
    // 真实的链永远完整 —— 用注入口构造一个断点
    const r = runLayoutMigrations({ tree: {} }, 0, 3, {
      0: (d: any) => ({ ...d, version: 1 }),
      // 缺 1 → 2
      2: (d: any) => ({ ...d, version: 3 }),
    } as any);
    expect(r.ok).toBe(false);
    expect(r.data).toBeNull();
  });

  it("迁移链完整时逐级执行（每级的改动都生效）", () => {
    const trace: number[] = [];
    const r = runLayoutMigrations({ v: 0 }, 0, 3, {
      0: (d: any) => { trace.push(0); return { ...d, v: 1 }; },
      1: (d: any) => { trace.push(1); return { ...d, v: 2 }; },
      2: (d: any) => { trace.push(2); return { ...d, v: 3 }; },
    } as any);
    expect(r.ok).toBe(true);
    expect(trace).toEqual([0, 1, 2]);
    expect(r.data.v).toBe(3);
  });

  it("数据完全不可用（null / 非对象 / 缺 tree）→ 回退默认布局而不是抛错", () => {
    for (const bad of [null, undefined, 42, "x", {}, { version: 1 }]) {
      const r = deserializeLayout(bad as any);
      expect(r.tree, `input=${JSON.stringify(bad)}`).toBeTruthy();
      expect((r.tree as any).type).toBe("split"); // 默认树是 split 根
    }
  });
});

describe("面板位置查找：树 / 浮窗 / 原生窗口", () => {
  // 用默认树里**没有**的面板，否则 findPanelLocation 会先命中树里的那份。
  const FREE = "free-panel";
  const FREE2 = "free-panel-2";
  registerPanel(mk(FREE));
  registerPanel(mk(FREE2));

  const floatGroup = (panelId: string) => ({
    type: "group" as const,
    id: `g-${panelId}`,
    tabs: [{ id: `t-${panelId}`, panelId, title: panelId }],
    activeTabId: `t-${panelId}`,
  });

  it("在树里 → where=tree，且 hidden 跟随组的 visibility", () => {
    const loc = findPanelLocation("sessions");
    expect(loc?.where).toBe("tree");
    expect(loc?.hidden).toBe(false);

    toggleGroupHidden("sidebar-left");
    expect(findPanelLocation("sessions")?.hidden).toBe(true);
  });

  it("在浮窗里 → where=floating，hidden 恒为 false", () => {
    addFloatingPanel(floatGroup(FREE), 10, 10, 400, 300);
    const loc = findPanelLocation(FREE);
    expect(loc?.where).toBe("floating");
    // 窗口没有「隐藏」态（类型上也不允许）
    expect(loc?.hidden).toBe(false);
  });

  it("在原生窗口里 → where=tauri，hidden 恒为 false", () => {
    createTauriWindowFromTab({ id: "t1", panelId: FREE2, title: FREE2 });
    const loc = findPanelLocation(FREE2);
    expect(loc?.where).toBe("tauri");
    expect(loc?.hidden).toBe(false);
  });

  it("三处都没有 → null", () => {
    expect(findPanelLocation("no-such-panel")).toBeNull();
  });

  it("isPanelOpenInTree：浮窗里的面板算「已打开」", () => {
    addFloatingPanel(floatGroup(FREE), 10, 10, 400, 300);
    expect(isPanelOpenInTree(FREE)).toBe(true);
  });

  it("openPanelInTree：已在浮窗里的面板只激活，不再开一个", () => {
    addFloatingPanel(floatGroup(FREE), 10, 10, 400, 300);
    const before = getFloatingPanels().length;
    openPanelInTree(FREE);
    expect(getFloatingPanels().length).toBe(before);
  });

  it("openPanelInTree：已在原生窗口里的面板只激活，不再开一个", () => {
    createTauriWindowFromTab({ id: "t2", panelId: FREE2, title: FREE2 });
    const beforeTree = collectPanels(getTree()).filter((p) => p === FREE2).length;
    const beforeFloats = getFloatingPanels().length;
    const beforeTauri = getTauriWindows().length;
    openPanelInTree(FREE2);
    expect(collectPanels(getTree()).filter((p) => p === FREE2).length).toBe(beforeTree);
    expect(getFloatingPanels().length).toBe(beforeFloats);
    expect(getTauriWindows().length).toBe(beforeTauri);
  });

  it("togglePanelInTree：原生窗口里的面板 → 收起（不是再开一个）", () => {
    createTauriWindowFromTab({ id: "t3", panelId: FREE2, title: FREE2 });
    const before = getTauriWindows().length;
    expect(before).toBeGreaterThan(0);
    togglePanelInTree(FREE2);
    // 收起后该面板不应还挂在任何原生窗口里
    expect(getTauriWindows().some((w) => w.group.tabs.some((t) => t.panelId === FREE2))).toBe(false);
  });
});

// ── 票 15：畸形持久化条目容错（不抛错、坏条目丢弃、好条目照常恢复）──
describe("deserializeLayout — 畸形持久化条目容错（票 15）", () => {
  it("floatingPanels: [null] / tauriWindows: [null] → 不抛错，坏条目丢弃", () => {
    const raw = {
      tree: { type: "group", id: "g", tabs: [tab("sessions", "t1")], activeTabId: "t1" },
      floatingPanels: [null],
      tauriWindows: [null],
    };
    expect(() => deserializeLayout(raw)).not.toThrow();
    const r = deserializeLayout(raw);
    expect(r.floatingPanels).toEqual([]);
    expect(r.tauriWindows).toEqual([]);
    // 树照常恢复，不被坏条目连累
    expect((r.tree as any).tabs[0].panelId).toBe("sessions");
  });

  it("{ floatingPanels: [good, null] } → 好条目保留、null 丢弃", () => {
    const goodFloating = {
      type: "floating", id: "fp-good", x: 10, y: 20, width: 400, height: 300, zIndex: 1001,
      group: { type: "group", id: "g-fp", tabs: [tab("notes", "t-note")], activeTabId: "t-note" },
    };
    const goodTauri = {
      type: "tauri", id: "tw-good", label: "float-notes-1", x: 0, y: 0, width: 600, height: 400,
      group: { type: "group", id: "g-tw", tabs: [tab("terminal", "t-term")], activeTabId: "t-term" },
    };
    const raw = {
      tree: { type: "group", id: "g", tabs: [tab("sessions", "t1")], activeTabId: "t1" },
      floatingPanels: [goodFloating, null],
      tauriWindows: [goodTauri, null],
    };
    expect(() => deserializeLayout(raw)).not.toThrow();
    const r = deserializeLayout(raw);
    expect(r.floatingPanels).toHaveLength(1);
    expect(r.floatingPanels[0].id).toBe("fp-good");
    expect(r.floatingPanels[0].group.tabs[0].panelId).toBe("notes");
    expect(r.tauriWindows).toHaveLength(1);
    expect(r.tauriWindows[0].id).toBe("tw-good");
    expect(r.tauriWindows[0].label).toBe("float-notes-1");
  });

  it("非对象 / 缺 group 的浮窗与原生窗口条目 → 丢弃不抛错", () => {
    const raw = {
      tree: { type: "group", id: "g", tabs: [tab("sessions", "t1")], activeTabId: "t1" },
      floatingPanels: [42, "x", true, {}, { id: "no-group" }, { id: "bad-group", group: null }],
      tauriWindows: [0, "y", {}, { id: "no-group" }],
    };
    expect(() => deserializeLayout(raw)).not.toThrow();
    const r = deserializeLayout(raw);
    expect(r.floatingPanels).toEqual([]);
    expect(r.tauriWindows).toEqual([]);
  });

  it("group 的 tabs 非数组（null / undefined / 缺字段）→ 当空组，不抛 data.tabs.map", () => {
    for (const badTabs of [null, undefined, 42, "oops", {}]) {
      const raw = {
        tree: { type: "group", id: "g", tabs: badTabs, activeTabId: "t1" },
        floatingPanels: [], tauriWindows: [],
      };
      expect(() => deserializeLayout(raw), `tabs=${JSON.stringify(badTabs)}`).not.toThrow();
      const r = deserializeLayout(raw);
      expect(r.tree.type).toBe("group");
      expect((r.tree as any).tabs).toEqual([]);
    }
  });

  it("tabs / children 里混入 null 子项 → 过滤掉，好标签保留", () => {
    const raw = {
      tree: {
        type: "group", id: "g",
        tabs: [null, { id: "t1", panelId: "sessions", title: "sessions" }, null],
        activeTabId: "t1",
      },
      floatingPanels: [{
        type: "floating", id: "fp", x: 0, y: 0, width: 400, height: 300, zIndex: 1001,
        group: {
          type: "group", id: "gf",
          tabs: [null, {
            id: "cmp", panelId: "", title: "G",
            children: [null, { id: "c1", panelId: "notes", title: "notes" }],
          }],
          activeTabId: "cmp",
        },
      }],
      tauriWindows: [],
    };
    expect(() => deserializeLayout(raw)).not.toThrow();
    const r = deserializeLayout(raw);
    expect((r.tree as any).tabs).toHaveLength(1);
    expect((r.tree as any).tabs[0].panelId).toBe("sessions");
    expect(r.floatingPanels).toHaveLength(1);
    expect(r.floatingPanels[0].group.tabs[0].children?.map((c) => c.panelId)).toEqual(["notes"]);
  });

  it("floatingPanels / tauriWindows 不是数组（null / 对象）→ 按空数组", () => {
    for (const bad of [null, undefined, {}, "x"]) {
      const raw = {
        tree: { type: "group", id: "g", tabs: [tab("sessions", "t1")], activeTabId: "t1" },
        floatingPanels: bad, tauriWindows: bad,
      };
      expect(() => deserializeLayout(raw)).not.toThrow();
      const r = deserializeLayout(raw);
      expect(r.floatingPanels).toEqual([]);
      expect(r.tauriWindows).toEqual([]);
    }
  });
});

// ── 票 20：畸形 zIndex 不能让 _floatingZCounter 变 NaN ──
describe("deserializeLayout — 浮窗 zIndex 有限数兜底（票 20）", () => {
  const rawWithZ = (zIndex: unknown) => ({
    tree: { type: "group", id: "g", tabs: [tab("sessions", "t1")], activeTabId: "t1" },
    floatingPanels: [{
      type: "floating", id: "fp-z", x: 0, y: 0, width: 400, height: 300, zIndex,
      group: { type: "group", id: "g-fp", tabs: [tab("notes", "t-fp")], activeTabId: "t-fp" },
    }],
    tauriWindows: [],
  });

  it("zIndex 非有限数（\"bad\" / null / undefined / NaN / Infinity）→ 回退 10，与 deserializeTabFloats 一致", () => {
    for (const bad of ["bad", null, undefined, {}, NaN, Infinity, -Infinity]) {
      const r = deserializeLayout(rawWithZ(bad) as any);
      expect(r.floatingPanels, `zIndex=${String(bad)}`).toHaveLength(1);
      expect(r.floatingPanels[0].zIndex, `zIndex=${String(bad)}`).toBe(10);
    }
  });

  it("正常 zIndex 保持原值（不被改成 10）", () => {
    expect(deserializeLayout(rawWithZ(1005) as any).floatingPanels[0].zIndex).toBe(1005);
    expect(deserializeLayout(rawWithZ(0) as any).floatingPanels[0].zIndex).toBe(0);
  });

  it("restoreLayout 畸形 zIndex 后新浮窗 zIndex 仍是有限数（计数器没被 NaN 污染）", () => {
    restoreLayout(rawWithZ("bad") as any);
    expect(getFloatingPanels()[0].zIndex).toBe(10);
    addFloatingPanel({
      type: "group", id: "g-z20",
      tabs: [{ id: "t-z20", panelId: "notes", title: "notes" }],
      activeTabId: "t-z20",
    } as any, 0, 0, 300, 200);
    const added = getFloatingPanels()[getFloatingPanels().length - 1];
    expect(Number.isFinite(added.zIndex)).toBe(true);
    expect(added.zIndex).toBeGreaterThan(1000);
  });
});
