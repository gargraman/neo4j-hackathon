"""The Responses API tool loop against a mocked OpenAI transport (no key needed)."""

from __future__ import annotations

import json

import httpx
from openai import OpenAI

from agents.llm import ModelClient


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
        return "Check before stopping: P1 Priya still unhandled."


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
    assert requests[1]["input"][-1] == {"role": "user", "content": "Check before stopping: P1 Priya still unhandled."}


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
