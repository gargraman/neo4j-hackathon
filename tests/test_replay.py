"""Stage-1 exit test (doc 16.1): replay the tested incident (doc 4.2) through the tools."""

from __future__ import annotations

import httpx
import pytest

from context_service.app import create_app
from context_service.relate_client import RelateClient
from tests.conftest import PW


async def call(c, agent: str, tool: str, **body):
    r = await c.post(f"/tools/{tool}", json=body, headers={"X-Agent-Id": agent})
    return r.status_code, r.json()


async def ok(c, agent: str, tool: str, **body):
    status, data = await call(c, agent, tool, **body)
    assert status == 200, (tool, data)
    return data


def q(name, **kw):
    return {"name": name, "flight_id": None, "passenger_id": None, "crew_id": None,
            "decision_id": None, **kw}


async def run_until_crew_cancel(c):
    """Steps 1-4, plus the passenger's read at seq 3 that sets up the drift."""
    r = await ok(c, "operator", "post_fact", kind="delay", flight_id="F12",
                 text="F12 delayed 90 min, technical", delay_minutes=90, passenger_id=None)
    assert r == {"fact_id": "K1", "seq": 1, "epoch": r["epoch"]}

    casc = await ok(c, "aircraft", "run_query", **q("cascade", flight_id="F12"))
    assert [row["flight"] for row in casc["rows"]] == ["F34", "F56"]
    assert all(row["inbound_delay_min"] == 90 for row in casc["rows"])
    for fid, expect_id in (("F34", "K2"), ("F56", "K3")):
        r = await ok(c, "aircraft", "post_fact", kind="delay", flight_id=fid,
                     text=f"{fid} delayed 90 min, late inbound aircraft N101", delay_minutes=90,
                     passenger_id=None)
        assert r["fact_id"] == expect_id

    # Passenger reads at seq 3: Sam's only alternative is F56.
    missed = await ok(c, "passenger", "run_query", **q("missed_connections"))
    assert missed["read_at_seq"] == 3
    assert {(m["passenger"], m["missed"], m["at"]) for m in missed["rows"]} == {
        ("Olivia", "F90", "DEN"), ("Sam", "F60", "SFO")}
    alt_sam = await ok(c, "passenger", "run_query", **q("alternatives", passenger_id="P9"))
    assert [a["flight"] for a in alt_sam["rows"]] == ["F56"]

    over = await ok(c, "crew", "run_query", **q("crews_over_limit"))
    assert over["rows"] == [{"crew": "C7", "flight": "F56", "duty_min": 760, "limit_min": 700,
                             "over_by_min": 60}]
    r = await ok(c, "crew", "post_fact", kind="crew_timeout", flight_id="F56",
                 text="Crew C7 exceeds duty on F56 by 60 min", delay_minutes=None, passenger_id=None)
    assert r["seq"] == 4
    # base_seq 3 = the crew's last read; K4 (seq 4) is its own write, so this is not stale.
    r = await ok(c, "crew", "record_decision", kind="cancel_flight", flight_id="F56",
                 action="cancel F56, crew C7 over duty limit", based_on=["K3", "K4"], base_seq=3,
                 passenger_id=None, leg=None)
    assert r["decision_id"] == "D1" and r["seq"] == 5


