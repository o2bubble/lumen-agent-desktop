import { useEffect, useRef, useState } from "react";
import type { ChangeEvent } from "react";
import type { NewConnection } from "../state/connectionStore";
import {
  buildPickFileRequest,
  isEnabledForm,
  saveOutcome,
  toSetPayload,
  validateTunnelForm,
  type TunnelFieldErrors,
  type TunnelForm,
  type TunnelSetPayload,
} from "../lib/tunnel-ui.cjs";
import { createPickFileWaiter, TIMEOUT_MESSAGE } from "../lib/sql-file-ui.cjs";

type Form = Omit<NewConnection, "port"> & { port: string };

const EMPTY: Form = {
  name: "",
  dbType: "",
  host: "",
  port: "",
  database: "",
  username: "",
  password: "",
};

const EMPTY_TUNNEL: TunnelForm = { enabled: false, host: "", port: "", user: "", keyPath: "" };

/**
 * 新增连接弹窗。名称/类型必填 —— 与 server.cjs 的校验一致，提前在这里给出。
 *
 * SSH 隧道（spec 阶段 4）：可折叠区，保存分**两步** —— 先加连接，成功后若启用了
 * 隧道再调 `/api/connection-tunnel/set`。两步各自报错：连接加上了但隧道没设上，
 * 必须说清「已添加连接，但隧道设置失败：…」，不能让用户以为隧道生效了。
 */
