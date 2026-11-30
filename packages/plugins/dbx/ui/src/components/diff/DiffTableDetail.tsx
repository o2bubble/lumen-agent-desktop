import type {
  ColumnValue,
  DiffItem,
  FkValue,
  IndexValue,
  SchemaDiff,
  TableDiff,
} from "../../types/diff";

const STATUS_LABEL: Record<DiffItem<unknown>["status"], string> = {
  same: "相同",
  onlyLeft: "仅左",
  onlyRight: "仅右",
  changed: "改",
};

/** 字段名 → 中文（服务端给的是稳定英文键，见 D2） */
const FIELD_LABEL: Record<string, string> = {
  type: "类型",
  nullable: "可空",
  pk: "主键",
  default: "默认值",
  unique: "唯一",
  columns: "列",
  target: "目标",
};

function colText(v: ColumnValue | undefined): string {
  if (!v) return "—";
  const bits = [v.type || "(无类型)"];
  if (!v.nullable) bits.push("NOT NULL");
  if (v.pk) bits.push("PK");
  if (v.default !== null) bits.push(`DEFAULT ${v.default}`);
  return bits.join(" ");
}

function idxText(v: IndexValue | undefined): string {
  if (!v) return "—";
  return `${v.unique ? "UNIQUE " : ""}(${v.columns.join(", ")})`;
}

function fkText(v: FkValue | undefined): string {
  if (!v) return "—";
  const target = `${v.refSchema ? `${v.refSchema}.` : ""}${v.refTable}(${v.refColumns.join(", ")})`;
  return `(${v.columns.join(", ")}) → ${target}`;
}

function DiffRows<V>(props: {
  items: Array<DiffItem<V>> | undefined;
  render(item: V | undefined): string;
  empty: string;
}) {
  const items = props.items ?? [];
  if (items.length === 0) return <div className="diff-note">{props.empty}</div>;

  return (
    <table className="diff-detail-table">
      <thead>
        <tr>
          <th style={{ width: "30%" }}>名称</th>
          <th>左</th>
          <th>右</th>
          <th style={{ width: 90 }}>标记</th>
        </tr>
      </thead>
      <tbody>
        {items.map((it) => (
          <tr key={it.name} className={it.status}>
            <td className="name">{it.name}</td>
            <td>{it.left !== undefined ? props.render(it.left) : "—"}</td>
            {/* 相同的行两侧一致：右栏留空，避免满屏重复值 */}
            <td>{it.status === "same" ? "" : it.right !== undefined ? props.render(it.right) : "—"}</td>
            <td>
              <span className={`diff-status ${it.status}`}>{STATUS_LABEL[it.status]}</span>
              {it.fields && it.fields.length > 0 && (
                <span className="diff-fields">{it.fields.map((f) => FIELD_LABEL[f] ?? f).join(" / ")}</span>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * 右栏：一张表的三层明细。
 *
 * - 相同表只显示一句话（服务端不给明细，省体积）
 * - 某一类**没取到**（coverage 为 false）时显示「未获取」——
 *   这与「0 个差异」是两回事，不能显示成空列表
 */
export function DiffTableDetail(props: { table: TableDiff; coverage: SchemaDiff["coverage"] }) {
  const { table, coverage } = props;

  return (
    <div className="diff-detail">
      <div className="diff-detail-head">
        <strong>{table.name}</strong>
        <span className={`diff-status ${table.status}`}>{STATUS_LABEL[table.status]}</span>
        <span className="dim" style={{ fontSize: 11 }}>
          列：左 {table.columnCount.left ?? "—"} / 右 {table.columnCount.right ?? "—"}
        </span>
      </div>

      {table.status === "same" ? (
        <div className="diff-note" style={{ paddingTop: 10 }}>
          这个表两侧的结构完全一致，没有明细。
        </div>
      ) : (
        <>
          <h4>列 {table.columns ? `(${table.columns.length})` : ""}</h4>
          <DiffRows items={table.columns} render={colText} empty="没有列信息。" />

          <h4>索引</h4>
          {!coverage.indexes ? (
            <div className="diff-note">索引信息未获取，本次不比较索引（原因见上方提示）。</div>
          ) : (
            <DiffRows items={table.indexes} render={idxText} empty="这张表没有索引。" />
          )}

          <h4>外键</h4>
          {!coverage.foreignKeys ? (
            <div className="diff-note">外键信息未获取，本次不比较外键（原因见上方提示）。</div>
          ) : (
            <DiffRows items={table.foreignKeys} render={fkText} empty="这张表没有外键。" />
          )}
        </>
      )}
    </div>
  );
}
