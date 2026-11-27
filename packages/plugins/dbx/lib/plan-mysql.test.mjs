// ── MySQL 执行计划解析：EXPLAIN JSON → PlanNode 树 ──
//
// 运行: cd packages/plugins/dbx && node --test lib/plan-mysql.test.mjs
//
// 样本取自 spec「技术前提」（142 dl_web_design 的真实 EXPLAIN FORMAT=JSON）。

import test from "node:test";
import assert from "node:assert";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { buildMysqlPlan } = require("./plan-mysql.cjs");

// 真实样本的 grouping_operation 形态（cat JOIN，GROUP BY）
const groupingSample = {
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

test("table 形态：单节点，access_type=index 无警告", () => {
  const r = buildMysqlPlan({
    query_block: {
      select_id: 1,
      table: { table_name: "t", access_type: "index", key: "idx_a", filtered: "100.00" },
    },
  });
  assert.ok(r.root);
  assert.equal(r.root.label, "t");
  assert.equal(r.root.accessType, "index");
  assert.deepEqual(r.root.warnings, []);
  assert.deepEqual(r.root.children, []);
  assert.match(r.root.detail, /\[index\]/);
  assert.match(r.root.detail, /key=idx_a/);
});

test("table 形态：access_type=ALL 产生 full-scan", () => {
  const r = buildMysqlPlan({
    query_block: { table: { table_name: "orders", access_type: "ALL" } },
  });
  assert.deepEqual(r.root.warnings, ["full-scan"]);
});

test("rows 字符串转数字；转不了不填", () => {
  const ok = buildMysqlPlan({
    query_block: { table: { table_name: "t", access_type: "ALL", rows_examined_per_scan: "67" } },
  });
  assert.strictEqual(ok.root.rows, 67);

  const bad = buildMysqlPlan({
    query_block: { table: { table_name: "t", access_type: "ALL", rows_examined_per_scan: "n/a" } },
  });
  assert.equal("rows" in bad.root, false);
});

test("nested_loop：N 个子节点，顺序与数组一致", () => {
  const r = buildMysqlPlan({
    query_block: {
      nested_loop: [
        { table: { table_name: "a", access_type: "const" } },
        { table: { table_name: "b", access_type: "eq_ref" } },
        { table: { table_name: "c", access_type: "ALL" } },
      ],
    },
  });
  assert.ok(r.root);
  assert.deepEqual(
    r.root.children.map((n) => n.label),
    ["a", "b", "c"],
  );
});

test("grouping_operation（真实样本）：标志提到包住的那层节点上", () => {
  const r = buildMysqlPlan(groupingSample);
  assert.ok(r.root);
  // grouping_operation 本身不产生 table 节点；它的标志挂在这一层的根上
  assert.equal(r.root.label, "grouping_operation");
  assert.deepEqual(r.root.warnings, ["temp-table"]);
  // 子节点是两张表，顺序与数组一致；标志不落在 table 上
  assert.deepEqual(
    r.root.children.map((n) => n.label),
    ["cat", "dl_web_design"],
  );
  for (const c of r.root.children) assert.deepEqual(c.warnings, []);
  assert.equal(r.note, undefined, "known keys must not appear in note");
});

test("using_filesort=true → filesort", () => {
  const r = buildMysqlPlan({
    query_block: {
      ordering_operation: {
        using_temporary_table: false,
        using_filesort: true,
        table: { table_name: "t", access_type: "range", key: "idx_x" },
      },
    },
  });
  assert.equal(r.root.label, "t");
  assert.deepEqual(r.root.warnings, ["filesort"]);
  assert.equal(r.note, undefined);
});

test("ordering_operation 包多表：标志挂在本层根上，table 不带警告", () => {
  const r = buildMysqlPlan({
    query_block: {
      ordering_operation: {
        using_filesort: true,
        nested_loop: [
          { table: { table_name: "a", access_type: "const" } },
          { table: { table_name: "b", access_type: "ALL" } },
        ],
      },
    },
  });
  assert.deepEqual(
    r.root.children.map((n) => n.label),
    ["a", "b"],
  );
  assert.deepEqual(r.root.warnings, ["filesort"]);
  assert.deepEqual(r.root.children[1].warnings, ["full-scan"]);
});

test("嵌套包皮（grouping 里套 ordering）：标志合并挂到同一层根上", () => {
  const r = buildMysqlPlan({
    query_block: {
      grouping_operation: {
        using_temporary_table: true,
        ordering_operation: {
          using_filesort: true,
          nested_loop: [
            { table: { table_name: "a", access_type: "ref" } },
            { table: { table_name: "b", access_type: "ALL" } },
          ],
        },
      },
    },
  });
  assert.deepEqual(
    r.root.children.map((n) => n.label),
    ["a", "b"],
  );
  assert.deepEqual(r.root.warnings.slice().sort(), ["filesort", "temp-table"]);
  assert.deepEqual(r.root.children[1].warnings, ["full-scan"]);
  assert.equal(r.note, undefined);
});

test("grouping_operation 包单表：标志直接挂在那张表上", () => {
  const r = buildMysqlPlan({
    query_block: {
      grouping_operation: {
        using_temporary_table: true,
        using_filesort: true,
        table: { table_name: "t", access_type: "index" },
      },
    },
  });
  assert.equal(r.root.label, "t");
  assert.deepEqual(r.root.warnings.slice().sort(), ["filesort", "temp-table"]);
  assert.deepEqual(r.root.children, []);
});

test("message 形态 → root: null + note 是原话", () => {
  const r = buildMysqlPlan({
    query_block: { select_id: 1, message: "no matching row in const table" },
  });
  assert.equal(r.root, null);
  assert.equal(r.note, "no matching row in const table");
});

test("非法 JSON 字符串 → root: null + note，不抛错", () => {
  const r = buildMysqlPlan("{not json");
  assert.equal(r.root, null);
  assert.ok(r.note);
});

test("{} / null / 数字 → root: null + note", () => {
  for (const bad of [{}, null, 42, "[]", [1, 2]]) {
    const r = buildMysqlPlan(bad);
    assert.equal(r.root, null, `input=${JSON.stringify(bad)}`);
    assert.ok(r.note, `input=${JSON.stringify(bad)} 应有 note`);
  }
});

test("未知键（含表）：仍产出根节点，note 提到键名", () => {
  const r = buildMysqlPlan({
    query_block: { weird_operation: { table: { table_name: "w", access_type: "ALL" } } },
  });
  assert.ok(r.root, "未知键不得让整棵树变成 null");
  assert.equal(r.root.label, "w");
  assert.ok(r.note && r.note.includes("weird_operation"));
});

test("未知标量键：不丢树，note 提到键名", () => {
  const r = buildMysqlPlan({
    query_block: { table: { table_name: "t", access_type: "ALL" }, mystery_flag: true },
  });
  assert.ok(r.root);
  // 标量未知键现在也产出占位节点 → 与 table 并列，包成 query_block 根
  assert.equal(r.root.label, "query_block");
  assert.ok(r.root.children.some((n) => n.label === "t"));
  assert.ok(r.note && r.note.includes("mystery_flag"));
});

test("未知标量键：值不丢 —— 生成 label=键名、detail=值 的占位节点", () => {
  const r = buildMysqlPlan({
    query_block: { table: { table_name: "t", access_type: "ALL" }, mystery_flag: "on", n: 42 },
  });
  // 三个并列兄弟（table + 两个标量占位）→ 包成 query_block 根
  assert.equal(r.root.label, "query_block");
  const ph = r.root.children.find((n) => n.label === "mystery_flag");
  assert.ok(ph, "标量未知键要有占位节点");
  assert.equal(ph.detail, "on");
  assert.equal(r.root.children.find((n) => n.label === "n").detail, "42");
  // table 节点仍产出，不丢树
  assert.ok(r.root.children.some((n) => n.label === "t"));
});

test("未知标量键：detail 截断到 80 字符", () => {
  const long = "x".repeat(200);
  const r = buildMysqlPlan({ query_block: { odd_note: long } });
  const ph = r.root;
  assert.equal(ph.label, "odd_note");
  assert.equal(ph.detail.length, 80);
});

test("嵌套 nested_loop（数组里再套 nested_loop）→ 递归正确", () => {
  const r = buildMysqlPlan({
    query_block: {
      nested_loop: [
        { table: { table_name: "a", access_type: "const" } },
        {
          nested_loop: [
            { table: { table_name: "b", access_type: "ref" } },
            { table: { table_name: "c", access_type: "ALL" } },
          ],
        },
      ],
    },
  });
  assert.ok(r.root);
  // 内层 nested_loop 不产生额外节点：其成员递归后并入本层
  assert.deepEqual(
    r.root.children.map((n) => n.label),
    ["a", "b", "c"],
  );
  assert.deepEqual(r.root.children[2].warnings, ["full-scan"]);
  assert.equal(r.note, undefined);
});

test("union_result → 以键名为 label 的容器节点", () => {
  const r = buildMysqlPlan({
    query_block: {
      union_result: {
        using_temporary_table: false,
        query_specifications: [
          { dependent: false, cacheable: true, query_block: { table: { table_name: "t1", access_type: "ALL" } } },
          { dependent: false, cacheable: true, query_block: { table: { table_name: "t2", access_type: "index" } } },
        ],
      },
    },
  });
  assert.equal(r.root.label, "union_result");
  assert.deepEqual(
    r.root.children.map((n) => n.label),
    ["t1", "t2"],
  );
});

test("table 上的 attached_subqueries 递归成 children", () => {
  const r = buildMysqlPlan({
    query_block: {
      table: {
        table_name: "outer_t",
        access_type: "ALL",
        attached_subqueries: [{ query_block: { table: { table_name: "inner_t", access_type: "ALL" } } }],
      },
    },
  });
  assert.equal(r.root.label, "outer_t");
  assert.equal(r.root.children.length, 1);
  assert.equal(r.root.children[0].label, "attached_subqueries");
  assert.equal(r.root.children[0].children[0].label, "inner_t");
});

function allIds(root) {
  const ids = [];
  (function walk(n) {
    ids.push(n.id);
    n.children.forEach(walk);
  })(root);
  return ids;
}

test("id 在树内唯一", () => {
  const ids = allIds(buildMysqlPlan(groupingSample).root);
  assert.equal(new Set(ids).size, ids.length);
});

test("id 在深层混合结构里也唯一（容器 / 未知键 / 嵌套包皮 / 子查询）", () => {
  const r = buildMysqlPlan({
    query_block: {
      ordering_operation: {
        using_filesort: true,
        nested_loop: [
          {
            table: {
              table_name: "t",
              access_type: "ALL",
              attached_subqueries: [
                { query_block: { grouping_operation: { using_temporary_table: true, nested_loop: [{ table: { table_name: "t" } }] } } },
              ],
            },
          },
          { weird_operation: { nested_loop: [{ table: { table_name: "t" } }] } },
          { table: { table_name: "t", access_type: "ALL" } },
        ],
      },
    },
  });
  const ids = allIds(r.root);
  assert.equal(new Set(ids).size, ids.length, `重复的 id: ${ids.join(" | ")}`);
});
