// Internal database functions. Only Convex actions and HTTP actions call these.
import { v } from "convex/values";
import { internalMutation, internalQuery, MutationCtx, QueryCtx } from "./_generated/server";
import { Id } from "./_generated/dataModel";
import { matchesFilters } from "./lib/filters";
import { normalizeName } from "./lib/normalizer";
import { nowIso, parseJson, serialize, toJson } from "./lib/records";

const STALE_RUN_MINUTES = 30;

type CounterName =
  | "raw_records"
  | "normalized_transactions"
  | "source_audit_logs"
  | "fec_query_runs"
  | "data_quality_flags"
  | "watchlists"
  | "watchlist_entities"
  | "watchlist_runs";

async function nextId(ctx: MutationCtx, name: CounterName): Promise<number> {
  const counter = await ctx.db
    .query("counters")
    .withIndex("by_name", (q) => q.eq("name", name))
    .unique();
  if (!counter) {
    await ctx.db.insert("counters", { name, value: 1 });
    return 1;
  }
  await ctx.db.patch(counter._id, { value: counter.value + 1 });
  return counter.value + 1;
}

async function counterValue(ctx: QueryCtx, name: CounterName): Promise<number> {
  const counter = await ctx.db
    .query("counters")
    .withIndex("by_name", (q) => q.eq("name", name))
    .unique();
  return counter?.value ?? 0;
}

async function byNumericId(ctx: QueryCtx, table: any, id: number) {
  return await ctx.db
    .query(table)
    .withIndex("by_num", (q: any) => q.eq("id", id))
    .unique();
}

// ---------------------------------------------------------------- transactions

export const pageTransactions = internalQuery({
  args: {
    cursor: v.union(v.string(), v.null()),
    numItems: v.number(),
    filters: v.any(),
  },
  handler: async (ctx, { cursor, numItems, filters }) => {
    const result = await ctx.db
      .query("normalized_transactions")
      .withIndex("by_date")
      .order("desc")
      .paginate({ cursor, numItems });
    const page = filters ? result.page.filter((row) => matchesFilters(row, filters)) : result.page;
    return {
      page: page.map((row) => serialize(row)),
      continueCursor: result.continueCursor,
      isDone: result.isDone,
    };
  },
});

export const transactionsByIds = internalQuery({
  args: { ids: v.array(v.number()) },
  handler: async (ctx, { ids }) => {
    const rows = [];
    for (const id of ids) {
      const row = await byNumericId(ctx, "normalized_transactions", id);
      if (row) rows.push(serialize(row));
    }
    return rows;
  },
});

export const meta = internalQuery({
  args: {},
  handler: async (ctx) => {
    const latestSuccess = await ctx.db
      .query("source_audit_logs")
      .withIndex("by_completed", (q) => q.eq("status", "completed"))
      .order("desc")
      .first();
    const latestAudit = await ctx.db.query("source_audit_logs").withIndex("by_num").order("desc").first();
    return {
      last_successful_ingestion: latestSuccess?.completed_at ?? null,
      latest_source_audit_status: latestAudit?.status ?? null,
      // Flags are append-only, so the id counter equals the number of flags.
      data_quality_warning_count: await counterValue(ctx, "data_quality_flags"),
    };
  },
});

export const flaggedTransactionIds = internalQuery({
  args: { flagType: v.string() },
  handler: async (ctx, { flagType }) => {
    const rows = await ctx.db
      .query("data_quality_flags")
      .withIndex("by_flag_type", (q) => q.eq("flag_type", flagType))
      .collect();
    return rows.map((row) => row.transaction_id).filter((id): id is number => typeof id === "number");
  },
});

export const listRaw = internalQuery({
  args: { limit: v.number(), offset: v.number() },
  handler: async (ctx, { limit, offset }) => {
    const rows = await ctx.db
      .query("raw_records")
      .withIndex("by_num")
      .order("desc")
      .take(offset + limit);
    return {
      items: rows.slice(offset).map((row) => serialize(row)),
      total: await counterValue(ctx, "raw_records"),
    };
  },
});

export const latestRaw = internalQuery({
  args: { limit: v.number() },
  handler: async (ctx, { limit }) => {
    const rows = await ctx.db.query("raw_records").withIndex("by_num").order("desc").take(limit);
    return rows.map((row) => serialize(row));
  },
});

// ---------------------------------------------------------------- ingestion writes

