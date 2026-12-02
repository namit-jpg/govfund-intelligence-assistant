// DataFrame-like helpers: column union in first-seen order, CSV output like pandas.to_csv(index=False).

export function columnsOf(rows: Record<string, any>[]): string[] {
  const seen = new Set<string>();
  const columns: string[] = [];
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!seen.has(key)) {
        seen.add(key);
        columns.push(key);
      }
    }
  }
  return columns;
}

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  let text: string;
  if (typeof value === "boolean") text = value ? "True" : "False";
  else if (typeof value === "object") text = JSON.stringify(value);
  else text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function toCsv(rows: Record<string, any>[]): string {
  const columns = columnsOf(rows);
  if (!columns.length) return "\n";
  const lines = [columns.map(csvCell).join(",")];
  for (const row of rows) lines.push(columns.map((c) => csvCell(row[c])).join(","));
  return lines.join("\n") + "\n";
}

export const COMPLIANCE_NOTES = [
  "Data is based on public campaign finance records.",
  "FEC employer fields are employer/company signals reported by individual contributors, not proof of direct corporate donations.",
  "Individual contributor information must not be used for solicitation or commercial misuse.",
  "Aggregated insights are for research and transparency purposes.",
  "No wrongdoing, donor intent, bribery, or pay-to-play activity is inferred from contribution activity.",
];
