import { useState } from "react";
import { useEditorStore } from "../state/editorStore";

/**
 * 查询标签栏。
 *
 * 重命名用**就地输入**而不是弹框：标签名是频繁微调的小东西，弹框太重。
 * 双击进入编辑，Enter/失焦提交，Esc 取消。
 */
export function TabBar() {
  const tabs = useEditorStore((s) => s.tabs);
  const activeId = useEditorStore((s) => s.activeId);
  const setActive = useEditorStore((s) => s.setActive);
  const addTab = useEditorStore((s) => s.addTab);
  const closeTab = useEditorStore((s) => s.closeTab);
  const renameTab = useEditorStore((s) => s.renameTab);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");

  const beginRename = (id: string, title: string) => {
    setEditingId(id);
    setDraft(title);
  };
  const commitRename = () => {
    if (editingId) renameTab(editingId, draft);
    setEditingId(null);
  };

  return (
    <div
      style={{
        display: "flex",
        alignItems: "stretch",
        gap: 2,
        borderBottom: "1px solid var(--border-light)",
        overflowX: "auto",
        flexShrink: 0,
      }}
    >
      {tabs.map((t) => {
        const active = t.id === activeId;
        return (
          <div
            key={t.id}
            onClick={() => setActive(t.id)}
            onDoubleClick={() => beginRename(t.id, t.title)}
            title={t.connectionId ? `${t.title} · ${t.database ?? "默认库"}` : t.title}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 4,
              padding: "4px 8px",
              fontSize: 12,
              cursor: "pointer",
              borderRight: "1px solid var(--border-light)",
              background: active ? "var(--bg-surface)" : "transparent",
              color: active ? "var(--fg-primary)" : "var(--fg-secondary)",
              borderBottom: active ? "2px solid var(--accent)" : "2px solid transparent",
              whiteSpace: "nowrap",
              userSelect: "none",
            }}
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
                style={{ width: 80, padding: "0 4px", fontSize: 12 }}
              />
            ) : (
              <span>{t.title}</span>
            )}
            {tabs.length > 1 && (
              <span
                onClick={(e) => {
                  e.stopPropagation();
                  closeTab(t.id);
                }}
                title="关闭"
                style={{
                  opacity: 0.5,
                  padding: "0 2px",
                  borderRadius: 3,
                  lineHeight: 1,
                }}
                onMouseEnter={(e) => (e.currentTarget.style.opacity = "1")}
                onMouseLeave={(e) => (e.currentTarget.style.opacity = "0.5")}
              >
                ×
              </span>
            )}
          </div>
        );
      })}
      <button
        onClick={() => addTab()}
        title="新建查询标签"
        style={{
          border: "none",
          background: "transparent",
          color: "var(--fg-muted)",
          padding: "4px 10px",
          fontSize: 14,
          cursor: "pointer",
        }}
      >
        +
      </button>
    </div>
  );
}
