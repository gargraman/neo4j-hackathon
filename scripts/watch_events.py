"""Tail the context service's /events stream as a readable log (UI stand-in).

Usage:
    uv run python scripts/watch_events.py [--url http://127.0.0.1:8000] [--replay]
"""

from __future__ import annotations

import argparse
import json

import httpx

COLOURS = {"operator": "\033[37m", "aircraft": "\033[36m", "crew": "\033[33m", "passenger": "\033[35m"}
RED, BOLD, DIM, RESET = "\033[41;97m", "\033[1m", "\033[2m", "\033[0m"


def fmt(e: dict) -> str:
    if e["type"] == "Admin":
        return f"{BOLD}--- {e['result']}: epoch {e['epoch']}, mode {e['mode']} ---{RESET}"
    if e["type"] == "Read":
        return (f"{DIM}{e['by']:<9} read v{e['read_at_seq']} {e['query'] or e['tool']} "
                f"{e['args']} -> {e['rows']} rows{RESET}")
    c = COLOURS.get(e.get("by"), "")
    seq = f"seq {e['seq']:>2}" if e.get("seq") is not None else "      "
    head = f"{c}{e['by']:<9}{RESET} {seq}  {e['id']:<4} {e['kind']:<17} {e.get('flight', ''):<4}"
    if e["result"] == "rejected":
        detail = e.get("error")
        if e.get("ctx_seq") is not None:
            detail += f" (base {e.get('base_seq')} < ctx {e['ctx_seq']})"
        return f"{RED} REJECTED {RESET} {head} {e.get('text', '')}  -> {detail}"
    tag = f" {RED} CONFLICT {RESET}" if e.get("conflict") else ""
    return f"           {head} {e.get('text', '')}{tag}"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default="http://127.0.0.1:8000")
    ap.add_argument("--replay", action="store_true", help="print this epoch's earlier events first")
    a = ap.parse_args()
    with httpx.stream("GET", f"{a.url}/events", params={"replay": int(a.replay)}, timeout=None) as r:
        for line in r.iter_lines():
            if line.startswith("data: "):
                print(fmt(json.loads(line[6:])), flush=True)


if __name__ == "__main__":
    main()
