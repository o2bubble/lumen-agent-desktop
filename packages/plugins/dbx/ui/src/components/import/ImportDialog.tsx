import { useRef, useState } from "react";
import { post } from "../../api/client";
import { useConnectionStore } from "../../state/connectionStore";
import { useEditStore } from "../../state/editStore";
import {
  formatOfFile,
  failureRowLines,
  sampleHeaders,
  type ImportFailure,
  type ImportMapping,
} from "../../lib/import-ui.cjs";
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
 *   · 文件内容在**这里**用 FileReader 读成文本，只 POST 文本；后端不碰本地路径。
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
  const [format, setFormat] = useState<"csv" | "json" | null>(null);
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
    setError(null);
    setResult(null);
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
      setError(`只支持 .csv 与 .json 文件（选中的是「${file.name}」）`);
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
    reader.onload = () => {
      const t = typeof reader.result === "string" ? reader.result : "";
      setReading(false);
      setText(t);
      void runPreview(fmt, t);
    };
    reader.readAsText(file, "utf-8");
  };

  const runPreview = async (fmt: "csv" | "json", src: string) => {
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
        format,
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
          从本地 {connType ? <>{connType} 表</> : "表"}导入 CSV / JSON。按**列名**自动映射（不区分大小写），
          不按位置 —— 列顺序变了也不会静默错位。全部数据在**同一个事务**里写入：要么全部成功，要么全部回滚。
        </div>

        {/* 选文件：普通按钮触发隐藏的 file input（需要用户手势，file input 不受 allow-forms 限制） */}
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10 }}>
          <input
            ref={fileRef}
            type="file"
            accept=".csv,.json"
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
