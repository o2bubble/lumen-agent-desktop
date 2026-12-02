import { useEffect, useState } from "react";
import { get, put } from "../api/client";
import {
  LEVEL_OPTIONS,
  RELATION_HINT,
  RESTART_HINT,
  normalizeFromGet,
  toPutPayload,
  type EngineLevel,
  type EnginePolicyView,
} from "../lib/engine-policy-ui.cjs";

/**
 * 「安全策略」页末尾的「AI 引擎权限」区（ticket 03）。
 *
 * 与上面的插件策略表**并列**，不是替掉它 —— 两层同时生效：
 * 引擎档位是上限（改完重启生效），插件「AI 审批」是逐条确认。
 *
 * 保存是**显式按钮**：改完先不落库，点「保存并重启引擎」才 PUT ——
 * 重启会打断正在跑的查询，不该因为点错单选就发生。
 */
export function EnginePolicySection() {
  const [view, setView] = useState<EnginePolicyView | null>(null);
  const [picked, setPicked] = useState<EngineLevel | null>(null);
  const [phase, setPhase] = useState<"loading" | "done" | "error">("loading");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /** 成功保存后的提示（「引擎已重启…」）。 */
  const [notice, setNotice] = useState<string | null>(null);

  const load = () => {
    setPhase("loading");
    setError(null);
    get<unknown>("/api/engine-policy")
      .then((raw) => {
        const v = normalizeFromGet(raw);
        setView(v);
        setPicked(v.defaultAccess);
        setPhase("done");
      })
      .catch((e: Error) => {
        setPhase("error");
        setError(e.message);
      });
  };

  useEffect(() => {
    load();
  }, []);

  const dirty = view != null && picked != null && picked !== view.defaultAccess;

  const save = async () => {
    if (!picked || saving) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      await put<{ restarted: boolean }>("/api/engine-policy", toPutPayload(picked));
      setView((v) => (v ? { ...v, defaultAccess: picked } : v));
      setNotice(RESTART_HINT);
    } catch (e) {
      // 后端在「档位已落库但引擎没起来」时也走这里：重拉一次，让界面如实反映
      setError(`保存失败：${(e as Error).message}`);
      load();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ marginTop: 20, borderTop: "1px solid var(--border-light)", paddingTop: 12 }}>
      <div style={{ fontSize: 12.5, fontWeight: 600 }}>AI 引擎权限</div>
      <div className="modal-hint" style={{ marginTop: 6 }}>
        {RELATION_HINT}
      </div>

      {phase === "loading" && <div className="history-empty">读取引擎策略…</div>}

      {phase === "error" && (
        <div
          className="history-empty side-error"
          style={{ color: "var(--semantic-error)", whiteSpace: "pre-wrap" }}
        >
          读取引擎策略失败：{error}
          <div style={{ marginTop: 6 }}>
            <button type="button" onClick={load}>
              重试
            </button>
          </div>
        </div>
      )}

      {phase === "done" && view && (
        <>
          <div style={{ fontSize: 11.5, color: "var(--fg-muted)", marginTop: 8 }}>
            引擎全局档位（所有连接共用）
          </div>
          <div role="radiogroup" aria-label="引擎全局档位">
            {LEVEL_OPTIONS.map((o) => (
              <label
                key={o.value}
                style={{
                  display: "flex",
                  alignItems: "flex-start",
                  gap: 8,
                  padding: "6px 0",
                  borderBottom: "1px solid var(--border-light)",
                  cursor: saving ? "default" : "pointer",
                }}
              >
                <input
                  type="radio"
                  name="engine-default-access"
                  value={o.value}
                  checked={picked === o.value}
                  disabled={saving}
                  onChange={() => {
                    setPicked(o.value);
                    setNotice(null);
                  }}
                />
                <span style={{ minWidth: 0 }}>
                  <span style={{ fontSize: 12.5, display: "block" }}>{o.label}</span>
                  <span style={{ fontSize: 11, color: "var(--fg-muted)" }}>{o.description}</span>
                </span>
              </label>
            ))}
          </div>

          {view.pluginPolicy && (
            <div style={{ fontSize: 11, color: "var(--fg-muted)", marginTop: 8 }}>
              当前插件「AI 审批」默认：读 {view.pluginPolicy.read} · 写 {view.pluginPolicy.write} · 危险{" "}
              {view.pluginPolicy.danger}
              （可在上方表格逐连接调整）
            </div>
          )}

          <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10 }}>
            <button type="button" disabled={!dirty || saving} onClick={() => void save()}>
              {saving ? "保存中，正在重启引擎…" : "保存并重启引擎"}
            </button>
            {dirty && !saving && (
              <span style={{ fontSize: 11, color: "var(--fg-muted)" }}>
                保存会重启引擎，正在跑的查询会被打断
              </span>
            )}
          </div>

          {error && (
            <div style={{ fontSize: 11.5, color: "var(--semantic-error)", marginTop: 8, whiteSpace: "pre-wrap" }}>
              {error}
            </div>
          )}
          {notice && (
            <div
              style={{
                display: "flex",
                gap: 8,
                alignItems: "center",
                fontSize: 11.5,
                color: "var(--semantic-success, #2f9e44)",
                marginTop: 8,
              }}
            >
              <span style={{ flex: 1 }}>{notice}</span>
              <button type="button" onClick={() => setNotice(null)}>
                知道了
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
