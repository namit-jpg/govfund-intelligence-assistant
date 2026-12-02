// Shared ingestion pipeline: OpenFEC fetch -> normalise -> insert batches -> audit log + stored snapshot.
import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import { buildFecRequestParams, fetchFecTransactions, FEC_BASE_URL, FECValidationError, redactQuery, sanitizeFecError } from "./fecClient";
import { prepareNormalizedRecord, toJson } from "./records";

type Ctx = Pick<ActionCtx, "runQuery" | "runMutation" | "storage">;

const BATCH_SIZE = 40;

export type InsertResult = { inserted_count: number; duplicate_count: number; transaction_ids: number[]; errors: string[] };

/** insert_records(): prepares rows and writes them in batches. */
export async function insertRecords(ctx: Ctx, sourceSystem: string, records: Record<string, any>[], sourceUrl: string | null, offset = 0): Promise<InsertResult> {
  const result: InsertResult = { inserted_count: 0, duplicate_count: 0, transaction_ids: [], errors: [] };
  const prepared = [];
  for (let i = 0; i < records.length; i++) {
    try {
      prepared.push(prepareNormalizedRecord(records[i], sourceSystem, sourceUrl));
    } catch (error) {
      result.errors.push(`Row ${offset + i + 1}: ${(error as Error).message}`);
    }
  }
  for (let i = 0; i < prepared.length; i += BATCH_SIZE) {
    const batch = prepared.slice(i, i + BATCH_SIZE);
    try {
      const r = await withRetry(() => ctx.runMutation(internal.db.insertBatch, { sourceSystem, sourceUrl, records: batch }));
      result.inserted_count += r.inserted_count;
      result.duplicate_count += r.duplicate_count;
      result.transaction_ids.push(...r.transaction_ids);
    } catch (error) {
      result.errors.push(`Rows ${offset + i + 1}-${offset + i + batch.length}: ${(error as Error).message}`);
    }
  }
  return result;
}

/** Concurrent ingestions can contend on the id counters; retry a batch a few times before giving up. */
async function withRetry<T>(fn: () => Promise<T>, attempts = 4): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (error) {
      if (i >= attempts || !/changed while this mutation was being run/i.test(String((error as Error).message))) throw error;
      await new Promise((r) => setTimeout(r, 500 * i + Math.random() * 500));
    }
  }
}

const SPECIFIC_FIELDS = ["contributor_name", "contributor_employer", "contributor_state", "contributor_city", "committee_id", "candidate_id"];

export type FecIngestOutcome = {
  fec_query_run_id: number;
  audit_log_id: number;
  status: string;
  pages_processed: number;
  raw_records_fetched: number;
  inserted_count: number;
  duplicate_count: number;
  transaction_ids: number[];
  errors: string[];
};

export class IngestError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

/**
 * One OpenFEC ingestion run, recorded in source_audit_logs and fec_query_runs.
 * Throws IngestError (400 for bad input or missing key, 502 for upstream failure).
 */
export async function runFecIngestion(
  ctx: Ctx,
  query: Record<string, any>,
  options: { operationType: string; auditQuery?: Record<string, any>; flagBroadQuery?: boolean },
): Promise<FecIngestOutcome> {
  const auditQueryJson = toJson(options.auditQuery ?? query);
  const audit = await ctx.runMutation(internal.db.createAudit, {
    source_system: "FEC",
    operation_type: options.operationType,
    query_json: auditQueryJson,
  });
  let requestMetadata: string;
  try {
    requestMetadata = toJson({ endpoint: "schedule_a", request_params: redactQuery(buildFecRequestParams(query)) });
  } catch {
    requestMetadata = toJson({ endpoint: "schedule_a" });
  }
  const runId = await ctx.runMutation(internal.db.createFecRun, {
    audit_log_id: audit.id,
    query_json: auditQueryJson,
    request_metadata_json: requestMetadata,
    started_at: audit.started_at,
  });

  const fail = async (message: string, status: number): Promise<never> => {
    const zero = { pages_processed: 0, raw_records_fetched: 0, inserted_count: 0, duplicate_count: 0 };
    await ctx.runMutation(internal.db.finishAudit, { id: audit.id, status: "failed", ...zero, error_message: message });
    const storageId = await ctx.storage.store(new Blob([JSON.stringify({ query, records: [], errors: [message] })], { type: "application/json" }));
    await ctx.runMutation(internal.db.finishFecRun, { id: runId, status: "failed", ...zero, error_message: message, result_storage_id: storageId });
    throw new IngestError(message, status);
  };

  if (!process.env.FEC_API_KEY) {
    await fail("FEC_API_KEY is missing. Add it to the Convex deployment environment before running OpenFEC ingestion.", 400);
  }

  const snapshot: Record<string, any>[] = [];
  const totals: InsertResult = { inserted_count: 0, duplicate_count: 0, transaction_ids: [], errors: [] };
  let fetched;
  try {
    fetched = await fetchFecTransactions(query, async (records) => {
      const inserted = await insertRecords(ctx, "FEC", records, FEC_BASE_URL, snapshot.length);
      totals.inserted_count += inserted.inserted_count;
      totals.duplicate_count += inserted.duplicate_count;
      totals.transaction_ids.push(...inserted.transaction_ids);
      totals.errors.push(...inserted.errors);
      for (const record of records) {
        const { _raw_payload, ...compact } = record;
        void _raw_payload;
        snapshot.push(compact);
      }
    });
  } catch (error) {
    const message = sanitizeFecError(error);
    if (error instanceof FECValidationError) await fail(message, 400);
    await fail(`FEC ingestion failed: ${message}`, 502);
    throw error;
  }

  const errors = [...fetched.errors, ...totals.errors].map(sanitizeFecError);
  const status = errors.length ? "partial" : "completed";
  if (options.flagBroadQuery && !SPECIFIC_FIELDS.some((f) => query[f]) && fetched.raw_records_fetched < Math.min(Number(query.per_page || 100), 30)) {
    await ctx.runMutation(internal.db.insertFlag, {
      transaction_id: null,
      flag_type: "broad_query_low_record_count",
      severity: "warning",
      message: "Broad FEC query returned fewer rows than expected. Review filters, OpenFEC availability, and pagination metadata.",
    });
  }
  const counts = {
    pages_processed: fetched.pages_processed,
    raw_records_fetched: fetched.raw_records_fetched,
    inserted_count: totals.inserted_count,
    duplicate_count: totals.duplicate_count,
  };
  const errorMessage = errors.length ? errors.slice(0, 5).join("; ") : null;
  await ctx.runMutation(internal.db.finishAudit, { id: audit.id, status, ...counts, error_message: errorMessage });
  const resultPayload = {
    query,
    records: snapshot,
    audit: { audit_log_id: audit.id, ...counts },
    errors: errors.slice(0, 10),
  };
  const storageId = await ctx.storage.store(new Blob([JSON.stringify(resultPayload)], { type: "application/json" }));
  await ctx.runMutation(internal.db.finishFecRun, {
    id: runId,
    status,
    ...counts,
    error_message: errorMessage,
    result_storage_id: storageId,
    normalized_transaction_ids_json: JSON.stringify(totals.transaction_ids),
    request_metadata_json: toJson({ endpoint: "schedule_a", request_params: fetched.query }),
  });
  return { fec_query_run_id: runId, audit_log_id: audit.id, status, ...counts, transaction_ids: totals.transaction_ids, errors };
}
