// ── 新建连接表单的纯逻辑（ticket 07）──────────────────────────────
//
// 运行: cd packages/plugins/dbx/ui && node --test src/lib/connection-form.test.mjs
//
// 组件只负责渲染与接线；这里钉住四件会**静默**出错的事：
//   ① 引擎默认值（端口/用户/默认库）—— 填错不报错，只是连不上，
//      用户会以为是网络问题，而不是「端口填错了」
//   ② 引擎形态（文件型 vs 网络型）决定的字段可见性 —— 判错会让
//      SQLite 连接带着 3306 去连，或者把 SSH 区摆在文件型数据库上
//   ③ 切换引擎时的覆盖规则 —— 端口是引擎属性（必须重置），
//      主机/用户名是用户输入（不能冲掉）
//   ④ 提交给 /api/connections/add 的请求体形状 —— 与 server.cjs 的期望一致

"use strict";

/**
 * 引擎元数据。端口号来自各引擎的公认默认值，不是编的。
 *
 * `file: true` 表示文件型数据库：没有主机/端口，`host` 字段填的是文件路径。
 * `note` 是给用户的一句提示，说明这个引擎容易踩的坑。
 *
 * ⚠️ **这份清单只列内嵌引擎真的能连的类型**（2026-12-02 对随包 `dbx-mcp.exe`
 * 逐项实测，不是照抄上游 README）：
 *   · `mariadb` → `INVALID_CONNECTION_TYPE: Unsupported database type: mariadb`
 *     （引擎注册表里没有这个名字；MariaDB 只能按 mysql 类型连）
 *   · `oracle`  → `oracle driver is not installed. Please install it from the Driver Manager.`
 *   · `duckdb`  → `DuckDB driver is not installed. ... or set DBX_DUCKDB_DRIVER_PATH.`
 * 后两者是外挂驱动（JDBC / 本地 dylib），插件不带 Driver Manager，选了也连不上。
 * MySQL / PostgreSQL / SQL Server / ClickHouse 实测能走到 TCP 连接阶段；
 * Redis / MongoDB 是驱动在、但查询走各自协议（见各自的 note）。
 * **要加新引擎，先用真引擎连一次，再进这张表。**
 */
const ENGINES = [
  {
    id: "mysql", name: "MySQL", defaultPort: 3306, defaultUser: "root",
    defaultDatabase: null, file: false,
    note: "默认端口 3306。与 MySQL 协议兼容的库（如 MariaDB）也选这一项。",
  },
  {
    id: "postgres", name: "PostgreSQL", defaultPort: 5432, defaultUser: "postgres",
    defaultDatabase: "postgres", file: false,
    note: "默认端口 5432，默认库 postgres。连不上时先确认 pg_hba.conf 是否允许该主机。",
  },
  {
    id: "sqlserver", name: "SQL Server", defaultPort: 1433, defaultUser: "sa",
    defaultDatabase: null, file: false,
    note: "默认端口 1433。命名实例的端口可能被改写，请填实际监听端口。",
  },
  {
    id: "clickhouse", name: "ClickHouse", defaultPort: 8123, defaultUser: "default",
    defaultDatabase: "default", file: false,
    note: "HTTP 接口默认 8123（原生 TCP 是 9000）。默认用户 default、默认库 default。",
  },
  {
    id: "redis", name: "Redis", defaultPort: 6379, defaultUser: "",
    defaultDatabase: "0", file: false,
    note: "默认端口 6379。面板的 SQL 编辑器不执行 Redis 命令 —— 这个连接是给 AI 的 dbx_redis_command 用的。",
  },
  {
    id: "mongodb", name: "MongoDB", defaultPort: 27017, defaultUser: "root",
    defaultDatabase: "admin", file: false,
    note: "默认端口 27017，建议用 admin 库的账号认证。面板里要用 MongoDB 语法查询（如 db.users.find({})），不支持 SQL。",
  },
  {
    id: "sqlite", name: "SQLite", defaultPort: null, defaultUser: "",
    defaultDatabase: null, file: true,
    note: "文件型数据库：无需主机与端口。填绝对文件路径，文件必须已存在。",
  },
];

const ENGINE_IDS = ENGINES.map((e) => e.id);

/** 按 id 取引擎；未知 id 退回 MySQL（表单永远有确定形态，不进入「半初始化」）。 */
function engineOf(id) {
  return ENGINES.find((e) => e.id === id) || ENGINES[0];
}

/**
 * 由引擎决定表单各字段的可见/禁用状态。
 *
 * 组件据此渲染，测试据此钉住 —— 这两件事必须来自同一个函数，
 * 否则「测试说会禁用、界面没禁用」这种漂移没人发现。
 */
function fieldState(engineId) {
  const e = engineOf(engineId);
  return {
    /** 主机那栏的标签：网络型是「主机」，文件型是「文件路径」。 */
    hostLabel: e.file ? "文件路径" : "主机",
    hostPlaceholder: e.file ? "D:/data/app.db" : "127.0.0.1",
    showPort: !e.file,
    showCredentials: !e.file,
    showDefaultDatabase: !e.file,
    showSsh: !e.file,
    /** 被禁用的字段（渲染成 disabled，而不是隐藏 —— 让人看清为什么不适用）。 */
    disabled: e.file ? ["port", "username", "password", "database"] : [],
  };
}

