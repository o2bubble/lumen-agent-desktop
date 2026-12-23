import React, { memo, useState, useEffect, useRef, useCallback } from "react";
import { LAYOUT_GROUP_IDS } from "../stores/layoutAnchors";
import { getFloatingPanels, updateFloatingPosition, updateFloatingSize, updateFloatingChrome, bringFloatingToFront, removeFloatingPanel, setActiveTabInFloating, setActiveChildInFloating, removeTabFromFloating, removeChildFromFloatingTab, createFloatingFromTab, createTauriWindowFromTab, addTab, ensureGroupVisible, minimizeFloating, resolveRootEdgeGroup, findTabFloatHost } from "../stores/layoutStore";
import { useEventHandler } from "../services/useService";
import { Events, type LayoutFloatingChangedPayload } from "../services/events";
import { resolveTabRender } from "../stores/panelRegistry";
import { prepareDrag, ensureGlobalDragListeners, subscribeDragState, computeDropTarget, LayoutNodeView, resolveTabContentMode, TabFloatsLayer } from "./LayoutRenderer";
import { showCtxMenu, ctxMenuSeq } from "./ContextMenu";
import type { ContextMenuItem } from "./ContextMenu";
import type { FloatingWindow, FloatingChrome, TabInstance, TabFloatingWindow, LayoutNode, SplitNode } from "../types/layout";
import { firstTabInNode, countTabsInNode } from "../types/layout";
import { clampTabFloatToArea, updateFloatingPanel } from "../stores/layoutStore";
import { snapToEdge, edgeStripRect, EDGE_STRIP_PX, tabScope, ROOT_SCOPE, type EdgeSide, type DragScope } from "../stores/dragScope";
import { iconFor } from "../utils/icons";
import { Pin } from "lucide-react";
import { t } from "../i18n";

const FLOATING_WIN_BASE = {
  position: "fixed",
  display: "flex",
  flexDirection: "column",
  overflow: "hidden",
} as const;

/** 外壳配置解析 —— 缺省字段一律视为 true（= 现有全部浮窗的行为）。
 *  导出供单测锁定默认值语义。 */
export function resolveChrome(chrome: FloatingChrome | undefined) {
  return {
    titleBar: chrome?.titleBar !== false,
    background: chrome?.background !== false,
    border: chrome?.border !== false,
    shadow: chrome?.shadow !== false,
    resizable: chrome?.resizable !== false,
  };
}

const FLOATING_BG = {
  backgroundColor: "var(--bg-root)",
  borderRadius: 6,
} as const;

const FLOATING_BORDER = { border: "1px solid var(--border-medium)" } as const;

const FLOATING_SHADOW = {
  boxShadow: "0 8px 32px rgba(0,0,0,0.24), 0 2px 8px rgba(0,0,0,0.12)",
} as const;

const FLOATING_TITLE_BAR = {
  display: "flex",
  alignItems: "center",
  height: 32,
  backgroundColor: "var(--bg-hover)",
  borderBottom: "1px solid var(--border-medium)",
  flexShrink: 0,
  cursor: "default",
  userSelect: "none",
} as const;

const FLOATING_DOCK_HANDLE = {
  width: 20, height: 20, display: "flex", alignItems: "center",
  justifyContent: "center", cursor: "grab", borderRadius: 3,
  color: "var(--fg-muted)", fontSize: 14, flexShrink: 0, marginLeft: 4,
  userSelect: "none",
} as const;

const FLOATING_TAB_BASE = {
  display: "flex",
  alignItems: "center",
  padding: "0 10px",
  height: "100%",
  cursor: "grab",
  fontSize: 11,
  fontFamily: "var(--font-sans)",
  gap: 4,
  whiteSpace: "nowrap",
} as const;

const FLOATING_CMP_TAB_BASE = {
  display: "flex", alignItems: "center", padding: "0 8px", height: "100%",
  cursor: "grab", fontSize: 10, fontFamily: "var(--font-sans)",
  gap: 3, userSelect: "none", whiteSpace: "nowrap",
} as const;

const FLOATING_CLOSE_BTN = {
  width: 28, height: 28, display: "flex", alignItems: "center",
  justifyContent: "center", cursor: "pointer", borderRadius: 4,
  fontSize: 14, color: "var(--fg-secondary)", marginRight: 2,
} as const;

/** 最小化按钮：尺寸/颜色与关闭一致，只是图形不同（不抢关闭的视觉重量）。 */
const FLOATING_MIN_BTN = {
  ...FLOATING_CLOSE_BTN,
  fontSize: 16,
  marginRight: 0,
} as const;

const FLOATING_CONTENT = {
  flex: 1, overflow: "auto", minHeight: 0, position: "relative",
} as const;

const FLOATING_NO_CONTENT = {
  display: "flex", alignItems: "center", justifyContent: "center",
  height: "100%", color: "var(--fg-muted)", fontSize: 12,
  fontFamily: "var(--font-sans)",
} as const;

const FLOATING_CMP_BAR = {
  display: "flex", height: 26, backgroundColor: "var(--bg-hover)",
  borderBottom: "1px solid var(--border-medium)", flexShrink: 0, overflow: "hidden",
} as const;

const FLOATING_RESIZE_HANDLE = {
  position: "absolute",
  zIndex: 10,
} as const;

