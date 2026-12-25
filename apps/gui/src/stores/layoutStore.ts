import { activeChildOf, isSubtreeHidden, type IconSpec, type LayoutNode, type SplitNode, type TabGroup, type TabInstance, type FloatingWindow, type FloatingChrome, type TauriWindow, type Visibility, type WindowTabGroup, type TabFloatingWindow, type EdgeSide } from "../types/layout";
import { windowBus } from "../services/windowBus";
import { Events } from "../services/events";
import { addStatusMessage } from "./statusMsgStore";
import { t } from "../i18n";
import { getPanel, getAllPanels, type PanelArea, type PanelDefinition } from "./panelRegistry";
import { LAYOUT_GROUP_IDS as G, PINNED_GROUPS, ROOT_EDGE_GROUPS } from "./layoutAnchors";

export { PINNED_GROUPS };
// ── 默认布局树 — 替换旧的固定四槽位 ──

function pt(panelId: string): string {
  return getPanel(panelId)?.title || panelId;
}

/**
 * 默认布局：三列 —— 左栏图标栏、中栏编辑器 + 底部输入/终端、右栏聊天。
 *
 * 2026-12-09 按用户实际工作区更新（原「左栏列表 + 中栏编辑器 + 右列聊天两件套」）：
 *  · 左栏（activity）：会话/文件/工作进程/插件市场/快捷提示/技能；
 *  · 中栏：上 = 超级桌面/编辑器/笔记，下 = 输入/终端（activity-bottom）；
 *  · 右栏（activity-right）：消息/计划/子代理 —— 输入区已在中栏底部，不再单独
 *    chat-input-group，因此 root 末列直接是 G.chatMessages（toggleRightPanel
 *    对「没有 chat-split」的树已有兜底）。
 *
 * 比例用**浮点精确**的整数（round-trip 时 v/sum*100 不漂）：[19,51,30]、[65,35]。
 * 别改成 72/28 这类会在 sanitizeSizes 里漂成 28.000000000000004 的值。
 */
function createDefaultTree(): LayoutNode {
  return {
    type: "split",
    id: "root",
    direction: "horizontal",
    children: [
      {
        type: "group",
        id: G.sidebarLeft,
        tabStyle: "activity",
        tabs: [
          { id: "tab-sessions", panelId: "sessions", title: pt("sessions"), icon: "sessions" },
          { id: "tab-files", panelId: "files", title: pt("files"), icon: "files" },
          { id: "tab-workers", panelId: "workers", title: pt("workers"), icon: "workers" },
          { id: "tab-plugin-market", panelId: "plugin-market", title: pt("plugin-market"), icon: "package" },
          { id: "tab-quick-prompts", panelId: "quick-prompts", title: pt("quick-prompts"), icon: "quickPrompts" },
          { id: "tab-skills", panelId: "skills", title: pt("skills"), icon: "skills" },
        ],
        activeTabId: "tab-sessions",
      },
      {
        type: "split",
        id: G.centerColumn,
        direction: "vertical",
        sizes: [65, 35],
        children: [
          {
            type: "group",
            id: G.editorArea,
            tabs: [
              { id: "tab-desktop", panelId: "super-desktop", title: pt("super-desktop"), icon: "superDesktop" },
              { id: "tab-editor", panelId: "editor", title: pt("editor"), icon: "editor" },
              { id: "tab-notes", panelId: "notes", title: pt("notes"), icon: "notes" },
            ],
            activeTabId: "tab-desktop",
          },
          {
            type: "group",
            id: G.bottomPanel,
            tabStyle: "activity-bottom",
            tabs: [
              { id: "tab-chat-input", panelId: "chat-input", title: pt("chat-input"), icon: "input" },
              { id: "tab-terminal", panelId: "terminal", title: pt("terminal"), icon: "terminal" },
            ],
            activeTabId: "tab-chat-input",
          },
        ],
      },
      {
        type: "group",
        id: G.chatMessages,
        tabStyle: "activity-right",
        tabs: [
          { id: "tab-chat-msgs", panelId: "chat-messages", title: pt("chat-messages"), icon: "messages" },
          { id: "tab-plan", panelId: "plan", title: pt("plan"), icon: "plan" },
          { id: "tab-subagents", panelId: "subagents", title: pt("subagents"), icon: "subagents" },
        ],
        activeTabId: "tab-chat-msgs",
      },
    ],
    sizes: [19, 51, 30],
  };
}

// ── Serialization (icon is a serializable IconKey, carried straight through) ──

function serializeTab(tab: TabInstance): any {
  // 带布局的标签：输出里的 title/icon 跟随当前活动的内部面板（标签条可读）。
  // **panelId 保持原值** —— 它是标识不是展示；镜像它会让「按 panelId 找」分不清
  // 外层标签与内层面板（见 mirrorInnerMeta 的注释）。
  const meta = tab.layout && !tab.children?.length ? mirrorInnerMeta(tab) : null;
  const out: any = { id: tab.id, panelId: tab.panelId, title: meta?.title ?? tab.title };
  const icon = meta?.icon ?? tab.icon;
  if (icon) out.icon = icon;
  if (tab.viewId) out.viewId = tab.viewId;
  if (tab.activeChildId) out.activeChildId = tab.activeChildId;
  if (tab.iconOverride) out.iconOverride = tab.iconOverride;
  // 缺省 = 跟随自身面板；只有显式选了别的来源才写
  if (tab.titleSource) out.titleSource = tab.titleSource;
  if (tab.children) out.children = tab.children.map(serializeTab);
  // 标签自带布局（与 children 互斥，见 deserializeTab）
  if (tab.layout && !tab.children?.length) out.layout = serializeNode(tab.layout);
  // 标签内部浮窗（坐标相对标签内容区）
  if (tab.floats?.length) {
    out.floats = tab.floats.map((fp) => ({
      type: "floating", id: fp.id,
      x: fp.x, y: fp.y, width: fp.width, height: fp.height, zIndex: fp.zIndex,
      ...(fp.chrome ? { chrome: fp.chrome } : {}),
      ...(fp.minimized === true ? { minimized: true } : {}),
      ...(fp.edge ? { edge: fp.edge } : {}),
      ...(fp.pinned === true ? { pinned: true } : {}),
      group: serializeNode(fp.group),
    }));
  }
  return out;
}

function serializeNode(node: LayoutNode): any {
  if (node.type === "split") {
    return {
      type: "split", id: node.id, direction: node.direction,
      children: node.children.map(serializeNode), sizes: node.sizes,
      // split 也有 visibility（2026-09-09 整列隐藏 / activity 折叠连带收起包装列）。
      // 早先这里只写 group 的 —— 内部布局里折叠的列重启后变展开，出现「空列」。
      ...(node.visibility ? { visibility: node.visibility } : {}),
    };
  }
  return {
    type: "group", id: node.id,
    tabs: node.tabs.map(serializeTab),
    activeTabId: node.activeTabId,
    ...(node.tabStyle ? { tabStyle: node.tabStyle } : {}),
    ...(node.visibility ? { visibility: node.visibility } : {}),
    ...(node.alwaysShowTabBar === true ? { alwaysShowTabBar: true } : {}),
    ...(node.hoverExpand === true ? { hoverExpand: true } : {}),
    ...(node.autoExpandOnUpdate === true ? { autoExpandOnUpdate: true } : {}),
  };
}

function serializeFloating(fp: FloatingWindow): any {
  return {
    type: "floating", id: fp.id,
    x: fp.x, y: fp.y, width: fp.width, height: fp.height, zIndex: fp.zIndex,
    ...(fp.edge ? { edge: fp.edge } : {}),
    ...(fp.pinned === true ? { pinned: true } : {}),
    // 缺省不写该字段 —— 保持存量数据的形态，不为传统浮窗平白增加持久化噪音
    ...(fp.chrome ? { chrome: fp.chrome } : {}),
    // 最小化状态要跨重启保留：用户特意收起来的面板，下次打开不该自己蹦出来
    ...(fp.minimized ? { minimized: true } : {}),
    group: serializeNode(fp.group),
  };
}

function serializeTauriWindow(tw: TauriWindow): any {
  return {
    type: "tauri", id: tw.id, label: tw.label,
    x: tw.x, y: tw.y, width: tw.width, height: tw.height,
    group: serializeNode(tw.group),
  };
}

/** Panels that should NOT be persisted — system-managed, opened temporarily */
function isEphemeral(panelId: string): boolean {
  const def = getPanel(panelId);
  return def?.userManaged === false;
}

/** 布局持久化格式的当前版本（见下方 LAYOUT_MIGRATIONS）。 */
export const LAYOUT_SCHEMA_VERSION = 2;

export function serializeLayout(): object {
  // 落盘前清掉「隐藏空组」——先剔 ephemeral（可能把组剔空），再清空壳
  const pruned = pruneEmptyGroups(filterEphemeralTab(tree)) ?? createDefaultTree();
  // 顶层 ephemeral：整窗丢弃（既有语义，本轮不改）；之后的组级清理 = 票 52（嵌套 ephemeral）
  // + 票 53（隐藏空壳，整组为空壳 → 丢窗）。直接作用于 raw 组，再交给 serializeFloating / serializeTauriWindow。
  const floatEntries = floatingPanels
    .filter((fp) => !fp.group.tabs.some((t) => isEphemeral(t.panelId)))
    .map((fp) => ({ fp, group: cleanRootGroup(fp.group) }))
    .filter((e): e is { fp: FloatingWindow; group: TabGroup } => e.group !== null);
  const tauriEntries = tauriWindows
    .filter((tw) => !tw.group.tabs.some((t) => isEphemeral(t.panelId)))
    .map((tw) => ({ tw, group: cleanRootGroup(tw.group) }))
    .filter((e): e is { tw: TauriWindow; group: TabGroup } => e.group !== null);
  return {
    version: LAYOUT_SCHEMA_VERSION,
    tree: pruned,
    floatingPanels: floatEntries.map(({ fp, group }) => serializeFloating({ ...fp, group })),
    tauriWindows: tauriEntries.map(({ tw, group }) => serializeTauriWindow({ ...tw, group })),
  };
}

/**
 * 浮窗 / 原生窗口根组的组级清理（票 52 + 53）：
 *  1. 嵌套 ephemeral 过滤 —— 与主树 `filterEphemeralTab` 同规则（`filterEphemeralTabInstance`
 *     剔 `tab.layout` / `tab.floats` 里的 ephemeral、全 ephemeral 的 float 丢、floats 清空删键），
 *     再剔顶层 ephemeral tab 并修正 `activeTabId`。
 *     ⚠️ 直接作用于 raw 组对象，**不**走 `filterEphemeralTab`（那会先 `serializeTab`），
 *     最终序列化交给调用方的 `serializeFloating` / `serializeTauriWindow` 做一遍。
 *  2. `pruneEmptyGroups` —— 整组是 hidden 空组时返回 null（调用方丢弃该浮窗/窗口）。
 */
function cleanRootGroup(g: TabGroup): TabGroup | null {
  const tabs = g.tabs
    .map(filterEphemeralTabInstance)
    .filter((t) => !isEphemeral(t.panelId));
  const activeKept = tabs.some((t) => t.id === g.activeTabId);
  const filtered: TabGroup = {
    ...g,
    tabs,
    activeTabId: activeKept ? g.activeTabId : tabs[0]?.id ?? null,
  };
  const pruned = pruneEmptyGroups(filtered);
  // filtered 是 group、pruneEmptyGroups 对 group 只会返回 group 或 null
  return pruned === null || pruned.type !== "group" ? null : pruned;
}

/**
 * Strip ephemeral tabs from the layout tree before saving.
 *
 * 组里**只有** ephemeral 面板时也必须清空 —— 早先这里是
 * `if (filtered.length === 0) return node;  // caller handles`，但没有任何
 * caller 处理，于是「只开了设置面板」的那种组会把 ephemeral 面板原样写进
 * 持久化数据，下次启动自己蹦出来。空组本身是合法形态（bottom-panel 就是），
 * 所以保留组、清空 tabs 即可，布局结构与尺寸照旧。
 */
function filterEphemeralTab(node: LayoutNode): LayoutNode {
  if (node.type === "group") {
    const internal = node.tabs.map(filterEphemeralTabInstance);
    // 「无改动」也要跑 serializeTab —— 否则持久化主路径会直接透传内存对象，且
    // tab.layout 的写出根本没机会执行（早先 M9 变异验证抓到的空洞）。
    const next = internal.filter((t) => !isEphemeral(t.panelId)).map(serializeTab);
    const activeKept = next.some((t) => t.id === node.activeTabId);
    return {
      ...node,
      tabs: next,
      activeTabId: activeKept ? node.activeTabId : next[0]?.id ?? null,
    };
  }
  return { ...node, children: node.children.map(filterEphemeralTab) };
}

/** 标签自带布局里的 ephemeral 面板也要剔掉（与外层同一规则）；
 *  全 ephemeral 的内部组保留但清空 —— 空组是合法形态。
 *  票 37：`t.floats`（标签内部浮窗）里的 ephemeral 面板同样要剔 —— 每个 float 的 group
 *  调 `filterEphemeralTab`；该 float 的 tabs 被剔空 / group 为 null → 丢弃该 float；
 *  全部 floats 被丢 / 没有 floats → 删 `floats` 字段（与 removeTabFloat「删光删键」一致）。 */
function filterEphemeralTabInstance(t: TabInstance): TabInstance {
  let out = t;
  if (t.layout) {
    const layout = filterEphemeralTab(t.layout);
    if (layout !== t.layout) out = { ...out, layout };
  }
  if (t.floats?.length) {
    const floats: TabFloatingWindow[] = [];
    for (const fp of t.floats) {
      // 票 57：float.group 兼容 split 根（`tab.floats[].group` 契约同 serializeNode /
      // pruneEmptyGroups / removeTabFromFloatGroup）。filterEphemeralTab 对 split 递归
      // children 返回 split、也可能返回原对象（无改动）。
      const cleaned = filterEphemeralTab(fp.group as LayoutNode);
      // 没有标签了（group 空 tabs / split 下全空）→ 丢该 float。
      // 不能判 `group.tabs.length`：split 根没有 tabs 字段（票 57 的 TypeError 根源）。
      if (!nodeHasAnyTab(cleaned)) continue;
      // 无改动时 filterEphemeralTab 返回原引用 → 保留原 fp（幂等，不白造新对象）
      if (cleaned === (fp.group as unknown as LayoutNode)) {
        floats.push(fp);
        continue;
      }
      floats.push({ ...fp, group: cleaned as unknown as WindowTabGroup });
    }
    if (floats.length) out = { ...out, floats };
    else {
      // 删光 → 把键去掉，不留 undefined
      const { floats: _drop, ...rest } = out;
      void _drop;
      out = rest;
    }
  }
  return out;
}

/**
 * 清掉「隐藏且没有标签」的组（以及因此变空的 split）。
 *
 * removeTab 在组里最后一个标签被移除时只是 `hideGroup`（组留在树里、size 归零）
 * —— 拖拽/关面板反复之后会积累看不见的空壳。实际用户布局里曾有 6 个：
 * 侧栏底部两个（quick-prompts-panel / plan-panel）、右列包装链里四个 UUID 组。
 * 隐藏组既不渲染、也做不了拖放目标，纯属死重量；持久化与恢复各清一次。
 *
 * 清理范围刻意保守：
 *  · 只清 **hidden** 的空组 —— 折叠(collapsed)的空组可能是用户正要拖入的容器；
 *  · 不动 PINNED_GROUPS（系统锚点必须始终存在）；
 *  · 有标签的 hidden 组照旧保留（那是用户隐藏的面板）；
 *  · 清空的 split 递归移除，剩余子节点的 sizes 重新归一；
 *  · 标签内部布局同样清理；内部布局根若整棵被清空，保留原样（不让标签失去 layout）。
 *  · 标签内部浮窗（`tab.floats`，票 40）同样递归：内部浮窗自身是 hidden 空组（或整棵被清空）
 *    → 丢弃该 float；floats 被丢光 → 删 `floats` 字段（与 removeTabFloat 一致）。
 */
export function pruneEmptyGroups(node: LayoutNode): LayoutNode | null {
  if (node.type === "group") {
    if (node.tabs.length === 0 && (node.visibility || "expanded") === "hidden"
      && !PINNED_GROUPS.has(node.id)) {
      return null;
    }
    if (!node.tabs.some((t) => t.layout || t.floats?.length)) return node;
    let changed = false;
    const tabs = node.tabs.map((t) => {
      let out = t;
      if (t.layout) {
        const pruned = pruneEmptyGroups(t.layout);
        if (pruned !== null && pruned !== t.layout) {
          out = { ...out, layout: pruned };
          changed = true;
        }
      }
      if (t.floats?.length) {
        const floats: TabFloatingWindow[] = [];
        let floatsChanged = false;
        for (const fp of t.floats) {
          const pruned = pruneEmptyGroups(fp.group as LayoutNode);
          // 内部浮窗为空壳（null）或无任何标签（group 空 tabs / split 下全空）→ 丢弃该 float
          // （同 filterEphemeralTabInstance）。票 57：split 根也按 nodeHasAnyTab 判空。
          if (pruned === null || !nodeHasAnyTab(pruned)) {
            floatsChanged = true;
            continue;
          }
          if (pruned === fp.group) floats.push(fp);
          else {
            floatsChanged = true;
            floats.push({ ...fp, group: pruned as WindowTabGroup });
          }
        }
        if (floatsChanged) {
          changed = true;
          if (floats.length) {
            out = { ...out, floats };
          } else {
            // 删光 → 把键去掉，不留 undefined（与 removeTabFloat 一致）
            const { floats: _drop, ...rest } = out;
            void _drop;
            out = rest;
          }
        }
      }
      return out;
    });
    return changed ? { ...node, tabs } : node;
  }
  let changed = false;
  const children: LayoutNode[] = [];
  const sizes: number[] = [];
  node.children.forEach((c, i) => {
    const pruned = pruneEmptyGroups(c);
    if (pruned === null) { changed = true; return; }
    if (pruned !== c) changed = true;
    children.push(pruned);
    sizes.push(node.sizes[i] ?? 0);
  });
  if (children.length === 0) return null;
  if (!changed) return node;
  return { ...node, children, sizes: sanitizeSizes(sizes, children.length) };
}

// ── 布局持久化格式的版本与迁移链 ──
//
// 为什么需要：布局数据存在用户设置里，**跟着用户跨版本走**。改结构时如果不
// 能识别「这是哪一版的数据」，就只能到处堆字段级兼容（typeof data.icon ===
// "string"、minimized === true …），既无法整体验证，也看不出还有哪些旧形态。
//
// 规则：
//   · 当前版本 = LAYOUT_SCHEMA_VERSION
//   · 每次**改持久化结构**（不是改实现）就 +1，并在 LAYOUT_MIGRATIONS 里加一条
//     key = 旧版本的迁移（把该版本数据升到 key+1）
//   · 无 version 字段 = v0（2026-12-03 之前的数据）
//   · 数据版本比当前新（用户降级）→ 尽力按当前逻辑解析并记日志，不直接丢弃

/**
 * 迁移链 —— key 是**源版本**，value 把数据从 key 升到 key+1。
 *
 * 迁移必须是纯函数且幂等（同一份数据跑两次结果相同）。
 */
const LAYOUT_MIGRATIONS: Record<number, (data: any) => any> = {
  // v0 → v1：只是打上版本戳。v0 与 v1 的结构相同 —— 这一条存在的意义是
  // 建立链条，让**下一次**结构变更有一个明确的挂载点。
  0: (data) => ({ ...data, version: 1 }),
  // v1 → v2：**恒等迁移**（只打版本戳）。v2 的唯一新能力是标签可选自带 `layout`，
  // 该字段缺失即单面板 —— 存量 v1 数据本来就没有它，结构无需改动。旧版 GUI
  // 读到 v2 数据会走「尽力解析」，忽略不认识的 `layout`，靠镜像的 panelId 渲染。
  1: (data) => ({ ...data, version: 2 }),
};

/** 读取数据版本；非法值一律当作 v0（最老格式），宁可多跑一次迁移也不误判。 */
function readLayoutVersion(data: any): number {
  const v = data?.version;
  return typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : 0;
}

/**
 * 把任意版本的布局数据升到当前版本。
 *
 * 返回 `{ data, from, ok }`：
 *   · ok=false 且 data=null —— 数据本身不可用，调用方回退默认布局
 *   · ok=false 且 data 非空 —— 数据比当前版本新（降级场景），尽力解析
 */
/**
 * 沿迁移链把数据从 `from` 升到 `to`。
 *
 * **把链作为参数**而不是直接读模块常量：迁移链断裂（缺一项）是必须能测的
 * 失败路径，而真实的链永远是完整的 —— 不给它一个注入口就只能靠人眼看。
 */
export function runLayoutMigrations(
  data: any,
  from: number,
  to: number,
  chain: Record<number, (data: any) => any>,
): { data: any; ok: boolean } {
  let cur = data;
  let v = from;
  while (v < to) {
    const migrate = chain[v];
    if (!migrate) {
      // 迁移链断了：宁可回到默认布局，也不要把半懂不懂的数据灌进界面
      console.warn(`[layout] no migration from v${v}; falling back to default layout`);
      return { data: null, ok: false };
    }
    cur = migrate(cur);
    v += 1;
  }
  return { data: cur, ok: true };
}

export function migrateLayoutData(raw: any): { data: any; from: number; ok: boolean } {
  if (!raw || typeof raw !== "object") return { data: null, from: 0, ok: false };

  const from = readLayoutVersion(raw);
  if (from > LAYOUT_SCHEMA_VERSION) {
    // 用户装回了旧版 GUI，数据却来自新版。按当前逻辑尽力解析（我们的改动一直
    // 是增量字段），但这已经超出「我们知道的格式」——记日志便于排查。
    console.warn(
      `[layout] data version ${from} is newer than supported ${LAYOUT_SCHEMA_VERSION}; parsing best-effort`,
    );
    return { data: raw, from, ok: false };
  }

  const { data, ok } = runLayoutMigrations(raw, from, LAYOUT_SCHEMA_VERSION, LAYOUT_MIGRATIONS);
  return { data, from, ok };
}

// ── Deserialization (IconSpec passes through; legacy data without icon falls back to registry) ──

function deserializeTab(data: any): TabInstance {
  // 只有字符串才是有效图标说明符（内置键或 `svg:`）；旧版遗留数据把 icon 存成了
  // ReactNode 对象（truthy 但非法），必须丢弃回退 registry
  const iconKey = (typeof data.icon === "string" ? data.icon as IconSpec : undefined) ?? getPanel(data.panelId)?.icon;
  const children = Array.isArray(data.children)
    ? data.children.filter((c: any) => c && typeof c === "object").map(deserializeTab)
    : undefined;
  return {
    id: data.id,
    panelId: data.panelId,
    ...(data.viewId ? { viewId: data.viewId } : {}),
    // 与上面的 icon 同一条规则：只认字符串（内置键或 `svg:`），
    // 非法值丢弃 —— 让镜像回到自动跟随，而不是卡在一个渲染不出来的图标上
    ...(typeof data.iconOverride === "string" ? { iconOverride: data.iconOverride as IconSpec } : {}),
    ...(typeof data.titleSource === "string" && data.titleSource ? { titleSource: data.titleSource } : {}),
    title: data.title,
    ...(iconKey ? { icon: iconKey } : {}),
    ...(children ? { children } : {}),
    ...(data.activeChildId ? { activeChildId: data.activeChildId } : {}),
    ...deserializeTabLayout(data, children),
    ...deserializeTabFloats(data),
  };
}

/**
 * 标签内部浮窗的反序列化。形状非法（缺 group / 非对象）的单个浮窗丢弃并 warn，
 * 不影响同标签的其它浮窗与布局本身。
 */
function deserializeTabFloats(data: any): { floats?: TabFloatingWindow[] } {
  const raw = data.floats;
  if (!Array.isArray(raw) || raw.length === 0) return {};
  const out: TabFloatingWindow[] = [];
  for (const fp of raw) {
    if (!fp || typeof fp !== "object" || !fp.group) continue;
    const group = deserializeNode(fp.group);
    // 票 58：float.group 兼容 split 根（与 serializeNode / pruneEmptyGroups / filterEphemeralTabInstance
    // 的契约一致）。group / split 根都接受，空 group / 空 split 才丢。
    if (!nodeHasAnyTab(group)) continue;
    out.push({
      type: "floating", id: fp.id,
      x: Number.isFinite(fp.x) ? fp.x : 40,
      y: Number.isFinite(fp.y) ? fp.y : 40,
      width: Number.isFinite(fp.width) && fp.width > 0 ? fp.width : 420,
      height: Number.isFinite(fp.height) && fp.height > 0 ? fp.height : 320,
      zIndex: Number.isFinite(fp.zIndex) ? fp.zIndex : 10,
      ...(fp.chrome ? { chrome: fp.chrome } : {}),
      ...(fp.minimized === true ? { minimized: true as const } : {}),
      ...(fp.edge === "left" || fp.edge === "right" || fp.edge === "top" || fp.edge === "bottom"
        ? { edge: fp.edge as EdgeSide } : {}),
      ...(fp.pinned === true ? { pinned: true as const } : {}),
      // 类型面仍写 WindowTabGroup（票 58 Out of Scope：不改类型），值可能是 split 根
      group: group as WindowTabGroup,
    });
  }
  return out.length ? { floats: out } : {};
}

/**
 * 标签自带布局（`TabInstance.layout`）的反序列化，含两条守门：
 *
 *  · **互斥**：复合标签（children）与 layout 不能同时存在 —— 丢弃 layout 并 warn。
 *  · **形状**：不是合法节点（非对象 / 缺 tree 结构 / split 无子节点 / group 无 tabs）
 *    一律丢弃，回退单面板 —— 坏数据不该让界面崩。
 *
 * 返回可展开片段：要么 `{ layout }`，要么 `{}`。
 */
function deserializeTabLayout(data: any, children: TabInstance[] | undefined): { layout?: LayoutNode } {
  const raw = data.layout;
  if (raw === undefined || raw === null) return {};
  if (children?.length) {
    console.warn(`[layout] tab ${data.id} has both children and layout; dropping layout (mutually exclusive)`);
    return {};
  }
  if (!isLayoutNodeShape(raw)) {
    console.warn(`[layout] tab ${data.id} has malformed layout; falling back to single panel`);
    return {};
  }
  return { layout: deserializeNode(raw) };
}

/** 结构合法性：split 至少一个孩子、group 有 tabs 数组。其余交给 deserializeNode 兜底。 */
function isLayoutNodeShape(raw: any): boolean {
  if (!raw || typeof raw !== "object") return false;
  if (raw.type === "split") return Array.isArray(raw.children) && raw.children.length > 0;
  if (raw.type === "group") return Array.isArray(raw.tabs);
  return false;
}

/**
 * 把持久化的 sizes 修正成「与 children 等长、全为有限数、和为 100」。
 *
 * 旧数据/损坏数据里 sizes 可能短于 children、含字符串或 NaN —— 这些值会直接
 * 变成渲染时的 `flex: 0 1 NaN%`（浏览器忽略该声明），表现为整列塌成 0 宽。
 * 宁可回退成等分，也不要把坏数据带进界面。
 */
function sanitizeSizes(raw: unknown, n: number): number[] {
  const arr = Array.isArray(raw) ? raw : [];
  const nums = arr.slice(0, n).map((v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0));
  while (nums.length < n) nums.push(0);
  const sum = nums.reduce((a, b) => a + b, 0);
  if (sum <= 0) return nums.map(() => 100 / Math.max(1, n));
  return nums.map((v) => (v / sum) * 100);
}

function deserializeNode(data: any): LayoutNode {
  if (data.type === "split") {
    const children = Array.isArray(data.children)
      ? data.children.filter((c: any) => c && typeof c === "object").map(deserializeNode)
      : [];
    return {
      type: "split", id: data.id, direction: data.direction === "vertical" ? "vertical" : "horizontal",
      children,
      sizes: sanitizeSizes(data.sizes, children.length),
      // 必须与 serializeNode 对称 —— 否则 activity 侧边栏折叠（连带收起的包装列是
      // split）重启后整列变回展开：只剩 48px 图标条 + 一大片空白（用户实测）。
      ...(data.visibility ? { visibility: data.visibility } : {}),
    };
  }
  return {
    type: "group", id: data.id,
    // 畸形持久化数据：`tabs` 可能不是数组（null/字符串/缺字段）→ 按空组处理，
    // 而不是让 `.map` 抛错把整份用户布局带走（restoreLayout 一抛就回退默认布局）
    tabs: Array.isArray(data.tabs)
      ? data.tabs.filter((t: any) => t && typeof t === "object").map(deserializeTab)
      : [],
    activeTabId: data.activeTabId,
    ...(data.tabStyle ? { tabStyle: data.tabStyle } : {}),
    ...(data.visibility ? { visibility: data.visibility } : {}),
    // 只认严格的 true —— 旧数据没有该字段，垃圾值不该改变默认的省空间行为
    ...(data.alwaysShowTabBar === true ? { alwaysShowTabBar: true as const } : {}),
    ...(data.hoverExpand === true ? { hoverExpand: true as const } : {}),
    ...(data.autoExpandOnUpdate === true ? { autoExpandOnUpdate: true as const } : {}),
  };
}

function deserializeFloating(data: any): FloatingWindow | null {
  // 畸形条目（null / 非对象 / 缺 group）直接丢弃，单个坏条目不能把整份布局带走
  if (!data || typeof data !== "object" || !data.group || typeof data.group !== "object") return null;
  const group = deserializeNode(data.group);
  if (group.type !== "group") return null; // corrupted data — skip
  return {
    type: "floating", id: data.id,
    x: data.x, y: data.y, width: data.width, height: data.height,
    // 畸形 zIndex（"bad" / null / undefined / NaN）→ 回退 10，与 deserializeTabFloats 一致。
    // 不校验的话 restoreLayout 的 `Math.max(1000, ...floatingPanels.map(f => f.zIndex))`
    // 会变 NaN，之后所有新浮窗 zIndex 全是 NaN、层叠次序从此全乱。
    zIndex: Number.isFinite(data.zIndex) ? data.zIndex : 10,
    // 老数据无该字段 → undefined → resolveChrome 视作全 true（传统浮窗）。
    // 形状不校验：resolveChrome 用 `!== false` 判定，垃圾值安全降级为传统形态。
    ...(data.chrome ? { chrome: data.chrome } : {}),
    // 只认严格的 true —— 老数据没有这个字段，垃圾值不该让面板凭空消失
    ...(data.minimized === true ? { minimized: true as const } : {}),
    ...(data.edge === "left" || data.edge === "right" || data.edge === "top" || data.edge === "bottom"
      ? { edge: data.edge as EdgeSide } : {}),
    ...(data.pinned === true ? { pinned: true as const } : {}),
    group,
  };
}

function deserializeTauriWindow(data: any): TauriWindow | null {
  if (!data || typeof data !== "object" || !data.group || typeof data.group !== "object") return null;
  const group = deserializeNode(data.group);
  if (group.type !== "group") return null;
  return { type: "tauri", id: data.id, label: data.label, x: data.x, y: data.y, width: data.width, height: data.height, group };
}

/**
 * 原生窗口快照（crossWindowBus topic `layout.tauriWindows` 的 payload）→ TauriWindow[]。
 *
 * payload 形状 = `serializeLayout().tauriWindows`（`serializeTauriWindow` 的数组）。
 * 单个畸形条目丢弃（不抛）。子窗口（FloatingApp）收到后按 label 找自己的 group。
 */
export function parseTauriWindowSnapshot(raw: any): TauriWindow[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map(deserializeTauriWindow)
    .filter((tw: any): tw is TauriWindow => tw !== null && !tw.group?.tabs?.some(isEphemeralTab));
}

/**
 * 单个 tauri 窗口组的反序列化（等价 deserializeNode(data.group) 且校验 type === "group"）。
 * data 是 serializeTauriWindow 的形状（`{ type:"tauri", label, group: {...} }`）。
 */
export function deserializeTauriWindowGroup(data: any): TabGroup | null {
  if (!data || typeof data !== "object" || !data.group || typeof data.group !== "object") return null;
  const group = deserializeNode(data.group);
  if (group.type !== "group") return null;
  return group;
}

/** 与 serializeLayout 的 isEphemeral 语义一致 — 复合组 tab(panelId="") 的 getPanel 为 undefined，不算 ephemeral */
function isEphemeralTab(t: any): boolean {
  return getPanel(t?.panelId)?.userManaged === false;
}

export function deserializeLayout(raw: any): {
  version: number;
  tree: LayoutNode;
  floatingPanels: FloatingWindow[];
  tauriWindows: TauriWindow[];
} {
  // 先升到当前版本；数据不可用（或迁移链断裂）→ 返回默认布局结构，
  // 让调用方至少有一个可用的界面，而不是抛错黑屏。
  const migrated = migrateLayoutData(raw);
  const data = migrated.data;
  if (!data || !data.tree) {
    return { version: LAYOUT_SCHEMA_VERSION, tree: createDefaultTree(), floatingPanels: [], tauriWindows: [] };
  }
  return {
    // 回显当前版本：serializeLayout 写什么、deserializeLayout 就回什么（对称）
    version: LAYOUT_SCHEMA_VERSION,
    tree: deserializeNode(data.tree),
    floatingPanels: (Array.isArray(data.floatingPanels) ? data.floatingPanels : [])
      .map(deserializeFloating)
      .filter((fp: any) => fp && !fp.group?.tabs?.some(isEphemeralTab)) as FloatingWindow[],
    tauriWindows: (Array.isArray(data.tauriWindows) ? data.tauriWindows : [])
      .map(deserializeTauriWindow)
      .filter((tw: any) => tw && !tw.group?.tabs?.some(isEphemeralTab)) as TauriWindow[],
  };
}

/**
 * 一个面板的展示元信息：registry 优先，回退标签自身存的 title/icon。
 *
 * 镜像（`mirrorInnerMeta`）与解散（`dissolveTabLayout`）共用 —— 两处都要「把某个
 * 内层标签变成可展示的面板」，各写一份就会在 registry 缺失时给出不同结果。
 */
function panelMetaOf(tab: TabInstance): { panelId: string; title: string; icon?: IconSpec } {
  const def = getPanel(tab.panelId);
  return { panelId: tab.panelId, title: def?.title ?? tab.title, icon: tab.icon ?? def?.icon };
}

