// dbx 插件后台服务
//
// 职责：
//   ① 作为**宿主插件进程**：打印 `PLUGIN_PORT=`，提供 `/__mcp` 端点给 AI 调工具
//   ② 作为**面板后端**：提供 /api/* 给 panel.html（连接列表、执行 SQL、权限设置）
//   ③ 管理**内嵌的 dbx-mcp.exe** 子进程：一个 stdio MCP 客户端
//
// 为什么走子进程而不是自己实现数据库驱动：
//   DBX（Apache-2.0）已经写好了 100+ 数据库的原生驱动，而且它的 MCP server
//   本身就是一个可独立运行的二进制。重新实现一遍既不可能更全，也守不住。
//
// 为什么插件不直接把 dbx-mcp 暴露给宿主：
//   1. 宿主的插件工具契约是 HTTP `/__mcp`，不是 stdio
//   2. 凭据密钥（DBX_SECRET_KEY）只该留在本进程，不下发给面板 iframe
//   3. 要能按连接收窄权限、记审计日志 —— 这些只能在中间层做

const http = require("node:http");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");
const { applyQueryView } = require("./lib/sort-filter.cjs");
const erSql = require("./lib/er-sql.cjs");
const { buildGraph } = require("./lib/er-graph.cjs");
const { parseObjectList } = require("./lib/object-list.cjs");
const { buildTableDetail } = require("./lib/table-detail.cjs");
const schemaDiff = require("./lib/schema-diff.cjs");
const { buildSyncPlan } = require("./lib/schema-sync.cjs");
const { validateExplainTarget, planStatement } = require("./lib/plan-sql.cjs");
const { buildSqlitePlan, PLAN_COLS } = require("./lib/plan-sqlite.cjs");
const { buildMysqlPlan } = require("./lib/plan-mysql.cjs");
const importParse = require("./lib/import-parse.cjs");
const sqlFile = require("./lib/sql-file.cjs");
const { findDangerousStatements } = require("./lib/sql-danger.cjs");
const { buildPageSql, buildCountSql, isProbablySelect } = require("./lib/page-sql.cjs");
const {
  dialectOf,
  quoteIdent,
  sqlLiteral,
  MAX_CHANGES,
} = require("./lib/sql-escape.cjs");
const aiSafety = require("./lib/ai-safety.cjs");
const enginePolicy = require("./lib/engine-policy.cjs");
const dataDirLib = require("./lib/data-dir.cjs");
const tunnelConfig = require("./lib/tunnel-config.cjs");

const PLUGIN_ROOT = __dirname;
/**
 * 数据目录（密钥、引擎库、查询历史、AI 策略）。
 *
 * ⚠️ **不能放在插件目录里**：宿主更新插件 = 删掉 `plugins/<name>` 再解新包
 * （install_plugin_package），放里面会被**每次更新清空** —— 用户实测「每升一版
 * 就要重填连接」。新位置是宿主的 `plugins-data/<name>`：更新不动、卸载才清。
 *
 * `DBX_DATA_DIR` 仍然可以覆盖（测试必须能指到临时目录，否则契约测试会搅乱真实配置）。
 */
const DATA_DIR = dataDirLib.resolveDataDir({
  pluginRoot: PLUGIN_ROOT,
  platform: process.platform,
  env: process.env,
});
// 老用户的连接还在旧位置（插件目录下 .data，含 secret.key）——整份迁过来。
// 只在非覆盖模式下做；migrateLegacyData 绝不覆盖已有目标。
if (!process.env.DBX_DATA_DIR?.trim()) {
  const migration = dataDirLib.migrateLegacyData(path.join(PLUGIN_ROOT, ".data"), DATA_DIR, fs);
  if (migration.migrated) log("数据已迁到新位置：" + DATA_DIR);
  else if (migration.reason && !["no-legacy", "target-exists", "same-dir"].includes(migration.reason)) {
    log("数据迁移跳过（" + migration.reason + "），旧目录仍在：" + path.join(PLUGIN_ROOT, ".data"));
  }
}
const DBX_EXE = path.join(PLUGIN_ROOT, "vendor", "win32-x64", "dbx-mcp.exe");
const KEY_FILE = path.join(DATA_DIR, "secret.key");

// ── AI 安全闸门：策略文件 / 审批队列 ───────────────────────────────
//
// 这部分是插件自己的**最后一道**人工闸门（Claude 权限层在 bypass 之后就不问了，
// 引擎又是 defaultAccess:"full"）。纯逻辑在 lib/ai-safety.cjs，这里只做文件读写、
// 连接解析与 HTTP 接线。
//
// 三个易错点的取舍：
//   · 策略文件写用「临时文件 + rename」原子替换 —— 写一半崩溃时旧文件必须完好，
//     否则 parsePolicy 回落默认会把用户设的 danger=deny 静默清掉。
//   · 审批**不阻塞** —— 早期版本让调用挂起等用户点，但宿主 MCP 桥只等 10s
//     （apps/gui/src-tauri/src/mcp.rs 的 recv_timeout）。用户超过 10s 才点，就会
//     「AI 收到超时、命令却执行了」。现在一律立即返回 PENDING + host 动作把审批
//     面板弹出来；用户点允许后铸一枚一次性许可，AI 重试同一条命令即可执行。
//   · 拒绝留 60s 标记：用户刚拒完，AI 立即重试不该又弹一次面板。

const AI_POLICY_FILE = path.join(DATA_DIR, "ai-safety.json");
/** 待批项在面板里保留多久（过期即从列表消失，AI 重试会重新排队）。 */
const AI_APPROVAL_TIMEOUT_MS = 45000;
/** 「允许一次」铸的许可有效期 —— AI 可能过一会儿才重试。 */
const AI_PERMIT_TTL_MS = 5 * 60 * 1000;
/** 拒绝标记：这段时间内同一条命令直接返回拒绝，不重复入队/弹窗。 */
const AI_DENIAL_TTL_MS = 60 * 1000;
/** 审批面板（插件自己声明的浮窗面板）。host 动作把它弹出来。 */
const AI_APPROVAL_PANEL_ID = "ai-approvals";

/** 解析策略文件；缺失/损坏都走 parsePolicy 的 fail-closed 回落。 */
function readAiPolicy() {
  let raw = "";
  try { raw = fs.readFileSync(AI_POLICY_FILE, "utf8"); } catch { /* 缺文件 → 默认 */ }
  return aiSafety.parsePolicy(raw);
}

/**
 * 原子写：先写同目录临时文件，再 rename 覆盖。失败时旧文件保持原样，
 * 临时文件尽力删除（不让 `.tmp.<pid>.<rand>` 越积越多）。
 */
function writeAiPolicy(policy) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${AI_POLICY_FILE}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(policy, null, 2), "utf8");
    fs.renameSync(tmp, AI_POLICY_FILE);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* 已经没了 */ }
    throw e;
  }
  return policy;
}

/** 首次启动创建默认策略文件。失败只记日志 —— 读路径仍会回落默认值。 */
function ensureAiPolicyFile() {
  try {
    if (fs.existsSync(AI_POLICY_FILE)) return;
    writeAiPolicy(aiSafety.defaultPolicy());
  } catch (e) {
    log("创建 AI 策略文件失败:", e?.message);
  }
}

const approvalQueue = aiSafety.createApprovalQueue({ timeoutMs: AI_APPROVAL_TIMEOUT_MS });

/**
 * 一次性许可 / 拒绝标记 —— 都按「连接 + 工具 + 规范化命令」作键。
 *
 * 为什么许可必须由**人**铸：这条链路不经过 Claude 权限层（bypass 下它不弹），
 * 所以插件的许可就是唯一凭证。插件只在 POST /api/ai-approvals 被面板调用时铸它，
 * AI 无从自行铸造（两步令牌那种「模型自己走完第二步」不算真授权）。
 */
const aiPermits = new Map();   // key → 到期时间戳
const aiDenials = new Map();   // key → 到期时间戳

/** 判等用的规范化：去首尾空白 + 压缩内部空白（与审批队列去重键同一套）。 */
function aiApprovalKey(connectionId, toolName, detail) {
  return `${connectionId}\u0000${toolName}\u0000${String(detail ?? "").trim().replace(/\s+/g, " ")}`;
}

/** 读一次许可；命中即消费（一次性）。 */
function consumeAiPermit(key) {
  const until = aiPermits.get(key);
  if (!until) return false;
  aiPermits.delete(key);
  return until > Date.now();
}

/** 是否处在拒绝冷却期。 */
function inAiDenialCooldown(key) {
  const until = aiDenials.get(key);
  if (!until) return false;
  if (until <= Date.now()) { aiDenials.delete(key); return false; }
  return true;
}

// ── 日志 ──────────────────────────────────────────────────────────
// 宿主读 stdout 的第一行拿端口，其余行会被当成日志。**端口必须只打印一次**。

function log(...args) {
  console.error("[dbx]", ...args);
}

// ── 密钥 ──────────────────────────────────────────────────────────
//
// dbx-mcp 在 Windows 上默认要读系统凭据存储（keyring），而我们是独立构建、
// 没有编译那个 feature —— 会报 KEY_PROVIDER_UNAVAILABLE。它的 `DBX_SECRET_KEY`
// 环境变量可以绕过：接受 64 位 hex。
//
// 密钥文件权限按"只有当前用户可读"设置 —— 它保护的是连接密码。

/**
 * 让引擎的 MCP 访问策略允许写操作。
 *
 * dbx-mcp 默认 `defaultAccess: "read"` —— 连 CREATE TABLE 都会被 SQL_BLOCKED 拦掉。
 * 面板要做写操作（建表、改数据）就必须放宽。
 *
 * 策略存在引擎自己的 SQLite（`<dataDir>/dbx.db` 的 `app_settings` 表）里。
 * 我们**只在策略缺失时写入**，用户若通过引擎改过就尊重用户的设置。
 *
 * 为什么不是无脑写 full：那个值同时也管着 AI 工具的权限。把「面板能不能写」
 * 和「AI 能不能写」分开是更好的设计，但那需要引擎支持 per-caller 策略 ——
 * 当前版本没有。第一版先用 full，并在插件说明里讲清楚。
 */
function ensureWritePolicy() {
  const dbPath = path.join(DATA_DIR, "dbx.db");
  let db = null;
  try {
    // better-sqlite3 不在插件依赖里；用 node 内置的 sqlite（Node 22+）
    const { DatabaseSync } = require("node:sqlite");
    db = new DatabaseSync(dbPath);
    db.exec(`CREATE TABLE IF NOT EXISTS app_settings (id INTEGER PRIMARY KEY, settings_json TEXT)`);
    const row = db.prepare("SELECT settings_json FROM app_settings WHERE id = 1").get();
    if (row && row.settings_json) {
      const parsed = JSON.parse(row.settings_json);
      // 已有策略，尊重它 —— 用户通过「AI 引擎权限」设了 read 后，
      // 下次启动这里直接返回，绝不写回 full（ticket 03 的保证）。
      if (parsed && parsed.mcp_access_policy) return;
    }
    // 默认对象只在 lib/engine-policy.cjs 定义一份，UI 补全时用的是同一份
    const policy = enginePolicy.defaultAccessPolicy();
    db.prepare("INSERT OR REPLACE INTO app_settings (id, settings_json) VALUES (1, ?)")
      .run(JSON.stringify({ mcp_access_policy: policy }));
    log("已写入默认访问策略（允许写）");
    return true;         // 调用方据此重启引擎让策略生效
  } catch (e) {
    // 引擎还没建库（首次运行）时 dbx.db 不存在 —— 等它自己建好再写
    log("设置访问策略失败（引擎可能还没建库）:", e?.message);
    return false;
  } finally {
    try { db?.close(); } catch { /* 已经关了 */ }
  }
}

// ── 引擎访问策略读写（ticket 03；纯逻辑在 lib/engine-policy.cjs）─────

/** 读 `app_settings.settings_json` 原文；库/行不存在 → null（交给纯逻辑回落 full）。 */
function readEngineSettingsJson() {
  const dbPath = path.join(DATA_DIR, "dbx.db");
  let db = null;
  try {
    const { DatabaseSync } = require("node:sqlite");
    db = new DatabaseSync(dbPath, { readOnly: true });
    const row = db.prepare("SELECT settings_json FROM app_settings WHERE id = 1").get();
    return row?.settings_json ?? null;
  } catch {
    // 引擎还没建库（首次运行）/ 没有表 → 按「没设置过」处理
    return null;
  } finally {
    try { db?.close(); } catch { /* 已经关了 */ }
  }
}

/** 引擎当前档位（none/read/write/full）。 */
function readEngineDefaultAccess() {
  return enginePolicy.readDefaultAccess(readEngineSettingsJson());
}

/**
 * 写档位：只改 `mcp_access_policy.defaultAccess`，其余原样回写。
 *
 * 读-改-写在同一个连接里做；首次运行引擎还没建库时先建表（与
 * ensureWritePolicy 同形状），因为用户也可能先打开设置页再连库。
 * 写失败就抛 —— 端点据此返回错误，绝不假装保存成功。
 */
