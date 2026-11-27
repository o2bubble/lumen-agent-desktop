import { ConnectionPicker } from "./ConnectionPicker";
import { DatabaseList } from "./DatabaseList";
import { TableTree } from "./TableTree";

/** 左栏：连接（顶部工具栏）+ 库 + 表。库与表是两段独立区块。 */
export function Sidebar() {
  return (
    <aside className="sidebar">
      <ConnectionPicker />
      <div className="tree-scroll">
        <DatabaseList />
        <TableTree />
      </div>
    </aside>
  );
}
