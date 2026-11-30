// Ops Room console: the DOM and the live layer. All state lives in state.js; the Story view's words in copy.js.
// render(s) draws the console from a State. connect(), run(), reset() and setMode() talk to the service.
// Two views read the same state: Story (default, plain words) and Technical (ids, versions, Cypher).
// Elements marked data-tech show only in Technical view, data-story only in Story view; CSS does the hiding.
// Technical view adds read chips placed by graph version, the Cypher behind each named query (GET /queries,
// fetched once, lazily) and the guard clause on rejection and conflict cards.
import { initialState, applyEvent, readBands } from "./state.js";
import { AGENTS, PEOPLE, CITIES, GLOSSARY, HOW_IT_WORKS, GUARD_TERM, narrate, cardText, whyStory, guardLine, readChip, techReason } from "./copy.js";

const $ = (id) => document.getElementById(id);
const LANES = ["operator", "aircraft", "crew", "passenger"];
const KIND = {
  delay: "Delay", crew_timeout: "Crew timeout", missed_connection: "Missed connection", note: "Note to operator",
  cancel_flight: "Cancel flight", rebook_passenger: "Rebook", hold_flight: "Hold flight",
};
// The words in an agent's job that the glossary explains.
const LANE_TERMS = { crew: ["legal hours", "duty_limit"], passenger: ["connection", "connection"] };
const QUIET_MS = 25000;  // the cascade leaves ~17 s gaps between agent turns
const OPERATOR_FACT = { kind: "delay", flight_id: "F12", text: "F12 delayed 90 min, technical", delay_minutes: 90, passenger_id: null };

let S = initialState("shared", []);  // the console state: only ever replaced by applyEvent
let seeded = false;                  // the board has been seeded from /flights (until then the skeleton rows stay)
const ui = { busy: false, whyId: null, whyFacts: [], lastEventAt: 0, rebuild: true };
let seen = new Set();                // events already applied, so a replayed one is not applied twice
let flightVer = {};                  // ctx_seq per flight at the last render, to flash the rows that changed
let drawn = [];                      // the events the timeline shows, so a render only appends the new ones
let drawnReads = [];                 // the reads the timeline shows as chips, likewise

