// ── 危险判定的**跨层契约**：UI 那份与 lib 那份必须同判 ──────────────────
//
// 运行: cd packages/plugins/dbx/ui && node --test src/lib/danger-contract.test.mjs
//
// 为什么单独有这一份
// ------------------
// 同一件事（「这句 SQL 危不危险」）有两份实现：
//   · `lib/sql-danger.cjs`（票 01，服务端/未来的共用实现）
//   · `ui/src/lib/danger-sql.cjs`（票 04，面板构建时不能依赖 ui/ 之外的模块）
// 两份都由各自测试覆盖，但**没有任何一条测试把同一批 SQL 同时喂给两者** ——
// 这类"两层两个形状"的漂移在本项目已经发生过多次（见 lesson_two_shapes_same_concept）。
//
// 这里不比较返回形状（一个有 keyword、一个 reason），只比较**结论**：
// 命中几条、命中的是不是同一类。名单或掩码逻辑任何一边改错，这里立刻变红。

import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ui = require("./danger-sql.cjs");
const lib = require("../../../lib/sql-danger.cjs");

/** 同一批 SQL：覆盖多语句、字面量、注释、带/不带 WHERE、提权语句。 */
const CASES = [
  "SELECT 1",
  "",
  "SELECT 1; DROP TABLE t",
  "SELECT 'a;b'; DELETE FROM t",
  "SELECT `drop` FROM t",
  "UPDATE t SET a=1 WHERE id=2",
  "UPDATE t SET a=1",
  "DELETE FROM t WHERE id=3",
  "DELETE FROM t",
  "INSERT INTO t VALUES(1)",
  "CREATE TABLE x(id int)",
  "GRANT ALL ON *.* TO 'u'",
  "SET GLOBAL a=1",
  "/* x */ ; DROP TABLE t",
  "-- DROP me\nSELECT 1",
];

/** UI 版：命中条数 + 每条的危险词（reason 里第一段大写词）。 */
function uiVerdict(sql) {
  const r = ui.findDangerousStatements(sql);
  return r
    .map((x) => String(x.reason || "").match(/\b(DROP|TRUNCATE|ALTER|GRANT|REVOKE|CREATE|RENAME|SET|LOAD|KILL|PURGE|INSTALL|UNINSTALL|RESET|SHUTDOWN|FLUSH|LOCK|UNLOCK|HANDLER|CALL|EXECUTE|PREPARE|DEALLOCATE|ANALYZE|OPTIMIZE|REPAIR|CHECK|CHECKSUM|DELETE|UPDATE)\b/)?.[1] ?? "?")
    .sort();
}

/** lib 版：同样的形状。 */
function libVerdict(sql) {
  const r = lib.findDangerousStatements(sql);
  return r.map((x) => x.keyword).sort();
}

for (const sql of CASES) {
  test(`跨层一致：${JSON.stringify(sql)}`, () => {
    assert.deepEqual(
      uiVerdict(sql),
      libVerdict(sql),
      "UI 与 lib 的危险判定结论不一致 —— 两份实现不能各改各的",
    );
  });
}
