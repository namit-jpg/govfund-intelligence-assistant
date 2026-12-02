"use node";
// Spreadsheet work (XLSX exports and TEC CSV/XLSX imports) runs in the Node runtime for memory headroom.
import { v } from "convex/values";
import * as XLSX from "xlsx";
import { internal } from "./_generated/api";
import { internalAction } from "./_generated/server";
import * as A from "./lib/analytics";
import { insertRecords } from "./lib/ingest";
import { parseJson, serializeTransaction, toJson } from "./lib/records";
import { loadMeta, scanTransactions } from "./lib/scan";
import { COMPLIANCE_NOTES } from "./lib/tables";
import { previewTec, parseTecRows } from "./lib/tecParser";
import { getWatchlist, linkedWatchlistTransactions, matchedTransactionPayload } from "./lib/tracker";

const MAX_CELL = 32000;

function cleanCell(value: unknown) {
  if (value === null || value === undefined) return null;
  if (typeof value === "object") value = JSON.stringify(value);
  if (typeof value === "string" && value.length > MAX_CELL) return value.slice(0, MAX_CELL);
  return value;
}

function sheet(rows: Record<string, any>[]) {
  return XLSX.utils.json_to_sheet(rows.map((row) => Object.fromEntries(Object.entries(row).map(([k, val]) => [k, cleanCell(val)]))));
}

type ExecutiveReport = { headline?: string; summary?: string; compliance_note?: string; highlights?: string[]; risks?: string[]; recommended_actions?: string[] } | null;

/** build_excel_export() */
function buildWorkbook(parts: {
  kpis: Record<string, any>;
  monthly: Record<string, any>[];
  topRecipients: Record<string, any>[];
  topEmployers: Record<string, any>[];
  transactions: Record<string, any>[];
  sourceSplit?: Record<string, any>[];
  executiveReport?: ExecutiveReport;
  auditLogs?: Record<string, any>[] | null;
  qualityFlags?: Record<string, any>[] | null;
  rawRecords?: Record<string, any>[] | null;
}) {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    wb,
    sheet([{ summary: "GovFund Intelligence Assistant export", note: "All rows are sourced from ingested public records." }]),
    "Executive Summary",
  );
  XLSX.utils.book_append_sheet(wb, sheet([parts.kpis]), "KPI Snapshot");
  XLSX.utils.book_append_sheet(wb, sheet(parts.monthly), "Monthly Trend");
  XLSX.utils.book_append_sheet(wb, sheet(parts.topRecipients), "Top Recipients");
  XLSX.utils.book_append_sheet(wb, sheet(parts.topEmployers), "Top Employers");
  if (parts.sourceSplit?.length) XLSX.utils.book_append_sheet(wb, sheet(parts.sourceSplit), "Source Split");
  const report = parts.executiveReport;
  if (report) {
    const rows = [
      { section: "headline", content: report.headline || "" },
      { section: "summary", content: report.summary || "" },
      { section: "compliance_note", content: report.compliance_note || "" },
      ...(report.highlights || []).map((content) => ({ section: "highlight", content })),
      ...(report.risks || []).map((content) => ({ section: "risk", content })),
      ...(report.recommended_actions || []).map((content) => ({ section: "recommended_action", content })),
    ];
    XLSX.utils.book_append_sheet(wb, sheet(rows), "Monthly Executive Report");
  }
  XLSX.utils.book_append_sheet(wb, sheet(parts.transactions), "Filtered Transactions");
  if (parts.rawRecords) XLSX.utils.book_append_sheet(wb, sheet(parts.rawRecords), "Raw Records");
  if (parts.auditLogs) XLSX.utils.book_append_sheet(wb, sheet(parts.auditLogs), "Source Audit Logs");
  if (parts.qualityFlags) XLSX.utils.book_append_sheet(wb, sheet(parts.qualityFlags), "Data Quality Flags");
  XLSX.utils.book_append_sheet(wb, sheet(COMPLIANCE_NOTES.map((compliance_notes) => ({ compliance_notes }))), "Compliance Notes");
  return writeXlsx(wb);
}

