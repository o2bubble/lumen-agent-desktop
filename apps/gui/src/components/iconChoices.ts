/**
 * 图标候选集的**纯函数**收集 —— 供网格选择器渲染、也方便单测。
 *
 * 分三段：
 *  1. `auto`  —— 清除手动指定，回到自动推导
 *  2. `inner` —— 能变图标的标签（带内部布局 / 复合子面板）才有：内层面板的图标
 *  3. `builtin` —— 全部内置图标
 */

import { Icons } from "../utils/icons";
import { getPanel } from "../stores/panelRegistry";
import type { IconKey, IconSpec, LayoutNode, TabInstance } from "../types/layout";

export interface IconChoice {
  /** 传给 setTabIconOverride 的值；undefined = 跟随自动 */
  icon?: IconSpec;
  label: string;
}

export interface IconChoices {
  auto: IconChoice;
  inner: IconChoice[];
  builtin: IconChoice[];
}

/** 带内部布局或复合子面板的标签，图标是**自动推导**的 —— 也只有它们需要手动指定。
 *  票 70（Batch 34，方案 2）：floats 语义独立于 layout —— 只带 `tab.floats`（如解散内部布局后）
 *  的标签同样自动推导图标，也要能手动指定。 */
export function canOverrideIcon(tab: TabInstance): boolean {
  return !!tab.layout || (tab.children?.length ?? 0) > 0 || (tab.floats?.length ?? 0) > 0;
}

function collectInnerPanels(tab: TabInstance): TabInstance[] {
  const out: TabInstance[] = [];
  /** 沿 group/split 递归收集内层标签；与外层同 panelId 的那份跳过 —— 它就是「自身」。 */
  const walk = (n: LayoutNode) => {
    if (n.type === "group") {
      out.push(...n.tabs.filter((t) => t.panelId !== tab.panelId));
      return;
    }
    n.children.forEach(walk);
  };
  if (tab.layout) walk(tab.layout);
  // 票 70：`tab.floats[].group` 可为 split 根（Batch 25 起）—— 用同一个 walk 递归 group/split。
  for (const fp of tab.floats ?? []) {
    walk(fp.group as unknown as LayoutNode);
  }
  if (tab.children?.length) out.push(...tab.children);
  return out;
}

export function collectIconChoices(tab: TabInstance): IconChoices {
  const innerSeen = new Set<string>();
  const inner: IconChoice[] = [];
  for (const p of collectInnerPanels(tab)) {
    const icon = (typeof p.icon === "string" ? p.icon : undefined) ?? getPanel(p.panelId)?.icon;
    const key = String(icon ?? "");
    if (!key || innerSeen.has(key)) continue;   // 同图标只列一条（刻意去重）
    innerSeen.add(key);
    inner.push({ icon, label: getPanel(p.panelId)?.title ?? p.title });
  }

  const builtin: IconChoice[] = [];
  for (const key of Object.keys(Icons) as IconKey[]) {
    // 内层面板段已用过的图标不重复列出
    if (innerSeen.has(key)) continue;
    builtin.push({ icon: key, label: key });
  }

  return { auto: { icon: undefined, label: "" }, inner, builtin };
}
