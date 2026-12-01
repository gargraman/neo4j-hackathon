// Story view copy: every sentence a non-expert reads. Pure functions, no DOM.
// Rules: no ids (K1, D1, C7, N101) or unexplained acronyms, no em or en dashes, sentences under
// about 20 words, and each agent keeps one name everywhere. Story names a flight the way people say it
// ("the 2:30 pm to Seattle"); Technical keeps the ids (F56). Every function returns a non-empty string for
// any input, known or not.

export const AGENTS = {
  operator: { name: "Operator", job: "Reports the first delay" },
  aircraft: { name: "Aircraft planner", job: "Works out which later flights the same plane is late for" },
  crew: { name: "Crew scheduler", job: "Checks crews don't work past their legal hours" },
  passenger: { name: "Passenger desk", job: "Finds new flights for people who miss a connection" },
};

// From seed/seed.py: PASSENGERS and AIRPORTS.
// Each name starts like the city the person is booked to: Olivia to Oakland, Sam to Seattle.
export const PEOPLE = { P1: "Olivia", P9: "Sam" };
export const CITIES = { ORD: "Chicago", DEN: "Denver", SFO: "San Francisco", OAK: "Oakland", SEA: "Seattle" };
// From seed/seed.py: FLIGHTS (scheduled departure, destination). tests/test_ui_assets.py keeps them in sync.
export const FLIGHTS = {
  F12: { dep: "08:00", dest: "DEN" }, F34: { dep: "11:15", dest: "SFO" }, F56: { dep: "14:30", dest: "SEA" },
  F78: { dep: "15:00", dest: "SFO" }, F90: { dep: "12:15", dest: "OAK" }, F60: { dep: "14:15", dest: "SEA" },
};

// "the 2:30 pm to Seattle" for a seeded flight id. Anything else comes back as given, or "a flight".
export function flightName(id) {
  const t = flightTime(id);
  return FLIGHTS[typeof id === "string" ? id.trim() : ""] ? `the ${t} to ${CITIES[FLIGHTS[id.trim()].dest] || FLIGHTS[id.trim()].dest}` : t;
}

// The short form for tight spaces (board cell, story beats): "2:30 pm". Same fallbacks as flightName.
export function flightTime(id) {
  const f = typeof id === "string" ? FLIGHTS[id.trim()] : null;
  if (!f) return typeof id === "string" && id.trim() ? id.trim() : "a flight";
  const [h, m] = f.dep.split(":").map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
}
// Straight-line distance between airports, from the seeded coordinates (doc revision notes: SFO to OAK is 17 km).
const KM = { "SFO|OAK": 17, "OAK|SFO": 17 };

export const GLOSSARY = {
  connection: "A connection is the next flight a passenger catches, so a late first flight can make them miss it.",
  duty_limit: "The crew duty limit is the most minutes a crew may legally work in one day.",
  relate: "Relate is the shared database where the agents post what they know and read each other's news.",
  rebook: "To rebook is to move a passenger onto a different flight when their planned one no longer works.",
  version: "The version is a number in the shared graph that goes up by one with every saved change.",
  fact: "A fact is something an agent reports to the shared graph, like a delay or a missed connection.",
  decision: "A decision is an action an agent records in the shared graph, like cancelling or rebooking.",
  based_on: "Based on lists the facts a decision cites, so anyone can trace why it was made.",
  outdated_write: "An outdated write is based on a version older than the flight's latest change, so Relate refuses it.",
};

// Technical view labels (ids and versions are fine there).
export const HOW_IT_WORKS = [
  "① Agents never message each other",
  "② They read the graph and note its version",
  "③ Every write says which version it saw. If the flight changed since, Relate rejects it.",
];

