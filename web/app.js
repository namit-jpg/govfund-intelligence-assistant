// Capitol File Assistant: single-page portal on top of the Convex HTTP API.

const page = document.querySelector("#page");
const toastEl = document.querySelector("#toast");
const tooltipEl = document.querySelector("#tooltip");
const PAGES = ["overview", "ai", "tracker", "search", "fec", "data"];
const state = { page: "overview", scope: "", runs: [], selectedRunId: null, runDetail: null, config: null };

// ---------------------------------------------------------------- formatting

const esc = (value) =>
  String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

const money = (value) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(Number(value || 0));

const moneyShort = (value) => {
  const n = Number(value || 0);
  if (Math.abs(n) >= 1e6) return `$${(n / 1e6).toFixed(n >= 1e7 ? 1 : 2).replace(/\.0+$/, "")}M`;
  if (Math.abs(n) >= 1e4) return `$${Math.round(n / 1e3)}K`;
  return money(n);
};

const num = (value) => new Intl.NumberFormat("en-US").format(Number(value || 0));

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** dd MMM yyyy */
function fmtDate(value) {
  if (!value) return "";
  const m = String(value).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return String(value);
  return `${m[3]} ${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
}

/** dd MMM yyyy, HH:mm in the viewer's time zone */
function fmtDateTime(value) {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getDate())} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const fmtMonth = (ym) => {
  const m = String(ym || "").match(/^(\d{4})-(\d{2})/);
  return m ? `${MONTHS[Number(m[2]) - 1]} ${m[1]}` : String(ym || "");
};

const todayIso = () => new Date().toISOString().slice(0, 10);

const ACRONYMS = /\b(Llc|Pac|Lp|Llp|Usa|Us|Ii|Iii|Iv|Dba|Dnc|Rnc|Nrcc|Dccc|Dscc|Nrsc|Acec|Abc|Iadc|Agc|Nov|Pc|Na|Tx|Dc|Ceo|Cfo|Llp)\b/g;

const titleCase = (text) =>
  String(text || "")
    .toLowerCase()
    .replace(/\b([a-z])/g, (c) => c.toUpperCase())
    .replace(ACRONYMS, (w) => w.toUpperCase())
    .replace(/(?<!^)\b(Of|And|For|The|To|In|On|At)\b/g, (w) => w.toLowerCase());

// ---------------------------------------------------------------- icons

const ICON = {
  download: '<svg viewBox="0 0 24 24"><path d="M5 20h14v-2H5zm7-3l6-6-1.4-1.4L13 13.2V3h-2v10.2L7.4 9.6 6 11z"/></svg>',
  play: '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>',
  eye: '<svg viewBox="0 0 24 24"><path d="M12 5C7 5 2.7 8.1 1 12c1.7 3.9 6 7 11 7s9.3-3.1 11-7c-1.7-3.9-6-7-11-7zm0 11.5a4.5 4.5 0 110-9 4.5 4.5 0 010 9zm0-7a2.5 2.5 0 100 5 2.5 2.5 0 000-5z"/></svg>',
  refresh: '<svg viewBox="0 0 24 24"><path d="M17.7 6.3A8 8 0 1020 12h-2a6 6 0 11-1.8-4.2L13 11h7V4z"/></svg>',
  sheet: '<svg viewBox="0 0 24 24"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8zm-1 7V3.5L18.5 9zM8 13h3v2H8zm5 0h3v2h-3zm-5 4h3v2H8zm5 0h3v2h-3z"/></svg>',
  file: '<svg viewBox="0 0 24 24"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8zm-1 7V3.5L18.5 9zM8 13h8v2H8zm0 4h8v2H8z"/></svg>',
  spark: '<svg viewBox="0 0 24 24"><path d="M12 2l2.2 5.6L20 10l-5.8 2.4L12 18l-2.2-5.6L4 10l5.8-2.4z"/></svg>',
  check: '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M9 16.2l-3.5-3.5L4 14.2l5 5 11-11-1.4-1.4z"/></svg>',
  dot: '<svg viewBox="0 0 24 24" width="10" height="10"><circle cx="12" cy="12" r="5"/></svg>',
};

// ---------------------------------------------------------------- api

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: options.body instanceof FormData ? undefined : { "Content-Type": "application/json" },
    ...options,
  });
  if (!response.ok) {
    let message = `${response.status} request failed`;
    try {
      const body = await response.json();
      message = body.detail || body.message || message;
    } catch {
      message = (await response.text().catch(() => "")) || message;
    }
    throw new Error(message);
  }
  const type = response.headers.get("content-type") || "";
  return type.includes("application/json") ? response.json() : response.blob();
}

function showToast(message, isError = false) {
  toastEl.className = isError ? "toast error" : "toast";
  toastEl.textContent = message;
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => toastEl.classList.add("hidden"), 5500);
}

async function downloadFile(path, filename, button) {
  const label = button?.innerHTML;
  if (button) {
    button.disabled = true;
    button.innerHTML = `<span class="spinner"></span> Preparing…`;
  }
  try {
    const blob = await api(`${path}${path.includes("?") ? "&" : "?"}t=${Date.now()}`);
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  } catch (error) {
    showToast(error.message, true);
  } finally {
    if (button) {
      button.disabled = false;
      button.innerHTML = label;
    }
  }
}

// ---------------------------------------------------------------- building blocks

function pageHead(eyebrow, title, lede, actions = "") {
  return `<header class="page-head">
    <h1>${esc(title)}</h1>
    ${actions ? `<div class="head-actions">${actions}</div>` : ""}
  </header>`;
}

function card(title, body, sub = "", extraClass = "") {
  return `<section class="card ${extraClass}">
    ${title ? `<div class="card-head"><h2>${esc(title)}</h2></div>` : ""}
    ${body}
  </section>`;
}

const metric = (label, value) => `<div class="metric"><span>${esc(label)}</span><strong>${esc(value)}</strong></div>`;

function empty(title, detail = "") {
  return `<div class="empty"><strong>${esc(title)}</strong>${detail ? `<span>${detail}</span>` : ""}</div>`;
}

function statusBadge(status) {
  const s = String(status || "").toLowerCase();
  const tone = s === "completed" ? "good" : s === "partial" || s === "running" ? "warn" : s === "failed" ? "bad" : "";
  return `<span class="badge ${tone}">${esc(status || "No run")}</span>`;
}

function confidenceBadge(label) {
  const tone = label === "High" ? "good" : label === "Medium" ? "info" : label === "Low" ? "warn" : "";
  return `<span class="badge ${tone}">${esc(label || "n/a")}</span>`;
}

function severityBadge(level) {
  const tone = level === "error" ? "bad" : level === "warning" ? "warn" : "info";
  return `<span class="badge ${tone}">${esc(level)}</span>`;
}

/**
 * columns: { key, label, type?: "money"|"date"|"datetime"|"mono"|"num"|"wrap"|"title", render?(row) }
 */
function table(rows, columns, { emptyTitle = "No records yet", emptyDetail = "" } = {}) {
  if (!rows || !rows.length) return empty(emptyTitle, emptyDetail);
  const head = columns
    .map((c) => `<th class="${c.type === "money" || c.type === "num" ? "num" : ""}">${esc(c.label)}</th>`)
    .join("");
  const body = rows
    .map((row) => {
      const cells = columns.map((c) => {
        const raw = row[c.key];
        if (c.render) return `<td class="${c.cls || ""}">${c.render(row)}</td>`;
        if (c.type === "money") return `<td class="num money">${raw == null ? "" : esc(money(raw))}</td>`;
        if (c.type === "num") return `<td class="num">${raw == null ? "" : esc(num(raw))}</td>`;
        if (c.type === "date") return `<td>${esc(fmtDate(raw))}</td>`;
        if (c.type === "datetime") return `<td>${esc(fmtDateTime(raw))}</td>`;
        if (c.type === "mono") return `<td class="mono" title="${esc(raw)}">${esc(raw)}</td>`;
        if (c.type === "wrap") return `<td class="wrap">${esc(raw)}</td>`;
        if (c.type === "title") return `<td title="${esc(raw)}">${esc(raw ? titleCase(raw) : "")}</td>`;
        return `<td title="${esc(raw)}">${esc(raw)}</td>`;
      });
      return `<tr>${cells.join("")}</tr>`;
    })
    .join("");
  return `<div class="table-wrap"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

function tip(title, line) {
  return `data-tip-title="${esc(title)}" data-tip="${esc(line)}"`;
}

/** Horizontal bars; rows: { name, value, detail } */
function barChart(rows, format = moneyShort, { emptyTitle = "Nothing to chart yet" } = {}) {
  if (!rows.length) return empty(emptyTitle);
  const max = Math.max(...rows.map((r) => r.value), 1);
  return `<div class="bars">${rows
    .map(
      (r) => `<div class="bar-row" ${tip(r.name, r.detail || format(r.value))}>
        <div class="name">${esc(r.name)}</div>
        <div class="bar-track"><div class="bar-fill" style="width:${Math.max(1, (r.value / max) * 100)}%"></div></div>
        <div class="val">${esc(format(r.value))}</div>
      </div>`,
    )
    .join("")}</div>`;
}

// ---------------------------------------------------------------- charts
// Charts are mounted as placeholders and drawn at the container's real width,
// so SVG text never stretches. They redraw on resize.

const chartQueue = new Map();
let chartSeq = 0;

function mountChart(draw, height = 240) {
  const id = `chart${++chartSeq}`;
  chartQueue.set(id, { draw, height });
  return `<div class="chart" id="${id}" style="height:${height}px"></div>`;
}

function drawCharts() {
  for (const [id, { draw, height }] of chartQueue) {
    const el = document.getElementById(id);
    if (!el) {
      chartQueue.delete(id);
      continue;
    }
    el.innerHTML = draw(Math.max(240, el.clientWidth), height);
  }
}

let resizeTimer;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(drawCharts, 120);
});

