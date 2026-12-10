"""Every Cypher statement the context service runs (doc section 9, with plan rev 2 edits).

Agents never see this file. They pick a query by name through `run_query`;
the service maps the flat tool arguments onto each statement's parameters.
"""

from __future__ import annotations

# --------------------------------------------------------------------------- reads

COUNTER = "MATCH (c:Counter {id:'ctx'}) RETURN c.seq AS seq"

CHANGES_SINCE = """
MATCH (n) WHERE (n:Fact OR n:Decision) AND n.seq > $since
OPTIONAL MATCH (ag:Agent)-[:POSTED|MADE]->(n)
OPTIONAL MATCH (n)-[:ABOUT|AFFECTS]->(f:Flight)
RETURN n.seq AS seq, labels(n)[0] AS type, n.id AS id, n.kind AS kind,
       coalesce(n.text, n.action) AS text, ag.id AS by, f.id AS flight,
       n.minutes AS minutes, n.passenger AS passenger
ORDER BY seq
"""

FLIGHT_STATE = """
MATCH (f:Flight {id:$flight})-[:FROM]->(o:Airport), (f)-[:TO]->(d:Airport)
RETURN f.id AS id, o.code AS origin, d.code AS dest, f.status AS status,
       f.sched_dep AS sched_dep, f.sched_arr AS sched_arr,
       f.est_dep AS est_dep, f.est_arr AS est_arr,
       f.seats_free AS seats_free, f.ctx_seq AS ctx_seq
"""

FLIGHT_KNOWN = """
MATCH (f:Flight {id:$flight})<-[:ABOUT|AFFECTS]-(n)
WHERE NOT EXISTS { (:Fact)-[:SUPERSEDES]->(n) }
OPTIONAL MATCH (ag:Agent)-[:POSTED|MADE]->(n)
RETURN n.seq AS seq, labels(n)[0] AS type, n.id AS id, n.kind AS kind,
       coalesce(n.text, n.action) AS text, ag.id AS by
ORDER BY seq
"""

# One column list serves /flights and the per-write board deltas (`flights_changed`), so the
# two can never drift apart.
_FLIGHT_ROW_COLUMNS = """f.id AS id, o.code AS origin, d.code AS dest, f.status AS status,
       f.est_dep AS est_dep, f.est_arr AS est_arr,
       duration.inSeconds(f.sched_dep, f.est_dep).seconds / 60 AS delay_min,
       f.seats_free AS seats_free, f.ctx_seq AS ctx_seq"""

LIST_FLIGHTS = f"""
MATCH (f:Flight)-[:FROM]->(o:Airport), (f)-[:TO]->(d:Airport)
RETURN {_FLIGHT_ROW_COLUMNS}
ORDER BY f.sched_dep
"""

FLIGHT_ROW = f"""
MATCH (f:Flight {{id:$flight}})-[:FROM]->(o:Airport), (f)-[:TO]->(d:Airport)
RETURN {_FLIGHT_ROW_COLUMNS}
"""

# ------------------------------------------------------------- named queries (run_query)
# The inbound delay is reported per downstream leg so the model never computes it
# (doc 8.3). Simplification from the doc: the full delay propagates down the rotation.

CASCADE = """
MATCH (f:Flight {id:$flight_id})-[:NEXT_LEG*1..5]->(d:Flight)<-[:OPERATES]-(ac:Aircraft)
RETURN d.id AS flight, ac.tail AS aircraft, d.sched_dep AS sched_dep, d.status AS status,
       duration.inSeconds(f.sched_arr, f.est_arr).seconds / 60 AS inbound_delay_min,
       duration.inSeconds(d.sched_dep, d.est_dep).seconds / 60 AS current_delay_min
ORDER BY d.sched_dep
"""

CREWS_OVER_LIMIT = """
MATCH (c:Crew)-[:ASSIGNED_TO]->(f:Flight)
WHERE f.status <> 'cancelled'
WITH c, f, duration.inSeconds(c.duty_start, f.est_arr).seconds / 60 AS duty_min
WHERE duty_min > c.max_duty_min
RETURN c.id AS crew, f.id AS flight, duty_min, c.max_duty_min AS limit_min,
       duty_min - c.max_duty_min AS over_by_min
ORDER BY f.est_arr
"""

CREW_DEADLINE = """
MATCH (c:Crew {id:$crew_id})
RETURN c.id AS crew, c.duty_start + duration({minutes:c.max_duty_min}) AS must_land_by
"""

MISSED_CONNECTIONS = """
MATCH (p:Passenger)-[b1:BOOKED_ON]->(f1:Flight)-[:TO]->(hub:Airport)
      <-[:FROM]-(f2:Flight)<-[b2:BOOKED_ON]-(p)
WHERE b2.leg = b1.leg + 1
  AND (f1.est_arr + duration({minutes:$mct}) > f2.est_dep OR f2.status = 'cancelled')
  // Escalated passengers (a note to the operator names them) are handled, so they drop out.
  // Rebooked passengers drop out on their own: BOOKED_ON for that leg has moved.
  AND NOT EXISTS { MATCH (k:Fact {kind:'note', passenger:p.id}) }
RETURN p.id AS passenger_id, p.name AS passenger, f1.id AS inbound,
       f2.id AS missed, b2.leg AS leg, hub.code AS at, f2.status AS missed_status
ORDER BY passenger
"""