// ------------------------------------------------------------------ helpers
const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
const str = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);
const agentKnown = (by) => Object.prototype.hasOwnProperty.call(AGENTS, by);
// "the passenger desk" mid-sentence, "The passenger desk" at the start of one.
const who = (by) => (agentKnown(by) ? `the ${AGENTS[by].name.toLowerCase()}` : "an agent");
const Who = (by) => cap(who(by));
const flightOf = (e) => str(e.flight) || str(e.flight_id) || "a flight";
// What Story calls a flight: flightOf stays the id, because state and lookups are keyed on it.
const nameOf = (e) => flightName(flightOf(e));
const isFlight = (f) => /^F\d+$/.test(f);
const city = (code) => CITIES[code] || null;
const list = (xs) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const minutesIn = (text) => { const m = /(\d+)\s*min/.exec(text || ""); return m ? Number(m[1]) : null; };
const minutesOf = (e) => (Number.isFinite(e.minutes) && e.minutes > 0 ? e.minutes : minutesIn(e.text));

function personOf(e) {
  const pid = str(e.passenger) || str(e.passenger_id);
  if (pid && PEOPLE[pid]) return PEOPLE[pid];
  const named = Object.values(PEOPLE).find((n) => new RegExp(`\\b${n}\\b`).test(e.text || e.action || ""));
  return named || null;
}

// The run so far, as far as a state is given. Narration never needs one, but it reads better with it.
function ctx(s) {
  const events = s && Array.isArray(s.events) ? s.events : [];
  const flights = (s && s.flights) || {};
  const accepted = events.filter((x) => x && x.result === "accepted");
  return {
    events, flights, accepted,
    // The flight the day's trouble started on: the operator's delay.
    firstDelay: (accepted.find((x) => x.type === "Fact" && x.kind === "delay" && x.by === "operator") || {}).flight,
    // The city a flight leaves from. Its Story name already says where it goes.
    from(f) {
      const r = flights[f];
      return r ? city(r.origin) : null;
    },
    cancelled(f) {
      return (flights[f] && flights[f].status === "cancelled") || accepted.some((x) => x.kind === "cancel_flight" && x.flight === f);
    },
  };
}

// The flights the aircraft planner has called late so far, up to and including e.
function cascadeSoFar(e, c) {
  const upto = typeof e.seq === "number" ? e.seq : Infinity;
  const fl = c.accepted
    .filter((x) => x.type === "Fact" && x.kind === "delay" && x.by === "aircraft" && (x.seq ?? 0) <= upto)
    .map((x) => x.flight).filter(isFlight);
  const own = flightOf(e);
  if (isFlight(own) && !fl.includes(own)) fl.push(own);
  return [...new Set(fl)];
}

// What a decision tried to do, as a verb phrase: "put Sam on the 2:30 pm to Seattle", "cancel the 2:30 pm to Seattle".
function actionOf(e) {
  const f = nameOf(e), p = personOf(e) || "a passenger";
  switch (e.kind) {
    case "rebook_passenger": return `put ${p} on ${f}`;
    case "cancel_flight": return `cancel ${f}`;
    case "hold_flight": return `hold ${f}`;
    default: return `change ${f}`;
  }
}

// These follow actionOf, which already names the flight, so they say "that flight".
function refusalReason(e) {
  switch (e.error) {
    case "flight_unavailable": return "that flight is full or cancelled";
    case "no_evidence": return "it did not point to any known report";
    case "not_found": return "a detail did not match the records";
    case "not_an_alternative": return "that flight does not get them where they need to go in time";
    case "epoch_changed": return "a new run had already started";
    default: return "it did not pass the checks";
  }
}

// After a rebook, the flight the passenger was going to take is the other row in flights_changed.
function rebookCities(e, c) {
  const f = flightOf(e);
  const rows = Array.isArray(e.flights_changed) ? e.flights_changed : [];
  const now = rows.find((r) => r && r.id === f) || c.flights[f];
  const old = rows.find((r) => r && r.id !== f);
  return { to: now ? city(now.dest) : null, was: old ? city(old.dest) : null };
}

function staleCause(e, c) {
  const cause = c.accepted.find((x) => x.seq === e.ctx_seq);
  return cause && cause.kind === "cancel_flight" ? "that flight was cancelled after it last looked" : "that flight changed after it last looked";
}

