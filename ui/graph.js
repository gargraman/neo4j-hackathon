// Ops Room console: the Graph tab. The shared context drawn as Relate stores it, as it gets written.
// layout(s) is pure (no DOM): a fixed three-column picture of a State. renderGraph(svg, g, highlight) draws it.
//
//   Agents (left)  ->  Facts and Decisions, one row each in write order (middle)  ->  Flights (right)
//   (Agent)-[:POSTED]->(Fact)-[:ABOUT]->(Flight)
//   (Agent)-[:MADE]->(Decision)-[:AFFECTS]->(Flight),  (Decision)-[:BASED_ON]->(Fact)
//
// Deterministic, so it looks the same on every replay and on video: an agent sits on the row of the first thing
// it wrote, a flight on the row of the first thing written about it, and nothing ever moves once placed.
// A refused write is not a node (nothing was stored): it is a dashed AFFECTS (or ABOUT) edge from the agent to
// the flight, through an outline where the node would have been. The page fades the edge out 4 s after it
// appears; a faint outline stays, so the empty row reads as "something was refused here", not as a gap.
// renderGraph keeps elements by key across renders, so only new ones fade in, and a state rebuilt by Back
// (replayTo) simply drops the elements it no longer has.
import { AGENTS, PEOPLE, FLIGHTS, flightName } from "./copy.js";

export const WIDTH = 1000;
const TOP = 46, PITCH = 52, MIN_ROWS = 10, BOTTOM = 14;
const AG = { cx: 98, w: 164, h: 36 };    // agents
const FA = { cx: 396, w: 216, h: 34 };   // facts
const DE = { cx: 432, w: 216, h: 34 };   // decisions sit a little to the right of the facts
const FL = { cx: 912, w: 140, h: 42 };   // flights
export const COLUMNS = { agent: AG, fact: FA, decision: DE, flight: FL };

const FACT_WORDS = { delay: "Delay report", crew_timeout: "Crew over hours", missed_connection: "Missed connection", note: "Note to operator" };
const DECISION_WORDS = { cancel_flight: "Cancel flight", hold_flight: "Hold flight", rebook_passenger: "Rebook" };
const str = (v) => (typeof v === "string" && v ? v : null);
const rowY = (i) => TOP + i * PITCH + PITCH / 2;

// "F34 · 90 min late": every write names its flight, so the label still says it when Why? dims the flights.
function itemLabel(e) {
  const fl = flightOf(e);
  return fl ? `${fl} · ${itemWords(e)}` : itemWords(e);
}
function itemWords(e) {
  if (e.type === "Fact") {
    if (e.kind === "delay" && Number.isFinite(e.minutes) && e.minutes > 0) return `${e.minutes} min late`;
    return FACT_WORDS[e.kind] || "Report";
  }
  if (e.kind === "rebook_passenger") {
    const who = PEOPLE[str(e.passenger) || str(e.passenger_id)];
    return who ? `Rebook ${who}` : "Rebook passenger";
  }
  return DECISION_WORDS[e.kind] || "Decision";
}
const agentLabel = (id) => (Object.prototype.hasOwnProperty.call(AGENTS, id) ? AGENTS[id].name : id);
function flightOf(e) { return str(e.flight) || str(e.flight_id); }

