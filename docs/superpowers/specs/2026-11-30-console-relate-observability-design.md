# Ops Room: legible console, Relate made visible, observability

## Context

The console (`ui/index.html`, one static page, no build step, no CDN) shows *what* happened (cards, five story beats, counters) but not *how Relate made it happen*. Per the user, newcomers (judges) **both** miss the story **and** can't see what Relate does versus plain code. The parts that carry the Relate story are invisible:
- agents **reading** the graph, and the version they read at (`read_at_seq`);
- the **named queries** they ran (`cascade`, `crews_over_limit`, `alternatives`, …);
- the guard rejecting a write based on an old read.

The service knows all of this. `emit()` in `context_service/app.py` is just called only for writes and rejections. Worse, the guard claim is currently overstated. `record_decision` rejects stale writes **in Python** (`app.py` ~320) before the guarded Cypher runs, so the README's "the database itself enforces the rejection" isn't literally true.

Separately, the user wants **Langfuse + Prometheus/Grafana for their own debugging** ("know how agents are behaving"). So observability is opt-in and stays off the demo path.

Deadline Dec 11, video target about Dec 8. Scope agreed: **A + B + C + observability**, built in the order **A → Obs → C → B**. Estimate is about **8 working days** now that Story view is in scope, which overruns the Dec 8 video target by roughly a day. **B is the cut line.** If B is cut, everything else fits.

## Approaches (user picked A+B+C, self-hosted Langfuse, Relate does the rejecting)

| | Approach | Decision |
|---|---|---|
| A | Make Relate visible in the existing console | build, foundation |
| B | Live graph panel | build last, cut line |
| C | Guided replay of a recorded run, no LLM key needed | build |
| Langfuse | self-host v3 vs Cloud vs SDK-only | **self-host, `obs` Compose profile** |
| Guard | remove Python stale pre-check vs keep and relabel | **remove; Relate rejects** |

## Goals / non-goals / anti-goals
- **Goal:** a first-time viewer can say "the agents never talk; they read and write one versioned graph, and Relate rejects writes based on old reads", and point at where Relate did each part.
- **Goal:** the user can debug agent behaviour per turn (Langfuse) and in aggregate (Grafana).
- **Non-goals:** changing agent prompts, wake rules, staging knobs, or the guard's *semantics* (what gets rejected stays identical; only *where* the rejection happens moves into Cypher).
- **Anti-goals:**
  - default `docker compose up` gets heavier or slower;
  - the console gains a CDN or a build step;
  - replay looks like a live run;
  - the drift scene (K1→K2/K3→K4/D1→Sam rejected→Priya rebooked) changes.

## Design

### A. Relate visible + plain language (Must, ~2.5 days)

**A1. Relate does the rejecting** (`record_decision` in `context_service/app.py`)
- Remove the Python stale pre-check (`if enforce and ctx_seq > base`) and the Python `flight_unavailable` pre-check.
- Keep id validation, `REBOOK_VALID` and the `base_seq` clamp exactly as they are. Then run the guarded statement (`queries.DECISION_STATEMENTS`).
- **If it returns no rows**, classify using the flight row already read under the lock (`flight_state()`):
  - `enforce and ctx_seq > base` → `stale_write`. Same body as today: `base_seq`, `ctx_seq`, `retryable`. The event gains `"enforced_by": "relate"`.
  - else `status == 'cancelled'` or `seats_free <= 0` → `flight_unavailable`.
- The Cypher already enforces all of this:
  - `CANCEL_FLIGHT` and `HOLD_FLIGHT` check `f.ctx_seq <= $base_seq`.
  - `REBOOK_PASSENGER` checks `f.seats_free > 0 AND ($enforce = false OR (f.ctx_seq <= $base_seq AND f.status <> 'cancelled'))`.
  - The "only no-rows cause is the guard" comment in `queries.py` stays true.
- Side effect: this fixes an existing mislabel. In baseline, a rebook onto a **full** flight returns no rows and was reported as `stale_write`. Now it's `flight_unavailable`.
- Sam's case: both checks fail, and stale is classified first. The status, code and numbers `test_shared_replay` expects stay the same (409, `stale_write`, 3/5).

**A2. Read events**
- Emit from `changes_since`, `get_context` and `run_query`, **inside the lock**, after `note_read`:
  `{"type":"Read","result":"read","tool":t,"by":agent,"read_at_seq":seq,"query":name|None,"args":{non-null args},"rows":n}`.
