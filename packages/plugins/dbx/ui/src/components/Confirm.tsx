import { useEffect } from "react";

/**
 * 自绘确认框。
 *
 * **不要换成原生 `window.confirm`**：WebView2 里原生 confirm 静默返回 false、
 * 不报错、不弹窗（alert/prompt 同样失效）。宿主 iframe 里尤其明显 ——
 * 「删除连接」的二次确认会变成「点了没反应」。
 */
export function Confirm(props: {
  title: string;
  body: string;
  okText?: string;
  danger?: boolean;
  onOk: () => void;
  onCancel: () => void;
}) {
  const { title, body, okText = "确定", danger, onOk, onCancel } = props;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onCancel]);

  return (
    <div className="modal-mask" onMouseDown={onCancel}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label={title}>
        <div className="modal-title">{title}</div>
        <div className="modal-body">{body}</div>
        <div className="modal-actions">
          <button type="button" onClick={onCancel}>
            取消
          </button>
          <button
            type="button"
            className={danger ? "danger" : "primary"}
            onClick={onOk}
            autoFocus
          >
            {okText}
          </button>
        </div>
      </div>
    </div>
  );
}
