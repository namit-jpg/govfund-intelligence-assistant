// Port of repository.py (record preparation), data_quality.py and serialisation helpers.
import { deterministicSourceRecordId, hashName, maskPersonName, stableStringify, tagTransactionTopics } from "./normalizer";

export const nowIso = () => new Date().toISOString();

export function toJson(value: unknown): string {
  return stableStringify(value);
}

export function parseJson<T>(value: string | null | undefined, fallback: T): T {
  try {
    return value ? (JSON.parse(value) as T) : fallback;
  } catch {
    return fallback;
  }
}

/** Returns YYYY-MM-DD or null. Accepts YYYY-MM-DD, MM/DD/YYYY, YYYY/MM/DD, ISO datetimes, Date and Excel serials. */
export function parseDate(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date) return isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
  const text = String(value).trim();
  const candidates = [text.slice(0, 10), text];
  for (const candidate of candidates) {
    let m = candidate.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (m) return valid(+m[1], +m[2], +m[3]);
    m = candidate.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (m) return valid(+m[3], +m[1], +m[2]);
    m = candidate.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/);
    if (m) return valid(+m[1], +m[2], +m[3]);
  }
  return null;
}

function valid(y: number, m: number, d: number): string | null {
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return date.toISOString().slice(0, 10);
}

export function parseAmount(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(String(value).replaceAll("$", "").replaceAll(",", "").trim());
  return Number.isFinite(n) ? n : null;
}

function cleanString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text || null;
}

export const STRING_FIELDS = [
  "transaction_id",
  "transaction_type",
  "contributor_name",
  "contributor_employer",
  "contributor_committee_id",
  "contributor_entity_name",
  "contributor_occupation",
  "contributor_city",
  "contributor_state",
  "contributor_zip",
  "recipient_name",
  "recipient_type",
  "committee_id",
  "committee_name",
  "recipient_committee_id",
  "candidate_id",
  "candidate_name",
  "filer_id",
  "filer_name",
  "party",
  "office",
  "district",
  "cycle",
  "report_year",
  "form_type",
  "memo_text",
  "purpose",
  "office_sought",
  "committee_type",
  "description",
  "source_url",
] as const;

export type PreparedRecord = {
  normalized: Record<string, any>;
  rawPayloadJson: string;
  generated: boolean;
  flags: QualityFlag[];
};

export function prepareNormalizedRecord(record: Record<string, any>, sourceSystem: string, sourceUrl?: string | null): PreparedRecord {
  const normalized: Record<string, any> = {};
  for (const [key, value] of Object.entries(record)) if (!key.startsWith("_")) normalized[key] = value;
  normalized.source_system = sourceSystem;
  const rawPayload = record._raw_payload || normalized;
  let generated = Boolean(record._generated_source_record_id);
  if (!cleanString(normalized.source_record_id)) {
    normalized.source_record_id = deterministicSourceRecordId(sourceSystem, rawPayload);
    generated = true;
  }
  normalized.source_record_id = String(normalized.source_record_id);
  normalized.transaction_date = parseDate(normalized.transaction_date);
  normalized.amount = parseAmount(normalized.amount);
  for (const field of STRING_FIELDS) normalized[field] = cleanString(normalized[field]);

  const contributor = normalized.contributor_name;
  normalized.contributor_name_masked = maskPersonName(contributor || "");
  normalized.contributor_name_hash = hashName(contributor || "");

  if (!normalized.committee_id && normalized.recipient_committee_id) normalized.committee_id = normalized.recipient_committee_id;
  if (!normalized.recipient_committee_id && normalized.committee_id) normalized.recipient_committee_id = normalized.committee_id;
  if (!normalized.committee_name && normalized.recipient_name) normalized.committee_name = normalized.recipient_name;
  if (!normalized.recipient_name) {
    normalized.recipient_name = normalized.committee_name || normalized.candidate_name || normalized.filer_name || null;
  }
  normalized.topic_tags_json = toJson(tagTransactionTopics(normalized));
  normalized.confidence_score = typeof normalized.confidence_score === "number" ? normalized.confidence_score || 1.0 : 1.0;
  void sourceUrl;

  // Keep only schema columns.
  const allowed: Record<string, any> = {
    source_system: normalized.source_system,
    source_record_id: normalized.source_record_id,
    transaction_date: normalized.transaction_date,
    amount: normalized.amount,
    contributor_name_masked: normalized.contributor_name_masked,
    contributor_name_hash: normalized.contributor_name_hash,
    topic_tags_json: normalized.topic_tags_json,
    confidence_score: normalized.confidence_score,
  };
  for (const field of STRING_FIELDS) allowed[field] = normalized[field];

  return {
    normalized: allowed,
    rawPayloadJson: toJson(rawPayload),
    generated,
    flags: evaluateTransactionQuality(allowed, generated),
  };
}

