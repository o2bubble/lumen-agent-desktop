import type { DiffCounts, DiffItem, TableDiff } from "../../types/diff";

const GROUP_ORDER: Array<{ status: TableDiff["status"]; label: string }> = [
  { status: "changed", label: "有差异" },
  { status: "onlyLeft", label: "仅在左" },
  { status: "onlyRight", label: "仅在右" },
  { status: "same", label: "相同" },
];

/** 一层里 只左/只右/改 各有多少。 */
function countLayer(items: Array<DiffItem<unknown>> | undefined): DiffCounts {
  const out: DiffCounts = { onlyLeft: 0, onlyRight: 0, changed: 0 };
  for (const it of items ?? []) {
    if (it.status === "onlyLeft") out.onlyLeft++;
    else if (it.status === "onlyRight") out.onlyRight++;
    else if (it.status === "changed") out.changed++;
  }
  return out;
}

function Badges({ table }: { table: TableDiff }) {
  const parts: Array<{ text: string; cls: string; title: string }> = [];
  const push = (label: string, c: DiffCounts) => {
    if (c.onlyRight) parts.push({ text: `+${c.onlyRight}`, cls: "add", title: `仅右侧有 ${c.onlyRight} 个` });
    if (c.onlyLeft) parts.push({ text: `-${c.onlyLeft}`, cls: "del", title: `仅左侧有 ${c.onlyLeft} 个` });
    if (c.changed) parts.push({ text: `~${c.changed}`, cls: "chg", title: `两边定义不同 ${c.changed} 个` });
    void label;
  };
  push("列", countLayer(table.columns));
  push("索引", countLayer(table.indexes));
  push("外键", countLayer(table.foreignKeys));

  if (parts.length === 0) {
    // 「仅左/仅右」的表没有明细列表，但列数仍能说明规模
    const n = table.columnCount.left ?? table.columnCount.right ?? 0;
    return <span className="diff-badge dim">{n} 列</span>;
  }
  return (
    <span className="diff-badges">
      {parts.map((p, i) => (
        <span key={i} className={`diff-badge ${p.cls}`} title={p.title}>
          {p.text}
        </span>
      ))}
    </span>
  );
}

/**
 * 左栏：按状态分组的表清单。
 *
 * 「未选表」时由调用方决定默认选中项（见 DiffPane 的 effect）。
 * 搜索是**即时**的（192 张表也只是一次 filter，不需要防抖）。
 */
export function DiffTableList(props: {
  tables: TableDiff[];
  selected: string | null;
  onlyDiff: boolean;
  search: string;
  onSelect(name: string): void;
}) {
  const q = props.search.trim().toLowerCase();
  const visible = q
    ? props.tables.filter((t) => t.name.toLowerCase().includes(q))
    : props.tables;

  const groups = GROUP_ORDER.map((g) => ({
    ...g,
    items: visible.filter((t) => t.status === g.status),
  })).filter((g) => (props.onlyDiff ? g.status !== "same" : true));

  const total = groups.reduce((n, g) => n + g.items.length, 0);

  if (total === 0) {
    return (
      <div className="diff-list">
        <div className="side-empty" style={{ padding: 16 }}>
          {q ? `没有匹配「${props.search.trim()}」的表` : "没有可显示的表"}
        </div>
      </div>
    );
  }

  return (
    <div className="diff-list">
      {groups.map((g) =>
        g.items.length === 0 ? null : (
          <div key={g.status}>
            <div className="diff-group-head">
              {g.label} <span className="dim">({g.items.length})</span>
            </div>
            {g.items.map((t) => (
              <div
                key={t.name}
                className={`diff-table-row${props.selected === t.name ? " active" : ""}`}
                onClick={() => props.onSelect(t.name)}
                title={`${t.name}（左 ${t.columnCount.left ?? "—"} 列 / 右 ${t.columnCount.right ?? "—"} 列）`}
              >
                <span className={`diff-dot ${t.status}`} />
                <span className="diff-table-name">{t.name}</span>
                <Badges table={t} />
              </div>
            ))}
          </div>
        ),
      )}
    </div>
  );
}
