/**
 * MCP Bridge — connects the Rust HTTP MCP server to the JS desktop store.
 *
 * Architecture:
 *   Rust TCP server → emits "mcp-request" Tauri event → this bridge
 *   → dispatches to store functions → calls "mcp_response" Tauri command
 *
 * The bridge is started once on app init. MCP tool names map 1:1 to store functions.
 */

import { useState, useEffect } from "react";
import { describeCreateItemTool, allAcceptedTypeNames } from "./itemTypeSpecs";
import {
  DELIVER_TOOL_DEF,
  DELIVER_TOOL_NAME,
  normalizeDeliverInput,
} from "./deliverSpec";
import { buildGuiInstructions } from "./guiInstructions";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import {
  getDesktops,
  getDesktopItems,
  getDesktopItem,
  searchItems,
  addItem,
  updateItem,
  removeItem,
  moveItem,
  resizeItem,
  addConnection,
  removeConnection,
  createDesktop,
  deleteDesktop,
  undoHistory,
  redoHistory,
  getActiveDesktop,
  forceSaveDesktop,
} from "../stores/desktopStore";
import { computeDesktopSummary } from "./desktopSummary";
import { PLUGIN_DOCS } from "./pluginDocs";
import { getPluginAiStatus } from "./pluginStatusStore";
import { addStatusMessage } from "../stores/statusMsgStore";
import { windowBus } from "./windowBus";
import { Events } from "./events";
import type { CollectedMcpTool } from "./pluginRegistry";

// ─── Types ───

interface McpRequest {
  requestId: string;
  body: string;
}

interface JsonRpcRequest {
  jsonrpc: string;
  id: number | string;
  method: string;
  params?: Record<string, unknown>;
}

// ─── Tool dispatch ───

async function handleMcpRequest(req: McpRequest): Promise<void> {
  let parsed: JsonRpcRequest;
  try {
    parsed = JSON.parse(req.body);
  } catch {
    await respond(req.requestId, { jsonrpc: "2.0", error: { code: -32700, message: "Parse error" }, id: null });
    return;
  }

  const { id, method, params } = parsed;
  const toolName = extractToolName(method, params);

  try {
    // For tools/call, unwrap arguments from protocol envelope
    const toolArgs = method === "tools/call"
      ? (params?.arguments as Record<string, unknown> | undefined) ?? {}
      : (params ?? {});
    const result = await dispatchTool(toolName, toolArgs);

    // 桌面变异成功后确保落盘 —— MCP 响应必须意味着 "on disk" 而非 "in memory"，
    // 否则 create_item 类假成功复现（响应先于真实写回）。不在此维护"哪些 tools
    // 改了桌面"的名单（会随新工具腐化）：forceSaveDesktop 是幂等的，只 flush 已被
    // store 标脏的桌面（desktopStore._dirtyDesktops 是 dirty 真相源），干净时 no-op，
    // 所以无条件 await 即可 —— durability 语义归属 store，调用点零判断。
    await forceSaveDesktop();

    // Notify NotesPanel if a note was mutated. gui_note_create is two-phase: the
    // pre-check returns conflict_detected having written nothing, so emitting
    // there would make the panel reload its list for no reason.
    // 只列**本 server 暴露过的** MCP 工具。`note_disassociate` /
    // `note_apply_tag_mapping` 是 Tauri command 名，从来不是 MCP 工具，
    // 放在这里永远不会命中 —— 已删除。
    const NOTE_MUTATIONS = new Set([
      "gui_note_create",
      "gui_note_update",
      "gui_note_delete",
      "gui_note_associate",
      "gui_note_normalize_tags",
    ]);
    const notePhaseWroteNothing = toolName === "gui_note_create" &&
      typeof result === "object" && result !== null &&
      ["conflict_detected", "skipped", "rejected"].includes((result as { status?: string }).status ?? "");
    if (NOTE_MUTATIONS.has(toolName) && !notePhaseWroteNothing) windowBus.emit(Events.NOTES_CHANGED, {});

    // MCP protocol: tools/call responses must be wrapped in { content: [...] }
    // 图片类工具（插件声明 resultKind:"image"）额外附一个 image content 块 —— 见 buildToolContent
    let isImageTool = false;
    if (method === "tools/call") {
      const pt = (await getPluginTools()).find((t) => t.fullName === toolName);
      isImageTool = pt?.resultKind === "image";
    }
    const responsePayload = method === "tools/call"
      ? buildToolContent(result, isImageTool)
      : result;
    await respond(req.requestId, { jsonrpc: "2.0", result: responsePayload, id });
  } catch (err: any) {
    await respond(req.requestId, { jsonrpc: "2.0", error: { code: -32603, message: err?.message ?? String(err) }, id });
  }
}

function extractToolName(method: string, params?: Record<string, unknown>): string {
  if (method === "tools/list") return "tools/list";
  if (method === "initialize") return "initialize";
  if (method === "tools/call") return (params?.name as string) ?? "";
  return "";
}

// ── 注：git-viewer 的 3 个工具已改为**插件侧声明**（contributes.mcpTools）──
// 2026-09-18 从宿主搬走：原先写死在这里，导致**插件卸载后工具仍出现在 AI 列表里**
// （调用才报"进程未运行"）。搬迁后未装/禁用 → 工具不出现；转发走通用
// `callPluginMcpTool`（找进程、报错、/__mcp 契约都一致）。diff 截断（40K 上下文
// 保护）也随之下放到插件 —— 由它决定返回给 AI 的体量更合适。
// （`clampMcpInt` 随之删除 —— 它只服务 git_history，已随工具搬到插件侧。）

// ── 插件贡献的 MCP 工具（contributes.mcpTools）──

/** MCP 工具声明的形状（宿主工具与插件工具共用）。 */
interface McpToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /**
   * 透传给 claude 的 MCP 元数据。宿主目前只用一条：
   * `anthropic/alwaysLoad` —— 让工具免于 tool-search 延迟加载
   * （否则模型必须先调 ToolSearch 才能看见它）。
   */
  _meta?: Record<string, unknown>;
}