async function findOrCreateEntity(ctx: MutationCtx, entityType: string, name: string | null | undefined, sourceSystem: string) {
  if (!name) return null;
  const normalized = normalizeName(name);
  if (!normalized) return null;
  const existing = await ctx.db
    .query("entities")
    .withIndex("by_type_name", (q) => q.eq("entity_type", entityType).eq("normalized_name", normalized))
    .first();
  if (existing) return existing._id;
  const now = nowIso();
  return await ctx.db.insert("entities", {
    entity_type: entityType,
    canonical_name: name,
    normalized_name: normalized,
    source_system: sourceSystem,
    metadata_json: toJson({ created_from: "ingestion" }),
    created_at: now,
    updated_at: now,
  });
}

async function addAlias(ctx: MutationCtx, entityId: Id<"entities"> | null, alias: string | null | undefined, source: string) {
  if (!entityId || !alias) return;
  const normalizedAlias = normalizeName(alias);
  if (!normalizedAlias) return;
  const existing = await ctx.db
    .query("entity_aliases")
    .withIndex("by_entity_alias", (q) => q.eq("entity_id", entityId).eq("normalized_alias", normalizedAlias))
    .first();
  if (existing) return;
  await ctx.db.insert("entity_aliases", {
    entity_id: entityId,
    alias_name: alias,
    alias,
    normalized_alias: normalizedAlias,
    source,
    confidence: 1.0,
    confidence_score: 1.0,
    created_at: nowIso(),
  });
}

async function resolveEntities(ctx: MutationCtx, t: Record<string, any>) {
  const source = t.source_system;
  const employer = await findOrCreateEntity(ctx, "EMPLOYER_SIGNAL", t.contributor_employer, source);
  const company = await findOrCreateEntity(ctx, "COMPANY_SIGNAL", t.contributor_entity_name, source);
  const contributor = await findOrCreateEntity(ctx, "PERSON", t.contributor_name, source);
  const recipient = await findOrCreateEntity(ctx, "COMMITTEE", t.committee_name || t.recipient_name, source);
  const candidate = await findOrCreateEntity(ctx, "CANDIDATE", t.candidate_name, source);
  const filer = await findOrCreateEntity(ctx, "FILER", t.filer_name, source);
  const aliasPairs: Array<[Id<"entities"> | null, string | null]> = [
    [employer, t.contributor_employer],
    [company, t.contributor_entity_name],
    [contributor, t.contributor_name],
    [recipient, t.recipient_name],
    [recipient, t.committee_name],
    [candidate, t.candidate_name],
    [filer, t.filer_name],
  ];
  for (const [entity, alias] of aliasPairs) await addAlias(ctx, entity, alias, source || "ingestion");
  const edges: Array<[Id<"entities"> | null, Id<"entities"> | null, string]> = [
    [employer || company, contributor, "reported_by_contributor"],
    [contributor, recipient || candidate || filer, "contributed_to"],
    [employer || company, recipient || candidate || filer, "employer_signal_to_recipient"],
  ];
  for (const [left, right, relationship] of edges) {
    if (!left || !right) continue;
    const exists = await ctx.db
      .query("entity_relationships")
      .withIndex("by_edge", (q) => q.eq("from_entity_id", left).eq("to_entity_id", right).eq("relationship_type", relationship))
      .first();
    if (!exists) {
      await ctx.db.insert("entity_relationships", {
        from_entity_id: left,
        to_entity_id: right,
        relationship_type: relationship,
        source_system: source,
        confidence_score: relationship !== "employer_signal_to_recipient" ? 1.0 : 0.75,
        evidence_json: toJson({ source_record_id: t.source_record_id }),
        created_at: nowIso(),
      });
    }
  }
}

async function addFlag(ctx: MutationCtx, flag: { transaction_id: number | null; flag_type: string; severity: string; message: string }) {
  await ctx.db.insert("data_quality_flags", { id: await nextId(ctx, "data_quality_flags"), ...flag, created_at: nowIso() });
}

