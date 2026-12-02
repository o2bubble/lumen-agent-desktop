// 运行: cd packages/plugins/dbx/ui && node --test src/lib/connection-form.test.mjs
import test from "node:test";
import assert from "node:assert";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  ENGINES,
  engineOf,
  fieldState,
  applyEngineChange,
  validateConnection,
  toAddPayload,
  emptyForm,
} = require("./connection-form.cjs");

// ── 引擎元数据 ──────────────────────────────────────────────

test("每个引擎都有确定的形态：文件型无端口，网络型有合理的默认端口", () => {
  for (const e of ENGINES) {
    if (e.file) {
      assert.strictEqual(e.defaultPort, null, `${e.name} 是文件型，不该有默认端口`);
    } else {
      assert.ok(
        Number.isInteger(e.defaultPort) && e.defaultPort > 0 && e.defaultPort < 65536,
        `${e.name} 的默认端口不合法：${e.defaultPort}`,
      );
    }
    assert.ok(e.note && e.note.length > 8, `${e.name} 缺少提示文案`);
  }
});

test("默认端口取各引擎的公认值（不是随手编的）", () => {
  const expected = {
    mysql: 3306, postgres: 5432, sqlserver: 1433,
    redis: 6379, mongodb: 27017, clickhouse: 8123,
  };
  for (const [id, port] of Object.entries(expected)) {
    assert.strictEqual(engineOf(id).defaultPort, port, `${id} 端口应为 ${port}`);
  }
});

test("ClickHouse 用 HTTP 接口端口 8123，不是原生 TCP 的 9000", () => {
  assert.strictEqual(engineOf("clickhouse").defaultPort, 8123);
});

test("未知引擎 id 退回 MySQL —— 表单永远有确定形态，不进入半初始化", () => {
  assert.strictEqual(engineOf("nope").id, "mysql");
  assert.strictEqual(engineOf(undefined).id, "mysql");
});

test("清单只含随包引擎真的能用的类型（2026-12-02 实测）", () => {
  // mariadb → INVALID_CONNECTION_TYPE；oracle/duckdb → driver is not installed。
  // 这三个**不许**回到清单里，除非重新编译/随包提供驱动后重新实测。
  const ids = ENGINES.map((e) => e.id).sort();
  assert.deepStrictEqual(ids, [
    "clickhouse", "mongodb", "mysql", "postgres", "redis", "sqlite", "sqlserver",
  ]);
  for (const unsupported of ["mariadb", "oracle", "duckdb"]) {
    assert.ok(!ids.includes(unsupported), `${unsupported} 引擎不可用，不能出现在网格里`);
  }
});

test("文件型引擎被正确标记（目前只有 SQLite —— DuckDB 驱动不在包里）", () => {
  const fileEngines = ENGINES.filter((e) => e.file).map((e) => e.id).sort();
  assert.deepStrictEqual(fileEngines, ["sqlite"]);
});

// ── 字段可见性 ──────────────────────────────────────────────

test("网络型：端口、凭据、默认库、SSH 全部出现，主机标签是「主机」", () => {
  const s = fieldState("postgres");
  assert.strictEqual(s.hostLabel, "主机");
  assert.strictEqual(s.showPort, true);
  assert.strictEqual(s.showCredentials, true);
  assert.strictEqual(s.showDefaultDatabase, true);
  assert.strictEqual(s.showSsh, true);
  assert.deepStrictEqual(s.disabled, []);
  // 没有任何 TLS 控件：引擎的 ssl 参数没有从 server.cjs 透传，表单就不该假装有
  assert.ok(!("showTls" in s), "TLS 是死字段，组件从未渲染它");
});

test("文件型：端口/凭据/默认库/SSH 全部不出现，标签改叫「文件路径」", () => {
  const s = fieldState("sqlite");
  assert.strictEqual(s.hostLabel, "文件路径");
  assert.strictEqual(s.showPort, false);
  assert.strictEqual(s.showCredentials, false);
  assert.strictEqual(s.showDefaultDatabase, false);
  assert.strictEqual(s.showSsh, false);
  // 被隐藏的字段同时要标记为 disabled —— 组件据此统一处理
  assert.deepStrictEqual(s.disabled.sort(), ["database", "password", "port", "username"]);
});

// ── 切换引擎 ────────────────────────────────────────────────