ALTERNATIVES = """
MATCH (p:Passenger {id:$pid})-[b1:BOOKED_ON]->(f1:Flight)-[:TO]->(hub:Airport)
      <-[:FROM]-(f2:Flight)<-[b2:BOOKED_ON]-(p)
WHERE b2.leg = b1.leg + 1
MATCH (f2)-[:TO]->(dest:Airport)
MATCH (hub)<-[:FROM]-(alt:Flight)-[:TO]->(near:Airport)
WHERE alt <> f2
  AND point.distance(near.loc, dest.loc) <= $km * 1000
  AND alt.est_dep >= f1.est_arr + duration({minutes:$mct})
  AND alt.status <> 'cancelled' AND alt.seats_free > 0
RETURN p.id AS passenger_id, p.name AS passenger, alt.id AS flight, near.code AS arrives,
       hub.code AS from_hub, b2.leg AS leg,
       toInteger(round(point.distance(near.loc, dest.loc)/1000)) AS km_from_booked,
       alt.est_dep AS departs, alt.seats_free AS seats_free
ORDER BY alt.est_dep
"""

WHY = """
MATCH (ag:Agent)-[:MADE]->(d:Decision {id:$did})-[:BASED_ON]->(k:Fact)<-[:POSTED]-(src:Agent)
RETURN ag.id AS decided_by, d.action AS action, k.id AS fact,
       k.text AS because, src.id AS reported_by
ORDER BY k.seq
"""

DECISION_LAG = """
MATCH (d:Decision)-[:BASED_ON]->(k:Fact)
WITH d, min(k.at) AS first_known
RETURN d.id AS decision, duration.inSeconds(first_known, d.at).seconds AS lag_seconds
ORDER BY decision
"""

MCT_MIN = 30
NEARBY_KM = 50

# name -> (cypher, required tool args, builder(tool args) -> cypher params)
NAMED_QUERIES = {
    "cascade": (CASCADE, ["flight_id"], lambda a: {"flight_id": a["flight_id"]}),
    "crews_over_limit": (CREWS_OVER_LIMIT, [], lambda a: {}),
    "crew_deadline": (CREW_DEADLINE, ["crew_id"], lambda a: {"crew_id": a["crew_id"]}),
    "missed_connections": (MISSED_CONNECTIONS, [], lambda a: {"mct": MCT_MIN}),
    "alternatives": (
        ALTERNATIVES,
        ["passenger_id"],
        lambda a: {"pid": a["passenger_id"], "mct": MCT_MIN, "km": NEARBY_KM},
    ),
    "why": (WHY, ["decision_id"], lambda a: {"did": a["decision_id"]}),
    "decision_lag": (DECISION_LAG, [], lambda a: {}),
}

# ------------------------------------------------------------ validation helpers

FACTS_EXIST = """
UNWIND $ids AS id
OPTIONAL MATCH (k:Fact {id:id})
RETURN id, k IS NOT NULL AS ok
"""

PASSENGER_EXISTS = "MATCH (p:Passenger {id:$pid}) RETURN p.id AS id"

PASSENGER_LEG = """
MATCH (p:Passenger {id:$pid})-[:BOOKED_ON {leg:$leg}]->(f:Flight)
RETURN f.id AS flight
"""

# A rebook must leave from the hub where the passenger's previous leg lands, late
# enough to make the connection. Status and seats are deliberately NOT checked here:
# that is the version guard's job, and baseline mode must still be able to conflict.
REBOOK_VALID = """
MATCH (p:Passenger {id:$pid})-[:BOOKED_ON {leg:$prev}]->(f1:Flight)-[:TO]->(hub:Airport)
MATCH (alt:Flight {id:$flight})-[:FROM]->(o:Airport)
RETURN o.code = hub.code AS same_hub, hub.code AS hub, o.code AS origin,
       alt.est_dep >= f1.est_arr + duration({minutes:$mct}) AS makes_it
"""

FACT_DUPE = """
MATCH (k:Fact {kind:$kind})-[:ABOUT]->(:Flight {id:$flight})
WHERE (k.passenger IS NULL AND $pid IS NULL) OR k.passenger = $pid
RETURN k.id AS id, k.seq AS seq
ORDER BY k.seq LIMIT 1
"""

MAX_IDS = """
OPTIONAL MATCH (k:Fact) WITH max(toInteger(substring(k.id, 1))) AS mk
OPTIONAL MATCH (d:Decision) RETURN mk, max(toInteger(substring(d.id, 1))) AS md
"""

NODE_COUNT = "MATCH (n) RETURN count(n) AS c"

# ------------------------------------------------------------------------- writes
# Each write is ONE statement: counter increment, node creation, effect, ctx_seq.
# The service pre-validates every id under its write lock, so the only way a
# guarded statement returns no rows is the guard itself. Relate's guarded statement
# is the only thing that rejects; the service labels why.

