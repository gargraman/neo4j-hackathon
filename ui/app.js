// Ops Room console: the DOM and the live layer. All state lives in state.js; this file draws it.
// render(s) redraws the whole console from a State. connect(), run(), reset() and setMode() talk to the service.
import { initialState, applyEvent } from "./state.js";

const $ = (id) => document.getElementById(id);
const LANES = ["operator", "aircraft", "crew", "passenger"];
const KIND = {
  delay: "Delay", crew_timeout: "Crew timeout", missed_connection: "Missed connection", note: "Note to operator",
  cancel_flight: "Cancel flight", rebook_passenger: "Rebook", hold_flight: "Hold flight",
};
const QUIET_MS = 25000;  // the cascade leaves ~17 s gaps between agent turns
const OPERATOR_FACT = { kind: "delay", flight_id: "F12", text: "F12 delayed 90 min, technical", delay_minutes: 90, passenger_id: null };

let S = initialState("shared", []);  // the console state: only ever replaced by applyEvent
let seeded = false;                  // the board has been seeded from /flights (until then the skeleton rows stay)
const ui = { busy: false, whyId: null, whyFacts: [], lastEventAt: 0 };
let seen = new Set();                // events already applied, so a replayed one is not applied twice
let flightVer = {};                  // ctx_seq per flight at the last render, to flash the rows that changed
let prevCards = new Set();           // cards drawn by the last render, so only new ones animate

// ------------------------------------------------------------------ theme
const root = document.documentElement;
const sysLight = matchMedia("(prefers-color-scheme: light)");
function applyTheme(t) { root.dataset.theme = t; $("themeBtn").textContent = t === "light" ? "Dark" : "Light"; }
applyTheme(localStorage.getItem("opsroom-theme") || (sysLight.matches ? "light" : "dark"));
$("themeBtn").onclick = () => { const t = root.dataset.theme === "light" ? "dark" : "light"; localStorage.setItem("opsroom-theme", t); applyTheme(t); };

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

// ----------------------------------------------------------------- render
function render(s) {
  renderMode(s);
  renderStats(s);
  if (seeded) renderFlights(s);
  renderTimeline(s);
  renderStory(s);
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
}

const hhmm = (iso) => (iso || "").slice(11, 16);
function renderFlights(s) {
  const tb = $("flights"); tb.textContent = "";
  for (const f of Object.values(s.flights)) {
    const tr = document.createElement("tr");
    const changed = flightVer[f.id] !== undefined && flightVer[f.id] !== f.ctx_seq;
    flightVer[f.id] = f.ctx_seq;
    if (changed) tr.className = "flash";
    if (f.status === "cancelled") tr.classList.add("cancelled");
    tr.innerHTML = `<td class="mono"><b></b></td><td class="mono"></td><td class="num mono"></td><td class="num mono"></td>
      <td class="num mono"></td><td class="st"><span class="status"></span></td><td class="num mono muted"></td>`;
    const c = tr.children;
    c[0].firstChild.textContent = f.id;
    c[1].textContent = `${f.origin} → ${f.dest}`;
    c[2].textContent = hhmm(f.est_dep);
    c[3].textContent = f.delay_min > 0 ? `+${f.delay_min}` : "";
    if (f.delay_min > 0) c[3].classList.add("delay");
    c[4].textContent = f.seats_free;
    const st = c[5].firstChild; st.textContent = f.status.replace("_", " "); if (f.status === "cancelled") st.classList.add("cancelled");
    c[6].textContent = f.ctx_seq;
    tb.appendChild(tr);
  }
}

function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }

