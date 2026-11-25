"""Agent-side checks that need no model: strict tool schemas and change filters."""

from __future__ import annotations

from agents.roles import cares_about, system_prompt
from context_service import queries as Q
from context_service.tools_schema import QUERY_NAMES, TOOLS


def test_tool_schemas_are_strict_compatible():
    assert [t["name"] for t in TOOLS] == [
        "changes_since", "get_context", "run_query", "post_fact", "record_decision"]
    for t in TOOLS:
        p = t["parameters"]
        assert t["strict"] is True and p["additionalProperties"] is False
        assert sorted(p["required"]) == sorted(p["properties"]), t["name"]


def test_query_enum_matches_service():
    assert sorted(QUERY_NAMES) == sorted(Q.NAMED_QUERIES)


def fact(by, kind="delay"):
    return {"type": "Fact", "kind": kind, "by": by}


def test_cares_about():
    cancel = {"type": "Decision", "kind": "cancel_flight", "by": "crew"}
    # aircraft: delays from others only (no self-cascade loop)
    assert cares_about(fact("operator"), "aircraft")
    assert not cares_about(fact("aircraft"), "aircraft")
    # crew: any delay not its own; never its own cancellations
    assert cares_about(fact("aircraft"), "crew") and cares_about(fact("operator"), "crew")
    assert not cares_about(cancel, "crew")
    # passenger: after the cascade, or on a cancellation; not the operator's first fact
    assert not cares_about(fact("operator"), "passenger")
    assert cares_about(fact("aircraft"), "passenger")
    assert cares_about(cancel, "passenger")
    assert not cares_about(fact("crew", "crew_timeout"), "passenger")


def test_prompts_render():
    for role in ("aircraft", "crew", "passenger"):
        assert role in system_prompt(role)
