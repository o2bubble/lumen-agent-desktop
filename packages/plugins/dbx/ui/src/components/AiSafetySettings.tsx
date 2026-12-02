import { useEffect } from "react";
import {
  useAiSafetyStore,
  type PolicyAction,
  type Tier,
} from "../state/aiSafetyStore";
import { EnginePolicySection } from "./EnginePolicySection";

/**
 * AI 安全策略表（spec「面板 UI」节）：
 * 一行默认策略 + 每个连接一行；改动**立即** PUT（失败由 store 回滚并提示）。
 * 不用原生 confirm —— 这里本来就不用确认，选择本身就是确认。
 */

const TIERS: { key: Tier; label: string }[] = [
  { key: "read", label: "read 读" },
  { key: "write", label: "write 写" },
  { key: "danger", label: "danger 危险" },
];

const ACTIONS: { value: PolicyAction; label: string }[] = [
  { value: "allow", label: "allow 直接放行" },
  { value: "ask", label: "ask 询问" },
  { value: "deny", label: "deny 直接拒绝" },
];

function Row({
  title,
  subtitle,
  policy,
  disabled,
  onChange,
}: {
  title: string;
  subtitle?: string;
  policy: Record<Tier, PolicyAction>;
  disabled: boolean;
  onChange: (tier: Tier, action: PolicyAction) => void;
}) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 8,
        padding: "6px 0",
        borderBottom: "1px solid var(--border-light)",
      }}
    >
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 12.5 }}>{title}</div>
        {subtitle && <div style={{ fontSize: 11, color: "var(--fg-muted)" }}>{subtitle}</div>}
      </div>
      {TIERS.map((t) => (
        <select
          key={t.key}
          value={policy[t.key]}
          disabled={disabled}
          aria-label={`${title} ${t.key}`}
          onChange={(e) => onChange(t.key, e.target.value as PolicyAction)}
          title={t.label}
        >
          {ACTIONS.map((a) => (
            <option key={a.value} value={a.value}>
              {a.label}
            </option>
          ))}
        </select>
      ))}
    </div>
  );
}

export function AiSafetySettings() {
  const settings = useAiSafetyStore((s) => s.settings);
  const phase = useAiSafetyStore((s) => s.settingsPhase);
  const error = useAiSafetyStore((s) => s.settingsError);
  const saving = useAiSafetyStore((s) => s.saving);
  const notice = useAiSafetyStore((s) => s.notice);
  const dismissNotice = useAiSafetyStore((s) => s.dismissNotice);
  const loadSettings = useAiSafetyStore((s) => s.loadSettings);
  const savePolicy = useAiSafetyStore((s) => s.savePolicy);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  return (
    <div style={{ marginTop: 8 }}>
      <div className="modal-hint">
        每次 AI 调用按「语句类型 × 该连接的策略」裁决。三档含义：
        <br />
        · <strong>read</strong> 读操作；<strong>write</strong> 其余写入；
        <br />
        · <strong>danger = 危险操作</strong>（DROP/TRUNCATE/ALTER、无 WHERE 的
        DELETE/UPDATE、Redis 的 FLUSHALL 等）—— 默认是「询问」。
        <br />
        修改立即保存；保存失败会回滚到原值并提示原因。
      </div>

      {phase === "loading" && <div className="history-empty">加载中…</div>}
      {phase === "error" && (
        <div className="history-empty side-error" style={{ color: "var(--semantic-error)", whiteSpace: "pre-wrap" }}>
          读取策略失败：{error}
          <div style={{ marginTop: 6 }}>
            <button type="button" onClick={() => void loadSettings()}>
              重试
            </button>
          </div>
        </div>
      )}

      {notice && (
        <div
          style={{
            display: "flex",
            gap: 8,
            alignItems: "center",
            fontSize: 11.5,
            color: "var(--semantic-error)",
            padding: "6px 0",
          }}
        >
          <span style={{ flex: 1 }}>{notice.text}</span>
          <button type="button" onClick={dismissNotice}>
            知道了
          </button>
        </div>
      )}

      {settings && (
        <>
          <div style={{ fontSize: 11.5, color: "var(--fg-muted)", marginTop: 8 }}>默认（所有连接）</div>
          <Row
            title="默认策略"
            subtitle="连接没有单独覆盖时使用"
            policy={settings.default}
            disabled={saving}
            onChange={(tier, action) => void savePolicy(null, tier, action)}
          />

          <div style={{ fontSize: 11.5, color: "var(--fg-muted)", marginTop: 12 }}>
            按连接（{settings.connections.length}）
          </div>
          {settings.connections.length === 0 ? (
            <div className="history-empty">还没有连接。先在左侧添加一个连接。</div>
          ) : (
            settings.connections.map((c) => (
              <Row
                key={c.id}
                title={c.name}
                subtitle={c.type}
                policy={c.policy}
                disabled={saving}
                onChange={(tier, action) => void savePolicy(c.id, tier, action)}
              />
            ))
          )}
        </>
      )}

      {/* 引擎全局档位：与上面的插件策略并列（两层同时生效），放末尾 */}
      <EnginePolicySection />
    </div>
  );
}
