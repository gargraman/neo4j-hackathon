# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Ops Room is a hackathon project (Relate by Neo4j). Three LLM agents (aircraft, crew, passenger) handle an airline delay without ever messaging each other. They coordinate only through one shared, versioned graph in Relate. `README.md` covers setup and the demo story. `docs/architecture/` is the developer map. The original design document and the Devpost working files live only on the `archive/full` branch; trust the code and README over them.

## Commands

Python 3.12 with `uv`. The Relate binary (v1.2.0) must be at `bin/relate`. It is gitignored and comes from the GitHub release.

```bash
uv sync                                   # deps
uv run pytest                             # all tests (no LLM key needed); also runs node --test tests/ui/
node --test tests/ui/                     # console tests only (reducer, copy, graph, replay), ~0.1 s
uv run pytest tests/test_replay.py::test_shared_replay   # one test
scripts/dev_up.sh                         # native stack: relate + context service + 3 agents
scripts/dev_up.sh --no-agents             # relate + context service only
docker compose up --build                 # same stack in containers; with no .env the agents idle and the console is replay-only
docker compose --profile obs up --build   # adds Prometheus 9090, Grafana 3001, Langfuse 3000 (+ worker, postgres, clickhouse, redis, minio)
uv run python seed/seed.py                # rebuild data/opsroom/ (no relate serve may be running)
uv run python scripts/rehearse.py --mode shared --runs 10    # live rehearsal, stack must be up (--url for another port)
uv run python scripts/rehearse.py --mode shared --runs 1 --record ui/replay-shared.json   # re-record a replay (written only if the run is clean)
uv run python scripts/watch_events.py     # tail the SSE event stream
```

- `uv run pytest` must end with **0 skipped**: the Relate-backed tests and the node bridge (`tests/test_ui_assets.py`) skip when `bin/relate` or `node` is missing.
- Tests start a real `relate serve` on a temp copy of `data/opsroom/` (`tests/conftest.py`) and run the FastAPI app in-process via ASGITransport. If `bin/relate` is missing they **skip** rather than fail, so check the summary for skipped tests before reporting the suite as green. The LLM loop tests use a mocked model.
- Default ports: console/context service `127.0.0.1:8100` (8000 inside Compose), Relate HTTP 7474, Bolt 7687. `rehearse.py` and `watch_events.py` default to `--url http://127.0.0.1:8100`.
- Use `127.0.0.1`, not `localhost`. To run a second stack beside another one, override the ports: `RELATE_HTTP=27474 RELATE_BOLT=27687 CONTEXT_PORT=28000 scripts/dev_up.sh`.
- Obs profile ports can be overridden with `GRAFANA_PORT`, `PROMETHEUS_PORT`, `LANGFUSE_PORT`. Agents only trace when the two `LANGFUSE_INIT_PROJECT_*` lines in `.env` are uncommented.
- Set `DO_NOT_TRACK=1` when running `bin/relate` by hand. Open `.rl` snapshots with `--read-only`, because a plain open modifies the bundle.
- There is no linter or formatter configured.

## Architecture

Diagrams and per-component detail live in `docs/architecture/` (start at its `README.md`). Keep them in step when you change a flow, an invariant or the data model.

```
agents (3 processes, ROLE=aircraft|crew|passenger)
   │ HTTP: 5 tools, X-Agent-Id + X-Epoch headers
   ▼
context_service (FastAPI, the ONLY Relate client) ── serves ui/index.html, /events SSE, /metrics, /admin
   │ HTTP Query API v2
   ▼
relate serve (directory store, one writer)
```

**The graph is both the world and the shared memory.** World: `Airport`, `Flight`, `Aircraft`, `Crew`, `Passenger`. Shared context: `(Agent)-[:POSTED]->(Fact)-[:ABOUT]->(Flight)` and `(Agent)-[:MADE]->(Decision)-[:BASED_ON]->(Fact)`. A store-wide `Counter.seq` plus a per-flight `ctx_seq` provide the versioning.

**The stale-write guard lives in Cypher, not Python.** Every guarded write statement in `context_service/queries.py` (`CANCEL_FLIGHT`, `HOLD_FLIGHT`, `REBOOK_PASSENGER`) matches only when `$enforce = false OR f.ctx_seq <= $base_seq` (`REBOOK_PASSENGER` also requires the target flight not `cancelled` under the same `$enforce`, so baseline drops that check too). `app.py` does no Python pre-check: it runs the guarded statement, and when that returns no rows it only labels the rejection (409 `stale_write`, or `flight_unavailable` for a rebook onto a cancelled or full flight read at a current version). Never "simplify" the guard out of the Cypher. The project's core claim is that the database enforces it.

