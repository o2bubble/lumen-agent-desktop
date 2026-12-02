import { useEffect, useMemo, useState, type ReactNode } from "react";
/** 侧栏分段：只看表 / 视图 / 例程 / 触发器之一。 */
export type TreeSegment = "table" | "view" | "routine" | "trigger";
import { useConnectionStore } from "../state/connectionStore";
import { useObjectStore, type ExpandedEntry, type TableDetail } from "../state/objectStore";
import {
  buildTreeView,
  columnBadges,
  defaultValueText,
  fkPairText,
  routineMeta,
  sectionTitle,
  sourceKindOf,
  tableKey,
  triggerMeta,
  type ObjectItem,
  type TreeSection,
} from "../lib/object-tree.cjs";
import { ObjectSourceDialog, type SourceTarget } from "./ObjectSourceDialog";

/**
 * 结构树：表 / 视图 / 过程与函数 / 触发器 四块，表可展开列·索引·外键。
 *
 * 命中区的分工（spec，必须守住）：
 *   · 点表名 → `openTable`（打开查询），与改造前完全一样
 *   · 点左侧箭头 → 展开/收起，`stopPropagation`，绝不让它顺带打开查询
 *   · 视图/例程/触发器 → 打开源码弹窗
 *
 * 过滤是**输入即筛**（本地过滤，不发请求），同时筛表与视图，计数取过滤后。
 * 展开缓存与对象分组在 `objectStore`；切连接/切库时由连接 store 调 `clear()`。
 */
export function TableTree({
  segment = "table",
  query = "",
}: {
  /** 分段：只渲染这一类对象。查看器（视图/例程/触发器）点开源码弹窗。 */
  segment?: TreeSegment;
  /** 外部搜索框的查询（输入即筛，本地过滤，不发请求）。 */
  query?: string;
} = {}) {
  const currentId = useConnectionStore((s) => s.currentId);
  const databases = useConnectionStore((s) => s.databases);
  const currentDb = useConnectionStore((s) => s.currentDb);
  const openTable = useConnectionStore((s) => s.openTable);

  const groups = useObjectStore((s) => s.groups);
  const phase = useObjectStore((s) => s.phase);
  const error = useObjectStore((s) => s.error);
  const load = useObjectStore((s) => s.load);
  const expanded = useObjectStore((s) => s.expanded);
  const toggleTable = useObjectStore((s) => s.toggleTable);
  const refreshTable = useObjectStore((s) => s.refreshTable);

  const [source, setSource] = useState<SourceTarget | null>(null);

  // 连接与库都确定后才拉对象；连接/库变化 → 重拉（连接 store 已先 clear）
  useEffect(() => {
    if (!currentId) return;
    if (databases.length > 1 && !currentDb) return;
    void load(currentId, currentDb);
  }, [currentId, currentDb, databases.length, load]);

  const view = useMemo(() => buildTreeView(groups, query), [groups, query]);

  if (!currentId) return null;

  const needDbPick = databases.length > 1 && !currentDb;

  const section =
    segment === "table"
      ? view.table
      : segment === "view"
        ? view.view
        : segment === "routine"
          ? view.routines
          : view.triggers;

  return (
    <section className="tree-section tree-section-table">
      {needDbPick ? (
        <div className="side-empty">先在上方选择一个数据库。</div>
      ) : phase === "loading" && !groups ? (
        <div className="side-empty">读取对象…</div>
      ) : phase === "error" ? (
        <div className="side-error">
          读取对象失败：{error}
          <button type="button" className="tree-retry" onClick={() => void load(currentId, currentDb)}>
            重试
          </button>
        </div>
      ) : !groups ? (
        <div className="side-empty">选择数据库后列出对象。</div>
      ) : (
        <div className="tree-groups">
          <GroupBlock section={section} query={query} showHead={false}>
            {(item) =>
              segment === "table" ? (
                <TableRow
                  key={item.name}
                  item={item}
                  currentId={currentId}
                  currentDb={currentDb}
                  expanded={expanded}
                  onOpen={() => openTable(item.name)}
                  onToggle={() => void toggleTable(currentId, currentDb, item.name)}
                  onRefresh={() => void refreshTable(currentId, currentDb, item.name)}
                  onSource={() => setSource({ kind: "table", name: item.name })}
                />
              ) : segment === "view" ? (
                <PlainRow
                  key={item.name}
                  item={item}
                  hint="点击查看视图源码"
                  onClick={() => setSource({ kind: "view", name: item.name })}
                />
              ) : segment === "routine" ? (
                <PlainRow
                  key={`${item.name}|${item.signature ?? ""}`}
                  item={item}
                  meta={routineMeta(item)}
                  hint="点击查看例程源码"
                  onClick={() =>
                    setSource({
                      kind: "routine",
                      name: item.name,
                      objectType: item.objectType,
                      signature: item.signature,
                    })
                  }
                />
              ) : (
                <PlainRow
                  key={item.name}
                  item={item}
                  meta={triggerMeta(item)}
                  hint="点击查看触发器源码"
                  onClick={() => setSource({ kind: "trigger", name: item.name })}
                />
              )
            }
          </GroupBlock>
        </div>
      )}

      {source && (
        <ObjectSourceDialog
          connectionId={currentId}
          database={currentDb}
          target={source}
          onClose={() => setSource(null)}
        />
      )}
    </section>
  );
}