// The picture of a State: { nodes, edges, rows, height }.
//   node  { id, kind: agent|fact|decision|flight, x, y (centre), w, h, label, tag?, version?, status?, conflict?, title? }
//   edge  { from, to, type: POSTED|MADE|ABOUT|AFFECTS|BASED_ON, rejected?, conflict?, event?, row?, label?, error?, latest? }
export function layout(s) {
  const events = (s && Array.isArray(s.events) ? s.events : []).filter((e) => e && (e.type === "Fact" || e.type === "Decision"));
  const last = events[events.length - 1];
  const nodes = [], edges = [], agents = new Map(), flights = new Map(), items = new Map();
  let row = 0;

  const agentAt = (id, r) => {
    if (!agents.has(id)) {
      const n = { id, kind: "agent", x: AG.cx, y: rowY(r), w: AG.w, h: AG.h, label: agentLabel(id) };
      agents.set(id, n); nodes.push(n);
    }
    return agents.get(id);
  };
  const flightAt = (id, r) => {
    if (!flights.has(id)) {
      const f = (s && s.flights && s.flights[id]) || {};
      // The node is the graph's own id; the hover says it the Story way ("the 2:30 pm to Seattle").
      const n = { id, kind: "flight", x: FL.cx, y: rowY(r), w: FL.w, h: FL.h, label: id,
        ...(FLIGHTS[id] ? { title: `${id}: ${flightName(id)}` } : {}),
        version: Number.isInteger(f.ctx_seq) ? f.ctx_seq : null, status: str(f.status) };
      flights.set(id, n); nodes.push(n);
    }
    return flights.get(id);
  };

  for (const e of events) {
    const by = str(e.by), fl = flightOf(e);
    if (e.result === "rejected") {
      // Nothing was stored: no node, only the write that tried. Without an agent and a flight there is nothing to draw.
      if (!by || !fl) continue;
      const r = row++;
      agentAt(by, r); flightAt(fl, r);
      edges.push({ from: by, to: fl, type: e.type === "Decision" ? "AFFECTS" : "ABOUT", rejected: true,
        event: str(e.id) || `r${r}`, row: r, error: str(e.error), label: itemLabel(e), latest: e === last });
      continue;
    }
    if (e.result !== "accepted" || !str(e.id) || items.has(e.id) || !by) continue;
    const r = row++;
    const fact = e.type === "Fact", col = fact ? FA : DE;
    agentAt(by, r);
    const n = { id: e.id, kind: fact ? "fact" : "decision", x: col.cx, y: rowY(r), w: col.w, h: col.h,
      label: itemLabel(e), tag: e.id, title: str(e.text) || itemLabel(e) };
    if (e.conflict) n.conflict = true;
    items.set(e.id, n); nodes.push(n);
    edges.push({ from: by, to: e.id, type: fact ? "POSTED" : "MADE" });
    if (fl) {
      flightAt(fl, r);
      const ed = { from: e.id, to: fl, type: fact ? "ABOUT" : "AFFECTS" };
      if (e.conflict) ed.conflict = true;
      edges.push(ed);
    }
    if (!fact && Array.isArray(e.based_on)) {
      for (const k of e.based_on) if (items.has(k) && items.get(k).kind === "fact") edges.push({ from: e.id, to: k, type: "BASED_ON" });
    }
  }
  return { nodes, edges, rows: row, height: TOP + Math.max(row, MIN_ROWS) * PITCH + BOTTOM };
}

// What Why? lights up: the decision, the agent that made it, the facts it was based on and the agents that posted them.
export function highlightFor(s, decisionId) {
  const events = (s && Array.isArray(s.events)) ? s.events : [];
  const d = events.find((e) => e && e.type === "Decision" && e.result === "accepted" && e.id === decisionId);
  if (!d) return new Set();
  const set = new Set([d.id]);
  if (str(d.by)) set.add(d.by);
  for (const k of d.based_on || []) {
    set.add(k);
    const f = events.find((e) => e && e.type === "Fact" && e.result === "accepted" && e.id === k);
    if (f && str(f.by)) set.add(f.by);
  }
  return set;
}

// ------------------------------------------------------------------ drawing
const NS = "http://www.w3.org/2000/svg";
const FADE_MS = 4000;
function mk(tag, attrs, parent) {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) if (v != null) n.setAttribute(k, String(v));
  if (parent) parent.appendChild(n);
  return n;
}
function txt(parent, attrs, text) { const t = mk("text", attrs, parent); if (text != null) t.textContent = text; return t; }
function span(parent, text, attrs) { const t = mk("tspan", attrs, parent); t.textContent = text; return t; }
const right = (n) => n.x + n.w / 2;
const left = (n) => n.x - n.w / 2;
// A left-to-right curve that leaves and arrives horizontally.
const curve = (x1, y1, x2, y2) => { const m = (x1 + x2) / 2; return `M${x1},${y1} C${m},${y1} ${m},${y2} ${x2},${y2}`; };
const MARK = { POSTED: "plain", ABOUT: "plain", MADE: "accent", AFFECTS: "accent", BASED_ON: "info" };

