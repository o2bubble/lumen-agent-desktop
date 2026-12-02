import { test } from "node:test";
import assert from "node:assert/strict";
import {
  tableKey,
  filterObjects,
  buildTreeView,
  sectionTitle,
  columnBadges,
  defaultValueText,
  fkPairText,
  triggerMeta,
  routineMeta,
  sourceKindOf,
} from "./object-tree.cjs";

// 夹具按 server.cjs 的实际输出形状构造（票 02 已实现）

test("tableKey 含连接与库：切库后同名表不撞键", () => {
  const a = tableKey("c1", "db_a", "users");
  const b = tableKey("c1", "db_b", "users");
  const c = tableKey("c2", "db_a", "users");
  assert.notEqual(a, b);
  assert.notEqual(a, c);
  assert.equal(tableKey("c1", "db_a", "users"), a, "同三元组必须稳定");
  // null 库与空串库视为同一个键（SQLite 之类没有库名）
  assert.equal(tableKey("c1", null, "t"), tableKey("c1", "", "t"));
});

test("buildTreeView：表/视图按 kind 拆开，各自计数", () => {
  const view = buildTreeView({
    tables: { ok: true, items: [
      { name: "users", kind: "table" },
      { name: "orders", kind: "table" },
      { name: "v_users", kind: "view" },
    ] },
    routines: { ok: true, items: [{ name: "f1", kind: "routine" }] },
    triggers: { ok: true, items: [{ name: "t1", kind: "trigger", table: "users" }] },
  }, "");
  assert.deepEqual(view.table.items.map((o) => o.name), ["users", "orders"]);
  assert.deepEqual(view.view.items.map((o) => o.name), ["v_users"]);
  assert.equal(view.routines.items.length, 1);
  assert.equal(view.triggers.items.length, 1);
  assert.equal(sectionTitle(view.table), "表 · 2");
  assert.equal(sectionTitle(view.view), "视图 · 1");
  assert.equal(sectionTitle(view.routines), "过程与函数 · 1");
  assert.equal(sectionTitle(view.triggers), "触发器 · 1");
});

test("过滤跨分组：同一个查询同时筛表与视图，计数跟着变", () => {
  const view = buildTreeView({
    tables: { ok: true, items: [
      { name: "users", kind: "table" },
      { name: "audit_log", kind: "table" },
      { name: "v_users", kind: "view" },
      { name: "v_audit", kind: "view" },
    ] },
    routines: { ok: true, items: [{ name: "get_users", kind: "routine" }] },
  }, "USER");
  assert.deepEqual(view.table.items.map((o) => o.name), ["users"]);
  assert.deepEqual(view.view.items.map((o) => o.name), ["v_users"]);
  assert.deepEqual(view.routines.items.map((o) => o.name), ["get_users"]);
  assert.equal(view.table.total, 2, "total 是过滤前");
  assert.equal(sectionTitle(view.view), "视图 · 1");
});

test("组失败保留 ok:false + error；note 原样带出", () => {
  const view = buildTreeView({
    tables: { ok: false, items: [], error: "权限不足" },
    routines: { ok: true, items: [], note: "SQLite 不支持存储过程/函数" },
  }, "");
  assert.equal(view.table.ok, false);
  assert.equal(view.table.error, "权限不足");
  assert.equal(view.routines.ok, true);
  assert.equal(view.routines.note, "SQLite 不支持存储过程/函数");
  assert.equal(view.routines.items.length, 0);
});

test("缺组 / 缺字段不抛：未到的分组当空", () => {
  const view = buildTreeView(null, "");
  assert.equal(view.table.items.length, 0);
  assert.equal(view.triggers.ok, true);
  const partial = buildTreeView({ tables: { ok: true } }, "x");
  assert.deepEqual(partial.table.items, []);
});

test("filterObjects：副本语义（空查询不返回原数组）", () => {
  const items = [{ name: "a" }];
  const out = filterObjects(items, "  ");
  assert.notEqual(out, items);
  assert.deepEqual(out, items);
});

test("columnBadges：PK / UQ / NOT NULL 各自独立", () => {
  assert.deepEqual(columnBadges({ pk: true, nullable: false }), ["PK", "NOT NULL"]);
  assert.deepEqual(columnBadges({ unique: true, nullable: true }), ["UQ"]);
  assert.deepEqual(columnBadges({}), []);
});

test("defaultValueText：null/空串不显示，0 与空串 SQL 字面量要显示", () => {
  assert.equal(defaultValueText({ default: null }), null);
  assert.equal(defaultValueText({ default: undefined }), null);
  assert.equal(defaultValueText({ default: "" }), null);
  assert.equal(defaultValueText({ default: "0" }), "0");
  assert.equal(defaultValueText({ default: "''" }), "''");
});

test("fkPairText：单列走扁平字段，复合按组", () => {
  assert.deepEqual(fkPairText({ column: "uid", refColumn: "id", refTable: "users" }), {
    from: "uid",
    to: "users.id",
  });
  assert.deepEqual(
    fkPairText({ columns: ["a", "b"], refColumns: ["x", "y"], refTable: "t2" }),
    { from: "a, b", to: "t2.x, t2.y" },
  );
});

test("触发器/例程副标题：缺的位留空，不补假话", () => {
  assert.equal(triggerMeta({ name: "t", table: "users", timing: "BEFORE", event: "INSERT" }), "on users · BEFORE INSERT");
  assert.equal(triggerMeta({ name: "t", table: "users" }), "on users");
  assert.equal(triggerMeta({ name: "t" }), "");
  assert.equal(routineMeta({ objectType: "FUNCTION", signature: "(int)" }), "FUNCTION (int)");
  assert.equal(routineMeta({}), "");
});

test("sourceKindOf：视图/例程/触发器 → 各自 kind，其余表", () => {
  assert.equal(sourceKindOf({ name: "v", kind: "view" }), "view");
  assert.equal(sourceKindOf({ name: "r", kind: "routine" }), "routine");
  assert.equal(sourceKindOf({ name: "t", kind: "trigger" }), "trigger");
  assert.equal(sourceKindOf({ name: "x", kind: "table" }), "table");
});
