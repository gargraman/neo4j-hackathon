"""The one model client (doc D7, 8.8). All OpenAI-specific code lives here.

run_model_with_tools() sends the role prompt, the rendered changes and the five
tool definitions, executes every function_call against the context service,
feeds the results back, and stops when the model calls no tools or after MAX_ROUNDS.

End-of-turn check (passenger only): before the turn ends, the executor runs
missed_connections itself. If passengers are still unhandled, the model gets one
follow-up message naming them and NUDGE_ROUNDS more rounds. This is a harness
guard against the model stopping early, disclosed in the README.
"""

from __future__ import annotations

import json
import logging
import os
import time
from typing import Any

import httpx
from openai import OpenAI

from agents.metrics import MODEL_SECONDS, NUDGES, TOKENS, TOOL_CALLS
from agents.tracing import NullTracer, Tracer, TurnTrace
from context_service.tools_schema import TOOLS

log = logging.getLogger("agent")
MAX_ROUNDS = 12
NUDGE_ROUNDS = 6
# Marks the harness's own reads so the context service does not show them as model reads.
HARNESS_HEADERS = {"X-Read-Source": "harness"}


class ToolExecutor:
    """Maps a model function_call onto POST /tools/<name>. Holds the demo staging knobs."""

    def __init__(self, context_url: str, role: str):
        self.role = role
        self.http = httpx.Client(base_url=context_url, headers={"X-Agent-Id": role}, timeout=30.0)
        self.stagger = float(os.environ.get("DEMO_STAGGER_SECONDS", "10")) if role == "passenger" else 0.0
        self.crew_delay = float(os.environ.get("CREW_DECIDE_DELAY_SECONDS", "0")) if role == "crew" else 0.0
        self.new_turn()

    def new_turn(self, epoch: int | None = None) -> None:
        self.epoch = epoch
        self.staggered = False
        self.stale_count = 0
        self.stop_turn = False
        self.nudged = False

    def followup(self) -> str | None:
        """One end-of-turn check per turn: name passengers still missing a connection."""
        if self.role != "passenger" or self.nudged or self.stop_turn:
            return None
        self.nudged = True
        data = self.http.post("/tools/run_query", json={
            "name": "missed_connections", "flight_id": None, "passenger_id": None,
            "crew_id": None, "decision_id": None}, headers=HARNESS_HEADERS).json()
        if "rows" not in data or (self.epoch is not None and data.get("epoch") != self.epoch):
            return None
        rows = data["rows"]
        if not rows:
            return None
        who = "; ".join(f"{r['passenger_id']} {r['passenger']} (missed {r['missed']} at {r['at']}, "
                        f"leg {r['leg']})" for r in rows)
        log.info("end-of-turn check: still unhandled -> %s", who)
        return (f"Check before stopping (read_at_seq={data['read_at_seq']}): these passengers still "
                f"miss a connection with no rebook and no note: {who}. For each one, run alternatives "
                "now, then rebook onto the earliest with base_seq = that read's read_at_seq, or post "
                "a note on the missed flight with passenger_id if there is no alternative.")

    def call(self, name: str, args: dict[str, Any]) -> dict[str, Any]:
        if name == "record_decision":
            # Doc 8.6: a fixed gap between reading and writing makes the drift scene repeatable.
            if args.get("kind") == "rebook_passenger" and self.stagger and not self.staggered:
                log.info("staging: waiting %.0fs before the first rebook of this turn", self.stagger)
                time.sleep(self.stagger)
                self.staggered = True
            if args.get("kind") == "cancel_flight" and self.crew_delay:
                time.sleep(self.crew_delay)
        headers = {"X-Epoch": str(self.epoch)} if self.epoch is not None else {}
        resp = self.http.post(f"/tools/{name}", json=args, headers=headers)
        data = resp.json()
        err = data.get("error") if isinstance(data, dict) else None
        log.info("%-15s %s -> %s", name, _short(args), _short(err or data))
        if err and err.get("code") == "epoch_changed":
            log.info("store was reset during this turn; ending turn")
            self.stop_turn = True
        elif self.epoch is not None and isinstance(data, dict) and data.get("epoch") not in (None, self.epoch):
            log.info("store was reset during this turn (epoch %s -> %s); ending turn",
                     self.epoch, data.get("epoch"))
            self.stop_turn = True
        if err and err.get("code") == "stale_write":
            self.stale_count += 1
            if self.stale_count >= 2:  # doc 8.4 step 4: stop and ask the operator
                self.post_operator_note(args, err)
                self.stop_turn = True
        return data

    def post_operator_note(self, args: dict, err: dict) -> None:
        text = (f"{self.role}: two stale writes on {err.get('flight_id')} "
                f"({args.get('kind')}); operator please review")[:120]
        self.http.post("/tools/post_fact", headers={"X-Epoch": str(self.epoch)}, json={
            "kind": "note", "flight_id": err.get("flight_id") or args.get("flight_id"),
            "text": text, "delay_minutes": None, "passenger_id": args.get("passenger_id")})


