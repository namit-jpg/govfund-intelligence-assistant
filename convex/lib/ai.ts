// Port of backend/services/ai_service.py and compliance_guard.py
import Anthropic from "@anthropic-ai/sdk";
import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import * as A from "./analytics";
import { runFecIngestion } from "./ingest";
import { topicLabelsFromJson } from "./normalizer";
import { parseJson, toJson } from "./records";
import { loadMeta, scanTransactions, transactionsByIds } from "./scan";
import { getWatchlist, linkedWatchlistTransactions, runWatchlist } from "./tracker";

type Ctx = Pick<ActionCtx, "runQuery" | "runMutation" | "storage">;

export const FOOTER =
  "This summary is based on public campaign finance records. It is for research and transparency only. " +
  "It does not infer donor intent, wrongdoing, bribery, pay-to-play activity, or direct corporate donations.";

const BRIEF_SECTIONS = [
  "Direct Answer",
  "Tracked Dataset Evidence",
  "Live OpenFEC Lookup",
  "Public Web Context",
  "Strategic Interpretation",
  "Coverage Limitations",
  "Recommended Next Research Steps",
];

const STOP_TERMS = new Set(
  "who what when where why how has have had donated donation donations contributed contribution contributions to from for in by the and or fec pac committee committees legislator legislators business businesses employer company compare comparison signal signals current record records data information show tell summarize summary pattern patterns explain explains matter matters which since most received receive candidates candidate recipients recipient give gave giving given top their they employees employee does look like recur recurring between about over much many money funds fund supported support supports".split(
    " ",
  ),
);

const CAVEAT =
  "FEC employer fields are employer/company signals reported by individual contributors; they are not proof of direct corporate donations.";

const BLOCK_PATTERNS = [
  "who should we donate to",
  "how do we influence",
  "target donors",
  "donor list",
  "contact information",
  "bribe",
  "pay to play",
  "pressure politician",
  "persuade voters",
  "campaign strategy",
  "political messaging",
  "generate outreach list",
];
const SAFE_ALT =
  "I can provide aggregated public-record trends and source-backed summaries, but I cannot help with donor solicitation, political targeting, or influence strategies.";

export function checkQuestion(question: string) {
  const q = (question || "").toLowerCase();
  for (const p of BLOCK_PATTERNS) if (q.includes(p)) return { allowed: false, reason: `Blocked policy topic: ${p}`, safe_alternative: SAFE_ALT };
  return { allowed: true, reason: "allowed", safe_alternative: SAFE_ALT };
}

export function aiStatus() {
  const configured = Boolean(process.env.ANTHROPIC_API_KEY);
  return {
    enabled: configured,
    web_context_enabled: configured,
    message: configured ? `Claude-backed briefing is configured (${process.env.ANTHROPIC_MODEL || DEFAULT_MODEL}).` : "AI is not configured. Add ANTHROPIC_API_KEY to enable AI briefing.",
  };
}

const strip = (s: string) => s.replace(/^[\s?.,:;!]+|[\s?.,:;!]+$/g, "");

