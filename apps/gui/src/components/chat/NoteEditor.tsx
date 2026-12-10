import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Bold, Italic, Strikethrough, Code, Heading1, Heading2, Heading3, List, ListOrdered, Quote, Table, MoreHorizontal, Minus, Link, X } from "lucide-react";
import { t } from "../../i18n";
import { windowBus } from "../../services/windowBus";
import { entryKeysOf, matchesEvent } from "../../services/shortcuts";
import { isMacPlatform } from "../../services/shortcutDispatcher";
import { getSettings } from "../../stores/settingsStore";
import { Events } from "../../services/events";
import { showCtxMenu } from "../ContextMenu";

// ─── Types ───

export interface NoteData {
  id: string;
  title: string;
  content: string;
  scope: string;
  tags: string[];
  associations: { id: string; title: string; type: string; weight: number; direction: string }[];
  created_at: string;
  updated_at: string;
}

export type SaveState = "saved" | "saving" | "error";

interface NoteEditorProps {
  note: NoteData;
  scopeOptions: string[];
  saveState: SaveState;
  onChange: (n: NoteData) => void;
  onDelete: () => void;
  onJump: (id: string) => void;
  onRetrySave: () => void;
}

// ─── Toolbar defs (lucide icons) ───

interface ToolDef { icon?: ReactNode; title?: string; action?: string; sep?: boolean; }

const TOOLS: ToolDef[] = [
  { icon: <Bold size={15} />, title: "bold", action: "bold" },
  { icon: <Italic size={15} />, title: "italic", action: "italic" },
  { icon: <Code size={15} />, title: "inlineCode", action: "code" },
  { sep: true },
  { icon: <Heading1 size={15} />, title: "h1", action: "h1" },
  { icon: <Heading2 size={15} />, title: "h2", action: "h2" },
  { icon: <Heading3 size={15} />, title: "h3", action: "h3" },
  { sep: true },
  { icon: <List size={15} />, title: "ul", action: "ul" },
  { icon: <ListOrdered size={15} />, title: "ol", action: "ol" },
  { icon: <Quote size={15} />, title: "quote", action: "quote" },
  { sep: true },
  { icon: <Table size={15} />, title: "table", action: "table" },
];

const OVERFLOW_TOOLS: ToolDef[] = [
  { icon: <Strikethrough size={14} />, title: "strike", action: "strike" },
  { icon: <Minus size={14} />, title: "hr", action: "hr" },
  { icon: <Link size={14} />, title: "link", action: "link" },
];

const TYPE_META: Record<string, string> = {
  related_to: "notes.assocTypeRelated",
  derived_from: "notes.assocTypeDerived",
  contradicts: "notes.assocTypeContradicts",
  supports: "notes.assocTypeSupports",
};

// ── Portal 定位：按锚点计算 fixed 坐标，跟随滚动/缩放 ──

