// Long-running jobs. HTTP actions and the cron schedule call these.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction } from "./_generated/server";
import { generateBrief } from "./lib/ai";
import { IngestError, runFecIngestion } from "./lib/ingest";
import { runWatchlist } from "./lib/tracker";
import { sanitizeFecError } from "./lib/fecClient";

export const ingestFec = internalAction({
  args: { query: v.any() },
  handler: async (ctx, { query }) => {
    await ctx.runMutation(internal.db.cleanupStaleFecRuns, {});
    try {
      const outcome = await runFecIngestion(ctx, query, { operationType: "openfec_schedule_a_ingest", flagBroadQuery: true });
      return {
        ok: true as const,
        result: {
          fec_query_run_id: outcome.fec_query_run_id,
          source_system: "FEC",
          status: outcome.status,
          pages_processed: outcome.pages_processed,
          raw_records_fetched: outcome.raw_records_fetched,
          inserted_count: outcome.inserted_count,
          duplicate_count: outcome.duplicate_count,
          errors: outcome.errors.slice(0, 10),
          audit_log_id: outcome.audit_log_id,
        },
      };
    } catch (error) {
      if (error instanceof IngestError) return { ok: false as const, status: error.status, detail: error.message };
      return { ok: false as const, status: 502, detail: `FEC ingestion failed: ${sanitizeFecError(error)}` };
    }
  },
});

export const runWatchlistNow = internalAction({
  args: { watchlistId: v.number(), runType: v.string(), live: v.boolean() },
  handler: async (ctx, { watchlistId, runType, live }): Promise<{ ok: true; result: Record<string, any> } | { ok: false; status: number; detail: string }> => {
    try {
      return { ok: true as const, result: await runWatchlist(ctx, watchlistId, runType, live) };
    } catch (error) {
      const message = sanitizeFecError(error);
      return { ok: false as const, status: message.includes("was not found") ? 404 : 500, detail: message };
    }
  },
});

/** Replaces the systemd govfund-tracker.timer: refreshes every tracker whose next_run_at is due. */
export const runDueWatchlists = internalAction({
  args: {},
  handler: async (ctx): Promise<Record<string, any>[]> => {
    const ids: number[] = await ctx.runQuery(internal.db.dueWatchlistIds, {});
    const results = [];
    for (const id of ids) {
      try {
        const run = await runWatchlist(ctx, id, "scheduled", true);
        results.push({ watchlist_id: id, status: run.status, matched_count: run.matched_count });
      } catch (error) {
        results.push({ watchlist_id: id, status: "failed", error: sanitizeFecError(error) });
      }
    }
    console.log(JSON.stringify({ ran: results.length, results }));
    return results;
  },
});

export const aiAsk = internalAction({
  args: { question: v.string(), filters: v.any(), insightType: v.string() },
  handler: async (ctx, { question, filters, insightType }): Promise<Record<string, any>> => {
    return await generateBrief(ctx, question, filters || {}, insightType);
  },
});
