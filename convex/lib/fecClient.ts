// Port of backend/services/fec_client.py. Runs inside Convex actions (uses fetch).

export const FEC_BASE_URL = "https://api.open.fec.gov/v1/schedules/schedule_a/";
const MAX_OPENFEC_PER_PAGE = 100;
const RETRY_STATUSES = new Set([429, 500, 502, 503, 504]);

export class FECValidationError extends Error {}
export class FECRequestError extends Error {}

export type FECFetchResult = {
  records: Record<string, any>[];
  pages_processed: number;
  raw_records_fetched: number;
  query: Record<string, any>;
  errors: string[];
};

function toFecDate(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  const raw = String(value).trim().slice(0, 10);
  let m = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) return `${m[2]}/${m[3]}/${m[1]}`;
  m = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return `${m[1].padStart(2, "0")}/${m[2].padStart(2, "0")}/${m[3]}`;
  throw new Error(`Unsupported FEC date format: ${value}`);
}

function clean(value: unknown) {
  if (typeof value === "string") return value.trim() || null;
  return value ?? null;
}

function asList(value: unknown): unknown[] {
  if (value === null || value === undefined || value === "") return [];
  if (Array.isArray(value)) return value.filter((v) => v !== null && v !== "");
  return [value];
}

export function buildFecRequestParams(filters: Record<string, any>, apiKey?: string | null, lastIndexes?: Record<string, any> | null) {
  let perPage = Number(filters.per_page || MAX_OPENFEC_PER_PAGE);
  perPage = Math.max(1, Math.min(perPage, MAX_OPENFEC_PER_PAGE));
  const query: Record<string, any> = { sort: "-contribution_receipt_date", per_page: perPage };
  if (apiKey) query.api_key = apiKey;
  for (const key of [
    "contributor_name",
    "contributor_id",
    "contributor_employer",
    "contributor_state",
    "contributor_city",
    "committee_id",
    "candidate_id",
    "min_amount",
    "max_amount",
  ]) {
    const value = clean(filters[key]);
    if (value !== null) query[key] = value;
  }
  for (const key of ["min_date", "max_date"]) {
    const value = toFecDate(filters[key]);
    if (value) query[key] = value;
  }
  const cycles = asList(filters.two_year_transaction_period || filters.cycle);
  if (cycles.length) query.two_year_transaction_period = cycles.map(String);
  if (lastIndexes) for (const [k, v] of Object.entries(lastIndexes)) if (v !== null && v !== undefined) query[k] = v;
  return query;
}

export function redactQuery(query: Record<string, any>) {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(query)) out[k] = k === "api_key" ? "[REDACTED]" : v;
  return out;
}

export function sanitizeFecError(value: unknown): string {
  let text = String((value as any)?.message ?? value ?? "OpenFEC request failed.");
  text = text.replace(/([?&])api_key=[^&\s]+&?/gi, "$1");
  text = text.replace(/api_key=[^&\s]+/gi, "[REDACTED_API_KEY_PARAM]");
  text = text.replaceAll("?&", "?").replaceAll("&&", "&");
  const key = process.env.FEC_API_KEY;
  if (key) text = text.replaceAll(key, "[REDACTED]");
  return text.slice(0, 1000);
}

export function validateFecQuery(filters: Record<string, any>) {
  const cycles = asList(filters.two_year_transaction_period || filters.cycle);
  const specific = ["committee_id", "candidate_id", "contributor_id", "contributor_name", "contributor_employer"].some((f) =>
    clean(filters[f]),
  );
  if (cycles.length !== 1 && !specific) {
    throw new FECValidationError(
      "OpenFEC requires a single cycle/two-year transaction period unless the query includes a specific " +
        "committee, candidate, contributor name, contributor ID, or employer/company signal.",
    );
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function toSearchParams(query: Record<string, any>) {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (Array.isArray(v)) v.forEach((item) => params.append(k, String(item)));
    else params.append(k, String(v));
  }
  return params;
}

async function requestWithRetries(query: Record<string, any>, maxRetries = 6): Promise<any> {
  let lastError: unknown = null;
  let lastStatus: number | null = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 40_000);
      const response = await fetch(`${FEC_BASE_URL}?${toSearchParams(query)}`, { signal: controller.signal });
      clearTimeout(timer);
      lastStatus = response.status;
      if (!RETRY_STATUSES.has(response.status)) {
        if (!response.ok) {
          const detail = (await response.text()).slice(0, 500);
          throw new FECRequestError(`OpenFEC returned HTTP ${response.status}: ${sanitizeFecError(detail)}`);
        }
        return await response.json();
      }
      const retryAfter = response.headers.get("Retry-After");
      const sleepFor = retryAfter ? Number(retryAfter) : Math.min(30, 2 ** attempt);
      console.warn(`OpenFEC returned ${response.status}; retrying in ${sleepFor}s`);
      await sleep(sleepFor * 1000);
    } catch (error) {
      if (error instanceof FECRequestError) throw error;
      lastError = error;
      const sleepFor = Math.min(60, 2 ** attempt);
      console.warn(`OpenFEC request failed (${sanitizeFecError(error)}); retrying in ${sleepFor}s`);
      await sleep(sleepFor * 1000);
    }
  }
  if (lastError) throw new FECRequestError(sanitizeFecError(lastError));
  throw new FECRequestError(`OpenFEC returned HTTP ${lastStatus}.`);
}

