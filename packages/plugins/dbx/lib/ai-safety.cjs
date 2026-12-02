// ── AI 安全闸门：策略 / 危险判定 / 审批状态机（纯逻辑，零依赖）──
//
// spec `.scratch/dbx-ai-safety/spec.md`。闸门存在的理由不是「禁止 AI」，
// 而是「危险操作一定有人问」：Claude 权限层在 bypassPermissions / 「始终允许」
// 之后就不问了，引擎层又是 defaultAccess:"full"，这道闸门是插件自己持有的
// 最后一道。所以默认 danger=ask，且解析失败一律回落默认（fail closed）——
// 配置事故不能变成「全部放行」。
//
// 三个接缝：
//   - 策略：defaultPolicy / parsePolicy / effectivePolicy / setConnectionAction
//   - 判定：classifyRedisCommand / classifySql / classifyBatch
//   - 审批：createApprovalQueue（request / listPending / resolve / expire / resetAll）
//
// 本模块不 require fs / 网络：文件读写由调用方（server.cjs）做，这里只收字符串。

"use strict";

const TIERS = ["read", "write", "danger"];
const ACTIONS = ["allow", "ask", "deny"];
const POLICY_VERSION = 1;

// 危险 Redis 命令的首词。故意收得宽：CONFIG GET 是只读，但名单按首词匹配、
// 不做子命令解析 —— 宁可多问一句，也不为了少问去猜子命令语义。
const DANGER_REDIS = new Set([
  "FLUSHALL", "FLUSHDB", "SWAPDB", "CONFIG", "SHUTDOWN", "DEBUG", "SCRIPT",
  "EVAL", "EVALSHA", "FCALL", "FCALL_RO", "FUNCTION", "CLIENT", "MIGRATE",
  "REPLICAOF", "SLAVEOF", "ACL", "MODULE",
]);

const READ_SQL = new Set(["SELECT", "SHOW", "EXPLAIN", "DESC", "DESCRIBE", "WITH"]);

// 第一组：破坏数据/结构的常规危险词。
const DANGER_SQL = new Set(["DROP", "TRUNCATE", "ALTER"]);

// 第二组：提权与服务控制（0.9.0 code review 补）。此前 classifySql 对未列出的
// 首关键字一律兜底 write，`GRANT ALL PRIVILEGES`、`CREATE USER`、`SET GLOBAL`、
// `LOAD DATA INFILE`、`KILL` 这些能被 AI 无审批执行。与上面 DANGER_SQL 合并使用。
//
// ⚠️ **这是明知代价的取舍**：名单按首词匹配、不做子句解析，所以 AI 的
//   `CREATE TABLE ...`、`SET @var = 1` 也会被问一次（面板上多点一下「允许」）。
// 用户已明确接受「宁可多问一句」—— 提权语句漏问一次是不可逆的；
// 别看到 CREATE/SET 在这里就以为漏改，也别为了少问去猜子命令（DROP INDEX 与
// DROP TABLE 同险，SET @x 与 SET GLOBAL 不同险，但按首词分不开）。
// 普通写（INSERT / 带 WHERE 的 UPDATE / MERGE / COPY）不受影响，仍是 write。
const DANGER_SQL_EXTRA = new Set([
  "GRANT", "REVOKE", "CREATE", "RENAME", "SET", "LOAD", "KILL", "PURGE",
  "INSTALL", "UNINSTALL", "RESET", "SHUTDOWN", "FLUSH", "LOCK", "UNLOCK",
  "HANDLER", "CALL", "EXECUTE", "PREPARE", "DEALLOCATE", "ANALYZE", "OPTIMIZE",
  "REPAIR", "CHECK", "CHECKSUM",
]);

// 严重度排序：批量取最大值
const SEVERITY = { read: 0, write: 1, danger: 2 };

// ── 策略 ──────────────────────────────────────────────────────────

const DEFAULT_ACTIONS = { read: "allow", write: "allow", danger: "ask" };

/**
 * 策略对象的**规范形状**，与 parsePolicy 的返回值、落盘文件同形。
 *
 * 早先 defaultPolicy 只返回三个档位，而 parsePolicy 要 {version, default, …} ——
 * 两者形状不同，`setConnectionAction(defaultPolicy())` 得到的是一个既没有
 * version 也没有 default 的混血对象，落盘后 parsePolicy 判「未知版本」整体回落，
 * **连接级覆盖静默丢失**（「总是允许」形同虚设）。默认值必须与规范形状一致。
 */