export type QualityFlag = { flag_type: string; severity: string; message: string };

export function evaluateTransactionQuality(record: Record<string, any>, generatedSourceRecordId = false): QualityFlag[] {
  const flags: QualityFlag[] = [];
  const add = (flag_type: string, severity: string, message: string) => flags.push({ flag_type, severity, message });
  if (record.amount === null || record.amount === undefined || record.amount === "") {
    add("missing_amount", "warning", "Transaction amount is missing.");
  } else if (Number(record.amount) < 0) {
    add("negative_amount", "warning", "Transaction amount is negative.");
  }
  const txDate = parseDate(record.transaction_date);
  if (!txDate) add("missing_transaction_date", "warning", "Transaction date is missing or invalid.");
  else if (txDate > nowIso().slice(0, 10)) add("future_transaction_date", "error", "Transaction date is in the future.");
  if (!(record.contributor_name || record.contributor_entity_name || record.contributor_employer)) {
    add("missing_contributor", "warning", "Contributor or employer/company signal is missing.");
  }
  if (!(record.recipient_name || record.committee_name || record.candidate_name || record.filer_name)) {
    add("missing_recipient", "warning", "Recipient, committee, candidate, or filer is missing.");
  }
  if (!record.source_record_id) add("missing_source_record_id", "error", "Source record ID is missing.");
  if (generatedSourceRecordId) {
    add("generated_source_record_id", "warning", "No source record ID was available; a deterministic hash was generated from raw fields.");
  }
  for (const field of ["source_system", "source_record_id"]) {
    if (!String(record[field] ?? "").trim()) add("suspiciously_empty_required_field", "error", `Required field ${field} is empty.`);
  }
  return flags;
}

/** Turns a Convex document into the JSON shape the FastAPI API returned (no _id/_creationTime, nulls kept). */
export function serialize<T extends Record<string, any>>(doc: T | null | undefined, fields?: readonly string[]): Record<string, any> {
  if (!doc) return {};
  const out: Record<string, any> = {};
  const keys = fields ?? Object.keys(doc);
  for (const key of keys) {
    if (key.startsWith("_")) continue;
    out[key] = doc[key] ?? null;
  }
  return out;
}

export const TRANSACTION_COLUMNS = [
  "id",
  "source_system",
  "source_record_id",
  "transaction_id",
  "transaction_type",
  "transaction_date",
  "amount",
  "contributor_name",
  "contributor_name_masked",
  "contributor_name_hash",
  "contributor_employer",
  "contributor_committee_id",
  "contributor_entity_name",
  "contributor_occupation",
  "contributor_city",
  "contributor_state",
  "contributor_zip",
  "recipient_name",
  "recipient_type",
  "committee_id",
  "committee_name",
  "recipient_committee_id",
  "candidate_id",
  "candidate_name",
  "filer_id",
  "filer_name",
  "party",
  "office",
  "district",
  "cycle",
  "report_year",
  "form_type",
  "memo_text",
  "purpose",
  "office_sought",
  "committee_type",
  "description",
  "topic_tags_json",
  "confidence_score",
  "source_url",
  "match_confidence",
  "matched_entity_id",
  "is_duplicate_candidate",
  "raw_record_id",
  "created_at",
  "updated_at",
] as const;

export const TRANSACTION_LIST_FIELDS = [
  "id",
  "source_system",
  "source_record_id",
  "transaction_id",
  "transaction_type",
  "transaction_date",
  "amount",
  "contributor_name",
  "contributor_employer",
  "contributor_entity_name",
  "contributor_city",
  "contributor_state",
  "recipient_name",
  "committee_id",
  "committee_name",
  "candidate_id",
  "candidate_name",
  "party",
  "office",
  "district",
  "cycle",
  "topic_tags_json",
  "confidence_score",
] as const;

export const serializeTransaction = (doc: any) => serialize(doc, TRANSACTION_COLUMNS);