// What a decision on a cancelled or full flight amounts to, when nothing about it was out of date.
function conflictEffect(e, st) {
  if (e.kind === "hold_flight") return st === "cancelled" ? "Holding it changes nothing." : "Holding it frees no seats.";
  if (e.kind === "rebook_passenger") return `${cap(personOf(e) || "the passenger")} still needs a flight that works.`;
  return "The change makes no difference.";
}

const overBy = (e) => { const m = /by\s+(\d+)\s*min/.exec(e.text || ""); return m ? Number(m[1]) : null; };

// ---------------------------------------------------------------------- COPY
// One row per event pattern: when it applies, the narrator line, and the card. First match wins.
const COPY = [
  {
    key: "operator delay",
    when: (e) => e.type === "Fact" && e.kind === "delay" && e.by === "operator",
    narrate: (e) => { const m = minutesOf(e), f = nameOf(e);
      return `The operator reports ${f} is ${m ? `${m} min late` : "running late"}, so later flights may be hit too.`; },
    card: (e, c) => { const m = minutesOf(e), f = nameOf(e), from = c.from(flightOf(e));
      return { title: `${cap(f)} is ${m ? `${m} min late` : "running late"}`,
        body: `${from ? `It leaves from ${from}. ` : ""}A person on duty reports it, and every later step starts here.` }; },
  },
  {
    key: "aircraft delay (the cascade)",
    when: (e) => e.type === "Fact" && e.kind === "delay" && e.by === "aircraft",
    narrate: (e, c) => { const fl = cascadeSoFar(e, c).map(flightName), f = nameOf(e), from = c.firstDelay;
      if (!from || !fl.length) return `The same plane reaches ${f} late from an earlier flight, so it is late too.`;
      const late = fl.length > 2 ? "All are late too." : fl.length === 2 ? "Both are late too." : "It is late too.";
      return `The plane on ${flightName(from)} flies ${list(fl)} next. ${late}`; },
    card: (e, c) => { const f = nameOf(e), from = c.firstDelay;
      return { title: `${cap(f)} is late too`,
        body: from ? `The same plane flies ${flightName(from)} first, so it reaches this flight late.` : "The same plane reaches it late from an earlier flight." }; },
  },
  {
    key: "other delay",
    when: (e) => e.type === "Fact" && e.kind === "delay",
    narrate: (e) => { const m = minutesOf(e);
      return `${Who(e.by)} reports ${nameOf(e)} is ${m ? `${m} min late` : "running late"}.`; },
    card: (e) => { const m = minutesOf(e);
      return { title: `${cap(nameOf(e))} is ${m ? `${m} min late` : "running late"}`, body: `${Who(e.by)} reported the delay.` }; },
  },
  {
    key: "crew over the duty limit",
    when: (e) => e.type === "Fact" && e.kind === "crew_timeout",
    narrate: (e) => { const o = overBy(e), f = nameOf(e);
      return `${Who(e.by)} finds the crew of ${f} would work ${o ? `${o} min ` : ""}past their legal hours.`; },
    card: (e) => { const o = overBy(e);
      return { title: `Crew hours run out on ${nameOf(e)}`,
        body: `With the delay, the crew would work ${o ? `${o} min ` : ""}past their legal limit.` }; },
  },
  {
    key: "missed connection",
    when: (e) => e.type === "Fact" && e.kind === "missed_connection",
    narrate: (e) => `${Who(e.by)} sees ${personOf(e) || "a passenger"} will miss ${nameOf(e)}.`,
    card: (e) => ({ title: `${cap(personOf(e) || "a passenger")} will miss ${nameOf(e)}`,
      body: "The earlier flight now lands too late to catch it." }),
  },
  {
    key: "note asking a person for help",
    when: (e) => e.type === "Fact" && e.kind === "note" && !!personOf(e),
    narrate: (e) => `${Who(e.by)} can't find ${personOf(e)} another flight, so it asks a person for help.`,
    card: (e) => ({ title: `${personOf(e)} needs a person's help`,
      body: `No flight is left that works for ${personOf(e)}, so ${who(e.by)} asks a person.` }),
  },
  {
    key: "note",
    when: (e) => e.type === "Fact" && e.kind === "note",
    narrate: (e) => `${Who(e.by)} leaves a note for a person about ${nameOf(e)}.`,
    card: (e) => ({ title: "A note for a person", body: `${Who(e.by)} left a note about ${nameOf(e)}.` }),
  },
  {
    key: "any other report",
    when: (e) => e.type === "Fact",
    narrate: (e) => `${Who(e.by)} adds a report about ${nameOf(e)} to the shared graph.`,
    card: (e) => ({ title: `A new report about ${nameOf(e)}`, body: `${Who(e.by)} added it to the shared graph.` }),
  },
  {
    key: "change blocked as out of date",
    when: (e) => e.type === "Decision" && e.result === "rejected" && e.error === "stale_write",
    narrate: (e, c) => `${Who(e.by)} tries to ${actionOf(e)}, but ${staleCause(e, c)}. Its information is out of date, so Relate refuses and nothing is saved.`,
    card: (e, c) => ({ title: "Blocked by Relate: this change was based on old information.",
      body: `${Who(e.by)} tried to ${actionOf(e)}. ${cap(staleCause(e, c))}. Nothing was saved.` }),
  },
  {
    key: "change refused for another reason",
    when: (e) => e.type === "Decision" && e.result === "rejected",
    narrate: (e) => `${Who(e.by)} tries to ${actionOf(e)}, but it is refused because ${refusalReason(e)}. Nothing is saved.`,
    card: (e) => ({ title: "Change refused", body: `${Who(e.by)} tried to ${actionOf(e)}, but ${refusalReason(e)}. Nothing was saved.` }),
  },
  {
    // The service flags these in both modes. Only in baseline did the check let something through.
    key: "change written onto a cancelled or full flight",
    when: (e) => e.type === "Decision" && e.conflict,
    narrate: (e, c) => { const st = c.cancelled(flightOf(e)) ? "cancelled" : "full";
      if (e.mode === "baseline") return `${Who(e.by)} tries to ${actionOf(e)}, but that flight was already ${st}. With the check off, it goes through.`;
      return `${Who(e.by)} chooses to ${actionOf(e)}, but that flight was already ${st}. ${conflictEffect(e, st)}`; },
    card: (e, c) => { const f = nameOf(e), st = c.cancelled(flightOf(e)) ? "cancelled" : "full";
      const title = e.kind === "rebook_passenger" ? `${cap(personOf(e) || "a passenger")} booked onto a ${st} flight`
        : e.kind === "hold_flight" ? `${cap(f)} is held, but it was already ${st}` : `${cap(f)} changed, but it was already ${st}`;
      if (e.mode === "baseline") return { title, body: `${cap(f)} was already ${st}. Relate's check is off, so the change went through anyway.` };
      return { title, body: `${cap(f)} was already ${st}. ${conflictEffect(e, st)}` }; },
  },
  {
    key: "flight cancelled",
    when: (e) => e.type === "Decision" && e.kind === "cancel_flight",
    narrate: (e, c) => { const f = nameOf(e);
      const crew = c.accepted.some((x) => x.kind === "crew_timeout" && x.flight === flightOf(e));
      return crew ? `${Who(e.by)} cancels ${f}, because its crew can't legally fly it.` : `${Who(e.by)} cancels ${f}.`; },
    card: (e, c) => { const f = nameOf(e);
      const crew = c.accepted.some((x) => x.kind === "crew_timeout" && x.flight === flightOf(e));
      return { title: `${cap(f)} is cancelled`,
        body: crew ? `No crew can legally fly it, so ${who(e.by)} cancels it.` : `${Who(e.by)} cancelled it.` }; },
  },
  {
    key: "passenger rebooked",
    when: (e) => e.type === "Decision" && e.kind === "rebook_passenger",
    narrate: (e, c) => { const f = nameOf(e), p = personOf(e) || "a passenger", { to, was } = rebookCities(e, c);
      if (to && was && to !== was) return `${Who(e.by)} moves ${p} to ${f} instead of ${was}.`;
      return `${Who(e.by)} moves ${p} to ${f}.`; },
    card: (e, c) => { const f = nameOf(e), { to, was } = rebookCities(e, c);
      const where = to && was && to !== was ? `It lands in ${to} instead of ${was}.` : to ? `It still lands in ${to}.` : "It still has room.";
      return { title: `${cap(personOf(e) || "a passenger")} moves to ${f}`, body: `The old connection no longer works. ${where}` }; },
  },
  {
    key: "flight held",
    when: (e) => e.type === "Decision" && e.kind === "hold_flight",
    narrate: (e) => `${Who(e.by)} holds ${nameOf(e)} so it waits for people still on their way.`,
    card: (e) => ({ title: `${cap(nameOf(e))} is held`, body: `${Who(e.by)} asked it to wait before leaving.` }),
  },
  {
    key: "any other decision",
    when: (e) => e.type === "Decision",
    narrate: (e) => `${Who(e.by)} records a decision about ${nameOf(e)}.`,
    card: (e) => ({ title: `A decision about ${nameOf(e)}`, body: `${Who(e.by)} recorded it in the shared graph.` }),
  },
  {
    key: "read",
    when: (e) => e.type === "Read",
    narrate: (e) => `${Who(e.by)} reads the latest from the shared graph.`,
    card: (e) => ({ title: "A look at the graph", body: `${Who(e.by)} read the latest from the shared graph.` }),
  },
  {
    key: "reset",
    when: (e) => e.type === "Admin" && e.result === "reset",
    narrate: () => "A new run starts from the morning schedule.",
    card: () => ({ title: "New run", body: "The shared graph is wiped and the board is back to the morning schedule." }),
  },
  {
    key: "mode switch",
    when: (e) => e.type === "Admin",
    // Only a known mode gets a claim. Without one, say that the setting changed and nothing more.
    narrate: (e) => (e.mode === "baseline" ? "The next run turns Relate's check off."
      : e.mode === "shared" ? "The next run keeps Relate's check on." : "The setting for Relate's check changes for the next run."),
    card: (e) => (e.mode === "baseline" ? { title: "Check off", body: "The next run lets changes based on old information through." }
      : e.mode === "shared" ? { title: "Check on", body: "The next run refuses changes based on old information." }
      : { title: "Setting changed", body: "The setting for Relate's check changes for the next run." }),
  },
  {
    key: "board",
    when: (e) => e.type === "Board",
    narrate: () => "The flight board is up to date.",
    card: () => ({ title: "Flight board", body: "The flight board is up to date." }),
  },
  {
    key: "anything else",
    when: () => true,
    narrate: () => "Something changed in the shared graph.",
    card: () => ({ title: "An update", body: "Something changed in the shared graph." }),
  },
];