function useAnchored(
  open: boolean,
  anchorRef: RefObject<HTMLElement | null>,
  opts: { align?: "left" | "right"; width?: number; gap?: number; offset?: number },
) {
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const update = useCallback(() => {
    const el = anchorRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const width = opts.width || 180;
    const gap = opts.gap ?? 4;
    const offset = opts.offset ?? 0;
    let left = opts.align === "right" ? r.right - width : r.left + offset;
    left = Math.max(8, Math.min(left, window.innerWidth - width - 8));
    setPos({ left, top: r.bottom + gap });
  }, [anchorRef, opts.align, opts.width, opts.gap, opts.offset]);

  useEffect(() => {
    if (!open) { setPos(null); return; }
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [open, update]);

  return pos;
}

// ─── Component ───

export function NoteEditor({ note, scopeOptions, saveState, onChange, onDelete, onJump, onRetrySave }: NoteEditorProps) {
  const [tagInput, setTagInput] = useState("");
  const [rawMode, setRawMode] = useState(false);
  const [showTablePopover, setShowTablePopover] = useState(false);
  const [tableCols, setTableCols] = useState(3);
  const [tableRows, setTableRows] = useState(3);
  const [showLinkPopover, setShowLinkPopover] = useState(false);
  const [linkUrl, setLinkUrl] = useState("https://");
  const [scopeDraft, setScopeDraft] = useState(note.scope);
  const [scopeFocused, setScopeFocused] = useState(false);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const [assocOpen, setAssocOpen] = useState(true);
  const editorReady = useRef(false);
  const editorRef = useRef<any>(null);
  // Milkdown 的 editorViewCtx（slice 名是 "editorView"）—— init 时缓存，
  // 工具栏/右键菜单需要同步取 view。**不能**用字符串 "prosemirrorView"：
  // 按名字查不到 slice 会直接 throw contextNotFound（早先 hr/链接按钮与
  // 选中发送整个静默失效就是这个）。
  const viewSliceRef = useRef<any>(null);
  // 每实例独立的容器 —— 曾经用全局 id="milkdown-editor"，同一面板被浮动复用
  // 时第二个编辑器会清空并渲染进第一个实例的容器。
  const contentRef = useRef<HTMLDivElement>(null);
  const noteRef = useRef(note);
  useEffect(() => { noteRef.current = note; }, [note]);
  // Last markdown the Milkdown editor itself emitted. Used to tell a LOCAL
  // edit (content changes because the user typed) from a REMOTE one (content
  // changed because another GUI synced it via server db_changed). On a remote
  // change we re-init the editor to display the new body; on a local echo we
  // leave the editor's cursor/selection alone.
  const lastMdRef = useRef(note.content);
  const [reinitToken, setReinitToken] = useState(0);
  useEffect(() => { lastMdRef.current = note.content; }, [note.id]);

  const scopeAnchorRef = useRef<HTMLDivElement>(null);
  const overflowWrapRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);

  useEffect(() => { setScopeDraft(note.scope); }, [note.id, note.scope]);
  // 切换笔记时清掉属于上一篇的输入态 —— 否则在标签输入框敲了一半切走，
  // 回车会把半截文字（或拼音）加到下一篇笔记上。
  useEffect(() => {
    setTagInput("");
    setOverflowOpen(false);
    setShowTablePopover(false);
    setShowLinkPopover(false);
  }, [note.id]);

  /** 取 ProseMirror view（编辑器未就绪 / 已销毁 → null）。 */
  const getView = useCallback(() => {
    const slice = viewSliceRef.current;
    const ctx = editorRef.current?.ctx;
    if (!slice || !ctx) return null;
    try { return (ctx.get(slice) as any) ?? null; } catch { return null; }
  }, []);

  const update = useCallback((patch: Partial<NoteData>) => {
    onChange({ ...note, ...patch });
  }, [note, onChange]);

  // ── 切换原始 / WYSIWYG 模式。键位从快捷键注册表读（上下文型条目），
  //    生效条件（编辑器挂载中）由本组件负责。 ──
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const ov = getSettings().shortcuts;
      if (matchesEvent(e, entryKeysOf("notes.toggleRaw", ov), isMacPlatform())) {
        e.preventDefault();
        setRawMode((r) => !r);
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  // ── Milkdown init (skip in raw mode) ──
  useEffect(() => {
    if (rawMode) return;
    let cancelled = false;
    editorReady.current = false;
    const container = contentRef.current;
    if (!container) return;
    container.innerHTML = "";

    (async () => {
      const { Editor, rootCtx, defaultValueCtx, editorViewCtx } = await import("@milkdown/kit/core");
      const { commonmark } = await import("@milkdown/kit/preset/commonmark");
      const { gfm } = await import("@milkdown/kit/preset/gfm");
      const { history } = await import("@milkdown/kit/plugin/history");
      const { listener, listenerCtx } = await import("@milkdown/kit/plugin/listener");
      if (cancelled) return;
      viewSliceRef.current = editorViewCtx;
      const editor = Editor.make()
        .config((ctx) => {
          ctx.set(rootCtx, container);
          ctx.set(defaultValueCtx, note.content || "");
          ctx.get(listenerCtx).markdownUpdated((_, md) => {
            if (editorReady.current) {
              lastMdRef.current = md;
              const cur = noteRef.current;
              onChange({ ...cur, content: md });
            }
          });
        })
        .use(commonmark)
        .use(gfm)
        .use(history)
        .use(listener)
        .create();
      const ed = await editor;
      if (cancelled) { void ed.destroy(); return; }
      editorRef.current = ed;
      editorReady.current = true;
    })();

    return () => {
      cancelled = true;
      editorReady.current = false;
      // **必须销毁旧编辑器**：切换笔记 / 切回 WYSIWYG / 远端同步都会重建，
      // 早先这里只清 cancelled、把 destroy 写成了 async IIFE 的返回值（没人用），
      // 每次切换泄漏一个 Editor（history 插件、DOM 监听都跟着留着）。
      const ed = editorRef.current;
      editorRef.current = null;
      if (ed) { try { void Promise.resolve(ed.destroy()).catch(() => {}); } catch { /* 已销毁 */ } }
    };
  }, [note.id, rawMode, onChange, reinitToken]); // re-init when switching notes, toggling raw mode, or a remote body sync

  // ── Remote body sync ──
  // Milkdown is initialized once with `note.content`; it doesn't follow the
  // `note.content` prop. When another GUI edits this note, the server pushes a
  // db_changed → parent reloads the note via note_get → `note.content` changes
  // WITHOUT a local Milkdown edit (lastMdRef unchanged). Bump reinitToken so the
  // WYSIWYG editor re-creates with the new body. Local echoes are skipped.
  useEffect(() => {
    if (note.content === lastMdRef.current) return;
    if (rawMode) {
      // 原始模式里的编辑直接记入基线：切回 WYSIWYG 时 init 本来就会用最新
      // content 重建，不必再经 reinitToken，否则来回切一次建两个编辑器。
      lastMdRef.current = note.content;
      return;
    }
    setReinitToken((k) => k + 1);
    lastMdRef.current = note.content;
  }, [note.content, rawMode]);

  // ── Toolbar actions (Milkdown $Command.run()) ──
  const doInsertTable = useCallback(async () => {
    const gfm = await import("@milkdown/preset-gfm").catch(() => null as any);
    if (!gfm) return;
    (gfm as any).insertTableCommand?.run({ row: tableRows, col: tableCols });
    setShowTablePopover(false);
    getView()?.focus();
  }, [tableRows, tableCols, getView]);

  const toolAction = useCallback(async (action: string) => {
    // 原始模式没有 ProseMirror —— 命令对象已随编辑器销毁，调用会抛
    if (rawMode) return;
    if (action === "table") { setShowTablePopover(true); return; }
    const [cm, gfm] = await Promise.all([
      import("@milkdown/preset-commonmark"),
      import("@milkdown/preset-gfm"),
    ]).catch(() => [null, null] as any);
    if (!cm || !gfm) return;
    try {
      switch (action) {
        case "bold": cm.toggleStrongCommand.run(); break;
        case "italic": cm.toggleEmphasisCommand.run(); break;
        case "code": cm.toggleInlineCodeCommand.run(); break;
        case "strike": (gfm as any).toggleStrikethroughCommand?.run(); break;
        case "h1": cm.wrapInHeadingCommand.run(1); break;
        case "h2": cm.wrapInHeadingCommand.run(2); break;
        case "h3": cm.wrapInHeadingCommand.run(3); break;
        case "ul": cm.wrapInBulletListCommand.run(); break;
        case "ol": cm.wrapInOrderedListCommand.run(); break;
        case "quote": cm.wrapInBlockquoteCommand.run(); break;
        case "codeblock": cm.createCodeBlockCommand.run(); break;
        case "hr": {
          const view = getView();
          if (view) {
            const hrType = view.state.schema.nodes.horizontal_rule;
            if (hrType) view.dispatch(view.state.tr.replaceSelectionWith(hrType.create()));
          }
          break;
        }
        case "link": {
          // 原生 prompt 在 WebView2 里静默失效（恒返回 null）——改走自绘输入弹层
          const view = getView();
          if (view && view.state.selection.empty === false) {
            setLinkUrl("https://");
            setShowLinkPopover(true);
          }
          break;
        }
      }
    } finally {
      // 弹层模式下先把焦点留在弹层输入框
      if (action !== "link") getView()?.focus();
    }
  }, [getView, rawMode]);

  /** 把输入弹层里的链接以 mark 应用到打开弹层时的选区上 */
  const applyLink = useCallback(() => {
    const view = getView();
    const href = linkUrl.trim();
    setShowLinkPopover(false);
    if (!view || !href) return;
    const { from, to, empty } = view.state.selection;
    const linkMark = view.state.schema.marks.link;
    if (!empty && linkMark) {
      view.dispatch(view.state.tr.addMark(from, to, linkMark.create({ href })));
    }
    view.focus();
  }, [getView, linkUrl]);

  // ── 弹层点击外部关闭（溢出菜单 + 表格弹层） ──
  useEffect(() => {
    if (!overflowOpen && !showTablePopover && !showLinkPopover) return;
    const h = (e: MouseEvent) => {
      const el = e.target as HTMLElement;
      const inToolbar = toolbarRef.current?.contains(el);
      const inPop = !!el.closest(".ne-overflow-pop") || !!el.closest(".ne-table-pop") || !!el.closest(".ne-link-pop");
      if (!inToolbar && !inPop) { setOverflowOpen(false); setShowTablePopover(false); setShowLinkPopover(false); }
    };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, [overflowOpen, showTablePopover, showLinkPopover]);

  // ── Scope ──
  const scopeMatches = scopeOptions.filter((s) => s.toLowerCase().includes(scopeDraft.toLowerCase()));
  const scopeCanCreate = scopeDraft.trim().length > 0 && !scopeOptions.includes(scopeDraft.trim());
  const scopeShow = scopeFocused && (scopeMatches.length > 0 || scopeCanCreate);
  const commitScope = (val: string) => {
    const v = val.trim();
    if (!v) return;
    update({ scope: v });
    setScopeDraft(v);
    setScopeFocused(false);
  };

  // ── Portal 坐标 ──
  const scopePos = useAnchored(scopeShow, scopeAnchorRef, { width: 200 });
  const overflowPos = useAnchored(overflowOpen, overflowWrapRef, { align: "right", width: 160 });
  const tablePos = useAnchored(showTablePopover, toolbarRef, { width: 220, gap: 4, offset: 8 });
  const linkPos = useAnchored(showLinkPopover, toolbarRef, { width: 240, gap: 4, offset: 8 });

  // ── Tags ──
  const addTag = () => {
    const tag = tagInput.trim().toLowerCase();
    if (!tag || note.tags.includes(tag)) { setTagInput(""); return; }
    update({ tags: [...note.tags, tag] });
    setTagInput("");
  };
  const removeTag = (tag: string) => update({ tags: note.tags.filter((x) => x !== tag) });

  const selectionMenu = (x: number, y: number, sel: string) => showCtxMenu(x, y, [
    { label: t("notes.sendSelectionToChat"), action: () => windowBus.emit(Events.CHAT_ADD_REFERENCE, { reference: { type: "note", path: note.id, label: sel.slice(0, 60) } }) },
  ]);
  const getSelectionText = () => {
    const view = getView();
    if (view) {
      const { from, to } = view.state.selection;
      const txt = view.state.doc.textBetween(from, to);
      if (txt) return txt;
    }
    return window.getSelection()?.toString() || "";
  };

  return (
    <div className="ne-root">
      <input
        className="ne-title"
        value={note.title}
        onChange={(e) => update({ title: e.target.value })}
        placeholder={t("notes.titlePlaceholder")}
      />

      {/* 元信息：scope + 标签 */}
      <div className="ne-meta">
        <div className="ne-scope" ref={scopeAnchorRef}>
          <input
            className="ne-scope-input"
            value={scopeDraft}
            onFocus={() => setScopeFocused(true)}
            onBlur={() => setScopeFocused(false)}
            onChange={(e) => setScopeDraft(e.target.value)}
            onKeyDown={(e) => {
              // 输入法组词中的回车/退格不是"确认" —— 否则拼音打到一半按回车就把半截拼音
              // 提交成 scope 了（中文输入必现）
              if (e.nativeEvent.isComposing || (e.nativeEvent as KeyboardEvent).keyCode === 229) return;
              if (e.key === "Enter") { e.preventDefault(); commitScope(scopeDraft); }
              if (e.key === "Escape") setScopeFocused(false);
            }}
            placeholder={t("notes.scopePlaceholder")}
            spellCheck={false}
          />
        </div>
        {note.tags.map((tg) => (
          <span key={tg} className="ne-tag">
            {tg}
            <button type="button" className="ne-tag-x" onClick={() => removeTag(tg)} aria-label={t("notes.tagRemove")}><X size={10} /></button>
          </span>
        ))}
        <input
          className="ne-tag-input"
          value={tagInput}
          onChange={(e) => setTagInput(e.target.value)}
          onKeyDown={(e) => {
            // 同 scope：输入法组词的回车不能当作"确认标签"（否则会把拼音加进 tags）
            if (e.nativeEvent.isComposing || (e.nativeEvent as KeyboardEvent).keyCode === 229) return;
            if (e.key === "Enter") addTag();
            if (e.key === "Escape") (e.target as HTMLInputElement).blur();
          }}
          placeholder={t("notes.tagPlaceholder")}
        />
      </div>

      {/* 工具栏 */}
      <div className="ne-toolbar" ref={toolbarRef}>
        {TOOLS.map((tool, i) =>
          tool.sep ? (
            <span key={i} className="ne-sep" />
          ) : (
            <button key={i} type="button" className="ne-tb" title={t("notes." + tool.title)} disabled={rawMode} onClick={() => toolAction(tool.action!)}>
              {tool.icon}
            </button>
          )
        )}
        <span className="ne-tb-spacer" />
        <button type="button" className={"ne-tb ne-mode" + (rawMode ? " on" : "")} title={rawMode ? t("notes.switchWysiwyg") : t("notes.switchMarkdown")} onClick={() => setRawMode(!rawMode)}>MD</button>
        <div className="ne-overflow" ref={overflowWrapRef}>
          <button type="button" className="ne-tb" title="⋯" onClick={() => setOverflowOpen(!overflowOpen)}><MoreHorizontal size={15} /></button>
        </div>
      </div>

      {/* Portal 弹层：scope 联想 / 溢出菜单 / 表格 */}
      {scopeShow && scopePos && createPortal(
        <div className="ne-scope-pop fixed" style={{ left: scopePos.left, top: scopePos.top }} data-od-id="notes-scope-pop">
          {scopeMatches.slice(0, 8).map((s) => (
            <div key={s} className="ne-scope-opt" onMouseDown={(e) => { e.preventDefault(); commitScope(s); }}>{s}</div>
          ))}
          {scopeCanCreate && (
            <div className="ne-scope-opt new" onMouseDown={(e) => { e.preventDefault(); commitScope(scopeDraft); }}>
              {t("notes.scopeNew", { scope: scopeDraft.trim() })}
            </div>
          )}
        </div>,
        document.body
      )}
      {overflowOpen && overflowPos && createPortal(
        <div className="ne-overflow-pop fixed" style={{ left: overflowPos.left, top: overflowPos.top }} data-od-id="notes-overflow-menu">
          {OVERFLOW_TOOLS.map((tool, i) => (
            <div key={i} className="ne-overflow-it" onClick={() => { setOverflowOpen(false); toolAction(tool.action!); }}>
              {tool.icon}<span>{t("notes." + tool.title)}</span>
            </div>
          ))}
        </div>,
        document.body
      )}
      {showTablePopover && tablePos && createPortal(
        <div className="ne-table-pop fixed" style={{ left: tablePos.left, top: tablePos.top }} data-od-id="notes-table-pop">
          <div className="ne-table-row">
            <label>{t("notes.tableCols")}</label>
            <input type="number" min={1} max={10} value={tableCols} onChange={(e) => setTableCols(Math.max(1, parseInt(e.target.value) || 1))} />
            <label>{t("notes.tableRows")}</label>
            <input type="number" min={1} max={20} value={tableRows} onChange={(e) => setTableRows(Math.max(1, parseInt(e.target.value) || 1))} />
          </div>
          <div className="ne-table-acts">
            <button type="button" className="ne-btn-ghost" onClick={() => setShowTablePopover(false)}>{t("notes.cancel")}</button>
            <button type="button" className="ne-btn-primary" onClick={doInsertTable}>{t("notes.tableInsert")}</button>
          </div>
        </div>,
        document.body
      )}
      {showLinkPopover && linkPos && createPortal(
        <div className="ne-link-pop fixed" style={{ left: linkPos.left, top: linkPos.top }} data-od-id="notes-link-pop">
          <div className="ne-link-row">
            <label>{t("notes.linkUrl")}</label>
            <input
              autoFocus
              value={linkUrl}
              onChange={(e) => setLinkUrl(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || (e.nativeEvent as KeyboardEvent).keyCode === 229) return;
                if (e.key === "Enter") { e.preventDefault(); applyLink(); }
                if (e.key === "Escape") setShowLinkPopover(false);
              }}
              spellCheck={false}
            />
          </div>
          <div className="ne-table-acts">
            <button type="button" className="ne-btn-ghost" onClick={() => setShowLinkPopover(false)}>{t("notes.cancel")}</button>
            <button type="button" className="ne-btn-primary" onClick={applyLink}>{t("notes.tableInsert")}</button>
          </div>
        </div>,
        document.body
      )}

      {/* 正文 */}
      {rawMode ? (
        <textarea
          className="ne-raw"
          value={note.content}
          onChange={(e) => update({ content: e.target.value })}
          onContextMenu={(e) => {
            const ta = e.target as HTMLTextAreaElement;
            const sel = ta.value.substring(ta.selectionStart, ta.selectionEnd);
            if (sel) { e.preventDefault(); selectionMenu(e.clientX, e.clientY, sel); }
          }}
          placeholder={t("notes.contentPlaceholder")}
          spellCheck={false}
        />
      ) : (
        <div
          ref={contentRef}
          className="ne-content"
          onContextMenu={(e) => {
            const sel = getSelectionText();
            if (sel) { e.preventDefault(); selectionMenu(e.clientX, e.clientY, sel); }
          }}
        />
      )}

      {/* 关联 */}
      {note.associations.length > 0 && (
        <div className={"ne-assoc" + (assocOpen ? " open" : "")}>
          <div className="ne-assoc-hd" onClick={() => setAssocOpen(!assocOpen)}>
            <span className="ne-assoc-t">{t("notes.assocCount", { count: note.associations.length })}</span>
            <span className="ne-assoc-chev">›</span>
          </div>
          {assocOpen && (
            <div className="ne-assoc-list">
              {note.associations.map((a) => (
                <div key={a.id + a.type} className="ne-assoc-item">
                  <span className="ne-assoc-link" onClick={() => onJump(a.id)}>{a.title}</span>
                  <span className="ne-assoc-type">{t(TYPE_META[a.type] || a.type)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 底部：保存状态 + 删除 */}
      <div className="ne-bottom">
        <button
          type="button"
          className={"ne-save save-" + saveState}
          onClick={() => { if (saveState === "error") onRetrySave(); }}
          title={saveState === "error" ? t("notes.saveFailedRetry") : undefined}
        >
          <span className="ne-save-dot" />
          <span>
            {saveState === "saving" ? t("notes.saving") : saveState === "error" ? t("notes.saveFailedRetry") : t("notes.autoSaved")}
          </span>
        </button>
        <button type="button" className="ne-del" onClick={onDelete}>{t("notes.deleteNote")}</button>
      </div>
    </div>
  );
}