/**
 * 带布局标签的**展示**镜像：标题/图标跟随当前活动的内部面板。
 *
 * ⚠️ 刻意**不镜像 `panelId`**。镜像 panelId 会让外层标签与内层那个面板同 id，
 * 于是「按 panelId 找」时先命中外层（前序遍历）、永远进不到内层 ——
 * `findPanelLocation` 会退化成「找到外层标签就停」，激活内层组/标签的能力失效。
 *
 * 代价：降级到旧版本（忽略 layout）时，该标签渲染的是**原面板**而不是最近活动的
 * 内层面板。原面板本来也是合理内容，这个取舍明确写在 PRD 的「元信息镜像」里。
 *
 * `guessActiveInnerTab` 是启发式（见其注释）；这里只用它取标题与图标，精度要求低。
 */
/**
 * 带内部布局的标签，标题/图标该取谁的。
 *
 * **默认取标签自己的面板**（`titleSource` 缺省）。用户实测：把「计划」拖进
 * 「消息」标签的布局里，标签立刻改名成「计划」—— 但用户认的是「我打开的
 * 那个标签」，外层才是主体，内层只是它的内容之一。
 *
 * 想跟随内层就显式选：`"active"`（当前活动的内层面板）或某个内层标签 id。
 */
function mirrorInnerMeta(tab: TabInstance): { title: string; icon?: IconSpec } {
  const src = tab.titleSource;
  let picked: TabInstance | null = null;
  if (src === "active") {
    picked = tab.layout ? guessActiveInnerTab(tab.layout) : null;
  } else if (src) {
    picked = tab.layout ? findInnerTabById(tab.layout, src) : null;
  }
  if (picked) {
    const m = panelMetaOf(picked);
    return { title: m.title, icon: tab.iconOverride ?? m.icon };
  }
  // 缺省 / 指定的内层标签已不存在 → 回到「自己的面板」
  const def = getPanel(tab.panelId);
  return {
    title: def?.title ?? tab.title,
    icon: tab.iconOverride ?? def?.icon ?? tab.icon,
  };
}

/** 在内部布局里按 id 找标签（含复合子标签的第一层）。 */
function findInnerTabById(node: LayoutNode | undefined, tabId: string): TabInstance | null {
  if (!node) return null;
  if (node.type === "group") {
    return node.tabs.find((t) => t.id === tabId) ?? null;
  }
  for (const c of node.children) {
    const f = findInnerTabById(c, tabId);
    if (f) return f;
  }
  return null;
}

/** Walk the layout tree and restore titles from panel registry (persisted titles are stale after i18n/code updates) */
function refreshTitles(node: LayoutNode): LayoutNode {
  if (node.type === "group") {
    const tabs = node.tabs.map((t) => {
      // 先刷新复合 tab 的 children — 旧持久化数据(合并面板时)把硬编码英文标题存进了
      // children,不刷新会一直在 bar 上显示英文；icon 同理（旧值/已弃用键）也要
      // 按 registry 优先刷新 —— 与 deserializeTab 对单标签的规则一致。
      const children = t.children?.map((c) => {
        const cp = getPanel(c.panelId);
        const cTitle = cp?.title ?? c.title;
        const cIcon = cp?.icon ?? c.icon;
        if (cTitle === c.title && cIcon === c.icon) return c;
        return { ...c, title: cTitle, ...(cIcon ? { icon: cIcon } : {}) };
      });
      // 复合 tab 本身无 panel 定义，标题跟随活跃子面板（已刷新）；普通 tab 从 registry 取。
      // 判据用 activeChildOf（与渲染/序列化同一套），不各写一份 children 查找。
      const activeChild = children?.length ? activeChildOf({ ...t, children }) : undefined;
      const title = activeChild?.title ?? getPanel(t.panelId)?.title ?? t.title;
      // 标签自带布局：内部标题同样刷新
      const layout = t.layout ? refreshTitles(t.layout) : undefined;
      // 标签内部浮窗（票 39）：每个 fp.group 的标题同样刷新；引用没变的保留原 fp
      let floats: TabFloatingWindow[] | undefined;
      let floatsChanged = false;
      if (t.floats?.length) {
        floats = t.floats.map((fp) => {
          const g = refreshTitles(fp.group as LayoutNode);
          if (g === fp.group) return fp;
          floatsChanged = true;
          return { ...fp, group: g as unknown as WindowTabGroup };
        });
      }
      if (layout && !children) {
        // 带布局的标签：title/icon 跟随当前活动的内部面板（panelId 不动，理由见 mirrorInnerMeta）。
        // 已经一致时返回原对象 —— refreshTitles 应幂等，避免每次刷新都造新引用。
        const m = mirrorInnerMeta({ ...t, layout });
        if (m.title === title && m.icon === t.icon && layout === t.layout && !floatsChanged) {
          return t;
        }
        return {
          ...t,
          title: m.title,
          icon: m.icon,
          layout,
          ...(floats ? { floats } : {}),
        };
      }
      // 幂等：title / children / layout / floats 全都没变 → 返回原对象，不造新引用
      if (
        title === t.title &&
        (children === undefined ? t.children === undefined : !!t.children && children.every((c, i) => c === t.children![i])) &&
        layout === t.layout &&
        !floatsChanged
      ) {
        return t;
      }
      return {
        ...t,
        title,
        ...(children ? { children } : {}),
        ...(layout ? { layout } : {}),
        ...(floats ? { floats } : {}),
      };
    });
    // 幂等：全部 tab 引用没变 → 返回原节点，不造新引用
    if (tabs.every((t, i) => t === node.tabs[i])) return node;
    return { ...node, tabs };
  }
  // SplitNode — 幂等：children 引用全没变 → 返回原节点
  const children = node.children.map(refreshTitles);
  if (children.every((c, i) => c === node.children[i])) return node;
  return { ...node, children };
}

/** Atomic restore on startup — applies layout + floatingPanels, skips save */
export function restoreLayout(data: any) {
  _skipSave = true;
  const restored = deserializeLayout(data);
  // 对账历史数据：旧版本持久化丢过包装列的 collapsed（见 normalizeActivityWrappers），
  // 恢复出来的「展开列 + 折叠活动栏组」必须当 corrective 修掉，否则左侧一片空白。
  // 同时清掉历史遗留的「隐藏空组」空壳（见 pruneEmptyGroups）。
  tree = normalizeActivityWrappers(
    refreshTitles(pruneEmptyGroups(restored.tree) ?? createDefaultTree()),
  );
  // 浮窗 / 原生窗口同样先做组级 ephemeral 过滤（票 52，旧数据自愈）再 prune（票 53，整组空壳 → 丢条目）
  floatingPanels = restored.floatingPanels
    .map((fp) => ({ fp, group: cleanRootGroup(fp.group) }))
    .filter((e): e is { fp: FloatingWindow; group: TabGroup } => e.group !== null)
    .map(({ fp, group }) => ({
      ...fp,
      // 票 61：与主树同样的包装列对账 —— 浮窗里「折叠活动栏组 + 展开包装列」也要修成列 collapsed
      group: normalizeActivityWrappers(refreshTitles(group) as LayoutNode) as TabGroup,
    }));
  // 替换前先记下旧窗口的 label：替换后「旧有、新无」的原生窗口要关掉，
  // 否则切工作区（WORKSPACE_BOUND → restoreLayout）后旧窗留在屏幕上成为僵尸窗口（票 25）。
  // 用 Set 去重（同一 label 理论上只出现一次，但防重复调用 closer）。
  const prevLabels = new Set(tauriWindows.map((tw) => tw.label));
  tauriWindows = restored.tauriWindows
    .map((tw) => ({ tw, group: cleanRootGroup(tw.group) }))
    .filter((e): e is { tw: TauriWindow; group: TabGroup } => e.group !== null)
    .map(({ tw, group }) => ({
      ...tw,
      // 票 61：原生窗口同样对账（与 applyVisibility 的三根逐个 normalize 对齐）
      group: normalizeActivityWrappers(refreshTitles(group) as LayoutNode) as TabGroup,
    }));
  // 再防御一次 Number.isFinite：deserializeFloating 已兜底，但浮窗数组里混进非数值
  // zIndex（或将来有别的入口绕过 deserializeFloating）时也不能让计数器变 NaN。
  _floatingZCounter = Math.max(1000, ...restored.floatingPanels.map((f) => Number.isFinite(f.zIndex) ? f.zIndex : 10)) + 1;
  windowBus.emit(Events.LAYOUT_TREE_CHANGED, { tree }, { sticky: true });
  windowBus.emit(Events.LAYOUT_FLOATING_CHANGED, { floatingPanels: [...floatingPanels] }, { sticky: true });
  setTimeout(() => { _skipSave = false; }, 100);

  // Restore Tauri native windows.
  // 去重规则必须与 createTauriWindowFromTab 一致（否则重启后窗口数量会变少）：
  //   · desktop-item-view：可多窗并存（每个桌面项一个窗口、label 各不相同）→ 不按 panelId 去重；
  //   · 复合标签（panelId === ""）：一个窗口里装着复合组，panelId 不能当身份 → 不按 panelId 去重；
  //   · 其它普通面板：同一 panelId 只保留第一个（与 createTauriWindowFromTab 的替换语义对齐）；
  //   · 同一 label：只保留一条（Tauri 里同一 webview label 本来就建不出两个窗口）。
  const seenPanels = new Set<string>();
  const seenLabels = new Set<string>();
  tauriWindows = tauriWindows.filter((tw) => {
    if (!tw.label || seenLabels.has(tw.label)) return false;
    seenLabels.add(tw.label);
    const pid = tw.group.tabs[0]?.panelId;
    // pid 为空 / 复合标签 / 桌面项窗口：不做 panelId 去重
    if (!pid || pid === "desktop-item-view") return true;
    if (seenPanels.has(pid)) return false;
    seenPanels.add(pid);
    return true;
  });
  // 关掉旧窗口里「不在新列表」的那些（票 25）。同 label 仍在 next 里的不关：
  // 启动时 App.tsx 与 WORKSPACE_BOUND 会各调一次 restoreLayout，第二次是同一批窗口，
  // 关了就会把刚建出来的窗关掉；首次启动 prevLabels 为空 → 什么都不关。
  const nextLabels = new Set(tauriWindows.map((tw) => tw.label));
  for (const label of prevLabels) {
    if (!nextLabels.has(label)) void closeNativeWindow(label);
  }
  // 票 56：非 Tauri 环境（`__TAURI_INTERNALS__` 不存在）没有原生窗口可建 →
  // 连动态 import / invoke 都不触发（否则 fire-and-forget 的 invoke 会在
  // happy-dom / node 测试里 reject 并打 console 噪声）。
  if (isTauriRuntime()) {
    for (const tw of tauriWindows) {
      const tab = tw.group.tabs[0];
      if (!tab) continue;
      import("@tauri-apps/api/core").then(({ invoke }) => {
        invoke("create_floating_window", { label: tw.label, panelId: tab.panelId, title: tab.title, width: tw.width, height: tw.height }).catch(() => {});
      }).catch(() => {});
    }
  }
}

/** Re-apply panel-registry titles to the CURRENT tree. The default layout is
 *  created at module load — before registerPanel() runs — so its tabs carry
 *  English panel ids (getPanel() not yet registered). Call once after panels are
 *  registered so even a layout-less workspace (default layout) shows localized
 *  titles. */
export function refreshAllTitles() {
  tree = refreshTitles(tree);
  windowBus.emit(Events.LAYOUT_TREE_CHANGED, { tree }, { sticky: true });
  // 票 99（Batch 54）：refreshTitles 本身已递归 tab.layout / tab.floats，restoreLayout 也刷过
  // 浮窗 / 原生窗口，但 App.tsx 在插件面板注册晚于恢复时调的这个入口此前只刷主树 →
  // 浮窗/原生窗口里的标签停在持久化旧标题。这里补刷，`!==` 才写回（幂等：不造新引用/不通知）。
  let floatingChanged = false;
  for (const fp of floatingPanels) {
    const g = refreshTitles(fp.group as LayoutNode);
    if (g !== (fp.group as unknown as LayoutNode)) { fp.group = g as unknown as WindowTabGroup; floatingChanged = true; }
  }
  let tauriChanged = false;
  for (const tw of tauriWindows) {
    const g = refreshTitles(tw.group as LayoutNode);
    if (g !== (tw.group as unknown as LayoutNode)) { tw.group = g as unknown as WindowTabGroup; tauriChanged = true; }
  }
  if (floatingChanged) notifyFloatingChange();
  if (tauriChanged) notifyTauriWindowsChange();
}

// ── Debounced auto-save flag (save I/O is in App.tsx hook) ──

let _skipSave = false;

export function setSkipSave(skip: boolean) {
  _skipSave = skip;
}

export function getSkipSave(): boolean {
  return _skipSave;
}

// ── 全局状态 ──

let tree: LayoutNode = createDefaultTree();

export function getTree(): LayoutNode {
  return tree;
}

export function setTree(newTree: LayoutNode) {
  tree = newTree;
  windowBus.emit(Events.LAYOUT_TREE_CHANGED, { tree }, { sticky: true });
}

// ── 悬浮面板状态 ──

let floatingPanels: FloatingWindow[] = [];
let _floatingZCounter = 1000;

function notifyFloatingChange() {
  windowBus.emit(Events.LAYOUT_FLOATING_CHANGED, { floatingPanels: [...floatingPanels] }, { sticky: true });
  windowBus.emit(Events.LAYOUT_TREE_CHANGED, { tree }, { sticky: true });
}

// ── 多根寻址（票 27）──
//
// 布局不止一棵树：主树 `tree` + 每个浮窗的 `fp.group` + 每个原生窗口的 `tw.group`。
// 浮窗/原生窗口里的标签自带内部布局（`tab.layout`）时，内层组也必须是「可寻址」的 ——
// 早先 mapGroup / mapTree / findGroup 等只搜 `tree`，对浮窗/原生窗口里的 id 全是 no-op。
//
// 规则：
//  · 纯函数 `findGroup(root, id)` / `findSplit(root, id)` / `mapTree(root, fn)` /
//    `mapGroup(root, id, fn)` 保持原签名与语义（只处理传入 root）—— 调用方显式传 root 时
//    行为不变（isRightmostColumn / findCollapsibleWrapper 等带 root 语义的纯函数仍只算传入 root）。
//  · 按 id 的导出 API 走「找所属根 → 改那棵根 → 写回 → 通知」这套收口（见 mapGroupAcrossRoots /
//    mapTreeAcrossRoots / mutateAcrossRoots）。
//  · 通知按根区分：主树 → LAYOUT_TREE_CHANGED；浮窗 → notifyFloatingChange()；
//    原生窗口 → notifyTauriWindowsChange()。

type LayoutRootKind = "tree" | "floating" | "tauri";

/** 所有布局根（主树 + 各浮窗组 + 各原生窗口组）。WindowTabGroup 结构上即 TabGroup。 */
function allLayoutRoots(): LayoutNode[] {
  return [
    tree,
    ...floatingPanels.map((fp) => fp.group as LayoutNode),
    ...tauriWindows.map((tw) => tw.group as LayoutNode),
  ];
}

/** 某个组/标签节点 id 属于哪个根（`isGroup=true` 只认 group，`false` 只认 split；不传 = 任一）。 */
function rootKindOfId(id: string): LayoutRootKind | null {
  if (findGroup(tree, id)) return "tree";
  for (const fp of floatingPanels) if (findGroup(fp.group as LayoutNode, id)) return "floating";
  for (const tw of tauriWindows) if (findGroup(tw.group as LayoutNode, id)) return "tauri";
  // 不是 group → 可能是 split（id 跨根唯一，顺序保持 tree → floating → tauri）
  if (findSplit(tree, id)) return "tree";
  for (const fp of floatingPanels) if (findSplit(fp.group as LayoutNode, id)) return "floating";
  for (const tw of tauriWindows) if (findSplit(tw.group as LayoutNode, id)) return "tauri";
  return null;
}

/**
 * across-roots 版的 findGroup：在所有根中找组。
 * 纯函数 `findGroup(root, id)` 保留签名与语义（只处理传入 root）。
 */
export function findGroupAnyRoot(groupId: string): TabGroup | null {
  for (const root of allLayoutRoots()) {
    const g = findGroup(root, groupId);
    if (g) return g;
  }
  return null;
}

/** across-roots 版的 mapGroup + 内部组外层标题同步：改到所属根（树 / 浮窗 / 原生窗口）并通知。 */
function changeGroupAcrossRoots(groupId: string, fn: (g: TabGroup) => LayoutNode): boolean {
  const kind = rootKindOfId(groupId);
  if (!kind) return false;
  if (kind === "tree") {
    setTree(withSyncedOwnerTitle(mapGroup(tree, groupId, fn), groupId));
    return true;
  }
  if (kind === "floating") {
    const fp = floatingPanels.find((f) => findGroup(f.group as LayoutNode, groupId));
    if (!fp) return false;
    fp.group = withSyncedOwnerTitle(mapGroup(fp.group as LayoutNode, groupId, fn), groupId) as WindowTabGroup;
    notifyFloatingChange();
    return true;
  }
  const tw = tauriWindows.find((w) => findGroup(w.group as LayoutNode, groupId));
  if (!tw) return false;
  tw.group = withSyncedOwnerTitle(mapGroup(tw.group as LayoutNode, groupId, fn), groupId) as WindowTabGroup;
  notifyTauriWindowsChange();
  return true;
}

/**
 * across-roots 版的 findSplit：在所有根中找 split（含各根 tab.layout 里的 split）。
 * 纯函数 `findSplit(root, id)` 保留签名与语义（只处理传入 root）。
 */
export function findSplitAnyRoot(splitId: string): SplitNode | null {
  for (const root of allLayoutRoots()) {
    const s = findSplit(root, splitId);
    if (s) return s;
  }
  return null;
}

/** across-roots 版的 findParentSplit：返回父 split 与目标在它 children 里的下标。 */
export function findParentSplitAnyRoot(targetId: string): { split: SplitNode; index: number } | null {
  for (const root of allLayoutRoots()) {
    const p = findParentSplit(root, targetId);
    if (p) return p;
  }
  return null;
}

/**
 * across-roots 版的 mapGroup：按 groupId 找到所属根 → 只改那棵根 → 写回并通知。
 * 找不到任何根含该组 → 原样返回（调用方不要触发通知，避免无谓事件）。
 * 返回是否发生了写回。
 *
 * 票 91（Batch 46）：与 `changeGroupAcrossRoots` 对齐 —— 三个分支的写回都套
 * `withSyncedOwnerTitle(..., groupId)`。经本函数改内层组的操作（removeTab / addTab /
 * mergeIntoTab / removeChildFromCompound …）在活动内层标签变化后，外层宿主标签
 * （`titleSource: "active"` / 指定内层 id）的 title/icon 才会镜像；不套就停在旧值。
 * （`withSyncedOwnerTitle` 内部调的是 `mapGroup` 不是本函数，不会递归。）
 */
function mapGroupAcrossRoots(groupId: string, fn: (g: TabGroup) => LayoutNode): boolean {
  const kind = rootKindOfId(groupId);
  if (!kind) return false;
  if (kind === "tree") {
    if (!findGroup(tree, groupId)) return false;
    setTree(withSyncedOwnerTitle(mapGroup(tree, groupId, fn), groupId));
    return true;
  }
  if (kind === "floating") {
    const fp = floatingPanels.find((f) => findGroup(f.group as LayoutNode, groupId));
    if (!fp) return false;
    fp.group = withSyncedOwnerTitle(mapGroup(fp.group as LayoutNode, groupId, fn), groupId) as WindowTabGroup;
    notifyFloatingChange();
    return true;
  }
  const tw = tauriWindows.find((w) => findGroup(w.group as LayoutNode, groupId));
  if (!tw) return false;
  tw.group = withSyncedOwnerTitle(mapGroup(tw.group as LayoutNode, groupId, fn), groupId) as WindowTabGroup;
  notifyTauriWindowsChange();
  return true;
}

/**
 * across-roots 版的 mapTree：改所有根里 id 匹配的节点。
 * 统一收口 `setNodeVisibility`（split 级）与 `updateSizes`（split 级）这类「多根都要搜」的写。
 * 只对真的改了某棵根的调用写回/通知。返回是否发生了写回。
 */
function mapTreeAcrossRoots(fn: (node: LayoutNode) => LayoutNode): boolean {
  let treeChanged = false;
  let floatingChanged = false;
  let tauriChanged = false;
  const treeNext = mapTree(tree, fn);
  if (treeNext !== tree) { tree = treeNext; treeChanged = true; }
  for (const fp of floatingPanels) {
    const next = mapTree(fp.group as LayoutNode, fn);
    if (next !== (fp.group as LayoutNode)) { fp.group = next as WindowTabGroup; floatingChanged = true; }
  }
  for (const tw of tauriWindows) {
    const next = mapTree(tw.group as LayoutNode, fn);
    if (next !== (tw.group as LayoutNode)) { tw.group = next as WindowTabGroup; tauriChanged = true; }
  }
  if (treeChanged) windowBus.emit(Events.LAYOUT_TREE_CHANGED, { tree }, { sticky: true });
  if (floatingChanged) notifyFloatingChange();
  if (tauriChanged) notifyTauriWindowsChange();
  return treeChanged || floatingChanged || tauriChanged;
}

export function getFloatingPanels(): FloatingWindow[] {
  return floatingPanels;
}

/** 创建主窗口内的浮动面板。
 *  @param chrome 外壳配置；缺省 = 传统浮窗（标题栏 + 不透明 + 可缩放）。
 *                传 `{ titleBar: false, background: false }` 即无标题栏的透明浮层
 *                —— 此时拖动靠内容中标记 `data-float-drag` 的元素。 */
export function addFloatingPanel(
  group: WindowTabGroup,
  x: number, y: number, width: number, height: number,
  chrome?: FloatingChrome,
): string {
  const id = `float-${crypto.randomUUID()}`;
  floatingPanels.push({ type: "floating", id, group, x, y, width, height, zIndex: _floatingZCounter++, chrome });
  notifyFloatingChange();
  return id;
}

/** 更新单个全局浮窗的任意字段（贴边等需要整组更新的场景）。 */
export function updateFloatingPanel(id: string, patch: Partial<FloatingWindow>): void {
  const fp = floatingPanels.find((f) => f.id === id);
  if (!fp) return;
  Object.assign(fp, patch);
  // 清除字段（不是留 undefined）
  if ("edge" in patch && patch.edge === undefined) delete (fp as any).edge;
  if ("minimized" in patch && patch.minimized !== true) delete (fp as any).minimized;
  if ("chrome" in patch && patch.chrome === undefined) delete (fp as any).chrome;
  if ("pinned" in patch && patch.pinned !== true) delete (fp as any).pinned;
  notifyFloatingChange();
}

/** 更新外壳配置。传 undefined = 恢复传统浮窗（全部 true）。
 *  让「请求打开」幂等：反复 open-panel 同一面板，呈现代码终态一致。 */
export function updateFloatingChrome(id: string, chrome?: FloatingChrome) {
  const fp = floatingPanels.find((fp) => fp.id === id);
  if (!fp) return;
  if (chrome) fp.chrome = chrome;
  else delete fp.chrome;
  notifyFloatingChange();
}

export function removeFloatingPanel(id: string) {
  const idx = floatingPanels.findIndex((fp) => fp.id === id);
  if (idx === -1) {
    // 票 55（Batch 23）回退：`id` 可能是标签内部浮窗（`tab.floats`）的 id。
    // `FloatingPanelView` 以 `anchor="container"` 渲染时也走这个函数（关闭组 / 停靠收尾），
    // 找不到全局浮窗 → 按 internal float id 删掉那个内部浮窗（宿主与宿主 layout 不动）。
    const host = findTabFloatHost(id);
    if (host) removeTabFloat(host.groupId, host.tabId, id);
    return;
  }
  floatingPanels.splice(idx, 1);
  notifyFloatingChange();
}

/**
 * 最小化 / 还原浮窗。
 *
 * 只翻一个标记 —— **组件不卸载**（渲染层用 `display:none` 藏起来），
 * 所以 React state、iframe、滚动位置和正在写入的流式内容全都保留。
 * 还原是瞬时的，不会重新拉一遍数据。
 */
export function minimizeFloating(id: string) {
  const fp = floatingPanels.find((fp) => fp.id === id);
  if (!fp || fp.minimized) return;
  fp.minimized = true;
  notifyFloatingChange();
}

export function restoreFloating(id: string) {
  const fp = floatingPanels.find((fp) => fp.id === id);
  if (!fp || !fp.minimized) return;
  delete fp.minimized;
  // 还原即置顶：否则可能被别的窗口压在下面，看着像没还原
  fp.zIndex = _floatingZCounter++;
  notifyFloatingChange();
}

export function toggleMinimizeFloating(id: string) {
  const fp = floatingPanels.find((fp) => fp.id === id);
  if (!fp) return;
  if (fp.minimized) restoreFloating(id);
  else minimizeFloating(id);
}

/** 已最小化的浮窗（底部 Dock 用）。 */
export function getMinimizedFloatingPanels(): FloatingWindow[] {
  return floatingPanels.filter((fp) => fp.minimized);
}

export function updateFloatingPosition(id: string, x: number, y: number) {
  const fp = floatingPanels.find((fp) => fp.id === id);
  if (!fp) return;
  fp.x = x; fp.y = y;
  notifyFloatingChange(); // persist on drag end (called only on mouseup)
}

export function updateFloatingSize(id: string, width: number, height: number) {
  const fp = floatingPanels.find((fp) => fp.id === id);
  if (!fp) return;
  fp.width = width; fp.height = height;
  notifyFloatingChange();
}

export function bringFloatingToFront(id: string) {
  const fp = floatingPanels.find((fp) => fp.id === id);
  if (!fp) return;
  fp.zIndex = _floatingZCounter++;
  // 顺带还原：工具栏按钮 / 快捷方式打开一个**已最小化**的面板时，
  // 各调用点都是「存在就 bringFloatingToFront 然后 return」——
  // 不在这里还原的话，点了按钮什么都不会发生。
  const wasMinimized = fp.minimized === true;
  if (wasMinimized) delete fp.minimized;
  notifyFloatingChange();
}

export function addTabToFloating(floatingId: string, tab: TabInstance) {
  const fp = floatingPanels.find((fp) => fp.id === floatingId);
  if (!fp) return;
  fp.group.tabs.push(tab);
  fp.group.activeTabId = tab.id;
  notifyFloatingChange();
}

export function removeTabFromFloating(floatingId: string, tabId: string) {
  const fp = floatingPanels.find((fp) => fp.id === floatingId);
  if (!fp) {
    // 票 55（Batch 23）回退：`floatingId` 是标签内部浮窗（`tab.floats`）的 id。
    // 从 float.group 摘掉该标签；兼容 float.group 是 split 根（复用 `removeTabFromFloatGroup`）；
    // 摘空 → `removeTabFloat` 删掉整个内部浮窗（floats 键一并去掉，不留空数组）。
    const host = findTabFloatHost(floatingId);
    if (!host) return;
    let emptyFloat = false;
    mapTabFloatGroup(floatingId, (group) => {
      const res = removeTabFromFloatGroup(group, tabId);
      if (!res.changed) return null;
      // 摘空 → 标记待删（回调里不能直接 removeTabFloat：那是另一次 mapGroupAcrossRoots）
      if (res.node === null || !nodeHasAnyTab(res.node)) {
        emptyFloat = true;
        return group; // 原样返回 = 不改写；下面统一删
      }
      return res.node;
    });
    if (emptyFloat) removeTabFloat(host.groupId, host.tabId, floatingId);
    return;
  }
  const g = fp.group;
  const next = g.tabs.filter((t) => t.id !== tabId);
  const active = g.activeTabId === tabId ? (next[next.length - 1]?.id ?? null) : g.activeTabId;
  g.tabs = next;
  g.activeTabId = active;
  if (next.length === 0) { removeFloatingPanel(floatingId); return; }
  notifyFloatingChange();
}

/**
 * 标签内部浮窗（`tab.floats`）的回退写回（票 55 / Batch 23）。
 * 全局浮窗 store 函数找不到 `floatingPanels` 里的同 id 时，按 id 找内部浮窗宿主
 * `(groupId, tabId, float)`，把 `fn(float.group)` 的结果写回 `tab.floats[i].group`。
 * 找不到宿主或 fn 返回 null → no-op。`fn` 返回内容为 `TabGroup`（float.group 是
 * `WindowTabGroup`，但序列化允许 split 根，故也接受 `LayoutNode`）。
 */
function mapTabFloatGroup(
  floatId: string,
  fn: (group: LayoutNode) => LayoutNode | null,
): boolean {
  const host = findTabFloatHost(floatId);
  if (!host) return false;
  let changed = false;
  const ok = mapGroupAcrossRoots(host.groupId, (g) => ({
    ...g,
    tabs: g.tabs.map((t) => {
      if (t.id !== host.tabId || !t.floats?.some((f) => f.id === floatId)) return t;
      return {
        ...t,
        floats: t.floats.map((f) => {
          if (f.id !== floatId) return f;
          const next = fn(f.group as LayoutNode);
          if (!next || next === (f.group as LayoutNode)) return f;
          changed = true;
          return { ...f, group: next as WindowTabGroup };
        }),
      };
    }),
  }));
  return ok && changed;
}

/**
 * 只在 `root` 自己的组/分裂树里按 id 改组（不递归进 `tab.layout` / `tab.floats`）。
 * `mapGroup` 会递归进嵌套节点，在「待改的树本身也是 tab.floats 之一」时容易改错层
 * （Batch 23 实测：回调里调 `mapGroup(group, inner.id, ...)` 返回了外层宿主组）。
 */
function mapDirectGroup(root: LayoutNode, groupId: string, fn: (g: TabGroup) => TabGroup): LayoutNode {
  if (root.type === "group") return root.id === groupId ? fn(root) : root;
  return { ...root, children: root.children.map((c) => mapDirectGroup(c, groupId, fn)) };
}

/** 只在 `root` 自己的组/分裂树里找**含 tabId 的组**（不递归进 `tab.layout` / `tab.floats`）。 */
function findDirectGroupContainingTab(root: LayoutNode, tabId: string): TabGroup | null {
  if (root.type === "group") return root.tabs.some((t) => t.id === tabId) ? root : null;
  for (const c of root.children) {
    const g = findDirectGroupContainingTab(c, tabId);
    if (g) return g;
  }
  return null;
}

export function setActiveTabInFloating(floatingId: string, tabId: string) {
  const fp = floatingPanels.find((fp) => fp.id === floatingId);
  if (!fp) {
    // 票 55（Batch 23）回退：`floatingId` 是标签内部浮窗（`tab.floats`）的 id。
    // 把 float.group 里含该标签的组（通常就是 float.group 本身）的 activeTabId 设为 tabId。
    mapTabFloatGroup(floatingId, (group) => setActiveTabInGroup(group, tabId));
    return;
  }
  fp.group.activeTabId = tabId;
  notifyFloatingChange();
}

/**
 * 复合父标签里切活动子项（票 55 / Batch 23）：`FloatingPanelView` 的复合条 onClick 对
 * 全局浮窗是直接就地改 `pt.activeChildId`，对容器浮窗（`tab.floats`）原先没有写回路径。
 * 全局浮窗同样支持（找不到 → 按 `findTabFloatHost` 回退写 float.group）。
 */
export function setActiveChildInFloating(floatingId: string, parentTabId: string, childId: string) {
  const fp = floatingPanels.find((fp) => fp.id === floatingId);
  if (!fp) {
    mapTabFloatGroup(floatingId, (group) => {
      if (group.type === "group") {
        const parent = group.tabs.find((t) => t.id === parentTabId);
        if (!parent?.children?.some((c) => c.id === childId)) return null;
        return {
          ...group,
          tabs: group.tabs.map((t) => (t.id === parentTabId ? { ...t, activeChildId: childId } : t)),
        };
      }
      const direct = findDirectGroupContainingTab(group, parentTabId);
      const parent = direct?.tabs.find((t) => t.id === parentTabId);
      if (!direct || !parent?.children?.some((c) => c.id === childId)) return null;
      return mapDirectGroup(group, direct.id, (g) => ({
        ...g,
        tabs: g.tabs.map((t) => (t.id === parentTabId ? { ...t, activeChildId: childId } : t)),
      }));
    });
    return;
  }
  const parent = fp.group.tabs.find((t) => t.id === parentTabId);
  if (!parent?.children?.some((c) => c.id === childId)) return;
  parent.activeChildId = childId;
  notifyFloatingChange();
}

/**
 * 在 `group`（float.group，可能是 group 或 split 根）里把含 `tabId` 的组的
 * `activeTabId` 设为 `tabId`。不递归进 `tab.layout` / `tab.floats`（与
 * `removeTabFromFloatGroup` 的「只认 float.group 自己的标签」语义对齐）。
 * 找不到 → null。
 */
function setActiveTabInGroup(group: LayoutNode, tabId: string): LayoutNode | null {
  if (group.type === "group") {
    if (!group.tabs.some((t) => t.id === tabId)) return null;
    return { ...group, activeTabId: tabId };
  }
  let changed = false;
  const children = group.children.map((c) => {
    const next = setActiveTabInGroup(c, tabId);
    if (next) changed = true;
    return next ?? c;
  });
  if (!changed) return null;
  return { ...group, children };
}

/**
 * 从复合父 tab 中**摘掉**一个子项，剩 ≤1 个子面板时自动解散为剩余子面板。
 *
 * 三处（树内 `removeChildFromCompound` / 浮窗 `removeChildFromFloatingTab` /
 * 原生窗口 `closePanelLocation` 的 tauri 分支）的语义完全一致，只是容器不同
 * （树是 setTree 不可变更新；浮窗/原生窗口直接改对象）。这里抽成对象级辅助，
 * 三处共用以免再出现「一边回退 panelId 一边只清 children」的分叉。
 *
 * 返回是否真的改动了子项：`false` = 父 tab 不存在 / 没有 children / 找不到该 childId。
 * 调用方据此决定要不要通知变更。
 */
function removeChildFromCompoundTab(
  parentTab: TabInstance | undefined,
  childId: string,
): boolean {
  if (!parentTab?.children) return false;
  const removed = parentTab.children.find((c) => c.id === childId);
  if (!removed) return false;
  const remain = parentTab.children.filter((c) => c.id !== childId);
  if (remain.length <= 1) {
    // 剩 ≤1 个子面板 → 复合组自动解散：图标/标题回归剩余子面板本身
    // （没有剩余时退回被移除的子面板），而不是保留 compoundGroup(layers) 图标
    const last = remain[0] ?? removed;
    parentTab.panelId = last.panelId;
    parentTab.title = last.title;
    parentTab.icon = last.icon ?? "default";
    parentTab.children = undefined;
    parentTab.activeChildId = undefined;
    return true;
  }
  parentTab.children = remain;
  if (parentTab.activeChildId === childId) parentTab.activeChildId = remain[0]?.id ?? null;
  return true;
}

