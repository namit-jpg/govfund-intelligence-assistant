// Captures annotated-ready screenshots of the production portal for the demo guide.
// Output: shots/<name>.png (1440x900 viewport at 2x) and shots/marks.json (boxes in CSS px).
const { chromium } = require("playwright-core");
const fs = require("fs");

const BASE = "https://intent-salmon-12.convex.site/";
const OUT = __dirname + "/shots";
fs.mkdirSync(OUT, { recursive: true });
const marks = {};

async function box(page, locator, label) {
  const b = await locator.boundingBox();
  if (!b) throw new Error("no box for " + label);
  return { x: b.x, y: b.y, w: b.width, h: b.height, label };
}

async function shot(page, name, boxes) {
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${OUT}/${name}.png` });
  marks[name] = boxes;
  console.log("shot", name, boxes.map((b) => b.label).join(", "));
}

async function scrollTo(page, locator, offset = 90) {
  await locator.evaluate((el, off) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - off), offset);
  await page.waitForTimeout(400);
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  page.setDefaultTimeout(60000);

  // 1. Overview, all records, with the prospect switcher
  await page.goto(BASE + "#overview");
  await page.waitForSelector(".kpis");
  await page.waitForTimeout(1500);
  await shot(page, "01_overview_switcher", [
    await box(page, page.locator('[data-scope="1"]'), "1"),
  ]);

  // 2. ABC Houston scoped overview: KPIs + export
  await page.click('[data-scope="1"]');
  await page.waitForFunction(() => document.querySelector(".page-head h1")?.textContent.includes("ABC"));
  await page.waitForTimeout(1500);
  await shot(page, "02_overview_abc", [
    await box(page, page.locator(".kpis"), "1"),
    await box(page, page.locator(".head-actions [data-export]"), "2"),
  ]);

  // 3. Trend chart with tooltip
  const area = page.locator(".chart svg.area");
  await scrollTo(page, page.locator(".card", { has: page.locator("h2", { hasText: "Contributions over time" }) }));
  const hits = area.locator("rect.hit");
  const n = await hits.count();
  const target = hits.nth(Math.max(0, n - 5));
  const tb = await target.boundingBox();
  await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2);
  await page.waitForTimeout(400);
  await shot(page, "03_trend", [
    await box(page, page.locator(".card", { has: page.locator("h2", { hasText: "Contributions over time" }) }), "1"),
    await box(page, page.locator("#tooltip"), "2"),
  ]);
  await page.mouse.move(5, 5);

  // 4. Employer signals + top recipients
  const emp = page.locator(".card", { has: page.locator("h2", { hasText: "Employer signals" }) });
  const rec = page.locator(".card", { has: page.locator("h2", { hasText: "Top recipients" }) });
  await scrollTo(page, emp, 40);
  await shot(page, "04_employers_recipients", [await box(page, emp, "1"), await box(page, rec, "2")]);

  // 5. Party split + contribution size + top contributors
  const party = page.locator(".card", { has: page.locator("h2", { hasText: "Party split" }) });
  const size = page.locator(".card", { has: page.locator("h2", { hasText: "Contribution size" }) });
  await scrollTo(page, party, 40);
  await shot(page, "05_party_size", [await box(page, party, "1"), await box(page, size, "2")]);

  // 6. Largest records table
  const largest = page.locator(".card", { has: page.locator("h2", { hasText: "Largest records" }) });
  await scrollTo(page, largest, 40);
  await shot(page, "06_largest", [await box(page, largest.locator("thead"), "1")]);

  // 7. AI briefing composer
  await page.goto(BASE + "?g=1#ai");
  await page.waitForSelector("#aiForm");
  await page.waitForTimeout(800);
  const question =
    "Which state and federal candidates do ABC Greater Houston PAC, ABC Texas PAC and Houston construction contractors support most, and is that giving concentrated or spread out?";
  await page.fill("#aiForm textarea", question);
  const abcOption = await page.locator('#aiForm select[name="watchlist_id"] option', { hasText: "ABC Houston" }).getAttribute("value");
  await page.selectOption('#aiForm select[name="watchlist_id"]', abcOption);
  await shot(page, "07_ai_compose", [
    await box(page, page.locator("#aiForm textarea"), "1"),
    await box(page, page.locator('#aiForm select[name="watchlist_id"]'), "2"),
    await box(page, page.locator('#aiForm button[type="submit"]'), "3"),
    await box(page, page.locator(".suggestions"), "4"),
  ]);

  // 8. AI briefing result
  await page.click('#aiForm button[type="submit"]');
  await page.waitForSelector(".progress-steps");
  await page.waitForTimeout(3000);
  await scrollTo(page, page.locator("#aiOutput"), 40);
  await shot(page, "08_ai_working", [await box(page, page.locator("#aiOutput .card"), "1")]);
  await page.waitForSelector(".memo", { timeout: 240000 });
  await page.waitForTimeout(1200);
  await scrollTo(page, page.locator("#aiOutput"), 24);
  await shot(page, "09_ai_result", [
    await box(page, page.locator(".memo h2").first(), "1"),
    await box(page, page.locator(".memo-meta .card").first(), "2"),
    await box(page, page.locator(".memo-meta .card").nth(1), "3"),
  ]);

  // 10. Trackers
  await page.goto(BASE + "?g=2#tracker");
  await page.waitForSelector(".tracker-item");
  await page.waitForTimeout(800);
  const abcItem = page.locator(".tracker-item", { hasText: "ABC Houston" });
  await shot(page, "10_trackers", [
    await box(page, abcItem, "1"),
    await box(page, abcItem.locator("[data-view-watchlist]"), "2"),
    await box(page, abcItem.locator("[data-export]"), "3"),
    await box(page, page.locator("#trackerForm"), "4"),
  ]);

  // 11. Tracker evidence
  await abcItem.locator("[data-view-watchlist]").click();
  await page.waitForSelector("#trackerEvidence table", { timeout: 120000 });
  await page.waitForTimeout(1200);
  const ev = page.locator("#trackerEvidence .card");
  await scrollTo(page, ev, 30);
  await shot(page, "11_evidence", [
    await box(page, ev.locator("thead th").nth(3), "1"),
    await box(page, ev.locator(".chart"), "2"),
  ]);

  // 12. Search
  await page.goto(BASE + "?g=3#search");
  await page.waitForSelector("#searchForm");
  await page.fill('#searchForm input[name="q"]', "Corvus");
  await page.click('#searchForm button[type="submit"]');
  await page.waitForFunction(() => /Showing/.test(document.querySelector("#searchResults")?.textContent || ""));
  await page.waitForTimeout(800);
  await shot(page, "12_search", [
    await box(page, page.locator('#searchForm input[name="q"]'), "1"),
    await box(page, page.locator('#searchForm button[type="submit"]'), "2"),
    await box(page, page.locator("#exportSearch"), "3"),
  ]);

  // 13. Data & exports
  await page.goto(BASE + "?g=4#data");
  await page.waitForSelector(".export-grid");
  await page.waitForTimeout(1500);
  await shot(page, "13_exports", [await box(page, page.locator(".export").first(), "1"), await box(page, page.locator(".segmented"), "2")]);

  fs.writeFileSync(`${OUT}/marks.json`, JSON.stringify(marks, null, 2));
  fs.writeFileSync(`${OUT}/ai_answer.txt`, ""); // placeholder
  await browser.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
