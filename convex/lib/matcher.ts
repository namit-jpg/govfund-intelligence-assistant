// Port of backend/services/entity_matcher.py
import { ratio } from "./fuzz";
import { normalizeName } from "./normalizer";

export type WatchlistEntityPayload = { entity_name: string; entity_type?: string; [key: string]: unknown };
export type WatchlistPayload = { id: number; name: string; entities: WatchlistEntityPayload[] };

export type Match = {
  matched_entity_name: string | null;
  matched_entity_type: string;
  match_confidence: number;
  match_reason: string;
  matched_on_field: string | null;
  comparison_value: string | null;
  confidence_label: string;
};

export function confidenceLabel(score: number): string {
  if (score >= 95) return "High";
  if (score >= 85) return "Medium";
  if (score > 0) return "Low";
  return "No Match";
}

function exactMatch(value: string, entities: WatchlistEntityPayload[]) {
  const normalized = normalizeName(value);
  for (const entity of entities) {
    const name = entity.entity_name || "";
    if (normalized === normalizeName(name)) {
      return { matched_entity_name: name, matched_entity_type: entity.entity_type || "employer", match_confidence: 100, match_reason: "exact" };
    }
  }
  return null;
}

function fuzzyMatch(value: string, entities: WatchlistEntityPayload[], threshold = 85) {
  const normalized = normalizeName(value);
  let best: [number, WatchlistEntityPayload] | null = null;
  for (const entity of entities) {
    const score = ratio(normalized, normalizeName(entity.entity_name || ""));
    if (score >= threshold && (!best || score > best[0])) best = [score, entity];
  }
  if (!best) return null;
  return {
    matched_entity_name: best[1].entity_name,
    matched_entity_type: best[1].entity_type || "employer",
    match_confidence: best[0],
    match_reason: "fuzzy",
  };
}

export function matchTransactionToWatchlist(transaction: Record<string, any>, watchlist: WatchlistPayload): Match {
  const entities = watchlist.entities || [];
  for (const key of ["contributor_employer", "recipient_name", "candidate_name"]) {
    const value = transaction[key];
    if (!value) continue;
    const match = exactMatch(value, entities) || fuzzyMatch(value, entities);
    if (match) {
      return { ...match, matched_on_field: key, comparison_value: value, confidence_label: confidenceLabel(match.match_confidence) };
    }
  }
  return {
    matched_entity_name: null,
    matched_entity_type: "unknown",
    match_confidence: 0,
    match_reason: "no_match",
    matched_on_field: null,
    comparison_value: null,
    confidence_label: confidenceLabel(0),
  };
}

export function buildMatchExplanation(match: Match, watchlistName?: string | null): string {
  if (!match.matched_entity_name) return "No watchlist entity cleared the similarity threshold for this transaction.";
  const fieldName = (match.matched_on_field || "transaction field").replaceAll("_", " ");
  const label = confidenceLabel(Number(match.match_confidence || 0));
  const fragment = watchlistName ? ` in ${watchlistName}` : "";
  if (match.match_reason === "exact") {
    return `${label} confidence exact match on ${fieldName}${fragment}: "${match.comparison_value}" exactly matches "${match.matched_entity_name}" after normalization.`;
  }
  return `${label} confidence fuzzy match on ${fieldName}${fragment}: "${match.comparison_value}" is ${Math.round(match.match_confidence)}% similar to "${match.matched_entity_name}" after normalizing punctuation, casing, and spacing.`;
}
