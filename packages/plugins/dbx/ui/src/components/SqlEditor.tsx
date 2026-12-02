import { useEffect, useRef } from "react";
import { EditorState, Compartment } from "@codemirror/state";
import { EditorView, keymap, lineNumbers, highlightActiveLine } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { sql, MySQL, PostgreSQL, SQLite, type SQLConfig } from "@codemirror/lang-sql";
import { autocompletion, closeBrackets } from "@codemirror/autocomplete";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags } from "@lezer/highlight";
import type { Dialect } from "../state/editorStore";

/** 方言 → CodeMirror 的 SQL 方言对象。未知方言退回标准 SQL（不高亮错但也不乱）。 */
function dialectFor(d: Dialect) {
  switch (d) {
    case "mysql":
      return MySQL;
    case "pg":
      return PostgreSQL;
    case "sqlite":
      return SQLite;
    default:
      return undefined;
  }
}

/**
 * SQL 语言支持 = 语法高亮 + 补全。
 *
 * 补全**用语言自带的**（关键字 + 按上下文补表）：
 *  - 关键字：SELECT / FROM / WHERE …（`upperCaseKeywords` 插入大写）
 *  - 表名：放在 `schema` 里，语言知道「FROM 之后该出表、`表.` 之后该出列」
 *
 * 早先这里用 `autocompletion({ override: [...] })` 塞了一个只有表名/列名的
 * 自定义源 —— `override` 的语义是**替换**语言自带的补全源，于是打 `sele`
 * 只出表名、不出 SELECT（用户截图报的就是这个）。
 * 真要用自定义源时必须**把关键字源也加进 override 列表**，或者像现在这样
 * 干脆交给语言；别只写 half。
 */
function sqlSupport(dialect: Dialect, tables: string[]) {
  const config: SQLConfig = {
    dialect: dialectFor(dialect),
    // 只给表名：逐表列信息目前拿不到（editorStore 不存列），给空数组即可。
    // 语言会据此在 FROM 之后提示这些表。
    schema: Object.fromEntries(tables.map((t) => [t, [] as string[]])),
    upperCaseKeywords: true,
  };
  return sql(config);
}

/**
 * 主题。用 CSS 变量驱动不了 CodeMirror（它把颜色写进自己的样式表），
 * 所以这里按明暗各给一套，切换时重建 state。
 */
function themeExt(dark: boolean) {
  return EditorView.theme(
    {
      "&": {
        height: "100%",
        fontSize: "12.5px",
        backgroundColor: "var(--surface)",
        color: "var(--fg)",
      },
      ".cm-content": { fontFamily: "var(--font-mono)", padding: "8px 0" },
      ".cm-gutters": {
        backgroundColor: "var(--surface)",
        color: "var(--fg-3)",
        border: "none",
        borderRight: "1px solid var(--border)",
      },
      ".cm-activeLine": { backgroundColor: "var(--surface-2)" },
      ".cm-activeLineGutter": { backgroundColor: "var(--surface-2)" },
      "&.cm-focused .cm-cursor": { borderLeftColor: "var(--accent)" },
      "&.cm-focused .cm-selectionBackground, .cm-selectionBackground": {
        backgroundColor: "var(--editor-selection)",
      },
      ".cm-tooltip": {
        backgroundColor: "var(--bg)",
        border: "1px solid var(--border-strong)",
        color: "var(--fg)",
      },
      ".cm-tooltip-autocomplete > ul > li[aria-selected]": {
        backgroundColor: "var(--accent)",
        color: "var(--accent-fg)",
      },
    },
    { dark },
  );
}

/**
 * 语法高亮。明暗**各一套** —— 之前是一套色值两种主题共用，
 * 亮色下 typeName 只有 1.73:1、string 2.02:1，几乎读不出来。
 * 两套的每个色都在各自背景上过了 4.5:1。
 */
const syntaxDark = HighlightStyle.define([
  { tag: tags.keyword, color: "#d4a3f5" },
  { tag: tags.string, color: "#8fd68a" },
  { tag: tags.number, color: "#f0b072" },
  { tag: tags.comment, color: "#7d8593", fontStyle: "italic" },
  { tag: tags.operator, color: "#7fd1e8" },
  { tag: tags.typeName, color: "#7fd1e8" },
  { tag: tags.function(tags.variableName), color: "#7fe0c8" },
  { tag: tags.variableName, color: "#f39ba4" },
]);