const svgText = (x, y, text, anchor = "start", cls = "axis-label") =>
  `<text class="${cls}" x="${x}" y="${y}" text-anchor="${anchor}">${esc(text)}</text>`;

/** Time series: area + 2px line, crosshair snaps to the nearest month. points: { label: "YYYY-MM", value, count } */
function areaChart(points, height = 260) {
  if (!points.length) return empty("No dated records yet");
  const filled = fillMonths(points);
  return mountChart((W, H) => {
    const padL = 52, padR = 12, padT = 12, padB = 28;
    const plotW = W - padL - padR, plotH = H - padT - padB;
    const nice = niceMax(Math.max(...filled.map((p) => p.value), 1));
    const x = (i) => padL + (filled.length === 1 ? plotW / 2 : (i / (filled.length - 1)) * plotW);
    const y = (v) => padT + plotH - (v / nice) * plotH;
    const line = filled.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join("");
    const area = `${line}L${x(filled.length - 1).toFixed(1)},${padT + plotH}L${x(0).toFixed(1)},${padT + plotH}Z`;
    const grid = [0, 0.5, 1]
      .map((f) => `<line class="gridline" x1="${padL}" x2="${W - padR}" y1="${y(f * nice)}" y2="${y(f * nice)}"/>${svgText(padL - 8, y(f * nice) + 4, moneyShort(f * nice), "end")}`)
      .join("");
    const every = Math.max(1, Math.ceil(filled.length / Math.max(2, Math.floor(plotW / 80))));
    const labels = filled.map((p, i) => (i % every === 0 ? svgText(x(i), H - 8, fmtMonth(p.label), "middle") : "")).join("");
    const slot = plotW / Math.max(1, filled.length - 1);
    const hits = filled
      .map(
        (p, i) =>
          `<rect class="hit" data-x="${x(i)}" data-y="${y(p.value)}" x="${x(i) - slot / 2}" y="${padT}" width="${slot}" height="${plotH}" ${tip(fmtMonth(p.label), `${money(p.value)} · ${num(p.count)} records`)}/>`,
      )
      .join("");
    return `<svg class="viz area" width="${W}" height="${H}" role="img" aria-label="Contribution amount by month">
      <defs><linearGradient id="areaFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--series-1)" stop-opacity="0.22"/><stop offset="1" stop-color="var(--series-1)" stop-opacity="0.02"/></linearGradient></defs>
      ${grid}<path d="${area}" fill="url(#areaFill)"/><path d="${line}" class="series-line"/>
      <line class="crosshair" x1="0" x2="0" y1="${padT}" y2="${padT + plotH}" visibility="hidden"/><circle class="crossdot" r="4.5" visibility="hidden"/>
      ${labels}${hits}</svg>`;
  }, height);
}

function niceMax(value) {
  const exp = 10 ** Math.floor(Math.log10(value));
  const f = value / exp;
  const step = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  return step * exp;
}

function fillMonths(points) {
  const sorted = [...points].sort((a, b) => (a.label < b.label ? -1 : 1));
  const byMonth = new Map(sorted.map((p) => [p.label, p]));
  const [y0, m0] = sorted[0].label.split("-").map(Number);
  const [y1, m1] = sorted[sorted.length - 1].label.split("-").map(Number);
  const out = [];
  for (let y = y0, m = m0; y < y1 || (y === y1 && m <= m1); m === 12 ? ((m = 1), y++) : m++) {
    const key = `${y}-${String(m).padStart(2, "0")}`;
    out.push(byMonth.get(key) || { label: key, value: 0, count: 0 });
  }
  return out;
}

/** Categorical columns (histogram); rows: { name, value, detail } */
function columnChart(rows, format = num, height = 240) {
  if (!rows.length || !rows.some((r) => r.value)) return empty("Nothing to chart yet");
  return mountChart((W, H) => {
    const padL = 8, padR = 8, padT = 22, padB = 28;
    const plotW = W - padL - padR, plotH = H - padT - padB;
    const max = Math.max(...rows.map((r) => r.value), 1);
    const slot = plotW / rows.length;
    const barW = Math.min(64, slot - 10);
    const cols = rows
      .map((r, i) => {
        const h = r.value ? Math.max(3, (r.value / max) * plotH) : 0;
        const x = padL + i * slot + (slot - barW) / 2;
        const yTop = padT + plotH - h;
        const rr = Math.min(4, h);
        const path = h ? `M${x},${padT + plotH}V${yTop + rr}Q${x},${yTop} ${x + rr},${yTop}H${x + barW - rr}Q${x + barW},${yTop} ${x + barW},${yTop + rr}V${padT + plotH}Z` : "";
        return `<g class="mark" ${tip(r.name, r.detail || format(r.value))}><rect class="hit" x="${padL + i * slot}" y="${padT - 18}" width="${slot}" height="${plotH + 18}"/><path class="col" d="${path}"/>
          ${svgText(x + barW / 2, yTop - 6, format(r.value), "middle", "value-label")}${svgText(x + barW / 2, H - 8, r.name, "middle")}</g>`;
      })
      .join("");
    return `<svg class="viz" width="${W}" height="${H}" role="img" aria-label="Distribution"><line class="baseline" x1="${padL}" x2="${W - padR}" y1="${padT + plotH}" y2="${padT + plotH}"/>${cols}</svg>`;
  }, height);
}

