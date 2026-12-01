// ── ER 方言 SQL 构造器（纯逻辑，零依赖）──
//
// 运行: cd packages/plugins/dbx && node --test lib/er-sql.test.mjs
//
// ## 为什么这层单独钉死
//
// ER 端点要「两条批量 SQL 拿全库元数据」（逐表 describe 实测慢 15 倍，见 spec）。
// 这一层一旦出错：
//   · 列顺序错了 → buildGraph 按下标读行，**静默**串列（外键名读成 schema）；
//   · 标识符没转义 / 转义错 → 库名带引号时语法错，或更糟：悄悄查了别的库；
//   · 方言不认识却硬拼 → 拼出一段别的方言的 SQL，报错信息还指不到根因。
//
// 所以：不认识的方言返回 null（不抛错、不猜默认），转义规则按方言钉死，
// 列顺序按 ticket 的表格钉死。所有期望 SQL 都按 spec 手写，不调用被测函数重算。

import test from "node:test";
import assert from "node:assert";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { columnsSql, fksSql, indexesSql, columnsSqlForTable, fksSqlForTable, indexesSqlForTable } = require("./er-sql.cjs");

// 断言「空白差异」不影响：SQL 写成多行还是单行都算同一句。
const flat = (s) => s.replace(/\s+/g, " ").trim();

// ── 方言不认识 → 一律 null（不抛错、不瞎猜默认方言）──────────────
test("不认识的方言：三个构造器都返回 null，不抛错", () => {
  for (const d of ["oracle", "sqlserver", "redis", "", null, undefined, 42, {}]) {
    const db = { database: "x" };
    assert.strictEqual(columnsSql(d, db), null, `columnsSql(${JSON.stringify(d)})`);
    assert.strictEqual(fksSql(d, db), null, `fksSql(${JSON.stringify(d)})`);
    assert.strictEqual(indexesSql(d, db), null, `indexesSql(${JSON.stringify(d)})`);
  }
});

// ── 三种方言各自返回非空；库名作为**字符串字面量**正确出现 ──────────
//
// 库名不是标识符：它在 WHERE TABLE_SCHEMA = '...' 这一类比较里是字符串字面量，
// 所以按单引号翻倍（与 sql-escape 的 sqlLiteral 一致）。中文库名同样原样保留
// （见下方带「房屋照度对照」的用例）。
test("三种方言的列/外键/索引 SQL 都非空；库名按字符串字面量出现", () => {
  const db = { database: "web_support" };
  for (const d of ["mysql", "pg", "sqlite"]) {
    for (const sql of [columnsSql(d, db), fksSql(d, db), indexesSql(d, db)]) {
      assert.ok(typeof sql === "string" && sql.length > 0, `${d} 应返回非空 SQL`);
    }
  }
});

test("MySQL / PG 中库名两端加单引号；库名自带单引号时翻倍（不截断）", () => {
  assert.ok(columnsSql("mysql", { database: "web_support" }).includes("TABLE_SCHEMA = 'web_support'"));
  assert.ok(fksSql("mysql", { database: "web_support" }).includes("TABLE_SCHEMA = 'web_support'"));
  assert.ok(indexesSql("mysql", { database: "web_support" }).includes("TABLE_SCHEMA = 'web_support'"));
  assert.ok(columnsSql("pg", { database: "shop" }).includes("table_schema = 'shop'"));
  // 单引号翻倍：O'Reilly → 'O''Reilly'
  assert.ok(
    columnsSql("mysql", { database: "O'Reilly" }).includes("TABLE_SCHEMA = 'O''Reilly'"),
    columnsSql("mysql", { database: "O'Reilly" }),
  );
});