function writeEngineDefaultAccess(level) {
  const dbPath = path.join(DATA_DIR, "dbx.db");
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS app_settings (id INTEGER PRIMARY KEY, settings_json TEXT)`);
    const row = db.prepare("SELECT settings_json FROM app_settings WHERE id = 1").get();
    const nextJson = enginePolicy.withDefaultAccess(row?.settings_json ?? null, level);
    db.prepare("INSERT OR REPLACE INTO app_settings (id, settings_json) VALUES (1, ?)").run(nextJson);
  } finally {
    try { db.close(); } catch { /* 已经关了 */ }
  }
}

function ensureSecretKey() {
  try {
    const existing = fs.readFileSync(KEY_FILE, "utf8").trim();
    if (/^[0-9a-f]{64}$/i.test(existing)) return existing;
    log("密钥文件格式不对，重新生成（旧数据将无法解密）");
  } catch {
    // 不存在 → 生成
  }
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const key = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(KEY_FILE, key, { mode: 0o600 });
  try { fs.chmodSync(KEY_FILE, 0o600); } catch { /* Windows 上 chmod 有限，忽略 */ }
  return key;
}

// ── SSH 隧道：写引擎连接配置 ──────────────────────────────────────
//
// 隧道是 `connections.config_json` 的 `transport_layers[0]`（纯逻辑在
// lib/tunnel-config.cjs）。**直接写引擎库是本档最大的风险**：
//
//   · 只改 `transport_layers`，其余键原样回写（见 applyTunnelToConfig）
//   · 写前备份 `dbx.db` → `dbx.db.bak-<ts>`，只留最近 3 份
//   · 改完 `dbx.stop()`，下一次调用自动 start() —— 引擎**只在启动时**读配置，
//     不重启的话内存里还是旧连接
//
// 为什么要先 stop 再读写：引擎（dbx-mcp）用 WAL 模式开着 dbx.db。`stop()` 是
// kill 子进程，退出时 SQLite 会 checkpoint 并清掉 -wal；**必须等它真的退出**
// （见 stopDbxAndWait），否则我们复制的备份里没有 WAL 里最新的连接配置，
// 用 DatabaseSync 写回时也可能与引擎的写入交错。写完之后不急着 start：
// 端点返回的数据都来自我们自己刚写的内容，下次任何 RPC 会重新拉起引擎并读新配置。

const TUNNEL_BACKUP_KEEP = 3;

/**
 * stop 引擎并等子进程真的退出（stop 只是 kill，不等 exit）。
 *
 * 备份要先于「停下」不可行（引擎还在写盘时复制 = 拿到半个 WAL 快照），
 * 所以顺序固定为：stop → 等退出 → 备份 → 读改写。
 */
function stopDbxAndWait(timeoutMs = 5000) {
  const child = dbx.child;
  if (!child) { dbx.stop(); return Promise.resolve(); }
  const exited = new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    child.once("exit", () => resolve());
  });
  dbx.stop();
  return Promise.race([exited, new Promise((r) => setTimeout(r, timeoutMs).unref())]);
}

/** 把 dbx.db 复制成 dbx.db.bak-<ts>，只留最近 TUNNEL_BACKUP_KEEP 份。 */
function backupEngineDb() {
  const dbPath = path.join(DATA_DIR, "dbx.db");
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const bak = `${dbPath}.bak-${ts}`;
  fs.copyFileSync(dbPath, bak);
  const baks = fs.readdirSync(DATA_DIR)
    .filter((f) => f.startsWith("dbx.db.bak-"))
    .sort()
    .map((f) => path.join(DATA_DIR, f));
  for (const old of baks.slice(0, Math.max(0, baks.length - TUNNEL_BACKUP_KEEP))) {
    try { fs.unlinkSync(old); } catch { /* 已删 */ }
  }
  return bak;
}

/** 从引擎库读一个连接的 config_json；没有这个连接返回 null。 */
function readConnectionConfig(connectionId) {
  const dbPath = path.join(DATA_DIR, "dbx.db");
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(dbPath);
  try {
    const row = db.prepare("SELECT config_json FROM connections WHERE id = ?").get(connectionId);
    return row ? String(row.config_json) : null;
  } finally {
    db.close();
  }
}

/** 取当前 ssh 层（没有 → null）。坏 JSON 当「没有」，不让 get 端点报错。 */
function currentTunnelLayer(connectionId) {
  let cfg;
  try { cfg = JSON.parse(readConnectionConfig(connectionId) ?? "null"); } catch { return null; }
  const layers = cfg && Array.isArray(cfg.transport_layers) ? cfg.transport_layers : [];
  return layers.find((l) => l && l.type === "ssh") || null;
}

/** 写回 config_json。用事务包住单条 UPDATE —— 失败不留半截。 */
function writeConnectionConfig(connectionId, configJson) {
  const dbPath = path.join(DATA_DIR, "dbx.db");
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(dbPath);
  try {
    db.exec("BEGIN IMMEDIATE");
    const info = db.prepare("UPDATE connections SET config_json = ? WHERE id = ?").run(configJson, connectionId);
    db.exec("COMMIT");
    return Number(info.changes) > 0;
  } catch (e) {
    try { db.exec("ROLLBACK"); } catch { /* 事务没开成 */ }
    throw e;
  } finally {
    db.close();
  }
}

// ── dbx-mcp 子进程（stdio MCP 客户端）─────────────────────────────
//
// 协议：JSON-RPC 2.0，每行一条消息。只实现我们需要的：initialize / tools/list /
// tools/call。没有 notifications 的反向处理 —— dbx-mcp 的进度通知我们用不上。

class DbxClient {
  constructor() {
    this.child = null;
    this.buf = "";
    this.pending = new Map();
    this.nextId = 0;
    this.ready = null;
    this.ensuredPolicy = false;   // 每次 launch 最多写/检查一次策略（见 _start）
    this.policyManaged = false;   // 用户经界面设过档位（ticket 03）：首启补写让位
  }

  /** 启动并握手。重复调用复用同一个 Promise。 */
  start() {
    if (this.ready) return this.ready;
    this.ready = this._start().catch((e) => {
      this.ready = null;        // 失败后允许重试
      throw e;
    });
    return this.ready;
  }

  async _start() {
    if (!fs.existsSync(DBX_EXE)) {
      throw new Error(
        `找不到内嵌的数据库引擎：${DBX_EXE}\n` +
        `这通常是安装包不完整。重新安装插件可修复。`,
      );
    }

    this.child = spawn(DBX_EXE, [], {
      env: {
        ...process.env,
        DBX_DATA_DIR: DATA_DIR,
        DBX_SECRET_KEY: ensureSecretKey(),
      },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk) => this._onData(chunk));
    this.child.stderr.setEncoding("utf8");
    this.child.stderr.on("data", (s) => {
      // dbx-mcp 的 stderr 是 tracing 日志，噪声很大，只在看起来像错误时转出
      if (/error|panic|failed/i.test(s)) log("引擎:", s.trim().slice(0, 400));
    });
    const me = this.child;
    me.on("exit", (code) => {
      // 只处理**当前这个**子进程的退出。主动重启后 this.child 已经是新进程，
      // 旧进程的 exit 事件不该去清新一代的状态（否则 ready 被打回 null，
      // 外层看到"引擎已退出"）。用闭包捕获的 me 做身份比对。
      if (this.child !== me) {
        log("旧引擎进程退出（重启中），忽略");
        return;
      }
      log("引擎退出，code =", code);
      this.child = null;
      this.ready = null;
      for (const [, p] of this.pending) p.reject(new Error("数据库引擎已退出"));
      this.pending.clear();
    });

    const init = await this._rpc("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "claude-code-dbx-plugin", version: "0.1.0" },
    });
    this._send({ jsonrpc: "2.0", method: "notifications/initialized" });

    // 第一次把连接列表拉一遍 —— 引擎会在这时创建 dbx.db。
    // 之后才能往里写访问策略（策略在引擎自己的库里）。
    try { await this._rpc("tools/call", { name: "dbx_list_connections", arguments: {} }); }
    catch { /* 新库还没连接，正常 */ }

    // 引擎只在**启动时**读策略，写完必须重启它一次。加锁存避免"写完重启、
    // 重启后又判定要写"这种循环 —— 但**只在真的写成功时**锁存：
    //   · 写成功 → 锁存，重启一次；此后不再重复重启
    //   · 写失败（引擎还没建库等）→ 不锁存，下次握手仍可重试
    // 顺序很重要：先置位再调用的写法会让「一次失败」永久放弃写策略。
    //
    // ticket 03：用户经界面改过档位后（this.policyManaged）就不再走这一步 ——
    // 用户设定的档位就是最终状态，不因为「顺便启动引擎」而被改写/重启。
    if (!this.ensuredPolicy && !this.policyManaged && ensureWritePolicy()) {
      this.ensuredPolicy = true;
      // 策略刚写进去，引擎进程里的旧值不会自己刷新 → 重启一次让它重新读
      log("访问策略已更新，重启引擎使其生效");
      this._hardRestart();
      return this._start();
    }

    log("引擎就绪:", init?.serverInfo?.name, init?.serverInfo?.version);
    return init;
  }

  /** 杀掉子进程但不清理 ready（_start 重入用）。 */
  _hardRestart() {
    if (this.child) { try { this.child.kill(); } catch { /* 已退出 */ } }
    this.child = null;
    if (this.buf) this.buf = "";
    for (const [, p] of this.pending) p.reject(new Error("引擎重启中"));
    this.pending.clear();
  }

  _onData(chunk) {
    this.buf += chunk;
    let i;
    while ((i = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.id != null && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else p.resolve(msg.result);
      }
    }
  }

  _send(obj) {
    if (!this.child) throw new Error("数据库引擎未启动");
    this.child.stdin.write(JSON.stringify(obj) + "\n");
  }

  _rpc(method, params, timeoutMs = 60000) {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        this._send({ jsonrpc: "2.0", id, method, params });
      } catch (e) {
        this.pending.delete(id);
        reject(e);
        return;
      }
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`数据库引擎响应超时（${method}）`));
        }
      }, timeoutMs);
      // 不 unref 的话这条 60s 定时器会把事件循环钉住：请求早就返回了，进程却要等
      // 它烧完才退出（测试里表现为用例全绿但 `node --test` 挂到超时）。
      if (timer.unref) timer.unref();
    });
  }

  /**
   * 调工具，返回**完整 MCP 结果**（content + structuredContent）。
   *
   * 为什么要 structuredContent：引擎把原始 `QueryResult` 以 JSON 放在
   * `structuredContent.result` 里（columns / rows / affected_rows /
   * execution_time_ms / truncated …）。用它就不用解析 markdown 表格 ——
   * 那种解析是从文本反推：数字会变字符串、NULL 和字面量 "NULL" 分不开、
   * 单元格里含 `|` 会把列切断。结构化输出没有这些问题。
   *
   * 需要字符串的调用方用 callTool()（仍取 content[0].text）。
   */
  async callToolRaw(name, args) {
    await this.start();
    const r = await this._rpc("tools/call", { name, arguments: args || {} });
    if (r?.isError) {
      const text = (r?.content || [])
        .map((c) => (c.type === "text" ? c.text : ""))
        .join("\n");
      throw new Error(text || "数据库引擎返回错误");
    }
    return r;
  }

  async callTool(name, args) {
    const r = await this.callToolRaw(name, args);
    return (r?.content || [])
      .map((c) => (c.type === "text" ? c.text : JSON.stringify(c)))
      .join("\n");
  }

  async listTools() {
    await this.start();
    const r = await this._rpc("tools/list", {});
    return r?.tools || [];
  }

  stop() {
    if (this.child) { try { this.child.kill(); } catch { /* 已经没了 */ } }
    this.child = null;
    this.ready = null;
  }
}

const dbx = new DbxClient();

// ── 连接缓存 ──────────────────────────────────────────────────────
//
// 名字 → id。面板/AI 都用 id，但 dbx-mcp 的多数工具接受 name 或 id，
// 这里统一成 id，避免"同名连接"带来的歧义。

let connCache = { at: 0, list: [] };

/**
 * 记录的 `type` 必须是**引擎的 db_type**（sqlite / mysql / postgres …），
 * 不是展示名 —— 变更与导出都按它定方言。引擎的 markdown 表格和
 * structuredContent 都带这个字段（列名分别是 `Type` / `db_type`），
 * 统一收敛成 `type`。
 */
async function listConnections(force = false) {
  if (!force && Date.now() - connCache.at < 5000) return connCache.list;
  let list;
  try {
    const raw = await dbx.callToolRaw("dbx_list_connections", {});
    const struct = raw?.structuredContent?.connections;
    if (Array.isArray(struct)) {
      // 结构化输出更可靠：连接名里含 `|` 也不会把表格解析切错
      list = struct.map((c) => ({ ...c, type: c.db_type ?? c.type ?? "" }));
    } else {
      const text = (raw?.content || [])
        .map((c) => (c.type === "text" ? c.text : ""))
        .join("\n");
      list = parseConnectionTable(text);
    }
  } catch (e) {
    // 策略重启等瞬间引擎不可用 —— 不要因此把已有缓存清空（面板会闪一下"没有连接"）
    log("拉取连接列表失败:", e?.message);
    return connCache.list;
  }
  connCache = { at: Date.now(), list };
  return list;
}

/** 连接记录的方言；认不出（或记录缺类型）返回 null = 不支持写操作/需要方言的功能。 */
async function connectionDialect(connectionId) {
  const id = await resolveId(connectionId);
  const hit = (await listConnections()).find((c) => c.id === id);
  return { id, dbType: hit?.type ?? null, dialect: dialectOf(hit?.type) };
}

/** 解析 dbx_list_connections 的 markdown 表格。 */
function parseConnectionTable(md) {
  const out = [];
  const lines = String(md).split("\n").filter((l) => l.trim().startsWith("|"));
  if (lines.length < 3) return out;
  const cells = (l) => l.split("|").slice(1, -1).map((c) => c.trim());
  const head = cells(lines[0]).map((h) => h.toLowerCase());
  for (const line of lines.slice(2)) {
    const row = cells(line);
    const rec = {};
    head.forEach((h, i) => { rec[h] = row[i] ?? ""; });
    if (rec.id) out.push(rec);
  }
  return out;
}

/**
 * 删除一个连接（面板用，/api/connections/remove）。
 *
 * spec P2 把 `dbx_remove_source` 从 AI 工具里移除了（不可逆：连加密保存的密码一起删，
 * AI 没有合理场景），但**面板的删除按钮仍需要它** —— 所以逻辑落在这里，不经 TOOLS。
 */
async function removeConnection(connectionId) {
  const id = await resolveId(connectionId);
  const text = await dbx.callTool("dbx_remove_connection", { connection_id: id });
  connCache.at = 0;
  return text;
}

/** 名字或 id 都能接受；找不到就报一个"你有哪些可选"的错。 */
async function resolveId(connectionId) {
  if (!connectionId) {
    const list = await listConnections();
    if (list.length === 0) throw new Error("还没有配置任何数据库连接。先用 dbx_add_source 添加一个。");
    if (list.length === 1) return list[0].id;
    throw new Error(
      `需要指定 connectionId。可用连接：\n` +
      list.map((c) => `  · ${c.id}  ${c.name} (${c.type})`).join("\n"),
    );
  }
  const list = await listConnections();
  const hit = list.find((c) => c.id === connectionId)
    || list.find((c) => c.name === connectionId);
  if (hit) return hit.id;
  throw new Error(
    `找不到连接「${connectionId}」。可用连接：\n` +
    (list.length ? list.map((c) => `  · ${c.id}  ${c.name} (${c.type})`).join("\n") : "  （没有）"),
  );
}

// ── AI 安全闸门（/__mcp 的唯一接缝）──────────────────────────────
//
// 所有 AI 工具调用都经过 handle() 的 /__mcp 分支，闸门就挂在那里、在调用
// `TOOLS[name]` **之前**。不要在每个工具内部各加一份：新加工具时漏接闸门
// 是必然发生的，而漏掉的可能性恰恰在「有人忘了复制那段代码」时最高。

/** 走闸门的工具 → 提取要判定的语句（read 类由判定器放行，这里不另列）。 */
function aiCallStatements(toolName, args) {
  if (toolName === "dbx_query") return args?.sql == null ? [] : [String(args.sql)];
  if (toolName === "dbx_query_batch") {
    return Array.isArray(args?.statements) ? args.statements.map((s) => String(s)) : [];
  }
  // Redis 的「语句」就是整条命令：单元素列表，判定器在 guardAiToolCall 里按工具分流。
  if (toolName === "dbx_redis_command") return args?.command == null ? [] : [String(args.command)];
  return null;   // null = 本工具不接闸门
}

/**
 * 闸门里「工具 + 语句 → 档位」的唯一分流点。
 *
 * **必须按工具选判定器**：`FLUSHALL` 用 classifySql 判只是 write（首词不在 SQL
 * 危险名单），用 classifyRedisCommand 才是 danger。选错了危险命令就直接放行。
 * 抽成函数是为了让测试能对这条分流做变异验证。
 */
function guardTierOf(toolName, statements) {
  if (toolName === "dbx_redis_command") return aiSafety.classifyRedisCommand(statements[0]);
  if (toolName === "dbx_query_batch") return aiSafety.classifyBatch(statements);
  // 判定结果只由语句决定。若将来出现「同语句按连接/方言不同危险度」，
  // 就在这里显式加参数，而不是先挂一个没人用的空位。
  return aiSafety.classifySql(statements[0]);
}

/** 取连接名/类型；解析失败返回 null（由调用方按「跳过」处理）。 */
async function aiConnectionInfo(connectionId) {
  try {
    const id = await resolveId(connectionId);
    const hit = (await listConnections()).find((c) => c.id === id);
    return { id, name: hit?.name ?? id, type: hit?.type ?? null };
  } catch {
    return null;
  }
}

const POLICY_TIERS = ["read", "write", "danger"];
const POLICY_ACTIONS = ["allow", "ask", "deny"];

/** PUT /api/ai-safety 的形状校验；返回错误字符串或 null。缺省字段合法，多余/非法字段拒绝。 */
function validatePolicyShape(body) {
  const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
  const tierMapOk = (m) => isObj(m) && Object.entries(m).every(
    ([k, v]) => POLICY_TIERS.includes(k) && POLICY_ACTIONS.includes(v),
  );
  if (!isObj(body)) return "策略必须是对象";
  if (body.version !== 1) return "version 必须为 1";
  if (body.default !== undefined && !tierMapOk(body.default)) {
    return "default 只接受 read / write / danger 三个字段，值只能是 allow / ask / deny";
  }
  if (body.connections !== undefined) {
    if (!isObj(body.connections)) return "connections 必须是对象";
    for (const [id, m] of Object.entries(body.connections)) {
      if (!tierMapOk(m)) return `连接 ${id} 的策略不合法（只接受 allow / ask / deny）`;
    }
  }
  return null;
}

/** 拒绝结果的统一形状：错误码 + 人话原因 + 下一步。 */
function aiReject(code, reason, next) {
  return { ok: false, code, error: `${code}: ${reason}${next ? ` ${next}` : ""}` };
}

/**
 * 让宿主把审批面板弹出来（面板没开也能用 —— 走响应里的 host 动作）。
 *
 * 旧版 GUI 不认这个动作（`dispatchPluginUplink` 返回 false，只记一条警告），
 * 那时用户仍可从 DBX 主面板的「AI 审批」入口进去。
 */
function openApprovalPanelAction() {
  return {
    kind: "open-panel",
    payload: {
      panelId: AI_APPROVAL_PANEL_ID,
      params: { view: "approvals" },
      width: 560,
      height: 620,
    },
  };
}

/**
 * 闸门：放行返回 `{ ok: true }`；拦截返回 `{ ok:false, code, error }`（带人话）。
 *
 * 只处理写与危险两档：read 类直接放行（本闸门不关心常规查询）。
 * 策略为 allow 的档位也直接放行。
 */
async function guardAiToolCall(toolName, args) {
  const statements = aiCallStatements(toolName, args);
  if (statements === null) return { ok: true };
  if (statements.length === 0) return { ok: true };   // 缺参数：让工具自己报「sql 必填」

  const info = await aiConnectionInfo(args?.connectionId);
  if (!info) return { ok: true };   // 解析不到连接：留给工具给出它自己更具体的错

  const tier = guardTierOf(toolName, statements);
  if (tier === "read") return { ok: true };

  const action = aiSafety.effectivePolicy(readAiPolicy(), info.id)[tier];
  if (action === "allow") return { ok: true };
  if (action === "deny") {
    return aiReject(
      "AI_APPROVAL_DENIED",
      `连接「${info.name}」的 ${tier} 档策略是「拒绝」，这次操作没有执行。`,
      "这是用户在设置里固定的策略；请转告用户，不要在未获指示时改用其它连接重试。",
    );
  }

  // action === "ask"：不阻塞（理由见文件头）。三种状态依次判：
  //   ① 用户已在面板里批准过同一条 → 消费许可，放行
  //   ② 用户刚拒绝过同一条（60s 内）→ 直接拒绝，别再弹面板
  //   ③ 否则入队（同参数去重）+ 让宿主把审批面板弹出来，立即返回 PENDING
  const detail = statements.join(";\n");
  const key = aiApprovalKey(info.id, toolName, detail);

  if (consumeAiPermit(key)) return { ok: true };

  if (inAiDenialCooldown(key)) {
    return aiReject(
      "AI_APPROVAL_DENIED",
      `用户在 DBX 审批面板里拒绝了这次操作（连接「${info.name}」）。`,
      "不要重试；把用户的决定转告给用户，等用户明确要求后再执行。",
    );
  }

  approvalQueue.request({
    tool: toolName,
    connectionId: info.id,
    connectionName: info.name,
    database: args?.database,
    tier,
    detail,
  });

  return {
    ok: false,
    code: "AI_APPROVAL_PENDING",
    error:
      "AI_APPROVAL_PENDING: 这次操作需要用户在审批面板里确认，已经排队（面板已为你弹出）。" +
      "操作**尚未执行**。用户点「允许一次」之后，重新调用完全相同的工具参数即可执行；" +
      "不要连续重试，先告诉用户去面板里处理。",
    host: [openApprovalPanelAction()],
  };
}

// ── 行数预算 ──────────────────────────────────────────────────────
//
// **AI 和面板必须分开管**，这是这一层的核心职责之一。
//
// 引擎（dbx-mcp）里的上限是给"唯一客户端"用的，而我们有两个消费方：
//   · AI（经插件的 mcpTools）—— 结果直接进模型上下文，必须小
//   · 面板（数据表格）—— 用户滚动查看，可以大得多
//
// 所以引擎侧放宽到 9000（面板用），AI 侧在**这里**钉死 1000。
// 别把这两条合并成一个常量，否则不是撑爆 AI、就是面板看不到数据。

/** AI 单次查询最多返回多少行。写进工具描述里，AI 据此规划。 */
const AI_MAX_ROWS = 1000;

/** 面板单次查询最多抓多少行（须 ≤ 引擎上限 9000）。 */
const PANEL_MAX_ROWS = 9000;

/**
 * 脚本（多语句）里**每条查询**最多返回多少行。
 *
 * 这是引擎侧的硬约束：`dbx_execute_query` 的工具描述写明多语句路由到 batch executor
 * 后「stay at 100 rows」，`max_rows` 对它们不生效。面板绕不过去，只能如实告诉用户，
 * 否则用户会以为数据只有 100 行（「没数据被当成好消息」的典型形态）。
 */
const SCRIPT_ROW_CAP = 100;

/**
 * 引擎 `results[]` 的一条 → 面板的 StatementResult（纯映射，不做判断）。
 *
 * 三个实测坑（见 spec D1c）：
 *   · 判失败**只能看 `execution_error === true`** —— 成功语句的 `error_message`
 *     也有值（存的是语句原文片段 `"1"`、`"3"`），拿它判会把成功语句全标红
 *   · `statement_index` 单条时可能为 null → 按 0
 *   · 没有结果集（DDL / 写入）时 `columns` 为空数组 → kind 是 message，带影响行数
 */
function toStatementResult(r) {
  const index = r?.statement_index ?? 0;
  const elapsedMs = Number(r?.execution_time_ms) || 0;
  if (r?.execution_error === true) {
    // 此处 error_message **就是**错误文本（与「成功语句里它存原文片段」是两种用法）。
    // 错误码从文本里提出来 —— 面板的错误块要显示它，空着用户就没法拿码去搜。
    const message = String(r?.error_message ?? "") || "执行出错";
    return {
      index,
      kind: "error",
      error: { message, code: errorCodeOf(message) },
      elapsedMs,
    };
  }
  const columns = (r?.columns || []).map((name, i) => ({
    name,
    type: r?.column_types?.[i] ?? null,
  }));
  if (columns.length === 0) {
    // 无结果集：DDL / UPDATE / INSERT / DELETE。rows 为空、只有影响行数。
    return {
      index,
      kind: "message",
      affectedRows: r?.affected_rows ?? null,
      elapsedMs,
    };
  }
  return {
    index,
    kind: "table",
    columns,
    rows: Array.isArray(r?.rows) ? r.rows : [],
    truncated: !!r?.truncated,
    elapsedMs,
  };
}

function clampAiRows(requested) {
  const n = Number(requested);
  if (!Number.isFinite(n) || n <= 0) return AI_MAX_ROWS;
  return Math.min(Math.floor(n), AI_MAX_ROWS);
}

// ── 面板结果缓存 ──────────────────────────────────────────────────
//
// 面板要"一次查询、翻页浏览"。所以查询结果在**这里**缓存，翻页只在本进程
// 内切片 —— 不重新查库（重查既慢又可能拿到不一致的数据）、也不让 AI 看到。
//
// 容量与淘汰：最多留 3 份，按最近使用淘汰。一份 9000 行 × 20 列约几 MB，
// 3 份是几十 MB 量级，可接受；再多就该考虑落盘了。

const RESULT_CACHE_MAX = 3;
const resultCache = new Map();   // cacheId -> { columns, rows, meta, at }
let resultSeq = 0;

function cacheResult(payload) {
  const id = `r${++resultSeq}`;
  resultCache.set(id, { ...payload, at: Date.now() });
  while (resultCache.size > RESULT_CACHE_MAX) {
    // Map 保持插入顺序 → 第一个就是最旧的
    const oldest = resultCache.keys().next().value;
    resultCache.delete(oldest);
  }
  return id;
}

/** 面板每页行数：默认 200，夹在 20..2000。 */
function clampPageSize(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return 200;
  return Math.min(Math.max(Math.floor(v), 20), 2000);
}

/**
 * 数据库分页的页码（0 起）。与 pageView 的页码不同：那里因本地缓存知道总页数，
 * 会夹到最后一页；这里总数未知，**不夹** —— 超出范围就让库返回空集（OFFSET 翻到底），
 * 夹到最后页反而会把「第 99999 页」显示成最后一页那样有数据。
 */
function toPageIndex(n) {
  const v = Math.floor(Number(n));
  return Number.isFinite(v) && v > 0 ? v : 0;
}

/**
 * 从缓存里切一页出来。**纯函数式读取**，不改缓存。
 *
 * 返回的形状就是面板表格要的：列定义 + 这一段行 + 总数/页码信息。
 * 面板不需要知道数据是怎么存的，也不需要自己算偏移。
 */
function pageView(cacheId, page, pageSize, view) {
  const hit = resultCache.get(cacheId);
  if (!hit) throw new Error("结果已过期（缓存最多保留 3 份，请重新执行查询）");
  hit.at = Date.now();   // 未实现 LRU 重排；容量只有 3，够用

  // 排序过滤作用在**全量缓存**上，然后才切片。
  // 顺序不能反：先切页再排序只排出"这一页内部的顺序"，翻页后顺序又变了。
  const { sort, filters } = parseView(view);
  const rows = applyQueryView(hit.rows, hit.columns, { sort, filters });

  const total = rows.length;
  const size = clampPageSize(pageSize);
  const totalPages = Math.max(1, Math.ceil(total / size));
  const p = Math.min(Math.max(Math.floor(Number(page)) || 0, 0), totalPages - 1);
  const start = p * size;

  return {
    // ⚠️ 必须带 kind：`/api/query` 那边由 dbx_query_panel 加的同一个字段。
    // 少了它，排序/翻页一次之后面板拿到的结果就没有 kind，
    // 消费方若按 `kind === "table"` 判断（图表就是这样）会静默判成空结果。
    kind: "table",
    cacheId,
    columns: hit.columns,
    rows: rows.slice(start, start + size),
    rowOffset: start,
    totalRows: total,
    page: p,
    pageSize: size,
    totalPages,
    // 回显生效的条件：面板据此渲染"已排序/已过滤"状态，
    // 也让人确认条件确实被接受了（而不是被悄悄丢掉）
    sort: sort ?? [],
    filters: filters ?? [],
    /** 过滤前的行数 —— totalRows 会因过滤变小，这个数字说明"原本有多少" */
    unfilteredRows: hit.rows.length,
  };
}

/**
 * 解析排序/过滤参数。
 *
 * 两种来源：GET 的查询串（JSON 字符串）与 POST 的函数入参（已经是对象）。
 *
 * **非法参数抛错，不当成空条件**：静默丢弃用户设的过滤会让人以为数据有问题
 * （「明明筛了还是全量」），这种"看起来正常"的错比直接报错难查得多。
 */
function parseView(view) {
  if (!view) return { sort: undefined, filters: undefined };
  const decode = (v, name) => {
    if (v === undefined || v === null || v === "") return undefined;
    if (typeof v !== "string") return v;
    try {
      return JSON.parse(v);
    } catch {
      throw new Error(`${name} 参数不是合法 JSON`);
    }
  };
  return {
    sort: decode(view.sort, "sort"),
    filters: decode(view.filters, "filters"),
  };
}

// ── 工具实现 ──────────────────────────────────────────────────────

/** Redis 连接的引擎 db_type。比较时统一小写。 */
const REDIS_DB_TYPE = "redis";

/**
 * `dbx_redis_command` 的参数编排（纯函数，不碰引擎）。
 *
 * 与 `resolveSyncDeps` 同一种注入风格：连接解析（`resolveId` + `listConnections`）
 * 由 TOOLS 里做完再把 `conn` 传进来，这里只做「校验 → 类型守卫 → 拼转发参数」。
 * 好处是这些语义能在没有真 Redis、没有引擎进程的情况下单测。
 *
 * `conn` 是 `{ id, name, type }`；`null` = 连接没解析出来（调用方已拿到具体错误）。
 */
function buildRedisToolCall(args, conn) {
  const command = args?.command == null ? "" : String(args.command);
  if (command.trim() === "") throw new Error("command 必填");
  if (!conn) throw new Error("找不到连接：connectionId 没有解析出任何已保存的连接。");
  const type = String(conn.type ?? "");
  if (type.toLowerCase() !== REDIS_DB_TYPE) {
    throw new Error(
      `连接「${conn.name ?? conn.id}」的类型是 ${type || "未知"}，不是 redis；` +
      `dbx_redis_command 只能用于 Redis 连接，SQL 连接请用 dbx_query。`,
    );
  }
  return {
    name: "dbx_execute_redis_command",
    args: {
      connection_id: conn.id,
      command,
      // db 是逻辑库编号（0..15 等）；不传就不带键，别把 undefined 塞给引擎
      ...(args?.db != null ? { db: args.db } : {}),
    },
  };
}

const TOOLS = {
  async dbx_list_sources() {
    const list = await listConnections(true);
    if (list.length === 0) return "还没有配置任何数据库连接。用 dbx_add_source 添加第一个。";
    return list
      .map((c) => `· **${c.name}** (${c.type}) — ${c.host || "—"}${c.port ? ":" + c.port : ""}` +
                  `${c.database ? " / " + c.database : ""}\n  id: \`${c.id}\``)
      .join("\n");
  },

  async dbx_add_source(a) {
    if (!a?.name || !a?.dbType) throw new Error("name 和 dbType 都必填");
    const text = await dbx.callTool("dbx_add_connection", {
      name: String(a.name),
      db_type: String(a.dbType),
      host: String(a.host ?? ""),
      port: Number(a.port ?? 0),
      username: String(a.username ?? ""),
      password: String(a.password ?? ""),
      database: String(a.database ?? ""),
    });
    connCache.at = 0;   // 让下一次 listConnections 重新拉
    return text;
  },

  async dbx_list_databases(a) {
    const id = await resolveId(a?.connectionId);
    return dbx.callTool("dbx_list_databases", { connection_id: id });
  },

  async dbx_list_tables(a) {
    const id = await resolveId(a?.connectionId);
    return dbx.callTool("dbx_list_tables", {
      connection_id: id,
      ...(a?.database ? { database: a.database } : {}),
    });
  },

  async dbx_describe_table(a) {
    if (!a?.table) throw new Error("table 必填");
    const id = await resolveId(a?.connectionId);
    return dbx.callTool("dbx_describe_table", {
      connection_id: id,
      table: a.table,
      ...(a?.database ? { database: a.database } : {}),
      ...(a?.schema ? { schema: a.schema } : {}),
    });
  },

  async dbx_query(a) {
    if (!a?.sql) throw new Error("sql 必填");
    const id = await resolveId(a?.connectionId);
    return dbx.callTool("dbx_execute_query", {
      connection_id: id,
      sql: a.sql,
      ...(a?.database ? { database: a.database } : {}),
      ...(Array.isArray(a?.params) && a.params.length ? { params: a.params } : {}),
      // AI 的预算由**我们这一层**守住，不依赖引擎。
      // 引擎上限为了面板已放宽到 9000，若这里不夹，AI 也能要到 9000 行
      // 把上下文撑爆（见 AI_MAX_ROWS 注释）。
      max_rows: clampAiRows(a?.maxRows),
    });
  },

  /**
   * **面板专用**查询：抓 9000 行以内，把结果缓存起来供翻页。
   *
   * 与 `dbx_query` 的区别不是"多一个参数"，而是用途不同：
   * 那个把结果喂给模型（必须小、必须是人能读完的），这个喂给表格
   * （大、可滚动、要保留原始类型）。
   *
   * 返回的是**分页视图**（默认第 0 页），缓存 id 供后续翻页。
   */
  async dbx_query_panel(a) {
    if (!a?.sql) throw new Error("sql 必填");
    const { id, dbType } = await connectionDialect(a?.connectionId);
    const pageSize = clampPageSize(a?.pageSize);
    const started = Date.now();

    // 两个可选开关只 `execute_batch` 支持（`execute_query` 没有这两个参数）。
    // **这是唯一的 API 选择依据**，不是「是不是多条」：单条也可能想包事务。
    const wantBatch = !!(a?.continueOnError || a?.useTransaction);

    let raw;
    if (wantBatch) {
      // `callToolRaw` 遇到 isError 会抛（丢掉 content 与错误码）。但 batch 的单条报错
      // 是 isError:true 且**没有 structuredContent** —— 我们恰恰要把它归一成一条
      // error 结果，所以直接走 _rpc 拿原始响应，不经过那层抛错。
      raw = await dbx._rpc("tools/call", {
        name: "dbx_execute_batch",
        arguments: {
          connection_id: id,
          sql: a.sql,
          ...(a?.database ? { database: a.database } : {}),
          ...(a?.continueOnError ? { continue_on_error: true } : {}),
          ...(a?.useTransaction ? { use_transaction: true } : {}),
        },
      });
    } else {
      // 默认走 execute_query：单条返回 `result`、多条由引擎自动路由 batch 返回 `results`。
      raw = await dbx.callToolRaw("dbx_execute_query", {
        connection_id: id,
        sql: a.sql,
        ...(a?.database ? { database: a.database } : {}),
        max_rows: PANEL_MAX_ROWS,
      });
    }

    // 多语句 → 引擎给的是 `results`（**复数**）数组，不是 `result`。
    // 之前只读单数 → 多条时取到 undefined → 落进文本回退，用户看到一坨 markdown。
    const results = raw?.structuredContent?.results;
    if (Array.isArray(results)) {
      const elapsed = results.reduce((sum, r) => sum + (Number(r?.execution_time_ms) || 0), 0);
      // 「停在第几条」= 失败的那条是**最后**返回的一条（后面没再执行）。
      // 勾了 continue_on_error 时失败条后面还有结果，说明没停 → 不设 stoppedAtIndex。
      const lastIdx = results.length - 1;
      const stopped = results[lastIdx]?.execution_error === true ? lastIdx : undefined;
      return {
        kind: "script",
        statements: results.map(toStatementResult),
        // 只报「停在第几条」，不编造「还有 N 条未执行」
        // （引擎不给总数，自己切语句会与方言切分器不一致）。
        ...(stopped !== undefined ? { stoppedAtIndex: stopped } : {}),
        elapsedMs: elapsed || Date.now() - started,
        rowCapPerStatement: SCRIPT_ROW_CAP,
      };
    }

    // batch 的单条报错：isError:true 且没有 structuredContent → 归一成一条 error，
    // 否则面板拿到空白。走 execute_query 时不会到这（它会抛出，调用方按失败处理）。
    if (raw?.isError) {
      const text = (raw?.content || [])
        .map((c) => (c.type === "text" ? c.text : ""))
        .join("\n");
      const message = text || "执行出错";
      return {
        kind: "script",
        // 错误码从文本里提（引擎把它埋在 `ERROR 1146 (42S02)` 这类串里）。
        // 不留空 —— 面板的错误块要显示它，空着用户就没法拿错误码去搜。
        statements: [{ index: 0, kind: "error", error: { message, code: errorCodeOf(message) } }],
        elapsedMs: Date.now() - started,
        rowCapPerStatement: SCRIPT_ROW_CAP,
      };
    }

    const qr = raw?.structuredContent?.result;
    if (!qr || !Array.isArray(qr.rows)) {
      // 没有结构化结果（DDL / 写入语句等）→ 回退到文本，仍给面板可用信息
      const text = (raw?.content || [])
        .map((c) => (c.type === "text" ? c.text : ""))
        .join("\n");
      return {
        kind: "message",
        text,
        affectedRows: qr?.affected_rows ?? null,
        elapsedMs: Date.now() - started,
      };
    }

    // 单条语句里**没有结果集**的写法（DDL / UPDATE / INSERT / DELETE）：引擎给的是
    // `result`，但 rows 为空、columns 为空。按表格返回会让结果区变成一张空表，
    // 用户看不到「影响了几行」。这类语句按 message 返回，把影响行数带上。
    if (qr.rows.length === 0 && !(qr.columns || []).length) {
      const text = (raw?.content || [])
        .map((c) => (c.type === "text" ? c.text : ""))
        .join("\n");
      return {
        kind: "message",
        text,
        affectedRows: qr.affected_rows ?? null,
        elapsedMs: qr.execution_time_ms ?? Date.now() - started,
      };
    }

    const columns = (qr.columns || []).map((name, i) => ({
      name,
      type: qr.column_types?.[i] ?? null,
    }));
    // dbType 记进缓存：导出 SQL 时按它定方言（见 buildExport）。
    // truncated 也记进来：图表拿全量行时要如实说明「这只是前 9000 行」——
    // 它只在本次的返回值里出现，不存进缓存的话翻页/出图都会丢掉这个事实。
    const cacheId = cacheResult({ columns, rows: qr.rows, dbType, truncated: !!qr.truncated });

    return {
      kind: "table",
      // 首次查询也接受排序过滤（面板可能在重跑同一条 SQL 时保留原条件）
      ...pageView(cacheId, 0, pageSize, { sort: a?.sort, filters: a?.filters }),
      elapsedMs: qr.execution_time_ms ?? Date.now() - started,
      // 引擎/驱动是否已经把结果截断了 —— 面板要如实告诉用户
      truncated: !!qr.truncated,
      rowCap: PANEL_MAX_ROWS,
      // 写语句（UPDATE/INSERT/DELETE）没有结果集，引擎只给影响行数
      affectedRows: qr.affected_rows ?? null,
    };
  },

  /**
   * **数据库分页**入口（spec P0）：把「排序 / 过滤 / 分页」一起下推到库。
   *
   * 与 `dbx_query_panel` 的区别是数据来源：那个取回前 9000 行在**本地**切片，
   * 排序过滤只作用于这 9000 行；这个让库自己算 OFFSET，作用于**全表**。
   *
   * 硬约束（D0）：
   *   · 排序 / 过滤 / 分页由 lib/page-sql.cjs 一起拼进子查询包装，缺一不可；
   *   · **不写结果缓存** —— 每页都是一次新查询，翻页本来就要重查；
   *   · **不记查询历史** —— 否则翻 50 页刷 50 条；
   *   · `totalRows: null` —— 总数走 /api/count 惰性算，不挂在每次翻页上。
   *
   * 不拒绝非 SELECT：包装后交给数据库判，失败把原始错误＋「不能分页」提示返回。
   * 真去解析 SQL 判「能不能子查询」一定会漏（D0）。
   */
  async dbx_page(a) {
    const userSql = typeof a?.sql === "string" ? a.sql : "";
    if (!userSql.trim()) throw new Error("SQL 语句不能为空");
    const { id, dialect } = await connectionDialect(a?.connectionId);
    const pageNo = toPageIndex(a?.page);
    const pageSize = clampPageSize(a?.pageSize);
    const started = Date.now();

    const sql = buildPageSql({ userSql, sort: a?.sort, filters: a?.filters, page: pageNo, pageSize, dialect });
    let raw;
    try {
      raw = await dbx.callToolRaw("dbx_execute_query", {
        connection_id: id,
        sql,
        ...(a?.database ? { database: a.database } : {}),
        // 单页最多 pageSize（≤2000）行；给足预算，避免被引擎默认上限截断
        max_rows: PANEL_MAX_ROWS,
      });
    } catch (e) {
      // 包装失败（UPDATE / DDL / FOR UPDATE / INTO OUTFILE …）：原样返回库的错误，
      // 再说清「这条语句不能分页」和出路（自己写 LIMIT）。
      throw new Error(
        `这条语句不能分页，建议在 SQL 里加 LIMIT。\n数据库返回：${String(e?.message || e)}`,
      );
    }

    const qr = raw?.structuredContent?.result;
    if (!qr || !Array.isArray(qr.rows)) {
      throw new Error("这条语句不能分页，建议在 SQL 里加 LIMIT。\n数据库没有返回结果集。");
    }
    const columns = (qr.columns || []).map((name, i) => ({ name, type: qr.column_types?.[i] ?? null }));
    return {
      // 形状可直接当 TableResult 用（与 /api/query 同一个概念，消费方一视同仁）
      kind: "table",
      mode: "paged",
      columns,
      rows: qr.rows,
      page: pageNo,
      pageSize,
      // 本页第一行在全表中的偏移。表格页脚按它算「第 N–M 行」——
      // 不给的话前端拿 undefined + 1 会渲染出「第 NaN–NaN 行」（实测踩到）。
      rowOffset: pageNo * pageSize,
      // 惰性：分页模式默认不算总数（百万行 COUNT(*) 可能几秒）
      totalRows: null,
      // 本页已全量返回（LIMIT pageSize），够不够由 page.length 判断
      truncated: !!qr.truncated,
      elapsedMs: qr.execution_time_ms ?? Date.now() - started,
    };
  },

  /**
   * 「算总数」（spec P0）：用户点了才算。**过滤必须一起带**，否则「分页有过滤、
   * 总数没过滤」两个数字对不上。排序与总数无关，buildCountSql 不用它。
   */
  async dbx_count(a) {
    const userSql = typeof a?.sql === "string" ? a.sql : "";
    if (!userSql.trim()) throw new Error("SQL 语句不能为空");
    const { id, dialect } = await connectionDialect(a?.connectionId);

    const sql = buildCountSql({ userSql, filters: a?.filters, dialect });
    let raw;
    try {
      raw = await dbx.callToolRaw("dbx_execute_query", {
        connection_id: id,
        sql,
        ...(a?.database ? { database: a.database } : {}),
        max_rows: 1,
      });
    } catch (e) {
      throw new Error(
        `这条语句不能分页，建议在 SQL 里加 LIMIT。\n数据库返回：${String(e?.message || e)}`,
      );
    }
    const qr = raw?.structuredContent?.result;
    const first = qr?.rows?.[0];
    const total = Array.isArray(first) ? Number(first[0]) : Number.NaN;
    if (!Number.isFinite(total)) {
      throw new Error("这条语句不能分页，建议在 SQL 里加 LIMIT。\n数据库没有返回可用的计数。");
    }
    return { total };
  },

  async dbx_query_batch(a) {
    const stmts = a?.statements;
    if (!Array.isArray(stmts) || stmts.length === 0) throw new Error("statements 必须是非空数组");
    const id = await resolveId(a?.connectionId);
    // 引擎的 `dbx_execute_batch` 收的是**一段脚本**（`sql`），不是数组 ——
    // 它自己用方言感知的切分器拆语句（字符串/注释/存储过程里的分号都处理）。
    // 我们对外给数组更好用（AI 不用操心转义），在这里拼成脚本。
    const script = stmts
      .map((s) => String(s).trim())
      .filter(Boolean)
      .map((s) => (s.endsWith(";") ? s : s + ";"))
      .join("\n");
    return dbx.callTool("dbx_execute_batch", {
      connection_id: id,
      sql: script,
      ...(a?.database ? { database: a.database } : {}),
      ...(a?.continueOnError ? { continue_on_error: true } : {}),
      // 事务（spec P1）：默认关 —— 有些脚本本来就期望部分成功，改默认是破坏性变更。
      // 引擎负责 BEGIN/COMMIT/ROLLBACK：非 DDL 写入失败会整体回滚；
      // ⚠️ DDL 在 MySQL 里隐式提交，事务对 DDL 无效（工具描述里也写明了）。
      ...(a?.useTransaction ? { use_transaction: true } : {}),
    });
  },

  /**
   * 结构对比（spec D7）：复用面板的 buildSchemaDiff，而不是让 AI 自己查
   * information_schema 再 diff。**理由**：AI 一定会踩 refSchema 那个坑 ——
   * 同一份 DDL 灌进两个库时，外键的 refSchema 是各自的库名，不归一会报
   * 一整屏假差异。buildSchemaDiff → buildSide 已经做了「本库引用归一」。
   */
  async dbx_schema_diff(a) {
    const left = await resolveDiffSide(a?.left, "左");
    const right = await resolveDiffSide(a?.right, "右");
    const pair = schemaDiff.checkPair(left, right);
    if (!pair.ok) throw new Error(pair.error);
    const diff = await buildSchemaDiff({ left, right, channelOf: erQueryChannel });
    // 首行是人读的小结，其后是每一项注意，**最后一行是单行 JSON** —— AI 两种都能用，
    // 程序也能按行首 `{` 稳定取到 JSON。
    const s = diff.summary;
    return [
      `结构对比：仅左 ${s.tables.onlyLeft} / 仅右 ${s.tables.onlyRight} / 有差异 ${s.tables.changed} / 相同 ${s.tables.same} 张表`,
      ...diff.notes.map((n) => `注意：${n}`),
      JSON.stringify(diff),
    ].join("\n");
  },

  /**
   * 结构同步（spec D7）：复用 `lib/schema-sync.cjs` 生成器，与面板端点是**同一段
   * 纯逻辑**（D7：两份实现必然漂移）。
   *
   * 默认 `dryRun: true` —— 只生成不执行；要执行必须显式 `dryRun: false`。
   * 只做加法（不 DROP / 不 MODIFY），危险项在 `skipped` 里。
   */
  async dbx_schema_sync(a) {
    const out = await runSchemaSyncTool(
      {
        left: a?.left,
        right: a?.right,
        direction: a?.direction,
        dryRun: a?.dryRun,
      },
      resolveSyncDeps(),
    );
    if (out.executed === undefined) {
      const p = out.plan;
      return (
        `${out.note}\n\n` +
        `DDL 不可回滚（MySQL 隐式提交）。确认无误后在调用时传 dryRun: false 才会真正执行。\n\n` +
        `${JSON.stringify({ statements: p.statements, skipped: p.skipped, notes: p.notes, sourceTables: p.sourceTables })}`
      );
    }
    const r = out.result;
    return (
      `已执行 ${r.executed.length} / ${r.total} 条${r.allOk ? "（全部成功）" : `（在第 ${r.stoppedAt + 1} 条停下）`}。` +
      `\n\n${JSON.stringify(r)}`
    );
  },

  /**
   * Redis 专用：转发引擎的 `dbx_execute_redis_command`。
   *
   * 为什么不让 AI 直接用 `dbx_query`：引擎对 Redis 连接的 SQL 工具会报错，
   * 而 Redis 命令不是 SQL；类型守卫在这里给出更直接的话（「请用本工具」）。
   * 闸门在 `/__mcp` 那一侧统一处理，这里只管转发。
   */
  async dbx_redis_command(a) {
    // 连接信息复用闸门那一侧的同一个查询（resolveId + listConnections），
    // 不再手写一遍。两种失败要分开报：连接不存在 vs 类型不对（见 buildRedisToolCall）。
    const info = await aiConnectionInfo(a?.connectionId);
    const call = buildRedisToolCall(a, info);
    return dbx.callTool(call.name, call.args);
  },
};

