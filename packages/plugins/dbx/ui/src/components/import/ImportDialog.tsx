import { useRef, useState } from "react";
import * as XLSX from "xlsx";
import { post } from "../../api/client";
import { useConnectionStore } from "../../state/connectionStore";
import { useEditStore } from "../../state/editStore";
import {
  formatOfFile,
  uploadFormat,
  failureRowLines,
  sampleHeaders,
  type ImportFailure,
  type ImportMapping,
} from "../../lib/import-ui.cjs";
import { convertSheetToJson, countRangeErrorCells } from "../../lib/xlsx-rows.cjs";
import { cellText } from "../resultCells";

/** `/api/import/preview` 的响应（server.cjs 的 planImport 产出）。 */
interface ImportPreview {
  headers: string[];
  mapping: ImportMapping[];
  unmappedFileColumns: string[];
  missingRequired: string[];
  /** 按**目标表列顺序**摊开的前若干条转换后的值 */
  sampleRows: unknown[][];
  totalRows: number;
  failures: ImportFailure[];
  /** 结构性问题（列数不齐等）。与 `failures`（值转换失败）分开，两类都要显示。 */
  parseErrors: string[];
  canExecute: boolean;
  blockingReason?: string;
  statementCount: number;
  scriptBytes: number;
  /** 将要执行的前几条 INSERT（完整脚本可能有几 MB，只给前几条） */
  sqlPreview: string;
}

interface Props {
  /** 「点表名打开」的目标表（决定连接/库/表）。 */
  target: { connectionId: string; database: string | null; table: string };
  onClose: () => void;
  /** 导入成功后回调（外层据此重跑当前查询）。 */
  onImported: () => void;
}

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * 导入对话框（spec P3 / D6b）。
 *
 * 硬约束（踩过的坑，改之前先读）：
 *   · **绝不用 `<form>` / `type="submit"`** —— 面板 iframe 是
 *     `sandbox="allow-scripts allow-same-origin"`，没有 `allow-forms`，
 *     表单提交会被浏览器静默丢弃（"点按钮毫无反应"）。这里全是普通 `<button onClick>`。
 *   · `<input type="file">` 本身不触发表单提交，可以放心用；但 `value` 不能程序化设置，
 *     **重选同一文件不触发 change** → 选完后 `input.value = ""` 复位。
 *   · 文件内容在**这里**用 FileReader 读出（csv/json 读文本；xlsx 读二进制后转成 JSON 文本），
 *     只 POST 文本；后端不碰本地路径、也不碰 .xlsx。
 */
