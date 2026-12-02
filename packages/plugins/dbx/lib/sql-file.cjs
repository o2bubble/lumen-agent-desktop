// ── 执行 .sql 文件：读取/编码判定/摘要（纯逻辑，零 IO）──
//
// spec `.scratch/dbx-structure/…` 不，票 01：`.scratch/dbx-stage3/spec.md`「.sql 文件执行」。
//
// 两件事只用于**展示**，绝不参与执行：
//   · head（前 20 行）—— 确认框里给人看一段摘要
//   · statementCount —— 历史记录里写「N 条语句」
// 真正要执行的是整份文件原文（`text`），由 server 交给面板脚本通道。
//
// 编码规则（刻意只认三种）：
//   · UTF-8（含 BOM —— 去掉 BOM，不当成内容）
//   · UTF-16 LE/BE（有 BOM）→ 明确拒绝，让用户另存为 UTF-8
//     为什么不做自动转码：MySQL 客户端常见坑是「自以为在编辑 UTF-8，文件其实
//     是 UTF-16」；静默转码会把这类错藏起来，等到库里出现乱码才暴露。
//   · 其它（无 BOM 的 UTF-16、GBK…）按 UTF-8 解码 —— 解码器会把非法字节换成
//     U+FFFD，执行时数据库大概率报语法错，比 CRLF 字符混进 SQL 更好定位。

"use strict";

const { maskSql, splitStatements } = require("./sql-danger.cjs");

const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const UTF16LE_BOM = Buffer.from([0xff, 0xfe]);
const UTF16BE_BOM = Buffer.from([0xfe, 0xff]);

/**
 * @param {Buffer} buffer
 * @returns {{ ok: true, text: string } | { ok: false, error: string }}
 */
function decodeSqlFile(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer ?? []);
  if (buf.length >= 2 && buf.subarray(0, 2).equals(UTF16LE_BOM)) {
    return { ok: false, error: "文件是 UTF-16（LE）编码，请另存为 UTF-8 后再执行" };
  }
  if (buf.length >= 2 && buf.subarray(0, 2).equals(UTF16BE_BOM)) {
    return { ok: false, error: "文件是 UTF-16（BE）编码，请另存为 UTF-8 后再执行" };
  }
  const body =
    buf.length >= 3 && buf.subarray(0, 3).equals(UTF8_BOM) ? buf.subarray(3) : buf;
  return { ok: true, text: body.toString("utf8") };
}

/**
 * 前 maxLines 行 + 语句条数。
 *
 * 条数复用 `sql-danger.cjs` 的同一套「剥注释/字面量 → 按分号切」语义 ——
 * 它已经处理了 `'a;b'` 与 `-- ;` 这类误切；另写一份必然漂移。
 * 它导出的 `findDangerousStatements` 只给**危险**的那些，条数不能取它的长度；
 * 因此直接用它导出的内部件 `maskSql` + `splitStatements` 数全量。
 */
function countStatements(text) {
  const spans = splitStatements(maskSql(String(text ?? "")));
  let n = 0;
  for (const s of spans) {
    // 纯注释段 mask 后为空 —— 不算语句（与确认弹窗「不是语句」同口径）
    if (String(s.text).trim()) n += 1;
  }
  return n;
}

/**
 * @param {string} text
 * @param {{ maxLines?: number }} [opts]
 * @returns {{ head: string, statementCount: number }}
 */
function summarizeSqlFile(text, opts = {}) {
  const maxLines = Number.isInteger(opts.maxLines) && opts.maxLines >= 0 ? opts.maxLines : 20;
  const raw = String(text ?? "");
  const lines = raw.split(/\r\n|\r|\n/);
  // 只有空文件时 lines 是 [""] —— head 应为空串而不是空行
  const head = raw === "" ? "" : lines.slice(0, maxLines).join("\n");
  return { head, statementCount: countStatements(raw) };
}

/** 上限：与 readBody 的 8 MB 同量级（spec「.sql 文件执行」）。 */
const MAX_SQL_FILE_BYTES = 8 * 1024 * 1024;

/**
 * 校验路径并读文件（含大小上限）。**不做 IO 之外的判定**，IO 由调用方注入，
 * 便于单测用假的 stat/read 钉住「大小/目录/编码」三条拒绝路径。
 *
 * @param {string} p
 * @param {{ statSync: Function, readFileSync: Function }} io
 * @returns {{ ok: true, buffer: Buffer } | { ok: false, error: string }}
 */
function readSqlFileSync(p, io) {
  const raw = String(p ?? "");
  if (!raw || !pathIsAbsolute(raw)) {
    return { ok: false, error: "需要一个 .sql 文件的绝对路径" };
  }
  let st;
  try {
    st = io.statSync(raw);
  } catch {
    return { ok: false, error: `文件不存在或无法访问：${raw}` };
  }
  if (!st.isFile()) {
    return { ok: false, error: "路径不是普通文件" };
  }
  if (Number(st.size) > MAX_SQL_FILE_BYTES) {
    return {
      ok: false,
      error: `文件超过 8 MB 上限（${Number(st.size)} 字节），请拆分后再执行`,
    };
  }
  try {
    return { ok: true, buffer: io.readFileSync(raw) };
  } catch (e) {
    return { ok: false, error: `读取文件失败：${String(e?.message || e)}` };
  }
}

/** 绝对路径判定：Windows 盘符 / UNC / POSIX 根。不用 path.isAbsolute（平台相关语义更松）。 */
function pathIsAbsolute(p) {
  return /^[A-Za-z]:[\\/]/.test(p) || /^\\\\/.test(p) || p.startsWith("/");
}

module.exports = {
  decodeSqlFile,
  summarizeSqlFile,
  readSqlFileSync,
  pathIsAbsolute,
  MAX_SQL_FILE_BYTES,
};
