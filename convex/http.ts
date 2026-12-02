// The REST API of the original FastAPI backend, served as Convex HTTP actions at the same paths.
import { httpRouter } from "convex/server";
import { registerStaticRoutes } from "@convex-dev/static-hosting";
import { components, internal } from "./_generated/api";
import { ActionCtx, httpAction } from "./_generated/server";
import { Id } from "./_generated/dataModel";
import * as A from "./lib/analytics";
import { aiStatus } from "./lib/ai";
import { buildFecRequestParams, redactQuery } from "./lib/fecClient";
import { matchTransactionToWatchlist, buildMatchExplanation } from "./lib/matcher";
import { parseJson, serializeTransaction, TRANSACTION_LIST_FIELDS, serialize } from "./lib/records";
import { loadMeta, scanTransactions, transactionsByIds } from "./lib/scan";
import { toCsv } from "./lib/tables";
import { getWatchlist, linkedWatchlistTransactions, matchedTransactionPayload, watchlistFilters, watchlistPayload } from "./lib/tracker";

const http = httpRouter();
const COMPACT_FEC_RECORD_LIMIT = 500;

// ------------------------------------------------------------------ helpers

class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

type Handler = (ctx: ActionCtx, request: Request, url: URL, params: string[]) => Promise<Response | unknown>;

function wrap(handler: Handler, params: (url: URL) => string[] = () => []) {
  return httpAction(async (ctx, request) => {
    const url = new URL(request.url);
    try {
      const result = await handler(ctx, request, url, params(url));
      return result instanceof Response ? result : json(result);
    } catch (error) {
      if (error instanceof HttpError) return json({ detail: error.message }, error.status);
      console.error(error);
      return json({ detail: `Internal error: ${(error as Error).message}` }, 500);
    }
  });
}

const qs = (url: URL, key: string) => {
  const value = url.searchParams.get(key);
  return value === null || value === "" ? null : value;
};
const qInt = (url: URL, key: string, fallback: number) => {
  const value = qs(url, key);
  if (value === null) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n)) throw new HttpError(422, `Query parameter ${key} must be an integer.`);
  return n;
};
const qFloat = (url: URL, key: string) => {
  const value = qs(url, key);
  if (value === null) return null;
  const n = Number(value);
  if (!Number.isFinite(n)) throw new HttpError(422, `Query parameter ${key} must be a number.`);
  return n;
};
const qBool = (url: URL, key: string, fallback: boolean) => {
  const value = qs(url, key);
  if (value === null) return fallback;
  return ["1", "true", "yes", "on"].includes(value.toLowerCase());
};
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(n, hi));

function pick(url: URL, keys: string[], numeric: string[] = []) {
  const out: Record<string, any> = {};
  for (const key of keys) out[key] = numeric.includes(key) ? qFloat(url, key) : qs(url, key);
  return out;
}

async function body(request: Request): Promise<Record<string, any>> {
  try {
    return (await request.json()) ?? {};
  } catch {
    throw new HttpError(422, "Request body must be valid JSON.");
  }
}

function fileResponse(blob: Blob | string, filename: string, type: string) {
  return new Response(blob, {
    status: 200,
    // Exports are generated per request. URLs ending in .xlsx would otherwise be cached at the CDN edge.
    headers: { "Content-Type": type, "Content-Disposition": `attachment; filename=${filename}`, "Cache-Control": "no-store" },
  });
}

const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

async function xlsxResponse(ctx: ActionCtx, args: { kind: "transactions" | "watchlist" | "full" | "fecRun"; filters?: any; id?: number }, filename: string) {
  const storageId: Id<"_storage"> | null = await ctx.runAction(internal.files.buildXlsx, args);
  if (!storageId) throw new HttpError(404, "FEC query run not found.");
  const blob = await ctx.storage.get(storageId);
  await ctx.storage.delete(storageId);
  if (!blob) throw new HttpError(500, "Export file could not be read back.");
  return fileResponse(new Blob([await blob.arrayBuffer()], { type: XLSX_TYPE }), filename, XLSX_TYPE);
}

function route(method: "GET" | "POST", path: string, handler: Handler) {
  http.route({ path, method, handler: wrap(handler) });
}