export function ImportDialog({ target, onClose, onImported }: Props) {
  const fileRef = useRef<HTMLInputElement>(null);
  const connType = useConnectionStore((s) => s.connections.find((c) => c.id === target.connectionId)?.type);
  // 目标表列（按表定义顺序）—— 用于给 sampleRows 拼出正确的表头。
  // 对话框只从「点表名打开」的结果进入，此时 editStore.target 必为该表、schema 即其结构。
  // 仍按 table 名核一次：schema 与传入 target 不对应时宁可退回文件表头，也不能拼错位。
  const editTarget = useEditStore((s) => s.target);
  const schema = useEditStore((s) => s.schema);
  const targetColumns = editTarget && editTarget.table === target.table ? schema?.columns ?? null : null;

  const [fileName, setFileName] = useState<string | null>(null);
  // format 是**文件类型**（含 xlsx）；发给后端的格式见 runPreview 里的 uploadFormat。
  const [format, setFormat] = useState<"csv" | "json" | "xlsx" | null>(null);
  /** xlsx 预览顶部的说明：读了哪张表、共几张、错误单元格数。 */
  const [sheetNote, setSheetNote] = useState<string | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [reading, setReading] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ affectedRows?: number | null; elapsedMs?: number } | null>(null);

  const resetState = () => {
    setPreview(null);
    setText(null);
    setFileName(null);
    setFormat(null);
    setSheetNote(null);
    setError(null);
    setResult(null);
  };

  /**
   * xlsx → JSON 文本（复用后端 `format: "json"` 路径）。
   *
   * 只读**第一张工作表**：多 sheet 的文件在这里明确说读了哪张，不默默只导第一张。
   * 单元格先由 SheetJS 解出（`cellDates` 让日期成为 Date；错误单元格是 `cell.t === "e"`），
   * `sheet_to_json({header:1, raw:true, defval:null})` 给二维数组；错误计数按 range 扫
   * （错误单元格经 sheet_to_json 会变成 null，看不见），归一化与行列→对象交给纯逻辑。
   */
  const previewXlsx = (buf: ArrayBuffer) => {
    let book: XLSX.WorkBook;
    try {
      book = XLSX.read(buf, { type: "array", cellDates: true });
    } catch (e) {
      setError(`解析 .xlsx 失败：${String((e as Error).message || e)}`);
      return;
    }
    const sheetName = book.SheetNames[0];
    if (!sheetName) {
      setError("这个 .xlsx 里没有工作表");
      return;
    }
    const ws = book.Sheets[sheetName];
    // defval:null 让中间空位占列（列位置如实）；行尾空位仍会被裁掉 —— 尾部全空列本来就要丢。
    const matrix = XLSX.utils.sheet_to_json<unknown[]>(ws, {
      header: 1,
      raw: true,
      blankrows: false,
      defval: null,
    });
    const conv = convertSheetToJson(matrix);
    // 错误单元格 (t:"e") 在 sheet_to_json 里会变成 null、不带标记 —— 计数只能按 range 扫。
    const errorCells = countRangeErrorCells(
      ws,
      (addr) => ws[addr],
      XLSX.utils.decode_range,
      XLSX.utils.encode_cell,
    );
    const sheetCount = book.SheetNames.length;
    const head = `已读取工作表：${sheetName}（共 ${sheetCount} 张）`;
    if (!conv.ok) {
      setSheetNote(null);
      // 表头问题与错误单元格是两回事：错误单元格数量照样要说，否则用户以为没有。
      setError(errorCells > 0 ? `${conv.error}（另有 ${errorCells} 个错误单元格）` : conv.error);
      return;
    }
    setSheetNote(errorCells > 0 ? `${head}；${errorCells} 个错误单元格按空值处理` : head);
    setText(conv.text);
    void runPreview(uploadFormat("xlsx"), conv.text);
  };

  const onPick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.currentTarget;
    const file = input.files?.[0];
    // **复位**：否则重选同一个文件时浏览器认为没变化，不触发 change
    input.value = "";
    resetState();
    if (!file) return;
    const fmt = formatOfFile(file.name);
    if (!fmt) {
      setError(`只支持 .csv、.json 与 .xlsx 文件（选中的是「${file.name}」）`);
      return;
    }
    setFileName(file.name);
    setFormat(fmt);
    setReading(true);
    const reader = new FileReader();
    reader.onerror = () => {
      setReading(false);
      setError(`读取文件失败：${reader.error?.message ?? "未知错误"}`);
    };
    // xlsx 读二进制，其余读文本；同一个 load 入口按 fmt 分流（先设 onload 再 read，避免竞态）。
    reader.onload = () => {
      setReading(false);
      if (fmt === "xlsx") {
        if (!(reader.result instanceof ArrayBuffer)) {
          setError("读取文件失败：没有得到二进制内容");
          return;
        }
        previewXlsx(reader.result);
        return;
      }
      const t = typeof reader.result === "string" ? reader.result : "";
      setText(t);
      void runPreview(fmt, t);
    };
    if (fmt === "xlsx") reader.readAsArrayBuffer(file);
    else reader.readAsText(file, "utf-8");
  };

  const runPreview = async (fmt: "csv" | "json", src: string) => {
    // 注意：xlsx 在 previewXlsx 里已经转成 JSON 文本并经 uploadFormat 进来（fmt 就是 "json"）。
    try {
      const r = await post<{ preview: ImportPreview }>("/api/import/preview", {
        connectionId: target.connectionId,
        database: target.database ?? undefined,
        table: target.table,
        format: fmt,
        text: src,
      });
      setPreview(r.preview);
    } catch (e) {
      setError(String((e as Error).message || e));
    }
  };

  const runImport = async () => {
    if (!preview?.canExecute || !format || text === null) return;
    setRunning(true);
    setError(null);
    try {
      const r = await post<{ affectedRows?: number | null; elapsedMs?: number }>("/api/import/execute", {
        connectionId: target.connectionId,
        database: target.database ?? undefined,
        table: target.table,
        format: uploadFormat(format),
        text,
      });
      // 成功：**先重跑查询**再关对话框 —— 关掉后用户看到的是新数据，而不是旧的结果
      setResult(r);
      onImported();
    } catch (e) {
      // 失败：后端整体回滚（D6），对话框保持打开让人看到原因
      setError(String((e as Error).message || e));
    } finally {
      setRunning(false);
    }
  };

  const headers = preview && targetColumns ? sampleHeaders(targetColumns, preview.mapping) : null;
  const failureLines = preview ? failureRowLines(preview.failures) : [];
  const parseErrors = preview?.parseErrors ?? [];

  return (
    <div className="modal-mask" onClick={onClose}>
      <div
        className="modal"
        onClick={(e) => e.stopPropagation()}
        style={{ width: "min(880px, calc(100vw - 32px))" }}
      >
        <div className="modal-title">导入数据 → {target.table}</div>
        <div className="modal-hint">
          从本地 {connType ? <>{connType} 表</> : "表"}导入 CSV / JSON / Excel(.xlsx)。按**列名**自动映射（不区分大小写），
          不按位置 —— 列顺序变了也不会静默错位。全部数据在**同一个事务**里写入：要么全部成功，要么全部回滚。
        </div>

        {/* 选文件：普通按钮触发隐藏的 file input（需要用户手势，file input 不受 allow-forms 限制） */}
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10 }}>
          <input
            ref={fileRef}
            type="file"
            accept=".csv,.json,.xlsx"
            onChange={onPick}
            style={{ display: "none" }}
          />
          <button onClick={() => fileRef.current?.click()} disabled={reading || running}>
            {fileName ? "重新选择文件…" : "选择文件…"}
          </button>
          {fileName && (
            <span className="rows-info">
              {fileName}
              {preview ? `（${preview.totalRows} 行数据）` : reading ? "（读取中…）" : ""}
            </span>
          )}
        </div>

        {error && <div className="form-error">{error}</div>}

        {/* xlsx 说明：读了哪张表、共几张、多少错误单元格（错误单元格计数即便本次预览为空也要显示） */}
        {sheetNote && <div className="modal-hint" style={{ marginTop: 4 }}>{sheetNote}</div>}

        {preview && (
          <div style={{ marginTop: 8 }}>
            {/* 阻断原因：canExecute=false 时说明为什么不能导 */}
            {!preview.canExecute && preview.blockingReason && (
              <div className="form-error" style={{ marginTop: 0 }}>
                {preview.blockingReason}
              </div>
            )}

            {(preview.unmappedFileColumns.length > 0 || preview.missingRequired.length > 0) && (
              <div className="modal-hint">
                {preview.unmappedFileColumns.length > 0 && (
                  <div>文件里多出来的列（已忽略）：{preview.unmappedFileColumns.join("、")}</div>
                )}
                {preview.missingRequired.length > 0 && (
                  <div style={{ color: "var(--semantic-error)" }}>
                    目标表必填列（NOT NULL 无默认值）文件里没有：{preview.missingRequired.join("、")}
                  </div>
                )}
              </div>
            )}

            {/* 列映射表：文件列 → 表列，未匹配的标黄 */}
            <div className="import-section-title">列映射</div>
            <div style={{ overflowX: "auto" }}>
              <table className="result-grid" style={{ width: "auto" }}>
                <thead>
                  <tr>
                    <th>文件列</th>
                    <th>→</th>
                    <th>表列</th>
                    <th>转换</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.mapping.map((m) => {
                    const unmapped = m.targetColumn === null;
                    return (
                      <tr key={m.fileColumn}>
                        <td>{m.fileColumn}</td>
                        <td style={{ color: "var(--fg-muted)" }}>→</td>
                        <td
                          style={unmapped ? { background: "rgba(230,180,0,0.18)", color: "var(--semantic-warning)" } : undefined}
                        >
                          {unmapped ? "（未匹配，忽略）" : m.targetColumn}
                        </td>
                        <td style={!unmapped && !m.convertOk ? { color: "var(--semantic-error)" } : undefined}>
                          {unmapped ? "—" : m.convertOk ? "✓" : "✗ 有值转不了"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* 前 20 行转换后的值 */}
            {preview.sampleRows.length > 0 && (
              <>
                <div className="import-section-title">转换后的值（前 {preview.sampleRows.length} 行）</div>
                <div style={{ overflowX: "auto" }}>
                  <table className="result-grid" style={{ width: "auto" }}>
                    <thead>
                      <tr>
                        <th className="row-num">#</th>
                        {headers ? (
                          headers.map((h) => (
                            <th key={h.name} title={h.mapped ? h.name : "目标表里有、文件里没映射到的列"}>
                              {h.name}
                              {!h.mapped && (
                                <span style={{ color: "var(--fg-muted)" }}>（未映射）</span>
                              )}
                            </th>
                          ))
                        ) : (
                          preview.headers.map((h) => <th key={h}>{h}</th>)
                        )}
                      </tr>
                    </thead>
                    <tbody>
                      {preview.sampleRows.map((row, ri) => (
                        <tr key={ri}>
                          <td className="row-num">{ri + 1}</td>
                          {row.map((v, ci) => (
                            <td key={ci} className={v === undefined ? "null" : undefined}>
                              {v === undefined ? "NULL/默认" : cellText(v)}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}

            {/* 解析错误（列数不齐等）：单独一块。混进「转换失败」会让
                「第 N 行第 M 列」的语义变模糊 —— 这类错误没有列。 */}
            {parseErrors.length > 0 && (
              <>
                <div className="import-section-title" style={{ color: "var(--semantic-error)" }}>
                  文件解析出错 {parseErrors.length} 处
                </div>
                <div className="import-failures">
                  {parseErrors.map((e, i) => (
                    <div key={i} className="import-failure-line">
                      {e}
                    </div>
                  ))}
                </div>
              </>
            )}

            {/* 逐条失败：行号 + 列名 + 原值 + 原因，列表可滚动（行号可读） */}
            {failureLines.length > 0 && (
              <>
                <div className="import-section-title" style={{ color: "var(--semantic-error)" }}>
                  转换失败 {failureLines.length} 处（整体拒绝，不会跳过这些行）
                </div>
                <div className="import-failures">
                  {failureLines.map((l, i) => (
                    <div key={i} className="import-failure-line">
                      {l.text}
                    </div>
                  ))}
                </div>
              </>
            )}

            {preview.canExecute && (
              <>
                <div className="modal-hint" style={{ marginTop: 10 }}>
                  将一次性执行 {preview.statementCount} 条 INSERT（脚本 {fmtBytes(preview.scriptBytes)}），
                  全部在**同一个事务**里。下面是前几条：
                </div>
                {/* 规格 P3 第 3 步要求「生成 SQL 并预览」—— 与单元格编辑提交前
                    必须看到 SQL 是同一个道理。只给前几条：完整脚本可能几 MB。 */}
                <pre className="import-sql-preview">{preview.sqlPreview}</pre>
              </>
            )}
          </div>
        )}

        {result && (
          <div className="modal-hint" style={{ color: "var(--fg-primary)", marginTop: 10 }}>
            导入完成：影响 {result.affectedRows ?? "—"} 行
            {typeof result.elapsedMs === "number" ? `，${result.elapsedMs}ms` : ""}。
          </div>
        )}

        <div className="modal-actions">
          <button onClick={onClose}>{result ? "关闭" : "取消"}</button>
          <button
            className="primary"
            disabled={!preview?.canExecute || running || !!result}
            title={preview && !preview.canExecute ? preview.blockingReason : undefined}
            onClick={runImport}
          >
            {running ? "导入中…" : result ? "已导入" : "导入"}
          </button>
        </div>
      </div>
    </div>
  );
}
