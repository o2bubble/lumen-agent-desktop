import { useEffect, useRef, useState } from "react";
import { useConnectionStore } from "../state/connectionStore";

/**
 * 顶栏的「上下文胶囊」：当前连接 · 当前库。
 *
 * 点击展开菜单切换连接与库 —— 侧栏不再单独放库列表，因为
 * 「连的是哪台机、哪个库」是全局上下文，应该常驻在顶栏一眼可见，
 * 而不是埋在侧栏某个区块里。
 */
export function ContextPill() {
  const connections = useConnectionStore((s) => s.connections);
  const currentId = useConnectionStore((s) => s.currentId);
  const currentDb = useConnectionStore((s) => s.currentDb);
  const databases = useConnectionStore((s) => s.databases);
  const selectConnection = useConnectionStore((s) => s.selectConnection);
  const selectDatabase = useConnectionStore((s) => s.selectDatabase);

  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  const conn = connections.find((c) => c.id === currentId) ?? null;

  return (
    <div className="ctx-wrap" ref={ref}>
      <button
        className="context-pill"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        title={
          conn
            ? `当前连接：${conn.name}${currentDb ? ` · ${currentDb}` : ""}（点击切换）`
            : "还没有选择连接（点击选择）"
        }
      >
        <span className={conn ? "conn-dot on" : "conn-dot"} />
        <span className="conn-name">{conn?.name ?? "未选择连接"}</span>
        {conn && (
          <>
            <span className="sep">·</span>
            <span className="db-name">{currentDb ?? "未选库"}</span>
          </>
        )}
        <span className="chev" aria-hidden>
          ▾
        </span>
      </button>

      {open && (
        <div className="menu ctx-menu" role="menu" aria-label="切换连接与数据库">
          <div className="menu-label">连接</div>
          {connections.length === 0 && (
            <div className="menu-empty">还没有连接。在左侧「+」添加第一个数据库。</div>
          )}
          {connections.map((c) => (
            <button
              key={c.id}
              role="menuitemradio"
              aria-checked={c.id === currentId}
              className="menu-item"
              onClick={() => {
                void selectConnection(c.id);
                setOpen(false);
              }}
            >
              <span className="tick">{c.id === currentId ? "✓" : ""}</span>
              <span className="menu-text">{c.name}</span>
              <span className="menu-sub">{c.type}</span>
            </button>
          ))}

          {conn && databases.length > 0 && (
            <>
              <div className="menu-sep" />
              <div className="menu-label">数据库</div>
              {databases.map((db) => (
                <button
                  key={db}
                  role="menuitemradio"
                  aria-checked={db === currentDb}
                  className="menu-item"
                  onClick={() => {
                    void selectDatabase(db);
                    setOpen(false);
                  }}
                >
                  <span className="tick">{db === currentDb ? "✓" : ""}</span>
                  <span className="menu-text mono">{db}</span>
                </button>
              ))}
            </>
          )}
        </div>
      )}
    </div>
  );
}