POST_FACT_DELAY = """
MATCH (c:Counter {id:'ctx'}) SET c.seq = c.seq + 1
WITH c.seq AS seq
MATCH (a:Agent {id:$agent}), (f:Flight {id:$flight})
CREATE (a)-[:POSTED]->(k:Fact {id:$fid, seq:seq, kind:'delay', text:$text,
                               at:datetime($at), minutes:$m})-[:ABOUT]->(f)
SET f.ctx_seq = seq,
    f.status = CASE WHEN f.status = 'cancelled' THEN 'cancelled' ELSE 'delayed' END,
    f.est_dep = f.sched_dep + duration({minutes:$m}),
    f.est_arr = f.sched_arr + duration({minutes:$m})
RETURN seq
"""

POST_FACT_PLAIN = """
MATCH (c:Counter {id:'ctx'}) SET c.seq = c.seq + 1
WITH c.seq AS seq
MATCH (a:Agent {id:$agent}), (f:Flight {id:$flight})
CREATE (a)-[:POSTED]->(k:Fact {id:$fid, seq:seq, kind:$kind, text:$text,
                               at:datetime($at), passenger:$pid})-[:ABOUT]->(f)
SET f.ctx_seq = seq
RETURN seq
"""

# $enforce = false is baseline mode: the version check (and cancelled check) is off.
CANCEL_FLIGHT = """
MATCH (f:Flight {id:$flight}) WHERE $enforce = false OR f.ctx_seq <= $base_seq
MATCH (c:Counter {id:'ctx'}) SET c.seq = c.seq + 1
WITH f, c.seq AS seq
MATCH (a:Agent {id:$agent})
CREATE (a)-[:MADE]->(d:Decision {id:$did, seq:seq, kind:'cancel_flight', action:$action,
                                 at:datetime($at)})-[:AFFECTS]->(f)
SET f.ctx_seq = seq, f.status = 'cancelled'
WITH d, seq
UNWIND $based_on AS fid
MATCH (k:Fact {id:fid}) CREATE (d)-[:BASED_ON]->(k)
RETURN DISTINCT seq
"""

HOLD_FLIGHT = """
MATCH (f:Flight {id:$flight}) WHERE $enforce = false OR f.ctx_seq <= $base_seq
MATCH (c:Counter {id:'ctx'}) SET c.seq = c.seq + 1
WITH f, c.seq AS seq
MATCH (a:Agent {id:$agent})
CREATE (a)-[:MADE]->(d:Decision {id:$did, seq:seq, kind:'hold_flight', action:$action,
                                 at:datetime($at)})-[:AFFECTS]->(f)
SET f.ctx_seq = seq
WITH d, seq
UNWIND $based_on AS fid
MATCH (k:Fact {id:fid}) CREATE (d)-[:BASED_ON]->(k)
RETURN DISTINCT seq
"""

REBOOK_PASSENGER = """
MATCH (f:Flight {id:$flight})
WHERE f.seats_free > 0
  AND ($enforce = false OR (f.ctx_seq <= $base_seq AND f.status <> 'cancelled'))
MATCH (c:Counter {id:'ctx'}) SET c.seq = c.seq + 1
WITH f, c.seq AS seq
MATCH (a:Agent {id:$agent}), (p:Passenger {id:$pid})-[old:BOOKED_ON {leg:$leg}]->(of:Flight)
SET of.seats_free = of.seats_free + 1
DELETE old
CREATE (p)-[:BOOKED_ON {leg:$leg}]->(f)
CREATE (a)-[:MADE]->(d:Decision {id:$did, seq:seq, kind:'rebook_passenger', action:$action,
                                 at:datetime($at), passenger:$pid})-[:AFFECTS]->(f)
SET f.ctx_seq = seq, f.seats_free = f.seats_free - 1
WITH d, seq
UNWIND $based_on AS fid
MATCH (k:Fact {id:fid}) CREATE (d)-[:BASED_ON]->(k)
RETURN DISTINCT seq
"""

DECISION_STATEMENTS = {
    "cancel_flight": CANCEL_FLIGHT,
    "hold_flight": HOLD_FLIGHT,
    "rebook_passenger": REBOOK_PASSENGER,
}

# Reset runs these in order under the write lock (doc 10.6).
RESET = [
    "MATCH (n) WHERE n:Fact OR n:Decision DETACH DELETE n",
    """MATCH (f:Flight)
       SET f.est_dep = f.sched_dep, f.est_arr = f.sched_arr, f.status = 'scheduled',
           f.seats_free = 5, f.ctx_seq = 0""",
    "MATCH (:Passenger)-[b:BOOKED_ON]->() DELETE b",
    """MATCH (p:Passenger)-[o:ORIGINALLY_BOOKED_ON]->(f:Flight)
       CREATE (p)-[:BOOKED_ON {leg:o.leg}]->(f)""",
    "MATCH (c:Counter {id:'ctx'}) SET c.seq = 0",
]
