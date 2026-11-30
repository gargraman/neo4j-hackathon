"""Console assets: no em or en dashes in visible copy, and the JS reducer tests run under pytest."""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
UI = ROOT / "ui"
DASHES = ("—", "–")  # em dash, en dash


def test_no_em_or_en_dashes_in_ui_files():
    offenders = []
    for path in sorted(p for p in UI.rglob("*") if p.suffix in (".html", ".js", ".css")):
        for n, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
            if any(d in line for d in DASHES):
                offenders.append(f"{path.relative_to(ROOT)}:{n}: {line.strip()[:80]}")
    assert not offenders, "em or en dash in UI files:\n" + "\n".join(offenders)


def test_js_reducer_tests_pass():
    node = shutil.which("node")
    if node is None:
        pytest.skip("node is not installed, so tests/ui/*.test.mjs were not run")
    r = subprocess.run([node, "--test", "tests/ui/"], cwd=ROOT, capture_output=True, text=True, timeout=120)
    assert r.returncode == 0, f"node --test tests/ui/ failed:\n{r.stdout[-3000:]}\n{r.stderr[-1000:]}"
