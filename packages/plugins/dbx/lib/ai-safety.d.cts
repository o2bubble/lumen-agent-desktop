// 给 TS 侧的类型声明（实现见 ai-safety.cjs，测试见 ai-safety.test.mjs）
//
// spec `.scratch/dbx-ai-safety/spec.md` 的纯逻辑部分。server.cjs 的闸门与
// 面板的审批 UI 共用这一份形状。

export type Tier = "read" | "write" | "danger";
export type Action = "allow" | "ask" | "deny";

/** 三档策略。defaultPolicy() 返回的就是这个形状。 */
export type TierPolicy = Record<Tier, Action>;

export interface StoredPolicy {
  version: 1;
  default: TierPolicy;
  /** 只写要覆盖的字段 */
  connections: Record<string, Partial<TierPolicy>>;
}

/**
 * parsePolicy 的返回值是**并集**：合法时是完整存储形状，损坏/未知版本/非法字段时
 * 直接返回默认三档（ticket 契约：整体回落默认）。用它的地方要么走 effectivePolicy
 * （两种情况都能处理），要么先把默认三档包成存储形状。
 */
export function defaultPolicy(): TierPolicy;
export function parsePolicy(rawText: string | null | undefined): StoredPolicy;
export function effectivePolicy(policy: StoredPolicy, connectionId: string): TierPolicy;
export function setConnectionAction(
  policy: StoredPolicy,
  connectionId: string,
  tier: Tier,
  action: Action,
): StoredPolicy;

export type RiskTier = Tier;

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
}

export interface PendingApproval {
  id: string;
  tool: string;
  connectionId: string;
  connectionName?: string;
  database?: string;
  detail: string;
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