/** One whole split into a few parts: a segmented bar with a legend that carries the values. parts: { name, value, color } */
function segmentedBar(parts, format = moneyShort) {
  const total = parts.reduce((s, p) => s + p.value, 0);
  if (!total) return empty("No data for this split");
  const segs = parts
    .filter((p) => p.value > 0)
    .map(
      (p) =>
        `<div class="seg" style="flex:${p.value};background:${p.color}" ${tip(p.name, `${format(p.value)} · ${Math.round((p.value / total) * 100)}%`)}></div>`,
    )
    .join("");
  const legend = parts
    .map(
      (p) => `<div class="legend-row"><span class="key" style="background:${p.color}"></span><span class="lname">${esc(p.name)}</span><span class="lval">${esc(format(p.value))}</span><span class="lpct">${Math.round((p.value / total) * 100)}%</span></div>`,
    )
    .join("");
  return `<div class="segbar">${segs}</div><div class="legend">${legend}</div>`;
}

/** Ranked meter list: name, share bar against the largest, figure and a secondary fact. rows: { name, value, detail, aside } */
function meterList(rows, format = moneyShort) {
  if (!rows.length) return empty("Nothing to show yet");
  const max = Math.max(...rows.map((r) => r.value), 1);
  return `<div class="meters">${rows
    .map(
      (r, i) => `<div class="meter" ${tip(r.name, r.detail || format(r.value))}>
        <span class="rank">${i + 1}</span>
        <div class="mbody"><div class="mtop"><span class="mname">${esc(r.name)}</span><span class="mval">${esc(format(r.value))}</span></div>
        <div class="mtrack"><div class="mfill" style="width:${Math.max(1.5, (r.value / max) * 100)}%"></div></div>
        ${r.aside ? `<div class="maside">${esc(r.aside)}</div>` : ""}</div>
      </div>`,
    )
    .join("")}</div>`;
}

/** Lollipop dot plot for ranked people/entities. rows: { name, value, detail } */
function dotPlot(rows, format = moneyShort) {
  if (!rows.length) return empty("Nothing to show yet");
  const max = Math.max(...rows.map((r) => r.value), 1);
  return `<div class="dots">${rows
    .map(
      (r) => `<div class="dot-row" ${tip(r.name, r.detail || format(r.value))}><span class="dname">${esc(r.name)}</span>
        <span class="dtrack"><span class="dstem" style="width:${(r.value / max) * 100}%"></span><span class="ddot" style="left:${(r.value / max) * 100}%"></span></span>
        <span class="dval">${esc(format(r.value))}</span></div>`,
    )
    .join("")}</div>`;
}

const PARTY_COLORS = [
  [/democrat/i, "#257de0", "Democratic"],
  [/republican/i, "#ec4647", "Republican"],
];

function partyParts(partyRows, total) {
  const buckets = { Democratic: 0, Republican: 0, "No party listed": 0 };
  for (const r of partyRows) {
    const hit = PARTY_COLORS.find(([re]) => re.test(r.party || ""));
    buckets[hit ? hit[2] : "No party listed"] += Number(r.total_amount || 0);
  }
  // Rows with no party at all (PACs, conduits) are the remainder of the total.
  buckets["No party listed"] += Math.max(0, Number(total || 0) - partyRows.reduce((sum, r) => sum + Number(r.total_amount || 0), 0));
  return [
    { name: "Democratic", value: buckets.Democratic, color: "#257de0" },
    { name: "Republican", value: buckets.Republican, color: "#ec4647" },
    { name: "No party listed", value: buckets["No party listed"], color: "#00b894" },
  ];
}

// tooltip layer for every chart
document.addEventListener("mousemove", (event) => {
  const target = event.target.closest?.("[data-tip]");
  document.querySelectorAll("svg.area").forEach((svg) => {
    if (!target || !svg.contains(target)) {
      svg.querySelector(".crosshair")?.setAttribute("visibility", "hidden");
      svg.querySelector(".crossdot")?.setAttribute("visibility", "hidden");
    }
  });
  if (!target) {
    tooltipEl.hidden = true;
    return;
  }
  if (target.dataset.x) {
    const svg = target.ownerSVGElement;
    const ch = svg.querySelector(".crosshair");
    const dot = svg.querySelector(".crossdot");
    ch.setAttribute("x1", target.dataset.x);
    ch.setAttribute("x2", target.dataset.x);
    ch.setAttribute("visibility", "visible");
    dot.setAttribute("cx", target.dataset.x);
    dot.setAttribute("cy", target.dataset.y);
    dot.setAttribute("visibility", "visible");
  }
  tooltipEl.innerHTML = `<strong>${esc(target.dataset.tip)}</strong><span>${esc(target.dataset.tipTitle)}</span>`;
  tooltipEl.hidden = false;
  const pad = 14;
  const rect = tooltipEl.getBoundingClientRect();
  let x = event.clientX + pad;
  let y = event.clientY + pad;
  if (x + rect.width > window.innerWidth - 8) x = event.clientX - rect.width - pad;
  if (y + rect.height > window.innerHeight - 8) y = event.clientY - rect.height - pad;
  tooltipEl.style.left = `${x}px`;
  tooltipEl.style.top = `${y}px`;
});

function groupRows(rows, key, limit = 10) {
  const map = new Map();
  rows.forEach((row) => {
    const name = row[key];
    if (!name) return;
    const current = map.get(name) || { name, value: 0, count: 0 };
    current.value += Number(row.amount || 0);
    current.count += 1;
    map.set(name, current);
  });
  return [...map.values()].sort((a, b) => b.value - a.value).slice(0, limit);
}

function monthlyFromRows(rows) {
  const map = new Map();
  rows.forEach((row) => {
    if (!row.transaction_date) return;
    const m = String(row.transaction_date).slice(0, 7);
    const cur = map.get(m) || { label: m, value: 0, count: 0 };
    cur.value += Number(row.amount || 0);
    cur.count += 1;
    map.set(m, cur);
  });
  return [...map.values()].sort((a, b) => (a.label < b.label ? -1 : 1));
}

// ---------------------------------------------------------------- markdown (AI memo)

function inlineMarkdown(text) {
  return esc(text)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>");
}

function renderMarkdown(text) {
  const lines = String(text || "").split(/\r?\n/);
  const html = [];
  let list = null;
  let tableRows = [];
  const closeList = () => {
    if (list) html.push(`</${list}>`);
    list = null;
  };
  const flushTable = () => {
    if (!tableRows.length) return;
    const rows = tableRows.filter((r) => !/^\|?\s*:?-{2,}/.test(r));
    const cells = (r) => r.replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
    const [head, ...body] = rows;
    html.push(
      `<div class="table-wrap"><table><thead><tr>${cells(head).map((c) => `<th>${inlineMarkdown(c)}</th>`).join("")}</tr></thead><tbody>${body
        .map((r) => `<tr>${cells(r).map((c) => `<td class="wrap">${inlineMarkdown(c)}</td>`).join("")}</tr>`)
        .join("")}</tbody></table></div>`,
    );
    tableRows = [];
  };
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("|")) {
      closeList();
      tableRows.push(trimmed);
      continue;
    }
    flushTable();
    if (!trimmed) {
      closeList();
      continue;
    }
    const heading = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      closeList();
      const level = Math.min(Math.max(heading[1].length, 2), 4);
      html.push(`<h${level}>${inlineMarkdown(heading[2])}</h${level}>`);
      continue;
    }
    const bullet = trimmed.match(/^[-*•]\s+(.+)$/);
    const ordered = trimmed.match(/^\d+[.)]\s+(.+)$/);
    if (bullet || ordered) {
      const kind = bullet ? "ul" : "ol";
      if (list !== kind) {
        closeList();
        html.push(`<${kind}>`);
        list = kind;
      }
      html.push(`<li>${inlineMarkdown((bullet || ordered)[1])}</li>`);
      continue;
    }
    if (/^(-{3,}|\*{3,})$/.test(trimmed)) {
      closeList();
      continue;
    }
    closeList();
    html.push(`<p>${inlineMarkdown(trimmed)}</p>`);
  }
  closeList();
  flushTable();
  return `<article class="memo">${html.join("")}</article>`;
}