/** Routes with path parameters: register a prefix and match the rest with a regex. */
function prefixRoutes(method: "GET" | "POST", prefix: string, table: Array<[RegExp, Handler]>) {
  http.route({
    pathPrefix: prefix,
    method,
    handler: wrap(async (ctx, request, url) => {
      const rest = url.pathname.slice(prefix.length);
      for (const [pattern, handler] of table) {
        const match = rest.match(pattern);
        if (match) return await handler(ctx, request, url, match.slice(1));
      }
      throw new HttpError(404, "Not Found");
    }),
  });
}

// ------------------------------------------------------------------ health

route("GET", "/health", async () => ({ status: "ok" }));

route("GET", "/health/fec-data", async () => {
  const key = process.env.FEC_API_KEY;
  if (!key) return { status: "not_configured", message: "FEC_API_KEY is not configured." };
  try {
    const params = new URLSearchParams({
      api_key: key,
      per_page: "3",
      sort: "-contribution_receipt_date",
      contributor_employer: "Fluor",
      two_year_transaction_period: "2024",
    });
    const started = Date.now();
    const r = await fetch(`https://api.open.fec.gov/v1/schedules/schedule_a/?${params}`);
    if (!r.ok) return { status: r.status, record_count: 0, message: "OpenFEC health probe failed." };
    const data = await r.json();
    return { status: r.status, latency_ms: Date.now() - started, record_count: (data.results || []).length };
  } catch (error) {
    return { status: "error", message: (error as Error).name };
  }
});

http.route({
  path: "/app",
  method: "GET",
  handler: httpAction(async () => new Response(null, { status: 307, headers: { Location: "/" } })),
});
http.route({
  pathPrefix: "/app/",
  method: "GET",
  handler: httpAction(async (_ctx, request) => {
    const url = new URL(request.url);
    const rest = url.pathname.slice("/app".length) || "/";
    return new Response(null, { status: 307, headers: { Location: rest + url.search } });
  }),
});

// ------------------------------------------------------------------ ingestion

route("GET", "/ingestion/config", async () => {
  const fec = Boolean(process.env.FEC_API_KEY);
  const ai = Boolean(process.env.ANTHROPIC_API_KEY);
  return {
    fec: {
      mode: "api",
      enabled: fec,
      supports_live_refresh: fec,
      status_message: fec ? "OpenFEC API ingestion is configured." : "FEC_API_KEY is missing. Add it to the Convex environment to enable OpenFEC ingestion.",
    },
    texas: {
      mode: "file_import",
      enabled: true,
      supports_live_refresh: false,
      status_message: "TEC ingestion is available through official CSV/XLSX imports.",
      requires_watchlist: false,
    },
    ai: {
      enabled: ai,
      status_message: ai ? "Claude-backed briefing is configured." : "AI is not configured. Add ANTHROPIC_API_KEY to enable AI briefing.",
    },
  };
});

const FEC_REQUEST_FIELDS = [
  "contributor_name",
  "contributor_employer",
  "contributor_state",
  "contributor_city",
  "committee_id",
  "candidate_id",
  "min_date",
  "max_date",
  "min_amount",
  "max_amount",
  "two_year_transaction_period",
  "cycle",
  "per_page",
  "max_records",
];

route("POST", "/ingestion/fec", async (ctx, request) => {
  const raw = await body(request);
  const query: Record<string, any> = { per_page: 100, max_records: 5000 };
  for (const key of FEC_REQUEST_FIELDS) if (raw[key] !== undefined && raw[key] !== null) query[key] = raw[key];
  for (const key of ["min_amount", "max_amount"]) if (query[key] !== undefined) query[key] = Number(query[key]);
  for (const key of ["per_page", "max_records"]) query[key] = Math.trunc(Number(query[key]));
  try {
    redactQuery(buildFecRequestParams(query));
  } catch (error) {
    throw new HttpError(422, (error as Error).message);
  }
  const outcome = await ctx.runAction(internal.jobs.ingestFec, { query });
  if (!outcome.ok) throw new HttpError(outcome.status, outcome.detail);
  return outcome.result;
});

