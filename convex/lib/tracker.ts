// Port of backend/services/tracker_service.py
import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import { sanitizeFecError } from "./fecClient";
import type { Filters, WatchlistEntityClause } from "./filters";
import { runFecIngestion } from "./ingest";
import { buildMatchExplanation, matchTransactionToWatchlist, WatchlistPayload } from "./matcher";
import { serializeTransaction } from "./records";
import { scanTransactions, transactionsByIds } from "./scan";

type Ctx = Pick<ActionCtx, "runQuery" | "runMutation" | "storage">;
export type Watchlist = {
  id: number;
  name: string;
  date_from: string | null;
  date_to: string | null;
  min_amount: number | null;
  cycle: string | null;
  max_records: number;
  filters: Record<string, any>;
  entities: Array<{ id: number; entity_name: string; entity_type: string; notes: Record<string, any> }>;
  latest_run: Record<string, any> | null;
  [key: string]: any;
};

export async function getWatchlist(ctx: Pick<ActionCtx, "runQuery">, id: number): Promise<Watchlist | null> {
  return (await ctx.runQuery(internal.db.getWatchlist, { id })) as Watchlist | null;
}

export function watchlistPayload(watchlist: Watchlist): WatchlistPayload {
  return {
    id: watchlist.id,
    name: watchlist.name,
    entities: watchlist.entities.map((e) => ({ entity_name: e.entity_name, entity_type: e.entity_type, ...e.notes })),
  };
}

function entityClauses(watchlist: Watchlist): WatchlistEntityClause[] {
  return watchlist.entities.map((e) => ({
    entity_name: e.entity_name,
    entity_type: e.entity_type,
    committee_id: e.notes?.committee_id ?? null,
    candidate_id: e.notes?.candidate_id ?? null,
    state: e.notes?.state ?? null,
  }));
}

export function baseWatchlistFilters(watchlist: Watchlist): Filters {
  const f = watchlist.filters || {};
  return {
    // Trackers cover every source (FEC and Texas Ethics imports) unless their filters name one.
    source_system: f.source_system || null,
    min_date: watchlist.date_from || f.date_from || f.min_date || null,
    max_date: watchlist.date_to || f.date_to || f.max_date || null,
    min_amount: watchlist.min_amount ?? f.min_amount ?? null,
    cycle: watchlist.cycle || f.cycle || null,
    state: f.state || f.contributor_state || null,
  };
}

export function watchlistFilters(watchlist: Watchlist, extra?: Filters): Filters {
  return { ...baseWatchlistFilters(watchlist), ...(extra || {}), watchlist_entities: entityClauses(watchlist) };
}

/** Per-query record cap for `slice_by_cycle` entities. */
const SLICE_CAP = 5000;

function fecQueriesForWatchlist(watchlist: Watchlist) {
  const base = baseWatchlistFilters(watchlist);
  const entities = watchlist.entities;
  const maxRecords = Math.max(1, Math.min(Number(watchlist.max_records || 250), 5000));
  const perEntity = Math.max(25, Math.min(2500, Math.floor(maxRecords / Math.max(1, entities.length))));
  const queries: Record<string, any>[] = [];
  for (const entity of entities) {
    const notes = entity.notes || {};
    const type = (entity.entity_type || "").toUpperCase();
    const query: Record<string, any> = {};
    const extra: Record<string, any>[] = [];
    for (const [k, v] of Object.entries(base)) if (v !== null && v !== undefined && v !== "" && v !== "All") query[k === "state" ? "contributor_state" : k] = v;
    query.max_records = perEntity;
    query.per_page = 100;
    if (base.cycle) query.two_year_transaction_period = String(base.cycle);
    if (["EMPLOYER_SIGNAL", "COMPANY_SIGNAL", "BUSINESS"].includes(type)) query.contributor_employer = entity.entity_name;
    else if (notes.committee_id || /^C\d{8}$/i.test(entity.entity_name.trim())) {
      const committeeId = notes.committee_id || entity.entity_name.trim();
      query.committee_id = committeeId;
      // Entity-level state (e.g. Texas donors to the national PAC) overrides the tracker-wide filter.
      if (notes.state) query.contributor_state = String(notes.state).toUpperCase();
      if (notes.track_giving) {
        // The PAC's own contributions to candidates and other committees: reported by the recipients,
        // with the PAC as contributor. Its address is not the tracker's state, so no state filter here.
        const { contributor_state, committee_id, ...rest } = query;
        void contributor_state;
        void committee_id;
        extra.push({ ...rest, contributor_id: committeeId });
      }
    }
    else if (notes.candidate_id || /^[HSP]\d[A-Z0-9]{7}$/i.test(entity.entity_name.trim())) query.candidate_id = notes.candidate_id || entity.entity_name.trim();
    else continue;
    for (const variant of [query, ...extra]) {
      if (notes.slice_by_cycle && !base.cycle) {
        // OpenFEC returns newest records first, so one capped query only reaches the latest year or two.
        // One query per two-year period gives every period its own, larger cap (the national PAC has
        // roughly 4,600 itemized receipts per cycle).
        const year = new Date().getUTCFullYear();
        const from = Number(String(base.min_date || "").slice(0, 4)) || year - 3;
        for (let period = from % 2 === 0 ? from : from + 1; period <= year + (year % 2); period += 2) {
          queries.push({ ...variant, max_records: SLICE_CAP, two_year_transaction_period: String(period) });
        }
      } else queries.push(variant);
    }
  }
  return queries;
}

