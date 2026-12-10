# Ops Room

Three AI agents handle an airline delay together. They never message each other. They coordinate only through one shared, versioned graph in **Relate**. When an agent tries to act on a flight that changed after it last read it, the store rejects the write.

> Status: backend, agents, live console, guided replay and an optional observability stack are built and rehearsed. See [Status](#status).

![The Ops Room console in Story view, stepping through a recorded shared-mode run: a plain-English line says what just happened, the five story beats are lit, and Sam's rebooking onto the cancelled 2:30 pm to Seattle (F56) is shown as blocked by Relate](docs/img/console.png)

*The console in Story view, partway through the recorded shared-mode run (`gpt-5-mini`), at the step where Relate refuses Sam's rebooking onto the 2:30 pm to Seattle (F56) because the agent's information is out of date. Nothing is saved.*

## Use case

Airline disruption control. One delay sets off a chain:

1. The operator delays flight **F12** (the 8:00 am Chicago to Denver) by 90 minutes (fact `K1`).
2. The **aircraft** agent follows the aircraft's rotation. The next two legs, F34 (the 11:15 am to San Francisco) and F56 (the 2:30 pm to Seattle), are late too (`K2`, `K3`).
3. The **crew** agent sees that crew C7 would go 60 minutes over its 700-minute duty limit on F56. It cancels F56 (`D1`).
4. The **passenger** agent read the flights *before* that cancellation. It rebooks Olivia onto F34 to SFO, 17 km from her original destination, Oakland (`D2`). Asking **Why?** on that decision traces it back through the graph to `K1` (operator) and `K2` (aircraft).
5. In the same turn it tries to rebook Sam onto F56 (`D3`). **The store rejects the write**: Sam's rebook was based on a read at `seq 3`, but F56 is now at `ctx_seq 5`. The agent re-reads, finds no flight left for Sam, and asks the operator for help.

In **baseline** mode the same agents run on the same feed with the same timing, but the version guard is off. There, Sam gets rebooked onto the cancelled flight. That is the failure the shared context prevents.

## How it uses Relate

- **Mode:** directory.
- **Why this mode:** the store is served by one long-running `relate serve` process (one writer per store), and all agent reads and writes go through it. A directory store can also be followed live by read-only readers. You can make a single-file copy for inspection with `relate clone <dir> <file>.rl`.
- **What the graph models:** both the world and the agents' shared memory, in one graph.
  - **World:** `Airport` (with a point location), `Flight`, `Aircraft`, `Crew`, `Passenger`, linked by `FROM`/`TO`, `OPERATES`, `NEXT_LEG` (rotations are derived, not typed in), `ASSIGNED_TO`, `BOOKED_ON` and `ORIGINALLY_BOOKED_ON`.
  - **Shared context:** `Agent`, plus `Fact` and `Decision` nodes. They are linked as `(Agent)-[:POSTED]->(Fact)-[:ABOUT]->(Flight)` and `(Agent)-[:MADE]->(Decision)-[:BASED_ON]->(Fact)`. That is why "Why?" is a single graph traversal.
  - **Versioning:** a store-wide `Counter.seq`, plus a `ctx_seq` on every flight. Every write says which `base_seq` it read at, and its Cypher only matches if `f.ctx_seq <= $base_seq`. So the database does the refusing, not application code. When a guarded write matches no rows, the service just explains why. If the agent's read was out of date, it's `stale_write` (tagged `enforced_by: "relate"`). If the read was current but the flight is cancelled or full, it's `flight_unavailable`. Out of date always wins, because that's the root cause. The service runs no version check of its own before the write.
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

For the developer view (component roles, invariants, the guarded write path, agent runtime and flows, with diagrams), see [`docs/architecture/`](docs/architecture/README.md).

**Agents** use the OpenAI Responses API with strict function tools. They see only the five tools:

- reads: `changes_since`, `get_context`, `run_query`
- writes: `post_fact`, `record_decision`

`run_query` only runs named queries: `cascade`, `crews_over_limit`, `crew_deadline`, `missed_connections`, `alternatives`, `why`, `decision_lag`. The agents never write Cypher.

## Setup and run

You need an OpenAI API key to run the agents live. **You don't need one to watch the demo**: with no key the agents idle and the console still plays two recorded live runs (see [The console](#the-console)). Pick one of two ways to run.

### A. Docker Compose (recommended)

Requirements: Docker with Compose v2. Tested end to end on macOS arm64 (OrbStack).

On **amd64**, the upstream Relate binary needs a CPU with **x86-64-v3** (AVX2): Intel Haswell (2013) or AMD Excavator (2015) and newer. On an older CPU, or under emulation without AVX2 (Rosetta, for example), the `relate` container exits with `CPU ISA level is lower than required`. Apple Silicon Macs use the native arm64 image and aren't affected. The amd64 images were tested under emulation: the Python image ran the full scene, and the Relate binary served and queried the store under QEMU with a v3 CPU. They have not been run on real amd64 hardware.

```bash
cp .env.example .env              # set LLM_API_KEY and LLM_MODEL (rehearsed with gpt-5-mini)
docker compose up --build         # relate + context service + 3 agents
open http://127.0.0.1:8100/       # the console: "Watch it" (replay) or "Run it live" (needs the key)
docker compose down               # stop
```

- **No key, no `.env`:** `docker compose up --build` still works. The three agents start, find no key and sit idle. The console still loads, and **Watch it** plays the recorded runs. **Run it live** stays greyed out until agents connect.
- Each `up` serves a fresh copy of the seeded store, so every demo starts at the same point.
- All ports are published on `127.0.0.1` only. If 8100 is taken, run `CONTEXT_PORT=8800 docker compose up`. `RELATE_HTTP` and `RELATE_BOLT` work the same way.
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

# 5. Open the console: "Watch it" for the replay, or "Run it live"
open http://127.0.0.1:8100/
```

Use `127.0.0.1`, not `localhost`: on some Macs `localhost` resolves to IPv6 first, where another service may be listening.

## The console

One static page served by the context service. It has no build step and no CDN (the Geist font and Phosphor icons are vendored under `ui/assets/`), so it works offline. It has two views and a guided replay.

**Story view (the default)** is for someone who has never seen an airline ops desk. A narrator line under the header says in plain English what just happened. There are no ids and no jargon: agents are the Operator, Aircraft planner, Crew scheduler and Passenger desk, and a few terms (Relate, version, rebook) show a one-sentence explanation on hover or keyboard focus. **Technical view** (header switch, or `#view=technical`) adds the ids, graph versions, read chips and the exact Cypher: for each refused write, the guard clause with its numbers filled in (`ctx_seq <= base_seq` becomes `5 <= 3`, which is false).

- **Story strip.** The five beats of the scenario light up as the agents write. In baseline, beat 4 turns red ("Clash" in Story, "Conflict" in Technical).
- **Timeline | Graph.** The timeline has one lane per agent, in store order. In Technical view each model read is a small chip placed at the graph version it saw, so you can see that Sam's read predates the cancellation. The Graph tab (`#tab=graph`) draws the same writes as the nodes and relationships Relate stores.
- **Flights.** The live flight board, with each flight's version (`ctx_seq`) in Technical view.
- **Why?** On any decision, traces it through the graph to the facts and the agents that reported them.
- **Summary.** After the last replay step (or once a live run goes quiet), a card contrasts the two modes: what happened to each passenger with and without Relate's check.

**Replay.** **Watch it** (or `#replay=shared` / `#replay=baseline`) steps through a committed recording of a real live run (`ui/replay-shared.json`, `ui/replay-baseline.json`, served at `GET /replay/{mode}`). **Back**, **Next** (arrow keys), **Autoplay** (space) and **Exit replay** (Esc) drive it, and the badge **Replay of a recorded live run** stays visible. The live event stream is closed while a replay plays, so nothing needs to be running except the context service. Re-record with `scripts/rehearse.py --record ui/replay-shared.json` (see Rehearse below).

**Run it live** and the **On / Off** (Technical: **Shared context / Baseline**) toggle need agents. The toggle applies to the next run. `/#why=D2` opens a decision's trace on load, which is handy for recordings (Olivia's rebooking is D2 in the committed recordings; read the id off beat 05 in a live run, because ids can differ).

Prefer a terminal? `uv run python scripts/watch_events.py` tails the same stream (`--replay` prints this epoch's earlier events first, `--url` points it at another port), and this is the trigger the console sends:

```bash
curl -s 127.0.0.1:8100/tools/post_fact -H 'X-Agent-Id: operator' -H 'content-type: application/json' \
  -d '{"kind":"delay","flight_id":"F12","text":"F12 delayed 90 min, technical","delay_minutes":90,"passenger_id":null}'
```

Switch modes with `curl -X POST 127.0.0.1:8100/admin/mode -d '{"mode":"baseline"}' -H 'content-type: application/json'`. Reset the store with `curl -X POST 127.0.0.1:8100/admin/reset`. A reset increments the store's `epoch`, so writes still in flight from before the reset are rejected.

Other endpoints the console uses: `GET /queries` (the Cypher of every named query and the three guarded writes), `GET /admin/history` (this epoch's events), `GET /healthz` (includes which agents have called lately) and `GET /metrics`.

**Tests** don't need an API key. They start a real `relate serve` on a temporary copy of the store:

```bash
uv run pytest            # 56 tests: the full incident replay, baseline, negative paths, read events, the agent tool loop with a mocked model, compose config, UI assets
node --test tests/ui/    # 79 tests: the console's reducer, copy, graph layout and replay logic (pytest runs this too)
```

`uv run pytest` must end with 0 skipped. If `bin/relate` (or `node`, for the UI tests) is missing, those tests skip instead of failing.

**Rehearse** (stack running):

```bash
uv run python scripts/rehearse.py --mode shared   --runs 10
uv run python scripts/rehearse.py --mode baseline --runs 10
# Flags: --url (default http://127.0.0.1:8100), --quiet / --cap (seconds), --store, and two
# that only write after a fully clean last run:
#   --record PATH     a replay file for the console, e.g. ui/replay-shared.json
#   --snapshot PATH   a single-file copy of the store, e.g. examples/after-incident.rl
```

Each run sets the mode, resets, posts the operator's delay, waits for the agents to go quiet and reads `/admin/stats`.

## Observability

Optional, and off by default: every observability service sits behind the Compose `obs` profile, so a plain `docker compose up` still starts exactly the five services above.

```bash
docker compose --profile obs up --build
```

| URL | What | Login |
| --- | --- | --- |
| http://127.0.0.1:3001 | **Grafana**: the Ops Room dashboard (opens as the home page) | none, anonymous viewer |
| http://127.0.0.1:9090 | **Prometheus**: scrapes the context service and the three agents every 5 s | none |
| http://127.0.0.1:3000 | **Langfuse**: one trace per model turn | `demo@opsroom.local` / `opsroom-demo` (public demo defaults, local only) |

All ports are on `127.0.0.1` only. If one is taken, set `GRAFANA_PORT`, `PROMETHEUS_PORT` or `LANGFUSE_PORT` (for example `LANGFUSE_PORT=13000 docker compose --profile obs up`). Langfuse also starts a worker, Postgres, ClickHouse, Redis and MinIO; those are not published. The first `up` pulls several large images.

**To get traces, uncomment the two `LANGFUSE_INIT_PROJECT_*` lines in `.env`** (`LANGFUSE_INIT_PROJECT_PUBLIC_KEY` and `LANGFUSE_INIT_PROJECT_SECRET_KEY`). Langfuse creates its project from those keys on first start, and the agents use the same two values to send traces. They are commented out by default so a plain `cp .env.example .env` never makes the agents probe a Langfuse that isn't running. Without the keys the agents use a no-op tracer, and Prometheus and Grafana work regardless. A trace is named `turn:<role>` (for example `turn:passenger`) and holds one generation per model call and one span per tool call, so the refused `record_decision` shows up as a span whose output says `stale_write`.

Grafana panels, and the question each one answers:

| Panel | Question |
| --- | --- |
| Outdated writes blocked, by agent | Which agent tried to act on stale information, and did Relate stop it? |
| Conflicting actions, by mode | Did anything bad get written? Shared mode should stay at 0; baseline shows the clash. |
| Reads, by agent and query | What is each agent asking the graph? |
| Read to write lag (average seqs behind) | How far behind the graph was an agent when it wrote? |
| Tool latency p50, by tool | How fast is the median call to the context service, per tool? |
| Tool latency p95, by tool | How slow is the slowest 5% of calls, per tool? |
| Relate time p95 (ms), by query | How long does Relate take per statement? |
| Agent turns, by role | How many model turns did each agent take? |
| Agent tool calls, by outcome | Which tool calls succeeded, and which came back with an error? |
| Agent tokens, by role and type | What is each agent costing in model tokens? |
| End-of-turn nudges, by role | How often did the harness have to re-prompt the passenger desk? |

The Prometheus config is Compose-only. Natively, the context service serves `/metrics` on its own port, and each agent serves its own on `METRICS_PORT` when that is set. On the native `dev_up.sh` stack all three agents inherit the same `METRICS_PORT`, so only one of them can bind it; the others log a warning and run without metrics. Compose gives each agent its own container, so all three work there.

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
# Why was Olivia rebooked? The decision traces back to the facts and the agents that reported them.
bin/relate -d examples/after-incident.rl --read-only --mode table \
  "MATCH (ag:Agent)-[:MADE]->(d:Decision {kind:'rebook_passenger'})-[:BASED_ON]->(k:Fact)<-[:POSTED]-(src:Agent)
   RETURN d.id, ag.id AS decided_by, k.id AS fact, src.id AS reported_by, k.text ORDER BY k.seq"
# The whole shared context, in write order
bin/relate -d examples/after-incident.rl --read-only --mode table \
  "MATCH (a:Agent)-[:POSTED|MADE]->(n) RETURN n.seq, n.id, a.id AS by, n.kind, coalesce(n.text, n.action) ORDER BY n.seq"
```

**Query the live graph.** While the stack is running, Relate's HTTP Query API is on port 7474. The user is `relate` and the password is `RELATE_PW`. That's `demo` if you have no `.env`, or whatever your `.env` sets (`.env.example` ships `change-me`). A fresh start shows the 23 seeded nodes. After a run you'll also see the agents' `Fact` and `Decision` nodes.

```bash
export RELATE_PW=demo    # or the value from your .env
curl -s --user "relate:$RELATE_PW" -H 'content-type: application/json' \
  http://127.0.0.1:7474/db/neo4j/query/v2 \
  -d '{"statement":"MATCH (n) RETURN labels(n)[0] AS label, count(*) AS nodes ORDER BY label"}'
```

Any read-only Cypher works the same way, so you can paste in either query above.

Sam's rejected rebooking is **not** in the store. That's the point: a stale write leaves nothing behind. The rejection shows up in the event stream (`/events`) and in the counters (`/admin/stats`, `/metrics`). The `D` number it burned is the only trace.

Regenerate the snapshot (stack running): `uv run python scripts/rehearse.py --mode shared --runs 1 --snapshot examples/after-incident.rl`. It's written only if that run is fully clean.

All people, flights and crews are synthetic. The five airports use their real public coordinates.

---

## Honest staging (read this before judging the drift scene)

The timing is fixed so the scene is the same on every run. **The rejection itself is never faked**: the stale-write guard runs inside the store's write query.

| Knob | Default | What it does |
| --- | --- | --- |
| `DEMO_STAGGER_SECONDS` | 10 | The passenger agent waits this long, once per turn, before its first rebooking. During that gap the crew agent cancels F56. Set it to 0 and the race becomes natural, so the scene may not appear. |
| `CREW_DECIDE_DELAY_SECONDS` | 0 | An optional delay before the crew agent's cancellation. Not used. |
| Passenger end-of-turn check | on | When the passenger model stops, the harness runs `missed_connections` once. If passengers are still unhandled, it sends the model one follow-up message naming them. In shared mode the prompt alone was enough, and the check never fired in the final rehearsals. In baseline it fires once per run, because Sam ends up booked on a cancelled flight. |
| Passenger trigger | always on | The passenger agent wakes on the aircraft agent's delay facts and on cancellations, not on the operator's first fact. That keeps the story in order: cascade first, then passengers. |

Guards the service enforces no matter what the model sends:

- `base_seq` is clamped to the agent's last real read, so a model can't skip the check by sending a large number.
- Every id is validated before any write. A bad id is a 4xx with a hint, never a partial write.
- A rebooking must depart from the passenger's connection airport.
- Writes from before a reset are rejected via the epoch.

## Rehearsal results

Live runs with `gpt-5-mini`, all with the stale-write guard in the Cypher, scored by `scripts/rehearse.py`. A run where no agent acted after the first fact counts as **void** and is left out. Runs started from the console aren't scored.

| Set | Shared (guard on) | Baseline (guard off) | Void |
| --- | --- | --- | --- |
| Dec 1 | 5/5 fully clean | 4/4 with the clash | 0 |
| Dec 2 to Dec 8 | 10/10 fully clean | 5/5 with the clash | 1 (the Mac slept and Docker stopped responding; no result recorded) |
| **Total** | **15/15** | **9/9** | 1 |

*Fully clean* means Sam's stale write rejected, 0 conflicting actions, F56 cancelled, Olivia rebooked onto F34, and `why` citing `K1` (operator) and `K2` (aircraft). *With the clash* means exactly one conflicting action: Sam rebooked onto the cancelled F56. The Dec 2 to Dec 8 runs took 55 to 116 s. Four shared and three baseline runs are on the final code, after the Dec 8 agent-loop fix (no repeat wake after a turn). A first set on Nov 25, before the guard moved into the Cypher, went 7/7 shared and 10/10 baseline (3 void) and isn't counted here.

A *conflicting action* is a decision whose target flight was already cancelled or full when it was written. The service counts these in both modes (`/admin/stats`, `/metrics`).

## Configuration

| Variable | Used by | Default |
| --- | --- | --- |
| `RELATE_PW` | relate, context service (the Relate user is `relate`) | `demo` with no `.env`; `.env.example` sets `change-me` |
| `RELATE_URL` | context service (native only; Compose sets it) | `http://127.0.0.1:7474` |
| `CONTEXT_URL` | agents (native only; Compose sets it) | `http://127.0.0.1:8100` |
| `CONTEXT_PORT`, `RELATE_HTTP`, `RELATE_BOLT` | published ports | 8100 / 7474 / 7687 |
| `LLM_API_KEY`, `LLM_MODEL` | agents | none (needed to run live, not for replay) |
| `LLM_TEMPERATURE` | agents | unset (some models reject it) |
| `LLM_TIMEOUT_SECONDS` | agents | 60 |
| `POLL_SECONDS` / `SETTLE_SECONDS` | agents | 2 / 3 |
| `DEMO_STAGGER_SECONDS`, `CREW_DECIDE_DELAY_SECONDS` | agents | 10 / 0 |
| `METRICS_PORT` | agents (Compose sets 9100) | unset: no agent metrics. Native: only one agent can bind a given port |
| `LANGFUSE_INIT_PROJECT_PUBLIC_KEY`, `LANGFUSE_INIT_PROJECT_SECRET_KEY` | Langfuse and the agents (`obs` profile) | commented out in `.env.example`; the agents then trace nothing |
| `GRAFANA_PORT`, `PROMETHEUS_PORT`, `LANGFUSE_PORT` | published `obs` ports | 3001 / 9090 / 3000 |

`dev_up.sh` sets `DO_NOT_TRACK=1`, which turns off the Relate CLI's anonymous telemetry.

## Project layout

```
seed/seed.py               build the pristine store
context_service/           FastAPI: 5 tools, epoch, SSE /events, /metrics, /queries, /replay, /admin
  queries.py               every Cypher statement (reads, validation, guarded writes)
  tools_schema.py          the 5 strict tool definitions, shared with the agents
agents/                    loop.py (poll → settle → one model turn), llm.py (tool loop), roles.py (prompts),
                           tracing.py (Langfuse seam, no-op by default), metrics.py (Prometheus on METRICS_PORT)
ui/                        the console, no build: index.html (at /), app.js (DOM, live SSE, replay), state.js (pure reducer),
                           copy.js (every Story-view word), graph.js (Graph tab), styles.css, assets/ (vendored fonts and icons),
                           replay-shared.json and replay-baseline.json (recordings of real live runs); the rest at /ui/
docker-compose.yml, docker/  relate image (pinned, checksum-verified), one Python image for the service and agents,
                           and docker/obs/ (Prometheus config, Grafana provisioning and dashboard) for the obs profile
scripts/                   dev_up.sh, watch_events.py, rehearse.py
docs/                      architecture/ (component map, data model, guarded writes, agents, flows, deployment),
                           demo-shot-list.md, devpost.md, img/ (README still and Devpost gallery)
tests/                     replay + negative paths against a real relate serve; mocked-model loop; tests/ui/ for the console (node --test)
ops-room-design-document.md  the full design, with revision notes for where the build differs
```

## Relate capabilities, third-party tools and AI use

**Relate capabilities used:** directory-mode store served by `relate serve`; the HTTP Query API (v2); Cypher with variable-length paths, temporal arithmetic, `point` values with a point index and `point.distance`; constraints; embedded mode (the `relate-db` Python package) to build the seed store; `relate clone` for the single-file snapshot.

**Third-party tools:** Python 3.12, FastAPI, uvicorn, httpx, prometheus_client, the OpenAI Python SDK, uv, pytest, Node.js (console tests), Docker and Docker Compose. The optional `obs` profile adds Prometheus, Grafana, Langfuse and the `langfuse` Python SDK.

**AI used at runtime:** the three agents are driven by OpenAI models through the Responses API (rehearsed with `gpt-5-mini`).

**AI used to build it:** this project was built with significant help from Claude Code (Anthropic). The AI assistant drafted the design document, wrote most of the code, tests, console UI, Docker setup and documentation. The architecture decisions, the scenario and the review of every change were mine.

**Data:** all people, flights and crews are synthetic. The five airports (ORD, DEN, SFO, OAK, SEA) use their real public coordinates.

**Timeline:** the project was started during the contest period (after Nov 11, 2026). No earlier code was reused.

## Status

| Done | Next |
| --- | --- |
| Seed, context service, guard, epoch, 3 agents, baseline A/B, rehearsal script, live console with Story and Technical views, guided replay of recorded runs, optional Prometheus, Grafana and Langfuse (`obs` profile), 56 Python and 79 UI tests | Demo video |

## License

[MIT](LICENSE). Relate itself is licensed separately under Apache 2.0.
