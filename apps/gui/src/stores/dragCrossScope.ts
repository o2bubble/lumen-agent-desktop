// Global "cross-scope drag" mode (跨层拖拽) — when active, tabs may be dragged
// between the outer layout tree and a tab's internal layout. Off by default;
// synced across windows via DataBus, same shape as stores/layoutMode.

import type { TargetMode } from "./dragScope";

type Listener = () => void;
let _enabled = false;
const listeners = new Set<Listener>();

function notify() {
  listeners.forEach((fn) => fn());
  // Publish to DataBus for cross-window sync (dynamic import to avoid circular deps)
  import("../services/crossWindowBus").then(({ crossWindowBus }) => {
    crossWindowBus.publish("layout.crossScope", _enabled, { sticky: true });
  }).catch(() => {});
}

export const dragCrossScope = {
  get enabled() { return _enabled; },
  /** 当前拖拽模式 —— 候选目标筛选按它裁决。 */
  get mode(): TargetMode { return _enabled ? "cross-scope" : "same-scope"; },
  toggle() {
    _enabled = !_enabled;
    notify();
  },
  set(v: boolean) {
    if (_enabled === v) return;
    _enabled = v;
    notify();
  },
  /** Called by DataBus Leaf adapter to sync mode from Hub. */
  syncFromBus(v: boolean) {
    if (_enabled === v) return;
    _enabled = v;
    listeners.forEach((fn) => fn());
  },
  subscribe(fn: Listener) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  /** 仅测试用：不广播，直接置位。 */
  __resetForTest(v = false) {
    _enabled = v;
    listeners.forEach((fn) => fn());
  },
};
