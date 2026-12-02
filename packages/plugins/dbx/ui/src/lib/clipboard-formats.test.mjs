// 运行: cd packages/plugins/dbx/ui && node --test src/lib/clipboard-formats.test.mjs
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  csvField,
  toCsv,
  toPlainValue,
  toJson,
  toMarkdown,
  toSqlInsert,
  toSqlUpdate,
  toSqlWhere,
  toSqlIn,
} from "./clipboard-formats.cjs";

const COLUMNS = [{ name: "id" }, { name: "name" }, { name: "note" }];
const PK = ["id"];
const ROWS = [
  [1, "alice", "hello, world"],
  [2, "bob", 'say "hi"'],
];
const TABLE = "users";

describe("csvField", () => {
  test("含逗号要包裹", () => {
    assert.equal(csvField("a,b"), '"a,b"');
  });

  test("含双引号要包裹且内部翻倍", () => {
    assert.equal(csvField('say "hi"'), '"say ""hi"""');
  });

  test("含换行要包裹", () => {
    assert.equal(csvField("line1\nline2"), '"line1\nline2"');
  });

  test("null 输出空字符串（不是字面量 null）", () => {
    assert.equal(csvField(null), "");
    assert.equal(csvField(undefined), "");
  });

  test("普通值不加引号", () => {
    assert.equal(csvField("plain"), "plain");
    assert.equal(csvField(42), "42");
  });
});

describe("toCsv", () => {
  test("首行是列名，行分隔用 CRLF", () => {
    const out = toCsv(COLUMNS, [[1, "a", "b"]]);
    assert.equal(out, "id,name,note\r\n1,a,b");
  });

  test("多行用 CRLF 分隔", () => {
    const out = toCsv([{ name: "a" }], [[1], [2]]);
    assert.ok(out.includes("\r\n"), "必须用 CRLF 而不是 \\n");
    assert.equal(out.split("\r\n").length, 3, "表头 + 两行");
  });

  test("含逗号的值被正确包裹", () => {
    const out = toCsv(COLUMNS, ROWS);
    assert.ok(out.includes('"hello, world"'));
  });
});

describe("toPlainValue", () => {
  test("单值不加引号", () => {
    assert.equal(toPlainValue("hello"), "hello");
    assert.equal(toPlainValue(42), "42");
  });

  test("null 输出空字符串", () => {
    assert.equal(toPlainValue(null), "");
  });

  test("对象转 JSON", () => {
    assert.equal(toPlainValue({ a: 1 }), '{"a":1}');
  });
});

describe("toJson", () => {
  test("类型保真：数字仍是数字，null 仍是 null", () => {
    const out = JSON.parse(toJson(COLUMNS, [[1, "a", null]]));
    assert.equal(out[0].id, 1);
    assert.equal(out[0].note, null);
    assert.equal(typeof out[0].id, "number");
  });

  test("中文不被转义", () => {
    const out = toJson([{ name: "n" }], [["中文"]]);
    assert.ok(out.includes("中文"), "不该出现 \\u4e2d 这类转义");
  });
});

describe("toMarkdown", () => {
  test("基础表：表头 + 分隔行 + 数据行", () => {
    const out = toMarkdown([{ name: "id" }, { name: "name" }], [[1, "alice"], [2, "bob"]]);
    assert.equal(
      out,
      "| id | name |\n| --- | --- |\n| 1 | alice |\n| 2 | bob |",
    );
  });

  test("`|` 被转义成 `\\|`，不撑破表格", () => {
    const out = toMarkdown([{ name: "a" }], [["x | y"]]);
    assert.equal(out, "| a |\n| --- |\n| x \\| y |");
  });

  test("换行（CRLF / LF / CR）变成 <br>", () => {
    const out = toMarkdown([{ name: "a" }], [["l1\r\nl2"], ["l3\nl4"], ["l5\rl6"]]);
    assert.equal(out, "| a |\n| --- |\n| l1<br>l2 |\n| l3<br>l4 |\n| l5<br>l6 |");
  });

  test("null / undefined 输出空串（不是字面量 null）", () => {
    const out = toMarkdown([{ name: "a" }, { name: "b" }], [[null, undefined]]);
    assert.equal(out, "| a | b |\n| --- | --- |\n|  |  |");
  });

  test("空 columns → 空串", () => {
    assert.equal(toMarkdown([], []), "");
    assert.equal(toMarkdown([], [[1, 2]]), "");
  });

  test("单列", () => {
    const out = toMarkdown([{ name: "唯一" }], [["v"]]);
    assert.equal(out, "| 唯一 |\n| --- |\n| v |");
  });

  test("中文原样（不转义、不编码）", () => {
    const out = toMarkdown([{ name: "姓名" }], [["张三"]]);
    assert.equal(out, "| 姓名 |\n| --- |\n| 张三 |");
  });
});