function fecRunSummary(run: Record<string, any>) {
  const query = parseJson<Record<string, any>>(run.query_json, {});
  const parts: string[] = [];
  for (const [field, label] of [
    ["contributor_name", "contributor"],
    ["contributor_employer", "employer"],
    ["contributor_state", "state"],
    ["contributor_city", "city"],
    ["committee_id", "committee"],
    ["candidate_id", "candidate"],
    ["two_year_transaction_period", "cycle"],
  ]) {
    if (query[field]) parts.push(`${label}: ${query[field]}`);
  }
  return {
    id: run.id,
    audit_log_id: run.audit_log_id,
    status: run.status,
    pages_processed: run.pages_processed,
    raw_records_fetched: run.raw_records_fetched,
    inserted_count: run.inserted_count,
    duplicate_count: run.duplicate_count,
    error_message: run.error_message,
    started_at: run.started_at,
    completed_at: run.completed_at,
    query_summary: parts.length ? parts.join(" | ") : "Broad FEC query",
  };
}

route("GET", "/ingestion/fec-runs", async (ctx, _req, url) => {
  await ctx.runMutation(internal.db.cleanupStaleFecRuns, {});
  const runs = await ctx.runQuery(internal.db.listFecRuns, { limit: clamp(qInt(url, "limit", 25), 1, 50) });
  return runs.map(fecRunSummary);
});

route("POST", "/ingestion/fec/cleanup-stale", async (ctx) => ({
  stale_runs_marked: await ctx.runMutation(internal.db.cleanupStaleFecRuns, {}),
}));

async function loadRun(ctx: ActionCtx, id: string) {
  const run = await ctx.runQuery(internal.db.getFecRun, { id: Number(id) });
  if (!run) throw new HttpError(404, "FEC query run not found.");
  return run;
}

async function loadRunResult(ctx: ActionCtx, run: Record<string, any>) {
  if (!run.result_storage_id) return {};
  const blob = await ctx.storage.get(run.result_storage_id);
  return blob ? parseJson<Record<string, any>>(await blob.text(), {}) : {};
}

const COMPACT_FIELDS = [
  "id",
  "source_system",
  "source_record_id",
  "transaction_id",
  "transaction_type",
  "transaction_date",
  "amount",
  "contributor_name",
  "contributor_employer",
  "contributor_city",
  "contributor_state",
  "recipient_name",
  "committee_name",
  "candidate_name",
  "party",
  "office",
  "district",
  "cycle",
  "topic_tags_json",
];

prefixRoutes("GET", "/ingestion/fec-runs/", [
  [
    /^(\d+)$/,
    async (ctx, _req, url, [id]) => {
      const run = await loadRun(ctx, id);
      const payload: Record<string, any> = fecRunSummary(run);
      for (const field of ["query_json", "request_metadata_json", "normalized_transaction_ids_json"]) {
        if (run[field]) payload[field.replace("_json", "")] = parseJson(run[field], run[field]);
      }
      const ids = parseJson<number[]>(run.normalized_transaction_ids_json, []).filter(Boolean);
      if (ids.length) {
        const rows = await transactionsByIds(ctx, ids);
        payload.records = rows.slice(0, COMPACT_FEC_RECORD_LIMIT).map((row) => serialize(row, COMPACT_FIELDS));
      } else {
        const result = await loadRunResult(ctx, run);
        payload.records = (result.records || []).slice(0, COMPACT_FEC_RECORD_LIMIT);
      }
      payload.records_limited_to = COMPACT_FEC_RECORD_LIMIT;
      if (qBool(url, "include_result", false)) payload.result = await loadRunResult(ctx, run);
      return payload;
    },
  ],
  [
    /^(\d+)\/json$/,
    async (ctx, _req, _url, [id]) => {
      const run = await loadRun(ctx, id);
      return await loadRunResult(ctx, run);
    },
  ],
  [
    /^(\d+)\/xlsx$/,
    async (ctx, _req, _url, [id]) => {
      await loadRun(ctx, id);
      return await xlsxResponse(ctx, { kind: "fecRun", id: Number(id) }, `fec_snapshot_${id}.xlsx`);
    },
  ],
]);

async function uploadedFile(ctx: ActionCtx, request: Request) {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    throw new HttpError(422, "Expected a multipart/form-data upload with a 'file' field.");
  }
  const file = form.get("file");
  if (!file || typeof file === "string") throw new HttpError(422, "Expected a multipart/form-data upload with a 'file' field.");
  const storageId = await ctx.storage.store(file);
  return { storageId, filename: (file as File).name || "upload.csv", form };
}

