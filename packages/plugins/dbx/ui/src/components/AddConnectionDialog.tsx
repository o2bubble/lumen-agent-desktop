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
import {
  ENGINES,
  engineOf,
  fieldState,
  applyEngineChange,
  validateConnection,
  toAddPayload,
  emptyForm,
} from "../lib/connection-form.cjs";
import { createPickFileWaiter, TIMEOUT_MESSAGE } from "../lib/sql-file-ui.cjs";

/** 表单状态由 connection-form 的 emptyForm 定义（引擎默认值已在里面带好）。 */
type Form = ReturnType<typeof emptyForm>;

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
  const [form, setForm] = useState<Form>(() => emptyForm("mysql"));
  const [tunnel, setTunnel] = useState<TunnelForm>(EMPTY_TUNNEL);
  const [expanded, setExpanded] = useState(false);
  const [tunnelErrs, setTunnelErrs] = useState<TunnelFieldErrors>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pickMsg, setPickMsg] = useState<string>("");
  const [picking, setPicking] = useState(false);
  /** 逐字段校验错误 —— 挂在各自输入框下面。 */
  const [fieldErrs, setFieldErrs] = useState<Record<string, string>>({});

  const set = (k: keyof Form) => (e: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    setForm((f) => ({ ...f, [k]: e.target.value }));
    // 用户一开始改这一格，就把它的错误提示撤掉（别让红字挂着到下次提交）
    setFieldErrs((prev) => {
      if (!(k in prev)) return prev;
      const next = { ...prev };
      delete next[k];
      return next;
    });
  };
  const setT = (k: "host" | "port" | "user") => (e: ChangeEvent<HTMLInputElement>) => {
    setTunnel((t) => ({ ...t, [k]: e.target.value }));
    setTunnelErrs((prev) => {
      if (!(k in prev)) return prev;
      const next = { ...prev };
      delete next[k];
      return next;
    });
  };

  /** 弹窗根节点：校验失败后把焦点移到第一个标红的字段。 */
  const dialogRef = useRef<HTMLDivElement>(null);

  /** 关闭后把焦点归还给打开弹窗的按钮（键盘用户不该被丢回 body）。 */
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    return () => {
      try {
        opener?.focus();
      } catch {
        /* 触发按钮已经不在（例如列表刷新）—— 无处可还 */
      }
    };
  }, []);

  /** 当前引擎决定的字段形态（可见性 / 标签 / 禁用项）。 */
  const fields = fieldState(form.engineId);

  /** 切换引擎：端口重置、主机等用户输入保留（规则在 connection-form 里，有测试）。 */
  const pickEngine = (id: string) => {
    setForm((f) => applyEngineChange(f, id) as Form);
    setFieldErrs({});
    setError(null);
  };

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

    // 连接表单（逐字段）与隧道表单（逐字段）分开校验，错误各归各位
    const connErrs = validateConnection(form);
    const tunnelOn = isEnabledForm(tunnel);
    const tErrs = tunnelOn ? validateTunnelForm(tunnel) : {};
    setFieldErrs(connErrs);
    setTunnelErrs(tErrs);
    if (Object.keys(tErrs).length > 0) setExpanded(true);

    if (Object.keys(connErrs).length > 0 || Object.keys(tErrs).length > 0) {
      const n = Object.keys(connErrs).length + Object.keys(tErrs).length;
      setError(`有 ${n} 处需要修正，请看标红的字段。`);
      // 等这一轮渲染把 aria-invalid 挂上，再把焦点送到第一个出错的输入框
      requestAnimationFrame(() => {
        dialogRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      });
      return;
    }

    setBusy(true);
    setError(null);

    // 第一步：连接。失败就直接报错，不碰隧道。
    let connectionId: string;
    try {
      connectionId = await props.onSubmit(toAddPayload(form) as unknown as NewConnection);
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
      // 没有 <form> 就没有隐式提交，回车要自己接（对话框里回车=确认是惯例）。
      // 但焦点在按钮/下拉上时，回车是「激活这个控件」—— 比如用键盘在引擎网格
      // 里选类型，回车不该顺带把连接提交出去。
      if (e.key === "Enter" && !busy) {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === "BUTTON" || tag === "SELECT" || tag === "TEXTAREA") return;
        void submitRef.current();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [busy, props]);

  const tunnelOn = isEnabledForm(tunnel);
  const errText = (k: keyof TunnelFieldErrors) => tunnelErrs[k];

  return (
    <div className="modal-mask">
      <div className="modal" role="dialog" aria-label="添加数据库连接" ref={dialogRef}>
        <div className="modal-title">添加数据库连接</div>
        <div className="modal-hint">
          密码会加密保存在插件目录，不落明文。选好引擎后，端口等字段会自动带出该引擎的默认值。
        </div>

        {/* ── 引擎选择：网格而不是下拉，一屏看全 ── */}
        <div className="engine-grid" role="radiogroup" aria-label="数据库引擎">
          {ENGINES.map((e) => {
            const on = e.id === form.engineId;
            return (
              <button
                key={e.id}
                type="button"
                role="radio"
                aria-checked={on}
                className={on ? "eng on" : "eng"}
                onClick={() => pickEngine(e.id)}
              >
                <span className="en">{e.name}</span>
                <span className="em">{e.file ? "文件" : `:${e.defaultPort}`}</span>
              </button>
            );
          })}
        </div>
        <div className="eng-note">{engineOf(form.engineId).note}</div>

        <div className="form-grid">
          <label>
            名称 *
            <input
              value={form.name}
              onChange={set("name")}
              placeholder="本地开发库"
              autoFocus
              aria-invalid={!!fieldErrs.name}
            />
            {fieldErrs.name && <span className="form-field-error">{fieldErrs.name}</span>}
          </label>
          <label>
            {fields.hostLabel} *
            <input
              value={form.host}
              onChange={set("host")}
              placeholder={fields.hostPlaceholder}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={!!fieldErrs.host}
            />
            {fieldErrs.host && <span className="form-field-error">{fieldErrs.host}</span>}
          </label>
          {fields.showPort && (
            <label>
              端口 *
              <input
                value={form.port}
                onChange={set("port")}
                inputMode="numeric"
                aria-invalid={!!fieldErrs.port}
              />
              {fieldErrs.port && <span className="form-field-error">{fieldErrs.port}</span>}
            </label>
          )}
          {fields.showCredentials && (
            <label>
              用户名
              <input value={form.username} onChange={set("username")} autoComplete="off" />
            </label>
          )}
          {fields.showCredentials && (
            <label>
              密码
              <input
                type="password"
                value={form.password}
                onChange={set("password")}
                autoComplete="new-password"
              />
            </label>
          )}
          {fields.showDefaultDatabase && (
            <label>
              默认数据库
              <input value={form.database} onChange={set("database")} />
            </label>
          )}
        </div>

        {/* ── 通过 SSH 隧道（密钥文件）── 可折叠 */}
        {fields.showSsh && (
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
                    aria-invalid={!!errText("host")}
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
                    aria-invalid={!!errText("port")}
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
                    aria-invalid={!!errText("user")}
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
                      aria-invalid={!!errText("keyPath")}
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
        )}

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
