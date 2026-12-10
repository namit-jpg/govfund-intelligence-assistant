// Creates the trackers in a definitions file on a Convex deployment's HTTP API, and optionally starts a run for each.
// Usage: node scripts/seed-trackers.mjs <base-url> <definitions.json> [--run]
// Skips any tracker whose name already exists. Example:
//   node scripts/seed-trackers.mjs https://exciting-dinosaur-629.convex.site scripts/trackers/acec.json --run
import { readFileSync } from "node:fs";

const [base, file, flag] = process.argv.slice(2);
if (!base || !file) {
  console.error("Usage: node scripts/seed-trackers.mjs <base-url> <definitions.json> [--run]");
  process.exit(1);
}
const root = base.replace(/\/$/, "");
const definitions = JSON.parse(readFileSync(file, "utf8"));
const existing = await (await fetch(`${root}/watchlists`)).json();
const names = new Set(existing.map((w) => w.name));

for (const def of definitions) {
  if (names.has(def.name)) {
    console.log(`exists   ${def.name}`);
    continue;
  }
  const res = await fetch(`${root}/watchlists`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(def) });
  const created = await res.json();
  if (!res.ok) throw new Error(`${def.name}: ${res.status} ${JSON.stringify(created)}`);
  console.log(`created  ${def.name} (id ${created.id})`);
  if (flag === "--run") {
    const run = await fetch(`${root}/watchlists/${created.id}/run`, { method: "POST" });
    console.log(`  run    ${run.status} ${JSON.stringify(await run.json()).slice(0, 120)}`);
  }
}
