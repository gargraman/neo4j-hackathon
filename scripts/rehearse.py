"""Rehearse the incident N times in one mode and count outcomes (risk K1r, doc 16.1).

Usage (stack running via scripts/dev_up.sh):
    uv run python scripts/rehearse.py --mode shared --runs 10
    uv run python scripts/rehearse.py --mode baseline --runs 10
    uv run python scripts/rehearse.py --mode shared --runs 1 --snapshot examples/after-incident.rl

Per run: set mode, reset, post the operator's F12 delay, wait until no event
has arrived for --quiet seconds (capped at --cap), then read /admin/stats and
the event log.

Clean shared run = >=1 stale rejection, 0 conflicts, F56 cancelled, AND Olivia (P1)
rebooked with a `why` that cites the operator's and the aircraft agent's delay facts.
A run is VOID (excluded from the score, counted separately) when no agent wrote
anything after K1 - that is an outage (e.g. the model API unreachable), not a result.

--record PATH: after the last run, if it was clean (same rule as --snapshot), write a replay
file the console can play back: mode, model, the board before K1, every event of the run
(Read events included) and the `why` rows of each accepted decision. Needs LLM_MODEL in the
environment to label the file (otherwise "unknown").

--snapshot PATH: after the last run, if it was fully clean, clone the served store
(read-only; `relate clone` does not write the source) into PATH (.rl = single file).
"""

from __future__ import annotations

import argparse
import fcntl
import json
import os
import subprocess
from datetime import datetime, timezone
from pathlib import Path
import queue
import threading
import time

import httpx


def listen(url: str, q: queue.Queue, stop: threading.Event) -> None:
    with httpx.stream("GET", f"{url}/events", timeout=None) as r:
        for line in r.iter_lines():
            if stop.is_set():
                return
            if line.startswith("data: "):
                q.put(json.loads(line[6:]))


def why_rows(c: httpx.Client, decision_id: str) -> list[dict]:
    return c.post("/tools/run_query", headers={"X-Agent-Id": "operator"}, json={
        "name": "why", "flight_id": None, "passenger_id": None, "crew_id": None,
        "decision_id": decision_id}).json().get("rows", [])


def one_run(c: httpx.Client, url: str, mode: str, quiet: float, cap: float, record: bool = False) -> dict:
    """With record=True the result also carries a "_record" replay payload (pop it before printing)."""
    c.post("/admin/mode", json={"mode": mode}).raise_for_status()
    epoch = c.post("/admin/reset").json()["epoch"]
    flights0 = c.get("/flights").json()["flights"] if record else None
    q: queue.Queue = queue.Queue()
    stop = threading.Event()
    threading.Thread(target=listen, args=(url, q, stop), daemon=True).start()
    time.sleep(0.5)
    t0 = time.time()
    c.post("/tools/post_fact", headers={"X-Agent-Id": "operator"}, json={
        "kind": "delay", "flight_id": "F12", "text": "F12 delayed 90 min, technical",
        "delay_minutes": 90, "passenger_id": None}).raise_for_status()
    events, last = [], time.time()
    while time.time() - last < quiet and time.time() - t0 < cap:
        try:
            e = q.get(timeout=0.5)
            if e.get("epoch") == epoch and e["type"] != "Admin":
                events.append(e)
                last = time.time()
        except queue.Empty:
            pass
    stop.set()
    stats = c.get("/admin/stats").json()
    rejected = [e for e in events if e["result"] == "rejected"]
    decisions = [f"{e['id']}:{e['kind']}:{e['flight']}" for e in events
                 if e["type"] == "Decision" and e["result"] == "accepted"]
    f56 = next(f for f in c.get("/flights").json()["flights"] if f["id"] == "F56")
    olivia = next((e for e in events if e["type"] == "Decision" and e["result"] == "accepted"
                  and e["kind"] == "rebook_passenger" and e.get("passenger") == "P1"), None)
    why = []
    if olivia:
        why = [f"{r['fact']}:{r['reported_by']}" for r in why_rows(c, olivia["id"])]
    reporters = {w.split(":")[1] for w in why}
    result = {
        "void": stats["seq"] <= 1,
        "olivia": f"{olivia['id']}->{olivia['flight']}" if olivia else None,
        "why": why, "why_ok": {"operator", "aircraft"} <= reporters,
        "secs": round(last - t0),
        "seq": stats["seq"], "stale": stats["rejected_stale"], "other_rej": stats["rejected_other"],
        "conflicts": stats["conflicts"], "f56": f56["status"],
        "rejected": [f"{e['kind']}:{e['flight']}:{e['error']}" for e in rejected],
        "decisions": decisions,
    }
    if record:
        hist = c.get("/admin/history").json()
        result["_record"] = {
            "mode": mode,
            "recorded_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "model": os.environ.get("LLM_MODEL", "").strip() or "unknown",
            "flights": flights0,
            "events": [e for e in hist["events"] if e["type"] != "Admin"],
            "why": {e["id"]: why_rows(c, e["id"]) for e in hist["events"]
                    if e["type"] == "Decision" and e["result"] == "accepted"},
        }
    return result