const rowFor = (e) => COPY.find((r) => r.when(e));
const safe = (t, fallback) => (typeof t === "string" && t.trim() && !/undefined|\bnull\b|NaN/.test(t) ? t : fallback);

// One Story sentence (sometimes two) for the narrator line. s is the state that includes e; optional.
export function narrate(e, s) {
  const ev = e && typeof e === "object" ? e : {};
  return safe(cap(rowFor(ev).narrate(ev, ctx(s))), "Something changed in the shared graph.");
}

// A card in Story view: a human headline and a sentence of why.
export function cardText(e, s) {
  const ev = e && typeof e === "object" ? e : {};
  const c = rowFor(ev).card(ev, ctx(s)) || {};
  return { title: safe(c.title, "An update"), body: safe(c.body, "Something changed in the shared graph.") };
}

// ------------------------------------------------------------------- Why?
// rows come from run_query why: {decided_by, action, fact, because, reported_by}. The console may add the
// fact's own {kind, flight, minutes} from the run; without them the fact text is read for a flight and minutes.
function factPhrase(row, delaysBefore) {
  const text = str(row.because) || "";
  const id = str(row.flight) || (/\bF\d+\b/.exec(text) || [])[0] || null;
  const flight = id ? flightName(id) : null;
  const minutes = Number.isFinite(row.minutes) && row.minutes > 0 ? row.minutes : minutesIn(text);
  const kind = row.kind || (/crew|duty/i.test(text) ? "crew_timeout" : minutes ? "delay" : "note");
  if (kind === "delay" && flight) {
    return delaysBefore ? `${flight} was also late` : `${flight} was ${minutes ? `${minutes} min late` : "late"}`;
  }
  if (kind === "crew_timeout" && flight) return `the crew of ${flight} would work past their legal hours`;
  return flight ? `there was a report about ${flight}` : "there was a report in the graph";
}

