import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initialState, applyEvent, replayTo } from "../../ui/state.js";
import { AGENTS, PEOPLE, CITIES, FLIGHTS as NAMED, flightName, flightTime, GLOSSARY, narrate, cardText, whyStory, guardLine, readChip, techReason, HOW_IT_WORKS, summary, readCaption, whyTarget } from "../../ui/copy.js";

// The committed recordings of real live runs. Story tests read them; ids are never assumed, only derived.
const recording = (mode) => JSON.parse(readFileSync(new URL(`../../ui/replay-${mode}.json`, import.meta.url), "utf8"));
const FILES = { shared: recording("shared"), baseline: recording("baseline") };
const end = (f) => replayTo(f, f.events.length);
// Each step of a recording with the state that includes it, as the replay shows it.
const steps = (f) => f.events.map((e, i) => ({ e, s: replayTo(f, i + 1) }));
const find = (f, pred) => steps(f).find(({ e }) => pred(e));

// The board after reset, as /flights returns it (seed/seed.py).
const FLIGHTS = [
  { id: "F12", origin: "ORD", dest: "DEN", status: "scheduled", delay_min: 0, seats_free: 12, ctx_seq: 0 },
  { id: "F34", origin: "DEN", dest: "SFO", status: "scheduled", delay_min: 0, seats_free: 5, ctx_seq: 0 },
  { id: "F56", origin: "SFO", dest: "SEA", status: "scheduled", delay_min: 0, seats_free: 3, ctx_seq: 0 },
  { id: "F78", origin: "DEN", dest: "SFO", status: "scheduled", delay_min: 0, seats_free: 4, ctx_seq: 0 },
  { id: "F90", origin: "DEN", dest: "OAK", status: "scheduled", delay_min: 0, seats_free: 2, ctx_seq: 0 },
  { id: "F60", origin: "SFO", dest: "SEA", status: "scheduled", delay_min: 0, seats_free: 0, ctx_seq: 0 },
];
const row = (id, extra) => ({ ...FLIGHTS.find((f) => f.id === id), ...extra });
const base = { epoch: 1, mode: "shared", ts: "2026-01-01T10:00:00+00:00" };

// The scripted story (tests/test_replay.py), with the fields the service emits.
const K1 = { ...base, type: "Fact", result: "accepted", id: "K1", seq: 1, kind: "delay", by: "operator", flight: "F12",
  text: "F12 delayed 90 min, technical", minutes: 90, passenger: null,
  flights_changed: [row("F12", { status: "delayed", delay_min: 90, ctx_seq: 1 })] };
const K2 = { ...base, type: "Fact", result: "accepted", id: "K2", seq: 2, kind: "delay", by: "aircraft", flight: "F34",
  text: "F34 delayed 90 min, late inbound aircraft N101", minutes: 90, passenger: null,
  flights_changed: [row("F34", { status: "delayed", delay_min: 90, ctx_seq: 2 })] };
const K3 = { ...K2, id: "K3", seq: 3, flight: "F56", text: "F56 delayed 90 min, late inbound aircraft N101",
  flights_changed: [row("F56", { status: "delayed", delay_min: 90, ctx_seq: 3 })] };
const K4 = { ...base, type: "Fact", result: "accepted", id: "K4", seq: 4, kind: "crew_timeout", by: "crew", flight: "F56",
  text: "Crew C7 exceeds duty on F56 by 60 min", minutes: null, passenger: null, flights_changed: [] };
const D1 = { ...base, type: "Decision", result: "accepted", id: "D1", seq: 5, kind: "cancel_flight", by: "crew", flight: "F56",
  text: "cancel F56, crew C7 over duty limit", passenger: null, based_on: ["K3", "K4"], base_seq: 3, conflict: false,
  flights_changed: [row("F56", { status: "cancelled", delay_min: 90, ctx_seq: 5 })] };
const D2 = { ...base, type: "Decision", result: "rejected", id: "D2", kind: "rebook_passenger", by: "passenger", flight: "F56",
  text: "rebook Sam onto F56", passenger: "P9", error: "stale_write", base_seq: 3, ctx_seq: 5, flight_id: "F56",
  retryable: true, enforced_by: "relate" };