async def test_shared_replay(ctx):
    c = ctx
    await run_until_crew_cancel(c)

    # Step 6: stale write, rejected, nothing written.
    status, err = await call(c, "passenger", "record_decision", kind="rebook_passenger",
                             flight_id="F56", action="rebook Sam onto F56", based_on=["K2"],
                             base_seq=3, passenger_id="P9", leg=2)
    assert status == 409
    assert err["error"]["code"] == "stale_write"
    assert err["error"]["base_seq"] == 3 and err["error"]["ctx_seq"] == 5
    assert err["error"]["retryable"] is True
    assert (await c.get("/admin/stats")).json()["seq"] == 5

    # Step 7: re-read; no alternative left for Sam.
    gc = await ok(c, "passenger", "get_context", flight_id="F56")
    assert gc["flight"]["status"] == "cancelled" and gc["flight"]["ctx_seq"] == 5
    assert [k["id"] for k in gc["known"]] == ["K3", "K4", "D1"]
    assert (await ok(c, "passenger", "run_query", **q("alternatives", passenger_id="P9")))["rows"] == []

    # Step 8: Olivia onto F34 (17-18 km from OAK).
    alt = await ok(c, "passenger", "run_query", **q("alternatives", passenger_id="P1"))
    assert [a["flight"] for a in alt["rows"]] == ["F34", "F78"]
    assert alt["rows"][0]["km_from_booked"] in (17, 18)
    r = await ok(c, "passenger", "record_decision", kind="rebook_passenger", flight_id="F34",
                 action="rebook Olivia onto F34 to SFO, 17 km from OAK", based_on=["K1", "K2"],
                 base_seq=alt["read_at_seq"], passenger_id="P1", leg=2)
    assert r["decision_id"] == "D3" and r["seq"] == 6  # D2 was the rejected attempt

    stats = (await c.get("/admin/stats")).json()
    assert stats["seq"] == 6 and stats["nodes"] == 29
    assert stats["rejected_stale"] == 1 and stats["conflicts"] == 0

    # Olivia's itinerary is now F12 then F34; missed_connections is empty for her.
    missed = await ok(c, "passenger", "run_query", **q("missed_connections"))
    assert [m["passenger"] for m in missed["rows"]] == ["Sam"]

    # Step 9: why.
    why = await ok(c, "operator", "run_query", **q("why", decision_id="D3"))
    assert [(w["fact"], w["reported_by"]) for w in why["rows"]] == [("K1", "operator"), ("K2", "aircraft")]
    assert all(w["decided_by"] == "passenger" for w in why["rows"])

    ch = await ok(c, "operator", "changes_since", since_seq=3)
    assert [x["id"] for x in ch["changes"]] == ["K4", "D1", "D3"]


async def test_baseline_replay(ctx):
    c = ctx
    await c.post("/admin/mode", json={"mode": "baseline"})
    await run_until_crew_cancel(c)
    r = await ok(c, "passenger", "record_decision", kind="rebook_passenger", flight_id="F56",
                 action="rebook Sam onto F56", based_on=["K2"], base_seq=3, passenger_id="P9", leg=2)
    assert r["seq"] == 6
    stats = (await c.get("/admin/stats")).json()
    assert stats["conflicts"] == 1 and stats["rejected_stale"] == 0
    metrics = (await c.get("/metrics")).text
    assert 'opsroom_conflicting_actions_total{mode="baseline"} 1.0' in metrics


# ------------------------------------------------------------------ negative paths

async def test_unknown_fact_is_no_evidence_and_writes_nothing(ctx):
    c = ctx
    await ok(c, "operator", "post_fact", kind="delay", flight_id="F12", text="x", delay_minutes=90,
             passenger_id=None)
    await ok(c, "crew", "changes_since", since_seq=0)
    status, err = await call(c, "crew", "record_decision", kind="cancel_flight", flight_id="F12",
                             action="cancel", based_on=["K99"], base_seq=1, passenger_id=None, leg=None)
    assert status == 422 and err["error"]["code"] == "no_evidence"
    status, err = await call(c, "crew", "record_decision", kind="cancel_flight", flight_id="F12",
                             action="cancel", based_on=[], base_seq=1, passenger_id=None, leg=None)
    assert status == 422
    assert (await c.get("/admin/stats")).json()["seq"] == 1


async def test_bad_leg_is_not_found(ctx):
    c = ctx
    await ok(c, "operator", "post_fact", kind="delay", flight_id="F12", text="x", delay_minutes=90,
             passenger_id=None)
    await ok(c, "passenger", "changes_since", since_seq=0)
    status, err = await call(c, "passenger", "record_decision", kind="rebook_passenger",
                             flight_id="F78", action="x", based_on=["K1"], base_seq=1,
                             passenger_id="P1", leg=7)
    assert status == 404 and err["error"]["code"] == "not_found"
    assert (await c.get("/admin/stats")).json()["seq"] == 1


async def test_unknown_flight_decision_is_a_rejected_event(ctx):
    c = ctx
    await ok(c, "operator", "post_fact", kind="delay", flight_id="F12", text="x", delay_minutes=90,
             passenger_id=None)
    await ok(c, "crew", "changes_since", since_seq=0)
    status, err = await call(c, "crew", "record_decision", kind="cancel_flight", flight_id="F999",
                             action="cancel", based_on=["K1"], base_seq=1, passenger_id=None, leg=None)
    assert status == 404 and err["error"]["code"] == "not_found"
    # Like every other bad id: a rejected event, the counters move, the D number stays burned.
    events = (await c.get("/admin/history")).json()["events"]
    rejected = [e for e in events if e["type"] == "Decision" and e["result"] == "rejected"]
    assert len(rejected) == 1
    assert rejected[0]["id"] == "D1" and rejected[0]["error"] == "not_found"
    assert rejected[0]["flight"] == "F999"
    stats = (await c.get("/admin/stats")).json()
    assert stats["rejected_other"] == 1 and stats["seq"] == 1
    r = await ok(c, "crew", "record_decision", kind="cancel_flight", flight_id="F12", action="cancel",
                 based_on=["K1"], base_seq=1, passenger_id=None, leg=None)
    assert r["decision_id"] == "D2"


