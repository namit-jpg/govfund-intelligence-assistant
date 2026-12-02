// Helpers shared by actions and HTTP actions: stream transactions out of the database page by page.
import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import type { Filters } from "./filters";
import type { Meta } from "./analytics";

type RunQueryCtx = Pick<ActionCtx, "runQuery">;

const PAGE_SIZE = 1000;

/**
 * Returns rows matching `filters`, ordered by transaction_date desc (nulls last),
 * stopping once `limit` matches are collected. Mirrors get_filtered_rows().
 */
export async function scanTransactions(ctx: RunQueryCtx, filters: Filters | null, limit = 100_000): Promise<Record<string, any>[]> {
  const rows: Record<string, any>[] = [];
  let cursor: string | null = null;
  for (;;) {
    const result: { page: Record<string, any>[]; continueCursor: string; isDone: boolean } = await ctx.runQuery(
      internal.db.pageTransactions,
      { cursor, numItems: PAGE_SIZE, filters: filters ?? null },
    );
    for (const row of result.page) {
      rows.push(row);
      if (rows.length >= limit) return sortRows(rows);
    }
    if (result.isDone) break;
    cursor = result.continueCursor;
  }
  return sortRows(rows);
}

function sortRows(rows: Record<string, any>[]) {
  // The index orders by date; break ties by id desc like the SQL version.
  return rows.sort((a, b) => {
    if (a.transaction_date !== b.transaction_date) {
      if (!a.transaction_date) return 1;
      if (!b.transaction_date) return -1;
      return a.transaction_date < b.transaction_date ? 1 : -1;
    }
    return (b.id || 0) - (a.id || 0);
  });
}

export async function loadMeta(ctx: RunQueryCtx): Promise<Meta> {
  return await ctx.runQuery(internal.db.meta, {});
}

export async function transactionsByIds(ctx: RunQueryCtx, ids: number[]) {
  const out: Record<string, any>[] = [];
  for (let i = 0; i < ids.length; i += 500) {
    out.push(...(await ctx.runQuery(internal.db.transactionsByIds, { ids: ids.slice(i, i + 500) })));
  }
  return sortRows(out);
}
