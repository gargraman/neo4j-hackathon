"""The Responses API tool loop against a mocked OpenAI transport (no key needed)."""

from __future__ import annotations

import json

import httpx
from openai import OpenAI

from agents.llm import ModelClient
from agents.loop import turn_view
from agents.roles import render


def _resp(output: list[dict]) -> dict:
    return {"id": "resp_x", "object": "response", "created_at": 0, "model": "m", "status": "completed",
            "output": output, "parallel_tool_calls": True, "tool_choice": "auto", "tools": []}


def _fc(i: int, name: str, args: dict) -> dict:
    return {"type": "function_call", "id": f"fc_{i}", "call_id": f"call_{i}", "name": name,
            "arguments": json.dumps(args), "status": "completed"}


class FakeExecutor:
    def __init__(self):
        self.calls, self.stop_turn = [], False

    def new_turn(self, epoch=None):
        self.stop_turn = False

    def call(self, name, args):
        self.calls.append((name, args))
        return {"read_at_seq": 1, "rows": []}


def test_loop_executes_calls_and_feeds_results_back():
    requests = []
    script = [
        _resp([_fc(1, "run_query", {"name": "cascade", "flight_id": "F12", "passenger_id": None,
                                    "crew_id": None, "decision_id": None}),
               _fc(2, "get_context", {"flight_id": "F34"})]),
        _resp([{"type": "message", "id": "m1", "role": "assistant", "status": "completed",
                "content": [{"type": "output_text", "text": "no action", "annotations": []}]}]),
    ]

    def handler(req: httpx.Request) -> httpx.Response:
        requests.append(json.loads(req.content))
        return httpx.Response(200, json=script[len(requests) - 1])

    client = OpenAI(api_key="test", http_client=httpx.Client(transport=httpx.MockTransport(handler)))
    ex = FakeExecutor()
    n = ModelClient(client=client, model="m").run_model_with_tools("sys", "changes", ex)

    assert n == 2
    assert [c[0] for c in ex.calls] == ["run_query", "get_context"]
    assert requests[0]["tools"][0]["strict"] is True and requests[0]["instructions"] == "sys"
    outputs = [i for i in requests[1]["input"] if i.get("type") == "function_call_output"]
    assert [o["call_id"] for o in outputs] == ["call_1", "call_2"]
    echoed = [i for i in requests[1]["input"] if i.get("type") == "function_call"]
    assert len(echoed) == 2


class NudgingExecutor(FakeExecutor):
    def new_turn(self, epoch=None):
        super().new_turn(epoch)
        self.nudged = False

    def followup(self):
        if self.nudged:
            return None
        self.nudged = True
        return "Check before stopping: P1 Olivia still unhandled."


def test_end_of_turn_check_gives_one_followup():
    requests = []
    done = _resp([{"type": "message", "id": "m1", "role": "assistant", "status": "completed",
                   "content": [{"type": "output_text", "text": "done", "annotations": []}]}])
    script = [done,
              _resp([_fc(1, "run_query", {"name": "alternatives", "flight_id": None, "passenger_id": "P1",
                                          "crew_id": None, "decision_id": None})]),
              done]

    def handler(req: httpx.Request) -> httpx.Response:
        requests.append(json.loads(req.content))
        return httpx.Response(200, json=script[len(requests) - 1])

    client = OpenAI(api_key="test", http_client=httpx.Client(transport=httpx.MockTransport(handler)))
    ex = NudgingExecutor()
    n = ModelClient(client=client, model="m").run_model_with_tools("sys", "changes", ex)
    assert n == 1 and len(requests) == 3  # stopped, nudged once, acted, stopped for good
    assert requests[1]["input"][-1] == {"role": "user", "content": "Check before stopping: P1 Olivia still unhandled."}


