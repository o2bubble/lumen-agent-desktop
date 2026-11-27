import { useConnectionStore } from "../state/connectionStore";

/**
 * 库一级。与表**分开**渲染：MySQL 一个连接 40+ 个库，和表混在一个列表里
 * 会把表挤出视口。
 *
 * 多库连接未选库时，这里承担「必须先选库」的引导；单库时 store 已自动选中。
 */
export function DatabaseList() {
  const currentId = useConnectionStore((s) => s.currentId);
  const databases = useConnectionStore((s) => s.databases);
  const dbPhase = useConnectionStore((s) => s.dbPhase);
  const dbError = useConnectionStore((s) => s.dbError);
  const currentDb = useConnectionStore((s) => s.currentDb);
  const selectDatabase = useConnectionStore((s) => s.selectDatabase);

  if (!currentId) return null;

  if (dbPhase === "error") {
    return (
      <section className="tree-section">
        <div className="tree-head">数据库</div>
        <div className="side-error">读取数据库失败：{dbError}</div>
      </section>
    );
  }

  if (dbPhase === "loading") {
    return (
      <section className="tree-section">
        <div className="tree-head">数据库</div>
        <div className="side-empty">读取数据库…</div>
      </section>
    );
  }

  if (databases.length === 0) return null;

  return (
    <section className="tree-section tree-section-db">
      <div className="tree-head">
        数据库 · {databases.length}
        {databases.length > 1 && !currentDb && <span className="tree-hint">请选择一个库</span>}
      </div>
      <ul className="db-list">
        {databases.map((db) => (
          <li
            key={db}
            className={`db-item${db === currentDb ? " active" : ""}`}
            onClick={() => void selectDatabase(db)}
            title={db}
          >
            {db}
          </li>
        ))}
      </ul>
    </section>
  );
}