/**
 * 当前启用插件贡献的 MCP 工具。
 *
 * **每次现算**（不缓存）：插件可能刚装上/卸载/启用，缓存会让 AI 的工具表过期。
 * 聚合本身是纯内存遍历（插件数量级是个位到几十），`getGuiPlatform` 另有缓存，
 * 所以成本可忽略。
 *
 * 失败**不抛异常**：工具表构建失败会让整个 `tools/list` 失败，而 claude 遇到
 * tools/list 失败会判定该 server 损坏 → **宿主自己的工具也一起消失**。
 * 丢插件工具是小事，丢宿主工具是事故。
 */
async function getPluginTools(): Promise<CollectedMcpTool[]> {
  try {
    const { getActiveManifests, collectPluginMcpTools, getGuiPlatform } =
      await import("./pluginRegistry");
    return collectPluginMcpTools(getActiveManifests(), await getGuiPlatform());
  } catch (e) {
    console.warn("[mcp] 插件工具聚合失败，本次不暴露", e);
    return [];
  }
}

/**
 * 调用插件贡献的 MCP 工具 —— `POST 127.0.0.1:<插件进程端口>/__mcp`。
 *
 * 契约固定（`{tool, args, settings}` → `{ok, ...}`），插件不能自定义路径 ——
 * 收窄攻击面（见 pluginRegistry 的 PluginMcpTool 注释）。
 *
 * `settings` 必须带上：插件进程读不到宿主的设置存储，而它的行为（存哪、送哪去）
 * 取决于用户配置。宿主本来就有，顺手给它（与 forwardToPluginProcess 一致）。
 */
