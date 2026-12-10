# 03 Agent runtime

**Headline:** each agent is a stateless poller. It wakes on changes it cares about, waits for the burst to settle, re-reads everything, and runs one model turn with five tools. It remembers nothing about the world between turns.

Think of a night-shift desk worker with no notebook. Every time the phone rings, they walk to the shared board, read the whole thing again and act. That's slower than memory, but it can't drift out of date.

## The loop (`agents/loop.py`)

```mermaid
flowchart TD
    S([process start]) --> K{LLM key and<br/>model set?}
    K -- no --> I[Idle: sleep 60 s forever<br/>console replay still works]
    K -- yes --> P[Poll<br/>changes_since last_seq]
    P --> E{epoch<br/>changed?}
    E -- yes --> R[Reset<br/>last_seq = 0, re-read from 0]
    R --> W
    E -- no --> W{any change<br/>cares_about?}
    W -- no --> U
    W -- yes --> ST[Settle<br/>wait SETTLE_SECONDS]
    ST --> M{more relevant<br/>changes arrived?}
    M -- yes --> ST
    M -- no --> SN[Snapshot<br/>changes_since 0, drop own writes]
    SN --> T[Turn<br/>one model tool loop]
    T --> U[last_seq = latest_seq]
    U --> Z[sleep POLL_SECONDS]
    Z --> P
```

| Step | What it does | Why |
| --- | --- | --- |
| **Poll** | `changes_since(last_seq)` every 2 s, tagged `X-Read-Source: harness` | Harness reads don't show up as model reads in the console. |
| **Reset** | epoch in the reply differs → start from seq 0 | The store was reset. Old `last_seq` means nothing now. |
| **Wake filter** | `roles.cares_about` | Decides *whether* to act, not *what the model sees*. |
| **Settle** | wait 3 s, repeat while relevant changes keep arriving | K2 and K3 land as one turn, not two. |
| **Snapshot** | `changes_since(0)`, drop own writes | The model sees the whole incident, including K1, which never woke the passenger desk. This read also sets the clamp floor, so the model is shown exactly that read. |
| **Turn** | one model tool loop (below) | All judgement happens here. |

## Wake rules (`agents/roles.py`)

| Agent | Wakes on | Job in one line |
| --- | --- | --- |
| Aircraft planner | any `delay` fact by someone else | `cascade` the delayed flight, post a delay fact per later leg |
| Crew scheduler | any `delay` fact by someone else | `crews_over_limit`, post `crew_timeout`, `cancel_flight` |
| Passenger desk | `delay` facts **by aircraft**, or any `cancel_flight` | `missed_connections` → `alternatives` → rebook, or note the operator |

The passenger desk ignores the operator's K1 on purpose. That keeps the story in order: cascade first, then passengers. Change this and the demo order changes (see the root `CLAUDE.md`, "Demo determinism").

## One turn (`agents/llm.py`)

```mermaid
flowchart TD
    A[system prompt + rendered changes] --> B[responses.create<br/>tools = 5 strict tools]
    B --> C{function calls?}
    C -- yes --> D[ToolExecutor.call<br/>POST /tools/name<br/>header X-Epoch]
    D --> E{"after the round: epoch_changed,<br/>reply epoch differs,<br/>or 2nd stale_write?"}
    E -- yes --> X[end turn<br/>2nd stale: post note to operator]
    E -- no --> F[append outputs] --> G{"rounds under budget?"}
    G -- yes --> B
    G -- no --> Y[stop: MAX_ROUNDS 12]
    C -- no --> H{passenger, and<br/>missed_connections<br/>still has rows?}
    H -- yes, once --> I[nudge: name the passengers<br/>+6 rounds] --> B
    H -- no --> Z[turn done]
```

| Guard | Value | Purpose |
| --- | --- | --- |
| `MAX_ROUNDS` | 12 | Caps a confused model. |
| End-of-turn check | passenger only, once per turn, +6 rounds | Stops the model quitting with passengers unhandled. Disclosed in the README. |
| Two `stale_write`s | end turn, post a `note` | Don't fight a flight that keeps moving. Escalate to a human. |
| `LLM_TIMEOUT_SECONDS` | 60, 2 retries | One network blip used to freeze a turn for 25 min. |
| Broad `except` in the loop | logs, keeps polling | A bad turn never kills the agent. |

## Demo staging knobs (honest, disclosed)

| Knob | Default | Effect |
| --- | --- | --- |
| `DEMO_STAGGER_SECONDS` | 10 | Passenger desk sleeps once per turn before its **first** rebook. The crew cancels F56 in that gap, which sets up Sam's stale write. |
| `CREW_DECIDE_DELAY_SECONDS` | 0 | Optional delay before a cancel. Unused. |

The stagger only shapes *timing*. The rejection is real: it comes from the guard in Relate. Set the stagger to 0 and the race is natural, so the scene may not happen.

## Tracing and metrics

- `tracing.py`: one Langfuse trace `turn:<role>` per turn, a generation per model call, a span per tool call. `NullTracer` unless both Langfuse keys are set. Every call is wrapped, so tracing can't break a turn.
- `metrics.py`: turns, tool calls by outcome, tokens, model latency and nudges on `METRICS_PORT`.

## Rules for changing an agent

- Keep agents stateless. If you want an agent to "remember", write a fact to the graph instead.
- New tool or query name: update `tools_schema.py` and `queries.NAMED_QUERIES` together. `test_agents_static.py` enforces it.
- Prompt changes can reorder the story. Re-run `scripts/rehearse.py --runs 10` in both modes before trusting one.
- `tests/test_llm_loop.py` covers the tool loop with a mocked model. No API key needed.
