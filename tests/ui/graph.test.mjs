import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { replayTo } from "../../ui/state.js";
import { layout, highlightFor } from "../../ui/graph.js";

// The committed recordings of real live runs, folded to their last step the way the console's replay does.
const recording = (mode) => JSON.parse(readFileSync(new URL(`../../ui/replay-${mode}.json`, import.meta.url), "utf8"));
const endOf = (mode) => { const f = recording(mode); return replayTo(f, f.events.length); };
const has = (g, from, type, to) => g.edges.some((e) => e.from === from && e.type === type && e.to === to && !e.rejected);

test("layout uses real relationship types", () => {
  const g = layout(endOf("shared"));
  assert.ok(has(g, "crew", "MADE", "D1"));
  assert.ok(has(g, "D1", "AFFECTS", "F56"));
  assert.ok(has(g, "D1", "BASED_ON", "K3"));
  assert.ok(has(g, "K3", "ABOUT", "F56"));
  assert.ok(has(g, "operator", "POSTED", "K1"));
  const rejected = g.edges.filter((e) => e.rejected);
  assert.equal(rejected.length, 1);
  assert.deepEqual([rejected[0].type, rejected[0].from, rejected[0].to], ["AFFECTS", "passenger", "F56"]);
  // Nothing was stored for the refused write, so it has no node.
  assert.ok(!g.nodes.some((n) => n.id === "D3"));
  for (const e of g.edges) assert.ok(["POSTED", "MADE", "ABOUT", "AFFECTS", "BASED_ON"].includes(e.type));
});

test("layout is deterministic", () => {
  assert.deepEqual(layout(endOf("shared")), layout(endOf("shared")));
  assert.deepEqual(layout(endOf("baseline")), layout(endOf("baseline")));
});

test("layout places agents left, the writes in order in the middle, flights right, and never moves a node", () => {
  const f = recording("shared");
  const g = layout(endOf("shared"));
  const xs = (kind) => [...new Set(g.nodes.filter((n) => n.kind === kind).map((n) => n.x))];
  assert.equal(xs("agent").length, 1);
  assert.equal(xs("flight").length, 1);
  assert.ok(xs("agent")[0] < Math.min(...xs("fact"), ...xs("decision")));
  assert.ok(Math.max(...xs("fact"), ...xs("decision")) < xs("flight")[0]);
  const mid = g.nodes.filter((n) => n.kind === "fact" || n.kind === "decision").map((n) => n.id);
  assert.deepEqual(mid, ["K1", "K2", "K3", "K4", "D1", "K5", "D2", "K6", "K7"]);
  assert.equal(new Set(g.nodes.map((n) => n.y)).size >= 9, true);
  // Every earlier step's nodes sit exactly where they sit at the end: the picture only grows.
  const at = Object.fromEntries(g.nodes.map((n) => [n.id, `${n.x},${n.y}`]));
  for (let k = 1; k <= f.events.length; k++) {
    const gk = layout(replayTo(f, k));
    for (const n of gk.nodes) assert.equal(`${n.x},${n.y}`, at[n.id], `${n.id} moved at step ${k}`);
    assert.equal(gk.height, g.height, `height changed at step ${k}`);
  }
});

test("flight nodes carry their version; agents use their display names", () => {
  const s = endOf("shared");
  const g = layout(s);
  const f56 = g.nodes.find((n) => n.id === "F56");
  assert.equal(f56.version, s.flights.F56.ctx_seq);
  assert.equal(f56.status, "cancelled");
  assert.equal(f56.title, "F56: the 2:30 pm to Seattle", "hover says the flight the Story way");
  assert.equal(g.nodes.find((n) => n.id === "passenger").label, "Passenger desk");
  assert.equal(g.nodes.find((n) => n.id === "D2").label, "F34 · Rebook Olivia");
});

test("every report and decision label names its flight", () => {
  const g = layout(endOf("shared"));
  const label = (id) => g.nodes.find((n) => n.id === id).label;
  assert.equal(label("K1"), "F12 · 90 min late");
  assert.equal(label("K2"), "F34 · 90 min late");
  assert.equal(label("K3"), "F56 · 90 min late");
  assert.equal(label("K4"), "F56 · Crew over hours");
  assert.equal(label("D1"), "F56 · Cancel flight");
  assert.equal(label("K5"), "F90 · Missed connection");
  assert.equal(label("K6"), "F60 · Missed connection");
  assert.equal(label("K7"), "F60 · Note to operator");
  // The three delay reports no longer read the same.
  assert.equal(new Set(["K1", "K2", "K3"].map(label)).size, 3);
  // The refused write's outline names its flight too.
  assert.equal(g.edges.find((e) => e.rejected).label, "F56 · Rebook Sam");
});

test("a write without a flight keeps a plain label", () => {
  const s = { events: [{ type: "Fact", result: "accepted", id: "K1", seq: 1, by: "passenger", kind: "note", flight: null }], flights: {} };
  assert.equal(layout(s).nodes.find((n) => n.id === "K1").label, "Note to operator");
});

test("baseline: the clashing rebooking is a stored node with a conflict edge, and nothing is refused", () => {
  const g = layout(endOf("baseline"));
  assert.equal(g.edges.filter((e) => e.rejected).length, 0);
  assert.equal(g.nodes.find((n) => n.id === "D3").conflict, true);
  assert.ok(g.edges.some((e) => e.from === "D3" && e.type === "AFFECTS" && e.to === "F56" && e.conflict));
});

test("layout before any write is empty, and a state rebuilt by Back drops later nodes", () => {
  assert.deepEqual(layout(replayTo(recording("shared"), 0)).nodes, []);
  const f = recording("shared");
  const k1 = f.events.findIndex((e) => e.id === "K1") + 1;
  assert.deepEqual(layout(replayTo(f, k1)).nodes.map((n) => n.id).sort(), ["F12", "K1", "operator"]);
});

test("highlightFor gives the decision, its facts and the agents behind them", () => {
  const s = endOf("shared");
  assert.deepEqual([...highlightFor(s, "D2")].sort(), ["D2", "K1", "K2", "aircraft", "operator", "passenger"]);
  assert.deepEqual([...highlightFor(s, "D3")], []);
});
