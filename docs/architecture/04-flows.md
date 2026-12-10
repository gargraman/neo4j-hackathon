# 04 Incident and user flows

**Headline:** one operator fact sets off five beats. In shared mode, the store catches the passenger desk acting on an old read. In baseline, the same mistake lands as a conflict. The console tells that story live or from a recording.

## The incident, shared mode

The seq numbers below come from the committed recording. A live run can differ by a seq or two, but the order holds.

```mermaid
sequenceDiagram
    autonumber
    actor OP as Operator
    participant AC as Aircraft planner
    participant CR as Crew scheduler
    participant PX as Passenger desk
    participant G as Graph (Relate)

    Note over AC,PX: 3 separate agent processes. No arrow between them: every write lands in the graph.
    OP->>G: K1 delay F12 +90 (seq 1)
    Note over AC,CR: both wake on K1
    CR->>G: crews_over_limit @1: no rows, no action
    AC->>G: cascade F12 @1
    AC->>G: K2 delay F34, K3 delay F56 (seq 2, 3)
    Note over CR,PX: wake on K2/K3 after the settle window
    PX->>G: missed_connections, alternatives x2 @3
    Note right of PX: Olivia: F34<br/>Sam: F56
    CR->>G: crews_over_limit @3: C7 60 min over on F56
    CR->>G: K4 crew_timeout F56 (seq 4)
    CR->>G: D1 cancel F56 (seq 5, F56 ctx_seq 5)
    Note over PX: first rebook held by DEMO_STAGGER 10 s
    PX->>G: K5 missed_connection Olivia (seq 6)
    PX->>G: D2 rebook Olivia onto F34, base 3
    G-->>PX: accepted, seq 7 (F34 ctx_seq was 2)
    PX->>G: K6 missed_connection Sam (seq 8)
    rect rgba(220, 50, 50, 0.15)
    PX->>G: D3 rebook Sam onto F56, base 3
    G-->>PX: 0 rows: 409 stale_write (5 ≤ 3 is false)
    end
    PX->>G: get_context F56, alternatives Sam @8
    G-->>PX: no workable flight
    PX->>G: K7 note on F60: operator, help Sam (seq 9)
```

`@n` is the `read_at_seq` of a model read. The shaded step is the guard firing. D3 burned its id but left nothing in the store.

The console's story strip has five beats, derived in `state.js` `deriveBeats`:

| Beat | Meaning | Lit by |
| --- | --- | --- |
| 1 | The operator reports the delay | K1, `delay` by operator |
| 2 | The delay cascades down the aircraft's day | aircraft `delay` facts |
| 3 | The crew limit forces a cancel | `cancel_flight` |
| 4 | Shared: Relate blocks the outdated write. Baseline: the clash lands. | `stale_write` rejection, or an accepted `conflict` |
| 5 | Olivia is rebooked | accepted, non-conflicting `rebook_passenger` for P1 |

**Why D2 passes and D3 fails with the same `base_seq` 3.** The guard is per flight. F34 last changed at seq 2, so 2 ≤ 3 passes. F56 changed at seq 5 (the cancel), so 5 ≤ 3 fails. That's the per-flight versioning from [01](01-data-model.md) doing its job.

## Baseline mode: same flow, one line different

Everything up to D3 is identical. At D3 `$enforce = false`, so the guard is skipped and Sam is booked onto a cancelled flight. The service counts it as a **conflict** (a decision on a cancelled or full flight). The passenger end-of-turn check fires once, because `missed_connections` still lists Sam (F56 is cancelled).

## Operator journeys in the console

```mermaid
flowchart TD
    L[Open 127.0.0.1:8100] --> H{agents listed<br/>in /healthz?}
    H -- no --> W
    H -- yes --> C{operator picks}
    C -- Watch it --> W
    C -- Run it live --> T

    subgraph Replay["Watch it: replay"]
        W[GET /replay/mode<br/>live SSE closed] --> ST[Back, Next, Autoplay<br/>badge always visible]
    end

    subgraph Live["Run it live"]
        T[set On/Off<br/>POST /admin/mode] --> RS[POST /admin/reset<br/>epoch + 1]
        RS --> K1[operator fact<br/>F12 +90]
        K1 --> LV[SSE drives story,<br/>timeline, board]
        LV --> Q[quiet 25 s<br/>after a decision]
    end

    ST --> SUM[Summary card<br/>shared vs baseline]
    Q --> SUM
    SUM --> WHY[Why? on a decision<br/>run_query why]
```

| Journey | Needs | Notes |
| --- | --- | --- |
| **Watch it** | only the context service | Steps through `ui/replay-*.json`, real recordings. Live stream closed while it plays. |
| **Run it live** | 3 agents with an LLM key | Disabled until `/healthz` lists agents. Mode toggle applies to the next run. |
| **Story ↔ Technical** | nothing | Technical adds ids, versions, read chips and the guard clause with its numbers filled in. |
| **Why?** | a decision | One `why` traversal: decision → facts → reporting agents. `#why=D2` deep-links it. |

## Console data flow

```mermaid
flowchart LR
    SSE["/events?replay=1<br/>live"] --> APP[app.js<br/>DOM, live + replay layer]
    REC["/replay/mode<br/>recording"] --> APP
    FL["/flights<br/>board seed"] --> APP
    APP -- "applyEvent(state, e)" --> RED[state.js<br/>pure reducer]
    RED -- "state" --> APP
    APP --> V1[Story strip + narrator<br/>copy.js]
    APP --> V2[Timeline / Graph tab<br/>graph.js]
    APP --> V3[Flight board]
```

- **`state.js` is pure:** events in, state out. No DOM, no network, no clock. Live, replay and tests all feed it the same events, so a replay renders exactly like the run it recorded.
- **`flights_changed`** on each accepted write keeps the board current without polling.
- **Replay isolation:** while a replay runs, the reducer applies only events tagged `replay: true`. A live event can't leak into a recording.
- **Copy rules** are part of the contract: no em or en dashes in `ui/`, no ids in Story, agents named exactly Operator, Aircraft planner, Crew scheduler, Passenger desk.

## Developer flows

| Goal | Command | Writes |
| --- | --- | --- |
| Prove the story without an LLM | `uv run pytest tests/test_replay.py` | nothing |
| Rehearse live, 10 runs | `uv run python scripts/rehearse.py --mode shared --runs 10` | nothing |
| Re-record a replay | `... --runs 1 --record ui/replay-shared.json` | only if the run is fully clean |
| Snapshot the finished graph | `... --runs 1 --snapshot examples/after-incident.rl` | only if clean |
| Tail events | `uv run python scripts/watch_events.py` | nothing |