// ----------------------------------------------------------- storage, view
const store = {
  get(k) { try { return localStorage.getItem(k); } catch (_) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (_) { /* private mode: not remembered */ } },
};
const hashParam = (k) => (new RegExp(`[#&]${k}=([^&]+)`).exec(location.hash) || [])[1] || null;
function viewFromUrl() {
  const v = hashParam("view") || store.get("opsroom-view") || "story";
  return v === "technical" ? "technical" : "story";
}
let view = viewFromUrl();
function setView(v) {
  view = v;
  document.body.dataset.view = v;
  store.set("opsroom-view", v);
  $("viewStory").setAttribute("aria-pressed", String(v === "story"));
  $("viewTech").setAttribute("aria-pressed", String(v === "technical"));
}
setView(view);
addEventListener("hashchange", () => { const v = viewFromUrl(); if (v !== view) { setView(v); render(S); } });
function pickView(v) {
  if (v === view) return;
  // A #view= in the address would win on reload, so keep it in step with the switch.
  if (hashParam("view")) history.replaceState(null, "", location.hash.replace(/([#&]view=)[^&]+/, `$1${v}`));
  setView(v); closeQuery(); render(S);
}
$("viewStory").onclick = () => pickView("story");
$("viewTech").onclick = () => pickView("technical");

// ------------------------------------------------------------------ theme
const root = document.documentElement;
const sysLight = matchMedia("(prefers-color-scheme: light)");
function applyTheme(t) { root.dataset.theme = t; $("themeBtn").textContent = t === "light" ? "Dark" : "Light"; }
applyTheme(store.get("opsroom-theme") || (sysLight.matches ? "light" : "dark"));
$("themeBtn").onclick = () => { const t = root.dataset.theme === "light" ? "dark" : "light"; store.set("opsroom-theme", t); applyTheme(t); };

// ------------------------------------------------------------------- http
async function api(path, opts = {}) {
  const res = await fetch(path, { ...opts, headers: { "content-type": "application/json", ...(opts.headers || {}) } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = Array.isArray(body?.detail) ? body.detail.map((d) => d.msg).join("; ") : body?.detail;
    throw new Error(body?.error?.hint || detail || `HTTP ${res.status} on ${path}`);
  }
  return body;
}
function showError(msg) { const b = $("banner"); b.textContent = msg; b.classList.toggle("show", !!msg); }

// --------------------------------------------------------------- elements
function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
function icon(name) { const i = el("span", `ico ico-${name}`); i.setAttribute("aria-hidden", "true"); return i; }
function story(node) { node.dataset.story = ""; return node; }
function tech(node) { node.dataset.tech = ""; return node; }

// A glossary term: a button that shows its one-sentence meaning on hover and on keyboard focus.
let tipN = 0;
function term(label, key) {
  const wrap = el("span", "term-wrap");
  const b = el("button", "term", label); b.type = "button";
  const tip = el("span", "tip", GLOSSARY[key]); tip.id = `tip-${key}-${++tipN}`; tip.setAttribute("role", "tooltip");
  b.setAttribute("aria-describedby", tip.id);
  b.setAttribute("aria-expanded", "false");
  b.onclick = () => b.setAttribute("aria-expanded", String(b.getAttribute("aria-expanded") !== "true"));
  b.onblur = () => b.setAttribute("aria-expanded", "false");
  b.onkeydown = (ev) => { if (ev.key === "Escape") { b.setAttribute("aria-expanded", "false"); b.blur(); } };
  wrap.append(b, tip);
  return wrap;
}
// Text with one phrase turned into a glossary term.
function withTerm(text, phrase, key) {
  const frag = document.createDocumentFragment();
  const i = phrase ? text.indexOf(phrase) : -1;
  if (i < 0) { frag.append(text); return frag; }
  frag.append(text.slice(0, i), term(phrase, key), text.slice(i + phrase.length));
  return frag;
}

function buildStatic() {
  const how = $("how");
  for (const t of HOW_IT_WORKS) how.appendChild(el("li", "step", t));
  for (const slot of document.querySelectorAll(".term-slot")) slot.replaceWith(term(slot.textContent, slot.dataset.term));
  const head = $("tlHead");
  for (const id of LANES) {
    const a = AGENTS[id];
    const cell = el("div");
    const name = el("span", "lane-name"); name.append(icon(id), a.name);
    const job = el("small");
    const [phrase, key] = LANE_TERMS[id] || [];
    job.append(withTerm(a.job, phrase, key));
    cell.append(name, job);
    head.appendChild(cell);
  }
}

// ----------------------------------------------------------------- render
function render(s) {
  renderMode(s);
  renderStats(s);
  if (seeded) renderFlights(s);
  renderTimeline(s);
  fillGuards();
  renderStory(s);
  renderNarrator(s);
  $("runBtn").disabled = $("runBtn2").disabled = ui.busy || s.replay;
  const runTitle = s.replay ? "A replay is playing. Exit it to run live." : "Start over, then the operator reports F12 is 90 min late";
  $("runBtn").title = $("runBtn2").title = runTitle;
}

function renderMode(s) {
  $("modeShared").setAttribute("aria-pressed", s.mode === "shared");
  $("modeBaseline").setAttribute("aria-pressed", s.mode === "baseline");
}

function renderStats(s) {
  const c = s.counters;
  $("sSeq").textContent = c.version; $("sAcc").textContent = c.accepted;
  $("sRej").textContent = c.blocked; $("sCon").textContent = c.conflicts;
  $("sConBox").classList.toggle("bad", c.conflicts > 0);
  $("sReads").textContent = c.reads; $("sQueries").textContent = c.queries;
}

const hhmm = (iso) => (iso || "").slice(11, 16);
const cityOf = (code) => CITIES[code] || code;
function statusWords(f) {
  if (f.status === "cancelled") return ["Cancelled", "status-word cancelled"];
  if (f.delay_min > 0) return [`${f.delay_min} min late`, "status-word late"];
  if (f.status === "delayed") return ["Late", "status-word late"];
  return ["On time", "status-word ontime"];
}
function seatWords(f) {
  if (f.status === "cancelled") return "";
  if (!(f.seats_free > 0)) return "Full";
  return f.seats_free === 1 ? "1 seat left" : `${f.seats_free} seats left`;
}

function renderFlights(s) {
  const tb = $("flights"); tb.textContent = "";
  for (const f of Object.values(s.flights)) {
    const tr = document.createElement("tr");
    const changed = flightVer[f.id] !== undefined && flightVer[f.id] !== f.ctx_seq;
    flightVer[f.id] = f.ctx_seq;
    if (changed) tr.className = "flash";
    if (f.status === "cancelled") tr.classList.add("cancelled");

    const fl = el("td", "mono fl-cell"); fl.appendChild(el("b", "", f.id));
    const route = el("td", "route-cell");
    const words = story(el("span"));
    words.append(`${cityOf(f.origin)} to ${cityOf(f.dest)}`, el("span", "codes", `${f.origin} to ${f.dest}`));
    route.append(words, tech(el("span", "mono", `${f.origin} → ${f.dest}`)));
    const dep = el("td", "num mono", hhmm(f.est_dep));
    const st = el("td");
    const [w, cls] = statusWords(f);
    st.append(story(el("span", cls, w)), tech(el("span", f.delay_min > 0 ? "mono delay" : "mono", f.delay_min > 0 ? `+${f.delay_min}` : "")));
    const seats = el("td", "num");
    seats.append(story(el("span", f.seats_free > 0 ? "" : "full", seatWords(f))), tech(el("span", "mono", String(f.seats_free))));
    const techSt = tech(el("td", "st"));
    const badge = el("span", "status", f.status.replace("_", " "));
    if (f.status === "cancelled") badge.classList.add("cancelled");
    techSt.appendChild(badge);
    const ver = tech(el("td", "num mono muted", String(f.ctx_seq)));
    ver.title = "goes up every time an agent writes about this flight";
    tr.append(fl, route, dep, st, seats, techSt, ver);
    tb.appendChild(tr);
  }
}

function causeLink(cause) {
  const b = el("button", "cause-link", `${cause.id} (${cause.by})`);
  b.type = "button";
  b.onmouseenter = b.onfocus = () => mark(cause.id, "cause", true);
  b.onmouseleave = b.onblur = () => mark(cause.id, "cause", false);
  b.onclick = () => scrollToCard(cause.id);
  return b;
}

function cardFor(e, s, isNew) {
  const card = el("article", "card");
  if (isNew) card.classList.add("enter");  // animate cards as they arrive, not on a rebuild
  card.dataset.id = e.id || "";
  const rejected = e.result === "rejected";
  const isDec = e.type === "Decision";
  if (isDec) card.classList.add("decision");
  if (rejected) card.classList.add("rejected");
  if (e.conflict) card.classList.add("conflict");

  // Story: a human headline and a sentence of why.
  const t = cardText(e, s);
  const sc = story(el("div", "story-card"));
  const head = el("div", "head");
  if (rejected || e.conflict) head.appendChild(icon("blocked"));
  else if (isDec) head.appendChild(icon("done"));
  head.appendChild(el("div", "title", t.title));
  sc.append(head, el("div", "body", t.body));
  card.appendChild(sc);

  // Technical: ids, kinds, versions and, for a rejection or a conflict, the guard as Relate evaluated it.
  const tc = tech(el("div", "tech-card"));
  const stale = rejected && e.error === "stale_write";
  if (rejected) tc.appendChild(el("div", "flag", stale || e.error === "flight_unavailable" ? "Rejected by Relate (nothing written)" : "Rejected (nothing written)"));
  else if (e.conflict) tc.appendChild(el("div", "flag", "Conflict"));
  const top = el("div", "top");
  top.append(el("span", "id", e.id || ""), el("span", "kind", KIND[e.kind] || e.kind || ""));
  if (e.flight) top.appendChild(el("span", "fl", e.flight));
  tc.appendChild(top);
  if (e.text) tc.appendChild(el("div", "txt", e.text));
  const f = e.flight_id || e.flight;
  if (stale) {
    const cause = s.events.find((x) => x.result === "accepted" && x.seq === e.ctx_seq);
    const r = el("div", "reason");
    r.append(`Based on graph version ${e.base_seq} · ${f} changed at version ${e.ctx_seq}`);
    if (cause) r.append(" by ", causeLink(cause));
    tc.append(r, guardBox(e));
  } else if (rejected) {
    tc.appendChild(el("div", "reason", techReason(e)));
  } else if (e.conflict) {
    const cancel = s.events.find((x) => x.result === "accepted" && x.kind === "cancel_flight" && x.flight === e.flight && x.seq < e.seq);
    const r = el("div", "reason");
    if (cancel) r.append(`${f} was already cancelled at version ${cancel.seq} by `, causeLink(cancel), ".");
    else r.append(`${f} was already cancelled or full when this was written.`);
    if (e.mode !== "baseline") r.append(" The guard passed: the write was based on the latest version of the flight.");
    // The event has no ctx_seq of its own: the flight's version before this write is its last write's seq.
    tc.append(r, guardBox({ ...e, ctx_seq: flightVersionBefore(e, s) }));
  }
  card.appendChild(tc);

  const foot = el("div", "foot");
  if (e.based_on && e.based_on.length) {
    const chips = tech(el("span", "chips"));
    chips.append(term("based on", "based_on"), " ");
    for (const k of e.based_on) {
      const c = el("button", "chip", k); c.type = "button"; c.title = `Highlight ${k}`;
      c.onmouseenter = c.onfocus = () => mark(k, "hl", true);
      c.onmouseleave = c.onblur = () => mark(k, "hl", false);
      c.onclick = () => scrollToCard(k);
      chips.appendChild(c);
    }
    foot.appendChild(chips);
  }
  if (isDec && !rejected) {
    const w = el("button", "why-btn", "Why?"); w.type = "button"; w.setAttribute("aria-pressed", String(ui.whyId === e.id));
    w.title = "Show the reports this decision was based on";
    w.dataset.why = e.id;
    w.onclick = () => showWhy(e);
    foot.appendChild(w);
  }
  if (foot.childNodes.length) card.appendChild(foot);
  return card;
}

function rowFor(e, s, isNew) {
  const row = el("div", "row");
  const x = e.result === "rejected";
  const g = el("div", "gutter mono" + (x ? " x" : ""));
  g.append(story(el("span", "pip")), tech(el("span", "", x ? "×" : String(e.seq))));
  g.title = x ? "Refused: nothing was saved" : `Version ${e.seq}`;
  if (!x && Number.isInteger(e.seq)) row.dataset.seq = String(e.seq);
  row.appendChild(g);
  const lane = Math.max(0, LANES.indexOf(e.by));
  for (let i = 0; i < 4; i++) row.appendChild(i === lane ? cardFor(e, s, isNew) : el("div"));
  return row;
}

// Within a run the timeline only grows, so only new rows and chips are added: hover and keyboard focus survive.
// A reset (the events or reads start over) or a Board event rebuilds it.
const isPrefix = (seen, now) => seen.length <= now.length && (seen.length === 0 || now[seen.length - 1] === seen[seen.length - 1]);
function renderTimeline(s) {
  const body = $("tlBody"), rows = $("rows");
  const atBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 60;
  const rebuild = ui.rebuild || !isPrefix(drawn, s.events) || !isPrefix(drawnReads, s.reads);
  if (rebuild) {
    rows.innerHTML = '<div class="lanes-bg" aria-hidden="true"><div></div><div></div><div></div><div></div><div></div></div>';
    drawn = []; drawnReads = [];
  }
  for (let i = drawn.length; i < s.events.length; i++) rows.appendChild(rowFor(s.events[i], s, !rebuild));
  drawn = s.events;
  if (rebuild) drawAllBands(s);
  else for (let i = drawnReads.length; i < s.reads.length; i++) addRead(s.reads[i]);
  drawnReads = s.reads;
  ui.rebuild = false;
  $("empty").hidden = s.events.length > 0;
  $("how").dataset.state = s.events.length ? "run" : "empty";
  if (atBottom) body.scrollTop = body.scrollHeight;
  for (const k of ui.whyFacts) mark(k, "hl", true);
}

// ------------------------------------------------------------- read bands
// A read at graph version N sits in a band between row N and the next row with a higher version, in the
// reading agent's lane. Live, a read joins the band just above where it lands, or starts a new one, so a
// write that lands between two reads of the same version stays between them. A rebuild groups by readBands.
function bandSlot(n) {
  const rows = $("rows");
  const next = [...rows.children].find((c) => c.dataset.seq !== undefined && Number(c.dataset.seq) > n) || null;
  const prev = next ? next.previousElementSibling : rows.lastElementChild;
  return { next, band: prev && prev.dataset.band === String(n) ? prev : null };
}
function newBand(n) {
  const band = tech(el("div", "row band"));
  band.dataset.band = String(n);
  const g = el("div", "gutter mono", "");
  g.title = `Reads of graph version ${n}`;
  band.appendChild(g);
  for (const id of LANES) { const cell = el("div", "reads"); cell.dataset.agent = id; cell._reads = []; band.appendChild(cell); }
  return band;
}
function placeBand(n) {
  const { next, band } = bandSlot(n);
  if (band) return band;
  const b = newBand(n);
  $("rows").insertBefore(b, next);
  return b;
}
function laneCell(band, agent) { return band.querySelector(`.reads[data-agent="${CSS.escape(agent)}"]`); }
function addRead(r) {
  if (!Number.isInteger(r.read_at_seq)) return;
  const cell = laneCell(placeBand(r.read_at_seq), r.by);
  if (!cell) return;
  cell._reads.push(r);
  drawCell(cell);
}
function drawAllBands(s) {
  const bands = readBands(s);
  const versions = [...new Set(Object.values(bands).flatMap((b) => Object.keys(b).map(Number)))].sort((a, b) => a - b);
  for (const n of versions) {
    const band = placeBand(n);
    for (const [agent, byV] of Object.entries(bands)) {
      const cell = byV[n] && laneCell(band, agent);
      if (cell) { cell._reads.push(...byV[n]); drawCell(cell); }
    }
  }
}
// More than two reads in one lane of one band collapse to "N reads" until opened.
function drawCell(cell) {
  const rs = cell._reads, open = cell.dataset.open === "1";
  cell.textContent = "";
  if (rs.length > 2 && !open) {
    const more = el("button", "chip read more", `${rs.length} reads`); more.type = "button";
    more.title = "Show each read";
    more.setAttribute("aria-expanded", "false");
    more.onclick = () => { cell.dataset.open = "1"; drawCell(cell); const c = cell.querySelector(".chip"); if (c) c.focus(); };
    cell.appendChild(more);
    return;
  }
  for (const r of rs) {
    const c = el("button", "chip read", readChip(r)); c.type = "button";
    c.title = r.tool === "run_query" ? `Show the Cypher of ${r.query}` : `About ${r.tool}`;
    c.onclick = (ev) => { ev.stopPropagation(); toggleQuery(r, c); };
    cell.appendChild(c);
  }
  if (rs.length > 2) {
    const less = el("button", "chip read more", "Fewer"); less.type = "button";
    less.setAttribute("aria-expanded", "true");
    less.onclick = () => { cell.dataset.open = ""; drawCell(cell); const c = cell.querySelector(".chip"); if (c) c.focus(); };
    cell.appendChild(less);
  }
}

// ---------------------------------------------------------------- queries
// GET /queries: { named: {name: cypher}, guarded: {kind: cypher} }. Fetched once, the first time the
// Technical view needs it. A failed fetch is retried at most every 10 s.
const Q = { data: null, pending: null, error: null, failedAt: 0 };
function loadQueries() {
  if (Q.data) return Promise.resolve(Q.data);
  if (Q.pending) return Q.pending;
  if (Q.error && Date.now() - Q.failedAt < 10000) return Promise.reject(Q.error);
  Q.pending = api("/queries")
    .then((d) => { Q.data = d; Q.error = null; return d; })
    .catch((err) => { Q.error = err; Q.failedAt = Date.now(); throw err; })
    .finally(() => { Q.pending = null; });
  return Q.pending;
}

// The flight's version just before e: the seq of the last accepted write about that flight.
function flightVersionBefore(e, s) {
  let v = 0;
  for (const x of s.events) if (x.result === "accepted" && x.flight === e.flight && x.seq < e.seq && x.seq > v) v = x.seq;
  return v;
}

// A placeholder that fillGuards() turns into: WHERE ... f.ctx_seq <= $base_seq ...  →  5 <= 3  →  false
function guardBox(e) {
  const g = el("div", "guard mono");
  g._event = e;
  g.textContent = "Loading the guard clause…";
  return g;
}
function fillGuards() {
  const todo = document.querySelectorAll(".guard:not([data-filled])");
  if (!todo.length) return;
  if (!Q.data) {
    if (view !== "technical") return;  // Story view never shows the clause, so it never asks for it
    loadQueries().then(fillGuards).catch((err) => {
      for (const g of document.querySelectorAll(".guard:not([data-filled])")) g.textContent = `Couldn't load the guarded statement: ${err.message}`;
    });
    return;
  }
  for (const g of todo) drawGuard(g, Q.data.guarded || {});
}
function drawGuard(g, guarded) {
  const e = g._event;
  const { clause, values, result } = guardLine(e, guarded[e.kind]);
  g.textContent = "";
  g.dataset.filled = "1";
  const code = el("code", "clause");
  const at = clause.indexOf(GUARD_TERM);
  if (!clause) code.textContent = `no WHERE clause found in the ${e.kind || "write"} statement`;
  else if (at < 0) code.textContent = clause;
  else code.append(clause.slice(0, at), el("mark", result === "true" ? "pass" : "fail", GUARD_TERM), clause.slice(at + GUARD_TERM.length));
  g.appendChild(code);
  if (values) g.append(el("span", "arrow", "→"), el("span", "vals", values));
  if (!result) return;  // a version is missing, so there is nothing to evaluate
  if (result === "guard off") {
    if (values) g.append(el("span", "arrow", "→"), el("span", "res fail", e.ctx_seq <= e.base_seq ? "true" : "false"));
    g.append(el("span", "arrow", "→"), el("span", "res off", "guard off ($enforce = false): written anyway"));
  } else {
    g.append(el("span", "arrow", "→"), el("span", `res ${result === "true" ? "pass" : "fail"}`, result));
  }
}

// The Cypher behind a read chip, in one popover.
let qOpen = null;  // the chip whose popover is open
function closeQuery() {
  const p = $("qpop");
  if (p) p.hidden = true;
  if (qOpen) { qOpen.setAttribute("aria-expanded", "false"); qOpen = null; }
}
function toggleQuery(r, chip) {
  if (qOpen === chip) { closeQuery(); return; }
  closeQuery();
  let p = $("qpop");
  if (!p) {
    p = el("div", "qpop"); p.id = "qpop"; p.setAttribute("role", "dialog"); p.hidden = true;
    p.onclick = (ev) => ev.stopPropagation();
    document.body.appendChild(p);
  }
  qOpen = chip; chip.setAttribute("aria-expanded", "true");
  const name = r.tool === "run_query" ? r.query : r.tool;
  p.setAttribute("aria-label", `Cypher of ${name}`);
  p.textContent = "";
  const head = el("div", "qhead");
  const x = el("button", "btn ghost", "Close"); x.type = "button"; x.onclick = () => { const c = qOpen; closeQuery(); if (c) c.focus(); };
  head.append(el("span", "mono", name), el("span", "muted", `read at graph version ${r.read_at_seq}`), x);
  const bodyEl = el("div", "qbody", "Loading the query…");
  p.append(head, bodyEl);
  p.hidden = false;
  const rect = chip.getBoundingClientRect();
  const w = Math.min(560, innerWidth - 32);
  p.style.width = `${w}px`;
  p.style.left = `${Math.max(16, Math.min(rect.left, innerWidth - w - 16))}px`;
  p.style.top = `${Math.min(rect.bottom + 6, innerHeight - 120)}px`;
  if (r.tool !== "run_query") {
    bodyEl.textContent = `${r.tool} is one of the five tools, not a named query, so it has no Cypher to show here.`;
    return;
  }
  loadQueries().then((d) => {
    if (qOpen !== chip) return;
    const text = (d.named || {})[r.query];
    bodyEl.textContent = "";
    if (text) bodyEl.appendChild(el("div", "cypher", text.trim()));
    else bodyEl.textContent = `No named query called ${r.query}.`;
  }).catch((err) => { if (qOpen === chip) bodyEl.textContent = `Couldn't load the query text: ${err.message}`; });
}
document.addEventListener("click", () => { if (qOpen) closeQuery(); });
document.addEventListener("keydown", (ev) => { if (ev.key === "Escape" && qOpen) { const c = qOpen; closeQuery(); c.focus(); } });

function renderNarrator(s) {
  const p = $("narration");
  const last = s.events[s.events.length - 1];
  const text = last ? narrate(last, s) : "Nothing has happened yet.";
  if (p.textContent !== text) {
    p.textContent = text;
    p.classList.remove("enter"); void p.offsetWidth; p.classList.add("enter");
  }
}

// The line under the counters: [Story, Technical], each [bold lead, rest].
const MODE_LINES = {
  shared: [["Relate's check is on.", "Every change is compared with the latest version of its flight. A change based on old information is refused."],
    ["Shared context.", "Version guard on: a write based on a read older than the flight's latest change is rejected by the store."]],
  baseline: [["Relate's check is off.", "Same agents, same timing. A change based on old information goes through."],
    ["Baseline.", "Same agents, same feed, same timing. Version guard off, so a stale write goes through."]],
};
// The mode a run actually ran in is stamped on its events; s.mode only says what the next run will use.
const runMode = (s) => (s.events.length && s.events[s.events.length - 1].mode) || s.mode;
const personOf = (e) => PEOPLE[e.passenger] || "a passenger";
const listOf = (xs) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

function renderStory(s) {
  const b = s.beats, rm = runMode(s), tv = view === "technical";
  const set = (id, state, d) => { const n = $(id); n.dataset.state = state || ""; n.querySelector(".d").textContent = d; };
  const k1 = b.delay, casc = b.cascade || [], cancel = b.crewLimit, priya = b.rebooked, blocked = b.blocked;

  set("b1", k1 && "done", tv ? (k1 ? `${k1.id}: ${k1.text}` : "Operator delays F12 by 90 min")
    : (k1 ? cardText(k1, s).title : "The operator reports a late flight"));
  set("b2", casc.length && "done", tv ? (casc.length ? `${casc.map((e) => `${e.id} ${e.flight}`).join(", ")} delayed` : "Aircraft agent delays the next legs")
    : (casc.length ? `${listOf(casc.map((e) => e.flight))} late too` : "The same plane makes later flights late"));
  set("b3", cancel && "done", tv ? (cancel ? `${cancel.id}: ${cancel.flight} cancelled` : "Crew agent cancels the leg it can't fly")
    : (cancel ? `${cancel.flight} cancelled, the crew would work too long` : "A crew can't legally fly, so a flight is cancelled"));

  const b4t = $("b4t");
  b4t.textContent = "";
  b4t.append(story(el("span", "", rm === "shared" ? "Old information blocked" : "Clash")),
    tech(el("span", "", rm === "shared" ? "Stale write blocked" : "Conflict")));
  if (rm === "shared") {
    set("b4", blocked && "done", tv ? (blocked ? `${blocked.id} rejected: based on version ${blocked.base_seq}, flight at version ${blocked.ctx_seq}` : "A rebook based on an old read is rejected")
      : (blocked ? `Relate refuses to put ${personOf(blocked)} on ${blocked.flight}` : "A change based on old information is refused"));
  } else {
    set("b4", blocked && "bad", tv ? (blocked ? `${blocked.id}: ${blocked.text}` : "Sam rebooked onto the cancelled flight")
      : (blocked ? `${personOf(blocked)} booked onto cancelled ${blocked.flight}` : "Sam is booked onto the cancelled flight"));
  }
  set("b5", priya && "done", tv ? (priya ? `${priya.id}: Priya to ${priya.flight}` : "Priya moves to a flight that still works")
    : (priya ? `Priya moves to ${priya.flight}` : "Priya moves to a flight that still works"));

  const ml = $("modeline");
  const next = s.events.length && rm !== s.mode;
  const line = (bold, rest) => { const n = el("span"); n.append(el("b", "", bold), ` ${rest}`); return n; };
  const [st, tc] = MODE_LINES[s.mode === "shared" ? "shared" : "baseline"];
  ml.textContent = "";
  ml.append(story(line(...st)), tech(line(...tc)));
  if (next) ml.append(" ", el("b", "", "Applies to the next run."));

  const ep = $("epoch");
  ep.textContent = "";
  if (s.epoch != null) ep.append(story(el("span", "", `Run ${s.epoch}`)), tech(el("span", "", `run ${s.epoch} · ${rm}`)));
}

function cardsFor(id) { return document.querySelectorAll(`.card[data-id="${CSS.escape(id)}"]`); }
function mark(id, cls, on) { cardsFor(id).forEach((c) => c.classList.toggle(cls, on)); }
function scrollToCard(id) {
  const c = cardsFor(id)[0]; if (!c) return;
  c.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  c.classList.add("hl"); setTimeout(() => c.classList.remove("hl"), 1400);
}
function announce(t) { $("announce").textContent = t; }

// ------------------------------------------------------------------- mode
async function setMode(m) {
  if (m === S.mode || ui.busy) return;
  try {
    const r = await api("/admin/mode", { method: "POST", body: JSON.stringify({ mode: m }) });
    S = applyEvent(S, { type: "Admin", result: "mode", epoch: S.epoch, mode: r.mode });
    render(S); showError("");
  } catch (e) { showError(`Couldn't switch mode: ${e.message}`); }
}
$("modeShared").onclick = () => setMode("shared");
$("modeBaseline").onclick = () => setMode("baseline");

// --------------------------------------------------------------- actions
function setBusy(b) {
  ui.busy = b;
  for (const id of ["runBtn", "runBtn2", "resetBtn", "modeShared", "modeBaseline"]) $(id).disabled = b || (S.replay && id.startsWith("run"));
  $("runText").textContent = b ? "Running" : "Run it live";
}
async function reset() {
  await api("/admin/reset", { method: "POST" });
}
async function run() {
  if (ui.busy || S.replay) return;
  setBusy(true); showError("");
  try {
    await reset();
    await new Promise((r) => setTimeout(r, 500));  // let the agents see the new epoch first
    await api("/tools/post_fact", { method: "POST", headers: { "X-Agent-Id": "operator" }, body: JSON.stringify(OPERATOR_FACT) });
    ui.lastEventAt = Date.now();
    tickWorking();
  } catch (e) { showError(`Couldn't start the run: ${e.message}`); setBusy(false); }
}
$("runBtn").onclick = run;
$("runBtn2").onclick = run;
$("resetBtn").onclick = async () => { try { await reset(); showError(""); } catch (e) { showError(`Couldn't start over: ${e.message}`); } };

// The run is "working" until the shared context has been quiet for a while.
let workTimer = null;
function tickWorking() {
  clearTimeout(workTimer);
  const active = ui.lastEventAt > 0 && Date.now() - ui.lastEventAt < QUIET_MS;
  $("working").hidden = !active;
  if (!active && ui.busy) setBusy(false);
  if (active) workTimer = setTimeout(tickWorking, 1000);
}

// -------------------------------------------------------------------- why
function renderWhyEmpty() {
  ui.whyFacts = [];
  const box = $("why"); box.textContent = "";
  const p1 = story(el("p", "why-empty")); p1.append("Press ", el("b", "", "Why?"), " on any decision to see the reports it was based on, and who made them.");
  const p2 = tech(el("p", "why-empty")); p2.append("Pick ", el("b", "", "Why?"), " on any ", term("decision", "decision"), " to trace it back through the graph to the ", term("facts", "fact"), " and the agents that reported them.");
  box.append(p1, p2);
  document.querySelectorAll(".why-btn").forEach((b) => b.setAttribute("aria-pressed", "false"));
  document.querySelectorAll(".card.hl").forEach((c) => c.classList.remove("hl"));
}
async function showWhy(e) {
  if (ui.whyId === e.id) { ui.whyId = null; renderWhyEmpty(); return; }
  ui.whyId = e.id; ui.whyFacts = [];
  document.querySelectorAll(".why-btn").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.why === e.id)));
  document.querySelectorAll(".card.hl").forEach((c) => c.classList.remove("hl"));
  const box = $("why");
  box.innerHTML = '<div class="skel" style="width:40%"></div><div class="skel"></div><div class="skel" style="width:80%"></div>';
  try {
    const r = await api("/tools/run_query", { method: "POST", headers: { "X-Agent-Id": "operator" },
      body: JSON.stringify({ name: "why", flight_id: null, passenger_id: null, crew_id: null, decision_id: e.id }) });
    if (ui.whyId !== e.id) return;
    box.textContent = "";

    // Story: one paragraph. The rows get the facts' own kind, flight and minutes from the run.
    const facts = Object.fromEntries(S.events.filter((x) => x.type === "Fact").map((x) => [x.id, x]));
    const rows = r.rows.map((row) => { const k = facts[row.fact] || {}; return { ...row, kind: k.kind, flight: k.flight, minutes: k.minutes }; });
    const st = story(el("div"));
    st.append(el("p", "why-story", whyStory(rows, e)), el("p", "why-note", "Answered by one lookup in Relate's graph."));
    box.appendChild(st);

    // Technical: the trace and the Cypher.
    const tc = tech(el("div"));
    const head = el("div", "why-head"); head.append(el("span", "id", e.id), el("span", "", (r.rows[0] && r.rows[0].action) || e.text || ""));
    tc.append(head, el("div", "why-by", `decided by ${(r.rows[0] && r.rows[0].decided_by) || e.by}, based on:`));
    if (!r.rows.length) tc.appendChild(el("p", "why-empty", "No evidence links found for this decision."));
    const ul = el("ul", "trace");
    for (const row of r.rows) {
      const li = el("li");
      li.append(el("span", "fid", row.fact), el("span", "", row.because), el("div", "src", `reported by ${row.reported_by}`));
      li.onmouseenter = () => mark(row.fact, "hl", true);
      li.onmouseleave = () => mark(row.fact, "hl", false);
      ul.appendChild(li);
    }
    tc.appendChild(ul);
    const agents = [...new Set(r.rows.map((x) => x.reported_by))];
    if (agents.length > 1) tc.appendChild(el("p", "why-by", `Evidence from ${agents.length} different agents (${agents.join(" and ")}). The ${e.by} agent never talked to either; it read their facts from the graph.`));
    tc.appendChild(el("div", "cypher", `// one graph traversal, answered by Relate\nMATCH (ag:Agent)-[:MADE]->(d:Decision {id:'${e.id}'})\n      -[:BASED_ON]->(k:Fact)<-[:POSTED]-(src:Agent)\nRETURN ag.id, k.id, k.text, src.id`));
    box.appendChild(tc);

    for (const row of r.rows) { ui.whyFacts.push(row.fact); mark(row.fact, "hl", true); }
  } catch (err) {
    if (ui.whyId === e.id) {
      box.textContent = "";
      box.append(story(el("p", "why-empty", `Couldn't look up the reasons: ${err.message}`)), tech(el("p", "why-empty", `Couldn't trace ${e.id}: ${err.message}`)));
    }
  }
}

// ------------------------------------------------------------------ stream
function clearRunUi() {
  ui.whyId = null; flightVer = {}; seen.clear();
  renderWhyEmpty();
}

const boardOf = (fl) => ({ type: "Board", flights: fl.flights, read_at_seq: fl.read_at_seq });

function onEvent(e) {
  if (e.type !== "Read") {
    const key = `${e.epoch}|${e.ts}|${e.id}|${e.result}`;
    if (seen.has(key)) return;
    seen.add(key);
  }
  const before = S;
  S = applyEvent(S, e);
  if (e.type === "Read") {
    // A read adds a chip in Technical view and bumps two counters; Story view shows neither.
    if (S.reads.length !== before.reads.length) { renderStats(S); renderTimeline(S); }
    return;
  }

  if (e.type === "Admin") {
    if (e.result === "reset") {
      clearRunUi();
      // The reducer clears the run; the store's own reset put the board back, so read it again.
      api("/flights").then((fl) => { flightVer = {}; S = applyEvent(S, boardOf(fl)); ui.rebuild = true; render(S); })
        .catch((err) => showError(`Context service unreachable: ${err.message}`));
    }
    render(S);
    return;
  }
  if (S.events.length === before.events.length) return;  // an event from another epoch

  ui.lastEventAt = Date.parse(e.ts) || Date.now();
  render(S);
  if (e.result === "rejected" || e.conflict) announce(view === "technical"
    ? (e.result === "rejected" ? `${e.by} write rejected: ${e.text || e.id}, ${e.error === "stale_write" ? "outdated read" : e.error || "refused"}.` : `Conflict: ${e.text || e.id}.`)
    : narrate(e, S));
  tickWorking();
  // Deep link for demos: /#why=D2 opens that decision's trace as soon as it is in the stream.
  const want = hashParam("why");
  if (want && e.id === want && e.result === "accepted" && ui.whyId !== e.id) showWhy(e);
}

let opens = 0;
function connect() {
  const es = new EventSource("/events?replay=1");
  const conn = $("conn");
  let queue = null;  // events that arrive while the board is being read
  es.onopen = async () => {
    conn.dataset.state = "live"; $("connText").textContent = "Live"; showError("");
    // A reconnect replays the current run's backlog, so start from a clean slate seeded from /flights.
    const mine = ++opens;
    queue = [];
    let fl = null;
    try { fl = await api("/flights"); } catch (err) { showError(`Context service unreachable: ${err.message}`); }
    if (mine !== opens) return;
    S = initialState(fl ? fl.mode : S.mode, fl ? [] : Object.values(S.flights));
    if (fl) S = applyEvent(S, boardOf(fl));
    seeded = true;
    clearRunUi(); ui.rebuild = true;
    render(S);
    const pending = queue; queue = null;
    pending.forEach(onEvent);
  };
  es.onmessage = (m) => {
    let e;
    try { e = JSON.parse(m.data); } catch (_) { return; /* ignore malformed */ }
    if (queue) queue.push(e); else onEvent(e);
  };
  es.onerror = () => { conn.dataset.state = "down"; $("connText").textContent = "Reconnecting"; };
}

buildStatic();
renderWhyEmpty();
render(S); connect();
