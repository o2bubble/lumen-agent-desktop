// ── ER 图分层布局（纯函数）──────────────────────────────────────
//
// 运行: cd packages/plugins/dbx/ui && node --test src/lib/er-layout.test.mjs
//
// 输入图（规格 D1）`{ tables: [{ name, columns }], edges: [{ from: {table},
// to: {table} }] }`，输出 `{ [tableName]: { x, y } }`。
//
// 选分层而不是力导向，全部理由只有一个：**同一份元数据每次画出来必须一样**。
// 力导向每次结果不同，用户记不住位置。所以这里没有任何随机、没有任何
// 依赖输入顺序的东西 —— 表名按码点排序，BFS 邻居同样按码点顺序入队。
//
// 层号规则（D3）：
//   · 深度 0 = 没有入边（不被任何人引用）的表，排最左
//   · A → B（A 的外键指向 B）：B 在左，A 在它右边一层
//   · 环里的表取 BFS 首次到达的层号；自引用不产生边、不影响层号
//
// ## 与 spec D3 的已知偏离：**环内的表不保证同层**
//
// spec D3 写「有环时取 BFS 层号，成环的表同层」。实测不成立：A↔B 会被分到
// A=0、B=320（相隔一层）。原因是 BFS 只从**入度为 0** 的表出发，而环里没有
// 入度为 0 的表 —— 一个种子都不会产生。BFS 走完后仍未分配的表必然是环里的，
// 于是按码点序给第一个环表补种子（`A` → 层 0），再沿「引用方」方向走完，
// 环里其余的表自然落到下一层。
//
// 为什么不按「强连通分量」整块压成一层：那要求先做 SCC 分解，且一旦环内某张
// 表被环外的表引用，压层后又会与该引用关系冲突。现在的做法满足本文件唯一的
// 硬约束 —— **确定性**（同一份元数据每次画出一样的位置），且环不会撑爆层数
// （首次到达即定层，不反复推高）。用户拖动后的位置另存，不受此影响。

"use strict";

const DEFAULT_LAYOUT = Object.freeze({
  tableWidth: 240,
  headerHeight: 32,
  rowHeight: 22,
  gapX: 80,
  gapY: 40,
});

/** 码点序比较（`<` 语义），不用 localeCompare —— 后者随机器语言排序结果会变。 */
function compareByCodePoint(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * 每张表的层号。
 * @returns {Map<string, number>}
 */
function computeLayers(tables, edges) {
  const names = tables.map((t) => t.name).sort(compareByCodePoint);
  const known = new Set(names);

  // 反向邻接：被引用表 → 引用它的表们（自引用、悬空边丢弃）
  const referrers = new Map(names.map((n) => [n, []]));
  for (const edge of edges) {
    const from = edge && edge.from && edge.from.table;
    const to = edge && edge.to && edge.to.table;
    if (!from || !to || from === to) continue;
    if (!known.has(from) || !known.has(to)) continue;
    referrers.get(to).push(from);
  }
  for (const list of referrers.values()) list.sort(compareByCodePoint);

  // 入度：有多少条边指向我。入度 0 = 不被任何人引用 → 层 0。
  const indegree = new Map(names.map((n) => [n, 0]));
  for (const list of referrers.values()) for (const r of list) indegree.set(r, indegree.get(r) + 1);

  const layer = new Map();
  const queue = [];
  const seed = (n) => {
    layer.set(n, 0);
    queue.push(n);
  };
  for (const n of names) if (indegree.get(n) === 0) seed(n);

  // BFS：被引用表 T 的引用方 X 在下一层。首次到达的层号即最终层号，
  // 环里的表不会被反复推高。
  const bfs = () => {
    for (let i = 0; i < queue.length; i++) {
      const node = queue[i];
      const next = layer.get(node) + 1;
      for (const r of referrers.get(node)) {
        if (layer.has(r)) continue;
        layer.set(r, next);
        queue.push(r);
      }
    }
  };
  bfs();

  // 环兜底：环里没有入度 0 的表，上面一个种子都不会产生。BFS 走完后仍未分配
  // 的表必然处在某个环里，按码点序给它补种子再走一遍 —— 顺着「引用方」方向
  // 会把整个环走完，所以不会出现「一部分有坐标一部分没有」。
  // ⚠️ 补种子必须排在 BFS 之后。放在前面会把环里每张表都预置成层 0，
  // BFS 的 `layer.has` 守卫就全都跳过，整张图挤成一层。
  for (const n of names) {
    if (layer.has(n)) continue;
    seed(n);
    bfs();
  }
  return layer;
}

/**
 * 分层布局：输入 ER 图，输出每张表的左上角坐标。
 * @param {{ tables?: Array<{name: string, columns?: unknown[]}>, edges?: Array<any> }} graph
 * @param {Partial<typeof DEFAULT_LAYOUT>} [opts]
 * @returns {Record<string, {x: number, y: number}>}
 */
function layoutLayers(graph, opts) {
  const g = graph && typeof graph === "object" ? graph : {};
  const o = { ...DEFAULT_LAYOUT };
  if (opts) {
    for (const k of Object.keys(DEFAULT_LAYOUT)) {
      if (typeof opts[k] === "number" && Number.isFinite(opts[k])) o[k] = opts[k];
    }
  }
  const tables = Array.isArray(g.tables) ? g.tables.filter((t) => t && typeof t.name === "string") : [];
  const edges = Array.isArray(g.edges) ? g.edges : [];
  if (tables.length === 0) return {};

  const heightOf = (t) => {
    const rows = Array.isArray(t.columns) ? t.columns.length : 0;
    return o.headerHeight + rows * o.rowHeight;
  };

  const layer = computeLayers(tables, edges);

  // 按层分组，层内码点序
  const byLayer = new Map();
  for (const t of tables) {
    const l = layer.get(t.name) ?? 0;
    if (!byLayer.has(l)) byLayer.set(l, []);
    byLayer.get(l).push(t);
  }
  for (const list of byLayer.values()) list.sort((a, b) => compareByCodePoint(a.name, b.name));

  const out = {};
  const layers = [...byLayer.keys()].sort((a, b) => a - b);
  for (const l of layers) {
    const x = l * (o.tableWidth + o.gapX);
    let y = 0;
    for (const t of byLayer.get(l)) {
      out[t.name] = { x, y };
      y += heightOf(t) + o.gapY;
    }
  }
  return out;
}

module.exports = { layoutLayers, DEFAULT_LAYOUT, computeLayers };