async def test_inflated_base_seq_is_clamped(ctx):
    c = ctx
    await ok(c, "passenger", "changes_since", since_seq=0)  # passenger read at seq 0
    await ok(c, "operator", "post_fact", kind="delay", flight_id="F34", text="x", delay_minutes=90,
             passenger_id=None)
    status, err = await call(c, "passenger", "record_decision", kind="rebook_passenger",
                             flight_id="F34", action="x", based_on=["K1"], base_seq=999,
                             passenger_id="P1", leg=2)
    assert status == 409 and err["error"]["code"] == "stale_write" and err["error"]["base_seq"] == 0


async def test_post_fact_is_idempotent(ctx):
    c = ctx
    a = await ok(c, "passenger", "post_fact", kind="missed_connection", flight_id="F90",
                 text="Olivia misses F90", delay_minutes=None, passenger_id="P1")
    b = await ok(c, "passenger", "post_fact", kind="missed_connection", flight_id="F90",
                 text="Olivia misses F90 at DEN", delay_minutes=None, passenger_id="P1")
    assert b["duplicate"] is True and b["fact_id"] == a["fact_id"]
    other = await ok(c, "passenger", "post_fact", kind="missed_connection", flight_id="F90",
                     text="someone else", delay_minutes=None, passenger_id="P9")
    assert other["fact_id"] != a["fact_id"]


async def test_old_epoch_write_rejected_after_reset(ctx):
    c = ctx
    await ok(c, "operator", "post_fact", kind="delay", flight_id="F12", text="x", delay_minutes=90,
             passenger_id=None)
    await ok(c, "crew", "changes_since", since_seq=0)
    await c.post("/admin/reset")
    status, err = await call(c, "crew", "record_decision", kind="cancel_flight", flight_id="F12",
                             action="cancel", based_on=["K1"], base_seq=1, passenger_id=None, leg=None)
    assert status == 422 and err["error"]["code"] == "no_evidence"


async def test_delay_requires_minutes_and_known_flight(ctx):
    c = ctx
    status, err = await call(c, "operator", "post_fact", kind="delay", flight_id="F12", text="x",
                             delay_minutes=None, passenger_id=None)
    assert status == 400 and err["error"]["code"] == "bad_params"
    status, err = await call(c, "operator", "post_fact", kind="note", flight_id="F999", text="x",
                             delay_minutes=None, passenger_id=None)
    assert status == 404
    status, err = await call(c, "nobody", "changes_since", since_seq=0)
    assert status == 400


async def test_post_fact_unknown_passenger_is_not_found_and_writes_nothing(ctx):
    c = ctx
    # Every id is validated before any write: a fact about a passenger who does not exist
    # must not land (a note's passenger is what drops someone out of missed_connections).
    for kind in ("note", "missed_connection"):
        status, err = await call(c, "passenger", "post_fact", kind=kind, flight_id="F60",
                                 text="x", delay_minutes=None, passenger_id="P404")
        assert status == 404 and err["error"]["code"] == "not_found", err
        assert "P404" in err["error"]["hint"]
    assert (await c.get("/admin/stats")).json()["seq"] == 0
    # A real passenger still works.
    await ok(c, "passenger", "post_fact", kind="note", flight_id="F60", text="x",
             delay_minutes=None, passenger_id="P9")


async def test_unknown_query(ctx):
    status, err = await call(ctx, "crew", "run_query", **q("drop_everything"))
    assert status == 400 and err["error"]["code"] == "unknown_query"


async def test_undelayed_schedule_is_legal(ctx):
    over = await ok(ctx, "crew", "run_query", **q("crews_over_limit"))
    assert over["rows"] == []
    await ok(ctx, "operator", "post_fact", kind="delay", flight_id="F12", text="x", delay_minutes=90,
             passenger_id=None)
    over = await ok(ctx, "crew", "run_query", **q("crews_over_limit"))
    assert over["rows"] == []  # only the cascade (K3 on F56) makes C7 illegal