/** insert_records for a batch of already-prepared records (see lib/records.prepareNormalizedRecord). */
export const insertBatch = internalMutation({
  args: {
    sourceSystem: v.string(),
    sourceUrl: v.union(v.string(), v.null()),
    records: v.array(
      v.object({
        normalized: v.any(),
        rawPayloadJson: v.string(),
        generated: v.boolean(),
        flags: v.array(v.object({ flag_type: v.string(), severity: v.string(), message: v.string() })),
      }),
    ),
  },
  handler: async (ctx, { sourceSystem, sourceUrl, records }) => {
    let inserted = 0;
    let duplicates = 0;
    const transactionIds: number[] = [];
    for (const record of records) {
      const normalized = record.normalized as Record<string, any>;
      const sourceRecordId = String(normalized.source_record_id);
      const existing = await ctx.db
        .query("normalized_transactions")
        .withIndex("by_source_record", (q) => q.eq("source_system", sourceSystem).eq("source_record_id", sourceRecordId))
        .first();
      if (existing) {
        duplicates += 1;
        transactionIds.push(existing.id);
        const flagged = await ctx.db
          .query("data_quality_flags")
          .withIndex("by_transaction_flag", (q) => q.eq("transaction_id", existing.id).eq("flag_type", "duplicate_record"))
          .first();
        if (!flagged) {
          await addFlag(ctx, {
            transaction_id: existing.id,
            flag_type: "duplicate_record",
            severity: "info",
            message: "Duplicate source record was skipped during ingestion.",
          });
        }
        continue;
      }
      const now = nowIso();
      const rawId = await nextId(ctx, "raw_records");
      await ctx.db.insert("raw_records", {
        id: rawId,
        source_name: sourceSystem,
        source_system: sourceSystem,
        source_record_id: sourceRecordId,
        raw_payload_json: record.rawPayloadJson,
        source_url: normalized.source_url || sourceUrl,
        imported_at: now,
        ingested_at: now,
      });
      const txnId = await nextId(ctx, "normalized_transactions");
      const doc: Record<string, any> = {
        ...normalized,
        id: txnId,
        source_system: sourceSystem,
        source_record_id: sourceRecordId,
        match_confidence: 0,
        is_duplicate_candidate: false,
        raw_record_id: rawId,
        created_at: now,
        updated_at: now,
      };
      for (const key of Object.keys(doc)) if (doc[key] === undefined) delete doc[key];
      await ctx.db.insert("normalized_transactions", doc as any);
      for (const flag of record.flags) await addFlag(ctx, { transaction_id: txnId, ...flag });
      await resolveEntities(ctx, doc);
      inserted += 1;
      transactionIds.push(txnId);
    }
    return { inserted_count: inserted, duplicate_count: duplicates, transaction_ids: transactionIds };
  },
});

export const insertFlag = internalMutation({
  args: { transaction_id: v.union(v.number(), v.null()), flag_type: v.string(), severity: v.string(), message: v.string() },
  handler: async (ctx, args) => addFlag(ctx, args),
});

// ---------------------------------------------------------------- audit logs and FEC runs

export const createAudit = internalMutation({
  args: { source_system: v.string(), operation_type: v.string(), query_json: v.string() },
  handler: async (ctx, args) => {
    const id = await nextId(ctx, "source_audit_logs");
    const started_at = nowIso();
    await ctx.db.insert("source_audit_logs", {
      id,
      ...args,
      started_at,
      status: "running",
      pages_processed: 0,
      raw_records_fetched: 0,
      inserted_count: 0,
      duplicate_count: 0,
    });
    return { id, started_at };
  },
});

const countsArgs = {
  status: v.string(),
  pages_processed: v.number(),
  raw_records_fetched: v.number(),
  inserted_count: v.number(),
  duplicate_count: v.number(),
  error_message: v.union(v.string(), v.null()),
};

export const finishAudit = internalMutation({
  args: { id: v.number(), ...countsArgs },
  handler: async (ctx, { id, ...rest }) => {
    const audit = await byNumericId(ctx, "source_audit_logs", id);
    if (!audit) return;
    await ctx.db.patch(audit._id, { ...rest, completed_at: nowIso() });
  },
});

export const createFecRun = internalMutation({
  args: {
    audit_log_id: v.union(v.number(), v.null()),
    query_json: v.string(),
    request_metadata_json: v.string(),
    started_at: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const id = await nextId(ctx, "fec_query_runs");
    await ctx.db.insert("fec_query_runs", {
      id,
      audit_log_id: args.audit_log_id,
      query_json: args.query_json,
      request_metadata_json: args.request_metadata_json,
      status: "running",
      pages_processed: 0,
      raw_records_fetched: 0,
      inserted_count: 0,
      duplicate_count: 0,
      started_at: args.started_at ?? nowIso(),
    });
    return id;
  },
});

