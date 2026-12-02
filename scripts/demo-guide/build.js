// Builds the Capitol File demo guide (HTML -> PDF) from the captured screenshots and their mark boxes.
const { chromium } = require("playwright-core");
const fs = require("fs");
const path = require("path");

const DIR = __dirname;
const marks = JSON.parse(fs.readFileSync(path.join(DIR, "shots/marks.json"), "utf8"));
const VW = 1440;
const VH = 900;
const OUT_PDF = process.argv[2] || path.join(DIR, "Capitol_File_Demo_Guide.pdf");

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Screenshot with red boxes and numbered markers. crop = [top, bottom] in CSS px to trim empty space. */
function shot(name, { crop = [0, VH], caption = "" } = {}) {
  const [top, bottom] = crop;
  const h = bottom - top;
  const boxes = (marks[name] || [])
    .map((b) => {
      const x = Math.max(4, b.x - 6);
      const y = Math.max(top + 4, b.y - 6);
      const w = Math.min(b.w + 12, VW - x - 6);
      const hh = Math.min(b.h + 12, bottom - y - 4);
      const style = `left:${(x / VW) * 100}%;top:${((y - top) / h) * 100}%;width:${(w / VW) * 100}%;height:${(hh / h) * 100}%`;
      return `<div class="mark" style="${style}"><span>${esc(b.label)}</span></div>`;
    })
    .join("");
  return `<figure class="shot"><div class="frame" style="aspect-ratio:${VW}/${h}">
      <img src="jpg/${name}.jpg" style="top:${(-top / h) * 100}%;height:${(VH / h) * 100}%"/>${boxes}</div>
      ${caption ? `<figcaption>${caption}</figcaption>` : ""}</figure>`;
}

const steps = (items) => `<ol class="clicks">${items.map((t, i) => `<li><span class="n">${i + 1}</span><div>${t}</div></li>`).join("")}</ol>`;
const say = (items) => `<div class="say"><h4>Say this</h4><ul>${items.map((t) => `<li>${t}</li>`).join("")}</ul></div>`;
const does = (t) => `<p class="does"><b>What it does.</b> ${t}</p>`;

const section = (num, title, minutes, body) => `<section class="step">
  <header><span class="stepno">Step ${num}</span><h2>${title}</h2><span class="time">${minutes}</span></header>${body}</section>`;

const prospect = (p) => `<section class="prospect">
  <header><span class="stepno">${p.industry}</span><h2>${p.name}</h2></header>
  <p class="lede">${p.lede}</p>
  <table class="facts"><tbody>${p.facts.map(([k, v]) => `<tr><th>${k}</th><td>${v}</td></tr>`).join("")}</tbody></table>
  <h3>On the Overview, point to</h3><ul>${p.points.map((t) => `<li>${t}</li>`).join("")}</ul>
  <h3>Type this into AI Briefing</h3>
  <p class="scope">Evidence scope: <b>Tracker: ${p.name}</b></p>
  <div class="question">${p.question}</div>
  <h3>Questions to ask them</h3><ul>${p.ask.map((t) => `<li>${t}</li>`).join("")}</ul>
</section>`;

