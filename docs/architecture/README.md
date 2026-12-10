# Ops Room architecture

**In one line:** three LLM agents work an airline delay without ever talking to each other. Each one reads and writes one shared, versioned graph. The graph itself refuses any write based on a stale read.

Think of a shared whiteboard in a control room, with one rule. Before you write on a flight's corner, you say which version of the board you last read. If someone changed that corner since then, the marker won't write. Relate is the board, and the rule is a `WHERE` clause.

This folder is the dev team's map. The full design rationale is in [`ops-room-design-document.md`](../../ops-room-design-document.md). Where the two disagree, trust the code and these pages.

| Page | Read it when you touch |
| --- | --- |
| [01 Data model](01-data-model.md) | `seed/`, any Cypher, the versioning fields |
| [02 Guarded write path](02-write-path.md) | `context_service/app.py` writes, `queries.py` guarded statements |
| [03 Agent runtime](03-agent-runtime.md) | `agents/` (loop, wake rules, tool loop, staging knobs) |
| [04 Incident and user flows](04-flows.md) | the demo story, the console, replay, rehearsal |
| [05 Deployment and operations](05-deployment.md) | Compose, ports, data lifecycle, metrics, traces |

Every mermaid diagram on these pages is also exported as a JPEG in [`img/`](img/), named `<page>--<section>.jpg`, for slides and the Devpost gallery. The mermaid source is the master copy. After editing a diagram, regenerate the JPEGs with any mermaid renderer.

## Three agents, one shared graph

The Aircraft planner, Crew scheduler and Passenger desk are three separate agent processes. Each has its own prompt, its own wake rule and its own model turns. They share no memory and have no channel to each other: no messages, no handoffs, no orchestrator. Relate is the only thing they have in common. It serves as world model, shared memory and write arbiter.

```mermaid
flowchart TB
    AC["Aircraft planner<br/>process 1"]
    CR["Crew scheduler<br/>process 2"]
    PX["Passenger desk<br/>process 3"]

    subgraph REL["Relate: one shared, versioned graph"]
        direction LR
        W[("World<br/>flights, aircraft,<br/>crew, passengers")]
        C[("Shared context<br/>Facts, Decisions,<br/>ctx_seq")]
        GU{{"guard in Cypher<br/>ctx_seq ≤ base_seq"}}
        GU -- "commit<br/>or 0 rows" --> C
    end

    AC -- "cascade" --> W
    AC -- "delay facts" --> C
    CR -- "crews_over_limit" --> W
    CR -- "crew_timeout" --> C
    CR == "cancel_flight" ==> GU
    PX -- "missed_connections,<br/>alternatives" --> W
    PX -- "missed_connection,<br/>note" --> C
    PX == "rebook_passenger" ==> GU

    classDef ac fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef cr fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef px fill:#fef3c7,stroke:#d97706,color:#78350f
    classDef store fill:#f3f4f6,stroke:#6b7280,color:#111827
    classDef guard fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
    class AC ac
    class CR cr
    class PX px
    class W,C store
    class GU guard
    linkStyle 1,2 stroke:#2563eb,stroke-width:2px
    linkStyle 3,4 stroke:#16a34a,stroke-width:2px
    linkStyle 5 stroke:#16a34a,stroke-width:4px
    linkStyle 6,7 stroke:#d97706,stroke-width:2px
    linkStyle 8 stroke:#d97706,stroke-width:4px
```