route("POST", "/ingestion/tec-preview", async (ctx, request) => {
  const { storageId, filename } = await uploadedFile(ctx, request);
  const outcome = await ctx.runAction(internal.files.tecPreview, { storageId, filename });
  if (!outcome.ok) throw new HttpError(400, outcome.detail);
  return outcome.result;
});

route("POST", "/ingestion/tec-file", async (ctx, request) => {
  const { storageId, filename, form } = await uploadedFile(ctx, request);
  const mappingJson = form.get("mapping_json");
  let mapping = null;
  if (typeof mappingJson === "string" && mappingJson) {
    try {
      mapping = JSON.parse(mappingJson);
    } catch {
      await ctx.storage.delete(storageId);
      throw new HttpError(400, "Manual TEC mapping was not valid JSON.");
    }
  }
  const outcome = await ctx.runAction(internal.files.tecImport, { storageId, filename, mapping });
  if (!outcome.ok) throw new HttpError(400, outcome.detail);
  return outcome.result;
});

route("GET", "/ingestion/audit-logs", async (ctx, _req, url) =>
  ctx.runQuery(internal.db.listAuditLogs, { limit: clamp(qInt(url, "limit", 50), 1, 5000) }),
);

route("GET", "/ingestion/data-quality-flags", async (ctx, _req, url) =>
  ctx.runQuery(internal.db.listQualityFlags, { limit: clamp(qInt(url, "limit", 250), 1, 5000) }),
);

// ------------------------------------------------------------------ watchlists

route("POST", "/watchlists", async (ctx, request) => {
  const payload = await body(request);
  if (!payload.name || typeof payload.name !== "string") throw new HttpError(422, "Field 'name' is required.");
  return await ctx.runMutation(internal.db.createWatchlist, {
    payload: {
      name: payload.name,
      description: payload.description ?? null,
      watchlist_type: payload.watchlist_type ?? "entity",
      entities: Array.isArray(payload.entities) ? payload.entities : [],
      filters: payload.filters && typeof payload.filters === "object" ? payload.filters : {},
      cadence: payload.cadence ?? "daily",
      max_records: Number(payload.max_records ?? 250),
      enabled: payload.enabled !== false,
    },
  });
});

route("GET", "/watchlists", async (ctx) => ctx.runQuery(internal.db.listWatchlists, {}));

async function requireWatchlist(ctx: ActionCtx, id: string) {
  const watchlist = await getWatchlist(ctx, Number(id));
  if (!watchlist) throw new HttpError(404, "Tracker was not found.");
  return watchlist;
}

prefixRoutes("GET", "/watchlists/", [
  [/^(\d+)$/, async (ctx, _req, _url, [id]) => requireWatchlist(ctx, id)],
  [
    /^(\d+)\/runs$/,
    async (ctx, _req, url, [id]) =>
      ctx.runQuery(internal.db.listWatchlistRuns, { watchlistId: Number(id), limit: clamp(qInt(url, "limit", 20), 1, 100) }),
  ],
  [
    /^(\d+)\/transactions$/,
    async (ctx, _req, url, [id]) => {
      const watchlist = await requireWatchlist(ctx, id);
      const limit = qInt(url, "limit", 250);
      const rows = await linkedWatchlistTransactions(ctx, watchlist, clamp(limit, 1, 1000));
      return { watchlist, items: matchedTransactionPayload(watchlist, rows), total: rows.length, limit };
    },
  ],
]);

prefixRoutes("POST", "/watchlists/", [
  [
    /^(\d+)\/entities$/,
    async (ctx, request, _url, [id]) => {
      const payload = await body(request);
      const updated = await ctx.runMutation(internal.db.addWatchlistEntities, {
        watchlistId: Number(id),
        entities: Array.isArray(payload.entities) ? payload.entities : [],
      });
      if (!updated) throw new HttpError(404, "Tracker was not found.");
      return updated;
    },
  ],
  [
    /^(\d+)\/run$/,
    async (ctx, _req, url, [id]) => {
      const outcome = await ctx.runMutation(internal.jobs.startWatchlistRun, {
        watchlistId: Number(id),
        runType: "manual",
        live: qBool(url, "live", true),
      });
      if (!outcome.ok) throw new HttpError(outcome.status, outcome.detail);
      return outcome.result;
    },
  ],
]);

