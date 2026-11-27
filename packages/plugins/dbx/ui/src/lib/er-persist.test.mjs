// 运行: cd packages/plugins/dbx/ui && node --test src/lib/er-persist.test.mjs
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { erStorageKey, readErState, writeErState, defaultErState } = require("./er-persist.cjs");

/** 内存版 Storage，记录写入次数以便断言「没写过」。 */
function memStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => void map.set(k, String(v)),
    removeItem: (k) => void map.delete(k),
  };
}

/** 每次都抛错的 storage（模拟隐私模式/localStorage 被禁用）。 */
const throwingStorage = {
  getItem() {
    throw new Error("SecurityError: storage disabled");
  },
  setItem() {
    throw new Error("QuotaExceededError");
  },
  removeItem() {
    throw new Error("denied");
  },
};

describe("erStorageKey — 持久化 key", () => {
  test("connectionId + database，前缀 dbx.er.", () => {
    assert.equal(erStorageKey({ connectionId: "c1", database: "shop" }), "dbx.er.c1.shop");
  });

  test("schema 有值时才追加", () => {
    assert.equal(
      erStorageKey({ connectionId: "c1", database: "shop", schema: "sales" }),
      "dbx.er.c1.shop.sales",
    );
    assert.equal(
      erStorageKey({ connectionId: "c1", database: "shop", schema: "" }),
      "dbx.er.c1.shop",
    );
  });
});

describe("read / write — 往返", () => {
  test("写进去的 positions 与 viewport 能原样读回", () => {
    const s = memStorage();
    const value = {
      positions: { users: { x: 10, y: 20 }, 房屋照度对照: { x: -5, y: 3.5 } },
      viewport: { zoom: 1.5, x: 40, y: -12 },
    };
    writeErState("dbx.er.c1.shop", value, s);
    assert.deepStrictEqual(readErState("dbx.er.c1.shop", s), value);
  });

  test("读一个没写过的 key → 默认值（空 positions + zoom 1）", () => {
    const s = memStorage();
    assert.deepStrictEqual(readErState("dbx.er.c1.shop", s), defaultErState());
  });
});

describe("read — 坏数据静默降级", () => {
  test("内容是非法 JSON → 默认值，不抛", () => {
    const s = memStorage({ k: "{not json" });
    assert.deepStrictEqual(readErState("k", s), defaultErState());
  });

  test("内容是 null 字面量 → 默认值", () => {
    const s = memStorage({ k: "null" });
    assert.deepStrictEqual(readErState("k", s), defaultErState());
  });

  test("缺 viewport 或 positions 不是对象 → 缺失字段补默认，不崩", () => {
    const s = memStorage({ k: JSON.stringify({ positions: "oops" }) });
    assert.deepStrictEqual(readErState("k", s), defaultErState());
    const s2 = memStorage({ k: JSON.stringify({ viewport: { zoom: 2 } }) });
    assert.deepStrictEqual(readErState("k", s2), {
      positions: {},
      viewport: { zoom: 2, x: 0, y: 0 },
    });
  });

  test("getItem 抛异常 → 默认值", () => {
    assert.deepStrictEqual(readErState("k", throwingStorage), defaultErState());
  });
});

describe("write — 出错不崩", () => {
  test("setItem 抛异常（额度满）→ 不抛", () => {
    assert.doesNotThrow(() => writeErState("k", defaultErState(), throwingStorage));
  });

  test("key 含中文（库名/表名）→ 能往返", () => {
    const s = memStorage();
    const key = erStorageKey({ connectionId: "c1", database: "滤波器" });
    const value = {
      positions: { 房屋照度对照: { x: 1, y: 2 } },
      viewport: { zoom: 1, x: 0, y: 0 },
    };
    writeErState(key, value, s);
    assert.deepStrictEqual(readErState(key, s), value);
  });

  test("没有注入 storage 且环境里没有 localStorage → 读写都不崩", () => {
    assert.doesNotThrow(() => writeErState("k", defaultErState()));
    assert.deepStrictEqual(readErState("k"), defaultErState());
  });
});
