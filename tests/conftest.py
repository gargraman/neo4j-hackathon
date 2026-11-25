"""Test harness: a real `relate serve` on a temp copy of the pristine store,
and the context service in-process. No LLM key needed."""

from __future__ import annotations

import os
import shutil
import socket
import subprocess
import sys
import time
from pathlib import Path

import httpx
import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from context_service.app import create_app  # noqa: E402

PW = "test-pw"


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@pytest.fixture(scope="session")
def relate_url(tmp_path_factory):
    binary = ROOT / "bin" / "relate"
    pristine = ROOT / "data" / "opsroom"
    if not binary.exists() or not pristine.exists():
        pytest.skip("needs bin/relate and data/opsroom (run seed/seed.py)")
    store = tmp_path_factory.mktemp("relate") / "opsroom"
    shutil.copytree(pristine, store)
    port = _free_port()
    proc = subprocess.Popen(
        [str(binary), "serve", "-d", str(store), "--http", str(port), "--auth", f"relate:{PW}"],
        env={**os.environ, "DO_NOT_TRACK": "1"},
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    url = f"http://127.0.0.1:{port}"
    for _ in range(50):
        try:
            httpx.get(url, timeout=0.5)
            break
        except httpx.HTTPError:
            time.sleep(0.1)
    yield url
    proc.terminate()
    proc.wait(timeout=5)


@pytest.fixture(scope="session")
async def service(relate_url):
    app = create_app(relate_url=relate_url, relate_pw=PW)
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                     base_url="http://ctx") as client:
            yield client


@pytest.fixture
async def ctx(service):
    """A client on a freshly reset store, in shared mode."""
    await service.post("/admin/mode", json={"mode": "shared"})
    r = await service.post("/admin/reset")
    assert r.status_code == 200
    return service
