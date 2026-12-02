// 给 TS 侧的类型声明（实现见 object-tree.cjs，测试见 object-tree.test.mjs）

export interface ObjectItem {
  name: string;
  kind?: "table" | "view" | "routine" | "trigger";
  table?: string;
  timing?: string;
  event?: string;
  objectType?: string;
  signature?: string;
}

export interface ObjectGroup {
  ok: boolean;
  items: ObjectItem[];
  error?: string;
  note?: string;
}

export interface ObjectGroups {
  tables?: ObjectGroup;
  routines?: ObjectGroup;
  triggers?: ObjectGroup;
}

export interface TreeSection {
  title: string;
  ok: boolean;
  error?: string;
  note?: string;
  total: number;
  items: ObjectItem[];
}

export interface TreeView {
  table: TreeSection;
  view: TreeSection;
  routines: TreeSection;
  triggers: TreeSection;
}

export const GROUP_ORDER: string[];
export function tableKey(connectionId: string | null | undefined, database: string | null | undefined, table: string): string;
export function filterObjects<T extends ObjectItem>(items: T[], query: string | null | undefined): T[];
export function buildTreeView(groups: ObjectGroups | null | undefined, query: string | null | undefined): TreeView;
export function sectionTitle(section: TreeSection): string;
export function columnBadges(col: { pk?: boolean; unique?: boolean; nullable?: boolean } | null | undefined): string[];
export function defaultValueText(col: { default?: unknown } | null | undefined): string | null;
export function fkPairText(fk: unknown): { from: string; to: string };
export function triggerMeta(t: ObjectItem | null | undefined): string;
export function routineMeta(r: ObjectItem | null | undefined): string;
export function sourceKindOf(item: ObjectItem | null | undefined): "table" | "view" | "routine" | "trigger";