function writeXlsx(wb: XLSX.WorkBook): Blob {
  const buffer: Buffer = XLSX.write(wb, { type: "buffer", bookType: "xlsx", compression: true });
  return new Blob([new Uint8Array(buffer)], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

function trackerAggregates(rows: Record<string, any>[]) {
  const amt = (r: Record<string, any>) => Number(r.amount || 0);
  const monthly = new Map<string, any>();
  for (const row of rows) {
    if (!row.transaction_date) continue;
    const month = String(row.transaction_date).slice(0, 7);
    const cur = monthly.get(month) || { month, source_system: row.source_system, total_amount: 0, transaction_count: 0 };
    cur.total_amount += amt(row);
    cur.transaction_count += 1;
    monthly.set(month, cur);
  }
  const kpis = {
    total_records: rows.length,
    total_contribution_amount: Math.round(rows.reduce((s, r) => s + amt(r), 0) * 100) / 100,
    unique_recipients: new Set(rows.map((r) => r.recipient_name).filter(Boolean)).size,
    unique_employer_company_signals: new Set(rows.map((r) => r.contributor_employer || r.contributor_entity_name).filter(Boolean)).size,
    fec_records: rows.filter((r) => r.source_system === "FEC").length,
    tec_records: rows.filter((r) => r.source_system === "TEC").length,
  };
  const recipients = A.topBy(rows, "recipient_name", 25).map(({ source_system, ...rest }) => (void source_system, rest));
  const employers = A.topEmployers(rows, 25).map(({ source_system, ...rest }) => (void source_system, rest));
  return {
    kpis,
    monthly: [...monthly.values()].sort((a, b) => (a.month < b.month ? -1 : 1)),
    recipients,
    employers,
    sourceSplit: A.sourceSplit(rows),
  };
}

/** Builds one of the XLSX exports and returns the storage id of the file. */
export const buildXlsx = internalAction({
  args: {
    kind: v.union(v.literal("transactions"), v.literal("watchlist"), v.literal("full"), v.literal("fecRun")),
    filters: v.optional(v.any()),
    id: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    let blob: Blob;
    if (args.kind === "transactions") {
      const filters = args.filters || {};
      const rows = await scanTransactions(ctx, filters);
      const meta = await loadMeta(ctx);
      blob = buildWorkbook({
        kpis: A.kpisFromRows(rows, meta),
        monthly: A.monthlyTrend(rows),
        topRecipients: A.topBy(rows, "recipient_name", 25),
        topEmployers: A.topEmployers(rows, 25),
        transactions: rows.slice(0, 10000).map(serializeTransaction),
        sourceSplit: A.sourceSplit(rows),
        executiveReport: null,
        auditLogs: [],
        qualityFlags: [],
        rawRecords: [],
      });
    } else if (args.kind === "watchlist") {
      const watchlist = await getWatchlist(ctx, args.id!);
      const rows = watchlist ? await linkedWatchlistTransactions(ctx, watchlist) : [];
      const agg = trackerAggregates(rows);
      const latest = watchlist?.latest_run;
      blob = buildWorkbook({
        kpis: agg.kpis,
        monthly: agg.monthly,
        topRecipients: agg.recipients,
        topEmployers: agg.employers,
        transactions: watchlist ? matchedTransactionPayload(watchlist, rows) : [],
        sourceSplit: agg.sourceSplit,
        executiveReport: {
          headline: `Tracker report: ${watchlist?.name ?? "Unknown tracker"}`,
          summary: "This workbook contains records matched to the selected tracker only.",
          compliance_note: "FEC employer fields are employer/company signals reported by individual contributors, not proof of direct corporate donations.",
          highlights: [
            `Matched records: ${agg.kpis.total_records}`,
            `Total amount in matched records: $${Math.round(agg.kpis.total_contribution_amount).toLocaleString("en-US")}`,
            `Latest run: ${latest?.started_at ?? "not run yet"}`,
          ],
          risks: ["Coverage depends on tracker filters, available OpenFEC fields, and records already fetched during tracker runs."],
          recommended_actions: ["Review Source Record IDs before using findings in client-facing material."],
        },
        auditLogs: [],
        qualityFlags: [],
        rawRecords: [],
      });
    } else if (args.kind === "full") {
      const rows = await scanTransactions(ctx, {});
      const meta = await loadMeta(ctx);
      const [auditLogs, flags, raw] = await Promise.all([
        ctx.runQuery(internal.db.listAuditLogs, { limit: 500 }),
        ctx.runQuery(internal.db.listQualityFlags, { limit: 1000 }),
        ctx.runQuery(internal.db.latestRaw, { limit: 1000 }),
      ]);
      blob = buildWorkbook({
        kpis: A.kpisFromRows(rows, meta),
        monthly: A.monthlyTrend(rows),
        topRecipients: A.topBy(rows, "recipient_name", 25),
        topEmployers: A.topEmployers(rows, 25),
        transactions: rows.slice(0, 10000).map(serializeTransaction),
        sourceSplit: A.sourceSplit(rows),
        executiveReport: A.buildMonthlyExecutiveReport(rows, meta),
        auditLogs,
        qualityFlags: flags,
        rawRecords: raw,
      });
    } else {
      const run = await ctx.runQuery(internal.db.getFecRun, { id: args.id! });
      if (!run) return null;
      let records: Record<string, any>[] = [];
      if (run.result_storage_id) {
        const stored = await ctx.storage.get(run.result_storage_id);
        if (stored) records = parseJson<{ records?: Record<string, any>[] }>(await stored.text(), {}).records || [];
      }
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, sheet(records), "FEC Snapshot");
      blob = writeXlsx(wb);
    }
    return await ctx.storage.store(blob);
  },
});

function readTable(bytes: ArrayBuffer, filename: string) {
  const name = filename.toLowerCase();
  const isExcel = name.endsWith(".xlsx") || name.endsWith(".xls");
  const wb = isExcel ? XLSX.read(bytes, { type: "array", cellDates: true }) : XLSX.read(new TextDecoder().decode(bytes), { type: "string", raw: true });
  const ws = wb.Sheets[wb.SheetNames[0]];
  const matrix = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: null, raw: true, blankrows: false });
  const header = (matrix[0] || []).map((c, i) => (c === null || c === undefined || c === "" ? `Unnamed: ${i}` : String(c).trim()));
  const rows: Record<string, any>[] = [];
  for (const line of matrix.slice(1)) {
    const row: Record<string, any> = {};
    let any = false;
    header.forEach((column, i) => {
      let value = (line as unknown[])[i] ?? null;
      if (value instanceof Date) value = value.toISOString().slice(0, 19);
      if (typeof value === "string" && value.trim() === "") value = null;
      if (value !== null) any = true;
      row[column] = value;
    });
    if (any) rows.push(row);
  }
  return { columns: header, rows };
}

