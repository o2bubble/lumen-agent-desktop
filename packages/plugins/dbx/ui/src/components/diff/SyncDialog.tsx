import { useEffect, useMemo, useState } from "react";
import { useSyncStore, type SyncParamsInput } from "../../state/syncStore";
import {
  partitionSkipped,
  summarizePreview,
  canExecute,
  executeFailureText,
  executeSuccessText,
  UNRECOVERABLE_NOTICE,
} from "../../lib/sync-ui.cjs";
import type { SyncResult } from "../../types/sync";

interface Props {
  /** 两端 + 方向（已在预览之前由入口按钮选定，方向不会变）。 */
  params: SyncParamsInput;
  /** 关闭对话框并复位 store。 */
  onClose: () => void;
  /**
   * 执行结束（无论成败）后调用 —— 外层据此**重跑一次结构对比**，
   * 让用户看到差异消失（或被前 N-1 条部分补上）。
   */
  onExecuted: () => void;
}

/** 每条语句一句话的用户说明（来自 risk + kind）。 */
function statementReason(risk: string, fallback: string | undefined): string {
  switch (risk) {
    case "safe":
      return "新建/新增，不影响现有数据";
    case "slow":
      return fallback || "大表可能锁表较久";
    case "mayFail":
      return fallback || "现有数据不满足约束会失败";
    case "willFail":
      return fallback || "表里有数据时会失败";
    default:
      return fallback || "";
  }
}

/**
 * 结构同步预览 + 执行对话框（spec P0 / D1 / D3 / D5 / D6）。
 *
 * 硬约束（改之前先读）：
 *   · **绝不用 `<form>` / `type="submit"`** —— 沙箱 iframe 没有 `allow-forms`，
 *     表单提交会被浏览器静默丢弃（"点按钮毫无反应"）。全是普通 `<button onClick>`。
 *   · 方向不在对话框里改：进来前已由入口按钮选定（D1，避免二次误选）。
 *   · 未勾「我了解这些操作无法回滚」→ 执行按钮禁用（取代「滚到底才启用」）。
 *   · 危险项（D3）**只展示不执行**，不属于可执行脚本。
 */