function cardFor(e, s, isNew) {
  const card = el("article", "card");
  if (isNew) card.classList.add("enter");  // animate cards that were not in the previous render
  card.dataset.id = e.id || "";
  const rejected = e.result === "rejected";
  const isDec = e.type === "Decision";
  if (isDec) card.classList.add("decision");
  if (rejected) card.classList.add("rejected");
  if (e.conflict) card.classList.add("conflict");

  if (rejected || e.conflict) {
    card.appendChild(el("div", "flag", rejected ? (e.error === "stale_write" ? "Rejected: stale write" : `Rejected: ${e.error || "error"}`) : "Conflict"));
  }
  const top = el("div", "top");
  top.append(el("span", "id", e.id || ""), el("span", "kind", KIND[e.kind] || e.kind || ""));
  if (e.flight) top.appendChild(el("span", "fl", e.flight));
  card.appendChild(top);
  if (e.text) card.appendChild(el("div", "txt", e.text));

  if (rejected && e.error === "stale_write") {
    const cause = s.events.find((x) => x.result === "accepted" && x.seq === e.ctx_seq);
    const r = el("div", "reason");
    r.append(`Read at seq ${e.base_seq}, but ${e.flight_id || e.flight} changed at seq ${e.ctx_seq}`);
    if (cause) {
      r.append(" by ");
      const b = el("button", "cause-link", `${cause.id} (${cause.by})`);
      b.type = "button";
      b.onmouseenter = b.onfocus = () => mark(cause.id, "cause", true);
      b.onmouseleave = b.onblur = () => mark(cause.id, "cause", false);
      b.onclick = () => scrollToCard(cause.id);
      r.append(b);
    }
    r.append(". Nothing was written.");
    card.appendChild(r);
  } else if (rejected && e.hint) {
    card.appendChild(el("div", "reason", e.hint));
  }
  if (e.conflict) {
    const cancel = s.events.find((x) => x.result === "accepted" && x.kind === "cancel_flight" && x.flight === e.flight);
    const r = el("div", "reason");
    if (cancel) {
      r.append(`${e.flight} was already cancelled at seq ${cancel.seq} by `);
      const b = el("button", "cause-link", `${cancel.id} (${cancel.by})`);
      b.type = "button";
      b.onmouseenter = b.onfocus = () => mark(cancel.id, "cause", true);
      b.onmouseleave = b.onblur = () => mark(cancel.id, "cause", false);
      b.onclick = () => scrollToCard(cancel.id);
      r.append(b, ". The guard is off, so the write went through.");
    } else {
      r.append(`${e.flight} was already cancelled or full when this was written. The guard is off, so it went through.`);
    }
    card.appendChild(r);
  }

  const foot = el("div", "foot");
  if (e.based_on && e.based_on.length) {
    foot.append("based on");
    for (const k of e.based_on) {
      const c = el("button", "chip", k); c.type = "button"; c.title = `Highlight ${k}`;
      c.onmouseenter = c.onfocus = () => mark(k, "hl", true);
      c.onmouseleave = c.onblur = () => mark(k, "hl", false);
      c.onclick = () => scrollToCard(k);
      foot.appendChild(c);
    }
  }
  if (isDec && !rejected) {
    const w = el("button", "why-btn", "Why?"); w.type = "button"; w.setAttribute("aria-pressed", "false");
    w.dataset.why = e.id;
    w.onclick = () => showWhy(e);
    foot.appendChild(w);
  }
  if (foot.childNodes.length) card.appendChild(foot);
  return card;
}

function renderTimeline(s) {
  const body = $("tlBody");
  const atBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 60;
  $("rows").innerHTML = '<div class="lanes-bg" aria-hidden="true"><div></div><div></div><div></div><div></div><div></div></div>';
  const cards = new Set();
  for (const e of s.events) {
    const key = `${e.id}|${e.result}`;
    cards.add(key);
    const row = el("div", "row");
    const g = el("div", "gutter mono" + (e.result === "rejected" ? " x" : ""), e.result === "rejected" ? "×" : String(e.seq));
    g.title = e.result === "rejected" ? "Rejected: no seq, nothing written" : `store seq ${e.seq}`;
    row.appendChild(g);
    const lane = Math.max(0, LANES.indexOf(e.by));
    for (let i = 0; i < 4; i++) row.appendChild(i === lane ? cardFor(e, s, !prevCards.has(key)) : el("div"));
    $("rows").appendChild(row);
  }
  prevCards = cards;
  $("empty").hidden = s.events.length > 0;
  if (atBottom) body.scrollTop = body.scrollHeight;
  // The redraw rebuilt the cards, so put the open Why? trace's highlights back.
  document.querySelectorAll(".why-btn").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.why === ui.whyId)));
  for (const k of ui.whyFacts) mark(k, "hl", true);
}

// The mode a run actually ran in is stamped on its events; s.mode only says what the next run will use.
const runMode = (s) => (s.events.length && s.events[s.events.length - 1].mode) || s.mode;