// ---------------------------------------------------------------- columns

const txnColumns = [
  { key: "transaction_date", label: "Date", type: "date" },
  { key: "amount", label: "Amount", type: "money" },
  { key: "contributor_name", label: "Contributor", type: "title" },
  { key: "contributor_employer", label: "Employer signal", type: "title" },
  { key: "recipient_name", label: "Recipient", type: "title" },
  { key: "party", label: "Party" },
  { key: "contributor_state", label: "State" },
  { key: "cycle", label: "Cycle" },
  { key: "source_record_id", label: "Source record", type: "mono" },
];

const trackerColumns = [
  { key: "transaction_date", label: "Date", type: "date" },
  { key: "amount", label: "Amount", type: "money" },
  { key: "matched_entity_name", label: "Matched entity" },
  { key: "confidence_label", label: "Match", render: (r) => confidenceBadge(r.confidence_label) },
  { key: "matched_on_field", label: "Matched on", render: (r) => esc(String(r.matched_on_field || "").replaceAll("_", " ")) },
  { key: "contributor_name", label: "Contributor", type: "title" },
  { key: "contributor_employer", label: "Employer signal", type: "title" },
  { key: "recipient_name", label: "Recipient", type: "title" },
  { key: "source_record_id", label: "Source record", type: "mono" },
];

// ---------------------------------------------------------------- system status (sidebar)

async function loadStatus() {
  try {
    state.config = await api("/ingestion/config");
  } catch {
    state.config = null;
  }
}

function prettyModel(id) {
  if (!id) return "";
  const m = id.match(/^claude-([a-z]+)-(\d+)(?:-(\d+))?$/);
  return m ? `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ""}` : id;
}

// ---------------------------------------------------------------- overview

async function renderOverview() {
  const [watchlists, data] = await Promise.all([
    api("/watchlists"),
    api(state.scope ? `/analytics/overview?watchlist_id=${state.scope}` : "/analytics/overview"),
  ]);
  const k = data.kpis || {};
  const exportPath = state.scope ? `/exports/watchlists/${state.scope}.xlsx` : "/exports/excel";
  const exportName = state.scope ? `${slug(data.watchlist?.name || "tracker")}.xlsx` : "capitol_file_full_export.xlsx";
  const actions = `<button class="btn" data-export="${exportPath}" data-filename="${exportName}">${ICON.sheet} Export workbook</button>
    <button class="btn primary" data-goto="fec">${ICON.refresh} Pull FEC data</button>`;
  const scopes = [`<button class="${state.scope ? "" : "on"}" data-scope="">All records</button>`]
    .concat(watchlists.map((w) => `<button class="${String(state.scope) === String(w.id) ? "on" : ""}" data-scope="${w.id}">${esc(w.name)}</button>`))
    .join("");
  const scopeBar = watchlists.length ? `<div class="scopebar"><div class="segmented">${scopes}</div></div>` : "";
  if (!k.total_records) {
    page.innerHTML = pageHead("", "Overview", "", actions) + scopeBar + card("", empty("No records yet", "Run an FEC data pull or a tracker to load public contribution records."));
    bindScopes();
    return;
  }
  const monthly = new Map();
  (data.monthly_trend || []).forEach((r) => {
    const cur = monthly.get(r.month) || { label: r.month, value: 0, count: 0 };
    cur.value += Number(r.total_amount || 0);
    cur.count += Number(r.transaction_count || 0);
    monthly.set(r.month, cur);
  });
  const months = [...monthly.values()];
  const employers = (data.employer_groups || []).slice(0, 10).map((r) => ({
    name: titleCase(r.employer),
    value: r.total_amount,
    detail: `${money(r.total_amount)} · ${num(r.transaction_count)} records`,
    aside: `${num(r.unique_contributors)} contributor${r.unique_contributors === 1 ? "" : "s"} · ${num(r.transaction_count)} records${r.variants > 1 ? ` · ${r.variants} spellings merged` : ""}`,
  }));
  const recipients = (data.top_recipients || []).slice(0, 10).map((r) => ({
    name: titleCase(r.recipient_name),
    value: r.total_amount,
    detail: `${money(r.total_amount)} · ${num(r.transaction_count)} records`,
  }));
  const sizes = (data.size_distribution || []).map((r) => ({
    name: r.bucket,
    value: r.transaction_count,
    detail: `${num(r.transaction_count)} records · ${money(r.total_amount)}`,
  }));
  const contributors = (data.top_contributors || []).slice(0, 10).map((r) => ({
    name: titleCase(r.contributor_name),
    value: r.total_amount,
    detail: `${money(r.total_amount)} · ${num(r.transaction_count)} records`,
  }));
  const topics = (data.topic_distribution || [])
    .filter((r) => !["Unknown", "General Political"].includes(r.topic_tag))
    .slice(0, 8)
    .map((r) => ({ name: r.topic_tag, value: r.transaction_count, detail: `${num(r.transaction_count)} records · ${money(r.total_amount)}`, aside: money(r.total_amount) }));

  page.innerHTML = `
    ${pageHead("", data.watchlist ? data.watchlist.name : "Overview", "", actions)}
    ${scopeBar}
    <section class="kpis">
      <div class="kpi hero"><div class="label">Total contributions</div><div class="value">${esc(moneyShort(k.total_contribution_amount))}</div></div>
      <div class="kpi"><div class="label">Records</div><div class="value">${esc(num(k.total_records))}</div></div>
      <div class="kpi"><div class="label">Recipients</div><div class="value">${esc(num(k.unique_recipients))}</div></div>
      <div class="kpi"><div class="label">Contributors</div><div class="value">${esc(num(k.unique_contributors))}</div></div>
    </section>
    ${card("Contributions over time", areaChart(months))}
    <div class="grid two">
      ${card("Employer signals", meterList(employers))}
      ${card("Top recipients", barChart(recipients))}
    </div>
    <div class="grid two">
      ${card("Party split", segmentedBar(partyParts(data.party_distribution || [], k.total_contribution_amount)))}
      ${card("Contribution size", columnChart(sizes, num, 220))}
    </div>
    <div class="grid two">
      ${card("Top contributors", dotPlot(contributors))}
      ${card("Industry topics", topics.length ? meterList(topics, (v) => `${num(v)} records`) : empty("No industry keywords found"))}
    </div>
    ${card("Largest records", table(data.recent_high_value || [], txnColumns))}
  `;
  bindScopes();
}

function bindScopes() {
  document.querySelectorAll("[data-scope]").forEach((b) =>
    b.addEventListener("click", () => {
      state.scope = b.dataset.scope;
      render();
    }),
  );
}

const slug = (text) =>
  String(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "");

// ---------------------------------------------------------------- AI briefing

const SUGGESTED_QUESTIONS = [
  "Which federal candidates and PACs received the most from employees of Raba Kistner and other Texas engineering firms?",
  "Compare giving by employees of Nabors, Transocean, Patterson-UTI and Precision Drilling in the 2024 cycle.",
  "What does the ACEC PAC's recent giving look like, and which recipients recur?",
  "Summarize contribution patterns for Houston-area construction contractors and the ABC PAC.",
];