/**
 * **暴露给宿主的 AI 工具有哪些**（= plugin.json 的 contributes.mcpTools 的真相源）。
 *
 * `TOOLS` 里还挂着 `dbx_query_panel` / `dbx_page` / `dbx_count` 三个 —— 它们只被
 * 面板的 HTTP 端点（/api/query、/api/page、/api/count）经 `TOOLS.xxx()` 调用，
 * **不声明给宿主**。所以「plugin.json 与 server.cjs 一致」比的是这一份，
 * 而不是 TOOLS 的全部键。
 */
const AI_TOOLS = [
  "dbx_list_sources",
  "dbx_add_source",
  "dbx_list_databases",
  "dbx_list_tables",
  "dbx_describe_table",
  "dbx_query",
  "dbx_query_batch",
  "dbx_schema_diff",
  "dbx_schema_sync",
  "dbx_redis_command",
];

// ── 表结构与数据变更 ──────────────────────────────────────────────
//
// 安全边界（PRD「可编辑性的判定」「变更执行语义」）：
//   · 只有**有主键**的表可编辑 —— 没有主键就无法唯一确定"改的是哪一行"
//   · 只接受**结构化变更**，从不接受原始 SQL（原始 SQL 走 /api/query，语义不同）
//   · 预览与执行走**同一个**生成函数，所以二者必然是同一段文本，不存在漂移
//   · 所有语句以事务方式一次执行：要么全成功，要么全回滚

