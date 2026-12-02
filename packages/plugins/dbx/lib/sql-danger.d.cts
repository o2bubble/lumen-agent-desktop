// 给 TS 侧的类型声明（实现见 sql-danger.cjs，测试见 sql-danger.test.mjs）
//
// **服务端与面板共用这一份**（面板经 Vite `@shared` 别名引入）。
// 名单与 ai-safety.cjs 的是同一份（ai-safety 从这里 import，不另抄）。

export interface DangerousStatement {
  /** 该语句首关键字（大写）；解析不出首词时为 ""（仍判危险）。 */
  keyword: string;
  /** 给确认框的人话：关键字本身 /「DELETE 没有 WHERE」/「无法识别的语句」。 */
  reason: string;
  /** **原文**语句片段（含字面量，供弹窗展示）。 */
  text: string;
}

export interface StatementSpan {
  start: number;
  end: number;
  /** 掩码后的片段（字面量/注释已换成空格） */
  text: string;
}

/** 危险关键字名单（两组；ai-safety 的 classifySql 也用这两份）。 */
export const DANGER_KEYWORDS: ReadonlySet<string>;
export const DANGER_KEYWORDS_EXTRA: ReadonlySet<string>;

/** 把注释/字符串字面量换成空格（**等长**，偏移不变）。 */
export function maskSql(sql: string): string;

/** 在已 mask 的 SQL 上按分号切段（返回带偏移的片段，纯空白段跳过）。 */
export function splitStatements(masked: string): StatementSpan[];

/**
 * 扫出一段（可能多语句的）SQL 里的危险语句。
 * 规则：命中危险名单 → 危险；DELETE/UPDATE 本语句内无 WHERE → 危险；
 * 非空但解析不出首词 → 危险。空串/纯空白返回空数组。
 */
export function findDangerousStatements(sql: string): DangerousStatement[];
