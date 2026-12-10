# 01 Data model

**Headline:** one graph holds both the world (flights, crews, passengers) and the agents' shared memory (facts and decisions). Two counters version it.

## The graph

```mermaid
flowchart LR
    subgraph World["World (seeded, 18 nodes)"]
        AP[Airport<br/>code, loc point]
        FL[Flight<br/>status, est_dep/arr,<br/>seats_free, ctx_seq]
        AC[Aircraft<br/>tail]
        CW[Crew<br/>duty_start, max_duty_min]
        PX[Passenger<br/>id, name]
    end

    subgraph Context["Shared context (written by agents)"]
        AG[Agent<br/>aircraft, crew,<br/>passenger, operator]
        FA[Fact K-n<br/>seq, kind, text]
        DE[Decision D-n<br/>seq, kind, action]
        CT[Counter ctx<br/>seq]
    end

    FL -- "FROM / TO" --> AP
    AC -- OPERATES --> FL
    FL -- NEXT_LEG --> FL
    CW -- ASSIGNED_TO --> FL
    PX -- "BOOKED_ON {leg}" --> FL
    PX -. "ORIGINALLY_BOOKED_ON {leg}" .-> FL

    AG -- POSTED --> FA
    AG -- MADE --> DE
    FA -- ABOUT --> FL
    DE -- AFFECTS --> FL
    DE -- BASED_ON --> FA
```

**Legend.** Solid lines change during an incident. The dotted `ORIGINALLY_BOOKED_ON` never changes, so reset can rebuild `BOOKED_ON` from it. `NEXT_LEG` is derived at seed time from each aircraft's flights in departure order, not typed in. `Counter` is one node with no edges: every write statement increments it in place. The seeded store has 23 nodes: the 18 world nodes, the 4 `Agent` nodes and the `Counter`.

## Versioning: two numbers

| Field | Scope | Bumped by | Read by |
| --- | --- | --- | --- |
| `Counter{id:'ctx'}.seq` | Whole store | Every accepted write, inside the write statement | Every read returns it as `read_at_seq` / `latest_seq` |
| `Flight.ctx_seq` | One flight | Any accepted fact or decision about that flight (set to the new `seq`). A rebook stamps only its target flight: the old leg's flight gets its seat back without a new `ctx_seq` | The guard: `f.ctx_seq <= $base_seq` |

Picture a library. `Counter.seq` is the stamp number on the front desk. `ctx_seq` is the stamp on each book's last edit. Your write says "I read the library at stamp 3". It passes only if this book hasn't been edited after stamp 3.

**Why per flight, not store-wide?** A store-wide check would reject every write after any change anywhere. Then the passenger desk could never rebook Olivia onto F34 just because the crew touched F56. Per-flight versions reject only the writes that really conflict.

## Write anatomy

Every write is **one Cypher statement**. It increments the counter, creates the node, applies the effect and stamps `ctx_seq`. There's no multi-statement transaction to get half-done.

| Statement | Guarded | Effect on the world |
| --- | --- | --- |
| `POST_FACT_DELAY` | no | `status = delayed`, `est_dep/arr` set to the scheduled time plus `minutes`, so a new delay replaces an earlier one rather than adding to it (a cancelled flight stays cancelled) |
| `POST_FACT_PLAIN` | no | none, only `ctx_seq` |
| `CANCEL_FLIGHT` | yes | `status = cancelled` |
| `HOLD_FLIGHT` | yes | none, only `ctx_seq` |
| `REBOOK_PASSENGER` | yes: `ctx_seq` and `status <> cancelled` (both off in baseline), plus `seats_free > 0` in both modes | moves `BOOKED_ON` for that leg; the target loses a seat, the old flight gets one back (its `ctx_seq` is not bumped) |

Facts are unguarded on purpose. A fact is an observation ("F34 is 90 min late"), so it should always land. A decision is an action on the world, so it must be based on the current world.

## Named queries (the agents' only window)

| Name | Graph feature it shows | Used by |
| --- | --- | --- |
| `cascade` | variable-length path `NEXT_LEG*1..5` | Aircraft planner |
| `crews_over_limit` | temporal arithmetic, `duration.inSeconds` | Crew scheduler |
| `crew_deadline` | `datetime + duration` | Crew scheduler |
| `missed_connections` | pattern over two legs at a hub, MCT 30 min | Passenger desk, end-of-turn check |
| `alternatives` | `point.distance <= 50 km` on a point index | Passenger desk |
| `why` | provenance: `Decision -> BASED_ON -> Fact <- POSTED <- Agent` | Console "Why?" |
| `decision_lag` | time from first fact to decision | Ops review |

Rebooked passengers drop out of `missed_connections` on their own, because their `BOOKED_ON` moved. Escalated passengers drop out because a `note` fact names them.

## Seed world (the stage for the demo)

```mermaid
flowchart LR
    ORD((ORD)) -- "F12 08:00" --> DEN((DEN))
    DEN -- "F34 11:15" --> SFO((SFO))
    SFO -- "F56 14:30" --> SEA((SEA))
    DEN -. "F90 12:15" .-> OAK((OAK))
    DEN -. "F78 15:00" .-> SFO
    SFO -. "F60 14:15" .-> SEA
```

| Actor | Setup | Why it's there |
| --- | --- | --- |
| Aircraft N101 | flies F12 → F34 → F56 (solid line) | One delay cascades down its rotation. |
| Crew C7 | duty from 05:30, limit 700 min, on F12/F34/F56 | Legal on schedule (670 min). The 90-min delay puts F56 at 760 min, 60 over. |
| Olivia (P1) | F12 → F90 to Oakland | Misses F90 at DEN. F34 to SFO (17 km from OAK) is her alternative. |
| Sam (P9) | F34 → F60 to Seattle | Misses F60 at SFO. F56 looks like his alternative until the crew cancels it. |

Keep P1 sorting before P9 by name: `missed_connections` orders by name, and the drift scene relies on Olivia being handled first.

## Rules for changing the model

- Add a new decision kind only with its own guarded statement in `DECISION_STATEMENTS`, its label in `tools_schema.py`, and a test.
- Never add a world mutation to `post_fact`. Actions go through `record_decision` so they're guarded.
- Add a column to `_FLIGHT_ROW_COLUMNS`, not to one query. `/flights` and the per-write `flights_changed` rows share it.
- Rebuild `data/opsroom/` with `uv run python seed/seed.py` (no `relate serve` running), and re-run the suite.