function questionTerms(question: string): string[] {
  const q = question || "";
  const protectedPhrases = [...q.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  const proper = q.match(/\b[A-Z][A-Za-z.'-]+(?:\s+[A-Z][A-Za-z.'-]+){1,4}\b/g) || [];
  const words = q.match(/[A-Za-z][A-Za-z.'-]{2,}/g) || [];
  const terms: string[] = [];
  for (const value of [...protectedPhrases, ...proper, ...words]) {
    const parts = strip(value)
      .split(/\s+/)
      .map(strip)
      .filter((p) => p && !STOP_TERMS.has(p.toLowerCase()));
    const cleaned = parts.join(" ");
    if (!cleaned || STOP_TERMS.has(cleaned.toLowerCase()) || /^\d+$/.test(cleaned)) continue;
    if (!terms.some((t) => t.toLowerCase() === cleaned.toLowerCase())) terms.push(cleaned);
  }
  return terms.slice(0, 8);
}

export function inferFiltersFromQuestion(question: string) {
  const lower = (question || "").toLowerCase();
  // Search every source (FEC and Texas Ethics imports). A named year narrows to its FEC two-year
  // cycle (2023 -> 2024); Texas records carry no cycle, so "since 2023" must not drop them.
  const filters: Record<string, any> = { source_system: "All" };
  const years = [...new Set(question.match(/\b20\d{2}\b/g) || [])].sort();
  const sinceYear = /\b(since|after|from)\s+20\d{2}\b/i.test(question);
  if (years.length && !sinceYear) {
    const y = Number(years[years.length - 1]);
    filters.cycle = String(y % 2 ? y + 1 : y);
  }
  const terms = questionTerms(question);
  if (terms.length) filters.question_terms = terms;
  if (["recipient", "received", "gets donation", "got donation", "donated to", "to "].some((w) => lower.includes(w))) filters.question_focus = "recipient";
  else if (["employer", "business", "company", "competitor"].some((w) => lower.includes(w))) filters.question_focus = "employer";
  else filters.question_focus = "general";
  return filters;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

function counter(rows: Record<string, any>[], key: (r: Record<string, any>) => string | null | undefined) {
  const counts = new Map<string, number>();
  const amounts = new Map<string, number>();
  for (const row of rows) {
    const k = key(row);
    if (!k) continue;
    counts.set(k, (counts.get(k) || 0) + 1);
    amounts.set(k, (amounts.get(k) || 0) + Number(row.amount || 0));
  }
  return { counts, amounts };
}

const topByAmount = (c: ReturnType<typeof counter>, n = 15) =>
  [...c.amounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([name, amount]) => ({ name, count: c.counts.get(name) || 0, amount: round2(amount) }));

const mostCommon = (c: ReturnType<typeof counter>, n = 12) =>
  Object.fromEntries([...c.counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, n));

function monthly(rows: Record<string, any>[]) {
  const m = new Map<string, { amount: number; count: number }>();
  for (const row of rows) {
    if (!row.transaction_date) continue;
    const k = String(row.transaction_date).slice(0, 7);
    const cur = m.get(k) || { amount: 0, count: 0 };
    cur.amount += Number(row.amount || 0);
    cur.count += 1;
    m.set(k, cur);
  }
  return [...m.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([month, v]) => ({ month, amount: round2(v.amount), count: v.count }));
}

function topicCounts(rows: Record<string, any>[]) {
  const counts = new Map<string, number>();
  for (const row of rows) for (const t of topicLabelsFromJson(row.topic_tags_json)) counts.set(t, (counts.get(t) || 0) + 1);
  return Object.fromEntries([...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12));
}

function factsFromRows(rows: Record<string, any>[], context: Record<string, any>) {
  const today = new Date().toISOString().slice(0, 10);
  return {
    context,
    matching_record_count: rows.length,
    total_amount: round2(rows.reduce((s, r) => s + Number(r.amount || 0), 0)),
    monthly: monthly(rows),
    top_contributors: topByAmount(counter(rows, (r) => r.contributor_name)),
    top_employer_company_signals: topByAmount(counter(rows, (r) => r.contributor_employer)),
    top_recipients: topByAmount(counter(rows, (r) => r.recipient_name)),
    party_distribution: mostCommon(counter(rows, (r) => r.party)),
    state_distribution: mostCommon(counter(rows, (r) => r.contributor_state)),
    topic_distribution: topicCounts(rows),
    future_transaction_dates_in_matches: [...new Set(rows.map((r) => r.transaction_date).filter((d) => d && d > today))].sort().slice(0, 20),
    evidence_sample_records: [...rows]
      .sort((a, b) => Math.abs(Number(b.amount || 0)) - Math.abs(Number(a.amount || 0)))
      .slice(0, 30)
      .map((r) => ({
        source_record_id: r.source_record_id,
        date: r.transaction_date,
        amount: r.amount,
        contributor: r.contributor_name,
        employer_company_signal: r.contributor_employer || r.contributor_entity_name,
        recipient: r.recipient_name || r.committee_name || r.candidate_name,
        committee: r.committee_name,
        party: r.party,
        cycle: r.cycle,
      })),
    caveat: CAVEAT,
  } as Record<string, any>;
}

async function watchlistFacts(ctx: Ctx, watchlistId: number) {
  const watchlist = await getWatchlist(ctx, watchlistId);
  if (!watchlist) return null;
  const rows = await linkedWatchlistTransactions(ctx, watchlist);
  const facts = factsFromRows(rows, { watchlist_id: watchlistId, watchlist_name: watchlist.name, selection_method: "tracked_watchlist_records" });
  const latest = watchlist.latest_run;
  facts.selection_method = "tracked_watchlist_records";
  facts.watchlist = watchlist;
  facts.latest_tracker_run = latest
    ? {
        id: latest.id,
        status: latest.status,
        run_type: latest.run_type,
        started_at: latest.started_at,
        completed_at: latest.completed_at,
        raw_records_fetched: latest.raw_records_fetched,
        inserted_count: latest.inserted_count,
        duplicate_count: latest.duplicate_count,
        matched_count: latest.matched_count,
        error_message: latest.error_message,
      }
    : null;
  facts.tracker_evidence_label = "Based on tracked records linked to this monitoring list.";
  return facts;
}

async function fecRunFacts(ctx: Ctx, runId: number): Promise<Record<string, any> | null> {
  const run: Record<string, any> | null = await ctx.runQuery(internal.db.getFecRun, { id: runId });
  if (!run) return null;
  const ids = parseJson<number[]>(run.normalized_transaction_ids_json, []).filter(Boolean);
  const rows = ids.length ? await transactionsByIds(ctx, ids) : [];
  const facts = factsFromRows(rows, {});
  delete facts.context;
  delete facts.matching_record_count;
  delete facts.top_contributors;
  delete facts.future_transaction_dates_in_matches;
  const evidence = [...rows]
    .sort((a, b) => Number(b.amount || 0) - Number(a.amount || 0))
    .slice(0, 20)
    .map((r) => ({
      source_record_id: r.source_record_id,
      date: r.transaction_date,
      amount: r.amount,
      employer_company_signal: r.contributor_employer,
      contributor: r.contributor_name,
      recipient: r.recipient_name,
      party: r.party,
    }));
  delete facts.evidence_sample_records;
  return {
    fec_query_run_id: run.id,
    query: parseJson(run.query_json, {}),
    status: run.status,
    pages_processed: run.pages_processed,
    raw_records_fetched: run.raw_records_fetched,
    inserted_count: run.inserted_count,
    duplicate_count: run.duplicate_count,
    record_count_in_snapshot: run.raw_records_fetched,
    normalized_records_available: rows.length,
    ...facts,
    evidence_sample_high_value_records: evidence,
  } as Record<string, any>;
}

async function buildQuestionFacts(ctx: Ctx, question: string, filters: Record<string, any>): Promise<Record<string, any>> {
  if (filters.watchlist_id) {
    const facts = (await watchlistFacts(ctx, Number(filters.watchlist_id))) || {};
    return { ...facts, question, selection_method: "tracked_watchlist_records" } as Record<string, any>;
  }
  if (filters.fec_query_run_id) {
    const facts = await fecRunFacts(ctx, Number(filters.fec_query_run_id));
    if (facts) return { ...facts, question, selection_method: "selected_fec_snapshot" } as Record<string, any>;
    const rows = await scanTransactions(ctx, filters);
    return {
      kpis: A.kpisFromRows(rows, await loadMeta(ctx)),
      source_split: A.sourceSplit(rows),
      top_recipients: A.topBy(rows, "recipient_name", 10),
      top_employer_company_signals: A.topEmployers(rows, 10),
      topic_distribution: A.topicDistribution(rows),
      high_value_records: A.recentHighValue(rows, 25),
      caveat: CAVEAT,
      question,
      selection_method: "selected_fec_snapshot",
    } as Record<string, any>;
  }
  const merged = { ...inferFiltersFromQuestion(question), ...filters };
  const scanFilters: Record<string, any> = {};
  if (merged.source_system && merged.source_system !== "All") scanFilters.source_system = merged.source_system;
  if (merged.cycle) scanFilters.cycle = String(merged.cycle);
  if (merged.question_terms) scanFilters.question_terms = merged.question_terms;
  const rows = (await scanTransactions(ctx, scanFilters)).sort((a, b) => {
    const d = String(b.transaction_date || "").localeCompare(String(a.transaction_date || ""));
    return d || Number(b.amount || 0) - Number(a.amount || 0);
  });
  const facts = factsFromRows(rows.slice(0, 250), merged);
  facts.question = question;
  facts.selection_method = "question_inferred_local_fec_search";
  if (!rows.length) {
    facts.coverage_note =
      "No matching local ingested FEC records were found for the inferred terms. " +
      "No matching local ingested contribution records were found for the inferred terms. " +
      "Web/news context may still help identify aliases, offices, committees, and next searches, but it is not contribution evidence.";
    facts.suggested_next_data_pull = {
      source: "OpenFEC Schedule A",
      cycle: merged.cycle ?? null,
      search_terms: merged.question_terms || [],
      recommended_filters:
        "Use candidate/committee/recipient-specific OpenFEC identifiers when available; otherwise run a narrowed recipient or committee search and review aliases.",
    };
  }
  return facts;
}

function safeLiveFecQuery(question: string, facts: Record<string, any>) {
  const context = facts.context || inferFiltersFromQuestion(question);
  const terms: string[] = context.question_terms || [];
  if (!terms.length) return null;
  const query: Record<string, any> = { source_system: "FEC", per_page: 100, max_records: 100 };
  if (context.cycle) query.two_year_transaction_period = String(context.cycle);
  const first = terms[0];
  if (/^C\d{8}$/i.test(first)) query.committee_id = first;
  else if (/^[HSP]\d[A-Z0-9]{7}$/i.test(first)) query.candidate_id = first;
  else if (context.question_focus === "employer") query.contributor_employer = first;
  else return null;
  return query;
}

async function liveFecFallback(ctx: Ctx, question: string, facts: Record<string, any>) {
  if (!process.env.FEC_API_KEY) return { status: "skipped", reason: "FEC_API_KEY is not configured." };
  const query = safeLiveFecQuery(question, facts);
  if (!query) {
    return {
      status: "skipped",
      reason: "No safe committee ID, candidate ID, or employer/company signal could be inferred for a constrained OpenFEC lookup.",
    };
  }
  try {
    const outcome = await runFecIngestion(ctx, query, { operationType: "ai_live_fec_lookup" });
    return {
      status: outcome.status,
      query,
      fec_query_run_id: outcome.fec_query_run_id,
      pages_processed: outcome.pages_processed,
      raw_records_fetched: outcome.raw_records_fetched,
      inserted_count: outcome.inserted_count,
      duplicate_count: outcome.duplicate_count,
      errors: outcome.errors.slice(0, 5),
    };
  } catch (error) {
    return { status: "failed", query, error: (error as Error).message };
  }
}

export const DEFAULT_MODEL = "claude-haiku-5-5";
const MAX_PAUSE_RESUMES = 3;

const SYSTEM_PROMPT =
  "You are a senior campaign-finance intelligence analyst for a client-facing portal. " +
  "Your job is to produce insight-rich, client-useful analysis from local FEC/TEC records plus clearly labeled public web context. " +
  "Be specific, strategic, candid about gaps, non-accusatory, and useful for an executive or legal review audience.";

function analystInstructions(question: string, facts: Record<string, any>, includeWeb: boolean) {
  const webGuidance = includeWeb
    ? "You have a web_search tool. Use it for recent, reputable public context: independent news, local political reporting, campaign-finance trackers (OpenSecrets, FollowTheMoney, Ballotpedia), FEC pages, state ethics portals and public-affairs reporting. " +
      "Prefer third-party and public-record sources over company or campaign marketing pages. Focus on the named people, companies, PACs, committees, offices and policy topics, and on likely aliases or committees to search next. " +
      "Never treat web results as contribution evidence: a contribution is only established if it appears in the local facts. "
    : "Web search was not requested for this question; say so in the Public Web Context section. ";
  return (
    "Answer like a sharp campaign-finance intelligence analyst, not a database narrator. " +
    "Use local public-record facts for donation/transaction claims. " +
    "If facts.selection_method is tracked_watchlist_records, lead with 'Based on tracked records' and explain the tracker run date/counts. " +
    webGuidance +
    "Use facts.live_fec_lookup to explain whether a live OpenFEC lookup was attempted, completed, skipped, or failed. " +
    "Start with a direct answer. If local contribution facts do not answer the question, say that clearly, then use public context to explain what is known and what exact data pull would close the gap. " +
    "Use source_record_id values as evidence references when discussing specific records. " +
    "Do not invent records, use general model knowledge as evidence, or infer donor intent. " +
    "Do not allege bribery, corruption, pay-to-play, illegality, or direct corporate donations unless a provided source explicitly proves that. " +
    "When FEC employer fields are relevant, call them employer/company signals reported by individual contributors. " +
    "Write a client-ready analyst memo, roughly 900-1,500 words when enough facts/context exist. " +
    "Each section should contain multiple detailed bullets or short paragraphs, not one-line observations. " +
    "For each major claim, explain what was observed, why it may matter, what source or record supports it, and what uncertainty remains. " +
    "Use named entities, amounts, dates/months, source IDs, local record counts, industry context, public-policy relevance, and concrete next research steps. " +
    "Make comparisons where possible: who appears more active, which recipients recur, whether activity is concentrated or diffuse, whether timing looks clustered, and whether a pattern is likely a data-coverage issue. " +
    "Avoid generic boilerplate. In the Public Web Context section, cite the URLs you used as markdown links. " +
    `Return markdown with exactly these sections as level-2 headings: ${BRIEF_SECTIONS.join(", ")}.\n\n` +
    `Question: ${question}\n` +
    `Facts JSON: ${JSON.stringify(facts)}`
  );
}

function collectCitations(content: Anthropic.ContentBlock[]) {
  const out: { title?: string | null; url: string }[] = [];
  for (const block of content) {
    if (block.type === "text") {
      for (const c of block.citations || []) if (c.type === "web_search_result_location") out.push({ title: c.title, url: c.url });
    } else if (block.type === "web_search_tool_result" && Array.isArray(block.content)) {
      for (const r of block.content) if (r.type === "web_search_result") out.push({ title: r.title, url: r.url });
    }
  }
  const seen = new Set<string>();
  return out.filter((c) => c.url && !seen.has(c.url) && seen.add(c.url)).slice(0, 12);
}

/** One Claude call: local facts in the prompt, Anthropic's server-side web search for public context. */
async function runAnalyst(question: string, facts: Record<string, any>, includeWeb: boolean) {
  const client = new Anthropic();
  const model = process.env.ANTHROPIC_MODEL || DEFAULT_MODEL;
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: analystInstructions(question, facts, includeWeb) }];
  const tools: Anthropic.ToolUnion[] = includeWeb ? [{ type: "web_search_20250305", name: "web_search", max_uses: 5 }] : [];
  const content: Anthropic.ContentBlock[] = [];
  let message: Anthropic.Message | null = null;
  for (let attempt = 0; attempt <= MAX_PAUSE_RESUMES; attempt++) {
    const stream = client.messages.stream({ model, max_tokens: 16000, system: SYSTEM_PROMPT, messages, tools });
    message = await stream.finalMessage();
    content.push(...message.content);
    if (message.stop_reason !== "pause_turn") break;
    // A long server-tool turn paused: send it back so Claude can continue where it stopped.
    messages.push({ role: "assistant", content: message.content });
  }
  if (!message) throw new Error("No response from Claude.");
  if (message.stop_reason === "refusal") throw new Error("Claude declined to answer this question.");
  const text = content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("")
    .trim();
  const searches = content.filter((b) => b.type === "server_tool_use").length;
  const citations = collectCitations(content);
  const webContext = includeWeb
    ? { enabled: true, status: "ok", searches, citations }
    : { enabled: false, status: "not_requested", searches: 0, citations: [] };
  return { text, model, webContext, truncated: message.stop_reason === "max_tokens" };
}

export async function generateBrief(ctx: Ctx, question: string, filtersIn: Record<string, any>, insightType = "custom_question"): Promise<Record<string, any>> {
  const guard = checkQuestion(question);
  if (!guard.allowed) {
    return { enabled: true, mode: "compliance_block", message: guard.safe_alternative, output_text: guard.safe_alternative, facts: [], compliance_footer: FOOTER };
  }
  if (!process.env.ANTHROPIC_API_KEY) {
    return { enabled: false, mode: "disabled", message: "AI is not configured. Add ANTHROPIC_API_KEY to enable AI briefing.", output_text: "", facts: [], compliance_footer: FOOTER };
  }
  const filters = { ...(filtersIn || {}) };
  const includeWeb = filters.include_web_context !== false;
  delete filters.include_web_context;
  let facts: Record<string, any> = await buildQuestionFacts(ctx, question, filters);
  let liveLookup: Record<string, any> = { status: "not_needed" };
  let evidence = facts.matching_record_count || facts.normalized_records_available || 0;
  if (filters.watchlist_id && !evidence) {
    try {
      liveLookup = { status: "tracker_refresh", result: await runWatchlist(ctx, Number(filters.watchlist_id), "ai_fallback", true) };
      facts = await buildQuestionFacts(ctx, question, filters);
      evidence = facts.matching_record_count || facts.normalized_records_available || 0;
    } catch (error) {
      liveLookup = { status: "tracker_refresh_failed", error: String((error as Error).message || error) };
    }
  }
  if (!evidence) {
    liveLookup = await liveFecFallback(ctx, question, facts);
    if (["completed", "partial"].includes(liveLookup.status)) facts = await buildQuestionFacts(ctx, question, filters);
  }
  facts.live_fec_lookup = liveLookup;
  try {
    const result = await runAnalyst(question, facts, includeWeb);
    facts.web_context = result.webContext;
    const sourceIds = [...(facts.high_value_records || []), ...(facts.evidence_sample_records || []), ...(facts.evidence_sample_high_value_records || [])]
      .map((r: any) => r.source_record_id)
      .filter(Boolean);
    await ctx.runMutation(internal.db.storeInsightRun, {
      insight_type: insightType,
      input_json: toJson({ filters }),
      output_text: result.text,
      source_record_ids_json: toJson(sourceIds),
      model_name: result.model,
    });
    return {
      enabled: true,
      mode: "anthropic",
      message: result.truncated ? "AI briefing was cut off at the length limit." : "AI briefing generated from selected ingested records.",
      output_text: result.text,
      facts,
      web_context: result.webContext,
      compliance_footer: FOOTER,
    };
  } catch (error) {
    let detail = (error as Error).message || String(error);
    if (error instanceof Anthropic.RateLimitError) detail = "Claude is rate limited right now. Try again in a minute.";
    else if (error instanceof Anthropic.AuthenticationError) detail = "The Anthropic API key was rejected.";
    return { enabled: true, mode: "error", message: `AI generation failed: ${detail}`, output_text: "", facts, web_context: null, compliance_footer: FOOTER };
  }
}