- **Only reads the model chose.** Harness reads send `X-Read-Source: harness` and produce no event. The harness reads are:
  - `agents/loop.py`: poll, settle polls, and the per-turn `since_seq=0` read;
  - `agents/llm.py`: `ToolExecutor.followup` (`missed_connections`).

  The model's own calls go through `ToolExecutor.call` untagged.
- No events for `by == "operator"`. The UI's Run and Why? buttons and `rehearse.py` call tools as operator.
- Add `reads` and `queries` to `st.stats`, so `/admin/stats` reports them. Add a Prometheus counter `opsroom_reads_total{agent,tool,query}`. Raise the `st.history` cap from 500 to 2000.
- `scripts/watch_events.py` `fmt()` crashes on events without `id`/`kind`, so add a one-line `Read` format. `rehearse.py` already tolerates them. Its quiet timer will also count reads as activity, which is fine.

**A3. Board deltas.** Every accepted write event, facts and decisions alike, carries `flights_changed: [rows]`, read under the lock via `flight_state()` after the write. This is needed because the guarded statements only `RETURN DISTINCT seq`.
- Fact → its flight (version, times, status).
- Rebook → the target flight **and** the passenger's previous flight (a seat is freed). Take the old id from the `PASSENGER_LEG` result the validation already runs.
- Cancel/hold → the target.

**A4. `GET /queries`** returns `{name: cypher}` for `queries.NAMED_QUERIES` plus the three guarded statements, so the UI shows real Cypher, not copies.

**A5. Experience for non-experts (user requirement: professional, and understandable by someone outside aviation)**

*Design read:* an operations console for non-expert viewers and technical judges, in a calm, professional, trust-first language, evolving the existing dark/light console rather than replacing it.
- Dials are VARIANCE 3, MOTION 3, DENSITY 5. Motion is used only for state changes: a new card arriving, a rejection, a highlight.
- Keep the existing amber accent and theme tokens. One radius scale.
- Vendored assets keep the page offline with no CDN:
  - Geist + Geist Mono woff2, OFL licence, in `ui/assets/`;
  - Phosphor icons as SVG files (MIT), with no hand-drawn icons.

**Story view and Technical view (user decision).** One switch in the header, remembered in `localStorage` (guarded), with the URL `#view=technical`. Both views render from the same `S` state.

**Story view (the default)** is written for someone who has never worked in an airline.
- **Intro panel** when the page is empty. It names the problem in two short plain sentences:
  - "When software agents share information, the dangerous mistake is acting on news that changed a second ago."
  - "Watch three agents handle a delayed flight without ever talking to each other."

  Primary CTA **Watch it** (replay, needs no key). Secondary **Run it live** (shown only when agents are connected).
- **Narrator line** at the top: "Now: …". One plain sentence per event, live and in replay. It says what happened *and why it matters*, and names people rather than ids. Examples:
  - "The plane flying F12 is also scheduled to fly F34 and F56 next, so those are late too."
  - "The passenger desk tries to put Sam on F56. It's working from information that's now out of date: F56 was cancelled two steps ago."
  - "Relate refuses the change. Nothing is saved."
- **Agents shown as roles with a one-line job:**
  - Operator (a person): "reports the first delay".
  - Aircraft planner: "works out which later flights the same plane is late for".
  - Crew scheduler: "checks crews don't work past their legal hours".
  - Passenger desk: "finds new flights for people who miss a connection".
- **Cards lead with a human sentence.** Ids, kinds and versions are hidden. A rejected write reads: "Blocked by Relate: this change was based on old information."
- **Flight board in plain words:** "Flight F56 · San Francisco to Seattle · Cancelled", "90 min late", "5 seats left". Use city names, with codes secondary.
- **Glossary popovers** on the few unavoidable terms: connection, crew duty limit, rebook, version.
- **End-of-run summary** (live and replay). Two columns: "With the shared graph (Relate)" vs "Without it". The data comes from the recorded baseline replay, or from the live run in the other mode.
  - Sam: "asked a person for help" vs "booked onto a cancelled flight".
  - Priya: "rebooked to SFO, 17 km from Oakland".

  This is the single clearest statement of Relate's value.
- **Why? in Story view:** "Priya was moved because: F12 was 90 min late (reported by the operator) and F34 was also late (reported by the aircraft planner). The passenger desk never spoke to either; it read their reports from the graph."