test("切引擎一律重置端口为该引擎默认值（端口是引擎属性）", () => {
  const prev = { ...emptyForm("mysql"), port: "3307", host: "db.local" };
  const next = applyEngineChange(prev, "postgres");
  assert.strictEqual(next.port, "5432");
});

test("切引擎不冲掉用户填过的主机名", () => {
  const prev = { ...emptyForm("mysql"), host: "db.internal" };
  const next = applyEngineChange(prev, "postgres");
  assert.strictEqual(next.host, "db.internal");
});

test("切引擎不冲掉用户填过的用户名", () => {
  const prev = { ...emptyForm("mysql"), username: "app_user" };
  const next = applyEngineChange(prev, "postgres");
  assert.strictEqual(next.username, "app_user");
});

test("用户名空着时用新引擎的默认值", () => {
  const prev = { ...emptyForm("mysql"), username: "" };
  const next = applyEngineChange(prev, "postgres");
  assert.strictEqual(next.username, "postgres");
});

test("网络型 → 文件型：清空主机/端口/用户名/密码/库（不能拿主机名当文件路径）", () => {
  const prev = { ...emptyForm("mysql"), host: "10.0.0.5", password: "secret", database: "shop" };
  const next = applyEngineChange(prev, "sqlite");
  assert.strictEqual(next.host, "");
  assert.strictEqual(next.port, "");
  assert.strictEqual(next.username, "");
  assert.strictEqual(next.password, "");
  assert.strictEqual(next.database, "");
});

test("形态互切必须保留连接名（用户输入，不是形态相关字段）", () => {
  const named = { ...emptyForm("mysql"), name: "线上主库" };
  assert.strictEqual(applyEngineChange(named, "sqlite").name, "线上主库", "网络 → 文件丢了名称");
  assert.strictEqual(
    applyEngineChange({ ...emptyForm("sqlite"), name: "本地库" }, "postgres").name,
    "本地库",
    "文件 → 网络丢了名称",
  );
});

test("文件型 → 网络型：带出新引擎的端口与默认用户", () => {
  const prev = { ...emptyForm("sqlite"), host: "D:/a.db" };
  const next = applyEngineChange(prev, "postgres");
  assert.strictEqual(next.host, "");
  assert.strictEqual(next.port, "5432");
  assert.strictEqual(next.username, "postgres");
  assert.strictEqual(next.database, "postgres");
});

test("同形态互切（mysql → postgres）保留主机，端口重置为新引擎默认值", () => {
  const prev = { ...emptyForm("mysql"), host: "db.local", port: "9999" };
  const next = applyEngineChange(prev, "postgres");
  assert.strictEqual(next.host, "db.local");
  assert.strictEqual(next.port, "5432");
});

test("切换引擎不会丢失其它无关字段（SSH 配置）", () => {
  const prev = { ...emptyForm("mysql"), ssh: true, sshHost: "jump.local" };
  const next = applyEngineChange(prev, "postgres");
  assert.strictEqual(next.ssh, true);
  assert.strictEqual(next.sshHost, "jump.local");
});

// ── 校验 ────────────────────────────────────────────────────

test("名称必填", () => {
  const errs = validateConnection({ ...emptyForm("mysql"), name: "  " });
  assert.strictEqual(errs.name, "请填写连接名称");
});

test("网络型：主机与端口都必填", () => {
  const errs = validateConnection({ ...emptyForm("mysql"), name: "x" });
  assert.strictEqual(errs.host, "请填写主机");
  assert.ok(!errs.port, "端口有默认值，不该报错");
});

test("端口必须是 1–65535 的整数", () => {
  const base = { ...emptyForm("mysql"), name: "x", host: "h" };
  assert.ok(validateConnection({ ...base, port: "0" }).port);
  assert.ok(validateConnection({ ...base, port: "65536" }).port);
  assert.ok(validateConnection({ ...base, port: "abc" }).port);
  assert.ok(validateConnection({ ...base, port: "3.5" }).port);
  assert.ok(!validateConnection({ ...base, port: "1" }).port);
  assert.ok(!validateConnection({ ...base, port: "65535" }).port);
});

