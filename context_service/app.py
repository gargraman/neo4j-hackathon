"""Ops Room context service: the only client of the Relate server (doc section 7).

Run:
    RELATE_URL=http://127.0.0.1:7474 RELATE_PW=... uv run uvicorn context_service.app:app --port 8100

Every agent read and write goes through here. All reads and writes are
serialised by one lock (A6), which also makes `read_at_seq` a true snapshot.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import time
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import Any

from fastapi import Body, FastAPI, Header, Request
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from prometheus_client import CONTENT_TYPE_LATEST, CollectorRegistry, Counter, Gauge, Histogram, generate_latest

from context_service import queries as Q
from context_service.relate_client import RelateClient, RelateError
from context_service.tools_schema import AGENT_IDS, DECISION_KINDS, FACT_KINDS

log = logging.getLogger("context_service")
UI_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "ui")
UI_FILE = os.path.join(UI_DIR, "index.html")
MAX_TEXT = 200  # the prompt asks for 120; the service tolerates a little more
AGENT_SEEN_SECONDS = 15  # an agent that called a tool this recently counts as connected (they poll every 2 s)


class ToolError(Exception):
    def __init__(self, status: int, code: str, hint: str, retryable: bool = False, **extra: Any):
        self.status, self.code, self.hint, self.retryable, self.extra = status, code, hint, retryable, extra

    def body(self) -> dict:
        return {"error": {"code": self.code, "retryable": self.retryable, "hint": self.hint, **self.extra}}


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


class Metrics:
    def __init__(self) -> None:
        r = self.registry = CollectorRegistry()
        self.stale = Counter("opsroom_stale_writes_rejected_total", "Stale writes rejected", ["agent"], registry=r)
        self.conflicts = Counter("opsroom_conflicting_actions_total", "Conflicting actions written", ["mode"], registry=r)
        # Create the headline series at 0, so a clean run reads "shared 0" in Grafana, not "No data".
        for mode in ("shared", "baseline"):
            self.conflicts.labels(mode)
        for agent in ("aircraft", "crew", "passenger"):
            self.stale.labels(agent)
        self.writes = Counter("opsroom_writes_total", "Writes", ["agent", "kind", "result"], registry=r)
        self.seq = Gauge("opsroom_context_seq", "Current sequence number", registry=r)
        self.lag = Histogram("opsroom_context_lag_seq", "Seqs behind at write time", ["agent"],
                             buckets=(0, 1, 2, 3, 5, 8, 13), registry=r)
        self.tool_latency = Histogram("opsroom_tool_latency_seconds", "Tool latency", ["tool"], registry=r)
        self.reads = Counter("opsroom_reads_total", "Reads by agents", ["agent", "tool", "query"], registry=r)
        self.relate_ms = Histogram("opsroom_relate_query_ms", "Relate elapsed_ms per statement", ["query"],
                                   buckets=(0.5, 1, 2, 5, 10, 25, 50, 100), registry=r)


class State:
    def __init__(self) -> None:
        self.lock = asyncio.Lock()
        self.mode = "shared"
        self.epoch = 1
        self.k_next = 1
        self.d_next = 1
        self.last_read: dict[str, int] = {}   # up to date through this seq (reads + own writes)
        self.read_floor: dict[str, int] = {}  # seq of the agent's last real read
        self.subscribers: set[asyncio.Queue] = set()
        self.history: list[dict] = []
        self.seen: dict[str, float] = {}      # agent id -> monotonic time of its last tool call (operator excluded)
        self.stats = self._fresh_stats()

    @staticmethod
    def _fresh_stats() -> dict:
        return {"accepted": 0, "rejected_stale": 0, "rejected_other": 0, "conflicts": 0, "duplicates": 0,
                "reads": 0, "queries": 0}


def create_app(relate_url: str | None = None, relate_pw: str | None = None, relate_transport=None) -> FastAPI:
    relate_url = relate_url or os.environ.get("RELATE_URL", "http://127.0.0.1:7474")
    relate_pw = relate_pw or os.environ.get("RELATE_PW", "demo")
    st = State()
    m = Metrics()
    db = RelateClient(relate_url, "relate", relate_pw, transport=relate_transport)

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        rows, _ = await db.run(Q.MAX_IDS)
        st.k_next = (rows[0]["mk"] or 0) + 1
        st.d_next = (rows[0]["md"] or 0) + 1
        m.seq.set(await counter())
        yield
        await db.close()

    app = FastAPI(title="Ops Room context service", lifespan=lifespan)
    app.state.st = st

    @app.exception_handler(ToolError)
    async def _tool_error(_: Request, exc: ToolError):
        return JSONResponse(status_code=exc.status, content=exc.body())

    @app.exception_handler(RelateError)
    async def _relate_error(_: Request, exc: RelateError):
        return JSONResponse(status_code=502, content={"error": {
            "code": "relate_error", "retryable": False,
            "hint": "The store refused the statement. Report this to the operator.",
            "detail": str(exc)}})

    # ------------------------------------------------------------------ helpers

    async def run(name: str, stmt: str, params: dict | None = None) -> list[dict]:
        rows, ms = await db.run(stmt, params)
        m.relate_ms.labels(name).observe(ms)
        return rows

    async def counter() -> int:
        return (await run("counter", Q.COUNTER))[0]["seq"]

    def agent_of(x_agent_id: str | None) -> str:
        if x_agent_id not in AGENT_IDS:
            raise ToolError(400, "bad_params", f"Send header X-Agent-Id, one of {AGENT_IDS}.")
        if x_agent_id != "operator":
            st.seen[x_agent_id] = time.monotonic()
        return x_agent_id

    def note_read(agent: str, seq: int) -> None:
        st.last_read[agent] = max(st.last_read.get(agent, 0), seq)
        st.read_floor[agent] = st.last_read[agent]

    def check_epoch(x_epoch: str | None) -> None:
        # Agents send the epoch their turn started in. A write from before a reset must not
        # land in the new incident (fact ids restart at K1, so id checks can't catch it).
        if x_epoch is not None and x_epoch != str(st.epoch):
            raise ToolError(409, "epoch_changed",
                            "The shared context was reset after your turn started. Stop this turn.",
                            your_epoch=x_epoch, epoch=st.epoch)

    def note_own_write(agent: str, seq: int) -> None:
        # An agent has seen its own write. If nothing else was written between its
        # last read and this write, it is fully up to date at `seq`.
        if st.last_read.get(agent, 0) == seq - 1:
            st.last_read[agent] = seq

    def require(body: dict, field: str, typ: type) -> Any:
        val = body.get(field)
        if not isinstance(val, typ) or isinstance(val, bool) and typ is int:
            raise ToolError(400, "bad_params", f"Field '{field}' is required ({typ.__name__}).")
        return val

    async def flight_state(fid: str) -> dict:
        rows = await run("flight_state", Q.FLIGHT_STATE, {"flight": fid})
        if not rows:
            raise ToolError(404, "not_found", f"No flight '{fid}'. Use ids from your query results.",
                            flight_id=fid)
        return rows[0]

    async def flight_rows(*ids: str) -> list[dict]:
        # Call under st.lock, after the write: the rows are what the board looks like now.
        # The write has already committed, so a failure here must not turn it into an error
        # response (the agent would retry and duplicate it).
        rows: list[dict] = []
        try:
            for fid in dict.fromkeys(ids):
                rows += await run("flight_row", Q.FLIGHT_ROW, {"flight": fid})
        except Exception as e:  # noqa: BLE001
            log.warning("flights_changed read failed for %s: %s", ids, e)
            return []
        return rows

    async def emit(event: dict) -> None:
        event = {"epoch": st.epoch, "mode": st.mode, "ts": _now(), **event}
        st.history.append(event)
        del st.history[:-2000]
        for q in list(st.subscribers):
            q.put_nowait(event)

    async def emit_read(agent: str, tool: str, seq: int, query: str | None, body: dict, rows: int,
                        source: str | None) -> None:
        # Only reads the model chose are shown. Operator reads and the harness's own polling are not.
        if source == "harness" or agent == "operator":
            return
        st.stats["reads"] += 1
        if tool == "run_query":
            st.stats["queries"] += 1
        m.reads.labels(agent, tool, query or "").inc()
        args = {k: v for k, v in body.items() if k != "name" and v is not None}
        await emit({"type": "Read", "result": "read", "tool": tool, "by": agent, "read_at_seq": seq,
                    "query": query, "args": args, "rows": rows})

    def envelope(seq_key: str, seq: int, **rest: Any) -> dict:
        return {seq_key: seq, "epoch": st.epoch, "mode": st.mode, **rest}

    # -------------------------------------------------------------------- reads

    @app.post("/tools/changes_since")
    async def changes_since(body: dict = Body(...), x_agent_id: str | None = Header(None),
                            x_read_source: str | None = Header(None)):
        t0 = time.perf_counter()
        agent = agent_of(x_agent_id)
        since = require(body, "since_seq", int)
        async with st.lock:
            seq = await counter()
            rows = await run("changes_since", Q.CHANGES_SINCE, {"since": since})
            note_read(agent, seq)
            await emit_read(agent, "changes_since", seq, None, body, len(rows), x_read_source)
        m.tool_latency.labels("changes_since").observe(time.perf_counter() - t0)
        changes = [{k: v for k, v in r.items() if v is not None} for r in rows]
        return envelope("latest_seq", seq, changes=changes)

    @app.post("/tools/get_context")
    async def get_context(body: dict = Body(...), x_agent_id: str | None = Header(None),
                          x_read_source: str | None = Header(None)):
        t0 = time.perf_counter()
        agent = agent_of(x_agent_id)
        fid = require(body, "flight_id", str)
        async with st.lock:
            seq = await counter()
            flight = await flight_state(fid)
            known = await run("get_context", Q.FLIGHT_KNOWN, {"flight": fid})
            note_read(agent, seq)
            await emit_read(agent, "get_context", seq, None, body, 1 + len(known), x_read_source)
        m.tool_latency.labels("get_context").observe(time.perf_counter() - t0)
        return envelope("read_at_seq", seq, flight=flight, known=known)

    @app.post("/tools/run_query")
    async def run_query(body: dict = Body(...), x_agent_id: str | None = Header(None),
                        x_read_source: str | None = Header(None)):
        t0 = time.perf_counter()
        agent = agent_of(x_agent_id)
        name = body.get("name")
        if name not in Q.NAMED_QUERIES:
            raise ToolError(400, "unknown_query", f"Unknown query '{name}'. Use one of {list(Q.NAMED_QUERIES)}.")
        stmt, needed, build = Q.NAMED_QUERIES[name]
        missing = [a for a in needed if not isinstance(body.get(a), str) or not body.get(a)]
        if missing:
            raise ToolError(400, "bad_params", f"Query '{name}' needs {missing}.")
        async with st.lock:
            seq = await counter()
            rows = await run(name, stmt, build(body))
            note_read(agent, seq)
            await emit_read(agent, "run_query", seq, name, body, len(rows), x_read_source)
        m.tool_latency.labels("run_query").observe(time.perf_counter() - t0)
        return envelope("read_at_seq", seq, rows=rows)

    # ------------------------------------------------------------------- writes

    @app.post("/tools/post_fact")
    async def post_fact(body: dict = Body(...), x_agent_id: str | None = Header(None),
                        x_epoch: str | None = Header(None)):
        t0 = time.perf_counter()
        agent = agent_of(x_agent_id)
        kind = body.get("kind")
        if kind not in FACT_KINDS:
            raise ToolError(400, "bad_params", f"kind must be one of {FACT_KINDS}.")
        fid = require(body, "flight_id", str)
        text = require(body, "text", str)[:MAX_TEXT]
        pid = body.get("passenger_id") or None
        minutes = body.get("delay_minutes")
        if kind == "delay" and (not isinstance(minutes, int) or isinstance(minutes, bool) or not 0 < minutes <= 1440):
            raise ToolError(400, "bad_params", "kind=delay needs delay_minutes between 1 and 1440.")

        async with st.lock:
            check_epoch(x_epoch)
            await flight_state(fid)
            if pid and not await run("passenger_exists", Q.PASSENGER_EXISTS, {"pid": pid}):
                raise ToolError(404, "not_found", f"No passenger '{pid}'. Use passenger_id from "
                                "missed_connections or alternatives rows.", passenger_id=pid)
            if kind != "note" or pid:  # notes about a passenger are de-duplicated too
                dupe = await run("fact_dupe", Q.FACT_DUPE, {"kind": kind, "flight": fid, "pid": pid})
                if dupe:
                    st.stats["duplicates"] += 1
                    m.writes.labels(agent, kind, "duplicate").inc()
                    return {"fact_id": dupe[0]["id"], "seq": dupe[0]["seq"], "duplicate": True,
                            "epoch": st.epoch}
            fact_id = f"K{st.k_next}"
            st.k_next += 1
            params = {"agent": agent, "flight": fid, "fid": fact_id, "text": text, "at": _now()}
            if kind == "delay":
                rows = await run("post_fact_delay", Q.POST_FACT_DELAY, {**params, "m": minutes})
            else:
                rows = await run("post_fact_plain", Q.POST_FACT_PLAIN, {**params, "kind": kind, "pid": pid})
            seq = rows[0]["seq"]
            note_own_write(agent, seq)
            st.stats["accepted"] += 1
            m.writes.labels(agent, kind, "accepted").inc()
            m.seq.set(seq)
            await emit({"result": "accepted", "type": "Fact", "id": fact_id, "seq": seq, "kind": kind,
                        "by": agent, "flight": fid, "text": text, "minutes": minutes, "passenger": pid,
                        "flights_changed": await flight_rows(fid)})
        m.tool_latency.labels("post_fact").observe(time.perf_counter() - t0)
        return {"fact_id": fact_id, "seq": seq, "epoch": st.epoch}

    @app.post("/tools/record_decision")
    async def record_decision(body: dict = Body(...), x_agent_id: str | None = Header(None),
                              x_epoch: str | None = Header(None)):
        t0 = time.perf_counter()
        agent = agent_of(x_agent_id)
        kind = body.get("kind")
        if kind not in DECISION_KINDS:
            raise ToolError(400, "bad_params", f"kind must be one of {DECISION_KINDS}.")
        fid = require(body, "flight_id", str)
        action = require(body, "action", str)[:MAX_TEXT]
        sent_base = require(body, "base_seq", int)
        based_on = body.get("based_on")
        if not isinstance(based_on, list) or not based_on or not all(isinstance(x, str) for x in based_on):
            raise ToolError(422, "no_evidence", "based_on must list at least one fact id (K...).")
        pid, leg = body.get("passenger_id"), body.get("leg")
        if kind == "rebook_passenger" and (not isinstance(pid, str) or not isinstance(leg, int)):
            raise ToolError(400, "bad_params", "rebook_passenger needs passenger_id and leg.")

        async with st.lock:
            check_epoch(x_epoch)
            enforce = st.mode == "shared"
            decision_id = f"D{st.d_next}"
            st.d_next += 1  # rejected attempts burn an id, like D2 in the doc

            async def reject(err: ToolError, stale: bool = False) -> None:
                st.stats["rejected_stale" if stale else "rejected_other"] += 1
                m.writes.labels(agent, kind, "stale" if stale else "rejected").inc()
                if stale:
                    m.stale.labels(agent).inc()
                await emit({"result": "rejected", "type": "Decision", "id": decision_id, "kind": kind,
                            "by": agent, "flight": fid, "text": action, "passenger": pid,
                            "error": err.code, **err.extra})
                raise err

            # 1. Validate every id before any write (gap 1). Each bad id goes through reject().
            try:
                flight = await flight_state(fid)
            except ToolError as err:
                await reject(err)
            facts = await run("facts_exist", Q.FACTS_EXIST, {"ids": based_on})
            unknown = [r["id"] for r in facts if not r["ok"]]
            if unknown:
                await reject(ToolError(422, "no_evidence",
                                       f"Unknown fact ids {unknown}. Use fact ids from changes_since "
                                       "or get_context.", unknown=unknown))
            old_fid = None
            if kind == "rebook_passenger":
                legs = await run("passenger_leg", Q.PASSENGER_LEG, {"pid": pid, "leg": leg})
                if not legs:
                    await reject(ToolError(404, "not_found",
                                           f"Passenger {pid} has no leg {leg}. Use passenger_id and leg "
                                           "from missed_connections or alternatives."))
                old_fid = legs[0]["flight"]
                if leg > 1:
                    valid = await run("rebook_valid", Q.REBOOK_VALID,
                                      {"pid": pid, "prev": leg - 1, "flight": fid, "mct": Q.MCT_MIN})
                    if valid and not (valid[0]["same_hub"] and valid[0]["makes_it"]):
                        v = valid[0]
                        why = (f"{fid} departs {v['origin']} but {pid} connects at {v['hub']}"
                               if not v["same_hub"] else f"{pid} cannot reach {fid} in time")
                        await reject(ToolError(422, "not_an_alternative",
                                               f"{why}. Run alternatives for {pid} and use one of its "
                                               "flights.", passenger_id=pid))

            # 2. Clamp base_seq to what this agent actually read (gap 2).
            # If the agent's base covers its last real read, everything after that read
            # was its own writes, so it is current through last_read.
            last = st.last_read.get(agent, 0)
            base = last if sent_base >= st.read_floor.get(agent, 0) else min(sent_base, last)
            ctx_seq = flight["ctx_seq"]
            m.lag.labels(agent).observe(max(0, (await counter()) - base))

            # 3. No Python pre-check: the guarded statement below is what rejects (A2).
            # Conflict accounting: a decision that lands on a cancelled or full flight.
            conflicting = kind in ("rebook_passenger", "hold_flight") and (
                flight["status"] == "cancelled" or flight["seats_free"] <= 0)

            params = {"flight": fid, "agent": agent, "did": decision_id, "action": action, "at": _now(),
                      "based_on": based_on, "base_seq": base, "enforce": enforce}
            if kind == "rebook_passenger":
                params |= {"pid": pid, "leg": leg}
            rows = await run(kind, Q.DECISION_STATEMENTS[kind], params)
            if not rows:
                # Relate's guarded statement rejected the write. The service only labels why.
                unavailable = kind == "rebook_passenger" and (flight["status"] == "cancelled"
                                                              or flight["seats_free"] <= 0)
                if unavailable and not (enforce and ctx_seq > base):
                    await reject(ToolError(409, "flight_unavailable",
                                           f"{fid} is {flight['status']} with {flight['seats_free']} seats. "
                                           "Run alternatives again and pick another flight.",
                                           flight_id=fid, flight_status=flight["status"]))
                await reject(ToolError(
                    409, "stale_write",
                    f"{fid} changed after you read it. Call get_context for {fid}, then decide again.",
                    retryable=True, flight_id=fid, base_seq=base, ctx_seq=ctx_seq,
                    enforced_by="relate"), stale=True)
            seq = rows[0]["seq"]
            note_own_write(agent, seq)
            st.stats["accepted"] += 1
            m.writes.labels(agent, kind, "accepted").inc()
            m.seq.set(seq)
            if conflicting:
                st.stats["conflicts"] += 1
                m.conflicts.labels(st.mode).inc()
            await emit({"result": "accepted", "type": "Decision", "id": decision_id, "seq": seq, "kind": kind,
                        "by": agent, "flight": fid, "text": action, "passenger": pid,
                        "based_on": based_on, "base_seq": base, "conflict": conflicting,
                        "flights_changed": await flight_rows(fid, *([old_fid] if old_fid else []))})
        m.tool_latency.labels("record_decision").observe(time.perf_counter() - t0)
        return {"decision_id": decision_id, "seq": seq, "epoch": st.epoch}

    # ----------------------------------------------------------- other endpoints

    @app.get("/events")
    async def events(request: Request, replay: int = 0):
        q: asyncio.Queue = asyncio.Queue()
        backlog = [e for e in st.history if e["epoch"] == st.epoch] if replay else []
        st.subscribers.add(q)

        async def stream():
            try:
                for e in backlog:
                    yield f"data: {json.dumps(e)}\n\n"
                while not await request.is_disconnected():
                    try:
                        e = await asyncio.wait_for(q.get(), timeout=15)
                        yield f"data: {json.dumps(e)}\n\n"
                    except asyncio.TimeoutError:
                        yield ": keepalive\n\n"
            finally:
                st.subscribers.discard(q)

        return StreamingResponse(stream(), media_type="text/event-stream")

    @app.get("/metrics")
    async def metrics():
        return PlainTextResponse(generate_latest(m.registry), media_type=CONTENT_TYPE_LATEST)

    @app.get("/admin/history")
    async def history():
        return {"epoch": st.epoch, "events": [e for e in st.history if e["epoch"] == st.epoch]}

    @app.get("/replay/{mode}")
    async def replay(mode: str):
        path = os.path.join(UI_DIR, f"replay-{mode}.json")
        if mode not in ("shared", "baseline") or not os.path.isfile(path):
            return JSONResponse(status_code=404, content={"error": {
                "code": "no_replay", "message": f"No recorded replay for mode '{mode}'."}})
        return FileResponse(path, media_type="application/json")

    @app.get("/queries")
    async def queries():
        return {"named": {name: spec[0] for name, spec in Q.NAMED_QUERIES.items()},
                "guarded": {"cancel_flight": Q.CANCEL_FLIGHT, "hold_flight": Q.HOLD_FLIGHT,
                            "rebook_passenger": Q.REBOOK_PASSENGER}}

    @app.get("/flights")
    async def flights():
        async with st.lock:
            return envelope("read_at_seq", await counter(), flights=await run("flights", Q.LIST_FLIGHTS))

    @app.get("/admin/stats")
    async def stats():
        async with st.lock:
            seq = await counter()
            nodes = (await run("node_count", Q.NODE_COUNT))[0]["c"]
        return {"epoch": st.epoch, "mode": st.mode, "seq": seq, "nodes": nodes, **st.stats}

    @app.post("/admin/reset")
    async def reset():
        async with st.lock:
            for i, stmt in enumerate(Q.RESET):
                await run(f"reset_{i}", stmt)
            st.epoch += 1
            st.k_next = st.d_next = 1
            st.last_read.clear()
            st.read_floor.clear()
            st.stats = st._fresh_stats()
            m.seq.set(0)
            await emit({"result": "reset", "type": "Admin"})
        return {"epoch": st.epoch, "seq": 0, "mode": st.mode}

    @app.post("/admin/mode")
    async def set_mode(body: dict = Body(...)):
        mode = body.get("mode")
        if mode not in ("shared", "baseline"):
            raise ToolError(400, "bad_params", "mode must be 'shared' or 'baseline'.")
        async with st.lock:
            st.mode = mode
            await emit({"result": "mode", "type": "Admin"})
        return {"mode": st.mode, "epoch": st.epoch}

    @app.get("/", include_in_schema=False)
    async def ui():
        return FileResponse(UI_FILE, media_type="text/html")

    app.mount("/ui", StaticFiles(directory=UI_DIR), name="ui")

    @app.get("/healthz")
    async def healthz():
        try:
            seq = await counter()
        except Exception as e:  # noqa: BLE001
            return JSONResponse(status_code=503, content={"ok": False, "relate": str(e)})
        # The agents that called a tool lately. Agents poll every few seconds, so the console shows
        # "Run it live" only when they are there to take the run.
        now = time.monotonic()
        agents = sorted(a for a, t in st.seen.items() if now - t < AGENT_SEEN_SECONDS)
        return {"ok": True, "seq": seq, "epoch": st.epoch, "mode": st.mode, "agents": agents}

    return app


app = create_app()