/** 一次提交最多的变更条数 —— 上限只在 sql-escape 定义一处。 */
const MAX_MUTATION_CHANGES = MAX_CHANGES;

const DML_KINDS = new Set(["update", "insert", "delete"]);

/** 无法安全序列化成不可再分的字节流；文本/数值/时间类都可以编辑。 */
const NON_EDITABLE_TYPE_RE = /\b(blob|binary|varbinary|bytea|image|geometry|geography)\b/i;

/**
 * 取表结构并判定可编辑性。
 *
 * 主键来自引擎 `dbx_describe_table` 的 `structuredContent.columns[].key === "PRI"`
 * （已实测）。方言不认识 → 生成 SQL 的转义规则会猜错，所以同样不可编辑。
 */
async function tableSchema({ connectionId, database, schema, table }) {
  if (!table) throw new Error("table 必填");
  const { id, dialect } = await connectionDialect(connectionId);

  const raw = await dbx.callToolRaw("dbx_describe_table", {
    connection_id: id,
    table: String(table),
    ...(database ? { database } : {}),
    ...(schema ? { schema } : {}),
  });
  let cols = raw?.structuredContent?.columns;
  if (!Array.isArray(cols)) {
    // 引擎没给结构化输出（旧版/异常）→ 从 markdown 表格读，主键列标为 `id (PK)`
    const text = (raw?.content || []).map((c) => (c.type === "text" ? c.text : "")).join("\n");
    cols = text
      .split("\n")
      .filter((l) => l.trim().startsWith("|"))
      .slice(2)
      .map((l) => {
        const cells = l.split("|").slice(1, -1).map((c) => c.trim());
        const m = /^(.*?)\s*\(PK\)$/i.exec(cells[0] || "");
        return {
          name: m ? m[1] : cells[0],
          type: cells[1] ?? "",
          nullable: /^yes$/i.test(cells[2] ?? ""),
          key: m ? "PRI" : "",
        };
      })
      .filter((c) => c.name);
  }

  const columns = cols.map((c) => {
    const type = String(c.type ?? "");
    return {
      name: c.name,
      type,
      nullable: c.nullable !== false,
      key: c.key ?? "",
      // 引擎的 `default` 原样透传（null = 无默认值）。导入用它区分
      // 「NOT NULL 且**无**默认值」的必填列；引擎没给该字段时按「无默认值」。
      hasDefault: c.default !== undefined && c.default !== null,
      editable: !NON_EDITABLE_TYPE_RE.test(type),
    };
  });
  const pk = columns.filter((c) => c.key === "PRI").map((c) => c.name);

  if (pk.length === 0) {
    return {
      editable: false,
      reason: "这张表没有主键，无法唯一确定要改哪一行，因此不能直接编辑（可以手写 SQL 修改）。",
      columns,
      pk,
    };
  }
  if (!dialect) {
    return {
      editable: false,
      reason: "当前连接的数据库类型暂不支持直接编辑（无法安全生成对应的 SQL 语法）。",
      columns,
      pk,
    };
  }
  return { editable: true, columns, pk };
}

/**
 * 把结构化变更集变成语句数组。**纯函数**：不碰引擎、不打 IO。
 *
 * 接受两种形状（PRD 的 {kind, pk, values} 与面板现有的 {pk, set}）：
 *   update —— 有 pk，set/values 是要改的列
 *   insert —— 无 pk，values 是整行
 *   delete —— 有 pk，无 values
 *
 * 校验顺序刻意是「先全量校验、后生成」：任何一条不合法就整体拒绝，
 * 不会出现"前几条已经拼好了"的半成品被拿去执行。
 */
function planChanges({ table, dialect, pk, changes }) {
  if (!Array.isArray(changes) || changes.length === 0) {
    throw new Error("changes 必须是非空数组");
  }
  if (changes.length > MAX_MUTATION_CHANGES) {
    throw new Error(
      `一次最多提交 ${MAX_MUTATION_CHANGES} 条改动，本次 ${changes.length} 条。请分批提交。`,
    );
  }
  const allowed = new Set(pk);
  const tbl = quoteIdent(table, dialect);

  const statements = changes.map((change, i) => {
    const n = i + 1;
    const kind = change?.kind;
    if (!DML_KINDS.has(kind)) {
      throw new Error(`第 ${n} 条改动的类型 ${JSON.stringify(kind)} 不受支持（只接受 update / insert / delete）`);
    }
    const pkValues = change.pk;

    // 有主键的变更：主键必须完整，且只能用**表上真实存在**的主键列
    const where = () => {
      if (!pkValues || typeof pkValues !== "object") {
        throw new Error(`第 ${n} 条改动缺少主键信息，拒绝执行`);
      }
      for (const k of Object.keys(pkValues)) {
        if (!allowed.has(k)) {
          throw new Error(`第 ${n} 条改动的主键列 ${JSON.stringify(k)} 不是这张表的主键（${pk.join(", ")}）`);
        }
      }
      const parts = [];
      for (const col of pk) {
        const v = pkValues[col];
        if (v === undefined || v === null) {
          throw new Error(`第 ${n} 条改动缺少主键列 ${col}`);
        }
        parts.push(`${quoteIdent(col, dialect)} = ${sqlLiteral(v, dialect)}`);
      }
      return parts.join(" AND ");
    };

    if (kind === "insert") {
      const values = change.values ?? change.set;
      if (!values || typeof values !== "object" || Object.keys(values).length === 0) {
        throw new Error(`第 ${n} 条新增没有要写入的列`);
      }
      const cols = Object.keys(values);
      return `INSERT INTO ${tbl} (${cols.map((c) => quoteIdent(c, dialect)).join(", ")}) VALUES (` +
        cols.map((c) => sqlLiteral(values[c], dialect)).join(", ") + ")";
    }

    if (kind === "delete") {
      return `DELETE FROM ${tbl} WHERE ${where()}`;
    }

    // update
    const set = change.set ?? change.values;
    if (!set || typeof set !== "object" || Object.keys(set).length === 0) {
      throw new Error(`第 ${n} 条改动没有要修改的列`);
    }
    const sets = Object.keys(set).map(
      (col) => `${quoteIdent(col, dialect)} = ${sqlLiteral(set[col], dialect)}`,
    );
    return `UPDATE ${tbl} SET ${sets.join(", ")} WHERE ${where()}`;
  });

  // 以分号结尾、独立成行 —— 引擎的方言切分器按它拆语句
  return statements.map((s) => s + ";");
}

/**
 * 生成一次提交的计划：{ statements, sql, id, dialect }。
 *
 * 预览和执行**都只调它**，所以两边的 SQL 必然逐字相同。
 */
async function buildMutation({ connectionId, database, table, changes }) {
  if (!table) throw new Error("table 必填");
  if (!Array.isArray(changes) || changes.length === 0) throw new Error("changes 必须是非空数组");
  const { id, dbType, dialect } = await connectionDialect(connectionId);
  if (!dialect) {
    throw new Error(`不支持的数据库类型 ${JSON.stringify(dbType)}，无法安全生成变更 SQL`);
  }
  const { pk } = await tableSchema({ connectionId, database, table });
  if (pk.length === 0) {
    throw new Error("这张表没有主键，无法确定要改哪一行，拒绝执行变更");
  }
  const statements = planChanges({ table: String(table), dialect, pk, changes });
  const body = statements.join("\n");
  return { id, dialect, statements, sql: body };
}

/**
 * 在**一个事务**里执行计划。
 *
 * `use_transaction: true` 由引擎负责 BEGIN/COMMIT/ROLLBACK；它失败时返回的是
 * 一条整体错误（DBX_BATCH_EXECUTION_ERROR），库已被回滚 —— 我们直接把它抛给
 * 调用方，不谎报部分成功。
 */
async function executeMutation({ database }, plan) {
  const started = Date.now();
  const raw = await dbx.callToolRaw("dbx_execute_batch", {
    connection_id: plan.id,
    sql: plan.sql,
    use_transaction: true,
    ...(database ? { database } : {}),
  });
  const affected = raw?.structuredContent?.results?.reduce(
    (sum, r) => sum + (Number(r?.affected_rows) || 0),
    0,
  ) ?? 0;
  return {
    affectedRows: affected,
    elapsedMs: Date.now() - started,
    statements: plan.statements,
  };
}

// ── 导出 ──────────────────────────────────────────────────────────
//
// 导出的对象是**整个结果集**（缓存里的全部行），不是面板当前页 ——
// 「看到第 1 页就以为是全部」正是这个端点要避免的误用。

/**
 * 各格式的 MIME。CSV 用 text/csv，JSON 用 application/json，SQL 脚本用 text/plain。
 *
 * `bom: true` 的格式在传输层加上 UTF-8 BOM（见 /api/export）—— BOM 是「文件怎么落地」
 * 的事，不是「内容是什么」的事，所以不进 export-serialize。为什么分出 `csv-excel`：
 * 中文 Windows 的 Excel 见不到 BOM 就按 GBK 猜编码 → 中文乱码；而 pandas / 脚本
 * 读入时 BOM 会跑进第一列列名，所以给程序用的 `csv` 必须保持无 BOM。
 */
const FORMATS = {
  csv: { contentType: "text/csv", ext: "csv" },
  "csv-excel": { contentType: "text/csv", ext: "csv", bom: true },
  json: { contentType: "application/json", ext: "json" },
  sql: { contentType: "text/plain", ext: "sql" },
};

/** 文件名：`<表名>-<YYYYMMDD-HHmmss>.<ext>`，表名清洗掉路径/保留字符。 */
function exportFileName(table, format, now = new Date()) {
  const safe = String(table || "query")
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")
    .replace(/^\.+/, "_")
    .slice(0, 80) || "query";
  const pad = (n) => String(n).padStart(2, "0");
  const stamp =
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-` +
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  // 扩展名按格式定义取，不是直接用 format id：csv-excel 的文件后缀也是 .csv
  const ext = FORMATS[format]?.ext || format;
  return `${safe}-${stamp}.${ext}`;
}

/**
 * 把缓存结果序列化成一段文本。
 *
 * SQL 需要方言：缓存里记着查询时的连接类型（`dbType`）。认不出就不输出 SQL，
 * 而不是猜一种引号风格 —— 猜错的脚本看起来正常，运行到一半才炸。
 */
function buildExport(format, hit, table) {
  const { toCsv, toJson, toSqlInsert } = require("./lib/export-serialize.cjs");
  // csv-excel 的**内容**与 csv 完全一致（BOM 在传输层加，见 /api/export）
  if (format === "csv" || format === "csv-excel") return toCsv(hit.columns, hit.rows);
  if (format === "json") return toJson(hit.columns, hit.rows);
  const dbType = hit.dbType ?? null;
  const dialect = dialectOf(dbType);
  if (!dialect) {
    throw new Error(
      `导出为 SQL 需要知道数据库方言，但当前结果${dbType ? `（${dbType}）` : ""}不支持。请改用 csv 或 json 导出。`,
    );
  }
  return toSqlInsert({ table: String(table || "query"), dialect, columns: hit.columns, rows: hit.rows });
}

// ── 导入（spec P3 / D6）──────────────────────────────────────────
//
// 预览与执行共用 `planImport`：解析 → 映射 → 转换 → 生成 INSERT。
// 执行时**重新调用**它，不信任前端回传的转换结果 —— 中间被改过就危险
// （文本是唯一真相源，前端只负责把文件内容读出来）。
//
// 事务：一次 `executeMutation`（= execute_batch + use_transaction），与单元格
// 提交同一条路。**不做分批多事务** —— 那是多个事务，且显式 session 只在原生
// MySQL 上可用，等于给导入加一个方言限制（D6）。
//
// 上限按**脚本字节数**（一行一个 INSERT，5 万行宽表很容易超过
// `max_allowed_packet`）。超了在预览阶段就拒绝，不是导到一半才炸。

const IMPORT_FORMATS = new Set(["csv", "json"]);

/** SQL 脚本字节上限（8 MB）。 */
const IMPORT_MAX_BYTES = 8 * 1024 * 1024;
const byteLen = (s) => Buffer.byteLength(String(s || ""), "utf8");

/** 人类可读的字节数（阻断原因里给用户看）。 */
function fmtBytes(n) {
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

/** 预览里最多回传多少行转换后的样本（spec P3：解析前 20 行）。 */
const IMPORT_SAMPLE_ROWS = 20;

/** 预览里最多回传几条 INSERT 语句。完整脚本可能有几 MB，用户看不完，也没必要传。 */
const IMPORT_SQL_PREVIEW = 5;

/**
 * 必填但文件没给的列：目标表 **NOT NULL、无默认值、非自增** 且没有被映射到的列。
 *
 * `INTEGER PRIMARY KEY`（SQLite 的 rowid 别名 / MySQL 的 AUTO_INCREMENT）引擎会报
 * `nullable: true`，且自增列本就无需给值，所以主键列不算必填 —— 否则「文件不带 id」
 * 这种最常见的情形会被误判为缺列。
 */
function findMissingRequired(columns, mappedTargets) {
  const used = new Set(mappedTargets);
  return columns
    .filter((c) => !c.nullable && !c.hasDefault && c.key !== "PRI" && !used.has(c.name))
    .map((c) => c.name);
}

/**
 * 把导入行转成 INSERT 语句数组（经 `planChanges` 的 insert 路径，与单元格提交
 * 同一套引号/字面量规则）。
 *
 * 只写**被映射到**的目标列：没映射的列交给数据库的 DEFAULT / NULL / 自增，
 * 绝不替它拼一个 NULL（那会把 DEFAULT 冲掉）。
 */
function buildImportStatements({ table, dialect, columns, mapping, rows }) {
  const hasType = new Set(columns.map((c) => c.name));
  const colNames = [];
  for (const t of mapping) {
    if (t !== null && t !== undefined && hasType.has(t) && !colNames.includes(t)) colNames.push(t);
  }
  if (colNames.length === 0) throw new Error("没有任何列被映射到目标表，无法生成 INSERT");

  // 把「按目标表列顺序摊开」的行改回「按映射到的目标列顺序」的值对象
  const idxByTarget = new Map(columns.map((c, i) => [c.name, i]));
  const changes = rows.map((convRow) => {
    const values = {};
    for (const name of colNames) values[name] = convRow[idxByTarget.get(name)];
    return { kind: "insert", values };
  });
  return planChanges({ table: String(table), dialect, pk: [], changes });
}

/**
 * 解析 → 映射 → 转换 → 生成语句。预览与执行都走它，保证两边必然一致。
 *
 * 返回 `{ headers, mapping, unmappedFileColumns, missingRequired, sampleRows,
 * totalRows, failures, canExecute, blockingReason?, statementCount, scriptBytes, sql }`。
 * 不写库、不执行；`canExecute: false` 时 `blockingReason` 说明原因。
 */
async function planImport({ connectionId, database, table, format, text }) {
  if (!table) throw new Error("table 必填");
  if (!connectionId) throw new Error("connectionId 必填");
  const fmt = String(format || "").toLowerCase();
  if (!IMPORT_FORMATS.has(fmt)) {
    throw new Error(`不支持的导入格式 ${JSON.stringify(format)}（只接受 csv / json）`);
  }
  const src = typeof text === "string" ? text : "";

  const schema = await tableSchema({ connectionId, database, table });
  // 引擎对不存在的表返回空列而**不报错** —— 不显式拦下，就会被误读成「无列可插」
  if (!schema.columns || schema.columns.length === 0) {
    throw new Error(`表 ${JSON.stringify(table)} 不存在或没有可导入的列`);
  }
  const { dialect } = await connectionDialect(connectionId);
  if (!dialect) throw new Error("当前数据库类型暂不支持导入（无法安全生成 INSERT）");

  const parsed = fmt === "json" ? importParse.parseJson(src) : importParse.parseCsv(src);
  const { mapping, unmappedFileColumns } = importParse.mapColumns({
    headers: parsed.headers,
    targetColumns: schema.columns,
  });
  const missingRequired = findMissingRequired(schema.columns, mapping.filter(Boolean));
  const { rows, failures } = importParse.convertRows({
    rows: parsed.rows,
    mapping,
    targetColumns: schema.columns,
  });
  // 「某文件列能不能转」的标记：遍历**文件列位置** i，看它映射到的目标列
  // 有没有出现在 failures 里。
  //
  // 注意判的是**目标列名**（`failures[].column` 与 `mapping[i]` 都是目标列名），
  // 不是文件列名 —— 两个文件列映射到同一个目标列时，两条会一起标红，
  // 这是可接受的（它们写的是同一列，转换规则也一样）。
  const failedCols = new Set(failures.map((f) => f.column));
  const okByPosition = (i) => mapping[i] === null || !failedCols.has(mapping[i]);

  // 阻断原因按「结构性 → 数据性 → 体积」的顺序，各自独立说明
  const reasons = [];
  if (parsed.errors.length > 0) reasons.push(`文件解析出错：${parsed.errors.slice(0, 3).join("；")}`);
  if (missingRequired.length > 0) {
    reasons.push(`目标表必填列（NOT NULL 且无默认值）文件里没有：${missingRequired.join("、")}`);
  }
  if (failures.length > 0) {
    const head = failures
      .slice(0, 5)
      .map((f) => `第 ${f.row} 行「${f.column}」的值 ${JSON.stringify(f.value)} ${f.reason}`)
      .join("；");
    const more = failures.length > 5 ? `……共 ${failures.length} 处` : `共 ${failures.length} 处`;
    reasons.push(`有值无法转换成目标列类型：${head}（${more}）`);
  }

  // 样本按**全部成功**的那几条数据行转换出来（不写库），预览给人看的是「将写入什么」
  const sampleRows = [];
  for (let r = 0; r < Math.min(rows.length, IMPORT_SAMPLE_ROWS); r++) {
    const bad = failures.some((f) => f.row === r + 1);
    if (bad) continue;
    sampleRows.push(rows[r]);
  }

  let statements = [];
  let sql = "";
  if (reasons.length === 0 && rows.length > 0) {
    // 体积预检放在生成之前：一行一个 INSERT，源文件约等于脚本体量。先按近似值
    // 判上限，超了就报「请拆成多个文件」—— 否则会先撞上 planChanges 的条数上限，
    // 用户拿到的是「请分批提交」，与真正的原因（文件太大）对不上。
    const estimated = byteLen(src) + rows.length * 48;
    if (estimated > IMPORT_MAX_BYTES) {
      reasons.push(
        `导入脚本约 ${fmtBytes(estimated)}，超过上限 ${fmtBytes(IMPORT_MAX_BYTES)}` +
          `（一行一个 INSERT，宽表很容易超）。请拆成多个文件分别导入。`,
      );
    } else {
      try {
        statements = buildImportStatements({ table, dialect, columns: schema.columns, mapping, rows });
        sql = statements.join("\n");
      } catch (e) {
        // 条数上限（MAX_CHANGES）也是「单次装不下」的一种：中转成体积原因
        if (/最多提交|超过上限|分批/.test(String(e?.message))) reasons.push(`${e.message} 请拆成多个文件分别导入。`);
        else throw e;
      }
    }
  }
  // 按**脚本字节数**再判一次精确值（估算可能低估转义后的体积）
  if (reasons.length === 0 && sql && byteLen(sql) > IMPORT_MAX_BYTES) {
    reasons.push(
      `生成的 SQL 脚本 ${fmtBytes(byteLen(sql))}，超过上限 ${fmtBytes(IMPORT_MAX_BYTES)}` +
        `（一行一个 INSERT，宽表很容易超）。请拆成多个文件分别导入。`,
    );
    statements = [];
    sql = "";
  }

  const canExecute = reasons.length === 0;
  return {
    headers: parsed.headers,
    mapping: parsed.headers.map((name, i) => ({
      fileColumn: name,
      targetColumn: mapping[i],
      convertOk: okByPosition(i),
    })),
    unmappedFileColumns,
    missingRequired,
    sampleRows,
    totalRows: rows.length,
    failures,
    // 结构性问题（列数不齐等）单独给一份：`failures` 只装**值转换**失败，
    // 把解析错误混进去会让「第 N 行第 M 列」的语义变模糊。
    // 前端两者都要显示 —— 只塞进 blockingReason 的话，用户只看到前 3 条字符串。
    parseErrors: parsed.errors,
    canExecute,
    ...(canExecute ? {} : { blockingReason: reasons.join("\n") }),
    // 执行端内部用（完整 sql）；预览端只给前几条，见 /api/import/preview
    statementCount: statements.length,
    scriptBytes: byteLen(sql),
    sql,
    statements,
  };
}

// ── 查询历史（面板专用）──────────────────────────────────────────
//
// PRD：Query History 服务端持久化到插件数据目录的 JSON 文件，上限 500 条丢最旧。
// **只记面板发起的查询** —— AI 的查询经 /__mcp 走另一条路，根本不经过这里；
// 两者用途不同，混在一起反而找不到。
//
// 写盘有三条硬要求：
//   1. 先写临时文件再 rename —— 进程在任何时刻被杀，磁盘上要么是旧文件、
//      要么是新文件，不会出现"写了半截的 JSON"（rename 在同一分区内是原子的）；
//   2. 写串行化 —— 连续快速查询时不能两个写同时 rename，否则后写的可能覆盖先写的；
//   3. 文件损坏时读成空列表 —— 历史只是便利功能，绝不能因为它让面板用不了。

const HISTORY_FILE = path.join(DATA_DIR, "query-history.json");
const HISTORY_MAX = 500;
const HISTORY_TMP = HISTORY_FILE + ".tmp";

/** 读历史。文件缺失/损坏都返回 []（损坏的文件原样留着，等下一次写入覆盖）。 */
function readHistory() {
  let text;
  try {
    text = fs.readFileSync(HISTORY_FILE, "utf8");
  } catch {
    return [];
  }
  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) return parsed.filter((e) => e && typeof e === "object");
  } catch {
    log("查询历史文件损坏，按空历史处理（下一次写入会覆盖）");
  }
  return [];
}

/** 原子写：临时文件 + rename。失败只记日志，不向上抛（历史不能拖垮查询）。 */
function writeHistory(entries) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = `${HISTORY_TMP}.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(entries), "utf8");
    fs.renameSync(tmp, HISTORY_FILE);
  } catch (e) {
    log("写查询历史失败:", e?.message);
    try { for (const f of fs.readdirSync(DATA_DIR)) if (f.startsWith(path.basename(HISTORY_TMP) + ".")) fs.unlinkSync(path.join(DATA_DIR, f)); } catch { /* 尽力 */ }
  }
}

