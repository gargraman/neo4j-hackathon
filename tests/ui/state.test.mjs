import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initialState, applyEvent, readBands, replayTo } from "../../ui/state.js";

// The committed recordings of real live runs (scripts/rehearse.py --record), as the console replays them.
const recording = (mode) => JSON.parse(readFileSync(new URL(`../../ui/replay-${mode}.json`, import.meta.url), "utf8"));
const SHARED_FILE = recording("shared");
const BASELINE_FILE = recording("baseline");

const FLIGHTS = [
  { id: "F12", origin: "AAA", dest: "BBB", status: "delayed", delay_min: 0, seats_free: 10, ctx_seq: 0 },
  { id: "F56", origin: "BBB", dest: "CCC", status: "scheduled", delay_min: 0, seats_free: 4, ctx_seq: 0 },
  { id: "F34", origin: "BBB", dest: "CCC", status: "scheduled", delay_min: 0, seats_free: 9, ctx_seq: 0 },
];
const base = { epoch: 1, mode: "shared", ts: "2026-01-01T10:00:00+00:00" };
const fact = (id, seq, by, flight, extra = {}) => ({
  ...base, type: "Fact", result: "accepted", id, seq, kind: "delay", by, flight, text: `${id} text`, ...extra,
});
const decision = (id, seq, by, kind, flight, extra = {}) => ({
  ...base, type: "Decision", result: "accepted", id, seq, kind, by, flight, text: `${id} text`, ...extra,
});
const fold = (s, events) => events.reduce(applyEvent, s);
const storyEvents = () => [
  fact("K1", 1, "operator", "F12", { flights_changed: [{ ...FLIGHTS[0], status: "delayed", delay_min: 90, ctx_seq: 1 }] }),
  fact("K2", 2, "aircraft", "F34"),
  fact("K3", 3, "aircraft", "F56"),
  fact("K4", 4, "crew", "F56", { kind: "crew_timeout" }),
  decision("D1", 5, "crew", "cancel_flight", "F56", {
    flights_changed: [{ ...FLIGHTS[1], status: "cancelled", ctx_seq: 5 }],
  }),
];
const stale = {
  ...base, type: "Decision", result: "rejected", id: "D2", kind: "rebook_passenger", by: "passenger",
  flight: "F56", passenger: "P9", error: "stale_write", base_seq: 3, ctx_seq: 5, enforced_by: "relate",
  flight_id: "F56", retryable: true,
};

test("initialState keys flights by id and starts empty", () => {
  const s = initialState("shared", FLIGHTS);
  assert.equal(s.mode, "shared");
  assert.equal(s.epoch, null);
  assert.equal(s.replay, false);
  assert.deepEqual(Object.keys(s.flights), ["F12", "F56", "F34"]);
  assert.deepEqual(s.events, []);
  assert.deepEqual(s.reads, []);
  assert.deepEqual(s.counters, { version: 0, accepted: 0, reads: 0, queries: 0, blocked: 0, conflicts: 0 });
  assert.deepEqual(Object.keys(s.beats), ["delay", "cascade", "crewLimit", "blocked", "rebooked"]);
  assert.ok(Object.values(s.beats).every((b) => !b));
});

test("applyEvent folds flights_changed into flights", () => {
  const s0 = initialState("shared", FLIGHTS);
  const s1 = applyEvent(s0, decision("D1", 5, "crew", "cancel_flight", "F56", {
    flights_changed: [{ id: "F56", status: "cancelled", ctx_seq: 5 }],
  }));
  assert.equal(s1.flights.F56.status, "cancelled");
  assert.equal(s1.flights.F56.ctx_seq, 5);
  assert.equal(s0.flights.F56.status, "scheduled", "input state is not mutated");
  assert.equal(s1.flights.F12, s0.flights.F12, "untouched flights are shared, not cloned");
});

test("applyEvent returns a new top-level object and does not mutate its input", () => {
  const s0 = initialState("shared", FLIGHTS);
  const s1 = applyEvent(s0, fact("K1", 1, "operator", "F12"));
  assert.notEqual(s1, s0);
  assert.notEqual(s1.events, s0.events);
  assert.equal(s0.events.length, 0);
  assert.equal(s1.events.length, 1);
});

test("Read events go to reads, not events", () => {
  const s = applyEvent(initialState("shared", FLIGHTS), {
    ...base, type: "Read", result: "read", tool: "get_context", by: "crew", read_at_seq: 3,
    query: null, args: { flight_id: "F56" }, rows: 2,
  });
  assert.equal(s.events.length, 0);
  assert.equal(s.reads.length, 1);
  assert.equal(s.counters.reads, 1);
  assert.equal(s.counters.queries, 0);
});

