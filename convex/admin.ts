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
