// ── ER 视图状态的持久化纯逻辑 ──────────────────────────────────────
//
// 运行: cd packages/plugins/dbx/ui && node --test src/lib/er-persist.test.mjs
//
// localStorage 会因为隐私模式、iframe 沙箱、额度满而**抛异常**。
// 这些地方一个未捕获的异常会让整个面板白屏，所以读写一律 try/catch，
// 失败静默降级为默认值 —— 只是「位置没记住」，不该是「插件挂了」。

"use strict";

const DEFAULT_VIEWPORT = { zoom: 1, x: 0, y: 0 };

function defaultErState() {
  return { positions: {}, viewport: { ...DEFAULT_VIEWPORT } };
}

/**
 * 持久化 key：`dbx.er.<connectionId>.<database>`，schema 有值时追加。
 * 按原样拼接（含中文的库名不进 slug 化，否则不同库会撞同一个 key）。
 */
function erStorageKey({ connectionId, database, schema }) {
  const parts = ["dbx", "er", connectionId, database];
  if (schema) parts.push(schema);
  return parts.join(".");
}

function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/** 只保留形状正确的 position 条目，其余丢弃。 */
function sanitizePositions(raw) {
  if (!isPlainObject(raw)) return {};
  const out = {};
  for (const [name, pos] of Object.entries(raw)) {
    if (isPlainObject(pos) && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
      out[name] = { x: pos.x, y: pos.y };
    }
  }
  return out;
}

function sanitizeViewport(raw) {
  const v = isPlainObject(raw) ? raw : {};
  return {
    zoom: Number.isFinite(v.zoom) ? v.zoom : DEFAULT_VIEWPORT.zoom,
    x: Number.isFinite(v.x) ? v.x : DEFAULT_VIEWPORT.x,
    y: Number.isFinite(v.y) ? v.y : DEFAULT_VIEWPORT.y,
  };
}

/** 拿 storage：注入的优先，否则环境里的 localStorage；都没有返回 null。 */
function resolveStorage(storage) {
  if (storage) return storage;
  try {
    return typeof globalThis !== "undefined" && globalThis.localStorage ? globalThis.localStorage : null;
  } catch {
    // 访问 localStorage 这个属性本身也可能抛（沙箱化的 iframe）
    return null;
  }
}

/** 读回 `{ positions, viewport }`。任何异常/坏数据 → 默认值。 */
function readErState(key, storage) {
  try {
    const s = resolveStorage(storage);
    if (!s) return defaultErState();
    const text = s.getItem(key);
    if (!text) return defaultErState();
    const parsed = JSON.parse(text);
    if (!isPlainObject(parsed)) return defaultErState();
    return {
      positions: sanitizePositions(parsed.positions),
      viewport: sanitizeViewport(parsed.viewport),
    };
  } catch {
    return defaultErState();
  }
}

/** 写入 `{ positions, viewport }`。失败（额度满/禁用）静默。 */
function writeErState(key, value, storage) {
  try {
    const s = resolveStorage(storage);
    if (!s) return;
    s.setItem(
      key,
      JSON.stringify({
        positions: sanitizePositions(value && value.positions),
        viewport: sanitizeViewport(value && value.viewport),
      }),
    );
  } catch {
    // 静默：持久化是锦上添花
  }
}

module.exports = { defaultErState, erStorageKey, readErState, writeErState };