// ------------------------------------------------------------------ transactions

const SEARCH_KEYS = [
  "q",
  "source_system",
  "min_date",
  "max_date",
  "min_amount",
  "max_amount",
  "contributor_name",
  "contributor_employer",
  "recipient",
  "party",
  "state",
  "city",
  "cycle",
  "topic_tag",
  "transaction_type",
];

route("GET", "/transactions", async (ctx, _req, url) => {
  const filters: Record<string, any> = pick(url, SEARCH_KEYS, ["min_amount", "max_amount"]);
  const limit = qInt(url, "limit", 100);
  const offset = qInt(url, "offset", 0);
  const compact = qBool(url, "compact", true);
  const watchlistId = qs(url, "watchlist_id");
  const watchlist = watchlistId ? await getWatchlist(ctx, Number(watchlistId)) : null;
  let scanFilters: Record<string, any> = watchlist ? watchlistFilters(watchlist, filters) : filters;
  const flagType = qs(url, "data_quality_flag");
  if (flagType) {
    const ids = await ctx.runQuery(internal.db.flaggedTransactionIds, { flagType });
    scanFilters = { ...scanFilters, ids: ids.length ? ids : [-1] };
  }
  const rows = await scanTransactions(ctx, scanFilters);
  const page = rows.slice(Math.max(0, offset), Math.max(0, offset) + clamp(limit, 1, 500));
  const payload = watchlist ? watchlistPayload(watchlist) : null;
  const items = page.map((row) => {
    const transaction: Record<string, any> = compact ? serialize(row, TRANSACTION_LIST_FIELDS) : serializeTransaction(row);
    if (payload && watchlist) {
      const match = matchTransactionToWatchlist(transaction, payload);
      Object.assign(transaction, {
        matched_watchlist_name: watchlist.name,
        matched_entity_name: match.matched_entity_name,
        matched_entity_type: match.matched_entity_type,
        match_confidence_score: Math.round(match.match_confidence * 10) / 10,
        confidence_label: match.confidence_label,
        matched_on_field: match.matched_on_field,
        match_reason: match.match_reason,
        match_explanation: buildMatchExplanation(match, watchlist.name),
      });
    }
    return transaction;
  });
  return { items, total: rows.length, limit, offset };
});

route("GET", "/transactions/raw", async (ctx, _req, url) => {
  const limit = qInt(url, "limit", 100);
  const offset = Math.max(0, qInt(url, "offset", 0));
  const result = await ctx.runQuery(internal.db.listRaw, { limit: clamp(limit, 1, 500), offset });
  return { ...result, limit, offset };
});

// ------------------------------------------------------------------ analytics

async function rowsAndMeta(ctx: ActionCtx, filters: Record<string, any> = {}, limit?: number) {
  const [rows, meta] = await Promise.all([scanTransactions(ctx, filters, limit), loadMeta(ctx)]);
  return { rows, meta };
}