test("run_query reads also count as queries", () => {
  const read = (tool) => ({ ...base, type: "Read", result: "read", tool, by: "crew", read_at_seq: 3, query: "cascade", args: {}, rows: 1 });
  const s = fold(initialState("shared", FLIGHTS), [read("run_query"), read("changes_since"), read("run_query")]);
  assert.equal(s.counters.reads, 3);
  assert.equal(s.counters.queries, 2);
  assert.equal(s.reads.length, 3);
});

test("counters: version is the max seq, accepted counts accepted writes, conflicts count conflicting decisions", () => {
  const s = fold(initialState("baseline", FLIGHTS), [
    ...storyEvents().map((e) => ({ ...e, mode: "baseline" })),
    { ...decision("D2", 6, "passenger", "rebook_passenger", "F56", { passenger: "P9", conflict: true }), mode: "baseline" },
  ]);
  assert.equal(s.counters.version, 6);
  assert.equal(s.counters.accepted, 6);
  assert.equal(s.counters.conflicts, 1);
  assert.equal(s.counters.blocked, 0);
});

test("stale rejection lights the blocked beat", () => {
  const s = fold(initialState("shared", FLIGHTS), [...storyEvents(), stale]);
  assert.ok(s.beats.blocked);
  assert.equal(s.beats.blocked.id, "D2");
  assert.equal(s.counters.blocked, 1);
  assert.equal(s.counters.accepted, 5);
  assert.equal(s.counters.version, 5, "a rejection has no seq and does not move the version");
  assert.equal(s.events.length, 6);
});

test("a rejection that is not stale does not count as blocked", () => {
  const other = { ...stale, error: "flight_unavailable", enforced_by: undefined, base_seq: undefined, ctx_seq: undefined };
  const s = applyEvent(initialState("shared", FLIGHTS), other);
  assert.equal(s.counters.blocked, 0);
  assert.equal(s.beats.blocked, null);
});

test("story beats light up from the shared run", () => {
  const s = fold(initialState("shared", FLIGHTS), storyEvents());
  assert.equal(s.beats.delay.id, "K1");
  assert.deepEqual(s.beats.cascade.map((e) => e.id), ["K2", "K3"]);
  assert.equal(s.beats.crewLimit.id, "D1");
  assert.equal(s.beats.blocked, null);
  assert.equal(s.beats.rebooked, null);
  const s2 = fold(s, [stale, decision("D3", 7, "passenger", "rebook_passenger", "F34", { passenger: "P1" })]);
  assert.equal(s2.beats.blocked.id, "D2");
  assert.equal(s2.beats.rebooked.id, "D3");
});

test("in a baseline run the blocked beat is the conflicting decision", () => {
  const events = [
    ...storyEvents(),
    decision("D2", 6, "passenger", "rebook_passenger", "F56", { passenger: "P9", conflict: true }),
  ].map((e) => ({ ...e, mode: "baseline" }));
  const s = fold(initialState("baseline", FLIGHTS), events);
  assert.equal(s.beats.blocked.id, "D2");
  assert.equal(s.beats.blocked.conflict, true);
});

test("a conflicting rebook of Olivia does not light the rebooked beat", () => {
  const s = applyEvent(initialState("shared", FLIGHTS),
    decision("D3", 7, "passenger", "rebook_passenger", "F34", { passenger: "P1", conflict: true }));
  assert.equal(s.beats.rebooked, null);
});

test("events from another epoch are ignored once the epoch is known", () => {
  const s0 = applyEvent(initialState("shared", FLIGHTS), fact("K1", 1, "operator", "F12"));
  assert.equal(s0.epoch, 1);
  const s1 = applyEvent(s0, { ...fact("K9", 9, "aircraft", "F34"), epoch: 7 });
  assert.equal(s1.events.length, 1);
  assert.equal(s1.counters.version, 1);
});

test("Admin mode event switches mode without touching the run", () => {
  const s0 = applyEvent(initialState("shared", FLIGHTS), fact("K1", 1, "operator", "F12"));
  const s1 = applyEvent(s0, { type: "Admin", result: "mode", epoch: 1, mode: "baseline", ts: base.ts });
  assert.equal(s1.mode, "baseline");
  assert.equal(s1.events.length, 1);
});