const AI_STEPS = [
  "Searching locally stored FEC and Texas records",
  "Checking whether a live OpenFEC lookup is needed",
  "Gathering public web context",
  "Writing the analyst memo",
];

async function renderAi() {
  const [status, watchlists] = await Promise.all([api("/ai/status"), api("/watchlists")]);
  const options = [`<option value="">All locally stored records</option>`]
    .concat(watchlists.map((w) => `<option value="${w.id}">Tracker: ${esc(w.name)}</option>`))
    .join("");
  page.innerHTML = `
    ${pageHead("Intelligence", "AI Briefing", "Ask a plain-language question. Contribution facts come only from stored FEC and Texas records; Claude adds clearly separated public web context and cites it.")}
    ${
      !status.enabled
        ? card("", `<div class="note warn">${esc(status.message)}</div>`)
        : `<section class="card composer">
            <form id="aiForm">
              <textarea name="question" aria-label="Question" placeholder="e.g. Which recipients do employees of Houston drilling contractors support, and how concentrated is that giving?" required></textarea>
              <div class="composer-row">
                <label>Evidence scope<select name="watchlist_id">${options}</select></label>
                <label class="check"><input name="include_web_context" type="checkbox" checked /> Include web and news context</label>
                <button class="btn accent" type="submit">${ICON.spark} Generate briefing</button>
              </div>
            </form>
            <div class="suggestions">${SUGGESTED_QUESTIONS.map((q) => `<button class="suggestion" type="button">${esc(q)}</button>`).join("")}</div>
          </section>
          <div id="aiOutput"></div>`
    }
  `;
  const form = document.querySelector("#aiForm");
  if (!form) return;
  const textarea = form.querySelector("textarea");
  document.querySelectorAll(".suggestion").forEach((b) =>
    b.addEventListener("click", () => {
      textarea.value = b.textContent;
      textarea.focus();
    }),
  );
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = form.querySelector("button[type='submit']");
    const values = Object.fromEntries(new FormData(form).entries());
    if (!String(values.question || "").trim()) return;
    button.disabled = true;
    button.innerHTML = `<span class="spinner"></span> Working…`;
    const out = document.querySelector("#aiOutput");
    let step = 0;
    const drawProgress = () => {
      out.innerHTML = card(
        "Preparing briefing",
        `<div class="progress-steps">${AI_STEPS.map(
          (s, i) => `<div class="${i < step ? "done" : i === step ? "on" : ""}"><span class="mark">${i < step ? ICON.check : i === step ? '<span class="spinner"></span>' : ICON.dot}</span>${esc(s)}</div>`,
        ).join("")}</div>`,
        "This usually takes about a minute",
      );
    };
    drawProgress();
    const timer = setInterval(() => {
      if (step < AI_STEPS.length - 1) {
        step += 1;
        drawProgress();
      }
    }, 9000);
    try {
      const result = await api("/ai/ask", {
        method: "POST",
        body: JSON.stringify({
          question: values.question,
          insight_type: "freeform_campaign_finance_question",
          include_web_context: Boolean(values.include_web_context),
          filters: values.watchlist_id ? { watchlist_id: Number(values.watchlist_id) } : {},
        }),
      });
      out.innerHTML = renderBrief(result);
      out.scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (error) {
      out.innerHTML = card("", `<div class="note bad">${esc(error.message)}</div>`);
    } finally {
      clearInterval(timer);
      button.disabled = false;
      button.innerHTML = `${ICON.spark} Generate briefing`;
    }
  });
}

function renderBrief(result) {
  if (!result.output_text) {
    return card("", `<div class="note ${result.mode === "compliance_block" ? "warn" : "bad"}">${esc(result.message || "No briefing was produced.")}</div>`);
  }
  const facts = result.facts || {};
  const web = result.web_context || facts.web_context || {};
  const records = facts.matching_record_count ?? facts.normalized_records_available ?? 0;
  const live = facts.live_fec_lookup || {};
  const liveText =
    {
      not_needed: "Not needed",
      skipped: "Skipped",
      completed: "Completed",
      partial: "Partial",
      failed: "Failed",
      tracker_refresh: "Tracker refreshed",
      tracker_refresh_failed: "Tracker refresh failed",
    }[live.status] || live.status || "n/a";
  const scope =
    {
      tracked_watchlist_records: "Tracker records",
      selected_fec_snapshot: "FEC snapshot",
      question_inferred_local_fec_search: "Stored records",
    }[facts.selection_method] || "Stored records";
  const citations = web.citations || [];
  const host = (url) => {
    try {
      return new URL(url).hostname.replace(/^www\./, "");
    } catch {
      return url;
    }
  };
  const cutOff = result.message?.includes("cut off") ? `<div class="note warn" style="margin-bottom:14px">${esc(result.message)}</div>` : "";
  return `<div class="grid split-r">
    <section class="card">${cutOff}${renderMarkdown(result.output_text)}</section>
    <aside class="memo-meta">
      ${card(
        "Evidence used",
        `<div class="metrics">
          ${metric("Records analyzed", num(records))}
          ${metric("Amount", moneyShort(facts.total_amount || 0))}
          ${metric("Scope", scope)}
          ${metric("Live FEC lookup", liveText)}
        </div>`,
      )}
      ${card(
        "Web sources",
        citations.length
          ? `<ol class="sources">${citations
              .map((c) => `<li><div><a href="${esc(c.url)}" target="_blank" rel="noopener noreferrer">${esc(c.title || host(c.url))}</a><span>${esc(host(c.url))}</span></div></li>`)
              .join("")}</ol>`
          : `<div class="note">${web.status === "not_requested" ? "Web context was not requested." : "No web sources were cited."}</div>`,
        web.searches ? `${num(web.searches)} searches` : "",
      )}
      <div class="note">${esc(result.compliance_footer || "")}</div>
    </aside>
  </div>`;
}

// ---------------------------------------------------------------- trackers

const entityLabel = (type) =>
  ({ EMPLOYER_SIGNAL: "Employer", RECIPIENT: "Recipient", COMMITTEE: "Committee", CANDIDATE: "Candidate", COMPANY_SIGNAL: "Company", BUSINESS: "Business" })[type] ||
  titleCase(type);

const cadenceLabel = (c) => ({ daily: "Daily", monthly: "Monthly", historical_only: "Historical only" })[c] || c;

