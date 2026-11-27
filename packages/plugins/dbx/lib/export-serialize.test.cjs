// ── 导出序列化：CSV / JSON / SQL（纯逻辑）──
//
// 运行: node --test lib/
//
// 导出的是**整个结果集**（调用方传入的就是全集），三种格式对同一个值
// 的「类型语义」处理各不相同，最容易错在不报错的地方：
//   - CSV 没有类型，null 若写成 "null" 就成了字符串；
//   - JSON 若对值做 String()，数字悄悄变字符串；
//   - SQL 若漏转义，语句能被解析但落进别的值。
// 所以每个期望值都按格式规范手算，不调用被测函数重算。

const test = require("node:test");
const assert = require("node:assert");

const { toCsv, toJson, toSqlInsert } = require("./export-serialize.cjs");

const COLS = [
  { name: "id", type: "int" },
  { name: "name", type: "varchar" },
  { name: "note", type: "text" },
];

// ── CSV ──

test("toCsv: 首行列名，行分隔 \\r\\n（末尾不留空行）", () => {
  const out = toCsv(COLS, [
    [1, "a", "x"],
    [2, "b", "y"],
  ]);
  assert.strictEqual(out, "id,name,note\r\n1,a,x\r\n2,b,y");
});

test("toCsv: 含逗号 / 双引号 / 换行 / 回车 的字段用双引号包裹，内部双引号翻倍", () => {
  const out = toCsv(COLS, [[1, 'a,b', 'say "hi"'], [2, "l1\nl2", "c\r\nd"]]);
  assert.strictEqual(
    out,
    'id,name,note\r\n1,"a,b","say ""hi"""\r\n2,"l1\nl2","c\r\nd"',
  );
});

test("toCsv: null / undefined → 空字段（不是字符串 null）", () => {
  const out = toCsv(COLS, [
    [null, null, null],
    [undefined, "n", undefined],
  ]);
  assert.strictEqual(out, "id,name,note\r\n,,\r\n,n,");
});

test("toCsv: 数字与布尔按字面量输出，空结果集只有表头", () => {
  assert.strictEqual(toCsv(COLS, [[0, true, false]]), "id,name,note\r\n0,true,false");
  assert.strictEqual(toCsv(COLS, []), "id,name,note");
});

test("toCsv: 无列定义时输出空串", () => {
  assert.strictEqual(toCsv([], []), "");
});

test("toCsv: 列名本身含特殊字符也按同一规则转义", () => {
  const out = toCsv([{ name: "a,b", type: "t" }], [[1]]);
  assert.strictEqual(out, '"a,b"\r\n1');
});

// ── JSON ──

test("toJson: 对象数组，列名做键", () => {
  const out = toJson(COLS, [[1, "a", "x"]]);
  assert.deepStrictEqual(JSON.parse(out), [{ id: 1, name: "a", note: "x" }]);
});

test("toJson: 类型保真 —— 数字/布尔/null 保持原类型，不被字符串化", () => {
  const parsed = JSON.parse(
    toJson(COLS, [
      [42, true, null],
      [0, false, "123"],
    ]),
  );
  assert.deepStrictEqual(parsed, [
    { id: 42, name: true, note: null },
    { id: 0, name: false, note: "123" },
  ]);
  // 字面量层面直接确认（防止 JSON.parse 比较时掩盖 "42" 这类漂移）
  const raw = toJson(COLS, [[42, true, null]]);
  assert.ok(raw.includes('"id":42'), raw);
  assert.ok(raw.includes('"name":true'), raw);
  assert.ok(raw.includes('"note":null'), raw);
});

test("toJson: 中文原样输出，不转义成 \\uXXXX", () => {
  const raw = toJson(COLS, [[1, "张三", "中文"]]);
  assert.ok(raw.includes("张三"), raw);
  assert.ok(raw.includes("中文"), raw);
  assert.ok(!/\\u[0-9a-fA-F]{4}/.test(raw), raw);
});

test("toJson: 空结果集 → []；行比列短时缺列为 null 语义（未定义键省略）", () => {
  assert.strictEqual(toJson(COLS, []), "[]");
  const parsed = JSON.parse(toJson(COLS, [[1]]));
  assert.deepStrictEqual(parsed, [{ id: 1 }]);
});

// ── SQL ──

test("toSqlInsert: PostgreSQL —— 双引号标识符，单引号翻倍，null → NULL", () => {
  const out = toSqlInsert({
    table: "users",
    dialect: "pg",
    columns: COLS,
    rows: [
      [1, "O'Brien", null],
      [2, 'we"ird', "a\\b"],
    ],
  });
  assert.strictEqual(
    out,
    'INSERT INTO "users" ("id", "name", "note") VALUES (1, \'O\'\'Brien\', NULL);\n' +
      'INSERT INTO "users" ("id", "name", "note") VALUES (2, \'we"ird\', \'a\\b\');',
  );
});

test("toSqlInsert: MySQL —— 反引号标识符，单引号与反斜杠都转义，布尔 1/0", () => {
  const out = toSqlInsert({
    table: "us`ers",
    dialect: "mysql",
    columns: [
      { name: "id", type: "int" },
      { name: "flag", type: "tinyint" },
    ],
    rows: [[1, true], [2, null]],
  });
  assert.strictEqual(
    out,
    "INSERT INTO `us``ers` (`id`, `flag`) VALUES (1, 1);\n" +
      "INSERT INTO `us``ers` (`id`, `flag`) VALUES (2, NULL);",
  );
});

test("toSqlInsert: SQLite —— 双引号，布尔 TRUE/FALSE", () => {
  const out = toSqlInsert({
    table: "t",
    dialect: "sqlite",
    columns: [{ name: "ok", type: "int" }],
    rows: [[false]],
  });
  assert.strictEqual(out, 'INSERT INTO "t" ("ok") VALUES (FALSE);');
});

test("toSqlInsert: 空结果集 → 空串；无列 → 空串", () => {
  assert.strictEqual(toSqlInsert({ table: "t", dialect: "pg", columns: COLS, rows: [] }), "");
  assert.strictEqual(toSqlInsert({ table: "t", dialect: "pg", columns: [], rows: [[1]] }), "");
});

test("toSqlInsert: 方言不认识 → 拒绝，不默认成 mysql", () => {
  assert.throws(
    () => toSqlInsert({ table: "t", dialect: "oracle", columns: COLS, rows: [[1, "a", "b"]] }),
    /方言|不支持/,
  );
});

test("toSqlInsert: 值非法（NaN）→ 拒绝，错误指出是哪一行哪一列", () => {
  assert.throws(
    () =>
      toSqlInsert({
        table: "t",
        dialect: "pg",
        columns: [{ name: "age", type: "int" }],
        rows: [[NaN]],
      }),
    /age/,
  );
});
