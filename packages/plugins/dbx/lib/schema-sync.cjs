// ── 结构同步：差异 → 只含加法的 DDL 语句列表（纯逻辑，零依赖）──
//
// 输入是 schema-diff.cjs 的 diffSides 输出；输出是 spec P0 / D2 / D3 / D6 的
// 同步计划。**只生成文本，绝不执行** —— 执行在 03，这里连引擎都不碰。
//
// ## 只做加法（硬性质）
//
// 生成的语句只可能是四类（D2）：CREATE TABLE / ADD COLUMN / ADD INDEX /
// ADD CONSTRAINT。任何输入下都不生成 DROP / MODIFY / CHANGE / RENAME /
// TRUNCATE / DELETE / UPDATE —— 这是 DDL 不可回滚（技术前提 ④）的直接后果。
// 例外都在源侧之外：
//   - `changed` 的列（改类型会截断）→ skipped，人工确认（D3）
//   - 目标侧独有的表/列/索引/外键 → skipped，不自动删（D3）
//
// ## DDL 加工只有一处
//
// CREATE TABLE 用 SHOW CREATE TABLE 的原样文本（D2），唯一去掉的是
// `AUTO_INCREMENT=<数字>` —— 源库的当前值搬到目标库没有意义，还可能比目标库
// 现有数据小。外键不带库名前缀（技术前提 ②），搬到目标库自动指向目标库。

"use strict";

// status 是 "onlyLeft"/"onlyRight"，值是 item.left / item.right
const DIRECTION = {
  leftToRight: { status: "onlyLeft", prop: "left" },
  rightToLeft: { status: "onlyRight", prop: "right" },
};
const OTHER = { leftToRight: "onlyRight", rightToLeft: "onlyLeft" };

// 风险标签（D6）
const RISK = {
  safe: "safe",
  slow: "slow",
  mayFail: "mayFail",
  willFail: "willFail",
};

// 标识符加反引号（内部反引号翻倍）。名字来自差异结构，不是用户输入，
// 但反引号是合法的表名字符，不转义会把语句拆坏。
function ident(name) {
  return "`" + String(name).replace(/`/g, "``") + "`";
}

function colList(cols) {
  return cols.map(ident).join(", ");
}

/** 外键动作（ON DELETE/ON UPDATE）在 diff 里没有，默认 MySQL 的 RESTRICT。 */
function fkTarget(fk) {
  const schema = typeof fk.refSchema === "string" && fk.refSchema !== "" ? ident(fk.refSchema) + "." : "";
  return `${schema}${ident(fk.refTable)} (${colList(fk.refColumns)})`;
}

/** 从原样 DDL 里提被引用的表名（拓扑排序用）。 */
function referencedTables(ddl) {
  const out = new Set();
  const re = /REFERENCES\s+`((?:[^`]|``)+)`/gi;
  let m;
  while ((m = re.exec(ddl)) !== null) out.add(m[1].replace(/``/g, "`"));
  return out;
}

/**
 * 拓扑排序建表顺序。只在待建表之间排；有环或引用本次不建的表 → 返回 null
 * （调用方保留原顺序并在 notes 里说明，不假装能解决）。
 *
 * 用 Kahn 算法从「无人引用我」的一侧开始，但为了让稳定输出更贴近「被引用
 * 者在前」，这里按 DFS 后序：先递归建依赖，再建自己。环用灰色标记检出。
 */
function topoOrder(tables, refsOf) {
  const set = new Set(tables);
  const result = [];
  const state = new Map(); // 0 = visiting, 1 = done

  for (const t of tables) {
    for (const r of refsOf(t)) {
      if (!set.has(r)) return null; // 引用到本次不建的表
    }
  }

  const visit = (t) => {
    if (state.get(t) === 1) return true;
    if (state.get(t) === 0) return false; // 环
    state.set(t, 0);
    for (const r of refsOf(t)) {
      if (!visit(r)) return false;
    }
    state.set(t, 1);
    result.push(t);
    return true;
  };

  for (const t of tables) {
    if (!visit(t)) return null;
  }
  return result;
}