function defaultPolicy() {
  return { version: POLICY_VERSION, default: { ...DEFAULT_ACTIONS }, connections: {} };
}

function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/** 一组 {read/write/danger} 是否全部合法（缺省字段合法 —— 只覆盖出现的字段）。 */
function validTierMap(m) {
  if (!isPlainObject(m)) return false;
  return Object.entries(m).every(([k, v]) => TIERS.includes(k) && ACTIONS.includes(v));
}

/**
 * 解析策略文件文本。任一环节不合法 → 整个回落默认，**不采用文件里的部分内容**：
 * 半个配置生效比没有配置更容易让人误判松紧。
 */
function parsePolicy(rawText) {
  if (typeof rawText !== "string" || rawText.trim() === "") return defaultPolicy();
  let obj;
  try {
    obj = JSON.parse(rawText);
  } catch {
    return defaultPolicy();
  }
  if (!isPlainObject(obj) || obj.version !== POLICY_VERSION) return defaultPolicy();
  const def = obj.default === undefined ? DEFAULT_ACTIONS : obj.default;
  if (!validTierMap(def)) return defaultPolicy();
  const conns = obj.connections === undefined ? {} : obj.connections;
  if (!isPlainObject(conns)) return defaultPolicy();
  for (const m of Object.values(conns)) {
    if (!validTierMap(m)) return defaultPolicy();
  }
  return {
    version: POLICY_VERSION,
    default: { ...DEFAULT_ACTIONS, ...def },
    connections: conns,
  };
}

/** 某连接的有效三档：默认值叠加该连接的覆盖。 */
function effectivePolicy(policy, connectionId) {
  const base = (policy && policy.default) || DEFAULT_ACTIONS;
  const over = (policy && policy.connections && policy.connections[connectionId]) || {};
  return { read: base.read, write: base.write, danger: base.danger, ...over };
}

/** 不可变更新：返回新策略对象，调用方用它落盘。 */
function setConnectionAction(policy, connectionId, tier, action) {
  if (!TIERS.includes(tier)) throw new Error(`未知 tier：${tier}`);
  if (!ACTIONS.includes(action)) throw new Error(`未知 action：${action}`);
  const src = isPlainObject(policy) && policy.default ? policy : defaultPolicy();
  const cur = (src.connections && src.connections[connectionId]) || {};
  return {
    ...src,
    connections: { ...(src.connections || {}), [connectionId]: { ...cur, [tier]: action } },
  };
}

// ── 危险判定 ──────────────────────────────────────────────────────

/** 首词大写（忽略前导空白）。空串 → ""。 */
function firstWord(text) {
  const s = String(text == null ? "" : text).trimStart();
  const m = /^\S+/.exec(s);
  return m ? m[0].toUpperCase() : "";
}

function classifyRedisCommand(command) {
  const w = firstWord(command);
  return DANGER_REDIS.has(w) ? "danger" : "write";
}

/**
 * 去掉前导注释与空白（`--...\n` 与 `/*...*\/`，可连续多段）。
 * 判定器不做完整 SQL 解析，只为了「首关键字」不被注释骗过去。
 */
function stripLeadingComments(sql) {
  let s = sql;
  for (;;) {
    s = s.replace(/^\s+/, "");
    if (s.startsWith("--")) {
      const nl = s.indexOf("\n");
      s = nl === -1 ? "" : s.slice(nl + 1);
      continue;
    }
    if (s.startsWith("/*")) {
      const end = s.indexOf("*/", 2);
      s = end === -1 ? "" : s.slice(end + 2);
      continue;
    }
    return s;
  }
}

function classifySql(sql) {
  const body = stripLeadingComments(String(sql == null ? "" : sql));
  const kw = firstWord(body);
  // 没有首关键字（空串 / 纯注释）= 解析拿不准。spec：拿不准按 danger（fail closed）。
  // 缺参数的情形在闸门一侧已由 `statements.length === 0` 提前放行，这里只兜住
  // 「参数给了但内容是空/注释」。
  if (kw === "") return "danger";
  if (DANGER_SQL.has(kw) || DANGER_SQL_EXTRA.has(kw)) return "danger";
  if (kw === "DELETE" || kw === "UPDATE") {
    // 只看全文有没有独立的 WHERE 词。字面量里的 'where' 也算「有」：
    // 误判成 danger 只是多问一次；误判成 write 是漏问 —— 两种错的代价不对称。
    if (!/\bWHERE\b/i.test(body)) return "danger";
    return "write";
  }
  if (READ_SQL.has(kw)) return "read";
  return "write";
}