export function whyStory(rows, decision) {
  const d = decision && typeof decision === "object" ? decision : {};
  const rs = Array.isArray(rows) ? rows.filter((r) => r && typeof r === "object") : [];
  const f = nameOf(d), p = personOf(d);
  const subject = d.kind === "rebook_passenger" ? `${p || "The passenger"} was moved`
    : d.kind === "cancel_flight" ? `${cap(f)} was cancelled`
    : d.kind === "hold_flight" ? `${cap(f)} was held` : "This decision was made";
  const decider = agentKnown(d.by) ? d.by : (rs[0] && rs[0].decided_by);
  if (!rs.length) return `${subject}, but no reports in the graph are linked to it.`;

  let delays = 0;
  const parts = rs.map((r) => {
    const phrase = factPhrase(r, delays);
    if (/ late$/.test(phrase)) delays += 1;
    return `${cap(phrase)} (reported by ${who(r.reported_by)}).`;
  });
  const others = [...new Set(rs.map((r) => r.reported_by))].filter((a) => a !== decider);
  let end;
  if (others.length > 2) end = `${Who(decider)} never spoke to any of them; it read their reports from the graph.`;
  else if (others.length === 2) end = `${Who(decider)} never spoke to either; it read their reports from the graph.`;
  else if (others.length === 1) end = `${Who(decider)} never spoke to ${who(others[0])}; it read the report from the graph.`;
  else end = `${Who(decider)} read every report from the graph.`;
  return `${subject}. Why: ${parts.join(" ")} ${end}`;
}