/** 从浮窗的复合父 tab 中移除一个子 tab，collapsing 逻辑与 removeChildFromCompound 一致 */
export function removeChildFromFloatingTab(floatingId: string, parentTabId: string, childId: string) {
  const fp = floatingPanels.find((fp) => fp.id === floatingId);
  if (!fp) {
    // 票 55（Batch 23）回退：`floatingId` 是标签内部浮窗（`tab.floats`）的 id。
    // 在 float.group 里找 `parentTabId` 的复合 tab → 复制后调 `removeChildFromCompoundTab`
    // （就地改，所以先浅拷贝 children 避免改到旧节点）→ 不可变写回。找不到 / 没 children → no-op。
    mapTabFloatGroup(floatingId, (group) => {
      if (group.type === "group") {
        const parentTab = group.tabs.find((t) => t.id === parentTabId);
        if (!parentTab?.children) return null;
        const next: TabInstance = {
          ...parentTab,
          children: parentTab.children.map((c) => ({ ...c })),
        };
        if (!removeChildFromCompoundTab(next, childId)) return null;
        return {
          ...group,
          tabs: group.tabs.map((t) => (t.id === parentTabId ? next : t)),
        };
      }
      const parentGroup = findDirectGroupContainingTab(group, parentTabId);
      const parentTab = parentGroup?.tabs.find((t) => t.id === parentTabId);
      if (!parentGroup || !parentTab?.children) return null;
      const next: TabInstance = {
        ...parentTab,
        children: parentTab.children.map((c) => ({ ...c })),
      };
      if (!removeChildFromCompoundTab(next, childId)) return null;
      return mapDirectGroup(group, parentGroup.id, (g) => ({
        ...g,
        tabs: g.tabs.map((t) => (t.id === parentTabId ? next : t)),
      }));
    });
    return;
  }
  const parentTab = fp.group.tabs.find((t) => t.id === parentTabId);
  if (!parentTab?.children) return;
  removeChildFromCompoundTab(parentTab, childId);
  notifyFloatingChange();
}

/** 从拖出的 tab 创建浮窗 — 由 executeDrop 在空区 drop 时调用 */
export function createFloatingFromTab(tab: TabInstance, preferredX?: number, preferredY?: number) {
  const tabClone: TabInstance = {
    ...tab,
    id: `tab-${tab.panelId}-${crypto.randomUUID().slice(0, 8)}`,
    icon: tab.icon ?? "default",
    children: tab.children ? tab.children.map((c) => ({ ...c })) : undefined,
  };
  const group: WindowTabGroup = {
    type: "group",
    id: `group-float-${crypto.randomUUID()}`,
    tabs: [tabClone],
    activeTabId: tabClone.id,
  };
  const x = preferredX ?? Math.max(50, (window.innerWidth - 600) / 2 + floatingPanels.length * 30);
  const y = preferredY ?? Math.max(50, (window.innerHeight - 400) / 2 + floatingPanels.length * 30);
  addFloatingPanel(group, x, y, 600, 400);
}

// ── Tauri 原生子窗口状态 ──

let tauriWindows: TauriWindow[] = [];

function notifyTauriWindowsChange() {
  // Reuse floating changed event — consumers that care about both can handle it
  windowBus.emit(Events.LAYOUT_FLOATING_CHANGED, {
    floatingPanels: [...floatingPanels],
    tauriWindows: [...tauriWindows],
  } as any, { sticky: true });
}

export function getTauriWindows(): TauriWindow[] {
  return tauriWindows;
}

/** Find the tauri window matching the current FloatingApp's webview label. */
export function getTauriWindowByLabel(label: string): TauriWindow | undefined {
  return tauriWindows.find((tw) => tw.label === label);
}

/** 是否处于 Tauri 运行时（判据与 `closeNativeWindowImpl` 一致）。
 *  票 56：非 Tauri 环境（happy-dom / node 测试、浏览器 dev）里没有原生窗口可建，
 *  调用 `@tauri-apps/api/core` 的 `invoke` 会抛 `Cannot read properties of undefined
 *  (reading 'invoke')`——被 catch 吞掉后仍会异步落一条「新窗口打开失败」status，
 *  污染后续用例的 status 断言（见 chatInputPanel.slashPanel.test.tsx 的既有 flake）。 */
function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && !!(window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
}

/** Create a Tauri native window from a tab and register it in the layout system.
 *  The CALLER is responsible for removing the tab from its source group/floating panel first.
 *  Returns the generated Tauri window label. */
export function createTauriWindowFromTab(tab: TabInstance): string {
  const customLabel = (tab as any)._customLabel as string | undefined;
  // Tauri window labels allow only [A-Za-z0-9-/:_.] — a URL-encoded Chinese
  // title would inject '%' and the build silently fails (see create_floating_window
  // FAILED in the Rust log). Drop the title from the label; the panelId slug +
  // timestamp is unique and always ASCII-safe.
  const label = customLabel || `float-${tab.panelId.replace(/[^A-Za-z0-9\-_:/]+/g, "-")}--${Date.now().toString(36)}`;
  const tabClone: TabInstance = {
    ...tab,
    id: `tab-${tab.panelId}-${crypto.randomUUID().slice(0, 8)}`,
    icon: tab.icon ?? "default",
    children: tab.children ? tab.children.map((c) => ({ ...c })) : undefined,
  };
  const group: WindowTabGroup = {
    type: "group",
    id: `group-${label}`,
    tabs: [tabClone],
    activeTabId: tabClone.id,
  };
  const tw: TauriWindow = {
    type: "tauri",
    id: crypto.randomUUID().slice(0, 8),
    label,
    x: 200, y: 100, width: 600, height: 400,
    group,
  };
  // Dedup: skip for desktop-item-view (multiple items can have separate windows)
  if (tab.panelId !== "desktop-item-view") {
    const existing = tauriWindows.find((tw) =>
      tw.group.tabs[0]?.panelId === tab.panelId
    );
    if (existing) {
      // 走 removeTauriWindow（splice + notify + best-effort 关旧 OS 窗口），
      // 不能直接 splice：只删注册项不关窗的话，旧原生窗口会留在屏幕上成为僵尸窗口
      // （注册表/持久化里只剩新的）。
      removeTauriWindow(existing.label);
    }
  }

  tauriWindows.push(tw);
  notifyTauriWindowsChange();

  // 票 56：非 Tauri 环境没有原生窗口可建 → 跳过动态 import / invoke，
  // 也不发「正在打开新窗口 / 新窗口打开失败」status（注册表条目照常写入）。
  if (isTauriRuntime()) {
    addStatusMessage(`正在打开新窗口：${tab.title}...`, "info");

    // Spawn the Tauri native window (async, fire-and-forget)
    import("@tauri-apps/api/core").then(({ invoke }) => {
      invoke("create_floating_window", { label, panelId: tab.panelId, title: tab.title, width: 600, height: 400 })
        .then(() => addStatusMessage(`新窗口已打开：${tab.title}`, "success"))
        .catch((e: unknown) => {
          console.error("[layoutStore] create_floating_window failed:", e);
          addStatusMessage(`新窗口打开失败：${e instanceof Error ? e.message : String(e)}`, "error");
        });
    }).catch((e: unknown) => {
      console.error("[layoutStore] failed to load Tauri invoke:", e);
    });
  }

  return label;
}

/** 关窗动作的可注入实现（测试可 replace 成 spy，验证真的去调了关窗）。 */
let _closeNativeWindowImpl: ((label: string) => Promise<void>) | null = null;

/** 生产用的关窗实现：Tauri 2 的 JS API。
 *  `WebviewWindow.getByLabel(label)` 返回 null（窗口已销毁 / 重启后尚未建出）→ no-op；
 *  非 Tauri 环境（`__TAURI_INTERNALS__` 不存在）直接返回，连动态 import 都不触发。 */