async function callPluginMcpTool(
  tool: CollectedMcpTool,
  args: Record<string, unknown>,
): Promise<unknown> {
  const { getPluginProcesses, ensurePluginProcess } = await import("./pluginProcessBridge");
  let proc = getPluginProcesses().find(
    (p) => p.processId === tool.processId && p.status === "running" && p.port,
  );
  if (!proc?.port) {
    // 没在跑 → 按需拉起（startOn: on_demand 的插件靠这一步"出生"；
    // workspace_bound 的进程若崩溃，这里也顺带恢复）。
    // 失败直接抛 ensure 的错（带插件名/进程 id/耗时），比笼统的"未运行"好排查。
    await ensurePluginProcess(tool.pluginName, tool.processId);
    proc = getPluginProcesses().find(
      (p) => p.processId === tool.processId && p.status === "running" && p.port,
    );
  }
  if (!proc?.port) {
    throw new Error(
      `插件「${tool.pluginName}」的后台进程未运行（${tool.processId}）—— 已尝试自动启动但未就绪。`,
    );
  }
  const { getCachedPluginSettings } = await import("./pluginSettingsStore");
  const resp = await fetch(`http://127.0.0.1:${proc.port}/__mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      tool: tool.name,
      args: args ?? {},
      settings: getCachedPluginSettings(tool.pluginName),
    }),
  });
  if (!resp.ok) {
    throw new Error(`插件工具 ${tool.fullName} 调用失败 (HTTP ${resp.status})`);
  }
  const data = (await resp.json()) as { ok?: boolean; error?: string; host?: unknown[] } | null;

  // 插件可以在响应里请求宿主做事（`host: [动作]`）—— 与 `/__command` 那条路同一套
  // 契约（见 pluginCommandBridge.forwardToPluginProcess）。鼠标键盘插件用它开/移
  // 自己的"AI 操作中"指示窗：那个窗口只有宿主能建，而进程开不了。
  //
  // **无论 ok 与否都派发**：`host` 是插件的显式请求，与本次工具调用成败是两件事
  // （例如"被前台防护拒绝"时它仍希望把指示窗亮出来说明发生了什么）。
  if (data?.host?.length) {
    try {
      const { dispatchPluginUplink } = await import("./pluginPanelBridge");
      for (const action of data.host) {
        const a = action as { kind?: unknown; payload?: unknown };
        if (!a || typeof a.kind !== "string") continue;
        // 逐个兜住：一个动作失败不该拖累后面的，而且要能看到**是哪个**失败、为什么
        try {
          const handled = await dispatchPluginUplink(tool.pluginName, a.kind, a.payload);
          if (!handled) {
            console.warn(`[mcp] 插件 ${tool.pluginName} 请求的 host 动作未被识别: ${a.kind}`);
          }
        } catch (e) {
          console.error(`[mcp] 插件 ${tool.pluginName} 的 host 动作「${a.kind}」执行失败:`, e);
        }
      }
    } catch (e) {
      console.error("[mcp] 插件 host 动作派发失败（import 阶段）", e);
    }
  }

  if (!data?.ok) {
    throw new Error(data?.error || `插件工具 ${tool.fullName} 执行失败`);
  }
  return data;
}

/**
 * 把工具结果包成 MCP content 数组。
 *
 * `resultKind === "image"` 的工具会返回 `{ ..., image: { data, mimeType } }`：
 *   · 图片单独作为一个 image content 块 —— 模型**能直接看到画面**
 *   · **base64 必须从文本块里剥掉** —— 否则同一份数据以文本形式再进一次上下文。
 *     1920×1080 的 PNG base64 约 30 万字符 ≈ 数十万 token，会瞬间撑爆预算，
 *     而模型从文本里也读不出图像内容（纯浪费）。
 *
 * 声明了 image 却没拿到图（插件出错/取消）→ 退回纯文本，并如实带上状态。
 */
export function buildToolContent(result: unknown, isImageTool: boolean): { content: unknown[] } {
  const asText = { content: [{ type: "text", text: JSON.stringify(result) }] };
  if (!isImageTool) return asText;
  const r = result as { image?: { data?: unknown; mimeType?: unknown } } | null | undefined;
  const img = r && typeof r === "object" ? r.image : undefined;
  const data = img && typeof img.data === "string" ? img.data : "";
  if (!data) return asText;   // 没图（插件报错/取消）→ 文本里已有原因
  const { image: _drop, ...meta } = r as Record<string, unknown>;
  return {
    content: [
      { type: "image", data, mimeType: typeof img!.mimeType === "string" ? img!.mimeType : "image/png" },
      { type: "text", text: JSON.stringify(meta) },
    ],
  };
}

/**
 * 跑一次 `run_cli_print` 并把 CLI 输出解析成 JSON。
 *
 * ⚠️ `run_cli_print` 是**两段式**契约，不是同步返回值：
 *   ① `invoke("run_cli_print", { prompt, workDir })` 立即返回一个 `request_id`
 *      （Rust 侧 spawn 后台线程跑 CLI，不阻塞）
 *   ② CLI 结果经 `cli-translate-result` Tauri 事件回传，用 `request_id` 匹配
 *
 * 早先这里写成 `const result = await invoke("run_cli_print", { prompt })` 直接用
 * 返回值 —— 两个错误叠在一起：缺必填的 `workDir`（invoke 直接报错），且即便补上，
 * 拿到的也只是 request_id 而非输出。表现即 `gui_note_normalize_tags` 必现失败
 * （"missing required key workDir"）。
 *
 * @param wantKey 期望的顶层键名；缺失即报错（防模型返回别的 JSON 结构时静默拿到空对象）
 * @param timeoutMs 超时保护 —— CLI 可能因无 profile / 网络问题一直不回事件
 */
async function runCliPrintForJson<T extends object>(
  prompt: string,
  wantKey: string,
  timeoutMs = 120000,
): Promise<T> {
  const { getSettings } = await import("../stores/settingsStore");
  const workDir = getSettings().workDir;
  if (!workDir) throw new Error("工作区未绑定，无法调用 CLI");

  type CliPayload = { request_id: string; ok: boolean; output?: string; error?: string };
  const payload = await new Promise<CliPayload>((resolve, reject) => {
    let unlisten: (() => void) | null = null;
    let settled = false;
    let wantId: string | null = null;   // invoke resolve 后填入
    let early: CliPayload | null = null; // invoke 返回前先到的事件（极少见，防御性）

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unlisten?.();
      fn();
    };
    const timer = setTimeout(
      () => finish(() => reject(new Error(`CLI 超时（${Math.round(timeoutMs / 1000)}s 无响应）`))),
      timeoutMs,
    );

    // 收到事件时的统一处理：id 未知就先存着（**只存第一个**，避免被后续陈旧事件覆盖），
    // 已知则比对 —— 比对是必需的：上一次调用超时后遗留的迟到事件不能算到这一次头上。
    const onEvent = (p: CliPayload) => {
      if (settled) return;
      if (wantId === null) { if (!early) early = p; return; }
      if (p.request_id !== wantId) return;
      finish(() => resolve(p));
    };
    const drainEarly = () => {
      if (early && wantId !== null && early.request_id === wantId) {
        const p = early;
        finish(() => resolve(p));
      }
    };

    // **先挂监听再 invoke**：CLI 极快完成时事件可能早于 invoke 的 resolve 到达
    void import("@tauri-apps/api/event")
      .then(({ listen }) => listen<CliPayload>("cli-translate-result", (e) => onEvent(e.payload)))
      .then((un) => {
        unlisten = un;
        if (settled) { un(); return; }  // 监听挂上前已解决 → 立刻注销，防泄漏
        drainEarly();
      })
      .catch((e) => finish(() => reject(e)));

    invoke<string>("run_cli_print", { prompt, workDir }).then(
      (rid) => {
        wantId = rid;
        if (settled) return;
        drainEarly();
      },
      (e) => finish(() => reject(e)),
    );
  });

  if (!payload.ok) throw new Error(payload.error || "CLI 调用失败");
  const text = payload.output || "";

  // 从输出里抓第一个 JSON 对象（模型常带前后说明文字）
  const jsonMatch = text.match(/\{[\s\S]*\}/);
  if (!jsonMatch) throw new Error("CLI 输出中未找到 JSON");
  const parsed = JSON.parse(jsonMatch[0]) as Record<string, unknown>;

  const value = parsed[wantKey];
  if (value === undefined) throw new Error(`CLI 输出缺少 "${wantKey}" 字段`);
  return value as T;
}

/**
 * 工具名 → 处理逻辑。
 *
 * ⚠️ **case 标签是 MCP 工具名（gui_ 前缀），而 `invoke(...)` 的参数是 Tauri
 * 命令名（无前缀）** —— 两层命名不同，改名时必须一起看：
 * 2026-12-03 统一工具名前缀时把 `invoke("note_list")` 误改成
 * `invoke("gui_note_list")`，Rust 侧没有这个命令，笔记工具全部报
 * "Command gui_note_list not found"。见 mcpBridge.dispatch.test.ts。
 *
 * 导出只为测试（生产路径由 handleRequest 调）。
 */
export async function dispatchTool(name: string, params: Record<string, unknown>): Promise<unknown> {
  switch (name) {
    case "initialize":
      return {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "claude-code-haha-desktop", version: "1.0.0" },
        // 唯一一条「GUI 专属、且能进系统提示词」的投递通道，见 guiInstructions.ts。
        instructions: buildGuiInstructions(),
      };

    case "tools/list": {
      // 显式类型：不加的话 TS 会把下面的字面量数组推断成一个巨大的联合类型，
      // 后面 push 插件工具（宽类型）就会报"缺少属性"。
      const base: { tools: McpToolDef[] } = {
        tools: [
          { name: "gui_desktop_summary", description: "Get lightweight summary of all desktops and items (no content payloads)", inputSchema: { type: "object", properties: { viewportW: { type: "number" }, viewportH: { type: "number" } } } },
          { name: "gui_desktop_get_items", description: "Get full content of specific items by ID", inputSchema: { type: "object", properties: { ids: { type: "array", items: { type: "string" } } }, required: ["ids"] } },
          { name: "gui_desktop_search", description: "Search items by keyword (label + content text)", inputSchema: { type: "object", properties: { query: { type: "string" }, desktopId: { type: "string" } }, required: ["query"] } },
          { name: "gui_desktop_list", description: "List all desktops", inputSchema: { type: "object", properties: {} } },
          { name: "gui_desktop_create", description: "Create a new desktop", inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] } },
          { name: "gui_desktop_delete", description: "Delete a desktop by ID", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
          { name: "gui_desktop_create_item", description: describeCreateItemTool(), inputSchema: { type: "object", properties: { desktopId: { type: "string" }, type: { type: "string", enum: allAcceptedTypeNames() }, label: { type: "string" }, x: { type: "number" }, y: { type: "number" }, width: { type: "number" }, height: { type: "number" }, content: { type: "object" } }, required: ["desktopId", "type", "label"] } },
          { name: "gui_desktop_update_item", description: "Update an item's properties (e.g. partial.content.mermaid to change a Mermaid graphic's code; for tables: partial.content={...full table content} — cellStyles/formats/columns.children 语法见 gui_desktop_create_item 的 table 说明)", inputSchema: { type: "object", properties: { itemId: { type: "string" }, partial: { type: "object" } }, required: ["itemId"] } },
          { name: "gui_desktop_delete_items", description: "Delete items by ID", inputSchema: { type: "object", properties: { ids: { type: "array", items: { type: "string" } } }, required: ["ids"] } },
          { name: "gui_desktop_move_item", description: "Move an item to new canvas coordinates", inputSchema: { type: "object", properties: { itemId: { type: "string" }, x: { type: "number" }, y: { type: "number" } }, required: ["itemId", "x", "y"] } },
          { name: "gui_desktop_resize_item", description: "Resize an item", inputSchema: { type: "object", properties: { itemId: { type: "string" }, width: { type: "number" }, height: { type: "number" } }, required: ["itemId", "width", "height"] } },
          { name: "gui_desktop_connect", description: "Create a connection between two item anchors", inputSchema: { type: "object", properties: { desktopId: { type: "string" }, from: { type: "object" }, to: { type: "object" }, label: { type: "string" } }, required: ["desktopId", "from", "to"] } },
          { name: "gui_desktop_disconnect", description: "Remove a connection by ID", inputSchema: { type: "object", properties: { connectionId: { type: "string" } }, required: ["connectionId"] } },
          { name: "gui_desktop_undo", description: "Undo the last operation on a desktop", inputSchema: { type: "object", properties: { desktopId: { type: "string" } }, required: ["desktopId"] } },
          { name: "gui_desktop_redo", description: "Redo the last undone operation", inputSchema: { type: "object", properties: { desktopId: { type: "string" } }, required: ["desktopId"] } },
          // ── Notes tools ──
          { name: "gui_note_create", description: "Create a note (two-phase). WITHOUT `action`: the server checks for similar notes and either stores directly ({status:'stored'}) or returns {status:'conflict_detected', candidates:[...]} WITHOUT persisting — then re-call with action=store|update|merge|skip plus target_ids/merged_content. Ignoring a conflict_detected response leaves the note unstored. Scope: global (default), domain:<name>, or project:<name>.", inputSchema: { type: "object", properties: { title: { type: "string" }, content: { type: "string" }, scope: { type: "string" }, tags: { type: "array", items: { type: "string" } }, action: { type: "string", enum: ["store", "update", "merge", "skip"], description: "Decision action, used to resolve a conflict_detected response. store=create anyway; update=overwrite target; merge=fold targets into the first and delete the rest; skip=nothing persisted" }, target_ids: { type: "array", items: { type: "string" }, description: "Target note ids for update/merge (required for both)" }, merged_content: { type: "string", description: "Content for update/merge; defaults to `content`" } }, required: ["title", "content"] } },
          { name: "gui_note_update", description: "Update a note. Only provided fields are changed. tags replaces all tags.", inputSchema: { type: "object", properties: { id: { type: "string" }, title: { type: "string" }, content: { type: "string" }, scope: { type: "string" }, tags: { type: "array", items: { type: "string" } } }, required: ["id"] } },
          { name: "gui_note_delete", description: "Delete a note by ID", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
          { name: "gui_note_get", description: "Get full note content + tags + associations", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
          { name: "gui_note_list", description: "List notes, optionally filtered by scope or tag", inputSchema: { type: "object", properties: { scope: { type: "string" }, tag: { type: "string" }, limit: { type: "number" } } } },
          { name: "gui_note_search", description: "Search notes by text (FTS5 + jieba word segmentation, BM25-ranked). Chinese queries match sub-words, so shorter distinctive terms work well; synonyms spread across separate calls are more effective than one long phrase. Each result carries `strategy` ('fts' or 'like') reporting which retrieval path ran. scope narrows to a scope, or a prefix when it ends with '*'.", inputSchema: { type: "object", properties: { query: { type: "string" }, scope: { type: "string" }, limit: { type: "number" } }, required: ["query"] } },
          { name: "gui_note_associate", description: "Link two notes. related_to / contradicts / supports are symmetric and derived_from is directed (source was learned from target). A single edge is already visible from both endpoints — do NOT create the mirror edge by swapping source/target, that renders the relation twice.", inputSchema: { type: "object", properties: { source_id: { type: "string" }, target_id: { type: "string" }, weight: { type: "number" }, type: { type: "string", enum: ["related_to","derived_from","contradicts","supports"] } }, required: ["source_id", "target_id"] } },
          { name: "gui_note_tags", description: "List all tags with usage counts", inputSchema: { type: "object", properties: { scope: { type: "string" } } } },
          { name: "gui_note_normalize_tags", description: "Normalize tags by grouping similar ones via LLM. Returns mapping of old→canonical tags.", inputSchema: { type: "object", properties: { dry_run: { type: "boolean" } } } },
          // ── Plugin tools ──
          { name: "gui_plugin_list", description: "List installed GUI plugins: name + enabled/disabled + manifest summary (panels/commands/events/processes counts + category/dependencies/installType). Use to check what is installed before debugging.", inputSchema: { type: "object", properties: {} } },
          { name: "gui_plugin_get", description: "Get one plugin's full plugin.json manifest (parsed JSON) by pluginName.", inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] } },
          { name: "gui_plugin_docs", description: "Plugin documentation for AI. Without 'name': plugin system guide (directory layout, plugin.json schema, lifecycle, troubleshooting checklist) — call before writing or debugging plugins. With 'name': that plugin's AI_NOTES.md (author-written, plugin-specific failure modes / log locations / diagnostics), falling back to the general guide when unavailable.", inputSchema: { type: "object", properties: { name: { type: "string", description: "Optional pluginName — return that plugin's AI_NOTES.md troubleshooting doc" } } } },
          { name: "gui_plugin_install", description: "Install a GUI plugin from the marketplace by slug (downloads zip, extracts, rescans — panels/commands become live). Only for standard plugins; ai-guided plugins have no runtime — read their docs and perform the guided steps yourself instead. Returns {installed, pluginName} or dependency error.", inputSchema: { type: "object", properties: { slug: { type: "string" } }, required: ["slug"] } },
          { name: "gui_plugin_uninstall", description: "Uninstall a GUI plugin by pluginName. DANGEROUS — only call with confirm:true AFTER the user explicitly agreed in conversation. Refused when other installed plugins depend on it (uninstall them first). Kills the plugin's processes and deletes its directory (for ai-guided runtime plugins this also removes the downloaded runtime). ai-guided plugins: follow their uninstall guidance instead when applicable.", inputSchema: { type: "object", properties: { name: { type: "string" }, confirm: { type: "boolean" } }, required: ["name", "confirm"] } },
          { name: "gui_plugin_set_status", description: "Report an AI-verified environment status for an ai-guided plugin (e.g. after manually installing a runtime per its AI_NOTES guidance). status: ready | not_ready | error. In-memory only (cleared on GUI restart — re-verify then). Reference info for later debugging: gui_plugin_list/gui_plugin_get expose it as aiStatus; the GUI does not act on it.", inputSchema: { type: "object", properties: { name: { type: "string" }, status: { type: "string", enum: ["ready", "not_ready", "error"] }, detail: { type: "object", description: "Optional free-form details: version, verify command output, error reason, etc." } }, required: ["name", "status"] } },
          { name: "gui_app_relaunch", description: "Restart the GUI application (spawns a fresh instance, then exits — the current AI session ends with it). DANGEROUS: only call with confirm:true AFTER the user explicitly agreed in conversation. Use as the LAST step of an installation flow (e.g. after an ai-guided plugin registered an MCP server that needs a session reload). All unsaved session state is preserved on disk by the backend; the new instance starts fresh.", inputSchema: { type: "object", properties: { confirm: { type: "boolean" } }, required: ["confirm"] } },
          { name: "gui_chat_send_command", description: "Pre-fill a command or prompt (e.g. a slash command like '/mcp-refresh') into the chat input box for the user to review and send with one keystroke — the user stays in control (this is the confirmation itself: nothing is sent automatically). Use when a GUI-side action needs the user to trigger a slash command but you want to spare them typing it. The text is placed at the start of the input box and highlighted by focus; tell the user to press Enter to send.", inputSchema: { type: "object", properties: { text: { type: "string", description: "Command/prompt text to pre-fill (e.g. '/mcp-refresh')" } }, required: ["text"] } },
          // ── 交付 ──
          // 卡片完全由 chat 侧按 tool.input 渲染，本工具只负责"验一遍 + 回一句
          // 确认"。`_meta` 让工具不被 tool-search 延迟加载（见 deliverSpec 注释）。
          DELIVER_TOOL_DEF,
        ],
      };

      // ── 插件贡献的工具（contributes.mcpTools）──
      // 工具名已由 collectPluginMcpTools 加上 `gui_plugin_<插件名>_` 前缀，插件**结构上**
      // 无法覆盖上面任何一个宿主工具。描述里标注来源，便于 AI 与用户辨别出处。
      for (const t of await getPluginTools()) {
        base.tools.push({
          name: t.fullName,
          description: `[plugin: ${t.pluginName}] ${t.description}`,
          inputSchema: t.inputSchema,
        });
      }
      return base;
    }

    // ── Query tools ──

    case DELIVER_TOOL_NAME: {
      // 交付只产卡片，不动文件、不落库。这里仍然走一遍归一化：
      // ① 把脏数据挡在响应之前，让模型当场知道哪条没被收下（而不是用户点了才发现）；
      // ② 返回的计数也是模型自检的依据（它常以为传了 5 条，实际只解析出 3 条）。
      const payload = normalizeDeliverInput(params);
      if (payload.items.length === 0) {
        throw new Error(
          "deliver: items[] 里没有一条带 path 的条目 —— 至少交付一个文件路径",
        );
      }
      return {
        delivered: payload.items.length,
        ...(payload.dropped > 0 ? { dropped: payload.dropped } : {}),
        files: payload.items.map((i) => `${i.action}: ${i.path}`),
        note: "卡片已显示在会话里；无需再把路径抄进回复正文。",
      };
    }

    case "gui_desktop_summary":
      return computeDesktopSummary({
        viewportW: params.viewportW as number | undefined,
        viewportH: params.viewportH as number | undefined,
      });

    case "gui_desktop_get_items":
      // 容忍 @ref 的 `type/<uuid>` 路径形式(剥掉首段)：item id 是裸 UUID 无 "/"，
      // 传 `text/<uuid>` 也正确解析, 避免"用 UUID 查不到内容"的坑。
      return getDesktopItems((params.ids as string[]).map((id) => {
        const i = id.indexOf("/");
        return i > 0 ? id.slice(i + 1) : id;
      }));

    case "gui_desktop_search":
      return searchItems(params.query as string, params.desktopId as string | undefined);

    case "gui_desktop_list":
      return getDesktops();

    // ── Mutation tools ──

    case "gui_desktop_create":
      return createDesktop(params.name as string);

    case "gui_desktop_delete": {
      deleteDesktop(params.id as string);
      return { success: true };
    }

    case "gui_desktop_create_item": {
      const dId = params.desktopId as string;
      // 契约与校验都来自 itemTypeSpecs —— 以前这里是一串 `itemType === ... ? ...`
      // 三元链，别名对不上就静默降级成 text（filegroup 就是这么坏的）。
      const { validateContent } = await import("./itemTypeSpecs");
      const v = validateContent(
        (params.type as string) || "text",
        (params.content as any) ?? {},
      );
      if (!v.ok) throw new Error(v.errors.join("; "));
      return addItem(dId, {
        x: (params.x as number) ?? 100,
        y: (params.y as number) ?? 100,
        width: (params.width as number) ?? 300,
        height: (params.height as number) ?? 200,
        content: v.content as any,
        label: (params.label as string) ?? "New Item",
      });
    }

    case "gui_desktop_update_item": {
      const partial = { ...(params.partial as any) };
      // Merge content shallowly so the type discriminator survives
      if (partial.content && typeof partial.content === "object") {
        const existing = getDesktopItem(params.itemId as string);
        const merged = existing?.content
          ? { ...existing.content, ...partial.content }
          : partial.content;
        // 校验**合并后**的结果，不是 partial —— 浅合并本身可能造出非法状态
        // （AI 传 columns:"oops" 时，合并后仍带着老的 rows，只看 partial 看不出来）
        const { validateContent } = await import("./itemTypeSpecs");
        const v = validateContent((merged as any)?.type ?? "text", merged);
        if (!v.ok) throw new Error(v.errors.join("; "));
        partial.content = v.content;
      }
      updateItem(params.itemId as string, partial);
      return { success: true };
    }

    case "gui_desktop_delete_items": {
      for (const id of params.ids as string[]) {
        removeItem(id);
      }
      return { success: true };
    }

    case "gui_desktop_move_item": {
      moveItem(params.itemId as string, params.x as number, params.y as number);
      return { success: true };
    }

    case "gui_desktop_resize_item": {
      resizeItem(params.itemId as string, params.width as number, params.height as number);
      return { success: true };
    }

    case "gui_desktop_connect": {
      return addConnection(params.desktopId as string, {
        from: params.from as any,
        to: params.to as any,
        label: params.label as string | undefined,
      });
    }

    case "gui_desktop_disconnect": {
      removeConnection(params.connectionId as string);
      return { success: true };
    }

    case "gui_desktop_undo": {
      return undoHistory(params.desktopId as string);
    }

    case "gui_desktop_redo": {
      return redoHistory(params.desktopId as string);
    }

    // ── Notes tools ──

    case "gui_note_create":
      return invoke("note_create", { input: {
        title: params.title as string,
        content: params.content as string,
        scope: (params.scope as string) || "global",
        tags: (params.tags as string[]) || [],
        action: params.action as string | undefined,
        target_ids: params.target_ids as string[] | undefined,
        merged_content: params.merged_content as string | undefined,
      }});

    case "gui_note_update":
      return invoke("note_update", {
        id: params.id as string,
        input: {
          title: params.title,
          content: params.content,
          scope: params.scope,
          tags: params.tags,
        },
      });

    case "gui_note_delete":
      return invoke("note_delete", { id: params.id as string });

    case "gui_note_get":
      return invoke("note_get", { id: params.id as string });

    case "gui_note_list":
      return invoke("note_list", {
        scope: params.scope || undefined,
        tag: params.tag || undefined,
        limit: (params.limit as number) || undefined,
      });

    case "gui_note_search":
      return invoke("note_search", {
        query: params.query as string,
        scope: params.scope || undefined,
        limit: (params.limit as number) || undefined,
      });

    case "gui_note_associate":
      return invoke("note_associate", { input: {
        source_id: params.source_id as string,
        target_id: params.target_id as string,
        weight: (params.weight as number) ?? 0.5,
        type: (params.type as string) || "related_to",
        bidirectional: !!(params.bidirectional),
      }});

    case "gui_note_tags":
      return invoke("note_tags", { scope: params.scope || undefined });

    case "gui_note_normalize_tags": {
      const dryRun = !!(params.dry_run);
      const tagNames: string[] = await invoke("note_get_all_tag_names");
      if (tagNames.length === 0) return { mappings: {}, merged_count: 0, dry_run: dryRun };

      const prompt = `Group the following tags by semantic similarity. Two tags should be merged if they refer to the same concept (e.g. "rust" and "rust-lang", "js" and "javascript", "ai" and "artificial-intelligence"). For each group, pick the shortest lowercase tag as the canonical form.

Tags: ${JSON.stringify(tagNames)}

Return ONLY valid JSON (no markdown, no explanation):
{"mappings": {"old_tag": "canonical_tag", ...}}

Only include tags that need to be renamed. Tags that are already canonical should NOT appear in the mappings.`;

      try {
        const mappings = await runCliPrintForJson<Record<string, string>>(prompt, "mappings");

        if (!dryRun && Object.keys(mappings).length > 0) {
          await invoke("note_apply_tag_mapping", { mappings });
        }

        return {
          mappings,
          merged_count: Object.keys(mappings).length,
          dry_run: dryRun,
        };
      } catch (e: any) {
        throw new Error(`Tag normalization failed: ${e?.message || e}`);
      }
    }

    // ── Plugin tools ──

    case "gui_plugin_list": {
      const { getInstalledPluginEntries: getInstalledPlugins } = await import("./pluginRegistry");
      const { getSettings } = await import("../stores/settingsStore");
      const disabled = new Set(getSettings().disabledPlugins ?? []);
      const installed = await getInstalledPlugins();
      const out: Array<Record<string, unknown>> = [];
      for (const [name, entry] of installed) {
        let summary: Record<string, unknown> = { name };
        if (entry.manifestJson) {
          try {
            const m = JSON.parse(entry.manifestJson);
            summary = {
              name,
              displayName: m.displayName ?? name,
              version: m.version,
              enabled: !disabled.has(name),
              panels: (m.contributes?.panels ?? []).map((p: any) => p.id),
              commands: (m.contributes?.commands ?? []).map((c: any) => c.id),
              events: m.contributes?.events ?? [],
              processes: (m.processes ?? []).map((p: any) => p.id),
              category: m.category ?? "tool",
              dependencies: m.dependencies ?? [],
              installType: m.installType ?? "standard",
              hasReadme: !!entry.readme,
              aiStatus: getPluginAiStatus(name)?.status,
            };
          } catch {
            summary = { name, enabled: !disabled.has(name), error: "plugin.json parse failed" };
          }
        }
        out.push(summary);
      }
      return { plugins: out };
    }

    case "gui_plugin_get": {
      const { getInstalledPluginEntries: getInstalledPlugins } = await import("./pluginRegistry");
      const { getSettings } = await import("../stores/settingsStore");
      const { getPluginProcesses } = await import("./pluginProcessBridge");
      const name = params.name as string;
      const installed = await getInstalledPlugins();
      const entry = installed.get(name);
      if (!entry?.manifestJson) throw new Error(`Plugin not found: ${name}`);
      const manifest = JSON.parse(entry.manifestJson);
      // 该插件声明的进程的实时状态。
      // ⚠️ `ProcessInfo.processId` 是**裸 id**（如 `screenshot-server`），**不带**
      // `plugin:<name>:` 前缀 —— 那个前缀只存在于命令 id / 面板 id。早先按前缀
      // startsWith 过滤，恒为空数组（AI 永远看不到插件进程状态）。
      // 正确做法：先从 manifest 取本插件声明了哪些 id，再按裸 id 匹配
      // （与 pluginCommandBridge.forwardToPluginProcess 同一范式）。
      const declared = new Set<string>(
        (Array.isArray(manifest.processes) ? manifest.processes : [])
          .map((p: { id?: unknown }) => p?.id)
          .filter((x: unknown): x is string => typeof x === "string"),
      );
      const processes = getPluginProcesses().filter((p) => declared.has(p.processId));
      return {
        name,
        enabled: !(getSettings().disabledPlugins ?? []).includes(name),
        manifest,
        readme: entry.readme ?? null,
        aiStatus: getPluginAiStatus(name) ?? null,
        processes,
      };
    }

    case "gui_plugin_docs": {
      // 无 name → 内置通用指南。有 name → 插件专属 AI_NOTES.md 三级回退：
      // 本地已装目录 → 市场 server（ai_notes 透传字段）→ 提示无专属文档 + 通用指南兜底。
      const name = params.name as string | undefined;
      if (!name) return { docs: PLUGIN_DOCS };
      const { getInstalledPluginEntries } = await import("./pluginRegistry");
      const installed = await getInstalledPluginEntries();
      const local = installed.get(name)?.aiNotes;
      if (local) return { plugin: name, source: "local", docs: local };
      try {
        const { skillMarketplace } = await import("./skillMarketplace");
        const settings = (await import("../stores/settingsStore")).getSettings();
        const base = settings.skillRegistryUrl;
        const resp = await fetch(`${base}/api/packages/${encodeURIComponent(name)}`);
        if (resp.ok) {
          const body = await resp.json();
          const notes = body?.data?.ai_notes;
          if (notes) return { plugin: name, source: "marketplace", docs: notes };
        }
      } catch { /* server 不可达 → 走兜底 */ }
      return {
        plugin: name,
        source: "fallback",
        note: `Plugin "${name}" has no AI_NOTES.md (author hasn't provided one — locally or on the marketplace). Below is the general plugin troubleshooting guide.`,
        docs: PLUGIN_DOCS,
      };
    }

    // ── git-viewer 只读工具（经插件进程 HTTP API 转接; MCP 响应 = AI 呈现给用户）──

    // 注：`git_view_diff` / `git_history` / `git_branches` 三个 case 已于 2026-09-18
    // **搬迁到插件侧**（contributes.mcpTools + 插件进程的 /__mcp 端点）。宿主的
    // `callPluginMcpTool` 会处理转发、进程未运行时给出明确错误 —— 与其它插件一致。

    case "gui_plugin_install": {
      const slug = params.slug as string;
      if (!slug) throw new Error("slug is required");
      const { skillMarketplace } = await import("./skillMarketplace");
      const { reloadPlugins } = await import("./pluginRegistry");
      // 依赖校验（与前端市场一键安装**同一套检查**，见 pluginDependencyCheck）：
      //   · 未安装 → 拒绝并列出（AI 据此先装依赖）
      //   · 装了但**未就绪**（如 nodejs 的 runtime 没下载）→ 也拒绝，
      //     否则本插件装上了也跑不起来，用户只看到"插件坏了"
      const detail = await skillMarketplace.getPackage(slug);
      const deps: string[] = (detail as any).dependencies ?? [];
      if (deps.length > 0) {
        const { checkPluginDependencies } = await import("./pluginDependencyCheck");
        const chk = await checkPluginDependencies(deps);
        if (chk.missing.length > 0) {
          throw new Error(
            `Missing dependencies: ${chk.missing.join(", ")}. ` +
            `Install them first (gui_plugin_install slug=<each>).`,
          );
        }
        if (chk.notReady.length > 0) {
          const detailLines = chk.notReady.map((x) => `${x.name}: ${x.reason}`).join("; ");
          throw new Error(
            `Dependencies installed but NOT READY: ${detailLines}. ` +
            `Finish their environment setup first (gui_plugin_docs name=<dep> for the guided steps), ` +
            `then retry. (Installing this plugin now would produce a plugin that cannot run.)`,
          );
        }
      }
      // ai-guided 插件没有运行时, GUI 装了也只是文件——拒绝并引导 AI 走指导
      if ((detail as any).installType === "ai-guided") {
        throw new Error(`'${slug}' is an ai-guided plugin (no runtime). Read its readme/docs and perform the guided installation steps yourself.`);
      }
      const { invoke } = await import("@tauri-apps/api/core");
      const pluginName = await invoke<string>("install_plugin_package", {
        zipUrl: skillMarketplace.getPackageDownloadUrl(slug),
        packageName: slug,
      });
      await reloadPlugins();
      addStatusMessage(`Plugin installed: ${pluginName}`, "success");
      return { installed: true, pluginName };
    }

    case "gui_plugin_uninstall": {
      const pluginName = params.name as string;
      const confirm = params.confirm === true;
      if (!pluginName) throw new Error("name is required");
      // 危险操作门: AI 必须在对话里得到用户明确同意后才能传 confirm:true
      if (!confirm) {
        throw new Error("Uninstall requires user consent. Ask the user first, then re-call with confirm:true.");
      }
      // 依赖反查 + 删除 + 重扫全部在 uninstallPlugin 单一入口（GUI 面板共用同一门）
      const { uninstallPlugin } = await import("./pluginRegistry");
      const result = await uninstallPlugin(pluginName);
      addStatusMessage(`Plugin uninstalled: ${pluginName}`, "success");
      // ⚠️ **不在这里弹重启确认** —— 重启是破坏性操作（会中断当前 AI 会话），
      // 必须由**用户**决定。AI 代卸路径把它作为**结果字段**回给 AI，
      // 由 AI 在对话里询问用户（与 gui_app_relaunch 的 confirm 门同一原则）。
      return {
        uninstalled: true,
        pluginName,
        ...(result?.needsRestart
          ? {
              needsRestart: true,
              note: "该插件声明卸载后需重启本应用才完全生效。请询问用户是否现在重启；" +
                    "用户同意后再调用 gui_app_relaunch（带 confirm:true）。",
            }
          : {}),
        ...(result?.hookWarning
          ? { cleanupWarning: result.hookWarning, note2: "卸载已完成，但插件的清理脚本没跑成功 —— 请如实告知用户清理可能不完整。" }
          : {}),
      };
    }

    case "gui_plugin_set_status": {
      const pluginName = params.name as string;
      const status = params.status as "ready" | "not_ready" | "error";
      const detail = params.detail as Record<string, unknown> | undefined;
      if (!pluginName) throw new Error("name is required");
      // 对照已装列表拒未知插件（AI 打错名字即时报错, 而不是存一个没人读的状态）
      const { getInstalledPluginEntries } = await import("./pluginRegistry");
      const installed = await getInstalledPluginEntries();
      if (!installed.has(pluginName)) {
        throw new Error(`Plugin not found: ${pluginName}. Check gui_plugin_list for installed names.`);
      }
      const { setPluginAiStatus } = await import("./pluginStatusStore");
      setPluginAiStatus(pluginName, status, detail);
      return { reported: true, pluginName, status };
    }

    case "gui_app_relaunch": {
      // 危险操作门: AI 必须在对话里得到用户明确同意后才能传 confirm:true。
      // 调用即终止本进程（含本 AI 会话）——响应必须先于 relaunch 发出。
      // Rust 侧 spawn 新实例 → 800ms → exit(0); 本函数 return 后由
      // handleMcpRequest 把 JSON-RPC 响应写回, 然后进程才退出。
      const confirm = params.confirm === true;
      if (!confirm) {
        throw new Error("Relaunch requires user consent. Ask the user first, then re-call with confirm:true.");
      }
      const result = { relaunching: true, note: "GUI is restarting now. The current session ends here — the new instance will pick up fresh MCP config from ~/.claude.json." };
      // 延迟执行: 让 respond() 先把工具结果送达 AI（写回 HTTP 响应）, 再退进程。
      setTimeout(() => {
        invoke("app_relaunch").catch((e) => console.error("[mcpBridge] relaunch failed:", e));
      }, 500);
      return result;
    }

    case "gui_chat_send_command": {
      // 把命令/提示词预填进聊天输入框, 用户审阅后一键发送——确认门就是发送本身,
      // 不自动发。复用 CHAT_INSERT_TEXT 通路（命令面板/划词发送同源）。
      const text = params.text as string;
      if (!text || !text.trim()) throw new Error("text is required");
      windowBus.emit(Events.CHAT_INSERT_TEXT, { text, atStart: true });
      return { prefilled: true, text, note: "Placed into the chat input box. Ask the user to review and press Enter to send." };
    }

    default: {
      // 不是宿主工具 → 可能是插件贡献的（名形如 `gui_plugin_<插件名>_<工具>`）。
      // 现算一次工具表（不缓存）：插件可能刚装上，缓存会让新工具"看不见"。
      const t = (await getPluginTools()).find((x) => x.fullName === name);
      if (t) return await callPluginMcpTool(t, params);
      throw new Error(`Unknown tool: ${name}`);
    }
  }
}

