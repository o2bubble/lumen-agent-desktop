// 给 TS 侧的类型声明（实现见 page-mode.cjs，测试见 page-mode.test.mjs）

export type PageMode = "local" | "paged";

export function canOfferPaging(sql: string | null | undefined): boolean;

export function shouldShowTruncationBanner(
  result: { truncated?: boolean } | null | undefined,
  mode: PageMode,
): boolean;

export function pagedSortWarning(
  mode: PageMode,
  sort: { column: string; dir: "asc" | "desc" }[] | null | undefined,
): string | null;

export function pagedModeNotice(mode: PageMode): string;

export const SEMANTIC_DIFFERENCES: readonly string[];

export function chartBlockedReason(mode: PageMode): string | null;
export function exportBlockedReason(mode: PageMode): string | null;
