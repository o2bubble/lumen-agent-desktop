// ── 引擎库（dbx.db）的读写协议（纯编排，依赖注入）──────────────────
//
// 插件里**风险最高**的代码是直接改引擎自己的 SQLite（`<dataDir>/dbx.db`）。
// 这条路径原先散在三处，各自实现了不完整的一套防护：
//
//   · SSH 隧道 set：stop → 等 exit → 备份 → 读改写   ← 完整
//   · 引擎档位 PUT：边跑边写，写完才 stop          ← 没有备份
//   · 首启补策略：边跑边写                          ← 没有备份，且会覆盖整个 settings_json
//
// 为什么必须先停引擎再动库：dbx-mcp 用 WAL 模式开着 dbx.db。运行中复制出来
// 的备份可能缺 -wal 里最新的数据；而且我们读-改-写期间引擎也可能写入。
// 所以顺序固定为：**停引擎 → 等子进程真的退出 → 备份 → 打开 → 改 → 关**。
//
// 模块本身不认识子进程：`stopEngine` 由调用方注入（server.cjs 传
// stopDbxAndWait）。**重启不归这里管** —— 隧道希望延迟到下次 RPC 自动拉起，
// 档位端点希望立刻重启并确认成功，两种语义不同，留给调用方。
//
// 测试：lib/engine-db.test.cjs（真 sqlite 临时库 + 假 stopEngine）

"use strict";

const fs = require("node:fs");
const path = require("node:path");

const DB_FILE = "dbx.db";
const DEFAULT_BACKUP_KEEP = 3;

function backupFiles(dir, fsImpl) {
  return fsImpl.readdirSync(dir)
    .filter((f) => f.startsWith(`${DB_FILE}.bak-`))
    .sort()
    .map((f) => path.join(dir, f));
}

/**
 * 把 dbx.db 复制成 dbx.db.bak-<ts>，只留最近 keep 份。
 *
 * 库不存在（首次运行还没建）→ 返回 null，不造空备份。
 * 文件名用 ISO 时间戳，排序即时间序 —— prune 按名字排序删最旧的。
 */
function backup(dir, { keep = DEFAULT_BACKUP_KEEP, now = () => new Date(), fsImpl = fs } = {}) {
  const dbPath = path.join(dir, DB_FILE);
  if (!fsImpl.existsSync(dbPath)) return null;
  const ts = now().toISOString().replace(/[:.]/g, "-");
  const bak = `${dbPath}.bak-${ts}`;
  fsImpl.copyFileSync(dbPath, bak);
  const baks = backupFiles(dir, fsImpl);
  for (const old of baks.slice(0, Math.max(0, baks.length - keep))) {
    try { fsImpl.unlinkSync(old); } catch { /* 已删 */ }
  }
  return bak;
}

/**
 * 建一个绑定了目录与「停引擎」函数的引擎库访问器。
 *
 * options：
 *   dir         数据目录（内含 dbx.db）
 *   stopEngine  必填。**必须等到子进程真的退出**再 resolve（见 server.cjs 的
 *               stopDbxAndWait —— stop() 只是 kill，不等 exit）
 *   keep        备份保留份数，默认 3
 *   now         可注入的时钟（测试用，保证备份名不撞）
 *   log         可选日志
 *   fsImpl     可注入的 fs（测试用）
 */
function createEngineDb({
  dir,
  stopEngine,
  keep = DEFAULT_BACKUP_KEEP,
  now = () => new Date(),
  log = () => {},
  fsImpl = fs,
} = {}) {
  if (!dir) throw new TypeError("createEngineDb 需要 dir");
  if (typeof stopEngine !== "function") {
    throw new TypeError("createEngineDb 需要 stopEngine —— 写引擎库前必须先停引擎并等它退出");
  }
  const dbPath = path.join(dir, DB_FILE);

  function open(readOnly = false) {
    if (!readOnly) fsImpl.mkdirSync(dir, { recursive: true });
    const { DatabaseSync } = require("node:sqlite");
    return readOnly ? new DatabaseSync(dbPath, { readOnly: true }) : new DatabaseSync(dbPath);
  }

  return {
    dir,
    dbPath,

    /** 手动备份（测试与诊断用）；withDb 会自动做。 */
    backup() {
      return backup(dir, { keep, now, fsImpl });
    },

    /**
     * 写入协议：停引擎 → 等退出（由 stopEngine 保证）→ 备份 → 打开 →
     * 事务包住 mutator → COMMIT → 关。
     *
     * mutator 收到 (db, { backup })，**在其中做的所有改动要么全生效、要么全回滚**。
     * 请保持 mutator 同步：await 会让写事务悬着，挡住引擎下次启动。
     *
     * 返回值原样透传 mutator 的结果。
     */
    async withDb(mutator) {
      await stopEngine();
      // 停之后才备份：此时 WAL 已 checkpoint，复制到的是一份完整快照
      const bak = backup(dir, { keep, now, fsImpl });
      const db = open(false);
      try {
        db.exec("BEGIN IMMEDIATE");
        try {
          const out = await mutator(db, { backup: bak });
          db.exec("COMMIT");
          return out;
        } catch (e) {
          try { db.exec("ROLLBACK"); } catch { /* 事务没开成 */ }
          throw e;
        }
      } finally {
        try { db.close(); } catch { /* 已经关了 */ }
      }
    },

    /**
     * 只读访问：**不停引擎**（WAL 下只读快照是安全的）。
     *
     * 库或表还没建时 sqlite 会抛 —— 调用方自己决定是「视为没有配置」
     * 还是如实报错。
     */
    read(fn) {
      const db = open(true);
      try {
        return fn(db);
      } finally {
        try { db.close(); } catch { /* 已经关了 */ }
      }
    },
  };
}

module.exports = {
  DB_FILE,
  DEFAULT_BACKUP_KEEP,
  backup,
  createEngineDb,
};