function _FloatingRenderer() {
  const [, setVersion] = useState(0);

  useEventHandler<LayoutFloatingChangedPayload>(Events.LAYOUT_FLOATING_CHANGED, () => setVersion((v) => v + 1));

  useEffect(() => {
    const u2 = subscribeDragState(() => setVersion((v) => v + 1));
    return () => { u2(); };
  }, []);

  const panels = getFloatingPanels();
  if (panels.length === 0) return null;

  return (
    <>
      {panels.map((fp) => (
        <FloatingPanelView key={fp.id} panel={fp} />
      ))}
    </>
  );
}

// ── 浮窗右键菜单 ──

function floatingTabMenu(floatingId: string, tab: TabInstance, compoundParentId?: string): ContextMenuItem[] {
  const fps = getFloatingPanels();
  const fp = fps.find((f) => f.id === floatingId);
  // 票 56（Batch 23）：`floatingId` 也可能是标签内部浮窗（`tab.floats`）的 id —— 不在
  // `floatingPanels` 里时按 `findTabFloatHost` 回退取 float.group 的标签数，
  // 否则 tabCount 恒 0 →「浮动标签」恒 disabled。
  // 票 59 / 60（Batch 26）：`fp.group` 或 `findTabFloatHost(...).float.group` 都可能是
  // split 根（`tab.floats[].group`，Batch 25）—— 直接 `.tabs.length` 对 split 根是
  // `undefined.length` 崩。统一走 `countTabsInNode`（group 根结果同 `.tabs.length`）。
  const tabCount = fp
    ? countTabsInNode(fp.group as unknown as LayoutNode)
    : countTabsInNode(findTabFloatHost(floatingId)?.float.group as unknown as LayoutNode | undefined);

  return [
    {
      label: t("layout.openInNewWindow"),
      action: () => {
        if (compoundParentId) {
          removeChildFromFloatingTab(floatingId, compoundParentId, tab.id);
        } else {
          removeTabFromFloating(floatingId, tab.id);
        }
        createTauriWindowFromTab(tab);
        // Clean up empty floating panel
        if (getFloatingPanels().find((f) => f.id === floatingId)?.group.tabs.length === 0) {
          removeFloatingPanel(floatingId);
        }
      },
      disabled: !!compoundParentId,
    },
    {
      label: t("layout.floatTab"),
      action: () => {
        if (compoundParentId) {
          removeChildFromFloatingTab(floatingId, compoundParentId, tab.id);
        } else {
          removeTabFromFloating(floatingId, tab.id);
        }
        createFloatingFromTab(tab);
      },
      disabled: !compoundParentId && tabCount <= 1,
    },
    {
      label: t("layout.closeTab"),
      action: () => {
        if (compoundParentId) {
          removeChildFromFloatingTab(floatingId, compoundParentId, tab.id);
        } else {
          removeTabFromFloating(floatingId, tab.id);
        }
      },
    },
  ];
}

// ── 悬浮面板视图 ──

/**
 * 把一次缩放的 `{x, y, width, height}` 夹进容器（仅 `anchor="container"` 用）。
 *
 * 用户要求（2026-12-18）：缩放内部浮窗不能超出所属标签的内容区 —— 否则会被
 * `overflow:hidden` 裁掉边和手柄，拖不回来。规则：
 *  - 右/下边不超出容器：`x + w <= area.width`、`y + h <= area.height`
 *  - 左/上边不小于 0：`x >= 0`、`y >= 0`
 *  - 尺寸不超过容器；最小尺寸 200×150 与容器尺寸取小者（容器比最小尺寸还小
 *    时不能要求比容器大 —— 那必然出界）
 *
 * 纯函数，导出供单测直接覆盖几何数学。
 */
export function clampContainerResize(
  rect: { x: number; y: number; width: number; height: number },
  area: { width: number; height: number },
): { x: number; y: number; width: number; height: number } {
  const minW = Math.min(200, area.width);
  const minH = Math.min(150, area.height);
  const maxW = Math.max(0, area.width);
  const maxH = Math.max(0, area.height);
  const w = Math.max(minW, Math.min(maxW, rect.width));
  const h = Math.max(minH, Math.min(maxH, rect.height));
  const maxX = Math.max(0, area.width - w);
  const maxY = Math.max(0, area.height - h);
  return {
    x: Math.max(0, Math.min(maxX, rect.x)),
    y: Math.max(0, Math.min(maxY, rect.y)),
    width: w,
    height: h,
  };
}

/**
 * 浮窗视图。
 *
 * `anchor` 决定坐标系：
 *  - `"viewport"`（缺省）：`position: fixed`，x/y 是**视口**坐标（全局浮窗）
 *  - `"container"`：`position: absolute`，x/y 是**所属容器**（标签内容区）坐标，
 *    拖动/缩放结果都被夹在容器内 —— 内部浮窗不能露出标签范围。
 */
