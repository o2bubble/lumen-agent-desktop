// 给 TS 侧的类型声明（实现见 panel-params.cjs，测试见 panel-params.test.mjs）

export function decodeBase64UrlJson(s: string | null | undefined): Record<string, unknown> | null;

/** `view` 参数决定渲染哪个面板：`"approvals"` = AI 审批浮窗；其余（含读不出）= 主工作台。 */
export function readPanelView(search: string | null | undefined): "approvals" | null;
