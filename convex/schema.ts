import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

// Every table that the HTTP API exposes keeps a numeric `id` (allocated from the
// `counters` table) so the JSON shape matches the original FastAPI/SQLite API
// and the web portal keeps working unchanged.

const optStr = v.optional(v.union(v.string(), v.null()));
const optNum = v.optional(v.union(v.number(), v.null()));

export const transactionFields = {
  id: v.number(),
  source_system: v.string(),
  source_record_id: v.string(),
  transaction_id: optStr,
  transaction_type: optStr,
  transaction_date: optStr, // YYYY-MM-DD
  amount: optNum,
  contributor_name: optStr,
  contributor_name_masked: optStr,
  contributor_name_hash: optStr,
  contributor_employer: optStr,
  contributor_committee_id: optStr, // FEC ID of the committee that gave, when the contributor is a PAC
  contributor_entity_name: optStr,
  contributor_occupation: optStr,
  contributor_city: optStr,
  contributor_state: optStr,
  contributor_zip: optStr,
  recipient_name: optStr,
  recipient_type: optStr,
  committee_id: optStr,
  committee_name: optStr,
  recipient_committee_id: optStr,
  candidate_id: optStr,
  candidate_name: optStr,
  filer_id: optStr,
  filer_name: optStr,
  party: optStr,
  office: optStr,
  district: optStr,
  cycle: optStr,
  report_year: optStr,
  form_type: optStr,
  memo_text: optStr,
  purpose: optStr,
  office_sought: optStr,
  committee_type: optStr,
  description: optStr,
  topic_tags_json: optStr,
  confidence_score: optNum,
  source_url: optStr,
  match_confidence: v.number(),
  matched_entity_id: optNum,
  is_duplicate_candidate: v.boolean(),
  raw_record_id: optNum,
  created_at: v.string(),
  updated_at: v.string(),
};