**Service invariants in `context_service/app.py` (`record_decision` / `post_fact`):**
- One `asyncio.Lock` serialises every read and write. That is what makes `read_at_seq` a true snapshot.
- The service clamps `base_seq` to the agent's last real read (`st.last_read` / `read_floor`). A model can't bypass the guard by sending a big number.
- Each `/admin/reset` increments `epoch`. Writes carrying an old `X-Epoch` get 409 `epoch_changed`.
- Every id is validated before any write. A bad id returns a 4xx with a hint the model can act on, never a partial write.
- A rejected decision still burns a `D<n>` id, so ids in the store have gaps. That's intended.
- **Mode:** `shared` runs with the guard on. `baseline` turns only the guard off: same agents, same feed, same timing. Conflicting actions are counted in both modes.

**Events and endpoints (`context_service/app.py`):**
- Model-chosen reads (`changes_since`, `get_context`, `run_query`) emit `Read` events with `read_at_seq`, query and agent. The agents' own polling carries `X-Read-Source: harness` and the operator's reads are skipped, so neither emits one.
- Every accepted write event carries `flights_changed`, the post-write rows of the flights it touched (a rebook includes both the new and the old leg's flight). The console's flight board and Graph tab are driven from it.
- Besides the tools: `GET /queries` (Cypher of every named query and the 3 guarded statements), `GET /admin/history`, `GET /replay/{shared|baseline}` (serves `ui/replay-*.json`), `/healthz` (includes the `agents` that called lately), `/metrics`, `/events`.

**Console (`ui/`, no build, no CDN, works offline):** `state.js` is a pure reducer (events in, state out), `copy.js` holds every Story-view word as pure functions, `app.js` is the DOM and the live/replay layer, `graph.js` draws the Graph tab, `assets/` is vendored Geist and Phosphor. Story is the default view, Technical adds ids, versions, read chips and the guard clause cut from `/queries`. Replay (`#replay=shared|baseline`) steps through the committed recordings with the live stream closed and is always labelled `Replay of a recorded live run`. Copy rules (dashes and ids are tested in `tests/ui/` and `tests/test_ui_assets.py`; the rest is a review checklist): no em or en dashes anywhere in `ui/`, no ids or unexplained acronyms in Story, sentences under about 20 words, agents named exactly Operator, Aircraft planner, Crew scheduler, Passenger desk.

**Agents (`agents/`):** `loop.py` polls `changes_since`, then filters with `roles.cares_about` to decide whether to act, waits out a settle window (`SETTLE_SECONDS`, default 3) so bursts land together, and runs one model turn. Each turn sees every change made by other agents in the current epoch. Agents keep no world state between turns, only `last_seq` and `epoch`. `llm.py` is the OpenAI Responses API tool loop. It includes the passenger "end-of-turn check", which re-prompts once if `missed_connections` still returns rows. `roles.py` holds the prompts and the wake rules. `tracing.py` is the Langfuse seam: a `NullTracer` by default, a `LangfuseTracer` only when `LANGFUSE_PUBLIC_KEY`/`LANGFUSE_SECRET_KEY` are set (one trace `turn:<role>` per turn, a generation per model call, a span per tool call). Every Langfuse call is wrapped so tracing can never break a turn. `metrics.py` serves agent Prometheus metrics when `METRICS_PORT` is set. With no LLM key an agent idles.

**Tool contract:** `context_service/tools_schema.py` defines the 5 strict tools (`changes_since`, `get_context`, `run_query`, `post_fact`, `record_decision`). The service and the agents share it. `run_query` runs only the named queries in `queries.NAMED_QUERIES`, so agents never write Cypher. `tests/test_agents_static.py` asserts the schema enum matches the service. Update both together.

## Demo determinism (don't break it casually)

The drift scene depends on deliberate staging, which the README discloses under "Honest staging":
- `DEMO_STAGGER_SECONDS=10` delays the passenger agent's first rebooking, so the crew agent cancels F56 first.
- The passenger agent wakes on the aircraft agent's delay facts and on `cancel_flight` decisions, not on the operator's K1.
- The crew duty limit is 700 min, so F56 ends up 60 min over.

If you change any of these, the README tables and the expected story (K1→K2/K3→D1 cancel F56→Sam's write rejected→Olivia rebooked onto F34) may need updating. `tests/test_replay.py` replays that story without an LLM.

## Data

- `data/opsroom/` is the committed pristine seed store. Never serve it directly. `dev_up.sh` copies it to `data/work/opsroom/` (gitignored) on each start, and Compose serves a fresh copy on each `up`.
- `examples/after-incident.rl` is a snapshot from one clean live run. Regenerate it with `rehearse.py --runs 1 --snapshot examples/after-incident.rl`.

## Git

Commit on `main` using Conventional Commits (`feat:`, `fix:`, `docs:`). Don't push or add remotes. The maintainer pushes.