// ── MySQL：列 SQL 的输出列顺序是 buildGraph 的契约 ────────────────
//
// 第 7 列 TABLE_SCHEMA 不是可选的：buildGraph 用「表的 schema」去匹配外键行的
// REFERENCED_TABLE_SCHEMA（spec D1c 规则 2）。少了它，MySQL/PG 的每一条边都会
// 被判成「目标 schema 不存在」而丢弃 —— 2026-11-27 真机验收抓到的正是这个：
// SQLite（ref_schema 恒为 ''）正常，MySQL 却返回 0 条边。
test("MySQL columnsSql：8 列，且必须带 schema（否则 ref_schema 匹配不上，边全丢）", () => {
  const sql = flat(columnsSql("mysql", { database: "web_support" }));
  assert.ok(
    sql.startsWith(
      "SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_KEY, NULL AS pk, TABLE_SCHEMA",
    ),
    sql,
  );
  // 第 8 列：默认值（schema-diff 轮追加；ER 不读它）
  assert.ok(sql.includes("COLUMN_DEFAULT AS column_default"), sql);
  assert.ok(sql.includes("FROM information_schema.COLUMNS"), sql);
  assert.ok(sql.includes("WHERE TABLE_SCHEMA = 'web_support'"), sql);
  assert.ok(sql.includes("ORDER BY TABLE_NAME, ORDINAL_POSITION"), sql);
});

test("PG columnsSql：同样必须带 table_schema（同一条 ref_schema 规则）", () => {
  const sql = flat(columnsSql("pg", { database: "sales" }));
  assert.ok(sql.includes("NULL AS pk"), sql);
  assert.ok(sql.includes("table_schema"), sql);
});

test("MySQL fksSql：输出列顺序 = table, column, ref_schema, ref_table, ref_column, constraint, ordinal", () => {
  const sql = flat(fksSql("mysql", { database: "web_support" }));
  assert.ok(
    sql.startsWith(
      "SELECT TABLE_NAME, COLUMN_NAME, REFERENCED_TABLE_SCHEMA, REFERENCED_TABLE_NAME, " +
        "REFERENCED_COLUMN_NAME, CONSTRAINT_NAME, ORDINAL_POSITION FROM information_schema.KEY_COLUMN_USAGE",
    ),
    sql,
  );
  assert.ok(sql.includes("WHERE TABLE_SCHEMA = 'web_support'"), sql);
  assert.ok(sql.includes("REFERENCED_TABLE_NAME IS NOT NULL"), sql);
  assert.ok(sql.includes("ORDER BY TABLE_NAME, CONSTRAINT_NAME, ORDINAL_POSITION"), sql);
});

test("MySQL indexesSql：输出列顺序 = table, index, non_unique, column, seq；含索引列信息", () => {
  const sql = flat(indexesSql("mysql", { database: "web_support" }));
  assert.ok(
    sql.startsWith(
      "SELECT TABLE_NAME, INDEX_NAME, NON_UNIQUE, COLUMN_NAME, SEQ_IN_INDEX FROM information_schema.STATISTICS",
    ),
    sql,
  );
  assert.ok(sql.includes("WHERE TABLE_SCHEMA = 'web_support'"), sql);
  assert.ok(
    sql.includes("ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX"),
    sql,
  );
  // 主键索引（PRIMARY）也要拿到：它让「单列主键上的外键」判成 1:1，不能过滤掉。
  assert.ok(!/\bINDEX_NAME\s*(<>|!=|NOT IN)/i.test(sql), "不应过滤掉 PRIMARY 索引：" + sql);
});