function init(svg) {
  svg.textContent = "";
  svg.setAttribute("role", "img");
  const defs = mk("defs", {}, svg);
  for (const m of ["plain", "accent", "info", "bad"]) {
    const mark = mk("marker", { id: `gm-${m}`, class: `gm gm-${m}`, viewBox: "0 0 10 10", refX: 9, refY: 5,
      markerWidth: 7, markerHeight: 7, markerUnits: "userSpaceOnUse", orient: "auto-start-reverse" }, defs);
    mk("path", { d: "M0,1 L10,5 L0,9 z" }, mark);
  }
  const cols = mk("g", { class: "gx-cols" }, svg);
  const head = (x, story, tech, anchor) => {
    const t = txt(cols, { x, y: 22, "text-anchor": anchor, class: "gx-col" });
    span(t, story, { "data-story": "" }); span(t, tech, { "data-tech": "" });
  };
  head(left({ x: AG.cx, w: AG.w }), "Agents", "(:Agent)", "start");
  head(left({ x: FA.cx, w: FA.w }), "What they wrote, in order", "(:Fact) and (:Decision), by seq", "start");
  head(right({ x: FL.cx, w: FL.w }), "Flights", "(:Flight)  v = ctx_seq", "end");
  svg._graph = { edges: mk("g", { class: "gx-edges" }, svg), nodes: mk("g", { class: "gx-nodes" }, svg), els: new Map() };
}

// One element per key, kept across renders: outer <g> (position, highlight) > inner <g class="gx-in"> (fade in) > content.
function slot(st, key, layer, cls, keep) {
  keep.add(key);
  let outer = st.els.get(key), fresh = false;
  if (!outer) {
    outer = mk("g", {}, layer);
    outer._in = mk("g", { class: "gx-in gx-enter" }, outer);
    st.els.set(key, outer); fresh = true;
  }
  outer.setAttribute("class", cls);
  outer._in.textContent = "";
  return { outer, inner: outer._in, fresh };
}

function drawEdge(inner, e, a, b) {
  mk("title", {}, inner).textContent = e.type;
  if (e.rejected) {
    // agent -> outline where the node would have been -> flight. Nothing between them was stored.
    const y = rowY(e.row), gl = DE.cx - DE.w / 2, gr = DE.cx + DE.w / 2;
    mk("path", { class: "gx-line", d: curve(right(a), a.y, gl, y) }, inner);
    mk("path", { class: "gx-line", d: curve(gr, y, left(b), b.y), "marker-end": "url(#gm-bad)" }, inner);
    mk("rect", { class: "gx-ghost", x: gl, y: y - DE.h / 2, width: DE.w, height: DE.h, rx: 6 }, inner);
    const t = txt(inner, { x: DE.cx, y: y + 4.5, "text-anchor": "middle", class: "gx-ghost-t" });
    span(t, e.label ? `${e.label}: refused` : "Refused, nothing saved", { "data-story": "" });
    span(t, `${e.event} refused: ${e.error || "rejected"}`, { "data-tech": "" });
    return;
  }
  let d;
  if (e.type === "BASED_ON") {
    // An arc on the right of the middle column, from the decision back up to the fact it read.
    // It lands on the upper half of the fact's right edge; ABOUT leaves from the middle of it.
    const x1 = right(a), x2 = right(b), y1 = a.y, y2 = b.y - 8;
    const bulge = Math.min(170, 40 + Math.abs(y1 - y2) * 0.36);
    d = `M${x1},${y1} C${x1 + bulge},${y1} ${x2 + bulge},${y2} ${x2},${y2}`;
  } else {
    d = curve(right(a), a.y, left(b), b.y);
  }
  mk("path", { class: "gx-line", d, "marker-end": `url(#gm-${e.conflict ? "bad" : MARK[e.type]})` }, inner);
}