async function renderTracker() {
  const watchlists = await api("/watchlists");
  const today = new Date();
  const defaultName = `Monitoring list ${String(today.getDate()).padStart(2, "0")} ${MONTHS[today.getMonth()]} ${today.getFullYear()}`;
  const list = watchlists.length
    ? `<div class="tracker-list">${watchlists
        .map((w) => {
          const latest = w.latest_run || {};
          const chips = (w.entities || [])
            .slice(0, 8)
            .map((e) => `<span class="chip"><b>${esc(entityLabel(e.entity_type))}</b>${esc(e.entity_name)}</span>`)
            .join("");
          const more = (w.entities || []).length > 8 ? `<span class="chip">+${w.entities.length - 8} more</span>` : "";
          return `<div class="tracker-item">
            <div>
              <h3>${esc(w.name)}</h3>
              <div class="meta">
                ${statusBadge(latest.status)}
                <span>${esc(num(latest.matched_count || 0))} matched</span>
                <span>${esc(cadenceLabel(w.cadence))}</span>
                <span>Last run ${esc(w.last_run_at ? fmtDateTime(w.last_run_at) : "never")}</span>
              </div>
            </div>
            <div class="actions">
              <button class="btn sm" data-run-watchlist="${w.id}" type="button">${ICON.play} Run now</button>
              <button class="btn sm" data-view-watchlist="${w.id}" type="button">${ICON.eye} Evidence</button>
              <button class="btn sm ghost" data-export="/exports/watchlists/${w.id}.xlsx" data-filename="tracker_${w.id}.xlsx" type="button">${ICON.download} Report</button>
            </div>
            <div class="chips">${chips}${more}</div>
          </div>`;
        })
        .join("")}</div>`
    : empty("No trackers yet", "Create a monitoring list to watch competitors, legislators, PACs or committees.");

  page.innerHTML = `
    ${pageHead("Monitoring", "Trackers", "Watch businesses, legislators, PACs and committees. Each run pulls fresh OpenFEC records and links the matches, with a confidence score for every match.")}
    <div class="grid split">
      <section class="card">
        <div class="card-head"><h2>New monitoring list</h2></div>
        <form id="trackerForm" class="form-grid">
          <label class="span-all">Name<input name="name" value="${esc(defaultName)}" /></label>
          <label class="span-all">Businesses and employer signals<textarea name="businesses" rows="3" placeholder="One per line, e.g. Nabors"></textarea></label>
          <label class="span-all">Legislators, recipients and PACs<textarea name="recipients" rows="3" placeholder="One per line"></textarea></label>
          <label>Committee IDs<textarea name="committee_ids" rows="2" placeholder="C00010603"></textarea></label>
          <label>Candidate IDs<textarea name="candidate_ids" rows="2" placeholder="H8TX07181"></textarea></label>
          <label>From<input name="date_from" type="date" /></label>
          <label>To<input name="date_to" type="date" /></label>
          <label>Cycle<input name="cycle" placeholder="2026" inputmode="numeric" /></label>
          <label>Max records per run<input name="max_records" type="number" min="25" max="5000" step="25" value="250" /></label>
          <label>Frequency<select name="cadence"><option value="monthly">Monthly</option><option value="daily">Daily</option><option value="historical_only">Historical only</option></select></label>
          <label>Minimum amount<input name="min_amount" type="number" min="0" step="100" placeholder="Optional" /></label>
          <div class="span-all" id="trackerResult"></div>
          <button class="btn primary span-all" type="submit">Save monitoring list</button>
        </form>
      </section>
      <section class="card">
        <div class="card-head"><h2>Saved trackers</h2></div>
        ${list}
      </section>
    </div>
    <div id="trackerEvidence"></div>
  `;

  if (watchlists.some((w) => w.latest_run?.status === "running")) {
    const runningIds = new Set(watchlists.filter((w) => w.latest_run?.status === "running").map((w) => w.id));
    const poll = async () => {
      if (state.page !== "tracker") return;
      const latest = await api("/watchlists").catch(() => null);
      const done = (latest || []).filter((w) => runningIds.has(w.id) && w.latest_run?.status !== "running");
      if (done.length) {
        done.forEach((w) => showToast(`${w.name}: ${w.latest_run.status}, ${num(w.latest_run.matched_count)} matched records.`));
        renderTracker();
      } else {
        renderTracker.poll = setTimeout(poll, 5000);
      }
    };
    clearTimeout(renderTracker.poll);
    renderTracker.poll = setTimeout(poll, 5000);
  }

  document.querySelector("#trackerForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.target).entries());
    const lines = (v, n) => String(v || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean).slice(0, n);
    const entities = [
      ...lines(values.businesses, 10).map((name) => ({ entity_name: name, entity_type: "EMPLOYER_SIGNAL" })),
      ...lines(values.recipients, 20).map((name) => ({ entity_name: name, entity_type: "RECIPIENT" })),
      ...lines(values.committee_ids, 20).map((name) => ({ entity_name: name, entity_type: "COMMITTEE", committee_id: name })),
      ...lines(values.candidate_ids, 20).map((name) => ({ entity_name: name, entity_type: "CANDIDATE", candidate_id: name })),
    ];
    const result = document.querySelector("#trackerResult");
    if (!entities.length) {
      result.innerHTML = `<div class="note bad">Add at least one business, recipient, committee or candidate.</div>`;
      return;
    }
    try {
      const saved = await api("/watchlists", {
        method: "POST",
        body: JSON.stringify({
          name: String(values.name || defaultName).trim() || defaultName,
          watchlist_type: "donation_monitor",
          description: "Client-facing donation monitoring list",
          entities,
          cadence: values.cadence || "monthly",
          max_records: Number(values.max_records || 250),
          enabled: true,
          filters: {
            date_from: values.date_from,
            date_to: values.date_to,
            cadence: values.cadence,
            min_amount: values.min_amount,
            cycle: values.cycle,
            max_records: Number(values.max_records || 250),
          },
        }),
      });
      showToast(`Saved "${saved.name}". Run it now, or the scheduler will pick it up.`);
      await renderTracker();
    } catch (error) {
      result.innerHTML = `<div class="note bad">${esc(error.message)}</div>`;
    }
  });

  document.querySelectorAll("[data-run-watchlist]").forEach((button) =>
    button.addEventListener("click", async () => {
      button.disabled = true;
      button.innerHTML = `<span class="spinner"></span> Running…`;
      try {
        await api(`/watchlists/${button.dataset.runWatchlist}/run?live=true`, { method: "POST" });
        showToast("Run started. Fresh OpenFEC records are being pulled and matched.");
        await renderTracker();
      } catch (error) {
        showToast(error.message, true);
        button.disabled = false;
        button.innerHTML = `${ICON.play} Run now`;
      }
    }),
  );

  document.querySelectorAll("[data-view-watchlist]").forEach((button) =>
    button.addEventListener("click", async () => {
      const box = document.querySelector("#trackerEvidence");
      box.innerHTML = `<div class="skeleton" style="height:240px"></div>`;
      try {
        const data = await api(`/watchlists/${button.dataset.viewWatchlist}/transactions?limit=250`);
        const rows = data.items || [];
        const recips = groupRows(rows, "recipient_name", 8).map((r) => ({ ...r, name: titleCase(r.name), detail: `${money(r.value)} · ${num(r.count)} records` }));
        box.innerHTML = card(
          `Evidence: ${data.watchlist?.name || ""}`,
          `${rows.length ? `<div class="grid two" style="margin-bottom:18px"><div>${areaChart(monthlyFromRows(rows), 220)}</div><div>${barChart(recips)}</div></div>` : ""}
           ${table(rows, trackerColumns, { emptyTitle: "No matched records", emptyDetail: "Run the tracker to pull and match records." })}`,
          `${num(data.total || 0)} matched records`,
        );
        drawCharts();
        box.scrollIntoView({ behavior: "smooth", block: "start" });
      } catch (error) {
        box.innerHTML = card("", `<div class="note bad">${esc(error.message)}</div>`);
      }
    }),
  );
}

// ---------------------------------------------------------------- search