export function AddConnectionDialog(props: {
  onCancel: () => void;
  /** 添加连接；**返回新连接 id**（供第二步写隧道配置）。 */
  onSubmit: (c: NewConnection) => Promise<string>;
  /** 写隧道配置（`/api/connection-tunnel/set`）；失败抛错。 */
  onSetTunnel: (payload: TunnelSetPayload) => Promise<void>;
  /** 全部成功后的收尾（关弹窗 / 刷新列表）；失败时不调用。 */
  onDone: (message: string) => void;
}) {
  const [form, setForm] = useState<Form>(EMPTY);
  const [tunnel, setTunnel] = useState<TunnelForm>(EMPTY_TUNNEL);
  const [expanded, setExpanded] = useState(false);
  const [tunnelErrs, setTunnelErrs] = useState<TunnelFieldErrors>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pickMsg, setPickMsg] = useState<string>("");
  const [picking, setPicking] = useState(false);

  const set = (k: keyof Form) => (e: ChangeEvent<HTMLInputElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));
  const setT = (k: "host" | "port" | "user") => (e: ChangeEvent<HTMLInputElement>) =>
    setTunnel((t) => ({ ...t, [k]: e.target.value }));

  // ⚠️ **不要用 <form onSubmit> + type="submit"**。
  // 插件面板跑在 `sandbox="allow-scripts allow-same-origin"` 的 iframe 里
  // （宿主 pluginPanelBridge.tsx），**没有 allow-forms** —— 浏览器会直接丢弃
  // 表单提交，submit 事件一次都不触发。表现是「点添加没反应」：没有报错、
  // 没有 busy 态，因为 onSubmit 根本没进（2026-11-27 用户实测，对照实验证实：
  // 同样的 HTML，sandbox 里 `not submitted`，裸页面 `SUBMITTED`）。
  // 所以这里用普通按钮 + onClick；回车提交单独挂 keydown。
  /** 两步保存：连接 → （若启用）隧道。两步分开报错。 */
  const submit = async () => {
    if (busy) return;
    if (!form.name.trim() || !form.dbType.trim()) {
      setError("名称和类型必填。");
      return;
    }
    const tunnelOn = isEnabledForm(tunnel);
    if (tunnelOn) {
      const errs = validateTunnelForm(tunnel);
      setTunnelErrs(errs);
      if (Object.keys(errs).length > 0) {
        setExpanded(true);
        setError("SSH 隧道缺了必填项，请看下方标红处。");
        return;
      }
    }
    setBusy(true);
    setError(null);
    setTunnelErrs({});

    // 第一步：连接。失败就直接报错，不碰隧道。
    let connectionId: string;
    try {
      connectionId = await props.onSubmit({
        ...form,
        name: form.name.trim(),
        dbType: form.dbType.trim(),
        host: form.host.trim(),
        // 端口留空表示「用默认」→ 0，与引擎约定一致
        port: form.port.trim() === "" ? 0 : Number(form.port),
      });
    } catch (err) {
      setError(`添加失败：${(err as Error).message}`);
      setBusy(false);
      return;
    }

    // 第二步：隧道（仅启用时）。失败**不**吞掉第一步的成功。
    let tunnelError: string | null = null;
    if (tunnelOn) {
      try {
        await props.onSetTunnel(toSetPayload(connectionId, tunnel));
      } catch (err) {
        tunnelError = (err as Error).message || String(err);
      }
    }
    const outcome = saveOutcome({ tunnel: tunnelOn, tunnelError });
    if (!outcome.ok) {
      // 隧道没设上：弹窗留着、报错写明「连接已添加」，绝不显示「隧道已启用」
      setError(outcome.message);
      setBusy(false);
      return;
    }
    props.onDone(outcome.message);
  };

  // ── 选私钥文件：宿主 pick-open-file（沙箱 iframe 下原生对话框失效）────
  // 上行消息用 tunnel-ui 的（filters 留空 = 所有文件），等待/超时/取消复用
  // sql-file-ui 的 waiter —— 同一套宿主协议，不另造状态机。
  const waiterRef = useRef<ReturnType<typeof createPickFileWaiter> | null>(null);
  useEffect(() => () => { waiterRef.current?.cancel(); waiterRef.current = null; }, []);

  const pickKeyFile = async () => {
    if (picking || busy) return;
    setPickMsg("");
    setPicking(true);
    const waiter = createPickFileWaiter();
    waiterRef.current = waiter;
    const onMessage = (ev: MessageEvent) => waiter.handle(ev);
    window.addEventListener("message", onMessage);
    try {
      try {
        window.parent.postMessage(buildPickFileRequest({ requestId: waiter.requestId }), "*");
      } catch {
        // 父窗口不在（独立打开面板）→ 走超时分支给出统一的「不支持」提示
      }
      const outcome = await waiter.promise;
      if ("timeout" in outcome) {
        setPickMsg(TIMEOUT_MESSAGE);
        return;
      }
      if ("cancelled" in outcome) return;
      if (!outcome.path) return; // 用户取消 —— 静默
      const path = outcome.path;
      setTunnel((t) => ({ ...t, keyPath: path }));
      setTunnelErrs((e) => ({ ...e, keyPath: undefined }));
    } finally {
      window.removeEventListener("message", onMessage);
      if (waiterRef.current === waiter) waiterRef.current = null;
      setPicking(false);
    }
  };

  // keydown 挂在 window 上，闭包会陈旧 → 用 ref 转发最新实现
  const submitRef = useRef(submit);
  submitRef.current = submit;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) props.onCancel();
      // 没有 <form> 就没有隐式提交，回车要自己接（对话框里回车=确认是惯例）
      if (e.key === "Enter" && !busy) void submitRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [busy, props]);

  const tunnelOn = isEnabledForm(tunnel);
  const errText = (k: keyof TunnelFieldErrors) => tunnelErrs[k];

  return (
    <div className="modal-mask">
      <div className="modal" role="dialog" aria-label="添加数据库连接">
        <div className="modal-title">添加数据库连接</div>
        <div className="modal-hint">
          密码会加密保存在插件目录，不落明文。文件型数据库（SQLite / DuckDB）把文件路径填在「主机」，端口填 0。
        </div>
        <div className="form-grid">
          <label>
            名称 *
            <input value={form.name} onChange={set("name")} placeholder="本地开发库" autoFocus />
          </label>
          <label>
            类型 *
            <input value={form.dbType} onChange={set("dbType")} placeholder="mysql / postgres / sqlite" />
          </label>
          <label>
            主机（或文件路径）
            <input value={form.host} onChange={set("host")} placeholder="127.0.0.1" />
          </label>
          <label>
            端口
            <input
              value={form.port}
              onChange={set("port")}
              placeholder="5432"
              inputMode="numeric"
            />
          </label>
          <label>
            数据库（可选）
            <input value={form.database} onChange={set("database")} placeholder="" />
          </label>
          <label>
            用户名（可选）
            <input value={form.username} onChange={set("username")} placeholder="" autoComplete="off" />
          </label>
          <label>
            密码（可选）
            <input
              type="password"
              value={form.password}
              onChange={set("password")}
              autoComplete="new-password"
            />
          </label>
        </div>

        {/* ── 通过 SSH 隧道（密钥文件）── 可折叠 */}
        <div className="tunnel-section">
          <button
            type="button"
            className="tunnel-toggle"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? "▾" : "▸"} 通过 SSH 隧道（密钥文件）
            {tunnelOn && !expanded ? "（已启用）" : ""}
          </button>
          {expanded && (
            <div className="tunnel-body">
              <label className="tunnel-enable">
                <input
                  type="checkbox"
                  checked={tunnelOn}
                  onChange={(e) => {
                    const on = e.target.checked;
                    setTunnel((t) => ({ ...t, enabled: on }));
                    if (!on) setTunnelErrs({});
                  }}
                />
                启用 SSH 隧道
              </label>
              <div className="form-grid">
                <label>
                  SSH 主机
                  <input
                    value={tunnel.host}
                    onChange={setT("host")}
                    placeholder="10.0.0.5"
                    disabled={!tunnelOn}
                  />
                  {errText("host") && <span className="form-field-error">{errText("host")}</span>}
                </label>
                <label>
                  端口（默认 22）
                  <input
                    value={tunnel.port}
                    onChange={setT("port")}
                    placeholder="22"
                    inputMode="numeric"
                    disabled={!tunnelOn}
                  />
                  {errText("port") && <span className="form-field-error">{errText("port")}</span>}
                </label>
                <label>
                  用户名
                  <input
                    value={tunnel.user}
                    onChange={setT("user")}
                    placeholder="deploy"
                    autoComplete="off"
                    disabled={!tunnelOn}
                  />
                  {errText("user") && <span className="form-field-error">{errText("user")}</span>}
                </label>
                <label>
                  私钥文件
                  <div className="tunnel-key-row">
                    <input
                      value={tunnel.keyPath}
                      readOnly
                      placeholder="点「选择文件…」"
                      disabled={!tunnelOn}
                      title={tunnel.keyPath}
                    />
                    <button
                      type="button"
                      disabled={!tunnelOn || picking || busy}
                      onClick={() => void pickKeyFile()}
                    >
                      {picking ? "选择中…" : "选择文件…"}
                    </button>
                  </div>
                  {errText("keyPath") && <span className="form-field-error">{errText("keyPath")}</span>}
                </label>
              </div>
              {pickMsg && <div className="form-hint-error">{pickMsg}</div>}
              <div className="tunnel-auth-disabled">
                密码认证（置灰）—— 暂不支持：引擎只接受密钥文件认证（密码无法被外部程序安全加密）
              </div>
            </div>
          )}
        </div>

        {error && <div className="form-error">{error}</div>}
        <div className="modal-actions">
          <button type="button" onClick={props.onCancel} disabled={busy}>
            取消
          </button>
          <button type="button" className="primary" disabled={busy} onClick={() => void submit()}>
            {busy ? "添加中…" : "添加"}
          </button>
        </div>
      </div>
    </div>
  );
}