export function SyncDialog({ params, onClose, onExecuted }: Props) {
  const previewStatus = useSyncStore((s) => s.previewStatus);
  const previewError = useSyncStore((s) => s.previewError);
  const plan = useSyncStore((s) => s.plan);
  const execStatus = useSyncStore((s) => s.execStatus);
  const result = useSyncStore((s) => s.result);
  const execError = useSyncStore((s) => s.execError);
  const loadPreview = useSyncStore((s) => s.loadPreview);
  const execute = useSyncStore((s) => s.execute);

  const [acknowledged, setAcknowledged] = useState(false);

  // 打开即拉预览（方向已定，不重新拉对比）
  useEffect(() => {
    void loadPreview(params);
    // 只按打开时的参数拉一次；params 在对话框生命周期内不变
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Esc 关闭（执行中不让关，避免用户在「已生效一部分」时看不到结果）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && execStatus !== "running") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [execStatus, onClose]);

  const summary = useMemo(() => summarizePreview(plan), [plan]);
  const skipped = useMemo(() => partitionSkipped(plan?.skipped), [plan]);

  const busy = execStatus === "running";
  const executable = canExecute({
    hasExecutable: summary.hasExecutable,
    acknowledged,
    busy,
  });

  // 可执行语句的展示顺序 = 脚本顺序（CREATE 在前，ALTER 在后；server 已排好），
  // 附上 1-based 序号，与「在第 N 条失败」的 N 对齐。
  const ordered = useMemo(
    () => (plan?.statements ?? []).map((s, i) => ({ ...s, n: i + 1 })),
    [plan],
  );

  function onRun() {
    if (!executable) return;
    void execute(params).then(() => {
      // execute 内部把结果写进 store；无论成败都让外层重跑对比。
      // 用微任务之后的 store 状态判断是否有失败条目也由结果区渲染负责。
      onExecuted();
    });
  }

  return (
    <div className="modal-mask" onMouseDown={() => !busy && onClose()}>
      <div
        className="modal sync-dialog"
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="结构同步预览"
      >
        <div className="modal-title">
          结构同步预览
          <span className="sync-dialog-dir">
            {params.direction === "leftToRight" ? "左 → 右" : "右 → 左"}
          </span>
        </div>

        {/* 不可回滚警告：始终在最显眼的位置 */}
        <div className="sync-warn">⚠️ {UNRECOVERABLE_NOTICE}</div>

        {previewStatus === "loading" && (
          <div className="sync-empty">正在生成同步脚本…</div>
        )}

        {previewStatus === "error" && (
          <div className="form-error">生成同步脚本失败：{previewError}</div>
        )}

        {previewStatus === "done" && plan && (
          <>
            {/* 风险分组（D6） */}
            <div className="sync-groups">
              <span className="sync-group-tag safe">🟢 安全 {summary.safeCount} 条</span>
              <span className="sync-group-tag risky">
                🟠 可能失败或较慢 {summary.riskyCount} 条
              </span>
              {summary.skippedCount > 0 && (
                <span className="sync-group-tag skipped">
                  跳过 {summary.skippedCount} 项（不自动同步）
                </span>
              )}
            </div>

            {plan.notes.length > 0 && (
              <div className="sync-notes">
                {plan.notes.map((n, i) => (
                  <div key={i}>· {n}</div>
                ))}
              </div>
            )}

            {/* 逐条 SQL */}
            {summary.total === 0 ? (
              <div className="sync-empty">
                {summary.skippedCount > 0
                  ? "本次差异都不属于可自动同步的类型（见下方危险项），没有可执行语句。"
                  : "两侧结构一致，没有需要同步的内容。"}
              </div>
            ) : (
              <div className="sync-statements">
                {ordered.map((s) => (
                  <div className="sync-statement" key={s.n}>
                    <div className="sync-statement-head">
                      <span className={`sync-dot ${s.risk === "safe" ? "safe" : "risky"}`}>
                        {s.risk === "safe" ? "🟢" : "🟠"}
                      </span>
                      <span className="sync-statement-n">第 {s.n} 条</span>
                      <span className="sync-statement-table">{s.table}</span>
                    </div>
                    <div className="sync-statement-reason">
                      {statementReason(s.risk, s.riskReason)}
                    </div>
                    <pre className="sync-sql">{s.sql}</pre>
                  </div>
                ))}
              </div>
            )}

            {/* 危险项（D3：只展示不执行） */}
            {(skipped.typeChanges.length > 0 ||
              skipped.targetOnly.length > 0 ||
              skipped.other.length > 0) && (
              <div className="sync-skipped-block">
                {skipped.typeChanges.length > 0 && (
                  <>
                    <div className="sync-skipped-title">
                      这 {skipped.typeChanges.length} 处不支持自动同步（改类型可能截断数据），请手工确认：
                    </div>
                    <div className="sync-skipped-list">
                      {skipped.typeChanges.map((it, i) => (
                        <div className="sync-skipped-line" key={`t${i}`}>
                          · <code>{it.table}</code> 的 <code>{it.name}</code>：{it.reason}
                        </div>
                      ))}
                    </div>
                  </>
                )}
                {skipped.other.length > 0 && (
                  <>
                    <div className="sync-skipped-title">
                      另有 {skipped.other.length} 处需人工确认（不自动同步）：
                    </div>
                    <div className="sync-skipped-list">
                      {skipped.other.map((it, i) => (
                        <div className="sync-skipped-line" key={`o${i}`}>
                          · <code>{it.table}</code> {it.name}：{it.reason}
                        </div>
                      ))}
                    </div>
                  </>
                )}
                {skipped.targetOnly.length > 0 && (
                  <div className="sync-skipped-title sync-skipped-muted">
                    目标侧多出来 {skipped.targetOnly.length} 项（不会自动删除）。
                  </div>
                )}
              </div>
            )}
          </>
        )}

        {/* 执行结果（D5：如实） */}
        {execStatus === "error" && (
          <div className="form-error">执行请求失败：{execError}</div>
        )}
        {execStatus === "done" && result && <ResultBlock result={result} />}

        {/* 底部：确认勾选 + 按钮 */}
        <div className="sync-confirm">
          <label className="sync-ack">
            <input
              type="checkbox"
              checked={acknowledged}
              disabled={busy || summary.total === 0}
              onChange={(e) => setAcknowledged(e.target.checked)}
            />
            我了解这些操作无法回滚
          </label>
        </div>

        <div className="modal-actions">
          <button type="button" onClick={onClose} disabled={busy}>
            {execStatus === "done" ? "关闭" : "取消"}
          </button>
          <button
            type="button"
            className="danger"
            onClick={onRun}
            disabled={!executable || execStatus === "done"}
            title={
              summary.total === 0
                ? "没有可执行的同步语句"
                : !acknowledged
                  ? "请先勾选「我了解这些操作无法回滚」"
                  : `执行 ${summary.total} 条 DDL（无法回滚）`
            }
          >
            {busy ? "执行中…" : `执行 ${summary.total} 条`}
          </button>
        </div>
      </div>
    </div>
  );
}

/** 执行结果区：绿/红横幅 + 逐条成功/失败。 */
function ResultBlock({ result }: { result: SyncResult }) {
  if (result.allOk) {
    return (
      <div className="sync-result ok">
        <div className="sync-result-banner ok">✅ {executeSuccessText(result)}</div>
        <ResultLines result={result} />
      </div>
    );
  }
  return (
    <div className="sync-result fail">
      <div className="sync-result-banner fail">⛔ {executeFailureText(result)}</div>
      <ResultLines result={result} />
    </div>
  );
}

function ResultLines({ result }: { result: SyncResult }) {
  return (
    <div className="sync-result-lines">
      {result.executed.map((it) => (
        <div className={`sync-result-line ${it.ok ? "ok" : "fail"}`} key={it.index}>
          <span>{it.ok ? "✓" : "✗"}</span>
          <span className="sync-result-n">第 {it.index + 1} 条</span>
          <span className="sync-result-table">{it.table}</span>
          {!it.ok && it.error ? <span className="sync-result-err">{it.error}</span> : null}
        </div>
      ))}
    </div>
  );
}