const PROSPECTS = [
  {
    industry: "Construction",
    name: "ABC Houston – Construction",
    lede:
      "Associated Builders and Contractors, Greater Houston chapter. The tracker covers the national ABC PAC, the ABC Greater Houston PAC and ABC Texas PAC (Texas Ethics Commission), and contractors such as Corvus Construction.",
    facts: [
      ["Records on file", "1,508 (659 federal, 849 Texas), 01 Jan 2023 to 02 Dec 2026"],
      ["Money tracked", "$796K in total activity, 156 recipients, 747 contributors"],
      ["Largest flows", "ABC Texas PAC $259K, ABC Greater Houston PAC $119K, national ABC PAC $116K"],
      ["Candidates funded", "Caroline Harris $12K, Republican Party of Texas $10K, Dustin Burrows $8K"],
      ["Busiest months", "Jun and Jul 2026, ahead of the November election"],
    ],
    points: [
      "<b>Contributions over time:</b> the climb in Jun to Jul 2026. \"Your members' giving peaks before elections. We see it the day it is reported.\"",
      "<b>Top recipients:</b> most money stays inside the ABC family of PACs, then goes to a handful of state candidates.",
      "<b>Employer signals:</b> Corvus Construction appears with 6 employees and 34 records. \"Every member company can be tracked like this.\"",
    ],
    question:
      "Which state and federal candidates do ABC Greater Houston PAC, ABC Texas PAC and Houston construction contractors support most, and is that giving concentrated or spread out?",
    ask: [
      "Which legislators and committees matter most to your members this session?",
      "Which competitor contractors would you like on a watch list?",
      "Who on your team prepares PAC or government-affairs reports today, and how long does it take?",
    ],
  },
  {
    industry: "Engineering",
    name: "ACEC Texas – Engineering",
    lede:
      "American Council of Engineering Companies and ACEC Texas. The tracker covers the national ACEC PAC, the Consulting Engineers PAC (ACEC Texas's state PAC), ACEC Houston PAC, and member firms Raba Kistner and Jones Engineering Solutions.",
    facts: [
      ["Records on file", "1,901 (866 federal, 1,035 Texas), 01 Jan 2023 to 02 Dec 2026"],
      ["Money tracked", "$1.55M in total activity, 281 recipients, 706 contributors"],
      ["Top member-firm signals", "Raba Kistner $139K (41 people), Jones Engineering Solutions $55K (21), Walter P Moore $39K (55)"],
      ["Largest flows", "ACEC Houston PAC $273K, Consulting Engineers PAC $271K, national ACEC PAC $254K"],
      ["Local officials funded", "Lesley Briones $34K, Tom Ramsey $31K, Adrian Garcia $30K"],
    ],
    points: [
      "<b>Contribution size:</b> most gifts are $500 to $2,900, not small-dollar. \"Engineering giving is deliberate and relationship-driven.\"",
      "<b>Employer signals:</b> Raba Kistner leads member firms, with 41 contributors. Spelling variants are merged automatically.",
      "<b>Top recipients:</b> after the ACEC PACs, the money goes to county-level officials who control infrastructure budgets.",
    ],
    question:
      "Who do the Consulting Engineers PAC and ACEC Houston PAC support, and how does Raba Kistner employee giving compare with the national ACEC PAC?",
    ask: [
      "Which county and state infrastructure decisions are coming up for your members?",
      "Would you like the same view for your largest member firms?",
      "How do you report PAC activity to your board today?",
    ],
  },
  {
    industry: "Oil and gas drilling",
    name: "IADC Houston – Drilling",
    lede:
      "International Association of Drilling Contractors, Houston chapter. The tracker covers DrillersPAC (IADC's federal PAC) and employees of Valaris, Noble, Precision Drilling, NOV, Transocean, Seadrill, Nabors, Patterson-UTI and Independence Contract Drilling.",
    facts: [
      ["Records on file", "1,976 federal records, 01 Jan 2023 to 02 Dec 2026 (no Texas state PAC found)"],
      ["Money tracked", "$372K, 51 recipients, 323 contributors"],
      ["Top company signals", "Transocean $88K (69 people), Nabors $47K (32), Noble $36K (6)"],
      ["Top recipients", "DrillersPAC $129K, WinRed $40K, Wesley Hunt Victory Fund $29K, ActBlue $28K"],
      ["Party split", "81% Republican, 19% Democratic, of party-linked giving"],
    ],
    points: [
      "<b>Contributions over time:</b> the spike in Oct 2024 ($94K), just before the presidential election.",
      "<b>Contribution size:</b> 1,724 of 1,976 gifts are under $200. \"Broad employee participation, not a few big donors.\"",
      "<b>Employer signals:</b> compare member companies side by side: Transocean, Nabors, Noble, Seadrill, Patterson-UTI.",
    ],
    question:
      "Compare political giving by employees of Transocean, Nabors, Noble and Valaris, and summarize what DrillersPAC funds.",
    ask: [
      "Which federal energy and offshore policies matter most to your members this year?",
      "Which operators or service companies should we add to the watch list?",
      "Would chapter leadership want a monthly briefing on member giving?",
    ],
  },
];