**Legend.** Thin arrows are named-query reads and unguarded fact writes. Thick arrows are decisions, and they only commit if the flight's `ctx_seq` hasn't moved past the agent's read. Every arrow passes through the context service's 5 tools ([system view](#system-view)). Agents never write Cypher.

**How an agent learns what the others did.** Each agent polls `changes_since(last_seq)` over the shared context. A change wakes it only if it matches its wake rule. The `read_at_seq` it got back becomes the `base_seq` on its next decision. So the graph acts as a blackboard and also as the optimistic-concurrency token.

| Agent | Wakes on | Asks Relate (graph feature) | Writes |
| --- | --- | --- | --- |
| **Aircraft planner** | any delay fact by someone else (incl. the operator's) | `cascade`: variable-length path `NEXT_LEG*1..5` down the tail's day | `delay` facts on downstream legs |
| **Crew scheduler** | any delay fact by someone else | `crews_over_limit`: duty minutes via `duration.inSeconds(duty_start, est_arr)` against the limit | `crew_timeout` fact, then guarded `cancel_flight` |
| **Passenger desk** | delay facts by the Aircraft planner, or a `cancel_flight` | `missed_connections`: two-leg hub pattern under a 30 min MCT. `alternatives`: `point.distance` ≤ 50 km on a point index. `get_context` after a rejection. | `missed_connection` facts, guarded `rebook_passenger`, a `note` when nothing works |

The operator's console adds a fourth read, `why`. It walks `Decision-[:BASED_ON]->Fact<-[:POSTED]-Agent`, so every action can be traced back to the facts and the agent behind it. Query detail is in [01](01-data-model.md#named-queries-the-agents-only-window), and wake rules and the turn loop are in [03](03-agent-runtime.md).

## System view

```mermaid
flowchart TB
    subgraph People
        direction LR
        OP([Operator<br/>browser])
        DEV([Developer<br/>scripts])
    end

    subgraph Agents["3 independent agents, no channel between them"]
        direction LR
        AC[Aircraft planner]
        CR[Crew scheduler]
        PX[Passenger desk]
    end

    LLM[(OpenAI<br/>Responses API)]

    subgraph CS["context_service :8100 (only Relate client)"]
        direction LR
        UI[console<br/>ui/ static]
        ADMIN["admin, queries,<br/>replay, metrics"]
        BUS[event bus<br/>/events SSE]
        TOOLS[5 tools<br/>/tools/*]
        LOCK{{one asyncio.Lock}}
        TOOLS -- "events" --> BUS
        TOOLS --> LOCK
    end

    REL[(relate serve<br/>directory store :7474)]

    OP -- "load page" --> UI
    OP -- "delay F12, mode, reset" --> TOOLS
    OP -- "subscribe SSE" --> BUS
    DEV -- "rehearse, watch" --> ADMIN
    Agents -- "tool calls<br/>X-Agent-Id, X-Epoch" --> TOOLS
    Agents -. "model turns" .-> LLM
    LOCK -- "Query API v2" --> REL

    classDef ac fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef cr fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef px fill:#fef3c7,stroke:#d97706,color:#78350f
    class AC ac
    class CR cr
    class PX px
```

**Legend.** Arrows point from caller to callee. They are the only paths. Agents never call each other or Relate. The console never calls Relate. Only the context service holds a Relate client.

## Components: why each one exists

| Component | Owns | Why it matters | Hard constraint |
| --- | --- | --- | --- |
| **Relate** (`relate serve`) | World graph + shared memory + version counters | It's the arbiter. The stale-write guard runs inside its write statement. | One writer per directory store. Never serve `data/opsroom/` directly. |
| **Context service** (`context_service/app.py`) | The 5 tools, id validation, `base_seq` clamp, epoch, events | It's the only Relate client, so every rule is applied at one choke point. | One process, one lock. All in-memory state (epoch, history, read floors) dies with the process. |
| **Query catalogue** (`queries.py`) | Every Cypher statement, named and guarded | Agents pick queries by name. They never write Cypher, so the attack surface is 7 reads and 5 writes. | The guard clause `f.ctx_seq <= $base_seq` must stay in the Cypher. |
| **Tool schema** (`tools_schema.py`) | The 5 strict OpenAI function tools | One contract shared by service and agents. | `tests/test_agents_static.py` pins the enum to the service. Change both together. |
| **Agents** (`agents/`) | Wake rules, settle window, model tool loop | They make the judgement calls (cascade, cancel, rebook). | Stateless across turns: only `last_seq` and `epoch` survive. |
| **Console** (`ui/`) | Story/Technical views, Graph tab, replay | It makes the invisible rejection visible to a non-expert. | No build, no CDN. Copy rules are tested (no em/en dashes, no ids in Story). |
| **Obs profile** (`docker/obs/`) | Prometheus, Grafana, Langfuse | It answers "did the guard fire, and what did it cost". | Opt-in. Tracing must never break a turn. |

## The five invariants (break one and the demo's claim breaks)

1. **The database enforces the guard.** `CANCEL_FLIGHT`, `HOLD_FLIGHT`, `REBOOK_PASSENGER` only match when `$enforce = false OR f.ctx_seq <= $base_seq` (the rebook also folds `status <> 'cancelled'` into the guard and always needs a free seat). Python only labels the empty result. See [02](02-write-path.md).
2. **One lock serialises every read and write.** That makes `read_at_seq` a true snapshot and makes `Counter.seq` gap-free.
3. **`base_seq` is clamped to the agent's last real read.** A model can't skip the guard by sending a big number.
4. **Every id is validated before any write.** A bad id gives a 4xx with a hint, never a partial write. Known gap: `post_fact` does not validate `passenger_id`.
5. **Epoch fences resets.** A write carrying an old `X-Epoch` gets 409 `epoch_changed`. Fact ids restart at K1 after a reset, so id checks alone can't catch a stale write.

## Shared vs baseline: the A/B

| | `shared` | `baseline` |
| --- | --- | --- |
| Guard (`$enforce`) | on | off |
| Agents, prompts, feed, timing | same | same |
| Sam's rebook onto cancelled F56 | rejected, `stale_write` | accepted, counted as a **conflict** |
| Metric to watch | `opsroom_stale_writes_rejected_total` | `opsroom_conflicting_actions_total{mode="baseline"}` |

Only one variable changes. That's what makes the comparison honest.

## Known limits (deliberate for a hackathon, not for production)

| Limit | Impact | Way out, if this ever grows up |
| --- | --- | --- |
| Global lock over every tool call | Throughput is one Relate round trip at a time. Fine for 3 agents. | Lock per flight, or rely on the guard alone and drop the read snapshot. |
| In-memory epoch, history (last 2000 events), read floors | A service restart resets the epoch to 1 and forgets read floors. Agents whose epoch was above 1 re-read from 0; one already on epoch 1 keeps its `last_seq`. The store is not reset, so `seq` carries on. | Persist epoch and floors as graph nodes. |
| `post_fact` is unguarded | Facts always land and bump `ctx_seq`. That's the intent, because facts are observations, not actions. | None needed. Know it before adding a new decision kind. |
| Single store, single writer | No horizontal scale for writes. | Out of scope. Relate's directory mode is the point of the demo. |
| Demo staging knobs (`DEMO_STAGGER_SECONDS`) | The race is staged for repeatability. | Set to 0 for a natural race. Disclosed in the README. |
