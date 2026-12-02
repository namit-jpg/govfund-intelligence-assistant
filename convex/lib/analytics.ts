// Port of backend/services/analytics_service.py, working on rows already loaded from Convex.
import { normalizeName, topicLabelsFromJson } from "./normalizer";
import { serializeTransaction } from "./records";

export type Row = Record<string, any>;
export type Meta = {
  last_successful_ingestion: string | null;
  latest_source_audit_status: string | null;
  data_quality_warning_count: number;
};

const round2 = (n: number) => Math.round(n * 100) / 100;
const amt = (row: Row) => Number(row.amount || 0);
const month = (row: Row) => String(row.transaction_date).slice(0, 7);

/** Python ordering: transaction_date desc nulls last, id desc. */
export function byDateDesc(a: Row, b: Row) {
  if (a.transaction_date !== b.transaction_date) {
    if (!a.transaction_date) return 1;
    if (!b.transaction_date) return -1;
    return a.transaction_date < b.transaction_date ? 1 : -1;
  }
  return (b.id || 0) - (a.id || 0);
}

function countMostCommon(map: Map<string, number>, limit?: number) {
  const entries = [...map.entries()].sort((a, b) => b[1] - a[1]);
  return limit ? entries.slice(0, limit) : entries;
}

function inc(map: Map<string, number>, key: string, by = 1) {
  map.set(key, (map.get(key) || 0) + by);
}

export function kpisFromRows(rows: Row[], meta: Meta) {
  const total = rows.reduce((s, r) => s + amt(r), 0);
  const signal = (r: Row) => r.contributor_employer || r.contributor_entity_name;
  return {
    total_records: rows.length,
    total_contribution_amount: round2(total),
    fec_records: rows.filter((r) => r.source_system === "FEC").length,
    tec_records: rows.filter((r) => r.source_system === "TEC").length,
    unique_employer_company_signals: new Set(rows.map(signal).filter(Boolean)).size,
    unique_contributors: new Set(rows.map((r) => r.contributor_name).filter(Boolean)).size,
    unique_recipients: new Set(rows.map((r) => r.recipient_name).filter(Boolean)).size,
    last_successful_ingestion: meta.last_successful_ingestion,
    latest_source_audit_status: meta.latest_source_audit_status,
    data_quality_warning_count: meta.data_quality_warning_count,
    total_amount: round2(total),
    transaction_count: rows.length,
    unique_employers: new Set(rows.map((r) => r.contributor_employer).filter(Boolean)).size,
    federal_amount: round2(rows.filter((r) => r.source_system === "FEC").reduce((s, r) => s + amt(r), 0)),
    texas_amount: round2(rows.filter((r) => r.source_system === "TEC").reduce((s, r) => s + amt(r), 0)),
  };
}

export function monthlyTrend(rows: Row[]) {
  const grouped = new Map<string, { month: string; source_system: string; total_amount: number; transaction_count: number }>();
  for (const row of rows) {
    if (!row.transaction_date) continue;
    const key = `${month(row)}|${row.source_system}`;
    const current = grouped.get(key) || { month: month(row), source_system: row.source_system, total_amount: 0, transaction_count: 0 };
    current.total_amount += amt(row);
    current.transaction_count += 1;
    grouped.set(key, current);
  }
  return [...grouped.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, v]) => ({ ...v, total_amount: round2(v.total_amount) }));
}

export function topBy(rows: Row[], attr: string, limit = 10) {
  const grouped = new Map<string, { total: number; count: number; sources: Set<string> }>();
  for (const row of rows) {
    const value = row[attr];
    if (!value) continue;
    const current = grouped.get(value) || { total: 0, count: 0, sources: new Set<string>() };
    current.total += amt(row);
    current.count += 1;
    current.sources.add(row.source_system);
    grouped.set(value, current);
  }
  return [...grouped.entries()]
    .map(([value, s]) => ({
      [attr]: value,
      total_amount: round2(s.total),
      transaction_count: s.count,
      source_system: [...s.sources].sort().join(", "),
    }))
    .sort((a, b) => b.total_amount - a.total_amount)
    .slice(0, limit);
}