async function renderSearch() {
  page.innerHTML = `
    ${pageHead("Records", "Search donations", "Search every stored record by contributor, employer, recipient, committee or source ID. This searches the portal's records, not the live FEC site.")}
    <section class="card">
      <form id="searchForm" class="form-grid">
        <label class="span-all">Search<input name="q" placeholder="Contributor, employer, recipient, committee or source ID" /></label>
        <label>Source<select name="source_system"><option>All</option><option>FEC</option><option>TEC</option></select></label>
        <label>Contributor<input name="contributor_name" /></label>
        <label>Employer signal<input name="contributor_employer" /></label>
        <label>Recipient<input name="recipient" /></label>
        <label>State<input name="state" maxlength="2" placeholder="TX" /></label>
        <label>Cycle<input name="cycle" placeholder="2024" /></label>
        <label>Min amount<input name="min_amount" type="number" min="0" /></label>
        <label>Max amount<input name="max_amount" type="number" min="0" /></label>
        <div class="span-all" style="display:flex;gap:8px;justify-content:flex-end">
          <button class="btn ghost" type="reset">Clear</button>
          <button class="btn primary" type="submit">Search</button>
        </div>
      </form>
    </section>
    <section class="card">
      <div class="card-head"><h2>Results</h2><button id="exportSearch" class="btn sm" type="button">${ICON.sheet} Export to Excel</button></div>
      <div id="searchResults"><div class="skeleton" style="height:240px"></div></div>
    </section>
  `;
  let params = new URLSearchParams();
  let items = [];
  const PAGE = 100;
  const draw = (data) => {
    const q = params.get("q");
    const none =
      Number(data.total || 0) === 0 && q
        ? `<div class="note warn" style="margin-bottom:12px">No stored records match "${esc(q)}". Run a targeted FEC Data Pull, or try a committee or candidate alias.</div>`
        : "";
    const more =
      items.length < data.total
        ? `<div style="display:flex;justify-content:center;margin-top:12px"><button id="loadMore" class="btn sm" type="button">Load ${num(Math.min(PAGE, data.total - items.length))} more</button></div>`
        : "";
    document.querySelector("#searchResults").innerHTML = `${none}${table(items, txnColumns)}<div class="table-foot">Showing ${num(items.length)} of ${num(data.total || 0)} matching records</div>${more}`;
    document.querySelector("#loadMore")?.addEventListener("click", async () => {
      const next = new URLSearchParams(params);
      next.set("offset", String(items.length));
      next.set("limit", String(PAGE));
      const d = await api(`/transactions?${next}`);
      items = items.concat(d.items || []);
      draw(d);
    });
  };
  const run = async () => {
    const p = new URLSearchParams(params);
    p.set("limit", String(PAGE));
    const data = await api(`/transactions?${p}`);
    items = data.items || [];
    draw(data);
  };
  await run();
  const form = document.querySelector("#searchForm");
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    params = new URLSearchParams();
    new FormData(form).forEach((value, key) => {
      const text = String(value || "").trim();
      if (text && text !== "All") params.set(key, key === "state" ? text.toUpperCase() : text);
    });
    await run();
  });
  form.addEventListener("reset", () =>
    setTimeout(async () => {
      params = new URLSearchParams();
      await run();
    }),
  );
  document.querySelector("#exportSearch").addEventListener("click", (e) =>
    downloadFile(`/exports/transactions.xlsx?${params}`, "capitol_file_search_results.xlsx", e.currentTarget),
  );
}

// ---------------------------------------------------------------- FEC data pull

function compactPayload(form) {
  const payload = {};
  new FormData(form).forEach((value, key) => {
    const text = String(value || "").trim();
    if (!text) return;
    if (key === "contributor_state") payload[key] = text.toUpperCase();
    else if (["max_records", "min_amount", "max_amount"].includes(key)) payload[key] = Number(text);
    else payload[key] = text;
  });
  payload.per_page = 100;
  return payload;
}

async function renderFec() {
  const fecEnabled = state.config?.fec?.enabled;
  page.innerHTML = `
    ${pageHead("Data", "FEC data pull", "Query OpenFEC Schedule A (itemized receipts). Every pull is stored as a snapshot with its audit trail, and new records are added to the portal.")}
    ${fecEnabled === false ? `<div class="note warn">OpenFEC is not configured on this deployment.</div>` : ""}
    <div class="grid split">
      <section class="card">
        <div class="card-head"><h2>New query</h2></div>
        <form id="fecForm" class="form-grid">
          <label>Employer signal<input name="contributor_employer" placeholder="e.g. Nabors" /></label>
          <label>Contributor name<input name="contributor_name" /></label>
          <label>Committee ID<input name="committee_id" placeholder="C00…" /></label>
          <label>Candidate ID<input name="candidate_id" /></label>
          <label>State<input name="contributor_state" placeholder="TX" maxlength="2" /></label>
          <label>City<input name="contributor_city" /></label>
          <label>Cycle<input name="two_year_transaction_period" placeholder="2024" /></label>
          <label>Max records<input name="max_records" type="number" min="1" max="100000" step="1" value="250" /></label>
          <label>From<input name="min_date" type="date" /></label>
          <label>To<input name="max_date" type="date" /></label>
          <label>Min amount<input name="min_amount" type="number" min="0" step="100" /></label>
          <label>Max amount<input name="max_amount" type="number" min="0" step="100" /></label>
          <button class="btn primary span-all" type="submit">Run FEC query</button>
        </form>
      </section>
      <section class="card">
        <div class="card-head"><h2>Stored snapshots</h2><button id="refreshRuns" class="btn sm ghost" type="button">${ICON.refresh} Refresh</button></div>
        <label>Snapshot<select id="runSelect"></select></label>
        <div id="runSummary" class="metrics" style="margin-top:14px"></div>
        <div style="display:flex;gap:8px;margin-top:14px;flex-wrap:wrap">
          <button id="downloadXlsx" class="btn sm" type="button">${ICON.sheet} Download snapshot</button>
        </div>
      </section>
    </div>
    <section class="card"><div class="card-head"><h2>Snapshot records</h2></div><div id="fecTable"></div></section>
    <div class="grid two" id="fecCharts"></div>
  `;
  await loadRuns();
  renderRunSelect();
  await loadRunDetail(state.selectedRunId);
  renderRunDetail();

  document.querySelector("#refreshRuns").addEventListener("click", async () => {
    await loadRuns();
    renderRunSelect();
    await loadRunDetail(state.selectedRunId);
    renderRunDetail();
  });
  document.querySelector("#runSelect").addEventListener("change", async (event) => {
    state.selectedRunId = Number(event.target.value);
    await loadRunDetail(state.selectedRunId);
    renderRunDetail();
  });
  document.querySelector("#downloadXlsx").addEventListener("click", (e) => {
    if (state.selectedRunId) downloadFile(`/ingestion/fec-runs/${state.selectedRunId}/xlsx`, `fec_snapshot_${state.selectedRunId}.xlsx`, e.currentTarget);
  });
  document.querySelector("#fecForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = event.target.querySelector("button[type='submit']");
    button.disabled = true;
    button.innerHTML = `<span class="spinner"></span> Fetching from OpenFEC…`;
    try {
      const result = await api("/ingestion/fec", { method: "POST", body: JSON.stringify(compactPayload(event.target)) });
      state.selectedRunId = result.fec_query_run_id;
      await loadRuns();
      renderRunSelect();
      await loadRunDetail(state.selectedRunId);
      renderRunDetail();
      showToast(`FEC ${result.status}: ${num(result.raw_records_fetched)} fetched, ${num(result.inserted_count)} new, ${num(result.duplicate_count)} already stored.`);
    } catch (error) {
      showToast(error.message, true);
    } finally {
      button.disabled = false;
      button.textContent = "Run FEC query";
    }
  });
}

async function loadRuns() {
  state.runs = await api("/ingestion/fec-runs?limit=30");
  if (!state.selectedRunId && state.runs.length) state.selectedRunId = state.runs[0].id;
}

async function loadRunDetail(id) {
  state.runDetail = id ? await api(`/ingestion/fec-runs/${id}?include_result=false`) : null;
}

