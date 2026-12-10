# 04 Incident and user flows

**Headline:** one operator fact sets off five beats. In shared mode, the store catches the passenger desk acting on an old read. In baseline, the same mistake lands as a conflict. The console tells that story live or from a recording.

## The story at a glance

Each arrow is a write to the graph that wakes the next agent. No agent calls another.

```mermaid
flowchart LR
    OP(["Operator<br/>F12 is 90 min late"]) --> AC["Aircraft planner<br/>delays F34, F56"]
    AC --> CR["Crew scheduler<br/>cancels F56"]
    AC --> PX["Passenger desk<br/>plans rebooks<br/>(reads at seq 3)"]
    PX --> OL["Olivia onto F34<br/>accepted"]
    PX --> SAM{"Sam onto F56?<br/>F56 changed since"}
    CR -. "cancel lands first" .-> SAM
    SAM -- shared --> REJ["Relate rejects<br/>stale write"]
    SAM -- baseline --> BAD["booked on a<br/>cancelled flight"]

    classDef ac fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef cr fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef px fill:#fef3c7,stroke:#d97706,color:#78350f
    classDef ok fill:#ecfdf5,stroke:#059669,color:#064e3b
    classDef bad fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
    class AC ac
    class CR cr
    class PX,SAM px
    class OL,REJ ok
    class BAD bad
```

The whole demo is the fork on the right: same agents, same timing, and only the guard differs.

## The incident, shared mode

The seq numbers below come from the committed recording. A live run can differ by a seq or two, but the order holds.

```mermaid
sequenceDiagram
    autonumber
    actor OP as Operator
    box transparent 3 agents, separate processes, no channel between them
    participant AC as Aircraft planner
    participant CR as Crew scheduler
    participant PX as Passenger desk
    end
    participant G as Graph (Relate)

    rect rgba(120, 120, 120, 0.08)
    Note over OP,G: Delay reported
    OP->>G: K1 delay F12 +90 (seq 1)
    CR->>G: crews_over_limit @1: no rows, no action
    end

    rect rgba(37, 99, 235, 0.08)
    Note over OP,G: Cascade
    AC->>G: cascade F12 @1
    AC->>G: K2 delay F34, K3 delay F56 (seq 2, 3)
    end

    rect rgba(22, 163, 74, 0.08)
    Note over OP,G: Both react. Passenger desk reads first, crew cancels after.
    PX->>G: missed_connections, alternatives @3
    Note right of PX: plan: Olivia to F34, Sam to F56
    CR->>G: crews_over_limit @3: C7 60 min over
    CR->>G: K4 crew_timeout, D1 cancel F56 (seq 4, 5)
    end

    rect rgba(217, 119, 6, 0.08)
    Note over OP,G: Passenger desk acts on its seq 3 read
    PX->>G: D2 rebook Olivia onto F34, base 3
    G-->>PX: accepted (F34 last changed at 2)
    rect rgba(220, 50, 50, 0.18)
    PX->>G: D3 rebook Sam onto F56, base 3
    G-->>PX: 409 stale_write (F56 changed at 5)
    end
    end

    rect rgba(120, 120, 120, 0.08)
    Note over OP,G: Recover
    PX->>G: get_context F56, alternatives Sam @8
    PX->>G: K7 note: operator, help Sam (seq 9)
    end
```

`@n` is the `read_at_seq` of a model read. The red step is the guard firing. D3 burned its id but left nothing in the store. To keep the picture readable, the diagram leaves out the `missed_connection` facts K5 and K6 (seq 6, 8) posted before each rebook, and the 10 s `DEMO_STAGGER` that holds the first rebook.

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

Everything up to D3 is identical. At D3 `$enforce = false`, so the guard is skipped and Sam is booked onto a cancelled flight. The service counts it as a **conflict** (a rebook onto a cancelled flight, or a hold on a cancelled or full flight; a rebook onto a full flight is refused in both modes). The passenger end-of-turn check fires once, because `missed_connections` still lists Sam (F56 is cancelled).

## Operator journeys in the console

```mermaid
flowchart TD
    L([Open console]) --> H{agents<br/>online?}
    H -- no --> W
    H -- yes --> C{operator picks}
    C -- Watch it --> W
    C -- Run it live --> T

    W[Load a recording] --> ST[Step or autoplay]
    T[Guard On or Off] --> RS[Reset the run]
    RS --> K1[Report F12 +90]
    K1 --> LV[Agents work,<br/>console updates live]

    ST --> SUM[Summary<br/>shared vs baseline]
    LV --> SUM
    SUM --> WHY[Why?<br/>trace a decision]
```

| Journey | Needs | Notes |
| --- | --- | --- |
| **Watch it** | only the context service | `GET /replay/{mode}` serves `ui/replay-*.json`, real recordings. The live SSE stream is closed while it plays, and a replay badge stays visible. |
| **Run it live** | 3 agents with an LLM key | Disabled until `/healthz` lists agents. `POST /admin/mode` sets the guard, `POST /admin/reset` bumps the epoch, and the operator posts K1. The summary appears after 25 s with no new event, once at least one decision has landed. |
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
