import { useRef, useState } from "react";
import { useEditorStore } from "../state/editorStore";
import { useConnectionStore } from "../state/connectionStore";

/**
 * 查询标签栏。
 *
 * 重命名用**就地输入**而不是弹框：标签名是频繁微调的小东西，弹框太重。
 * 双击进入编辑，Enter/失焦提交，Esc 取消。
 *
 * 每个标签带自己的**库徽章**：标签绑不同库是这套界面的核心概念，
 * 而侧栏/胶囊指向的库随时可能切走 —— 没徽章就分不清这个标签打的是哪个库。
 * 徽章与当前库不一致时变成警示色（.warn-ctx）。
 */
export function TabBar() {
  const tabs = useEditorStore((s) => s.tabs);
  const activeId = useEditorStore((s) => s.activeId);
  const setActive = useEditorStore((s) => s.setActive);
  const addTab = useEditorStore((s) => s.addTab);
  const closeTab = useEditorStore((s) => s.closeTab);
  const renameTab = useEditorStore((s) => s.renameTab);
  const currentDb = useConnectionStore((s) => s.currentDb);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const listRef = useRef<HTMLDivElement>(null);

  const beginRename = (id: string, title: string) => {
    setEditingId(id);
    setDraft(title);
  };
  const commitRename = () => {
    if (editingId) renameTab(editingId, draft);
    setEditingId(null);
  };

  /**
   * 标签栏的键盘导航。
   *
   * `role="tablist"` / `role="tab"` 声明了「这是一组标签」，ARIA 的标签页模式就
   * 要求左/右方向键在标签间移动、Home/End 跳到首尾 —— 只加 role 不给键盘操作
   * 是**假的无障碍**（读屏用户会按标签页的方式操作，然后发现方向键没反应）。
   * 采用「自动激活」：移动焦点即切换标签，与点击一致。
   */
  const onTabsKeyDown = (e: React.KeyboardEvent) => {
    if (tabs.length === 0) return;
    // 重命名输入框里方向键是**移动光标**，不能被标签导航抢走
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA") return;
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const idx = Math.max(0, tabs.findIndex((t) => t.id === activeId));
    const next =
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? tabs.length - 1
          : e.key === "ArrowLeft"
            ? (idx - 1 + tabs.length) % tabs.length
            : (idx + 1) % tabs.length;
    const target = tabs[next];
    if (!target) return;
    setActive(target.id);
    // 等 React 把 aria-selected/tabIndex 刷新后再把焦点移过去
    requestAnimationFrame(() => {
      listRef.current?.querySelectorAll<HTMLElement>(".tab")[next]?.focus();
    });
  };

  return (
    <div
      className="tabs"
      role="tablist"
      aria-label="查询标签"
      ref={listRef}
      onKeyDown={onTabsKeyDown}
    >
      {tabs.map((t) => {
        const active = t.id === activeId;
        // 该标签绑的库与侧栏当前库不同 → 警示（只在 SQL 标签上有意义）
        const warnCtx =
          t.kind === "sql" && !!t.database && !!currentDb && t.database !== currentDb;
        return (
          <div
            key={t.id}
            role="tab"
            aria-selected={active}
            // 只有活动标签在 Tab 键序列里；其余靠方向键进入（ARIA 标签页模式）
            tabIndex={active ? 0 : -1}
            className={`tab${active ? " active" : ""}${warnCtx ? " warn-ctx" : ""}`}
            onClick={() => setActive(t.id)}
            onDoubleClick={() => beginRename(t.id, t.title)}
            title={
              t.kind === "sql"
                ? t.connectionId
                  ? `${t.title} · ${t.database ?? "默认库"}`
                  : `${t.title}（未绑定连接）`
                : t.title
            }
          >
            {editingId === t.id ? (
              <input
                autoFocus
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onBlur={commitRename}
                onKeyDown={(e) => {
                  if (e.key === "Enter") commitRename();
                  if (e.key === "Escape") setEditingId(null);
                }}
                onClick={(e) => e.stopPropagation()}
                style={{ width: 84, padding: "0 4px", fontSize: 12 }}
              />
            ) : (
              <span className="tab-title">{t.title}</span>
            )}
            {t.kind === "sql" && t.database && (
              <span className="tab-db" title={`此标签查询 ${t.database}`}>
                {t.database}
              </span>
            )}
            {tabs.length > 1 && (
              <span
                className="x"
                onClick={(e) => {
                  e.stopPropagation();
                  closeTab(t.id);
                }}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" && e.key !== " ") return;
                  e.preventDefault();
                  e.stopPropagation();
                  closeTab(t.id);
                }}
                title="关闭"
                role="button"
                // 声明了 role=button 就得能聚焦、能用键盘激活，否则是假按钮
                tabIndex={active ? 0 : -1}
                aria-label={`关闭标签 ${t.title}`}
              >
                ×
              </span>
            )}
          </div>
        );
      })}
      <button className="tab-add" onClick={() => addTab()} title="新建查询标签" aria-label="新建查询标签">
        +
      </button>
    </div>
  );
}