function drawNode(inner, n, prevVersion, fresh) {
  const x = -n.w / 2, y = -n.h / 2;
  if (n.title) mk("title", {}, inner).textContent = n.title;
  mk("rect", { class: "gx-base", x, y, width: n.w, height: n.h, rx: 6 }, inner);
  mk("rect", { class: "gx-skin", x, y, width: n.w, height: n.h, rx: 6 }, inner);
  if (n.kind === "flight") {
    txt(inner, { x: x + 12, y: -2, class: "gx-label gx-fl" }, n.label);
    if (n.status) txt(inner, { x: x + 12, y: 13, class: `gx-sub st-${n.status}` }, n.status === "cancelled" ? "Cancelled" : n.status === "delayed" ? "Delayed" : "On time");
    if (n.version != null) {
      const g = mk("g", { class: "gx-badge", transform: `translate(${n.w / 2 - 30},0)` }, inner);
      const tick = mk("g", { class: !fresh && prevVersion != null && prevVersion !== n.version ? "gx-tick" : "" }, g);
      mk("rect", { x: -18, y: -11, width: 36, height: 22, rx: 4 }, tick);
      txt(tick, { x: 0, y: 4.5, "text-anchor": "middle" }, `v${n.version}`);
    }
    return;
  }
  const t = txt(inner, { x: x + 11, y: 4.5, class: "gx-label" });
  if (n.tag) span(t, `${n.tag}  `, { "data-tech": "", class: "gx-tag" });
  span(t, n.label);
  if (n.conflict) {
    const c = txt(inner, { x: n.w / 2 - 10, y: 4.5, "text-anchor": "end", class: "gx-clash" });
    span(c, "Clash", { "data-story": "" }); span(c, "conflict", { "data-tech": "" });
  }
}

// Draws g (from layout) into svg. highlight: node ids to light up, everything else dims; an edge lights up when
// both its ends do. Safe to call on every render.
export function renderGraph(svg, g, highlight) {
  if (!svg._graph) init(svg);
  const st = svg._graph, keep = new Set();
  const hl = highlight && highlight.size ? highlight : null;
  svg.setAttribute("viewBox", `0 0 ${WIDTH} ${g.height}`);
  svg.classList.toggle("has-hl", !!hl);
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const visible = svg.getClientRects().length > 0;  // false while the Graph tab is hidden

  for (const e of g.edges) {
    const a = byId.get(e.from), b = byId.get(e.to);
    if (!a || !b) continue;
    const key = `e|${e.type}|${e.from}|${e.to}|${e.event || ""}`;
    const lit = hl && hl.has(e.from) && hl.has(e.to);
    const cls = `ge ge-${e.type.toLowerCase()}${e.rejected ? " ge-rejected" : ""}${e.conflict ? " ge-conflict" : ""}${lit ? " hl" : ""}`;
    const { outer, inner, fresh } = slot(st, key, st.edges, cls, keep);
    drawEdge(inner, e, a, b);
    if (e.rejected) {
      // It (re)appears when it is new, or when a replay steps back onto it. The 4 s fade only counts while the
      // graph is on screen: a refusal that lands while the Timeline tab shows waits, and if it is still the
      // latest write when the Graph tab opens, it plays then. Seen too late (newer writes since), it shows faded.
      if (fresh || (e.latest && !outer._latest)) { clearTimeout(outer._timer); outer._shown = false; outer._gone = false; }
      if (visible && !outer._shown && !outer._gone) {
        outer._shown = true;
        if (fresh || e.latest) outer._timer = setTimeout(() => { outer._gone = true; outer.classList.add("gone"); }, FADE_MS);
        else outer._gone = true;
      }
      outer._latest = !!e.latest;
      if (outer._gone) outer.classList.add("gone");
    }
  }
  for (const n of g.nodes) {
    const key = `n|${n.id}`;
    const lit = hl && hl.has(n.id);
    const cls = `gn gn-${n.kind}${n.conflict ? " conflict" : ""}${lit ? " hl" : ""}`;
    const { outer, inner, fresh } = slot(st, key, st.nodes, cls, keep);
    outer.setAttribute("transform", `translate(${n.x},${n.y})`);
    outer.dataset.id = n.id;
    if (n.kind === "decision") {
      // A decision is a button: the page shows its Why? (data-id says which).
      outer.setAttribute("tabindex", "0"); outer.setAttribute("role", "button");
      outer.setAttribute("aria-pressed", String(!!lit)); outer.setAttribute("aria-label", `Why? ${n.label}`);
    }
    drawNode(inner, n, outer._version, fresh);
    outer._version = n.version;
  }
  for (const [key, el] of st.els) {
    if (keep.has(key)) continue;
    clearTimeout(el._timer); el.remove(); st.els.delete(key);
  }
  // Fade in only once: the class comes off once the animation is over.
  // Otherwise switching back to the tab (display: none -> shown) would replay every fade.
  setTimeout(() => svg.querySelectorAll(".gx-enter").forEach((n) => n.classList.remove("gx-enter")), 400);
  svg.setAttribute("aria-label", `Shared graph: ${g.nodes.length} nodes and ${g.edges.length} relationships`);
}