const html = `<!doctype html><html><head><meta charset="utf-8"/>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Newsreader:opsz,wght@6..72,500;6..72,600&display=swap" rel="stylesheet"/>
<style>
  @page { size: Letter; margin: 0.55in 0.6in 0.6in; }
  * { box-sizing: border-box; }
  body { margin: 0; font: 10.5pt/1.5 Inter, system-ui, sans-serif; color: #1b2433; }
  h1, h2, h3 { font-family: Newsreader, Georgia, serif; color: #0e1a2b; font-weight: 600; }
  .cover { height: 9.6in; display: flex; flex-direction: column; justify-content: space-between; page-break-after: always; }
  .brand { display: flex; align-items: center; gap: 12px; font-family: Newsreader, serif; font-size: 18pt; color: #0e1a2b; }
  .brand i { width: 40px; height: 40px; border-radius: 10px; background: #0e1a2b; display: grid; place-items: center; }
  .cover h1 { font-size: 40pt; line-height: 1.05; margin: 0 0 14px; letter-spacing: -0.01em; }
  .cover .sub { font-size: 13pt; color: #5b6474; max-width: 5.6in; }
  .cover .meta { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; border-top: 1px solid #e6e3dc; padding-top: 16px; font-size: 10pt; }
  .cover .meta b { display: block; color: #8a919d; font-weight: 500; font-size: 8.5pt; text-transform: uppercase; letter-spacing: 0.08em; margin-bottom: 3px; }
  .cover .hero { border-radius: 10px; overflow: hidden; border: 1px solid #e6e3dc; box-shadow: 0 10px 30px rgba(14,26,43,0.12); }
  .cover .hero img { display: block; width: 100%; }
  .page { page-break-after: always; }
  h2 { font-size: 21pt; margin: 0; line-height: 1.15; }
  h3 { font-size: 13pt; margin: 18px 0 6px; }
  .step, .prospect { page-break-before: always; }
  .step header, .prospect header { display: flex; align-items: baseline; gap: 12px; border-bottom: 2px solid #0e1a2b; padding-bottom: 8px; margin-bottom: 14px; }
  .stepno { font-size: 8.5pt; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: #d0342c; white-space: nowrap; }
  .time { margin-left: auto; font-size: 9pt; color: #5b6474; white-space: nowrap; }
  .shot { margin: 10px 0 14px; break-inside: avoid; page-break-inside: avoid; }
  .clicks, .does, h3 { break-after: avoid; page-break-after: avoid; }
  .frame { position: relative; overflow: hidden; border-radius: 8px; border: 1px solid #d6d2c8; }
  .frame img { position: absolute; left: 0; width: 100%; }
  .mark { position: absolute; border: 3px solid #e02424; border-radius: 8px; box-shadow: 0 0 0 2px rgba(255,255,255,0.85); }
  .mark span { position: absolute; left: -13px; top: -13px; width: 24px; height: 24px; border-radius: 50%; background: #e02424; color: #fff;
    font: 700 11pt/24px Inter, sans-serif; text-align: center; box-shadow: 0 0 0 2px #fff; }
  figcaption { font-size: 8.5pt; color: #8a919d; margin-top: 4px; }
  .clicks { list-style: none; padding: 0; margin: 6px 0 10px; }
  .clicks li { display: grid; grid-template-columns: 26px 1fr; gap: 8px; align-items: start; margin: 5px 0; }
  .clicks .n { width: 20px; height: 20px; border-radius: 50%; background: #e02424; color: #fff; font: 700 9pt/20px Inter; text-align: center; margin-top: 1px; }
  .does { margin: 8px 0; color: #3b4454; }
  .say { background: #f6efdf; border-left: 4px solid #b8913f; border-radius: 6px; padding: 8px 14px; margin: 10px 0; break-inside: avoid; }
  .say h4 { margin: 0 0 2px; font-size: 8.5pt; letter-spacing: 0.1em; text-transform: uppercase; color: #8a6a24; }
  .say ul { margin: 4px 0; padding-left: 18px; }
  .say li { margin: 3px 0; font-style: italic; }
  .two { display: grid; grid-template-columns: 1fr 1fr; gap: 18px; }
  .checklist li { list-style: none; margin: 6px 0; padding-left: 26px; position: relative; }
  .checklist li::before { content: ""; position: absolute; left: 0; top: 2px; width: 14px; height: 14px; border: 1.5px solid #5b6474; border-radius: 3px; }
  .flow { width: 100%; border-collapse: collapse; margin: 8px 0; }
  .flow td { padding: 7px 8px; border-bottom: 1px solid #e6e3dc; vertical-align: top; }
  .flow td:first-child { font-weight: 700; color: #d0342c; width: 34px; }
  .flow td:last-child { text-align: right; color: #5b6474; white-space: nowrap; }
  .pitch { font-family: Newsreader, serif; font-size: 15pt; line-height: 1.4; color: #0e1a2b; border-left: 4px solid #e02424; padding: 6px 0 6px 16px; margin: 14px 0; }
  .lede { font-size: 11pt; color: #3b4454; }
  .facts { width: 100%; border-collapse: collapse; margin: 8px 0 4px; }
  .facts th { text-align: left; width: 1.9in; color: #5b6474; font-weight: 600; font-size: 9.5pt; padding: 6px 8px 6px 0; border-bottom: 1px solid #e6e3dc; vertical-align: top; }
  .facts td { padding: 6px 0; border-bottom: 1px solid #e6e3dc; }
  .question { background: #0e1a2b; color: #fff; border-radius: 8px; padding: 12px 16px; font-size: 11pt; line-height: 1.45; }
  .scope { margin: 4px 0 6px; font-size: 9.5pt; color: #5b6474; }
  .qa dt { font-weight: 700; color: #0e1a2b; margin-top: 10px; }
  .qa dd { margin: 2px 0 0; color: #3b4454; }
  .dont { background: #fdecea; border-radius: 8px; padding: 10px 16px; }
  .dont li { margin: 4px 0; }
  .fix td { padding: 6px 8px; border-bottom: 1px solid #e6e3dc; vertical-align: top; }
  .fix td:first-child { font-weight: 600; width: 2.2in; }
  .fix { border-collapse: collapse; width: 100%; }
</style></head><body>

<div class="cover">
  <div class="brand"><i><svg viewBox="0 0 32 32" width="22" height="22"><path fill="#d9b46a" d="M16 5l10 5.5H6L16 5zM8.5 12.5h2.5v8.5H8.5zm4.5 0h2.5v8.5H13zm4.5 0H20v8.5h-2.5zm4.5 0h2.5v8.5H22zM6 23h20v2.5H6z"/></svg></i>Capitol File</div>
  <div>
    <h1>Demo guide</h1>
    <p class="sub">A click-by-click script for showing Capitol File Assistant to clients. Red boxes show what to click. Gold boxes give you the words to say.</p>
  </div>
  <div class="hero"><img src="jpg/02_overview_abc.jpg"/></div>
  <div class="meta">
    <div><b>Prepared for</b>Dominic</div>
    <div><b>Portal</b>intent-salmon-12.convex.site</div>
    <div><b>Updated</b>02 Dec 2026</div>
  </div>
</div>

<div class="page">
  <h2>Before you start</h2>
  <div class="pitch">Capitol File turns public campaign finance records into a briefing your team can act on: who gives, who receives, and how that is changing, with every number traced to an official FEC or Texas Ethics Commission record.</div>
  <div class="two">
    <div>
      <h3>Ten minutes before the meeting</h3>
      <ul class="checklist">
        <li>Open <b>intent-salmon-12.convex.site</b> in Chrome, full screen, zoom 100%.</li>
        <li>Click <b>Overview</b>, then the prospect's button at the top.</li>
        <li>Run the prospect's AI question once (pages 13 to 15) so it is ready on a second tab.</li>
        <li>Download the prospect's workbook as a backup (Step 8).</li>
        <li>Turn on Do Not Disturb. Close email and chat.</li>
      </ul>
    </div>
    <div>
      <h3>The 12-minute run order</h3>
      <table class="flow"><tbody>
        <tr><td>1</td><td>Pick the prospect on Overview</td><td>1 min</td></tr>
        <tr><td>2</td><td>Giving over time</td><td>1 min</td></tr>
        <tr><td>3</td><td>Who gives and who receives</td><td>2 min</td></tr>
        <tr><td>4</td><td>Party split and gift size</td><td>1 min</td></tr>
        <tr><td>5</td><td>AI Briefing (the highlight)</td><td>4 min</td></tr>
        <tr><td>6</td><td>Trackers</td><td>1 min</td></tr>
        <tr><td>7</td><td>Search any name</td><td>1 min</td></tr>
        <tr><td>8</td><td>Export the evidence pack</td><td>1 min</td></tr>
      </tbody></table>
    </div>
  </div>
  <h3>How to read this guide</h3>
  <p><span style="display:inline-block;width:18px;height:18px;border:3px solid #e02424;border-radius:5px;vertical-align:-4px"></span>&nbsp; A red box is what to click or point at. The red number matches the click list beside it.</p>
  <div class="say" style="margin-top:6px"><h4>Say this</h4><ul><li>Gold boxes are talking points. Say them in your own words.</li></ul></div>
</div>

${section(
  1,
  "Pick the prospect",
  "1 min",
  steps([
    "Click <b>Overview</b> in the left menu.",
    "Click the prospect's button, for example <b>ABC Houston – Construction</b>. The whole page now shows only their data.",
  ]) +
    shot("01_overview_switcher", { crop: [0, 470] }) +
    does("Overview is a one-page dashboard. Each button at the top is a tracker, a saved watch list for one client. <b>All records</b> shows everything on file.") +
    shot("02_overview_abc", { crop: [0, 300], caption: "1 = the headline numbers for this prospect. 2 = Export workbook (Step 8)." }) +
    say([
      "\"This is your industry's political giving on one page, pulled straight from the FEC and the Texas Ethics Commission.\"",
      "\"Top left is the total activity we're tracking. Next to it: how many records, how many recipients, and how many individual contributors.\"",
    ]),
)}

${section(
  2,
  "Giving over time",
  "1 min",
  steps(["Move your mouse slowly across the <b>Contributions over time</b> chart.", "Stop on the tallest peak. A label shows that month's total and record count."]) +
    shot("03_trend", { crop: [80, 440] }) +
    does("Each point is one month of contributions. The dotted line follows your mouse and the dark label shows the exact amount.") +
    say(["\"You can see giving climb before every election. We see it the day it is filed, not months later in a news story.\""]),
)}

${section(
  3,
  "Who gives and who receives",
  "2 min",
  steps([
    "Scroll down to <b>Employer signals</b> and point at the top names.",
    "Point at <b>Top recipients</b> on the right. Hover any bar for the exact amount.",
  ]) +
    shot("04_employers_recipients", { crop: [0, 770] }) +
    does(
      "<b>Employer signals</b> ranks the companies contributors named as their employer, with the number of people and records under each. Different spellings of the same company are merged. <b>Top recipients</b> ranks where the money went: candidates, PACs and parties.",
    ) +
    say([
      "\"These are the companies people listed when they gave. It tells you which firms are politically active, and how many of their people are involved.\"",
      "\"On the right is where the money lands. Every bar traces back to a public filing.\"",
    ]),
)}

${section(
  4,
  "Party split and gift size",
  "1 min",
  steps(["Point at the coloured <b>Party split</b> bar and read the percentages underneath.", "Point at <b>Contribution size</b>: are these many small gifts or a few large ones?"]) +
    shot("05_party_size", { crop: [0, 360] }) +
    does(
      "Party split shows how party-linked money divides between Democratic and Republican recipients; PACs and conduits with no party fall under \"No party listed\". Contribution size groups every gift by amount.",
    ) +
    say(["\"Is the industry's giving partisan or balanced? Is it a handful of big cheques or broad participation from employees?\""]) +
    `<h3>Optional: the records behind it</h3>` +
    shot("06_largest", { crop: [150, 620], caption: "Largest records sits at the bottom of Overview. Each row has a Source record ID that matches the official filing." }),
)}

${section(
  5,
  "AI Briefing",
  "4 min",
  steps([
    "Click <b>AI Briefing</b> in the left menu, then click in the question box and type the prospect's question (pages 13 to 15).",
    "Under <b>Evidence scope</b>, choose the prospect's tracker, for example <b>Tracker: ABC Houston – Construction</b>. Leave <b>Include web and news context</b> ticked.",
    "Click <b>Generate briefing</b>.",
    "No question ready? Click one of the suggested questions instead.",
  ]) +
    shot("07_ai_compose", { crop: [0, 500] }) +
    say(["While it works (about a minute): \"It reads every tracked record, checks the FEC live if it needs more, then adds recent public news, clearly separated from the official data.\""]) +
    shot("08_ai_working", { crop: [490, 740], caption: "The progress steps tick off while the briefing is written." }) +
    `<h3 style="page-break-before:always;margin-top:0">When the briefing appears</h3>` +
    steps([
      "Read the first paragraph under <b>Direct Answer</b> out loud.",
      "Point at <b>Evidence used</b>: how many records were analyzed and for what amount.",
      "Point at <b>Web sources</b>: every outside fact is cited and clickable.",
    ]) +
    shot("09_ai_result", { crop: [0, 760] }) +
    does(
      "The briefing is written by Claude from the tracked records. Contribution facts come only from official filings. News and web context is labelled separately and cited. It never infers wrongdoing or donor intent.",
    ) +
    say(["\"This is a first draft of a government-affairs memo in about a minute, with sources your counsel can check.\""]),
)}

${section(
  6,
  "Trackers",
  "1 min",
  steps([
    "Click <b>Trackers</b> in the left menu and point at the prospect's tracker card.",
    "Click <b>Evidence</b> to show the matched records.",
    "<b>Report</b> downloads the tracker's Excel evidence pack.",
    "Point at the <b>New monitoring list</b> form: \"We'd build one of these for you.\"",
  ]) +
    shot("10_trackers", { crop: [0, 820] }) +
    does(
      "A tracker is a watch list of companies, PACs, committees and legislators. It refreshes automatically every month, matches new filings to the list, and keeps the history.",
    ) +
    shot("11_evidence", { crop: [0, 700], caption: "1 = how confident the match is (High, Medium). 2 = the matched records over time." }) +
    say(["\"Each record shows why it matched and how confident the match is, so nothing gets attributed to you by mistake.\""]),
)}

${section(
  7,
  "Search any name",
  "1 min",
  steps([
    "Click <b>Search Donations</b> and type a company or legislator the client mentions.",
    "Click <b>Search</b>.",
    "<b>Export to Excel</b> downloads exactly what is on screen.",
  ]) +
    shot("12_search", { crop: [0, 640] }) +
    say(["\"Name anyone your team cares about. We search every stored federal and Texas record in seconds.\""]),
)}

${section(
  8,
  "Export the evidence pack",
  "1 min",
  steps(["On <b>Overview</b>, click <b>Export workbook</b> (top right), or use <b>Data &amp; Exports</b> for the full workbook and CSV files.", "The tabs under the export cards show the raw records and the audit log."]) +
    shot("13_exports", { crop: [0, 480] }) +
    does("The workbook includes headline numbers, monthly trends, top recipients and employers, every matched record with its source ID, and compliance notes.") +
    say(["\"This is what goes to your board or your counsel: every number, and the official record behind it.\""]) +
    `<div class="pitch" style="margin-top:18px">Close: "We can set this up for your organization with your own watch list. Who should be on it?"</div>`,
)}

${PROSPECTS.map(prospect).join("")}

<section class="step">
  <header><span class="stepno">Reference</span><h2>Questions clients ask</h2></header>
  <dl class="qa">
    <dt>Where does the data come from?</dt><dd>The Federal Election Commission (OpenFEC) and the Texas Ethics Commission. Both are official public records.</dd>
    <dt>How current is it?</dt><dd>Trackers refresh every month on their own, and any tracker can be refreshed on demand. Filings appear once the campaign or PAC files them.</dd>
    <dt>Does an employer name mean the company donated?</dt><dd>No. It is the employer an individual listed when giving. Companies cannot give directly to federal candidates; we call these "employer signals".</dd>
    <dt>Can it track our competitors?</dt><dd>Yes. A tracker can hold competitors, your own PAC, committees, candidates or legislators.</dd>
    <dt>Is the AI making things up?</dt><dd>Contribution facts come only from the stored filings, with source record IDs. Web context is cited separately and labelled.</dd>
    <dt>Why are the Texas totals large?</dt><dd>Texas figures include both money raised by a PAC and money it spent, such as gifts to candidates. Say "activity tracked", not "money raised".</dd>
  </dl>
  <h3>Never say</h3>
  <div class="dont"><ul>
    <li>That anyone bribed, influenced or bought access, or that giving was "pay to play".</li>
    <li>That a company donated, when the record is an employee's personal gift.</li>
    <li>That the tool finds donors to solicit. It is for research and transparency, not fundraising lists.</li>
  </ul></div>
  <h3>If something goes wrong</h3>
  <table class="fix"><tbody>
    <tr><td>A page is blank or slow</td><td>Wait five seconds, then refresh the browser (Cmd+R). Data is saved on the server.</td></tr>
    <tr><td>AI Briefing takes over two minutes</td><td>Switch to the second tab where you ran the question earlier.</td></tr>
    <tr><td>The internet drops</td><td>Open the prospect's downloaded Excel workbook and walk through its tabs.</td></tr>
    <tr><td>A tracker says "running"</td><td>A refresh is pulling new filings. It finishes on its own in a few minutes.</td></tr>
  </tbody></table>
</section>
</body></html>`;

(async () => {
  fs.writeFileSync(path.join(DIR, "guide.html"), html);
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await page.goto("file://" + path.join(DIR, "guide.html"), { waitUntil: "networkidle" });
  await page.evaluate(() => document.fonts.ready);
  await page.pdf({
    path: OUT_PDF,
    format: "Letter",
    printBackground: true,
    displayHeaderFooter: true,
    headerTemplate: "<span></span>",
    footerTemplate:
      '<div style="width:100%;font:8px Helvetica,Arial,sans-serif;color:#8a919d;padding:0 0.6in;display:flex;justify-content:space-between"><span>Capitol File Assistant · Demo guide · 02 Dec 2026</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>',
    margin: { top: "0.55in", bottom: "0.6in", left: "0.6in", right: "0.6in" },
  });
  await browser.close();
  console.log("PDF:", OUT_PDF);
})();
