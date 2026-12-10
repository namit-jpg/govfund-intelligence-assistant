// Maintenance helpers, run only from the Convex CLI or dashboard (`npx convex run admin:clearTable ...`).
import { v } from "convex/values";
import { internalMutation } from "./_generated/server";

const TABLES = [
  "counters",
  "raw_records",
  "normalized_transactions",
  "entities",
  "entity_aliases",
  "entity_relationships",
  "source_audit_logs",
  "fec_query_runs",
  "data_quality_flags",
  "insight_runs",
  "watchlists",
  "watchlist_entities",
  "watchlist_runs",
  "watchlist_run_transactions",
] as const;

/** Deletes up to 2,000 rows of one table per call; returns how many were deleted. Used to reset a dev deployment. */
export const clearTable = internalMutation({
  args: { table: v.union(...TABLES.map((t) => v.literal(t))) },
  handler: async (ctx, { table }) => {
    const rows = await ctx.db.query(table).take(2000);
    for (const row of rows) {
      if (table === "fec_query_runs" && (row as any).result_storage_id) await ctx.storage.delete((row as any).result_storage_id);
      await ctx.db.delete(row._id);
    }
    return rows.length;
  },
});

/**
 * Deletes stored FEC rows whose raw OpenFEC payload is a memo entry (memo_code "X"), which double-count
 * amounts itemized elsewhere. Processes one page per call; pass the returned cursor until isDone.
 */
export const dropMemoRows = internalMutation({
  args: { cursor: v.union(v.string(), v.null()), dryRun: v.boolean() },
  handler: async (ctx, { cursor, dryRun }) => {
    const page = await ctx.db.query("normalized_transactions").paginate({ cursor, numItems: 400 });
    let dropped = 0;
    for (const row of page.page) {
      if (row.source_system !== "FEC" || row.raw_record_id == null) continue;
      const raw = await ctx.db
        .query("raw_records")
        .withIndex("by_num", (q) => q.eq("id", row.raw_record_id as number))
        .unique();
      let memo = false;
      try {
        memo = JSON.parse(raw?.raw_payload_json || "{}").memo_code === "X";
      } catch {
        memo = false;
      }
      if (!memo) continue;
      dropped += 1;
      if (dryRun) continue;
      const flags = await ctx.db
        .query("data_quality_flags")
        .withIndex("by_transaction_flag", (q) => q.eq("transaction_id", row.id))
        .collect();
      for (const f of flags) await ctx.db.delete(f._id);
      if (raw) await ctx.db.delete(raw._id);
      await ctx.db.delete(row._id);
    }
    return { dropped, cursor: page.continueCursor, isDone: page.isDone };
  },
});

/**
 * Deletes one tracker with its entities, runs and linked-record rows (the evidence rows themselves stay).
 * Run from the Convex CLI; repeat until it returns done: true, e.g.
 *   npx convex run admin:deleteWatchlist '{"watchlistId": 4}'
 */
export const deleteWatchlist = internalMutation({
  args: { watchlistId: v.number() },
  handler: async (ctx, { watchlistId }) => {
    const runs = await ctx.db
      .query("watchlist_runs")
      .withIndex("by_watchlist", (q) => q.eq("watchlist_id", watchlistId))
      .collect();
    let budget = 2000;
    for (const run of runs) {
      const links = await ctx.db
        .query("watchlist_run_transactions")
        .withIndex("by_run_txn", (q) => q.eq("watchlist_run_id", run.id))
        .take(budget);
      for (const link of links) await ctx.db.delete(link._id);
      budget -= links.length;
      if (budget <= 0) return { done: false, deleted_links: 2000 };
    }
    for (const run of runs) await ctx.db.delete(run._id);
    const entities = await ctx.db
      .query("watchlist_entities")
      .withIndex("by_watchlist", (q) => q.eq("watchlist_id", watchlistId))
      .collect();
    for (const entity of entities) await ctx.db.delete(entity._id);
    const watchlist = await ctx.db
      .query("watchlists")
      .withIndex("by_num", (q) => q.eq("id", watchlistId))
      .unique();
    if (watchlist) await ctx.db.delete(watchlist._id);
    return { done: true, removed: Boolean(watchlist) };
  },
});
