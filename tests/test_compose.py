"""Compose profile checks: default stack is unchanged, `obs` adds exactly the observability services."""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent

pytestmark = pytest.mark.skipif(shutil.which("docker") is None, reason="docker not installed")

DEFAULT = {"relate", "context", "agent-aircraft", "agent-crew", "agent-passenger"}
OBS = {"prometheus", "grafana", "langfuse-web", "langfuse-worker", "langfuse-postgres",
       "langfuse-clickhouse", "langfuse-redis", "langfuse-minio"}


def _compose(*args: str, env: dict[str, str] | None = None) -> str:
    # Compose interpolates from the shell too, so drop anything a developer may have exported
    # (e.g. LLM_API_KEY for dev_up.sh) that would change the rendered config.
    base = {k: v for k, v in os.environ.items()
            if not k.startswith(("LLM_", "LANGFUSE_", "METRICS_"))}
    r = subprocess.run(["docker", "compose", "--env-file", "/dev/null", *args],
                       cwd=ROOT, capture_output=True, text=True, timeout=60,
                       env={**base, **(env or {})})
    assert r.returncode == 0, r.stderr
    return r.stdout


def test_default_stack_is_the_five_services():
    assert set(_compose("config", "--services").split()) == DEFAULT


def test_obs_profile_adds_exactly_the_obs_services():
    assert set(_compose("--profile", "obs", "config", "--services").split()) == DEFAULT | OBS


def test_published_ports_are_loopback_only_and_minio_is_unpublished():
    cfg = json.loads(_compose("--profile", "obs", "config", "--format", "json"))
    published = {}
    for name, svc in cfg["services"].items():
        for p in svc.get("ports", []):
            published[(name, p["target"])] = p
            assert p.get("host_ip") == "127.0.0.1", f"{name} publishes {p}"
    assert not [k for k in published if k[0] in {"langfuse-minio", "langfuse-postgres",
                                                   "langfuse-clickhouse", "langfuse-redis"}]
    assert not [k for k in published if k[1] == 9000 or str(published[k]["published"]) == "9000"]


def test_obs_images_are_pinned_to_exact_tags():
    cfg = json.loads(_compose("--profile", "obs", "config", "--format", "json"))
    for name in OBS:
        image = cfg["services"][name]["image"]
        tag = image.rsplit(":", 1)[-1] if ":" in image.rsplit("/", 1)[-1] else ""
        assert tag and tag != "latest", f"{name} image {image} is not pinned"
        assert re.search(r"\d", tag), f"{name} image {image} tag looks floating"


def test_agents_get_metrics_port_and_langfuse_wiring():
    keys = {"LANGFUSE_INIT_PROJECT_PUBLIC_KEY": "pk-test", "LANGFUSE_INIT_PROJECT_SECRET_KEY": "sk-test"}
    cfg = json.loads(_compose("--profile", "obs", "config", "--format", "json", env=keys))
    for name in ("agent-aircraft", "agent-crew", "agent-passenger"):
        svc = cfg["services"][name]
        env = svc["environment"]
        assert env["METRICS_PORT"] == "9100"
        assert env["LANGFUSE_HOST"] == "http://langfuse-web:3000"
        assert env["LANGFUSE_PUBLIC_KEY"] == "pk-test" and env["LANGFUSE_SECRET_KEY"] == "sk-test"
        assert "langfuse-web" not in svc.get("depends_on", {})  # agents start without the obs profile


def test_agents_idle_without_llm_vars_and_trace_nothing_without_keys():
    cfg = json.loads(_compose("config", "--format", "json"))
    env = cfg["services"]["agent-crew"]["environment"]
    assert env["LLM_API_KEY"] == "" and env["LLM_MODEL"] == ""
    assert env["LANGFUSE_PUBLIC_KEY"] == "" and env["LANGFUSE_SECRET_KEY"] == ""
