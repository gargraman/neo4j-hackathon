# 02 Guarded write path

**Headline:** a decision is a single guarded Cypher statement. If the flight changed after the agent's read, Relate matches zero rows and writes nothing. Python only explains why.

This is the project's core claim. Read this page before touching `record_decision` or any statement in `DECISION_STATEMENTS`.

## record_decision, step by step

```mermaid
sequenceDiagram
    autonumber
    participant M as Model (agent)
    participant S as Context service
    participant R as Relate

    M->>S: POST /tools/record_decision<br/>{kind, flight_id, base_seq, based_on}<br/>X-Agent-Id, X-Epoch
    S->>S: shape checks (kind, fields, based_on non-empty)
    Note over S: acquire st.lock
    S->>S: check_epoch(X-Epoch), else 409 epoch_changed
    S->>S: burn id D-n (kept even if rejected)
    S->>R: FLIGHT_STATE
    break flight unknown
        S-->>M: 404 not_found (no event, D-n stays burned)
    end
    S->>R: FACTS_EXIST, PASSENGER_LEG, REBOOK_VALID
    R-->>S: rows
    break fact or leg unknown, or not a valid alternative
        S--)S: emit Decision rejected
        S-->>M: 4xx + hint (no write, D-n stays burned)
    end
    S->>S: clamp base_seq to the agent's real read
    S->>R: guarded statement with base_seq, enforce
    alt rows returned
        R-->>S: new seq
        S->>S: count a conflict if a rebook or hold<br/>landed on a cancelled or full flight
        S-->>M: 200 {decision_id, seq}
        S--)S: emit Decision accepted + flights_changed
    else zero rows (guard said no)
        R-->>S: []
        S->>S: label it: stale_write or flight_unavailable
        S--)S: emit Decision rejected
        S-->>M: 409 + hint ("call get_context, then decide again")
    end
    Note over S: release st.lock
```

## The guard itself

```cypher
MATCH (f:Flight {id:$flight})
WHERE $enforce = false OR f.ctx_seq <= $base_seq      -- the whole claim, one line
MATCH (c:Counter {id:'ctx'}) SET c.seq = c.seq + 1
...
```

`CANCEL_FLIGHT` and `HOLD_FLIGHT` use exactly that line. `REBOOK_PASSENGER` folds the cancelled check into the guard and keeps a seat check in both modes:

```cypher
WHERE f.seats_free > 0
  AND ($enforce = false OR (f.ctx_seq <= $base_seq AND f.status <> 'cancelled'))
```

So in baseline a rebook onto a cancelled flight lands (the conflict the A/B shows), but a rebook onto a full flight still matches zero rows and comes back as `flight_unavailable`.

If the `WHERE` fails, nothing after it runs. So no counter bump, no node, no effect. A rejected write leaves **no trace in the store**. Only the burned `D` number and the event stream show it happened.

**Don't "simplify" this into a Python pre-check.** A Python check is a claim about the database. The Cypher check is the database. The service deliberately runs no version check of its own before the write.

## The base_seq clamp

The model sends `base_seq`. Models misread, round up or invent numbers. So the service corrects it to what the agent actually saw:

```
last  = st.last_read[agent]     # current through here (reads + its own uninterrupted writes)
floor = st.read_floor[agent]    # seq of the agent's last real read
base  = last  if sent_base >= floor
        else min(sent_base, last)
```

| Agent sends | Service uses | Why |
| --- | --- | --- |
| a number ≥ its last read | `last` | Covers the latest read. Its own writes since then don't count against it. |
| an older read's seq | that older seq | The model chose to act on older data. Honour it, so the guard can catch it. |
| 9999 | `last` | Can't jump ahead of what it read. |

`note_own_write` advances `last_read` only when nothing else was written between the agent's read and its write. That way an agent's own fact doesn't make its next decision look stale.

## Labelling a rejection

```mermaid
flowchart TD
    Z[guarded statement<br/>returned 0 rows] --> Q1{rebook onto a flight that is<br/>cancelled or full?}
    Q1 -- no --> ST[409 stale_write<br/>retryable, enforced_by: relate]
    Q1 -- yes --> Q2{"shared mode AND<br/>ctx_seq > base?"}
    Q2 -- yes --> ST
    Q2 -- no --> FU[409 flight_unavailable<br/>read was current, flight is just full or gone]
```

`stale_write` wins ties. If the read was out of date, that's the root cause, even if the flight is also cancelled now.

## Error contract (what the model sees)

Every error is `{"error": {code, retryable, hint, ...}}`. The prompt tells the model to follow the `hint`.

| Code | Status | When | Model's next move |
| --- | --- | --- | --- |
| `bad_params` | 400 | missing or wrong-typed field | fix the call |
| `unknown_query` | 400 | `run_query` name not in the catalogue | use a listed name |
| `not_found` | 404 | unknown flight, or passenger has no such leg | use ids from query rows |
| `no_evidence` | 422 | `based_on` empty or names unknown facts | cite real K ids |
| `not_an_alternative` | 422 | rebook flight doesn't leave the connection hub in time | run `alternatives` |
| `stale_write` | 409 | the guard rejected | `get_context`, decide again |
| `flight_unavailable` | 409 | current read, but the flight is cancelled or full | pick another flight |
| `epoch_changed` | 409 | store was reset mid-turn | stop the turn |
| `relate_error` | 502 | Relate refused the statement | report to operator |

Two `stale_write`s in one turn make the harness post a `note` fact to the operator and end the turn (`agents/llm.py`). This stops a model from looping on a flight that keeps moving.

## post_fact (the unguarded write)

Same lock and epoch check, and the flight id is checked, but no version guard. `passenger_id` is **not** validated: any string is stored as `Fact.passenger`. One extra rule: **de-duplication**. A second fact of the same kind on the same flight (and passenger) returns the existing id with `duplicate: true` and writes nothing. That keeps retries and two agents seeing the same delay from inflating the context. Plain notes without a passenger are not de-duplicated.

## Checklist for a new write

- [ ] One statement: counter, node, effect, `ctx_seq`, all together.
- [ ] Guard clause `$enforce = false OR f.ctx_seq <= $base_seq` on the target flight.
- [ ] All ids validated under the lock before the statement runs.
- [ ] Emits an event with `flights_changed` for every flight it touched.
- [ ] Test in `tests/test_replay.py` style for both modes, plus a negative path.