// The accepted decision that Why? is showing, if the state still holds it, else null. Stepping a replay back
// past a decision takes it off screen, and its Why? must go with it.
export function whyTarget(s, id) {
  const events = s && Array.isArray(s.events) ? s.events : [];
  if (!id) return null;
  return events.find((e) => e && e.type === "Decision" && e.result === "accepted" && e.id === id) || null;
}

// ---------------------------------------------------------------- summary
// The end-of-run contrast: one run with Relate's check on (shared), one with it off (baseline). Either may come
// from a live run or a recording; the words come only from what each run's events say happened.
// Returns { rows: [{who, trip, withRelate, without}], takeaway }. The rows that differ come first.
function passengerOutcome(s, pid) {
  const c = ctx(s);
  const mine = c.events.filter((x) => x && (x.passenger === pid || x.passenger_id === pid));
  const missed = mine.find((x) => x.result === "accepted" && x.kind === "missed_connection");
  const rebooks = mine.filter((x) => x.result === "accepted" && x.kind === "rebook_passenger");
  const last = rebooks[rebooks.length - 1];
  const askedLater = (after) => mine.some((x) => x.result === "accepted" && x.kind === "note" && (x.seq ?? 0) > (after.seq ?? 0));
  const wasDest = missed && c.flights[missed.flight] ? c.flights[missed.flight].dest : null;
  if (last && last.conflict) {
    const st = c.cancelled(last.flight) ? "cancelled" : "full";
    return `Booked onto a ${st} flight${askedLater(last) ? ", then passed to a person" : ""}`;
  }
  if (last) {
    const row = c.flights[last.flight] || (last.flights_changed || []).find((r) => r && r.id === last.flight);
    const to = row ? row.dest : null;
    if (to && wasDest && to !== wasDest) {
      const km = KM[`${to}|${wasDest}`];
      if (city(to) && city(wasDest)) return km ? `Rebooked to ${city(to)}, ${km} km from ${city(wasDest)}` : `Rebooked to ${city(to)} instead of ${city(wasDest)}`;
    }
    return to && city(to) ? `Rebooked on a flight that still reaches ${city(to)}` : "Rebooked on a flight that still works";
  }
  if (mine.some((x) => x.result === "accepted" && x.kind === "note")) return "Asked a person for help";
  if (missed) return "Still waiting for a new flight";
  return "No change recorded";
}

