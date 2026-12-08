"""Agent process (doc 8.2). One image, role set by ROLE.

Usage:
    ROLE=crew CONTEXT_URL=http://127.0.0.1:8100 LLM_API_KEY=... LLM_MODEL=... \
        uv run python -m agents.loop

The agent keeps no picture of the world between turns, only last_seq and the
store epoch. It re-reads the shared context every turn.
"""

from __future__ import annotations

import logging
import os
import sys
import time
from collections.abc import Mapping

import httpx

from agents.llm import HARNESS_HEADERS, ModelClient, ToolExecutor
from agents.metrics import TURNS, serve_from_env
from agents.roles import cares_about, render, system_prompt
from agents.tracing import tracer_from_env


def llm_configured(env: Mapping[str, str]) -> bool:
    """True when both LLM_API_KEY and LLM_MODEL are non-empty."""
    return bool(env.get("LLM_API_KEY", "").strip() and env.get("LLM_MODEL", "").strip())


def turn_view(everything: Mapping, role: str) -> tuple[list[dict], int]:
    """What the model is shown for a turn: every change by other agents in the per-turn
    since_seq=0 snapshot, and that snapshot's own latest_seq. The service sets the agent's
    base_seq clamp to this read, so the model must be shown exactly what this read returned,
    not an earlier settle-loop read."""
    seen = [c for c in everything.get("changes", []) if c.get("by") != role]
    return seen, everything["latest_seq"]


def main() -> None:
    role = os.environ["ROLE"]
    logging.basicConfig(level=logging.INFO, format=f"%(asctime)s {role:<9} %(message)s",
                        datefmt="%H:%M:%S", stream=sys.stdout)
    logging.getLogger("httpx").setLevel(logging.WARNING)
    log = logging.getLogger("agent")
    context_url = os.environ.get("CONTEXT_URL", "http://127.0.0.1:8100")
    poll = float(os.environ.get("POLL_SECONDS", "2"))
    settle = float(os.environ.get("SETTLE_SECONDS", "3"))

    serve_from_env()
    if not llm_configured(os.environ):
        log.info("no LLM key: agent idle; console replay still works")
        while True:
            time.sleep(60)

    executor = ToolExecutor(context_url, role)
    model = ModelClient()
    tracer = tracer_from_env()
    prompt = system_prompt(role)
    last_seq, epoch = 0, None
    log.info("started; polling %s every %.0fs", context_url, poll)

    while True:
        try:
            res = executor.http.post("/tools/changes_since", json={"since_seq": last_seq}, headers=HARNESS_HEADERS).json()
            if res.get("epoch") != epoch:  # store was reset: start over (gap 5)
                if epoch is not None:
                    log.info("store reset (epoch %s); starting over", res.get("epoch"))
                epoch, last_seq = res.get("epoch"), 0
                res = executor.http.post("/tools/changes_since", json={"since_seq": 0}, headers=HARNESS_HEADERS).json()

            relevant = [c for c in res["changes"] if cares_about(c, role)]
            if relevant:
                # Let a burst of related writes land before acting (e.g. K2 and K3 together).
                while settle:
                    time.sleep(settle)
                    newer = executor.http.post("/tools/changes_since",
                                               json={"since_seq": res["latest_seq"]}, headers=HARNESS_HEADERS).json()
                    if newer.get("epoch") != epoch:
                        break
                    more = [c for c in newer["changes"] if cares_about(c, role)]
                    if not more:  # only keep waiting while changes *this role cares about* arrive
                        break
                    res = {**newer, "changes": res["changes"] + newer["changes"]}
                    relevant += more
                log.info("turn at seq %s: %s", res["latest_seq"],
                         ", ".join(f"{c['id']}({c.get('kind')})" for c in relevant))
                # cares_about decides *whether* to act; the model sees every change by others in
                # this epoch, so e.g. the passenger agent can cite the operator's K1 even though K1
                # alone never wakes it (and last_seq already moved past it).
                everything = executor.http.post("/tools/changes_since", json={"since_seq": 0}, headers=HARNESS_HEADERS).json()
                seen, turn_seq = turn_view(everything, role)
                TURNS.labels(role).inc()
                n = model.run_model_with_tools(prompt, render(seen, turn_seq), executor, epoch,
                                               role=role, mode=res.get("mode"),
                                               latest_seq=turn_seq, tracer=tracer)
                log.info("turn done, %d tool calls", n)
                # The model was shown everything up to turn_seq, so don't wake again on it.
                if everything.get("epoch") == epoch:
                    res = {**res, "latest_seq": max(res["latest_seq"], turn_seq)}
            last_seq = res["latest_seq"]
        except httpx.HTTPError as e:
            log.warning("context service unreachable: %s", e)
        except Exception:  # keep the agent alive through a bad model turn
            log.exception("turn failed")
        time.sleep(poll)


if __name__ == "__main__":
    main()