export function normalizeFecRow(row: Record<string, any>) {
  const sourceRecordId = row.sub_id || row.transaction_id || row.image_number || row.file_number;
  const committeeName =
    row.committee_name || (row.committee && typeof row.committee === "object" ? row.committee.name : null) || null;
  const candidateName = row.candidate_name ?? null;
  return {
    source_system: "FEC",
    source_record_id: sourceRecordId ? String(sourceRecordId) : null,
    transaction_id: row.transaction_id,
    transaction_type: row.receipt_type || row.line_number,
    transaction_date: row.contribution_receipt_date,
    amount: row.contribution_receipt_amount,
    contributor_name: row.contributor_name,
    contributor_employer: row.contributor_employer,
    contributor_occupation: row.contributor_occupation,
    contributor_city: row.contributor_city,
    contributor_committee_id: row.contributor_id || null,
    contributor_state: row.contributor_state,
    contributor_zip: row.contributor_zip,
    committee_id: row.committee_id,
    recipient_committee_id: row.committee_id,
    committee_name: committeeName,
    candidate_id: row.candidate_id,
    candidate_name: candidateName,
    recipient_name: committeeName || candidateName,
    recipient_type: row.committee_type_full || row.committee_type || "Committee",
    party: row.party_full || row.party || row.committee_party || row.committee?.party_full,
    office: row.office || row.candidate_office,
    district: row.district || row.candidate_district,
    cycle: row.two_year_transaction_period,
    report_year: row.report_year,
    form_type: row.form_type,
    memo_text: row.memo_text,
    description: row.receipt_type_full || row.line_number_label,
    source_url: FEC_BASE_URL,
    _raw_payload: row,
  };
}

/**
 * Fetches OpenFEC Schedule A pages. `onPage` is called with each page's normalized
 * records so the caller can insert them as they arrive instead of holding everything.
 */
export async function fetchFecTransactions(
  filters: Record<string, any>,
  onPage: (records: Record<string, any>[]) => Promise<void>,
  apiKey?: string,
): Promise<Omit<FECFetchResult, "records">> {
  const key = apiKey || process.env.FEC_API_KEY;
  if (!key) throw new Error("FEC_API_KEY is required for OpenFEC ingestion.");
  validateFecQuery(filters);
  const maxRecords = Math.max(1, Number(filters.max_records || 5000));
  const errors: string[] = [];
  let pages = 0;
  let fetched = 0;
  let lastIndexes: Record<string, any> | null = null;
  const seen = new Set<string>();
  while (fetched < maxRecords) {
    const data = await requestWithRetries(buildFecRequestParams(filters, key, lastIndexes));
    // Memo entries (memo_code "X") restate amounts itemized elsewhere, such as a conduit's
    // attribution totals for earmarked gifts; FEC totals exclude them, so do we.
    const results: any[] = (data.results || []).filter((r: any) => r.memo_code !== "X");
    const rawCount: number = (data.results || []).length;
    pages += 1;
    const pageRecords = results.slice(0, maxRecords - fetched).map(normalizeFecRow);
    fetched += pageRecords.length;
    if (pageRecords.length) await onPage(pageRecords);
    const cursor = data.pagination?.last_indexes;
    if (!rawCount || !cursor) break;
    const cursorKey = JSON.stringify(Object.entries(cursor).sort());
    if (seen.has(cursorKey)) {
      errors.push("OpenFEC pagination cursor repeated; ingestion stopped to avoid an infinite loop.");
      break;
    }
    seen.add(cursorKey);
    lastIndexes = cursor;
    console.log(`Fetched OpenFEC page ${pages} with ${results.length} rows`);
  }
  return {
    pages_processed: pages,
    raw_records_fetched: fetched,
    query: redactQuery(buildFecRequestParams(filters)),
    errors,
  };
}
