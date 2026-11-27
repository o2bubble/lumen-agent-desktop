// 运行: cd packages/plugins/dbx/ui && node --test ./src/lib/er-layout.test.mjs
import test from "node:test";
import assert from "node:assert";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { layoutLayers, DEFAULT_LAYOUT } = require("./er-layout.cjs");

/** 造一张表：name + 列数（只关心 rows 影响高度）。 */
function t(name, columns = 1) {
  return { name, columns: Array.from({ length: columns }, (_, i) => ({ name: `c${i}`, type: "int", nullable: true, pk: false })) };
}

/** 造一条外键边：from.table → to.table。 */
function e(from, to) {
  return { from: { table: from, column: "fk" }, to: { table: to, column: "id" }, cardinality: "N:1" };
}

const xOf = (pos, name) => pos[name].x;

// ── 链式：A→B→C 得到 3 层，x 递增 ──

test("链式 A→B→C：三层，x 按层递增", () => {
  const graph = { tables: [t("A"), t("B"), t("C")], edges: [e("A", "B"), e("B", "C")] };
  const pos = layoutLayers(graph);
  assert.strictEqual(pos.C.x, 0, "C 不被任何人引用 → 最左（深度 0）");
  assert.ok(pos.B.x > pos.C.x, "B 在 C 右边");
  assert.ok(pos.A.x > pos.B.x, "A 在 B 右边");
  assert.ok(pos.B.x - pos.C.x > DEFAULT_LAYOUT.tableWidth, "层间距 > 表宽（不重叠）");
});

test("深度 0 = 没有入边的表，排最左一列", () => {
  const graph = { tables: [t("users"), t("posts")], edges: [e("posts", "users")] };
  const pos = layoutLayers(graph);
  assert.strictEqual(pos.users.x, 0);
  assert.ok(pos.posts.x > 0);
});

// ── 环：不死循环，两张表都有坐标 ──

test("环 A→B→A：不挂起，两张表都拿到有限坐标", () => {
  const graph = { tables: [t("A"), t("B")], edges: [e("A", "B"), e("B", "A")] };
  const pos = layoutLayers(graph);
  for (const name of ["A", "B"]) {
    assert.strictEqual(Number.isFinite(pos[name].x), true, `${name}.x 有限`);
    assert.strictEqual(Number.isFinite(pos[name].y), true, `${name}.y 有限`);
  }
  assert.notStrictEqual(pos.A.x, pos.B.x, "环里两张表不会挤在同一处");
});

test("环里的表取首次到达的层号，不互相推高", () => {
  // A→B 且 B→A，另外 X→A：A 被 X 引用，B 只被 A 引用 → A 层 1、B 层 2
  const graph = { tables: [t("A"), t("B"), t("X")], edges: [e("A", "B"), e("B", "A"), e("X", "A")] };
  const pos = layoutLayers(graph);
  // A↔B 互指，两张表入度都不是 0；X→A 只增加 A 的入度。整块都是环，没有
  // 「不被引用」的表 → 按码点序补种子 A：A 在层 0，B、X（都引用 A）在层 1。
  assert.strictEqual(pos.A.x, 0);
  assert.strictEqual(pos.B.x, pos.X.x);
  assert.ok(pos.B.x > pos.A.x);
});

// ── 自引用：有坐标、不抛错 ──

test("自引用 A→A：有坐标、不抛错、不影响层号", () => {
  const graph = { tables: [t("A"), t("B")], edges: [e("A", "A"), e("B", "B")] };
  const pos = layoutLayers(graph);
  assert.strictEqual(pos.A.x, 0, "自引用不算入边");
  assert.strictEqual(pos.B.x, 0);
});

// ── 确定性 ──

test("同一输入跑两次结果完全一致", () => {
  const graph = {
    tables: [t("orders"), t("users"), t("items"), t("a"), t("z")],
    edges: [e("orders", "users"), e("items", "orders"), e("a", "users")],
  };
  const a = layoutLayers(graph);
  const b = layoutLayers(graph);
  assert.deepStrictEqual(a, b);
  // 打乱输入顺序（表与边）也不该改变结果
  const shuffled = { tables: [...graph.tables].reverse(), edges: [...graph.edges].reverse() };
  assert.deepStrictEqual(layoutLayers(shuffled), a);
});

// ── 同层排序：码点序，vertical居中 ──

test("同层按表名码点序垂直排（不用 localeCompare）", () => {
  const graph = { tables: [t("b"), t("B"), t("a")], edges: [] };
  const pos = layoutLayers(graph);
  assert.ok(pos.B.y < pos.a.y, "'B'(0x42) 在 'a'(0x61) 前面");
  assert.ok(pos.a.y < pos.b.y, "'a' 在 'b' 前面（localeCompare 会反过来）");
  assert.strictEqual(pos.B.x, pos.a.x);
  assert.strictEqual(pos.a.x, pos.b.x);
});

test("垂直等距：相邻两表 y 差 = 高 + gapY", () => {
  const graph = { tables: [t("a", 2), t("b", 5)], edges: [] };
  const pos = layoutLayers(graph);
  const hA = DEFAULT_LAYOUT.headerHeight + 2 * DEFAULT_LAYOUT.rowHeight;
  const hB = DEFAULT_LAYOUT.headerHeight + 5 * DEFAULT_LAYOUT.rowHeight;
  // a 高 2 行、b 高 5 行，a 在前
  assert.strictEqual(pos.b.y - pos.a.y, hA + DEFAULT_LAYOUT.gapY);
  assert.ok(hB > hA);
});

// ── 非 ASCII 表名 ──

test("非 ASCII 表名参与排序不抛错，且有序", () => {
  const graph = { tables: [t("订单"), t("用户"), t("OrderItems")], edges: [e("订单", "用户")] };
  const pos = layoutLayers(graph);
  assert.ok(pos["订单"] && pos["用户"] && pos.OrderItems);
  // 订单 在层 1（引用了 用户），用户 与 OrderItems 在层 0；
  // 层 0 内码点序 "OrderItems"(0x4F) < "用户"(0x7528)
  assert.strictEqual(pos.OrderItems.x, pos["用户"].x);
  assert.ok(pos.OrderItems.y < pos["用户"].y);
  assert.ok(pos["订单"].x > pos["用户"].x);
});

// ── 空图 ──

test("空图 → 空对象", () => {
  assert.deepStrictEqual(layoutLayers({ tables: [], edges: [] }), {});
  assert.deepStrictEqual(layoutLayers({}), {});
});

// ── 自定义 opts ──

test("opts 覆盖尺寸：x 间距与行高生效", () => {
  const opts = { tableWidth: 100, headerHeight: 10, rowHeight: 5, gapX: 20, gapY: 7 };
  const graph = { tables: [t("A", 2), t("B", 1)], edges: [e("A", "B")] };
  const pos = layoutLayers(graph, opts);
  assert.strictEqual(pos.B.x, 0);
  assert.strictEqual(pos.A.x, 100 + 20);
});

test("边的端点表不在 tables 里 → 忽略该边，不抛错", () => {
  const graph = { tables: [t("A")], edges: [e("A", "ghost"), e("phantom", "A")] };
  const pos = layoutLayers(graph);
  assert.strictEqual(pos.A.x, 0);
  assert.strictEqual(pos.ghost, undefined);
});