def test_only_the_harness_check_is_tagged_as_harness_read():
    from agents.llm import HARNESS_HEADERS, ToolExecutor

    seen = []

    def handler(req: httpx.Request) -> httpx.Response:
        seen.append(req.headers.get("x-read-source"))
        return httpx.Response(200, json={"read_at_seq": 1, "epoch": 1, "rows": []})

    ex = ToolExecutor("http://ctx.test", "passenger")
    ex.http = httpx.Client(base_url="http://ctx.test", headers={"X-Agent-Id": "passenger"},
                           transport=httpx.MockTransport(handler))
    ex.new_turn(1)
    ex.call("run_query", {"name": "alternatives", "passenger_id": "P9"})
    assert ex.followup() is None
    assert seen == [None, HARNESS_HEADERS["X-Read-Source"]]


class FakeTrace:
    def __init__(self):
        self.generations, self.tools, self.events = [], [], []

    def generation(self, model, input, output, usage):
        self.generations.append((model, usage))

    def tool(self, name, args, result):
        self.tools.append(name)

    def event(self, name, data):
        self.events.append(name)


class FakeTracer:
    def __init__(self):
        self.turns = []

    def turn(self, role, meta):
        from contextlib import contextmanager

        @contextmanager
        def cm():
            trace = FakeTrace()
            self.turns.append((role, meta, trace))
            yield trace
        return cm()


def _done():
    return _resp([{"type": "message", "id": "m1", "role": "assistant", "status": "completed",
                   "content": [{"type": "output_text", "text": "done", "annotations": []}]}])


def _scripted(script):
    requests = []

    def handler(req: httpx.Request) -> httpx.Response:
        requests.append(json.loads(req.content))
        return httpx.Response(200, json=script[len(requests) - 1])

    return OpenAI(api_key="test", http_client=httpx.Client(transport=httpx.MockTransport(handler)))


def test_loop_traces_turn_generations_and_tools():
    from agents.metrics import TOOL_CALLS

    before = TOOL_CALLS.labels("agent", "run_query", "ok")._value.get()
    client = _scripted([
        _resp([_fc(1, "run_query", {"name": "cascade", "flight_id": "F12", "passenger_id": None,
                                    "crew_id": None, "decision_id": None}),
               _fc(2, "get_context", {"flight_id": "F34"})]),
        _done()])
    tracer = FakeTracer()
    n = ModelClient(client=client, model="m").run_model_with_tools(
        "sys", "changes", FakeExecutor(), 3, mode="shared", latest_seq=7, tracer=tracer)
    assert n == 2
    assert len(tracer.turns) == 1
    role, meta, trace = tracer.turns[0]
    assert role == "agent" and meta["role"] == "agent" and meta["mode"] == "shared"
    assert meta["epoch"] == 3 and meta["latest_seq"] == 7
    assert len(trace.generations) == 2 and trace.tools == ["run_query", "get_context"]
    assert TOOL_CALLS.labels("agent", "run_query", "ok")._value.get() == before + 1


def test_nudge_is_traced_as_event():
    client = _scripted([_done(),
                        _resp([_fc(1, "run_query", {"name": "alternatives", "flight_id": None,
                                                    "passenger_id": "P1", "crew_id": None,
                                                    "decision_id": None})]),
                        _done()])
    tracer = FakeTracer()
    ModelClient(client=client, model="m").run_model_with_tools(
        "sys", "changes", NudgingExecutor(), tracer=tracer)
    assert tracer.turns[0][2].events == ["end_of_turn_check"]


def test_turn_view_comes_from_the_per_turn_read():
    # The settle loop's last relevant read was at seq 5, but the per-turn since_seq=0 read
    # happened later, at seq 7. The service clamps base_seq to that later read, so the model
    # must be shown it: latest_seq 7 and the seq 6 and 7 changes, not a view cut at 5.
    everything = {"latest_seq": 7, "changes": [
        {"id": "K1", "seq": 3, "by": "operator"},
        {"id": "F5", "seq": 5, "by": "aircraft"},
        {"id": "F6", "seq": 6, "by": "crew"},
        {"id": "D1", "seq": 7, "by": "aircraft"},
    ]}
    seen, latest = turn_view(everything, "crew")
    assert latest == 7
    assert [c["id"] for c in seen] == ["K1", "F5", "D1"]  # own change F6 dropped, later ones kept
    assert "latest_seq=7" in render(seen, latest)