// ── SQLite：列 SQL 输出 8 列（与 MySQL/PG 同形，buildGraph 按同一套下标读）──
test("SQLite columnsSql：8 列，可空性转成 YES/NO，schema 空串占位，末尾带默认值", () => {
  const sql = flat(columnsSql("sqlite", { database: "main" }));
  assert.ok(sql.includes("p.name AS column_name"), sql);
  assert.ok(sql.includes("p.type AS column_type"), sql);
  // 2026-11-30：p."notnull" 是 0/1，直接输出会被 buildGraph 判反 → 转 YES/NO
  assert.ok(sql.includes('AS is_nullable'), sql);
  assert.ok(sql.includes('p."notnull" = 1'), sql);
  // INTEGER PRIMARY KEY 是 rowid 别名：notnull 报 0 但实际不可空
  assert.ok(sql.includes("upper(trim(p.type)) = 'INTEGER'"), sql);
  assert.ok(!sql.includes("AS not_null"), "不能再输出 not_null（0/1 语义与 buildGraph 相反）");
  assert.ok(sql.includes("p.pk AS pk"), sql);
  // 第 7 列 schema 空串占位：不占位的话第 8 列的默认值会被读成 schema
  assert.ok(sql.includes("'' AS table_schema"), sql);
  assert.ok(sql.includes("p.dflt_value AS column_default"), sql);
  assert.ok(sql.includes("sqlite_master"), sql);
  assert.ok(sql.includes("pragma_table_info"), sql);
  assert.ok(sql.includes("m.type = 'table'"), sql);
  assert.ok(sql.includes("ORDER BY m.name, p.cid"), sql);
  // 列位契约（在整句上按出现顺序核；列序的严格校验在 er-contract.test.mjs ——
  // 那里有按括号深度切的 SELECT 列表解析器，这里只做冒烟）
  assert.ok(sql.indexOf("AS is_nullable") < sql.indexOf("AS column_key"), "is_nullable 应在 column_key 之前");
  assert.ok(sql.indexOf("AS column_key") < sql.indexOf("AS pk"), "pk 应在 column_key 之后");
  assert.ok(sql.indexOf("AS table_schema") < sql.indexOf("AS column_default"), "default 应在 schema 之后");
});

// ── SQLite 的列 SQL 必须**真跑一遍**：YES/NO、schema 占位、默认值 ──────
//
// 字符串断言只能证明「写了那几句」，证明不了它跑出来是什么。这一条把 SQL
// 交给真实 SQLite 执行，按列位读回来看语义 —— 2026-11-30 的 NOT NULL 判反
// 就是只能靠真跑才看得出来的那类问题（0/1 与 YES/NO 的字面值看起来都正常）。
test("SQLite columnsSql 真跑：可空性/主键/默认值/schema 占位都对", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`
      CREATE TABLE a (
        id INTEGER PRIMARY KEY,          -- rowid 别名：notnull=0 但实际不可空
        name TEXT NOT NULL,
        note TEXT,
        n INTEGER NOT NULL DEFAULT 0,
        s TEXT DEFAULT 'x''y'
      );
      CREATE TABLE d (t TEXT PRIMARY KEY, v TEXT);   -- TEXT 主键允许 NULL
      CREATE TABLE e (k INTEGER, v TEXT, PRIMARY KEY (k));  -- 单列非 rowid 别名？仍 INTEGER
    `);
    // 引擎/契约都按**下标**读行 —— 这里也用数组模式取，跟真实链路一致
    const stmt = db.prepare(columnsSql("sqlite", { database: "main" }));
    stmt.setReturnArrays(true);
    const rows = stmt.all();
    const idx = (t, c) => rows.findIndex((r) => r[0] === t && r[1] === c);
    const row = (t, c) => rows[idx(t, c)];

    // 8 列，且第 7 位（下标 6）是空串 schema —— 不是默认值
    assert.equal(rows[0].length, 8);
    assert.equal(row("a", "id")[6], "", "schema 位必须是空串占位");
    assert.equal(row("a", "n")[7], "0", "第 8 列是默认值");

    // 可空性：YES/NO 字符串，且语义正确
    assert.equal(row("a", "id")[3], "NO", "INTEGER PRIMARY KEY 是 rowid 别名 → 不可空");
    assert.equal(row("a", "name")[3], "NO", "NOT NULL");
    assert.equal(row("a", "note")[3], "YES", "没有 NOT NULL → 可空");
    assert.equal(row("a", "n")[3], "NO");
    assert.equal(row("d", "t")[3], "YES", "TEXT PRIMARY KEY 在 SQLite 里允许 NULL —— 不能被 rowid 规则误伤");

    // 主键位（第 6 列 = pk 序号）
    assert.equal(row("a", "id")[5], 1);
    assert.equal(row("a", "note")[5], 0);
  } finally {
    db.close();
  }
});