export const tecPreview = internalAction({
  args: { storageId: v.id("_storage"), filename: v.string() },
  handler: async (ctx, { storageId, filename }) => {
    try {
      const blob = await ctx.storage.get(storageId);
      if (!blob) throw new Error("Uploaded file was not found.");
      const { columns, rows } = readTable(await blob.arrayBuffer(), filename);
      return { ok: true as const, result: previewTec(columns, rows) };
    } catch (error) {
      return { ok: false as const, detail: `TEC preview failed: ${(error as Error).message}` };
    } finally {
      await ctx.storage.delete(storageId);
    }
  },
});

export const tecImport = internalAction({
  args: { storageId: v.id("_storage"), filename: v.string(), mapping: v.union(v.any(), v.null()) },
  handler: async (ctx, { storageId, filename, mapping }): Promise<{ ok: true; result: Record<string, any> } | { ok: false; detail: string }> => {
    const audit: { id: number; started_at: string } = await ctx.runMutation(internal.db.createAudit, {
      source_system: "TEC",
      operation_type: "tec_file_import",
      query_json: toJson({ filename, mapping: mapping || "auto" }),
    });
    try {
      const blob = await ctx.storage.get(storageId);
      if (!blob) throw new Error("Uploaded file was not found.");
      const { columns, rows } = readTable(await blob.arrayBuffer(), filename);
      const parsed = parseTecRows(columns, rows, filename, mapping);
      const inserted = await insertRecords(ctx, "TEC", parsed.records, filename);
      for (const warning of parsed.warnings) {
        await ctx.runMutation(internal.db.insertFlag, { transaction_id: null, flag_type: "unmapped_tec_column", severity: "info", message: warning });
      }
      const status = inserted.errors.length ? "partial" : "completed";
      await ctx.runMutation(internal.db.finishAudit, {
        id: audit.id,
        status,
        pages_processed: 1,
        raw_records_fetched: parsed.records.length,
        inserted_count: inserted.inserted_count,
        duplicate_count: inserted.duplicate_count,
        error_message: inserted.errors.length ? inserted.errors.slice(0, 5).join("; ") : null,
      });
      return {
        ok: true as const,
        result: {
          source_system: "TEC",
          status,
          raw_records_fetched: parsed.records.length,
          inserted_count: inserted.inserted_count,
          duplicate_count: inserted.duplicate_count,
          mapping: parsed.mapping,
          mapping_confidence: parsed.confidence,
          warnings: parsed.warnings,
          errors: inserted.errors.slice(0, 10),
          audit_log_id: audit.id,
        },
      };
    } catch (error) {
      const message = (error as Error).message;
      await ctx.runMutation(internal.db.finishAudit, {
        id: audit.id,
        status: "failed",
        pages_processed: 1,
        raw_records_fetched: 0,
        inserted_count: 0,
        duplicate_count: 0,
        error_message: message,
      });
      return { ok: false as const, detail: `TEC import failed: ${message}` };
    } finally {
      await ctx.storage.delete(storageId);
    }
  },
});
