// 给 TS 侧的类型声明（实现见 object-list.cjs，测试见 object-list.test.mjs）
//
// 与 ui/src/lib/connection-tree.cjs 的 parseNameList 是两回事：
// parseNameList 给「纯名字数组」，这里给「名字 + 类型」。旧函数别改。

export type ObjectKind = "table" | "view";

export interface DbObject {
  name: string;
  /** 视图 / 未知类型标记 → "view"；无标记或 BASE TABLE → "table" */
  kind: ObjectKind;
}

/**
 * 解析引擎返回的对象列表文本（两种形状：`- name (TYPE)` 与 `| name | type |`）。
 * 保序返回；空输入 → []。
 */
export function parseObjectList(text: string | null | undefined): DbObject[];
