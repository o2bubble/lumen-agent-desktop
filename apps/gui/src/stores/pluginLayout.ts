// ── pluginLayout — 插件布局纯函数 ──
// removePanelsFromTree: 插件停用/卸载时从布局树递归移除其面板(决策#5 彻底移除)。
// 纯递归(无 side-effect), 供 layoutStore/插件停用逻辑调用。可单测。

import type { LayoutNode, TabInstance, SplitNode, TabGroup, TabFloatingWindow } from "../types/layout";

/** 递归移除一个 tab：① 单 panel tab.panelId 匹配 → 删；② compound tab.children
 *  里匹配的全部删掉, 剩余 children 保留；全部匹配 → tab 删；③ 自带布局
 *  (tab.layout) 里的匹配面板也清掉 —— 内部布局整个被清空时丢弃 layout 退化
 *  为单面板（标签本身不删）；④ 标签内部浮窗（`tab.floats`，票 37）里每个 float 的
 *  `group` 也跑 `cleanNode`：被摘空 → 丢弃该 float；有变化 → 更新 floats（空 → 删字段）。
 *  返回 `null` 表示该 tab 应被移除。 */
function removeTab(tab: TabInstance, panelIds: string[]): TabInstance | null {
  if (tab.layout) {
    // 票 106：宿主标签自己的 panelId 被卸载 → 整条删（不论 layout 是否同时变化）
    if (panelIds.includes(tab.panelId)) return null;
    const layout = cleanNode(tab.layout, panelIds);
    const out: TabInstance = layout !== tab.layout ? { ...tab, layout: layout ?? undefined } : tab;
    return cleanTabFloats(out, panelIds);
  }
  if (tab.children?.length) {
    const remaining: TabInstance[] = [];
    for (const c of tab.children) {
      // 显式比较（避免 filter/some 隐式行为依赖），命中即剔除
      let hit = false;
      for (const p of panelIds) {
        if (p === c.panelId) { hit = true; break; }
      }
      if (!hit) remaining.push(c);
    }
    if (remaining.length === 0) return null;
    let out: TabInstance = tab;
    if (remaining.length !== tab.children.length) {
      out = { ...tab, children: remaining, activeChildId: remaining[0]?.id ?? null };
    }
    return cleanTabFloats(out, panelIds);
  }
  if (panelIds.includes(tab.panelId)) return null;
  return cleanTabFloats(tab, panelIds);
}

/** 票 37：清理一个标签的 `floats`（内部浮窗）里的插件面板。
 *  每个 float 的 `group` 跑 `cleanNode`（返回 LayoutNode | null）：
 *  · 被摘空（null）→ 丢弃该 float；
 *  · 有变化 → 更新 group；组根被塌成非 group（只剩单个子组顶替，仍是同一形状）时保持；
 *  · 无变化 → 原样（引用不变 —— 未受影响的 floats 保持旧对象）。
 *  全部 floats 被丢/原本没有 → 返回同一标签（`floats` 字段自然不存在）；
 *  有变化且全丢 → 去掉 `floats` 字段（与 removeTabFloat「删光删键」一致）。 */
function cleanTabFloats(tab: TabInstance, panelIds: string[]): TabInstance {
  if (!tab.floats?.length) return tab;
  let changed = false;
  const floats: TabFloatingWindow[] = [];
  for (const fp of tab.floats) {
    const cleaned = cleanNode(fp.group as unknown as LayoutNode, panelIds);
    if (cleaned === null) { changed = true; continue; }        // 整 float 被摘空 → 丢弃
    if (cleaned === (fp.group as unknown as LayoutNode)) {
      floats.push(fp);                                        // 无变化：保留原引用
      continue;
    }
    changed = true;
    // group 根保持 group 形状（cleanNode 对 group 只会返回 TabGroup | null）。强转回 WindowTabGroup。
    floats.push({ ...fp, group: cleaned as unknown as TabFloatingWindow["group"] });
  }
  if (!changed) return tab;
  if (floats.length === 0) {
    const { floats: _drop, ...rest } = tab;
    void _drop;
    return rest;
  }
  return { ...tab, floats };
}

/** 递归清理一个组：过滤 tabs；若组空了 → null(移除)。
 * 注意: 始终返回新对象(即使 tabs 数量未变)——compound tab 内容可能变了
 * (children 剪枝) 但 tabs 长度相同, 不能因 length 相等就返回旧引用。 */
function cleanGroup(node: TabGroup, panelIds: string[]): TabGroup | null {
  let changed = false;
  const tabs: TabInstance[] = [];
  for (const t of node.tabs) {
    const kept = removeTab(t, panelIds);
    if (!kept) { changed = true; continue; }
    tabs.push(kept);
    if (kept !== t) changed = true;
  }
  if (tabs.length === 0) return null;
  return changed || tabs.length !== node.tabs.length
    ? { ...node, tabs, activeTabId: tabs[0]?.id ?? null }
    : node;
}

/** 递归清理节点。返回 `null` → 应从父节点移除（空组/空 split）。 */
function cleanNode(node: LayoutNode, panelIds: string[]): LayoutNode | null {
  if (node.type === "group") {
    return cleanGroup(node, panelIds);
  }
  // split: 递归 children, 清除空子节点, 收敛 sizes
  const children: LayoutNode[] = [];
  const sizes: number[] = [];
  for (let i = 0; i < node.children.length; i++) {
    const cleaned = cleanNode(node.children[i], panelIds);
    if (cleaned) {
      children.push(cleaned);
      sizes.push(node.sizes[i] ?? 1);
    }
  }
  if (children.length === 0) return null;
  if (children.length === 1) return children[0]; // 只剩一个子 → 直接顶替 split(去包裹层)
  return { ...node, children, sizes };
}

/**
 * 从布局树递归移除指定 panelId 的面板(插件停用/卸载)。
 * 规则: 匹配的 tab 删除; 空组删除; split 只剩一个子时顶替(split 去包裹)。
 * 不匹配则原样返回(引用不变)。
 */
export function removePanelsFromTree(tree: LayoutNode, panelIds: string[]): LayoutNode {
  const cleaned = cleanNode(tree, panelIds);
  return cleaned ?? tree; // 整树清空 → 保留空(不应发生, 防呆)
}
