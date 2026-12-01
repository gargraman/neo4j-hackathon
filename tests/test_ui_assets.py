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


def _seed_constants() -> dict:
    """FLIGHTS and PASSENGERS from seed/seed.py, read as literals (no import, so no native Relate library)."""
    import ast

    tree = ast.parse((ROOT / "seed" / "seed.py").read_text(encoding="utf-8"))
    out = {}
    for node in tree.body:
        if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
            if node.targets[0].id in ("FLIGHTS", "PASSENGERS"):
                out[node.targets[0].id] = ast.literal_eval(node.value)
    return out


def test_story_names_match_the_seed():
    """copy.js FLIGHTS and PEOPLE mirror seed/seed.py, so Story never names a flight or person the store lacks."""
    import json

    node = shutil.which("node")
    if node is None:
        pytest.skip("node is not installed, so ui/copy.js could not be read")
    js = ("import('./ui/copy.js').then((m) => console.log(JSON.stringify("
          "{ flights: m.FLIGHTS, people: m.PEOPLE })))")
    r = subprocess.run([node, "--input-type=module", "-e", js], cwd=ROOT, capture_output=True, text=True, timeout=30)
    assert r.returncode == 0, r.stderr
    ui = json.loads(r.stdout)
    seed = _seed_constants()

    assert ui["flights"] == {fid: {"dep": dep, "dest": dest} for fid, _o, dest, _ac, dep, _arr in seed["FLIGHTS"]}
    assert ui["people"] == {pid: name for pid, name, _legs in seed["PASSENGERS"]}


def test_passenger_names_keep_the_demo_order():
    """missed_connections orders by passenger name; the drift scene expects P1's row before P9's."""
    names = {pid: name for pid, name, _legs in _seed_constants()["PASSENGERS"]}
    assert names["P1"] < names["P9"], names