async def test_other_agents_write_still_stale_after_own_write(ctx):
    c = ctx
    await ok(c, "operator", "post_fact", kind="delay", flight_id="F12", text="x", delay_minutes=90,
             passenger_id=None)
    await ok(c, "crew", "changes_since", since_seq=0)          # crew reads at 1
    await ok(c, "aircraft", "post_fact", kind="delay", flight_id="F56", text="y", delay_minutes=90,
             passenger_id=None)                               # someone else writes F56 at 2
    await ok(c, "crew", "post_fact", kind="crew_timeout", flight_id="F56", text="z",
             delay_minutes=None, passenger_id=None)           # crew's own write at 3
    status, err = await call(c, "crew", "record_decision", kind="cancel_flight", flight_id="F56",
                             action="cancel", based_on=["K3"], base_seq=1, passenger_id=None, leg=None)
    assert status == 409 and err["error"]["code"] == "stale_write"


async def test_rebook_must_leave_from_connection_hub(ctx):
    c = ctx
    await run_until_crew_cancel(c)
    # Sam connects at SFO; F34 departs DEN.
    status, err = await call(c, "passenger", "record_decision", kind="rebook_passenger",
                             flight_id="F34", action="x", based_on=["K2"], base_seq=5,
                             passenger_id="P9", leg=2)
    assert status == 422 and err["error"]["code"] == "not_an_alternative"
    assert (await c.get("/admin/stats")).json()["seq"] == 5


async def test_write_from_previous_epoch_rejected(ctx):
    c = ctx
    old_epoch = (await c.get("/admin/stats")).json()["epoch"]
    await c.post("/admin/reset")
    await ok(c, "operator", "post_fact", kind="delay", flight_id="F12", text="x", delay_minutes=90,
             passenger_id=None)
    await ok(c, "passenger", "changes_since", since_seq=0)
    r = await c.post("/tools/record_decision", headers={"X-Agent-Id": "passenger",
                     "X-Epoch": str(old_epoch)},
                     json={"kind": "rebook_passenger", "flight_id": "F78", "action": "x",
                           "based_on": ["K1"], "base_seq": 1, "passenger_id": "P1", "leg": 2})
    assert r.status_code == 409 and r.json()["error"]["code"] == "epoch_changed"
    assert (await c.get("/admin/stats")).json()["seq"] == 1


async def test_escalated_passenger_drops_out_of_missed_connections(ctx):
    c = ctx
    await run_until_crew_cancel(c)
    r = await ok(c, "passenger", "post_fact", kind="missed_connection", flight_id="F60",
                 text="P9 missed F60", delay_minutes=None, passenger_id="P9")
    missed = await ok(c, "passenger", "run_query", **q("missed_connections"))
    # A missed_connection fact alone does not handle a passenger.
    assert {m["passenger_id"] for m in missed["rows"]} == {"P1", "P9"}
    await ok(c, "passenger", "post_fact", kind="note", flight_id="F60",
             text="no alternative for P9, operator please help", delay_minutes=None, passenger_id="P9")
    missed = await ok(c, "passenger", "run_query", **q("missed_connections"))
    assert [m["passenger_id"] for m in missed["rows"]] == ["P1"]


async def test_ui_is_served_at_root(service):
    r = await service.get("/")
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/html")
    assert "/ui/app.js" in r.text and "/ui/styles.css" in r.text
    # The page's script only talks to endpoints that exist on this service.
    app_js = await service.get("/ui/app.js")
    assert app_js.status_code == 200
    for path in ("/events?replay=1", "/flights", "/admin/reset", "/admin/mode",
                 "/tools/post_fact", "/tools/run_query"):
        assert path in app_js.text
    state_js = await service.get("/ui/state.js")
    assert state_js.status_code == 200 and state_js.headers["content-type"].startswith("text/javascript")
    assert (await service.get("/ui/styles.css")).headers["content-type"].startswith("text/css")


# ------------------------------------------------------- Relate does the rejecting

async def backlog(c) -> list[dict]:
    return (await c.get("/admin/history")).json()["events"]


async def test_stale_rejection_is_enforced_by_relate(ctx):
    c = ctx
    await run_until_crew_cancel(c)
    status, err = await call(c, "passenger", "record_decision", kind="rebook_passenger",
                             flight_id="F56", action="rebook Sam onto F56", based_on=["K3"],
                             base_seq=3, passenger_id="P9", leg=2)
    assert status == 409 and err["error"]["code"] == "stale_write"
    assert err["error"]["base_seq"] == 3 and err["error"]["ctx_seq"] == 5
    rej = [e for e in await backlog(c) if e.get("result") == "rejected"]
    assert rej[-1]["enforced_by"] == "relate"


