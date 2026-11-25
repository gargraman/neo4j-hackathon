"""The five tools, as OpenAI strict function definitions (doc 8.8).

Single source of truth: the agents send these to the model, and the context
service's validation follows the same field names and enums.
"""

from __future__ import annotations

AGENT_IDS = ["aircraft", "crew", "passenger", "operator"]
FACT_KINDS = ["delay", "crew_timeout", "missed_connection", "note"]
DECISION_KINDS = ["cancel_flight", "rebook_passenger", "hold_flight"]
QUERY_NAMES = [
    "cascade", "crews_over_limit", "crew_deadline",
    "missed_connections", "alternatives", "why", "decision_lag",
]


def _obj(props: dict) -> dict:
    return {
        "type": "object",
        "additionalProperties": False,
        "required": list(props),
        "properties": props,
    }


_NULLABLE_STR = {"type": ["string", "null"]}

TOOLS = [
    {
        "type": "function",
        "name": "changes_since",
        "description": "Facts and decisions with seq greater than since_seq, from every agent. "
                       "Returns latest_seq.",
        "strict": True,
        "parameters": _obj({"since_seq": {"type": "integer"}}),
    },
    {
        "type": "function",
        "name": "get_context",
        "description": "Current state of one flight (status, estimated times, seats, ctx_seq) "
                       "plus every fact and decision about it, with who wrote each.",
        "strict": True,
        "parameters": _obj({"flight_id": {"type": "string"}}),
    },
    {
        "type": "function",
        "name": "run_query",
        "description": (
            "Run one named read query. Arguments not used by the query must be null. "
            "cascade(flight_id): later legs of the same aircraft and the inbound delay. "
            "crews_over_limit(): crews whose duty would exceed the limit, per flight. "
            "crew_deadline(crew_id): when the crew must be on the ground. "
            "missed_connections(): passengers whose next leg departs before they can make it "
            "(30 min connection time), with passenger_id and leg. "
            "alternatives(passenger_id): later flights from the connection hub to the booked "
            "destination or an airport within 50 km, with seats. "
            "why(decision_id): the facts and agents behind a decision. "
            "decision_lag(): seconds from first evidence to each decision. "
            "Returns read_at_seq."
        ),
        "strict": True,
        "parameters": _obj({
            "name": {"type": "string", "enum": QUERY_NAMES},
            "flight_id": _NULLABLE_STR,
            "passenger_id": _NULLABLE_STR,
            "crew_id": _NULLABLE_STR,
            "decision_id": _NULLABLE_STR,
        }),
    },
    {
        "type": "function",
        "name": "post_fact",
        "description": "Record an observation about one flight. kind=delay also shifts the "
                       "flight's estimated times by delay_minutes. Idempotent: re-posting the "
                       "same kind for the same flight and passenger returns the existing fact "
                       "(notes without a passenger are always new).",
        "strict": True,
        "parameters": _obj({
            "kind": {"type": "string", "enum": FACT_KINDS},
            "flight_id": {"type": "string"},
            "text": {"type": "string", "description": "Under 120 characters, with ids and numbers."},
            "delay_minutes": {"type": ["integer", "null"], "description": "Required for kind=delay."},
            "passenger_id": {"type": ["string", "null"],
                             "description": "For missed_connection or a note about a passenger."},
        }),
    },
    {
        "type": "function",
        "name": "record_decision",
        "description": "Record and apply a decision about one flight. Fails with stale_write if "
                       "the flight changed after base_seq.",
        "strict": True,
        "parameters": _obj({
            "kind": {"type": "string", "enum": DECISION_KINDS},
            "flight_id": {"type": "string", "description": "The flight the decision changes. "
                          "For rebook_passenger, the NEW flight."},
            "action": {"type": "string", "description": "Under 120 characters, with ids and numbers."},
            "based_on": {"type": "array", "items": {"type": "string"},
                         "description": "Fact ids. At least one."},
            "base_seq": {"type": "integer",
                         "description": "The latest_seq or read_at_seq of your most recent read."},
            "passenger_id": {"type": ["string", "null"], "description": "Only for rebook_passenger."},
            "leg": {"type": ["integer", "null"], "description": "Only for rebook_passenger: the "
                    "itinerary leg being replaced."},
        }),
    },
]

TOOL_NAMES = [t["name"] for t in TOOLS]