test("Admin reset clears the run", () => {
  const s0 = fold(initialState("shared", FLIGHTS), [...storyEvents(), stale,
    { ...base, type: "Read", result: "read", tool: "run_query", by: "crew", read_at_seq: 3, query: "cascade", args: {}, rows: 1 }]);
  assert.ok(s0.events.length > 0 && s0.reads.length > 0);
  const s1 = applyEvent(s0, { type: "Admin", result: "reset", epoch: 2, mode: "shared", ts: base.ts });
  assert.equal(s1.epoch, 2);
  assert.deepEqual(s1.events, []);
  assert.deepEqual(s1.reads, []);
  assert.deepEqual(s1.counters, { version: 0, accepted: 0, reads: 0, queries: 0, blocked: 0, conflicts: 0 });
  assert.ok(Object.values(s1.beats).every((b) => !b));
  // Events of the new epoch are accepted, those of the old one are not.
  const s2 = applyEvent(s1, { ...fact("K1", 1, "operator", "F12"), epoch: 2 });
  assert.equal(s2.events.length, 1);
  const s3 = applyEvent(s2, fact("K7", 7, "aircraft", "F34"));
  assert.equal(s3.events.length, 1);
});

test("a Board event replaces flights and leaves the run alone", () => {
  const s0 = fold(initialState("shared", FLIGHTS), storyEvents());
  const rows = [{ ...FLIGHTS[0], status: "scheduled", ctx_seq: 0 }, { ...FLIGHTS[1], ctx_seq: 0 }];
  const s1 = applyEvent(s0, { type: "Board", flights: rows, read_at_seq: 5 });
  assert.deepEqual(Object.keys(s1.flights), ["F12", "F56"]);
  assert.equal(s1.flights.F12.status, "scheduled");
  assert.notEqual(s1, s0);
  assert.equal(s1.events, s0.events);
  assert.equal(s1.reads, s0.reads);
  assert.equal(s1.counters, s0.counters);
  assert.equal(s1.beats, s0.beats);
  assert.equal(s1.epoch, s0.epoch);
});

test("a stale Board does not roll a flight back to an older ctx_seq", () => {
  const s0 = fold(initialState("shared", FLIGHTS), storyEvents());  // version 5, F56 cancelled at ctx_seq 5
  const old = [{ ...FLIGHTS[1], status: "scheduled", ctx_seq: 2 }, { ...FLIGHTS[2], status: "scheduled", ctx_seq: 0 }];
  const s1 = applyEvent(s0, { type: "Board", flights: old, read_at_seq: 3 });
  assert.equal(s1.flights.F56.status, "cancelled");
  assert.equal(s1.flights.F56.ctx_seq, 5);
  assert.equal(s1.flights.F34.ctx_seq, 0, "rows the run has not moved past still take the incoming value");
});

test("a current Board wins even when its ctx_seq is lower, as after a reset", () => {
  const s0 = fold(initialState("shared", FLIGHTS), storyEvents());
  const s1 = applyEvent(s0, { type: "Admin", result: "reset", epoch: 2, mode: "shared", ts: base.ts });
  const s2 = applyEvent(s1, { type: "Board", flights: FLIGHTS, read_at_seq: 0 });
  assert.equal(s2.flights.F56.status, "scheduled");
  assert.equal(s2.flights.F56.ctx_seq, 0);
});

test("reset race: a new run's write before the post-reset Board does not keep the old run's rows", () => {
  const s0 = fold(initialState("shared", FLIGHTS), storyEvents());  // F56 cancelled at ctx_seq 5
  const s1 = applyEvent(s0, { type: "Admin", result: "reset", epoch: 2, mode: "shared", ts: base.ts });
  // K1 of the new run lands before /flights answers; the board was read before K1 (read_at_seq 0).
  const k1 = { ...fact("K1", 1, "operator", "F12", { flights_changed: [{ ...FLIGHTS[0], delay_min: 90, ctx_seq: 1 }] }), epoch: 2 };
  const s2 = applyEvent(s1, k1);
  const s3 = applyEvent(s2, { type: "Board", flights: FLIGHTS, read_at_seq: 0 });
  assert.equal(s3.flights.F56.status, "scheduled", "the previous run's cancellation is gone");
  assert.equal(s3.flights.F56.ctx_seq, 0);
  assert.equal(s3.flights.F12.delay_min, 90, "the new run's own write survives the older read");
  assert.equal(s3.flights.F12.ctx_seq, 1);
  // Once the board is reseeded, an older read in the same run is guarded as before.
  const d1 = { ...decision("D1", 2, "crew", "cancel_flight", "F56", { flights_changed: [{ ...FLIGHTS[1], status: "cancelled", ctx_seq: 2 }] }), epoch: 2 };
  const s4 = applyEvent(applyEvent(s3, d1), { type: "Board", flights: FLIGHTS, read_at_seq: 1 });
  assert.equal(s4.flights.F56.status, "cancelled");
});

test("the module exports exactly initialState, applyEvent, readBands and replayTo", async () => {
  const mod = await import("../../ui/state.js");
  assert.deepEqual(Object.keys(mod).sort(), ["applyEvent", "initialState", "readBands", "replayTo"]);
});

