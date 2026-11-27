// ── 待提交变更集（纯逻辑）──
//
// 用户在表格里改的每一处，最终要变成一条结构化变更发给服务端。
// 这里只管"改了什么"的记录与归并，**不生成 SQL** —— SQL 由服务端唯一一处生成，
// 预览与实际执行因此必然是同一段文本，不存在两处代码漂移。
//
// 关键约束：改动的定位**只用主键**。没有主键就没有"改的是哪一行"，
// 这时整张表只读（判断在调用方，见 ticket 12 的可编辑性判定）。

"use strict";

/** 变更种类。与 server.cjs 的 /api/mutate 接受的形状一致。 */
const KINDS = { UPDATE: "update", INSERT: "insert", DELETE: "delete" };

/**
 * 单元格的值 → 可比较的字符串键。
 *
 * 用来判断"改回了原值"：如果用户把 5 改成 6 又改回 5，不该留下一条变更。
 * `null` 与 `undefined` 都当空值；数字与字符串分开（`5` 和 `"5"` 在库里的
 * 类型不同，不能因为显示一样就认为没改）。
 */
function valueKey(v) {
  if (v === null || v === undefined) return "\u0000null";
  if (typeof v === "number") return "n:" + v;
  if (typeof v === "boolean") return "b:" + v;
  if (typeof v === "object") {
    try {
      return "o:" + JSON.stringify(v);
    } catch {
      return "o:" + String(v);
    }
  }
  return "s:" + String(v);
}

/**
 * 由主键列与一行数据构造定位键。
 *
 * 主键值是**库里的原值**（不是用户改后的值）—— 用户把主键改了也要能定位到原行，
 * 所以取值必须来自原始快照。
 */
function pkKeyOf(pkCols, row, columns) {
  const parts = [];
  for (const name of pkCols) {
    const idx = columns.findIndex((c) => c.name === name);
    if (idx < 0) return null;
    parts.push(valueKey(row[idx]));
  }
  return parts.join("\u0001");
}

/** 由主键列构造发给服务端的 pk 对象。 */
function pkObjectOf(pkCols, row, columns) {
  const out = {};
  for (const name of pkCols) {
    const idx = columns.findIndex((c) => c.name === name);
    if (idx < 0) return null;
    out[name] = row[idx];
  }
  return out;
}

/**
 * 变更集。
 *
 * 内部按「原行主键 → 该行的改动」聚合，保证同一行的多次编辑合并成一条 UPDATE，
 * 而不是发一串互相覆盖的语句。插入与删除单独列表。
 */
function createChangeSet() {
  /** @type {Map<string, { pk: object; values: object; original: object }>} */
  const updates = new Map();
  /** @type {Array<{ tempId: string; values: object }>} */
  const inserts = [];
  /** @type {Array<{ pk: object }>} */
  const deletes = [];

  return {
    /**
     * 记一次单元格修改。
     *
     * @param {object} args
     * @param {string[]} args.pkCols 主键列名
     * @param {Array} args.row 原始行（值数组）
     * @param {Array<{name:string}>} args.columns 列定义
     * @param {string} args.column 被改的列名
     * @param {*} args.value 新值
     * @returns {boolean} 是否真的产生了变更（改回原值时返回 false 且不记录）
     */
    setCell({ pkCols, row, columns, column, value }) {
      const key = pkKeyOf(pkCols, row, columns);
      if (key === null) throw new Error("主键列缺失，无法定位行");
      const colIdx = columns.findIndex((c) => c.name === column);
      if (colIdx < 0) throw new Error(`没有名为「${column}」的列`);

      const pk = pkObjectOf(pkCols, row, columns);
      // 原始值用于判断"改回原值"
      const originalValue = row[colIdx];

      const cur = updates.get(key) ?? { pk, values: {}, original: {} };
      if (valueKey(value) === valueKey(originalValue)) {
        // 改回了原值 → 这条改动作废
        delete cur.values[column];
        delete cur.original[column];
      } else {
        cur.values[column] = value;
        cur.original[column] = originalValue;
      }

      if (Object.keys(cur.values).length === 0) {
        updates.delete(key);
        return false;
      }
      updates.set(key, cur);
      return true;
    },

    /** 记一次插入。`tempId` 用于表格里标识这一新行。 */
    insert(tempId, values) {
      inserts.push({ tempId, values: { ...values } });
    },

    /** 记一次删除。 */
    remove(pk) {
      deletes.push({ pk: { ...pk } });
    },

    /** 撤销某行的全部修改（"放弃这一行"）。 */
    revertRow(pkCols, row, columns) {
      const key = pkKeyOf(pkCols, row, columns);
      if (key !== null) updates.delete(key);
    },

    /** 清空全部。 */
    clear() {
      updates.clear();
      inserts.length = 0;
      deletes.length = 0;
    },

    /** 总数 —— 界面上「待提交 N 项」就显示这个。 */
    count() {
      return updates.size + inserts.length + deletes.length;
    },

    /** 某行当前待提交的值（用于把改动画在单元格上）。没有改动返回 null。 */
    pendingOf(pkCols, row, columns) {
      const key = pkKeyOf(pkCols, row, columns);
      if (key === null) return null;
      const hit = updates.get(key);
      return hit ? { ...hit.values } : null;
    },

    /**
     * 导出成服务端要的形状。
     *
     * 顺序：先删、再改、后插。删了又改同一主键会自相矛盾，但那是用户的意图，
     * 服务端在事务里执行时会自然报错 —— 我们不替用户猜。
     */
    toPayload() {
      const out = [];
      for (const d of deletes) out.push({ kind: KINDS.DELETE, pk: d.pk });
      for (const u of updates.values()) {
        if (Object.keys(u.values).length === 0) continue;
        out.push({ kind: KINDS.UPDATE, pk: u.pk, values: u.values });
      }
      for (const i of inserts) out.push({ kind: KINDS.INSERT, values: i.values });
      return out;
    },
  };
}

module.exports = { createChangeSet, valueKey, pkKeyOf, pkObjectOf, KINDS };
