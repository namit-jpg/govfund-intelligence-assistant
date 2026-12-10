// Port of analytics_service.apply_filters and tracker_service._watchlist_sql_filter as an in-memory predicate.
import { parseDate } from "./records";

export type Filters = Record<string, any>;

export type WatchlistEntityClause = {
  entity_name: string;
  entity_type: string;
  committee_id?: string | null;
  candidate_id?: string | null;
  /** Limits a committee entity to contributions from donors in this state (e.g. Texas donors to the national PAC). */
  state?: string | null;
};

const stateOk = (row: Record<string, any>, entity: WatchlistEntityClause) =>
  !entity.state || String(row.contributor_state || "").toUpperCase() === String(entity.state).toUpperCase();

const ilike = (value: unknown, term: string) =>
  value !== null && value !== undefined && String(value).toLowerCase().includes(term.toLowerCase());

const Q_FIELDS = [
  "contributor_name",
  "contributor_employer",
  "contributor_entity_name",
  "recipient_name",
  "committee_name",
  "candidate_name",
  "filer_name",
  "source_record_id",
];

const present = (value: unknown) => value !== null && value !== undefined && value !== "";

export function matchesFilters(row: Record<string, any>, filters: Filters): boolean {
  const f = filters || {};
  if (f.q) {
    const raw = String(f.q).trim();
    let phrase = false;
    if (raw) phrase = Q_FIELDS.some((field) => ilike(row[field], raw));
    const tokens = raw.split(/\s+/).filter((part) => part.length >= 3);
    let token = false;
    if (tokens.length > 1) token = tokens.slice(0, 5).every((t) => Q_FIELDS.some((field) => ilike(row[field], t)));
    if (raw && !(phrase || token)) return false;
  }
  if (f.source_system && f.source_system !== "All" && row.source_system !== f.source_system) return false;
  if (present(f.min_amount) && !(row.amount != null && row.amount >= Number(f.min_amount))) return false;
  if (present(f.max_amount) && !(row.amount != null && row.amount <= Number(f.max_amount))) return false;
  if (f.min_date) {
    const d = parseDate(f.min_date);
    if (!row.transaction_date || !d || row.transaction_date < d) return false;
  }
  if (f.max_date) {
    const d = parseDate(f.max_date);
    if (!row.transaction_date || !d || row.transaction_date > d) return false;
  }
  if (f.contributor_name && !ilike(row.contributor_name, f.contributor_name)) return false;
  if (f.contributor_employer && !ilike(row.contributor_employer, f.contributor_employer)) return false;
  if (f.recipient) {
    const t = String(f.recipient);
    if (!["recipient_name", "committee_name", "candidate_name", "filer_name"].some((field) => ilike(row[field], t))) return false;
  }
  if (f.party && !ilike(row.party, f.party)) return false;
  if (f.state && row.contributor_state !== f.state) return false;
  if (f.city && !ilike(row.contributor_city, f.city)) return false;
  if (f.cycle && row.cycle !== String(f.cycle)) return false;
  if (f.transaction_type && !ilike(row.transaction_type, f.transaction_type)) return false;
  if (f.topic_tag && f.topic_tag !== "All" && !ilike(row.topic_tags_json, f.topic_tag)) return false;
  if (f.report_month) {
    const month = String(f.report_month);
    if (!row.transaction_date || row.transaction_date < `${month}-01` || row.transaction_date >= `${month}-32`) return false;
  }
  if (Array.isArray(f.ids)) {
    if (!f.ids.includes(row.id)) return false;
  }
  if (Array.isArray(f.watchlist_entities) && f.watchlist_entities.length) {
    if (!matchesWatchlistEntities(row, f.watchlist_entities)) return false;
  }
  if (Array.isArray(f.question_terms) && f.question_terms.length) {
    if (!matchesQuestionTerms(row, f.question_terms)) return false;
  }
  return true;
}

function matchesWatchlistEntities(row: Record<string, any>, entities: WatchlistEntityClause[]): boolean {
  let hadClause = false;
  for (const entity of entities) {
    const name = (entity.entity_name || "").trim();
    if (!name) continue;
    hadClause = true;
    const type = (entity.entity_type || "").toUpperCase();
    if (["EMPLOYER_SIGNAL", "COMPANY_SIGNAL", "BUSINESS"].includes(type)) {
      if (ilike(row.contributor_employer, name) || ilike(row.contributor_entity_name, name)) return true;
    } else if (
      ilike(row.recipient_name, name) ||
      ilike(row.committee_name, name) ||
      ilike(row.candidate_name, name) ||
      ilike(row.filer_name, name) ||
      ilike(row.contributor_entity_name, name)
    ) {
      return true;
    }
    if (entity.committee_id && ((row.committee_id === entity.committee_id && stateOk(row, entity)) || row.contributor_committee_id === entity.committee_id)) return true;
    if (entity.candidate_id && row.candidate_id === entity.candidate_id) return true;
    if (/^C\d{8}$/i.test(name)) {
      if (row.committee_id === name && stateOk(row, entity)) return true;
    } else if (/^[HSP]\d[A-Z0-9]{7}$/i.test(name)) {
      if (row.candidate_id === name) return true;
    }
  }
  return !hadClause;
}

const QUESTION_FIELDS = [
  "contributor_name",
  "contributor_employer",
  "contributor_entity_name",
  "recipient_name",
  "committee_name",
  "candidate_name",
  "filer_name",
];

function anyField(row: Record<string, any>, term: string) {
  return QUESTION_FIELDS.some((field) => ilike(row[field], term));
}

/** ai_service._rows_for_question term matching. */
function matchesQuestionTerms(row: Record<string, any>, terms: string[]): boolean {
  const phraseTerms = terms.filter((t) => t.includes(" "));
  const singleTerms = terms.filter((t) => !t.includes(" "));
  const clauses: Array<() => boolean> = [];
  for (const term of phraseTerms.slice(0, 3)) {
    clauses.push(() => anyField(row, term));
    const tokens = term.split(/\s+/).filter((p) => p.length >= 3);
    if (tokens.length > 1) clauses.push(() => tokens.every((t) => anyField(row, t)));
  }
  if (!clauses.length) for (const term of singleTerms.slice(0, 5)) clauses.push(() => anyField(row, term));
  if (!clauses.length) return false;
  return clauses.some((c) => c());
}
