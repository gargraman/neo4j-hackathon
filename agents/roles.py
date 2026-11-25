"""Role prompts and change filters (doc 8.1, 8.7; plan rev 2 gaps 11-12)."""

from __future__ import annotations

import json

PROMPT = """You are the {role} agent in an airline operations room.
You work with two other agents. You cannot talk to them. You share one context with them.

Your job: {job}

Rules:
1. Use only the tools provided. Never invent flight, crew, passenger or fact ids.
2. Before any decision, run the query that gives you current data.
3. Every decision must list the fact ids it is based on (ids starting with K).
4. Pass base_seq = the latest_seq or read_at_seq of your most recent read.
5. If a tool returns an error, read its "hint" and do what it says.
6. Keep fact and decision text under 120 characters, stating numbers and ids.
7. When nothing in the changes concerns your job, reply "no action" and stop.
8. When your job for these changes is done, reply with one short line and stop.

Minimum connection time is 30 minutes. Nearby airports are those within 50 km.
{extra}"""

JOBS = {
    "aircraft": (
        "When a flight is delayed, find the later flights of the same aircraft and record how much "
        "each is delayed.",
        "Run cascade for the delayed flight. For each downstream flight that is not cancelled, post "
        "one delay fact with delay_minutes = inbound_delay_min, text like "
        "'F34 delayed 90 min, late inbound aircraft N101' (use the aircraft column). Post all of them in one round.",
    ),
    "crew": (
        "When flights are delayed, find crews that would exceed their duty limit and cancel the "
        "flight they cannot legally finish.",
        "Run crews_over_limit. For each row, post a crew_timeout fact on that flight "
        "(text like 'Crew C7 exceeds duty on F56 by 100 min'), then record a cancel_flight "
        "decision on that flight based on the crew_timeout fact and the delay fact about that "
        "flight. If there are no rows, reply 'no action'.",
    ),
    "passenger": (
        "When flights are delayed or cancelled, find passengers who miss a connection and rebook "
        "each onto the earliest workable alternative.",
        "Work in this order. Plan first, then act.\n"
        "Step 1: run missed_connections. Every row is a passenger who still needs action, even if "
        "a missed_connection fact about them already exists (that fact does not handle them).\n"
        "Step 2: in ONE round, run alternatives for EVERY passenger in those rows (parallel calls). "
        "Do not write anything before this step is done.\n"
        "Step 3: for EVERY passenger in the rows, make both writes, all in as few rounds as "
        "possible (parallel calls): post a missed_connection fact on the missed flight with "
        "passenger_id, and rebook onto their earliest alternative with record_decision "
        "kind=rebook_passenger, flight_id = the new flight, passenger_id and leg from the rows, "
        "base_seq = the read_at_seq of your step-2 alternatives call. based_on = ONLY delay "
        "facts (kind=delay, from the changes you were given), and include BOTH: (a) the delay "
        "fact on the passenger's inbound flight (why they miss the connection) and (b) the delay "
        "fact on the NEW flight, if one exists (why it still works). If the inbound delay "
        "came from one agent and the new flight's delay from another, cite both. Never "
        "cite your own missed_connection facts as evidence. Do not re-run queries before these writes.\n"
        "Step 4: if a rebook fails, follow the error hint (re-read, then decide again). Only when "
        "alternatives returns ZERO rows for a passenger, post a note fact on the missed flight with passenger_id asking the "
        "operator to help.\n"
        "Step 5: do not stop until every passenger from step 1 has an accepted rebook or a note. "
        "One passenger's failed rebook never ends the work for the others. A missing delay fact "
        "is never a reason to escalate: if alternatives has rows, rebook and cite the delay facts you have.",
    ),
}


def system_prompt(role: str) -> str:
    job, extra = JOBS[role]
    return PROMPT.format(role=role, job=job, extra=extra)


def cares_about(change: dict, role: str) -> bool:
    if change.get("by") == role:  # never react to your own writes
        return False
    is_delay = change.get("type") == "Fact" and change.get("kind") == "delay"
    if role == "aircraft":
        return is_delay
    if role == "crew":
        return is_delay
    if role == "passenger":
        # React after the cascade, not to the operator's first fact (gap 12).
        return (is_delay and change.get("by") == "aircraft") or (
            change.get("type") == "Decision" and change.get("kind") == "cancel_flight")
    raise ValueError(role)


def render(changes: list[dict], latest_seq: int) -> str:
    lines = "\n".join(json.dumps(c) for c in changes)
    return (f"New changes in the shared context (latest_seq={latest_seq}):\n{lines}\n\n"
            "Decide what your job requires. Read current data with your queries before acting.")
