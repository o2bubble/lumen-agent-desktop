import { ConnectionPicker } from "./ConnectionPicker";
import { DatabaseList } from "./DatabaseList";
import { TableTree } from "./TableTree";

/**
 * 左栏：连接（顶部工具栏）+ 库 + 表。库与表是两段独立区块。
 *
 * `collapsed` 只在窄窗口（≤820）下有意义：那时侧栏是覆盖式抽屉，
 * 收起即 translateX(-100%)。宽窗口下恒为常驻栏，忽略这个 prop。
 */
export function Sidebar({ collapsed = false }: { collapsed?: boolean }) {
  return (
    <aside className={collapsed ? "sidebar collapsed" : "sidebar"}>
      <ConnectionPicker />
      <div className="tree-scroll">
        <DatabaseList />
        <TableTree />
      </div>
    </aside>
  );
}