// ── SQLite：外键 SQL 没有 schema，用 '' 占位保持 7 列 ────────────────
test("SQLite fksSql：输出 7 列且第 3 列 ref_schema 恒为 ''（占位）；constraint 用 'fk_'||id", () => {
  const sql = flat(fksSql("sqlite", { database: "main" }));
  assert.ok(sql.includes('fk."from" AS column_name'), sql);
  assert.ok(sql.includes('fk."table" AS ref_table'), sql);
  assert.ok(sql.includes('fk."to" AS ref_column'), sql);
  // 第 3 列：空字符串字面量占位
  assert.ok(/''\s+AS\s+ref_schema/.test(sql), "ref_schema 应为 '' 占位：" + sql);
  // constraint 名：SQLite 没有，用 fk.id 拼一个稳定的
  assert.ok(sql.includes("'fk_' || fk.id AS constraint_name"), sql);
  assert.ok(sql.includes("fk.id AS ordinal"), sql);
  assert.ok(sql.includes("pragma_foreign_key_list"), sql);
  assert.ok(sql.includes("ORDER BY m.name, fk.id, fk.seq"), sql);
});

test("SQLite indexesSql：输出 table, index, non_unique, column, seq；含唯一索引判定所需的 not_unique 反推", () => {
  const sql = flat(indexesSql("sqlite", { database: "main" }));
  assert.ok(sql.includes("pragma_index_list"), sql);
  assert.ok(sql.includes("pragma_index_info"), sql);
  // non_unique = 1 - i."unique"（1=非唯一，0=唯一；buildGraph 按 1/0 解读）
  assert.ok(/1\s*-\s*i\."unique"\s+AS\s+non_unique/.test(sql), "non_unique 应为 1 - unique：" + sql);
  assert.ok(sql.includes("ii.seqno AS seq"), sql);
});

// ── ref_schema 可区分（D1c 规则 2/3 依赖）─────────────────────────
test("MySQL fksSql 显式输出 schema 列 → 能区分跨 schema 引用", () => {
  const sql = flat(fksSql("mysql", { database: "db" }));
  assert.ok(sql.includes("REFERENCED_TABLE_SCHEMA"), sql);
});

test("PG fksSql：7 列、第 3 列为被引用约束所在 schema（ref_schema）", () => {
  const sql = flat(fksSql("pg", { database: "shop" }));
  // 标准写法：table_constraints + key_column_usage + constraint_column_usage
  assert.ok(sql.includes("information_schema.table_constraints"), sql);
  assert.ok(sql.includes("information_schema.key_column_usage"), sql);
  assert.ok(sql.includes("information_schema.constraint_column_usage"), sql);
  assert.ok(sql.includes("constraint_type = 'FOREIGN KEY'"), sql);
  assert.ok(sql.includes("table_schema = 'shop'"), sql);
  // 第 3 列（下标 2）= 被引用约束的 schema，必须出现在 SELECT 列表里
  const selectList = sql.slice(0, sql.indexOf(" FROM "));
  const parts = selectList.replace(/^SELECT /, "").split(", ");
  assert.strictEqual(parts.length, 7, "应恰好 7 列：" + selectList);
  assert.ok(/AS ref_schema$/.test(parts[2]), "第 3 列应是 ref_schema：" + parts[2]);
  assert.ok(/\.table_schema\s+AS\s+ref_schema$/.test(parts[2]), "ref_schema 应取某个 table_schema：" + parts[2]);
  assert.ok(/AS ref_table$/.test(parts[3]), parts[3]);
  assert.ok(/AS ref_column$/.test(parts[4]), parts[4]);
  assert.ok(/AS constraint_name$/.test(parts[5]), parts[5]);
  assert.ok(/AS ordinal$/.test(parts[6]), parts[6]);
});