export const finishFecRun = internalMutation({
  args: {
    id: v.number(),
    ...countsArgs,
    request_metadata_json: v.optional(v.string()),
    result_storage_id: v.optional(v.id("_storage")),
    normalized_transaction_ids_json: v.optional(v.string()),
  },
  handler: async (ctx, { id, ...rest }) => {
    const run = await byNumericId(ctx, "fec_query_runs", id);
    if (!run) return;
    const patch: Record<string, any> = { ...rest, completed_at: nowIso() };
    for (const key of Object.keys(patch)) if (patch[key] === undefined) delete patch[key];
    await ctx.db.patch(run._id, patch);
  },
});

export const cleanupStaleFecRuns = internalMutation({
  args: {},
  handler: async (ctx) => {
    const cutoff = new Date(Date.now() - STALE_RUN_MINUTES * 60_000).toISOString();
    const message = "Marked stale after an interrupted or timed-out FEC query run.";
    const audits = await ctx.db
      .query("source_audit_logs")
      .withIndex("by_status", (q) => q.eq("status", "running").lt("started_at", cutoff))
      .collect();
    const runs = await ctx.db
      .query("fec_query_runs")
      .withIndex("by_status", (q) => q.eq("status", "running").lt("started_at", cutoff))
      .collect();
    const now = nowIso();
    const staleAudits = audits.filter((a) => a.source_system === "FEC");
    for (const audit of staleAudits) await ctx.db.patch(audit._id, { status: "failed", completed_at: now, error_message: message });
    for (const run of runs) await ctx.db.patch(run._id, { status: "failed", completed_at: now, error_message: message });
    return staleAudits.length + runs.length;
  },
});

export const listFecRuns = internalQuery({
  args: { limit: v.number() },
  handler: async (ctx, { limit }) => {
    const rows = await ctx.db.query("fec_query_runs").withIndex("by_num").order("desc").take(limit);
    return rows.map((row) => serialize(row));
  },
});

export const getFecRun = internalQuery({
  args: { id: v.number() },
  handler: async (ctx, { id }) => {
    const row = await byNumericId(ctx, "fec_query_runs", id);
    return row ? serialize(row) : null;
  },
});

export const listAuditLogs = internalQuery({
  args: { limit: v.number() },
  handler: async (ctx, { limit }) => {
    const rows = await ctx.db.query("source_audit_logs").withIndex("by_num").order("desc").take(limit);
    return rows.map((row) => serialize(row));
  },
});

export const listQualityFlags = internalQuery({
  args: { limit: v.number() },
  handler: async (ctx, { limit }) => {
    const rows = await ctx.db.query("data_quality_flags").withIndex("by_num").order("desc").take(limit);
    return rows.map((row) => serialize(row));
  },
});

export const storeInsightRun = internalMutation({
  args: {
    insight_type: v.string(),
    input_json: v.string(),
    output_text: v.string(),
    source_record_ids_json: v.string(),
    model_name: v.union(v.string(), v.null()),
  },
  handler: async (ctx, args) => {
    await ctx.db.insert("insight_runs", { ...args, created_at: nowIso() });
  },
});

// ---------------------------------------------------------------- watchlists

async function watchlistEntities(ctx: QueryCtx, watchlistId: number) {
  return await ctx.db
    .query("watchlist_entities")
    .withIndex("by_watchlist", (q) => q.eq("watchlist_id", watchlistId))
    .collect();
}

async function latestRun(ctx: QueryCtx, watchlistId: number) {
  return await ctx.db
    .query("watchlist_runs")
    .withIndex("by_watchlist", (q) => q.eq("watchlist_id", watchlistId))
    .order("desc")
    .first();
}

async function serializeWatchlist(ctx: QueryCtx, watchlist: any) {
  const entities = await watchlistEntities(ctx, watchlist.id);
  const latest = await latestRun(ctx, watchlist.id);
  const filters = parseJson<Record<string, any>>(watchlist.filters_json, {});
  return {
    id: watchlist.id,
    name: watchlist.name,
    description: watchlist.description ?? null,
    watchlist_type: watchlist.watchlist_type ?? null,
    status: watchlist.status || "active",
    cadence: watchlist.cadence || "daily",
    enabled: watchlist.enabled !== false,
    date_from: watchlist.date_from ?? null,
    date_to: watchlist.date_to ?? null,
    cycle: watchlist.cycle || filters.cycle || null,
    min_amount: watchlist.min_amount ?? null,
    max_records: watchlist.max_records,
    last_run_at: watchlist.last_run_at ?? null,
    next_run_at: watchlist.next_run_at ?? null,
    filters,
    entities: entities.map((e) => ({
      id: e.id,
      entity_name: e.entity_name,
      entity_type: e.entity_type,
      notes: parseJson<Record<string, any>>(e.notes, {}),
    })),
    latest_run: latest ? serialize(latest) : null,
  };
}

