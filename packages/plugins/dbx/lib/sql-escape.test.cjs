// ── SQL 字面量与标识符转义（纯逻辑）──
//
// 运行: node --test lib/
//
// ## 为什么这层值得单独钉死
//
// 面板「保存改动」会拼 UPDATE / INSERT 语句发给引擎。拼错一个引号：
//   - 轻则语法错（用户看到报错，可恢复）；
//   - 重则**悄悄改错数据**（字符串被截断、标识符指向别的列）——
//     这类错误不报错，只让数据慢慢漂，事后无法归因。
//
// 所有期望值都按 SQL 规范手算，不调用被测函数重算。

const test = require("node:test");
const assert = require("node:assert");

const {
  dialectOf,
  quoteIdent,
  sqlLiteral,
  buildChangeSql,
  MAX_CHANGES,
} = require("./sql-escape.cjs");

// ── 方言识别：不认识就返回 null，绝不靠猜 ──

test("dialectOf: 认得出 mysql / postgres / sqlite 及常见别名", () => {
  assert.strictEqual(dialectOf("mysql"), "mysql");
  assert.strictEqual(dialectOf("mariadb"), "mysql");
  assert.strictEqual(dialectOf("PostgreSQL"), "pg");
  assert.strictEqual(dialectOf("pg"), "pg");
  assert.strictEqual(dialectOf("SQLite"), "sqlite");
  assert.strictEqual(dialectOf("sqlite3"), "sqlite");
});

test("dialectOf: 未识别的类型（含空值、非字符串、redis/duckdb）→ null，不瞎猜", () => {
  for (const v of ["redis", "duckdb", "mongodb", "", "  ", null, undefined, 42, {}]) {
    assert.strictEqual(dialectOf(v), null, `dbType=${JSON.stringify(v)} 应返回 null`);
  }
});

// ── 标识符转义 ──

test("quoteIdent: MySQL 反引号翻倍；PG/SQLite 双引号翻倍", () => {
  assert.strictEqual(quoteIdent("user", "mysql"), "`user`");
  assert.strictEqual(quoteIdent("us`er", "mysql"), "`us``er`");
  assert.strictEqual(quoteIdent('we"ird', "pg"), '"we""ird"');
  assert.strictEqual(quoteIdent("user", "sqlite"), '"user"');
});

test("quoteIdent: 反引号列名进 PG 时原样保留（方言不同不算错，但也不能被当成引号）", () => {
  assert.strictEqual(quoteIdent("a`b", "pg"), '"a`b"');
  assert.strictEqual(quoteIdent('a"b', "mysql"), "`a\"b`");
});

test("quoteIdent: 空名 / 非字符串被拒绝", () => {
  assert.throws(() => quoteIdent("", "mysql"), /列名|标识符/);
  assert.throws(() => quoteIdent(null, "mysql"), /列名|标识符/);
});

// ── 字面量 ──

test("sqlLiteral: NULL 与字符串、数字、布尔、二进制", () => {
  assert.strictEqual(sqlLiteral(null, "mysql"), "NULL");
  assert.strictEqual(sqlLiteral(undefined, "mysql"), "NULL");
  assert.strictEqual(sqlLiteral("abc", "mysql"), "'abc'");
  assert.strictEqual(sqlLiteral(42, "mysql"), "42");
  assert.strictEqual(sqlLiteral(-3.5, "pg"), "-3.5");
  assert.strictEqual(sqlLiteral(true, "mysql"), "1");
  assert.strictEqual(sqlLiteral(false, "pg"), "FALSE");
  assert.strictEqual(sqlLiteral(Buffer.from("hi"), "pg"), "'\\x6869'");
});

test("sqlLiteral: 字符串里的单引号翻倍（三种方言都一样）", () => {
  assert.strictEqual(sqlLiteral("O'Brien", "mysql"), "'O''Brien'");
  assert.strictEqual(sqlLiteral("O'Brien", "pg"), "'O''Brien'");
  assert.strictEqual(sqlLiteral("O'Brien", "sqlite"), "'O''Brien'");
});

test("sqlLiteral: MySQL 反斜杠必须再转义一次（否则 \\' 会破坏引号边界）", () => {
  // MySQL 默认把反斜杠当转义符：'a\\' 是「a\」，裸拼接会吞掉收尾引号。
  assert.strictEqual(sqlLiteral("a\\b", "mysql"), "'a\\\\b'");
  assert.strictEqual(sqlLiteral("a\\'b", "mysql"), "'a\\\\''b'");
});

test("sqlLiteral: PG / SQLite 不转义反斜杠（标准字符串里 \\ 就是字面量）", () => {
  assert.strictEqual(sqlLiteral("a\\b", "pg"), "'a\\b'");
  assert.strictEqual(sqlLiteral("a\\b", "sqlite"), "'a\\b'");
});

test("sqlLiteral: 换行与其它控制字符原样保留在引号内", () => {
  assert.strictEqual(sqlLiteral("line1\nline2", "mysql"), "'line1\nline2'");
  assert.strictEqual(sqlLiteral("a\r\nb", "pg"), "'a\r\nb'");
});

test("sqlLiteral: NaN / Infinity / 非有限数被拒绝", () => {
  for (const v of [NaN, Infinity, -Infinity]) {
    assert.throws(() => sqlLiteral(v, "pg"), /数值|有限|数字/, `${v} 应被拒绝`);
  }
});

