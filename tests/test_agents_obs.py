"""Tracing seam, idle-without-key and agent metrics. No network, no LLM key."""

from __future__ import annotations

import threading
import time
from contextlib import contextmanager

from agents.loop import llm_configured
from agents.tracing import LangfuseTracer, NullTracer, tracer_from_env


def test_null_tracer_by_default(monkeypatch):
    monkeypatch.delenv("LANGFUSE_PUBLIC_KEY", raising=False)
    monkeypatch.delenv("LANGFUSE_SECRET_KEY", raising=False)
    assert isinstance(tracer_from_env(), NullTracer)
    monkeypatch.setenv("LANGFUSE_PUBLIC_KEY", "pk")  # one key alone is not enough
    assert isinstance(tracer_from_env(), NullTracer)


class FakeLangfuse:
    def __init__(self):
        self.spans, self.generations, self.events, self.flushes = [], [], [], 0
        self.trace_updates = []
        self.flushed = threading.Event()

    def update_trace(self, **kw):  # the span returned by the root context manager
        self.trace_updates.append(kw)

    @contextmanager
    def start_as_current_span(self, **kw):
        self.spans.append(kw)
        yield self

    @contextmanager
    def start_as_current_generation(self, **kw):
        self.generations.append(kw)
        yield self

    def create_event(self, **kw):
        self.events.append(kw)

    def flush(self):
        self.flushes += 1
        self.flushed.set()


def test_tracer_unreachable_then_recovers():
    fake = FakeLangfuse()
    made = []

    def factory(host, public, secret):
        made.append((host, public))
        return fake

    tracer = LangfuseTracer("http://lf.test", "pk", "sk", probe=iter([False, True]).__next__,
                            client_factory=factory, probe_every=0)
    with tracer.turn("crew", {"mode": "shared"}) as trace:  # probe says no: silent no-op
        trace.generation("m", [], [], None)
        trace.tool("run_query", {}, {})
    assert fake.spans == [] and fake.generations == [] and made == []

    with tracer.turn("crew", {"mode": "shared"}) as trace:  # probe says yes: live
        trace.generation("m", [{"role": "user"}], [], {"input": 3, "output": 2, "total": 5})
        trace.tool("run_query", {"name": "x"}, {"error": {"code": "stale_write"}})
        trace.event("end_of_turn_check", {"message": "m"})
    assert made == [("http://lf.test", "pk")]
    assert [s["name"] for s in fake.spans] == ["turn:crew", "tool:run_query"]
    assert fake.spans[1]["level"] == "ERROR"
    assert fake.generations[0]["usage_details"]["total"] == 5
    assert [e["name"] for e in fake.events] == ["end_of_turn_check"]
    assert fake.trace_updates == [{"name": "turn:crew", "metadata": {"mode": "shared"}}]
    assert fake.flushed.wait(2) and fake.flushes == 1


def test_end_of_turn_does_not_block_on_a_hanging_or_failing_flush():
    release = threading.Event()

    class Hanging(FakeLangfuse):
        def flush(self):
            release.wait(10)

    class Raising(FakeLangfuse):
        def flush(self):
            raise RuntimeError("langfuse down")

    for fake in (Hanging(), Raising()):
        tracer = LangfuseTracer("http://lf.test", "pk", "sk", probe=lambda: True,
                                client_factory=lambda *a, f=fake: f)
        t0 = time.monotonic()
        with tracer.turn("crew", {}) as trace:
            trace.event("x", {})
        assert time.monotonic() - t0 < 1.0
    release.set()


def test_loop_idles_without_key():
    assert llm_configured({"LLM_API_KEY": "", "LLM_MODEL": "m"}) is False
    assert llm_configured({"LLM_API_KEY": "k", "LLM_MODEL": ""}) is False
    assert llm_configured({}) is False
    assert llm_configured({"LLM_API_KEY": "k", "LLM_MODEL": "m"}) is True


def test_agent_metrics_count_tools():
    import json

    import httpx
    from openai import OpenAI

    from agents.llm import ModelClient
    from agents.metrics import NUDGES, TOOL_CALLS

    fc = {"type": "function_call", "id": "fc_1", "call_id": "call_1", "name": "run_query",
          "arguments": json.dumps({"name": "cascade"}), "status": "completed"}
    msg = {"type": "message", "id": "m1", "role": "assistant", "status": "completed",
           "content": [{"type": "output_text", "text": "ok", "annotations": []}]}
    script = iter([fc, msg])

    def handler(req: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={
            "id": "r", "object": "response", "created_at": 0, "model": "m", "status": "completed",
            "output": [next(script)], "parallel_tool_calls": True, "tool_choice": "auto", "tools": []})

    class Ex:
        stop_turn, stale_count = False, 0

        def new_turn(self, epoch=None):
            pass

        def call(self, name, args):
            return {"error": {"code": "stale_write"}}

    labels = ("metrics_role", "run_query", "stale_write")
    before = TOOL_CALLS.labels(*labels)._value.get()
    client = OpenAI(api_key="t", http_client=httpx.Client(transport=httpx.MockTransport(handler)))
    ModelClient(client=client, model="m").run_model_with_tools("s", "u", Ex(), role="metrics_role")
    assert TOOL_CALLS.labels(*labels)._value.get() == before + 1
    assert NUDGES.labels("metrics_role")._value.get() == 0


def test_bad_metrics_port_does_not_crash(monkeypatch, caplog):
    from agents import metrics

    monkeypatch.setattr(metrics, "_started", False)
    monkeypatch.setenv("METRICS_PORT", "not-a-port")
    metrics.serve_from_env()  # must not raise
    assert "continues without metrics" in caplog.text



def test_taken_metrics_port_does_not_crash(monkeypatch, caplog):
    import socket

    from agents import metrics

    with socket.socket() as sock:
        sock.bind(("0.0.0.0", 0))
        sock.listen()
        monkeypatch.setattr(metrics, "_started", False)
        monkeypatch.setenv("METRICS_PORT", str(sock.getsockname()[1]))
        metrics.serve_from_env()  # must not raise
    assert "continues without metrics" in caplog.text
