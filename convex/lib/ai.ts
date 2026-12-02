// Port of backend/services/ai_service.py and compliance_guard.py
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
  "who what when where why how has have had donated donation donations contributed contribution contributions to from for in by the and or fec pac committee committees legislator legislators business businesses employer company compare comparison signal signals current record records data information show tell summarize summary pattern patterns explain explains matter matters".split(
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
  const configured = Boolean(process.env.OPENAI_API_KEY);
  return {
    enabled: configured,
    web_context_enabled: configured,
    message: configured ? "OpenAI-backed briefing is configured." : "AI is not configured. Add OPENAI_API_KEY to enable AI briefing.",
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
  const filters: Record<string, any> = { source_system: "FEC" };
  const years = [...new Set(question.match(/\b20\d{2}\b/g) || [])].sort();
  if (years.length) filters.cycle = years[years.length - 1];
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
  if (first.toUpperCase().startsWith("C")) query.committee_id = first;
  else if (/^[A-Za-z]\d+$/.test(first)) query.candidate_id = first;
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

function extractResponseText(payload: any): string {
  if (payload.output_text) return String(payload.output_text);
  const parts: string[] = [];
  for (const item of payload.output || []) {
    if (item.type !== "message") continue;
    for (const content of item.content || []) if (["output_text", "text"].includes(content.type) && content.text) parts.push(String(content.text));
  }
  return parts.join("\n").trim();
}

function extractCitations(payload: any) {
  const citations: { title?: string; url: string }[] = [];
  for (const item of payload.output || []) {
    if (item.type !== "message") continue;
    for (const content of item.content || [])
      for (const a of content.annotations || []) if (a.type === "url_citation") citations.push({ title: a.title, url: a.url });
  }
  for (const s of payload.sources || []) if (s.url) citations.push({ title: s.title, url: s.url });
  const seen = new Set<string>();
  return citations.filter((c) => c.url && !seen.has(c.url) && seen.add(c.url)).slice(0, 10);
}

async function buildWebContext(question: string, facts: Record<string, any>) {
  if (!process.env.OPENAI_API_KEY) return { enabled: false, status: "disabled", summary: "", citations: [] };
  const terms = facts.context?.question_terms || [];
  const evidenceCount = facts.matching_record_count || facts.normalized_records_available || 0;
  const prompt =
    "Search the web for recent, reputable public context that could make the answer more insightful. " +
    "Prioritize independent news coverage, local political reporting, campaign-finance trackers, watchdog/nonprofit sources, public-record explainers, and official government records. " +
    "Useful examples include OpenSecrets, FollowTheMoney, Ballotpedia, FEC pages, state ethics portals, reputable local news, national political news, and public affairs reporting. " +
    "Avoid relying primarily on company websites, campaign marketing pages, press releases, or generic corporate bios unless they are needed only to identify an entity. " +
    "Do not claim any contribution happened unless it appears in the provided local FEC/TEC facts. " +
    "Clearly separate public background context from verified contribution facts, but include useful strategic context: office sought, public profile, policy areas, industry relevance, controversies if reported by reputable sources, and likely aliases/committees to search next. " +
    "Focus on the named people, companies, PACs, committees, offices, and policy topics in the question. " +
    "Return a detailed context memo with citations, not a short answer. Prefer third-party and public-record citations over self-published company/campaign pages. Do not make accusations.\n\n" +
    `Question: ${question}\n` +
    `Extracted local-data terms: ${JSON.stringify(terms)}\n` +
    `Local matching record count: ${evidenceCount}\n` +
    `Local top recipients: ${JSON.stringify((facts.top_recipients || []).slice(0, 5))}\n` +
    `Local top employer/company signals: ${JSON.stringify((facts.top_employer_company_signals || []).slice(0, 5))}`;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 90_000);
    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      signal: controller.signal,
      headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: process.env.OPENAI_WEB_MODEL || process.env.OPENAI_MODEL || "gpt-5-mini",
        tools: [{ type: process.env.OPENAI_WEB_SEARCH_TOOL || "web_search" }],
        tool_choice: "auto",
        input: prompt,
      }),
    });
    clearTimeout(timer);
    if (!response.ok) return { enabled: true, status: "error", summary: "", citations: [], error: `Web context failed with HTTP ${response.status}.` };
    const payload = await response.json();
    return { enabled: true, status: "ok", summary: extractResponseText(payload).slice(0, 12000), citations: extractCitations(payload) };
  } catch (error) {
    return { enabled: true, status: "error", summary: "", citations: [], error: String((error as Error).message || error) };
  }
}