**Technical view** = everything in A2–A4: ids, read chips by version, Cypher from `/queries`, the guard clause on the rejection card, the version column, `based on` chips.

**Copy rules (both views):**
- no unexplained acronym or id in Story view;
- no em-dashes;
- sentences under about 20 words;
- one consistent name per agent across the narrator, lanes, Why? and the summary.

Captions and narrator strings live in one `COPY` table in the JS, keyed by event pattern, so wording can be reviewed in one place.

**Asset split:** the page grows too big for one file. Split it into `ui/index.html`, `ui/styles.css`, `ui/app.js`, `ui/graph.js` (B) and `ui/assets/`, still with no build step. `context_service/app.py` currently serves only `UI_FILE` at `/`, so mount `StaticFiles` for `ui/` (e.g. `/ui/…`) and keep `/` serving `index.html`.

**A6. Console mechanics (`ui/app.js`)**
- **Render refactor first.** `addEvent()` is the single entry point, but it calls `refreshSoon()` (live `/flights` and `/admin/stats`) and animates off wall-clock `ts`.
  - Split it into a pure `applyEvent(e)` that updates `S` and the DOM, plus a live-only layer.
  - The flight board is driven by `flights_changed`. `/flights` is used only for the initial load and after a reconnect.
  - Counters come from the events themselves.
- **"How it works" strip** above the timeline. It's prominent in the empty state and collapses to one line during a run:
  `① Agents never message each other · ② They read the graph and note its version · ③ Every write says which version it saw. If the flight changed since, Relate rejects it.`
- **Read chips, positioned by version.** A read with `read_at_seq = N` renders as a muted chip in that agent's lane, in a band **between row N and row N+1**: `read v3 · alternatives(P9) · 1 row`.
  - Consecutive reads in one band collapse to "3 reads", expandable.
  - Clicking a chip shows the named query's Cypher from `/queries`.
  - This is what makes staleness visible: Sam's "read v3" chip sits above D1 at v5.
- **Rejection card = guard explainer.**
  ```
  REJECTED BY RELATE (nothing written)
  Based on graph version 3 · F56 changed at version 5 by D1 (crew)
  WHERE f.ctx_seq <= $base_seq     →  5 <= 3  →  false
  ```
  - The `WHERE` line is the real clause from `/queries`, with the failing term highlighted.
  - In baseline, the Conflict card shows the same clause with "guard off (`$enforce = false`): written anyway".
- **Plain labels:**
  - "Store seq" → "Graph version"
  - "Stale blocked" → "Outdated writes blocked"
  - Flight `ver` → "Version" (tooltip: "goes up every time an agent writes about this flight")
  - New counters: Reads, Named queries
- **Glossary tooltips** for version, fact, decision, based on, outdated write.
- **Keep:** the story strip, Why? (live), `/#why=D2`, the theme toggle, the mode toggle. No regressions at the current widths.

### Observability (Must, ~1 day), Compose only: `docker compose --profile obs up`
- **Seams:**
  - New `agents/tracing.py`: a `NullTracer`, plus a `LangfuseTracer` behind a guarded import.
  - New `agents/metrics.py`: prometheus_client objects, plus `start_http_server` when `METRICS_PORT` is set.
  - `ModelClient.run_model_with_tools` gains `role`, `mode` and `tracer` arguments. `loop.py` passes the mode from the `changes_since` envelope. Update `tests/test_llm_loop.py`.
- **Langfuse instrumentation** (`agents/llm.py`):
  - One trace per turn, `turn:<role>`, with metadata `epoch`, `mode`, `latest_seq`.
  - One generation per `responses.create`: model, input, output, and usage read via `getattr`, since test fakes have none.
  - One span per tool call: name, args, result, error code. The nudge is a span event.
  - It does nothing if `LANGFUSE_PUBLIC_KEY` is unset. When keys are set, it checks `LANGFUSE_HOST/api/public/health` at the **start of each turn until the first success**. Langfuse may start after the agents, and failures log once instead of spamming exporter errors.
  - Pin the `langfuse` v3 SDK (OTel-based: `get_client`, `start_as_current_span`, `start_as_current_generation`, `usage_details`) together with the server image.
- **Agent metrics:**
  - `opsroom_agent_turns_total{role}`
  - `opsroom_agent_tool_calls_total{role,tool,outcome}`
  - `opsroom_agent_model_seconds{role}`
  - `opsroom_agent_tokens_total{role,type}`
  - `opsroom_agent_nudges_total{role}`

  Compose sets `METRICS_PORT=9100` on each agent (always on, cheap).