/**
 * 切换引擎时的字段合并。
 *
 * 规则（见 spec「实现决策 · 切换引擎时的覆盖规则」）：
 *   · 端口**一律重置**为该引擎默认值 —— 端口是引擎属性，不是用户输入
 *   · 主机 / 用户名 / 默认库：用户填过就保留，空着才用引擎默认值
 *   · 文件型与网络型互切：清空不适用的字段（否则会带着上一种形态的脏值提交）
 */
function applyEngineChange(prev, engineId) {
  const e = engineOf(engineId);
  const wasFile = engineOf(prev.engineId).file;
  const nowFile = e.file;

  if (wasFile !== nowFile) {
    // 形态变了：主机含义都不同了，必须清空，不能拿文件路径当主机名。
    // **连接名与 SSH 配置不是形态相关字段** —— 必须保留，否则用户填好的名字
    // 会被「换个引擎」这个动作静默清掉（早先版本就是这样）。
    return {
      ...prev,
      engineId,
      host: "",
      port: nowFile ? "" : String(e.defaultPort),
      username: nowFile ? "" : (prev.username || e.defaultUser),
      password: "",
      database: nowFile ? "" : (prev.database || e.defaultDatabase || ""),
    };
  }

  return {
    ...prev,
    engineId,
    port: nowFile ? "" : String(e.defaultPort),
    username: nowFile ? "" : (prev.username || e.defaultUser),
  };
}

const PORT_MIN = 1;
const PORT_MAX = 65535;

/**
 * 校验表单 → `{ 字段: 错误文案 }`，合法返回 `{}`。
 *
 * 逐字段返回：组件把每条文案挂到对应输入框下面。合并成一句
 * 「请检查输入」会让用户不知道去改哪一格。
 */
function validateConnection(form) {
  const f = form || {};
  const e = engineOf(f.engineId);
  const errs = {};

  if (!String(f.name ?? "").trim()) errs.name = "请填写连接名称";

  if (!String(f.host ?? "").trim()) {
    errs.host = e.file ? "请填写文件路径" : "请填写主机";
  }

  if (!e.file) {
    const rawPort = f.port === undefined || f.port === null ? "" : String(f.port).trim();
    if (rawPort === "") {
      errs.port = "请填写端口";
    } else {
      const n = Number(rawPort);
      if (!Number.isInteger(n) || n < PORT_MIN || n > PORT_MAX) {
        errs.port = `端口必须是 ${PORT_MIN}–${PORT_MAX} 的整数`;
      }
    }
  }

  // SSH 隧道只在启用时校验（没启用就整块作废，不该拦截保存）
  if (f.ssh === true && !e.file) {
    if (!String(f.sshHost ?? "").trim()) errs.sshHost = "请填写 SSH 主机";
    if (!String(f.sshUser ?? "").trim()) errs.sshUser = "请填写 SSH 用户";
    if (!String(f.sshKeyPath ?? "").trim()) errs.sshKeyPath = "请选择私钥文件";

    const rawSport = f.sshPort === undefined || f.sshPort === null ? "" : String(f.sshPort).trim();
    if (rawSport !== "") {
      const n = Number(rawSport);
      if (!Number.isInteger(n) || n < PORT_MIN || n > PORT_MAX) {
        errs.sshPort = `SSH 端口必须是 ${PORT_MIN}–${PORT_MAX} 的整数`;
      }
    }
  }

  return errs;
}

/**
 * 表单 → `/api/connections/add` 请求体。
 *
 * 与 server.cjs 的 `dbx_add_source` 入参对齐：
 * 端口留空在**非文件型**下不该发生（已被校验拦住），这里仍归一成 0，
 * 与引擎「0 表示用默认端口」的约定一致。
 */
function toAddPayload(form) {
  const f = form || {};
  const e = engineOf(f.engineId);
  const rawPort = f.port === undefined || f.port === null ? "" : String(f.port).trim();

  return {
    name: String(f.name ?? "").trim(),
    dbType: e.id,
    host: String(f.host ?? "").trim(),
    port: rawPort === "" ? 0 : Number(rawPort),
    username: String(f.username ?? "").trim() || undefined,
    password: f.password ? String(f.password) : undefined,
    database: String(f.database ?? "").trim() || undefined,
  };
}

/** 空的初始表单（选定引擎后各字段的默认值就位）。 */
function emptyForm(engineId) {
  const e = engineOf(engineId);
  return {
    engineId: e.id,
    name: "",
    host: "",
    port: e.file ? "" : String(e.defaultPort),
    username: e.file ? "" : e.defaultUser,
    password: "",
    database: e.file ? "" : (e.defaultDatabase || ""),
    ssh: false,
    sshHost: "",
    sshPort: "22",
    sshUser: "",
    sshKeyPath: "",
  };
}

module.exports = {
  ENGINES,
  ENGINE_IDS,
  engineOf,
  fieldState,
  applyEngineChange,
  validateConnection,
  toAddPayload,
  emptyForm,
  PORT_MIN,
  PORT_MAX,
};