export function topEmployers(rows: Row[], limit = 10) {
  const grouped = new Map<string, { total: number; count: number; sources: Set<string> }>();
  for (const row of rows) {
    const value = row.contributor_employer || row.contributor_entity_name;
    if (!value) continue;
    const current = grouped.get(value) || { total: 0, count: 0, sources: new Set<string>() };
    current.total += amt(row);
    current.count += 1;
    current.sources.add(row.source_system);
    grouped.set(value, current);
  }
  return [...grouped.entries()]
    .map(([value, s]) => ({
      contributor_employer: value,
      employer_company_signal: value,
      total_amount: round2(s.total),
      transaction_count: s.count,
      source_system: [...s.sources].sort().join(", "),
    }))
    .sort((a, b) => b.total_amount - a.total_amount)
    .slice(0, limit);
}

export function sourceSplit(rows: Row[]) {
  const grouped = new Map<string, { total: number; count: number }>();
  for (const row of rows) {
    const current = grouped.get(row.source_system) || { total: 0, count: 0 };
    current.total += amt(row);
    current.count += 1;
    grouped.set(row.source_system, current);
  }
  return [...grouped.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([source_system, v]) => ({ source_system, total_amount: round2(v.total), transaction_count: v.count }));
}

export const partyDistribution = (rows: Row[]) => topBy(rows, "party", 20);

export function geoDistribution(rows: Row[]) {
  const states = new Map<string, number>();
  const cities = new Map<string, number>();
  for (const row of rows) {
    if (row.contributor_state) inc(states, row.contributor_state);
    if (row.contributor_city) inc(cities, row.contributor_city);
  }
  return {
    states: countMostCommon(states, 15).map(([state, transaction_count]) => ({ state, transaction_count })),
    cities: countMostCommon(cities, 15).map(([city, transaction_count]) => ({ city, transaction_count })),
  };
}

export function topicDistribution(rows: Row[]) {
  const counts = new Map<string, number>();
  const totals = new Map<string, number>();
  for (const row of rows) {
    for (const label of topicLabelsFromJson(row.topic_tags_json)) {
      inc(counts, label);
      inc(totals, label, amt(row));
    }
  }
  return countMostCommon(counts).map(([topic_tag, transaction_count]) => ({
    topic_tag,
    transaction_count,
    total_amount: round2(totals.get(topic_tag) || 0),
  }));
}

export function availableReportMonths(rows: Row[]) {
  return [...new Set(rows.filter((r) => r.transaction_date).map(month))].sort().reverse();
}

export function recentHighValue(rows: Row[], limit = 10) {
  // Python: amount desc nulls last, transaction_date desc nulls last.
  return [...rows]
    .sort((a, b) => {
      if (a.amount !== b.amount) {
        if (a.amount == null) return 1;
        if (b.amount == null) return -1;
        return b.amount - a.amount;
      }
      return byDateDesc(a, b);
    })
    .slice(0, limit)
    .map(serializeTransaction);
}

export function buildOverview(rows: Row[], meta: Meta) {
  return {
    kpis: kpisFromRows(rows, meta),
    monthly_trend: monthlyTrend(rows),
    source_split: sourceSplit(rows),
    top_employers: topEmployers(rows, 25),
    top_recipients: topBy(rows, "recipient_name", 25),
    party_distribution: topBy(rows, "party", 20),
    topic_distribution: topicDistribution(rows),
    geo_distribution: geoDistribution(rows),
    size_distribution: sizeDistribution(rows),
    employer_groups: employerGroups(rows, 12),
    top_contributors: topBy(rows, "contributor_name", 10),
    recent_high_value: [...rows]
      .sort((a, b) => amt(b) - amt(a) || String(b.transaction_date || "").localeCompare(String(a.transaction_date || "")))
      .slice(0, 25)
      .map(serializeTransaction),
  };
}

const fmtMoney = (n: number) => "$" + Math.round(n).toLocaleString("en-US");

