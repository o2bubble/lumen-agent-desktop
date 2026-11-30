/**
 * 结构同步的类型 —— 形状严格对齐 `server.cjs` 的两个端点与 `lib/schema-sync.cjs`。
 *
 *   POST /api/schema-sync/preview → { ok, plan }
 *   POST /api/schema-sync/execute → { ok, result }
 *
 * ⚠️ 字段名一个都别改：`lib/sync-ui.test.mjs` 与 server 的编排测试都按这些名字
 * 校验。改了这里不改服务端（或反过来），界面会静默读到 undefined。
 */

import type { SchemaDiff } from "./diff";

/** 同步方向：把哪一侧当「源」补到另一侧。**默认两边都不选**（spec D1）。 */
export type SyncDirection = "leftToRight" | "rightToLeft";

/** 方向的中文说法（显示在按钮与预览标题上）。 */
export const DIRECTION_LABEL: Record<SyncDirection, string> = {
  leftToRight: "把左侧的补到右侧",
  rightToLeft: "把右侧的补到左侧",
};

/** 生成的四类语句（spec P0 / D2）。只做加法。 */
export type SyncStatementKind = "createTable" | "addColumn" | "addIndex" | "addForeignKey";

/**
 * 风险标号（spec D6）。
 *   safe     → 🟢 新建/新增，不影响现有数据
 *   slow     → 🟠 大表可能锁表较久
 *   mayFail  → 🟠 现有数据不满足约束会失败
 *   willFail → 🟠 表非空时一定失败
 */
export type SyncRisk = "safe" | "slow" | "mayFail" | "willFail";

export interface SyncStatement {
  /** 可直接执行的 DDL 文本（CREATE TABLE 为原样 DDL，已去掉 AUTO_INCREMENT=<n>）。 */
  sql: string;
  kind: SyncStatementKind;
  /** 该语句作用的表。 */
  table: string;
  risk: SyncRisk;
  /** 风险原因（safe 时通常缺省）。 */
  riskReason?: string;
}

export type SyncSkipKind = "table" | "column" | "index" | "foreignKey";

/**
 * 不同步的原因码。**UI 按它分组，不按 `reason` 文案做分支** ——
 * 文案是给人看的，随时可能改；拿它当判据会让分组静默错位。
 */
export type SyncSkipCode = "targetOnly" | "typeChange" | "definitionChanged" | "noDdl";

/** 被跳过的危险项（spec D3：只展示不执行）。 */
export interface SyncSkipped {
  table: string;
  kind: SyncSkipKind;
  name: string;
  /** 为什么不同步（给用户看的一句话）。 */
  reason: string;
  code: SyncSkipCode;
}

export interface SyncPlan {
  statements: SyncStatement[];
  skipped: SyncSkipped[];
  notes: string[];
  /** 源侧独有的表数量（可能 > statements 中 CREATE 的条数若个别表取不到 DDL）。 */
  sourceTables: number;
  /** 左侧方言（两端一致；本期只支持 mysql）。 */
  dialect: string;
}

/** 执行结果里单条的记录。 */
export interface SyncExecutedItem {
  index: number;
  sql: string;
  kind: SyncStatementKind;
  table: string;
  ok: boolean;
  /** 仅失败时：数据库原始错误。 */
  error?: string;
  elapsedMs: number;
}

/**
 * 执行结果（server.cjs executeSchemaSync 的 `result`）。
 *   stoppedAt —— **失败那条的 0-based 下标**；全部成功时没有这个字段
 *   allOk     —— 只在每条都 ok 时为 true
 */
export interface SyncResult {
  executed: SyncExecutedItem[];
  stoppedAt?: number;
  total: number;
  allOk: boolean;
}

/** 一次同步请求的参数（预览与执行共用）。 */
export interface SyncParams {
  left: { connectionId: string | null; database: string | null };
  right: { connectionId: string | null; database: string | null };
  direction: SyncDirection;
}

export type { SchemaDiff };