const D3 = { ...base, type: "Decision", result: "accepted", id: "D3", seq: 6, kind: "rebook_passenger", by: "passenger",
  flight: "F34", text: "rebook Olivia onto F34 to SFO, 17 km from OAK", passenger: "P1", based_on: ["K1", "K2"], base_seq: 5,
  conflict: false,
  flights_changed: [row("F34", { status: "delayed", delay_min: 90, seats_free: 4, ctx_seq: 6 }), row("F90", { seats_free: 3, ctx_seq: 6 })] };
const K5 = { ...base, type: "Fact", result: "accepted", id: "K5", seq: 7, kind: "note", by: "passenger", flight: "F60",
  text: "Sam (P9) has no alternative to SEA after F56 was cancelled; needs agent help", minutes: null, passenger: "P9",
  flights_changed: [row("F60")] };
const SHARED = [K1, K2, K3, K4, D1, D2, D3, K5];
// The baseline run: Sam's rebook goes through onto the cancelled flight.
const CONFLICT = { ...base, mode: "baseline", type: "Decision", result: "accepted", id: "D2", seq: 6, kind: "rebook_passenger",
  by: "passenger", flight: "F56", text: "rebook Sam onto F56", passenger: "P9", based_on: ["K2"], base_seq: 3, conflict: true,
  flights_changed: [row("F56", { status: "cancelled", seats_free: 2, ctx_seq: 6 }), row("F60", { ctx_seq: 6 })] };

// Each event narrated against the state that includes it, as the console does.
function walk(events) {
  let s = initialState("shared", FLIGHTS);
  const out = [];
  for (const e of events) { s = applyEvent(s, e); out.push({ e, s }); }
  return out;
}
const stateAt = (events, id) => walk(events).find((x) => x.e.id === id).s;

