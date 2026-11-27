// ── SQL 字面量与标识符转义 ──
//
// 面板「保存改动」用它把一次编辑拼成 UPDATE。这层的失败有两种形态：
//   1. 语法错 —— 引擎报错，用户看得见；
//   2. 拼对了但边界错了 —— 值被截断、标识符指向别的列，**不报错**。
// 形态 2 才是要命的，所以规则宁严勿松：不认识的方言、主键、值一律拒绝，
// 不用「默认 mysql」这种猜测兜底。

"use strict";

// 一次保存最多拼多少条语句。再多的改动应走批量导入，而不是堆一坨 SQL。
const MAX_CHANGES = 200;

const DIALECTS = {
  mysql: "mysql",
  mariadb: "mysql",
  pg: "pg",
  postgres: "pg",
  postgresql: "pg",
  sqlite: "sqlite",
  sqlite3: "sqlite",
};

/** dbType → 方言；不认识返回 null（= 不支持编辑） */
function dialectOf(dbType) {
  if (typeof dbType !== "string") return null;
  return DIALECTS[dbType.trim().toLowerCase()] || null;
}

function assertDialect(dialect) {
  if (!DIALECTS[dialect] || DIALECTS[dialect] !== dialect) {
    throw new Error(`不支持的方言：${JSON.stringify(dialect)}`);
  }
}

// 标识符内的引号按方言翻倍：
//   MySQL —— 反引号翻倍；其余字符（含双引号）在反引号内是字面量
//   PG / SQLite —— 双引号翻倍（标准 SQL）
function quoteIdent(name, dialect) {
  if (typeof name !== "string" || name === "") {
    throw new Error(`列名/表名必须是非空字符串，实得 ${JSON.stringify(name)}`);
  }
  assertDialect(dialect);
  if (dialect === "mysql") return "`" + name.replace(/`/g, "``") + "`";
  return '"' + name.replace(/"/g, '""') + '"';
}

// 字面量：
//   null/undefined → NULL
//   boolean        → mysql 用 1/0（bit 宽度语义对 TINYINT 最稳），pg/sqlite 用 TRUE/FALSE
//   number         → 必须有限（NaN/Infinity 直接拒绝，否则会拼出 `NaN` 这种非法字面量）
//   string         → 单引号翻倍；**MySQL 额外转义反斜杠**（其默认把 \ 当转义符，
//                    不处理则 `a\'` 会吞掉收尾引号）
//   Buffer/Uint8Array → PG 的 E'' 风格十六进制
function sqlLiteral(value, dialect) {
  assertDialect(dialect);
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "boolean") {
    return dialect === "mysql" ? (value ? "1" : "0") : value ? "TRUE" : "FALSE";
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error(`数值必须有限，实得 ${value}`);
    }
    return String(value);
  }
  if (typeof value === "string") {
    let body = value.replace(/'/g, "''");
    if (dialect === "mysql") body = body.replace(/\\/g, "\\\\");
    return "'" + body + "'";
  }
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    const hex = Buffer.from(value).toString("hex");
    return dialect === "pg" ? "'\\x" + hex + "'" : "X'" + hex + "'";
  }
  throw new Error(`不支持的字面量类型：${Object.prototype.toString.call(value)}`);
}

function buildChangeSql({ table, dialect, pk, changes }) {
  assertDialect(dialect);
  if (!Array.isArray(pk) || pk.length === 0) {
    throw new Error("缺少主键信息，无法安全定位要改的行");
  }
  if (!Array.isArray(changes) || changes.length === 0) {
    throw new Error("没有要提交的改动");
  }
  if (changes.length > MAX_CHANGES) {
    throw new Error(`改动条数 ${changes.length} 超过上限 ${MAX_CHANGES}`);
  }

  const tbl = quoteIdent(table, dialect);
  const statements = changes.map((change, i) => {
    const { pk: pkValues, set } = change || {};
    const whereParts = [];
    for (const col of pk) {
      const v = pkValues ? pkValues[col] : undefined;
      // null 不能当主键定位条件：`= NULL` 永远不成立，会静默更新 0 行
      if (v === undefined || v === null) {
        throw new Error(`第 ${i + 1} 条改动缺少主键列 ${col}`);
      }
      whereParts.push(`${quoteIdent(col, dialect)} = ${sqlLiteral(v, dialect)}`);
    }
    const setCols = set && typeof set === "object" ? Object.keys(set) : [];
    if (setCols.length === 0) {
      throw new Error(`第 ${i + 1} 条改动没有要修改的列`);
    }
    const setParts = setCols.map((col) => {
      try {
        return `${quoteIdent(col, dialect)} = ${sqlLiteral(set[col], dialect)}`;
      } catch (err) {
        throw new Error(`第 ${i + 1} 条改动的列 ${col} 无法生成字面量：${err.message}`);
      }
    });
    return `UPDATE ${tbl} SET ${setParts.join(", ")} WHERE ${whereParts.join(" AND ")}`;
  });

  return { statements };
}

module.exports = {
  dialectOf,
  quoteIdent,
  sqlLiteral,
  buildChangeSql,
  MAX_CHANGES,
};
