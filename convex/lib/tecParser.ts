// Port of backend/services/tec_parser.py (column mapping is pure; file reading happens in files.ts).
import { tokenSetRatio } from "./fuzz";
import { deterministicSourceRecordId } from "./normalizer";

const FIELD_CANDIDATES: Record<string, string[]> = {
  source_record_id: ["source record id", "record id", "transaction id", "tran id"],
  transaction_date: ["transaction date", "date", "contribution date", "receipt date", "expenditure date"],
  amount: ["amount", "contribution amount", "receipt amount", "expenditure amount", "monetary amount"],
  contributor_name: ["contributor name", "donor name", "name", "individual name"],
  contributor_entity_name: ["contributor entity name", "entity name", "organization name", "contributor organization"],
  contributor_employer: ["employer", "contributor employer"],
  contributor_city: ["city", "contributor city"],
  contributor_state: ["state", "contributor state"],
  contributor_zip: ["zip", "zipcode", "zip code", "contributor zip"],
  recipient_name: ["recipient", "recipient name", "candidate committee", "committee name", "payee name"],
  filer_id: ["filer id", "filer identification", "committee id"],
  filer_name: ["filer name", "filer", "committee name"],
  committee_name: ["committee name", "committee"],
  candidate_name: ["candidate name", "candidate"],
  party: ["party", "political party"],
  office: ["office", "office sought"],
  district: ["district"],
  transaction_type: ["transaction type", "record type", "type", "contribution type"],
  purpose: ["purpose", "description", "memo", "explanation"],
  description: ["description", "purpose", "memo", "explanation"],
  report_year: ["report year", "year"],
  form_type: ["form type", "report type"],
};

const REQUIRED_FIELDS = ["transaction_date", "amount"];
const RECIPIENT_FIELDS = ["recipient_name", "filer_name", "committee_name", "candidate_name"];

const canon = (value: string) =>
  String(value)
    .split("")
    .map((ch) => (/[\p{L}\p{N}]/u.test(ch) ? ch.toLowerCase() : " "))
    .join("")
    .split(/\s+/)
    .filter(Boolean)
    .join(" ");

export function detectTecMapping(columns: string[]) {
  const canonical = new Map<string, string>();
  for (const column of columns) canonical.set(canon(column), column);
  const mapping: Record<string, string | null> = {};
  const scores: number[] = [];
  for (const [field, candidates] of Object.entries(FIELD_CANDIDATES)) {
    let bestColumn: string | null = null;
    let bestScore = 0;
    for (const candidate of candidates) {
      const c = canon(candidate);
      if (canonical.has(c)) {
        bestColumn = canonical.get(c)!;
        bestScore = 1;
        break;
      }
      for (const [canonicalColumn, original] of canonical) {
        const score = tokenSetRatio(c, canonicalColumn) / 100;
        if (score > bestScore) {
          bestColumn = original;
          bestScore = score;
        }
      }
    }
    const threshold = field === "source_record_id" ? 0.9 : 0.78;
    if (bestScore >= threshold) {
      mapping[field] = bestColumn;
      scores.push(bestScore);
    } else mapping[field] = null;
  }
  const requiredScore = REQUIRED_FIELDS.filter((f) => mapping[f]).length / REQUIRED_FIELDS.length;
  const optionalScore = scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : 0;
  return { mapping, confidence: Math.round((requiredScore * 0.7 + optionalScore * 0.3) * 100) / 100 };
}

export function previewTec(columns: string[], rows: Record<string, any>[]) {
  const detected = detectTecMapping(columns);
  const warnings: string[] = [];
  const missing = REQUIRED_FIELDS.filter((f) => !detected.mapping[f]);
  if (!RECIPIENT_FIELDS.some((f) => detected.mapping[f])) missing.push("recipient_name");
  if (missing.length) warnings.push("Missing required mapping fields: " + missing.join(", "));
  if (detected.confidence < 0.65) warnings.push("Automatic mapping confidence is low. Review mappings before importing.");
  return { columns, mapping: detected.mapping, confidence: detected.confidence, warnings, preview_rows: rows.slice(0, 5) };
}

function transactionType(value: unknown) {
  const text = String(value || "contribution").trim().toLowerCase();
  if (text.startsWith("expend") || text.includes("expenditure")) return "expenditure";
  if (text.startsWith("loan")) return "loan";
  if (text.startsWith("pledge")) return "pledge";
  return "contribution";
}

export function parseTecRows(columns: string[], rows: Record<string, any>[], filename: string | null, manual?: Record<string, string> | null) {
  if (!rows.length) throw new Error("The uploaded TEC file has no data rows.");
  const detected = detectTecMapping(columns);
  const mapping: Record<string, string | null> = { ...detected.mapping, ...(manual || {}) };
  const missing = REQUIRED_FIELDS.filter((f) => !mapping[f]);
  if (!RECIPIENT_FIELDS.some((f) => mapping[f])) missing.push("recipient_name");
  if (missing.length) throw new Error("TEC import needs mappings for: " + missing.join(", "));
  const pick = (raw: Record<string, any>, field: string) => {
    const column = mapping[field];
    if (!column) return null;
    const value = raw[column];
    return value === undefined || value === null || (typeof value === "number" && Number.isNaN(value)) ? null : value;
  };
  const records = rows.map((raw) => {
    let sourceRecordId = pick(raw, "source_record_id");
    let generated = false;
    if (!sourceRecordId) {
      sourceRecordId = deterministicSourceRecordId("TEC", raw);
      generated = true;
    }
    return {
      source_system: "TEC",
      source_record_id: String(sourceRecordId),
      transaction_id: pick(raw, "source_record_id"),
      transaction_type: transactionType(pick(raw, "transaction_type")),
      transaction_date: pick(raw, "transaction_date"),
      amount: pick(raw, "amount"),
      contributor_name: pick(raw, "contributor_name"),
      contributor_entity_name: pick(raw, "contributor_entity_name"),
      contributor_employer: pick(raw, "contributor_employer"),
      contributor_city: pick(raw, "contributor_city"),
      contributor_state: pick(raw, "contributor_state"),
      contributor_zip: pick(raw, "contributor_zip"),
      recipient_name: pick(raw, "recipient_name") || pick(raw, "filer_name"),
      recipient_type: "Filer/Committee",
      filer_id: pick(raw, "filer_id"),
      filer_name: pick(raw, "filer_name"),
      committee_name: pick(raw, "committee_name") || pick(raw, "recipient_name"),
      candidate_name: pick(raw, "candidate_name"),
      party: pick(raw, "party"),
      office: pick(raw, "office"),
      district: pick(raw, "district"),
      report_year: pick(raw, "report_year"),
      form_type: pick(raw, "form_type"),
      purpose: pick(raw, "purpose"),
      description: pick(raw, "description") || pick(raw, "purpose"),
      source_url: filename,
      _raw_payload: raw,
      _generated_source_record_id: generated,
    };
  });
  const mapped = new Set(Object.values(mapping).filter(Boolean));
  const unmapped = columns.filter((c) => !mapped.has(c));
  const warnings = unmapped.length ? ["Unmapped TEC columns were preserved in raw payload only: " + unmapped.slice(0, 12).join(", ")] : [];
  return { records, mapping, confidence: detected.confidence, warnings };
}