export function buildMonthlyExecutiveReport(allRows: Row[], meta: Meta, reportMonth?: string | null) {
  const months = availableReportMonths(allRows);
  const selected = reportMonth || months[0] || null;
  if (!selected) {
    return {
      report_month: null,
      headline: "No reportable real activity is available yet.",
      summary: "Ingest OpenFEC records or import official TEC CSV/XLSX files to generate a deterministic monthly report.",
      highlights: [],
      risks: ["No records are currently available in the selected dataset."],
      recommended_actions: ["Configure FEC_API_KEY or import official TEC data."],
      compliance_note: "Reports are limited to source-backed public records and cautious interpretation.",
    };
  }
  const rows = allRows.filter(
    (r) => r.transaction_date && r.transaction_date >= `${selected}-01` && r.transaction_date < `${selected}-32`,
  );
  const kpis = kpisFromRows(rows, meta);
  const recipients = topBy(rows, "recipient_name", 3);
  const employers = topEmployers(rows, 3);
  return {
    report_month: selected,
    headline: `Source-backed contribution activity for ${selected}`,
    summary:
      `The current dataset contains ${fmtMoney(kpis.total_amount)} across ${kpis.transaction_count} records for ${selected}, ` +
      `covering ${kpis.unique_recipients} recipients and ${kpis.unique_employer_company_signals} employer/company signals.`,
    highlights: [
      `${kpis.transaction_count} records totaling ${fmtMoney(kpis.total_amount)} were captured in ${selected}.`,
      `Top recipient: ${recipients[0]?.recipient_name ?? "not available"}.`,
      `Top employer/company signal: ${employers[0]?.employer_company_signal ?? "not available"}.`,
    ],
    risks: [
      "FEC employer fields identify employer names reported by individual contributors, not direct corporate donations.",
      "Public-record activity can lag reporting deadlines and source updates.",
      "Topic tags are deterministic keyword signals and should be reviewed before external circulation.",
    ],
    recommended_actions: [
      "Review source evidence for high-value or infrastructure-adjacent records.",
      "Export filtered records for counsel or client review.",
      "Run narrower ingestion filters where coverage gaps are suspected.",
    ],
    top_recipients: recipients,
    top_employers: employers,
    source_split: sourceSplit(rows),
    compliance_note: "No wrongdoing, donor intent, or direct corporate contribution is inferred.",
  };
}

const ilike = (v: unknown, t: string) => v != null && String(v).toLowerCase().includes(t.toLowerCase());

export function companyDossier(allRows: Row[], employer: string) {
  const target = normalizeName(employer);
  const rows = allRows.filter((r) => normalizeName(r.contributor_employer || r.contributor_entity_name || "") === target);
  const filtered = allRows.filter((r) => ilike(r.contributor_employer, employer));
  const dates = rows.map((r) => r.transaction_date).filter(Boolean).sort();
  return {
    name: employer,
    kpis: {
      matched_records: rows.length,
      total_amount: round2(rows.reduce((s, r) => s + amt(r), 0)),
      unique_contributors: new Set(rows.map((r) => r.contributor_name).filter(Boolean)).size,
      unique_recipients: new Set(rows.map((r) => r.recipient_name).filter(Boolean)).size,
      date_range: [dates[0] ?? null, dates[dates.length - 1] ?? null],
    },
    source_split: sourceSplit(filtered),
    monthly_timeline: monthlyTrend(filtered),
    top_recipients: topBy(filtered, "recipient_name", 10),
    party_distribution: partyDistribution(filtered),
    topic_distribution: topicDistribution(filtered),
    top_contributors: topBy(rows, "contributor_name", 10),
    high_value_records: [...rows].sort((a, b) => amt(b) - amt(a)).slice(0, 25).map(serializeTransaction),
    recent_records: [...rows]
      .sort((a, b) => String(b.transaction_date || "").localeCompare(String(a.transaction_date || "")))
      .slice(0, 25)
      .map(serializeTransaction),
  };
}

export function recipientDossier(allRows: Row[], recipient: string) {
  const target = normalizeName(recipient);
  const rows = allRows.filter(
    (r) => normalizeName(r.recipient_name || r.committee_name || r.candidate_name || r.filer_name || "") === target,
  );
  const filtered = allRows.filter((r) =>
    ["recipient_name", "committee_name", "candidate_name", "filer_name"].some((f) => ilike(r[f], recipient)),
  );
  return {
    name: recipient,
    kpis: {
      matched_records: rows.length,
      total_amount: round2(rows.reduce((s, r) => s + amt(r), 0)),
      unique_contributors: new Set(rows.map((r) => r.contributor_name).filter(Boolean)).size,
      unique_employer_company_signals: new Set(rows.map((r) => r.contributor_employer || r.contributor_entity_name).filter(Boolean)).size,
      party: rows.find((r) => r.party)?.party ?? null,
      office: rows.find((r) => r.office)?.office ?? null,
      district: rows.find((r) => r.district)?.district ?? null,
    },
    monthly_timeline: monthlyTrend(filtered),
    top_employers: topEmployers(filtered, 10),
    top_contributors: topBy(rows, "contributor_name", 10),
    topic_distribution: topicDistribution(filtered),
    source_evidence: [...rows]
      .sort((a, b) => String(b.transaction_date || "").localeCompare(String(a.transaction_date || "")))
      .slice(0, 50)
      .map(serializeTransaction),
  };
}