- **Compose (`profiles: [obs]`):**
  - Services: `prometheus`, `grafana`, `langfuse-web`, `langfuse-worker`, `langfuse-postgres`, `langfuse-clickhouse`, `langfuse-redis`, `langfuse-minio`.
  - Base the Langfuse services on Langfuse's reference compose for the pinned version. Web and worker both need `DATABASE_URL`, `NEXTAUTH_SECRET`, `NEXTAUTH_URL`, `SALT`, `ENCRYPTION_KEY` (64 hex chars), `CLICKHOUSE_URL`, `CLICKHOUSE_MIGRATION_URL`, `CLICKHOUSE_USER/PASSWORD`, `CLICKHOUSE_CLUSTER_ENABLED=false`, `REDIS_*`, and `LANGFUSE_S3_EVENT_UPLOAD_*` pointing at MinIO.
  - Headless init (`LANGFUSE_INIT_ORG_ID`, `_PROJECT_ID`, `_PROJECT_PUBLIC_KEY/SECRET_KEY`, `_USER_EMAIL/PASSWORD`) pre-creates the project and keys. Agents get the same keys plus `LANGFUSE_HOST=http://langfuse-web:3000` via `${…:-}` defaults, so zero clicks are needed.
  - Published on 127.0.0.1 only: Langfuse 3000, Grafana 3001, Prometheus 9090. MinIO, ClickHouse, Postgres and Redis stay unpublished. (Langfuse's sample maps MinIO to 9090, which would clash.)
  - All images pinned to exact tags at least 2 weeks old.
- **Prometheus** (`docker/obs/prometheus.yml`) scrapes `context:8000` and `agent-{aircraft,crew,passenger}:9100`.
- **Grafana** (`docker/obs/grafana/`): provisioned datasource and dashboard, anonymous Viewer. Panels:
  - outdated writes blocked by agent; conflicts by mode;
  - reads by agent/query; read→write lag (`opsroom_context_lag_seq`);
  - tool latency p50/p95; Relate ms by query;
  - agent turns, tool calls by outcome, tokens; nudges.
- **Not in scope:** observability for the native `dev_up.sh` stack (documented as Compose-only).
- `.env.example` gains an obs block with demo-only credentials, marked local only.

### C. Guided replay (~1 day)
- **Recording:** `scripts/rehearse.py --record PATH` saves, only when the run is fully clean (the same rule as `--snapshot`):
  - the `/flights` snapshot taken right after reset, before K1;
  - every event, with its `ts`;
  - the **`why` rows for every accepted decision**, because Why? can't query a live store during replay.

  Commit `ui/replay-shared.json` and `ui/replay-baseline.json`. They go under `ui/` because `.dockerignore` excludes `examples/` and the image copies only `context_service/`, `agents/` and `ui/`.
- **Serving:** `GET /replay/{mode}`.
- **UI:**
  - "Walk me through it" button, plus a `#replay=shared|baseline` hash.
  - Replay feeds recorded events through the same `applyEvent`.
  - Controls: Next, Back, and Autoplay (real gaps capped at about 1.5 s).
  - Caption bar with one plain sentence per step, keyed by event type and beat. Example: "The passenger agent reads alternatives at version 3. It can't know the crew agent is about to cancel F56."
  - Persistent badge: **"Replay of a recorded live run"**.
  - Why? uses the recorded rows and is labelled "recorded answer from Relate".
  - While replaying, the live SSE is closed, `clearRun` on reconnect is off, and Run/Reset/mode are disabled.
  - Back = clear `S` and re-apply events 0..n-1.
- **No key needed under Compose:**
  - `LLM_API_KEY`/`LLM_MODEL` change from `${…:?}` to `${…:-}`.
  - When either is empty, `agents/loop.py` logs "no LLM key: agent idle; console replay still works" once and sleeps. It no longer crashes in `ModelClient()`.
  - Result: `docker compose up` with no `.env` gives a working replay-only console. (My call: it lowers the bar for judges.)

### B. Live graph panel (Good-to-have, ~2 days, cut line)
- A **Timeline | Graph** tab switch in the main area. It is fed by the same `applyEvent`, so it works live and in replay.
- Hand-rolled inline SVG with a fixed layered layout, which is deterministic on video:
  - Agents (left) → Facts/Decisions in `seq` order (middle) → Flights with a ticking version badge (right).
- Edges use the real relationship types:
  - `POSTED` (agent→fact), `MADE` (agent→decision);
  - `ABOUT` (fact→flight), `AFFECTS` (decision→flight);
  - `BASED_ON` (decision→fact).
- New items fade in. A rejected write shows as a dashed red `AFFECTS` edge that fades out ("nothing written").
- Why? highlights the traversal path.

### Docs and housekeeping
- On approval:
  - save this design to `docs/superpowers/specs/2026-11-30-console-relate-observability-design.md`;
  - write the step-by-step implementation plan before coding;
  - commit on `main` only when asked; the user pushes.
- `README.md`:
  - make the guard paragraph accurate (Relate's write matches no rows; the service only labels the rejection);
  - console section;
  - new "Observability" section (`--profile obs`, URLs, what each panel answers);
  - replay mode;
  - test count.
- `CLAUDE.md`: architecture and commands.
- Retake `docs/img/console.png`. Update `docs/demo-shot-list.md` (read chip, guard line, graph tab).

## Critical files
- `context_service/app.py`: guard classification, read events, `flights_changed`, `/queries`, `/replay/{mode}`, stats and metrics, history cap
- `context_service/queries.py`: reused as-is (`NAMED_QUERIES`, `DECISION_STATEMENTS`, `PASSENGER_LEG`)
- `ui/index.html` split into `ui/styles.css`, `ui/app.js`, `ui/graph.js`, `ui/assets/` (vendored fonts and icons): Story/Technical views, render refactor, C, B
- `context_service/app.py` also mounts `StaticFiles` for `ui/`
- `agents/llm.py`, `agents/loop.py`, new `agents/tracing.py`, new `agents/metrics.py`
- `docker-compose.yml`, new `docker/obs/` (Prometheus config, Grafana provisioning and dashboard JSON)
- `scripts/rehearse.py` (`--record`), `scripts/watch_events.py` (`Read` format)
- `pyproject.toml` and `uv.lock` (`langfuse`), `.env.example`, `README.md`, `CLAUDE.md`, `docs/demo-shot-list.md`
- `tests/test_replay.py`, `tests/test_llm_loop.py`

## Verification
1. `uv run pytest`. The existing tests pass unchanged, except `test_llm_loop` (signature only). The summary must show **0 skipped**. New tests:
   - shared: Sam's rejection comes from the Cypher path (patch-free check: event `enforced_by == "relate"`), and stats are unchanged;
   - baseline rebook onto a full flight → `flight_unavailable`, not `stale_write`;
   - model reads emit `Read` events with the right `read_at_seq`, query and agent; harness-tagged and operator reads emit none;
   - every accepted write has `flights_changed`, and Priya's rebook includes both F34 and her old leg's flight;
   - `/queries` covers every `NAMED_QUERIES` key plus the 3 guarded statements; `/replay/shared` serves JSON;
   - LLM loop: `NullTracer` by default; a fake tracer records 1 trace per turn, 1 generation per model call and 1 span per tool call.
2. `docker compose config` and `docker compose --profile obs config` both validate. A default `up` starts exactly today's 5 services. `up` with no `.env` → the console serves and the agents idle.
3. Live `docker compose --profile obs up --build`, one shared run and one baseline run:
   - read chips appear in the right bands;
   - the rejection card shows the real clause and `5 <= 3 → false`;
   - Grafana panels populate;
   - Langfuse shows `turn:passenger` with the stale-write tool span.
4. `uv run python scripts/rehearse.py --mode shared --runs 3` and `--mode baseline --runs 3` give the same outcomes as the README table.
5. Replay with the agents stopped: `/#replay=shared` and `/#replay=baseline` step through every beat. Back works, Why? works, and the badge stays visible.
6. Browser at 1728×1117 (the video size), light and dark themes. No layout regressions at narrow widths. Works offline: no external requests in the network tab.
7. **Comprehension check, the real acceptance test for the UI.** Show the Story-view replay to someone outside aviation and software (the user arranges this). Without help, they should be able to answer:
   - Why was F56 cancelled?
   - Why was Sam's change blocked, and by what?
   - What would have gone wrong without the shared graph?

   Fix any copy they stumble on. Before that, run a copy self-audit of every visible string against the copy rules.