export const createWatchlist = internalMutation({
  args: { payload: v.any() },
  handler: async (ctx, { payload }) => {
    const filters = payload.filters || {};
    const cadence = String(filters.cadence || payload.cadence || "daily")
      .toLowerCase()
      .replaceAll(" ", "_");
    const now = nowIso();
    const id = await nextId(ctx, "watchlists");
    const parseD = (value: unknown) => {
      const text = value ? String(value).slice(0, 10) : "";
      return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
    };
    await ctx.db.insert("watchlists", {
      id,
      name: String(payload.name),
      description: payload.description ?? null,
      watchlist_type: payload.watchlist_type ?? "entity",
      filters_json: JSON.stringify(filters),
      date_from: parseD(filters.date_from),
      date_to: parseD(filters.date_to),
      min_amount: filters.min_amount !== undefined && filters.min_amount !== null && filters.min_amount !== "" ? Number(filters.min_amount) : null,
      sources: filters.source_system || "FEC",
      status: "active",
      cadence,
      cycle: filters.cycle ? String(filters.cycle) : null,
      max_records: Number(filters.max_records || payload.max_records || 250),
      enabled: payload.enabled !== false,
      next_run_at: cadence !== "historical_only" ? now : null,
      created_at: now,
      updated_at: now,
    });
    for (const entity of payload.entities || []) {
      const name = String(entity.entity_name || "").trim();
      if (!name) continue;
      const notes: Record<string, string> = {};
      for (const key of ["candidate_id", "committee_id", "filer_id", "track_giving", "state", "slice_by_cycle"]) if (entity[key]) notes[key] = String(entity[key]);
      await ctx.db.insert("watchlist_entities", {
        id: await nextId(ctx, "watchlist_entities"),
        watchlist_id: id,
        entity_type: String(entity.entity_type || "EMPLOYER_SIGNAL").toUpperCase(),
        entity_name: name,
        normalized_entity_name: normalizeName(name),
        notes: Object.keys(notes).length ? JSON.stringify(notes) : null,
      });
    }
    const watchlist = await byNumericId(ctx, "watchlists", id);
    return await serializeWatchlist(ctx, watchlist);
  },
});

export const addWatchlistEntities = internalMutation({
  args: { watchlistId: v.number(), entities: v.array(v.any()) },
  handler: async (ctx, { watchlistId, entities }) => {
    const watchlist = await byNumericId(ctx, "watchlists", watchlistId);
    if (!watchlist) return null;
    const existing = new Set((await watchlistEntities(ctx, watchlistId)).map((e) => normalizeName(e.entity_name)));
    for (const entity of entities) {
      const name = String(entity.entity_name || "").trim();
      if (!name || existing.has(normalizeName(name))) continue;
      const notes: Record<string, string> = {};
      for (const key of ["candidate_id", "committee_id", "filer_id", "track_giving", "state", "slice_by_cycle"]) if (entity[key]) notes[key] = String(entity[key]);
      await ctx.db.insert("watchlist_entities", {
        id: await nextId(ctx, "watchlist_entities"),
        watchlist_id: watchlistId,
        entity_type: String(entity.entity_type || "RECIPIENT").toUpperCase(),
        entity_name: name,
        normalized_entity_name: normalizeName(name),
        notes: Object.keys(notes).length ? JSON.stringify(notes) : null,
      });
      existing.add(normalizeName(name));
    }
    await ctx.db.patch(watchlist._id, { updated_at: nowIso() });
    return await serializeWatchlist(ctx, await byNumericId(ctx, "watchlists", watchlistId));
  },
});

export const listWatchlists = internalQuery({
  args: {},
  handler: async (ctx) => {
    const rows = await ctx.db.query("watchlists").withIndex("by_num").order("desc").collect();
    return await Promise.all(rows.map((row) => serializeWatchlist(ctx, row)));
  },
});

export const getWatchlist = internalQuery({
  args: { id: v.number() },
  handler: async (ctx, { id }) => {
    const row = await byNumericId(ctx, "watchlists", id);
    return row ? await serializeWatchlist(ctx, row) : null;
  },
});

export const listWatchlistRuns = internalQuery({
  args: { watchlistId: v.number(), limit: v.number() },
  handler: async (ctx, { watchlistId, limit }) => {
    const rows = await ctx.db
      .query("watchlist_runs")
      .withIndex("by_watchlist", (q) => q.eq("watchlist_id", watchlistId))
      .order("desc")
      .take(limit);
    return rows.map((row) => serialize(row));
  },
});