function tripOf(s, pid) {
  const c = ctx(s);
  const missed = c.events.find((x) => x && x.result === "accepted" && x.kind === "missed_connection" && x.passenger === pid);
  const row = missed && c.flights[missed.flight];
  return row && city(row.dest) ? `Flying to ${city(row.dest)}` : "";
}

export function summary(shared, baseline) {
  const on = shared && typeof shared === "object" ? shared : null;
  const off = baseline && typeof baseline === "object" ? baseline : null;
  const people = Object.keys(PEOPLE).filter((pid) =>
    [on, off].some((s) => ctx(s).events.some((x) => x && (x.passenger === pid || x.passenger_id === pid))));
  const rows = people.map((pid) => ({
    who: PEOPLE[pid], trip: tripOf(on, pid) || tripOf(off, pid),
    withRelate: passengerOutcome(on, pid), without: passengerOutcome(off, pid),
  }));
  const blocked = (on && on.counters && on.counters.blocked) || 0;
  const conflicts = (off && off.counters && off.counters.conflicts) || 0;
  rows.push({
    who: "Changes based on old information", trip: "",
    withRelate: blocked ? `${blocked} refused by Relate, nothing saved` : "None were attempted",
    without: conflicts ? `${conflicts} saved anyway` : "None were saved",
  });
  rows.sort((a, b) => Number(a.withRelate === a.without) - Number(b.withRelate === b.without));

  const sam = rows.find((r) => /help/i.test(r.withRelate) && /cancelled/i.test(r.without));
  const takeaway = sam
    ? `No flight worked for ${sam.who} either way. With Relate, a person took over at once. Without it, ${sam.who} first held a seat on a flight that will never leave.`
    : "Same agents, same delay, same timing. The only difference is Relate's check.";
  return { rows: rows.map((r) => ({ ...r, who: safe(r.who, "Result"), withRelate: safe(r.withRelate, "Not recorded"), without: safe(r.without, "Not recorded") })), takeaway };
}

// ---------------------------------------------------------- Technical view
// The search key for the version check inside a guarded statement. The clause shown is always cut from
// the statement text the service serves at /queries, never typed here.
export const GUARD_TERM = "f.ctx_seq <= $base_seq";
// The next clause keyword, on the same line or a later one. Cypher keywords are case-insensitive.
const CLAUSE_END = /\s+(?:OPTIONAL\s+MATCH|MATCH|WITH|SET|CREATE|MERGE|DELETE|DETACH|UNWIND|RETURN|CALL|ORDER\s+BY|LIMIT)\b/i;

// Every WHERE clause in a statement, each as one line with its whitespace collapsed.
function whereClauses(cypher) {
  const text = typeof cypher === "string" ? cypher : "";
  const out = [];
  const re = /\bWHERE\b/gi;
  let m;
  while ((m = re.exec(text))) {
    const rest = text.slice(m.index);
    const end = rest.slice(5).search(CLAUSE_END);  // past "WHERE" itself
    out.push((end < 0 ? rest : rest.slice(0, end + 5)).replace(/\s+/g, " ").trim());
  }
  return out;
}

