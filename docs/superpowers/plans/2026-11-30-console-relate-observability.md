# Console, Relate visibility and observability: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Someone outside aviation can follow the Ops Room console, and a judge can see exactly where Relate does the work. On top of that, opt-in Langfuse, Prometheus and Grafana show how the agents behave.

**Architecture:**
- **Service:** the context service emits read events and board deltas, and moves the stale-write rejection into the guarded Cypher.
- **Console:** split into no-build ES modules. A pure state reducer and copy layer (tested with `node --test`) feed a DOM layer with Story and Technical views, guided replay of recorded runs, and an optional graph tab.
- **Observability:** agents gain a tracer seam (Langfuse) and a metrics endpoint (Prometheus). These sit behind a Compose `obs` profile together with Grafana.

**Tech Stack:** Python 3.12, FastAPI, Relate v1.2.0, OpenAI Responses API, prometheus_client, langfuse v3 SDK, vanilla JS ES modules (no build, no CDN), Node 26 `node --test` for the UI logic, Docker Compose profiles, Prometheus, Grafana, Langfuse v3 self-hosted.

**Spec:** `docs/superpowers/specs/2026-11-30-console-relate-observability-design.md`

## Global Constraints
- Default `docker compose up` starts exactly today's 5 services. All observability services carry `profiles: [obs]`.
- The console makes no external requests: no CDN, no Google Fonts link, no build step. Fonts and icons are vendored under `ui/assets/`.
- Published ports are on `127.0.0.1` only: context 8000, Langfuse 3000, Grafana 3001, Prometheus 9090. MinIO, ClickHouse, Postgres and Redis stay unpublished.
- Every image is pinned to an exact tag at least 2 weeks old. The `langfuse` SDK is pinned to a v3 release compatible with the pinned server.
- Guard semantics don't change: same rejections, same error bodies (`stale_write` with `base_seq`, `ctx_seq`, `retryable: true`). Only *where* the rejection happens moves.
- Agent prompts, wake rules (`roles.cares_about`), `DEMO_STAGGER_SECONDS` and `CREW_DECIDE_DELAY_SECONDS` don't change.
- UI copy: no em-dash (`—`) or en-dash (`–`) in any visible string; no unexplained id or acronym in Story view; sentences under about 20 words; agent names exactly `Operator`, `Aircraft planner`, `Crew scheduler`, `Passenger desk`.
- Replay is always labelled `Replay of a recorded live run`.
- Commits go on `main` in Conventional Commits style, with the `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` trailer, and only when the user asks. Never push.

## Review Focus
1. **Page opened mid-run or after a reconnect.** Folding `flights_changed` over the initial `/flights` must equal the live `/flights`. *Pinned in Task 3 (`test_flight_deltas_rebuild_board`).*
2. **The model does something off-script** (an extra note, a `hold_flight`, a second rejection, a duplicate fact). Story view must still give a sensible sentence, never blank or `undefined`. *Pinned in Task 5 (`narrate falls back for unknown events`).*
3. **Langfuse keys set but Langfuse down or still starting.** Agents must keep acting, and tracing must turn on once Langfuse is reachable. *Pinned in Task 7 (`test_tracer_unreachable_then_recovers`).*
4. **No LLM key in Compose.** Agents must idle without crash-looping, and the console must still serve replay. *Pinned in Task 7 (`test_loop_idles_without_key`) and Task 8 (compose config check).*
5. **Live events arriving during replay** (another tab presses Run, or SSE reconnects). Replay state must not mix with live events. *Pinned in Task 10 (`replay ignores live events` reducer test plus a manual step).*

---

### Task 1: Relate does the rejecting

**Files:**
- Modify: `context_service/app.py` (`record_decision`, ~lines 252-358; new `GET /admin/history`)
- Test: `tests/test_replay.py`

**Interfaces:**
- Produces: stale rejection events carry `"enforced_by": "relate"`. Rebook rejections on a full or cancelled flight with a current base return `409 flight_unavailable` in both modes.

- [ ] **Step 1: Write the failing tests** in `tests/test_replay.py`

```python
async def backlog(c) -> list[dict]:
    return (await c.get("/admin/history")).json()["events"]

async def test_stale_rejection_is_enforced_by_relate(ctx):
    c = ctx
    await run_until_crew_cancel(c)
    status, err = await call(c, "passenger", "record_decision", kind="rebook_passenger",
                             flight_id="F56", action="rebook Sam onto F56", based_on=["K3"],
                             base_seq=3, passenger_id="P9", leg=2)
    assert status == 409 and err["error"]["code"] == "stale_write"
    assert err["error"]["base_seq"] == 3 and err["error"]["ctx_seq"] == 5
    rej = [e for e in await backlog(c) if e.get("result") == "rejected"]
    assert rej[-1]["enforced_by"] == "relate"

async def test_baseline_rebook_onto_full_flight_is_unavailable(ctx, relate_url):
    """Fills F34 with a direct Relate write (no seed change), then Priya's rebook must say why."""
    c = ctx
    await c.post("/admin/mode", json={"mode": "baseline"})
    await c.post("/admin/reset")
    db = RelateClient(relate_url, "relate", PW)
    await db.run("MATCH (f:Flight {id:'F34'}) SET f.seats_free = 0")
    await db.close()
    await ok(c, "operator", "post_fact", kind="delay", flight_id="F12", text="F12 delayed 90 min",
             delay_minutes=90, passenger_id=None)
    alt = await ok(c, "passenger", "run_query", **q("alternatives", passenger_id="P1"))
    status, err = await call(c, "passenger", "record_decision", kind="rebook_passenger",
                             flight_id="F34", action="rebook Priya onto F34", based_on=["K1"],
                             base_seq=alt["read_at_seq"], passenger_id="P1", leg=2)
    assert status == 409 and err["error"]["code"] == "flight_unavailable"
```

