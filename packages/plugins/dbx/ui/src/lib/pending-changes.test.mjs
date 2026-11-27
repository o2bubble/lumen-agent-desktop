// 运行: cd packages/plugins/dbx/ui && node --test src/lib/pending-changes.test.mjs
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createChangeSet, valueKey } from "./pending-changes.cjs";

const COLUMNS = [{ name: "id" }, { name: "name" }, { name: "n" }];
const PK = ["id"];
const ROW = [1, "alice", 10];

describe("valueKey — 值比较键", () => {
  test("null 与 undefined 视为相同", () => {
    assert.equal(valueKey(null), valueKey(undefined));
  });

  test("数字 5 与字符串 '5' 不同（库里类型不同，不能因显示一样就认为没改）", () => {
    assert.notEqual(valueKey(5), valueKey("5"));
  });

  test("空字符串与 null 不同", () => {
    assert.notEqual(valueKey(""), valueKey(null));
  });
});

describe("changeSet — 单元格修改", () => {
  test("改一个值产生一条 UPDATE，pk 用的是原行主键", () => {
    const cs = createChangeSet();
    cs.setCell({ pkCols: PK, row: ROW, columns: COLUMNS, column: "name", value: "bob" });

    const payload = cs.toPayload();
    assert.equal(payload.length, 1);
    assert.deepEqual(payload[0], {
      kind: "update",
      pk: { id: 1 },
      values: { name: "bob" },
    });
  });

  test("同一行改两列合并成一条 UPDATE（不是两条互相覆盖）", () => {
    const cs = createChangeSet();
    cs.setCell({ pkCols: PK, row: ROW, columns: COLUMNS, column: "name", value: "bob" });
    cs.setCell({ pkCols: PK, row: ROW, columns: COLUMNS, column: "n", value: 99 });

    const payload = cs.toPayload();
    assert.equal(payload.length, 1, "同一行应合并");
    assert.deepEqual(payload[0].values, { name: "bob", n: 99 });
  });

  test("改回原值 → 该变更作废，不留残余", () => {
    const cs = createChangeSet();
    cs.setCell({ pkCols: PK, row: ROW, columns: COLUMNS, column: "name", value: "bob" });
    const stillDirty = cs.setCell({ pkCols: PK, row: ROW, columns: COLUMNS, column: "name", value: "alice" });

    assert.equal(stillDirty, false, "改回原值应报告无变更");
    assert.equal(cs.count(), 0);
    assert.deepEqual(cs.toPayload(), []);
  });

  test("同一行改两列后只把其中一列改回原值 → 仍有变更", () => {
    const cs = createChangeSet();
    cs.setCell({ pkCols: PK, row: ROW, columns: COLUMNS, column: "name", value: "bob" });
    cs.setCell({ pkCols: PK, row: ROW, columns: COLUMNS, column: "n", value: 99 });
    cs.setCell({ pkCols: PK, row: ROW, columns: COLUMNS, column: "name", value: "alice" });

    assert.deepEqual(cs.toPayload()[0].values, { n: 99 });
  });

  test("不同行各自一条 UPDATE", () => {
    const cs = createChangeSet();
    const row2 = [2, "x", 20];
    cs.setCell({ pkCols: PK, row: ROW, columns: COLUMNS, column: "name", value: "bob" });
    cs.setCell({ pkCols: PK, row: row2, columns: COLUMNS, column: "name", value: "y" });

    assert.equal(cs.toPayload().length, 2);
  });

  test("主键列缺失 → 抛错（不是静默改成全表更新）", () => {
    const cs = createChangeSet();
    assert.throws(
      () => cs.setCell({ pkCols: ["nonexistent"], row: ROW, columns: COLUMNS, column: "name", value: "bob" }),
      /主键列缺失/,
    );
  });

  test("改成 null 是合法变更（清空字段）", () => {
    const cs = createChangeSet();
    cs.setCell({ pkCols: PK, row: ROW, columns: COLUMNS, column: "name", value: null });
    assert.deepEqual(cs.toPayload()[0].values, { name: null });
  });
});

describe("changeSet — 插入与删除", () => {
  test("插入单独列一项，且顺序在最后", () => {
    const cs = createChangeSet();
    cs.setCell({ pkCols: PK, row: ROW, columns: COLUMNS, column: "name", value: "bob" });
    cs.insert("tmp-1", { id: 9, name: "new", n: 0 });

    const payload = cs.toPayload();
    assert.equal(payload.length, 2);
    assert.equal(payload[1].kind, "insert");
    assert.deepEqual(payload[1].values, { id: 9, name: "new", n: 0 });
  });

  test("删除排在最前（先删后改，避免主键冲突）", () => {
    const cs = createChangeSet();
    cs.setCell({ pkCols: PK, row: ROW, columns: COLUMNS, column: "name", value: "bob" });
    cs.remove({ id: 7 });

    const payload = cs.toPayload();
    assert.equal(payload[0].kind, "delete");
    assert.equal(payload[1].kind, "update");
  });
});

describe("changeSet — 撤销与清空", () => {
  test("revertRow 只撤那一行", () => {
    const cs = createChangeSet();
    const row2 = [2, "x", 20];
    cs.setCell({ pkCols: PK, row: ROW, columns: COLUMNS, column: "name", value: "bob" });
    cs.setCell({ pkCols: PK, row: row2, columns: COLUMNS, column: "name", value: "y" });

    cs.revertRow(PK, ROW, COLUMNS);
    assert.equal(cs.count(), 1);
    assert.deepEqual(cs.toPayload()[0].pk, { id: 2 });
  });

  test("clear 清掉全部三类", () => {
    const cs = createChangeSet();
    cs.setCell({ pkCols: PK, row: ROW, columns: COLUMNS, column: "name", value: "bob" });
    cs.insert("t", { id: 9 });
    cs.remove({ id: 7 });
    cs.clear();

    assert.equal(cs.count(), 0);
    assert.deepEqual(cs.toPayload(), []);
  });
});

describe("changeSet — pendingOf（画改动高亮用）", () => {
  test("没有改动的行返回 null", () => {
    const cs = createChangeSet();
    assert.equal(cs.pendingOf(PK, ROW, COLUMNS), null);
  });

  test("有改动的行返回待提交的值", () => {
    const cs = createChangeSet();
    cs.setCell({ pkCols: PK, row: ROW, columns: COLUMNS, column: "name", value: "bob" });
    assert.deepEqual(cs.pendingOf(PK, ROW, COLUMNS), { name: "bob" });
  });

  test("只包含改过的列（不是整行）", () => {
    const cs = createChangeSet();
    cs.setCell({ pkCols: PK, row: ROW, columns: COLUMNS, column: "n", value: 42 });
    const p = cs.pendingOf(PK, ROW, COLUMNS);
    assert.deepEqual(Object.keys(p), ["n"]);
  });
});