/** Rows linked to the latest tracker run; falls back to a live filter if the tracker never ran. */
export async function linkedWatchlistTransactions(ctx: Pick<ActionCtx, "runQuery">, watchlist: Watchlist, limit = 20_000) {
  const ids = await ctx.runQuery(internal.db.latestRunTransactionIds, { watchlistId: watchlist.id, limit });
  if (ids === null) return await scanTransactions(ctx, watchlistFilters(watchlist), limit);
  if (!ids.length) return [];
  return await transactionsByIds(ctx, ids);
}

export function matchedTransactionPayload(watchlist: Watchlist, rows: Record<string, any>[]) {
  const payload = watchlistPayload(watchlist);
  return rows.map((row) => {
    const item = serializeTransaction(row);
    const match = matchTransactionToWatchlist(item, payload);
    return {
      ...item,
      matched_entity_name: match.matched_entity_name,
      matched_entity_type: match.matched_entity_type,
      matched_on_field: match.matched_on_field,
      match_confidence_score: Math.round(match.match_confidence * 10) / 10,
      confidence_label: match.confidence_label,
      match_explanation: buildMatchExplanation(match, watchlist.name),
    };
  });
}

async function linkMatchingTransactions(ctx: Ctx, watchlist: Watchlist, runId: number) {
  const rows = await scanTransactions(ctx, watchlistFilters(watchlist), 20_000);
  const payload = watchlistPayload(watchlist);
  const links = [];
  for (const row of rows) {
    const match = matchTransactionToWatchlist(row, payload);
    if (!match.matched_entity_name) continue;
    links.push({
      normalized_transaction_id: row.id as number,
      matched_entity_name: match.matched_entity_name,
      matched_entity_type: match.matched_entity_type,
      matched_on_field: match.matched_on_field,
      match_confidence: match.match_confidence,
      match_reason: match.match_reason,
    });
  }
  let count = 0;
  for (let i = 0; i < links.length; i += 500) {
    count += await ctx.runMutation(internal.db.linkRunTransactions, { runId, watchlistId: watchlist.id, links: links.slice(i, i + 500) });
  }
  return count;
}

export async function runWatchlist(ctx: Ctx, watchlistId: number, runType = "manual", live = true, existingRunId?: number): Promise<Record<string, any>> {
  const watchlist = await getWatchlist(ctx, watchlistId);
  if (!watchlist) throw new Error(`Watchlist ${watchlistId} was not found.`);
  const runId: number = existingRunId ?? (await ctx.runMutation(internal.db.createWatchlistRun, { watchlistId, runType }));
  const auditIds: number[] = [];
  const fecRunIds: number[] = [];
  const errors: string[] = [];
  const totals = { pages: 0, raw: 0, inserted: 0, duplicates: 0 };
  try {
    if (live && process.env.FEC_API_KEY) {
      for (const query of fecQueriesForWatchlist(watchlist)) {
        try {
          const outcome = await runFecIngestion(ctx, query, {
            operationType: "watchlist_fec_ingest",
            auditQuery: { watchlist_id: watchlist.id, ...query },
          });
          auditIds.push(outcome.audit_log_id);
          fecRunIds.push(outcome.fec_query_run_id);
          totals.pages += outcome.pages_processed;
          totals.raw += outcome.raw_records_fetched;
          totals.inserted += outcome.inserted_count;
          totals.duplicates += outcome.duplicate_count;
          errors.push(...outcome.errors);
        } catch (error) {
          errors.push(sanitizeFecError(error));
        }
      }
    } else if (live) {
      errors.push("FEC_API_KEY is missing; tracker used local records only.");
    }
    const matched = await linkMatchingTransactions(ctx, watchlist, runId);
    return await ctx.runMutation(internal.db.finishWatchlistRun, {
      runId,
      status: errors.length ? "partial" : "completed",
      pages_processed: totals.pages,
      raw_records_fetched: totals.raw,
      inserted_count: totals.inserted,
      duplicate_count: totals.duplicates,
      matched_count: matched,
      audit_log_ids_json: JSON.stringify(auditIds),
      fec_query_run_ids_json: JSON.stringify(fecRunIds),
      error_message: errors.length ? errors.slice(0, 5).join("; ") : null,
    });
  } catch (error) {
    await ctx.runMutation(internal.db.finishWatchlistRun, { runId, status: "failed", error_message: sanitizeFecError(error) });
    throw error;
  }
}
