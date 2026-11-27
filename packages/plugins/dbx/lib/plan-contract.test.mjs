// ── PlanNode 形状的**跨文件契约**测试 ──────────────────────────────
//
// 运行: cd packages/plugins/dbx && node --test lib/plan-contract.test.mjs
//
// ## 为什么单独有这一份
//
// PlanNode（spec D1 的统一中间表示）被声明了三份：
//   · lib/plan-sqlite.d.cts
//   · lib/plan-mysql.d.cts
//   · ui/src/types/plan.ts          ← 前端真正消费的那份
// 三份各自都有测试，但没有任何一条测试锁住「它们说的是同一个形状」——
// ER 图那次「两层两个形状」的 bug 就是这样漏掉的（见 er-contract.test.mjs）。
//
// 这里用两份**真实形态**的输入（SQLite 4 列行数组 / MySQL 真实 JSON）各跑一遍，
// 遍历产出树的每个节点，断言键集合、warnings 取值、children/id 的恒定性；
// 最后再用正则从 ui/src/types/plan.ts 抽出字段名与学生集的允许集逐字比对，
// UI 类型一漂移就变红。

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { buildSqlitePlan } = require("./plan-sqlite.cjs");
const { buildMysqlPlan } = require("./plan-mysql.cjs");

// ── 允许集（spec D1）──────────────────────────────────────────────
const REQUIRED_KEYS = ["id", "label", "warnings", "children"];
const OPTIONAL_KEYS = ["detail", "rows", "accessType"];
const ALLOWED_KEYS = new Set([...REQUIRED_KEYS, ...OPTIONAL_KEYS]);
const WARNINGS = new Set(["full-scan", "filesort", "temp-table"]);

// ── 真实输入 ──────────────────────────────────────────────────────
// SQLite：spec「技术前提」实测的 500 行 orders + users 四行形态
const sqliteRows = [
  [9, 0, 0, "SEARCH o USING INDEX idx_orders_created (created_at>?)"],
  [13, 0, 0, "SEARCH u USING INTEGER PRIMARY KEY (rowid=?)"],
  [16, 0, 0, "USE TEMP B-TREE FOR GROUP BY"],
  [58, 0, 0, "USE TEMP B-TREE FOR ORDER BY"],
];

// MySQL：spec 真实样本（cat JOIN dl_web_design，GROUP BY）
const mysqlJson = {
  query_block: {
    select_id: 1,
    cost_info: { query_cost: "1109.39" },
    grouping_operation: {
      using_temporary_table: true,
      using_filesort: false,
      nested_loop: [
        {
          table: {
            table_name: "cat",
            access_type: "index",
            key: "name",
            rows_examined_per_scan: 1,
            filtered: "100.00",
          },
        },
        {
          table: {
            table_name: "dl_web_design",
            access_type: "ref",
            key: "idx_cat_id",
            rows_examined_per_scan: 67,
            filtered: "10.00",
          },
        },
      ],
    },
  },
};

function collect(node, acc = []) {
  if (!node) return acc;
  acc.push(node);
  for (const c of node.children) collect(c, acc);
  return acc;
}

// 每棵真实输入产出的所有节点；任何一条断言失败都足以说明形状漂移
const TREES = {
  sqlite: collect(buildSqlitePlan(sqliteRows)),
  mysql: collect(buildMysqlPlan(mysqlJson).root),
};

for (const [dialect, nodes] of Object.entries(TREES)) {
  test(`${dialect}: 产出非空（前提）`, () => {
    assert.ok(nodes.length > 0, `${dialect} 解析结果不该为空`);
  });

  test(`${dialect}: 每个节点的键都在 {id,label,warnings,children} + {detail,rows,accessType} 内`, () => {
    for (const n of nodes) {
      const extra = Object.keys(n).filter((k) => !ALLOWED_KEYS.has(k));
      assert.deepEqual(extra, [], `节点 ${n.id} 有允许集之外的键：${extra.join(", ")}`);
      for (const k of REQUIRED_KEYS) {
        assert.ok(k in n, `节点 ${n.id} 缺必有键 ${k}`);
      }
    }
  });

  test(`${dialect}: warnings 元素只能是 full-scan / filesort / temp-table`, () => {
    for (const n of nodes) {
      for (const w of n.warnings) {
        assert.ok(WARNINGS.has(w), `节点 ${n.id} 有未知 warning：${w}`);
      }
    }
  });

  test(`${dialect}: children 恒为数组`, () => {
    for (const n of nodes) {
      assert.ok(Array.isArray(n.children), `节点 ${n.id} 的 children 不是数组（${typeof n.children}）`);
    }
  });

  test(`${dialect}: id 恒为非空字符串`, () => {
    for (const n of nodes) {
      assert.equal(typeof n.id, "string", `节点 id 不是字符串：${String(n.id)}`);
      assert.ok(n.id.length > 0, "节点 id 为空串");
    }
  });
}

// ── UI 类型漂移检查 ───────────────────────────────────────────────
// 从 ui/src/types/plan.ts 的 `export interface PlanNode { ... }` 里抽字段名。
// 只认行首（缩进后）的 `name?:` / `name:` —— 字段之间互不嵌套，够用。
test("ui/src/types/plan.ts 的 PlanNode 字段名 == 本测试的允许集", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const tsFile = path.resolve(here, "../ui/src/types/plan.ts");
  const src = fs.readFileSync(tsFile, "utf8");

  const m = /export\s+interface\s+PlanNode\s*\{([\s\S]*?)\n\}/.exec(src);
  assert.ok(m, `在 ${tsFile} 里找不到 export interface PlanNode { ... }`);

  const body = m[1].replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  const fields = [];
  for (const line of body.split("\n")) {
    const f = /^\s*([A-Za-z_$][\w$]*)\s*\??\s*:/.exec(line);
    if (f) fields.push(f[1]);
  }

  assert.deepEqual(
    [...fields].sort(),
    [...ALLOWED_KEYS].sort(),
    "UI 的 PlanNode 字段与解析器允许集不一致 —— 改了形状要三处一起改（spec D1）",
  );
});
