"""Agent-side Prometheus metrics. Always cheap; only exposed when METRICS_PORT is set.

Compose sets METRICS_PORT=9100 on each agent so Prometheus can scrape them.
"""

from __future__ import annotations

import logging
import os

from prometheus_client import Counter, Histogram, start_http_server

log = logging.getLogger("agent")

TURNS = Counter("opsroom_agent_turns", "Model turns started by this agent", ["role"])
TOOL_CALLS = Counter("opsroom_agent_tool_calls", "Tool calls the model made",
                     ["role", "tool", "outcome"])
MODEL_SECONDS = Histogram("opsroom_agent_model_seconds", "Latency of one model request", ["role"],
                          buckets=(0.5, 1, 2, 5, 10, 20, 40, 60, 120))
TOKENS = Counter("opsroom_agent_tokens", "Model tokens used", ["role", "type"])
NUDGES = Counter("opsroom_agent_nudges", "End-of-turn check follow-ups sent to the model", ["role"])

_started = False


def serve_from_env() -> None:
    """Start the /metrics HTTP server when METRICS_PORT is set (once per process)."""
    global _started
    port = os.environ.get("METRICS_PORT", "").strip()
    if not port or _started:
        return
    try:
        start_http_server(int(port))
    except (ValueError, OSError) as e:  # bad value or port taken: run without metrics
        _started = True  # warn once
        log.warning("METRICS_PORT=%r unusable (%s); agent continues without metrics", port, e)
        return
    _started = True
    log.info("agent metrics on :%s", port)