describe("toSqlInsert", () => {
  test("单行生成一条 INSERT", () => {
    const out = toSqlInsert({ table: TABLE, dialect: "sqlite", columns: COLUMNS, rows: [ROWS[0]] });
    assert.equal(out, 'INSERT INTO "users" ("id", "name", "note") VALUES (1, \'alice\', \'hello, world\');');
  });

  test("多行生成多值 INSERT（不是多条语句）", () => {
    const out = toSqlInsert({ table: TABLE, dialect: "sqlite", columns: COLUMNS, rows: ROWS });
    assert.equal((out.match(/INSERT INTO/g) || []).length, 1, "只应有一条 INSERT");
    assert.ok(out.includes("'),\n  ("));
  });

  test("MySQL 方言用反引号", () => {
    const out = toSqlInsert({ table: TABLE, dialect: "mysql", columns: [{ name: "id" }], rows: [[1]] });
    assert.equal(out, "INSERT INTO `users` (`id`) VALUES (1);");
  });

  test("null 输出 NULL", () => {
    const out = toSqlInsert({ table: TABLE, dialect: "sqlite", columns: [{ name: "a" }], rows: [[null]] });
    assert.ok(out.includes("NULL"), "null 应输出 SQL 的 NULL 而不是字符串");
  });

  test("含单引号的值被正确转义", () => {
    const out = toSqlInsert({ table: TABLE, dialect: "sqlite", columns: [{ name: "a" }], rows: [["it's"]] });
    assert.ok(out.includes("'it''s'"), "单引号要翻倍");
  });
});

describe("toSqlUpdate", () => {
  test("生成带主键条件的 UPDATE", () => {
    const out = toSqlUpdate({ table: TABLE, dialect: "sqlite", pkCols: PK, columns: COLUMNS, rows: [ROWS[0]] });
    assert.equal(
      out,
      'UPDATE "users" SET "name" = \'alice\', "note" = \'hello, world\' WHERE "id" = 1;',
    );
  });

  test("多行生成多条 UPDATE", () => {
    const out = toSqlUpdate({ table: TABLE, dialect: "sqlite", pkCols: PK, columns: COLUMNS, rows: ROWS });
    assert.equal((out.match(/UPDATE/g) || []).length, 2);
  });

  test("没有主键 → 抛错（不是生成无 WHERE 的 UPDATE）", () => {
    assert.throws(
      () => toSqlUpdate({ table: TABLE, dialect: "sqlite", pkCols: [], columns: COLUMNS, rows: [ROWS[0]] }),
      /没有主键/,
    );
  });

  test("主键列不在结果里 → 抛错", () => {
    assert.throws(
      () => toSqlUpdate({ table: TABLE, dialect: "sqlite", pkCols: ["nope"], columns: COLUMNS, rows: [ROWS[0]] }),
      /不在结果里/,
    );
  });
});

describe("toSqlWhere", () => {
  test("单行生成一个括号条件", () => {
    const out = toSqlWhere({ dialect: "sqlite", pkCols: PK, columns: COLUMNS, rows: [ROWS[0]] });
    assert.equal(out, '("id" = 1)');
  });

  test("多行用 OR 连接", () => {
    const out = toSqlWhere({ dialect: "sqlite", pkCols: PK, columns: COLUMNS, rows: ROWS });
    assert.ok(out.includes("\nOR "));
  });
});

describe("toSqlIn", () => {
  test("单主键生成 IN", () => {
    const out = toSqlIn({ dialect: "sqlite", pkCols: PK, columns: COLUMNS, rows: ROWS });
    assert.equal(out, '"id" IN (1, 2)');
  });

  test("复合主键退化成 OR 形式", () => {
    const cols = [{ name: "a" }, { name: "b" }];
    const out = toSqlIn({ dialect: "sqlite", pkCols: ["a", "b"], columns: cols, rows: [[1, 2]] });
    assert.ok(out.includes("AND"), "复合主键应用 AND 拼列，不是 IN");
  });
});
