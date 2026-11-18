// MinimizedDock — 最小化浮窗的落脚处。
//
// 为什么是**自动隐藏**的底部条：
//   用户要的是"暂时收起来"，但一条常驻的 dock 本身就占掉底部内容区 ——
//   那和没最小化差不多。所以默认只在窗口底部露出一条几像素的抓手，
//   鼠标移到窗口底部中央才展开；移开自动收回。
//
// 为什么内容不卸载：最小化的浮窗仍然由 FloatingRenderer 以 `display:none`
// 渲染，这里只是**入口**（图标 + 标题 + 还原/关闭）。这样才能做到
// "收起来时继续收消息、还原时不用重新渲染"。

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  getMinimizedFloatingPanels,
  restoreFloating,
  removeFloatingPanel,
  bringFloatingToFront,
} from "../stores/layoutStore";
import { useEventHandler } from "../services/useService";
import { Events } from "../services/events";
import { iconFor } from "../utils/icons";
import { t } from "../i18n";
import { useHoverLeaveGuard } from "./useHoverLeaveGuard";

/** 收起时仍露在外面的高度（抓手）—— 太小点不到，太大会挡内容 */
const PEEK_PX = 9;
/** 鼠标离开后多久收回。给"从抓手移到条上"留时间，且不显得黏手。 */
const COLLAPSE_DELAY = 420;
/** 刚最小化时自动闪开多久，让人看见东西收到哪去了。 */
const FLASH_MS = 2200;

/** 胶囊条收起时向下滑出的距离。取自身高度 + 下边距即可完全滑出视口；
 *  多给几像素确保边缘不残留。用常量而不是测量 —— 高度是本文件定的，
 *  运行时测量只会引入抖动。 */
const BAR_SLIDE_PX = 52;

/** 系统开了「减少动态效果」就退化成瞬切 —— 无障碍要求，也是眩晕敏感用户的保护。 */
function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(
    () => typeof window !== "undefined"
      && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches,
  );
  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!mq) return;
    const on = () => setReduced(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return reduced;
}