function renderRunSelect() {
  const select = document.querySelector("#runSelect");
  select.innerHTML = state.runs.length
    ? state.runs
        .map(
          (r) =>
            `<option value="${r.id}" ${Number(state.selectedRunId) === Number(r.id) ? "selected" : ""}>#${r.id} · ${esc(r.query_summary)} · ${esc(fmtDate(r.started_at))}</option>`,
        )
        .join("")
    : `<option>No snapshots yet</option>`;
}

function renderRunDetail() {
  const d = state.runDetail;
  const rows = d?.records || [];
  const future = rows.filter((r) => r.transaction_date && String(r.transaction_date).slice(0, 10) > todayIso()).length;
  document.querySelector("#runSummary").innerHTML = d
    ? [
        `<div class="metric"><span>Status</span><strong style="font-size:14px;margin-top:5px">${statusBadge(d.status)}</strong></div>`,
        metric("Pages", num(d.pages_processed)),
        metric("Fetched", num(d.raw_records_fetched)),
        metric("New", num(d.inserted_count)),
        metric("Already stored", num(d.duplicate_count)),
      ].join("")
    : empty("No snapshot selected");
    const warning = future
    ? `<div class="note warn" style="margin-bottom:12px">${num(future)} row${future === 1 ? " has a" : "s have a"} transaction date after today. They are kept as OpenFEC reported them; check the source records before drawing conclusions.</div>`
    : "";
  document.querySelector("#fecTable").innerHTML = warning + table(rows, txnColumns, { emptyTitle: "No records in this snapshot" });
  const named = (list) => list.map((r) => ({ ...r, name: titleCase(r.name), detail: `${money(r.value)} · ${num(r.count)} records` }));
  document.querySelector("#fecCharts").innerHTML = rows.length
    ? [
        card("Over time", areaChart(monthlyFromRows(rows), 220)),
        card("Top recipients", barChart(named(groupRows(rows, "recipient_name")))),
        card("Employer signals", meterList(named(groupRows(rows, "contributor_employer")))),
        card("Top contributors", dotPlot(named(groupRows(rows, "contributor_name")))),
      ].join("")
    : "";
  drawCharts();
}

// ---------------------------------------------------------------- data & exports

async function renderData() {
  page.innerHTML = `
    ${pageHead("Data", "Data & exports", "Download evidence packs and inspect the stored records, raw source payloads, audit trail and data quality flags.")}
    <section class="export-grid">
      <button class="export" data-export="/exports/excel" data-filename="capitol_file_full_export.xlsx"><span class="ico">${ICON.sheet}</span><div><b>Full workbook</b><span>KPIs, trends, transactions, raw records, audit log and compliance notes</span></div></button>
      <button class="export" data-export="/exports/csv" data-filename="capitol_file_transactions.csv"><span class="ico">${ICON.file}</span><div><b>Transactions CSV</b><span>Up to 10,000 normalized records</span></div></button>
      <button class="export" data-export="/exports/audit-logs" data-filename="capitol_file_audit_logs.csv"><span class="ico">${ICON.file}</span><div><b>Audit log CSV</b><span>Every ingestion run and its outcome</span></div></button>
      <button class="export" data-export="/exports/data-quality-flags" data-filename="capitol_file_quality_flags.csv"><span class="ico">${ICON.file}</span><div><b>Quality flags CSV</b><span>Missing fields, duplicates and date issues</span></div></button>
    </section>
    <section class="card">
      <div class="card-head">
        <div class="segmented" role="tablist">
          <button class="on" data-view="txn" type="button">Transactions</button>
          <button data-view="raw" type="button">Raw records</button>
          <button data-view="audit" type="button">Audit log</button>
          <button data-view="flags" type="button">Quality flags</button>
        </div>
      </div>
      <div id="dataView"><div class="skeleton" style="height:300px"></div></div>
    </section>
  `;
  const views = {
    txn: async () => table((await api("/transactions?limit=100")).items || [], txnColumns),
    raw: async () =>
      table((await api("/transactions/raw?limit=100")).items || [], [
        { key: "id", label: "ID", type: "num" },
        { key: "source_system", label: "Source" },
        { key: "source_record_id", label: "Source record", type: "mono" },
        { key: "ingested_at", label: "Ingested", type: "datetime" },
        { key: "source_url", label: "Source URL", type: "mono" },
      ]),
    audit: async () =>
      table(await api("/ingestion/audit-logs?limit=100"), [
        { key: "id", label: "ID", type: "num" },
        { key: "operation_type", label: "Operation", render: (r) => esc(String(r.operation_type || "").replaceAll("_", " ")) },
        { key: "status", label: "Status", render: (r) => statusBadge(r.status) },
        { key: "raw_records_fetched", label: "Fetched", type: "num" },
        { key: "inserted_count", label: "New", type: "num" },
        { key: "duplicate_count", label: "Duplicates", type: "num" },
        { key: "started_at", label: "Started", type: "datetime" },
        { key: "error_message", label: "Error", type: "wrap" },
      ]),
    flags: async () =>
      table(await api("/ingestion/data-quality-flags?limit=200"), [
        { key: "id", label: "ID", type: "num" },
        { key: "flag_type", label: "Flag", render: (r) => esc(String(r.flag_type || "").replaceAll("_", " ")) },
        { key: "severity", label: "Severity", render: (r) => severityBadge(r.severity) },
        { key: "transaction_id", label: "Transaction", type: "num" },
        { key: "message", label: "Message", type: "wrap" },
        { key: "created_at", label: "Created", type: "datetime" },
      ]),
  };
  const show = async (name) => {
    document.querySelectorAll(".segmented button").forEach((b) => b.classList.toggle("on", b.dataset.view === name));
    const box = document.querySelector("#dataView");
    box.innerHTML = `<div class="skeleton" style="height:300px"></div>`;
    try {
      box.innerHTML = await views[name]();
    } catch (error) {
      box.innerHTML = `<div class="note bad">${esc(error.message)}</div>`;
    }
  };
  document.querySelectorAll(".segmented button").forEach((b) => b.addEventListener("click", () => show(b.dataset.view)));
  await show("txn");
}

// ---------------------------------------------------------------- routing

const RENDER = { overview: renderOverview, ai: renderAi, tracker: renderTracker, search: renderSearch, fec: renderFec, data: renderData };

async function render() {
  document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b.dataset.page === state.page));
  page.innerHTML = `<div class="skeleton" style="height:84px"></div><div class="skeleton" style="height:140px"></div><div class="skeleton" style="height:280px"></div>`;
  try {
    await RENDER[state.page]();
    drawCharts();
  } catch (error) {
    page.innerHTML = card("", `<div class="note bad">${esc(error.message)}</div>`);
  }
}

function go(name) {
  if (!PAGES.includes(name)) name = "overview";
  if (location.hash !== `#${name}`) history.pushState(null, "", `#${name}`);
  state.page = name;
  window.scrollTo({ top: 0 });
  render();
}

document.querySelectorAll(".tab").forEach((b) => b.addEventListener("click", () => go(b.dataset.page)));
window.addEventListener("popstate", () => {
  state.page = PAGES.includes(location.hash.slice(1)) ? location.hash.slice(1) : "overview";
  render();
});

// delegated actions
document.addEventListener("click", (event) => {
  const exportBtn = event.target.closest("[data-export]");
  if (exportBtn) {
    event.preventDefault();
    downloadFile(exportBtn.dataset.export, exportBtn.dataset.filename || "export", exportBtn);
    return;
  }
  const gotoBtn = event.target.closest("[data-goto]");
  if (gotoBtn) go(gotoBtn.dataset.goto);
});

state.page = PAGES.includes(location.hash.slice(1)) ? location.hash.slice(1) : "overview";
loadStatus().finally(render);