/** 解析 ADD COLUMN 子句：NOT NULL 且无 DEFAULT → 非空表上会失败。 */
function columnAddSubclause(col) {
  const parts = [];
  if (col.pk) {
    parts.push(`${ident(col.name)} ${col.type} NOT NULL`);
  } else {
    parts.push(
      `${ident(col.name)} ${col.type}` +
        (col.nullable ? " NULL" : " NOT NULL") +
        (col.default === null ? "" : ` DEFAULT ${sqlDefault(col.default)}`),
    );
  }
  return parts.join(" ");
}

// information_schema 的 COLUMN_DEFAULT 是「原样的默认值文字」：字符串没有引号，
// 函数/表达式原样（如 CURRENT_TIMESTAMP）。这里只区分两类即可：
//   - NULL 字面量 → NULL
//   - 数字 → 原样（含负号、小数）
//   - 其余 → 单引号包起来，并转义
function sqlDefault(def) {
  const s = String(def);
  if (/^-?\d+(\.\d+)?$/.test(s)) return s;
  if (/^NULL$/i.test(s)) return "NULL";
  return "'" + s.replace(/\\/g, "\\\\").replace(/'/g, "''") + "'";
}

/**
 * 构建同步计划。
 *
 * @param {object} input
 * @param {{tables: import("./schema-diff.cjs").TableDiff[]}} input.diff  diffSides 输出
 * @param {"leftToRight"|"rightToLeft"} input.direction  源 → 目标
 * @param {Map<string,string>} [input.sourceDdl]  表名 → SHOW CREATE TABLE 原文
 * @param {Map<string,boolean>} [input.tableEmptiness]  表名 → true = 有数据
 */
function buildSyncPlan({ diff, direction, sourceDdl, tableEmptiness } = {}) {
  const dir = DIRECTION[direction];
  if (!dir) {
    throw new Error(`未知同步方向：${direction}（只支持 ${Object.keys(DIRECTION).join(" / ")}）`);
  }
  const src = dir.status;
  const srcProp = dir.prop;
  const other = OTHER[direction];
  const ddl = sourceDdl instanceof Map ? sourceDdl : new Map();
  const empty = tableEmptiness instanceof Map ? tableEmptiness : new Map();
  const tables = Array.isArray(diff && diff.tables) ? diff.tables : [];

  const alterOps = []; // 表侧语句：要排在所有 CREATE 之后
  /** 有「给已有表加外键」时置真 —— 那些语句复制不了源库的 ON DELETE/UPDATE 动作 */
  let fkActionLikelyLost = false;
  const skipped = [];
  const createNames = [];
  const sourceDdlForNew = new Map(); // 只用于拓扑提取引用

  // `code` 是**结构化**的归类键：UI 按它分组，**不按 reason 文案做分支**。
  // 文案是给人看的，随时可能改；拿它当判据会让分组静默错位（review 抓到的）。
  const skip = (table, kind, name, reason, code) =>
    skipped.push({ table, kind, name, reason, code });

  for (const t of tables) {
    // ── 表只在源侧有 → CREATE TABLE ─────────────────────────────
    if (t.status === src) {
      const ddlText = ddl.get(t.name);
      if (typeof ddlText !== "string" || ddlText.trim() === "") {
        skip(t.name, "table", t.name, "未取得该表的建表 DDL（SHOW CREATE TABLE），无法生成 CREATE", "noDdl");
        continue;
      }
      createNames.push(t.name);
      sourceDdlForNew.set(t.name, ddlText);
      continue;
    }

    // ── 目标侧独有的表 → 不自动删 ───────────────────────────────
    if (t.status === other) {
      skip(t.name, "table", t.name, "目标侧多出来的不自动删除", "targetOnly");
      continue;
    }

    // ── 共有的表（same / changed 视作同一张表，按层看差异）──────
    if (t.status !== "changed") continue;

    const hasData = empty.get(t.name) === true;

    for (const item of t.columns || []) {
      if (item.status === src) {
        const c = item[srcProp];
        let risk = RISK.safe;
        let riskReason;
        const notNullNoDefault = !c.nullable && c.default === null && !c.pk;
        if (notNullNoDefault && hasData) {
          risk = RISK.willFail;
          riskReason = "表里有数据，加 NOT NULL 无默认值的列会失败";
        }
        alterOps.push({
          sql: `ALTER TABLE ${ident(t.name)} ADD COLUMN ${columnAddSubclause({ ...c, name: item.name })}`,
          kind: "addColumn",
          table: t.name,
          risk,
          riskReason,
        });
      } else if (item.status === other) {
        skip(t.name, "column", item.name, "目标侧多出来的不自动删除", "targetOnly");
      } else if (item.status === "changed") {
        skip(t.name, "column", item.name, "改类型可能截断数据，请手工确认", "typeChange");
      }
    }

    for (const item of t.indexes || []) {
      if (item.status === src) {
        const ix = item[srcProp];
        let sql;
        if (item.name.toUpperCase() === "PRIMARY") {
          sql = `ALTER TABLE ${ident(t.name)} ADD PRIMARY KEY (${colList(ix.columns)})`;
        } else if (ix.unique) {
          sql = `ALTER TABLE ${ident(t.name)} ADD UNIQUE ${ident(item.name)} (${colList(ix.columns)})`;
        } else {
          sql = `ALTER TABLE ${ident(t.name)} ADD INDEX ${ident(item.name)} (${colList(ix.columns)})`;
        }
        alterOps.push({ sql, kind: "addIndex", table: t.name, risk: RISK.slow, riskReason: "大表可能锁表较久" });
      } else if (item.status === other) {
        skip(t.name, "index", item.name, "目标侧多出来的不自动删除", "targetOnly");
      } else if (item.status === "changed") {
        skip(t.name, "index", item.name, "索引定义不同，改索引可能影响性能，请手工确认", "definitionChanged");
      }
    }

    for (const item of t.foreignKeys || []) {
      if (item.status === src) {
        const fk = item[srcProp];
        const sql =
          `ALTER TABLE ${ident(t.name)} ADD CONSTRAINT ${ident(item.name)} ` +
          `FOREIGN KEY (${colList(fk.columns)}) REFERENCES ${fkTarget(fk)}`;
        alterOps.push({
          sql,
          kind: "addForeignKey",
          table: t.name,
          risk: RISK.mayFail,
          // 源库的 ON DELETE / ON UPDATE 动作**拿不到**：schema-diff 只提取
          // 列、目标表、约束名，不提取动作。所以这条外键在目标库会是 MySQL 默认的
          // RESTRICT —— 与源库不通（源库若是 CASCADE，删父行时行为**静默不同**）。
          // 不假装照抄，把这句话给到用户。
          riskReason:
            "现有数据不满足外键约束会失败；且源库的 ON DELETE/ON UPDATE 动作不会被复制" +
            "（目标库为 MySQL 默认的 RESTRICT），如源库是 CASCADE 请手工确认",
        });
        fkActionLikelyLost = true;
      } else if (item.status === other) {
        skip(t.name, "foreignKey", item.name, "目标侧多出来的不自动删除", "targetOnly");
      } else if (item.status === "changed") {
        skip(t.name, "foreignKey", item.name, "外键定义不同，请手工确认", "definitionChanged");
      }
    }
  }

  // ── 建表：拓扑排序（只在待建表之间）────────────────────────────
  const notes = [];
  let orderedNames = createNames.slice();
  const refsCache = new Map();
  const refsOf = (n) => {
    if (!refsCache.has(n)) refsCache.set(n, referencedTables(sourceDdlForNew.get(n)));
    return refsCache.get(n);
  };
  if (createNames.length > 1) {
    const sorted = topoOrder(createNames, refsOf);
    if (sorted) {
      orderedNames = sorted;
    } else {
      notes.push("建表依赖存在环或引用了本次不建的表，已保留原顺序；执行时假如外键报错，请手动调整建表顺序");
    }
  }

  const creates = orderedNames.map((name) => ({
    sql: sourceDdlForNew.get(name).replace(/ AUTO_INCREMENT=\d+/g, ""),
    kind: "createTable",
    table: name,
    risk: RISK.safe,
    riskReason: undefined,
  }));

  if (fkActionLikelyLost) {
    notes.push(
      "给已有表加的那几条外键**不会复制**源库的 ON DELETE / ON UPDATE 动作 —— " +
        "差异层没提取它们，目标库会用 MySQL 默认的 RESTRICT。源库若是 CASCADE，" +
        "删父行时的行为会不同，请执行后手工核对。",
    );
  }

  return { statements: [...creates, ...alterOps], skipped, notes };
}

module.exports = { buildSyncPlan };