async function closeNativeWindowImpl(label: string): Promise<void> {
  // 非 Tauri 环境（浏览器 dev / 测试）：没有原生窗口可关，静默返回
  if (typeof window === "undefined" || !(window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__) {
    return;
  }
  try {
    const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
    const w = await WebviewWindow.getByLabel(label);
    await w?.close();
  } catch {
    // best-effort：窗口已销毁 / 权限不足 / import 失败都静默
  }
}

/** 替换关窗实现（仅测试用；传 null 还原）。 */
export function setNativeWindowCloserForTest(fn: ((label: string) => Promise<void>) | null) {
  _closeNativeWindowImpl = fn;
}

/** 唯一的关窗入口：按 label best-effort 关闭原生窗口。
 *  `removeTauriWindow` 与 `restoreLayout`（关掉不再存在的旧窗口）共用；
 *  实现可被 `setNativeWindowCloserForTest` 替换（测试 spy），失败一律静默。 */
export function closeNativeWindow(label: string): Promise<void> {
  const closer = _closeNativeWindowImpl ?? closeNativeWindowImpl;
  return closer(label).catch(() => {});
}

/** Remove a Tauri window from the registry, then best-effort close the native window. */
export function removeTauriWindow(label: string) {
  const idx = tauriWindows.findIndex((tw) => tw.label === label);
  if (idx === -1) return;
  tauriWindows.splice(idx, 1);
  notifyTauriWindowsChange();
  // 注册表移除后 best-effort 关掉 OS 窗口：不关的话原生子窗口会留在屏幕上成为
  // 僵尸窗口（注册表/持久化里已经没它了）。关窗失败一律静默 —— 窗口已销毁时
  // getByLabel 为 null，正是 floating-window-closed 回调触发 removeTauriWindow
  // 的路径，不能抛也不能递归（注册表里已无该 label，回调里 findIndex === -1 早退）。
  void closeNativeWindow(label);
}

// ── 工具函数：遍历树 ──

/**
 * 深度优先遍历：节点的孩子 = split 的 children ∪ group 里各 tab 的 layout 根。
 *
 * 新增树遍历必须递归进 `tab.layout`（PRD 硬约束，见 layoutTabScoped.test.ts）。
 * 能复用它时复用它，避免每个遍历各写一份递归、漏掉一处就在很远处才显形。
 */
function* walkChildren(node: LayoutNode): Generator<LayoutNode> {
  if (node.type === "split") {
    yield* node.children;
    return;
  }
  for (const t of node.tabs) if (t.layout) yield t.layout;
  // 标签内部浮窗（票 36）：`tab.floats[].group` 也是树的一部分（内部浮窗里的组要能被
  // findGroup / findSplit / findParentSplit 等按 id 找到）
  for (const t of node.tabs) for (const fp of t.floats ?? []) yield fp.group as unknown as LayoutNode;
}

/**
 * 按 id 找 split（含内部布局里的 split）。
 *
 * 必须递归进 `tab.layout` —— 分隔条拖拽靠它拿到 split 算初始像素。
 * 早先 LayoutRenderer 里自己写了一份只走 `split.children` 的版本，
 * 于是内部布局的分隔条能画出来、却怎么也拖不动（用户实测）。
 */
export function findSplit(root: LayoutNode, splitId: string): SplitNode | null {
  if (root.type === "split" && root.id === splitId) return root;
  for (const child of walkChildren(root)) {
    const found = findSplit(child, splitId);
    if (found) return found;
  }
  return null;
}

export function findGroup(root: LayoutNode, groupId: string): TabGroup | null {
  if (root.type === "group" && root.id === groupId) return root;
  for (const child of walkChildren(root)) {
    const found = findGroup(child, groupId);
    if (found) return found;
  }
  return null;
}

/** 树中第一个存在的组（面板管理的 fallback 落点） */
export function findFirstGroup(node: LayoutNode): TabGroup | null {
  if (node.type === "group") return node;
  for (const child of walkChildren(node)) {
    const g = findFirstGroup(child);
    if (g) return g;
  }
  return null;
}

/**
 * 找树里第一个 `tabStyle` 匹配的组（前序；递归进 tag.layout）。
 *
 * 用 `walkChildren` 走 —— 与 findGroup / findFirstGroup 同一套遍历，
 * 不会漏掉内部布局里的组。
 */
function findFirstGroupByStyle(node: LayoutNode, style: TabGroup["tabStyle"]): TabGroup | null {
  if (node.type === "group" && node.tabStyle === style) return node;
  for (const child of walkChildren(node)) {
    const g = findFirstGroupByStyle(child, style);
    if (g) return g;
  }
  return null;
}

/**
 * 拖到窗口四边（root-edge）时，标签实际落进哪个组。
 *
 * `ROOT_EDGE_GROUPS[side]` 只是历史锚点 —— 某些预设里那个组根本不存在
 *（票 23：chat 预设没有 `chat-messages-group`，消息区在 `editor-area` 标签的
 * 内部布局里）→ 若照旧 `addTab(ROOT_EDGE_GROUPS[side])`，`mapGroup` 找不到组会
 * 静默不添加，调用方却接着 `cleanSource()` 删掉源标签 → **标签凭空消失**。
 *
 * 回退顺序：
 *  - 首选锚点组在树里存在 → 用它；
 *  - `side === "right"`：第一个 `activity-right` 组 → 第一个 `activity` 组
 *    → 第一个组（树里实在没有 activity 风格的组时兜底）；
 *  - 其它侧：第一个组。
 * 空树（一个组都没有）→ `null`：调用方必须「不添加、不删源」。
 */
export function resolveRootEdgeGroup(side: "left" | "right" | "top" | "bottom"): string | null {
  const preferred = ROOT_EDGE_GROUPS[side];
  if (findGroup(tree, preferred)) return preferred;
  if (side === "right") {
    const activityRight = findFirstGroupByStyle(tree, "activity-right");
    if (activityRight) return activityRight.id;
    const activity = findFirstGroupByStyle(tree, "activity");
    if (activity) return activity.id;
  }
  return findFirstGroup(tree)?.id ?? null;
}

/**
 * 面板当前在哪。
 *
 * **「按面板找」的唯一入口** —— 早先 activatePanel / isPanelOpenInTree /
 * togglePanelInTree / openPanelInTree 各写一遍「树 → 浮窗 → 原生窗口」三连查，
 * 四份代码各有细微差异（有的漏了原生窗口、有的忘了置顶）。
 *
 * 语义：只看**第一个**命中。多开同名面板时这是预期行为 ——
 * 「打开这个面板」= 激活已有实例；要操作具体实例请用按 tabId 的接口。
 */
export type PanelLocation =
  | {
      where: "tree"; groupId: string; tabId: string; childTabId?: string; hidden: boolean;
      /** 命中位于某标签的内部布局时：该内部布局所属的**外层标签** / **外层组**。
       *  外层面板没有这两个字段（`"outerTabId" in loc` 可区分）。 */
      outerTabId?: string;
      outerGroupId?: string;
      /** 把焦点落到这处命中：内部布局先展开外层组、切到外层标签，再激活内层组/标签。
       *  `activatePanel` / `openPanelInTree` / `togglePanelInTree` 都经它激活 ——
       *  工具栏面板下拉、聊天引用因此共用同一条激活路径。只有内部命中会带它。 */
      onReveal?: () => void;
      /** 命中位于**标签内部浮窗**（`tab.floats[].group`，票 36）时：该内部浮窗的 id。
       *  直命中浮窗 group 的标签（无 `floatHostTabId`）时：`outerTabId` 是宿主标签、
       *  `tabId` 是内部浮窗 group 里的标签 id；
       *  命中浮窗里某标签的 `tab.layout`（票 49）时：`outerTabId/outerGroupId` 是那份 layout
       *  的宿主（如 `ft-host`/`fg-1-group`），外层宿主（带 floats 的标签）另见 `floatHostTabId`。 */
      tabFloatId?: string;
      /** 票 49：命中所在的 `tab.floats` 由哪个标签承载、该标签在哪个外层组（如 `host-tab`/`outer-g`）。
       *  只在「命中位于浮窗内标签的 `tab.layout`」时带（此时 `outerTabId/outerGroupId` 是内层 layout
       *  宿主，不是浮窗宿主）。 */
      floatHostTabId?: string;
      floatHostGroupId?: string;
    }
  | {
      where: "floating"; floatingId: string; tabId: string; childTabId?: string; hidden: boolean;
      /** 命中位于浮窗外层标签的内部布局（`tab.layout`）时：内层组 / 内层标签 / 该内部布局所属的外层标签与外层组。
       *  与外层命中（无 outerTabId）区分：`"outerTabId" in loc`。 */
      outerTabId?: string;
      outerGroupId?: string;
      /** 内层组 id（命中内部布局时带；`tabId` 此时是内层标签 id）。 */
      innerGroupId?: string;
      /** 命中位于浮窗内层标签的**标签内部浮窗**（`tab.floats[].group`，票 36）时：该内部浮窗 id。 */
      tabFloatId?: string;
      /** 票 50：命中浮窗内标签的 floats 里再带 layout 的标签内层（如 `host-tab` → `fg-1` 的
       *  `ft-host` → `inner-a`）时：带 floats 的宿主标签 / 该宿主所在的浮窗外层组。 */
      floatHostTabId?: string;
      floatHostGroupId?: string;
    }
  | {
      where: "tauri"; label: string; tabId: string; childTabId?: string; hidden: boolean;
      /** 同 floating 分支：命中原生窗口里外层标签的内部布局时带外层信息。 */
      outerTabId?: string;
      outerGroupId?: string;
      innerGroupId?: string;
      /** 同 floating 分支：命中内部浮窗时带内部浮窗 id。 */
      tabFloatId?: string;
      /** 票 50：同 floating 分支的 floatHostTabId / floatHostGroupId。 */
      floatHostTabId?: string;
      floatHostGroupId?: string;
    };

/** `locateTabInTree` 的结果：目标所在的组 / 组里的外层标签 / 祖先外层标签与组（命中内部时）。
 *  命中**标签内部浮窗**（`tab.floats[].group`，票 36）时带 `tabFloatId`（该浮窗 id）；
 *  直命中浮窗 group 的标签时：`groupId` 是浮窗内组、`tabId` 是浮窗 group 里的标签 id、
 *  `outerTabId` 是宿主标签 id。
 *  票 49：命中浮窗内某标签的 `tab.layout` 时，`outerTabId/outerGroupId` 保留为内层 layout 的
 *  宿主（`ft-host`/`fg-1-group`），浮窗宿主另记 `floatHostTabId`/`floatHostGroupId`。 */
type LocatedTab =
  | { groupId: string; tabId: string; childTabId?: string; tabFloatId?: string; floatHostTabId?: string; floatHostGroupId?: string }
  | { groupId: string; tabId: string; childTabId?: string; outerTabId: string; outerGroupId: string; tabFloatId?: string; floatHostTabId?: string; floatHostGroupId?: string };

/**
 * 收集树里**所有**命中：外层标签、复合子标签、标签内部布局 —— 同一面板可以被
 * 多处挂载（本系统允许非唯一），面板管理菜单要能逐处列出。
 *
 * 前序：外层标签自己的 `panelId` 先比对，再下钻它的 `layout`；命中内部时报出
 * 外层标签/外层组。
 */
function* locateAllTabsInTree(
  root: LayoutNode,
  panelId: string,
  ancestors: { outerTabId: string; outerGroupId: string } | null = null,
): Generator<LocatedTab> {
  if (root.type === "split") {
    for (const c of root.children) yield* locateAllTabsInTree(c, panelId, ancestors);
    return;
  }
  for (const t of root.tabs) {
    if (t.panelId === panelId) {
      yield ancestors
        ? { groupId: root.id, tabId: t.id, ...ancestors }
        : { groupId: root.id, tabId: t.id };
    }
    for (const c of t.children ?? []) {
      if (c.panelId === panelId) {
        yield ancestors
          ? { groupId: root.id, tabId: t.id, childTabId: c.id, ...ancestors }
          : { groupId: root.id, tabId: t.id, childTabId: c.id };
      }
    }
    if (t.layout) {
      // 进入内部：外层标签/组 = 眼前这个标签所在的那一层
      yield* locateAllTabsInTree(t.layout, panelId, { outerTabId: t.id, outerGroupId: root.id });
    }
    // 标签内部浮窗（票 36）：挂在宿主标签上的 `tab.floats[].group`。
    // 直命中浮窗 group 的标签时 `groupId` 是浮窗内组、`tabId` 是浮窗 group 里的标签 id、
    // `outerTabId` 是宿主标签，另带 `tabFloatId`（该内部浮窗 id）。
    // 票 49：命中浮窗内某标签的 `tab.layout` 时，`inner` 自带 `outerTabId/outerGroupId`（内层
    // layout 宿主，如 `ft-host/fg-1-group`）—— **保留**它，浮窗宿主另记 `floatHostTabId/
    // floatHostGroupId`（`t.id/root.id`），不能把内层宿主覆盖成浮窗宿主。
    for (const fp of t.floats ?? []) {
      for (const inner of locateAllTabsInTree(fp.group, panelId)) {
        if ("outerTabId" in inner) {
          // Batch 41 / 票 85：`inner` 自带更近的 `tabFloatId`（嵌套浮窗）时不覆盖；
          // `floatHostTabId/floatHostGroupId` 也只在未设置时补。
          yield {
            ...inner,
            tabFloatId: inner.tabFloatId ?? fp.id,
            floatHostTabId: inner.floatHostTabId ?? t.id,
            floatHostGroupId: inner.floatHostGroupId ?? root.id,
          };
        } else {
          // `else` 意味着 `inner` 无 `outerTabId`；它可能自带内层 `tabFloatId`（直命中内层
          // 浮窗 group 的标签）→ 同样不覆盖。
          yield { ...inner, outerTabId: t.id, outerGroupId: root.id, tabFloatId: inner.tabFloatId ?? fp.id };
        }
      }
    }
  }
}

/**
 * 节点（group/split）自身或其祖先 split 是否有 hidden。
 *
 * hidden 是**整列隐藏**（`setNodeVisibility` 写 split.visibility —— 左栏/拆分列），
 * 早先 `toTreeLocation` 只看命中所在的组 / 外层组自身，而「整列隐藏」往往挂在
 * 祖先 split 上（root → col(hidden) → group）：于是隐藏整列里的面板被当成「已打开」，
 * 点「打开面板」没反应，「切换面板」反而把标签删掉。
 *
 * 沿 `findParentSplit` 链向上逐层查。内部布局根 split 没有父 split（父是祖先组），
 * 这条链查到的就是内部布局内的祖先 split；外层组及其祖先由调用方另行传入
 * （见 `toTreeLocation`）。
 */
function isHiddenWithAncestors(nodeId: string): boolean {
  const g = findGroupAnyRoot(nodeId);
  if (g && g.visibility === "hidden") return true;
  let cursor: string = nodeId;
  for (;;) {
    const p = findParentSplitAnyRoot(cursor);
    if (!p) break;
    if (p.split.visibility === "hidden") return true;
    cursor = p.split.id;
  }
  return false;
}

/**
 * Batch 33 / 票 68：`isHiddenWithAncestors(nodeId)` 之外，再沿「内部组 → 所属外层标签所在组」
 * 的 owner 链向上，任一层 owner 组（或其祖先 split）hidden → true。
 *
 * 背景：`tab.floats` 宿主位于 `tab.layout` 内（嵌套）时，`outerGroupId` 是内层 layout 组
 * （如 `inner-a`）—— 它的父是宿主标签而非 split，`isHiddenWithAncestors(inner-a)` 的链里
 * 没有更外层 `host-tab` 所在的组（`outer-g`）。整列/外层组隐藏时浮窗内容实则不可见，
 * 只看 `isHiddenWithAncestors` 会把它误报成可见（隐藏为「已打开」）。
 *
 *  · `seen` 防环 + 最多 16 层（防御性上限，链正常 1~2 层）—— 与 `revealOuterChain` 同形。
 *  · 不在任何 layout 里 → `findOwnerOfInnerGroupAnyRoot` 返回 null → 只查自身后 break。
 */
function isHiddenWithOwnerChain(nodeId: string): boolean {
  if (isHiddenWithAncestors(nodeId)) return true;
  let cur = nodeId;
  const seen = new Set<string>();
  for (let i = 0; i < 16; i++) {
    if (seen.has(cur)) break;
    seen.add(cur);
    const owner = findOwnerOfInnerGroupAnyRoot(cur);
    if (!owner) break;
    if (isHiddenWithAncestors(owner.groupId)) return true;
    cur = owner.groupId;
  }
  return false;
}

/** 树内命中 → 对外位置（算 hidden、挂 onReveal）。 */
function toTreeLocation(inTree: LocatedTab): PanelLocation {
  // 隐藏判据 = **命中所在的组**（或内部布局命中的外层组）自身，**或其祖先 split**
  // 是否 hidden —— 与外层标签此刻是否激活无关。隐藏一定义在外层组以外的祖先
  // split（整列隐藏）上时，命中所在组自己仍是 expanded，只看自身会漏。
  // 标签内部浮窗（票 36）挂在宿主标签上 —— 宿主组隐藏 = 浮窗不可见。
  // 直命中浮窗时 `outerGroupId` 就是宿主组（locateAllTabsInTree 传 `root.id`），下面
  // `isHiddenWithOwnerChain(inTree.outerGroupId)` 已覆盖；票 49：命中浮窗内标签的 `tab.layout`
  // 时 `outerGroupId` 是内层 layout 宿主（`fg-1-group`），浮窗宿主在 `floatHostGroupId`。
  // 票 68：floats 宿主位于 `tab.layout` 内时 `outerGroupId` 的父是宿主标签（非 split），
  // 更外层隐藏组不在 `isHiddenWithAncestors` 的祖先链里 —— 三处都改用 `isHiddenWithOwnerChain`
  // 沿 owner 链向上补查。
  const hidden =
    isHiddenWithOwnerChain(inTree.groupId) ||
    ("outerGroupId" in inTree ? isHiddenWithOwnerChain(inTree.outerGroupId) : false) ||
    (inTree.floatHostGroupId ? isHiddenWithOwnerChain(inTree.floatHostGroupId) : false);
  return {
    where: "tree",
    groupId: inTree.groupId,
    tabId: inTree.tabId,
    childTabId: inTree.childTabId,
    hidden,
    ...("outerTabId" in inTree
      ? {
          outerTabId: inTree.outerTabId,
          outerGroupId: inTree.outerGroupId,
          onReveal: () => revealTreeLocation(inTree),
        }
      : {}),
    ...(inTree.tabFloatId ? { tabFloatId: inTree.tabFloatId } : {}),
    ...(inTree.floatHostTabId ? { floatHostTabId: inTree.floatHostTabId } : {}),
    ...(inTree.floatHostGroupId ? { floatHostGroupId: inTree.floatHostGroupId } : {}),
  };
}

/** 窗口组（浮窗 / 原生窗口）里的所有命中：外层标签、复合子项、内部布局（递归进 `tab.layout`）。 */
function* findAllTabHitsInGroup(group: LayoutNode, panelId: string): Generator<LocatedTab> {
  if (group.type === "split") {
    for (const c of group.children) yield* findAllTabHitsInGroup(c, panelId);
    return;
  }
  for (const t of group.tabs) {
    if (t.panelId === panelId) yield { groupId: group.id, tabId: t.id };
    for (const c of t.children ?? []) {
      if (c.panelId === panelId) yield { groupId: group.id, tabId: t.id, childTabId: c.id };
    }
    // 内部布局：外层标签 = 眼前的标签（内层命中的 `groupId` 就是内层标签所在的组）
    // 票 74（Batch 36）：内层标签自己也带 `tab.layout`（双层嵌套）时，`inner` 已自带
    // `outerTabId/outerGroupId`（内层宿主，如 `ih/mid-g`）—— **保留**它（与 `locateAllTabsInTree`
    // 的票 49 及下面 floats 分支同形），不能覆盖成眼前的外层（`host-tab/win-group`）。
    if (t.layout) {
      for (const inner of findAllTabHitsInGroup(t.layout, panelId)) {
        if ("outerTabId" in inner) {
          yield inner;
        } else {
          yield { ...inner, outerTabId: t.id, outerGroupId: group.id };
        }
      }
    }
    // 标签内部浮窗（票 36）：浮窗/原生窗口里的外层标签同样可能带 `floats`。
    // 直命中浮窗 group 的标签时 `outerTabId` = 宿主标签、`outerGroupId` = 宿主组（= `group.id`），
    // `tabFloatId` = 浮窗 id。
    // 票 50（与票 49 同规则）：命中浮窗内某标签的 `tab.layout` 时 `inner` 自带 `outerTabId/
    // outerGroupId`（内层 layout 宿主）—— 保留它，浮窗/窗口宿主另记 `floatHostTabId/
    // floatHostGroupId`（`t.id/group.id`）。
    for (const fp of t.floats ?? []) {
      for (const inner of findAllTabHitsInGroup(fp.group, panelId)) {
        if ("outerTabId" in inner) {
          // Batch 41 / 票 85：同 `locateAllTabsInTree` —— 内层已带更近的 `tabFloatId`
          // （嵌套浮窗）时不覆盖；`floatHost*` 也只在未设置时补。
          yield {
            ...inner,
            tabFloatId: inner.tabFloatId ?? fp.id,
            floatHostTabId: inner.floatHostTabId ?? t.id,
            floatHostGroupId: inner.floatHostGroupId ?? group.id,
          };
        } else {
          yield { ...inner, outerTabId: t.id, outerGroupId: group.id, tabFloatId: inner.tabFloatId ?? fp.id };
        }
      }
    }
  }
}

/** 窗口组命中（LocatedTab）→ 对外的 PanelLocation（floating / tauri 共用外层字段语义）。 */
function toWindowLocation<T extends { where: "floating" | "tauri" }>(
  base: T,
  hit: LocatedTab,
): T & {
  tabId: string; childTabId?: string; hidden: boolean; outerTabId?: string; outerGroupId?: string;
  innerGroupId?: string; tabFloatId?: string; floatHostTabId?: string; floatHostGroupId?: string;
} {
  // Batch 34 / 票 71：`hidden` 与 `toTreeLocation` 同一组判据（沿 owner 链查命中组 / 外层组 /
  // 浮窗宿主组）。窗口根组自身没有 visibility 状态 → 外层直命中仍恒 false。
  // 早先写死 `false`：浮窗 / 原生窗口里 `inner-a`（或外层组）hidden 时面板下拉误显示「已打开」。
  const hidden =
    isHiddenWithOwnerChain(hit.groupId) ||
    ("outerTabId" in hit ? isHiddenWithOwnerChain(hit.outerGroupId) : false) ||
    (hit.floatHostGroupId ? isHiddenWithOwnerChain(hit.floatHostGroupId) : false);
  return {
    ...base,
    tabId: hit.tabId,
    childTabId: hit.childTabId,
    hidden,
    ...("outerTabId" in hit
      ? {
          outerTabId: hit.outerTabId,
          outerGroupId: hit.outerGroupId,
          // 内层组 id：命中该内部布局/内部浮窗的组（内层标签所在的组）
          // 票 50：浮窗内标签带 layout 时仍是命中所在的内层组（如 `inner-a`）
          innerGroupId: hit.groupId,
        }
      : {}),
    ...(hit.tabFloatId ? { tabFloatId: hit.tabFloatId } : {}),
    ...(hit.floatHostTabId ? { floatHostTabId: hit.floatHostTabId } : {}),
    ...(hit.floatHostGroupId ? { floatHostGroupId: hit.floatHostGroupId } : {}),
  };
}

/**
 * 面板的**全部**挂载位置（树内多处 / 浮窗 / 原生窗口）。
 *
 * 面板唯一性只约束 `tab.id` —— 同一面板可以同时挂在多个地方（用户明确要求）。
 * 「打开/关闭这个面板」这类**单数**语义仍走 `findPanelLocation`（第一处）；
 * 需要区分多处的 UI（工具栏面板下拉）用本函数。
 */
export function findAllPanelLocations(panelId: string): PanelLocation[] {
  const out: PanelLocation[] = [];
  for (const hit of locateAllTabsInTree(tree, panelId)) out.push(toTreeLocation(hit));
  for (const fp of floatingPanels) {
    for (const hit of findAllTabHitsInGroup(fp.group, panelId)) {
      out.push(toWindowLocation({ where: "floating", floatingId: fp.id }, hit) as PanelLocation);
    }
  }
  for (const tw of tauriWindows) {
    for (const hit of findAllTabHitsInGroup(tw.group, panelId)) {
      out.push(toWindowLocation({ where: "tauri", label: tw.label }, hit) as PanelLocation);
    }
  }
  return out;
}

/** 某一处位置的**人话标签**（面板管理二级菜单用）。 */
export function panelLocationLabel(loc: PanelLocation): string {
  if (loc.where === "floating") {
    return formatWindowLabel(loc, t("toolbar.panelLocationFloating"), loc.floatingId);
  }
  if (loc.where === "tauri") {
    return formatWindowLabel(loc, t("toolbar.panelLocationWindow"), loc.label);
  }
  // 树内：命中标签内部浮窗（票 36）→「浮窗 · 宿主标签 › 浮窗标签」，不抛且含可读文本
  if (loc.tabFloatId) {
    return formatTabFloatLabel(loc, t("toolbar.panelLocationFloating"));
  }
  // 树内：内部布局命中优先显示「外层标签 › 内层标签」，否则就显示标签自己的标题
  const ownGroup = findGroupAnyRoot(loc.groupId);
  const ownTitle = ownGroup?.tabs.find((t) => t.id === loc.tabId)?.title ?? loc.tabId;
  let label = ownTitle;
  if (loc.outerGroupId && loc.outerTabId) {
    const outer = findGroupAnyRoot(loc.outerGroupId);
    const outerTitle = outer?.tabs.find((t) => t.id === loc.outerTabId)?.title;
    if (outerTitle) label = `${outerTitle} › ${ownTitle}`;
  }
  return loc.hidden ? `${label}${t("toolbar.panelLocationHidden")}` : label;
}

/**
 * 命中标签内部浮窗（票 36）的位置标签：`浮窗 · 宿主标签 › 内部浮窗标签`。
 *
 * 取值顺序：内部浮窗 group 里该标签的 title（`findTabFloatHost(floatId)` 反查）→
 * 命中所在组（`innerGroupId`）→ `tabId` 兜底；宿主标题取 `outerTabId` 指向的标签。
 * 浮窗/原生窗口命中时前缀由调用方传入（`浮窗` / `独立窗口`）；树内命中同样带「浮窗」
 * 前缀 —— 与普通内部布局（`外层 › 内层`）区分，用户一眼看出这是标签内部浮窗里的面板。
 * 所有查不到都退到 id 文本，**不抛**。
 */
function formatTabFloatLabel(
  loc: {
    where: "tree" | "floating" | "tauri";
    tabId: string;
    outerTabId?: string;
    outerGroupId?: string;
    innerGroupId?: string;
    tabFloatId?: string;
    hidden?: boolean;
    floatingId?: string;
    label?: string;
    floatHostTabId?: string;
    floatHostGroupId?: string;
    groupId?: string;
  },
  windowPrefix: string,
): string {
  const host = loc.tabFloatId ? findTabFloatHost(loc.tabFloatId) : null;
  // 内部浮窗 group 的标签标题：从浮窗整棵树里找（float.group 根可能是 group/split）
  const pullTitle = (node: LayoutNode | undefined, id: string): string | undefined => {
    if (!node) return undefined;
    if (node.type === "group") {
      const hit = node.tabs.find((t) => t.id === id);
      if (hit) return hit.title;
      for (const t of node.tabs) {
        const nested = pullTitle(t.layout, id);
        if (nested) return nested;
      }
      return undefined;
    }
    for (const c of node.children) {
      const nested = pullTitle(c, id);
      if (nested) return nested;
    }
    return undefined;
  };
  // 票 49：命中浮窗内标签的 layout 时目标在内层组里 —— 浮窗/窗口命中记在 `innerGroupId`，
  // 树内命中记在调用方没传进来的 `groupId`（用 as 读取兜底）。
  const treeInnerGroupId = loc.groupId;
  const ownTitle = pullTitle(host?.float.group as LayoutNode | undefined, loc.tabId)
    ?? (loc.innerGroupId
      ? findGroupAnyRoot(loc.innerGroupId)?.tabs.find((t) => t.id === loc.tabId)?.title
      : undefined)
    ?? (treeInnerGroupId
      ? findGroupAnyRoot(treeInnerGroupId)?.tabs.find((t) => t.id === loc.tabId)?.title
      : undefined)
    ?? loc.tabId;

  // 宿主标签标题：outerTabId 指向的标签（outerGroupId 是宿主组；浮窗/原生窗口里就是 fp.group.id）
  // 票 49：命中浮窗内标签的 layout 时 outerTabId/outerGroupId 是内层 layout 宿主（如
  // `ft-host`/`fg-1-group`）→ 就是这部分内容的直接宿主，显示「浮窗 · FT › A」。
  // 取不到时回退浮窗宿主（floatHostTabId/floatHostGroupId）。
  let outerTitle: string | undefined;
  if (loc.outerTabId) {
    const outerGroup = loc.outerGroupId ? findGroupAnyRoot(loc.outerGroupId) : null;
    outerTitle = outerGroup?.tabs.find((t) => t.id === loc.outerTabId)?.title;
  }
  if (outerTitle === undefined && loc.floatHostTabId) {
    const hostGroup = loc.floatHostGroupId ? findGroupAnyRoot(loc.floatHostGroupId) : null;
    outerTitle = hostGroup?.tabs.find((t) => t.id === loc.floatHostTabId)?.title;
  }
  const inner = `${outerTitle ?? ""}${outerTitle ? " › " : ""}${ownTitle}`;
  const body = windowPrefix ? `${windowPrefix} · ${inner}` : inner;
  return loc.hidden ? `${body}${t("toolbar.panelLocationHidden")}` : body;
}

/** 浮窗/原生窗口的位置标签：外层命中 → `浮窗 · 外层标签`；内层命中（有 outerTabId）→ `浮窗 · 外层标签 › 内层标签`。
 *  Batch 35 / 票 73：`hidden` 时在末尾拼「（隐藏）」（与 `toTreeLocation` / `formatTabFloatLabel` 对齐）；
 *  `tabFloatId` 分支走 `formatTabFloatLabel`（它自己已拼 hidden），不重复拼。 */
function formatWindowLabel(
  loc: { where: "floating" | "tauri"; floatingId?: string; label?: string; tabId: string; childTabId?: string; outerTabId?: string; outerGroupId?: string; innerGroupId?: string; tabFloatId?: string; hidden?: boolean },
  prefix: string,
  windowKey: string,
): string {
  if (loc.tabFloatId) {
    return formatTabFloatLabel({ ...loc, where: loc.where }, prefix);
  }
  const hiddenSuffix = loc.hidden ? t("toolbar.panelLocationHidden") : "";
  const group = loc.where === "floating"
    ? floatingPanels.find((f) => f.id === windowKey)?.group
    : tauriWindows.find((w) => w.label === windowKey)?.group;
  const ownTitle = group?.tabs.find((t) => t.id === loc.tabId)?.title
    ?? (loc.innerGroupId ? findGroupAnyRoot(loc.innerGroupId)?.tabs.find((t) => t.id === loc.tabId)?.title : undefined)
    ?? loc.tabId;
  if (loc.outerTabId) {
    // 票 76（Batch 36）：双层嵌套时 `outerTabId` 指向内层 layout 宿主（如 `ih`），不在窗口根组
    // `group.tabs` 里 —— 按 `outerGroupId` 跨根取（与 `formatTabFloatLabel`/主树同款），
    // 取不到再回退窗口根组。
    const outerGroup = loc.outerGroupId ? findGroupAnyRoot(loc.outerGroupId) : null;
    const outerTitle = outerGroup?.tabs.find((t) => t.id === loc.outerTabId)?.title
      ?? group?.tabs.find((t) => t.id === loc.outerTabId)?.title;
    const inner = `${outerTitle ?? ""}${outerTitle ? " › " : ""}${ownTitle}`;
    return `${prefix} · ${inner}${hiddenSuffix}`;
  }
  return ownTitle ? `${prefix} · ${ownTitle}${hiddenSuffix}` : `${prefix}${hiddenSuffix}`;
}

/**
 * 第一处面板位置（树 → 浮窗 → 原生窗口）。
 * 窗口里的命中走 `findAllTabHitsInGroup`（与 findAllPanelLocations 同款遍历）——
 * 命中内部布局时带 outerTabId/outerGroupId/innerGroupId，外层命中不带。
 */
export function findPanelLocation(panelId: string): PanelLocation | null {
  for (const hit of locateAllTabsInTree(tree, panelId)) return toTreeLocation(hit);
  for (const fp of floatingPanels) {
    for (const hit of findAllTabHitsInGroup(fp.group, panelId)) {
      return toWindowLocation({ where: "floating", floatingId: fp.id }, hit) as PanelLocation;
    }
  }
  for (const tw of tauriWindows) {
    for (const hit of findAllTabHitsInGroup(tw.group, panelId)) {
      return toWindowLocation({ where: "tauri", label: tw.label }, hit) as PanelLocation;
    }
  }
  return null;
}

/**
 * Batch 32 / 票 67：沿「内部组 → 所属外层标签所在组」的 owner 链向上，把外层组展开并切到
 * 外层标签 —— **从最外层往内层**做。
 *
 * 背景：`tab.floats` 的宿主标签本身位于另一个标签的 `tab.layout` 里（内层再套 float）时，
 * `locateAllTabsInTree` 的 floats 分支只登记最近一层 `outerTabId/outerGroupId`（内层 `ia/inner-a`），
 * `revealTreeLocation` / `handlePanelDataUpdate` 也只激活这一层 —— 更外层的主树标签（`host-tab`）
 * 不会切过去，内层内容 `display:none`。这里沿 `findOwnerOfInnerGroupAnyRoot` 把整条链补上。
 *
 *  · 不在任何 layout 里 → `findOwnerOfInnerGroupAnyRoot` 返回 null → no-op。
 *  · `seen` 防环 + 最多 16 层（防御性上限，链正常只有 1~2 层）。
 *  · 浮窗/原生窗口根里的宿主同样由 `findOwnerOfInnerGroupAnyRoot` 返回，`setActiveTab` 走
 *    `changeGroupAcrossRoots` 跨根写回（既有语义不变）。
 */
function revealOuterChain(groupId: string): void {
  let cur = groupId;
  const seen = new Set<string>();
  const chain: { groupId: string; tabId: string }[] = [];
  for (let i = 0; i < 16; i++) {
    if (seen.has(cur)) break;
    seen.add(cur);
    const owner = findOwnerOfInnerGroupAnyRoot(cur);
    if (!owner) break;
    chain.push(owner);
    cur = owner.groupId;
  }
  // 最外层 → 内层
  for (let i = chain.length - 1; i >= 0; i--) {
    ensureGroupVisible(chain[i].groupId);
    setActiveTab(chain[i].groupId, chain[i].tabId);
  }
}

/**
 * 把焦点落到某处树内命中：展开所在组、切到对应标签。
 *
 * 内部布局：**先**展开外层组并切到外层标签，**再**激活内层组/标签 —— 顺序不能反：
 * 外层标签不活动时内部子树是 display:none，先把外层切过来，内层激活才落在用户看得见的
 * 那一块上（也给随后的「按面板找」留下稳定状态）。
 *
 * 标签内部浮窗（票 36）：同样先激活宿主标签，再还原内部浮窗 / 切到其 group 里的目标标签。
 */
function revealTreeLocation(hit: LocatedTab): void {
  // 票 49：命中浮窗内标签的 `tab.layout` —— 按层序激活：
  //  1. 浮窗宿主层（带 floats 的标签 `host-tab` 所在组）
  //  2. 内层 layout 宿主层（浮窗 group 里的 `ft-host`，即 `outerTabId/outerGroupId`）
  //  3. 浮窗内目标标签（取消最小化 + 激活内层组/标签）
  // 票 67：宿主层若本身位于另一标签的 `tab.layout` 里，先把更外层 owner 链激活。
  if (hit.tabFloatId && hit.floatHostTabId) {
    if (hit.floatHostGroupId) {
      revealOuterChain(hit.floatHostGroupId);
      ensureGroupVisible(hit.floatHostGroupId);
      setActiveTab(hit.floatHostGroupId, hit.floatHostTabId);
    }
    if ("outerTabId" in hit) {
      revealOuterChain(hit.outerGroupId);
      ensureGroupVisible(hit.outerGroupId);
      setActiveTab(hit.outerGroupId, hit.outerTabId);
    }
    revealTabFloat(hit.tabFloatId, hit.groupId, hit.tabId, hit.childTabId);
    return;
  }
  if ("outerTabId" in hit) {
    // 票 67：外层标签本身又位于更外层 layout 里时，先补 owner 链。
    revealOuterChain(hit.outerGroupId);
    ensureGroupVisible(hit.outerGroupId);
    setActiveTab(hit.outerGroupId, hit.outerTabId);
  }
  if (hit.tabFloatId && "outerTabId" in hit) {
    // 直命中内部浮窗挂在宿主标签上：宿主已激活，接着激活浮窗 group 里的目标标签。
    revealTabFloat(hit.tabFloatId, hit.groupId, hit.tabId, hit.childTabId);
    return;
  }
  ensureGroupVisible(hit.groupId);
  // 命中复合子标签时**也**要先把父标签设为活动 tab：父标签不是当前活动 tab 时
  // 只设 activeChildId，用户看到的仍是别的标签（票 26）。
  setActiveTab(hit.groupId, hit.tabId);
  if (hit.childTabId) setActiveChild(hit.groupId, hit.tabId, hit.childTabId);
}

/** 内部浮窗（票 36）按 id 找：跨全部根找含该 float 的 `(groupId, tabId)` 宿主位置。
 *  导出（Batch 23 / 票 56）：`FloatingRenderer` 的 `floatingTabMenu` 用它在全局浮窗
 *  找不到时回退取 `float.group.tabs.length`。 */
export function findTabFloatHost(floatId: string): {
  groupId: string; tabId: string; float: TabFloatingWindow;
} | null {
  for (const root of allLayoutRoots()) {
    const f = findTabFloatHostInRoot(root, floatId);
    if (f) return f;
  }
  return null;
}

function findTabFloatHostInRoot(root: LayoutNode, floatId: string): {
  groupId: string; tabId: string; float: TabFloatingWindow;
} | null {
  if (root.type === "split") {
    for (const c of root.children) {
      const f = findTabFloatHostInRoot(c, floatId);
      if (f) return f;
    }
    return null;
  }
  for (const t of root.tabs) {
    const float = t.floats?.find((fp) => fp.id === floatId);
    if (float) return { groupId: root.id, tabId: t.id, float };
    // 理论上外部浮窗内的外层标签也能带 floats（ticket 35）；递归进 tab.layout 提高泛化
    if (t.layout) {
      const f = findTabFloatHostInRoot(t.layout, floatId);
      if (f) return f;
    }
    // Batch 41 / 票 84：嵌套内部浮窗（浮窗里的标签又带 floats）—— 递归进 `fp.group`
    // 的自身树找：返回直接持有该 float 的宿主 `(groupId, tabId)`（如 `nfg-1` → `fg-1-group/ft-host`）。
    for (const fp of t.floats ?? []) {
      const f = findTabFloatHostInRoot(fp.group as unknown as LayoutNode, floatId);
      if (f) return f;
    }
  }
  return null;
}

/**
 * Batch 31 / 票 66：某个组是否位于某个标签的**内部浮窗**（`tab.floats[].group`）里 ——
 * 命中返回该 float 的 id，否则 null。
 *
 * 拖拽来源作用域判定用：内部浮窗的标签条由 `LayoutRenderer` 的 `TabGroupView` 渲染
 * （经 `LayoutNodeView`，`prepareDrag` 不带 `sourceFloatingId`）；`findOwnerOfInnerGroup*`
 * （票 42 起）又把 `tab.floats` 里的组也归到宿主标签 → `sourceScope = tabScope(宿主标签)`
 * → 拖到主树被 `same-scope` 拒绝。而 group 根 float 的 tab bar 走 `FloatingPanelView`
 * 自己的分支（`sourceFloatingId = panel.id` → `sourceScope = null` → 一律放行）。
 *
 * **只查 `tab.floats[].group`**（不查 `tab.layout` —— 内部布局里的组仍按宿主标签作用域裁决）；
 * 兼容 float.group 是 split 根（Batch 25 起）—— 用 `findGroup` 递归；宿主也可嵌套在
 * `tab.layout` 里（与 `findTabFloatHost` 同一递归范围）。
 */
export function findTabFloatIdOfGroup(groupId: string): string | null {
  for (const root of allLayoutRoots()) {
    const id = findTabFloatIdOfGroupInRoot(root, groupId);
    if (id) return id;
  }
  return null;
}

/**
 * Batch 41 / 票 84：只在 `node` 的**自身作用域**里按 id 找组 —— group 自身 id 匹配，
 * 递归 split children 与 `t.layout`；**不**递归 `t.floats[].group`。
 *
 * `findGroup` 走 `walkChildren` 会穿进 `tab.floats`（票 36 起），用它判断「这个组是不是
 * 直接属于当前 float」时，嵌套浮窗里的组（`nfg-1-group`，位于 `fg-1` 的 `ft-host.floats`
 * 内）也会在 `fg-1` 的 `fp.group` 里命中 → `findTabFloatIdOfGroup` 误返回外层 `fg-1`。
 */
function findGroupOwn(node: LayoutNode, groupId: string): TabGroup | null {
  if (node.type === "group" && node.id === groupId) return node;
  if (node.type === "split") {
    for (const c of node.children) {
      const found = findGroupOwn(c, groupId);
      if (found) return found;
    }
    return null;
  }
  for (const t of node.tabs) {
    if (!t.layout) continue;
    const found = findGroupOwn(t.layout, groupId);
    if (found) return found;
  }
  return null;
}

function findTabFloatIdOfGroupInRoot(root: LayoutNode, groupId: string): string | null {
  if (root.type === "split") {
    for (const c of root.children) {
      const id = findTabFloatIdOfGroupInRoot(c, groupId);
      if (id) return id;
    }
    return null;
  }
  for (const t of root.tabs) {
    for (const fp of t.floats ?? []) {
      // Batch 41 / 票 84：先判「groupId 是否在 fp.group 的自身作用域」（不穿内层 t.floats）
      // —— 命中返回这一层 float id；否则再递归 fp.group，找里面嵌套的 floats。
      if (findGroupOwn(fp.group as unknown as LayoutNode, groupId)) return fp.id;
      const innerId = findTabFloatIdOfGroupInRoot(fp.group as unknown as LayoutNode, groupId);
      if (innerId) return innerId;
    }
    if (t.layout) {
      const id = findTabFloatIdOfGroupInRoot(t.layout, groupId);
      if (id) return id;
    }
  }
  return null;
}

/**
 * Batch 43 / 票 88：从 floatId 沿浮窗宿主链向上，找「宿主组 === rootGroupId」的那一层的
 * tabId（嵌套时是外层宿主，如 `win-group` 里的 `host-tab`；非嵌套时就是 `floatHostTabId`）。
 *
 * 背景：Batch 41 让 `findAllTabHitsInGroup` 保留**内层**宿主 `floatHostTabId`（供 label 用），
 * `activateLocation` 的浮窗 / 原生窗口分支却拿它直接写窗口根组的 `activeTabId` —— 嵌套时
 * 它是内层宿主（`ft-host` 在 `fg-1-group` 里），不在窗口根组，写进去 → 根组 activeTabId
 * 指向不存在的 tab → 窗口空白。找不到 → null（调用方回退 `loc.floatHostTabId`）。seen + 16 层防环。
 */
function findRootTabFloatHostId(rootGroupId: string, floatId: string): string | null {
  let cur = floatId;
  const seen = new Set<string>();
  for (let i = 0; i < 16; i++) {
    if (seen.has(cur)) break;
    seen.add(cur);
    const host = findTabFloatHost(cur);
    if (!host) return null;
    if (host.groupId === rootGroupId) return host.tabId;
    const outer = findTabFloatIdOfGroup(host.groupId);
    if (!outer || outer === cur) return null;
    cur = outer;
  }
  return null;
}

/** 激活/还原一个内部浮窗的目标 tab（票 36）。
 *  · 宿主的激活（外层组/外层标签）由调用方先做（树内 `revealTreeLocation` / 浮窗 / 原生窗口分支）。
 *  · 取消浮窗最小化（去掉 minimized 字段，与 `updateTabFloat({minimized:false})` 语义一致）。
 *  · 把浮窗 group 的 `activeTabId` 设到目标标签 —— 浮窗 group 的根由 `innerGroupId`
 *    （命中所在组）或 `findTabFloatHost` 反查得到的 float.group 兜底。
 *  · 复合子标签：先激活父标签，再设 `activeChildId`。
 */
function revealTabFloat(
  floatId: string,
  innerGroupId: string | undefined,
  targetTabId: string,
  childTabId?: string,
): void {
  const host = findTabFloatHost(floatId);
  // 1) 取消最小化（字段删除，不是置 false）
  if (host) updateTabFloat(host.groupId, host.tabId, floatId, { minimized: false });
  // 票 87（Batch 42）：嵌套浮窗双最小化 —— host 所在组自身若也在某个 tab.floats 里
  // （即它自己就是外层浮窗的 group），沿宿主链把外层浮窗一并取消最小化（否则外层仍
  // display:none，用户仍然看不到）。seen 防环 + 16 层上限。
  {
    const seen = new Set<string>([floatId]);
    let curHost = host;
    for (let i = 0; curHost && i < 16; i++) {
      const outerFloatId = findTabFloatIdOfGroup(curHost.groupId);
      if (!outerFloatId || seen.has(outerFloatId)) break;
      seen.add(outerFloatId);
      const outerHost = findTabFloatHost(outerFloatId);
      if (!outerHost) break;
      updateTabFloat(outerHost.groupId, outerHost.tabId, outerFloatId, { minimized: false });
      curHost = outerHost;
    }
  }

  // 2) 目标标签所在组：优先用命中时记录的 innerGroupId（浮窗 group 里的组）
  let parentGroupId: string | null = null;
  if (innerGroupId) {
    const g = findGroupAnyRoot(innerGroupId);
    if (g?.tabs.some((t) => t.id === targetTabId)) parentGroupId = innerGroupId;
  }
  // 兜底：浮窗 group 本身就是一个 group（TabFloatingWindow.group 是 WindowTabGroup）
  const floatRoot = host?.float.group;
  if (!parentGroupId && floatRoot && "tabs" in floatRoot
      && floatRoot.tabs.some((t) => t.id === targetTabId)) {
    parentGroupId = floatRoot.id;
  }
  if (parentGroupId) {
    // 票 65：目标子组被 hideGroup / toggleGroupCollapse 过时先展开（对齐 revealTreeLocation
    // 的 `ensureGroupVisible(hit.groupId)`）—— 否则激活后用户看不到浮窗里的目标标签。
    ensureGroupVisible(parentGroupId);
    setActiveTab(parentGroupId, targetTabId);
    if (childTabId) setActiveChild(parentGroupId, targetTabId, childTabId);
  } else if (host) {
    // 极端兜底：直接写 float.group.activeTabId（拆不开组时的最后一手）
    mapGroupAcrossRoots(host.groupId, (grp) => ({
      ...grp,
      tabs: grp.tabs.map((tb) => {
        if (tb.id !== host.tabId) return tb;
        return {
          ...tb,
          floats: (tb.floats ?? []).map((fp) =>
            fp.id === floatId ? { ...fp, group: { ...fp.group, activeTabId: targetTabId } } : fp,
          ),
        };
      }),
    }));
  }
}

/** 把焦点落到 findPanelLocation 找到的位置上（展开 + 激活对应 tab）。 */
function activateLocation(loc: PanelLocation): void {
  if (loc.where === "tree") {
    // 内部命中：走「展开外层组 → 切到外层标签 → 激活内层」
    if (loc.onReveal) { loc.onReveal(); return; }
    ensureGroupVisible(loc.groupId);
    // 复合子标签命中也要先把父标签设为活动 tab（与浮窗/原生窗口分支对齐，票 26）
    setActiveTab(loc.groupId, loc.tabId);
    if (loc.childTabId) setActiveChild(loc.groupId, loc.tabId, loc.childTabId);
    return;
  }
  if (loc.where === "floating") {
    const fp = floatingPanels.find((f) => f.id === loc.floatingId);
    if (!fp) return;
    if (loc.tabFloatId && loc.floatHostTabId) {
      // 票 50：命中浮窗外层标签的 floats 里、再带 layout 的标签内层（如 `host-tab` 的
      // floats → `ft-host` 的 layout → `inner-a`/`ia`）。按层序：
      //  1. 浮窗外层组切到浮窗宿主标签 `floatHostTabId`
      //  2. 浮窗内（tab.layout）宿主 `outerGroupId` 切到 `outerTabId`（如 `fg-1-group` → `ft-host`）
      //  3. 内部浮窗（float.group）还原并切到目标内层组/标签
      // Batch 43 / 票 88：`floatHostTabId` 是「带 floats 的宿主标签」（嵌套时是内层宿主，如 `ft-host`
      // 在 `fg-1-group` 里）；写窗口根组 activeTabId 必须用根组那一层的宿主 tab（`host-tab`）。
      const rootHostTabId = findRootTabFloatHostId(fp.group.id, loc.tabFloatId) ?? loc.floatHostTabId;
      fp.group.activeTabId = rootHostTabId;
      if (loc.outerTabId && loc.outerGroupId) {
        setActiveTab(loc.outerGroupId, loc.outerTabId);
      }
      revealTabFloat(loc.tabFloatId, loc.innerGroupId, loc.tabId, loc.childTabId);
      // 票 50：`outerGroupId` 恰好就是浮窗外层组（浮窗宿主自己带 layout）时，上面的
      // setActiveTab 会把浮窗 group 的 activeTabId 覆盖成内层 layout 宿主 —— 重新钉回浮窗宿主。
      // 若浮窗宿主是「浮窗内标签带 floats」的内层标签（`outerGroupId` = `fg-1-group`），
      // 两次写的是不同组，浮窗外层仍是 `rootHostTabId`。
      if (loc.floatHostGroupId !== loc.outerGroupId) fp.group.activeTabId = rootHostTabId;
    } else if (loc.outerTabId) {
      // 内部布局命中：先把外层标签设为活动（内层 id 写进外层 activeTabId 会把浮窗切空，
      // 票 28），再经多根寻址激活内层组/标签（组可能就在浮窗组里 —— 早先只改 tree 没效果）。
      // 票 75（Batch 36）：双层嵌套时 `outerGroupId` 是内层 layout 组（如 `mid-g`），不是窗口
      // 根组 —— 与主树 `revealTreeLocation` 同形：先补更外层 owner 链，再展开/激活外层组到
      // `outerTabId`。单层时 `outerGroupId` 就是窗口根组，等价于原 `fp.group.activeTabId = ...`。
      if (loc.outerGroupId) {
        revealOuterChain(loc.outerGroupId);
        ensureGroupVisible(loc.outerGroupId);
        setActiveTab(loc.outerGroupId, loc.outerTabId);
      } else {
        // 缺 outerGroupId（手造/旧 location）→ 回退原行为：直接写窗口根组
        fp.group.activeTabId = loc.outerTabId;
      }
      if (loc.tabFloatId) {
        // 票 36：直命中浮窗外层标签的内部浮窗 —— 还原最小化并切到浮窗里的目标标签
        revealTabFloat(loc.tabFloatId, loc.innerGroupId, loc.tabId, loc.childTabId);
      } else if (loc.innerGroupId) {
        // Batch 35 / 票 72：内层组可能 hidden / collapsed —— 先展开（对齐主树 revealTreeLocation
        // 的 ensureGroupVisible(hit.groupId)），否则激活后用户仍看不到目标标签。
        ensureGroupVisible(loc.innerGroupId);
        setActiveTab(loc.innerGroupId, loc.tabId);
        if (loc.childTabId) setActiveChild(loc.innerGroupId, loc.tabId, loc.childTabId);
      }
    } else {
      fp.group.activeTabId = loc.tabId;
      if (loc.childTabId) {
        const parent = fp.group.tabs.find((t) => t.id === loc.tabId);
        if (parent) parent.activeChildId = loc.childTabId;
      }
    }
    // 一并置顶：否则可能被别的浮窗压住，用户以为「点了没反应」。
    // （早先只有 openPanelInTree 置顶，activatePanel 漏了。）
    bringFloatingToFront(fp.id);
    notifyFloatingChange();
    return;
  }
  const tw = tauriWindows.find((w) => w.label === loc.label);
  if (!tw) return;
  if (loc.tabFloatId && loc.floatHostTabId) {
    // 票 50：原生窗口里的同类结构（与 floating 分支同序）：
    //  1. 窗口外层组切到浮窗宿主标签（`floatHostTabId`）
    //  2. 窗口内 float 的 layout 宿主组切到 `outerTabId`（如 `fg-1-group` → `ft-host`）
    //  3. 内部浮窗（float.group）还原并切到目标内层组/标签
    // Batch 43 / 票 88：同 floating 分支 —— 写窗口根组 activeTabId 用根组那一层的宿主 tab。
    const rootHostTabId = findRootTabFloatHostId(tw.group.id, loc.tabFloatId) ?? loc.floatHostTabId;
    tw.group.activeTabId = rootHostTabId;
    if (loc.outerTabId && loc.outerGroupId) {
      setActiveTab(loc.outerGroupId, loc.outerTabId);
    }
    revealTabFloat(loc.tabFloatId, loc.innerGroupId, loc.tabId, loc.childTabId);
    if (loc.floatHostGroupId !== loc.outerGroupId) tw.group.activeTabId = rootHostTabId;
    notifyTauriWindowsChange();
    return;
  }
  if (loc.outerTabId) {
    // 票 75（Batch 36）：同 floating 分支 —— 双层嵌套时外层组是内层 layout 组（`mid-g`），
    // 先补 owner 链再展开/激活外层组；单层时 `outerGroupId` 就是窗口根组（等价原直接赋值）。
    if (loc.outerGroupId) {
      revealOuterChain(loc.outerGroupId);
      ensureGroupVisible(loc.outerGroupId);
      setActiveTab(loc.outerGroupId, loc.outerTabId);
    } else {
      // 缺 outerGroupId → 回退原行为：直接写窗口根组
      tw.group.activeTabId = loc.outerTabId;
    }
    if (loc.tabFloatId) {
      // 票 36：原生窗口外层标签的内部浮窗命中 —— 外层标签已激活，再还原内部浮窗 / 切到其目标标签。
      // Batch 52 / 票 97：并入 `if (loc.outerTabId)` 统一分流（删掉早先的提前分支 —— 它直接把
      // `loc.outerTabId` 写进窗口根组 activeTabId；嵌套内部布局下 outerTabId 是内层 id，不在根组 → 窗口空白）。
      revealTabFloat(loc.tabFloatId, loc.innerGroupId, loc.tabId, loc.childTabId);
    } else if (loc.innerGroupId) {
      // Batch 35 / 票 72：同 floating 分支 —— 内层组 hidden / collapsed 时先展开。
      ensureGroupVisible(loc.innerGroupId);
      setActiveTab(loc.innerGroupId, loc.tabId);
      if (loc.childTabId) setActiveChild(loc.innerGroupId, loc.tabId, loc.childTabId);
    }
  } else {
    tw.group.activeTabId = loc.tabId;
    if (loc.childTabId) {
      const parent = tw.group.tabs.find((t) => t.id === loc.tabId);
      if (parent) parent.activeChildId = loc.childTabId;
    }
  }
  notifyTauriWindowsChange();
}

/** 定位到**某一处**挂载（面板可多处挂载时的二级菜单入口）。 */
export function activatePanelLocation(loc: PanelLocation): void {
  activateLocation(loc);
}

/** 关闭**某一处**挂载；其它位置的同一面板不受影响。 */
export function closePanelLocation(loc: PanelLocation): void {
  if ((loc.where === "floating" || loc.where === "tauri" || loc.where === "tree") && loc.tabFloatId && loc.outerTabId) {
    // 票 36：命中标签内部浮窗 —— 从内部浮窗 group 里摘该标签；浮窗组空/拆空则删整个内部浮窗；
    // 不连宿主标签/宿主组/其它 floats 一起关。
    closeTabFloatPanel(loc);
    return;
  }
  if (loc.where === "tree") {
    // 复合子标签只摘掉子项，不连父标签一起关
    if (loc.childTabId) removeChildFromCompound(loc.groupId, loc.tabId, loc.childTabId);
    else removeTab(loc.groupId, loc.tabId);
    return;
  }
  // 窗口内命中内部布局（带 outerTabId）：只摘内层标签/子项，不关整个浮窗/窗口（票 28）。
  // 多根寻址后 removeTab / removeChildFromCompound 对浮窗/原生窗口组生效。
  if (loc.outerTabId && loc.innerGroupId) {
    if (loc.childTabId) removeChildFromCompound(loc.innerGroupId, loc.tabId, loc.childTabId);
    else removeTab(loc.innerGroupId, loc.tabId);
    return;
  }
  if (loc.where === "floating") {
    if (loc.childTabId) removeChildFromFloatingTab(loc.floatingId, loc.tabId, loc.childTabId);
    else removeFloatingPanel(loc.floatingId);
    return;
  }
  // 原生窗口：摘子项或整窗关闭
  if (loc.childTabId) {
    const tw = tauriWindows.find((w) => w.label === loc.label);
    const parent = tw?.group.tabs.find((t) => t.id === loc.tabId);
    // 与浮窗/树内同语义：剩 ≤1 个子项时解散并把父标签 panelId/title/icon 回退到
    // 剩余子面板 —— 早先这里只清 children/activeChildId 不回退，父标签 panelId
    // 变成空串 → resolveTabRender 返回 undefined → 内容区白屏。
    if (removeChildFromCompoundTab(parent, loc.childTabId)) notifyTauriWindowsChange();
    return;
  }
  removeTauriWindow(loc.label);
}

/** 关闭某个面板的**全部**挂载。返回关闭了几处。 */
export function closeAllPanelInstances(panelId: string): number {
  const locs = findAllPanelLocations(panelId);
  for (const loc of locs) closePanelLocation(loc);
  return locs.length;
}

/** Ensure a panel is visible and focused in the layout tree. If hidden/collapsed, expand it. If in a floating panel or Tauri window, activate its tab. */
export function activatePanel(panelId: string): boolean {
  // 树 / 浮窗 / 原生窗口 —— 统一查找
  const loc = findPanelLocation(panelId);
  if (loc) {
    activateLocation(loc);
    return true;
  }

  // 4. Not found anywhere — add a new tab to the default group (fallback to the
  //    first existing group so it works under any preset, e.g. editor under chat)
  const panel = getPanel(panelId as string);
  if (panel) {
    const defaultGroupId = DEFAULT_PANEL_GROUPS[panelId];
    const target = defaultGroupId ? findGroup(tree, defaultGroupId) ?? findFirstGroup(tree) : findFirstGroup(tree);
    if (target) {
      const tab: TabInstance = {
        id: `tab-${panelId}-${crypto.randomUUID().slice(0, 8)}`,
        panelId,
        title: panel.title,
        icon: panel.icon,
      };
      ensureGroupVisible(target.id);
      addTab(target.id, tab);
      return true;
    }
  }

  return false;
}

/** Default group for each panel — used when panel tab is missing from layout */
const DEFAULT_PANEL_GROUPS: Record<string, string> = {
  sessions: G.sidebarLeft,
  files: G.sidebarLeft,
  // 2026-12-09 三列默认布局：计划/子代理跟随聊天区（右栏 tab 条里）。
  // 关掉再打开不应跑到侧边栏 —— 与默认布局的摆放保持一致。
  plan: G.chatMessages,
  subagents: G.chatMessages,
  workers: G.sidebarLeft,
  editor: G.editorArea,
  terminal: G.bottomPanel,
  "chat-messages": G.chatMessages,
  // 2026-12-09 三列默认布局：输入区在底部面板（没有独立 chat-input-group）。
  // 否则关掉输入区再打开会因目标组不存在而落到第一个组（侧边栏），位置很怪。
  "chat-input": G.bottomPanel,
  settings: G.sidebarLeft,
  "quick-prompts": G.sidebarLeft,
  "plugin-market-detail": G.editorArea,
};

/** 面板声明的区域 → 布局树里的组 id。`floating` 不在这张表里（走浮窗）。 */
const AREA_TO_GROUP: Record<Exclude<PanelArea, "floating">, string> = {
  sidebar: G.sidebarLeft,
  center: G.editorArea,
  bottom: G.bottomPanel,
};

/** 面板是否已打开：布局树 / 浮窗 / 原生窗口里存在 tab 且所在组未隐藏。
 *
 *  ⚠️ 早先只查布局树 —— 浮动形态的面板在工具栏下拉里永远显示「未打开」，
 *  点一下会**再开一个**。插件能声明默认浮动之后这个洞就会常被踩到。 */
export function isPanelOpenInTree(panelId: string): boolean {
  // 任何一处可见即算打开 —— 面板可多处挂载，只看第一处会把
  // 「第一处隐藏、第二处可见」误报成未打开。
  return findAllPanelLocations(panelId).some((l) => !l.hidden);
}

/** 切换面板开关（Toolbar 面板下拉 & 命令面板共用）：
 *  已打开且可见 → 关闭（经 closePanelLocation：复合子标签只摘子项）；
 *  已存在但隐藏 → 显示并激活；不存在 → addTab 到默认组 */
export function togglePanelInTree(panelId: string): boolean {
  const panel = getPanel(panelId as string);
  if (!panel) return false;
  const loc = findPanelLocation(panelId);
  if (!loc) return openPanelInTree(panelId);

  // 「已打开且可见 → 关闭」直接走 closePanelLocation —— 它已按 childTabId 分流：
  // 复合子标签只摘掉该**子项**（树 removeChildFromCompound / 浮窗 removeChildFromFloatingTab /
  // 原生窗口 removeChildFromCompoundTab），不连父标签/整个窗口一起关。早先这里直接
  // removeTab(groupId, tabId) / removeFloatingPanel / removeTauriWindow，会删掉整个
  // 父标签或整个窗口（票 26）。无 childTabId 时 closePanelLocation 的行为与原来完全一致。
  // 隐藏时走激活路径（展开组并激活；内部布局命中带 onReveal，先切外层再切内层）。
  if (!loc.hidden) closePanelLocation(loc);
  else activateLocation(loc);
  return true;
}

/** 打开或激活面板（非 toggle）：已打开且可见 → 仅激活该 tab（内容随数据源切换）；
 *  已存在但隐藏 → 显示并激活；不存在 → addTab 到默认组。
 *  用于"点卡片看详情"类场景——连续点不同卡片应切换内容, 而不是开/关抖动。 */
export function openPanelInTree(panelId: string): boolean {
  const panel = getPanel(panelId as string);
  if (!panel) return false;
  // 已开在任意位置（树 / 浮窗 / 原生窗口）→ 激活并置顶，不另开一个。
  // 早先只查了树和浮窗，原生窗口里的面板会被再开一份。
  const loc = findPanelLocation(panelId);
  if (loc) {
    activateLocation(loc);
    return true;
  }
  return mountPanelAtDefault(panelId);
}

/**
 * 在**默认位置**挂载一个**新实例**（不看已有挂载）。
 *
 * 「面板没挂载过 → 打开它」与「已挂载但用户要多开一份」共用这条路径。
 * 注意：多处挂载的入口应该是面板管理的二级菜单 —— 唯一性只约束 tab.id。
 */
export function mountPanelAtDefault(panelId: string): boolean {
  const panel = getPanel(panelId as string);
  if (!panel) return false;

  // 落点优先级：面板自己声明 > 宿主内置硬编码表 > 侧边栏。
  // 插件面板声明 `defaultArea: "center"` 就是靠这一步离开侧边栏的。
  if (panel.defaultArea === "floating") {
    const size = panel.defaultSize ?? { width: 560, height: 460 };
    // 非浏览器上下文（单测在 node 里跑）没有 window —— 用视口兜底值，
    // 否则这里会 ReferenceError 把整个打开流程炸掉。
    const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
    const vh = typeof window !== "undefined" ? window.innerHeight : 800;
    const w = Math.min(size.width, Math.max(320, vw - 80));
    const h = Math.min(size.height, Math.max(240, vh - 80));
    // activeTabId 必须指向刚建的 tab：FloatingRenderer 靠它解析标题与内容，
    // 对不上就是空白浮窗（单 tab 不显示 tab 栏，用户连点回来的入口都没有）。
    const tab: TabInstance = {
      id: `tab-${panelId}-${crypto.randomUUID().slice(0, 8)}`,
      panelId,
      title: panel.title,
      icon: panel.icon,
    };
    addFloatingPanel(
      {
        type: "group",
        id: `float-${crypto.randomUUID()}`,
        tabs: [tab],
        activeTabId: tab.id,
      },
      Math.max(20, (vw - w) / 2),
      Math.max(20, (vh - h) / 2),
      w, h,
    );
    return true;
  }

  // 上面已把 floating 分支 return 掉，这里的类型只剩三种停靠区
  const areaGroup = panel.defaultArea ? AREA_TO_GROUP[panel.defaultArea] : undefined;
  const targetGroupId = areaGroup || DEFAULT_PANEL_GROUPS[panelId] || G.sidebarLeft;
  const target = findGroup(getTree(), targetGroupId) ?? findFirstGroup(getTree());
  if (!target) return false;
  addTab(target.id, {
    id: `tab-${panelId}-${crypto.randomUUID().slice(0, 8)}`,
    panelId,
    title: panel.title,
    icon: panel.icon,
  });
  ensureGroupVisible(target.id);
  return true;
}

/** Find the group and tab containing a panel, including inside compound tab children,
 *  `tab.layout` and tab-scoped floats (`tab.floats[].group`, 票 38). */
export function findTabByPanelId(root: LayoutNode, panelId: string): { groupId: string; tabId: string; childTabId?: string } | null {
  function search(node: LayoutNode): { groupId: string; tabId: string; childTabId?: string } | null {
    if (node.type === "group") {
      for (const tab of node.tabs) {
        if (tab.panelId === panelId) return { groupId: node.id, tabId: tab.id };
        if (tab.children) {
          for (const child of tab.children) {
            if (child.panelId === panelId) return { groupId: node.id, tabId: tab.id, childTabId: child.id };
          }
        }
        // 标签自带布局里的面板（groupId 指向内部的组）
        if (tab.layout) {
          const inner = search(tab.layout);
          if (inner) return inner;
        }
        // 标签内部浮窗（票 38）：与 tab.layout 同一处理 —— 命中返回浮窗 group 里的组/标签
        // （返回形状不变，不加 tabFloatId；需要「激活内部浮窗 / 取消 minimized」的调用方走
        //  findPanelLocation + activatePanelLocation）。
        for (const fp of tab.floats ?? []) {
          const inner = search(fp.group as unknown as LayoutNode);
          if (inner) return inner;
        }
      }
      return null;
    }
    for (const child of walkChildren(node)) {
      const found = search(child);
      if (found) return found;
    }
    return null;
  }
  return search(root);
}

/**
 * across-roots 版的 findTabByPanelId：遍历**所有根**（主树 + 各浮窗 group + 各原生窗口
 * group），对每个 root 调纯函数 `findTabByPanelId(root, panelId)`，第一处命中即返回。
 *
 * 返回的 `groupId` 可能是浮窗/原生窗口里的**内层组** id —— 调用方拿到后调
 * `ensureGroupVisible` / `setActiveTab` / `setActiveChild` 已走多根寻址（Batch 11）。
 * 纯函数 `findTabByPanelId(root, id)` 的签名/语义不变（仍只处理传入 root）。
 */
export function findTabByPanelIdAnyRoot(panelId: string): { groupId: string; tabId: string; childTabId?: string } | null {
  for (const root of allLayoutRoots()) {
    const found = findTabByPanelId(root, panelId);
    if (found) return found;
  }
  return null;
}

/**
 * 按面板激活它已打开的那一处（票 38，引用跳转 / `/面板` 共用）——
 * 与 `activatePanel` 不同：**找不到时只返回 false，不 addTab**（调用方要报「面板未找到」/
 * 「面板未打开」）。
 *
 * Batch 34 / 票 69：统一走 `findPanelLocation` + `activatePanelLocation`——
 * `activateLocation` 的 tree（`onReveal` → `revealTreeLocation`，内含 `revealOuterChain`）/
 * floating / tauri 三条分支已覆盖原 fallback（`findTabByPanelIdAnyRoot` +
 * `ensureGroupVisible / setActiveTab / setActiveChild`）的全部行为，并补上外层链
 * （命中 `tab.layout` 内层时把外层标签一并激活 —— 旧逻辑不会切外层，内层仍不可见）。
 */
export function activateTabByPanelId(panelId: string): boolean {
  const loc = findPanelLocation(panelId);
  if (loc) {
    activatePanelLocation(loc);
    return true;
  }
  return false;
}

/** 前序遍历 —— 组内的 tab.layout 紧跟在它所属的组之后（外层优先）。 */
function mapTree(root: LayoutNode, fn: (node: LayoutNode) => LayoutNode): LayoutNode {
  const next = fn(root);
  if (next.type === "split") {
    return { ...next, children: next.children.map((c) => mapTree(c, fn)) };
  }
  if (!next.tabs.some((t) => t.layout || t.floats?.length)) return next;
  return {
    ...next,
    tabs: next.tabs.map((t) => {
      let out = t;
      if (t.layout) out = { ...out, layout: mapTree(t.layout, fn) };
      if (t.floats?.length) {
        out = {
          ...out,
          floats: t.floats.map((fp) => ({ ...fp, group: mapTree(fp.group as unknown as LayoutNode, fn) as unknown as typeof fp.group })),
        };
      }
      return out;
    }),
  };
}

/**
 * 在树里替换匹配的组；**同时递归进每个标签的 layout 与标签内部浮窗** —— 内部布局/内部
 * 浮窗里若有同 id 的组（不应发生：id 全局唯一），随 mapTree 的遍历顺序外层优先。
 */
function mapGroup(root: LayoutNode, groupId: string, fn: (g: TabGroup) => LayoutNode): LayoutNode {
  if (root.type === "group" && root.id === groupId) return fn(root);
  if (root.type === "split") {
    return { ...root, children: root.children.map((c) => mapGroup(c, groupId, fn)) };
  }
  if (!root.tabs.some((t) => t.layout || t.floats?.length)) return root;
  return {
    ...root,
    tabs: root.tabs.map((t) => {
      let out = t;
      if (t.layout) out = { ...out, layout: mapGroup(t.layout, groupId, fn) };
      if (t.floats?.length) {
        out = {
          ...out,
          floats: t.floats.map((fp) => ({ ...fp, group: mapGroup(fp.group as unknown as LayoutNode, groupId, fn) as unknown as typeof fp.group })),
        };
      }
      return out;
    }),
  };
}

/** 从任意节点向上查找父 SplitNode 及其在 children 中的下标（递归进 tab.layout） */
export function findParentSplit(root: LayoutNode, targetId: string): { split: SplitNode; index: number } | null {
  if (root.type === "split") {
    for (let i = 0; i < root.children.length; i++) {
      if (root.children[i].id === targetId) return { split: root, index: i };
    }
  }
  for (const child of walkChildren(root)) {
    const found = findParentSplit(child, targetId);
    if (found) return found;
  }
  return null;
}

/** 树里是否存在该 id 的 split（含内部布局的根 split —— 它没有父 split） */
function isSplitInTree(root: LayoutNode, id: string): boolean {
  let found = false;
  mapTree(root, (n) => {
    if (!found && n.type === "split" && n.id === id) found = true;
    return n;
  });
  return found;
}

/** 跨全部根：是否存在该 id 的 split（含内部布局的根 split）。 */
function isSplitAnyRoot(id: string): boolean {
  for (const root of allLayoutRoots()) if (isSplitInTree(root, id)) return true;
  return false;
}

/** 节点（group 或 split，含标签内部布局）是否包含某个 id */
function nodeContainsId(n: LayoutNode, id: string): boolean {
  if (n.id === id) return true;
  if (n.type === "split") return n.children.some((c) => nodeContainsId(c, id));
  return n.tabs.some((t) =>
    (!!t.layout && nodeContainsId(t.layout, id))
    // 票 44：`tab.floats` 也是树的一部分 —— 内部浮窗里的节点同算「包含」
    || (t.floats ?? []).some((fp) => nodeContainsId(fp.group as unknown as LayoutNode, id)),
  );
}

/** 找到「某个内部布局节点所属的标签」（该节点位于它的 tab.layout 里） */
function findOwnerTabOfNode(root: LayoutNode, nodeId: string): { groupId: string; tabId: string } | null {
  if (root.type === "split") {
    for (const c of root.children) {
      const f = findOwnerTabOfNode(c, nodeId);
      if (f) return f;
    }
    return null;
  }
  for (const t of root.tabs) {
    if (t.layout && nodeContainsId(t.layout, nodeId)) {
      // 票 90（Batch 45）：嵌套 `tab.layout` 时先递归找更近的宿主（与 Batch 37 的
      // `findOwnerOfInnerGroup` 同族），找不到才回退眼前这一层。不递归会让折叠上移
      // 跳过中间层、直接折叠最外层宿主组（兄弟组一起被藏掉）。
      const nearer = findOwnerTabOfNode(t.layout, nodeId);
      return nearer ?? { groupId: root.id, tabId: t.id };
    }
    // 票 44：内部浮窗里的 layout 节点，宿主仍是外层标签
    for (const fp of t.floats ?? []) {
      if (nodeContainsId(fp.group as unknown as LayoutNode, nodeId)) {
        const nearer = findOwnerTabOfNode(fp.group as unknown as LayoutNode, nodeId);
        return nearer ?? { groupId: root.id, tabId: t.id };
      }
    }
  }
  return null;
}

/** 跨全部根：找某个内部布局节点所属的标签（浮窗/原生窗口里的内部布局也能找到）。 */
function findOwnerTabOfNodeAnyRoot(nodeId: string): { groupId: string; tabId: string } | null {
  for (const root of allLayoutRoots()) {
    const f = findOwnerTabOfNode(root, nodeId);
    if (f) return f;
  }
  return null;
}

/**
 * activity / activity-right 组的折叠状态必须与它的包装列一致。
 *
 * 只折叠组不折叠列 = 展开的列里只剩 48px 图标条 + 一大片空白（用户实测
 * 「点顶部切换边栏就出现左侧空白布局」）。历史持久化 bug 曾让包装列的
 * collapsed 在重启后丢失，从而留下这种不一致状态 —— 这里每次状态变更和
 * 启动恢复时都对账一次。
 *
 * 只修正 expanded → collapsed；hidden 保持不变（那是「整列隐藏」，优先级更高）。
 */
function normalizeActivityWrappers(root: LayoutNode): LayoutNode {
  const wrapperIds: string[] = [];
  const visit = (n: LayoutNode) => {
    if (n.type === "group") {
      const isActivity = n.tabStyle === "activity" || n.tabStyle === "activity-right";
      if (isActivity && (n.visibility || "expanded") === "collapsed") {
        const wrapperId = findCollapsibleWrapper(root, n.id);
        const w = wrapperId ? findSplit(root, wrapperId) : null;
        if (wrapperId && w && (w.visibility || "expanded") === "expanded") {
          wrapperIds.push(wrapperId);
        }
      }
      for (const t of n.tabs) {
        if (t.layout) visit(t.layout);
        // 票 44：`tab.floats` 里的 layout 同样要对账（mapTree 已会改 floats 里的 split）
        for (const fp of t.floats ?? []) visit(fp.group as unknown as LayoutNode);
      }
      return;
    }
    for (const c of n.children) visit(c);
  };
  visit(root);
  if (wrapperIds.length === 0) return root;
  return mapTree(root, (n) =>
    n.type === "split" && wrapperIds.includes(n.id)
      ? { ...n, visibility: "collapsed" as Visibility }
      : n,
  );
}

/**
 * 计算「用户折叠某个组时，实际该折叠谁」的路径。
 *
 * 折叠的意义是**把空间让给兄弟**。若这个组在父 split 里是唯一可见的子节点
 * （兄弟全 hidden / 尺寸为 0），折叠它只会留下一条标签条 + 一片空白 —— 用户
 * 实测：「底边栏折叠的方向不对，应该竖直方向」。此时把折叠上移：
 *   · 父 split 是某个标签内部布局的一部分 → 折叠标签的宿主组（面板整体收成条）
 *   · 链上存在「挂着水平父级的列」→ 折叠**最顶层那一列**（整列收成条）
 *
 * 最后一条的关键是折叠**列**而不是链中间的垂直 split：后者沿高度方向收缩，
 * 结果是区域顶部一小块图标 + 下方大片空白（用户实测：右边栏「缩起来成这样」）。
 * 折叠列则按宽度收成 48px 的整列图标条，与左侧边栏一致。
 *
 * 返回从原组到最终折叠节点的路径（group id 序列，最后一项可能是 split id）。
 * 调用方负责：宿主组场景把中间组恢复展开；包装列场景保持组折叠（与 activity
 * 侧边栏一致 —— 图标条上点图标会连带展开整列）。
 */
function computeCollapsePath(groupId: string): string[] {
  const path = [groupId];
  let cur = groupId;
  /** 链上「挂着水平父级」的最顶层节点 = 一列。折叠它只收这一列自己 */
  let topColumn: string | null = null;
  /** 链上走过的最外层 split（不含根 split —— 折根会把整棵树收掉） */
  let lastSplit: string | null = null;
  for (;;) {
    const p = findParentSplitAnyRoot(cur);
    if (!p) {
      // 没有父 split 有三种情况：
      //  · 外层树的根组 —— 无处可让，就地折叠
      //  · 某个标签 `layout` 的**根**（layout 可以就是一个 group）—— 语义上等于
      //    「父 split 属于标签内部布局」，继续上移到宿主组，否则折叠后内容区
      //    只剩一条标签条 + 一片空白（与底边栏 split 根的情形同病）。
      //  · 浮窗/原生窗口组（它本身就是一棵根）—— 同走 owner 链（浮窗组没有父 split → break）。
      const owner = findOwnerTabOfNodeAnyRoot(cur);
      if (owner && owner.groupId !== cur) {
        cur = owner.groupId;
        path.push(cur);
        topColumn = null;
        lastSplit = null;
        continue;
      }
      break;
    }
    // cur 挂在水平父级下 = 一列。**在「有没有兄弟接空间」判定之前记录** ——
    // 列的兄弟是别的列，折叠这一列不影响它们，正是想要的目标。
    if (p.split.direction === "horizontal") topColumn = cur;
    // 「能接住空间」的兄弟 = 展开且有尺寸。折叠的兄弟自身也是条，接不住空间
    //（SplitView 只在有展开兄弟时才把空间给 centerIdx，全是条时剩空白）。
    const otherVisible = p.split.children.some((c, i) =>
      i !== p.index
      && !isSubtreeHidden(c)
      && (c.visibility || "expanded") === "expanded"
      && p.split.sizes[i] > 0);
    if (otherVisible) break;
    const owner = findOwnerTabOfNodeAnyRoot(p.split.id);
    if (owner) {
      if (owner.groupId === cur) break; // 异常数据防护：自指
      cur = owner.groupId;
      path.push(cur);
      topColumn = null;
      lastSplit = null;
      continue;
    }
    // 走进上层 split。根 split 不算折叠目标（折它 = 整棵树收起）
    if (findParentSplitAnyRoot(p.split.id)) lastSplit = p.split.id;
    cur = p.split.id;
  }
  const target = topColumn ?? lastSplit;
  if (target && target !== groupId) path.push(target);
  return path;
}

/** 确保 group 在父 split 中可见（当前 size<=0 时分配默认比例） */
function setVisibility(groupId: string, v: Visibility) {
  mapGroupAcrossRoots(groupId, (g) => ({ ...g, visibility: v === "expanded" ? undefined : v }));
}

/** 通用节点可见性（group 或 split 都支持）— split 级隐藏用于"整列"开关 */
function setNodeVisibility(nodeId: string, v: Visibility) {
  mapTreeAcrossRoots((n) =>
    n.id === nodeId ? { ...n, visibility: v === "expanded" ? undefined : v } : n
  );
}

/**
 * 收回/归还空间时找**同方向相邻**的兄弟（离自己最近、尺寸 > 0 的那个）。
 *
 * 早先用「最大的兄弟」接空间 —— 收起一个组，涨大的可能是隔了两个位置的
 * 另一个区域（用户实测：「其他跟他没关系的布局区域组件也会跳变」）。
 * 相邻优先：先看后面（右/下），没有再看前面（左/上），与视觉方向一致。
 */
function adjacentSiblingIndex(sizes: number[], idx: number): number {
  for (let d = 1; d < sizes.length; d++) {
    if (idx + d < sizes.length && sizes[idx + d] > 0) return idx + d;
    if (idx - d >= 0 && sizes[idx - d] > 0) return idx - d;
  }
  return -1;
}

function redistributeSizes(groupId: string, toZero: boolean) {
  const parent = findParentSplitAnyRoot(groupId);
  if (!parent || parent.split.children.length <= 1) return;
  const sizes = [...parent.split.sizes];
  if (toZero) {
    if (sizes[parent.index] <= 0) return;
    const freed = sizes[parent.index];
    sizes[parent.index] = 0;
    // 收回的空间给相邻兄弟
    const adj = adjacentSiblingIndex(sizes, parent.index);
    if (adj >= 0) sizes[adj] += freed;
  } else {
    if (sizes[parent.index] > 0) return;
    // 从相邻兄弟那里取
    const adj = adjacentSiblingIndex(sizes, parent.index);
    if (adj < 0) return;
    const defaultSize = 25;
    sizes[adj] = Math.max(25, sizes[adj] - defaultSize);
    sizes[parent.index] = defaultSize;
  }
  // 两种分支算出来的和都可能是 100 以外的数（例如兄弟只剩 10 时强给 25）。
  // 统一归一化，保证「任何操作后 sizes 和都是 100」这条不变量。
  const total = sizes.reduce((a, b) => a + b, 0);
  const normalized = total > 0 ? sizes.map((v) => (v / total) * 100) : sizes;
  mapTreeAcrossRoots((node) => node.type === "split" && node.id === parent.split.id ? { ...node, sizes: [...normalized] } : node);
}

/**
 * 把 group → 根路径上**每一层**拿 0 尺寸的槽位补成正数。
 *
 * `redistributeSizes` 只修**直接父级** —— 组嵌套在包装列里、那个列本身在
 * 更上层拿到 0（比如把整个右列收成了 0 宽），组自己拿到了 25% 也照样看不见
 * （用户实测：把「消息」拖到右边界，Toast 说已移动，界面上什么都没有）。
 * 逐层从最大的兄弟那里取 25，每次归一化回 100。
 */
function ensurePositiveSizesAlongPath(nodeId: string) {
  let cursor: string = nodeId;
  for (;;) {
    const p = findParentSplitAnyRoot(cursor);
    if (!p) break;
    if (p.split.sizes[p.index] <= 0 && p.split.children.length > 1) {
      const sizes = [...p.split.sizes];
      // 同样从**相邻**兄弟取（而不是最大兄弟）—— 恢复一列不该让远处的区域缩水
      const takeFrom = adjacentSiblingIndex(sizes, p.index);
      if (takeFrom >= 0) {
        const maxSize = sizes[takeFrom];
        const give = Math.min(25, maxSize / 2);
        sizes[takeFrom] = maxSize - give;
        sizes[p.index] = give;
        const total = sizes.reduce((a, b) => a + b, 0);
        const normalized = total > 0 ? sizes.map((v) => (v / total) * 100) : sizes;
        mapTreeAcrossRoots((node) =>
          node.type === "split" && node.id === p.split.id ? { ...node, sizes: [...normalized] } : node);
      }
    }
    cursor = p.split.id;
  }
}

/**
 * 把 group → 根路径上**所有折叠或隐藏的祖先 split** 还原成展开。
 *
 * 不能只用 findCollapsibleWrapper（它只认「挂在水平父级下的顶层列」）：
 * 包装列可能嵌在多级垂直 split 里 —— 点图标时只展开顶层列、真正的折叠
 * split 没动 → 面板永远打不开（用户实测：右边栏 activity bar 点图标没反应）。
 *
 * **hidden 同样要清**：整列隐藏（`toggleGroupHidden`/`toggleLeftColumn`）挂在
 * 祖先 split 上，被隐藏整列里的面板点「打开面板」/ 激活时必须真的把那列恢复可见，
 * 而不是只把组自己 expanded（组自己早就是 expanded）。尺寸归还由调用方
 * `ensurePositiveSizesAlongPath` 负责。
 */
function expandCollapsedAncestors(groupId: string) {
  let cursor: string = groupId;
  for (;;) {
    const p = findParentSplitAnyRoot(cursor);
    if (!p) break;
    const vis = p.split.visibility || "expanded";
    if (vis === "collapsed" || vis === "hidden") {
      const wasHidden = vis === "hidden";
      setNodeVisibility(p.split.id, "expanded");
      // hidden 祖先被隐藏时槽位被 redistributeSizes 收成了 0；恢复可见后要把
      // 空间还回来（与 applyVisibility 的 hidden→可见 分支一致）。只靠
      // ensurePositiveSizesAlongPath 不够 —— 它跳过 sizes<=0 的父级为单子的槽位，
      // 隐藏列若恰好是唯一子节点（常见：toggleLeftColumn 收成 0 后）就得靠这里。
      if (wasHidden) redistributeSizes(p.split.id, false);
    }
    cursor = p.split.id;
  }
}

export function ensureGroupVisible(groupId: string, defaultSize: number = 25) {
  setVisibility(groupId, "expanded");
  // 包装列(内部切割产生)若折叠着, 面板"打开了"仍看不见(整列是图标条)——
  // 逐层展开路径上所有折叠的祖先 split，与 toggleGroupCollapse 的连带收起对称。
  expandCollapsedAncestors(groupId);
  // 逐层修尺寸：从组自身槽位到最外层，任何为 0 的一层都会让面板不可见
  //（组被 hideGroup 过、或外层列早先被收成 0 宽——见 ensurePositiveSizesAlongPath）
  ensurePositiveSizesAlongPath(groupId);
  windowBus.emit(Events.LAYOUT_TREE_CHANGED, { tree }, { sticky: true });
}

/** 隐藏 group（size 设为 0，空间按比例分给兄弟节点） */
export function hideGroup(groupId: string) {
  setVisibility(groupId, "hidden");
  redistributeSizes(groupId, true);
  windowBus.emit(Events.LAYOUT_TREE_CHANGED, { tree }, { sticky: true });
}

// ── Tab 操作 ──

export function addTab(groupId: string, tab: TabInstance) {
  // **不按 panelId 去重**：同一个面板允许开多个 tab（各有独立的 tab.id），
  // 典型用途是把同一面板分两份看不同内容。唯一性只在 tab.id 上成立。

  // 注意「按面板找」的接口（activatePanel / togglePanelInTree / isPanelOpenInTree）
  // 只认**第一个**命中 —— 多开时那是预期语义（「打开这个面板」= 激活已有的实例）；
  // 要操作某个具体实例，用按 tabId 的接口（setActiveTab / removeTab）。
  mapGroupAcrossRoots(groupId, (g) => {
    if (g.tabs.some((t) => t.id === tab.id)) return g; // 同 id 才是重复，忽略
    return { ...g, tabs: [...g.tabs, tab], activeTabId: tab.id };
  });
}

export function removeTab(groupId: string, tabId: string) {
  if (blockIfEmptiesInnerLayout(isLastInnerTab(groupId, tabId))) return;
  mapGroupAcrossRoots(groupId, (g) => {
    const next = g.tabs.filter((t) => t.id !== tabId);
    const active = g.activeTabId === tabId
      ? (next[next.length - 1]?.id ?? null)
      : g.activeTabId;
    return { ...g, tabs: next, activeTabId: active };
  });
  // Auto-hide group if last tab was removed (except editor-area)
  // ⚠️ 浮窗/原生窗口根组（WindowTabGroup）没有 visibility 字段 —— 不要 hideGroup（票 28 验收）。
  // 票 98（Batch 53）：窗口（floating / tauri）内 `tab.layout` 的内部组同样是普通 TabGroup
  // （有 visibility），摘空后也要 hideGroup —— 旧判据 `rootKindOfId === "tree"` 把窗口
  // 这一支整个漏了，内部空组在渲染层留成「空组」占位块。只排除窗口**根组**本身，
  // 内部组一律按 tabs 空 → hideGroup。
  if (groupId !== G.editorArea) {
    const isWindowRoot = floatingPanels.some((f) => f.group.id === groupId)
      || tauriWindows.some((w) => w.group.id === groupId);
    if (!isWindowRoot) {
      const g = findGroupAnyRoot(groupId);
      if (g && g.tabs.length === 0) {
        hideGroup(groupId);
      }
    }
  }
}

export function setActiveTab(groupId: string, tabId: string) {
  // 内部组切换活动标签时，所属外层标签的 title/icon 跟着更新（外层组是 no-op）。
  changeGroupAcrossRoots(groupId, (g) => ({ ...g, activeTabId: tabId }));
}

/** 复合组内切换活跃子 tab */
export function setActiveChild(groupId: string, tabId: string, childId: string) {
  changeGroupAcrossRoots(groupId, (g) => ({
    ...g,
    tabs: g.tabs.map((t) =>
      t.id === tabId ? { ...t, activeChildId: childId } : t
    ),
  }));
}

/**
 * 从复合组中**移除**一个子 tab（纯移除，与 `removeChildFromFloatingTab` 对齐）。
 *
 * 早先这里会把被移除的子项 `result.push` 成一个新的独立 tab（注释写「拆出」）——
 * 但所有调用点（标签右键「关闭标签」、拖出建浮窗 cleanSource、`closePanelLocation`
 * 子标签、跨组拖动子标签）都是**关闭/移除**语义；拆出一个独立 tab 会让用户点「关闭」
 * 反而多出一个重复标签。整组拆出走 `dissolveCompoundGroup`，不在此保留。
 */
export function removeChildFromCompound(groupId: string, parentTabId: string, childId: string) {
  mapGroupAcrossRoots(groupId, (g) => ({
    ...g,
    tabs: g.tabs.map((t) => {
      if (t.id !== parentTabId || !t.children) return t;
      // 浅拷贝上摘子项/解散，原节点不动（不可变更新）
      const next = { ...t };
      return removeChildFromCompoundTab(next, childId) ? next : t;
    }),
  }));
}

/** 调整 tab 在组内的顺序 */
export function moveTab(groupId: string, tabId: string, beforeTabId: string | null) {
  mapGroupAcrossRoots(groupId, (g) => {
    const tab = g.tabs.find((t) => t.id === tabId);
    if (!tab) return g;
    const others = g.tabs.filter((t) => t.id !== tabId);
    if (beforeTabId === null) {
      return { ...g, tabs: [...others, tab] };
    }
    const idx = others.findIndex((t) => t.id === beforeTabId);
    if (idx === -1) return g;
    const next = [...others];
    next.splice(idx, 0, tab);
    return { ...g, tabs: next };
  });
}

/** 切换 tab 图标 */
export function setTabIcon(groupId: string, tabId: string, icon: IconSpec) {
  mapGroupAcrossRoots(groupId, (g) => ({
    ...g,
    tabs: g.tabs.map((t) => (t.id === tabId ? { ...t, icon } : t)),
  }));
}

/**
 * 改一个组的标签栏形态。
 *
 * `"activity"` = 竖排图标栏（像左侧边栏），`undefined` = 传统横排标签条。
 * 交给用户选而不写死方向：同样的组放在不同位置，合适的形态不一样
 * （竖栏配竖条、横栏配横条只是默认直觉，用户可能想反过来）。
 *
 * 刻意只暴露这两档：`activity-right` / `activity-bottom` 是给锚点组（左/右/底）
 * 用的固定变体，不属于用户日常要切的形态。
 */
export function setGroupTabStyle(groupId: string, style: "activity" | "activity-right" | undefined) {
  mapGroupAcrossRoots(groupId, (g) => {
    const { tabStyle: _drop, ...rest } = g;
    void _drop;
    return style ? { ...rest, tabStyle: style } : rest;
  });
}

/**
 * 这个组是不是窗口**最右边缘**的那一列。
 *
 * 用来决定竖排图标条该放左边还是右边：放在右侧边栏时，条贴着窗口外沿
 * （右边）比贴着内容（左边）更自然 —— 用户实测反馈。
 *
 * 判据：沿父链向上走，每一层如果是 **horizontal** split，这个子树都必须是的
 * 「最后一个可见子节点」；只要有一层不是（右边还有可见兄弟），就不算最右。
 */
export function isRightmostColumn(root: LayoutNode, groupId: string): boolean {
  let cursor: string = groupId;
  let sawHorizontal = false;
  while (true) {
    const p = findParentSplit(root, cursor);
    if (!p) break;
    if (p.split.direction === "horizontal") {
      sawHorizontal = true;
      const rightSide = p.split.children.slice(p.index + 1);
      // 右边还有**可见**兄弟 → 这一列不是最右。
      // 用 isSubtreeHidden（与渲染层 getVis 同一判据）：子树全 hidden 的 split
      // 自身 visibility 还是 expanded，只查直接兄弟会把整列的隐藏包装当成可见。
      if (rightSide.some((c) => !isSubtreeHidden(c))) return false;
    }
    cursor = p.split.id;
  }
  // 从没经过任何横向分割（根组 / 纯纵向堆叠）→ 没有「右侧」的概念
  return sawHorizontal;
}

/**
 * across-roots 版的 isRightmostColumn：找到所属根 → 用该 root 调 isRightmostColumn。
 *
 * 浮窗/原生窗口的组本身是根 → 沿父链走不到任何横向 split → false（浮窗里没有
 * 「右侧边」概念，这也是可接受的结果）。
 */
export function isRightmostColumnAnyRoot(groupId: string): boolean {
  for (const root of allLayoutRoots()) {
    if (findGroup(root, groupId)) return isRightmostColumn(root, groupId);
  }
  return false;
}

/**
 * 设置标签标题/图标的来源。
 *
 * `undefined` = 回到默认（本标签自己的面板）；`"active"` = 跟随当前活动内层面板；
 * 其它 = 固定跟随某个内层标签。
 */
export function setTabTitleSource(groupId: string, tabId: string, source: string | undefined) {
  mapGroupAcrossRoots(groupId, (g) => ({
    ...g,
    tabs: g.tabs.map((t) => {
      if (t.id !== tabId) return t;
      const { titleSource: _drop, ...rest } = t;
      void _drop;
      const next: TabInstance = source ? { ...rest, titleSource: source } : rest;
      // 立即反映到标题/图标（与 iconOverride 同理：别等下次刷新）
      if (!t.layout) return next;
      const m = mirrorInnerMeta(next);
      return { ...next, title: m.title, icon: m.icon };
    }),
  }));
}

/**
 * 列出「主面板」候选 —— 供右键菜单展示。
 *
 * 第一项是标签自己的面板（默认），随后是「跟随当前内层面板」与各内层标签。
 */
export function listTitleSourceCandidates(tab: TabInstance): {
  value: string | undefined;
  label: string;
  kind: "self" | "active" | "inner";
}[] {
  const def = getPanel(tab.panelId);
  const out: { value: string | undefined; label: string; kind: "self" | "active" | "inner" }[] = [
    { value: undefined, label: def?.title ?? tab.title, kind: "self" },
  ];
  if (!tab.layout) return out;

  out.push({ value: "active", label: "active", kind: "active" });
  const walk = (n: LayoutNode) => {
    if (n.type === "group") {
      for (const t of n.tabs) {
        // 与外层同面板的那份跳过（它就是「自身」）
        const same = t.panelId === tab.panelId;
        if (!same) out.push({ value: t.id, label: getPanel(t.panelId)?.title ?? t.title, kind: "inner" });
      }
      return;
    }
    n.children.forEach(walk);
  };
  walk(tab.layout);
  return out;
}

/**
 * 设置/清除用户指定的图标覆盖。
 *
 * 传 undefined = 恢复自动（带内部布局的标签回到「跟随活动内层面板」，
 * 复合标签回到第一个子面板的图标）。
 */
export function setTabIconOverride(groupId: string, tabId: string, icon: IconSpec | undefined) {
  mapGroupAcrossRoots(groupId, (g) => ({
    ...g,
    tabs: g.tabs.map((t) => {
      if (t.id !== tabId) return t;
      const { iconOverride: _drop, ...rest } = t;
      void _drop;
      const next: TabInstance = icon ? { ...rest, iconOverride: icon } : rest;
      /**
       * **同时更新实际渲染用的 `icon`**。
       *
       * 标签条渲染的是 `iconFor(tab.icon)`，而 `icon` 平时由镜像
       * （`mirrorInnerMeta`，只在标题刷新 / 内层切换时跑）维护。只写
       * `iconOverride` 而不动 `icon`，用户点完图标后**界面上不会变**，
       * 要等下一次标题刷新才生效（实测：菜单已显示 ✓、标签还是旧图标）。
       */
      if (icon) return { ...next, icon };
      // ── 清除覆盖（票 107 / Batch 62）→ 按标签形状回到各自的「自动图标」──
      // 只看 `icon` 有没有在前一轮被写成覆盖值不够：`iconFor(t.icon)` 渲染的是
      // `icon`，只删 `iconOverride` 字段、不动 `icon` 的话界面上「跟随自动」后
      // 图标仍是上次选的那个（floats-only / 复合 / 普通单面板都中招）。
      //  · 带内部布局 → 回到镜像（内层活动面板的图标，既有行为）；
      //  · 复合标签 → `compoundGroup`（`mergeIntoTab` / `moveChildBetweenTabs` 建复合时设的自动值）；
      //  · 其余（floats-only / 普通单面板）→ 自己面板的 registry 图标，取不到再留原 icon。
      if (t.layout && !t.children?.length) {
        const mirrored = mirrorInnerMeta({ ...t, iconOverride: undefined });
        return { ...next, icon: mirrored.icon };
      }
      if (t.children?.length) return { ...next, icon: "compoundGroup" };
      return { ...next, icon: getPanel(t.panelId)?.icon ?? t.icon };
    }),
  }));
}

/** 切换「折叠条悬停自动展开」。false 时把字段删掉（与从未设过等价）。 */
export function setGroupHoverExpand(groupId: string, on: boolean) {
  mapGroupAcrossRoots(groupId, (g) => {
    const { hoverExpand: _drop, ...rest } = g;
    void _drop;
    return on ? { ...rest, hoverExpand: true } : rest;
  });
}

/** 切换「面板更新时自动展开」。false 时把字段删掉（与从未设过等价）。 */
export function setGroupAutoExpandOnUpdate(groupId: string, on: boolean) {
  mapGroupAcrossRoots(groupId, (g) => {
    const { autoExpandOnUpdate: _drop, ...rest } = g;
    void _drop;
    return on ? { ...rest, autoExpandOnUpdate: true } : rest;
  });
}

/** 自动收回的延时（用户要求 5 秒）。 */
export const AUTO_COLLAPSE_DELAY_MS = 5000;

const autoCollapseTimers = new Map<string, ReturnType<typeof setTimeout>>();

/** 定时器到点但被「内容阻塞」推迟收回的组（解除后由 resumePendingAutoCollapse 重新计时）。 */
const pendingAutoCollapse = new Set<string>();

/**
 * 自动收回前检查：组内是否还有**不该收走**的东西。
 *
 * 用户要求（聊天面板特殊）：输入框有内容时不收，清空后恢复收回；审批弹层
 * （AI 发起的权限确认）展示期间也不收 —— 收走了用户就看不到/答不了。
 *
 * 判定走渲染层提供的 DOM 标记（与焦点检查同一模式，store 不反向依赖组件模块）：
 *  · `[data-chat-input-has-content="1"]` — InputArea 在输入框有内容时打的标记
 *  · `[data-permission-prompt]`         — PermissionPrompt 的根节点存在即阻塞
 */
function autoCollapseBlocked(groupId: string): boolean {
  if (typeof document === "undefined") return false;
  // 正在交互的全局浮层（右键菜单 / 模态对话框）→ 不收（2026-12-17，与悬停收回
  // 同一套判据：这两个渲染在 App 根或独立浮层里，不在组的 DOM 内，查不到组内标记）。
  if (document.querySelector("[data-modal-root], [data-ctx-menu]")) return true;
  const el = document.querySelector(`[data-group-id="${groupId}"]`);
  if (!el) return false;
  return !!el.querySelector('[data-chat-input-has-content="1"], [data-permission-prompt]');
}

/** 给某组安排（或重排）一次自动收回。被阻塞时推迟并轮询重查。 */
function scheduleAutoCollapse(groupId: string) {
  cancelAutoCollapse(groupId);
  autoCollapseTimers.set(groupId, setTimeout(() => {
    autoCollapseTimers.delete(groupId);
    // 到点先看阻塞：输入框还有字 / 审批弹层还开着 → 不收，下一轮再查。
    // ⚠️ add 必须放在 schedule **之后** —— schedule 内部的 cancelAutoCollapse
    // 会清 pending（它要覆盖「用户手动操作」的取消语义），顺序反了标记就丢了。
    if (autoCollapseBlocked(groupId)) {
      scheduleAutoCollapse(groupId);
      pendingAutoCollapse.add(groupId);
      return;
    }
    pendingAutoCollapse.delete(groupId);
    // 收回：只收「仍然展开着」的组 —— 期间用户自己收起/改布局就不重复动
    const g = findGroupAnyRoot(groupId);
    if (g && (g.visibility || "expanded") === "expanded") {
      setGroupCollapsed(groupId);
    }
  }, AUTO_COLLAPSE_DELAY_MS));
}

/**
 * 阻塞条件解除（输入框清空 / 审批处理完毕）时由持有方调用：
 * 被推迟的收回**重新开始 5 秒计时**（恢复原来的自动收回逻辑）。
 */
export function resumePendingAutoCollapse() {
  for (const groupId of [...pendingAutoCollapse]) {
    const g = findGroupAnyRoot(groupId);
    if (!g || (g.visibility || "expanded") !== "expanded") {
      pendingAutoCollapse.delete(groupId);
      continue;
    }
    if (autoCollapseBlocked(groupId)) continue; // 还没解除（例如审批后输入框里又有字）
    pendingAutoCollapse.delete(groupId);
    scheduleAutoCollapse(groupId);
  }
}

/** 取消某个组待执行的自动收回（用户手动操作 / 重新触发时调用）。 */
export function cancelAutoCollapse(groupId: string) {
  pendingAutoCollapse.delete(groupId);
  const t = autoCollapseTimers.get(groupId);
  if (t !== undefined) {
    clearTimeout(t);
    autoCollapseTimers.delete(groupId);
  }
}

/**
 * 面板数据更新时的处理入口 —— 由 `Events.PANEL_UPDATED` 驱动。
 *
 * 语义（用户要求）：找到承载该面板的组 → 若它开了「更新时自动展开」且**正折叠着**
 * → 展开并激活该标签 → 5 秒后自动收回。
 *
 * 返回是否真的处理了（供测试与调试）。
 *
 * 两个刻意的边界：
 *  - **已展开的组不处理**：数据更新不该强行把用户切到别的标签。
 *  - 收回前若用户手动折叠/展开过，`cancelAutoCollapse` 会取消（见 toggleGroupCollapse）。
 */
export function handlePanelDataUpdate(panelId: string): boolean {
  // 面板可多处挂载：逐处找「开了自动展开且正折叠着」的组，第一处符合条件的生效。
  // 遍历**所有根**（主树 + 各浮窗 group + 各原生窗口 group）—— 浮窗/原生窗口里带
  // tab.layout 的内层组开了 autoExpandOnUpdate + 折叠时也要触发（Batch 13 / 票 33）。
  for (const root of allLayoutRoots()) for (const located of locateAllTabsInTree(root, panelId)) {
    const group = findGroupAnyRoot(located.groupId);
    if (!group || group.autoExpandOnUpdate !== true) continue;
    if ((group.visibility || "expanded") !== "collapsed") continue;

    // 展开 + 激活（与「点图标展开」同一语义；顺序与 revealTreeLocation 一致：外层先、内层后）
    //  · 内部布局命中：外层标签不是当前标签时，内层子树是 display:none —— 先展开外层组并切到
    //    外层标签，内层激活才落在用户看得见的那一块上。
    //  · 复合子标签命中：located.tabId 是父标签、located.childTabId 才是子项 —— 切到父标签后
    //    还要 setActiveChild，否则组展开后仍停在旧的 activeChildId。
    //  · 标签内部浮窗（票 54）：浮窗最小化时整块是 display:none —— 展开组之后还要走
    //    revealTabFloat 把 minimized 清掉（并切到浮窗里的目标标签），否则「展开」承诺落空。
    if (located.tabFloatId && located.floatHostTabId) {
      // 票 49：命中 floats 内层 layout —— 与 revealTreeLocation 同序按层激活：
      //  1. 浮窗宿主标签层（带 floats 的 `host-tab`）
      //  2. 内层 layout 宿主层（`outerGroupId` 里的 `ft-host`）
      //  3. 内层组/标签（下面 ensureGroupVisible + setActiveTab(group.id, ...)）
      // 票 67：宿主本身位于更外层 layout 里时先补 owner 链。
      if (located.floatHostGroupId) {
        revealOuterChain(located.floatHostGroupId);
        ensureGroupVisible(located.floatHostGroupId);
        setActiveTab(located.floatHostGroupId, located.floatHostTabId);
      }
      if ("outerTabId" in located) {
        revealOuterChain(located.outerGroupId);
        ensureGroupVisible(located.outerGroupId);
        setActiveTab(located.outerGroupId, located.outerTabId);
      }
    } else if ("outerTabId" in located) {
      revealOuterChain(located.outerGroupId);
      ensureGroupVisible(located.outerGroupId);
      setActiveTab(located.outerGroupId, located.outerTabId);
    }
    ensureGroupVisible(group.id);
    setActiveTab(group.id, located.tabId);
    if (located.childTabId) {
      setActiveChild(group.id, located.tabId, located.childTabId);
    }
    if (located.tabFloatId) {
      // 票 54：取消浮窗最小化并把浮窗切到目标标签（最小化的浮窗整块 display:none，不清掉的话
      // 上面展开的组 / 切过去的标签用户都看不见）。走与 revealTreeLocation / activateLocation
      // 同一个 revealTabFloat：它按 innerGroupId 找浮窗内的目标组（票 49 场景下 `located.tabId`
      // 是内层标签 `ia`、`located.groupId` 是内层组 `inner-a`，不能拿 `located.tabId` 去切
      // float group 本身的 activeTabId），并且只删 minimized 字段、不做别的状态改动。
      // 顺序放最后：宿主层（outer-g / fg-1-group / 内层组）上面已激活，由内向外层序不变。
      revealTabFloat(located.tabFloatId, located.groupId, located.tabId, located.childTabId);
    }

    // 简单提示「数据有变动，预览 5 秒」—— success 级才会进 Toast（info 只进历史）；
    // 3 秒自动消失，正好引导用户在这段窗口里看预览。
    const title = group.tabs.find((t) => t.id === located.tabId)?.title ?? group.id;
    addStatusMessage(t("layout.autoExpandedForUpdate", { panel: title }), "success");

    // 5 秒后收回。两道守卫都刻意**不**在这里做：
    //  · 焦点守卫已删（插入文字会程序化聚焦，焦点一进来就永不收，承诺落空）；
    //  · 「输入框有内容 / 审批弹层开着」的阻塞放在 scheduleAutoCollapse 里按
    //    DOM 标记判定 —— 阻塞期间推迟并轮询，解除后由 resumePendingAutoCollapse 重排。
    scheduleAutoCollapse(group.id);
    return true;
  }
  return false;
}

/** 强制把组收成折叠态（含包装列连带，规则与 toggleGroupCollapse 一致）。 */
export function setGroupCollapsed(groupId: string) {
  const group = findGroupAnyRoot(groupId);
  if (!group) return;
  // Batch 56 / 票 101：与前文注释「规则与 toggleGroupCollapse 一致」对齐 ——
  // 折叠上移（computeCollapsePath）原先只存在于 toggleGroupCollapse 的折叠分支，
  // 走这里的 scheduleAutoCollapse 收回会留下「内部布局只剩一条折叠条 + 空白」。
  // `tab.floats` 里的组（内部浮窗的组）**不**上移：它的 collapsed 是自身收成条，
  // 不涉外部空间（票 54 锁定 fg-1-group 自动收回后 visibility === "collapsed"）。
  if (findTabFloatIdOfGroup(groupId) === null) {
    const path = computeCollapsePath(groupId);
    const target = path[path.length - 1];
    const targetIsGroup = !!findGroupAnyRoot(target);
    if (path.length > 1 && targetIsGroup) {
      // 宿主分支：路径上的中间组恢复展开，只折宿主
      for (const id of path.slice(0, -1)) setVisibility(id, "expanded");
    } else if (path.length > 1) {
      // 包装列分支：组保持折叠、整列折叠
      setVisibility(groupId, "collapsed");
    }
    applyVisibility(target, "collapsed");
    if (path.length > 1) return;
  }
  applyVisibility(groupId, "collapsed");
  const isActivityStyle = group.tabStyle === "activity" || group.tabStyle === "activity-right";
  const wrapper = isActivityStyle ? findCollapsibleWrapperAnyRoot(groupId) : null;
  if (wrapper) {
    setNodeVisibility(wrapper, "collapsed");
  }
}

/** 切换「单标签也显示标签栏」。false 时把字段删掉（与从未设过等价）。 */
export function setGroupAlwaysShowTabBar(groupId: string, on: boolean) {
  mapGroupAcrossRoots(groupId, (g) => {
    const { alwaysShowTabBar: _drop, ...rest } = g;
    void _drop;
    return on ? { ...rest, alwaysShowTabBar: true } : rest;
  });
}

/**
 * 该组的标签栏当前是不是竖排。
 *
 * 只有 `activity`（左侧竖栏）与 `activity-right`（右侧竖栏）是竖的；
 * **`activity-bottom` 是横排**（底部横条）。把它算成竖排会让菜单文案反掉 ——
 * 用户看到一个横条，菜单却提示「改为横排」（实测）。
 */
export function isGroupBarVertical(groupId: string): boolean {
  const style = findGroupAnyRoot(groupId)?.tabStyle;
  return style === "activity" || style === "activity-right";
}

/** 跨全部根找可折叠的包装列（先定位所属根，再只算那棵根 —— 包装列按根语义算）。 */
function findCollapsibleWrapperAnyRoot(groupId: string): string | null {
  const kind = rootKindOfId(groupId);
  if (!kind) return null;
  if (kind === "tree") return findCollapsibleWrapper(tree, groupId);
  if (kind === "floating") {
    const fp = floatingPanels.find((f) => findGroup(f.group as LayoutNode, groupId));
    return fp ? findCollapsibleWrapper(fp.group as LayoutNode, groupId) : null;
  }
  const tw = tauriWindows.find((w) => findGroup(w.group as LayoutNode, groupId));
  return tw ? findCollapsibleWrapper(tw.group as LayoutNode, groupId) : null;
}

/** 调整复合子 tab 在父 tab 内的顺序 */
export function moveChild(groupId: string, parentTabId: string, childId: string, beforeChildId: string | null) {
  mapGroupAcrossRoots(groupId, (g) => ({
    ...g,
    tabs: g.tabs.map((t) => {
      if (t.id !== parentTabId || !t.children) return t;
      const child = t.children.find((c) => c.id === childId);
      if (!child) return t;
      const others = t.children.filter((c) => c.id !== childId);
      if (beforeChildId === null) {
        return { ...t, children: [...others, child] };
      }
      const idx = others.findIndex((c) => c.id === beforeChildId);
      if (idx === -1) return t;
      const next = [...others];
      next.splice(idx, 0, child);
      return { ...t, children: next };
    }),
  }));
}

/** 从复合 tab 中拖一个子 tab 到同组另一个 tab 的 children 中（或图标上）
 *
 *  互斥守卫：**目标 tab 带内部布局（`layout`）时不改树、直接返回** —— 合并会把
 *  `children` 加到带 `layout` 的标签上，破坏「children 与 layout 不并存」不变量，
 *  重启反序列化时 layout 被丢弃。守卫必须在移除源之前完成。 */
export function moveChildBetweenTabs(groupId: string, sourceParentId: string, childId: string, targetTabId: string) {
  const targetTab = findGroupAnyRoot(groupId)?.tabs.find((t) => t.id === targetTabId);
  if (targetTab?.layout) return;
  mapGroupAcrossRoots(groupId, (g) => {
      // 在 map 外部先找到要移动的 child，避免闭包作用域问题
      const sourceParent = g.tabs.find((t) => t.id === sourceParentId);
      const removed = sourceParent?.children?.find((c) => c.id === childId);
      if (!removed) return g;

      return {
        ...g,
        tabs: g.tabs.map((t) => {
          // 从源父 tab 移除 child
          if (t.id === sourceParentId && t.children) {
            const childIdx = t.children.findIndex((c) => c.id === childId);
            const remain = t.children.filter((_, i) => i !== childIdx);
            if (remain.length <= 1) {
              // 剩 1 个子面板 → 源复合组自动解散，图标/标题回归剩余子面板
              const last = remain[0] ?? removed;
              return { ...t, panelId: last.panelId, title: last.title, icon: last.icon ?? "default", children: undefined, activeChildId: undefined };
            }
            return { ...t, children: remain, activeChildId: t.activeChildId === childId ? (remain[0]?.id ?? null) : t.activeChildId };
          }
          // 加到目标 tab 的 children
          if (t.id === targetTabId) {
            const newChild: TabInstance = {
              id: `child-${removed.panelId}-${crypto.randomUUID().slice(0, 8)}`,
              panelId: removed.panelId,
              title: removed.title,
              icon: removed.icon,
            };
            const existing = t.children ?? (t.panelId ? [{ id: `child-${t.panelId}-${crypto.randomUUID().slice(0, 8)}`, panelId: t.panelId, title: t.title, icon: t.icon }] : []);
            const wasSingle = !t.children;
            return {
              ...t,
              panelId: "",
              icon: wasSingle ? "compoundGroup" : t.icon,
              children: [...existing, newChild],
              activeChildId: t.activeChildId ?? existing[0]?.id ?? newChild.id,
            };
          }
          return t;
        }),
      };
    });
}

/** 将 source 标签合并为 target 标签的复合子组
 *
 *  互斥守卫：**目标标签带内部布局（`layout`）或来源标签带 `layout` / `floats` 时
 *  整次调用不改树、直接返回**。
 *  · 目标带 layout：合并会把 children 加到带 layout 的标签上，破坏互斥不变量；
 *  · 来源带 layout：把来源整个并进别人的 children 会丢掉它自己的内部布局；
 *  · 来源带 floats：把来源整个并进别人的 children 会丢掉它自己的内部浮窗
 *    （`floats` 随来源对象一起被丢弃，静默消失）。目标带 floats 仍允许 ——
 *    目标的 floats 保留在目标标签上，与 children 并存是合法形态（Batch 34）。
 *  守卫必须在**移除来源之前**完成 —— 早先先 `mapGroup` 摘掉来源、再回头合并，
 *  拒绝路径下源已被摘掉，树被破坏。 */
export function mergeIntoTab(groupId: string, targetTabId: string, sourceGroupId: string, sourceTabId: string) {
  const targetTab = findGroupAnyRoot(groupId)?.tabs.find((t) => t.id === targetTabId);
  const sourceTab = findGroupAnyRoot(sourceGroupId)?.tabs.find((t) => t.id === sourceTabId);
  if (targetTab?.layout || sourceTab?.layout || (sourceTab?.floats?.length ?? 0) > 0) return;
  if (!sourceTab) return;
  if (!targetTab) return;

  // 票 104（Batch 59）：内部布局的最后一个标签不能合并走 —— 本函数直接从源组 filter 摘标签
  // （不走 removeTab），会绕过 removeTab 开头的 `isLastInnerTab` 保护 → 内部布局被摘空。
  // 与 removeTab 同一语义：warn + 不改树。
  if (isLastInnerTab(sourceGroupId, sourceTabId)) {
    addStatusMessage(t("layout.lastInnerTabBlocked"), "warn");
    return;
  }

  // 从源组取出（source 与 target 可能属于不同的根 —— 票 27：各自按所属根写回）
  mapGroupAcrossRoots(sourceGroupId, (g) => {
    const next = g.tabs.filter((t) => t.id !== sourceTabId);
    const active = g.activeTabId === sourceTabId
      ? (next[next.length - 1]?.id ?? null)
      : g.activeTabId;
    return { ...g, tabs: next, activeTabId: active };
  });

  // 合并到目标 tab 的 children（重新查所属根；若同根也不受影响）
  mapGroupAcrossRoots(groupId, (g) => ({
    ...g,
    tabs: g.tabs.map((t) => {
      if (t.id !== targetTabId) return t;
      const existing = t.children ?? (t.panelId ? [{ id: t.id, panelId: t.panelId, title: t.title, icon: t.icon }] : []);
      // 若 source 已是复合组 → 展开所有子 tab；否则创建单个 child
      const incoming: TabInstance[] = sourceTab.children?.length
        ? sourceTab.children.map((c) => ({
            id: `child-${c.panelId}-${crypto.randomUUID().slice(0, 8)}`,
            panelId: c.panelId,
            title: c.title,
            icon: c.icon,
          }))
        : [{
            id: `child-${sourceTab.panelId}-${crypto.randomUUID().slice(0, 8)}`,
            panelId: sourceTab.panelId,
            title: sourceTab.title,
            icon: sourceTab.icon,
          }];
      const wasSingle = !t.children; // 首次合并 → 生成组图标
      return {
        ...t,
        panelId: "",
        icon: wasSingle ? "compoundGroup" : t.icon,
        children: [...existing, ...incoming],
        activeChildId: t.activeChildId ?? existing[0]?.id ?? incoming[0]?.id,
      };
    }),
  }));
}

/** 解散复合组：把复合 tab 的子面板拆成同组的独立 tab（右键「解散分组」） */
export function dissolveCompoundGroup(groupId: string, tabId: string) {
  mapGroupAcrossRoots(groupId, (g) => {
      const idx = g.tabs.findIndex((t) => t.id === tabId);
      if (idx === -1) return g;
      const comp = g.tabs[idx];
      if (!comp.children?.length) return g;
      let singles: TabInstance[] = comp.children.map((c) => ({
        id: `tab-${c.panelId}-${crypto.randomUUID().slice(0, 8)}`,
        panelId: c.panelId,
        title: c.title,
        icon: c.icon ?? "default",
      }));
      const activeChild = comp.children.find((c) => c.id === comp.activeChildId);
      const newActiveId =
        singles.find((s) => s.panelId === activeChild?.panelId)?.id ??
        singles[0]?.id ??
        null;
      // 票 103（Batch 58）：复合标签自带的 `tab.floats` 随 children 拆成 singles 后只剩
      // 新建标签（只复制 panelId/title/icon）→ floats 静默丢、`findPanelLocation` 变 null。
      // 与 mergeIntoTab（Batch 57）/ createFloatingFromTab 同一语义：不丢 → 搬到活动 single 上。
      if (comp.floats?.length) {
        const activeIdx = singles.findIndex((s) => s.id === newActiveId);
        const targetIdx = activeIdx >= 0 ? activeIdx : 0;
        if (targetIdx >= 0 && singles[targetIdx]) {
          singles = singles.map((s, i) => (i === targetIdx ? { ...s, floats: comp.floats } : s));
        }
      }
      const tabs = [...g.tabs];
      tabs.splice(idx, 1, ...singles);
      return {
        ...g,
        tabs,
        activeTabId: g.activeTabId === tabId ? newActiveId : g.activeTabId,
      };
  });
}

// ── Tab 自带布局：创建 / 解散 / 最后一组保护 ──
//
// 互斥不变量：一个标签要么有 children（复合），要么有 layout，不能同时有。
// 嵌套：模型允许任意深度，UI 只做一层 —— 内部布局里的标签不再提供创建入口。
//
// **id 重复**：创建时原标签对象整个移进 `tab.layout`，所以同一个 tabId 在外层
// 与内部各有一份（外层那份带着 layout，内部那份不带）。内部布局的根 split 收起后
// 内部布局可能直接是一个组 —— 所以「是不是内部」要看所在**组**的位置，不能看标签自身。

/** 树中该 tabId 的所有位置（item = 该组里的那份；ownerTabId 非 null = 位于某标签 layout 内） */
type TabHit = { groupId: string; item: TabInstance; ownerTabId: string | null };
function findTabHits(tabId: string): TabHit[] {
  const hits: TabHit[] = [];
  const visit = (node: LayoutNode, ownerTabId: string | null) => {
    if (node.type === "group") {
      for (const t of node.tabs) {
        if (t.id === tabId) hits.push({ groupId: node.id, item: t, ownerTabId });
      }
      // 内部布局的宿主仍是外层标签 → ownerTabId 传 t.id
      for (const t of node.tabs) {
        if (t.layout) visit(t.layout, t.id);
        // 票 47：`tab.floats[].group` 是独立的外层作用域 —— 浮窗组里的标签不是内部标签
        // （ownerTabId = null）；但它自己的 `t.layout` 仍以 t.id 为宿主。
        for (const fp of t.floats ?? []) visit(fp.group as unknown as LayoutNode, null);
      }
      return;
    }
    for (const c of node.children) visit(c, ownerTabId);
  };
  // 票 27：跨全部根搜索 —— 浮窗/原生窗口里的组与内部布局也要能按 tabId 找到。
  for (const root of allLayoutRoots()) visit(root, null);
  return hits;
}

/** 组 id 是否只出现在某个标签的 layout 里（即内部组） */
export function isInnerGroupId(groupId: string): boolean {
  let inLayout = false;
  const visit = (node: LayoutNode, inside: boolean) => {
    if (inLayout) return;
    if (node.type === "group") {
      if (node.id === groupId && inside) inLayout = true;
      for (const t of node.tabs) {
        if (t.layout) visit(t.layout, true);
        // 票 47：`tab.floats[].group` 是独立的外层作用域（浮窗组里的标签是它自己 layout
        // 的外层标签，不是「内部组」）→ inside=false；其 `t.layout` 内的组仍是内部组。
        for (const fp of t.floats ?? []) visit(fp.group as unknown as LayoutNode, false);
      }
      return;
    }
    for (const c of node.children) visit(c, inside);
  };
  for (const root of allLayoutRoots()) visit(root, false);
  return inLayout;
}

/**
 * 外层标签：groupId 的直接成员且该组不是内部组。
 * （内部布局根收起为单组后，内外两份标签 id 相同且都不带 layout —— 只能靠组判定。）
 */
/**
 * 某个组所属的外层标签（组不在任何内部布局里 → null）。
 *
 * 用于「内部组切换活动标签 → 外层标签的 title/icon 跟着更新」这一件事。
 * 只找最近的一层 owner：内部布局只做一层嵌套（见 PRD）。
 */
export function findOwnerOfInnerGroup(
  root: LayoutNode,
  groupId: string,
): { groupId: string; tabId: string } | null {
  if (root.type === "split") {
    for (const c of root.children) {
      const f = findOwnerOfInnerGroup(c, groupId);
      if (f) return f;
    }
    return null;
  }
  for (const t of root.tabs) {
    // 票 77（Batch 37）：嵌套 `tab.layout`（内层标签自己也带 layout）时，`findGroup` 会一路
    // 递归进深层组而把「最近宿主」误判成眼前的外层标签 —— 先递归找更近的宿主，找到就返回它，
    // 否则才归到眼前这层（`root.id / t.id`）。单层 `tab.layout` 时递归返回 null，行为不变。
    if (t.layout && findGroup(t.layout, groupId)) {
      const nearer = findOwnerOfInnerGroup(t.layout, groupId);
      return nearer ?? { groupId: root.id, tabId: t.id };
    }
    // 票 42：`tab.floats` 也是树的一部分 —— 内部浮窗里的 layout 同样属于宿主标签
    // 票 86（Batch 42）：先找更近的宿主（与 Batch 37 的 `t.layout` 分支对齐）——
    // 浮窗 group 里嵌套的 `tab.layout` / 内层 `tab.floats` 归到更近的外层标签；
    // 找不到更近宿主才归到眼前这层（split 根 float 的直子组等既有语义保留）。
    for (const fp of t.floats ?? []) {
      const g = fp.group as unknown as LayoutNode;
      const inner = findOwnerOfInnerGroup(g, groupId);
      if (inner) return inner;
      if (findGroup(g, groupId)) return { groupId: root.id, tabId: t.id };
    }
  }
  return null;
}

/**
 * across-roots 版的 findOwnerOfInnerGroup：浮窗/原生窗口里的内部布局也能找到 owner。
 * 纯函数 `findOwnerOfInnerGroup(root, id)` 保留签名与语义（只处理传入 root）。
 */
export function findOwnerOfInnerGroupAnyRoot(groupId: string): { groupId: string; tabId: string } | null {
  for (const root of allLayoutRoots()) {
    const f = findOwnerOfInnerGroup(root, groupId);
    if (f) return f;
  }
  return null;
}

/**
 * 票 80（Batch 38）：内部组真正能挂 `tab.floats` 的外层标签。
 *
 * 沿 `findOwnerOfInnerGroupAnyRoot` 的 owner 链逐层**实测** `findOuterTabRef(groupId, tabId)` 非 null
 * 的那一层 —— 单层 → `{ outer-g, host-tab }`；双层嵌套 → 最外层 `{ win-group, host-tab }`
 * （中层 `mid-g/ih` 是内部组，`findOuterTabRef` 返回 null 接不住 floats）；
 * floats 内层 → 其外层标签（与 `findOuterTabRef` 一致）。
 * `seen` + 16 层防环；链断或找不到 → null。
 */
export function findFloatHostOfInnerGroup(innerGroupId: string): { groupId: string; tabId: string } | null {
  const seen = new Set<string>();
  let cur: { groupId: string; tabId: string } | null = findOwnerOfInnerGroupAnyRoot(innerGroupId);
  for (let depth = 0; cur && depth < 16; depth++) {
    const key = `${cur.groupId}\u0000${cur.tabId}`;
    if (seen.has(key)) break;
    seen.add(key);
    if (findOuterTabRef(cur.groupId, cur.tabId)) return { groupId: cur.groupId, tabId: cur.tabId };
    // 这一层是内部组（接不住 floats）→ 对 owner 再取 owner，往上找一层
    cur = findOwnerOfInnerGroupAnyRoot(cur.groupId);
  }
  return null;
}

/**
 * 内部组换了活动标签后，把它所属外层标签的 title/icon 同步过来。
 *
 * **panelId 不动**（原因见 mirrorInnerMeta）。不是内部组 → 原样返回（零成本）。
 * 做成纯变换在 setTree 之前套用 —— 一次 emit，不会产生「先渲染旧标题再闪成新标题」。
 */
function withSyncedOwnerTitle(root: LayoutNode, innerGroupId: string): LayoutNode {
  const owner = findOwnerOfInnerGroup(root, innerGroupId);
  if (!owner) return root;
  return syncOwnerTitleFor(root, owner, innerGroupId);
}

/**
 * 票 92（Batch 47）：`withSyncedOwnerTitle` 的后半段 —— owner 由调用方显式传入，不再现场找。
 *
 * 为什么拆：`closeGroup` 删的是 `innerGroupId` 本身 → 删完后 `innerGroupId` 已不在树里，
 * `findOwnerOfInnerGroup(root, 被删组 id)` 恒返回 null（旧写法 `withSyncedOwnerTitle(removeAndMerge(tree, groupId), groupId)`
 * 从来没起过作用）。所以 `closeGroup` 要在**删之前**取 owner，删完再把 owner 传进来；
 * `innerGroupId` 此时是宿主 layout 里**幸存**的组 id（由调用方从宿主 layout 先序取第一个组）。
 */
function syncOwnerTitleFor(
  root: LayoutNode,
  owner: { groupId: string; tabId: string },
  innerGroupId: string,
): LayoutNode {
  /**
   * 票 62（Batch 28）：`tab.floats[].group` 自 Batch 25 起可以是 **split 根**（没有 `.tabs`）。
   * 遍历 float group 找「带 layout 的 tab」必须递归 children —— 不能直接 `group.tabs`。
   * 返回所在组与该 tab（写回时要知道改哪个子组的 tabs）。
   */
  const findTabWithLayout = (
    node: LayoutNode,
    targetGroupId: string,
  ): { group: TabGroup; tab: TabInstance } | null => {
    if (node.type === "split") {
      for (const c of node.children) {
        const f = findTabWithLayout(c, targetGroupId);
        if (f) return f;
      }
      return null;
    }
    const t = node.tabs.find((x) => x.layout && findGroup(x.layout, targetGroupId));
    return t ? { group: node, tab: t } : null;
  };
  // 票 42：owner 也可能是 `tab.floats[].group` 里的宿主 —— 它的 layout 挂在 float 内的那份
  // tab 上、不是外层 t.layout；mirrorInnerMeta 只看 `t.layout`，所以这里先把实际
  // 带 layout 的 tab 取出来（外层优先，其次各 float group 里的 tabs）。
  const findOwnerLayout = (node: LayoutNode): LayoutNode | undefined => {
    if (node.type === "split") {
      for (const c of node.children) {
        const f = findOwnerLayout(c);
        if (f) return f;
      }
      return undefined;
    }
    for (const t of node.tabs) {
      if (t.id === owner.tabId && t.layout) return t.layout;
    }
    // 票 42：宿主在 floats 里时 layout 挂在 float 内某份带 layout 的 tab 上（id 可能是
    // float 克隆出的 id），按「owner 组恰好就在这个 float 的 layout 里」来认。
    // 票 62：float group 可能是 split 根 → 走 findTabWithLayout 递归。
    for (const t of node.tabs) {
      if (t.id !== owner.tabId) continue;
      for (const fp of t.floats ?? []) {
        const hit = findTabWithLayout(fp.group as unknown as LayoutNode, innerGroupId);
        if (hit) return hit.tab.layout;
      }
    }
    return undefined;
  };
  const ownerLayout = findOwnerLayout(root);
  return mapGroup(root, owner.groupId, (g) => ({
    ...g,
    tabs: g.tabs.map((t) => {
      if (t.id !== owner.tabId) return t;
      // mirrorInnerMeta 只看 t.layout → 宿主不带 layout 时（layout 在 floats 里）补上
      if (t.layout) {
        // 票 86 连带：owner 变近（floats 内带 layout 的宿主）后只能落这条分支 ——
        // `mirrorInnerMeta` 的 "active" 用的是 `guessActiveInnerTab` 启发式（最右非空组），
        // 与 floats 分支按 innerGroupId 所在组 activeTabId 精确取值不一致；对 floats 内
        // 宿主（owner.groupId 也在某个 tab.floats 里）改用与 floats 分支同一套精确逻辑，
        // 主树/浮窗对照（owner 不在 floats 内）保持原 mirrorInnerMeta 路径不变。
        let m: { title: string; icon?: IconSpec };
        if (t.titleSource === "active" && findTabFloatIdOfGroup(owner.groupId) !== null) {
          const g = findGroup(t.layout, innerGroupId);
          const active = g ? (g.tabs.find((x) => x.id === g.activeTabId) ?? g.tabs[0]) : null;
          const pm = active ? panelMetaOf(active) : null;
          m = pm ? { title: pm.title, icon: t.iconOverride ?? pm.icon } : mirrorInnerMeta(t);
        } else {
          m = mirrorInnerMeta(t);
        }
        if (m.title === t.title && m.icon === t.icon) return t; // 幂等：没变就不造新引用
        return { ...t, title: m.title, icon: m.icon };
      }
      // 票 42：宿主在 floats 里，layout 挂在 float group 内某份 tab 上 —— 把镜像结果写回
      // float 内的宿主 tab（title/icon 跟随活动内层），外层 tab 不动（它的面板仍是自己）。
      if (!ownerLayout) return t;
      // mirrorInnerMeta(t) 用 t.panelId / t.titleSource（宿主自身的）—— t 不带 layout
      // 时先借 float 内那份 tab 的 titleSource（它才是「跟活动内层」的那份）。
      const nextFloats = t.floats?.map((fp) => {
        const fg = fp.group as unknown as LayoutNode;
        // 票 41/48：group 根 float（原逻辑）；票 62：split 根 float 走 findTabWithLayout 递归。
        // 找不到带 layout 的 tab → 原样返回 fp；两分支的镜像计算共用下面同一份逻辑。
        let hit: { group: TabGroup; tab: TabInstance } | null;
        if (fg.type === "group") {
          const t0 = fg.tabs.find((x) => x.layout && findGroup(x.layout, innerGroupId)) ?? fg.tabs.find((x) => x.layout);
          hit = t0 ? { group: fg, tab: t0 } : null;
        } else {
          hit = findTabWithLayout(fg, innerGroupId);
        }
        if (!hit) return fp;
        const ft = hit.tab;
        // 票 48：按 ft.titleSource 决定镜像源（与主树 mirrorInnerMeta 语义一致）：
        //  - undefined：不镜像内层，用 ft 自己的面板（registry 优先，幂等）；
        //  - "active"：innerGroupId 所在组的活动标签（按组内 activeTabId，不是启发式 ——
        //    活动组已切到 inner-a 时启发式会继续取「最右非空组」= inner-b）；
        //  - 其它字符串：innerGroupId 所在作用域里 id 等于该值的标签（找不到回退自己面板）。
        const src = ft.titleSource;
        let m: { title: string; icon?: IconSpec };
        if (src === undefined) {
          m = mirrorInnerMeta({ ...ft, layout: undefined });
        } else if (src === "active") {
          const g = findGroup(ownerLayout!, innerGroupId);
          const active = g ? (g.tabs.find((x) => x.id === g.activeTabId) ?? g.tabs[0]) : null;
          const pm = active ? panelMetaOf(active) : null;
          m = pm ? { title: pm.title, icon: ft.iconOverride ?? pm.icon } : mirrorInnerMeta({ ...ft, layout: undefined });
        } else {
          const picked = findInnerTabById(ownerLayout!, src);
          const pm = picked ? panelMetaOf(picked) : null;
          m = pm ? { title: pm.title, icon: ft.iconOverride ?? pm.icon } : mirrorInnerMeta({ ...ft, layout: undefined });
        }
        if (ft.title === m.title && ft.icon === m.icon) return fp;
        // 票 62：写回只换命中 tab 所在的那个子组（split 根下其它子组/结构不动）。
        const nextGroup: LayoutNode = fg.type === "group"
          ? { ...fg, tabs: fg.tabs.map((x) => (x === ft ? { ...x, title: m.title, icon: m.icon } : x)) }
          : mapGroup(fg, hit.group.id, (g) => ({
              ...g,
              tabs: g.tabs.map((x) => (x === ft ? { ...x, title: m.title, icon: m.icon } : x)),
            }));
        return { ...fp, group: nextGroup as unknown as typeof fp.group };
      });
      if (!nextFloats) return t;
      if (nextFloats.every((fp, i) => fp === t.floats![i])) return t;
      return { ...t, floats: nextFloats };
    }),
  }));
}

export function findOuterTabRef(groupId: string, tabId: string): TabInstance | null {
  const t = findGroupAnyRoot(groupId)?.tabs.find((x) => x.id === tabId) ?? null;
  // 票 82（Batch 39）：内部组里自带 layout 的标签是「嵌套宿主」—— 它虽是内层标签，
  // 但也算自己那块 layout 的外层标签（能挂 floats / dissolve 等）；无 layout 的内层标签仍 null。
  if (t && t.layout) return t;
  if (isInnerGroupId(groupId)) return null;
  return t;
}

/**
 * 标签是否位于其它标签的内部布局里（只做一层嵌套据此判断；外层优先）。
 * 原标签被移进内部布局后 id 与外层相同，树里内外各有一份 —— 只要外层那份
 * （ownerTabId 为空）还在，这个 id 就按外层标签算。要判断「内部那份」，用所在的组
 * 是否内部组（findOuterTabRef 为 null）来区分。
 */
export function isTabInsideLayout(tabId: string): boolean {
  if (findTabHits(tabId).some((h) => h.ownerTabId === null)) return false;
  return findTabHits(tabId).length > 0;
}

/** 外层标签 layout 的标签总数（无 layout → 0；内部组 → 0） */
export function getTabLayoutTabCount(groupId: string, tabId: string): number {
  const ref = findOuterTabRef(groupId, tabId);
  return ref?.layout ? layoutTabCount(ref.layout) : 0;
}

/** 内层标签所属的外层标签。
 *  ownerTabId 位于某个标签的 `tab.floats[].group` 里时，外层那份标签本身也是「内部
 *  命中」（ownerTabId = 它的宿主标签）—— 所以「不是内部的那份」= hits 里 ownerTabId
 *  为 null 或命中的不是带 layout 的那一份。用 host-tab 定位：沿 owner 链取第一份
 *  ownerTabId === null 的 item；对 floats 内的宿主取不到时回退到 ownerTabId 那一项的
 *  item（它带着 layout，只是自身也在 float 里）。 */
function findOwningTab(hit: TabHit): TabInstance | null {
  if (!hit.ownerTabId) return null;
  const hits = findTabHits(hit.ownerTabId);
  const outer = hits.find((h) => h.ownerTabId === null && h.item.layout)?.item
    ?? hits.find((h) => h.ownerTabId === null)?.item;
  if (outer) return outer;
  // 宿主标签本身位于另一层 floats 里 → 取其 item（带 layout 的那一份）
  return hits.find((h) => !!h.item.layout)?.item ?? null;
}

/**
 * 内部布局的标签数（菜单「最后一个标签」判据用）。
 * 内部组 → 所属外层标签 layout 的标签数；外层标签 → 自身 layout 的标签数。
 * 与内部布局无关 → null。
 */
export function getInnerLayoutTabCount(groupId: string, tabId: string): number | null {
  if (isInnerGroupId(groupId)) {
    const hit = findTabHits(tabId).find((h) => h.groupId === groupId && h.ownerTabId);
    const owner = hit ? findOwningTab(hit) : null;
    return owner?.layout ? layoutTabCount(owner.layout) : null;
  }
  const outer = findOuterTabRef(groupId, tabId);
  return outer?.layout ? layoutTabCount(outer.layout) : null;
}

/** 该标签里能加进内部布局的面板（用户可管理、未在该标签里；内部标签 → 空） */
export function getTabLayoutCandidates(groupId: string, tabId: string): PanelDefinition[] {
  const ref = findOuterTabRef(groupId, tabId);
  if (!ref) return [];
  if (ref.children?.length) return []; // 复合标签：互斥
  if (ref.layout) return [];           // 已有布局（不支持重建）
  return getAllPanels().filter((p) => p.userManaged !== false && p.id !== ref.panelId);
}

/** 「在标签内新建布局」是否可用（没有可选面板时禁用） */
export function canCreateTabLayout(groupId: string, tabId: string): boolean {
  return getTabLayoutCandidates(groupId, tabId).length > 0;
}

/**
 * 创建：水平 split 两半 —— 左 = 原面板所在组，右 = 新面板组，sizes [50, 50]。
 * 拒绝返回 false 且不改树：不是该组的外层标签 / 复合标签 / 已有布局 /
 * 面板未注册 / 面板就是该标签自己。
 */
export function createTabLayout(groupId: string, tabId: string, panelId: string): boolean {
  const ref = findOuterTabRef(groupId, tabId);
  if (!ref) return false;
  if (ref.children?.length) return false;
  if (ref.layout) return false;
  if (panelId === ref.panelId) return false;
  const panel = getPanel(panelId);
  if (!panel) return false;

  const newTab: TabInstance = {
    id: `tab-${panelId}-${crypto.randomUUID().slice(0, 8)}`,
    panelId,
    title: panel.title,
    icon: panel.icon,
  };
  // Batch 60 / 票 105：内部布局里的副本**不带** `floats` —— 浮窗归外层标签（外层那份已保留），
  // 否则 `findAllPanelLocations` 会把同一个 float 算两处（内部副本 + 外层）。
  const { floats: _f, ...original } = ref;
  void _f;
  const originalId = ref.id;
  const layout: SplitNode = {
    type: "split",
    id: `split-${crypto.randomUUID()}`,
    direction: "horizontal",
    children: [
      { type: "group", id: `group-${crypto.randomUUID()}`, tabs: [original as TabInstance], activeTabId: originalId },
      { type: "group", id: `group-${crypto.randomUUID()}`, tabs: [newTab], activeTabId: newTab.id },
    ],
    sizes: [50, 50],
  };
  mapGroupAcrossRoots(groupId, (g) => ({
    ...g,
    tabs: g.tabs.map((t) => (t.id === originalId ? { ...t, layout } : t)),
  }));
  return true;
}

/**
 * 给标签建一块**空的**内部布局，朝指定方向分割。
 *
 * 与 `createTabLayout(…, panelId)` 的区别：那个把「另一个面板」放进去，
 * 这个留一个空组 —— 用户随后可以把任意面板拖进来（或从侧栏拖）。
 * 方向语义与胶囊的四向分割一致（用户截图对照）。
 *
 * 原标签自己占一侧（保持原面板可见），空组占另一侧。
 */
export function createEmptyTabLayout(
  groupId: string,
  tabId: string,
  side: "left" | "right" | "top" | "bottom",
): boolean {
  const ref = findOuterTabRef(groupId, tabId);
  if (!ref) return false;
  if (ref.children?.length) return false;   // 复合标签与内部布局互斥
  if (ref.layout) return false;             // 已有内部布局：不重建（与 createTabLayout 一致）

  // Batch 60 / 票 105：同 createTabLayout —— 内部布局里的副本不带 `floats`（浮窗归外层标签）。
  const { floats: _f2, ...original } = ref;
  void _f2;
  const emptyGroup: TabGroup = {
    type: "group",
    id: `group-${crypto.randomUUID()}`,
    tabs: [],
    activeTabId: null,
  };
  const originalGroup: TabGroup = {
    type: "group",
    id: `group-${crypto.randomUUID()}`,
    tabs: [original as TabInstance],
    activeTabId: original.id,
  };
  const horizontal = side === "left" || side === "right";
  const prepend = side === "left" || side === "top";
  const layout: SplitNode = {
    type: "split",
    id: `split-${crypto.randomUUID()}`,
    direction: horizontal ? "horizontal" : "vertical",
    children: prepend ? [emptyGroup, originalGroup] : [originalGroup, emptyGroup],
    sizes: [50, 50],
  };
  mapGroupAcrossRoots(groupId, (g) => ({
    ...g,
    tabs: g.tabs.map((t) => (t.id === original.id ? { ...t, layout } : t)),
  }));
  return true;
}

/** 内部布局当前活动的面板（用于解散时保留）。
 *  活动 = 每个组由 activeTabId 决定；跨组时取 split 里「最后一个非空子节点」的活动标签
 *  （创建时右侧是新面板，最贴近用户在看的那个）。 */
/**
 * **猜**内部布局「当前活动的」标签 —— 启发式，不是精确的「最后操作过的那一个」。
 *
 * 判据：深度优先、从右往左取第一个有标签的组，返回它自己的活动标签。
 * 为什么是「从右往左」：创建内部布局时新面板在右半边（`split[原面板, 新面板]`），
 * 镜像标题时默认显示新面板最贴近用户刚做完的操作。
 *
 * ⚠️ 已知限制：用户把活动位置切到左边的组之后，这个函数仍返回右边那个 ——
 * 对**标题镜像**无所谓（只是展示），对**解散保留哪个面板**则是必知的行为。
 * 要精确化需要额外记录「最近激活的内部组」，当前未做（见 tickets 的后续优化项）。
 */
function guessActiveInnerTab(node: LayoutNode): TabInstance | null {
  if (node.type === "group") {
    const t = node.tabs.find((x) => x.id === node.activeTabId) ?? node.tabs[0];
    if (!t) return null;
    const child = t.children?.find((c) => c.id === t.activeChildId) ?? t.children?.[0];
    return child ? { ...child, id: t.id } : t;
  }
  for (let i = node.children.length - 1; i >= 0; i--) {
    const found = guessActiveInnerTab(node.children[i]);
    if (found) return found;
  }
  return null;
}

/**
 * 解散：保留当前活动的内部面板作为该标签的单面板，清掉 layout。
 * 返回 false（无操作）：不是该组的外层标签 / 没有 layout。
 */
export function dissolveTabLayout(groupId: string, tabId: string): boolean {
  const ref = findOuterTabRef(groupId, tabId);
  if (!ref || !ref.layout) return false;
  const active = guessActiveInnerTab(ref.layout);
  mapGroupAcrossRoots(groupId, (g) => ({
    ...g,
    tabs: g.tabs.map((t) => {
      if (t.id !== tabId) return t;
      const { layout: _layout, ...rest } = t;
      void _layout;
      if (!active) return rest;
      // 与镜像共用 panelMetaOf：registry 优先、回退标签自身
      const m = panelMetaOf(active);
      return { ...rest, panelId: m.panelId, title: m.title, ...(m.icon ? { icon: m.icon } : {}) };
    }),
  }));
  return true;
}

/** 子树里的标签数（正常只有一层嵌套，不会重复计数） */
function layoutTabCount(node: LayoutNode): number {
  if (node.type === "group") {
    // 票 46：`tab.floats` 是覆盖在标签上的浮窗，**不是**布局标签 —— 只递归 `t.layout`
    // （Batch 17 曾把 floats 也计入 → 内层布局唯一标签自带浮窗时计数变 2，removeTab 保护失效）。
    return node.tabs.reduce(
      (s, t) => s + 1 + (t.layout ? layoutTabCount(t.layout) : 0),
      0,
    );
  }
  return node.children.reduce((s, c) => s + layoutTabCount(c), 0);
}

/**
 * 票 83（Batch 40）：只数 node 自己（递归 split）各组 tabs.length 之和 —— 不递归 t.layout / t.floats。
 *
 * `layoutTabCount` 会把子 layout 的标签也递归进来（含嵌套重复计，公开语义不变），
 * 保护判据（最后内部标签 / 最后非空内部组）要的是「这块布局自己还剩几个标签」，
 * 用 shallow 版本才不会被嵌套子 layout 灌大。
 */
function shallowLayoutTabCount(node: LayoutNode): number {
  if (node.type === "group") return node.tabs.length;
  return node.children.reduce((s, c) => s + shallowLayoutTabCount(c), 0);
}

// ── 标签内部浮窗（Tab-scoped floats）──
//
// 坐标相对**所属标签的内容区**（不是视口），渲染在内容区的定位上下文里并被它裁切。
// 生命周期跟随标签：切走隐藏（挂载层保持），删除标签连带删除（随标签数据一起没了）。

/**
 * 按**外层标签 id** 找它所在的组（不含内部布局里的副本）。
 *
 * 内部浮窗的创建要拿到宿主标签 —— 拖拽来源作用域 `tab:<id>` 给的是标签 id，
 * 而 `addTabFloat` 需要 groupId。
 */
export function findOuterGroupOfTabId(root: LayoutNode, tabId: string): { groupId: string; tab: TabInstance } | null {
  if (root.type === "split") {
    for (const c of root.children) {
      const f = findOuterGroupOfTabId(c, tabId);
      if (f) return f;
    }
    return null;
  }
  // 只在**顶层组**里找带 layout 的那一份（内部布局里的副本不算）
  const tab = root.tabs.find((t) => t.id === tabId && !!t.layout);
  if (tab) return { groupId: root.id, tab };
  // 票 47：`tab.floats[].group` 也是外层作用域 —— 浮窗里带 layout 的宿主标签同样要找到
  for (const t of root.tabs) {
    for (const fp of t.floats ?? []) {
      const f = findOuterGroupOfTabId(fp.group as unknown as LayoutNode, tabId);
      if (f) return f;
    }
  }
  // 票 82（Batch 39）：嵌套宿主（内部组里自带 layout 的标签）也要能找到 —— 对每个
  // `t.layout` 递归（顶层命中优先，上面已先查；`!!t.layout` 条件保证内层副本不会被误认）。
  for (const t of root.tabs) {
    if (!t.layout) continue;
    const f = findOuterGroupOfTabId(t.layout, tabId);
    if (f) return f;
  }
  return null;
}

/**
 * across-roots 版的 findOuterGroupOfTabId：浮窗/原生窗口里的外层标签也能找到。
 * 纯函数 `findOuterGroupOfTabId(root, id)` 保留签名与语义（只处理传入 root）。
 */
export function findOuterGroupOfTabIdAnyRoot(tabId: string): { groupId: string; tab: TabInstance } | null {
  for (const root of allLayoutRoots()) {
    const f = findOuterGroupOfTabId(root, tabId);
    if (f) return f;
  }
  return null;
}

/** 在某个标签的内容区里创建一个浮窗。返回新浮窗 id；标签不存在时返回 null。 */
export function addTabFloat(
  groupId: string,
  tabId: string,
  group: WindowTabGroup,
  x: number, y: number, width: number, height: number,
  chrome?: FloatingChrome,
): string | null {
  const ref = findOuterTabRef(groupId, tabId);
  if (!ref) return null;
  const id = `tabfloat-${crypto.randomUUID()}`;
  const floats = [...(ref.floats ?? [])];
  floats.push({
    type: "floating", id, group, x, y, width, height,
    zIndex: Math.max(10, ...floats.map((f) => f.zIndex)) + 1,
    ...(chrome ? { chrome } : {}),
  });
  mapGroupAcrossRoots(groupId, (g) => ({
    ...g,
    tabs: g.tabs.map((tb) => (tb.id === tabId ? { ...tb, floats } : tb)),
  }));
  return id;
}

/** 改内部浮窗（局部字段）。返回是否找到。 */
export function updateTabFloat(
  groupId: string, tabId: string, floatId: string,
  patch: Partial<Pick<TabFloatingWindow, "x" | "y" | "width" | "height" | "chrome" | "minimized" | "zIndex" | "edge" | "pinned">>,
): boolean {
  let found = false;
  mapGroupAcrossRoots(groupId, (g) => ({
    ...g,
    tabs: g.tabs.map((tab) => {
      if (tab.id !== tabId || !tab.floats?.some((f) => f.id === floatId)) return tab;
      found = true;
      return {
        ...tab,
        floats: tab.floats.map((f) => {
          if (f.id !== floatId) return f;
          const next: TabFloatingWindow = { ...f, ...patch };
          // 传 undefined = 显式清除（chrome 传 undefined 表示「恢复传统浮窗」）
          if ("chrome" in patch && patch.chrome === undefined) delete next.chrome;
          if ("minimized" in patch && patch.minimized !== true) delete next.minimized;
          if ("edge" in patch && patch.edge === undefined) delete next.edge;
          if ("pinned" in patch && patch.pinned !== true) delete next.pinned;
          return next;
        }),
      };
    }),
  }));
  return found;
}

/** 删除内部浮窗。 */
export function removeTabFloat(groupId: string, tabId: string, floatId: string): boolean {
  let found = false;
  mapGroupAcrossRoots(groupId, (g) => ({
    ...g,
    tabs: g.tabs.map((tab) => {
      if (tab.id !== tabId || !tab.floats?.some((f) => f.id === floatId)) return tab;
      found = true;
      const floats = tab.floats.filter((f) => f.id !== floatId);
      // 删光时**把键去掉**，不是留一个 undefined —— 否则序列化/深比较
      // 都会把它当成「有这个字段」，与从未有浮窗的标签不等价。
      const { floats: _drop, ...rest } = tab;
      void _drop;
      return floats.length ? { ...rest, floats } : rest;
    }),
  }));
  return found;
}

/**
 * 从内部浮窗 group 里摘掉一个标签（票 36 关闭路径）。内部浮窗的 group 通常是单 tab 的
 * `WindowTabGroup`，也可能是 split（`TabFloatingWindow.group` 的类型是 WindowTabGroup，
 * 但 `serializeNode` 允许 split；这里兼容两种）：从所有组里递归摘掉该 tab，空组丢弃；
 * 若浮窗整个被摘空 → 用 `removeTabFloat` 删掉该内部浮窗。返回是否发生了移除。
 *
 * 同时处理 `childTabId`（复合子标签命中）：只摘子项，不连浮窗标签一起关。
 */
function removeTabFromFloatGroup(
  root: LayoutNode,
  tabId: string,
  childTabId?: string,
): { node: LayoutNode | null; changed: boolean } {
  if (root.type === "split") {
    let changed = false;
    const children: LayoutNode[] = [];
    const sizes: number[] = [];
    for (let i = 0; i < root.children.length; i++) {
      const r = removeTabFromFloatGroup(root.children[i], tabId, childTabId);
      if (r.changed) changed = true;
      if (r.node) {
        children.push(r.node);
        sizes.push(root.sizes[i] ?? 1);
      } else {
        changed = true;
      }
    }
    if (!changed) return { node: root, changed: false };
    if (children.length === 0) return { node: null, changed: true };
    if (children.length === 1) return { node: children[0], changed: true };
    const total = sizes.reduce((a, b) => a + b, 0);
    return {
      node: {
        ...root, children,
        sizes: total > 0 ? sizes.map((s) => (s / total) * 100) : children.map(() => 100 / children.length),
      },
      changed: true,
    };
  }
  // group
  let changed = false;
  const tabs: TabInstance[] = [];
  for (const t of root.tabs) {
    if (t.id !== tabId) { tabs.push(t); continue; }
    if (childTabId && t.children?.length) {
      // 复合子标签：只摘那个子项（解散/回退逻辑与 removeChildFromCompoundTab 一致）
      const next: TabInstance = {
        ...t,
        children: t.children.map((c) => ({ ...c })),
        activeChildId: t.activeChildId,
      };
      if (removeChildFromCompoundTab(next, childTabId)) {
        tabs.push(next);
        changed = true;
        continue;
      }
    }
    // 普通 tab（或子项摘不掉）→ 整条摘掉
    changed = true;
  }
  if (!changed) return { node: root, changed: false };
  const nextActive = tabs.some((t) => t.id === root.activeTabId)
    ? root.activeTabId
    : (tabs[tabs.length - 1]?.id ?? null);
  // 票 64：摘完之后空组要标 hidden（与主树 `removeTab` 的 hideGroup 语义对齐）——
  // 否则 `serializeLayout` 的 `pruneEmptyGroups` 只清「hidden 空组」，空壳会留在持久化里。
  // split 根下只剩空子组 + 另一侧有标签 → `nodeHasAnyTab(split)` 仍 true → 留 hidden 空壳由 prune 清；
  // group 根 float 摘空 → `closeTabFloatPanel` 的 `!nodeHasAnyTab(res.node)` 仍走 removeTabFloat 删整 float。
  if (tabs.length === 0) {
    return { node: { ...root, tabs, activeTabId: null, visibility: "hidden" }, changed: true };
  }
  return { node: { ...root, tabs, activeTabId: nextActive }, changed: true };
}

/** 关闭命中标签内部浮窗的某一处（票 36）：从 float.group 摘该标签，摘空则删整个内部浮窗。
 *  票 49：命中「浮窗内标签的 `tab.layout`」时（带 `floatHostTabId`），目标不在 float.group 的
 *  标签里（它在 `ft-host.layout` 的内层组里）—— 不能走 `removeTabFromFloatGroup`（找不到 → no-op），
 *  改按内层组摘：`childTabId ? removeChildFromCompound : removeTab`。内层唯一标签保护由
 *  `removeTab` 自身拦；内层 layout 仍非空就不动 float（只在真把 float.group 摘空时才删 float）。 */
function closeTabFloatPanel(loc: PanelLocation): void {
  const floatId = loc.tabFloatId;
  const outerTabId = loc.outerTabId;
  if (!floatId || !outerTabId) return;
  if (loc.floatHostTabId) {
    // 票 49：目标在内层 layout 组里（浮窗/原生窗口命中的 `innerGroupId`、树内命中的 `groupId`）。
    // `loc.tabId` 始终是命中所在的组里的标签（子标签命中时是父标签），所以摘除都作用在那里。
    const innerGroupId = loc.where === "tree" ? loc.groupId : loc.innerGroupId;
    if (!innerGroupId) return;
    if (loc.childTabId) removeChildFromCompound(innerGroupId, loc.tabId, loc.childTabId);
    else removeTab(innerGroupId, loc.tabId);
    // Batch 48 / 票 93：内层 layout 的标签摘空后，该内部浮窗自身还挂在宿主标签的 floats 里
    // （空 group + hidden 残留 → TabFloatsLayer 仍挂空白 FloatingPanelView）。与普通分支
    // （removeTabFromFloatGroup 摘空 → removeTabFloat）对齐：group 里没有任何标签 → 删整 float。
    const floatHost = findTabFloatHost(floatId);
    if (floatHost && !nodeHasAnyTab(floatHost.float.group as LayoutNode)) {
      removeTabFloat(floatHost.groupId, floatHost.tabId, floatId);
    }
    return;
  }
  const host = findTabFloatHost(floatId);
  if (!host) return;
  // 宿主组：树内命中用 outerGroupId；窗口内命中的宿主组 = loc.outerGroupId
  const hostGroupId = loc.outerGroupId ?? host.groupId;
  const hostTabId = outerTabId ?? host.tabId;

  // 内部浮窗里该标签所在组：命中时 innerGroupId 记的是命中所在的组 `loc.groupId`（浮窗 group 的
  // 根/子组）。用整棵 float.group 摘（兼容 split 根），保持「宿主其余 tabs/floats 不变」。
  const res = removeTabFromFloatGroup(host.float.group as LayoutNode, loc.tabId, loc.childTabId ?? undefined);
  if (!res.changed) return;
  // 浮窗被摘空（null 或 0 个标签）→ 删掉整个内部浮窗（空则 floats 键一并去掉）
  if (res.node === null || !nodeHasAnyTab(res.node)) {
    removeTabFloat(hostGroupId, hostTabId, floatId);
    return;
  }
  // 写回 float.group（保留浮窗的坐标/外壳/最小化等）
  mapGroupAcrossRoots(hostGroupId, (g) => ({
    ...g,
    tabs: g.tabs.map((t) => {
      if (t.id !== hostTabId || !t.floats?.some((f) => f.id === floatId)) return t;
      return {
        ...t,
        floats: t.floats.map((f) => (f.id === floatId ? { ...f, group: res.node as WindowTabGroup } : f)),
      };
    }),
  }));
}

/** 树里是否还剩任何标签（浮窗摘完判定用）。 */
function nodeHasAnyTab(node: LayoutNode): boolean {
  if (node.type === "group") return node.tabs.length > 0;
  return node.children.some((c) => nodeHasAnyTab(c));
}

/** 置顶内部浮窗（只在所属标签内部比较 zIndex）。 */
export function bringTabFloatToFront(groupId: string, tabId: string, floatId: string): void {
  const ref = findOuterTabRef(groupId, tabId);
  const max = Math.max(10, ...(ref?.floats ?? []).map((f) => f.zIndex));
  updateTabFloat(groupId, tabId, floatId, { zIndex: max + 1 });
}

/**
 * 把一节标签变成**所属标签的内部浮窗** —— 内部浮窗的创建入口。
 *
 * 把内部布局里的标签拖到空白处时调用。鼠标点是视口坐标，这里换算成
 * **内容区相对坐标**并夹进内容区（浮窗不能露出标签范围）。
 */
/**
 * 把一节标签变成所属标签的内部浮窗（**默认位置**）。
 *
 * 这是给「按钮 / 菜单」这类**没有鼠标落点**的入口用的：内部布局的 split 铺满整个
 * 内容区，压根不存在可以「拖到空白处」的地方 —— 靠拖拽当入口等于没有入口。
 * 位置落在内容区左上角附近，渲染时会再夹进容器。
 */
export function floatTabInsideHost(
  hostGroupId: string,
  hostTabId: string,
  tab: TabInstance,
): string | null {
  // 票 82（Batch 39）：删掉 Batch 38 的 `isInnerGroupId(hostGroupId)` 硬护栏 —— 内部组里
  // 自带 layout 的「嵌套宿主」标签现在也能挂 floats（由 `addTabFloat` 里的 `findOuterTabRef`
  // 兜底：宿主接不住时仍返回 null 且不改树）。
  return addTabFloat(hostGroupId, hostTabId, buildFloatGroup(tab), 40, 40, 420, 320);
}

/** 把一个标签包成浮窗的组（tab id 重新生成，避免与树里那份撞 id）。 */
function buildFloatGroup(tab: TabInstance): WindowTabGroup {
  const tabClone: TabInstance = {
    ...tab,
    id: `tab-${tab.panelId}-${crypto.randomUUID().slice(0, 8)}`,
    icon: tab.icon ?? "default",
    children: tab.children ? tab.children.map((c) => ({ ...c })) : undefined,
  };
  return {
    type: "group",
    id: `group-float-${crypto.randomUUID()}`,
    tabs: [tabClone],
    activeTabId: tabClone.id,
  };
}

export function createTabFloatFromTab(
  hostGroupId: string,
  hostTabId: string,
  tab: TabInstance,
  containerRect: { left: number; top: number; width: number; height: number },
  mouseX: number, mouseY: number,
): string | null {
  const group = buildFloatGroup(tab);
  const W = 420, H = 320;
  const relX = Math.max(0, Math.min(Math.max(0, containerRect.width - W), mouseX - containerRect.left - W / 2));
  const relY = Math.max(0, Math.min(Math.max(0, containerRect.height - H), mouseY - containerRect.top - H / 2));
  return addTabFloat(hostGroupId, hostTabId, group, relX, relY, W, H);
}

/**
 * 把内部浮窗的坐标/尺寸夹进内容区。拖拽与缩放都以它为落点 ——
 * 用户要求「浮动的位置裁切不能超过当前标签的显示范围」，这里保证即便拖到边缘
 * 也至少留一部分可见、可再抓回来（不允许整窗移出可视区）。
 */
export function clampTabFloatToArea(
  fp: { x: number; y: number; width: number; height: number },
  area: { width: number; height: number },
): { x: number; y: number } {
  // **严格夹在容器内**（用户要求：浮窗不能超出标签显示范围）。
  // 比容器还大的浮窗只能贴左上 —— 其余部分被内容区裁掉，这是可接受的退化。
  // 早先这里是「至少留 48px 可见」的宽松规则，它会与贴边吸附冲突：
  // 拖到头时右沿已经越界，吸附判定的距离变成负数 → 永远吸不上。
  const maxX = Math.max(0, area.width - fp.width);
  const maxY = Math.max(0, area.height - fp.height);
  return {
    x: Math.max(0, Math.min(maxX, fp.x)),
    y: Math.max(0, Math.min(maxY, fp.y)),
  };
}

/** 内部布局里「最后一个组的最后一个标签」——关闭会被拒绝 */
/**
 * 内部布局最后标签的保护：会清空内部布局的移除动作一律拒绝。
 *
 * 两个调用点（`removeTab` 关标签、`closeGroup` 关组）判定条件不同但**提示与拒绝
 * 语义相同** —— 抽出一处，避免两处文案/级别各写一份后漂移。
 * @returns true = 已拦截（调用方应立即返回）
 */
function blockIfEmptiesInnerLayout(wouldEmpty: boolean): boolean {
  if (!wouldEmpty) return false;
  addStatusMessage(t("layout.lastInnerTabBlocked"), "warn");
  return true;
}

/**
 * 内部布局「最后一个标签」保护：**只拦内部布局里的组**。
 *
 * 外层标签带内部布局（即使其内部只剩 1 个标签）调 `removeTab(外组, 外层tabId)` 是
 * 「整块拿掉外层标签」，不该被拦 —— `getInnerLayoutTabCount` 对「外层标签」也返回
 * 内部标签数（菜单查询用，语义不变），所以这里先用 `isInnerGroupId` 门控。
 */
export function isLastInnerTab(groupId: string, tabId: string): boolean {
  if (!isInnerGroupId(groupId)) return false;
  // 票 83（Batch 40）：保护判据要数「直接宿主 layout 里」的标签数（不递归 `t.layout`）。
  // 嵌套下 `getInnerLayoutTabCount` 取数沿 owner 链到最外层布局、`layoutTabCount` 又递归子
  // layout → 被子 layout 标签灌大、恒 > 1（删最后一个内部标签不拦）。取不到直接宿主才回退旧逻辑。
  const direct = nearestInnerLayoutOfGroup(groupId);
  if (direct) return shallowLayoutTabCount(direct) <= 1;
  const n = getInnerLayoutTabCount(groupId, tabId);
  return n !== null && n <= 1;
}

/** 子树里某个组的标签数（找不到 → 0） */
function tabCountOfGroup(node: LayoutNode, groupId: string): number {
  if (node.type === "group") {
    if (node.id === groupId) return node.tabs.length;
    for (const t of node.tabs) {
      // 票 43：`tab.floats` 也是树的一部分 —— 内部浮窗里的组同样可被计数
      if (t.layout) {
        const n = tabCountOfGroup(t.layout, groupId);
        if (n) return n;
      }
      for (const fp of t.floats ?? []) {
        const n = tabCountOfGroup(fp.group as unknown as LayoutNode, groupId);
        if (n) return n;
      }
    }
    return 0;
  }
  for (const c of node.children) {
    const n = tabCountOfGroup(c, groupId);
    if (n) return n;
  }
  return 0;
}

/** 子树里是否含某组（找直接宿主 layout 用；递归 `t.layout` 与 `t.floats`） */
function layoutContainsGroup(node: LayoutNode, groupId: string): boolean {
  if (node.type === "group") {
    if (node.id === groupId) return true;
    for (const t of node.tabs) {
      if (t.layout && layoutContainsGroup(t.layout, groupId)) return true;
      for (const fp of t.floats ?? []) {
        if (layoutContainsGroup(fp.group as unknown as LayoutNode, groupId)) return true;
      }
    }
    return false;
  }
  return node.children.some((c) => layoutContainsGroup(c, groupId));
}

/**
 * 票 81（Batch 38）：`groupId` 的**直接宿主 layout**（最内层那个包含它的 `tab.layout` 根）的标签个数。
 * 找不到 → null。
 *
 * 嵌套下 `findOwnerOfInnerGroupAnyRoot(groupId)` 返回最近宿主 `{ mid-g, ih }`（Batch 37），但 `mid-g`
 * 是内部组、没有 `.tabs` —— 直接 `findGroupAnyRoot(owner.groupId)?.tabs.find(...)` 找不到 tab；
 * 需沿 owner 链逐层回退（对 owner 再取 owner），直到某层 tab 的 `layout` 真的包含 `groupId`。
 * 也兜住「owner 命中落在 floats 里」的情形（`findTabHits` 从内到外第一个带 ownerTabId 的命中）。
 * `seen` + 16 层防环。
 */
function nearestInnerLayoutOfGroup(groupId: string): LayoutNode | null {
  // 1) `tab.layout`（主树/原生窗口/浮窗 group 上的带 layout 的 tab）
  const seen = new Set<string>();
  let cur: { groupId: string; tabId: string } | null = findOwnerOfInnerGroupAnyRoot(groupId);
  for (let depth = 0; cur && depth < 16; depth++) {
    const key = `${cur.groupId}\u0000${cur.tabId}`;
    if (seen.has(key)) break;
    seen.add(key);
    const cat = findGroupAnyRoot(cur.groupId);
    if (cat) {
      const t = cat.tabs.find((x) => x.id === cur!.tabId);
      if (t?.layout && layoutContainsGroup(t.layout, groupId)) return t.layout;
    }
    cur = findOwnerOfInnerGroupAnyRoot(cur.groupId);
  }
  // 2) floats 内层：owner 链可能只到外层标签（票 42 语义）→ 用 hits 里最内层的 ownerTabId
  //    （即携带 layout 的那份宿主 tab）补查。
  const hits = findTabHits(groupId);
  for (const h of hits) {
    if (!h.ownerTabId) continue;
    const cat = findGroupAnyRoot(h.groupId);
    const t = cat?.tabs.find((x) => x.id === h.ownerTabId);
    if (t?.layout && layoutContainsGroup(t.layout, groupId)) return t.layout;
  }
  return null;
}

/** 该组是否是内部布局「唯一剩下的非空组」（关掉它会让内部布局变空） */
function isLastNonEmptyInnerGroup(groupId: string): boolean {
  // 票 81（Batch 38）＋ 票 51 根范围：沿 owner 链取「直接宿主 layout」（嵌套下是 `ih.layout`，
  // 而非外层 `host-tab.layout`）算 `tabCountOfGroup` / `layoutTabCount` —— 单层/浮窗/原生窗口
  // 仍与原 `checkInner` 同。floats 内层也走这里（`findTabHits` 兜底）。
  if (isInnerGroupId(groupId)) {
    const direct = nearestInnerLayoutOfGroup(groupId);
    if (direct) {
      const n = tabCountOfGroup(direct, groupId);
      // 票 83（Batch 40）：判据只数直接宿主 layout 自己的标签（不递归子 `t.layout`），
      // 否则嵌套子 layout 的标签把总数灌大 → 关掉唯一非空组不拦。
      if (n > 0) return shallowLayoutTabCount(direct) - n <= 0;
    }
  }
  let result = false;
  const visit = (node: LayoutNode) => {
    if (result) return;
    if (node.type === "group") {
      /** 检查一块内部布局（`t.layout` 或某个 `t.floats[].group`）里是否只剩 groupId 一组 */
      const checkInner = (inner: LayoutNode) => {
        const n = tabCountOfGroup(inner, groupId);
        if (n > 0) {
          // 票 83（Batch 40）：fallback 同一判据也换 shallow（与直接宿主分支一致）。
          result = shallowLayoutTabCount(inner) - n <= 0;
        } else visit(inner);
      };
      for (const t of node.tabs) {
        if (t.layout) checkInner(t.layout);
        if (result) return;
        // 票 43/45：`tab.floats` 是独立的组作用域 —— 不能直接 checkInner(fp.group)（那会把
        // 浮窗里的宿主标签自己算进内层计数，3 - 1 <= 0 恒假）；往下走，宿主 t.layout 再走 checkInner。
        for (const fp of t.floats ?? []) {
          visit(fp.group as unknown as LayoutNode);
          if (result) return;
        }
        if (result) return;
      }
      return;
    }
    for (const c of node.children) visit(c);
  };
  // 票 51：主树之外的内部布局（浮窗 `floatingPanels[].group` / 原生窗口 `tauriWindows[].group`）
  // 也要扫 —— 只 `visit(tree)` 会漏掉浮窗/原生窗口里唯一非空的内部组，closeGroup 不拦。
  for (const root of allLayoutRoots()) {
    visit(root);
    if (result) break;
  }
  return result;
}

// ── 分割 / 合并 ──

export function splitGroup(groupId: string, hint: "left" | "right" | "top" | "bottom", newTab: TabInstance) {
  const direction: "horizontal" | "vertical" = (hint === "left" || hint === "right") ? "horizontal" : "vertical";
  const prepend = hint === "left" || hint === "top";
  const newGroup: TabGroup = {
    type: "group",
    id: `group-${crypto.randomUUID()}`,
    tabs: [newTab],
    activeTabId: newTab.id,
  };

  mapGroupAcrossRoots(groupId, (g) => {
    const split: SplitNode = {
      type: "split",
      id: `split-${crypto.randomUUID()}`,
      direction,
      children: prepend ? [newGroup, g] : [g, newGroup],
      sizes: [50, 50],
    };
    return split;
  });
}

/** 空分割 — 将 TabGroup 一分为二，新侧为空白 TabGroup */
export function splitGroupEmpty(groupId: string, hint: "left" | "right" | "top" | "bottom") {
  const direction: "horizontal" | "vertical" = (hint === "left" || hint === "right") ? "horizontal" : "vertical";
  const prepend = hint === "left" || hint === "top";
  const newGroup: TabGroup = {
    type: "group",
    id: `group-${crypto.randomUUID()}`,
    tabs: [],
    activeTabId: null,
  };

  mapGroupAcrossRoots(groupId, (g) => {
    const split: SplitNode = {
      type: "split",
      id: `split-${crypto.randomUUID()}`,
      direction,
      children: prepend ? [newGroup, g] : [g, newGroup],
      sizes: [50, 50],
    };
    return split;
  });
}

/** 移除一个 TabGroup，将其父 SplitNode 合并（如果只剩一个子节点）。
 *
 *  **固定组只能隐藏不能删除**（注释见 PINNED_GROUPS）—— UI 侧已经做了
 *  `isPinned ? hideGroup : closeGroup`，但存储层也守一道：任何调用方
 *  （命令、插件、快捷键）都不该能删掉系统锚点。 */
export function closeGroup(groupId: string) {
  if (PINNED_GROUPS.has(groupId)) {
    hideGroup(groupId);
    return;
  }
  if (blockIfEmptiesInnerLayout(isLastNonEmptyInnerGroup(groupId))) return;
  // 票 27：按所属根写（浮窗/原生窗口里的内部组也能被关闭）
  const kind = rootKindOfId(groupId);
  if (!kind) return;
  // 票 92（Batch 47）：外层宿主标题/图标同步要**删之前**先取 owner（删完组就没法再从被删 id
  // 反查了）—— 删完后、写回前把 owner 传给 syncOwnerTitleFor（三分支统一）。
  // 包装成闭包：拿到「删完后的本根」与 owner 宿主 tab 当前那份 layout，从它先序取第一个
  // 幸存组的 id 当 innerGroupId（旧的 withSyncedOwnerTitle(…, groupId) 传的是被删 id，
  // owner 恒 null，那个包装从来没起过作用）。
  const owner = findOwnerOfInnerGroupAnyRoot(groupId);
  const syncFor = (nextRoot: LayoutNode): LayoutNode => {
    if (!owner) return nextRoot;
    // 从「删完后的根」里取宿主 tab 的那份 layout（不是 findGroupAnyRoot 跨根，免拿错根）
    const hostTab = findGroup(nextRoot, owner.groupId)?.tabs.find((t) => t.id === owner.tabId);
    if (!hostTab?.layout) return nextRoot;
    const firstGroup = findFirstGroup(hostTab.layout);
    if (!firstGroup) return nextRoot;
    return syncOwnerTitleFor(nextRoot, owner, firstGroup.id);
  };
  if (kind === "tree") {
    setTree(syncFor(removeAndMerge(tree, groupId)));
    return;
  }
  if (kind === "floating") {
    const fp = floatingPanels.find((f) => findGroup(f.group as LayoutNode, groupId));
    if (!fp) return;
    fp.group = syncFor(removeAndMerge(fp.group as LayoutNode, groupId)) as WindowTabGroup;
    notifyFloatingChange();
    return;
  }
  const tw = tauriWindows.find((w) => findGroup(w.group as LayoutNode, groupId));
  if (!tw) return;
  tw.group = syncFor(removeAndMerge(tw.group as LayoutNode, groupId)) as WindowTabGroup;
  notifyTauriWindowsChange();
}

function removeAndMerge(root: LayoutNode, targetId: string): LayoutNode {
  if (root.type === "group") {
    // 内部布局里的组同样可关闭 —— 含 `tab.floats` 内部浮窗里的 layout（票 43）
    if (!root.tabs.some((t) => t.layout || t.floats?.length)) return root;
    let changed = false;
    const tabs = root.tabs.map((t) => {
      let out = t;
      if (t.layout) {
        const next = removeAndMerge(t.layout, targetId);
        if (next !== t.layout) { out = { ...out, layout: next }; changed = true; }
      }
      if (t.floats?.length) {
        let fpChanged = false;
        const floats = t.floats.map((fp) => {
          const g = fp.group as unknown as LayoutNode;
          const next = removeAndMerge(g, targetId);
          if (next === g) return fp;
          fpChanged = true;
          return { ...fp, group: next as unknown as WindowTabGroup };
        });
        if (fpChanged) { out = { ...out, floats }; changed = true; }
      }
      return out;
    });
    // 幂等：整棵子树都没变化 → 返回原节点（不多造引用，setTree 不白通知）
    return changed ? { ...root, tabs } : root;
  }
  const idx = root.children.findIndex((c) => c.type === "group" && c.id === targetId);
  if (idx === -1) {
    // 目标不在这一层 —— 递归进孩子（孩子可能自带内部布局 / 内部浮窗）
    const children = root.children.map((c) => removeAndMerge(c, targetId));
    if (children.every((c, i) => c === root.children[i])) return root;
    return { ...root, children };
  }
  // 找到目标，移除它
  const newChildren = root.children.filter((_, i) => i !== idx);
  const newSizes = root.sizes.filter((_, i) => i !== idx);
  // 如果只剩一个子节点，收起 split
  if (newChildren.length === 1) {
    return newChildren[0];
  }
  // 归一化：使所有子节点比例和为 100
  const total = newSizes.reduce((a, b) => a + b, 0);
  if (total <= 0) {
    const each = 100 / newChildren.length;
    return { ...root, children: newChildren, sizes: newChildren.map(() => each) };
  }
  return {
    ...root,
    children: newChildren,
    sizes: newSizes.map((s) => (s / total) * 100),
  };
}

// ── 调整分割比例 ──

export function updateSizes(splitId: string, sizes: number[]) {
  mapTreeAcrossRoots((node) => {
    if (node.type === "split" && node.id === splitId) {
      return { ...node, sizes };
    }
    return node;
  });
}

// ── 面板显隐（三态统一） ──

/** 收缩时该连带收起的"列"节点。
 *
 *  「内部切割」把 activity 组包进包装 split（如 sidebar-left → sidebar-column），
 *  包出来的内容与 activity 组同属一列。只收缩 activity 组自身时，这一列在上层
 *  （根 split）仍占原宽度 → 空间收不回来（用户实测）。
 *
 *  规则: 一路向上走到**最顶层那个直接挂在水平 split 下的节点**——它的宽度由该
 *  水平父级分配, 收缩它才能让上层真正回收空间。沿途的中间层(垂直/水平嵌套)
 *  随之一并收起, 切割出的内容自然跟随。
 *
 *  返回该列节点 id；activity 组本身就是那一列（无包装层）时返回 null（行为不变）。
 *
 *  例: root(h) > sidebar-column(v) > sidebar-left(activity)
 *      → 返回 "sidebar-column"（整列收起, root 回收那 25% 宽度, 切割内容一并收起）。 */
export function findCollapsibleWrapper(root: LayoutNode, groupId: string): string | null {
  let cursor: string = groupId;
  let topColumn: string = groupId;
  while (true) {
    const p = findParentSplit(root, cursor);
    if (!p) break; // 到顶
    if (p.split.direction === "horizontal") {
      // cursor 直接挂在水平父级下 = 一个"列", 它的宽度由该父级分配
      topColumn = cursor;
    }
    cursor = p.split.id;
  }
  return topColumn === groupId ? null : topColumn;
}

/**
 * Batch 63 / 票 108：`node`（某个 `tab.floats[].group` 的自身组树）里是否含 `groupId`。
 * 只看 group / split 结构 —— **不**进 float 里标签的 `layout`（那一层由 `isInFloatOwnTree`
 * 的 `t.layout` 分支处理，是「floats 内层 layout」，既有测试锁定上移折宿主 outer-g）。
 */
function groupInFloatOwnTree(node: LayoutNode, groupId: string): boolean {
  if (node.type === "split") return node.children.some((c) => groupInFloatOwnTree(c, groupId));
  return node.id === groupId;
}

/**
 * Batch 63 / 票 108：组是否位于某个 `tab.floats[].group` **自己的组树**里
 * （内部浮窗的组 / split 根 float 的子组；不含 floats 内标签的 `layout`）。
 */
function isInFloatOwnTree(groupId: string): boolean {
  const visit = (node: LayoutNode): boolean => {
    if (node.type === "split") return node.children.some(visit);
    for (const t of node.tabs) {
      for (const fp of t.floats ?? []) {
        if (groupInFloatOwnTree(fp.group as unknown as LayoutNode, groupId)) return true;
      }
      if (t.layout && visit(t.layout)) return true;
    }
    return false;
  };
  return allLayoutRoots().some(visit);
}

/** Activity Bar 图标点击: expanded ↔ collapsed，hidden → collapsed。
 *  内部切割的包装层存在时连带收缩整列(见 findCollapsibleWrapper)——否则
 *  「收缩」只压窄 activity 自己, 包装列在上层仍占宽度, 空间收不回来(用户实测)。 */
export function toggleGroupCollapse(groupId: string) {
  const group = findGroupAnyRoot(groupId);
  if (!group) return;
  // 用户手动折叠/展开 → 取消「更新时自动展开」待执行的收回，尊重用户操作
  cancelAutoCollapse(groupId);
  const cur: Visibility = group.visibility || "expanded";
  const next: Visibility = cur === "collapsed" ? "expanded" : "collapsed";

  if (next === "collapsed") {
    // Batch 63 / 票 108：`tab.floats[].group` 自身组树里的组**只折自己**、不做折叠上移
    // —— 否则唯一可见子组 / group 根 float 会经 computeCollapsePath 沿 owner 链折到主树
    // 宿主组 outer-g（浮窗里的组没折，主窗口编辑器反倒折起来）。与 Batch 56 的
    // setGroupCollapsed 对 floats 组不上移对齐。
    if (isInFloatOwnTree(groupId)) {
      applyVisibility(groupId, "collapsed");
      return;
    }
    /**
     * 折叠上移：唯一可见子节点的折叠交还宿主处理（见 computeCollapsePath）。
     *
     * 例：底边栏的标签内部布局只有一个可见组时，折它只会剩标签条 + 空白；
     * 改折宿主 → 底边栏整体收成一条（竖直方向），与用户预期一致。
     */
    const path = computeCollapsePath(groupId);
    const target = path[path.length - 1];
    const targetIsGroup = !!findGroupAnyRoot(target);

    if (path.length > 1 && targetIsGroup) {
      // 宿主组：中间组恢复展开，只折叠宿主（之后展开宿主即恢复完整内容）
      for (const id of path.slice(0, -1)) setVisibility(id, "expanded");
    } else if (path.length > 1) {
      // 包装列：保持组折叠，折叠整列（图标条上点图标会连带展开，与 activity 侧边栏一致）
      setVisibility(groupId, "collapsed");
    }
    // applyVisibility 内的 normalizeActivityWrappers 会处理「activity 组折叠 ⇒ 包装列折叠」
    applyVisibility(target, "collapsed");
    return;
  }

  // ── 展开 ──
  // 路径上所有折叠的祖先 split 一起展开（不只是顶层列 —— 包装列可能嵌在
  // 多级垂直 split 里，漏掉中间层组展开了也看不见）
  expandCollapsedAncestors(groupId);
  applyVisibility(groupId, "expanded");
}

/**
 * 读取任意节点（group 或 split）的当前可见性。
 *
 * 两种节点语义同构：`visibility` 三态都直接挂在节点上，缺省 = expanded。
 * 之前 group / split 各写一套判定，四个分支在 toggle 里重复展开。
 */
function visibilityOf(nodeId: string): Visibility | null {
  const g = findGroupAnyRoot(nodeId);
  if (g) return g.visibility || "expanded";
  let found: Visibility | null = null;
  for (const root of allLayoutRoots()) {
    if (found !== null) break;
    mapTree(root, (n) => {
      if (found !== null) return n;
      // split 的 visibility 挂在节点本身（整列隐藏）
      if (n.type === "split" && n.id === nodeId) found = n.visibility || "expanded";
      return n;
    });
  }
  return found;
}

/**
 * 设置任意节点（group 或 split）的可见性，并处理空间回收。
 *
 * **单一实现**：group 与 split 只在「用哪个 setter」上不同，其余（何时归还
 * 空间、何时发出树变更）完全一致。早先这里是 group / split 的两份 if-else。
 */
function applyVisibility(nodeId: string, v: Visibility) {
  const isGroup = !!findGroupAnyRoot(nodeId);
  // 节点可以是内部布局的根 split —— 它没有父 split，但仍是合法目标（mapTree 能改到它）
  if (!isGroup && !findParentSplitAnyRoot(nodeId) && !isSplitAnyRoot(nodeId)) return; // 节点不存在
  const prev = visibilityOf(nodeId) ?? "expanded";

  if (isGroup) setVisibility(nodeId, v);
  else setNodeVisibility(nodeId, v);

  // hidden ⇄ 可见 时才动尺寸：collapsed 仍占图标栏宽度，不回收空间
  if (prev === "hidden" && v !== "hidden") redistributeSizes(nodeId, false);
  else if (prev !== "hidden" && v === "hidden") redistributeSizes(nodeId, true);

  // 活动栏组折叠 ⇒ 包装列也必须折叠，否则只剩图标条 + 空白（含「显示左栏」后又展开列的情况）
  // 按根各自对账：主树走 setTree；浮窗/原生窗口组就地替换并各自通知。
  const nextTree = normalizeActivityWrappers(tree);
  if (nextTree !== tree) setTree(nextTree);
  for (const fp of floatingPanels) {
    const next = normalizeActivityWrappers(fp.group as LayoutNode);
    if (next !== (fp.group as LayoutNode)) { fp.group = next as WindowTabGroup; notifyFloatingChange(); }
  }
  for (const tw of tauriWindows) {
    const next = normalizeActivityWrappers(tw.group as LayoutNode);
    if (next !== (tw.group as LayoutNode)) { tw.group = next as WindowTabGroup; notifyTauriWindowsChange(); }
  }
}

/**
 * Toolbar 按钮：可见/collapsed → hidden，hidden → expanded。
 *
 * collapsed 也归入「隐藏方向」：用户在工具栏点「隐藏左栏」时，图标条也该收起 ——
 * 否则点一下毫无变化（早先 split 分支里 collapsed 被单列出来变成 expanded，
 * 与 group 分支行为不一致）。
 */
export function toggleGroupHidden(nodeId: string) {
  const cur = visibilityOf(nodeId);
  if (cur === null) return;
  applyVisibility(nodeId, cur === "hidden" ? "expanded" : "hidden");
}

// Shortcuts
export function toggleLeftPanel() { toggleGroupHidden(G.sidebarLeft); }
// toggleLeftPanel 语义应为"隐藏整个左侧列"——但默认布局 sidebar 是 group,
// 用户内部切分后它被包进 sidebar-column(split)。两者都隐藏 → 根第一个 child
// 的组/列。这里保持 toggleGroupHidden 对 group 的兼容, 另加整列开关:
export function toggleLeftColumn() {
  // 根第一个 child = 左侧区域（可能是 group 或 split 列）
  const root = tree;
  if (root.type !== "split") return toggleGroupHidden(G.sidebarLeft);
  const leftChild = root.children[0];
  if (!leftChild) return;
  // child 可能被嵌套再一层(用户切分), 但最外层一定是根第一个 child
  toggleGroupHidden(leftChild.id);
}
/**
 * 「切换右侧面板」此刻在树里真正的目标节点 id（工具按钮 / 命令 / toggleRightPanel 共用）。
 *
 * 四档按优先级：
 *  1. `chat-split` 在树里（旧布局 / 用户切出来的右侧整列）→ `"chat-split"`；
 *  2. `chat-messages-group` 在树里（default / dense 预设的右列）→ `"chat-messages-group"`；
 *  3. `chat-messages` 面板所在的组（chat 预设里消息区在 `editor-area` 标签的内部布局里）
 *     → 该组 id；
 *  4. 都没有（用户把消息区删光/浮出）→ `null`，调用方不得无脑 toggle。
 *
 * 早先 toggleRightPanel 兜底硬编码 `chat-messages-group`：chat 预设里它不存在 →
 * toggleGroupHidden → applyVisibility 找不到节点 → 静默 no-op（点按钮没反应）。
 * 工具栏 isVisible 也拿着树里不存在的 `chat-split` 问父级，恒回 true（按钮永远高亮）。
 */
export function resolveRightPanelGroup(root: LayoutNode = tree): string | null {
  if (findParentSplit(root, G.chatSplit)) return G.chatSplit;
  if (findGroup(root, G.chatMessages)) return G.chatMessages;
  const hit = findTabByPanelId(root, "chat-messages");
  if (hit) return hit.groupId;
  return null;
}

export function toggleRightPanel() {
  // 目标可能不存在（用户把消息区删光了）：此时什么都不做，别拿一个不存在的 id 去 toggle
  // （applyVisibility 会静默 return，看似无害，但让调用方无法区分「切换了」与「没得切」）。
  const target = resolveRightPanelGroup();
  if (!target) return;
  toggleGroupHidden(target);
}
export function toggleBottomPanel() { toggleGroupHidden(G.bottomPanel); }

// ── 布局预设 — 替代「恢复默认布局」：从预设里选一套面板排布 ──

export interface LayoutPreset {
  id: string;
  nameKey: string;
  descKey: string;
  /** 构建一棵全新的布局树（标题用 pt()，应用时还会 refreshTitles 兜底） */
  build: () => LayoutNode;
}

/**
 * 纯聊天：左栏收成图标条（悬停展开），聊天消息占中央，输入区在中央底部。
 *
 * 镜像 2026-12-09 的工作区布局：
 *  · 左侧整列持久折叠（sidebar-left: collapsed + hoverExpand）→ 只剩 48px 图标条；
 *  · 聊天消息放在 `editor-area` 的一个标签里，标签自带内部布局：
 *    上部消息、下部一个组（计划/子代理/快捷提示）—— 该组 collapsed + hoverExpand +
 *    autoExpandOnUpdate，平时收成条、更新时自动展开 5 秒；
 *  · 输入区（activity-bottom）展开在中央列底部。
 */
function buildChatLayout(): LayoutNode {
  return {
    type: "split",
    id: "root",
    direction: "horizontal",
    sizes: [27, 73],
    children: [
      {
        // 整列收起：只剩侧边图标条，悬停可临时展开
        type: "split",
        id: "sidebar-column",
        direction: "vertical",
        visibility: "collapsed",
        sizes: [100],
        children: [
          {
            type: "group",
            id: G.sidebarLeft,
            tabStyle: "activity",
            visibility: "collapsed",
            hoverExpand: true,
            tabs: [
              { id: "tab-sessions", panelId: "sessions", title: pt("sessions"), icon: "sessions" },
              { id: "tab-files", panelId: "files", title: pt("files"), icon: "files" },
              { id: "tab-plugin-market", panelId: "plugin-market", title: pt("plugin-market"), icon: "package" },
              { id: "tab-workers", panelId: "workers", title: pt("workers"), icon: "workers" },
              { id: "tab-skills", panelId: "skills", title: pt("skills"), icon: "skills" },
            ],
            activeTabId: "tab-sessions",
          },
        ],
      },
      {
        type: "split",
        id: G.centerColumn,
        direction: "vertical",
        // 72/28 会漂成 28.000000000000004（见 chat-inner 的注释）→ 用 70/30
        sizes: [70, 30],
        children: [
          {
            type: "group",
            id: G.editorArea,
            tabs: [
              {
                id: "tab-chat-msgs",
                panelId: "chat-messages",
                title: pt("chat-messages"),
                icon: "messages",
                // 聊天标签自带内部布局：上部消息 + 下部（折叠的计划/子代理/快捷提示）
                layout: {
                  type: "split",
                  id: "chat-inner",
                  direction: "vertical",
                  // 72/28 在 IEEE 下 72/100*100 会漂出 28.000000000000004，round-trip 判定不等 —— 用 70/30
                  sizes: [70, 30],
                  children: [
                    {
                      type: "group",
                      id: "chat-inner-main",
                      tabs: [
                        { id: "tab-chat-msgs-inner", panelId: "chat-messages", title: pt("chat-messages"), icon: "messages" },
                      ],
                      activeTabId: "tab-chat-msgs-inner",
                    },
                    {
                      type: "group",
                      id: "chat-inner-bottom",
                      visibility: "collapsed",
                      hoverExpand: true,
                      autoExpandOnUpdate: true,
                      tabs: [
                        { id: "tab-quick-prompts", panelId: "quick-prompts", title: pt("quick-prompts"), icon: "quickPrompts" },
                        { id: "tab-plan", panelId: "plan", title: pt("plan"), icon: "plan" },
                        { id: "tab-subagents", panelId: "subagents", title: pt("subagents"), icon: "subagents" },
                      ],
                      activeTabId: "tab-quick-prompts",
                    },
                  ],
                },
              },
              { id: "tab-desktop", panelId: "super-desktop", title: pt("super-desktop"), icon: "superDesktop" },
              { id: "tab-editor", panelId: "editor", title: pt("editor"), icon: "editor" },
              { id: "tab-notes", panelId: "notes", title: pt("notes"), icon: "notes" },
            ],
            activeTabId: "tab-chat-msgs",
          },
          {
            type: "group",
            id: G.bottomPanel,
            tabStyle: "activity-bottom",
            tabs: [
              { id: "tab-chat-input", panelId: "chat-input", title: pt("chat-input"), icon: "input" },
            ],
            activeTabId: "tab-chat-input",
          },
        ],
      },
    ],
  };
}

/** 信息密度最高：镜像 claude-code-haha-dev 工作区的四区布局 */
/**
 * 信息密度最高：镜像 2026-12-09 的工作区（用户指定该预设更新为当时的布局）。
 *
 * 结构（快照见 .scratch/dense-preset/current-layout-2026-12-09.json）：
 *  · 左列整列持久折叠（sidebar-left: activity + collapsed + hoverExpand）→ 图标条；
 *    当时的 sidebar-bottom 只有隐藏空组（历史残留），不进预设；
 *  · 中列 [66,34]：editor-area（超级桌面/编辑器/笔记/终端）+ bottom-panel
 *    （activity-bottom，**收起** + 悬停展开，只有输入）；
 *  · 右列 chat-messages-group（activity-right）：聊天标签带内部布局 ——
 *    上部消息、下部组（计划/子代理/快捷提示）collapsed + hoverExpand +
 *    autoExpandOnUpdate，数据变动时自动展开 5 秒。
 *
 * sizes 全部取浮点精确值（round-trip 不漂）：[21,46,33]、[66,34]。
 */
function buildDenseLayout(): LayoutNode {
  return {
    type: "split",
    id: "root",
    direction: "horizontal",
    sizes: [21, 46, 33],
    children: [
      {
        type: "split",
        id: "sidebar-column",
        direction: "vertical",
        visibility: "collapsed",
        sizes: [100],
        children: [
          {
            type: "group",
            id: G.sidebarLeft,
            tabStyle: "activity",
            visibility: "collapsed",
            hoverExpand: true,
            tabs: [
              { id: "tab-sessions", panelId: "sessions", title: pt("sessions"), icon: "sessions" },
              { id: "tab-files", panelId: "files", title: pt("files"), icon: "files" },
              { id: "tab-plugin-market", panelId: "plugin-market", title: pt("plugin-market"), icon: "package" },
              { id: "tab-workers", panelId: "workers", title: pt("workers"), icon: "workers" },
              { id: "tab-skills", panelId: "skills", title: pt("skills"), icon: "skills" },
            ],
            activeTabId: "tab-sessions",
          },
        ],
      },
      {
        type: "split",
        id: G.centerColumn,
        direction: "vertical",
        sizes: [66, 34],
        children: [
          {
            type: "group",
            id: G.editorArea,
            tabs: [
              { id: "tab-desktop", panelId: "super-desktop", title: pt("super-desktop"), icon: "superDesktop" },
              { id: "tab-editor", panelId: "editor", title: pt("editor"), icon: "editor" },
              { id: "tab-notes", panelId: "notes", title: pt("notes"), icon: "notes" },
              { id: "tab-terminal", panelId: "terminal", title: pt("terminal"), icon: "terminal" },
            ],
            activeTabId: "tab-desktop",
          },
          {
            type: "group",
            id: G.bottomPanel,
            tabStyle: "activity-bottom",
            visibility: "collapsed",
            hoverExpand: true,
            // 用户要求写进预设：输入区收到数据更新（插入文字/引用等）时自动展开，
            // 预览 5 秒后收回（Toast 会提示）。
            autoExpandOnUpdate: true,
            tabs: [
              { id: "tab-chat-input", panelId: "chat-input", title: pt("chat-input"), icon: "input" },
            ],
            activeTabId: "tab-chat-input",
          },
        ],
      },
      {
        type: "group",
        id: G.chatMessages,
        tabStyle: "activity-right",
        tabs: [
          {
            id: "tab-chat-msgs",
            panelId: "chat-messages",
            title: pt("chat-messages"),
            icon: "messages",
            layout: {
              type: "split",
              id: "chat-inner",
              direction: "vertical",
              sizes: [66, 34],
              children: [
                {
                  type: "group",
                  id: "chat-inner-main",
                  tabs: [
                    { id: "tab-chat-msgs-inner", panelId: "chat-messages", title: pt("chat-messages"), icon: "messages" },
                  ],
                  activeTabId: "tab-chat-msgs-inner",
                },
                {
                  type: "group",
                  id: "chat-inner-bottom",
                  visibility: "collapsed",
                  hoverExpand: true,
                  autoExpandOnUpdate: true,
                  tabs: [
                    { id: "tab-quick-prompts", panelId: "quick-prompts", title: pt("quick-prompts"), icon: "quickPrompts" },
                    { id: "tab-plan", panelId: "plan", title: pt("plan"), icon: "plan" },
                    { id: "tab-subagents", panelId: "subagents", title: pt("subagents"), icon: "subagents" },
                  ],
                  activeTabId: "tab-quick-prompts",
                },
              ],
            },
          },
        ],
        activeTabId: "tab-chat-msgs",
      },
    ],
  };
}

export const LAYOUT_PRESETS: LayoutPreset[] = [
  { id: "default", nameKey: "layoutPreset.default", descKey: "layoutPreset.defaultDesc", build: createDefaultTree },
  { id: "chat", nameKey: "layoutPreset.chat", descKey: "layoutPreset.chatDesc", build: buildChatLayout },
  { id: "dense", nameKey: "layoutPreset.dense", descKey: "layoutPreset.denseDesc", build: buildDenseLayout },
];

export function getLayoutPreset(id: string): LayoutPreset | undefined {
  return LAYOUT_PRESETS.find((p) => p.id === id);
}

/** 应用一套预设：替换主布局树、清空浮动窗口，改动走正常布局保存链路 */
export function applyLayoutPreset(id: string): boolean {
  const preset = getLayoutPreset(id);
  if (!preset) return false;
  tree = refreshTitles(preset.build());
  floatingPanels = [];
  // tauriWindows 刻意保留：原生子窗口是独立的 OS 窗口，不属于主布局树/预设；
  // 切预设（含 resetLayout）只换主窗口布局，不应把用户开着的原生窗口关掉或从注册表删掉。
  // （票 19 的语义决定：保留。「关掉原生窗口」属于 removeTauriWindow 的职责，不是预设的。）
  _floatingZCounter = 1000;
  windowBus.emit(Events.LAYOUT_TREE_CHANGED, { tree }, { sticky: true });
  windowBus.emit(Events.LAYOUT_FLOATING_CHANGED, { floatingPanels: [] }, { sticky: true });
  return true;
}

export function resetLayout() {
  applyLayoutPreset("default");
}