// Story names flights by time and city, so a flight id (F56) is as out of place as K1 or D1.
const BAD = [/\b[KDF]\d+\b/, /[—–]/, /undefined/, /\bnull\b/, /NaN/, /\[object/];
function clean(str, where) {
  assert.equal(typeof str, "string", `${where}: not a string`);
  assert.ok(str.trim().length > 0, `${where}: empty`);
  for (const re of BAD) assert.doesNotMatch(str, re, `${where}: ${str}`);
}

test("narrate explains the cascade", () => {
  const s = stateAt(SHARED, "K2");
  const line = narrate(K2, s);
  assert.match(line, /plane/);
  assert.match(line, /the 11:15 am to San Francisco/);
  assert.match(line, /It is late too/);
});

test("narrate names both late flights once the cascade is complete", () => {
  const line = narrate(K3, stateAt(SHARED, "K3"));
  assert.match(line, /The plane on the 8:00 am to Denver/);
  assert.match(line, /the 11:15 am to San Francisco and the 2:30 pm to Seattle/);
  assert.match(line, /Both are late too/);
});

test("narrate explains Sam's block", () => {
  const line = narrate(D2, stateAt(SHARED, "D2"));
  assert.match(line, /Sam/);
  assert.match(line, /out of date/);
  assert.match(line, /Relate/);
});

test("narrate explains Olivia's rebooking in city names", () => {
  const line = narrate(D3, stateAt(SHARED, "D3"));
  assert.match(line, /Olivia/);
  assert.match(line, /the 11:15 am to San Francisco/);
  assert.match(line, /San Francisco/);
  assert.match(line, /Oakland/);
});

test("narrate explains the baseline conflict", () => {
  const s = walk([K1, K2, K3, K4, D1, CONFLICT]).at(-1).s;
  const line = narrate(CONFLICT, s);
  assert.match(line, /Sam/);
  assert.match(line, /cancelled/);
});

test("recorded shared run: narrate explains Sam's block", () => {
  const { e, s } = find(FILES.shared, (x) => x.result === "rejected" && x.error === "stale_write");
  const line = narrate(e, s);
  assert.match(line, /Sam/);
  assert.match(line, /cancelled/);
  assert.match(line, /out of date/);
  assert.match(line, /Relate/);
  assert.equal(cardText(e, s).title, "Blocked by Relate: this change was based on old information.");
});

test("recorded runs: narrate explains Olivia's rebooking in city names", () => {
  for (const f of Object.values(FILES)) {
    const { e, s } = find(f, (x) => x.kind === "rebook_passenger" && x.passenger === "P1" && x.result === "accepted");
    const line = narrate(e, s);
    for (const re of [/Olivia/, /the 11:15 am to San Francisco/, /instead of Oakland/]) assert.match(line, re, `${f.mode}: ${line}`);
  }
});

test("recorded baseline run: narrate explains the conflict", () => {
  const { e, s } = find(FILES.baseline, (x) => x.conflict === true);
  const line = narrate(e, s);
  assert.match(line, /Sam/);
  assert.match(line, /already cancelled/);
  assert.match(line, /check off/);
});

test("recorded runs: every step passes the id, dash and undefined checks", () => {
  for (const f of Object.values(FILES)) {
    for (const { e, s } of steps(f)) {
      const where = `${f.mode} ${e.type} ${e.id || e.query || e.tool}`;
      clean(narrate(e, s), `narrate ${where}`);
      const c = cardText(e, s);
      clean(c.title, `title ${where}`); clean(c.body, `body ${where}`);
      for (const sentence of narrate(e, s).split(/(?<=[.!?])\s+/)) {
        assert.ok(sentence.split(/\s+/).length <= 22, `${where}: ${sentence}`);
      }
    }
  }
});

test("recorded runs: Why? reads the recorded rows in plain words", () => {
  for (const f of Object.values(FILES)) {
    const facts = Object.fromEntries(f.events.filter((e) => e.type === "Fact").map((e) => [e.id, e]));
    for (const [id, rows] of Object.entries(f.why)) {
      const d = f.events.find((e) => e.type === "Decision" && e.id === id);
      assert.ok(d, `${f.mode}: why rows for a decision in the run`);
      const t = whyStory(rows.map((r) => ({ ...r, ...(facts[r.fact] ? { kind: facts[r.fact].kind, flight: facts[r.fact].flight, minutes: facts[r.fact].minutes } : {}) })), d);
      clean(t, `${f.mode} why ${id}`);
    }
  }
});

test("summary contrasts Sam", () => {
  const { rows } = summary(end(FILES.shared), end(FILES.baseline));
  const sam = rows.find((r) => /Sam/.test(r.who));
  assert.ok(sam, "a row for Sam");
  assert.match(sam.withRelate, /asked a person|help/i);
  assert.match(sam.without, /cancelled/i);
  assert.doesNotMatch(sam.withRelate, /cancelled/i);
});

test("summary says where Olivia ended up, the same either way", () => {
  const { rows } = summary(end(FILES.shared), end(FILES.baseline));
  const priya = rows.find((r) => /Olivia/.test(r.who));
  assert.ok(priya, "a row for Olivia");
  assert.match(priya.withRelate, /San Francisco/);
  assert.match(priya.withRelate, /17 km from Oakland/);
  assert.equal(priya.without, priya.withRelate);
  assert.ok(rows.indexOf(priya) > rows.findIndex((r) => /Sam/.test(r.who)), "the row that differs comes first");
});

test("summary counts the out-of-date changes on each side", () => {
  const { rows } = summary(end(FILES.shared), end(FILES.baseline));
  const old = rows.find((r) => /old information/i.test(r.who));
  assert.ok(old);
  assert.match(old.withRelate, /1 .*refused|refused.*1/i);
  assert.match(old.without, /1 .*saved/i);
});

test("summary copy is clean and never empty", () => {
  const cases = [
    summary(end(FILES.shared), end(FILES.baseline)),
    summary(initialState("shared", []), initialState("baseline", [])),
    summary(undefined, undefined),
    summary(end(FILES.shared), initialState("baseline", FILES.baseline.flights)),
  ];
  for (const sm of cases) {
    assert.ok(Array.isArray(sm.rows) && sm.rows.length >= 1);
    for (const r of sm.rows) for (const k of ["who", "withRelate", "without"]) clean(r[k], `summary ${k}`);
    if (sm.takeaway) clean(sm.takeaway, "summary takeaway");
  }
});

test("mode switch narration is right for each mode and neutral without one", () => {
  assert.match(narrate({ type: "Admin", result: "mode", mode: "baseline" }), /off/);
  assert.match(narrate({ type: "Admin", result: "mode", mode: "shared" }), /on/);
  const blank = narrate({ type: "Admin", result: "mode" });
  clean(blank, "mode switch without a mode");
  assert.doesNotMatch(blank, /\b(on|off)\b/, blank);
  const c = cardText({ type: "Admin", result: "mode" });
  assert.doesNotMatch(`${c.title} ${c.body}`, /\b(on|off)\b/i);
});

test("narrate falls back for unknown events", () => {
  const s = initialState("shared", FLIGHTS);
  for (const e of [
    { type: "Decision", kind: "hold_flight", by: "crew", flight: "F34", result: "accepted" },
    { type: "Fact", kind: "made_up" },
    { type: "Decision", result: "rejected", error: "flight_unavailable", kind: "rebook_passenger", by: "passenger", flight: "F60", passenger: "P42" },
    { type: "Decision", result: "rejected", error: "no_evidence" },
    { type: "Fact", kind: "missed_connection", by: "passenger", flight: "F90", passenger: "P1" },
    { type: "Fact", kind: "note", by: "crew", flight: "F12", text: "" },
    { type: "Fact", kind: "delay", by: "aircraft" },
    { type: "Read", tool: "run_query", by: "crew", read_at_seq: 3 },
    { type: "Admin", result: "reset" },
    { type: "Admin", result: "mode", mode: "baseline" },
    { type: "Board", flights: FLIGHTS, read_at_seq: 0 },
    { type: "Mystery" },
    {},
  ]) {
    clean(narrate(e, s), `narrate ${JSON.stringify(e)}`);
    const c = cardText(e, s);
    clean(c.title, `cardText.title ${JSON.stringify(e)}`);
    clean(c.body, `cardText.body ${JSON.stringify(e)}`);
  }
});

test("narrate does not need a state", () => {
  for (const e of [...SHARED, CONFLICT]) {
    clean(narrate(e, undefined), `narrate ${e.id} without state`);
    const c = cardText(e, undefined);
    clean(c.title, `${e.id} title`); clean(c.body, `${e.id} body`);
  }
});

test("story strings contain no ids or dashes", () => {
  for (const { e, s } of [...walk(SHARED), ...walk([K1, K2, K3, K4, D1, CONFLICT])]) {
    clean(narrate(e, s), `narrate ${e.id}`);
    const c = cardText(e, s);
    clean(c.title, `cardText.title ${e.id}`);
    clean(c.body, `cardText.body ${e.id}`);
  }
});

test("story strings keep sentences short", () => {
  for (const { e, s } of walk(SHARED)) {
    const c = cardText(e, s);
    for (const str of [narrate(e, s), c.title, c.body]) {
      for (const sentence of str.split(/(?<=[.!?])\s+/)) {
        const words = sentence.split(/\s+/).filter(Boolean).length;
        assert.ok(words <= 22, `${e.id}: ${words} words: ${sentence}`);
      }
    }
  }
});

test("a stale rejection card says Relate blocked it", () => {
  const c = cardText(D2, stateAt(SHARED, "D2"));
  assert.equal(c.title, "Blocked by Relate: this change was based on old information.");
  assert.match(c.body, /Sam/);
  assert.match(c.body, /Nothing was saved/);
});

test("Sam's note says a person is asked for help", () => {
  const s = stateAt(SHARED, "K5");
  assert.match(narrate(K5, s), /Sam/);
  assert.match(narrate(K5, s), /person/);
  assert.match(cardText(K5, s).title, /Sam/);
});

test("whyStory explains Olivia's move from two reporters", () => {
  const rows = [
    { decided_by: "passenger", action: D3.text, fact: "K1", because: K1.text, reported_by: "operator" },
    { decided_by: "passenger", action: D3.text, fact: "K2", because: K2.text, reported_by: "aircraft" },
  ];
  const t = whyStory(rows, D3);
  assert.match(t, /^Olivia was moved\. Why: The 8:00 am to Denver was 90 min late \(reported by the operator\)\. The 11:15 am to San Francisco was also late \(reported by the aircraft planner\)\. /);
  assert.match(t, /The passenger desk never spoke to either; it read their reports from the graph\./);
  clean(t, "whyStory");
});

test("whyStory is never empty", () => {
  clean(whyStory([], D1), "whyStory no rows");
  clean(whyStory(undefined, {}), "whyStory nothing");
  clean(whyStory([{ fact: "K9", because: "something odd", reported_by: "crew" }], D1), "whyStory odd row");
});

test("agent names are fixed", () => {
  assert.deepEqual(Object.values(AGENTS).map((a) => a.name), ["Operator", "Aircraft planner", "Crew scheduler", "Passenger desk"]);
  assert.deepEqual(Object.keys(AGENTS), ["operator", "aircraft", "crew", "passenger"]);
  for (const a of Object.values(AGENTS)) clean(a.job, a.name);
});

test("every airport on the board has a city name, and every seeded passenger a name", () => {
  for (const f of FLIGHTS) { assert.ok(CITIES[f.origin], f.origin); assert.ok(CITIES[f.dest], f.dest); }
  assert.deepEqual(PEOPLE, { P1: "Olivia", P9: "Sam" });
});

test("every flight on the board has a Story name, said the way people say it", () => {
  assert.deepEqual(Object.keys(NAMED).sort(), FLIGHTS.map((f) => f.id).sort());
  for (const f of FLIGHTS) assert.equal(NAMED[f.id].dest, f.dest, f.id);
  assert.deepEqual(FLIGHTS.map((f) => flightName(f.id)), [
    "the 8:00 am to Denver", "the 11:15 am to San Francisco", "the 2:30 pm to Seattle",
    "the 3:00 pm to San Francisco", "the 12:15 pm to Oakland", "the 2:15 pm to Seattle",
  ]);
  // Each name is unique, so a sentence never leaves a viewer guessing which flight it means.
  assert.equal(new Set(FLIGHTS.map((f) => flightName(f.id))).size, FLIGHTS.length);
});

test("flightTime is the short form for tight spaces", () => {
  assert.deepEqual(FLIGHTS.map((f) => flightTime(f.id)), ["8:00 am", "11:15 am", "2:30 pm", "3:00 pm", "12:15 pm", "2:15 pm"]);
  assert.equal(flightTime("F99"), "F99");
  assert.equal(flightTime(null), "a flight");
});

test("flightName falls back without inventing a name", () => {
  assert.equal(flightName("F99"), "F99");
  assert.equal(flightName(" F56 "), "the 2:30 pm to Seattle");
  for (const v of ["", "  ", null, undefined, 42, {}]) assert.equal(flightName(v), "a flight", String(v));
});

// The service marks any accepted hold or rebook onto a cancelled or full flight as a conflict, in both modes.
const HOLD = (mode) => ({ ...base, mode, type: "Decision", result: "accepted", id: "D2", seq: 6, kind: "hold_flight",
  by: "crew", flight: "F56", text: "hold F56", passenger: null, based_on: ["K3"], base_seq: 5, conflict: true,
  flights_changed: [row("F56", { status: "cancelled", ctx_seq: 6 })] });

test("a shared-mode conflict never claims the check was off", () => {
  const e = HOLD("shared");
  const s = walk([K1, K2, K3, K4, D1, e]).at(-1).s;
  const line = narrate(e, s), c = cardText(e, s);
  for (const t of [line, c.title, c.body]) { clean(t, "shared hold"); assert.doesNotMatch(t, /check (is )?off|went through anyway|goes through/i, t); }
  assert.match(line, /already cancelled/);
  assert.match(line, /changes nothing/);
  assert.equal(c.title, "The 2:30 pm to Seattle is held, but it was already cancelled");
});

test("a baseline conflict says the check was off", () => {
  const e = HOLD("baseline");
  const s = walk([K1, K2, K3, K4, D1, e]).at(-1).s;
  assert.match(narrate(e, s), /check off/);
  assert.equal(cardText(e, s).title, "The 2:30 pm to Seattle is held, but it was already cancelled");
  assert.match(cardText(e, s).body, /check is off/);
  assert.match(cardText(CONFLICT, walk([K1, K2, K3, K4, D1, CONFLICT]).at(-1).s).body, /check is off/);
});

test("a not_an_alternative refusal is explained", () => {
  const e = { ...base, type: "Decision", result: "rejected", id: "D4", kind: "rebook_passenger", by: "passenger",
    flight: "F78", passenger: "P1", error: "not_an_alternative" };
  const line = narrate(e, initialState("shared", FLIGHTS));
  clean(line, "not_an_alternative");
  assert.match(line, /does not get them where they need to go in time/);
});

test("the glossary explains Relate", () => {
  assert.equal(GLOSSARY.relate, "Relate is the shared database where the agents post what they know and read each other's news.");
});

test("the glossary has one short sentence per term", () => {
  assert.deepEqual(Object.keys(GLOSSARY).sort(), ["based_on", "connection", "decision", "duty_limit", "fact", "outdated_write", "rebook", "relate", "version"]);
  for (const [k, v] of Object.entries(GLOSSARY)) clean(v, k);
});

// ------------------------------------------------------------ Technical view
const REBOOK_PASSENGER = `
MATCH (f:Flight {id:$flight})
WHERE f.seats_free > 0
  AND ($enforce = false OR (f.ctx_seq <= $base_seq AND f.status <> 'cancelled'))
MATCH (c:Counter {id:'ctx'}) SET c.seq = c.seq + 1
WITH f, c.seq AS seq
RETURN DISTINCT seq
`;
const HOLD_FLIGHT = `
MATCH (f:Flight {id:$flight}) WHERE $enforce = false OR f.ctx_seq <= $base_seq
MATCH (c:Counter {id:'ctx'}) SET c.seq = c.seq + 1
RETURN DISTINCT seq
`;

test("guardLine for Sam", () => {
  const g = guardLine({ base_seq: 3, ctx_seq: 5, kind: "rebook_passenger", result: "rejected", error: "stale_write", mode: "shared" }, REBOOK_PASSENGER);
  assert.ok(g.clause.includes("f.ctx_seq <= $base_seq"), g.clause);
  assert.ok(g.clause.startsWith("WHERE "), g.clause);
  assert.ok(!g.clause.includes("MATCH"), "the clause stops before the next MATCH");
  assert.equal(g.values, "5 <= 3");
  assert.equal(g.result, "false");
});

test("guardLine in baseline", () => {
  const e = { type: "Decision", result: "accepted", conflict: true, mode: "baseline", kind: "rebook_passenger", base_seq: 3, ctx_seq: 5 };
  const g = guardLine(e, REBOOK_PASSENGER);
  assert.equal(g.result, "guard off");
  assert.equal(g.values, "5 <= 3");
});

test("guardLine takes the clause from the statement it is given", () => {
  const g = guardLine({ base_seq: 5, ctx_seq: 5, mode: "shared", kind: "hold_flight" }, HOLD_FLIGHT);
  assert.equal(g.clause, "WHERE $enforce = false OR f.ctx_seq <= $base_seq");
  assert.equal(g.result, "true", "a shared-mode write based on the latest version passes the guard");
});

test("guardLine falls back to the whole WHERE clause and never throws", () => {
  const other = "MATCH (f:Flight)\nWHERE f.version <= $seen\nRETURN f";
  assert.equal(guardLine({ base_seq: 3, ctx_seq: 5 }, other).clause, "WHERE f.version <= $seen");
  for (const bad of [undefined, null, "", "MATCH (n) RETURN n", 42]) {
    const g = guardLine({ base_seq: 3, ctx_seq: 5 }, bad);
    assert.equal(g.clause, "");
    assert.equal(g.values, "5 <= 3");
  }
  assert.equal(guardLine(undefined, HOLD_FLIGHT).values, "");
});

test("guardLine cuts the clause from one-line Cypher", () => {
  const one = "MATCH (f:Flight {id:$flight}) WHERE $enforce = false OR f.ctx_seq <= $base_seq MATCH (c:Counter {id:'ctx'}) SET c.seq = c.seq + 1 RETURN seq";
  const g = guardLine({ base_seq: 3, ctx_seq: 5, mode: "shared" }, one);
  assert.equal(g.clause, "WHERE $enforce = false OR f.ctx_seq <= $base_seq");
  assert.equal(g.result, "false");
});

test("guardLine cuts the clause from lowercase Cypher", () => {
  const lower = "match (f:Flight {id:$flight})\nwhere $enforce = false or f.ctx_seq <= $base_seq\nmatch (c:Counter {id:'ctx'}) set c.seq = c.seq + 1\nreturn seq";
  assert.equal(guardLine({ base_seq: 3, ctx_seq: 5 }, lower).clause, "where $enforce = false or f.ctx_seq <= $base_seq");
  const oneLower = "match (f:Flight) where f.ctx_seq <= $base_seq with f return f";
  assert.equal(guardLine({ base_seq: 3, ctx_seq: 5 }, oneLower).clause, "where f.ctx_seq <= $base_seq");
});

test("guardLine gives no result when a version is missing", () => {
  for (const e of [{}, { base_seq: 3 }, { ctx_seq: 5 }, { ctx_seq: 5, base_seq: null, mode: "baseline" }, undefined]) {
    const g = guardLine(e, HOLD_FLIGHT);
    assert.equal(g.values, "");
    assert.equal(g.result, "");
    assert.equal(g.clause, "WHERE $enforce = false OR f.ctx_seq <= $base_seq", "the clause still shows");
  }
});

test("readChip names the read, its version and its row count", () => {
  const r = { type: "Read", tool: "run_query", query: "alternatives", args: { passenger_id: "P9" }, read_at_seq: 3, rows: 1 };
  assert.equal(readChip(r), "read v3 · alternatives(P9) · 1 row");
  assert.equal(readChip({ ...r, query: "missed_connections", args: {}, rows: 2 }), "read v3 · missed_connections · 2 rows");
  assert.equal(readChip({ type: "Read", tool: "get_context", query: null, args: { flight_id: "F56" }, read_at_seq: 5, rows: 4 }), "read v5 · get_context(F56) · 4 rows");
  assert.equal(readChip({ tool: "changes_since", args: { since_seq: 0 }, read_at_seq: 0, rows: 0 }), "read v0 · changes_since(0) · 0 rows");
  assert.doesNotMatch(readChip({}), /undefined|null|NaN|[—–]/);
});

test("the How it works strip is three steps with no dashes", () => {
  assert.equal(HOW_IT_WORKS.length, 3);
  for (const t of HOW_IT_WORKS) assert.doesNotMatch(t, /[—–]/);
});

test("techReason explains rejections that are not about versions", () => {
  assert.match(techReason({ error: "flight_unavailable", flight: "F56", flight_status: "cancelled" }), /F56 is cancelled/);
  assert.match(techReason({ error: "not_an_alternative", flight: "F78", passenger: "P9" }), /F78/);
  assert.match(techReason({ error: "no_evidence", unknown: ["K99"] }), /K99/);
  for (const e of [{}, { error: "weird" }, { error: "not_found" }, { error: "epoch_changed" }]) {
    assert.doesNotMatch(techReason(e), /undefined|null|NaN|[—–]/);
  }
});

test("readCaption ties a read to the refused write only when it is about the same passenger", () => {
  const f = FILES.shared;
  const i = f.events.findIndex((e) => e.result === "rejected" && e.error === "stale_write");
  const reads = f.events.slice(0, i).filter((e) => e.type === "Read" && e.by === "passenger" && e.read_at_seq === f.events[i].base_seq);
  assert.ok(reads.length, "the passenger desk read at the version its refused write was based on");
  for (const r of reads) {
    const t = readCaption(r, f.events.slice(f.events.indexOf(r) + 1));
    assert.doesNotMatch(t, /[—–]|undefined|null/);
    const forSam = !r.args || !r.args.passenger_id || r.args.passenger_id === f.events[i].passenger;
    assert.equal(/can't know F56 will change/.test(t), forSam, t);
  }
});

test("whyTarget: Why? stays open only while its decision is on screen", () => {
  const f = FILES.shared;
  const i = f.events.findIndex((e) => e.type === "Decision" && e.result === "accepted" && e.passenger === "P1");
  const id = f.events[i].id;
  assert.equal(whyTarget(replayTo(f, i + 1), id).passenger, "P1", "at the rebook step the decision is there");
  assert.equal(whyTarget(replayTo(f, f.events.length), id).id, id, "and stays there afterwards");
  assert.equal(whyTarget(replayTo(f, i), id), null, "one step back, it has not happened yet");
  const stale = f.events.find((e) => e.result === "rejected");
  assert.equal(whyTarget(replayTo(f, f.events.length), stale.id), null, "a refused write has no Why?");
  for (const bad of [undefined, null, {}]) assert.equal(whyTarget(bad, id), null);
  assert.equal(whyTarget(replayTo(f, f.events.length), null), null);
});
