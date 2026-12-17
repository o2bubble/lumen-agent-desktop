/**
 * 图标选择器 —— **网格平铺 + 预览**，不是竖排文字列表。
 *
 * 用户反馈：「你这图标的选择直接左侧竖排的菜单列表么？？不应该是网格平铺的
 * 面板么 带上预览图 不是更好识别？」
 *
 * 布局：
 *  · 顶部一行「跟随自动」
 *  · 有内层面板时：一段「内层面板」网格
 *  · 全部内置图标网格（每格 = 图标 + 名字，当前生效的描边高亮）
 */

import React, { useEffect, useState } from "react";
import { iconFor } from "../utils/icons";
import { t } from "../i18n";
import { setTabIconOverride } from "../stores/layoutStore";
import type { TabInstance } from "../types/layout";
import { collectIconChoices, type IconChoice } from "./iconChoices";

// ── 模块级状态（pub/sub，与 ContextMenu 同一套模式）──

interface PickerState {
  groupId: string;
  tabId: string;
  tab: TabInstance;
}

let _state: PickerState | null = null;
const _listeners: (() => void)[] = [];

/** 打开图标选择器。菜单项点它即可。 */
export function openIconPicker(groupId: string, tab: TabInstance) {
  _state = { groupId, tabId: tab.id, tab };
  _listeners.forEach((fn) => fn());
}

export function closeIconPicker() {
  if (!_state) return;
  _state = null;
  _listeners.forEach((fn) => fn());
}

function subscribeIconPicker(fn: () => void) {
  _listeners.push(fn);
  return () => {
    const i = _listeners.indexOf(fn);
    if (i >= 0) _listeners.splice(i, 1);
  };
}

// ── 渲染 ──

const PANEL_W = 460;

const CELL: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  justifyContent: "center",
  gap: 4,
  padding: "8px 2px",
  border: "1px solid transparent",
  borderRadius: 6,
  background: "transparent",
  cursor: "pointer",
  color: "var(--fg-secondary)",
  fontFamily: "var(--font-sans)",
  fontSize: "calc(var(--font-scale, 1) * 10.5px)",
  minWidth: 0,
};

function Cell({ choice, active, onClick }: { choice: IconChoice; active: boolean; onClick: () => void }) {
  const [hover, setHover] = useState(false);
  return (
    <button
      type="button"
      title={choice.label}
      onClick={onClick}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        ...CELL,
        border: active ? "1px solid var(--accent)" : "1px solid transparent",
        background: active ? "var(--accent-soft, rgba(0,122,204,0.12))" : hover ? "var(--bg-hover)" : "transparent",
        color: active ? "var(--fg-primary)" : "var(--fg-secondary)",
      }}
    >
      <span style={{ display: "inline-flex", width: 18, height: 18 }}>{iconFor(choice.icon)}</span>
      <span
        style={{
          maxWidth: "100%",
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
          paddingInline: 2,
        }}
      >
        {choice.label}
      </span>
    </button>
  );
}

const GRID: React.CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fill, minmax(64px, 1fr))",
  gap: 2,
};

export default function IconPicker() {
  const [state, setState] = useState<PickerState | null>(_state);

  useEffect(() => subscribeIconPicker(() => setState(_state ? { ..._state } : null)), []);

  // ESC 关闭
  useEffect(() => {
    if (!state) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeIconPicker();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [state]);

  if (!state) return null;

  const { groupId, tabId } = state;
  // store 里的最新一份（可能已被别处更新）—— 用调用方传入的快照即可，
  // 它来自构建菜单那一刻，用户不会在打开选择器期间又改别处。
  const choices = collectIconChoices(state.tab);
  const current = state.tab.iconOverride;

  const pick = (icon: IconChoice) => {
    setTabIconOverride(groupId, tabId, icon.icon);
    closeIconPicker();
  };

  return (
    <div
      data-modal-root=""
      // 背板：点空白处关闭
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closeIconPicker();
      }}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 200000,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "rgba(0,0,0,0.28)",
      }}
    >
      <div
        style={{
          width: PANEL_W,
          maxWidth: "92vw",
          maxHeight: "72vh",
          display: "flex",
          flexDirection: "column",
          background: "var(--bg-root)",
          border: "1px solid var(--border-medium)",
          borderRadius: 8,
          boxShadow: "var(--shadow-lg)",
          overflow: "hidden",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "8px 12px",
            borderBottom: "1px solid var(--border-light)",
            fontSize: "calc(var(--font-scale, 1) * 12px)",
            fontWeight: 600,
            color: "var(--fg-primary)",
            fontFamily: "var(--font-sans)",
          }}
        >
          <span style={{ flex: 1 }}>{t("layout.changeIcon")}</span>
          <button
            type="button"
            onClick={closeIconPicker}
            title={t("layout.closeTab")}
            style={{
              border: "none",
              background: "transparent",
              color: "var(--fg-muted)",
              cursor: "pointer",
              fontSize: 14,
              lineHeight: 1,
              padding: "2px 4px",
            }}
          >
            ✕
          </button>
        </div>

        <div style={{ overflowY: "auto", padding: "8px 10px 12px" }}>
          {/* 跟随自动 */}
          <button
            type="button"
            onClick={() => pick(choices.auto)}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              width: "100%",
              padding: "6px 8px",
              marginBottom: 8,
              border: current ? "1px solid var(--border-medium)" : "1px solid var(--accent)",
              borderRadius: 6,
              background: current ? "transparent" : "var(--accent-soft, rgba(0,122,204,0.12))",
              color: "var(--fg-primary)",
              cursor: "pointer",
              fontFamily: "var(--font-sans)",
              fontSize: "calc(var(--font-scale, 1) * 12px)",
            }}
          >
            <span style={{ display: "inline-flex", width: 18, height: 18 }}>{iconFor(state.tab.iconOverride ? undefined : state.tab.icon)}</span>
            <span style={{ flex: 1, textAlign: "left" }}>{t("layout.iconFollowAuto")}</span>
            {!current && <span style={{ color: "var(--accent)", fontWeight: 700 }}>✓</span>}
          </button>

          {choices.inner.length > 0 && (
            <>
              <SectionTitle>{t("layout.iconInnerSection")}</SectionTitle>
              <div style={GRID}>
                {choices.inner.map((c, i) => (
                  <Cell key={"inner-" + i} choice={c} active={!!current && current === c.icon} onClick={() => pick(c)} />
                ))}
              </div>
            </>
          )}

          <SectionTitle>{t("layout.iconBuiltinSection")}</SectionTitle>
          <div style={GRID}>
            {choices.builtin.map((c, i) => (
              <Cell key={"builtin-" + i} choice={c} active={!!current && current === c.icon} onClick={() => pick(c)} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <div
      style={{
        margin: "10px 2px 6px",
        fontSize: "calc(var(--font-scale, 1) * 11px)",
        fontWeight: 600,
        color: "var(--fg-muted)",
        fontFamily: "var(--font-sans)",
      }}
    >
      {children}
    </div>
  );
}