test("文件型：只要求文件路径，不校验端口", () => {
  const form = { ...emptyForm("sqlite"), name: "本地库" };
  const errs = validateConnection(form);
  assert.strictEqual(errs.host, "请填写文件路径");
  assert.ok(!errs.port, "文件型不该报端口错误");

  const ok = validateConnection({ ...form, host: "D:/data/app.db" });
  assert.deepStrictEqual(ok, {});
});

test("SSH 未启用时完全不校验 SSH 字段", () => {
  const form = { ...emptyForm("mysql"), name: "x", host: "h", ssh: false };
  assert.deepStrictEqual(validateConnection(form), {});
});

test("SSH 启用时逐字段报错", () => {
  const form = { ...emptyForm("mysql"), name: "x", host: "h", ssh: true };
  const errs = validateConnection(form);
  assert.ok(errs.sshHost);
  assert.ok(errs.sshUser);
  assert.ok(errs.sshKeyPath);
});

test("SSH 端口留空视为用默认 22，不报错", () => {
  const form = {
    ...emptyForm("mysql"), name: "x", host: "h", ssh: true,
    sshHost: "jump", sshUser: "deploy", sshKeyPath: "C:/k",
    sshPort: "",
  };
  assert.deepStrictEqual(validateConnection(form), {});
});

test("SSH 端口非法时报错", () => {
  const form = {
    ...emptyForm("mysql"), name: "x", host: "h", ssh: true,
    sshHost: "jump", sshUser: "deploy", sshKeyPath: "C:/k",
    sshPort: "70000",
  };
  assert.ok(validateConnection(form).sshPort);
});

test("文件型即使误开了 SSH 也不校验（形态上不该出现这块 UI）", () => {
  const form = { ...emptyForm("sqlite"), name: "x", host: "D:/a.db", ssh: true };
  assert.deepStrictEqual(validateConnection(form), {});
});

// ── 请求体 ──────────────────────────────────────────────────

test("请求体字段与 server.cjs 的 dbx_add_source 对齐", () => {
  const form = {
    ...emptyForm("postgres"), name: "  线上库  ", host: " 10.0.0.5 ",
    port: "5432", username: "app", password: "pw", database: "shop",
  };
  const p = toAddPayload(form);
  assert.strictEqual(p.name, "线上库", "名称要 trim");
  assert.strictEqual(p.dbType, "postgres");
  assert.strictEqual(p.host, "10.0.0.5", "主机要 trim");
  assert.strictEqual(p.port, 5432, "端口要是数字，不是字符串");
  assert.strictEqual(p.username, "app");
  assert.strictEqual(p.password, "pw");
  assert.strictEqual(p.database, "shop");
});

test("空的可选字段不出现在请求体里（不发空字符串覆盖引擎默认）", () => {
  const form = { ...emptyForm("mysql"), name: "x", host: "h", username: "", password: "", database: "" };
  const p = toAddPayload(form);
  assert.strictEqual(p.username, undefined);
  assert.strictEqual(p.password, undefined);
  assert.strictEqual(p.database, undefined);
});

test("文件型：端口归一成 0，与引擎「0 = 用默认」的约定一致", () => {
  const form = { ...emptyForm("sqlite"), name: "x", host: "D:/a.db" };
  const p = toAddPayload(form);
  assert.strictEqual(p.port, 0);
  assert.strictEqual(p.dbType, "sqlite");
});

// ── 初始表单 ────────────────────────────────────────────────

test("空表单带出该引擎的默认端口/用户/库", () => {
  const f = emptyForm("postgres");
  assert.strictEqual(f.engineId, "postgres");
  assert.strictEqual(f.port, "5432");
  assert.strictEqual(f.username, "postgres");
  assert.strictEqual(f.database, "postgres");
  assert.strictEqual(f.name, "");
  assert.strictEqual(f.ssh, false);
  assert.strictEqual(f.sshPort, "22");
  assert.ok(!("tls" in f), "TLS 是死字段（没有 UI 控件、请求体也不带），不该出现在表单状态里");
});

test("文件型的空表单没有端口与凭据", () => {
  const f = emptyForm("sqlite");
  assert.strictEqual(f.port, "");
  assert.strictEqual(f.username, "");
  assert.strictEqual(f.database, "");
});

test("空表单本身是合法的默认值来源：只差用户填名称与主机", () => {
  const f = { ...emptyForm("mysql"), name: "n", host: "h" };
  assert.deepStrictEqual(validateConnection(f), {});
});