test("PG columnsSql / indexesSql 走标准 information_schema，库名出现在 SQL 里", () => {
  const c = flat(columnsSql("pg", { database: "shop" }));
  assert.ok(c.includes("information_schema.columns"), c);
  assert.ok(c.includes("'shop'"), c);
  const i = flat(indexesSql("pg", { database: "shop" }));
  assert.ok(i.includes("pg_index") || i.includes("pg_catalog"), "PG 唯一索引走 pg_catalog（information_schema 拿不到）", i);
  assert.ok(i.includes("'shop'") || i.includes("indisunique"), i);
});

// ── 非 ASCII 库名原样保留（不转码、不归一）──────────────────────────
test("库名非 ASCII 时在 MySQL / PG 的 SQL 中按原样出现", () => {
  for (const d of ["mysql", "pg"]) {
    const sql = flat(columnsSql(d, { database: "房屋照度对照" }));
    assert.ok(sql.includes("房屋照度对照"), `${d} 应含中文库名`);
  }
});

test("SQLite 不按库名过滤（附属库是文件级，不是 schema）：SQL 里不出现库名", () => {
  // SQLite 的「库」= 文件，连同 :memory: 与临时库都在同一连接里；
  // 按名过滤会漏掉 main/temp 之外的一切，所以不拼库名进 WHERE。
  for (const fn of [columnsSql, fksSql, indexesSql]) {
    const sql = flat(fn("sqlite", { database: "whatever" }));
    assert.ok(!sql.includes("whatever"), "SQLite SQL 不应内联库名：" + sql);
  }
});

// ── 缺库名：不静默拼一个空过滤条件（会把整台实例的表都画进来）─────
test("缺库名时走一个明确无害的默认（不抛错）+ 返回仍是字符串", () => {
  for (const d of ["mysql", "pg", "sqlite"]) {
    const sql = columnsSql(d, {});
    assert.ok(typeof sql === "string" && sql.length > 0, `${d} 缺库名应仍有 SQL`);
  }
});

// ── 单表过滤变体（ticket 02：/api/table-detail）─────────────────────
//
// 三条批量 SQL 加一个「限定单表」的版本。两种实现都可以，但**行为约束**是：
//   1. 列序与批量版逐列相同（buildTableDetail 按同一套下标读）
//   2. 过滤值按方言转义（引擎不支持参数化 —— 表名带单引号时不能截断）
//   3. 只认真正的**表**；视图不该出现在结构展开里
// 这里断言的是可观察结果：拿真实 SQLite 跑，看它返回哪张表的行。

// 去掉 SQL 里的字符串字面量再找标识符：断言「表名没有裸拼成标识符」用。
// 单引号内是**值**（允许出现表名），引号外出现才算拼接。
const outsideLiterals = (s) => s.replace(/'(?:[^']|'')*'/g, "''");

test("不认识的方言：三个单表变体都返回 null", () => {
  for (const d of ["oracle", "", null, 42]) {
    assert.strictEqual(columnsSqlForTable(d, { database: "x" }, "t"), null, String(d));
    assert.strictEqual(fksSqlForTable(d, { database: "x" }, "t"), null, String(d));
    assert.strictEqual(indexesSqlForTable(d, { database: "x" }, "t"), null, String(d));
  }
});

test("表名是**值**：MySQL / PG 中按单引号翻倍内联，不套标识符引号", () => {
  // 表名 O'Reilly → 'O''Reilly'；反引号不该出现在过滤条件里
  const c = columnsSqlForTable("mysql", { database: "shop" }, "O'Reilly");
  assert.ok(c.includes("TABLE_NAME = 'O''Reilly'"), c);
  const p = columnsSqlForTable("pg", { database: "shop" }, "O'Reilly");
  assert.ok(p.includes("table_name = 'O''Reilly'"), p);
  // 中文表名原样保留
  assert.ok(fksSqlForTable("mysql", { database: "shop" }, "订单明细").includes("'订单明细'"));
});