// The guard as Relate evaluated it for e. guardedCypher is the statement text from /queries.
//   clause  the WHERE clause that holds the version check, else the first WHERE clause, else ""
//   values  "ctx_seq <= base_seq" with the numbers filled in, e.g. "5 <= 3", else ""
//   result  "" when either version is missing, "guard off" in baseline ($enforce = false), else "true" or
//           "false" for the version check
export function guardLine(e, guardedCypher) {
  const ev = e && typeof e === "object" ? e : {};
  const all = whereClauses(guardedCypher);
  const clause = all.find((c) => c.includes(GUARD_TERM)) || all[0] || "";
  const known = Number.isInteger(ev.ctx_seq) && Number.isInteger(ev.base_seq);
  const values = known ? `${ev.ctx_seq} <= ${ev.base_seq}` : "";
  const result = !known ? "" : ev.mode === "baseline" ? "guard off" : ev.ctx_seq <= ev.base_seq ? "true" : "false";
  return { clause, values, result };
}

// A read chip: "read v3 · alternatives(P9) · 1 row".
export function readChip(r) {
  const ev = r && typeof r === "object" ? r : {};
  const name = ev.tool === "run_query" ? str(ev.query) || "run_query" : str(ev.tool) || "read";
  const args = Object.values(ev.args && typeof ev.args === "object" ? ev.args : {})
    .filter((v) => v !== null && v !== undefined && v !== "").map(String);
  const n = Number.isInteger(ev.rows) ? ev.rows : 0;
  const at = Number.isInteger(ev.read_at_seq) ? `v${ev.read_at_seq}` : "v?";
  return `read ${at} · ${args.length ? `${name}(${args.join(", ")})` : name} · ${n} ${n === 1 ? "row" : "rows"}`;
}

// The replay caption for a read, in Technical view. later: the events after it in the run. When this agent's
// next write is refused for being out of date and was based on this version, say so.
export function readCaption(r, later) {
  const ev = r && typeof r === "object" ? r : {};
  const name = agentKnown(ev.by) ? AGENTS[ev.by].name : "An agent";
  const what = ev.tool === "run_query" ? str(ev.query) || "a named query" : str(ev.tool) || "the graph";
  const at = Number.isInteger(ev.read_at_seq) ? ` at graph version ${ev.read_at_seq}` : "";
  // A read about another passenger or flight is not the one the refused write relied on.
  const args = ev.args && typeof ev.args === "object" ? ev.args : {};
  const about = (x) => (!args.passenger_id || args.passenger_id === x.passenger) && (!args.flight_id || args.flight_id === flightOf(x));
  const doomed = (Array.isArray(later) ? later : []).find((x) => x && x.by === ev.by && x.result === "rejected"
    && x.error === "stale_write" && Number.isInteger(ev.read_at_seq) && x.base_seq === ev.read_at_seq && about(x));
  return `${name} reads ${what}${at}.${doomed ? ` It can't know ${flightOf(doomed)} will change before it writes.` : ""}`;
}

// Why a write was refused when the reason is not a version: the service's error code, then the detail.
export function techReason(e) {
  const ev = e && typeof e === "object" ? e : {};
  const f = flightOf(ev), p = str(ev.passenger) || str(ev.passenger_id) || "the passenger";
  switch (ev.error) {
    case "flight_unavailable": return `flight_unavailable: ${f} is ${str(ev.flight_status) || "cancelled or full"}, so the rebook statement matched no row.`;
    case "not_an_alternative": return `not_an_alternative: ${f} does not get ${p} to the connection in time, or leaves from another airport.`;
    case "no_evidence": return `no_evidence: unknown fact ids ${Array.isArray(ev.unknown) && ev.unknown.length ? ev.unknown.join(", ") : "in based_on"}.`;
    case "not_found": return `not_found: ${p} has no such leg.`;
    case "epoch_changed": return "epoch_changed: a reset started a new run before this write.";
    default: return `${str(ev.error) || "error"}: the write did not pass the service's checks.`;
  }
}