// 串行化所有「读-改-写」：每次记录都排在上一次之后，避免并发 lost update。
let historyChain = Promise.resolve();
function withHistoryLock(fn) {
  const run = historyChain.then(fn, fn);
  // 无论成功失败，链都继续；错误只在 fn 内记日志，不污染链
  historyChain = run.catch(() => {});
  return run;
}

/**
 * 追加一条历史（最新的放最前，超出上限丢最旧）。字段是**白名单**：
 * 只记下面这些，绝不把连接配置（含密码）原样塞进来。
 */
function recordHistory(entry) {
  const clean = {
    at: new Date().toISOString(),
    sql: String(entry.sql ?? ""),
    connectionId: entry.connectionId ?? null,
    connectionName: entry.connectionName ?? null,
    database: entry.database ?? null,
    elapsedMs: Math.round(Number(entry.elapsedMs) || 0),
    rowCount: Math.round(Number(entry.rowCount) || 0),
    ok: !!entry.ok,
    error: entry.ok ? null : { code: entry.error?.code ?? null, message: entry.error?.message ?? null },
  };
  return withHistoryLock(async () => {
    const list = readHistory();
    list.unshift(clean);
    writeHistory(list.slice(0, HISTORY_MAX));
    return clean;
  });
}

/** 从引擎错误文本里抽错误码：`Error [DBX_TOOL_ERROR]: ...` → DBX_TOOL_ERROR。 */
function errorCodeOf(message) {
  const m = /\[([A-Z][A-Z0-9_]{2,})\]/.exec(String(message ?? ""));
  return m ? m[1] : "UNKNOWN_ERROR";
}

/**
 * 面板查询的入口包装：执行 + 记录历史。**历史失败不影响查询结果**。
 *
 * 行数语义：返回结果集时为返回行数；语句不返回结果集时用引擎的影响行数。
 */
async function runPanelQuery(a) {
  const started = Date.now();
  let base;
  try {
    const conn = await connectionDialect(a?.connectionId);
    const connName = (await listConnections()).find((c) => c.id === conn.id)?.name ?? null;
    base = { sql: a?.sql, connectionId: conn.id, connectionName: connName, database: a?.database ?? null };
    const result = await TOOLS.dbx_query_panel({ ...a, connectionId: conn.id });
    // 行数语义：有结果集时是本次返回的行数；写语句用引擎的影响行数
    // （引擎对 SELECT 也给 affected_rows=0，所以有列时以行数为准）
    const rowCount =
      result.kind === "table" && result.columns.length > 0
        ? result.rows.length
        : Number(result.affectedRows) || 0;
    // `.sql 文件` 执行时用摘要代替整份脚本（票 01）；面板编辑框路径不传它，逐字节不变
    if (a?.historySql) base.sql = a.historySql;
    await recordHistory({ ...base, elapsedMs: Date.now() - started, rowCount, ok: true });
    return result;
  } catch (e) {
    const message = String(e?.message || e);
    await recordHistory({
      // 连「解析连接」都失败时 base 还没建好 —— 仍然记一条失败，SQL 照抄
      // （.sql 文件路径传了 historySql 时同样用摘要，别把整份脚本写进历史）
      ...(base ?? { sql: a?.historySql ?? a?.sql, connectionId: a?.connectionId ?? null, connectionName: null, database: a?.database ?? null }),
      elapsedMs: Date.now() - started,
      rowCount: 0,
      ok: false,
      error: { code: errorCodeOf(message), message: message.split("\n")[0] },
    });
    throw e;
  }
}

// ── ER 图元数据 ───────────────────────────────────────────────────
//
// spec D1：一条列 SQL + 一条外键 SQL + 一条索引 SQL 拿全库元数据，
// 每条都**翻页取全**（/api/query 只给第一页 —— spec 实测 2086 行只回了 200），
// 再用 lib/er-graph.cjs 装配。
//
// 降级原则：**这个端点失败时也要给出能画的东西**。方言不认识 / 某条 SQL 报错
// → `partial: true + edges: []`，表与列照画；只有「连列都拿不到」才 ok:false。

/**
 * 翻页取全。**依赖注入** runQuery / fetchPage，单测直接喂假响应。
 *
 * 收的是 `/api/query` 与 `/api/result-page` 的 `{ ok, result, error }`：
 *   · 第一页来自 runQuery(sql)：必须带 cacheId 与 totalPages
 *   · 其余页来自 fetchPage({ cacheId, page, pageSize })
 * 每页页大小按**服务端生效的** pageSize 来（它可能被夹过），不自己算偏移。
 *
 * 中间某页失败直接抛 —— 缺一页的行装配出来的图是错的，比报错糟得多。
 */
async function fetchAllRows(runQuery, fetchPage, sql) {
  const first = await runQuery(sql);
  if (!first || first.ok !== true || !first.result) {
    throw new Error(first?.error || "查询失败");
  }
  const rows = first.result.rows.slice();
  const { cacheId, totalPages = 1 } = first.result;

  // ⚠️ 翻页必须带上**第一页生效的** pageSize。
  // 服务端会把 pageSize 夹到上限（实测：要 9000 只给 2000），于是
  // `totalPages = ceil(total / 2000)`；而 pageView 在 pageSize 缺省时按 200 切，
  // 两个页宽不一致 → 第 1 页取回来的是 200..399 行（与第一页重复），
  // 尾部永远拿不到（2026-11-27 真机验收：192 张表只画出 185 张，
  // 少的正好是最后一页那 86 行）。页宽必须显式传下去。
  const pageSize = first.result.pageSize;
  for (let page = 1; page < totalPages; page++) {
    const next = await fetchPage({ cacheId, page, pageSize });
    if (!next || next.ok !== true || !next.result) {
      throw new Error(`翻页失败（第 ${page} 页）：${next?.error || "未知错误"}`);
    }
    rows.push(...next.result.rows);
  }
  return { rows, truncated: !!first.result.truncated };
}

/** 同 fetchAllRows，但 `sql` 为 null（方言不认识）时返回空行而非失败。 */
async function erQuery(runQuery, fetchPage, sql) {
  if (!sql) return { rows: [], truncated: false, skipped: true };
  return fetchAllRows(runQuery, fetchPage, sql);
}

/**
 * 装配 ER 图。除「列查询失败」外**不抛错**：拿不到边的所有情况都落在 partial 里。
 * 返回 reason = "dialect"（方言不认识）/ "edges"（外键/索引失败）/ null。
 */
async function buildErGraph({ dialect, db, runQuery, fetchPage }) {
  // 方言不认识：列也拿不到 → 空图 + partial，由端点决定是否 ok:false
  const colSql = erSql.columnsSql(dialect, { database: db });
  if (!colSql) {
    return {
      graph: { tables: [], edges: [], truncated: false, skippedTables: 0, dialect: null, partial: true },
      reason: "dialect",
    };
  }

  const cols = await erQuery(runQuery, fetchPage, colSql);   // 列拿不到 → 抛给上层

  let fkRows = [];
  let indexRows = [];
  let partial = false;
  let failed = null;
  try {
    fkRows = (await erQuery(runQuery, fetchPage, erSql.fksSql(dialect, { database: db }))).rows;
    indexRows = (await erQuery(runQuery, fetchPage, erSql.indexesSql(dialect, { database: db }))).rows;
  } catch (e) {
    partial = true;
    failed = String(e?.message || e);
    log("ER 图边信息查询失败，降级为只有表与列：", failed);
  }

  const built = buildGraph({ columnRows: cols.rows, fkRows, indexRows });
  return {
    graph: {
      tables: built.tables,
      edges: partial ? [] : built.edges,
      truncated: cols.truncated,
      skippedTables: built.skippedTables,
      dialect,
      partial,
      // 降级的可读原因（spec D1：错误文本要能被查到，界面也能说明为什么没边）
      ...(failed ? { error: failed } : {}),
    },
    reason: failed ? "edges" : null,
  };
}

/**
 * 端点的「查询通道」：直接走 TOOLS.dbx_query_panel 与 pageView ——
 * 与 /api/query、/api/result-page 是同一个实现（同一个缓存、同一套 9000 行预算），
 * 只是不绕一圈 HTTP 回本进程。
 *
 * ⚠️ 结果缓存只留 3 份（RESULT_CACHE_MAX）。三条查询**串行**：
 * 每条都在下一次查询进缓存之前翻完（buildErGraph 里是串行 await），
 * 所以任一时刻最多只有 1 条多页结果在缓存里，不会被挤掉。
 */
function erQueryChannel(connectionId, database) {
  const runQuery = (sql) =>
    TOOLS.dbx_query_panel({ connectionId, database, sql, pageSize: PANEL_MAX_ROWS })
      .then((r) => {
        if (r.kind !== "table") return { ok: false, error: r.text || "没有结果集" };
        return { ok: true, result: { ...r, truncated: !!r.truncated } };
      })
      .catch((e) => ({ ok: false, error: String(e?.message || e) }));
  const fetchPage = ({ cacheId, page, pageSize }) =>
    Promise.resolve()
      .then(() => ({ ok: true, result: pageView(cacheId, page, pageSize) }))
      .catch((e) => ({ ok: false, error: String(e?.message || e) }));
  return { runQuery, fetchPage };
}

// ── 结构浏览（spec「看得见结构」，ticket 02）──────────────────────
//
// 三个面板端点：对象列表 / 单表结构 / 对象源码。与 ER 图共用同一条查询通道
// （erQueryChannel：同一缓存、同一套 9000 行预算、同样串行）。
//
// 降级原则与 ER 图一致但更细：/api/objects 的**三组各自取数、各自降级** ——
// 一个 information_schema 权限不足不该让整棵树消失；/api/table-detail 则相反，
// 任一条失败就整份失败（半份结构会让人以为「这张表没有索引」）。

const OBJECT_GROUP_ERROR = (e) => String(e?.message || e || "未知错误");

/** 一次查询拿全部行（走面板通道 + 翻页）；失败抛。 */
async function queryRows(connectionId, database, sql) {
  const { runQuery, fetchPage } = erQueryChannel(connectionId, database);
  return (await fetchAllRows(runQuery, fetchPage, sql)).rows;
}

/**
 * 触发器列表。三种方言的 SQL 统一输出 [name, table, timing, event]，
 * 与列表端点的 `{ name, kind: "trigger", table }` 形状对上；取不到的位留空串。
 * 引擎没有触发器工具（spec：自己查系统表），所以这里手写。
 */
function triggersSql(dialect, db, table) {
  const dbLit = sqlLiteral(db == null ? "" : String(db), dialect);
  switch (dialect) {
    case "mysql":
      return (
        "SELECT TRIGGER_NAME, EVENT_OBJECT_TABLE, ACTION_TIMING, EVENT_MANIPULATION " +
        "FROM information_schema.TRIGGERS " +
        `WHERE TRIGGER_SCHEMA = ${dbLit} ` +
        "ORDER BY EVENT_OBJECT_TABLE, TRIGGER_NAME"
      );
    case "sqlite":
      // 不按库名过滤（同 er-sql 的理由：SQLite 的库是文件）；给的库名是别名/路径，
      // 按它过滤会把触发器滤空 —— 宁可多给，不可漏。
      return (
        "SELECT name AS trigger_name, tbl_name AS table_name, '' AS timing, '' AS event " +
        "FROM sqlite_master WHERE type = 'trigger' ORDER BY tbl_name, name"
      );
    case "pg":
      if (table) {
        return (
          "SELECT t.tgname AS trigger_name, c.relname AS table_name, '' AS timing, '' AS event " +
          "FROM pg_catalog.pg_trigger t " +
          "JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid " +
          "JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace " +
          `WHERE NOT t.tgisinternal AND n.nspname = ${dbLit} AND c.relname = ${sqlLiteral(String(table), "pg")} ` +
          "ORDER BY c.relname, t.tgname"
        );
      }
      return (
        "SELECT t.tgname AS trigger_name, c.relname AS table_name, '' AS timing, '' AS event " +
        "FROM pg_catalog.pg_trigger t " +
        "JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid " +
        "JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace " +
        `WHERE NOT t.tgisinternal AND n.nspname = ${dbLit} ` +
        "ORDER BY c.relname, t.tgname"
      );
    default:
      return null;
  }
}

/**
 * `/api/objects` 的三组取数。每组**独立 try**：表组失败只让表组 ok:false。
 * 返回 `{ tables, routines, triggers }`，每组 `{ ok, items, error? | note? }`。
 */
async function buildObjectGroups({ connectionId, database, dialect, dbType, table }) {
  // ── 表与视图 ──
  const tables = await (async () => {
    try {
      const text = await TOOLS.dbx_list_tables({ connectionId, database });
      return { ok: true, items: parseObjectList(text) };
    } catch (e) {
      return { ok: false, items: [], error: OBJECT_GROUP_ERROR(e) };
    }
  })();

  // ── 例程 ──
  // SQLite 没有存储过程/函数：**根本不去调引擎**（调了也只会报错），直接给说明。
  // 这是「说明」不是「错误」：ok:true + note，界面显示灰字而不是红字。
  const routines = await (async () => {
    if (dialect === "sqlite") {
      return { ok: true, items: [], note: "SQLite 不支持存储过程/函数" };
    }
    try {
      const id = await resolveId(connectionId);
      const text = await dbx.callTool("dbx_list_routines", {
        connection_id: id,
        ...(database ? { database } : {}),
      });
      return { ok: true, items: parseRoutineList(text) };
    } catch (e) {
      return { ok: false, items: [], error: OBJECT_GROUP_ERROR(e) };
    }
  })();

  // ── 触发器 ──
  const triggers = await (async () => {
    const sql = triggersSql(dialect, database, table);
    if (!sql) {
      return {
        ok: false,
        items: [],
        error: `数据库类型 ${JSON.stringify(dbType ?? dialect)} 的触发器浏览暂不支持`,
      };
    }
    try {
      const rows = await queryRows(connectionId, database, sql);
      const items = rows.map((r) => ({
        name: String(r[0] ?? ""),
        kind: "trigger",
        table: String(r[1] ?? ""),
        timing: String(r[2] ?? ""),
        event: String(r[3] ?? ""),
      })).filter((t) => t.name !== "");
      return { ok: true, items };
    } catch (e) {
      return { ok: false, items: [], error: OBJECT_GROUP_ERROR(e) };
    }
  })();

  return { tables, routines, triggers };
}

/**
 * 引擎 `dbx_list_routines` 的文本 → `{ name, kind, objectType?, signature? }`。
 * 认三种常见形状（引擎版本间不统一，按 name/type/signature 之类的列名读）：
 *   markdown 表（`| name | type |`）、列表式（`- p_x (PROCEDURE)`）、JSON 数组。
 * 认不出就退化成 `parseObjectList` 的名字/类型语义 —— 宁可少点字段也别丢条目。
 */
function parseRoutineList(text) {
  const raw = String(text == null ? "" : text).trim();
  if (raw === "") return [];
  if (raw.startsWith("[") || raw.startsWith("{")) {
    try {
      const j = JSON.parse(raw);
      const arr = Array.isArray(j) ? j : Array.isArray(j?.routines) ? j.routines : [];
      const out = arr
        .map((o) => ({
          name: String(o?.name ?? o?.object_name ?? o?.routine_name ?? "").trim(),
          kind: "routine",
          objectType: String(o?.type ?? o?.object_type ?? o?.routine_type ?? "").toUpperCase() || undefined,
          signature: o?.signature == null ? undefined : String(o.signature),
        }))
        .filter((o) => o.name);
      if (out.length || arr.length === 0) return out;
    } catch { /* 不是 JSON，往下走文本分支 */ }
  }
  const lines = raw.split("\n").filter((l) => l.trim().startsWith("|"));
  if (lines.length >= 2) {
    const cells = (l) => l.split("|").slice(1, -1).map((c) => c.trim());
    const head = cells(lines[0]).map((h) => h.toLowerCase());
    const col = (...names) => head.findIndex((h) => names.includes(h));
    const iName = col("name", "routine_name", "object_name", "名称");
    const iType = col("type", "routine_type", "object_type", "类型");
    const iSig = col("signature", "arguments", "参数");
    if (iName >= 0) {
      const out = [];
      for (const line of lines.slice(2)) {
        const c2 = cells(line);
        const name = c2[iName] || "";
        if (!name) continue;
        out.push({
          name,
          kind: "routine",
          ...(iType >= 0 && c2[iType] ? { objectType: c2[iType].toUpperCase() } : {}),
          ...(iSig >= 0 && c2[iSig] ? { signature: c2[iSig] } : {}),
        });
      }
      return out;
    }
  }
  return parseObjectList(raw).map((o) => ({ name: o.name, kind: "routine" }));
}

/**
 * `/api/table-detail`：三条单表 SQL **串行**取全 → buildTableDetail 装配。
 *
 * 串行不是性能考虑：结果缓存只留 3 份，并行会让正在翻页的那条被挤掉
 * （与 ER 图同一理由，见 erQueryChannel 注释）。
 *
 * 任一条失败 → 抛。**绝不返回半份**：只剩列、索引查询失败时，面板会把
 * 「查不到索引」画成「没有索引」，用户据此判断查询走不走索引，误导比报错糟。
 */
async function buildTableStructure({ connectionId, database, dialect, table }) {
  const sqls = [
    erSql.columnsSqlForTable(dialect, { database }, table),
    erSql.indexesSqlForTable(dialect, { database }, table),
    erSql.fksSqlForTable(dialect, { database }, table),
  ];
  if (sqls.some((s) => !s)) {
    throw new Error(`数据库类型 ${JSON.stringify(dialect)} 暂不支持表结构展开`);
  }
  const runs = [];
  for (const [label, sql] of [["列", sqls[0]], ["索引", sqls[1]], ["外键", sqls[2]]]) {
    try {
      runs.push(await queryRows(connectionId, database, sql));
    } catch (e) {
      // 哪一段失败要写出来：用户看到「索引查询失败」才知道不是这张表没有索引
      throw new Error(`读取表 ${table} 的${label}失败：${OBJECT_GROUP_ERROR(e)}`);
    }
  }
  const detail = buildTableDetail({ table, columnRows: runs[0], indexRows: runs[1], fkRows: runs[2] });
  // 零列 = 这张表不存在（或过滤没生效）。SQLite 的 pragma 函数对不存在的表
  // **不报错、返回空**，三条 SQL 全绿 —— 不在这里判，就会回一份「空表结构」，
  // 面板把它画成「这张表没有列也没有索引」，比报错糟得多（spec：失败不返回半份）。
  // 视图也会走成零列：视图的结构是对象源码那件事，这里明确拒绝。
  if (detail.columns.length === 0) {
    throw new Error(`找不到表 ${table}，或它是视图（视图请看对象源码）`);
  }
  return detail;
}