export default defineSchema({
  counters: defineTable({ name: v.string(), value: v.number() }).index("by_name", ["name"]),

  raw_records: defineTable({
    id: v.number(),
    source_name: optStr,
    source_system: v.string(),
    source_record_id: v.string(),
    raw_payload_json: v.string(),
    source_url: optStr,
    imported_at: optStr,
    ingested_at: v.string(),
  })
    .index("by_num", ["id"])
    .index("by_source_record", ["source_system", "source_record_id"]),

  normalized_transactions: defineTable(transactionFields)
    .index("by_num", ["id"])
    .index("by_source_record", ["source_system", "source_record_id"])
    .index("by_date", ["transaction_date"]),

  entities: defineTable({
    entity_type: v.string(),
    canonical_name: v.string(),
    normalized_name: v.string(),
    source_system: optStr,
    metadata_json: optStr,
    notes: optStr,
    created_at: v.string(),
    updated_at: v.string(),
  }).index("by_type_name", ["entity_type", "normalized_name"]),

  entity_aliases: defineTable({
    entity_id: v.id("entities"),
    alias_name: v.string(),
    normalized_alias: v.string(),
    alias: optStr,
    source: optStr,
    confidence: v.number(),
    confidence_score: optNum,
    created_at: v.string(),
  }).index("by_entity_alias", ["entity_id", "normalized_alias"]),

  entity_relationships: defineTable({
    from_entity_id: v.id("entities"),
    to_entity_id: v.id("entities"),
    relationship_type: v.string(),
    source_system: optStr,
    confidence_score: optNum,
    evidence_json: optStr,
    created_at: v.string(),
  }).index("by_edge", ["from_entity_id", "to_entity_id", "relationship_type"]),

  source_audit_logs: defineTable({
    id: v.number(),
    source_system: v.string(),
    operation_type: v.string(),
    query_json: optStr,
    started_at: v.string(),
    completed_at: optStr,
    status: v.string(),
    pages_processed: v.number(),
    raw_records_fetched: v.number(),
    inserted_count: v.number(),
    duplicate_count: v.number(),
    error_message: optStr,
  })
    .index("by_num", ["id"])
    .index("by_status", ["status", "started_at"])
    .index("by_completed", ["status", "completed_at"]),

  fec_query_runs: defineTable({
    id: v.number(),
    audit_log_id: optNum,
    query_json: v.string(),
    request_metadata_json: optStr,
    // The full result snapshot can be several MB, so it lives in file storage.
    result_storage_id: v.optional(v.id("_storage")),
    normalized_transaction_ids_json: optStr,
    status: v.string(),
    pages_processed: v.number(),
    raw_records_fetched: v.number(),
    inserted_count: v.number(),
    duplicate_count: v.number(),
    error_message: optStr,
    started_at: v.string(),
    completed_at: optStr,
  })
    .index("by_num", ["id"])
    .index("by_status", ["status", "started_at"]),

  data_quality_flags: defineTable({
    id: v.number(),
    transaction_id: optNum,
    flag_type: v.string(),
    severity: v.string(),
    message: v.string(),
    created_at: v.string(),
  })
    .index("by_num", ["id"])
    .index("by_transaction_flag", ["transaction_id", "flag_type"])
    .index("by_flag_type", ["flag_type"]),

  insight_runs: defineTable({
    insight_type: v.string(),
    input_json: optStr,
    output_text: optStr,
    source_record_ids_json: optStr,
    model_name: optStr,
    created_at: v.string(),
  }),

  watchlists: defineTable({
    id: v.number(),
    watchlist_type: optStr,
    name: v.string(),
    description: optStr,
    entity_id: optNum,
    filters_json: optStr,
    date_from: optStr,
    date_to: optStr,
    min_amount: optNum,
    sources: optStr,
    status: v.string(),
    cadence: v.string(),
    cycle: optStr,
    max_records: v.number(),
    enabled: v.boolean(),
    last_run_at: optStr,
    next_run_at: optStr,
    created_at: v.string(),
    updated_at: v.string(),
  }).index("by_num", ["id"]),

  watchlist_entities: defineTable({
    id: v.number(),
    watchlist_id: v.number(),
    entity_type: v.string(),
    entity_name: v.string(),
    normalized_entity_name: v.string(),
    notes: optStr,
  }).index("by_watchlist", ["watchlist_id"]),

  watchlist_runs: defineTable({
    id: v.number(),
    watchlist_id: v.number(),
    source_system: v.string(),
    status: v.string(),
    run_type: v.string(),
    started_at: v.string(),
    completed_at: optStr,
    pages_processed: v.number(),
    raw_records_fetched: v.number(),
    inserted_count: v.number(),
    duplicate_count: v.number(),
    matched_count: v.number(),
    fec_query_run_ids_json: optStr,
    audit_log_ids_json: optStr,
    error_message: optStr,
  })
    .index("by_num", ["id"])
    .index("by_watchlist", ["watchlist_id", "started_at"]),

  watchlist_run_transactions: defineTable({
    watchlist_run_id: v.number(),
    watchlist_id: v.number(),
    normalized_transaction_id: v.number(),
    matched_entity_name: optStr,
    matched_entity_type: optStr,
    matched_on_field: optStr,
    match_confidence: v.number(),
    match_reason: optStr,
    created_at: v.string(),
  }).index("by_run_txn", ["watchlist_run_id", "normalized_transaction_id"]),

  ai_summaries: defineTable({
    summary_type: v.string(),
    user_question: v.string(),
    answer: v.string(),
    source_filters_json: optStr,
    created_at: v.string(),
  }),

  audit_logs: defineTable({
    action_type: v.string(),
    actor: v.string(),
    payload_json: optStr,
    created_at: v.string(),
  }),

  saved_searches: defineTable({
    name: v.string(),
    filters_json: v.string(),
    created_at: v.string(),
    updated_at: v.string(),
  }),
});
