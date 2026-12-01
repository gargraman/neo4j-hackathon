// Ops Room console state: a pure reducer over the context service's event stream.
// No DOM, no network, no clock. app.js feeds it live events; replay and tests feed it recorded ones.
//
// The module exports initialState, applyEvent, readBands (a pure view of s.reads for the Technical timeline)
// and replayTo (the state after the first n events of a recorded run).
//
// State = { mode, epoch, events, reads, flights, counters, beats, replay, sinceReset }
//   events    accepted and rejected writes of the current run, in store order (Admin and Read excluded)
//   reads     the reads the model chose to make (Read events)
//   flights   the board, keyed by flight id, kept current by flights_changed on each accepted write
//   counters  { version, accepted, reads, queries, blocked, conflicts }, all derived from events
//   beats     the five story beats: the event that lit each one, or null
//   replay    true when the events come from a recording rather than the live service
//   sinceReset  after a reset and until the next Board: the flight ids the new run has written, else null

const NO_BEATS = { delay: null, cascade: null, crewLimit: null, blocked: null, rebooked: null };
const ZERO_COUNTERS = { version: 0, accepted: 0, reads: 0, queries: 0, blocked: 0, conflicts: 0 };

const byId = (rows) => Object.fromEntries((rows || []).map((f) => [f.id, f]));

export function initialState(mode, flights) {
  return {
    mode,
    epoch: null,
    events: [],
    reads: [],
    flights: byId(flights),
    counters: { ...ZERO_COUNTERS },
    beats: { ...NO_BEATS },
    replay: false,
    sinceReset: null,
  };
}

// The mode a run actually ran in is stamped on its events; s.mode only says what the next run will use.
function runMode(s) {
  const last = s.events[s.events.length - 1];
  return (last && last.mode) || s.mode;
}

// The five beats of the scenario. The rules are the ones the console always used.
function deriveBeats(s) {
  const ev = s.events;
  if (!ev.length) return { ...NO_BEATS };
  const acc = ev.filter((e) => e.result === "accepted");
  const casc = acc.filter((e) => e.type === "Fact" && e.kind === "delay" && e.by === "aircraft");
  const stale = ev.find((e) => e.result === "rejected" && e.error === "stale_write");
  const conflict = acc.find((e) => e.conflict);
  return {
    delay: acc.find((e) => e.type === "Fact" && e.kind === "delay" && e.by === "operator") || null,
    cascade: casc.length ? casc : null,
    crewLimit: acc.find((e) => e.kind === "cancel_flight") || null,
    // Beat 4 is the guard's catch in a shared run, and the unguarded conflict in a baseline run.
    blocked: (runMode(s) === "shared" ? stale : conflict) || null,
    rebooked: acc.find((e) => e.kind === "rebook_passenger" && !e.conflict && e.passenger === "P1") || null,
  };
}

// Events the reducer understands, besides the service's own Fact, Decision, Read and Admin:
//   { type: "Board", flights, read_at_seq }  a /flights read. Replaces the board, nothing else.
//   If the read is older than writes already applied, a row the run has moved past is kept.
//   After a reset, only rows the new run wrote count as moved past: the rest are the old run's.
//   While s.replay is true, only events tagged replay: true apply. Anything from the live stream is ignored.
export function applyEvent(s, e) {
  if (s.replay && e.replay !== true) return s;
  if (e.type === "Board") {
    const flights = byId(e.flights);
    if (e.read_at_seq < s.counters.version) {
      for (const [id, cur] of Object.entries(s.flights)) {
        const ours = !s.sinceReset || s.sinceReset[id];
        if (ours && flights[id] && cur.ctx_seq > flights[id].ctx_seq) flights[id] = cur;
      }
    }
    return { ...s, flights, sinceReset: null };
  }

  if (e.type === "Admin") {
    const next = { ...s, epoch: s.epoch === null ? (e.epoch ?? null) : s.epoch, mode: e.mode || s.mode };
    if (e.result !== "reset") return next;
    // A reset wipes the run. The board is the service's to restore: the live layer re-seeds it from /flights.
    return { ...next, epoch: e.epoch ?? next.epoch, events: [], reads: [], counters: { ...ZERO_COUNTERS }, beats: { ...NO_BEATS }, sinceReset: {} };
  }

  const epoch = s.epoch === null ? (e.epoch ?? null) : s.epoch;
  if (e.epoch !== undefined && e.epoch !== epoch) return { ...s, epoch };

  if (e.type === "Read") {
    const counters = { ...s.counters, reads: s.counters.reads + 1 };
    if (e.tool === "run_query") counters.queries += 1;
    return { ...s, epoch, reads: [...s.reads, e], counters };
  }

  const counters = { ...s.counters };
  if (typeof e.seq === "number" && e.seq > counters.version) counters.version = e.seq;
  if (e.result === "accepted") {
    counters.accepted += 1;
    if (e.conflict) counters.conflicts += 1;
  } else if (e.result === "rejected" && e.error === "stale_write") {
    counters.blocked += 1;
  }

  let flights = s.flights, sinceReset = s.sinceReset;
  if (e.flights_changed && e.flights_changed.length) {
    flights = { ...flights };
    if (sinceReset) sinceReset = { ...sinceReset };
    for (const row of e.flights_changed) {
      flights[row.id] = row;
      if (sinceReset) sinceReset[row.id] = true;
    }
  }

  const next = { ...s, epoch, events: [...s.events, e], flights, counters, sinceReset };
  next.beats = deriveBeats(next);
  return next;
}

// The reads grouped by agent, then by the graph version they saw: { passenger: { 3: [Read, Read] } }.
// A read at version N belongs between timeline row N and row N+1. Arrival order is kept within a band.
export function readBands(s) {
  const bands = {};
  for (const r of (s && s.reads) || []) {
    if (!r || typeof r.by !== "string" || !Number.isInteger(r.read_at_seq)) continue;
    const agent = (bands[r.by] ||= {});
    (agent[r.read_at_seq] ||= []).push(r);
  }
  return bands;
}

// A recorded run, as served at GET /replay/{mode}: { mode, recorded_at, model, flights, events, why }.
// The state after its first n events, folded from the board the run started on. Stepping back is a fresh fold.
// Events are tagged replay: true on the way in; an event already tagged is used as is.
export function replayTo(file, n) {
  const f = file || {};
  const events = Array.isArray(f.events) ? f.events : [];
  const k = Math.max(0, Math.min(events.length, Number.isInteger(n) ? n : 0));
  let s = { ...initialState(f.mode || "shared", f.flights), replay: true };
  for (let i = 0; i < k; i++) {
    const e = events[i];
    s = applyEvent(s, e.replay === true ? e : { ...e, replay: true });
  }
  return s;
}