export const createWatchlistRun = internalMutation({
  args: { watchlistId: v.number(), runType: v.string() },
  handler: async (ctx, { watchlistId, runType }) => {
    const id = await nextId(ctx, "watchlist_runs");
    await ctx.db.insert("watchlist_runs", {
      id,
      watchlist_id: watchlistId,
      source_system: "FEC",
      status: "running",
      run_type: runType,
      started_at: nowIso(),
      pages_processed: 0,
      raw_records_fetched: 0,
      inserted_count: 0,
      duplicate_count: 0,
      matched_count: 0,
    });
    return id;
  },
});

export const linkRunTransactions = internalMutation({
  args: {
    runId: v.number(),
    watchlistId: v.number(),
    links: v.array(
      v.object({
        normalized_transaction_id: v.number(),
        matched_entity_name: v.union(v.string(), v.null()),
        matched_entity_type: v.union(v.string(), v.null()),
        matched_on_field: v.union(v.string(), v.null()),
        match_confidence: v.number(),
        match_reason: v.union(v.string(), v.null()),
      }),
    ),
  },
  handler: async (ctx, { runId, watchlistId, links }) => {
    let count = 0;
    for (const link of links) {
      const exists = await ctx.db
        .query("watchlist_run_transactions")
        .withIndex("by_run_txn", (q) => q.eq("watchlist_run_id", runId).eq("normalized_transaction_id", link.normalized_transaction_id))
        .first();
      if (exists) continue;
      await ctx.db.insert("watchlist_run_transactions", {
        watchlist_run_id: runId,
        watchlist_id: watchlistId,
        ...link,
        created_at: nowIso(),
      });
      count += 1;
    }
    return count;
  },
});

export const finishWatchlistRun = internalMutation({
  args: {
    runId: v.number(),
    status: v.string(),
    pages_processed: v.optional(v.number()),
    raw_records_fetched: v.optional(v.number()),
    inserted_count: v.optional(v.number()),
    duplicate_count: v.optional(v.number()),
    matched_count: v.optional(v.number()),
    audit_log_ids_json: v.optional(v.string()),
    fec_query_run_ids_json: v.optional(v.string()),
    error_message: v.union(v.string(), v.null()),
  },
  handler: async (ctx, { runId, ...rest }) => {
    const run = await byNumericId(ctx, "watchlist_runs", runId);
    if (!run) throw new Error("Watchlist run not found.");
    const completed_at = nowIso();
    const patch: Record<string, any> = { ...rest, completed_at };
    for (const key of Object.keys(patch)) if (patch[key] === undefined) delete patch[key];
    await ctx.db.patch(run._id, patch);
    if (rest.status !== "failed") {
      const watchlist = await byNumericId(ctx, "watchlists", run.watchlist_id);
      if (watchlist) {
        let next: string | null = null;
        if (watchlist.enabled && watchlist.cadence !== "historical_only") {
          const days = watchlist.cadence === "monthly" ? 30 : 1;
          next = new Date(Date.parse(completed_at) + days * 86_400_000).toISOString();
        }
        await ctx.db.patch(watchlist._id, { last_run_at: completed_at, next_run_at: next, updated_at: completed_at });
      }
    }
    const updated = await byNumericId(ctx, "watchlist_runs", runId);
    return serialize(updated);
  },
});

/** Transaction ids linked to the latest run, or null when the tracker has never run. */
export const latestRunTransactionIds = internalQuery({
  args: { watchlistId: v.number(), limit: v.number() },
  handler: async (ctx, { watchlistId, limit }) => {
    const latest = await latestRun(ctx, watchlistId);
    if (!latest) return null;
    const links = await ctx.db
      .query("watchlist_run_transactions")
      .withIndex("by_run_txn", (q) => q.eq("watchlist_run_id", latest.id))
      .take(limit);
    return links.map((link) => link.normalized_transaction_id);
  },
});

export const dueWatchlistIds = internalQuery({
  args: {},
  handler: async (ctx) => {
    const now = nowIso();
    const rows = await ctx.db.query("watchlists").collect();
    return rows
      .filter(
        (w) =>
          w.enabled !== false &&
          (!w.status || w.status === "active") &&
          (!w.cadence || ["daily", "monthly"].includes(w.cadence)) &&
          (!w.next_run_at || w.next_run_at <= now),
      )
      .map((w) => w.id);
  },
});
