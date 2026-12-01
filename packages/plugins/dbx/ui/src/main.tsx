import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { AiApprovalApp } from "./AiApprovalApp";
import { readPanelView } from "./lib/panel-params.cjs";
import "./styles.css";

const el = document.getElementById("root");
if (!el) throw new Error("#root 不存在");

/**
 * 两个面板共用这一份 dist：
 *   · 数据库工作台（默认）
 *   · AI 审批浮窗 —— 宿主用 `?params=<base64url {view:"approvals"}>` 打开
 *     （见 plugin.json 的 panels 与 server.cjs 的 openApprovalPanelAction）。
 * 用参数分流而不是多一个 Vite 入口：两者共享同一份构建产物与依赖。
 */
const view = readPanelView(location.search);

createRoot(el).render(
  <React.StrictMode>
    {view === "approvals" ? <AiApprovalApp /> : <App />}
  </React.StrictMode>,
);
