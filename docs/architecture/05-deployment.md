# 05 Deployment and operations

**Headline:** five containers by default (Relate, context service, three agents), all on `127.0.0.1`. An opt-in `obs` profile adds Prometheus, Grafana and Langfuse. Every start serves a fresh copy of the seed store.

## Runtime topology (Docker Compose)

```mermaid
flowchart TB
    subgraph Host["host, 127.0.0.1 only"]
        B([browser])
    end

    subgraph Core["default profile"]
        R[(relate<br/>:7474 http, :7687 bolt)]
        C[context<br/>:8000<br/>healthcheck /healthz]
        A1[agent-aircraft<br/>:9100 metrics]
        A2[agent-crew<br/>:9100 metrics]
        A3[agent-passenger<br/>:9100 metrics<br/>DEMO_STAGGER 10]
    end

    subgraph Obs["obs profile (opt-in)"]
        P[prometheus :9090<br/>scrape 5 s]
        G[grafana :3001<br/>Ops Room dashboard]
        LF[langfuse-web :3000<br/>+ worker]
        LS[(postgres, clickhouse,<br/>redis, minio)]
    end

    OAI[(OpenAI API)]

    A1 & A2 & A3 -- "tools" --> C
    C -- "Query API v2" --> R
    A1 & A2 & A3 -- "model calls" --> OAI
    B -- ":8000 console + SSE" --> C
    P -- "/metrics" --> C
    P -- ":9100" --> A1 & A2 & A3
    G --> P
    A1 & A2 & A3 -. "traces, if keys set" .-> LF
    LF --> LS
    B -.-> G & LF
```

**Start order:** `relate` healthy → `context` healthy (`/healthz` reaches Relate) → agents. Agents with no `LLM_API_KEY` / `LLM_MODEL` idle, so the console still serves replays.

## Native stack (`scripts/dev_up.sh`)

Same processes without containers. It copies `data/opsroom/` to `data/work/opsroom/`, starts `relate serve`, `uvicorn` and three `agents.loop` processes, and Ctrl-C stops them all. `--no-agents` skips the agents. Run a second stack beside it by overriding ports: `RELATE_HTTP=27474 RELATE_BOLT=27687 CONTEXT_PORT=28000 scripts/dev_up.sh`.

Native gotcha: all three agents inherit one `METRICS_PORT`, so only one binds it. Compose gives each agent its own container.

## Data lifecycle

```mermaid
flowchart LR
    S[seed/seed.py<br/>embedded mode] --> P[(data/opsroom/<br/>pristine, in git)]
    P -- "copy on every start" --> W[(data/work/opsroom/<br/>or container copy)]
    W -- "relate serve" --> RUN[incident runs<br/>reset between runs]
    RUN -- "rehearse.py snapshot<br/>(clean run only)" --> X[(examples/<br/>after-incident.rl)]
    RUN -- "rehearse.py record<br/>(clean run only)" --> J[ui/replay-*.json]
```

| Rule | Why |
| --- | --- |
| Never serve `data/opsroom/` directly | A serve modifies the store. The demo must always start from the same 23 nodes. |
| Run `seed.py` with no `relate serve` running | Seeding uses embedded mode, and the store allows one writer. |
| Open `.rl` snapshots with `--read-only` | A plain open checkpoints and modifies the bundle. |
| Set `DO_NOT_TRACK=1` when running `bin/relate` by hand | Turns off the CLI's anonymous telemetry. |
| Recordings and snapshots are written only after a fully clean run | A committed artifact must show the real story, not a flaky run. |

## Reset and epoch

`POST /admin/reset` runs under the lock:

1. Delete every `Fact` and `Decision`.
2. Restore flights: `est = sched`, `status = scheduled`, `seats_free = 5`, `ctx_seq = 0`.
3. Rebuild `BOOKED_ON` from `ORIGINALLY_BOOKED_ON`.
4. Set `Counter.seq = 0`. Fact and decision ids restart at K1 and D1.
5. `epoch += 1`, and clear read floors and stats.

Agents notice the new epoch on their next poll and start over from seq 0. An agent mid-turn gets 409 `epoch_changed` on its next write and ends the turn. Without the epoch, a late "K3" from the old run could land in the new one with a valid-looking id.

## Observability: what to look at first

| Question | Signal |
| --- | --- |
| Did the guard fire? | `opsroom_stale_writes_rejected_total{agent}` |
| Did anything bad land? | `opsroom_conflicting_actions_total{mode}`. Shared should stay at 0. |
| How stale were writers? | `opsroom_context_lag_seq` (seqs behind at write time) |
| Is Relate the bottleneck? | `opsroom_relate_query_ms` p95 per statement |
| What did a turn cost? | agent token and tool-call counters. In Langfuse, the `turn:<role>` trace. |
| Is the stack alive? | `GET /healthz` (Relate reachable, which agents called in the last 15 s) |

Langfuse only traces when the two `LANGFUSE_INIT_PROJECT_*` lines in `.env` are uncommented. The same keys provision the project and authenticate the agents.

## Security posture (local demo, stated plainly)

- Every port binds to `127.0.0.1`. `/admin/*` has no auth. Don't expose port 8000.
- Langfuse and Relate credentials in Compose are public demo defaults. Local use only.
- Agents can't run arbitrary Cypher. `run_query` accepts only the catalogue names.
- The Relate image pins v1.2.0 and verifies its SHA-256 at build time.

## Verify a change end to end

```bash
uv run pytest                         # must end with 0 skipped (needs bin/relate and node)
scripts/dev_up.sh                     # or: docker compose up --build
uv run python scripts/rehearse.py --mode shared   --runs 10
uv run python scripts/rehearse.py --mode baseline --runs 10
```