test("sqlLiteral: 不认识的对象被拒绝，不 toString 成 '[object Object]'", () => {
  assert.throws(() => sqlLiteral({}, "pg"), /不支持|类型/);
  assert.throws(() => sqlLiteral([1, 2], "pg"), /不支持|类型/);
});

// ── buildChangeSql ──

const T = { table: "users", pk: ["id"] };

test("buildChangeSql: 单行多列 → 一条 UPDATE，pk 进 WHERE", () => {
  const { statements } = buildChangeSql({
    ...T,
    dialect: "mysql",
    changes: [{ pk: { id: 7 }, set: { name: "Bob", age: 30 } }],
  });
  assert.deepStrictEqual(statements, [
    "UPDATE `users` SET `name` = 'Bob', `age` = 30 WHERE `id` = 7",
  ]);
});

test("buildChangeSql: 同一值里既含单引号又含反斜杠（MySQL 对抗用例）", () => {
  const { statements } = buildChangeSql({
    ...T,
    dialect: "mysql",
    changes: [{ pk: { id: 1 }, set: { note: "it's a \\ back" } }],
  });
  assert.deepStrictEqual(statements, [
    "UPDATE `users` SET `note` = 'it''s a \\\\ back' WHERE `id` = 1",
  ]);
});

test("buildChangeSql: 表名/列名含引号字符，所有出现处都翻倍", () => {
  const { statements } = buildChangeSql({
    table: "we`ird",
    dialect: "mysql",
    pk: ["i`d"],
    changes: [{ pk: { "i`d": 1 }, set: { "c`ol": "x" } }],
  });
  assert.deepStrictEqual(statements, [
    "UPDATE `we``ird` SET `c``ol` = 'x' WHERE `i``d` = 1",
  ]);
});

test("buildChangeSql: 复合主键 → WHERE 用 AND 连起来", () => {
  const { statements } = buildChangeSql({
    table: "t",
    dialect: "pg",
    pk: ["a", "b"],
    changes: [{ pk: { a: 1, b: "x" }, set: { v: 2 } }],
  });
  assert.deepStrictEqual(statements, [
    'UPDATE "t" SET "v" = 2 WHERE "a" = 1 AND "b" = \'x\'',
  ]);
});

test("buildChangeSql: 多行改动 → 每条一行语句，顺序保持", () => {
  const { statements } = buildChangeSql({
    ...T,
    dialect: "sqlite",
    changes: [
      { pk: { id: 1 }, set: { name: "a" } },
      { pk: { id: 2 }, set: { name: "b" } },
    ],
  });
  assert.deepStrictEqual(statements, [
    'UPDATE "users" SET "name" = \'a\' WHERE "id" = 1',
    'UPDATE "users" SET "name" = \'b\' WHERE "id" = 2',
  ]);
});

test("buildChangeSql: 主键缺失 → 拒绝（否则 WHERE 会退化成全表更新）", () => {
  assert.throws(
    () => buildChangeSql({ ...T, dialect: "mysql", changes: [{ pk: {}, set: { name: "x" } }] }),
    /主键/,
  );
  assert.throws(
    () => buildChangeSql({ ...T, dialect: "mysql", changes: [{ pk: { id: null }, set: { name: "x" } }] }),
    /主键/,
  );
  assert.throws(
    () => buildChangeSql({ table: "users", pk: [], dialect: "mysql", changes: [{ pk: {}, set: { a: 1 } }] }),
    /主键/,
  );
});

test("buildChangeSql: 主键只给了一部分（复合主键少列）→ 拒绝", () => {
  assert.throws(
    () => buildChangeSql({
      table: "t", dialect: "pg", pk: ["a", "b"],
      changes: [{ pk: { a: 1 }, set: { v: 2 } }],
    }),
    /主键/,
  );
});

test("buildChangeSql: set 为空 → 拒绝（生成不出合法 UPDATE）", () => {
  assert.throws(
    () => buildChangeSql({ ...T, dialect: "pg", changes: [{ pk: { id: 1 }, set: {} }] }),
    /改|列/,
  );
});

test("buildChangeSql: changes 为空或超上限 → 拒绝", () => {
  assert.throws(() => buildChangeSql({ ...T, dialect: "pg", changes: [] }), /改动/);
  const tooMany = Array.from({ length: MAX_CHANGES + 1 }, (_, i) => ({ pk: { id: i }, set: { v: i } }));
  assert.throws(() => buildChangeSql({ ...T, dialect: "pg", changes: tooMany }), /上限|条|超/);
  // 恰好上限放行
  const ok = Array.from({ length: MAX_CHANGES }, (_, i) => ({ pk: { id: i }, set: { v: i } }));
  assert.strictEqual(buildChangeSql({ ...T, dialect: "pg", changes: ok }).statements.length, MAX_CHANGES);
});

test("buildChangeSql: 值非法（NaN）→ 拒绝，且错误消息指出是哪一行哪一列", () => {
  assert.throws(
    () => buildChangeSql({ ...T, dialect: "pg", changes: [{ pk: { id: 1 }, set: { age: NaN } }] }),
    /age/,
  );
});

test("buildChangeSql: 方言不认识 → 拒绝，不默认成 mysql 去拼", () => {
  assert.throws(
    () => buildChangeSql({ table: "t", dialect: null, pk: ["id"], changes: [{ pk: { id: 1 }, set: { v: 1 } }] }),
    /方言|不支持/,
  );
});
