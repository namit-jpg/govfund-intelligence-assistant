// Port of backend/services/normalizer.py. Pure functions, safe in any Convex runtime.

const SUFFIXES = new Set(["LLC", "INC", "LTD", "LIMITED", "CORP", "CORPORATION", "CO", "COMPANY", "LP", "LLP", "PLC", "PLLC"]);
const PUNCTUATION = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/g;

export const TOPIC_KEYWORDS: Record<string, string[]> = {
  Infrastructure: ["infrastructure", "public works", "engineering", "project", "capital improvement"],
  EPC: ["epc", "engineering procurement construction"],
  Construction: ["construction", "contractor", "builders", "building"],
  Roads: ["road", "highway", "bridge", "turnpike", "street"],
  Transportation: ["transit", "transportation", "mobility", "rail", "airport", "port"],
  Water: ["water", "reservoir", "sewer", "wastewater", "pipeline", "stormwater"],
  Utilities: ["utility", "utilities", "electric utility", "gas utility"],
  Energy: ["energy", "oil", "gas", "power", "electric", "renewable", "grid", "solar", "wind"],
  "Public Works": ["public works", "municipal works", "capital projects"],
  "Real Estate / Development": ["real estate", "development", "developer", "housing", "land use", "zoning"],
  Education: ["education", "school", "university", "college"],
  Healthcare: ["healthcare", "health care", "hospital", "medical"],
  Technology: ["technology", "tech", "software", "broadband", "data center"],
};

const HIGH_CONFIDENCE_FIELDS = ["recipient_name", "committee_name", "candidate_name", "filer_name"];
const MEDIUM_CONFIDENCE_FIELDS = ["memo_text", "description", "purpose", "transaction_type", "form_type"];

export function normalizeName(value: unknown): string {
  if (!value) return "";
  const text = String(value).toUpperCase().trim().replace(PUNCTUATION, "");
  return text
    .split(/\s+/)
    .filter((t) => t && !SUFFIXES.has(t))
    .join(" ");
}

export function normalizeSearchText(value: unknown): string {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

export function maskPersonName(value: string | null | undefined): string | null {
  if (!value || !value.trim()) return null;
  const parts = value.trim().split(/\s+/);
  if (parts.length === 1) return `${parts[0][0]}***`;
  return `${parts[0][0]}*** ${parts[parts.length - 1][0]}****`;
}

export function stableStringify(value: unknown): string {
  if (value === undefined) return "null";
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const keys = Object.keys(value as Record<string, unknown>).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify((value as Record<string, unknown>)[k])}`).join(",")}}`;
}

export function deterministicSourceRecordId(sourceSystem: string, payload: Record<string, unknown>): string {
  const material: Record<string, unknown> = {};
  for (const key of Object.keys(payload).sort()) {
    if (key === "api_key" || key === "raw_payload_json") continue;
    material[key] = payload[key];
  }
  return sha256Hex(stableStringify([sourceSystem, material]));
}

export function hashName(value: string | null | undefined): string {
  return sha256Hex(value || "");
}

export type TopicTag = { tag: string; confidence: "High" | "Medium" | "Low"; evidence_field: string };

export function tagTransactionTopics(record: Record<string, unknown>): TopicTag[] {
  const rank = { High: 3, Medium: 2, Low: 1 } as const;
  const tags = new Map<string, TopicTag>();
  for (const field of [...HIGH_CONFIDENCE_FIELDS, ...MEDIUM_CONFIDENCE_FIELDS]) {
    const value = normalizeSearchText(record[field]);
    if (!value) continue;
    const confidence = HIGH_CONFIDENCE_FIELDS.includes(field) ? "High" : "Medium";
    for (const [tag, keywords] of Object.entries(TOPIC_KEYWORDS)) {
      if (keywords.some((keyword) => value.includes(keyword))) {
        const current = tags.get(tag);
        if (!current || rank[confidence] > rank[current.confidence]) {
          tags.set(tag, { tag, confidence, evidence_field: field });
        }
      }
    }
  }
  if (tags.size === 0) {
    const weak = ["recipient_name", "committee_name", "candidate_name", "filer_name", "party", "office"]
      .filter((f) => record[f])
      .map((f) => normalizeSearchText(record[f]))
      .join(" ");
    if (weak) tags.set("General Political", { tag: "General Political", confidence: "Low", evidence_field: "political_context" });
    else tags.set("Unknown", { tag: "Unknown", confidence: "Low", evidence_field: "none" });
  }
  return [...tags.values()];
}

export function topicLabelsFromJson(json: string | null | undefined): string[] {
  try {
    const parsed = JSON.parse(json || "[]");
    return Array.isArray(parsed) ? parsed.map((item) => item?.tag).filter(Boolean) : [];
  } catch {
    return [];
  }
}

// ---- Minimal synchronous SHA-256 (hex) so mutations do not need Web Crypto. ----
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01,
  0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc,
  0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08,
  0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export function sha256Hex(message: string): string {
  const bytes = new TextEncoder().encode(message);
  const bitLength = bytes.length * 8;
  const paddedLength = (((bytes.length + 9 + 63) >> 6) << 6);
  const data = new Uint8Array(paddedLength);
  data.set(bytes);
  data[bytes.length] = 0x80;
  const view = new DataView(data.buffer);
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000));
  view.setUint32(paddedLength - 4, bitLength >>> 0);
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0;
    h[1] = (h[1] + b) >>> 0;
    h[2] = (h[2] + c) >>> 0;
    h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0;
    h[5] = (h[5] + f) >>> 0;
    h[6] = (h[6] + g) >>> 0;
    h[7] = (h[7] + hh) >>> 0;
  }
  return [...h].map((x) => x.toString(16).padStart(8, "0")).join("");
}