route("GET", "/analytics/kpis", async (ctx, _req, url) => {
  const { rows, meta } = await rowsAndMeta(ctx, pick(url, ["source_system", "min_amount"], ["min_amount"]));
  return A.kpisFromRows(rows, meta);
});
route("GET", "/analytics/overview", async (ctx, _req, url) => {
  const watchlistId = qs(url, "watchlist_id");
  if (watchlistId) {
    const watchlist = await requireWatchlist(ctx, watchlistId);
    const [rows, meta] = await Promise.all([linkedWatchlistTransactions(ctx, watchlist), loadMeta(ctx)]);
    return { ...A.buildOverview(rows, meta), watchlist: { id: watchlist.id, name: watchlist.name } };
  }
  const { rows, meta } = await rowsAndMeta(ctx);
  return A.buildOverview(rows, meta);
});
route("GET", "/analytics/monthly-trend", async (ctx, _req, url) => A.monthlyTrend(await scanTransactions(ctx, pick(url, ["source_system"]))));
route("GET", "/analytics/top-recipients", async (ctx) => A.topBy(await scanTransactions(ctx, {}), "recipient_name", 25));
route("GET", "/analytics/top-employers", async (ctx) => A.topEmployers(await scanTransactions(ctx, {}), 25));
route("GET", "/analytics/source-split", async (ctx) => A.sourceSplit(await scanTransactions(ctx, {})));
route("GET", "/analytics/party-distribution", async (ctx) => A.partyDistribution(await scanTransactions(ctx, {})));
route("GET", "/analytics/topic-distribution", async (ctx) => A.topicDistribution(await scanTransactions(ctx, {})));
route("GET", "/analytics/geo-distribution", async (ctx) => A.geoDistribution(await scanTransactions(ctx, {})));
route("GET", "/analytics/recent-high-value", async (ctx) => A.recentHighValue(await scanTransactions(ctx, {}), 25));
route("GET", "/analytics/reporting-months", async (ctx) => A.availableReportMonths(await scanTransactions(ctx, {})));
route("GET", "/analytics/executive-report", async (ctx, _req, url) => {
  const { rows, meta } = await rowsAndMeta(ctx);
  return A.buildMonthlyExecutiveReport(rows, meta, qs(url, "report_month"));
});
route("GET", "/analytics/company-dossier", async (ctx, _req, url) => {
  const employer = qs(url, "employer");
  if (!employer) throw new HttpError(422, "Query parameter employer is required.");
  return A.companyDossier(await scanTransactions(ctx, {}), employer);
});
route("GET", "/analytics/recipient-dossier", async (ctx, _req, url) => {
  const recipient = qs(url, "recipient");
  if (!recipient) throw new HttpError(422, "Query parameter recipient is required.");
  return A.recipientDossier(await scanTransactions(ctx, {}), recipient);
});
route("GET", "/analytics/network", async (ctx, _req, url) => {
  const filters = pick(url, ["source_system", "min_amount", "topic_tag", "contributor_employer", "recipient"], ["min_amount"]);
  return A.networkData(await scanTransactions(ctx, filters, 5000), qInt(url, "max_nodes", 40));
});
route("POST", "/analytics/compare-competitors", async (_ctx, request) => {
  const payload = await body(request);
  return { competitors: payload.competitor_names || [] };
});

// ------------------------------------------------------------------ AI

route("GET", "/ai/status", async () => aiStatus());

route("POST", "/ai/ask", async (ctx, request) => {
  const payload = await body(request);
  if (!payload.question || typeof payload.question !== "string") throw new HttpError(422, "Field 'question' is required.");
  const filters = { ...(payload.filters || {}), include_web_context: payload.include_web_context !== false };
  return await ctx.runAction(internal.jobs.aiAsk, {
    question: payload.question,
    filters,
    insightType: payload.insight_type || "custom_question",
  });
});

// ------------------------------------------------------------------ exports

const EXPORT_KEYS = ["q", "source_system", "contributor_employer", "recipient", "topic_tag", "cycle", "state"];

route("GET", "/exports/csv", async (ctx, _req, url) => {
  const rows = await scanTransactions(ctx, pick(url, EXPORT_KEYS), 10000);
  return fileResponse(toCsv(rows.map(serializeTransaction)), "govfund_transactions.csv", "text/csv");
});

route("GET", "/exports/transactions.xlsx", async (ctx, _req, url) =>
  xlsxResponse(ctx, { kind: "transactions", filters: pick(url, EXPORT_KEYS) }, "govfund_filtered_transactions.xlsx"),
);

route("GET", "/exports/excel", async (ctx) => xlsxResponse(ctx, { kind: "full" }, "govfund_export.xlsx"));

prefixRoutes("GET", "/exports/watchlists/", [
  [/^(\d+)\.xlsx$/, async (ctx, _req, _url, [id]) => xlsxResponse(ctx, { kind: "watchlist", id: Number(id) }, `govfund_tracker_${id}.xlsx`)],
]);

route("GET", "/exports/audit-logs", async (ctx) => {
  const rows = await ctx.runQuery(internal.db.listAuditLogs, { limit: 5000 });
  return fileResponse(toCsv(rows), "govfund_audit_logs.csv", "text/csv");
});

route("GET", "/exports/data-quality-flags", async (ctx) => {
  const rows = await ctx.runQuery(internal.db.listQualityFlags, { limit: 5000 });
  return fileResponse(toCsv(rows), "govfund_data_quality_flags.csv", "text/csv");
});

// ------------------------------------------------------------------ web portal (web/ uploaded by the static hosting CLI)

registerStaticRoutes(http, components.staticHosting);

export default http;