def is_clean(r: dict, mode: str) -> bool:
    """A run worth keeping: the scripted story happened (shared) or the baseline conflict showed."""
    if r["void"]:
        return False
    if mode == "shared":
        return bool(r["stale"] >= 1 and r["conflicts"] == 0 and r["f56"] == "cancelled"
                    and r["olivia"] and r["why_ok"])
    return r["conflicts"] >= 1


def write_record(last: dict, mode: str, dest: Path) -> None:
    if not is_clean(last, mode):
        print(f"record skipped: last run was not clean ({mode})")
        return
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(json.dumps(last["_record"], indent=1) + "\n")
    print(f"record written: {dest}")


def snapshot(last: dict, mode: str, store: Path, dest: Path) -> None:
    if not is_clean(last, mode):
        print(f"snapshot skipped: last run was not clean ({mode})")
        return
    relate = Path(__file__).resolve().parent.parent / "bin" / "relate"
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists():
        dest.unlink() if dest.is_file() else subprocess.run(["rm", "-rf", str(dest)], check=True)
    subprocess.run([str(relate), "clone", str(store), str(dest)], check=True)
    print(f"snapshot written: {dest}")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default="http://127.0.0.1:8000")
    ap.add_argument("--mode", choices=["shared", "baseline"], default="shared")
    ap.add_argument("--runs", type=int, default=1)
    ap.add_argument("--quiet", type=float, default=40)
    ap.add_argument("--cap", type=float, default=150)
    ap.add_argument("--record", help="write a replay file after a clean last run to this path")
    ap.add_argument("--snapshot", help="clone the store after a clean last run into this path")
    ap.add_argument("--store", default="data/work/opsroom", help="store directory being served")
    a = ap.parse_args()
    # Every run resets the shared store, so two rehearsals at once wreck each other's runs.
    lock = open("/tmp/opsroom-rehearse.lock", "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        raise SystemExit("another rehearse.py is running against the stack; run modes one after the other")
    c = httpx.Client(base_url=a.url, timeout=30)
    results = []
    for i in range(1, a.runs + 1):
        r = one_run(c, a.url, a.mode, a.quiet, a.cap, record=bool(a.record))
        results.append(r)
        print(f"run {i:>2}: " + json.dumps({k: v for k, v in r.items() if k != "_record"}), flush=True)
    if a.record:
        write_record(results[-1], a.mode, Path(a.record))
    if a.snapshot:
        snapshot(results[-1], a.mode, Path(a.store), Path(a.snapshot))
    void = sum(1 for r in results if r["void"])
    valid = [r for r in results if not r["void"]]
    olivia = sum(1 for r in valid if r["olivia"])
    why_ok = sum(1 for r in valid if r["why_ok"])
    print(f"\nvoid runs (no agent activity after K1): {void}")
    print(f"Olivia rebooked: {olivia}/{len(valid)}; why cites operator+aircraft: {why_ok}/{len(valid)}")
    if a.mode == "shared":
        drift = sum(1 for r in valid if r["stale"] >= 1 and r["conflicts"] == 0 and r["f56"] == "cancelled")
        clean = sum(1 for r in valid if r["stale"] >= 1 and r["conflicts"] == 0
                    and r["f56"] == "cancelled" and r["olivia"] and r["why_ok"])
        print(f"shared: drift scene {drift}/{len(valid)}; fully clean (drift + Olivia + why) {clean}/{len(valid)}")
    else:
        hit = sum(1 for r in valid if r["conflicts"] >= 1)
        print(f"baseline: {hit}/{len(valid)} runs with >=1 conflicting action")


if __name__ == "__main__":
    main()