export async function generateBrief(ctx: Ctx, question: string, filtersIn: Record<string, any>, insightType = "custom_question"): Promise<Record<string, any>> {
  const guard = checkQuestion(question);
  if (!guard.allowed) {
    return { enabled: true, mode: "compliance_block", message: guard.safe_alternative, output_text: guard.safe_alternative, facts: [], compliance_footer: FOOTER };
  }
  if (!process.env.OPENAI_API_KEY) {
    return { enabled: false, mode: "disabled", message: "AI is not configured. Add OPENAI_API_KEY to enable AI briefing.", output_text: "", facts: [], compliance_footer: FOOTER };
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
  const webContext = includeWeb ? await buildWebContext(question, facts) : { enabled: false, status: "not_requested", summary: "", citations: [] };
  facts.web_context = webContext;
  const modelName = process.env.OPENAI_MODEL || "gpt-5-mini";
  try {
    const userPrompt =
      "Answer like a sharp campaign-finance intelligence analyst, not a database narrator. " +
      "Use local public-record facts for donation/transaction claims. " +
      "If facts.selection_method is tracked_watchlist_records, lead with 'Based on tracked records' and explain the tracker run date/counts. " +
      "Use web_context for broader strategic context, entity background, issue relevance, likely aliases, committees, offices, and next research angles. " +
      "Use facts.live_fec_lookup to explain whether a live OpenFEC lookup was attempted, completed, skipped, or failed. " +
      "Do not treat web/news context as verified contribution evidence, but do use it to make the analysis more insightful. " +
      "Start with a direct answer. If local contribution facts do not answer the question, say that clearly, then use web context to explain what is known publicly and what exact data pull would close the gap. " +
      "Use source_record_id values as evidence references when discussing specific records. " +
      "Do not invent records, use general model knowledge as evidence, or infer donor intent. " +
      "Do not allege bribery, corruption, pay-to-play, illegality, or direct corporate donations unless a provided source explicitly proves that. " +
      "When FEC employer fields are relevant, call them employer/company signals reported by individual contributors. " +
      "Be substantially more verbose than a short summary. Write a client-ready analyst memo, roughly 900-1,500 words when enough facts/context exist. " +
      "Each section should contain multiple detailed bullets or short paragraphs, not one-line observations. " +
      "For each major claim, explain: what was observed, why it may matter, what source or record supports it, and what uncertainty remains. " +
      "Use named entities, amounts, dates/months, source IDs, local record counts, industry context, public-policy relevance, and concrete next research steps. " +
      "Make comparisons where possible: who appears more active, which recipients recur, whether activity is concentrated or diffuse, whether the timing looks clustered, and whether the pattern is likely a data-coverage issue. " +
      "Avoid generic boilerplate. Make the output feel like something a public affairs, government relations, or legal/compliance team could actually use. " +
      "For the Relevant Public Context section, cite web URLs from web_context.citations when available and say if web context failed or was not requested. " +
      `Return markdown with exactly these sections: ${BRIEF_SECTIONS.join(", ")}.\n\n` +
      `Question: ${question}\n` +
      `Facts JSON: ${JSON.stringify(facts)}`;
    const body: Record<string, any> = {
      model: modelName,
      messages: [
        {
          role: "system",
          content:
            "You are a senior campaign-finance intelligence analyst for a client-facing portal. " +
            "Your job is to produce insight-rich, client-useful analysis from local FEC/TEC records plus clearly labeled public web context. " +
            "Be specific, strategic, candid about gaps, non-accusatory, and useful for an executive or legal review audience.",
        },
        { role: "user", content: userPrompt },
      ],
    };
    if (!modelName.toLowerCase().startsWith("gpt-5")) body.temperature = 0.05;
    const response = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`OpenAI returned HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`);
    const payload = await response.json();
    const output: string = payload.choices?.[0]?.message?.content || "";
    const sourceIds = [...(facts.high_value_records || []), ...(facts.evidence_sample_records || []), ...(facts.evidence_sample_high_value_records || [])]
      .map((r: any) => r.source_record_id)
      .filter(Boolean);
    await ctx.runMutation(internal.db.storeInsightRun, {
      insight_type: insightType,
      input_json: toJson({ filters }),
      output_text: output,
      source_record_ids_json: toJson(sourceIds),
      model_name: modelName,
    });
    return {
      enabled: true,
      mode: "openai",
      message: "AI briefing generated from selected ingested records.",
      output_text: output,
      facts,
      web_context: webContext,
      compliance_footer: FOOTER,
    };
  } catch (error) {
    return {
      enabled: true,
      mode: "error",
      message: `AI generation failed: ${(error as Error).message}`,
      output_text: "",
      facts,
      web_context: webContext,
      compliance_footer: FOOTER,
    };
  }
}