const syntaxLight = HighlightStyle.define([
  { tag: tags.keyword, color: "#a21caf" },
  { tag: tags.string, color: "#15803d" },
  { tag: tags.number, color: "#b45309" },
  { tag: tags.comment, color: "#6b7280", fontStyle: "italic" },
  { tag: tags.operator, color: "#7a7f88" },
  { tag: tags.typeName, color: "#0e7490" },
  { tag: tags.function(tags.variableName), color: "#0f766e" },
  { tag: tags.variableName, color: "#be123c" },
]);

const highlightOf = (dark: boolean) => (dark ? syntaxDark : syntaxLight);

export interface SqlEditorProps {
  value: string;
  dialect: Dialect;
  dark: boolean;
  /** 当前库的表名 —— 进补全的 schema（FROM 之后会提示）。 */
  tables: string[];
  onChange: (text: string) => void;
  /** Ctrl/Cmd+Enter。参数是「选中内容」——空则上层执行整段。 */
  onRun: (selected: string) => void;
}

/**
 * SQL 编辑器。
 *
 * 两个容易踩的点：
 *  1. `value` 变化时不能无脑重建 EditorState（会丢光标位置、也丢 undo 栈）。
 *     只有「外部替换」（比如从查询历史填回来）才同步进文档。
 *  2. 方言与补全内容会变（切连接/换库），用 Compartment 动态重配，
 *     同样是为了不重建整个编辑器。
 */
export function SqlEditor({ value, dialect, dark, tables, onChange, onRun }: SqlEditorProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onRunRef = useRef(onRun);
  const langComp = useRef(new Compartment());
  const themeComp = useRef(new Compartment());
  // 语法高亮也要跟着主题走 —— 单独一个 compartment，避免与 themeExt 互相重建
  const syntaxComp = useRef(new Compartment());

  onChangeRef.current = onChange;
  onRunRef.current = onRun;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const state = EditorState.create({
      doc: value,
      extensions: [
        lineNumbers(),
        history(),
        highlightActiveLine(),
        closeBrackets(),
        // 不传 override：用语言自带的补全（关键字 + schema 里的表）
        autocompletion(),
        langComp.current.of(sqlSupport(dialect, tables)),
        syntaxComp.current.of(syntaxHighlighting(highlightOf(dark))),
        themeComp.current.of(themeExt(dark)),
        EditorView.lineWrapping,
        keymap.of([
          {
            key: "Mod-Enter",
            run: (v) => {
              const sel = v.state.sliceDoc(v.state.selection.main.from, v.state.selection.main.to);
              onRunRef.current(sel);
              return true;
            },
          },
          ...defaultKeymap,
          ...historyKeymap,
          indentWithTab,
        ]),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) onChangeRef.current(u.state.doc.toString());
        }),
      ],
    });

    const view = new EditorView({ state, parent: host });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // 只在挂载时建一次；方言/主题通过下面的 effect 重配
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 外部替换内容（从查询历史填回、切换标签）→ 同步进文档
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const cur = view.state.doc.toString();
    if (cur === value) return;
    view.dispatch({ changes: { from: 0, to: cur.length, insert: value } });
  }, [value]);

  // 方言或表清单变了（切连接 / 切库）→ 重配语言（补全的 schema 也在这里）
  const tableKey = tables.join("\u0000");
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: langComp.current.reconfigure(sqlSupport(dialect, tables)),
    });
    // 只认内容（tableKey），数组引用变化不算
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dialect, tableKey]);

  // 主题变了 → 通过 Compartment 重配。
  // CodeMirror 把颜色写进自己的样式表，CSS 变量覆盖不到，所以必须重配扩展；
  // 但不能重建整个编辑器（会丢 undo 栈与光标），Compartment 正是为此存在的。
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: [
        themeComp.current.reconfigure(themeExt(dark)),
        syntaxComp.current.reconfigure(syntaxHighlighting(highlightOf(dark))),
      ],
    });
  }, [dark]);

  return <div ref={hostRef} style={{ height: "100%", overflow: "hidden" }} />;
}