export function FloatingPanelView({ panel, anchor = "viewport", containerSize, scope = ROOT_SCOPE, onUpdate, onChromeChange, onClose, onMinimize, onEdgeChange, onTogglePin, onBringToFront }: {
  panel: FloatingWindow | TabFloatingWindow;
  anchor?: "viewport" | "container";
  /**
   * 拖拽作用域（票 59 / Batch 26）：split 根 float 内容区直接渲染该 float 的布局树
   * （`<LayoutNodeView node={split} scope={scope} />`），子组的拖拽/落点判定按它走。
   * 缺省 `ROOT_SCOPE`（全局浮窗）；容器浮窗由所属标签的 `TabFloatsLayer` 传 `tabScope(tab.id)`。
   */
  scope?: DragScope;
  /** 容器尺寸（仅 anchor="container" 时需要，用于夹取） */
  containerSize?: { width: number; height: number };
  /**
   * 持久化回调（仅 anchor="container"）：指向所属标签。
   * 不传则改动只留在 DOM 上（全局浮窗走既有 store 函数）。
   */
  onUpdate?: (patch: { x?: number; y?: number; width?: number; height?: number }) => void;
  /** 改外壳（标题栏开关等）。不传则全局浮窗走 updateFloatingChrome。 */
  onChromeChange?: (chrome: FloatingChrome | undefined) => void;
  /** 关闭 / 最小化。不传则走全局浮窗的对应 store 函数。 */
  onClose?: () => void;
  onMinimize?: () => void;
  /** 吸附边变化（拖到边缘松手 / 取消吸附）。不传则全局浮窗走 updateFloatingPanel。 */
  onEdgeChange?: (edge: EdgeSide | undefined) => void;
  /** 固定/取消固定（位置与尺寸锁定）。不传则全局浮窗走 updateFloatingPanel。 */
  onTogglePin?: (pinned: boolean) => void;
  /**
   * 「置顶」回调（仅 anchor="container"）。点中浮窗 → 把它提到最前。
   * 不传时该浮窗在容器内无法置顶（全局浮窗走 bringFloatingToFront）。
   */
  onBringToFront?: () => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  /** 右键 capture 阶段记下的菜单版本号 —— 面板自己开了菜单就不再顶替（见根节点 onContextMenu） */
  const ctxSeqAtCapture = useRef(0);
  const dragRef = useRef<{
    type: "move" | "resize"; dir?: string;
    sx: number; sy: number;
    ix: number; iy: number;
    iw: number; ih: number;
  } | null>(null);

  const chrome = resolveChrome(panel.chrome);
  /** 贴边收缩态：悬停才展开。刻意不放持久化 —— 这是瞬时的交互反馈。 */
  const [edgeHovered, setEdgeHovered] = useState(false);
  /**
   * 已固定：位置与尺寸都不允许改。
   * 拖动、缩放、吸附三处的入口全部要挡 —— 只挡一处等于没挡（用户照样能从别的路径挪动）。
   */
  const pinned = panel.pinned === true;
  const togglePin = useCallback(() => {
    const next = !pinned;
    if (onTogglePin) onTogglePin(next);
    else updateFloatingPanel(panel.id, { pinned: next });
  }, [panel.id, pinned, onTogglePin]);
  /** 切换标题栏：显式写 false（而不是删除对象）—— 用户切走的正是默认的「有标题栏」。 */
  const toggleTitleBar = useCallback(() => {
    const next = { ...(panel.chrome ?? {}), titleBar: !chrome.titleBar };
    if (onChromeChange) onChromeChange(next);
    else updateFloatingChrome(panel.id, next);
  }, [panel.id, panel.chrome, chrome.titleBar, onChromeChange]);
  const group = panel.group;
  // 票 59（Batch 26）：`tab.floats[].group` 可为 **split 根**（Batch 25 起 store 接受）——
  // 那种 float 没有 `group.tabs`，`.tabs.find` 直接 TypeError。split 根走下面的专用分支：
  // 标题/ghost 用 firstTabInNode 兜底，内容区直接渲染整棵 `LayoutNodeView`（各子组自带
  // 标签条与菜单），不访问 flat 的 tabs / tab bar / compound bar / nested 分支。
  const isSplitRoot = (group as { type?: string }).type === "split";
  // 兜底到第一个 tab：早期版本的浮窗可能存着对不上的 activeTabId（空串），
  // 那样标题与内容都解析不出来，整窗只剩「无内容」。
  const activeTab: TabInstance | undefined = isSplitRoot
    ? (firstTabInNode(group as unknown as LayoutNode) ?? undefined)
    : (group.tabs.find((t) => t.id === group.activeTabId) ?? group.tabs[0]);

  // 解析内容
  // 活动标签自带内部布局（nested）时递归渲染 `tab.layout`（票 29）——**不降级**成外层面板。
  // 非 nested（单面板 / 复合组）保持原有 resolveTabRender 路径。
  let contentRender: (() => React.ReactNode) | undefined;
  let nestedLayout: React.ReactNode | undefined;
  let splitContent: React.ReactNode | undefined;
  let compoundTabs: TabInstance[] | undefined;

  if (isSplitRoot) {
    splitContent = (
      <div
        data-float-split-root={group.id}
        style={{
          display: "flex",
          flexDirection: "column",
          height: "100%",
          minWidth: 0,
          minHeight: 0,
          position: "relative",
          overflow: "hidden",
        }}
      >
        <LayoutNodeView node={group as unknown as LayoutNode} scope={scope} />
      </div>
    );
  } else if (activeTab) {
    if (activeTab.children?.length) {
      compoundTabs = activeTab.children;
    }
    if (resolveTabContentMode(activeTab) === "nested" && activeTab.layout) {
      nestedLayout = (
        <div
          data-float-nested={activeTab.id}
          style={{
            display: "flex",
            flexDirection: "column",
            height: "100%",
            minWidth: 0,
            minHeight: 0,
            position: "relative",
            overflow: "hidden",
          }}
        >
          <LayoutNodeView node={activeTab.layout} scope={tabScope(activeTab.id)} />
          {/* 票 35：标签内部浮窗（tab.floats）+ 最小化还原入口 —— 与主树 TabLayoutMount 共用
              同一层。groupId 传外层组 id：updateTabFloat 已跨根寻址。 */}
          <TabFloatsLayer tab={activeTab} groupId={group.id} scope={tabScope(activeTab.id)} />
        </div>
      );
    } else {
      contentRender = resolveTabRender(activeTab);
      // 票 70（Batch 34，方案 2）：非 nested 的活动标签也可能带 `tab.floats`（floats 语义
      // 独立于 layout，如解散内部布局后）—— 与主树 TabGroupView 同款：包一层定位宿主并挂
      // `TabFloatsLayer`（groupId 传外层组 id；updateTabFloat 已跨根寻址）。
      if ((activeTab.floats?.length ?? 0) > 0) {
        const renderFloatContent = contentRender;
        const floatTab = activeTab;
        contentRender = () => (
          <div
            data-tab-floats-host=""
            style={{
              position: "relative",
              overflow: "hidden",
              display: "flex",
              flexDirection: "column",
              height: "100%",
              minWidth: 0,
              minHeight: 0,
            }}
          >
            {renderFloatContent?.()}
            <TabFloatsLayer tab={floatTab} groupId={group.id} scope={tabScope(floatTab.id)} />
          </div>
        );
      }
    }
  }

  // ── 拖拽移动（标题栏，或内容中标记 data-float-drag 的元素）──

  const onDragStart = useCallback((e: React.MouseEvent) => {
    // 固定态：拖动整个不启动（不是拖完再还原 —— 那会有一帧的位移闪动）
    if (pinned) return;
    e.preventDefault();
    if (anchor === "viewport") bringFloatingToFront(panel.id);
    else onBringToFront?.(); // 容器浮窗：交给所属标签的 store 置顶
    dragRef.current = {
      type: "move",
      sx: e.clientX, sy: e.clientY,
      ix: panel.x, iy: panel.y,
      iw: 0, ih: 0,
    };

    function onMove(ev: MouseEvent) {
      if (!dragRef.current) return;
      const dx = ev.clientX - dragRef.current.sx;
      const dy = ev.clientY - dragRef.current.sy;
      const el = panelRef.current;
      if (el) {
        const next = { x: dragRef.current.ix + dx, y: dragRef.current.iy + dy };
        if (anchor === "container" && containerSize) {
          const c = clampTabFloatToArea({ ...next, width: panel.width, height: panel.height }, containerSize);
          el.style.left = `${c.x}px`;
          el.style.top = `${c.y}px`;
        } else {
          el.style.left = `${next.x}px`;
          el.style.top = `${next.y}px`;
        }
      }
    }
    function onUp() {
      if (!dragRef.current) return;
      const el = panelRef.current;
      if (el) {
        // 落点先算出来；靠近边缘则吸附（并记下吸附边，悬停展开用）
        const pos = anchor === "container"
          ? { x: el.offsetLeft, y: el.offsetTop, width: el.offsetWidth, height: el.offsetHeight }
          : (() => {
              const r = el.getBoundingClientRect();
              return { x: r.left, y: r.top, width: r.width, height: r.height };
            })();
        const area = anchor === "container" && containerSize
          ? containerSize
          : { width: window.innerWidth, height: window.innerHeight };
        const snap = snapToEdge(pos, area);

        if (anchor === "container") {
          onUpdate?.({ x: snap?.x ?? pos.x, y: snap?.y ?? pos.y, width: pos.width, height: pos.height });
          if (onEdgeChange) onEdgeChange(snap?.edge);
        } else {
          updateFloatingPosition(panel.id, snap?.x ?? pos.x, snap?.y ?? pos.y);
          updateFloatingSize(panel.id, pos.width, pos.height);
          updateFloatingPanel(panel.id, { edge: snap?.edge });
        }
      }
      dragRef.current = null;
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
    }
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp, { once: true });
  }, [panel.id, panel.x, panel.y, anchor, containerSize, onUpdate, onEdgeChange, pinned, onBringToFront]);

  // ── Resize 把手拖拽 ──

  const resizeDirs = ["n", "ne", "e", "se", "s", "sw", "w", "nw"];

  const onResizeMouseDown = useCallback((e: React.MouseEvent, dir: string) => {
    if (pinned) return;
    e.preventDefault();
    e.stopPropagation();
    if (anchor === "viewport") bringFloatingToFront(panel.id);
    else onBringToFront?.(); // 容器浮窗：交给所属标签的 store 置顶
    dragRef.current = {
      type: "resize", dir,
      sx: e.clientX, sy: e.clientY,
      ix: panel.x, iy: panel.y,
      iw: panel.width, ih: panel.height,
    };

    function onMove(ev: MouseEvent) {
      if (!dragRef.current) return;
      const dx = ev.clientX - dragRef.current.sx;
      const dy = ev.clientY - dragRef.current.sy;
      const el = panelRef.current;
      if (!el) return;

      const d = dragRef.current.dir!;
      let w = dragRef.current.iw;
      let h = dragRef.current.ih;
      let x = dragRef.current.ix;
      let y = dragRef.current.iy;

      if (d.includes("e")) w = Math.max(200, dragRef.current.iw + dx);
      if (d.includes("w")) { w = Math.max(200, dragRef.current.iw - dx); x = dragRef.current.ix + dx; }
      if (d.includes("s")) h = Math.max(150, dragRef.current.ih + dy);
      if (d.includes("n")) { h = Math.max(150, dragRef.current.ih - dy); y = dragRef.current.iy + dy; }

      // 容器内的浮窗：缩放结果夹进容器（不越右/下、不越左/上 0、尺寸不超容器）。
      // 否则会被内容区 overflow:hidden 裁掉边和手柄（用户实测拖不回来）。
      if (anchor === "container" && containerSize) {
        const c = clampContainerResize({ x, y, width: w, height: h }, containerSize);
        x = c.x; y = c.y; w = c.width; h = c.height;
      }

      el.style.width = `${w}px`;
      el.style.height = `${h}px`;
      el.style.left = `${x}px`;
      el.style.top = `${y}px`;
    }
    function onUp() {
      if (!dragRef.current) return;
      const el = panelRef.current;
      if (el) {
        if (anchor === "container") {
          // 容器坐标：offsetLeft/Top 相对定位父级；尺寸用 offsetWidth/Height
          onUpdate?.({ x: el.offsetLeft, y: el.offsetTop, width: el.offsetWidth, height: el.offsetHeight });
        } else {
          const rect = el.getBoundingClientRect();
          updateFloatingPosition(panel.id, rect.left, rect.top);
          updateFloatingSize(panel.id, rect.width, rect.height);
        }
      }
      dragRef.current = null;
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
    }
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp, { once: true });
  }, [panel.id, panel.x, panel.y, panel.width, panel.height, anchor, containerSize, onUpdate, pinned, onBringToFront]);

  const cursorMap: Record<string, string> = {
    n: "n-resize", ne: "ne-resize", e: "e-resize", se: "se-resize",
    s: "s-resize", sw: "sw-resize", w: "w-resize", nw: "nw-resize",
  };

  const HANDLE = 6;
  // split 根没有 flat 的 group.tabs（票 59）—— 恒不显示 flat tab bar
  const showTabBar = !isSplitRoot && group.tabs.length > 1;

  // ── 贴边收缩 ──
  // 吸附边存在时：未悬停 = 渲染成一条 EDGE_STRIP_PX 宽的窄条（内容 display:none
  // 但**保持挂载**，与最小化同一套），悬停 = 恢复原尺寸。
  const areaForEdge = anchor === "container" && containerSize
    ? containerSize
    : { width: typeof window !== "undefined" ? window.innerWidth : 1280,
        height: typeof window !== "undefined" ? window.innerHeight : 800 };
  const edgeRect = panel.edge
    ? edgeStripRect({ x: panel.x, y: panel.y, width: panel.width, height: panel.height }, panel.edge, areaForEdge)
    : null;
  const stripped = !!edgeRect && !edgeHovered;
  /** 吸附但未悬停时用条矩形；其余情况用真实位置 */
  const shownRect = stripped
    ? edgeRect!
    : { x: panel.x, y: panel.y, width: panel.width, height: panel.height };
  /** 是否刚从吸附属态切过来（给过渡用，避免初次渲染就动画） */
  const wasEdge = !!panel.edge;

  /**
   * 标题栏 dock 手柄（拖拽入坞）要搬的标签清单：group 根 = `group.tabs`（原样）；
   * split 根（票 59）= 递归收集各子组的标签（不能访问 `group.tabs`）。
   */
  const collectTabs = (node: LayoutNode): TabInstance[] =>
    node.type === "split"
      ? (node.children ?? []).flatMap(collectTabs)
      : (node.tabs ?? []);
  const allTabs: TabInstance[] = isSplitRoot ? collectTabs(group as unknown as LayoutNode) : group.tabs;

  return (
    <div
      ref={panelRef}
      data-floating-id={panel.id}
      onMouseDown={(e) => {
        // 置顶：全局浮窗走 store；容器浮窗交给所属标签的 onBringToFront。
        if (anchor === "viewport") bringFloatingToFront(panel.id);
        else onBringToFront?.();
        // 拖拽入口委托：命中 data-float-drag 才启动移动。标题栏自带该标记；
        // 无标题栏时由注册方在自己的内容里标。标题栏内的 tab / dock 手柄各有
        // stopPropagation，不会串到这里。没标任何元素 = 该浮窗不可拖动。
        const target = e.target as Element | null;
        if (target?.closest?.("[data-float-drag]")) onDragStart(e);
      }}
      // capture 阶段先记下菜单版本号（子元素还没处理）—— bubble 阶段对比用。
      onContextMenuCapture={() => { ctxSeqAtCapture.current = ctxMenuSeq(); }}
      onContextMenu={(e) => {
        // 无标题栏时没有关闭/最小化入口 —— 右键兜底，避免注册方未自绘
        // 这些按钮时浮窗既关不掉也收不起来。贴边收缩态更是如此：条上没有按钮，
        // **取消贴边**只能从这里进。
        if (chrome.titleBar && !panel.edge) return;
        // **面板自己的右键优先**：面板内容区有它自己的上下文菜单（快捷提示项的
        // 发送/编辑、会话项的重命名…），不能被浮窗管理菜单顶掉。
        // 命中面板（它 preventDefault，或这一下已经调用过 showCtxMenu）→ 让位；
        // 没命中（点在空白处）→ 落到下面的管理菜单。
        if (e.defaultPrevented || ctxMenuSeq() !== ctxSeqAtCapture.current) return;
        e.preventDefault();
        const unsnap = () => {
          if (onEdgeChange) onEdgeChange(undefined);
          else updateFloatingPanel(panel.id, { edge: undefined });
        };
        showCtxMenu(e.clientX, e.clientY, [
          { label: pinned ? t("floating.unpin") : t("floating.pin"), action: togglePin },
          ...(panel.edge ? [{ label: t("floating.unsnap"), action: unsnap }] : []),
          ...(!chrome.titleBar ? [{ label: t("floating.showTitleBar"), action: toggleTitleBar }] : []),
          { label: t("floating.minimize"), action: () => (onMinimize ? onMinimize() : minimizeFloating(panel.id)) },
          { label: t("layout.closeGroup"), action: () => (onClose ? onClose() : removeFloatingPanel(panel.id)) },
        ]);
      }}
      style={{
        ...FLOATING_WIN_BASE,
        // 容器浮窗挂在 TabFloatsLayer（pointer-events:none 的空层）里：显式 auto 才收得到
        // 点击/拖动（pointer-events 可继承，否则整个内部浮窗都点不到）。
        ...(anchor === "container" ? { position: "absolute" as const, pointerEvents: "auto" as const } : null),
        // 收缩成条时不要背景/边框/投影 —— 它只是一条可点中的细边
        ...(stripped ? null : chrome.background ? FLOATING_BG : null),
        ...(stripped ? null : chrome.border ? FLOATING_BORDER : null),
        ...(stripped ? null : chrome.shadow ? FLOATING_SHADOW : null),
        left: shownRect.x,
        top: shownRect.y,
        width: shownRect.width,
        height: shownRect.height,
        zIndex: panel.zIndex,
        // 收起/展开有个短过渡，否则 10px ↔ 400px 会像闪一下
        transition: stripped || wasEdge ? "left .14s ease, top .14s ease, width .14s ease, height .14s ease" : undefined,
        // 条上给一点视觉提示（细线），让用户知道这儿有东西
        ...(stripped ? { borderLeft: anchor === "container" ? "2px solid var(--accent)" : "2px solid var(--accent)" } : null),
        // 🔴 最小化 = **只藏起来，不卸载**。
        // 组件保持挂载，React state / iframe / 滚动位置 / 正在流式写入的内容
        // 全都在；还原是瞬时的，不会重新渲染或重新拉数据。
        // 千万不要把这里改成 `return null` —— 那会让状态全丢。
        ...(panel.minimized ? { display: "none" } : null),
        // 固定态：光标不再暗示「可拖」
        ...(pinned ? { cursor: "default" } : null),
      }}
      onMouseEnter={() => { if (panel.edge) setEdgeHovered(true); }}
      onMouseLeave={() => { if (panel.edge) setEdgeHovered(false); }}
    >
      {/* 标题栏 —— 收缩成条时不渲染（条本身只有 10px，放不下按钮）。
          固定态不挂 data-float-drag：拖拽入口从结构上就不存在，
          而不是靠事件处理器提前 return（少一条可能被改漏的路径）。 */}
      {chrome.titleBar && !stripped && (
      <div style={FLOATING_TITLE_BAR} {...(pinned ? {} : { "data-float-drag": "" })}>
        {/* Dock handle — 拖拽入坞，与标题栏移动分离 */}
        <div
          onMouseDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
            ensureGlobalDragListeners();
            const el = panelRef.current;
            if (el) el.style.opacity = "0.4";

            // ghost 提示标签
            const ghost = document.createElement("div");
            ghost.style.cssText =
              "position:fixed;z-index:99999;pointer-events:none;" +
              "background:var(--accent);color:var(--fg-inverse);padding:4px 12px;border-radius:4px;" +
              "font-size:13px;font-family:var(--font-sans);white-space:nowrap;";
            ghost.textContent = `${t("desktop.dockToLayout")} \u2192 ${activeTab?.title ?? "panel"}`;
            ghost.style.left = e.clientX + 14 + "px";
            ghost.style.top = e.clientY - 20 + "px";
            document.body.appendChild(ghost);

            function onMove(ev: MouseEvent) {
              ghost.style.left = ev.clientX + 14 + "px";
              ghost.style.top = ev.clientY - 20 + "px";
            }
            function onUp() {
              ghost.remove();
              if (el) {
                el.style.display = "none";
                const target = computeDropTarget();
                el.style.display = "";
                el.style.opacity = "";
                if (target) {
                  const newTab = (t: TabInstance) => ({
                    ...t,
                    id: `${t.panelId}-${crypto.randomUUID().slice(0, 8)}`,
                    icon: t.icon,
                  });
                  if (target.kind === "root-edge") {
                    // 票 23：锚点组可能不在树里（chat 预设没有 chat-messages-group）——
                    // 用解析后的实际组；解析不到（空树）就保持原样，不要关掉浮窗把标签弄丢。
                    const gid = resolveRootEdgeGroup(target.side);
                    if (!gid) return;
                    ensureGroupVisible(gid);
                    for (const t of allTabs) addTab(gid, newTab(t));
                  } else {
                    for (const t of allTabs) addTab(target.groupId, newTab(t));
                  }
                  removeFloatingPanel(panel.id);
                }
              }
              document.removeEventListener("mousemove", onMove);
              document.removeEventListener("mouseup", onUp);
            }
            document.addEventListener("mousemove", onMove);
            document.addEventListener("mouseup", onUp, { once: true });
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            const newTab = (t: TabInstance) => ({
              ...t,
              id: `${t.panelId}-${crypto.randomUUID().slice(0, 8)}`,
              icon: t.icon,
            });
            showCtxMenu(e.clientX, e.clientY, [
              {
                label: t("desktop.dockToLayout"),
                action: () => {
                  ensureGroupVisible(LAYOUT_GROUP_IDS.editorArea);
                  for (const t of allTabs) addTab(LAYOUT_GROUP_IDS.editorArea, newTab(t));
                  removeFloatingPanel(panel.id);
                },
              },
              {
                label: t("layout.closeGroup"),
                action: () => removeFloatingPanel(panel.id),
              },
            ]);
          }}
          style={FLOATING_DOCK_HANDLE}
          title={t("floating.dragToDock")}
        >
          ⠿
        </div>
        {/* Tab bar（嵌入标题栏，支持拖出回 layout） */}
        <div style={{ display: "flex", flex: 1, alignItems: "center", height: "100%", overflow: "hidden" }}>
          {isSplitRoot ? (
            // 票 59：split 根没有 flat 标签条 —— 显示 firstTabInNode 的单标签样式标题
            // （不访问 group.tabs）；各子组自己的标签条由内容区的 LayoutNodeView 画。
            <div
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (activeTab) showCtxMenu(e.clientX, e.clientY, floatingTabMenu(panel.id, activeTab));
              }}
              style={{
                padding: "0 12px", fontSize: 11, color: "var(--fg-primary)",
                whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
                display: "flex", alignItems: "center", gap: 4,
              }}
            >
              {iconFor(activeTab?.icon)}
              <span>{activeTab?.title ?? ""}</span>
            </div>
          ) : showTabBar ? (
            group.tabs.map((tab) => {
              const isActive = tab.id === group.activeTabId;
              return (
                <div
                  key={tab.id}
                  onMouseDown={(e) => {
                    e.stopPropagation();
                    ensureGlobalDragListeners();
                    prepareDrag(group.id, tab, e.clientX, e.clientY, undefined, panel.id);
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    setActiveTabInFloating(panel.id, tab.id);
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    showCtxMenu(e.clientX, e.clientY, floatingTabMenu(panel.id, tab));
                  }}
                  style={{
                    ...FLOATING_TAB_BASE,
                    color: isActive ? "var(--fg-primary)" : "var(--fg-secondary)",
                    backgroundColor: isActive ? "var(--bg-root)" : "transparent",
                    borderBottom: isActive ? "2px solid var(--accent)" : "none",
                  }}
                >
                  <span>{iconFor(tab.icon)}</span>
                  <span>{tab.title}</span>
                </div>
              );
            })
          ) : (
            <div
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (activeTab) showCtxMenu(e.clientX, e.clientY, floatingTabMenu(panel.id, activeTab));
              }}
              style={{
                padding: "0 12px", fontSize: 11, color: "var(--fg-primary)",
                whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
                display: "flex", alignItems: "center", gap: 4,
              }}
            >
              {iconFor(activeTab?.icon)}
              <span>{activeTab?.title ?? ""}</span>
            </div>
          )}
        </div>
        {/* 最小化 —— 收进底部 Dock，**不销毁内容**（区别于旁边的关闭）*/}
        <div
          role="button"
          tabIndex={0}
          aria-label={t("floating.minimize")}
          onClick={(e) => { e.stopPropagation(); onMinimize ? onMinimize() : minimizeFloating(panel.id); }}
          onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onMinimize ? onMinimize() : minimizeFloating(panel.id); } }}
          style={FLOATING_MIN_BTN}
          title={t("floating.minimize")}
        >
          –
        </div>
        {/* 固定 —— 锁定后拖动与缩放全部失效，位置/尺寸不再会误动 */}
        <div
          role="button"
          tabIndex={0}
          aria-label={pinned ? t("floating.unpin") : t("floating.pin")}
          aria-pressed={pinned}
          onClick={(e) => { e.stopPropagation(); togglePin(); }}
          onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); togglePin(); } }}
          style={{
            ...FLOATING_MIN_BTN,
            color: pinned ? "var(--accent)" : "var(--fg-muted)",
            backgroundColor: pinned ? "var(--accent-soft, rgba(0,122,204,0.14))" : "transparent",
          }}
          title={pinned ? t("floating.unpin") : t("floating.pin")}
        >
          <Pin size={12} />
        </div>
        {/* 隐藏标题栏 —— 无标题栏形态的入口（右键菜单里有对应的「显示标题栏」） */}
        <div
          role="button"
          tabIndex={0}
          aria-label={t("floating.hideTitleBar")}
          onClick={(e) => { e.stopPropagation(); toggleTitleBar(); }}
          onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggleTitleBar(); } }}
          style={FLOATING_MIN_BTN}
          title={t("floating.hideTitleBar")}
        >
          ▾
        </div>
        {/* 关闭按钮 */}
        <div
          role="button"
          tabIndex={0}
          aria-label={t("floating.close")}
          onClick={(e) => { e.stopPropagation(); onClose ? onClose() : removeFloatingPanel(panel.id); }}
          onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onClose ? onClose() : removeFloatingPanel(panel.id); } }}
          style={FLOATING_CLOSE_BTN}
          title={t("floating.close")}
        >
          ×
        </div>
      </div>
      )}

      {/* 复合 tab bar */}
      {compoundTabs && (
        <div style={FLOATING_CMP_BAR}>
          {compoundTabs.map((ct) => {
            const childActive = ct.id === activeTab!.activeChildId;
            return (
              <div key={ct.id}
                onMouseDown={(e) => {
                  e.stopPropagation();
                  ensureGlobalDragListeners();
                  prepareDrag(group.id, ct, e.clientX, e.clientY, activeTab!.id, panel.id);
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  const fp = getFloatingPanels().find((fp) => fp.id === panel.id);
                  if (fp) {
                    const pt = fp.group.tabs.find((t) => t.id === activeTab!.id);
                    if (pt) pt.activeChildId = ct.id;
                  } else {
                    // 票 55（Batch 23）：容器浮窗（`tab.floats`）的复合子标签 —— 没有 fp 可改，
                    // 交 store 回退写 float.group 里的 activeChildId。
                    setActiveChildInFloating(panel.id, activeTab!.id, ct.id);
                  }
                  setActiveTabInFloating(panel.id, activeTab!.id);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  showCtxMenu(e.clientX, e.clientY, floatingTabMenu(panel.id, ct, activeTab!.id));
                }}
                style={{
                  ...FLOATING_CMP_TAB_BASE,
                  color: childActive ? "var(--fg-primary)" : "var(--fg-secondary)",
                  backgroundColor: childActive ? "var(--bg-root)" : "transparent",
                  borderBottom: childActive ? "2px solid var(--accent)" : "none",
                }}
              >
                <span>{iconFor(ct.icon)}</span>
                <span>{ct.title}</span>
              </div>
            );
          })}
        </div>
      )}

      {/* 内容区 —— 收缩成条时 display:none 但**保持挂载**（同最小化，状态不丢）。
          nested 标签（自带内部布局）由 LayoutNodeView 递归渲染，高度靠内层包裹的
          flex column + height:100% 撑满（FLOATING_CONTENT 自身是 flex:1 + minHeight:0）。
          split 根 float（票 59）直接渲染整棵 LayoutNodeView（splitContent）。 */}
      <div style={stripped ? { ...FLOATING_CONTENT, display: "none" } : FLOATING_CONTENT}>
        {splitContent ?? (nestedLayout ? nestedLayout : contentRender ? contentRender() : (
          <div style={FLOATING_NO_CONTENT}>
            {t("floatingRenderer.noContent")}
          </div>
        ))}
      </div>

      {/* Resize 把手 (8 方向) */}
      {/* 固定态不渲染缩放手柄 —— 留着手柄能拖但拖不动，比没有更让人困惑 */}
      {chrome.resizable && !pinned && resizeDirs.map((dir) => {
        const isN = dir.includes("n"), isS = dir.includes("s");
        const isE = dir.includes("e"), isW = dir.includes("w");

        const posStyle: React.CSSProperties = {};
        if (dir === "n")  { posStyle.top = 0; posStyle.left = HANDLE; posStyle.right = HANDLE; posStyle.height = HANDLE; }
        else if (dir === "s")  { posStyle.bottom = 0; posStyle.left = HANDLE; posStyle.right = HANDLE; posStyle.height = HANDLE; }
        else if (dir === "e")  { posStyle.right = 0; posStyle.top = HANDLE; posStyle.bottom = HANDLE; posStyle.width = HANDLE; }
        else if (dir === "w")  { posStyle.left = 0; posStyle.top = HANDLE; posStyle.bottom = HANDLE; posStyle.width = HANDLE; }
        else if (dir === "ne") { posStyle.top = 0; posStyle.right = 0; posStyle.width = HANDLE * 2; posStyle.height = HANDLE * 2; }
        else if (dir === "nw") { posStyle.top = 0; posStyle.left = 0; posStyle.width = HANDLE * 2; posStyle.height = HANDLE * 2; }
        else if (dir === "se") { posStyle.bottom = 0; posStyle.right = 0; posStyle.width = HANDLE * 2; posStyle.height = HANDLE * 2; }
        else if (dir === "sw") { posStyle.bottom = 0; posStyle.left = 0; posStyle.width = HANDLE * 2; posStyle.height = HANDLE * 2; }

        return (
          <div
            key={dir}
            data-float-resize={dir}
            style={{
              ...FLOATING_RESIZE_HANDLE,
              ...posStyle,
              cursor: cursorMap[dir],
            }}
            onMouseDown={(e) => onResizeMouseDown(e, dir)}
          />
        );
      })}
    </div>
  );
}
export default memo(_FloatingRenderer);