async def test_baseline_rebook_onto_full_flight_is_unavailable(ctx, relate_url):
    """Fills F34 with a direct Relate write (no seed change), then Olivia's rebook must say why."""
    c = ctx
    await c.post("/admin/mode", json={"mode": "baseline"})
    await c.post("/admin/reset")
    await ok(c, "operator", "post_fact", kind="delay", flight_id="F12", text="F12 delayed 90 min",
             delay_minutes=90, passenger_id=None)
    # The knock-on delay is what lets Olivia's connection onto F34 work (as in the drift scene).
    await ok(c, "aircraft", "post_fact", kind="delay", flight_id="F34",
             text="F34 delayed 90 min, late inbound aircraft N101", delay_minutes=90, passenger_id=None)
    alt = await ok(c, "passenger", "run_query", **q("alternatives", passenger_id="P1"))
    assert "F34" in [a["flight"] for a in alt["rows"]]
    db = RelateClient(relate_url, "relate", PW)
    try:
        await db.run("MATCH (f:Flight {id:'F34'}) SET f.seats_free = 0")
    finally:
        await db.close()
    status, err = await call(c, "passenger", "record_decision", kind="rebook_passenger",
                             flight_id="F34", action="rebook Olivia onto F34", based_on=["K1", "K2"],
                             base_seq=alt["read_at_seq"], passenger_id="P1", leg=2)
    assert status == 409 and err["error"]["code"] == "flight_unavailable"


async def test_shared_rebook_onto_cancelled_flight_with_current_base_is_unavailable(ctx):
    """Not stale: the passenger re-read after the cancel. Relate's statement still returns no rows."""
    c = ctx
    await run_until_crew_cancel(c)
    fresh = await ok(c, "passenger", "run_query", **q("alternatives", passenger_id="P9"))
    assert fresh["read_at_seq"] == 5 and fresh["rows"] == []
    before = (await c.get("/admin/stats")).json()
    status, err = await call(c, "passenger", "record_decision", kind="rebook_passenger",
                             flight_id="F56", action="rebook Sam onto F56", based_on=["K3"],
                             base_seq=fresh["read_at_seq"], passenger_id="P9", leg=2)
    assert status == 409 and err["error"]["code"] == "flight_unavailable"
    assert err["error"]["flight_status"] == "cancelled"
    after = (await c.get("/admin/stats")).json()
    assert after["seq"] == before["seq"] == 5 and after["nodes"] == before["nodes"]
    assert after["accepted"] == before["accepted"] and after["conflicts"] == before["conflicts"] == 0
    assert after["rejected_stale"] == before["rejected_stale"] == 0
    assert after["rejected_other"] == before["rejected_other"] + 1
    rej = [e for e in await backlog(c) if e.get("result") == "rejected"]
    assert rej[-1]["error"] == "flight_unavailable" and "enforced_by" not in rej[-1]


async def test_model_reads_emit_read_events(ctx):
    c = ctx
    await run_until_crew_cancel(c)
    reads = [e for e in await backlog(c) if e["type"] == "Read"]
    alt = [e for e in reads if e["query"] == "alternatives"]
    assert alt[0]["by"] == "passenger" and alt[0]["read_at_seq"] == 3
    assert alt[0]["args"] == {"passenger_id": "P9"} and alt[0]["rows"] == 1
    assert alt[0]["tool"] == "run_query" and alt[0]["result"] == "read"
    assert {e["by"] for e in reads} <= {"aircraft", "crew", "passenger"}
    stats = (await c.get("/admin/stats")).json()
    assert stats["reads"] == len(reads) and stats["queries"] == len([e for e in reads if e["tool"] == "run_query"])


async def test_read_event_shapes_for_each_tool(ctx):
    c = ctx
    await run_until_crew_cancel(c)
    await ok(c, "passenger", "get_context", flight_id="F56")
    await ok(c, "crew", "changes_since", since_seq=3)
    reads = [e for e in await backlog(c) if e["type"] == "Read"]
    gc = [e for e in reads if e["tool"] == "get_context"][-1]
    assert gc["query"] is None and gc["args"] == {"flight_id": "F56"}
    assert gc["by"] == "passenger" and gc["rows"] == 4  # 1 + K3, K4, D1
    cs = [e for e in reads if e["tool"] == "changes_since"][-1]
    assert cs["query"] is None and cs["args"] == {"since_seq": 3} and cs["by"] == "crew"
    assert cs["rows"] == 2  # K4 and D1 come after seq 3