def _short(obj: Any, n: int = 220) -> str:
    s = json.dumps(obj, default=str)
    return s if len(s) <= n else s[: n - 3] + "..."


class ModelClient:
    def __init__(self, client: OpenAI | None = None, model: str | None = None) -> None:
        # Bounded calls: the SDK default (600 s) let one network blip freeze a turn for ~25 min.
        self.client = client or OpenAI(api_key=os.environ["LLM_API_KEY"],
                                       timeout=float(os.environ.get("LLM_TIMEOUT_SECONDS", "60")),
                                       max_retries=2)
        self.model = model or os.environ["LLM_MODEL"]
        temp = os.environ.get("LLM_TEMPERATURE", "").strip()
        self.extra: dict[str, Any] = {"temperature": float(temp)} if temp else {}

    def run_model_with_tools(self, system_prompt: str, user_message: str, executor: ToolExecutor,
                             epoch: int | None = None, *, role: str = "agent", mode: str | None = None,
                             latest_seq: int | None = None, tracer: Tracer | None = None) -> int:
        """Returns the number of tool calls made. One tracer turn wraps the whole loop."""
        meta = {"epoch": epoch, "mode": mode, "latest_seq": latest_seq, "role": role}
        with (tracer or NullTracer()).turn(role, meta) as trace:
            return self._run(system_prompt, user_message, executor, epoch, role, trace)

    def _run(self, system_prompt: str, user_message: str, executor: ToolExecutor,
             epoch: int | None, role: str, trace: TurnTrace) -> int:
        executor.new_turn(epoch)
        items: list[Any] = [{"role": "user", "content": user_message}]
        calls, rounds, budget = 0, 0, MAX_ROUNDS
        while rounds < budget:
            rounds += 1
            started = time.monotonic()
            resp = self.client.responses.create(
                model=self.model, instructions=system_prompt, input=items, tools=TOOLS,
                store=False, **self.extra,
            )
            MODEL_SECONDS.labels(role).observe(time.monotonic() - started)
            usage = _record_usage(role, getattr(resp, "usage", None))
            trace.generation(self.model, list(items), _dump_output(resp), usage)
            fn_calls = [o for o in resp.output if o.type == "function_call"]
            if not fn_calls:
                text = (resp.output_text or "").strip()
                if text:
                    log.info("model: %s", text[:200])
                follow = getattr(executor, "followup", lambda: None)()
                if not follow:
                    return calls
                NUDGES.labels(role).inc()
                trace.event("end_of_turn_check", {"message": follow})
                items.extend(o.model_dump(exclude_none=True) for o in resp.output)
                items.append({"role": "user", "content": follow})
                budget = rounds + NUDGE_ROUNDS
                continue
            # Echo the model's output items back (reasoning items included), then the results.
            items.extend(o.model_dump(exclude_none=True) for o in resp.output)
            for fc in fn_calls:
                calls += 1
                args: dict[str, Any] = {}
                try:
                    args = json.loads(fc.arguments or "{}")
                    result = executor.call(fc.name, args)
                except (json.JSONDecodeError, httpx.HTTPError) as e:
                    result = {"error": {"code": "client_error", "retryable": True, "hint": str(e)}}
                err = result.get("error") if isinstance(result, dict) else None
                outcome = (err.get("code") if isinstance(err, dict) else None) or "ok"
                TOOL_CALLS.labels(role, fc.name, outcome).inc()
                trace.tool(fc.name, args, result)
                items.append({"type": "function_call_output", "call_id": fc.call_id,
                              "output": json.dumps(result, default=str)})
            if executor.stop_turn:
                if executor.stale_count >= 2:
                    log.info("two stale writes this turn; posted a note for the operator and stopped")
                return calls
        log.warning("stopped after %d rounds", rounds)
        return calls


def _record_usage(role: str, usage: Any) -> dict[str, int] | None:
    """Token counts from a response, read defensively (test fakes carry no usage)."""
    if usage is None:
        return None
    inp, out = getattr(usage, "input_tokens", None), getattr(usage, "output_tokens", None)
    details: dict[str, int] = {}
    for kind, n in (("input", inp), ("output", out)):
        if isinstance(n, int):
            TOKENS.labels(role, kind).inc(n)
            details[kind] = n
    if details:
        details["total"] = sum(details.values())
    return details or None


def _dump_output(resp: Any) -> Any:
    try:
        return [o.model_dump(exclude_none=True) for o in resp.output]
    except Exception:
        return None