function classifyBatch(statements) {
  const list = Array.isArray(statements) ? statements : [];
  let worst = "read";
  for (const s of list) {
    const k = classifySql(s);
    if (SEVERITY[k] > SEVERITY[worst]) worst = k;
    if (worst === "danger") break;
  }
  return worst;
}

// ── 审批状态机 ────────────────────────────────────────────────────

/** 去重键用的 detail 规范化：去首尾空白并压缩内部空白。 */
function normalizeDetail(detail) {
  return String(detail == null ? "" : detail).trim().replace(/\s+/g, " ");
}

const CODE_DENIED = "AI_APPROVAL_DENIED";
const CODE_TIMEOUT = "AI_APPROVAL_TIMEOUT";

/**
 * 内存态审批队列。`now` / `idGen` 可注入，测试用假时钟，生产不装定时器 ——
 * 超时由下一次操作（listPending / request / expire）顺带清理，避免常驻 timer
 * 在进程里挂住。
 */
function createApprovalQueue({ now = Date.now, timeoutMs = 45000, dedupeWindowMs = 300000, idGen } = {}) {
  let seq = 0;
  const genId = typeof idGen === "function" ? idGen : () => `ap-${now()}-${++seq}`;
  /** id → { entry, resolve, waiters } */
  const items = new Map();
  /** 去重键 → { id, createdAt } */
  const recent = new Map();

  function finish(rec, result) {
    if (!items.has(rec.entry.id)) return;
    items.delete(rec.entry.id);
    rec.resolve(result);
  }

  function expireAll() {
    const t = now();
    for (const rec of [...items.values()]) {
      // t === expiresAt 还不算过期（「等满 45s」才超时）
      if (t > rec.entry.expiresAt) finish(rec, { ok: false, code: CODE_TIMEOUT });
    }
  }

  function request({ tool, connectionId, connectionName, database, detail, tier = "danger" } = {}) {
    expireAll();
    const key = `${connectionId}\u0000${tool}\u0000${normalizeDetail(detail)}`;
    const t = now();
    const hit = recent.get(key);
    if (hit && t - hit.createdAt < dedupeWindowMs) {
      const existing = items.get(hit.id);
      if (existing) return existing.promise;
    }

    const id = genId();
    // tier 必须随项保存：审批端点要据此决定「总是允许」写哪一档。
    // 不存的话端点只能按 danger 兜底 —— 用户批准的是 UPDATE(WHERE)（write 档），
    // 却会把 danger 档放开，等于越权放行了 DROP/FLUSHALL。
    const entry = {
      id,
      tool,
      connectionId,
      connectionName,
      database,
      detail,
      tier,
      createdAt: t,
      expiresAt: t + timeoutMs,
    };
    let resolve;
    const promise = new Promise((r) => {
      resolve = r;
    });
    items.set(id, { entry, resolve, promise });
    recent.set(key, { id, createdAt: t });
    return promise;
  }

  function listPending() {
    expireAll();
    return [...items.values()].map((r) => ({ ...r.entry }));
  }

  /** 返回给调用方的结果；未知 id 返回 null。 */
  function resolve(id, action, tier = "danger") {
    const rec = items.get(id);
    if (!rec) return null;
    if (action === "deny") {
      finish(rec, { ok: false, code: CODE_DENIED });
      return { ok: false, code: CODE_DENIED };
    }
    if (action === "allow_always") {
      const applyAllow = { connectionId: rec.entry.connectionId, tier };
      finish(rec, { ok: true });
      return { ok: true, applyAllow };
    }
    // allow_once（以及任何其它非 deny 动作按放行一次处理）
    finish(rec, { ok: true });
    return { ok: true, applyAllow: undefined };
  }

  function expire() {
    expireAll();
  }

  /** 进程重启 / 关闭：所有 pending 按拒绝收尾 —— 查不到审批就是拒绝。 */
  function resetAll() {
    for (const rec of [...items.values()]) finish(rec, { ok: false, code: CODE_DENIED });
    recent.clear();
  }

  return { request, listPending, resolve, expire, resetAll };
}

module.exports = {
  defaultPolicy,
  parsePolicy,
  effectivePolicy,
  setConnectionAction,
  classifyRedisCommand,
  classifySql,
  classifyBatch,
  createApprovalQueue,
  // 面板手动执行的危险判定（lib/sql-danger.cjs）复用这两份名单：AI 闸门与
  // 面板必须问同一批语句，各写一份必然漂移。只读导出，别拿去改。
  DANGER_SQL,
  DANGER_SQL_EXTRA,
  stripLeadingComments,
};