// ---------------------------------------------------------------- replay
const tag = (e) => ({ ...e, replay: true });
const foldReplay = (f, k) => f.events.slice(0, k).map(tag).reduce(applyEvent, { ...initialState(f.mode, f.flights), replay: true });

test("replayTo is deterministic and steps back", () => {
  for (const f of [SHARED_FILE, BASELINE_FILE]) {
    for (let k = 1; k <= f.events.length; k++) {
      const s = replayTo(f, k);
      assert.deepEqual(s, foldReplay(f, k), `${f.mode} step ${k}`);
      assert.equal(s.replay, true);
      assert.deepEqual(replayTo(f, k), s, "same input, same state");
      // Back: k-1 after k is a fresh fold of k-1, whatever came before.
      assert.deepEqual(replayTo(f, k - 1), foldReplay(f, k - 1), `${f.mode} back to ${k - 1}`);
    }
    assert.deepEqual(replayTo(f, 0).events, []);
    assert.equal(replayTo(f, 0).replay, true);
    assert.equal(replayTo(f, 999).events.length, replayTo(f, f.events.length).events.length, "n is clamped");
  }
});

test("replayTo does not mutate the recording", () => {
  const before = JSON.stringify(SHARED_FILE);
  replayTo(SHARED_FILE, SHARED_FILE.events.length);
  assert.equal(JSON.stringify(SHARED_FILE), before);
});

test("replay ignores live events", () => {
  const s = replayTo(SHARED_FILE, 4);
  const liveK1 = { ...base, epoch: s.epoch, type: "Fact", result: "accepted", id: "K1", seq: 1, kind: "delay", by: "operator", flight: "F12", text: "x" };
  assert.equal(applyEvent(s, liveK1), s, "an untagged live write leaves the state unchanged");
  assert.equal(applyEvent(s, { type: "Admin", result: "reset", epoch: 99, mode: "baseline" }), s, "a live reset does too");
  assert.equal(applyEvent(s, { type: "Read", by: "crew", read_at_seq: 1, tool: "run_query" }), s);
  assert.notEqual(applyEvent(s, tag(SHARED_FILE.events[4])), s, "a tagged replay event still applies");
});

test("the shared recording ends with Sam blocked by Relate, the baseline one with a conflict", () => {
  const sh = replayTo(SHARED_FILE, SHARED_FILE.events.length);
  assert.equal(sh.beats.blocked.passenger, "P9");
  assert.equal(sh.beats.blocked.enforced_by, "relate");
  assert.equal(sh.counters.blocked, 1);
  assert.equal(sh.beats.rebooked.passenger, "P1");
  const bl = replayTo(BASELINE_FILE, BASELINE_FILE.events.length);
  assert.equal(bl.beats.blocked.passenger, "P9");
  assert.equal(bl.beats.blocked.conflict, true);
  assert.equal(bl.counters.conflicts, 1);
  assert.equal(bl.counters.blocked, 0);
});

const read = (by, at, query, args = {}, rows = 1) => ({
  ...base, type: "Read", result: "read", tool: query ? "run_query" : "changes_since", by, read_at_seq: at,
  query: query || null, args, rows,
});

test("readBands places Sam's read before D1", () => {
  const ev = storyEvents();
  const s = fold(initialState("shared", FLIGHTS), [
    ...ev.slice(0, 3),
    read("passenger", 3, "missed_connections", {}, 2),
    read("passenger", 3, "alternatives", { passenger_id: "P9" }, 1),
    read("crew", 3, "crews_over_limit", {}, 1),
    ...ev.slice(3),
  ]);
  const bands = readBands(s);
  assert.equal(bands.passenger[3].length, 2);
  assert.deepEqual(bands.passenger[3].map((r) => r.query), ["missed_connections", "alternatives"], "arrival order kept");
  assert.equal(bands.passenger[5], undefined, "no band 5 entry for passenger");
  assert.equal(bands.crew[3].length, 1);
  assert.deepEqual(readBands(initialState("shared", FLIGHTS)), {});
});

test("readBands is pure and ignores reads without a version", () => {
  const s = fold(initialState("shared", FLIGHTS), [read("aircraft", 0, "cascade", { flight_id: "F12" })]);
  const odd = { ...s, reads: [...s.reads, { type: "Read", by: "crew", read_at_seq: null }] };
  const frozen = JSON.stringify(odd);
  const bands = readBands(odd);
  assert.equal(bands.aircraft[0].length, 1);
  assert.equal(bands.crew, undefined);
  assert.equal(JSON.stringify(odd), frozen);
});