/** 一组：标题带过滤后计数；失败显示错误；空且带 note 显示说明；空无 note 显示「无…」行。 */
function GroupBlock(props: {
  section: TreeSection;
  query: string;
  /** 分段视图里类型已由上方分段控件表达，不再重复一个组标题。 */
  showHead?: boolean;
  children: (item: ObjectItem) => ReactNode;
}) {
  const { section, query, showHead = true, children } = props;
  return (
    <div className="tree-group">
      {showHead && <div className="tree-head tree-group-head">{sectionTitle(section)}</div>}
      {!section.ok ? (
        <div className="side-error">{section.error ?? "读取失败"}</div>
      ) : section.total === 0 ? (
        <div className="side-empty">{section.note ?? emptyText(section)}</div>
      ) : section.items.length === 0 ? (
        <div className="side-empty">
          没有匹配「{query.trim()}」的{section.title}。
        </div>
      ) : section.note ? (
        <div className="side-empty">{section.note}</div>
      ) : (
        <ul className="table-list">{section.items.map((item) => children(item))}</ul>
      )}
    </div>
  );
}

function emptyText(section: TreeSection): string {
  switch (section.title) {
    case "表":
      return "这个库下没有表。";
    case "视图":
      return "这个库下没有视图。";
    case "过程与函数":
      return "这个库下没有过程或函数。";
    case "触发器":
      return "这个库下没有触发器。";
    default:
      return "没有对象。";
  }
}

function TableRow(props: {
  item: ObjectItem;
  currentId: string;
  currentDb: string | null;
  expanded: Record<string, ExpandedEntry>;
  onOpen: () => void;
  onToggle: () => void;
  onRefresh: () => void;
  onSource: () => void;
}) {
  const { item, currentId, currentDb, expanded, onOpen, onToggle, onRefresh, onSource } = props;
  const entry = expanded[tableKey(currentId, currentDb, item.name)];
  const open = entry !== undefined;

  return (
    <>
      <li className={`table-item tree-row${open ? " tree-row-open" : ""}`} onClick={onOpen} title={item.name}>
        <button
          type="button"
          className="tree-expander"
          onClick={(e) => {
            e.stopPropagation();
            onToggle();
          }}
          title={open ? "收起结构" : "展开列 / 索引 / 外键"}
          aria-label={open ? "收起结构" : "展开结构"}
        >
          {open ? "▾" : "▸"}
        </button>
        <span className="tree-name">{item.name}</span>
      </li>
      {open && <TableDetailPane entry={entry} onRefresh={onRefresh} onSource={onSource} />}
    </>
  );
}

function isDetail(entry: ExpandedEntry): entry is TableDetail {
  return entry !== "loading" && Array.isArray((entry as TableDetail).columns);
}

function TableDetailPane(props: { entry: ExpandedEntry; onRefresh: () => void; onSource: () => void }) {
  const { entry, onRefresh, onSource } = props;
  if (entry === "loading") {
    return <div className="tree-detail side-empty">读取中…</div>;
  }
  if (!isDetail(entry)) {
    return (
      <div className="tree-detail side-error">
        {entry.error}
        <button type="button" className="tree-retry" onClick={onRefresh}>
          重试
        </button>
      </div>
    );
  }
  const detail = entry;
  return (
    <div className="tree-detail">
      <div className="tree-detail-actions">
        <button type="button" onClick={onSource} title="查看 DDL">
          DDL
        </button>
        <button type="button" onClick={onRefresh} title="重新读取这张表的结构">
          刷新
        </button>
      </div>

      <div className="tree-detail-sec">列</div>
      <ul className="tree-detail-list">
        {detail.columns.map((c) => {
          const def = defaultValueText(c);
          return (
            <li key={c.name} className="tree-detail-item">
              <span className="tree-col-name">{c.name}</span>
              <span className="tree-col-type">{c.type}</span>
              {columnBadges(c).map((b) => (
                <span key={b} className={`tree-badge tree-badge-${badgeClass(b)}`}>
                  {b}
                </span>
              ))}
              {def !== null && <span className="tree-col-default">默认 {def}</span>}
            </li>
          );
        })}
      </ul>

      <div className="tree-detail-sec">索引</div>
      {detail.indexes.length === 0 ? (
        <div className="side-empty tree-detail-empty">无索引</div>
      ) : (
        <ul className="tree-detail-list">
          {detail.indexes.map((ix) => (
            <li key={ix.name} className="tree-detail-item">
              <span className="tree-col-name">{ix.name}</span>
              {ix.unique && <span className="tree-badge tree-badge-uq">UNIQUE</span>}
              <span className="tree-col-type">({ix.columns.join(", ")})</span>
            </li>
          ))}
        </ul>
      )}

      <div className="tree-detail-sec">外键</div>
      {detail.foreignKeys.length === 0 ? (
        <div className="side-empty tree-detail-empty">无外键</div>
      ) : (
        <ul className="tree-detail-list">
          {detail.foreignKeys.map((fk) => {
            const pair = fkPairText(fk);
            return (
              <li key={fk.name} className="tree-detail-item">
                <span className="tree-col-name">{fk.name}</span>
                <span className="tree-col-type">
                  {pair.from} → {pair.to}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function badgeClass(b: string): string {
  if (b === "PK") return "pk";
  if (b === "UQ") return "uq";
  return "nn";
}

function PlainRow(props: { item: ObjectItem; meta?: string; hint: string; onClick: () => void }) {
  const { item, meta, hint, onClick } = props;
  // 行的来源类型决定弹窗 kind（视图 → kind=view …），与源码弹窗共用一份映射
  const kind = sourceKindOf(item);
  return (
    <li className={`table-item tree-row tree-row-${kind}`} onClick={onClick} title={`${item.name} · ${hint}`}>
      <span className="tree-row-gap" />
      <span className="tree-name">{item.name}</span>
      {meta && <span className="tree-col-type">{meta}</span>}
    </li>
  );
}
