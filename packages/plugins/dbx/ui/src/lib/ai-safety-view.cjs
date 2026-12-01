// ── AI 审批面板的纯逻辑（待批列表拉取的防乱序）────────────────────
//
// 运行: cd packages/plugins/dbx/ui && node --test --test-concurrency=1 src/lib/ai-safety-view.test.mjs
//
// 从 aiSafetyStore.ts 抽出来的理由：轮询每 2s 一发，网络抖动时**旧请求可能
// 晚于新请求回来**。若旧响应覆盖新响应，列表会被倒回旧数据 —— 已处理掉的
// 审批项闪回来、红点数闪一下又复原。只认**最后一次发出**的那一发的响应。
// zustand store 里测不了这条（要引 React/宿主端口），所以逻辑放在这里，
// store 只负责把它接到自己的 `set` 上。

const { createRequestGuard } = require("./connection-tree.cjs");

const PENDING_PATH = "/api/ai-approvals";

/**
 * 造一个待批列表拉取器。`guard` 与 connectionStore 用的是同一个实现。
 *
 * `fetchPending(set, get)`：
 *   · `get(path)` 是面板 HTTP 层，返回 `{ ok, items }` 信封
 *   · `set(partial)` 是 zustand 的 set
 *
 * 序号由内部守卫发：每调用一次推进一次，响应到达时只认最新序号。
 */
function createPendingFetcher() {
  const guard = createRequestGuard();
  return {
    guard,
    async fetchPending(set, get) {
      const token = guard.next();
      try {
        const res = await get(PENDING_PATH);
        if (!guard.isCurrent(token)) return;
        set({ pending: Array.isArray(res?.items) ? res.items : [] });
      } catch {
        // 轮询失败**静默**重试：后台抖动不该在面板上刷错误。
        // 保留上一次的列表，不让红点数闪烁归零。
      }
    },
  };
}

module.exports = { PENDING_PATH, createPendingFetcher };