/**
 * `/api/object-source`：DDL / 源码。
 *   kind=table|view   MySQL 走 showCreateTable（结构同步那份，别复制），
 *                     SQLite 读 sqlite_master.sql，PG 明确「暂不支持」
 *   kind=trigger      MySQL 读 information_schema.TRIGGERS.ACTION_STATEMENT，
 *                     SQLite 读 sqlite_master.sql，PG「暂不支持」
 *   kind=routine      转发引擎 dbx_get_routine_source（objectType / signature 透传）
 * 返回 `{ text, language }`；失败一律抛，由端点转成 ok:false。
 */
async function readObjectSource({ connectionId, database, kind, name, objectType, signature }, ctx) {
  const { id, dialect, dbType } = ctx;
  const notSupported = (what) => {
    throw new Error(`${JSON.stringify(dbType ?? dialect)} 暂不支持查看${what}`);
  };
  const KINDS = new Set(["table", "view", "routine", "trigger"]);
  if (!KINDS.has(kind)) {
    throw new Error(`kind 必须是 ${[...KINDS].join(" / ")} 之一，实得 ${JSON.stringify(kind)}`);
  }
  if (!name) throw new Error("name 必填");

  if (kind === "routine") {
    if (dialect === "sqlite") throw new Error("SQLite 不支持存储过程/函数");
    const text = await dbx.callTool("dbx_get_routine_source", {
      connection_id: id,
      ...(database ? { database } : {}),
      name: String(name),
      ...(objectType ? { object_type: String(objectType).toUpperCase() } : {}),
      ...(signature ? { signature: String(signature) } : {}),
    });
    // 引擎可能返回 JSON（{source: ...}）或纯文本 —— 统一成字符串
    let out = String(text ?? "");
    try {
      const j = JSON.parse(out);
      const src = j?.source ?? j?.definition ?? j?.body ?? j?.sql;
      if (typeof src === "string") out = src;
    } catch { /* 纯文本 */ }
    if (out.trim() === "") throw new Error(`例程 ${name} 没有返回源码`);
    return { text: out, language: "sql" };
  }

  if (dialect === "mysql") {
    if (kind === "trigger") {
      const rows = await queryRows(
        id,
        database,
        "SELECT ACTION_STATEMENT FROM information_schema.TRIGGERS " +
          `WHERE TRIGGER_SCHEMA = ${sqlLiteral(String(database ?? ""), "mysql")} ` +
          `AND TRIGGER_NAME = ${sqlLiteral(String(name), "mysql")}`,
      );
      const body = rows[0]?.[0];
      if (typeof body !== "string" || body.trim() === "") {
        throw new Error(`触发器 ${name} 没有找到定义`);
      }
      return { text: body, language: "sql" };
    }
    // table / view：复用结构同步的 SHOW CREATE TABLE（同一取数、同一报错文案）
    const channel = erQueryChannel(id, database);
    const { ddl } = await showCreateTable(channel, database, String(name));
    return { text: ddl, language: "sql" };
  }

  if (dialect === "sqlite") {
    // sqlite_master 里 table/view/trigger 的源码都在 sql 列。type 用参数里的 kind，
    // 防止「拿一个视图的名字去按表查」这类错配悄悄返回别的对象。
    const rows = await queryRows(
      id,
      database,
      "SELECT sql FROM sqlite_master " +
        `WHERE type = ${sqlLiteral(kind, "sqlite")} AND name = ${sqlLiteral(String(name), "sqlite")}`,
    );
    const sqlText = rows[0]?.[0];
    if (typeof sqlText !== "string" || sqlText.trim() === "") {
      throw new Error(`找不到${kind === "view" ? "视图" : kind === "trigger" ? "触发器" : "表"} ${name} 的定义`);
    }
    return { text: sqlText, language: "sql" };
  }

  return notSupported(kind === "view" ? "视图" : "表");
}

// ── 执行计划（spec D6/D7）─────────────────────────────────────────
//
// EXPLAIN 前缀是拼在用户 SQL 前面的，所以**校验先行**（D7）：端点可被直接调用，
// 安全边界必须在 server 层，不能只靠前端禁用按钮。
//
// 与 ER 端点不同，这里**不降级**：没有「部分计划」这种东西，任何异常都 ok:false。
// 唯一的「非失败的空结果」是方言不支持（dialect:null + root:null），由界面显示。

/** 面板结果 → 原始行数组。行可能是数组（引擎原样）或对象（已映射过列名）。 */
function planRawRows(result) {
  const cols = (result.columns || []).map((c) => c.name);
  return (result.rows || []).map((r) =>
    Array.isArray(r) ? r : cols.map((name) => r?.[name]),
  );
}

async function buildExplain({ connectionId, database, sql }) {
  const target = validateExplainTarget(sql);
  if (!target.ok) throw new Error(target.reason);

  const { id, dialect } = await connectionDialect(connectionId);
  const statement = planStatement(dialect, target.sql);
  if (!statement) return { dialect: null, root: null, raw: "" };

  // 一次拿全：EXPLAIN QUERY PLAN 最多几十行，EXPLAIN FORMAT=JSON 只有 1 行。
  // 走面板通道（同一缓存/预算），只取第一页、不翻页。
  const result = await TOOLS.dbx_query_panel({
    connectionId: id,
    database,
    sql: statement,
    pageSize: PANEL_MAX_ROWS,
  });
  // 引擎偶尔把结果放在 text 而不是 table 里；格式也能从语句本身判断
  const rows = result.kind === "table" ? planRawRows(result) : [];

  if (/^\s*EXPLAIN\s+QUERY\s+PLAN/i.test(statement)) {
    // 列位以 plan-sqlite.cjs 的 PLAN_COLS 为准：[id, parent, notused, detail]
    const data = rows.map((r) => [
      r[PLAN_COLS.ID],
      r[PLAN_COLS.PARENT],
      r[PLAN_COLS.PARENT + 1], // notused（解析器不读，保留给原始输出）
      String(r[PLAN_COLS.DETAIL] ?? ""),
    ]);
    return { dialect: "sqlite", root: buildSqlitePlan(data), raw: JSON.stringify(data) };
  }

  const raw = String(rows[0]?.[0] ?? "");
  const { root, note } = buildMysqlPlan(raw);
  // raw 给面板「原始输出」看：尽量格式化；解析器本身已返回 {root:null, note}
  let pretty = raw;
  try { pretty = JSON.stringify(JSON.parse(raw), null, 2); } catch {}
  return { dialect: "mysql", root, ...(note ? { note } : {}), raw: pretty };
}

// ── 结构对比（spec D1~D8）─────────────────────────────────────────
//
// 复用 ER 的三条批量 SQL：两侧各三条、**串行**（结果缓存只留 3 份，
// 并行会让两侧互相挤掉正在翻页的那条）。列拿不到 → 抛（没有列就没法比）；
// 索引/外键拿不到 → 降级为只比表与列，并在 notes 里明说。
//
// ⚠️ 降级时**不能**把失败一侧的索引数组当成空数组去比 —— 那会把「查询失败」
// 显示成「左边多了 397 个索引」。覆盖标记一路传到 lib（coverage），
// 对应 summary 给 null，界面上是「未获取」而不是 0。

/** 一侧的概览（表数 / 列数）。 */
function sideInfo(side, built) {
  let columns = 0;
  for (const t of built.tables.values()) columns += t.columns.size;
  return {
    connectionId: side.connectionId,
    database: side.database ?? null,
    dialect: side.dialect,
    tables: built.tables.size,
    columns,
  };
}

async function buildSchemaDiff({ left, right, channelOf }) {
  const notes = [];

  const read = async (side, label) => {
    const { runQuery, fetchPage } = channelOf(side.connectionId, side.database);
    const db = { database: side.database ?? "" };
    const colSql = erSql.columnsSql(side.dialect, db);
    if (!colSql) throw new Error(`${label}侧的数据库类型暂不支持结构对比`);

    const cols = await fetchAllRows(runQuery, fetchPage, colSql); // 失败 → 抛给上层
    const out = {
      columnRows: cols.rows,
      fkRows: [],
      indexRows: [],
      fkFailed: null,
      idxFailed: null,
      truncated: !!cols.truncated,
    };
    // 外键与索引各自独立降级：一条失败不该把另一条的对比也废掉
    try {
      out.fkRows = (await fetchAllRows(runQuery, fetchPage, erSql.fksSql(side.dialect, db))).rows;
    } catch (e) {
      out.fkFailed = `${label}侧外键信息获取失败，本次不比较外键：${String(e?.message || e)}`;
      log(out.fkFailed);
    }
    try {
      out.indexRows = (await fetchAllRows(runQuery, fetchPage, erSql.indexesSql(side.dialect, db))).rows;
    } catch (e) {
      out.idxFailed = `${label}侧索引信息获取失败，本次不比较索引：${String(e?.message || e)}`;
      log(out.idxFailed);
    }
    return out;
  };

  const L = await read(left, "左");
  const R = await read(right, "右");

  const coverage = {
    indexes: !L.idxFailed && !R.idxFailed,
    foreignKeys: !L.fkFailed && !R.fkFailed,
  };
  for (const m of [L.idxFailed, R.idxFailed, L.fkFailed, R.fkFailed]) if (m) notes.push(m);
  if (L.truncated || R.truncated) {
    notes.push("列信息超过单次查询上限（9000 行）被截断，差异可能不完整");
  }
  if (left.dialect === "pg") {
    // pgColumns 的 column_key 是空串：主键信息根本没取。宁可明说，也不静默漏报。
    notes.push("PG 暂不比较主键（当前版本不读取 PG 的主键信息）");
  }

  const builtLeft = schemaDiff.buildSide({
    columnRows: L.columnRows,
    fkRows: L.fkRows,
    indexRows: L.indexRows,
    database: left.database,
  });
  const builtRight = schemaDiff.buildSide({
    columnRows: R.columnRows,
    fkRows: R.fkRows,
    indexRows: R.indexRows,
    database: right.database,
  });

  const { summary, tables } = schemaDiff.diffSides(builtLeft, builtRight, coverage);

  return {
    left: sideInfo(left, builtLeft),
    right: sideInfo(right, builtRight),
    summary,
    tables,
    truncated: L.truncated || R.truncated,
    coverage,
    notes,
  };
}

/** 解析并校验一侧的选择。库名对 MySQL/PG 必填 —— 空库名会静默得到空差异。 */
async function resolveDiffSide(raw, label) {
  if (!raw || typeof raw !== "object" || !raw.connectionId) {
    throw new Error(`${label}侧没有选择连接`);
  }
  let id;
  let dialect;
  let dbType;
  try {
    ({ id, dialect, dbType } = await connectionDialect(raw.connectionId));
  } catch (e) {
    // 引擎的「找不到连接」只给连接 id，不说是哪一侧 —— 两侧都可能选错，必须带上侧别
    throw new Error(`${label}侧：${String(e?.message || e)}`);
  }
  if (!dialect) {
    throw new Error(`${label}侧：数据库类型 ${JSON.stringify(dbType)} 暂不支持结构对比`);
  }
  const database =
    raw.database === null || raw.database === undefined || String(raw.database).trim() === ""
      ? null
      : String(raw.database);
  if (!database && (dialect === "mysql" || dialect === "pg")) {
    throw new Error(`${label}侧没有选择数据库`);
  }
  return { connectionId: id, database, dialect, dbType };
}

// ── 结构同步（spec P0 / D2 / D5）─────────────────────────────────────
//
// 所有「引擎」访问都从 `deps` 注入（见 resolveSyncRequest 注释），生产路径用
// resolveSyncDeps() 拿到真实实现。
//
// 预览与执行**共用** `buildSchemaSyncPlan`：执行端重新生成一遍，**不信任前端
// 回传的 SQL** —— 中间被改过就危险（与导入「重新解析」同一原则）。
//
// D5：逐条执行、遇错即停、如实报告。DDL 在 MySQL 里隐式提交（技术前提 ④），
// 所以**不能**用 execute_batch 的 use_transaction 包一轮 —— 那是假象；也不能把
// 整个 plan 拼成一个大脚本一次发 —— 那样无法报告「第几条失败」。
//
// 源侧独有表的 DDL 来自 `SHOW CREATE TABLE`（D2），原样照抄：
//   · 它自带主键/唯一键/索引/外键/引擎/字符集/AUTO_INCREMENT
//   · 外键不带库名前缀（技术前提 ②）→ 搬到目标库自动指向目标库
//   · 唯一加工（去掉 AUTO_INCREMENT=<数字>）在 lib/schema-sync.cjs 里做
//
// 方言：`SHOW CREATE TABLE` 只有 MySQL 有；SQLite 要读 sqlite_master、PG 没有
// 等价物。这里**明确拒绝**其它方言，不给半吊子实现（spec Out of Scope）。

const SYNC_DIRECTIONS = new Set(["leftToRight", "rightToLeft"]);
const SYNC_SOURCE_PROP = { leftToRight: "left", rightToLeft: "right" };

/** 一侧的选择校验（同 resolveDiffSide，但 SQLite 也要求库名：结构同步只认 MySQL 且要限库）。 */
async function resolveSyncSide(raw, label, { resolveId = resolveId, connectionDialect: useConnectionDialect = connectionDialect } = {}) {
  if (!raw || typeof raw !== "object" || !raw.connectionId) {
    throw new Error(`${label}侧没有选择连接`);
  }
  let id;
  let dialect;
  let dbType;
  try {
    ({ id, dialect, dbType } = await useConnectionDialect(raw.connectionId, resolveId));
  } catch (e) {
    throw new Error(`${label}侧：${String(e?.message || e)}`);
  }
  if (!dialect) throw new Error(`${label}侧：数据库类型 ${JSON.stringify(dbType)} 不支持结构同步`);
  const database =
    raw.database === null || raw.database === undefined || String(raw.database).trim() === ""
      ? null
      : String(raw.database);
  if (!database) throw new Error(`${label}侧没有选择数据库`);
  return { connectionId: id, database, dialect, dbType };
}

/**
 * 结构同步的「引擎」依赖。生产实现就是模块内的全局 `dbx` / TOOLS 等；
 * 测试可整体替换（依赖注入）。
 *
 * 为什么需要注入：server.cjs 的 `dbx` 是模块内 `const`，测试无法替换内部绑定；
 * 本机的引擎加密凭据 store 起不来（没有 keyring 后端），`listConnections` 恒空
 * → 模块内的 `resolveId` 永远抛「找不到连接」。而测试机也没有真的 MySQL，
 * `SHOW CREATE TABLE` 只能打桩。所以「连接解析、查询通道、执行语句」都从这里来。
 */
function resolveSyncDeps() {
  return {
    resolveId,
    connectionDialect,
    channelOf: erQueryChannel,
    // 构建差异：取两侧元数据 → diff（与 /api/schema-diff 同一个）
    buildDiff: (l, r) => buildSchemaDiff({ left: l, right: r, channelOf: erQueryChannel }),
    // 执行一条 DDL（不包事务）
    execute: executeSchemaStatement,
  };
}

/** 校验请求：两侧选择 + 方向。错误一律带中文、说清楚哪里缺。 */
async function resolveSyncRequest({ left, right, direction }, deps) {
  if (!SYNC_DIRECTIONS.has(direction)) {
    throw new Error(
      `同步方向 direction 必须是 ${[...SYNC_DIRECTIONS].join(" / ")} 之一，实得 ${JSON.stringify(direction)}`,
    );
  }
  const l = await resolveSyncSide(left, "左", deps);
  const r = await resolveSyncSide(right, "右", deps);
  // 两侧必须是同一种数据库；异构库的结构同步本期不支持
  if (l.dialect !== r.dialect) {
    throw new Error(`两侧数据库类型不同（${l.dialect} / ${r.dialect}），无法结构同步`);
  }
  // 「同一个库」先于方言判：两侧指同一个库本身就是用户失误，不管什么方言都该说这个，
  // 而方言守卫会把它盖成「只支持 MySQL」，用户改哪一侧都不知道。
  const pair = schemaDiff.checkPair(l, r);
  if (!pair.ok) throw new Error(pair.error);
  if (l.dialect !== "mysql") {
    throw new Error("当前只支持 MySQL 的结构同步（SHOW CREATE TABLE 是 MySQL 语法）");
  }
  return { left: l, right: r, direction };
}

/** 取 `SHOW CREATE TABLE` 原文。结果集两列：表名、DDL。 */
async function showCreateTable({ runQuery }, database, table) {
  const { ok, result, error } = await runQuery(
    `SHOW CREATE TABLE ${quoteIdent(database, "mysql")}.${quoteIdent(table, "mysql")}`,
  );
  if (!ok || !result) throw new Error(`获取表 ${table} 的建表语句失败：${error || "未知错误"}`);
  const row = (result.rows || [])[0];
  const ddl = Array.isArray(row) ? row[1] : row?.CreateTable ?? row?.["Create Table"];
  if (typeof ddl !== "string" || ddl.trim() === "") {
    throw new Error(`表 ${table} 的 SHOW CREATE TABLE 没有返回建表语句`);
  }
  return { ddl, rowCount: (result.rows || []).length };
}

/**
 * 表里有没有数据。**只看是否返回行**（`SELECT 1 ... LIMIT 1`），不看
 * `TABLE_ROWS` —— 后者是估算值，可能为 0 而实际有数据（spec D6）。
 */
async function tableHasRows({ runQuery }, database, table) {
  const { ok, result, error } = await runQuery(
    `SELECT 1 FROM ${quoteIdent(database, "mysql")}.${quoteIdent(table, "mysql")} LIMIT 1`,
  );
  if (!ok || !result) throw new Error(`检查表 ${table} 是否有数据失败：${error || "未知错误"}`);
  return (result.rows || []).length > 0;
}

/**
 * 生成同步计划（预览与执行共用）。返回 `{ plan, diff }`：
 *   plan  = 对外形状（spec 01 的 SyncPlan + sourceTables / dialect）
 *   diff  = 差异结构，执行端**不需要**，但保留给日志/诊断
 *
 * 过程：diff → 源侧独有的表逐个 SHOW CREATE TABLE → 逐个判非空 → buildSyncPlan。
 *
 * ⚠️ 建表只看结构、不看数据：**非空表也要拿到 DDL**，否则会把「源侧那张有数据
 * 的表」漏掉。只有「共有表要 ADD COLUMN」时才需要判空（D6 的风险标签用）。
 */
async function buildSchemaSyncPlan({ left, right, direction }, deps = resolveSyncDeps()) {
  const req = await resolveSyncRequest({ left, right, direction }, deps);
  const diff = await deps.buildDiff(req.left, req.right);
  // diff 已经把两侧库名的「引用本库」归一了（见 schema-diff buildSide）——
  // 所以外键 refSchema 为空 = 本库引用，generate 时不带库名前缀正是我们要的。

  const srcSide = req[SYNC_SOURCE_PROP[direction]];
  const srcStatus = direction === "leftToRight" ? "onlyLeft" : "onlyRight";
  const channel = deps.channelOf(srcSide.connectionId, srcSide.database);

  const sourceDdl = new Map();
  const tableEmptiness = new Map();
  let sourceTables = 0;
  for (const t of diff.tables) {
    if (t.status !== srcStatus) continue;
    sourceTables++;
    const { ddl } = await showCreateTable(channel, srcSide.database, t.name);
    sourceDdl.set(t.name, ddl);
    // 非空信息给生成器（D6 标签依赖它）；建表本身不因非空而被跳过
    tableEmptiness.set(t.name, await tableHasRows(channel, srcSide.database, t.name));
  }

  const plan = buildSyncPlan({ diff, direction, sourceDdl, tableEmptiness });
  return {
    diff,
    plan: {
      statements: plan.statements,
      skipped: plan.skipped,
      notes: [...diff.notes, ...plan.notes],
      sourceTables,
      dialect: req.left.dialect,
    },
  };
}

/**
 * 把引擎的原始响应翻译成「成功 / 失败」。
 *
 * 单抽出来是为了能被测试直接喂各种形状 —— 尤其是 `results`（复数）与空回执，
 * 那两种正是「失败被当成成功」的高危形状。
 *
 * 规则：
 *   · `results`（复数）里任一条 `execution_error === true` → 抛
 *   · 两种形状都没有 → 抛（拿不到回执不猜「应该成功了」）
 *   · 否则取最后一条的 affected/time
 */
function interpretSchemaExecuteResult(raw, started) {
  const sc = raw?.structuredContent;
  const rows = Array.isArray(sc?.results) ? sc.results : sc?.result ? [sc.result] : [];
  for (const r of rows) {
    if (r && r.execution_error === true) throw new Error(String(r.error_message || "执行失败"));
  }
  if (rows.length === 0) {
    throw new Error("数据库没有返回执行回执，无法确认这条语句是否生效");
  }
  const last = rows[rows.length - 1];
  return {
    affected_rows: last?.affected_rows ?? null,
    execution_time_ms: last?.execution_time_ms ?? Date.now() - started,
  };
}

