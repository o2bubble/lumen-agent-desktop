// 给 TS 侧的类型声明（实现见 ai-safety.cjs，测试见 ai-safety.test.mjs）
//
// spec `.scratch/dbx-ai-safety/spec.md` 的纯逻辑部分。server.cjs 的闸门与
// 面板的审批 UI 共用这一份形状。

export type Tier = "read" | "write" | "danger";
export type Action = "allow" | "ask" | "deny";

/** 三档策略。effectivePolicy() 返回的就是这个形状。 */
export type TierPolicy = Record<Tier, Action>;

export interface StoredPolicy {
  version: 1;
  default: TierPolicy;
  /** 只写要覆盖的字段 */
  connections: Record<string, Partial<TierPolicy>>;
}

/**
 * 策略对象的规范形状（与落盘文件、parsePolicy 的返回值一致）。
 * 解析失败时 parsePolicy 也返回这个形状的默认值（fail closed）。
 */
export function defaultPolicy(): StoredPolicy;
export function parsePolicy(rawText: string | null | undefined): StoredPolicy;
export function effectivePolicy(policy: StoredPolicy, connectionId: string): TierPolicy;
export function setConnectionAction(
  policy: StoredPolicy,
  connectionId: string,
  tier: Tier,
  action: Action,
): StoredPolicy;

export type RiskTier = Tier;

/** 危险 SQL 首词名单：DANGER_SQL ∪ DANGER_SQL_EXTRA。sql-danger 与 classifySql 共用。 */
export const DANGER_SQL: ReadonlySet<string>;
export const DANGER_SQL_EXTRA: ReadonlySet<string>;

/** 去前导注释与空白（`--` / `/* *\/`），判定器复用。 */
export function stripLeadingComments(sql: string): string;

export function classifyRedisCommand(command: string): RiskTier;
export function classifySql(sql: string): RiskTier;
export function classifyBatch(statements: string[]): RiskTier;

export type ApprovalCode = "AI_APPROVAL_DENIED" | "AI_APPROVAL_TIMEOUT";
export type ApprovalResult = { ok: true } | { ok: false; code: ApprovalCode };
export type ResolveAction = "allow_once" | "allow_always" | "deny";

export interface ApprovalRequest {
  tool: string;
  connectionId: string;
  connectionName?: string;
  database?: string;
  detail: string;
  /** 这次操作命中的档位；「总是允许」据此写策略。缺省 danger。 */
  tier?: Tier;
}

export interface PendingApproval {
  id: string;
  tool: string;
  connectionId: string;
  connectionName?: string;
  database?: string;
  detail: string;
  tier: Tier;
  createdAt: number;
  expiresAt: number;
}

export interface ResolveResult {
  ok: boolean;
  code?: ApprovalCode;
  /** allow_always 时由调用方写策略：该连接对应档位设 allow */
  applyAllow?: { connectionId: string; tier: Tier };
}

export interface ApprovalQueue {
  request(req: ApprovalRequest): Promise<ApprovalResult>;
  listPending(): PendingApproval[];
  /** 未知 id → null */
  resolve(id: string, action: ResolveAction, tier?: Tier): ResolveResult | null;
  expire(): void;
  resetAll(): void;
}

export interface ApprovalQueueOptions {
  now?: () => number;
  timeoutMs?: number;
  dedupeWindowMs?: number;
  idGen?: () => string;
}

export function createApprovalQueue(options?: ApprovalQueueOptions): ApprovalQueue;
