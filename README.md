# Ops Room

Three AI agents handle an airline delay together. They never message each other. They coordinate only through one shared, versioned graph in **Relate**. When an agent tries to act on a flight that changed after it last read it, the store rejects the write.

> Status: backend, agents, live console and Docker Compose are built and rehearsed. See [Status](#status).

![The Ops Room console after a clean shared-mode run: the five story beats, a swimlane per agent with Sam's rejected stale write, the flight board with each flight's version, and the Why? trace for Priya's rebooking](docs/img/console.png)

*The live console after a real shared-mode run (`gpt-5-mini`). Sam's rebooking onto F56 is rejected as stale (bottom right), and Why? on Priya's rebooking traces back to facts from the operator and the aircraft agent (left).*

## Use case

Airline disruption control. One delay sets off a chain:

1. The operator delays flight **F12** by 90 minutes (fact `K1`).
2. The **aircraft** agent follows the aircraft's rotation. The next two legs, F34 and F56, are late too (`K2`, `K3`).
3. The **crew** agent sees that crew C7 would go 60 minutes over its 700-minute duty limit on F56. It cancels F56 (`D1`).
4. The **passenger** agent read the flights *before* that cancellation. It tries to rebook Sam onto F56. **The store rejects the write**: Sam's rebook was based on a read at `seq 3`, but F56 is now at `ctx_seq 5`. The agent re-reads, finds no flight left for Sam, and asks the operator for help.
5. It rebooks Priya onto F34 to SFO, 17 km from her original destination, Oakland. Asking **Why?** on that decision traces it back through the graph to `K1` (operator) and `K2` (aircraft).

In **baseline** mode the same agents run on the same feed with the same timing, but the version guard is off. There, Sam gets rebooked onto the cancelled flight. That is the failure the shared context prevents.

## How it uses Relate

- **Mode:** directory.
- **Why this mode:** the store is served by one long-running `relate serve` process (one writer per store), and all agent reads and writes go through it. A directory store can also be followed live by read-only readers. You can make a single-file copy for inspection with `relate clone <dir> <file>.rl`.
- **What the graph models:** both the world and the agents' shared memory, in one graph.
  - **World:** `Airport` (with a point location), `Flight`, `Aircraft`, `Crew`, `Passenger`, linked by `FROM`/`TO`, `OPERATES`, `NEXT_LEG` (rotations are derived, not typed in), `ASSIGNED_TO`, `BOOKED_ON` and `ORIGINALLY_BOOKED_ON`.
  - **Shared context:** `Agent`, plus `Fact` and `Decision` nodes. They are linked as `(Agent)-[:POSTED]->(Fact)-[:ABOUT]->(Flight)` and `(Agent)-[:MADE]->(Decision)-[:BASED_ON]->(Fact)`. That is why "Why?" is a single graph traversal.
  - **Versioning:** a store-wide `Counter.seq`, plus a `ctx_seq` on every flight. Every write states the `base_seq` it read at. The write's Cypher only matches if `f.ctx_seq <= $base_seq`, so the database itself enforces the rejection, not application code.
- **What Relate does in the logic:** variable-length rotation paths (`cascade`), duty arithmetic on temporals (`crews_over_limit`), "nearby airport" search with `point.distance` on a point index (`alternatives`), and provenance traversal (`why`).

```
  operator ─┐
            ▼
  ┌──────────┐  ┌──────────┐  ┌───────────┐
  │ aircraft │  │   crew   │  │ passenger │   3 agents, no direct messages
  └────┬─────┘  └────┬─────┘  └─────┬─────┘
       └─────── HTTP tools ─────────┘
                     ▼
            ┌─────────────────┐
            │ context service │  5 tools, one lock, stale-write guard
            └────────┬────────┘
                     ▼ HTTP Query API v2
            ┌─────────────────┐
            │  relate serve   │  directory store
            └─────────────────┘
```

**Agents** use the OpenAI Responses API with strict function tools. They see only the five tools:

- reads: `changes_since`, `get_context`, `run_query`
- writes: `post_fact`, `record_decision`

`run_query` only runs named queries: `cascade`, `crews_over_limit`, `crew_deadline`, `missed_connections`, `alternatives`, `why`, `decision_lag`. The agents never write Cypher.

## Setup and run

You need an OpenAI API key. Pick one of two ways to run.

### A. Docker Compose (recommended)

Requirements: Docker with Compose v2. Tested end to end on macOS arm64 (OrbStack).

On **amd64**, the upstream Relate binary needs a CPU with **x86-64-v3** (AVX2): Intel Haswell (2013) or AMD Excavator (2015) and newer. On an older CPU, or under emulation without AVX2 (Rosetta, for example), the `relate` container exits with `CPU ISA level is lower than required`. Apple Silicon Macs use the native arm64 image and aren't affected. The amd64 images were tested under emulation: the Python image ran the full scene, and the Relate binary served and queried the store under QEMU with a v3 CPU. They have not been run on real amd64 hardware.

```bash
cp .env.example .env              # set LLM_API_KEY and LLM_MODEL (rehearsed with gpt-5-mini)
docker compose up --build         # relate + context service + 3 agents
open http://127.0.0.1:8000/       # the console: press "Run scenario"
docker compose down               # stop
```

- Each `up` serves a fresh copy of the seeded store, so every demo starts at the same point.
- All ports are published on `127.0.0.1` only. If 8000 is taken, run `CONTEXT_PORT=8800 docker compose up`. `RELATE_HTTP` and `RELATE_BOLT` work the same way.
- The Relate image downloads the pinned v1.2.0 Linux binary and checks its SHA-256 against the release's published digest.
- If you're behind a TLS-intercepting proxy, or offline, the download can fail with curl error 60. Put the release asset at `docker/bin/relate-linux-<arch>` (e.g. `relate-linux-arm64`), and the build uses it instead. The checksum is still verified.

### B. Native (macOS arm64)

Requirements: Python 3.12, [uv](https://docs.astral.sh/uv/).

```bash
# 1. Relate binary: download the release asset for your platform from
#    https://github.com/relatedb/relate/releases (v1.2.0) to bin/relate
chmod +x bin/relate && bin/relate --version     # Relate v1.2.0

# 2. Python deps
uv sync

# 3. Config: copy .env.example to .env and fill in LLM_API_KEY and LLM_MODEL
cp .env.example .env

# 4. Start relate + context service + 3 agents (Ctrl-C stops everything)
scripts/dev_up.sh                # or: scripts/dev_up.sh --no-agents

# 5. Open the console and press "Run scenario"
open http://127.0.0.1:8000/
```

Use `127.0.0.1`, not `localhost`: on some Macs `localhost` resolves to IPv6 first, where another service may be listening.

**The console** is one static page served by the context service. It has no build step and no CDN, so it works offline. It shows:

- **Story strip.** The five beats of the scenario light up as the agents write. In baseline, beat 4 turns red ("Conflict").
- **Timeline.** One lane per agent, in store order (`seq`). A rejected write gets a red card that says what the agent read and which write made that read stale. Hover the link to highlight that write.
- **Flights.** The live flight board, with each flight's version (`ctx_seq`).
- **Why?** On any decision, traces it through the graph to the facts and the agents that reported them.

The **Shared context / Baseline** toggle applies to the next run. `/#why=D2` opens a decision's trace on load, which is handy for recordings.

Prefer a terminal? `uv run python scripts/watch_events.py` tails the same stream, and this is the trigger the console sends:

```bash
curl -s 127.0.0.1:8000/tools/post_fact -H 'X-Agent-Id: operator' -H 'content-type: application/json' \
  -d '{"kind":"delay","flight_id":"F12","text":"F12 delayed 90 min, technical","delay_minutes":90,"passenger_id":null}'
```

Switch modes with `curl -X POST 127.0.0.1:8000/admin/mode -d '{"mode":"baseline"}' -H 'content-type: application/json'`. Reset the store with `curl -X POST 127.0.0.1:8000/admin/reset`. A reset increments the store's `epoch`, so writes still in flight from before the reset are rejected.

**Tests** don't need an API key. They start a real `relate serve` on a temporary copy of the store:

```bash
uv run pytest       # 21 tests: the full incident replay, baseline, negative paths, the agent tool loop with a mocked model
```

**Rehearse** (stack running):

```bash
uv run python scripts/rehearse.py --mode shared   --runs 10
uv run python scripts/rehearse.py --mode baseline --runs 10
```

## Where the data lives

| Path | What | In git |
| --- | --- | --- |
| `data/opsroom/` | The seeded store before any incident: 23 nodes, 31 relationships. The demo starts here. | yes |
| `data/work/opsroom/` | The working copy that `dev_up.sh` serves. It's recreated from `data/opsroom/` on every start, so the committed store never changes. | no |
| `examples/after-incident.rl` | A single-file snapshot of the store after one clean live shared-mode run (32 nodes). You can open it without running anything. | yes |
| `seed/seed.py` | Rebuilds `data/opsroom/` from scratch (embedded mode). Run it with no server running. | yes |

**Inspect the finished graph with no setup beyond the binary.** Use `--read-only`; a plain open checkpoints the bundle and modifies it.

```bash
export DO_NOT_TRACK=1
# Why was Priya rebooked? The decision traces back to the facts and the agents that reported them.
bin/relate -d examples/after-incident.rl --read-only --mode table \
  "MATCH (ag:Agent)-[:MADE]->(d:Decision {kind:'rebook_passenger'})-[:BASED_ON]->(k:Fact)<-[:POSTED]-(src:Agent)
   RETURN d.id, ag.id AS decided_by, k.id AS fact, src.id AS reported_by, k.text ORDER BY k.seq"
# The whole shared context, in write order
bin/relate -d examples/after-incident.rl --read-only --mode table \
  "MATCH (a:Agent)-[:POSTED|MADE]->(n) RETURN n.seq, n.id, a.id AS by, n.kind, coalesce(n.text, n.action) ORDER BY n.seq"
```

Sam's rejected rebooking is **not** in the store. That's the point: a stale write leaves nothing behind. The rejection shows up in the event stream (`/events`) and in the counters (`/admin/stats`, `/metrics`). The `D` number it burned is the only trace.

Regenerate the snapshot (stack running): `uv run python scripts/rehearse.py --mode shared --runs 1 --snapshot examples/after-incident.rl`. It's written only if that run is fully clean.

All people, flights and crews are synthetic. Airport coordinates are approximate public locations.

---

## Honest staging (read this before judging the drift scene)

The timing is fixed so the scene is the same on every run. **The rejection itself is never faked**: the stale-write guard runs inside the store's write query.

| Knob | Default | What it does |
| --- | --- | --- |
| `DEMO_STAGGER_SECONDS` | 10 | The passenger agent waits this long, once per turn, before its first rebooking. During that gap the crew agent cancels F56. Set it to 0 and the race becomes natural, so the scene may not appear. |
| `CREW_DECIDE_DELAY_SECONDS` | 0 | An optional delay before the crew agent's cancellation. Not used. |
| Passenger end-of-turn check | on | When the passenger model stops, the harness runs `missed_connections` once. If passengers are still unhandled, it sends the model one follow-up message naming them. In shared mode the prompt alone was enough, and the check never fired in the final rehearsals. In baseline it fires once per run, because Sam ends up booked on a cancelled flight. |
| Passenger trigger | — | The passenger agent wakes on the aircraft agent's delay facts and on cancellations, not on the operator's first fact. That keeps the story in order: cascade first, then passengers. |

Guards the service enforces no matter what the model sends:

- `base_seq` is clamped to the agent's last real read, so a model can't skip the check by sending a large number.
- Every id is validated before any write. A bad id is a 4xx with a hint, never a partial write.
- A rebooking must depart from the passenger's connection airport.
- Writes from before a reset are rejected via the epoch.

## Rehearsal results

These are live runs with `gpt-5-mini`, from Nov 25, 2026. A run where no agent acted after the first fact counts as **void** and is left out. Every void run was the laptop sleeping, not the system.

| Mode | Valid runs | Result |
| --- | --- | --- |
| shared (guard on) | 7 (3 void) | **7/7 fully clean**: Sam's stale write rejected, 0 conflicting actions, F56 cancelled, Priya rebooked onto F34, and `why` cites `K1` (operator) and `K2` (aircraft) |
| baseline (guard off) | 10 | **10/10** runs with exactly one conflicting action (Sam rebooked onto the cancelled F56) |

A *conflicting action* is a decision whose target flight was already cancelled or full when it was written. The service counts these in both modes (`/admin/stats`, `/metrics`).

## Configuration

| Variable | Used by | Default |
| --- | --- | --- |
| `RELATE_PW` | relate, context service | `demo` |
| `RELATE_URL` | context service (native only; Compose sets it) | `http://127.0.0.1:7474` |
| `CONTEXT_URL` | agents (native only; Compose sets it) | `http://127.0.0.1:8000` |
| `CONTEXT_PORT`, `RELATE_HTTP`, `RELATE_BOLT` | published ports | 8000 / 7474 / 7687 |
| `LLM_API_KEY`, `LLM_MODEL` | agents | — (required) |
| `LLM_TEMPERATURE` | agents | unset (some models reject it) |
| `LLM_TIMEOUT_SECONDS` | agents | 60 |
| `POLL_SECONDS` / `SETTLE_SECONDS` | agents | 2 / 3 |
| `DEMO_STAGGER_SECONDS`, `CREW_DECIDE_DELAY_SECONDS` | agents | 10 / 0 |

`dev_up.sh` sets `DO_NOT_TRACK=1`, which turns off the Relate CLI's anonymous telemetry.

## Project layout

```
seed/seed.py               build the pristine store
context_service/           FastAPI: 5 tools, guard, epoch, SSE /events, /metrics, /admin
  queries.py               every Cypher statement (reads, validation, guarded writes)
  tools_schema.py          the 5 strict tool definitions, shared with the agents
agents/                    loop.py (poll → settle → one model turn), llm.py (tool loop), roles.py (prompts)
ui/                        the console: index.html (at /), app.js (DOM, live SSE), state.js (pure reducer), styles.css; the rest at /ui/
docker-compose.yml, docker/  relate image (pinned, checksum-verified) and one Python image for the service and agents
scripts/                   dev_up.sh, watch_events.py, rehearse.py
tests/                     replay + negative paths against a real relate serve; mocked-model loop
ops-room-design-document.md  the full design, with revision notes for where the build differs
```

## Status

| Done | Next |
| --- | --- |
| Seed, context service, guard, epoch, 3 agents, baseline A/B, rehearsal script, live console, Docker Compose, 21 tests | Demo video |

## License

[MIT](LICENSE). Relate itself is licensed separately under Apache 2.0.