/**
 * 执行一条 DDL。**不包事务**（DDL 隐式提交）、**不 continue_on_error**（遇错即停
 * 由调用方保证 —— 这里每条单独调用一次，失败会抛）。
 *
 * 单独抽成函数是为了测试能经 deps.execute 在「第 N 条」注入失败，观察调用方
 * 是否真的遇错即停。
 */
async function executeSchemaStatement(engine, sql) {
  const started = Date.now();
  const raw = await dbx.callToolRaw("dbx_execute_query", {
    connection_id: engine.connectionId,
    sql,
    ...(engine.database ? { database: engine.database } : {}),
  });
  return interpretSchemaExecuteResult(raw, started);
}


/**
 * 执行同步（spec D5）。三条硬约束：
 *   1. **必须 confirmed === true** —— 防止界面漏了确认
 *   2. **重新生成 plan**，不信任前端回传的 SQL
 *   3. **逐条执行、遇错即停、如实报告**；绝不把「全部成功」编出来
 *
 * 返回：
 *   { result: { executed: [{index, sql, kind, table, ok, error?, elapsedMs}],
 *               stoppedAt?, total, allOk } }
 *   · stoppedAt 是**失败那条的下标**；全部成功时没有这个字段
 *   · allOk 只在「每条都 ok」时为 true
 */
async function executeSchemaSync({ left, right, direction, confirmed }, deps = resolveSyncDeps()) {
  if (confirmed !== true) {
    throw new Error("结构同步会直接修改数据库（DDL 不可回滚），请在确认后重新提交（confirmed: true）");
  }
  // **重新生成一遍 plan**：不信任前端回传的 SQL（中间被改过就危险）
  const { plan } = await buildSchemaSyncPlan({ left, right, direction }, deps);
  if (plan.statements.length === 0) {
    throw new Error("没有可执行的同步语句（两侧结构看起来一致，或差异都属于不自动同步的类型）");
  }
  const target = direction === "leftToRight" ? right : left;
  const targetSide = await resolveSyncSide(target, direction === "leftToRight" ? "右" : "左", deps);
  const engine = { connectionId: targetSide.connectionId, database: targetSide.database };

  const executed = [];
  let stoppedAt;
  for (let i = 0; i < plan.statements.length; i++) {
    const st = plan.statements[i];
    const started = Date.now();
    try {
      const r = await deps.execute(engine, st.sql);
      executed.push({
        index: i,
        sql: st.sql,
        kind: st.kind,
        table: st.table,
        ok: true,
        elapsedMs: Number(r?.execution_time_ms) || Date.now() - started,
      });
    } catch (e) {
      executed.push({
        index: i,
        sql: st.sql,
        kind: st.kind,
        table: st.table,
        ok: false,
        error: String(e?.message || e),
        elapsedMs: Date.now() - started,
      });
      stoppedAt = i; // 遇错即停：后面的不执行
      break;
    }
  }

  return {
    result: {
      executed,
      ...(stoppedAt !== undefined ? { stoppedAt } : {}),
      total: plan.statements.length,
      // 只在下标全都跑完且都 ok 时才为 true —— 中途停下的必然有未执行条目
      allOk: stoppedAt === undefined && executed.every((x) => x.ok),
    },
  };
}

/**
 * AI 工具 `dbx_schema_sync` 的编排（spec D7：「默认只生成不执行」）。
 *
 * **严格 `dryRun === false` 才执行**：漏传 / 传 `true` / 传字符串 `"false"` 一律当
 * 「只预览」—— DDL 不可回滚，宁可让 AI 多显式确认一次，也不能因为一个宽松判断
 * 就替用户动了库。预览与执行共用 `buildSchemaSyncPlan`（面板端点同一套）。
 */
async function runSchemaSyncTool({ left, right, direction, dryRun }, deps = resolveSyncDeps()) {
  if (dryRun === false) {
    // executeSchemaSync 内部会重新生成一遍 plan（不信任传入的 SQL），并逐条遇错即停
    const { result } = await executeSchemaSync(
      { left, right, direction, confirmed: true },
      deps,
    );
    return { executed: true, result };
  }
  const { plan } = await buildSchemaSyncPlan({ left, right, direction }, deps);
  return {
    plan,
    note:
      "dryRun：以下为将要执行的语句，**尚未执行**。DDL 不可回滚（MySQL 隐式提交），" +
      "执行前请先看 statements / skipped / notes；确认后传 dryRun: false 才会执行。" +
      "本工具只做加法（不 DROP / 不 MODIFY），危险项在 skipped 里。",
  };
}

// ── HTTP ──────────────────────────────────────────────────────────

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    // 面板 iframe 是跨源的（plugins.localhost → 127.0.0.1），没有这个头
    // 浏览器会拦掉响应，面板侧只看到 "Failed to fetch"
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  });
  res.end(body);
}

/** 与 json() 同形状，但显式按 UTF-8 字节算长度 —— 导出等非 JSON 路径的错误响应用它。 */
function jsonUtf8(res, code, obj) {
  const buf = Buffer.from(JSON.stringify(obj), "utf8");
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": buf.length,
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  });
  res.end(buf);
}

