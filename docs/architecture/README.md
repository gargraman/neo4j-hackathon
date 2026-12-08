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

## System view

```mermaid
flowchart TB
    subgraph People
        direction LR
        OP([Operator<br/>browser])
        DEV([Developer<br/>scripts])
    end

    subgraph Agents["Agents x3 (one image, ROLE env)"]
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

1. **The database enforces the guard.** `CANCEL_FLIGHT`, `HOLD_FLIGHT`, `REBOOK_PASSENGER` only match when `$enforce = false OR f.ctx_seq <= $base_seq`. Python only labels the empty result. See [02](02-write-path.md).
2. **One lock serialises every read and write.** That makes `read_at_seq` a true snapshot and makes `Counter.seq` gap-free.
3. **`base_seq` is clamped to the agent's last real read.** A model can't skip the guard by sending a big number.
4. **Every id is validated before any write.** A bad id gives a 4xx with a hint, never a partial write.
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
| In-memory epoch, history (last 2000 events), read floors | A service restart resets the epoch to 1 and forgets read floors. Agents then re-read from 0. | Persist epoch and floors as graph nodes. |
| `post_fact` is unguarded | Facts always land and bump `ctx_seq`. That's the intent, because facts are observations, not actions. | None needed. Know it before adding a new decision kind. |
| Single store, single writer | No horizontal scale for writes. | Out of scope. Relate's directory mode is the point of the demo. |
| Demo staging knobs (`DEMO_STAGGER_SECONDS`) | The race is staged for repeatability. | Set to 0 for a natural race. Disclosed in the README. |
