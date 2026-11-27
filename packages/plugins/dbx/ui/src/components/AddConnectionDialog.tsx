import { useEffect, useRef, useState } from "react";
import type { ChangeEvent } from "react";
import type { NewConnection } from "../state/connectionStore";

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

/** 新增连接弹窗。名称/类型必填 —— 与 server.cjs 的校验一致，提前在这里给出。 */
export function AddConnectionDialog(props: {
  onCancel: () => void;
  onSubmit: (c: NewConnection) => Promise<void>;
}) {
  const [form, setForm] = useState<Form>(EMPTY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = (k: keyof Form) => (e: ChangeEvent<HTMLInputElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  // ⚠️ **不要用 <form onSubmit> + type="submit"**。
  // 插件面板跑在 `sandbox="allow-scripts allow-same-origin"` 的 iframe 里
  // （宿主 pluginPanelBridge.tsx），**没有 allow-forms** —— 浏览器会直接丢弃
  // 表单提交，submit 事件一次都不触发。表现是「点添加没反应」：没有报错、
  // 没有 busy 态，因为 onSubmit 根本没进（2026-11-27 用户实测，对照实验证实：
  // 同样的 HTML，sandbox 里 `not submitted`，裸页面 `SUBMITTED`）。
  // 所以这里用普通按钮 + onClick；回车提交单独挂 keydown。
  const submit = async () => {
    if (busy) return;
    if (!form.name.trim() || !form.dbType.trim()) {
      setError("名称和类型必填。");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await props.onSubmit({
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
