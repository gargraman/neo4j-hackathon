"""Build the pristine Ops Room store (doc sections 4.1, 6, 10).

Usage:
    uv run python seed/seed.py [STORE_DIR]      # default: data/opsroom

Wipes STORE_DIR and rebuilds it in embedded mode. Must run while no
`relate serve` process holds the store (one writer per store).
Coordinates are approximate public airport locations; all people are synthetic.
"""

from __future__ import annotations

import shutil
import sys
from pathlib import Path

import relate

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_STORE = ROOT / "data" / "opsroom"
DAY = "2026-12-01T"

SCHEMA = [
    "CREATE CONSTRAINT flight_id IF NOT EXISTS FOR (f:Flight) REQUIRE f.id IS UNIQUE",
    "CREATE CONSTRAINT fact_id IF NOT EXISTS FOR (f:Fact) REQUIRE f.id IS UNIQUE",
    "CREATE CONSTRAINT decision_id IF NOT EXISTS FOR (d:Decision) REQUIRE d.id IS UNIQUE",
    "CREATE CONSTRAINT airport_code IF NOT EXISTS FOR (a:Airport) REQUIRE a.code IS UNIQUE",
    "CREATE CONSTRAINT aircraft_tail IF NOT EXISTS FOR (a:Aircraft) REQUIRE a.tail IS UNIQUE",
    "CREATE CONSTRAINT crew_id IF NOT EXISTS FOR (c:Crew) REQUIRE c.id IS UNIQUE",
    "CREATE CONSTRAINT passenger_id IF NOT EXISTS FOR (p:Passenger) REQUIRE p.id IS UNIQUE",
    "CREATE CONSTRAINT agent_id IF NOT EXISTS FOR (a:Agent) REQUIRE a.id IS UNIQUE",
    "CREATE INDEX fact_seq IF NOT EXISTS FOR (f:Fact) ON (f.seq)",
    "CREATE POINT INDEX airport_loc IF NOT EXISTS FOR (a:Airport) ON (a.loc)",
]

AIRPORTS = [
    ("ORD", "Chicago O'Hare", 41.9786, -87.9048),
    ("DEN", "Denver", 39.8561, -104.6737),
    ("SFO", "San Francisco", 37.6213, -122.3790),
    ("OAK", "Oakland", 37.7126, -122.2197),
    ("SEA", "Seattle-Tacoma", 47.4502, -122.3088),
]

FLIGHTS = [
    ("F12", "ORD", "DEN", "N101", "08:00", "10:30"),
    ("F34", "DEN", "SFO", "N101", "11:15", "13:45"),
    ("F56", "SFO", "SEA", "N101", "14:30", "16:40"),
    ("F78", "DEN", "SFO", "N202", "15:00", "17:30"),
    ("F90", "DEN", "OAK", "N303", "12:15", "14:50"),
    ("F60", "SFO", "SEA", "N404", "14:15", "16:25"),
]

# Limit 700 (doc said 660): the doc's own seed put C7 over 660 on the undelayed schedule
# (05:30 -> 16:40 = 670 min), so the crew could cancel F56 before the cascade existed.
# With 700 the schedule is legal and the 90-min delay pushes F56 to 760 min, over by 60.
CREWS = [("C7", "05:30", 700, ["F12", "F34", "F56"])]

# Each name starts like the city the person is booked to (Olivia to Oakland, Sam to Seattle).
# Keep P1 before P9 alphabetically: missed_connections orders by name, and the drift scene relies on it.
PASSENGERS = [
    ("P1", "Olivia", ["F12", "F90"]),
    ("P9", "Sam", ["F34", "F60"]),
]

AGENTS = ["aircraft", "crew", "passenger", "operator"]


def seed(store: Path) -> tuple[int, int]:
    if store.exists():
        shutil.rmtree(store)
    store.parent.mkdir(parents=True, exist_ok=True)
    db = relate.connect(str(store))
    try:
        for stmt in SCHEMA:
            db.execute(stmt)

        db.execute(
            """
            UNWIND $rows AS r
            CREATE (:Airport {code:r.code, name:r.name,
                              loc:point({latitude:r.lat, longitude:r.lon})})
            """,
            {"rows": [dict(code=c, name=n, lat=la, lon=lo) for c, n, la, lo in AIRPORTS]},
        )

        db.execute(
            """
            UNWIND $rows AS r
            MATCH (o:Airport {code:r.o}), (d:Airport {code:r.d})
            MERGE (ac:Aircraft {tail:r.tail})
            CREATE (f:Flight {id:r.id, sched_dep:datetime(r.dep), sched_arr:datetime(r.arr),
                              est_dep:datetime(r.dep), est_arr:datetime(r.arr),
                              status:'scheduled', seats_free:5, ctx_seq:0})
            CREATE (f)-[:FROM]->(o), (f)-[:TO]->(d), (ac)-[:OPERATES]->(f)
            """,
            {
                "rows": [
                    dict(id=i, o=o, d=d, tail=t, dep=f"{DAY}{dep}:00Z", arr=f"{DAY}{arr}:00Z")
                    for i, o, d, t, dep, arr in FLIGHTS
                ]
            },
        )

        # Rotations are derived, not typed (doc 10.3).
        db.execute(
            """
            MATCH (ac:Aircraft)-[:OPERATES]->(f:Flight)
            WITH ac, f ORDER BY f.sched_dep
            WITH ac, collect(f) AS legs
            UNWIND range(0, size(legs)-2) AS i
            WITH legs[i] AS a, legs[i+1] AS b
            CREATE (a)-[:NEXT_LEG]->(b)
            """
        )

        for cid, start, limit, flights in CREWS:
            db.execute(
                """
                CREATE (c:Crew {id:$id, duty_start:datetime($start), max_duty_min:$limit})
                WITH c
                UNWIND $flights AS fid
                MATCH (f:Flight {id:fid})
                CREATE (c)-[:ASSIGNED_TO]->(f)
                """,
                {"id": cid, "start": f"{DAY}{start}:00Z", "limit": limit, "flights": flights},
            )

        for pid, name, legs in PASSENGERS:
            db.execute(
                """
                CREATE (p:Passenger {id:$id, name:$name})
                WITH p
                UNWIND range(0, size($legs)-1) AS i
                MATCH (f:Flight {id:$legs[i]})
                CREATE (p)-[:BOOKED_ON {leg:i+1}]->(f)
                CREATE (p)-[:ORIGINALLY_BOOKED_ON {leg:i+1}]->(f)
                """,
                {"id": pid, "name": name, "legs": legs},
            )

        db.execute("UNWIND $ids AS id CREATE (:Agent {id:id})", {"ids": AGENTS})
        db.execute("CREATE (:Counter {id:'ctx', seq:0})")

        nodes = db.execute("MATCH (n) RETURN count(n) AS c").single()["c"]
        rels = db.execute("MATCH ()-[r]->() RETURN count(r) AS c").single()["c"]
    finally:
        db.close()
    return nodes, rels


def main() -> None:
    store = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_STORE
    nodes, rels = seed(store)
    print(f"seeded {store}: {nodes} nodes, {rels} relationships")
    assert (nodes, rels) == (23, 31), f"expected 23 nodes / 31 rels, got {nodes}/{rels}"


if __name__ == "__main__":
    main()