async def test_harness_and_operator_reads_emit_nothing(ctx):
    c = ctx
    await c.post("/tools/changes_since", json={"since_seq": 0},
                 headers={"X-Agent-Id": "crew", "X-Read-Source": "harness"})
    await ok(c, "operator", "run_query", **q("cascade", flight_id="F12"))
    assert [e for e in await backlog(c) if e["type"] == "Read"] == []
    stats = (await c.get("/admin/stats")).json()
    assert stats["reads"] == 0 and stats["queries"] == 0


# ------------------------------------------------------- board deltas and real Cypher

async def test_flight_deltas_rebuild_board(ctx):
    c = ctx
    start = {f["id"]: f for f in (await c.get("/flights")).json()["flights"]}
    await run_until_crew_cancel(c)
    alt = await ok(c, "passenger", "run_query", **q("alternatives", passenger_id="P1"))
    await ok(c, "passenger", "record_decision", kind="rebook_passenger", flight_id="F34",
             action="rebook Olivia", based_on=["K1", "K2"], base_seq=alt["read_at_seq"],
             passenger_id="P1", leg=2)
    events = await backlog(c)
    board = dict(start)
    for e in events:
        for row in e.get("flights_changed", []):
            board[row["id"]] = {**board[row["id"]], **row}
    live = {f["id"]: f for f in (await c.get("/flights")).json()["flights"]}
    assert board == live
    rebook = [e for e in events if e.get("kind") == "rebook_passenger"][-1]
    assert [r["id"] for r in rebook["flights_changed"]] == ["F34", "F90"]
    # Delta rows carry exactly the /flights keys, so a reducer can merge them blindly.
    assert all(set(r) == set(live["F34"]) for e in events for r in e.get("flights_changed", []))


async def test_only_accepted_writes_carry_flight_deltas(ctx):
    c = ctx
    await run_until_crew_cancel(c)
    status, _ = await call(c, "passenger", "record_decision", kind="rebook_passenger",
                           flight_id="F56", action="rebook Sam onto F56", based_on=["K2"],
                           base_seq=3, passenger_id="P9", leg=2)
    assert status == 409
    events = await backlog(c)
    for e in events:
        if e.get("type") in ("Fact", "Decision") and e["result"] == "accepted":
            assert e["flights_changed"] and e["flights_changed"][0]["id"] == e["flight"]
        else:
            assert "flights_changed" not in e
    cancel = next(e for e in events if e.get("kind") == "cancel_flight")
    assert cancel["flights_changed"][0]["status"] == "cancelled"
    assert cancel["flights_changed"][0]["ctx_seq"] == cancel["seq"]


async def test_queries_endpoint_serves_real_cypher(service):
    body = (await service.get("/queries")).json()
    from context_service import queries as Q
    assert set(body["named"]) == set(Q.NAMED_QUERIES)
    assert body["named"]["cascade"] == Q.CASCADE
    assert set(body["guarded"]) == {"cancel_flight", "hold_flight", "rebook_passenger"}
    assert "f.ctx_seq <= $base_seq" in body["guarded"]["rebook_passenger"]


async def test_replay_files_are_served(service):
    r = await service.get("/replay/shared")
    assert r.status_code == 200
    body = r.json()
    assert body["mode"] == "shared" and body["flights"] and body["events"]
    assert any(e.get("enforced_by") == "relate" for e in body["events"])
    assert all("flights_changed" in e for e in body["events"] if e.get("result") == "accepted")
    assert (await service.get("/replay/nope")).status_code == 404


async def test_healthz_lists_agents_that_called_lately(relate_url):
    app = create_app(relate_url=relate_url, relate_pw=PW)  # its own app, so other tests' calls don't count
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://ctx") as c:
            body = (await c.get("/healthz")).json()
            assert body["ok"] is True and body["agents"] == []
            await call(c, "operator", "changes_since", since_seq=0)
            assert (await c.get("/healthz")).json()["agents"] == [], "the operator is a person, not an agent"
            await call(c, "crew", "changes_since", since_seq=0)
            await call(c, "passenger", "changes_since", since_seq=0)
            assert (await c.get("/healthz")).json()["agents"] == ["crew", "passenger"]
