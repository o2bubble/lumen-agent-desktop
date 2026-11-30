/** 连接类型 → 编辑器方言。与服务端 dialectOf 同一套归类（两边各有一处是必要的：
 *  前端要决定「选不选库」「要不要高亮」，服务端要知道「拼哪套 SQL」）。
 *
 *  未知类型返回 null —— **绝不默认成 mysql**，否则会给一个 Oracle 连接拼 MySQL SQL。 */
export type Dialect = "mysql" | "pg" | "sqlite" | null;

export function dialectOf(dbType: string | undefined | null): Dialect {
  if (!dbType) return null;
  const t = dbType.toLowerCase();
  if (["mysql", "mariadb", "tidb", "oceanbase"].some((x) => t.includes(x))) return "mysql";
  if (["postgres", "opengauss", "gaussdb", "cockroach"].some((x) => t.includes(x))) return "pg";
  if (t.includes("sqlite")) return "sqlite";
  return null;
}

/** 这类连接必须选库才能比（空库名会匹配空 schema，静默得到空差异）。 */
export function requiresDatabase(dbType: string | undefined | null): boolean {
  const d = dialectOf(dbType);
  return d === "mysql" || d === "pg";
}
