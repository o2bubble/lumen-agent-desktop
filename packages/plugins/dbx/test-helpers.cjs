// ── server.cjs 契约测试的共用辅助 ──
//
// 原先把 startServer / request / makeFixture 写在 server.test.cjs 里。后续
// 三组契约测试（变更、导出、历史）都要启动**真实的 server.cjs + 真实引擎 +
// 临时 SQLite 库**，把这三件套抽出来共用，避免各写一份后渐渐走样。
//
// 不是测试文件（文件名不以 .test.cjs 结尾），`node --test .` 不会把它当用例跑。

const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");

const PLUGIN_DIR = __dirname;

/** 造一个临时 SQLite 文件，执行一组建表/插数语句，打开着的连接交给回调。 */
function makeDbFile(tag, setup) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `dbx-srv-${tag}-`));
  const dbPath = path.join(dir, "test.db");
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(dbPath);
  try {
    setup(db);
  } finally {
    db.close();
  }
  return { dir, dbPath };
}

/**
 * 造一个 45 行的表。
 *
 * 行数选 45 是因为 `pageSize` 下限是 20（见 server.cjs 的 clampPageSize）：
 * 行数太少就永远只有一页，分页断言等于没测。
 *
 * 数据设计得能同时验证三件事：
 *   · n 列有 9 / 10 / 100，能区分数值排序与字典序
 *   · 有一行 n 为 NULL，能验证 NULL 排末尾
 *   · name 有大小写，能验证 contains 不区分大小写
 */
function makeFixture(tag) {
  return makeDbFile(tag, (db) => {
    db.exec("CREATE TABLE t(id INTEGER PRIMARY KEY, name TEXT, n INTEGER)");
    const ins = db.prepare("INSERT INTO t(id,name,n) VALUES (?,?,?)");
    ins.run(1, "Banana", 10);
    ins.run(2, "apple", 9);
    ins.run(3, "cherry", 100);
    ins.run(4, "nullish", null);
    for (let i = 5; i <= 45; i++) ins.run(i, `row${i}`, i);
  });
}

/**
 * 启动插件进程。`dataDir` 是 `DBX_DATA_DIR` —— 用临时目录，否则会写进仓库的
 * `.data/` 搅乱真实连接配置。
 */
function startServer(dataDir) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["server.cjs"], {
      cwd: PLUGIN_DIR,
      // 显式清掉 DBX_NO_LISTEN：测试文件为了让 server.cjs 可 require 会把它设成 1，
      // 子进程若继承到这个变量，server 就不会监听、也不会打印 PLUGIN_PORT。
      env: { ...process.env, DBX_NO_LISTEN: undefined, DBX_DATA_DIR: dataDir, DBX_SECRET_KEY: "5".repeat(64) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new Error("插件进程 30 秒内没有报告端口"));
    }, 30000);

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      const m = /PLUGIN_PORT=(\d+)/.exec(chunk);
      if (m && !settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ child, port: Number(m[1]) });
      }
    });
    child.stderr.on("data", () => {});
    child.on("exit", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`插件进程提前退出，code=${code}`));
    });
  });
}

/**
 * 发一个请求。默认把响应体当 JSON 解析并 resolve；
 * `body` 为 rawJson(...) 时原样发送，其余按 JSON 序列化。
 * `opts.raw === true` 时 resolve `{ status, headers, body, buffer }`（导出用：
 * 要看响应头、要按 UTF-8 读中文、不能假定是 JSON）。
 */
function request(port, method, urlPath, body, opts = {}) {
  return new Promise((resolve, reject) => {
    // rawJson(body) 时原样发送文本：JSON.stringify 会把 Infinity 写成 null，
    // 有些「必然非法」的输入只能手拼请求体
    const payload =
      body === undefined ? null
      : body && typeof body.__rawJson === "string" ? body.__rawJson
      : JSON.stringify(body);
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: urlPath,
        method,
        headers: payload
          ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) }
          : {},
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const buffer = Buffer.concat(chunks);
          const text = buffer.toString("utf8");
          if (opts.raw) {
            resolve({ status: res.statusCode, headers: res.headers, body: text, buffer });
            return;
          }
          try {
            resolve(JSON.parse(text));
          } catch {
            reject(new Error(`响应不是 JSON: ${text.slice(0, 200)}`));
          }
        });
      },
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

/** 包一段现成的 JSON 文本，让 request 原样发送（见 request 的说明）。 */
function rawJson(text) {
  return { __rawJson: text };
}

/**
 * 与 `request` 同一条真实 HTTP 路径，但按 `client.ts` 的规则**解包**：
 * 成功 → 返回 `result` 载荷；失败 → 抛错（带 `error` 与可选 `code`）。
 *
 * 为什么要有它：面板端点只有一种成功形状 `{ok:true,result}`。正常路径的测试
 * 用 `call()` 就等于在断言「这个端点确实走了信封」；错误路径仍用 `request()`
 * 看原始形状（尤其是 `ok:false` 与 HttpError 的状态码）。
 */
async function call(port, method, urlPath, body, opts) {
  const r = await request(port, method, urlPath, body, opts);
  if (!r || r.ok !== true) {
    const err = new Error(r?.error || "call failed（响应不是 {ok:true,…}）");
    err.code = r?.code;
    err.raw = r;
    throw err;
  }
  if (!("result" in r)) {
    throw new Error(`端点返回了非预期形状（缺 result）：${Object.keys(r).join(", ") || "空对象"}`);
  }
  return r.result;
}

/** 经 /__mcp 调插件的 AI 工具（拿到的是 `{ok, text}` 或 `{ok:false,error}`）。 */
function mcp(port, tool, args) {
  return request(port, "POST", "/__mcp", { tool, args });
}

/** 加一个 sqlite 连接并返回它的 id。 */
async function addSqliteSource(port, name, dbPath) {
  const add = await mcp(port, "dbx_add_source", { name, dbType: "sqlite", host: dbPath, port: 0 });
  if (!add.ok) throw new Error(`添加连接失败：${add.error}`);
  const m = /id:\s*([0-9a-f-]{36})|id:\s*([0-9a-f-]{36})/.exec(add.text || "");
  if (!m) throw new Error(`连接回执里没有 id：${add.text}`);
  return m[1] || m[2];
}

module.exports = { PLUGIN_DIR, makeDbFile, makeFixture, startServer, request, call, rawJson, mcp, addSqliteSource };
