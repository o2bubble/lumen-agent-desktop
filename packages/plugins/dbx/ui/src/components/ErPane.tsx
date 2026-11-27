import { useEffect } from "react";
import { ErCanvas } from "./er/ErCanvas";
import { useErStore } from "../state/erStore";

/**
 * ER 标签的内容：画布（`ErCanvas` 自带工具栏与空态）。
 *
 * 标签**自己绑死**连接与库（和 SQL 标签一致）：切库不会让已开的 ER 标签自己换库，
 * 只有「刷新」才按标签上绑的库重新拉。
 *
 * `erStore` 是全局的（同一时刻只画一个库），所以：
 *   · 进入本标签 / 标签换了连接或库 → 重新 `load`
 *   · 离开本标签 → 卸载时 `reset`，免得下次进来还挂着上一个库的图（元数据会变）
 */
export function ErPane({
  connectionId,
  database,
  onOpenTable,
}: {
  connectionId: string | null;
  /** 标签绑定的库；为 null 时显示空态、不发请求（引擎会报 No database selected）。 */
  database: string | null;
  /** 点表名 → 走现有「点表名打开」路径（由 App 接到 connectionStore.openTable）。 */
  onOpenTable(table: string): void;
}) {
  const load = useErStore((s) => s.load);
  const reset = useErStore((s) => s.reset);

  useEffect(() => {
    void load({ connectionId, database });
  }, [load, connectionId, database]);

  useEffect(() => reset, [reset]);

  return (
    <div style={{ display: "flex", flexDirection: "column", flex: 1, minWidth: 0, minHeight: 0 }}>
      <ErCanvas
        onOpenTable={onOpenTable}
        onRefresh={() => {
          void load({ connectionId, database });
        }}
      />
    </div>
  );
}