// ─── Response back to Rust ───

async function respond(requestId: string, data: unknown): Promise<void> {
  try {
    await invoke("mcp_response", { requestId, result: JSON.stringify(data) });
  } catch (err) {
    console.error("[mcpBridge] Failed to send response:", err);
  }
}

// ─── MCP status tracking (for Workers panel) ───

export type McpStatus = "stopped" | "starting" | "running" | "error";

let _mcpStatus: McpStatus = "stopped";
let _mcpPort: number = 0;
let _mcpError: string | undefined;
const _mcpListeners = new Set<() => void>();

function notifyMcpChanged(): void {
  for (const fn of _mcpListeners) fn();
}

export function getMcpState(): { status: McpStatus; port: number; error?: string } {
  return { status: _mcpStatus, port: _mcpPort, error: _mcpError };
}

export function useMcpStatus() {
  const [st, setSt] = useState(getMcpState());
  useEffect(() => {
    const fn = () => setSt(getMcpState());
    _mcpListeners.add(fn);
    return () => { _mcpListeners.delete(fn); };
  }, []);
  return st;
}

// ─── Startup ───

let _started = false;

export async function startMcpBridge(): Promise<void> {
  if (_started) return;
  _started = true;
  _mcpStatus = "starting";
  notifyMcpChanged();

  try {
    const port: number = await invoke("get_mcp_port");
    _mcpPort = port;
  } catch {
    // Port query failed, bridge may still work
    _mcpPort = 0;
  }

  await listen<McpRequest>("mcp-request", (event) => {
    handleMcpRequest(event.payload);
  });

  _mcpStatus = "running";
  notifyMcpChanged();
  console.log("[mcpBridge] Listening for MCP requests on port", _mcpPort || "?");
}
