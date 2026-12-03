"""The headline counters exist at 0 from startup, so Grafana shows "shared 0", not "No data"."""

from prometheus_client import generate_latest

from context_service.app import Metrics


def test_headline_counters_start_at_zero():
    text = generate_latest(Metrics().registry).decode()
    for mode in ("shared", "baseline"):
        assert f'opsroom_conflicting_actions_total{{mode="{mode}"}} 0.0' in text
    for agent in ("aircraft", "crew", "passenger"):
        assert f'opsroom_stale_writes_rejected_total{{agent="{agent}"}} 0.0' in text
    assert 'agent="operator"' not in text  # the operator never makes decisions; no empty bar for it