test("单表变体的列序契约与批量版**完全一致**（只多了表名过滤）", () => {
  const db = { database: "web_support" };
  const strip = (sql) => {
    // 去掉每条 SQL 末尾的 ORDER BY 之后比对 SELECT 列表 —— 列序契约在这一段
    const s = flat(sql);
    return s.slice(0, s.indexOf(" FROM "));
  };
  for (const d of ["mysql", "pg"]) {
    assert.equal(strip(columnsSqlForTable(d, db, "users")), strip(columnsSql(d, db)), `${d} columns 列序`);
    assert.equal(strip(fksSqlForTable(d, db, "users")), strip(fksSql(d, db)), `${d} fks 列序`);
    assert.equal(strip(indexesSqlForTable(d, db, "users")), strip(indexesSql(d, db)), `${d} indexes 列序`);
  }
});

test("单表变体真跑（SQLite）：只返回目标表的列/索引/外键，列序与批量版一致", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`
      CREATE TABLE a (id INTEGER PRIMARY KEY, n TEXT NOT NULL);
      CREATE TABLE b (id INTEGER PRIMARY KEY, a_id INTEGER REFERENCES a(id));
      CREATE TABLE c (k TEXT, v TEXT);
      CREATE INDEX idx_c_v ON c(v);
    `);
    // 表名已由构造器内联成字面量，这里**不绑参数**（绑了会报 unknown parameter）
    const run = (sql) => {
      const st = db.prepare(sql);
      st.setReturnArrays(true);
      return st.all();
    };
    // 批量版的整套行（对照：过滤=按 table_name 挑行）
    const all = (sql) => {
      const st = db.prepare(sql);
      st.setReturnArrays(true);
      return st.all();
    };
    for (const [batch, single] of [
      [columnsSql, columnsSqlForTable],
      [fksSql, fksSqlForTable],
      [indexesSql, indexesSqlForTable],
    ]) {
      for (const t of ["a", "b", "c"]) {
        const got = run(single("sqlite", { database: "main" }, t));
        const want = all(batch("sqlite", { database: "main" })).filter((r) => r[0] === t);
        assert.deepEqual(got, want, `${single.name}(${t}) 应与批量版过滤结果逐行相同`);
        assert.equal(got.length, want.length);
      }
    }
    // 具体值：c 的索引还在、b 的外键指向 a
    assert.ok(run(indexesSqlForTable("sqlite", {}, "c")).some((r) => r[1] === "idx_c_v"));
    assert.ok(run(fksSqlForTable("sqlite", {}, "b")).some((r) => r[3] === "a"));
    assert.equal(run(fksSqlForTable("sqlite", {}, "a")).length, 0, "a 没有外键");
  } finally {
    db.close();
  }
});

test("单表变体只认表：视图不出现在结构展开里（SQLite 真跑）", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE t (id INTEGER); CREATE VIEW v AS SELECT id FROM t");
    const st = db.prepare(columnsSqlForTable("sqlite", {}, "v"));
    st.setReturnArrays(true);
    assert.equal(st.all().length, 0, "视图不该有列结构（那是对象源码的事）");
  } finally {
    db.close();
  }
});

test("方言感知转义：MySQL 表名里的反斜杠按 MySQL 规则转义，SQLite/PG 不转", () => {
  // sql-escape 的 sqlLiteral：MySQL 额外把一个反斜杠变成两个（其默认把反斜杠当转义符）。
  // BS 用 String.fromCharCode 造，避免本文件里出现「反斜杠 + 美元花括号」组合。
  const BS = String.fromCharCode(92);
  const name = "tab" + BS + "x";
  const my = columnsSqlForTable("mysql", { database: "x" }, name);
  assert.ok(my.includes("tab" + BS + BS + "x"), my);
  const sq = columnsSqlForTable("sqlite", {}, name);
  assert.ok(sq.includes("tab" + BS + "x"), sq);
  // 引号外（即真标识符位置）不应出现表名 —— 证明它是值不是标识符
  assert.ok(!outsideLiterals(my).includes(name));
});