export function networkData(rows: Row[], maxNodes = 40) {
  const links = new Map<string, number>();
  const nodeTotals = new Map<string, number>();
  const link = (a: string, b: string, value: number) => inc(links, `${a}\u0000${b}`, value);
  for (const row of rows) {
    const signal = row.contributor_employer || row.contributor_entity_name;
    const contributor = row.contributor_name;
    const recipient = row.recipient_name || row.committee_name || row.candidate_name || row.filer_name;
    const topics = topicLabelsFromJson(row.topic_tags_json).slice(0, 2);
    const amount = amt(row);
    if (signal && contributor) {
      link(`Signal: ${signal}`, `Contributor: ${contributor}`, amount);
      inc(nodeTotals, `Signal: ${signal}`, amount);
      inc(nodeTotals, `Contributor: ${contributor}`, amount);
    }
    if (contributor && recipient) {
      link(`Contributor: ${contributor}`, `Recipient: ${recipient}`, amount);
      inc(nodeTotals, `Recipient: ${recipient}`, amount);
    }
    for (const topic of topics.length ? topics : ["Unknown"]) {
      if (recipient) {
        link(`Recipient: ${recipient}`, `Topic: ${topic}`, amount);
        inc(nodeTotals, `Topic: ${topic}`, amount);
      }
    }
  }
  const labels = countMostCommon(nodeTotals, maxNodes)
    .map(([label]) => label)
    .sort();
  const index = new Map(labels.map((label, i) => [label, i]));
  const filteredLinks = [];
  for (const [key, value] of links) {
    const [src, dst] = key.split("\u0000");
    if (index.has(src) && index.has(dst) && value > 0) {
      filteredLinks.push({ source: index.get(src), target: index.get(dst), value: round2(value), source_label: src, target_label: dst });
    }
  }
  return { nodes: labels, links: filteredLinks };
}

const SIZE_BUCKETS: Array<[string, number, number]> = [
  ["Under $200", -Infinity, 200],
  ["$200–499", 200, 500],
  ["$500–999", 500, 1000],
  ["$1K–2.9K", 1000, 3000],
  ["$3K–9.9K", 3000, 10000],
  ["$10K+", 10000, Infinity],
];

/** How many records and dollars fall in each contribution-size band. */
export function sizeDistribution(rows: Row[]) {
  return SIZE_BUCKETS.map(([bucket, lo, hi]) => {
    const inBucket = rows.filter((r) => r.amount != null && r.amount >= lo && r.amount < hi);
    return { bucket, transaction_count: inBucket.length, total_amount: round2(inBucket.reduce((s, r) => s + amt(r), 0)) };
  });
}

const NON_EMPLOYERS = new Set(["NA", "N A", "NONE", "RETIRED", "SELF EMPLOYED", "SELFEMPLOYED", "SELF", "NOT EMPLOYED", "UNEMPLOYED", "INFORMATION REQUESTED", "HOMEMAKER", "STUDENT"]);

/** Employer signals merged across spelling variants ("RABA KISTNER, INC." and "Raba Kistner Inc" are one group). */
export function employerGroups(rows: Row[], limit = 12) {
  const groups = new Map<string, { total: number; count: number; variants: Map<string, number>; contributors: Set<string> }>();
  for (const row of rows) {
    if (String(row.transaction_type || "").toLowerCase() === "expenditure") continue; // a PAC's own spending is not an employer signal
    const raw = row.contributor_employer || row.contributor_entity_name;
    const key = normalizeName(raw || "");
    if (!key || NON_EMPLOYERS.has(key)) continue;
    const g = groups.get(key) || { total: 0, count: 0, variants: new Map(), contributors: new Set() };
    g.total += amt(row);
    g.count += 1;
    g.variants.set(raw, (g.variants.get(raw) || 0) + 1);
    if (row.contributor_name) g.contributors.add(row.contributor_name);
    groups.set(key, g);
  }
  return [...groups.values()]
    .map((g) => ({
      employer: [...g.variants.entries()].sort((a, b) => b[1] - a[1])[0][0],
      variants: g.variants.size,
      total_amount: round2(g.total),
      transaction_count: g.count,
      unique_contributors: g.contributors.size,
    }))
    .sort((a, b) => b.total_amount - a.total_amount)
    .slice(0, limit);
}
