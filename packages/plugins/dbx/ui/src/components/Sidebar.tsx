import { useMemo, useState } from "react";
import { ConnectionPicker } from "./ConnectionPicker";
import { TableTree, type TreeSegment } from "./TableTree";
import { useObjectStore } from "../state/objectStore";
import { useConnectionStore } from "../state/connectionStore";
import { buildTreeView } from "../lib/object-tree.cjs";

const SEGMENTS: { key: TreeSegment; label: string }[] = [
  { key: "table", label: "表" },
  { key: "view", label: "视图" },
  { key: "routine", label: "例程" },
  { key: "trigger", label: "触发器" },
];

/**
 * 左栏：连接头 + 对象类型分段控件 + 搜索 + 对象树。
 *
 * 采用「分段切换」而不是把四类对象堆在一个长列表里：一个库动辄 40+ 张表，
 * 视图/例程/触发器会把表挤出视口。分段控件带计数，一眼看出每类有多少。
 *
 * `collapsed` 只在窄窗口（≤820）下有意义：那时侧栏是覆盖式抽屉。
 */
export function Sidebar({ collapsed = false }: { collapsed?: boolean }) {
  const groups = useObjectStore((s) => s.groups);
  const currentId = useConnectionStore((s) => s.currentId);
  const [segment, setSegment] = useState<TreeSegment>("table");
  const [query, setQuery] = useState("");

  // 计数取**过滤后**的条数，与树里显示的完全一致
  const counts = useMemo(() => {
    const v = buildTreeView(groups, query);
    return {
      table: v.table.items.length,
      view: v.view.items.length,
      routine: v.routines.items.length,
      trigger: v.triggers.items.length,
    } as Record<TreeSegment, number>;
  }, [groups, query]);

  return (
    <aside className={`sidebar${collapsed ? " collapsed" : ""}`}>
      <ConnectionPicker compact />

      {currentId && (
        <>
          <div className="segmented" role="tablist" aria-label="对象类型">
            {SEGMENTS.map((s) => (
              <button
                key={s.key}
                role="tab"
                aria-selected={segment === s.key}
                className="seg"
                onClick={() => setSegment(s.key)}
                title={`只看${s.label}（${counts[s.key]}）`}
              >
                {s.label}
                <span className="seg-count">{counts[s.key]}</span>
              </button>
            ))}
          </div>

          <div className="side-search">
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="过滤对象…"
              aria-label="过滤对象"
            />
          </div>
        </>
      )}

      <TableTree segment={segment} query={query} />
    </aside>
  );
}