Imports: `from context_service.relate_client import RelateClient` and `from tests.conftest import PW` (or define `PW = "test-pw"` locally if the package import fails). The `ctx` fixture resets to shared mode on every test, so the baseline switch doesn't leak. If `alternatives` for P1 doesn't list F34 when F34 is full, the rebook still reaches `REBOOK_VALID`; if that rejects first with a different code, use the code it returns as evidence and instead set `seats_free = 0` *after* the alternatives read.

Also in this task, add `GET /admin/history` → `{"epoch": int, "events": [...]}` (this epoch's events from `st.history`). Tasks 2, 3 and 9 reuse it.

- [ ] **Step 2: Run them to make sure they fail**
Run: `uv run pytest tests/test_replay.py -k "enforced_by_relate or full_flight" -v`
Expected: FAIL (`KeyError: 'enforced_by'`; second test gets `stale_write`)

- [ ] **Step 3: Implement.** In `record_decision`:
  - delete the `if enforce and ctx_seq > base` block and the `if enforce and kind == "rebook_passenger" and (...cancelled or seats_free <= 0)` block;
  - keep everything before them;
  - after `rows = await run(kind, ...)`, replace the `if not rows:` branch with the classification: `enforce and ctx_seq > base` → `stale_write` (same body, `stale=True`, plus `enforced_by="relate"` in the event); `flight["status"] == "cancelled" or flight["seats_free"] <= 0` → `flight_unavailable` (same hint and extras as the deleted block).

  `ToolError.extra` flows into the event, so pass `enforced_by` as an extra on the stale error only. Update the comment in `queries.py` above the write statements to "Relate's guarded statement is the only thing that rejects; the service labels why."

- [ ] **Step 4: Run the whole suite**
Run: `uv run pytest -v`
Expected: all PASS, 0 skipped (`test_shared_replay`, `test_inflated_base_seq_is_clamped`, `test_other_agents_write_still_stale_after_own_write` unchanged)

- [ ] **Step 5: Commit** `fix: stale writes are rejected by the guarded Cypher, not a Python pre-check`

---

### Task 2: Read events from model-chosen reads

**Files:**
- Modify: `context_service/app.py` (read tools, `State._fresh_stats`, `Metrics`, `emit` cap)
- Modify: `agents/loop.py`, `agents/llm.py` (`ToolExecutor.followup`): add the harness header
- Modify: `scripts/watch_events.py` (`fmt`)
- Test: `tests/test_replay.py`

**Interfaces:**
- Produces, an event shape later tasks consume:
  `{"type":"Read","result":"read","tool":"changes_since"|"get_context"|"run_query","by":str,"read_at_seq":int,"query":str|None,"args":dict,"rows":int,"epoch":int,"mode":str,"ts":str}`
  - `args` holds only the non-null request fields except `name`.
  - `rows` is `len(changes)`, `len(rows)`, or `1 + len(known)` for `get_context`.
- Produces: `/admin/stats` gains `reads:int` and `queries:int` (counts of `run_query` reads); `/metrics` gains `opsroom_reads_total{agent,tool,query}` (`query=""` for non-query tools).
- Produces: header constant `HARNESS_HEADERS = {"X-Read-Source": "harness"}` in `agents/llm.py`.

- [ ] **Step 1: Write the failing tests**

```python
async def test_model_reads_emit_read_events(ctx):
    c = ctx
    await run_until_crew_cancel(c)
    reads = [e for e in await backlog(c) if e["type"] == "Read"]
    alt = [e for e in reads if e["query"] == "alternatives"]
    assert alt[0]["by"] == "passenger" and alt[0]["read_at_seq"] == 3
    assert alt[0]["args"] == {"passenger_id": "P9"} and alt[0]["rows"] == 1
    assert {e["by"] for e in reads} <= {"aircraft", "crew", "passenger"}
    stats = (await c.get("/admin/stats")).json()
    assert stats["reads"] == len(reads) and stats["queries"] == len([e for e in reads if e["tool"] == "run_query"])

async def test_harness_and_operator_reads_emit_nothing(ctx):
    c = ctx
    await c.post("/tools/changes_since", json={"since_seq": 0},
                 headers={"X-Agent-Id": "crew", "X-Read-Source": "harness"})
    await ok(c, "operator", "run_query", **q("cascade", flight_id="F12"))
    assert [e for e in await backlog(c) if e["type"] == "Read"] == []
```

- [ ] **Step 2: Run them to make sure they fail.** `uv run pytest tests/test_replay.py -k "read" -v` → FAIL (no Read events)
- [ ] **Step 3: Implement**
  - Add a helper `async def emit_read(agent, tool, seq, query, args, rows, source)`, called inside the lock after `note_read`. It returns early when `source == "harness"` or `agent == "operator"`, and increments the stats and the counter.
  - Each read endpoint gains a `x_read_source: str | None = Header(None)` parameter.
  - Raise the `emit` history cap to `del st.history[:-2000]`.
  - In `agents/loop.py`, pass `headers=HARNESS_HEADERS` on all four `changes_since` posts. In `ToolExecutor.followup`, pass it on the `missed_connections` post.
  - In `watch_events.fmt`, for `type == "Read"` return a dim line: `"{by:<9} read v{read_at_seq} {query or tool} {args} -> {rows} rows"`.
- [ ] **Step 4: Run the suite.** `uv run pytest -v` → all PASS, 0 skipped
- [ ] **Step 5: Commit** `feat: emit read events for reads the model chose`

---

### Task 3: Board deltas and real Cypher

**Files:**
- Modify: `context_service/app.py` (`post_fact`, `record_decision`, new `GET /queries`)
- Test: `tests/test_replay.py`

**Interfaces:**
- Produces: every `result == "accepted"` Fact or Decision event has `flights_changed: list[dict]`, rows shaped like `Q.FLIGHT_STATE` (`id`, `status`, `ctx_seq`, `seats_free`, est times; same keys as `/flights` rows). Rebooks list the target first, then the passenger's previous flight for that leg.
- Produces: `GET /queries` → `{"named": {name: cypher}, "guarded": {"cancel_flight": ..., "hold_flight": ..., "rebook_passenger": ...}}`
- Consumes: `GET /admin/history` and the `backlog(c)` helper (Task 1).

- [ ] **Step 1: Write the failing tests**

```python
async def test_flight_deltas_rebuild_board(ctx):
    c = ctx
    start = {f["id"]: f for f in (await c.get("/flights")).json()["flights"]}
    await run_until_crew_cancel(c)
    alt = await ok(c, "passenger", "run_query", **q("alternatives", passenger_id="P1"))
    await ok(c, "passenger", "record_decision", kind="rebook_passenger", flight_id="F34",
             action="rebook Priya", based_on=["K1", "K2"], base_seq=alt["read_at_seq"],
             passenger_id="P1", leg=2)
    board = dict(start)
    for e in (await c.get("/admin/history")).json()["events"]:
        for row in e.get("flights_changed", []):
            board[row["id"]] = {**board[row["id"]], **row}
    live = {f["id"]: f for f in (await c.get("/flights")).json()["flights"]}
    assert board == live
    rebook = [e for e in (await c.get("/admin/history")).json()["events"] if e.get("kind") == "rebook_passenger"][-1]
    assert [r["id"] for r in rebook["flights_changed"]] == ["F34", "F90"]

async def test_queries_endpoint_serves_real_cypher(service):
    body = (await service.get("/queries")).json()
    from context_service import queries as Q
    assert set(body["named"]) == set(Q.NAMED_QUERIES)
    assert "f.ctx_seq <= $base_seq" in body["guarded"]["rebook_passenger"]
```

The board comparison must use the same field set on both sides. If `Q.FLIGHT_STATE` returns fewer fields than `Q.LIST_FLIGHTS`, add a `FLIGHT_ROW` statement to `queries.py` that returns exactly the `LIST_FLIGHTS` columns for one id, and use it for deltas.

- [ ] **Step 2: Run them to make sure they fail.** `uv run pytest tests/test_replay.py -k "deltas or queries_endpoint" -v` → FAIL
- [ ] **Step 3: Implement** `async def flight_rows(*ids: str) -> list[dict]` (under the lock). In `post_fact`, add `flights_changed=await flight_rows(fid)` to the event. In `record_decision`, capture `old_fid = legs[0]["flight"]` from the existing `PASSENGER_LEG` call, then add `flights_changed=await flight_rows(fid, *( [old_fid] if kind == "rebook_passenger" else []))`. Add the `/queries` endpoint.
- [ ] **Step 4: Run the suite.** `uv run pytest -v` → all PASS
- [ ] **Step 5: Commit** `feat: board deltas on write events and /queries`

---

### Task 4: Split the console into ES modules, with no visual change

**Files:**
- Create: `ui/styles.css`, `ui/app.js` (DOM, live SSE), `ui/state.js` (pure reducer), `ui/copy.js` (strings, empty for now)
- Modify: `ui/index.html` (markup only, plus `<link>` and `<script type="module" src="/ui/app.js">`)
- Modify: `context_service/app.py`: `app.mount("/ui", StaticFiles(directory=UI_DIR), name="ui")`; `/` still serves `index.html`
- Create: `tests/ui/state.test.mjs`
- Modify: `tests/test_replay.py::test_ui_is_served_at_root` (endpoint paths now asserted in `/ui/app.js`, plus `/ui/state.js` serves `text/javascript`)
- Create: `tests/test_ui_assets.py` (no em/en-dash in `ui/**/*.{html,js,css}`; runs `node --test tests/ui/` via subprocess so `uv run pytest` covers the JS too, and skips with a clear reason if `node` is missing)

**Interfaces:**
- Produces in `ui/state.js`:
  - `export function initialState(mode: "shared"|"baseline", flights: Flight[]): State`
  - `export function applyEvent(s: State, e: Event): State` (returns a new object; never touches the DOM)
  - `State = {mode, epoch, events: Event[], reads: Read[], flights: {[id]: Flight}, counters: {version, accepted, reads, queries, blocked, conflicts}, beats: {delay, cascade, crewLimit, blocked, rebooked}, replay: boolean}`
  - Beats keep today's `renderStory()` rules, moved here.
- Produces in `ui/app.js`: `render(s: State)` (full re-render of lanes, board, stats and story from state), and the live layer (`connect()`, `run()`, `reset()`, `setMode()`). `refreshSoon` is removed; the board comes from `s.flights`, and `/flights` is fetched only on load and on reconnect to seed `initialState`.

- [ ] **Step 1: Write the failing reducer tests** (`tests/ui/state.test.mjs`, `node:test` + `node:assert`):
  - `applyEvent folds flights_changed into flights`: start with F56 `ctx_seq 0`, apply D1 with `flights_changed:[{id:"F56",status:"cancelled",ctx_seq:5}]`; expect `s.flights.F56.status === "cancelled"`.
  - `Read events go to reads, not events`: apply a `Read`; expect `s.events.length === 0`, `s.reads.length === 1`, `s.counters.reads === 1`.
  - `stale rejection lights the blocked beat`: apply K1, K2, K3, K4, D1, then a rejected `stale_write`; expect `s.beats.blocked` truthy and `s.counters.blocked === 1`.
  - `Admin reset clears the run`.
- [ ] **Step 2: Run them.** `node --test tests/ui/` → FAIL (module missing)
- [ ] **Step 3: Implement the split.** Move CSS and JS out of `index.html` verbatim, then factor the state out of `addEvent`, `renderStory`, `renderFlights` and the stats into `state.js`. Remove the `Date.now() - ts < 3000` animation check. Instead `render` animates only cards whose id wasn't in the previous render (track the previous ids).
- [ ] **Step 4: Verify**
  - `node --test tests/ui/` → PASS
  - `uv run pytest -v` → PASS, 0 skipped
  - Manual: `scripts/dev_up.sh --no-agents`, open `http://127.0.0.1:8000/`, post the operator fact with curl (README command); the K1 card and the F12 delay appear exactly as before.
- [ ] **Step 5: Commit** `refactor: console split into ES modules with a pure state reducer`

---

### Task 5: Story view (the default) and copy

**Files:**
- Modify: `ui/copy.js`, `ui/app.js`, `ui/index.html`, `ui/styles.css`
- Create: `ui/assets/fonts/` (Geist and Geist Mono woff2 + `OFL.txt`), `ui/assets/icons/` (only the Phosphor SVGs used: e.g. airplane, users-three, identification-badge, user, prohibit, check-circle, info, play, arrow-counter-clockwise; plus `LICENSE`)
- Create: `tests/ui/copy.test.mjs`

**Interfaces:**
- Consumes: `State`, `Event`, `Read` from Task 4.
- Produces in `ui/copy.js`:
  - `export const AGENTS = {operator:{name:"Operator", job:"Reports the first delay"}, aircraft:{name:"Aircraft planner", job:"Works out which later flights the same plane is late for"}, crew:{name:"Crew scheduler", job:"Checks crews don't work past their legal hours"}, passenger:{name:"Passenger desk", job:"Finds new flights for people who miss a connection"}}`
  - `export const PEOPLE = {P1:"Priya", P9:"Sam"}`; `export const CITIES = {ORD:"Chicago", DEN:"Denver", SFO:"San Francisco", OAK:"Oakland", SEA:"Seattle"}`. Check the airport list against `seed/seed.py` and add any missing.
  - `export function narrate(e: Event, s: State): string`: one Story sentence, always non-empty
  - `export function cardText(e: Event, s: State): {title: string, body: string}`
  - `export function whyStory(rows: WhyRow[], decision: Event): string`
  - `export const GLOSSARY = {connection, duty_limit, rebook, version}`: one sentence each
- Produces in `ui/app.js`: `view: "story"|"technical"`, from `#view=` or else `localStorage["opsroom-view"]` (try/catch) or else `"story"`. `document.body.dataset.view` drives CSS. Technical-only elements carry `data-tech`.

- [ ] **Step 1: Write the failing copy tests** (`tests/ui/copy.test.mjs`):
  - `narrate explains the cascade`: K2 aircraft delay on F34 → the sentence includes `"same plane"` and `"F34"`.
  - `narrate explains Sam's block`: the stale rejection for P9 on F56 → includes `"Sam"`, `"out of date"` and `"Relate"`.
  - `narrate falls back for unknown events`: `{type:"Decision", kind:"hold_flight", by:"crew", flight:"F34", result:"accepted"}` and `{type:"Fact", kind:"made_up"}` → a non-empty string with no `"undefined"`.
  - `story strings contain no ids or dashes`: for every event in a fixture (copy `ui/replay-shared.json` once Task 9 exists; until then an inline fixture of the 9 scripted events), `narrate` and `cardText` match none of `/\b[KD]\d+\b/`, `/[—–]/`, `/undefined/`.
  - `agent names are fixed`: `Object.values(AGENTS).map(a => a.name)` deep-equals the four names in Global Constraints.
- [ ] **Step 2: Run them.** `node --test tests/ui/` → FAIL
- [ ] **Step 3: Implement the copy and the Story UI.** The layout follows spec A5:
  - intro panel when empty (the two sentences from the spec verbatim; CTAs `Watch it` and `Run it live`; `Run it live` is always shown, and disabled with a tooltip while a replay plays);
  - narrator line `Now: …`;
  - lane headers with the agent name, job and icon;
  - cards from `cardText`;
  - the flight board with city names and words (`90 min late`, `5 seats left`, `Cancelled`);
  - glossary popovers (`<button aria-describedby>` with a positioned tooltip; keyboard-focusable).

  Fonts go through `@font-face` with `font-display: swap`. Icons are `<img src="/ui/assets/icons/x.svg" alt="">` or inline `<use>` from a sprite; either works.
- [ ] **Step 4: Verify**
  - `node --test tests/ui/` and `uv run pytest -v` → PASS.
  - Manual at 1728×1117, dark and light: the scripted curl sequence from `test_shared_replay` (run it via a tiny `scripts/demo_feed.py`; see Task 9, or hand-run curl) shows the narrator text, plain cards and the plain board.
  - The DevTools network tab shows no external hosts.
- [ ] **Step 5: Commit** `feat: Story view with plain-language narration for non-experts`

---

### Task 6: Technical view (where Relate works)

**Files:**
- Modify: `ui/app.js`, `ui/index.html`, `ui/styles.css`, `ui/copy.js` (Technical labels)
- Test: `tests/ui/state.test.mjs`

**Interfaces:**
- Consumes: `s.reads` (Task 4), `GET /queries` (Task 3), the `enforced_by` stale events (Task 1).
- Produces in `ui/state.js`: `export function readBands(s: State): {[agent]: {[afterSeq: number]: Read[]}}`. A read with `read_at_seq N` goes in band `N`, rendered between timeline row N and row N+1.
- Produces in `ui/copy.js`: `export function guardLine(e: Event, guardedCypher: string): {clause: string, values: string, result: "false"|"guard off"}`. `clause` is the real `WHERE` line pulled from the guarded statement text; `values` is e.g. `"5 <= 3"`.

- [ ] **Step 1: Write the failing tests**
  - `readBands places Sam's read before D1`: reads at seq 3 by passenger and D1 at seq 5 → `readBands(s).passenger[3].length === 2`, and no band 5 entry for passenger.
  - `guardLine for Sam`: the stale event `{base_seq:3, ctx_seq:5, kind:"rebook_passenger"}` plus the `REBOOK_PASSENGER` text → `clause` includes `"f.ctx_seq <= $base_seq"`, `values === "5 <= 3"`, `result === "false"`.
  - `guardLine in baseline`: a conflict event in baseline mode → `result === "guard off"`.
- [ ] **Step 2: Run them.** `node --test tests/ui/` → FAIL
- [ ] **Step 3: Implement**
  - Read chips in bands (`read v3 · alternatives(P9) · 1 row`). Runs of more than 2 in a band collapse to `N reads`; click to expand, and click a chip to show the Cypher from `/queries` in a popover.
  - Rejection card `REJECTED BY RELATE (nothing written)` with the `guardLine` output, the failing term highlighted, and the existing `D1 (crew)` link hover.
  - The baseline Conflict card shows `guard off ($enforce = false): written anyway`.
  - "How it works" strip (spec text verbatim) in both views.
  - Technical labels: `Graph version`, `Outdated writes blocked`, `Reads`, `Named queries`, flight column `Version` with its tooltip.
  - The header switch `Story | Technical`.
- [ ] **Step 4: Verify**
  - `node --test tests/ui/` and `uv run pytest -v` → PASS.
  - Manual: run the scripted sequence, switch to Technical; Sam's passenger read chip at v3 sits above the D1 row, and the rejection card shows `5 <= 3 → false`.
- [ ] **Step 5: Commit** `feat: Technical view shows reads, real Cypher and the guard clause`

---

### Task 7: Agent tracing, metrics and the no-key idle

**Files:**
- Create: `agents/tracing.py`, `agents/metrics.py`
- Modify: `agents/llm.py` (`ModelClient.run_model_with_tools`, `ToolExecutor.call`), `agents/loop.py` (`main`)
- Modify: `pyproject.toml`, `uv.lock` (`uv add "langfuse==<pinned v3>"`)
- Test: `tests/test_llm_loop.py`, create `tests/test_agents_obs.py`

**Interfaces:**
- Produces in `agents/tracing.py`:
  - `class Tracer(Protocol)`: `turn(role: str, meta: dict) -> ContextManager[TurnTrace]`
  - `TurnTrace` with methods `generation(model: str, input: Any, output: Any, usage: dict | None) -> None`, `tool(name: str, args: dict, result: dict) -> None`, `event(name: str, data: dict) -> None`
  - `class NullTracer`
  - `class LangfuseTracer(host: str, public_key: str, secret_key: str, probe: Callable[[], bool] | None = None)`. It checks health at turn start until the first success, logs the first failure only, and acts as `NullTracer` while unreachable.
  - `def tracer_from_env() -> Tracer`: `NullTracer` unless `LANGFUSE_PUBLIC_KEY` and `LANGFUSE_SECRET_KEY` are set and `langfuse` imports.
- Produces in `agents/metrics.py`: module-level `TURNS`, `TOOL_CALLS`, `MODEL_SECONDS`, `TOKENS`, `NUDGES` with the names and labels in spec (Observability, Agent metrics), and `def serve_from_env() -> None` (`start_http_server(int(METRICS_PORT))` when set).
- Changes: `ModelClient.run_model_with_tools(system_prompt, user_message, executor, epoch=None, *, role="agent", mode=None, latest_seq=None, tracer: Tracer | None = None) -> int`. Keyword-only additions, so the existing tests still call it positionally.
- Produces in `agents/loop.py`: `def llm_configured(env: Mapping[str, str]) -> bool`.

- [ ] **Step 1: Write the failing tests**
  - `test_loop_traces_turn_generations_and_tools` (`tests/test_llm_loop.py`): reuse the first test's script with a `FakeTracer` that records calls → exactly 1 turn, 2 generations, 2 tool spans; turn meta includes `role` and `mode`.
  - `test_nudge_is_traced_as_event`: reuse the nudge test → 1 event named `end_of_turn_check`.
  - `test_null_tracer_by_default` (`tests/test_agents_obs.py`): with Langfuse env vars cleared, `tracer_from_env()` is a `NullTracer`.
  - `test_tracer_unreachable_then_recovers`: `LangfuseTracer(..., probe=iter([False, True]).__next__)`; the first turn records nothing and doesn't raise, the second turn is live. Inject a fake langfuse client via a constructor seam `client_factory`.
  - `test_loop_idles_without_key`: `llm_configured({"LLM_API_KEY": "", "LLM_MODEL": "m"}) is False`, and `True` with both set.
  - `test_agent_metrics_count_tools`: after the first loop test, `TOOL_CALLS.labels("agent","run_query","ok")._value.get() >= 1`.
- [ ] **Step 2: Run them.** `uv run pytest tests/test_llm_loop.py tests/test_agents_obs.py -v` → FAIL
- [ ] **Step 3: Implement**
  - Wrap each `responses.create` in `MODEL_SECONDS` timing and `trace.generation(...)`, with usage from `getattr(resp, "usage", None)`. Each tool result goes to `trace.tool(...)` and to `TOOL_CALLS` (outcome = the error code or `"ok"`). Each followup goes to `trace.event("end_of_turn_check", ...)` and `NUDGES`.
  - In `loop.main()`:
    - call `serve_from_env()`;
    - if `not llm_configured(os.environ)`, log `no LLM key: agent idle; console replay still works` once and `while True: time.sleep(60)`;
    - otherwise pass `role`, `mode=res.get("mode")`, `latest_seq` and the tracer, and increment `TURNS`.
  - The Langfuse v3 calls go only inside `LangfuseTracer`: `get_client`, `start_as_current_span`, `start_as_current_generation` with `usage_details`, and `flush()` at turn end.
- [ ] **Step 4: Run the suite.** `uv run pytest -v` → all PASS, 0 skipped
- [ ] **Step 5: Commit** `feat: agent tracing seam (Langfuse), agent metrics, idle without an LLM key`

---

### Task 8: Compose `obs` profile (Prometheus, Grafana, Langfuse)

**Files:**
- Modify: `docker-compose.yml`, `.env.example`
- Create: `docker/obs/prometheus.yml`, `docker/obs/grafana/provisioning/datasources/prometheus.yml`, `docker/obs/grafana/provisioning/dashboards/opsroom.yml`, `docker/obs/grafana/dashboards/opsroom.json`
- Test: `tests/test_compose.py` (skips if `docker` is absent)

**Interfaces:**
- Consumes: `METRICS_PORT`, `LANGFUSE_HOST`, `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY` (Task 7).
- Produces: services `prometheus`, `grafana`, `langfuse-web`, `langfuse-worker`, `langfuse-postgres`, `langfuse-clickhouse`, `langfuse-redis`, `langfuse-minio`, all `profiles: [obs]`. The agents' env gains `METRICS_PORT: 9100`, `LANGFUSE_HOST: http://langfuse-web:3000`, and the keys via `${LANGFUSE_INIT_PROJECT_PUBLIC_KEY:-}` / `${LANGFUSE_INIT_PROJECT_SECRET_KEY:-}`. `LLM_API_KEY`/`LLM_MODEL` become `${…:-}`.

- [ ] **Step 1: Write the failing test** `tests/test_compose.py`:
  - `docker compose config --services`, with no `.env` (pass `--env-file /dev/null`), returns exactly `{relate, context, agent-aircraft, agent-crew, agent-passenger}`, exit 0.
  - `docker compose --profile obs config --services` adds exactly the 8 obs services.
  - Every `ports:` entry in `docker compose --profile obs config --format json` starts with `127.0.0.1`, and none publishes 9000 or a MinIO port.
- [ ] **Step 2: Run it.** `uv run pytest tests/test_compose.py -v` → FAIL
- [ ] **Step 3: Implement**
  - Langfuse services from Langfuse's reference `docker-compose.yml` for the pinned version, with the env set from spec (Observability, Compose) and the headless init vars.
  - Demo-only values in `.env.example` under a `# --- obs profile (local only; change before exposing) ---` block, with the compose file using `${VAR:-demo-default}` so it runs without `.env`. `ENCRYPTION_KEY` default is a fixed 64-hex demo value.
  - `prometheus.yml` scrapes `context:8000` and `agent-aircraft:9100`, `agent-crew:9100`, `agent-passenger:9100` every 5 s.
  - Grafana: anonymous Viewer (`GF_AUTH_ANONYMOUS_ENABLED=true`, `GF_AUTH_ANONYMOUS_ORG_ROLE=Viewer`), port `127.0.0.1:3001:3000`.
  - Dashboard `opsroom.json` with the panels listed in spec (Observability, Grafana) and the PromQL in each panel's description.
- [ ] **Step 4: Verify**
  - `uv run pytest -v` → PASS.
  - Live: `docker compose --profile obs up --build`, then press Run scenario. `http://127.0.0.1:3001` shows populated panels. `http://127.0.0.1:3000` (headless-init login) shows `turn:passenger` traces with a `record_decision` span whose result has `stale_write`.
  - `docker compose down`, then `docker compose up` (no profile) starts 5 services.
- [ ] **Step 5: Commit** `feat: obs compose profile with Prometheus, Grafana and self-hosted Langfuse`

---

### Task 9: Record runs and serve them for replay

**Files:**
- Modify: `scripts/rehearse.py` (`--record`), `context_service/app.py` (`GET /replay/{mode}`)
- Create: `ui/replay-shared.json`, `ui/replay-baseline.json` (recorded live, committed)
- Test: `tests/test_replay.py`

**Interfaces:**
- Produces, the replay file format:
  `{"mode": "shared"|"baseline", "recorded_at": iso, "model": str, "flights": [Flight], "events": [Event incl. Read], "why": {decision_id: [WhyRow]}}`
  - `flights` is the `/flights` snapshot taken after reset, before K1.
  - `why` holds the `run_query why` rows for every accepted decision.
- Produces: `GET /replay/{mode}` → that JSON, `404` for unknown modes and missing files.

- [ ] **Step 1: Write the failing test**

```python
async def test_replay_files_are_served(service):
    r = await service.get("/replay/shared")
    assert r.status_code == 200
    body = r.json()
    assert body["mode"] == "shared" and body["flights"] and body["events"]
    assert any(e.get("enforced_by") == "relate" for e in body["events"])
    assert all("flights_changed" in e for e in body["events"] if e.get("result") == "accepted")
    assert (await service.get("/replay/nope")).status_code == 404
```

- [ ] **Step 2: Run it.** `uv run pytest tests/test_replay.py -k replay_files -v` → FAIL
- [ ] **Step 3: Implement**
  - In `one_run`, `--record` grabs `/flights` right after reset. After the run, if it's clean by the existing `snapshot()` rule (factor the rule into `def is_clean(r: dict, mode: str) -> bool` and reuse it), write the file with `why` rows fetched as operator.
  - The endpoint reads `UI_DIR / f"replay-{mode}.json"`, with `mode` validated against `("shared", "baseline")`.
  - Record live: `uv run python scripts/rehearse.py --mode shared --runs 1 --record ui/replay-shared.json` and the same for baseline. Both need the stack with agents and a key; retry until it's clean.
- [ ] **Step 4: Run the suite.** `uv run pytest -v` → PASS, 0 skipped. Check the JSON by eye: the events include `Read` events by agents only.
- [ ] **Step 5: Commit** `feat: record clean runs and serve them for replay`

---

### Task 10: Guided replay and the end-of-run summary

**Files:**
- Modify: `ui/app.js`, `ui/state.js`, `ui/copy.js`, `ui/index.html`, `ui/styles.css`
- Test: `tests/ui/state.test.mjs`, `tests/ui/copy.test.mjs` (switch fixtures to the committed `ui/replay-*.json`)

**Interfaces:**
- Consumes: the replay format (Task 9), `applyEvent`/`initialState` (Task 4), `narrate` (Task 5).
- Produces in `ui/state.js`:
  - `export function replayTo(file: Replay, n: number): State`, which folds `initialState(file.mode, file.flights)` with `events[0..n)` and sets `replay: true`;
  - `applyEvent(s, e)` ignores live events when `s.replay` is true, unless `e.replay === true`. The replay driver tags its events.
- Produces in `ui/copy.js`: `export function summary(shared: State, baseline: State): {rows: {who: string, withRelate: string, without: string}[]}`

- [ ] **Step 1: Write the failing tests**
  - `replayTo is deterministic and steps back`: `replayTo(f, k)` deep-equals applying events `0..k-1`, and `replayTo(f, k-1)` after `k` equals a fresh `replayTo(f, k-1)`.
  - `replay ignores live events`: on a replay state, applying an untagged live K1 leaves the state unchanged.
  - `summary contrasts Sam`: from both committed files → the Sam row has `withRelate` matching `/asked a person|help/i` and `without` matching `/cancelled/i`.
  - Every step of both files: `narrate` passes the Task 5 id/dash/undefined checks.
- [ ] **Step 2: Run them.** `node --test tests/ui/` → FAIL
- [ ] **Step 3: Implement**
  - `Watch it` and `#replay=shared|baseline` close the `EventSource`, disable Run, Reset and the mode toggle, and show the badge `Replay of a recorded live run`.
  - Controls: Back, Next, Autoplay (gap = `min(real ts gap, 1500 ms)`), Exit.
  - Read events are skipped in Story view and stepped through in Technical view.
  - Why? uses `file.why`, labelled `Recorded answer from Relate`.
  - The summary card appears after the last event (fetch the other mode's file for the contrast) and at the end of a live run (it uses the recorded file for the mode not run).
  - Exit reconnects the live stream.
- [ ] **Step 4: Verify**
  - `node --test tests/ui/` and `uv run pytest -v` → PASS.
  - Manual with the agents stopped (`scripts/dev_up.sh --no-agents`): `/#replay=shared` and `/#replay=baseline` step through every beat. Back works, Why? works, the badge stays visible, and in another tab Run doesn't disturb the replay.
- [ ] **Step 5: Commit** `feat: guided replay with captions and a with/without-Relate summary`

---

### Task 11: Graph tab (cut line: skip if Task 10 lands after Dec 6)

**Files:**
- Create: `ui/graph.js`, `tests/ui/graph.test.mjs`
- Modify: `ui/app.js`, `ui/index.html`, `ui/styles.css`

**Interfaces:**
- Consumes: `State` (Task 4).
- Produces in `ui/graph.js`:
  - `export function layout(s: State): {nodes: {id, kind:"agent"|"fact"|"decision"|"flight", x, y, label}[], edges: {from, to, type:"POSTED"|"MADE"|"ABOUT"|"AFFECTS"|"BASED_ON", rejected?: true}[]}`, a fixed three-column layout: agents left, facts and decisions by `seq` in the middle, flights right;
  - `export function renderGraph(svg: SVGElement, g, highlight?: Set<string>)`.

- [ ] **Step 1: Write the failing tests**
  - `layout uses real relationship types`: from the committed shared replay → edges include `MADE` crew→D1, `AFFECTS` D1→F56, `BASED_ON` D1→K3, `ABOUT` K3→F56, and exactly one `rejected` `AFFECTS` edge to F56 from the passenger.
  - `layout is deterministic`: two calls return deep-equal results.
- [ ] **Step 2: Run them.** `node --test tests/ui/` → FAIL
- [ ] **Step 3: Implement.** Inline SVG. The flight node shows `v{ctx_seq}`. New elements fade in (transform/opacity only, disabled under `prefers-reduced-motion`). The rejected edge is dashed red and fades after 4 s. Why? passes the decision, its facts and their agents as `highlight`. Add a `Timeline | Graph` tab in the main area.
- [ ] **Step 4: Verify.** Tests PASS. Manual: the graph tab works live and in replay at 1728×1117.
- [ ] **Step 5: Commit** `feat: graph tab showing the shared context as it is written`

---

### Task 12: Docs, screenshot and acceptance

**Files:**
- Modify: `README.md`, `CLAUDE.md`, `docs/demo-shot-list.md`, `docs/img/console.png`

- [ ] **Step 1: README**
  - Guard paragraph: "Relate's guarded write matches no rows; the service only labels why."
  - Console section: Story/Technical, replay, `docker compose up` works without a key for replay.
  - New `## Observability` section: `docker compose --profile obs up --build`, the three URLs, and the question each Grafana panel answers.
  - Updated test count, and the `node --test tests/ui/` line.
- [ ] **Step 2: CLAUDE.md**: commands (`node --test tests/ui/`, `--profile obs`, `--record`) and the architecture notes (read events, `flights_changed`, the ui modules, the tracer seam).
- [ ] **Step 3: Shot list** for the new beats (narrator line, the read chip above D1 in Technical, the guard line, the summary card, the graph tab if built). Retake `docs/img/console.png` from a shared replay at 1728×1117.
- [ ] **Step 4: Full verification** (spec section Verification, items 1-6):
  - `uv run pytest -v` (0 skipped), `node --test tests/ui/`;
  - `uv run python scripts/rehearse.py --mode shared --runs 3` → 3/3 clean; `--mode baseline --runs 3` → 3/3 with a conflict;
  - the live obs check from Task 8.
  - Report results plainly, including anything not run.
- [ ] **Step 5: Comprehension check** (spec item 7): the user shows the Story replay to someone outside the field, and they answer the three questions. Fix the copy they stumble on (in `ui/copy.js`), re-run `node --test tests/ui/`.
- [ ] **Step 6: Commit** `docs: console, replay and observability`