/** 发一段文件内容（带附件头）。字符串按 UTF-8 编码。 */
function sendFile(res, { contentType, fileName, body }) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body, "utf8");
  // filename 用 ASCII 兜底；filename* 按 RFC 5987 带 UTF-8（中文表名能保真保存）
  const ascii = fileName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  res.writeHead(200, {
    "Content-Type": `${contentType}; charset=utf-8`,
    "Content-Length": buf.length,
    "Content-Disposition":
      `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Expose-Headers": "Content-Disposition",
  });
  res.end(buf);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > 8 * 1024 * 1024) { reject(new Error("body too large")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/**
 * 与 readBody 同，但超限时**不销毁连接**，而是返回 `{ tooLarge: true }`。
 *
 * 导入端点必须用它：正文上限是 8 MB 的**文件**字节数，JSON 封装后请求体略大，
 * 若沿用 8 MB 的 body 上限就会在解析前被断开（客户端只看到 "socket hang up"），
 * 用户拿不到「请拆成多个文件」的说明。这里把门放宽，真正的 8 MB 判定交给
 * planImport 按脚本字节数算。全局 8 MB 上限保持不动（对其它端点不变）。
 */
function readBodyLoose(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) { resolve({ tooLarge: true }); req.resume(); return; }
      chunks.push(c);
    });
    req.on("end", () => { if (size <= limit) resolve({ text: Buffer.concat(chunks).toString("utf8") }); });
    req.on("error", reject);
  });
}

/** 导入请求体的封装上限（文件正文 8 MB + JSON 转义/其它字段的余量）。 */
const IMPORT_BODY_LIMIT = 16 * 1024 * 1024;

async function handle(req, res) {
  const url = new URL(req.url, "http://localhost");
  if (req.method === "OPTIONS") return json(res, 204, {});

  // ── 宿主调用 AI 工具 ──
  if (url.pathname === "/__mcp" && req.method === "POST") {
    let payload;
    try { payload = JSON.parse(await readBody(req)); } catch { return json(res, 400, { ok: false, error: "invalid JSON" }); }
    const fn = TOOLS[payload?.tool];
    if (!fn) return json(res, 404, { ok: false, error: `unknown tool: ${payload?.tool}` });
    try {
      // 唯一接缝：闸门在调用 TOOLS 之前（见 guardAiToolCall 注释）。
      // `host` 是给宿主的动作（例如"把审批面板弹出来"）—— 无论 ok 与否都要带出去：
      // 待审批（ok:false）恰恰是最需要弹面板的时候。
      const guard = await guardAiToolCall(payload.tool, payload.args || {});
      if (!guard.ok) {
        return json(res, 200, {
          ok: false,
          error: guard.error,
          ...(guard.host ? { host: guard.host } : {}),
        });
      }
      const text = await fn(payload.args || {});
      // 宿主把整个对象 JSON.stringify 后给 AI。字段放在**顶层**（`{ok, text}`）
      // 而不是再包一层 `data` —— 与其它插件（如 config-export 的 `{ok, path, size…}`）
      // 一致，AI 少剥一层。
      return json(res, 200, { ok: true, text });
    } catch (e) {
      return json(res, 200, { ok: false, error: String(e?.message || e) });
    }
  }

  // ── 面板 API ──
  if (url.pathname === "/api/status") {
    let engine = "stopped", version = null, error = null;
    try {
      const info = await dbx.start();
      engine = "running";
      version = info?.serverInfo?.version ?? null;
    } catch (e) { engine = "error"; error = String(e?.message || e); }
    return json(res, 200, { ok: true, engine, version, error, dataDir: DATA_DIR });
  }

  if (url.pathname === "/api/connections") {
    try { return json(res, 200, { ok: true, connections: await listConnections(true) }); }
    catch (e) { return json(res, 200, { ok: false, error: String(e?.message || e) }); }
  }

  // ── AI 安全策略 / 审批（面板用，ticket 02）──
  if (url.pathname === "/api/ai-safety" && req.method === "GET") {
    try {
      const policy = readAiPolicy();
      const list = await listConnections(true);
      return json(res, 200, {
        ok: true,
        default: { ...policy.default },
        connections: list.map((c) => ({
          id: c.id,
          name: c.name,
          type: c.type,
          policy: aiSafety.effectivePolicy(policy, c.id),
        })),
      });
    } catch (e) { return json(res, 200, { ok: false, error: String(e?.message || e) }); }
  }

  // ── 引擎访问策略（ticket 03）──
  if (url.pathname === "/api/engine-policy" && req.method === "GET") {
    try {
      return json(res, 200, {
        ok: true,
        result: {
          defaultAccess: readEngineDefaultAccess(),
          // 插件自己的审批策略：两层关系要在界面上一起解释
          pluginPolicy: readAiPolicy().default,
        },
      });
    } catch (e) { return json(res, 200, { ok: false, error: String(e?.message || e) }); }
  }

  if (url.pathname === "/api/engine-policy" && req.method === "PUT") {
    let body;
    try { body = JSON.parse(await readBody(req)); } catch { return json(res, 400, { ok: false, error: "invalid JSON" }); }
    const level = body?.defaultAccess;
    if (!enginePolicy.validateLevel(level)) {
      return json(res, 400, {
        ok: false,
        error: `defaultAccess 只能是 ${enginePolicy.LEVELS.join(" / ")}，收到 ${JSON.stringify(level)}`,
      });
    }
    try {
      writeEngineDefaultAccess(level);
    } catch (e) {
      return json(res, 200, { ok: false, error: `写入引擎策略失败：${e?.message || e}` });
    }
    // 引擎只在启动时读策略 → 必须重启。stop() 后下一次调用自动 start()。
    dbx.policyManaged = true;
    dbx.stop();
    // 等引擎起来再回（用户点「保存」后马上看到「已重启」）；起不来如实报错，
    // 档位已经落库，用户可重试。
    try {
      await dbx.start();
      return json(res, 200, { ok: true, result: { restarted: true } });
    } catch (e) {
      return json(res, 200, {
        ok: false,
        result: { restarted: false },
        error: `档位已保存，但引擎重启失败：${e?.message || e}`,
      });
    }
  }

  if (url.pathname === "/api/ai-safety" && req.method === "PUT") {
    let body;
    try { body = JSON.parse(await readBody(req)); } catch { return json(res, 400, { ok: false, error: "invalid JSON" }); }
    const err = validatePolicyShape(body);
    if (err) return json(res, 400, { ok: false, error: err });
    // 用 parsePolicy 归一（补全缺省字段），落盘的就是规范形状
    const policy = aiSafety.parsePolicy(JSON.stringify(body));
    try {
      writeAiPolicy(policy);
      return json(res, 200, { ok: true, default: policy.default, connections: policy.connections });
    } catch (e) { return json(res, 200, { ok: false, error: String(e?.message || e) }); }
  }

  // 面板轮询待批列表（审批面板浮动在主窗口上，每 2s 一次）
  if (url.pathname === "/api/ai-approvals" && req.method === "GET") {
    const now = Date.now();
    const items = approvalQueue.listPending().map((it) => ({ ...it, remainingMs: Math.max(0, it.expiresAt - now) }));
    return json(res, 200, { ok: true, items });
  }

  const approvalMatch = /^\/api\/ai-approvals\/([^/]+)$/.exec(url.pathname);
  if (approvalMatch && req.method === "POST") {
    let a;
    try { a = JSON.parse(await readBody(req)); } catch { return json(res, 400, { ok: false, error: "invalid JSON" }); }
    const action = a?.action;
    if (!["allow_once", "allow_always", "deny"].includes(action)) {
      return json(res, 400, { ok: false, error: `未知 action：${action}（只接受 allow_once / allow_always / deny）` });
    }
    const id = decodeURIComponent(approvalMatch[1]);
    const entry = approvalQueue.listPending().find((it) => it.id === id);
    // 档位以该项入队时算出的为准（闸门在 request 时带上 `tier`），不在这里重判
    const tier = entry?.tier ?? "danger";
    const result = approvalQueue.resolve(id, action, tier);
    if (!result) return json(res, 404, { ok: false, error: `没有待审批项 ${id}（可能已超时或被处理）` });

    // 决定要落到「AI 重试那条命令」头上：闸门按 (连接, 工具, 规范化命令) 查表。
    //   allow_once  → 铸一次性许可（5 分钟），AI 重试同一条命令直接执行
    //   deny        → 留 60s 冷却标记，AI 立刻重试也不会再弹一次面板
    //   allow_always→ 写策略（下一行），重试时策略已是 allow
    const key = entry ? aiApprovalKey(entry.connectionId, entry.tool, entry.detail) : null;
    if (key) {
      if (action === "allow_once") aiPermits.set(key, Date.now() + AI_PERMIT_TTL_MS);
      else if (action === "deny") aiDenials.set(key, Date.now() + AI_DENIAL_TTL_MS);
    }
    // 「总是允许」只在这里写一次（闸门那一侧不写，见 guardAiToolCall 注释）
    if (result.applyAllow?.connectionId) {
      try {
        writeAiPolicy(aiSafety.setConnectionAction(readAiPolicy(), result.applyAllow.connectionId, result.applyAllow.tier, "allow"));
      } catch (e) { return json(res, 200, { ok: false, error: `写入策略失败：${String(e?.message || e)}` }); }
    }
    return json(res, 200, { ok: true });
  }

  if (url.pathname === "/api/connections/add" && req.method === "POST") {
    try {
      const a = JSON.parse(await readBody(req));
      const text = await TOOLS.dbx_add_source(a);
      return json(res, 200, { ok: true, text });
    } catch (e) {
      return json(res, 200, { ok: false, error: String(e?.message || e) });
    }
  }

  // ── SSH 隧道（票 01，spec 阶段 4）──────────────────────────────
  //
  // set：校验 → 停引擎并等退出 → 备份 dbx.db → 读改写 connections.config_json
  //      → 下次调用自动拉起引擎（它启动时才会读 新配置）
  // get：读当前 ssh 层（读之前不保证引擎在跑；我们自己开 DatabaseSync 读库）
  if (url.pathname === "/api/connection-tunnel/get" && req.method === "POST") {
    let a;
    try { a = JSON.parse(await readBody(req)); } catch { return json(res, 400, { ok: false, error: "invalid JSON" }); }
    const connectionId = String(a?.connectionId ?? "").trim();
    if (!connectionId) return json(res, 200, { ok: false, error: "缺少 connectionId" });
    try {
      // 引擎可能还没建库（首次运行）—— start() 会等预热结束或重新拉起
      await dbx.start();
      return json(res, 200, { ok: true, result: { tunnel: currentTunnelLayer(connectionId) } });
    } catch (e) {
      return json(res, 200, { ok: false, error: String(e?.message || e) });
    }
  }

  if (url.pathname === "/api/connection-tunnel/set" && req.method === "POST") {
    let a;
    try { a = JSON.parse(await readBody(req)); } catch { return json(res, 400, { ok: false, error: "invalid JSON" }); }
    const connectionId = String(a?.connectionId ?? "").trim();
    if (!connectionId) return json(res, 200, { ok: false, error: "缺少 connectionId" });

    try {
      await dbx.start();   // 确保 dbx.db 存在（首次运行时引擎才建库）

      // 关掉隧道有**两种写法**：`{ layer: null }`（服务端原生形状）与
      // `{ enabled: false }`（票据与 UI 用的形状）。早先只认前者 —— 按票据传
      // `enabled:false` 会落进「启用」分支去校验空 host → 报错且关不掉
      // （真机验收踩到）。两种都认，其余字段照旧。
      // 校验**先于任何写入**（含备份），失败时库里一个字节都不动。
      let layer;
      const disableRequested =
        (a?.layer === null || a?.enabled === false) && a?.host === undefined;
      if (disableRequested) {
        layer = null;
      } else {
        const keyPath = typeof a?.keyPath === "string" ? a.keyPath.trim() : "";
        const exists = !!keyPath && fs.existsSync(keyPath);
        const isFile = exists && fs.statSync(keyPath).isFile();
        const err = tunnelConfig.validateTunnelInput({
          host: a?.host, port: a?.port, user: a?.user, keyPath, exists, isFile,
        });
        if (err) return json(res, 200, { ok: false, error: err });
        layer = tunnelConfig.buildTransportLayer({
          host: a.host.trim(), port: a.port, user: a.user.trim(), keyPath,
        });
      }

      await stopDbxAndWait();
      const original = readConnectionConfig(connectionId);
      if (original == null) return json(res, 200, { ok: false, error: `没有连接 ${connectionId}` });
      const next = tunnelConfig.applyTunnelToConfig(original, layer);

      backupEngineDb();
      if (!writeConnectionConfig(connectionId, next)) {
        return json(res, 200, { ok: false, error: `写入连接 ${connectionId} 失败（连接不存在？）` });
      }
      // 引擎已停且不在这里重启 —— 下一次 RPC 自动 start() 并读新配置
      return json(res, 200, { ok: true, result: { applied: true } });
    } catch (e) {
      return json(res, 200, { ok: false, error: String(e?.message || e) });
    }
  }

  if (url.pathname === "/api/connections/remove" && req.method === "POST") {
    try {
      const a = JSON.parse(await readBody(req));
      // 面板删除按钮 —— AI 工具 dbx_remove_source 已移除（spec P2），这里直接走 removeConnection
      const text = await removeConnection(a?.connectionId);
      return json(res, 200, { ok: true, text });
    } catch (e) {
      return json(res, 200, { ok: false, error: String(e?.message || e) });
    }
  }

  // 面板执行查询：走 9000 行预算 + 缓存，返回第一页
  if (url.pathname === "/api/query" && req.method === "POST") {
    try {
      const a = JSON.parse(await readBody(req));
      // 面板查询自动记入历史（AI 走 /__mcp，不经过这里 —— 见「查询历史」一节）
      const result = await runPanelQuery(a);
      // `canPage` 由服务端判 —— 前端不要在本地再复制一份 `isProbablySelect`。
      // 两份实现一旦漂移，会出现「服务端拒绝分页、前端却给了入口」这类不一致，
      // 而两边各自测各自的全绿。
      //
      // ⚠️ 必须放进 `result` 里，不能放顶层：client.ts 见到 `result` 字段就只返回它，
      // 顶层的其它字段前端根本收不到。
      return json(res, 200, {
        ok: true,
        result: { ...result, canPage: isProbablySelect(a?.sql) },
      });
    } catch (e) {
      return json(res, 200, { ok: false, error: String(e?.message || e) });
    }
  }

  // ── 执行 .sql 文件（票 01）──────────────────────────────────────
  //
  // 预览与执行是**两次独立读文件**：执行时重算 sha256 与预览时给的一致才放行
  // （TOCTOU）。危险判定只在服务端做，用与 AI 闸门同一份 `lib/sql-danger.cjs`；
  // 面板只负责展示清单与确认，永远不发「我确认过了」这种无法验证的断言。
  if (url.pathname === "/api/sql-file/preview" && req.method === "POST") {
    try {
      const a = JSON.parse(await readBody(req));
      const read = sqlFile.readSqlFileSync(a?.path, fs);
      if (!read.ok) return json(res, 200, { ok: false, error: read.error });
      const dec = sqlFile.decodeSqlFile(read.buffer);
      if (!dec.ok) return json(res, 200, { ok: false, error: dec.error });
      const sum = sqlFile.summarizeSqlFile(dec.text);
      return json(res, 200, {
        ok: true,
        result: {
          path: a.path,
          size: read.buffer.length,
          sha256: crypto.createHash("sha256").update(read.buffer).digest("hex"),
          head: sum.head,
          statementCount: sum.statementCount,
          dangerous: findDangerousStatements(dec.text),
        },
      });
    } catch (e) {
      return json(res, 200, { ok: false, error: String(e?.message || e) });
    }
  }

  if (url.pathname === "/api/sql-file/execute" && req.method === "POST") {
    let a;
    try {
      a = JSON.parse(await readBody(req));
    } catch {
      return json(res, 200, { ok: false, error: "invalid JSON" });
    }
    const expected = String(a?.expectedHash ?? "").trim().toLowerCase();
    if (!expected) {
      return json(res, 200, { ok: false, error: "缺少 expectedHash —— 请先预览文件" });
    }
    // 文件校验放在 try 外面，**失败时直接返回，不进入执行包装**（不会记失败历史）
    const read = sqlFile.readSqlFileSync(a?.path, fs);
    if (!read.ok) return json(res, 200, { ok: false, error: read.error });
    const actual = crypto.createHash("sha256").update(read.buffer).digest("hex");
    if (actual !== expected) {
      return json(res, 200, { ok: false, error: "文件在确认之后被修改过，请重新预览" });
    }
    const dec = sqlFile.decodeSqlFile(read.buffer);
    if (!dec.ok) return json(res, 200, { ok: false, error: dec.error });
    const sum = sqlFile.summarizeSqlFile(dec.text);
    try {
      const result = await runPanelQuery({
        connectionId: a?.connectionId,
        database: a?.database,
        sql: dec.text,
        continueOnError: !!a?.continueOnError,
        useTransaction: !!a?.useTransaction,
        // 历史里不存整份脚本；sql 字段换成摘要（见 spec「历史记录」）
        historySql: `-- 文件: ${path.basename(a.path)}（${read.buffer.length}，${sum.statementCount} 条语句；sha256 ${actual.slice(0, 8)}）`,
      });
      return json(res, 200, {
        ok: true,
        result: { ...result, canPage: false },
      });
    } catch (e) {
      return json(res, 200, { ok: false, error: String(e?.message || e) });
    }
  }

  // 面板翻页：从缓存切片，不重新查库。
  // sort / filters 是 JSON 字符串；排序过滤作用在全量缓存上，然后才切页。
  if (url.pathname === "/api/result-page") {
    try {
      const cacheId = url.searchParams.get("cacheId");
      const page = url.searchParams.get("page");
      const pageSize = url.searchParams.get("pageSize");
      if (!cacheId) return json(res, 400, { ok: false, error: "缺少 cacheId" });
      const view = {
        sort: url.searchParams.get("sort"),
        filters: url.searchParams.get("filters"),
      };
      return json(res, 200, { ok: true, result: pageView(cacheId, page ?? 0, pageSize ?? 200, view) });
    } catch (e) {
      return json(res, 200, { ok: false, error: String(e?.message || e) });
    }
  }

  // 数据库分页（spec P0）：每页是一次新查询、下推到库，**不写缓存、不记历史**。
  if (url.pathname === "/api/page" && req.method === "POST") {
    try {
      const a = JSON.parse(await readBody(req));
      const result = await TOOLS.dbx_page({
        connectionId: a?.connectionId,
        database: a?.database,
        sql: a?.userSql,
        page: a?.page,
        pageSize: a?.pageSize,
        sort: a?.sort,
        filters: a?.filters,
      });
      return json(res, 200, { ok: true, result });
    } catch (e) {
      return json(res, 200, { ok: false, error: String(e?.message || e) });
    }
  }

  // 总数（惰性）：用户点了才跑。**过滤必须一起带**（见 TOOLS.dbx_count）。
  if (url.pathname === "/api/count" && req.method === "POST") {
    try {
      const a = JSON.parse(await readBody(req));
      const result = await TOOLS.dbx_count({
        connectionId: a?.connectionId,
        database: a?.database,
        sql: a?.userSql,
        filters: a?.filters,
      });
      return json(res, 200, { ok: true, result });
    } catch (e) {
      return json(res, 200, { ok: false, error: String(e?.message || e) });
    }
  }

  // 图表用：**全量行**（不是一页）。与 /api/result-page 同一套排序过滤 ——
  // 「表格显示什么，图就画什么」。用当前页画图会把第 1 页冒充全量，
  // 那是最容易让人得出错误结论的一类误导。
  if (url.pathname === "/api/result-data" && req.method === "GET") {
    try {
      const cacheId = url.searchParams.get("cacheId");
      if (!cacheId) return json(res, 400, { ok: false, error: "缺少 cacheId" });
      const hit = resultCache.get(cacheId);
      if (!hit) throw new Error("结果已过期（缓存最多保留 3 份，请重新执行查询）");
      hit.at = Date.now();
      const { sort, filters } = parseView({
        sort: url.searchParams.get("sort"),
        filters: url.searchParams.get("filters"),
      });
      const rows = applyQueryView(hit.rows, hit.columns, { sort, filters });
      return json(res, 200, {
        ok: true,
        result: {
          // 与 /api/result-page 同一个概念（表格结果），字段形状必须一致
          kind: "table",
          cacheId,
          columns: hit.columns,
          rows,
          totalRows: rows.length,
          unfilteredRows: hit.rows.length,
          truncated: !!hit.truncated,
        },
      });
    } catch (e) {
      return json(res, 200, { ok: false, error: String(e?.message || e) });
    }
  }

  if (url.pathname === "/api/databases" && req.method === "POST") {
    try {
      const a = JSON.parse(await readBody(req));
      const text = await TOOLS.dbx_list_databases(a);
      return json(res, 200, { ok: true, text });
    } catch (e) {
      return json(res, 200, { ok: false, error: String(e?.message || e) });
    }
  }

  if (url.pathname === "/api/tables" && req.method === "POST") {
    try {
      const a = JSON.parse(await readBody(req));
      const text = await TOOLS.dbx_list_tables(a);
      return json(res, 200, { ok: true, text });
    } catch (e) {
      return json(res, 200, { ok: false, error: String(e?.message || e) });
    }
  }

  // ── ER 图：整库元数据（列 + 外键 + 索引），spec D1 ──
  if (url.pathname === "/api/er-graph" && req.method === "POST") {
    try {
      const a = JSON.parse(await readBody(req));
      // SQLite 的「库」是文件（列 SQL 不按库名过滤）：别名模式下面板只知道
      // `main` 而没有文件路径，所以**库名为空时按连接取方言**，不强求库名。
      // MySQL / PG 的库名由面板传入；为空时列 SQL 匹配空 schema → 空图（可预期）。
      const { id, dialect, dbType } = await connectionDialect(a?.connectionId);
      const { runQuery, fetchPage } = erQueryChannel(id, a?.database);
      const { graph, reason } = await buildErGraph({ dialect, db: a?.database, runQuery, fetchPage });
      // 方言不认识 → 列也拿不到：给一个**空但合法**的图 + partial，界面显示
      // 「暂不支持关系提取」而不是报错。其它失败（连接不存在、列查询报错）照常 ok:false。
      if (reason === "dialect") {
        log(`ER 图：不支持的方言 ${JSON.stringify(dbType)}，返回空图`);
        return json(res, 200, {
          ok: true,
          graph: { ...graph, error: `数据库类型 ${JSON.stringify(dbType)} 暂不支持 ER 图` },
        });
      }
      return json(res, 200, { ok: true, graph });
    } catch (e) {
      return json(res, 200, { ok: false, error: String(e?.message || e) });
    }
  }

  // ── 对象列表：表与视图 / 例程 / 触发器，三组独立降级（spec 结构浏览）──
  if (url.pathname === "/api/objects" && req.method === "POST") {
    try {
      const a = JSON.parse(await readBody(req));
      const { id, dialect, dbType } = await connectionDialect(a?.connectionId);
      const groups = await buildObjectGroups({
        connectionId: id,
        database: a?.database,
        dialect,
        dbType,
        table: a?.table,
      });
      // 整请求 ok:true：组级失败在各组里报告。界面据此逐组显示，一棵失败不拖垮全树。
      return json(res, 200, { ok: true, groups });
    } catch (e) {
      return json(res, 200, { ok: false, error: String(e?.message || e) });
    }
  }

  // ── 单表结构：三条单表 SQL 串行取全 → 装配（任一条失败即整份失败）──
  if (url.pathname === "/api/table-detail" && req.method === "POST") {
    try {
      const a = JSON.parse(await readBody(req));
      if (!a?.table) throw new Error("table 必填");
      const { id, dialect } = await connectionDialect(a.connectionId);
      const detail = await buildTableStructure({
        connectionId: id,
        database: a.database,
        dialect,
        table: String(a.table),
      });
      return json(res, 200, { ok: true, detail });
    } catch (e) {
      return json(res, 200, { ok: false, error: String(e?.message || e) });
    }
  }

  // ── 对象源码：表的 DDL / 视图 / 例程 / 触发器的定义 ──
  if (url.pathname === "/api/object-source" && req.method === "POST") {
    try {
      const a = JSON.parse(await readBody(req));
      const ctx = await connectionDialect(a?.connectionId);
      const src = await readObjectSource(
        {
          connectionId: ctx.id,
          database: a?.database,
          kind: a?.kind,
          name: a?.name,
          objectType: a?.objectType,
          signature: a?.signature,
        },
        ctx,
      );
      // ⚠️ 必须包在 `result` 里：面板的 client.ts 把顶层 `text` 当成
      // 「整个载荷就是这个字符串」（那是给 /api/databases 之类的纯文本端点用的），
      // 直接摊开 `{ ok, text, language }` 会让弹窗收到一个 string、
      // 再读 .text 得到 undefined（用户实测：DDL 弹窗报「没有返回源码文本」）。
      return json(res, 200, { ok: true, result: src });
    } catch (e) {
      return json(res, 200, { ok: false, error: String(e?.message || e) });
    }
  }

  // ── 结构对比：两侧元数据 → 差异（spec D1~D8）──
  if (url.pathname === "/api/schema-diff" && req.method === "POST") {
    try {
      const a = JSON.parse(await readBody(req));
      const left = await resolveDiffSide(a?.left, "左");
      const right = await resolveDiffSide(a?.right, "右");
      const pair = schemaDiff.checkPair(left, right);
      if (!pair.ok) throw new Error(pair.error);
      const diff = await buildSchemaDiff({ left, right, channelOf: erQueryChannel });
      return json(res, 200, { ok: true, diff });
    } catch (e) {
      return json(res, 200, { ok: false, error: String(e?.message || e) });
    }
  }

  // ── 结构同步预览：生成 plan，不写库（spec P0 / D2）──
  if (url.pathname === "/api/schema-sync/preview" && req.method === "POST") {
    try {
      const a = JSON.parse(await readBody(req));
      const { plan } = await buildSchemaSyncPlan(a || {});
      return json(res, 200, { ok: true, plan });
    } catch (e) {
      return json(res, 200, { ok: false, error: String(e?.message || e) });
    }
  }

  // ── 结构同步执行：重新生成 plan + 逐条 + 遇错即停（D5）──
  if (url.pathname === "/api/schema-sync/execute" && req.method === "POST") {
    try {
      const a = JSON.parse(await readBody(req));
      return json(res, 200, { ok: true, ...(await executeSchemaSync(a || {})) });
    } catch (e) {
      return json(res, 200, { ok: false, error: String(e?.message || e) });
    }
  }

  // ── 执行计划：校验 → 方言 → 发 EXPLAIN → 解析成统一树（spec D6）──
  if (url.pathname === "/api/explain" && req.method === "POST") {
    try {
      const a = JSON.parse(await readBody(req));
      return json(res, 200, { ok: true, plan: await buildExplain(a || {}) });
    } catch (e) {
      return json(res, 200, { ok: false, error: String(e?.message || e) });
    }
  }

  // ── 表结构（决定「这张表能不能改」）──
  if (url.pathname === "/api/table-schema" && req.method === "POST") {
    try {
      const a = JSON.parse(await readBody(req));
      return json(res, 200, { ok: true, schema: await tableSchema(a) });
    } catch (e) {
      return json(res, 200, { ok: false, error: String(e?.message || e) });
    }
  }

  // ── 变更预览：生成 SQL，不执行 ──
  if (url.pathname === "/api/mutate/preview" && req.method === "POST") {
    try {
      const a = JSON.parse(await readBody(req));
      const plan = await buildMutation(a);
      return json(res, 200, { ok: true, preview: { sql: plan.sql, statements: plan.statements } });
    } catch (e) {
      return json(res, 200, { ok: false, error: String(e?.message || e) });
    }
  }

  // ── 变更执行：与预览共用 buildMutation，SQL 文本必然一致 ──
  if (url.pathname === "/api/mutate" && req.method === "POST") {
    try {
      const a = JSON.parse(await readBody(req));
      const plan = await buildMutation(a);
      return json(res, 200, { ok: true, result: await executeMutation(a, plan) });
    } catch (e) {
      return json(res, 200, { ok: false, error: String(e?.message || e) });
    }
  }

  // ── 导入预览：解析 + 映射 + 转换 + 生成 SQL，不写库（spec P3）──
  if (url.pathname === "/api/import/preview" && req.method === "POST") {
    try {
      const raw = await readBodyLoose(req, IMPORT_BODY_LIMIT);
      if (raw.tooLarge) {
        return json(res, 200, {
          ok: true,
          preview: {
            headers: [], mapping: [], unmappedFileColumns: [], missingRequired: [],
            sampleRows: [], totalRows: 0, failures: [],
            canExecute: false,
            blockingReason: `文件超过 ${fmtBytes(IMPORT_MAX_BYTES)} 上限，请拆成多个文件分别导入。`,
            statementCount: 0, scriptBytes: 0,
          },
        });
      }
      const a = JSON.parse(raw.text);
      const p = await planImport(a);
      return json(res, 200, {
        ok: true,
        preview: {
          headers: p.headers,
          mapping: p.mapping,
          unmappedFileColumns: p.unmappedFileColumns,
          missingRequired: p.missingRequired,
          sampleRows: p.sampleRows,
          totalRows: p.totalRows,
          failures: p.failures,
          parseErrors: p.parseErrors,
          canExecute: p.canExecute,
          ...(p.blockingReason ? { blockingReason: p.blockingReason } : {}),
          statementCount: p.statementCount,
          scriptBytes: p.scriptBytes,
          // 规格 P3 第 3 步要求「生成 SQL 并预览」。给**前几条**而不是整个脚本：
          // 完整的可能有几 MB，用户看不完，还白占带宽。
          sqlPreview: p.statements.slice(0, IMPORT_SQL_PREVIEW).join("\n"),
        },
      });
    } catch (e) {
      return json(res, 200, { ok: false, error: String(e?.message || e) });
    }
  }

  // ── 导入执行：**重新解析**（不信前端回传的转换结果）+ 一次事务（D6）──
  if (url.pathname === "/api/import/execute" && req.method === "POST") {
    try {
      const raw = await readBodyLoose(req, IMPORT_BODY_LIMIT);
      if (raw.tooLarge) {
        return json(res, 200, { ok: false, error: `文件超过 ${fmtBytes(IMPORT_MAX_BYTES)} 上限，请拆成多个文件分别导入。` });
      }
      const a = JSON.parse(raw.text);
      const p = await planImport(a);
      if (!p.canExecute) {
        // 与预览同一套判定：不放过「预览说不行、执行却照做」这条缝
        return json(res, 200, { ok: false, error: p.blockingReason || "导入被拒绝" });
      }
      if (p.statementCount === 0) return json(res, 200, { ok: false, error: "文件里没有可导入的数据行" });
      const { id, dialect } = await connectionDialect(a.connectionId);
      const result = await executeMutation(
        { database: a.database },
        { id, dialect, statements: [], sql: p.sql },
      );
      return json(res, 200, { ok: true, affectedRows: result.affectedRows, elapsedMs: result.elapsedMs });
    } catch (e) {
      return json(res, 200, { ok: false, error: String(e?.message || e) });
    }
  }

  // ── 查询历史：最近的在前 ──
  if (url.pathname === "/api/history" && req.method === "GET") {
    return json(res, 200, { ok: true, history: readHistory() });
  }
  if (url.pathname === "/api/history" && req.method === "DELETE") {
    try {
      await withHistoryLock(async () => writeHistory([]));
      return json(res, 200, { ok: true });
    } catch (e) {
      return json(res, 200, { ok: false, error: String(e?.message || e) });
    }
  }

  // ── 导出：从结果缓存取**全部行**（不受分页影响）──
  if (url.pathname === "/api/export" && req.method === "GET") {
    const cacheId = url.searchParams.get("cacheId");
    const format = String(url.searchParams.get("format") || "").toLowerCase();
    const table = url.searchParams.get("table") || "query";
    if (!cacheId) return jsonUtf8(res, 400, { ok: false, error: "缺少 cacheId" });
    if (!format) return jsonUtf8(res, 400, { ok: false, error: "缺少 format（csv / csv-excel / json / sql）" });
    if (!FORMATS[format]) {
      return jsonUtf8(res, 400, { ok: false, error: `不支持的导出格式 ${JSON.stringify(format)}（只接受 csv / csv-excel / json / sql）` });
    }

    const hit = resultCache.get(cacheId);
    if (!hit) {
      return jsonUtf8(res, 404, {
        ok: false,
        error: "结果已过期（缓存最多保留 3 份，请重新执行查询后再导出）",
      });
    }
    try {
      let body = buildExport(format, hit, table);
      // BOM 在**传输层**加：内容和 csv 逐字节相同，只是文件头多 3 字节。
      // 交给 sendFile 时它按 Buffer 重新算 Content-Length —— 否则浏览器按字节数
      // 截断，末尾会少一截。
      if (FORMATS[format].bom) {
        body = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(body, "utf8")]);
      }
      return sendFile(res, {
        contentType: FORMATS[format].contentType,
        fileName: exportFileName(table, format),
        body,
      });
    } catch (e) {
      return jsonUtf8(res, 400, { ok: false, error: String(e?.message || e) });
    }
  }

  return json(res, 404, { ok: false, error: "not found" });
}

// 首次启动创建默认策略文件（<DATA_DIR>/ai-safety.json）
ensureAiPolicyFile();

const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    log("handle 失败:", e);
    try { jsonUtf8(res, 500, { ok: false, error: String(e?.message || e) }); } catch { /* 已经回过了 */ }
  });
});

// ── 启动 ──────────────────────────────────────────────────────────
//
// ⚠️ `PLUGIN_PORT=` 必须是 stdout 的第一行、也是最后一行 —— 宿主读完第一行
// 就停止读 stdout，多余的输出会 EPIPE。所有日志一律走 stderr。
//
// `EACCES` 也要退到系统端口：Windows 的系统保留端口段（Hyper-V/WSL/Docker）
// 会报 EACCES 而不是 EADDRINUSE（2026-11-23 在 mouse-keyboard 上踩过）。

// 测试模式下不监听（见下方测试入口的说明）
if (!process.env.DBX_NO_LISTEN) {

let started = false;
let retried = false;

server.on("error", (err) => {
  if (started) { log("运行期 server 错误:", err?.message); return; }
  if ((err.code === "EADDRINUSE" || err.code === "EACCES") && !retried) {
    retried = true;
    log(`端口不可用（${err.code}）→ 改用系统分配端口`);
    server.listen(0, "127.0.0.1");
    return;
  }
  log("监听失败:", err?.message);
  console.log("PLUGIN_PORT=0");
  process.exit(1);
});

server.listen(0, "127.0.0.1", () => {
  if (started) return;   // 首次 listen 失败后它的回调仍挂着（Node 行为）
  started = true;
  const port = server.address().port;
  console.log(`PLUGIN_PORT=${port}`);
  log(`listening on 127.0.0.1:${port}; engine=${DBX_EXE}`);
  // 预热：引擎起来了面板就能立刻用。失败不影响插件本身（面板会显示错误）
  dbx.start().catch((e) => log("引擎预热失败:", e?.message));
});

function shutdown() {
  dbx.stop();
  try { server.close(); } catch { /* 已经关了 */ }
}
process.on("exit", shutdown);
process.on("SIGINT", () => { shutdown(); process.exit(0); });
process.on("SIGTERM", () => { shutdown(); process.exit(0); });

} else {
  // ── 进程内测试入口（server.er.test.cjs 用）──
  // 不监听端口、不打印 PLUGIN_PORT；由测试自己 listen 到随机端口，
  // 并且可以直接替换 dbx，让「引擎」返回白名单外的行
  // （翻页取全这条只能在进程内模拟超过 9000 行的结果）。
  module.exports = {
    handle,
    dbx,
    TOOLS,
    AI_TOOLS,
    fetchAllRows,
    buildErGraph,
    buildSchemaDiff,
    // 结构同步（02）：测试经 deps 注入假引擎/假查询通道来覆盖编排语义
    buildSchemaSyncPlan,
    executeSchemaSync,
    runSchemaSyncTool,
    resolveSyncDeps,
    // 引擎回执 → 成功/失败的翻译（`results` 复数与空回执两种高危形状）
    interpretSchemaExecuteResult,
    // Redis 工具（03）：参数编排是纯函数；闸门分流抽出来便于变异验证
    buildRedisToolCall,
    guardTierOf,
  };
}

/** 进程内测试：监听随机端口并 resolve 端口号。 */
function startTestServer() {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve(server.address().port);
    });
  });
}
if (process.env.DBX_NO_LISTEN) module.exports.startServer = startTestServer;