function renderStory(s) {
  const b = s.beats, rm = runMode(s);
  const set = (id, state, d) => { const n = $(id); n.dataset.state = state || ""; if (d) n.querySelector(".d").textContent = d; };
  const k1 = b.delay, casc = b.cascade || [], cancel = b.crewLimit, priya = b.rebooked;

  set("b1", k1 && "done", k1 ? `${k1.id}: ${k1.text}` : "Operator delays F12 by 90 min");
  set("b2", casc.length && "done", casc.length ? `${casc.map((e) => `${e.id} ${e.flight}`).join(", ")} delayed` : "Aircraft agent delays the next legs");
  set("b3", cancel && "done", cancel ? `${cancel.id}: ${cancel.flight} cancelled` : "Crew agent cancels the leg it can't fly");
  $("modeline").innerHTML = (s.mode === "shared"
    ? "<b>Shared context.</b> Version guard on: a write based on a read older than the flight's latest change is rejected by the store."
    : "<b>Baseline.</b> Same agents, same feed, same timing. Version guard off, so a stale write goes through.")
    + (s.events.length && rm !== s.mode ? " <b>Applies to the next run.</b>" : "");
  $("b4t").textContent = rm === "shared" ? "Stale write blocked" : "Conflict";
  $("epoch").textContent = s.epoch != null ? `run ${s.epoch} · ${rm}` : "";
  const blocked = b.blocked;
  if (rm === "shared") set("b4", blocked && "done", blocked ? `${blocked.id} rejected: read at ${blocked.base_seq}, flight at ${blocked.ctx_seq}` : "A rebook based on an old read is rejected");
  else set("b4", blocked && "bad", blocked ? `${blocked.id}: ${blocked.text}` : "Sam rebooked onto the cancelled flight");
  set("b5", priya && "done", priya ? `${priya.id}: Priya to ${priya.flight}` : "Priya moves to a flight that still works");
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
  for (const id of ["runBtn", "runBtn2", "resetBtn", "modeShared", "modeBaseline"]) $(id).disabled = b;
  $("runBtn").textContent = b ? "Running" : "Run scenario";
}
async function reset() {
  await api("/admin/reset", { method: "POST" });
}
async function run() {
  if (ui.busy) return;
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
$("resetBtn").onclick = async () => { try { await reset(); showError(""); } catch (e) { showError(`Couldn't reset: ${e.message}`); } };

// The run is "working" until the shared context has been quiet for a while.
let workTimer = null;
function tickWorking() {
  clearTimeout(workTimer);
  const active = ui.lastEventAt > 0 && Date.now() - ui.lastEventAt < QUIET_MS;
  const w = $("working");
  w.hidden = !active;
  w.innerHTML = '<span class="dot"></span>';
  w.title = "Agents are working";
  if (!active && ui.busy) setBusy(false);
  if (active) workTimer = setTimeout(tickWorking, 1000);
}

// -------------------------------------------------------------------- why
function renderWhyEmpty() {
  ui.whyFacts = [];
  $("why").innerHTML = '<p class="why-empty">Pick <b>Why?</b> on any decision to trace it back through the graph to the facts and the agents that reported them.</p>';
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
    const head = el("div", "why-head"); head.append(el("span", "id", e.id), el("span", "", (r.rows[0] && r.rows[0].action) || e.text || ""));
    box.append(head, el("div", "why-by", `decided by ${(r.rows[0] && r.rows[0].decided_by) || e.by}, based on:`));
    if (!r.rows.length) box.appendChild(el("p", "why-empty", "No evidence links found for this decision."));
    const ul = el("ul", "trace");
    for (const row of r.rows) {
      const li = el("li");
      li.append(el("span", "fid", row.fact), el("span", "", row.because), el("div", "src", `reported by ${row.reported_by}`));
      li.onmouseenter = () => mark(row.fact, "hl", true);
      li.onmouseleave = () => mark(row.fact, "hl", false);
      ul.appendChild(li);
      ui.whyFacts.push(row.fact);
      mark(row.fact, "hl", true);
    }
    box.appendChild(ul);
    const agents = [...new Set(r.rows.map((x) => x.reported_by))];
    if (agents.length > 1) box.appendChild(el("p", "why-by", `Evidence from ${agents.length} different agents (${agents.join(" and ")}). The ${e.by} agent never talked to either; it read their facts from the graph.`));
    box.appendChild(el("div", "cypher", `// one graph traversal, answered by Relate\nMATCH (ag:Agent)-[:MADE]->(d:Decision {id:'${e.id}'})\n      -[:BASED_ON]->(k:Fact)<-[:POSTED]-(src:Agent)\nRETURN ag.id, k.id, k.text, src.id`));
  } catch (err) {
    if (ui.whyId === e.id) { box.textContent = ""; box.appendChild(el("p", "why-empty", `Couldn't trace ${e.id}: ${err.message}`)); }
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
  if (e.type === "Read") return;  // reads change a counter, nothing on screen yet

  if (e.type === "Admin") {
    if (e.result === "reset") {
      clearRunUi();
      // The reducer clears the run; the store's own reset put the board back, so read it again.
      api("/flights").then((fl) => { flightVer = {}; S = applyEvent(S, boardOf(fl)); render(S); })
        .catch((err) => showError(`Context service unreachable: ${err.message}`));
    }
    render(S);
    return;
  }
  if (S.events.length === before.events.length) return;  // an event from another epoch

  ui.lastEventAt = Date.parse(e.ts) || Date.now();
  render(S);
  if (e.result === "rejected") announce(`${e.by} write rejected: ${e.text || e.id}, stale read.`);
  if (e.conflict) announce(`Conflict: ${e.text || e.id}.`);
  tickWorking();
  // Deep link for demos: /#why=D2 opens that decision's trace as soon as it is in the stream.
  const m = location.hash.match(/why=(D\d+)/);
  if (m && e.id === m[1] && e.result === "accepted" && ui.whyId !== e.id) showWhy(e);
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
    clearRunUi(); prevCards = new Set();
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

render(S); connect();
