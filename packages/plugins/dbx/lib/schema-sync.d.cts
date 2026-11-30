// 给 TS 侧的类型声明（实现见 schema-sync.cjs，测试见 schema-sync.test.mjs）
//
// 形状是 spec P0 / D2 / D3 / D6 的权威定义。前端预览页与 AI 工具
// （dbx_schema_sync）共用这一份输出结构。

import type { DiffSummary, TableDiff } from "./schema-diff.cjs";

export type SyncDirection = "leftToRight" | "rightToLeft";

/** 四种加法语句（D2）。 */
export type StatementKind = "createTable" | "addColumn" | "addIndex" | "addForeignKey";

/** 风险标签（D6）。willFail = 必然失败（非空表加 NOT NULL 无默认值列）。 */
export type SyncRisk = "safe" | "slow" | "mayFail" | "willFail";

export interface SyncStatement {
  /** 可直接执行的 SQL 文本（AUTO_INCREMENT=<数字> 已去掉） */
  sql: string;
  kind: StatementKind;
  table: string;
  risk: SyncRisk;
  /** risk !== "safe" 时的中文原因；预览页直接展示 */
  riskReason?: string;
}

export type SkipKind = "table" | "column" | "index" | "foreignKey";

/**
 * 不同步的原因码。**UI 按它分组，不按 `reason` 文案做分支** ——
 * 文案是给人看的，随时可能改；拿它当判据会让分组静默错位。
 */
export type SkipCode = "targetOnly" | "typeChange" | "definitionChanged" | "noDdl";

export interface SkippedItem {
  table: string;
  kind: SkipKind;
  /** 表/列/索引/外键名 */
  name: string;
  reason: string;
  code: SkipCode;
}

export interface SyncPlan {
  /** 先 CREATE（拓扑序），后 ALTER（ADD COLUMN → INDEX → FK 之类按表内层序） */
  statements: SyncStatement[];
  /** 危险项：只展示不执行（D3） */
  skipped: SkippedItem[];
  /** 拓扑排序无法确定时的说明（有环 / 引用本次不建的表） */
  notes: string[];
}

export interface BuildSyncPlanInput {
  /** lib/schema-diff.cjs 的 diffSides 输出 */
  diff: { summary?: DiffSummary; tables: TableDiff[] };
  /** 源 → 目标 */
  direction: SyncDirection;
  /** 表名 → SHOW CREATE TABLE 原文（调用方取好传进来） */
  sourceDdl?: Map<string, string>;
  /** 表名 → true = 表里有数据（调用方 SELECT 1 LIMIT 1 查好传进来） */
  tableEmptiness?: Map<string, boolean>;
}

export function buildSyncPlan(input: BuildSyncPlanInput): SyncPlan;
