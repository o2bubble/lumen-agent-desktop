import { useEffect, useState } from "react";
import { post } from "../api/client";

export type SourceKind = "table" | "view" | "routine" | "trigger";

export interface SourceTarget {
  kind: SourceKind;
  name: string;
  /** 例程专用：引擎要求透传类型与签名 */
  objectType?: string;
  signature?: string;
}

const KIND_LABEL: Record<SourceKind, string> = {
  table: "DDL",
  view: "视图源码",
  routine: "例程源码",
  trigger: "触发器源码",
};

/**
 * 对象源码弹窗（表的 DDL / 视图 / 例程 / 触发器的定义）。
 *
 * 自绘：沙箱 iframe 里原生 alert/prompt 静默失效。等宽、可滚动、一键复制；
 * 失败或「暂不支持」时把后端原因原样显示（PG 的 DDL、SQLite 的例程）。
 *
 * 关闭只认 Esc 与「×」：点遮罩不关 —— 源码常被选中后 Ctrl+C，
 * 鼠标一抖点出弹窗外就丢了。
 */
export function ObjectSourceDialog(props: {
  connectionId: string;
  database: string | null;
  target: SourceTarget;
  onClose: () => void;
}) {
  const { connectionId, database, target, onClose } = props;
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  // Esc 只夹在捕获阶段——但外层别的弹窗也用捕获阶段监听的 Esc；
  // 源码弹窗是最后打开的，它的监听最后注册、最先执行，stopPropagation 足够。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  useEffect(() => {
    let alive = true;
    setPhase("loading");
    setText("");
    setError("");
    setCopied(false);
    post<{ text?: string; language?: string }>("/api/object-source", {
      connectionId,
      database: database || undefined,
      kind: target.kind,
      name: target.name,
      objectType: target.objectType,
      signature: target.signature,
    }).then(
      (res) => {
        if (!alive) return;
        const src = (res as { text?: string }).text;
        if (typeof src !== "string") {
          setPhase("error");
          setError("后端没有返回源码文本");
          return;
        }
        setText(src);
        setPhase("ready");
      },
      (e: unknown) => {
        if (!alive) return;
        setPhase("error");
        setError((e as Error)?.message || String(e));
      },
    );
    return () => {
      alive = false;
    };
  }, [connectionId, database, target.kind, target.name, target.objectType, target.signature]);

  const copy = () => {
    if (phase !== "ready") return;
    void navigator.clipboard?.writeText(text).then(
      () => setCopied(true),
      () => setCopied(false),
    );
  };

  return (
    <div className="modal-mask">
      <div
        className="modal source-modal"
        role="dialog"
        aria-label={`${target.name} 源码`}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <div className="modal-title" style={{ margin: 0, flex: 1 }}>
            {target.name}
            <span style={{ fontWeight: 400, color: "var(--fg-muted)", marginLeft: 8 }}>
              {KIND_LABEL[target.kind]}
            </span>
          </div>
          <button type="button" onClick={copy} disabled={phase !== "ready"} title="复制全部源码">
            {copied ? "已复制" : "复制"}
          </button>
          <button type="button" onClick={onClose} title="关闭（Esc）">
            ×
          </button>
        </div>

        {phase === "loading" ? (
          <div className="side-empty">读取中…</div>
        ) : phase === "error" ? (
          <div className="side-error">读取失败：{error}</div>
        ) : (
          <pre className="source-code" tabIndex={0}>{text}</pre>
        )}
      </div>
    </div>
  );
}
