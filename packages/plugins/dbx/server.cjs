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

const PLUGIN_ROOT = __dirname;
/**
 * 数据目录（密钥、引擎库、查询历史）。
 *
 * `DBX_DATA_DIR` 可以覆盖 —— 测试必须能指到临时目录，否则跑一次契约测试
 * 就会把开发者的连接配置搅乱（实测踩到：测试里看到的连接列表混着真实连接）。
 * 生产路径不变，仍然是插件目录下的 `.data/`。
 */
const DATA_DIR = process.env.DBX_DATA_DIR?.trim()
  ? path.resolve(process.env.DBX_DATA_DIR.trim())
  : path.join(PLUGIN_ROOT, ".data");
const DBX_EXE = path.join(PLUGIN_ROOT, "vendor", "win32-x64", "dbx-mcp.exe");
const KEY_FILE = path.join(DATA_DIR, "secret.key");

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
      if (parsed && parsed.mcp_access_policy) return;   // 已有策略，尊重它
    }
    const policy = {
      version: 2,
      defaultAccess: "full",
      visibility: "all",
      rules: [],
      pluginToolsMode: "auto",
    };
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

    if (ensureWritePolicy()) {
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
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`数据库引擎响应超时（${method}）`));
        }
      }, timeoutMs);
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

async function listConnections(force = false) {
  if (!force && Date.now() - connCache.at < 5000) return connCache.list;
  const text = await dbx.callTool("dbx_list_connections", {});
  const list = parseConnectionTable(text);
  connCache = { at: Date.now(), list };
  return list;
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

  async dbx_remove_source(a) {
    const id = await resolveId(a?.connectionId);
    const text = await dbx.callTool("dbx_remove_connection", { connection_id: id });
    connCache.at = 0;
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
    const id = await resolveId(a?.connectionId);
    const pageSize = clampPageSize(a?.pageSize);
    const started = Date.now();

    const raw = await dbx.callToolRaw("dbx_execute_query", {
      connection_id: id,
      sql: a.sql,
      ...(a?.database ? { database: a.database } : {}),
      max_rows: PANEL_MAX_ROWS,
    });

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

    const columns = (qr.columns || []).map((name, i) => ({
      name,
      type: qr.column_types?.[i] ?? null,
    }));
    const cacheId = cacheResult({ columns, rows: qr.rows });

    return {
      kind: "table",
      // 首次查询也接受排序过滤（面板可能在重跑同一条 SQL 时保留原条件）
      ...pageView(cacheId, 0, pageSize, { sort: a?.sort, filters: a?.filters }),
      elapsedMs: qr.execution_time_ms ?? Date.now() - started,
      // 引擎/驱动是否已经把结果截断了 —— 面板要如实告诉用户
      truncated: !!qr.truncated,
      rowCap: PANEL_MAX_ROWS,
    };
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
    });
  },

  async dbx_get_schema_context(a) {
    const id = await resolveId(a?.connectionId);
    return dbx.callTool("dbx_get_schema_context", {
      connection_id: id,
      ...(a?.database ? { database: a.database } : {}),
    });
  },
};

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
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  });
  res.end(body);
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

  if (url.pathname === "/api/connections/add" && req.method === "POST") {
    try {
      const a = JSON.parse(await readBody(req));
      const text = await TOOLS.dbx_add_source(a);
      return json(res, 200, { ok: true, text });
    } catch (e) {
      return json(res, 200, { ok: false, error: String(e?.message || e) });
    }
  }

  if (url.pathname === "/api/connections/remove" && req.method === "POST") {
    try {
      const a = JSON.parse(await readBody(req));
      const text = await TOOLS.dbx_remove_source(a);
      return json(res, 200, { ok: true, text });
    } catch (e) {
      return json(res, 200, { ok: false, error: String(e?.message || e) });
    }
  }

  // 面板执行查询：走 9000 行预算 + 缓存，返回第一页
  if (url.pathname === "/api/query" && req.method === "POST") {
    try {
      const a = JSON.parse(await readBody(req));
      const result = await TOOLS.dbx_query_panel(a);
      return json(res, 200, { ok: true, result });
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

  return json(res, 404, { ok: false, error: "not found" });
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    log("handle 失败:", e);
    try { json(res, 500, { ok: false, error: String(e?.message || e) }); } catch { /* 已经回过了 */ }
  });
});

// ── 启动 ──────────────────────────────────────────────────────────
//
// ⚠️ `PLUGIN_PORT=` 必须是 stdout 的第一行、也是最后一行 —— 宿主读完第一行
// 就停止读 stdout，多余的输出会 EPIPE。所有日志一律走 stderr。
//
// `EACCES` 也要退到系统端口：Windows 的系统保留端口段（Hyper-V/WSL/Docker）
// 会报 EACCES 而不是 EADDRINUSE（2026-11-23 在 mouse-keyboard 上踩过）。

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