export function MinimizedDock() {
  const [, setVersion] = useState(0);
  useEventHandler(Events.LAYOUT_FLOATING_CHANGED, () => setVersion((v) => v + 1));

  const panels = getMinimizedFloatingPanels();

  const [open, setOpen] = useState(false);
  const reduced = usePrefersReducedMotion();
  const dockRef = useRef<HTMLDivElement>(null);
  const collapseTimer = useRef<number | null>(null);
  const flashTimer = useRef<number | null>(null);
  const prevCount = useRef(panels.length);

  const clearTimers = useCallback(() => {
    if (collapseTimer.current) { clearTimeout(collapseTimer.current); collapseTimer.current = null; }
    if (flashTimer.current) { clearTimeout(flashTimer.current); flashTimer.current = null; }
  }, []);
  useEffect(() => () => clearTimers(), [clearTimers]);

  // 刚有面板被最小化 → 闪开一会儿再收回去。
  // 没有这一步，用户点完「–」会看到窗口消失、却不知道飞哪去了。
  useEffect(() => {
    const grew = panels.length > prevCount.current;
    prevCount.current = panels.length;
    if (!grew) return;
    setOpen(true);
    if (flashTimer.current) clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => {
      flashTimer.current = null;
      // 指针若正停在 dock 上就不收（离开时由 guard 接管）
      if (!dockRef.current?.matches(":hover")) setOpen(false);
    }, FLASH_MS);
  }, [panels.length]);

  const scheduleCollapse = useCallback(() => {
    if (collapseTimer.current) clearTimeout(collapseTimer.current);
    collapseTimer.current = window.setTimeout(() => {
      collapseTimer.current = null;
      setOpen(false);
    }, COLLAPSE_DELAY);
  }, []);

  const cancelCollapse = useCallback(() => {
    if (collapseTimer.current) { clearTimeout(collapseTimer.current); collapseTimer.current = null; }
    if (flashTimer.current) { clearTimeout(flashTimer.current); flashTimer.current = null; }
  }, []);

  const collapseNow = useCallback(() => {
    cancelCollapse();
    setOpen(false);
  }, [cancelCollapse]);

  // 兜底：不管 pointerleave 有没有触发，只要指针确实不在上面就收起来。
  // 用户反馈「有时一直保持展开，要重新进出一次才恢复」就是漏了 leave 事件。
  useHoverLeaveGuard(dockRef, open, collapseNow, { delayMs: COLLAPSE_DELAY });

  // 全部还原/关闭后没有任何内容 —— 不渲染（零占位）
  if (panels.length === 0) return null;

  return (
    <div
      // wrapper 不接指针：只有里面那条真正可见的部分可交互。
      // 否则收起后整块（含屏幕外的部分）会挡住下面内容的点击。
      style={{
        position: "fixed",
        left: "50%",
        bottom: 0,
        transform: "translateX(-50%)",
        zIndex: 9000,
        pointerEvents: "none",
        display: "flex",
        justifyContent: "center",
      }}
    >
      <div
        ref={dockRef}
        role="toolbar"
        aria-label={t("floating.dockHint")}
        style={{
          // 🔴 整列 **不接指针**。
          // transform 不改变布局盒子 —— 胶囊条收起时只是"画"到屏幕外了，
          // 它的盒子还占着那 40px。若整列可交互，底部会有一条**看不见的**
          // 区域吃掉点击、并且鼠标路过就误展开。所以只让真正可见的两个
          // 子元素（胶囊条 / 抓手）各自接指针。
          pointerEvents: "none",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "flex-end",
        }}
      >
        {/* 胶囊条：收起时向下滑出视口（viewport 自带裁剪），展开时滑回。
            🔴 **只动 transform** —— 原来用 margin-bottom 过渡，那是布局属性，
            每帧重排，所以看着"硬"。translateY 走合成层才能跑满帧率。 */}
        <div
          onPointerEnter={() => { cancelCollapse(); setOpen(true); }}
          onPointerLeave={scheduleCollapse}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 5,
            padding: "4px 5px",
            marginBottom: 8,
            // 比窗口底色深一档 + 细边：在深色主题里读作"浮起来的一层"，
            // 而不是一块和背景同色的灰板
            background: "var(--bg-surface)",
            border: "1px solid var(--border-light)",
            borderRadius: 999,
            boxShadow: "0 8px 24px rgba(0,0,0,.28), inset 0 1px 0 rgba(255,255,255,.03)",
            maxWidth: "min(72vw, 720px)",
            overflowX: "auto",
            overflowY: "hidden",
            transform: open ? "translateY(0)" : `translateY(${BAR_SLIDE_PX}px)`,
            opacity: open ? 1 : 0,
            // 收起时不吃指针：它虽然还在 DOM 里（滑到屏幕外），
            // 保留 hover 会抢走下方内容的点击。
            pointerEvents: open ? "auto" : "none",
            // 展开慢、有"拉出来"的手感；收起更快更干脆（业界惯例：收比开快）
            transition: reduced
              ? "none"
              : open
                ? "transform 320ms cubic-bezier(.32,.72,0,1), opacity 200ms ease 40ms"
                : "transform 240ms cubic-bezier(.4,0,1,1), opacity 140ms ease",
            willChange: "transform, opacity",
          }}
        >
          {panels.map((fp, i) => {
            const group = fp.group;
            const activeTab = group.tabs.find((x) => x.id === group.activeTabId) ?? group.tabs[0];
            const extra = group.tabs.length > 1 ? ` +${group.tabs.length - 1}` : "";
            return (
              <div
                key={fp.id}
                role="button"
                tabIndex={0}
                title={`${activeTab?.title ?? fp.id} — ${t("floating.restore")}`}
                onClick={() => {
                  bringFloatingToFront(fp.id);
                  restoreFloating(fp.id);
                }}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" && e.key !== " ") return;
                  e.preventDefault();
                  restoreFloating(fp.id);
                }}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 5,
                  padding: "3px 9px",
                  borderRadius: 999,
                  cursor: "pointer",
                  // 比条底色淡一档：胶囊从条上"浮"起来，而不是同色贴片
                  background: "var(--bg-active)",
                  color: "var(--fg-primary)",
                  fontSize: "calc(var(--font-scale, 1) * 11px)",
                  fontFamily: "var(--font-sans)",
                  whiteSpace: "nowrap",
                  flexShrink: 0,
                  border: "1px solid transparent",
                  height: 24,
                  boxSizing: "border-box",
                  // 错峰进场：展开时每个条目晚 26ms 出现，像依次"弹"出来。
                  // 只动 transform + opacity，走合成层。（收起时统一瞬间复位，
                  // 不等 stagger —— 收起来要干脆。）
                  opacity: open ? 1 : 0,
                  transform: open ? "translateY(0) scale(1)" : "translateY(6px) scale(.96)",
                  transition: reduced
                    ? "border-color .15s ease"
                    : open
                      ? `opacity 180ms ease ${i * 26}ms, transform 300ms cubic-bezier(.32,.72,0,1) ${i * 26}ms,` +
                        " border-color .15s ease"
                      : "opacity 120ms ease, transform 160ms ease, border-color .15s ease",
                }}
                onMouseEnter={(e) => {
                  const el = e.currentTarget as HTMLElement;
                  el.style.borderColor = "var(--accent)";
                  el.style.transform = "translateY(-1px) scale(1.03)";
                }}
                onMouseLeave={(e) => {
                  const el = e.currentTarget as HTMLElement;
                  el.style.borderColor = "transparent";
                  el.style.transform = open ? "translateY(0) scale(1)" : "translateY(6px) scale(.96)";
                }}
              >
                {/* 图标：lucide 的 SIZE 写死 18px，直接塞进 24px 高的胶囊里
                    又笨又糊（缩略图里就是一个色块）。这里缩到 13px ——
                    用 scale 而不是改尺寸：iconFor 返回的是已实例化的 ReactNode，
                    改不了它的 size 属性，但 CSS 变换总能叠加。 */}
                <span
                  style={{
                    display: "flex",
                    flexShrink: 0,
                    width: 13,
                    height: 13,
                    alignItems: "center",
                    justifyContent: "center",
                    color: "var(--fg-secondary)",
                  }}
                >
                  <span style={{ display: "flex", transform: "scale(0.72)", transformOrigin: "center" }}>
                    {iconFor(activeTab?.icon)}
                  </span>
                </span>
                <span
                  style={{
                    maxWidth: 150, overflow: "hidden", textOverflow: "ellipsis",
                    // 行高收到 1 —— 否则 11px 的字被撑出 16px 行盒，
                    // 胶囊高度压不下来
                    lineHeight: 1.15,
                  }}
                >
                  {activeTab?.title ?? fp.id}
                  {extra}
                </span>
                {/* 关闭：和「还原」分开，避免误点把面板关掉 */}
                <span
                  role="button"
                  tabIndex={-1}
                  aria-label={t("floating.close")}
                  title={t("floating.close")}
                  onClick={(e) => {
                    e.stopPropagation();
                    removeFloatingPanel(fp.id);
                  }}
                  style={{
                    display: "flex", alignItems: "center", justifyContent: "center",
                    width: 16, height: 16, borderRadius: 3,
                    color: "var(--fg-muted)", fontSize: 13, lineHeight: 1,
                    flexShrink: 0,
                  }}
                  onMouseEnter={(e) => {
                    const el = e.currentTarget as HTMLElement;
                    el.style.color = "var(--semantic-error)";
                    el.style.background = "var(--bg-active)";
                  }}
                  onMouseLeave={(e) => {
                    const el = e.currentTarget as HTMLElement;
                    el.style.color = "var(--fg-muted)";
                    el.style.background = "transparent";
                  }}
                >
                  ×
                </span>
              </div>
            );
          })}
        </div>

        {/* 抓手 —— 收起态**唯一**可见的部分，所以只做这一件事：好好看。
            固定在窗口下沿，不随胶囊条滑动。两端渐隐的渐变让它像从下沿
            "长"出来，而不是贴了根灰棍；展开时变长变亮作为状态反馈。 */}
        <div
          onPointerEnter={() => { cancelCollapse(); setOpen(true); }}
          onPointerLeave={scheduleCollapse}
          style={{
            // 外面套 padding 把命中区撑大 —— 4px 高的细线太难点中。
            // 这是**收起态唯一可交互**的部分，必须够好点。
            padding: "6px 40px 4px",
            display: "flex",
            justifyContent: "center",
            cursor: open ? "default" : "pointer",
            pointerEvents: "auto",
          }}
        >
          <div
            style={{
              width: open ? 104 : 76,
              height: open ? 5 : 4,
              borderRadius: 999,
              background:
                "linear-gradient(90deg, transparent 0%, var(--fg-muted) 22%," +
                " var(--accent) 50%, var(--fg-muted) 78%, transparent 100%)",
              opacity: open ? 0.95 : 0.42,
              transition: reduced
                ? "none"
                : "width .26s cubic-bezier(.32,.72,0,1)," +
                  " height .26s cubic-bezier(.32,.72,0,1)," +
                  " opacity .22s ease, box-shadow .22s ease",
              boxShadow: open
                ? "0 0 12px color-mix(in srgb, var(--accent) 35%, transparent)"
                : "none",
            }}
          />
        </div>
      </div>
    </div>
  );
}

