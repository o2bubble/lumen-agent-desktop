// 给 TS 侧的类型声明（实现见 sql-danger.cjs，测试见 sql-danger.test.mjs）
//
// 面板手动执行前的危险 SQL 扫描。名单与 ai:safety 的 DANGER_SQL + DANGER_SQL_EXTRA
// 同一份（复用，不复制）。只用于面板，不用于 AI 那条路（那边是 classifySql）。

export interface DangerousStatement {
  /** 该语句首关键字（大写）；解析不出首词时为 ""（仍判危险）。 */
  keyword: string;
  /** 剥掉注释与字符串字面量后的可读骨架，供确认框展示 */
  text: string;
}

/**
 * 扫出一段（可能多语句的）SQL 里的危险语句。
 * 规则：命中危险名单 → 危险；DELETE/UPDATE 本语句内无 WHERE → 危险；
 * 非空但解析不出首词 → 危险。空串/纯空白返回空数组。
 */
export function findDangerousStatements(sql: string): DangerousStatement[];
