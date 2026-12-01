# Ops Room: design document

Nov 24, 2026 · @Raman Garg

## 1. Summary

Ops Room is a hackathon proof of concept in which three independent AI agents handle an airline delay by coordinating only through one shared graph stored in Relate. The agents never message each other. Each one reads the shared context, acts, and writes its findings back.

The claim the demo proves: agents that share one versioned context do not act on stale information, and the same agents without the version guard do. The proof is a single scene where an agent's write is rejected because the flight it read has since changed.

| Item | Value |
| --- | --- |
| Project name | Ops Room |
| Event | Relate by Neo4j Hackathon (Devpost) |
| Deadline | 6:00 PM PST, Friday December 11, 2026 |
| Use case | Airline disruption control |
| Agents | `aircraft`, `crew`, `passenger` |
| Shared context | One Relate graph store, reached only through the context service |
| Model | OpenAI model through the OpenAI API, behind one swappable client |
| Deployment | Docker Compose on one laptop |
| Maturity target | Demo quality, not production |

### Revision notes (Nov 25–26, from the build)

The build follows this document except where listed here. The body is updated to match.

| Change | Was | Now | Why |
| --- | --- | --- | --- |
| `C7` duty limit | 660 min | 700 min | 05:30 to 16:40 is 670 min, so `C7` was over the limit before any delay. At 700 the plan is legal and the 90-min delay puts `F56` 60 min over. |
| SFO to OAK distance | 18 km | 17 km | Computed from the seeded coordinates |
| Relationships after seeding | 27 | 31 | `ORIGINALLY_BOOKED_ON` was not counted |
| Baseline mode (A7, 8.5) | Filtered feed plus private memory | Same agents, feed and timing; only the version guard is off | Gives a clean A/B. The filtered feed made the conflict depend on a race. |
| `DEMO_STAGGER_SECONDS` | 4, between read and write | 10, once per turn before the first rebooking | Measured model latency (about 5 s per call) |
| Passenger end-of-turn check | (none) | If `missed_connections` still has rows when the model stops, the agent harness re-prompts it once | The model sometimes stopped after one passenger. Disclosed in the README. |
| UI (13.3, 13.7) | Separate `ui` nginx service on port 3000 | One static page served by the context service at `/` on 8000 | One fewer service, no CORS, and 3000 is a commonly taken port |
| Compose images (13.2, 13.6) | One Dockerfile per directory, `bookworm-slim`, `latest` release | `docker/relate.Dockerfile` (pinned v1.2.0, SHA-256 checked, `trixie-slim`) and one `docker/app.Dockerfile` for the service and agents | The Linux binary needs glibc 2.39, and bookworm has 2.36. Pinning plus the checksum close `K4r`. Tested on macOS arm64, which closes `V2`/`V3` for arm64. The amd64 binary needs x86-64-v3 (AVX2); it was tested under emulation only. |
| Compose store | Bind-mounted `./data` (mutated by runs) | The seeded store is baked into the image, and each start serves a fresh copy | Every demo starts at the same point, and the committed store never changes |
| Names (Dec 1) | Passenger `P1` is Priya. Story view says flight ids (`F56`) | `P1` is Olivia. Story view says "the 2:30 pm to Seattle". Ids stay in the store, prompts, tools and Technical view | Easier for an audience to follow. Olivia goes to Oakland, Sam to Seattle. `missed_connections` sorts by name, and Olivia < Sam keeps the old order. The body below still says Priya. |
| `base_seq` clamp (A8) | Trusted as sent | The service clamps `base_seq` to the highest `seq` the agent actually read | A model could claim a `base_seq` it never read and walk past the guard |
| Epoch (A9) | (none) | Every reset increments a store-wide `epoch`; writes from an older epoch are rejected with `epoch_changed` | `seq` restarts at 0 on reset, so a write still in flight from the last run could pass the guard |
| `passenger` trigger (8.1) | Any `delay` fact | `delay` facts from `aircraft`, and `cancel_flight` decisions | Waking on the operator's `K1` made the passenger act before the cascade, so the drift scene's order varied |
| Settle window (8.2) | Act on the first relevant change | Wait `SETTLE_SECONDS` (default 3) and keep waiting while more relevant changes arrive | Lets a burst such as `K2` and `K3` land as one turn |

### How to read this document

This document is written so that a person or an LLM can build from it without other context.

- Each section stands alone and starts with its main point.
- Every term is defined once in section 3 and used with that exact meaning.
- Identifiers, file names, tool names and field names are in `code font` and are final unless marked otherwise.
- Requirements carry stable ids (`R1`, `R2`, ...) so they can be referenced.
- Every factual claim carries one of four status tags.

| Tag | Meaning |
| --- | --- |
| `[tested]` | Run on Relate 1.2.0 on 2026-11-24; the result is in this document |
| `[sourced]` | Taken from a cited page in section 17 |
| `[design]` | Our decision; not built yet |
| `[unverified]` | Believed true; must be checked before relying on it |

## 2. Context, goals and non-goals

We are entering the Relate by Neo4j Hackathon, whose theme is "Context, connected". Relate is a new embedded graph database from Neo4j, launched at NODES 2026. `[sourced]` [S1](https://relate.devpost.com/) [S3](https://neo4j.com/blog/agentic-ai/meet-relate-by-neo4j-an-embedded-database-for-ai-agents/)

### 2.1 Hackathon facts

| Fact | Value | Source |
| --- | --- | --- |
| Contest period | 6:00 PM PST Nov 11, 2026 to 6:00 PM PST Dec 11, 2026 | [S2](https://relate.devpost.com/rules) |
| Judging | Dec 12 to Dec 16, 2026; winners announced Dec 17 | [S2](https://relate.devpost.com/rules) |
| Team size | 1 to 4 people; one prize per winning entry | [S2](https://relate.devpost.com/rules) |
| Judges | Eight Neo4j staff, mostly product and developer relations | [S1](https://relate.devpost.com/) |
| Prizes | Mac Studio, Mac mini, Mac mini | [S1](https://relate.devpost.com/) |

### 2.2 Judging criteria

The overview page gives point weights. The official rules list five criteria "weighted equally". The two pages disagree, so we design for both. `[sourced]`

| Criterion (overview page) | Points | How Ops Room earns it |
| --- | --- | --- |
| Relate and connected context | 30 | Every agent decision is a multi-hop graph query; the "Why?" panel shows the path |
| Functionality and completeness | 25 | One scripted incident works end to end from one command |
| Usefulness | 20 | A missed connection is a problem every judge has lived |
| Documentation and reproducibility | 15 | README follows the hackathon template; the store is committed |
| Creativity | 10 | Multi-agent coordination with stale-write rejection, not another agent-memory entry |

The rules page names the five criteria as creativity, usefulness, completeness, clarity, and effective use of connected context. [S2](https://relate.devpost.com/rules)

### 2.3 Compliance requirements

These come from the rules and the submission checklist. Each is a hard requirement. `[sourced]` [S1](https://relate.devpost.com/) [S2](https://relate.devpost.com/rules)

| Id | Requirement |
| --- | --- |
| `R1` | Project started on or after Nov 11, 2026. Earlier own code may be reused only if disclosed. |
| `R2` | Public GitHub repository tagged with the topic `relate`; also add `relate-neo4j-hackathon`. It stays public through Dec 17. |
| `R3` | A persistent Relate store (directory or single file) that judges can inspect, in the repo. |
| `R4` | Working code with Relate actually running. Prompt-only entries are not considered. |
| `R5` | Demo video of 1 to 2 minutes, viewable without login. |
| `R6` | README that states the Relate mode (in memory, directory or single file) and why. |
| `R7` | Statement of which Relate capabilities, third-party tools and AI tools were used. Significant AI use must be described. |
| `R8` | Third-party data used only within its license terms. |
| `R9` | No confidential or proprietary employer information; if built as part of a job, the employer must permit the entry. |
| `R10` | No sensitive, regulated or production data in Relate. |

`R7` applies to this document: it was drafted with an AI assistant, which must be disclosed in the submission.

### 2.4 Goals

| Id | Goal |
| --- | --- |
| `G1` | Show three separate agent processes coordinating through one shared Relate graph and nothing else. |
| `G2` | Show a stale write being rejected, then corrected, on screen. |
| `G3` | Show the same incident with shared context off, and count the conflicting actions. |
| `G4` | Answer "why did the system do that?" as a graph path naming each agent and fact. |
| `G5` | Run from a fresh clone with one command and one API key. |

### 2.5 Non-goals

| Id | Not building | Reason |
| --- | --- | --- |
| `N1` | Real air-gapped operation | We use a cloud model; the claim is "shared context", not "offline" |
| `N2` | Sync between separate Relate stores | No merge feature found; too large for the time available |
| `N3` | Per-agent authentication, TLS, hardening | Demo runs on one laptop |
| `N4` | A real airline operations model | Duty rules and rebooking are simplified to one rule each |
| `N5` | More than three agents or one incident | One clear story beats breadth in two minutes |

## 3. Glossary

Each term below has exactly one meaning in this document.

| Term | Definition |
| --- | --- |
| Relate | The embedded graph database from Neo4j, queried in Cypher. Also called RelateDB after its site, relatedb.ai. |
| Store | The on-disk Relate database. Here it is the directory `data/opsroom`. |
| Relate server | The `relate serve` process. It is the only process that opens the store. |
| Shared context | Everything in the store that agents read and write: operational data, facts and decisions. |
| Context service | Our HTTP service between the agents and the Relate server. It is the only client of the Relate server. |
| Tool | One of the five typed operations the context service exposes to agents (section 7). |
| Agent | A separate process that loops: read changes, ask the model, call a tool. There are three: `aircraft`, `crew`, `passenger`. |
| Fact | A node recording something an agent observed, for example "F12 delayed 90 min". |
| Decision | A node recording an action an agent took, for example "cancel F56", linked to the facts it rests on. |
| Sequence number (`seq`) | A store-wide counter. Every fact and decision gets the next value. |
| Context version (`ctx_seq`) | A property on each flight holding the `seq` of the last fact or decision that touched it. |
| Base sequence (`base_seq`) | The highest `seq` an agent had read when it formed a decision. Sent with every write; the service clamps it to the agent's real last read (`A8`). |
| Stale write | A write whose `base_seq` is lower than the target flight's `ctx_seq`. The flight changed after the agent read it. |
| Context drift | Agents acting on different versions of the truth. Stale-write rejection is how we stop it. |
| Rotation | The ordered list of flights one aircraft operates in a day, linked by `NEXT_LEG`. |
| Cascade | The downstream flights affected when an earlier flight in a rotation is delayed. |
| Duty limit | The maximum minutes a crew may be on duty, from duty start to the arrival of their last flight. |
| Minimum connection time (`mct`) | Minutes a passenger needs between arriving and departing at a hub. Fixed at 30 in the demo. |
| Baseline mode | A run with the same agents, feed and timing, but writes are not version-checked. Used for the before/after comparison. |
| Epoch | A counter that increments on every reset. Writes carry the epoch their turn started in; a write from an older epoch is rejected. |
| Blackboard pattern | A multi-agent design where agents communicate only by reading and writing a shared store. Ops Room uses it. |

## 4. Scenario and demo script

The demo follows one passenger, Priya, through one delay. A named person makes the problem relatable and gives the judge a question to care about: will she make her connection? `[design]`

### 4.1 The incident

This is the exact seed used in testing. All times are on 2026-12-01, UTC. `[tested]`

| Flight | Route | Aircraft | Scheduled | Role in the story |
| --- | --- | --- | --- | --- |
| `F12` | ORD to DEN | `N101` | 08:00 to 10:30 | The flight that gets delayed by 90 minutes |
| `F34` | DEN to SFO | `N101` | 11:15 to 13:45 | Next leg of the same aircraft; delayed by the cascade |
| `F56` | SFO to SEA | `N101` | 14:30 to 16:40 | Third leg; the crew runs out of duty time here |
| `F90` | DEN to OAK | `N303` | 12:15 to 14:50 | Priya's connection; she misses it |
| `F78` | DEN to SFO | `N202` | 15:00 to 17:30 | A later alternative |

- Crew `C7` starts duty at 05:30 with a 700-minute limit and flies `F12`, `F34`, `F56`.
- Passenger `P1` (Priya) is booked on `F12` then `F90`.

The seed also holds two items that make the stale write arise naturally. `[tested]`

- Flight `F60`, SFO to SEA on aircraft `N404`, 14:15 to 16:25.
- Passenger `P9` (Sam), booked on `F34` then `F60`. When `F34` is delayed, Sam misses `F60`, and the only later flight to SEA is `F56`.

### 4.2 What happens

| Step | Actor | Event | Result in the tested run |
| --- | --- | --- | --- |
| 1 | Presenter, as `operator` | Clicks "Delay F12 by 90 minutes" | Fact `K1`, `seq` 1 |
| 2 | `aircraft` agent | Finds the cascade down the rotation | Facts `K2` on `F34` and `K3` on `F56`, `seq` 2 and 3 |
| 3 | `crew` agent | Checks duty limits | `C7` reaches 760 minutes on `F56` against a limit of 700; fact `K4`, `seq` 4 |
| 4 | `crew` agent | Cancels `F56` | Decision `D1`, `seq` 5 |
| 5 | `passenger` agent | Finds missed connections | Priya misses `F90` at DEN; Sam misses `F60` at SFO |
| 6 | `passenger` agent | Rebooks Sam onto `F56`, from a read at `seq` 3 | Rejected: `F56` is at `ctx_seq` 5. Nothing is written. |
| 7 | `passenger` agent | Re-reads and searches again for Sam | No same-day flight left; the agent posts a `note` fact for the operator |
| 8 | `passenger` agent | Rebooks Priya, searching within 50 km of OAK | `F34` and `F78` into SFO, 17 km away; decision `D3` on `F34`, `seq` 6 |
| 9 | Presenter | Clicks "Why?" on Priya's rebooking | `passenger` decided, based on `K1` from `operator` and `K2` from `aircraft` |

`D2` is the id of the rejected attempt in step 6, so it never appears in the store.

In live runs the decision ids can come out in a different order. Decision ids are taken in the order the writes arrive, and a rejected write still uses one up. When the model rebooks Priya before it tries Sam, Priya's rebooking is `D2` and the rejected attempt on `F56` is `D3`. That is what the README screenshot shows. The story is the same either way: `D1` cancels `F56`, the rebooking onto `F56` is rejected as stale, and Priya's rebooking cites `K1` and `K2`.

"Tested" here means a script issued these Cypher statements in this order against Relate 1.2.0. As of Nov 25 the same order is replayed through the context service by `tests/test_replay.py`, and live LLM runs follow it (see the README for rehearsal numbers).

### 4.3 Two-minute video script

1. **0:00 to 0:15, the problem.** Show the board. Introduce Priya and her connection.
2. **0:15 to 0:40, shared context off.** Run the incident in baseline mode. The `passenger` agent rebooks someone onto `F56`, which the `crew` agent has cancelled. Show the conflict counter.
3. **0:40 to 1:20, shared context on.** Run it again. Agents react in turn; the graph grows live. The stale write is rejected in red, then corrected.
4. **1:20 to 1:40, why.** Click the rebooking. Show the path through the graph.
5. **1:40 to 2:00, proof.** One Grafana panel: conflicting actions with shared context off and on. Close on the repo URL.

Step 3 of the script is the proof of concept. Build toward it first.

## 5. Architecture

Three agent processes call one context service, which is the only client of the one Relate server that owns the store. Agents never call each other and never call Relate directly.

**Diagram: Ops Room components** (text version)

```text
+----------------+   +----------------+   +-----------------+        +---------------------------+
| aircraft agent |   |   crew agent   |   | passenger agent | -----> | OpenAI model and Langfuse |
| delay cascade  |   | duty limits,   |   | missed          |        | model calls and traces,   |
| per rotation   |   | cancellations  |   | connections,    |        | one session per incident  |
|                |   |                |   | rebooking       |        +---------------------------+
+-------+--------+   +-------+--------+   +--------+--------+
        |                    |                     |
        v                    v                     v
+-----------------------------------------------------------+        +---------------------------+
| Context service                                           | <----- | UI, Prometheus, Grafana   |
| Only client of the Relate server. Five typed tools.       |        | read events and metrics   |
| Stamps each write with a sequence number,                 |        | from the context service  |
| rejects stale writes.                                     |        +---------------------------+
+-----------------------------+-----------------------------+
                              |
                              v
+-----------------------------------------------------------+        +---------------------------+
| Relate server (relate serve)                              | <----- | Neo4j Browser             |
| Only process that opens the store. One writer per store.  |        | live graph view over Bolt |
| HTTP on port 7474, Bolt on port 7687.                     |        +---------------------------+
+-----------------------------+-----------------------------+
                              |
                              v
+-----------------------------------------------------------+
| Store: data/opsroom                                       |
| Flights, crews, passengers, facts and decisions           |
| in one graph.                                             |
+-----------------------------------------------------------+
```

Read the diagram top down: agents call the context service, the context service calls the Relate server, and the Relate server owns the store. The three boxes on the right attach to the layer beside them.

### 5.1 Design decisions

| Id | Decision | Reason | Status |
| --- | --- | --- | --- |
| `D1` | One owner: only the Relate server opens the store. | Relate allows one writer per store. A second writer process was refused with "storage locked". | `[tested]` |
| `D2` | One client: only the context service holds the Relate password. | `relate serve --auth` is a single credential shared by every surface, so Relate cannot tell agents apart. | `[tested]` |
| `D3` | One sequence number: every fact and decision gets the next `seq`; each flight stores its `ctx_seq`. | Makes "has this changed since I read it?" a single comparison. | `[tested]` |
| `D4` | Typed tools only: agents cannot send Cypher. | With `--safe` on, `MATCH (n) DETACH DELETE n` still deleted every node. One confused agent could erase the shared context. | `[tested]` |
| `D5` | Agents poll `changes_since` every 2 seconds instead of receiving pushes. | Simplest thing that works for three agents. | `[design]` |
| `D6` | Run Relate as a server, not embedded in the context service. | Neo4j Browser can then show the live graph over Bolt. Cost: one more process and one network hop. | `[design]` |
| `D7` | The model sits behind one client module. | Lets us swap the cloud model for a local one later without touching agent logic. | `[design]` |

### 5.2 Components

| Component | Technology | Responsibility | Calls |
| --- | --- | --- | --- |
| `relate` | Relate 1.2.0 release binary, `relate serve` | Owns the store; answers Cypher over HTTP and Bolt | Nothing |
| `context` | Python, FastAPI `[design]` | Five tools, sequence numbers, stale-write check, `/metrics`, `/events` | `relate` over HTTP |
| `agent-aircraft`, `agent-crew`, `agent-passenger` | Python, one image, role set by `ROLE` | Poll, reason, call tools | `context`, model API, Langfuse |
| `ui` | Static single page | Controls, flight board, agent lanes, "Why?" panel | `context` |
| `prometheus`, `grafana` | Stock images | Scrape and chart `context` metrics | `context` |
| Neo4j Browser | Hosted app or local | Free-form graph exploration | `relate` over Bolt |

### 5.3 Flow of one incident

1. The presenter clicks "Delay F12". The UI calls `post_fact` on the context service.
2. The context service runs one Cypher statement that increments the counter, creates the `Fact`, and sets `ctx_seq` on `F12`.
3. Each agent's next `changes_since` call returns the new fact.
4. An agent calls `run_query` for the data it needs, asks the model what to do, then calls `post_fact` or `record_decision`.
5. `record_decision` carries the agent's `base_seq`. If the target flight's `ctx_seq` is higher, the context service returns `stale_write` and writes nothing.
6. On `stale_write` the agent calls `get_context` for that flight and decides again.
7. Every accepted or rejected write is published on `/events`, which the UI renders, and counted on `/metrics`.

### 5.4 What "distributed" means here

The agents are separate operating-system processes in separate containers with no shared memory and no direct channel between them. They could run on three machines without code changes, as long as each can reach the context service. The shared context is deliberately central: one store, one owner. `[design]`

## 6. Graph data model

The store holds two kinds of data in one graph: operational data (the airline's world) and coordination data (what agents observed and decided). Linking the two is what lets a decision be traced back to the flights and facts behind it.

### 6.1 Node labels

| Label | Kind | Properties | Unique key |
| --- | --- | --- | --- |
| `Airport` | Operational | `code` string, `name` string, `loc` point (WGS-84) | `code` |
| `Flight` | Operational | `id` string, `sched_dep`, `sched_arr`, `est_dep`, `est_arr` datetime, `status` string, `seats_free` integer, `ctx_seq` integer | `id` |
| `Aircraft` | Operational | `tail` string | `tail` |
| `Crew` | Operational | `id` string, `duty_start` datetime, `max_duty_min` integer | `id` |
| `Passenger` | Operational | `id` string, `name` string | `id` |
| `Agent` | Coordination | `id` string | `id` |
| `Fact` | Coordination | `id` string, `seq` integer, `kind` string, `text` string, `at` datetime | `id` |
| `Decision` | Coordination | `id` string, `seq` integer, `kind` string, `action` string, `at` datetime, `trace_id` string (optional, section 12.2) | `id` |
| `Counter` | Coordination | `id` string (always `ctx`), `seq` integer | `id` |

Allowed values:

- `Flight.status`: `scheduled`, `delayed`, `cancelled`.
- `Agent.id`: `aircraft`, `crew`, `passenger`, `operator` (the human using the UI).
- `Fact.kind`: `delay`, `crew_timeout`, `missed_connection`, `note`.
- `Decision.kind`: `cancel_flight`, `rebook_passenger`, `hold_flight`.

### 6.2 Relationship types

| Type | From | To | Properties | Meaning |
| --- | --- | --- | --- | --- |
| `FROM` | `Flight` | `Airport` | none | Departure airport |
| `TO` | `Flight` | `Airport` | none | Arrival airport |
| `OPERATES` | `Aircraft` | `Flight` | none | This aircraft flies this flight |
| `NEXT_LEG` | `Flight` | `Flight` | none | Next flight of the same aircraft |
| `ASSIGNED_TO` | `Crew` | `Flight` | none | This crew works this flight |
| `BOOKED_ON` | `Passenger` | `Flight` | `leg` integer | Current itinerary leg, starting at 1 |
| `ORIGINALLY_BOOKED_ON` | `Passenger` | `Flight` | `leg` integer | Itinerary as seeded; never modified; used by reset (section 10.6) `[design]` |
| `POSTED` | `Agent` | `Fact` | none | Who observed it |
| `ABOUT` | `Fact` | `Flight` | none | What it concerns |
| `SUPERSEDES` | `Fact` | `Fact` | none | Newer fact replaces older; the old one is kept |
| `MADE` | `Agent` | `Decision` | none | Who decided |
| `BASED_ON` | `Decision` | `Fact` | none | Evidence for the decision |
| `AFFECTS` | `Decision` | `Flight` | none | What the decision changes |

### 6.3 Schema statements

All four ran without error on Relate 1.2.0. `[tested]`

```cypher
CREATE CONSTRAINT flight_id IF NOT EXISTS FOR (f:Flight) REQUIRE f.id IS UNIQUE;
CREATE CONSTRAINT fact_id   IF NOT EXISTS FOR (f:Fact)   REQUIRE f.id IS UNIQUE;
CREATE INDEX fact_seq       IF NOT EXISTS FOR (f:Fact)   ON (f.seq);
CREATE POINT INDEX airport_loc IF NOT EXISTS FOR (a:Airport) ON (a.loc);
```

Add the same uniqueness constraint for `Airport.code`, `Aircraft.tail`, `Crew.id`, `Passenger.id`, `Agent.id` and `Decision.id`. `[design]`

### 6.4 Example subgraph

After steps 1 to 4 of the scenario, this is what the store holds around `F56`:

```text
(:Agent {id:'operator'})-[:POSTED]->(:Fact {id:'K1', seq:1, kind:'delay', text:'F12 delayed 90 min, technical'})-[:ABOUT]->(:Flight {id:'F12'})
(:Agent {id:'aircraft'})-[:POSTED]->(:Fact {id:'K3', seq:3, kind:'delay', text:'F56 delayed 90 min, late inbound aircraft N101'})-[:ABOUT]->(:Flight {id:'F56'})
(:Agent {id:'crew'})-[:POSTED]->(:Fact {id:'K4', seq:4, kind:'crew_timeout', text:'Crew C7 exceeds duty on F56 by 60 min'})-[:ABOUT]->(:Flight {id:'F56'})
(:Agent {id:'crew'})-[:MADE]->(:Decision {id:'D1', seq:5, kind:'cancel_flight', action:'cancel F56, crew C7 over duty limit'})-[:AFFECTS]->(:Flight {id:'F56', status:'cancelled', ctx_seq:5})
(:Decision {id:'D1'})-[:BASED_ON]->(:Fact {id:'K3'})
(:Decision {id:'D1'})-[:BASED_ON]->(:Fact {id:'K4'})
(:Flight {id:'F12'})-[:NEXT_LEG]->(:Flight {id:'F34'})-[:NEXT_LEG]->(:Flight {id:'F56'})
```

This is the state at `seq` 5 in the tested run. `[tested]`

### 6.5 Modelling rules

- Facts are never edited or deleted. A correction is a new `Fact` with a `SUPERSEDES` link to the old one.
- Every `Decision` has at least one `BASED_ON` link. A decision with no evidence is rejected by the context service.
- `ctx_seq` is set in the same statement that creates the fact or decision, never separately.
- Times are stored as `datetime` values, not strings. Durations use `duration({minutes: n})`. `[tested]`

## 7. Context service API

The context service exposes five tools. They are the only way an agent can read or change the shared context. Each tool maps to one Cypher statement, so each call is one transaction. `[design]`

An earlier draft listed `claim_task` and `complete_task`. They are dropped: each agent owns a distinct role, so no two agents compete for the same task.

### 7.1 Tool summary

| Tool | Type | Purpose | Can fail with |
| --- | --- | --- | --- |
| `changes_since` | Read | Facts and decisions with `seq` greater than a given value | none |
| `get_context` | Read | Current state of one flight plus everything known about it | `not_found` |
| `run_query` | Read | One of a fixed set of named queries (section 9) | `unknown_query`, `bad_params` |
| `post_fact` | Write | Record an observation about a flight | `not_found`, `bad_params` |
| `record_decision` | Write | Record and apply a decision, if the flight has not changed since `base_seq` | `stale_write`, `no_evidence`, `not_found` |

### 7.2 Transport

- Each tool is `POST /tools/<tool_name>` with a JSON body and a JSON response.
- The caller identifies itself with the header `X-Agent-Id`, one of the `Agent.id` values. This is identification for the demo, not security (`N3`).
- The same five tools may also be exposed as an MCP server so any MCP-capable agent can use them. This is a stretch goal.

### 7.3 Examples

**`changes_since`**

```json
// request
{ "since_seq": 3 }

// response
{
  "latest_seq": 6,
  "changes": [
    { "seq": 4, "type": "Fact", "id": "K4", "kind": "crew_timeout", "text": "Crew C7 exceeds duty on F56 by 60 min", "by": "crew", "flight": "F56" },
    { "seq": 5, "type": "Decision", "id": "D1", "kind": "cancel_flight", "text": "cancel F56, crew C7 over duty limit", "by": "crew", "flight": "F56" },
    { "seq": 6, "type": "Decision", "id": "D3", "kind": "rebook_passenger", "text": "rebook Priya onto F34 to SFO, 17 km from OAK", "by": "passenger", "flight": "F34" }
  ]
}
```

**`get_context`**

```json
// request
{ "flight_id": "F56" }

// response
{
  "flight": { "id": "F56", "status": "cancelled", "est_dep": "2026-12-01T16:00:00Z", "est_arr": "2026-12-01T18:10:00Z", "ctx_seq": 5 },
  "known": [
    { "seq": 3, "type": "Fact", "text": "F56 delayed 90 min, late inbound aircraft N101", "by": "aircraft" },
    { "seq": 4, "type": "Fact", "text": "Crew C7 exceeds duty on F56 by 60 min", "by": "crew" },
    { "seq": 5, "type": "Decision", "text": "cancel F56, crew C7 over duty limit", "by": "crew" }
  ]
}
```

**`run_query`**

```json
// request
{ "name": "missed_connections", "params": { "mct": 30 } }

// response
{
  "read_at_seq": 3,
  "rows": [
    { "passenger": "Priya", "inbound": "F12", "missed": "F90", "at": "DEN" },
    { "passenger": "Sam", "inbound": "F34", "missed": "F60", "at": "SFO" }
  ]
}
```

**`post_fact`**

```json
// request
{ "kind": "delay", "flight_id": "F12", "text": "F12 delayed 90 min, technical", "delay_minutes": 90 }

// response
{ "fact_id": "K1", "seq": 1 }
```

**`record_decision`, accepted**

```json
// request
{ "kind": "cancel_flight", "flight_id": "F56", "action": "cancel F56, crew C7 over duty limit", "based_on": ["K3", "K4"], "base_seq": 4 }

// response
{ "decision_id": "D1", "seq": 5 }
```

**`record_decision`, rejected**

```json
// request
{ "kind": "rebook_passenger", "flight_id": "F56", "passenger_id": "P9", "leg": 2, "action": "rebook Sam onto F56", "based_on": ["K2"], "base_seq": 3 }

// response, HTTP 409
{
  "error": {
    "code": "stale_write",
    "flight_id": "F56",
    "base_seq": 3,
    "ctx_seq": 5,
    "retryable": true,
    "hint": "F56 changed after you read it. Call get_context for F56, then decide again."
  }
}
```

### 7.4 Rules the service enforces

| Id | Rule |
| --- | --- |
| `A1` | Every read response includes the `seq` it was read at (`latest_seq` or `read_at_seq`). Agents send it back as `base_seq`. |
| `A2` | `record_decision` writes nothing unless the flight's `ctx_seq` is less than or equal to `base_seq`. |
| `A3` | `record_decision` requires a non-empty `based_on` list. The service checks this before calling Relate, because the Cypher statement alone would not reject it. |
| `A4` | A decision's effect is applied in the same statement that records it: `cancel_flight` sets `status`, `rebook_passenger` moves the booking and lowers `seats_free`. |
| `A5` | Errors are JSON with `code`, `retryable` and a `hint` that says what to do next, so the model can recover without help. |
| `A6` | Writes are serialised through one lock inside the service. Relate reports write conflicts as retryable errors; one lock avoids them. Behaviour under concurrent writers is `[unverified]`. |
| `A7` | In baseline mode, `A2` (and the cancelled/full check on rebookings) is switched off. Everything else is the same as shared mode. |
| `A8` | The service records the highest `seq` each agent has read and clamps a sent `base_seq` to it, so an agent cannot claim a read it never made. |
| `A9` | Agents send the epoch their turn started in as an `X-Epoch` header on writes. If it does not match the current epoch, the write is rejected with `epoch_changed` and nothing is written. The header is optional, so manual `curl` writes still work. |

### 7.5 Other endpoints

| Endpoint | Purpose |
| --- | --- |
| `GET /events` | Server-sent event stream of every accepted and rejected write, for the UI |
| `GET /metrics` | Prometheus metrics (section 12) |
| `POST /admin/reset` | Restore the seed state |
| `POST /admin/mode` | Switch between shared mode and baseline mode |
| `GET /healthz` | Liveness check, including a round trip to Relate |

### 7.6 How the service calls Relate

The service uses Relate's HTTP Query API. `[tested]`

```bash
curl -s -u relate:$RELATE_PW \
  -H 'Content-Type: application/json' \
  -X POST http://relate:7474/db/neo4j/query/v2 \
  -d '{"statement":"MATCH (f:Flight) WHERE f.status = $s RETURN f.id AS id LIMIT 50","parameters":{"s":"delayed"}}'
```

- A successful response has the shape `{"data":{"fields":[...],"values":[...]},"counters":{...},"bookmarks":[...],"timings":{...}}`.
- A failed statement returns `{"errors":[{"code":"...","message":"..."}]}`.
- A request without credentials returns HTTP 401.

## 8. Agents

Each agent is one small Python process that runs the same loop with a different role. The model decides what to do; the context service decides what is allowed. `[design]`

### 8.1 Roles

| Agent | Reacts to | Queries it runs | What it writes |
| --- | --- | --- | --- |
| `aircraft` | `delay` facts | `cascade` | One `delay` fact per downstream flight in the rotation |
| `crew` | `delay` facts | `crews_over_limit`, `crew_deadline` | `crew_timeout` facts; `cancel_flight` decisions |
| `passenger` | `delay` facts from `aircraft`, `cancel_flight` decisions | `missed_connections`, `alternatives` | `missed_connection` facts; `rebook_passenger` decisions; a short message to the passenger |

A `post_fact` call with `kind: delay` and `delay_minutes` also shifts that flight's `est_dep` and `est_arr` and sets `status` to `delayed`, in the same statement. This extends rule `A4`.

### 8.2 The agent loop

```python
# agents/loop.py  (illustrative, not final code)
last_seq = 0
while True:
    res = tools.changes_since(since_seq=last_seq)
    relevant = [c for c in res["changes"] if role.cares_about(c)]
    if relevant:
        # Settle window: wait SETTLE_SECONDS (default 3), and keep waiting while more relevant changes arrive.
        relevant += wait_for_settle(res)
        with langfuse_trace(session_id=incident_id, tags=[ROLE], metadata={"base_seq": res["latest_seq"]}):
            # The model may call only the five tools. It keeps calling until it has nothing left to do.
            run_model_with_tools(
                system_prompt=role.prompt,
                user_message=render(relevant),
                base_seq=res["latest_seq"],
            )
    last_seq = res["latest_seq"]
    sleep(POLL_SECONDS)   # default 2
```

### 8.3 What the model does and does not do

| The model does | The model does not |
| --- | --- |
| Choose which named query to run next | Write Cypher |
| Interpret rows and decide whether to act | Compute durations or distances; the queries return them |
| Choose among alternatives, for example which flight to rebook onto | Change data except through `post_fact` and `record_decision` |
| Write the `text` of facts, the `action` of decisions, and the passenger message | Talk to another agent |
| Recover from `stale_write` by following the error's `hint` | Remember anything between loop turns except `last_seq` |

The last row matters. An agent keeps no private picture of the world, in either mode. It re-reads the shared context each turn.

### 8.4 Handling a stale write

1. `record_decision` returns `stale_write` with the flight id and a hint.
2. The model calls `get_context` for that flight and sees what changed and who changed it.
3. The model runs its query again and makes a new decision with the new `base_seq`.
4. If the second attempt is also stale, the agent stops and posts a `note` fact asking the operator to look.

### 8.5 Baseline mode

Baseline mode exists only to produce the before/after comparison (`G3`).

| Behaviour | Shared mode | Baseline mode |
| --- | --- | --- |
| What `changes_since` returns | Every agent's writes | Same |
| Agents, timing, stagger | As configured | Same |
| Version check on `record_decision` | On | Off |
| Cancelled/full check on rebookings | On | Off |
| Expected result on the seed | 0 conflicting actions | At least 1: Sam is rebooked onto cancelled `F56` |

Only the guard differs, so the comparison is a clean A/B: any conflict in baseline is one the guard would have stopped.

A conflicting action is a decision whose target flight was cancelled, or whose seat was already taken, at the moment the decision was written. The context service counts these in both modes.

### 8.6 Making the drift scene repeatable

The `passenger` agent waits `DEMO_STAGGER_SECONDS` (default 10) once per turn, before its first rebooking. During that gap the `crew` agent cancels `F56`. The timing is staged so the demo is the same every run. The rejection itself is real: it is rule `A2` doing its job.

### 8.7 System prompt outline

One template, filled per role.

```text
You are the {ROLE} agent in an airline operations room.
You work with two other agents. You cannot talk to them. You share one context with them.

Your job: {ROLE_JOB}

Rules:
1. Use only the tools provided. Never invent flight, crew or passenger ids.
2. Before any decision, run the query that gives you current data.
3. Every decision must list the fact ids it is based on.
4. If a tool returns an error, read its "hint" and do what it says.
5. Keep fact and decision text under 120 characters, stating numbers and ids.
6. When nothing in the changes concerns your job, reply "no action" and stop.

Minimum connection time is 30 minutes. Nearby airports are those within 50 km.
```

| `ROLE` | `ROLE_JOB` |
| --- | --- |
| `aircraft` | When a flight is delayed, find the later flights of the same aircraft and record how much each is delayed. |
| `crew` | When flights are delayed, find crews that would exceed their duty limit and cancel the flight they cannot legally finish. |
| `passenger` | When flights are delayed or cancelled, find passengers who miss a connection and rebook each onto the earliest workable alternative. |

### 8.8 Model client: OpenAI

The agents use an OpenAI model. All OpenAI-specific code lives in `agents/llm.py` (`D7`). Nothing in this subsection has been run by us.

What OpenAI's function calling guide says. `[sourced]` [S9](https://developers.openai.com/api/docs/guides/function-calling.md)

- The guide's examples use the Responses API and treat Chat Completions as the secondary option.
- A function tool has the fields `type` (always `function`), `name`, `description`, `parameters` (a JSON schema) and `strict`.
- With `strict` on, every object in the schema needs `additionalProperties: false`, and every property must be listed in `required`. An optional field is expressed by adding `null` to its type.
- The model's call arrives as an output item of type `function_call` with `call_id`, `name` and `arguments`. `arguments` is a JSON string.
- The result goes back as an input item of type `function_call_output` with the same `call_id` and an `output` string.

One of the five tool definitions, in that format. `[design]`

```json
{
  "type": "function",
  "name": "record_decision",
  "description": "Record and apply a decision about one flight. Fails with stale_write if the flight changed after base_seq.",
  "strict": true,
  "parameters": {
    "type": "object",
    "additionalProperties": false,
    "required": ["kind", "flight_id", "action", "based_on", "base_seq", "passenger_id", "leg"],
    "properties": {
      "kind": { "type": "string", "enum": ["cancel_flight", "rebook_passenger", "hold_flight"] },
      "flight_id": { "type": "string" },
      "action": { "type": "string", "description": "Under 120 characters, with ids and numbers." },
      "based_on": { "type": "array", "items": { "type": "string" }, "description": "Fact ids. At least one." },
      "base_seq": { "type": "integer", "description": "The latest_seq or read_at_seq of your most recent read." },
      "passenger_id": { "type": ["string", "null"], "description": "Only for rebook_passenger." },
      "leg": { "type": ["integer", "null"], "description": "Only for rebook_passenger." }
    }
  }
}
```

How `run_model_with_tools` works. `[design]`

1. Send the system prompt, the rendered changes and the five tool definitions.
2. For each `function_call` item in the output, call the matching context service endpoint with the parsed `arguments`.
3. Append one `function_call_output` item per call, carrying the service's JSON response or error as a string.
4. Call the model again. Stop when the output has no `function_call` items, or after 8 rounds.

Model choice. Set `LLM_MODEL` to an OpenAI model that supports function calling. The guide's own example uses `gpt-6.2-astra`. Prefer a fast, inexpensive model: the queries do the hard work, and three agents each make several calls per incident.

Tracing. Langfuse provides a drop-in wrapper for the OpenAI Python SDK: `from langfuse.openai import openai`. Session id and tags can be passed in the call's `metadata` as `langfuse_session_id` and `langfuse_tags`. Short-lived processes should flush before exit. `[sourced]` [S10](https://langfuse.com/integrations/model-providers/openai-py.md)

The Langfuse page does not mention the Responses API. Whether the wrapper traces Responses API calls is `[unverified]` (`V9`). If it does not, use Chat Completions for the agents or record spans by hand.

## 9. Query catalogue

Every question the system asks is one Cypher statement. All statements in this section ran on Relate 1.2.0 against the seed in section 4, and the sample results are the actual output. `[tested]`

### 9.1 Index of questions

| Type | Question | Name | Used by |
| --- | --- | --- | --- |
| What | What is affected downstream of this flight? | `cascade` | `aircraft` agent |
| What | What does the team know about this flight? | `get_context` tool | Every agent |
| What | What changed since I last looked? | `changes_since` tool | Every agent |
| Which | Which crews exceed their duty limit? | `crews_over_limit` | `crew` agent |
| Which | Which passengers miss a connection? | `missed_connections` | `passenger` agent |
| Which | Which flights can carry this passenger instead? | `alternatives` | `passenger` agent |
| Which | Which facts and agents led to this decision? | `why` | UI "Why?" panel |
| When | When must this crew be on the ground? | `crew_deadline` | `crew` agent |
| When | When did we learn it, and when did we act? | `decision_lag` | Grafana |
| When | Has this flight changed since I read it? | Guard inside `record_decision` | Context service |

The names in the third column are the values accepted by `run_query`.

### 9.2 What

**`cascade`**: flights later in the same aircraft's rotation.

```cypher
MATCH (f:Flight {id:$id})-[:NEXT_LEG*1..5]->(d:Flight)
RETURN d.id AS flight, d.sched_dep AS sched_dep
ORDER BY d.sched_dep
```

Result for `$id = 'F12'`: `F34`, `F56`.

**`get_context`**: one flight and every current fact and decision about it.

```cypher
MATCH (f:Flight {id:$id})
OPTIONAL MATCH (f)<-[:ABOUT|AFFECTS]-(n)
  WHERE NOT EXISTS { (:Fact)-[:SUPERSEDES]->(n) }
OPTIONAL MATCH (ag:Agent)-[:POSTED|MADE]->(n)
RETURN f.status AS status, f.ctx_seq AS ctx_seq, n.seq AS seq,
       labels(n)[0] AS type, coalesce(n.text, n.action) AS what, ag.id AS by
ORDER BY seq
```

Result for `F56` after the cancellation: status `cancelled`, `ctx_seq` 5, and three rows (`K3` by `aircraft`, `K4` by `crew`, `D1` by `crew`).

**`changes_since`**: everything newer than a sequence number.

```cypher
MATCH (n) WHERE (n:Fact OR n:Decision) AND n.seq > $since
OPTIONAL MATCH (ag:Agent)-[:POSTED|MADE]->(n)
OPTIONAL MATCH (n)-[:ABOUT|AFFECTS]->(f:Flight)
RETURN n.seq AS seq, labels(n)[0] AS type, n.id AS id, n.kind AS kind,
       coalesce(n.text, n.action) AS text, ag.id AS by, f.id AS flight
ORDER BY seq
```

Result for `$since = 3`: `K4`, `D1`, `D3`, as shown in section 7.3.

### 9.3 Which

**`crews_over_limit`**

```cypher
MATCH (c:Crew)-[:ASSIGNED_TO]->(f:Flight)
WHERE f.status <> 'cancelled'
WITH c, f, duration.inSeconds(c.duty_start, f.est_arr).seconds / 60 AS duty_min
WHERE duty_min > c.max_duty_min
RETURN c.id AS crew, f.id AS flight, duty_min, c.max_duty_min AS limit_min
ORDER BY f.est_arr
```

Result: `{crew: C7, flight: F56, duty_min: 760, limit_min: 700}`.

**`missed_connections`**

```cypher
MATCH (p:Passenger)-[b1:BOOKED_ON]->(f1:Flight)-[:TO]->(hub:Airport)
      <-[:FROM]-(f2:Flight)<-[b2:BOOKED_ON]-(p)
WHERE b2.leg = b1.leg + 1
  AND f1.est_arr + duration({minutes:$mct}) > f2.est_dep
RETURN p.name AS passenger, f1.id AS inbound, f2.id AS missed, hub.code AS at
ORDER BY passenger
```

Result before the delay: no rows. Result after the cascade, with `$mct = 30`: Priya misses `F90` at DEN; Sam misses `F60` at SFO.

**`alternatives`**: later flights from the same hub to the booked destination or any airport within `$km` of it.

```cypher
MATCH (p:Passenger {id:$pid})-[b1:BOOKED_ON]->(f1:Flight)-[:TO]->(hub:Airport)
      <-[:FROM]-(f2:Flight)<-[b2:BOOKED_ON]-(p)
WHERE b2.leg = b1.leg + 1
MATCH (f2)-[:TO]->(dest:Airport)
MATCH (hub)<-[:FROM]-(alt:Flight)-[:TO]->(near:Airport)
WHERE alt <> f2
  AND point.distance(near.loc, dest.loc) <= $km * 1000
  AND alt.est_dep >= f1.est_arr + duration({minutes:$mct})
  AND alt.status <> 'cancelled' AND alt.seats_free > 0
RETURN alt.id AS flight, near.code AS arrives,
       toInteger(round(point.distance(near.loc, dest.loc)/1000)) AS km_from_booked,
       toString(alt.est_dep) AS departs
ORDER BY alt.est_dep
```

| `$pid` | When | Result |
| --- | --- | --- |
| `P1` (Priya) | After the cascade | `F34` to SFO at 12:45 and `F78` to SFO at 15:00, each 17 km from OAK |
| `P9` (Sam) | Before `F56` is cancelled | `F56` to SEA at 16:00 |
| `P9` (Sam) | After `F56` is cancelled | No rows |

The Sam rows are the drift scene in data: the same query gives a different answer two sequence numbers later.

**`why`**

```cypher
MATCH (ag:Agent)-[:MADE]->(d:Decision {id:$did})-[:BASED_ON]->(k:Fact)<-[:POSTED]-(src:Agent)
RETURN ag.id AS decided_by, d.action AS action, k.id AS fact,
       k.text AS because, src.id AS reported_by
ORDER BY k.seq
```

Result for `D3`: decided by `passenger`; because `K1` "F12 delayed 90 min, technical" reported by `operator`, and `K2` "F34 delayed 90 min, late inbound aircraft N101" reported by `aircraft`.

### 9.4 When

**`crew_deadline`**

```cypher
MATCH (c:Crew {id:$id})
RETURN toString(c.duty_start + duration({minutes:c.max_duty_min})) AS must_land_by
```

Result for `C7`: `2026-12-01T17:10:00Z`. Delayed `F56` would land at 18:10.

**`decision_lag`**: seconds between the earliest supporting fact and the decision.

```cypher
MATCH (d:Decision)-[:BASED_ON]->(k:Fact)
WITH d, min(k.at) AS first_known
RETURN d.id AS decision, duration.inSeconds(first_known, d.at).seconds AS lag_seconds
ORDER BY decision
```

Result: `D1` 120 seconds, `D3` 300 seconds. The timestamps in the test were set by hand, so these values only show that the query works.

### 9.5 Write statements

These are run only by the context service.

**`post_fact` with `kind: delay`**: one statement increments the counter, creates the fact, and shifts the flight.

```cypher
MATCH (c:Counter {id:'ctx'}) SET c.seq = c.seq + 1
WITH c.seq AS seq
MATCH (a:Agent {id:$agent}), (f:Flight {id:$flight})
CREATE (a)-[:POSTED]->(k:Fact {id:$fid, seq:seq, kind:'delay', text:$text, at:datetime($at)})-[:ABOUT]->(f)
SET f.ctx_seq = seq, f.status = 'delayed',
    f.est_dep = f.sched_dep + duration({minutes:$m}),
    f.est_arr = f.sched_arr + duration({minutes:$m})
RETURN seq
```

**`record_decision` with `kind: cancel_flight`**: the first line is the stale-write guard.

```cypher
MATCH (f:Flight {id:$flight}) WHERE f.ctx_seq <= $base_seq
MATCH (c:Counter {id:'ctx'}) SET c.seq = c.seq + 1
WITH f, c.seq AS seq
MATCH (a:Agent {id:$agent})
CREATE (a)-[:MADE]->(d:Decision {id:$did, seq:seq, kind:'cancel_flight', action:$action, at:datetime($at)})-[:AFFECTS]->(f)
SET f.ctx_seq = seq, f.status = 'cancelled'
WITH d, seq
UNWIND $based_on AS fid
MATCH (k:Fact {id:fid}) CREATE (d)-[:BASED_ON]->(k)
RETURN DISTINCT seq
```

**`record_decision` with `kind: rebook_passenger`**: the guard also refuses cancelled or full flights.

```cypher
MATCH (f:Flight {id:$flight})
WHERE f.ctx_seq <= $base_seq AND f.status <> 'cancelled' AND f.seats_free > 0
MATCH (c:Counter {id:'ctx'}) SET c.seq = c.seq + 1
WITH f, c.seq AS seq
MATCH (a:Agent {id:$agent}), (p:Passenger {id:$pid})-[old:BOOKED_ON {leg:$leg}]->(:Flight)
DELETE old
CREATE (p)-[:BOOKED_ON {leg:$leg}]->(f)
CREATE (a)-[:MADE]->(d:Decision {id:$did, seq:seq, kind:'rebook_passenger', action:$action, at:datetime($at)})-[:AFFECTS]->(f)
SET f.ctx_seq = seq, f.seats_free = f.seats_free - 1
WITH d, seq
UNWIND $based_on AS fid
MATCH (k:Fact {id:fid}) CREATE (d)-[:BASED_ON]->(k)
RETURN DISTINCT seq
```

How to read the result of either `record_decision` statement:

| Rows returned | Meaning | Service response |
| --- | --- | --- |
| One row with `seq` | Written | `200` with `decision_id` and `seq` |
| No rows | The guard failed; nothing was written | `409 stale_write` |

In the test, Sam's rebooking onto `F56` with `base_seq` 3 returned no rows, and the store was unchanged. Priya's rebooking onto `F34` with `base_seq` 5 returned `seq` 6, and her itinerary became `F12` then `F34`.

### 9.6 Dialect notes

These constructs all worked on Relate 1.2.0. `[tested]`

- Variable-length paths: `-[:NEXT_LEG*1..5]->`.
- Date arithmetic: `datetime + duration({minutes: n})` and `duration.inSeconds(a, b).seconds`.
- Geospatial: `point({latitude, longitude})`, `point.distance(a, b)` in metres, `CREATE POINT INDEX`.
- Subquery predicates: `WHERE NOT EXISTS { ... }`.
- Type alternatives in a pattern: `-[:ABOUT|AFFECTS]-`.
- From Relate's bundled Python skill, not tested here: parameters are passed as `$name` and must all be supplied; use `null` rather than leaving one out.

## 10. Seed data and ingest

The demo runs on a small hand-written seed that is already tested. Real public data is an optional upgrade for the flight board, not a dependency.

### 10.1 Data layers

| Layer | MVP source | Optional real source | License note | Status |
| --- | --- | --- | --- | --- |
| Airports and coordinates | 5 airports typed by hand | OpenFlights `airports.dat` [S6](https://github.com/emmalanguage/openflights/blob/master/data.html) | Open Database License: credit required, and public derived databases must be shared under a free license | MVP `[tested]` |
| Flights and times | 6 flights typed by hand | US Bureau of Transportation Statistics on-time data [S7](https://www.transtats.bts.gov/Tables.asp?QO_VQ=EFD) | US government data | MVP `[tested]` |
| Aircraft rotations | Derived by ordering each aircraft's flights by departure | Same derivation, needs a tail-number field | none | MVP `[tested]`; tail-number field `[unverified]` |
| Crews and duty limits | Generated | None public | none | MVP `[tested]` |
| Passengers and bookings | Generated | None public | none | MVP `[tested]` |

Notes on the real sources. `[sourced]`

- OpenFlights airports carry id, name, city, country, IATA and ICAO codes, latitude, longitude, altitude and time zone. The GitHub copy is an occasional snapshot. [S6](https://github.com/emmalanguage/openflights/blob/master/data.html)
- The on-time table covers US domestic non-stop flights from 1987 to the present, with scheduled and actual times, cancellations and delay causes, downloadable per flight. [S7](https://www.transtats.bts.gov/Tables.asp?QO_VQ=EFD)
- The same OpenFlights page says airport data originating from OurAirports is public domain. If we commit real airport data to a public repo, taking it from OurAirports directly avoids the share-alike condition. `[unverified]`
- The coordinates in the tested seed were typed from memory and are approximate. Replace them from a cited source before submission (`R8`).

### 10.2 Decision

| Id | Decision | Reason |
| --- | --- | --- |
| `D8` | Ship the hand-written seed as the default. | The incident must be identical on every run; real data would need curating to produce one. |
| `D9` | Treat real flight data as a stretch goal behind a flag (`SEED=real`). | It improves the look of the board but not the proof. |
| `D10` | Generate people with a fixed random seed. | Repeatable demos and no personal data (`R10`). |

### 10.3 Ingest method

The seed script sends rows as a parameter and expands them with `UNWIND`. This is the method that was tested. `[tested]`

```python
# seed/seed.py  (excerpt of the tested script)
flights = [
    ("F12", "ORD", "DEN", "N101", "08:00", "10:30"),
    ("F34", "DEN", "SFO", "N101", "11:15", "13:45"),
    ("F56", "SFO", "SEA", "N101", "14:30", "16:40"),
    ("F78", "DEN", "SFO", "N202", "15:00", "17:30"),
    ("F90", "DEN", "OAK", "N303", "12:15", "14:50"),
    ("F60", "SFO", "SEA", "N404", "14:15", "16:25"),
]
rows = [dict(id=i, o=o, d=d, tail=t, dep="2026-12-01T" + dep, arr="2026-12-01T" + arr)
        for i, o, d, t, dep, arr in flights]

db.execute("""
UNWIND $rows AS r
MATCH (o:Airport {code:r.o}), (d:Airport {code:r.d})
MERGE (ac:Aircraft {tail:r.tail})
CREATE (f:Flight {id:r.id, sched_dep:datetime(r.dep), sched_arr:datetime(r.arr),
                  est_dep:datetime(r.dep), est_arr:datetime(r.arr),
                  status:'scheduled', seats_free:5, ctx_seq:0})
CREATE (f)-[:FROM]->(o), (f)-[:TO]->(d), (ac)-[:OPERATES]->(f)
""", {"rows": rows})
```

Rotations are derived, not typed. `[tested]`

```cypher
MATCH (ac:Aircraft)-[:OPERATES]->(f:Flight)
WITH ac, f ORDER BY f.sched_dep
WITH ac, collect(f) AS legs
UNWIND range(0, size(legs)-2) AS i
WITH legs[i] AS a, legs[i+1] AS b
CREATE (a)-[:NEXT_LEG]->(b)
```

On the seed this produced `F12` to `F34` and `F34` to `F56`, and nothing for single-flight aircraft.

### 10.4 Seed size

| Measure | Value `[tested]` |
| --- | --- |
| Nodes after seeding | 23 |
| Relationships after seeding | 31 (includes `ORIGINALLY_BOOKED_ON`) |
| Nodes after the incident | 29 (4 facts and 2 decisions added) |
| Final `seq` | 6 |
| Store size on disk after the incident | 60 KB |

### 10.5 Loading larger files

For the real-data option, Relate can read files directly. `[sourced]` [S4](https://github.com/relatedb/relate)

- `LOAD CSV` works inside Cypher, but local files are denied until the process is started with `--load-csv-dir <path>`.
- Batch writes: one `UNWIND` per few thousand rows, because each statement pays one disk sync under the default durability mode.
- For a one-off bulk seed, `--durability-mode everysecond` trades up to one second of acknowledged writes for speed. Remove it when serving.

None of the three points above has been tested by us.

### 10.6 Reset

`POST /admin/reset` returns the store to its seeded state without restarting Relate. `[design]`

1. Delete every `Fact` and `Decision`.
2. Set each flight's estimated times back to scheduled, `status` to `scheduled`, `seats_free` to 5 and `ctx_seq` to 0.
3. Rebuild `BOOKED_ON` from a second, never-modified relationship `ORIGINALLY_BOOKED_ON` that the seed script writes alongside it.
4. Set the counter's `seq` to 0.

### 10.7 What is committed to the repo

| Path | Content | Why |
| --- | --- | --- |
| `data/opsroom/` | The seeded store, before any incident | Satisfies `R3`; the demo starts from it |
| `examples/after-incident.rl` | Single-file copy of the store after one run | Judges can open the finished graph without running anything |
| `seed/` | Seed script and source rows | Reproducibility |

The README states the mode as required by `R6`: directory mode, because the store is served by a long-running process and a directory store can also be followed by live read-only readers. Single-file copies are made with `relate clone <dir> <file>.rl`. `[sourced]` [S4](https://github.com/relatedb/relate)

## 11. User interface

The UI is one screen with four panels. A judge should understand the story without reading the README. `[design]`

**Diagram: UI wireframe** (text version)

```text
+------------------------------------------------------------------------------------------+
| [Delay F12 by 90 min]  [Shared context: on]  [Reset]                                     |
|                          conflicting actions 0 . stale writes rejected 1 . seq 6         |
+------------------------------+-----------------------------------------------------------+
| Flight board                 | Agent lanes                                               |
|                              |                                                           |
| F12 ORD to DEN  delayed 90   | aircraft            crew                passenger         |
| F34 DEN to SFO  delayed 90   | K2 F34 +90 min      K4 C7 over limit    Sam onto F56      |
| F56 SFO to SEA  cancelled    |   fact, seq 2         fact, seq 4         REJECTED: stale |
| F90 DEN to OAK  on time      | K3 F56 +90 min      D1 cancel F56       D3 Priya to F34   |
| F60 SFO to SEA  on time      |   fact, seq 3         decision, seq 5     decision, seq 6 |
| F78 DEN to SFO  on time      |                                                           |
+------------------------------+-----------------------------------------------------------+
| Why? (click any decision)                                                                |
| D3: passenger rebooked Priya onto F34 to SFO, 17 km from OAK                             |
| because K1 F12 delayed 90 min (from operator) and K2 F34 delayed 90 min (from aircraft)  |
+------------------------------------------------------------------------------------------+
```

The wireframe shows the screen at the end of the tested run: three flights changed, one stale write rejected in the `passenger` lane, and the "Why?" panel explaining Priya's rebooking.

### 11.1 Panels

| Panel | Shows | Data source | Interaction |
| --- | --- | --- | --- |
| Controls | Delay button, shared-context switch, reset, live counters | `/metrics` values pushed over `/events` | Click to trigger, switch mode, or reset |
| Flight board | Every flight with route and status | `Flight` nodes | Click a flight to see its context (`get_context`) |
| Agent lanes | One column per agent; one card per fact, decision or rejection, newest at the bottom | `/events` stream | Click a decision card to load "Why?" |
| Why? | The decision, the facts under it, and who posted each | `why` query | Link "open in Neo4j Browser" with the query filled in |

### 11.2 UX rules

| Id | Rule |
| --- | --- |
| `U1` | One click starts the incident. First agent card appears within 5 seconds. |
| `U2` | Status is always a word plus a colour, never colour alone: `delayed`, `cancelled`, `rejected: stale`. |
| `U3` | A rejected write is the most prominent thing on screen when it happens: red card, brief highlight, counter ticks. |
| `U4` | Every card shows its `seq`, so the order of events is readable across lanes. |
| `U5` | Cards use ids and numbers from the graph, not model prose. Model text appears only in the passenger message. |
| `U6` | The mode switch reruns the same incident, so the two runs can be compared directly. |
| `U7` | No login, no settings page, no navigation. |

### 11.3 The passenger message

The one place where model-written prose is shown. It appears when the presenter clicks Priya's row.

```text
Hi Priya, your flight F12 to Denver is running 90 minutes late, so you would miss F90 to Oakland.
We have moved you to F34, leaving Denver at 12:45 and landing in San Francisco, 17 km from Oakland.
Your seat is confirmed. Nothing else is needed from you.
```

In baseline mode the equivalent message for Sam confirms a seat on `F56`, a flight that is already cancelled. Showing the two messages side by side is the most relatable form of the proof.

### 11.4 Implementation

- One static HTML page with plain JavaScript. No build step, so a judge can read the source. `[design]`
- Live updates come from the `/events` server-sent event stream.
- Neo4j Browser stays a second tab for free exploration. By default `relate serve` accepts browser connections from loopback origins and from the hosted Neo4j Browser, per its help text. Connecting from the hosted browser to a local Relate is `[unverified]`.

## 12. Observability

Langfuse shows what each agent thought and did. Grafana shows whether the shared context worked. Both are supporting evidence and get about 15 seconds of the video. `[design]`

### 12.1 Split of responsibilities

| Tool | Answers | Fed by |
| --- | --- | --- |
| Langfuse | What prompt did the agent see? Which tools did it call? How many tokens and how long? | Each agent process, through the Langfuse SDK |
| Grafana (with Prometheus) | How many writes were rejected? How far behind was each agent? How fast did facts spread? | The context service's `/metrics` endpoint |

Relate's own metrics, if any, are `[unverified]`. All numbers come from the context service, which sees every read and write.

### 12.2 Langfuse setup

`[sourced]` [S8](https://langfuse.com/integrations/frameworks/google-adk.md)

- Environment variables: `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY`, `LANGFUSE_BASE_URL`.
- Hosted endpoints include `https://cloud.langfuse.com` (EU) and `https://us.cloud.langfuse.com` (US). Use the hosted service for the demo to avoid running more containers.
- The Python SDK's `propagate_attributes(...)` sets `session_id`, `tags` and `metadata` on a trace.

How Ops Room uses it. `[design]`

| Langfuse field | Value | Why |
| --- | --- | --- |
| Session id | The incident id, for example `inc-F12-run-07` | All three agents' traces appear as one session |
| Trace | One per agent loop turn that had relevant changes | Matches one unit of agent work |
| Tags | Role and mode, for example `crew`, `shared` | Filter by agent or by mode |
| Metadata | `base_seq`, `latest_seq`, ids of facts and decisions written | Ties a trace to the exact context version the agent saw |

Each `Decision` node also stores the trace id in a `trace_id` property. The "Why?" panel can then link from a decision in the graph to the reasoning in Langfuse.

Sending traces to hosted Langfuse means prompts leave the laptop. That is acceptable because every name in the seed is synthetic (`R10`).

### 12.3 Metrics

| Metric | Type | Labels | What it proves |
| --- | --- | --- | --- |
| `opsroom_stale_writes_rejected_total` | Counter | `agent` | Drift was caught. The headline number. |
| `opsroom_conflicting_actions_total` | Counter | `mode` | The before/after comparison (`G3`) |
| `opsroom_writes_total` | Counter | `agent`, `kind`, `result` | Volume, and accepted versus rejected |
| `opsroom_context_lag_seq` | Histogram | `agent` | How many sequence numbers behind an agent was when it wrote |
| `opsroom_propagation_seconds` | Histogram | `from_agent`, `to_agent` | Time from one agent's write to another agent first reading it |
| `opsroom_decision_lag_seconds` | Histogram | `agent` | Time from the earliest supporting fact to the decision |
| `opsroom_tool_latency_seconds` | Histogram | `tool` | Cost of going through the context service |
| `opsroom_relate_query_ms` | Histogram | `query` | Relate's own reported time per statement |
| `opsroom_context_seq` | Gauge | none | Current sequence number |

`opsroom_relate_query_ms` uses the `timings.elapsed_ms` value that Relate returns with every HTTP query response. `[tested]`

An earlier draft listed "task collisions avoided". It is dropped along with the task tools (section 7).

### 12.4 Grafana dashboard

One dashboard, one row, six panels, in this order.

1. Conflicting actions, baseline mode versus shared mode (two big numbers).
2. Stale writes rejected (big number).
3. Context lag per agent (bars).
4. Propagation time, median and 95th percentile (line).
5. Tool latency by tool (bars).
6. Relate query time by query (bars).

Panel 1 is the one shown in the video.

### 12.5 What these numbers do and do not show

- One scripted incident giving 1 conflict in baseline mode and 0 in shared mode is a demonstration, not a measurement.
- The model is not deterministic. To make a claim about rates, run the incident many times in each mode and report the counts. A `make bench RUNS=20` target does this. `[design]`
- Stale-write rejection prevents acting on old data about one flight. It does not prevent every kind of conflict. Two agents can still make decisions that are each valid alone and bad together.

### 12.6 Packaging

Prometheus and Grafana run under a Compose profile named `obs` and are off by default. The core demo must work without them and without Langfuse keys (`G5`).

## 13. Local deployment

Everything runs on one laptop with Docker Compose. The Relate command itself is tested; the Compose file and Dockerfiles are written but not yet run.

### 13.1 Prerequisites

| Need | Detail |
| --- | --- |
| Docker with Compose | Any recent version |
| One model API key | Set as `LLM_API_KEY` |
| Free ports | 3000, 8000, 7474, 7687; plus 3001 and 9090 with the `obs` profile |
| Optional | Langfuse keys for traces |

### 13.2 Repository layout

```text
opsroom/
  README.md                 # follows the hackathon template (R6)
  LICENSE                   # Apache-2.0 or MIT
  docker-compose.yml
  .env.example
  relate/
    Dockerfile              # fetches the pinned Relate release binary
  context_service/
    app.py                  # five tools, /events, /metrics, /admin
    queries.py              # the Cypher in section 9, one constant per name
    relate_client.py        # HTTP Query API wrapper
  agents/
    loop.py                 # the loop in section 8.2
    roles.py                # prompts and cares_about() per role
    llm.py                  # the one model client (D7)
  ui/
    index.html              # the one screen
  seed/
    seed.py
  data/
    opsroom/                # the committed Relate store (R3)
  examples/
    after-incident.rl
  observability/
    prometheus.yml
    grafana/dashboard.json
  docs/
    design.md               # export of this document
```

### 13.3 Services

| Service | Image | Port | Depends on | Profile |
| --- | --- | --- | --- | --- |
| `relate` | Built from `relate/` | 7474 HTTP, 7687 Bolt, bound to localhost | none | default |
| `context` | Built from `context_service/` | 8000 | `relate` | default |
| `agent-aircraft` | Built from `agents/` | none | `context` | default |
| `agent-crew` | Built from `agents/` | none | `context` | default |
| `agent-passenger` | Built from `agents/` | none | `context` | default |
| `ui` | Static file server | 3000 | `context` | default |
| `prometheus` | `prom/prometheus` | 9090 | `context` | `obs` |
| `grafana` | `grafana/grafana` | 3001 | `prometheus` | `obs` |

### 13.4 Environment variables

| Variable | Used by | Example | Required |
| --- | --- | --- | --- |
| `RELATE_PW` | `relate`, `context` | `change-me` | Yes |
| `RELATE_URL` | `context` | `http://relate:7474` | Yes |
| `CONTEXT_URL` | agents, `ui` | `http://context:8000` | Yes |
| `ROLE` | agents | `aircraft`, `crew` or `passenger` | Yes |
| `LLM_API_KEY` | agents | provider key | Yes |
| `LLM_MODEL` | agents | provider model name | Yes |
| `POLL_SECONDS` | agents | `2` | No |
| `DEMO_STAGGER_SECONDS` | `agent-passenger` | `10` | No |
| `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY`, `LANGFUSE_BASE_URL` | agents | from Langfuse | No |
| `DO_NOT_TRACK` | `relate` | `1` | Recommended |

`DO_NOT_TRACK=1` turns off the Relate command-line tool's anonymous usage telemetry, which is on by default. `[sourced]` [S4](https://github.com/relatedb/relate)

`LLM_API_KEY` holds the OpenAI API key and `LLM_MODEL` the OpenAI model name. The variable names stay provider-neutral to keep `D7`.

### 13.5 Commands

```bash
git clone <repo> && cd opsroom
cp .env.example .env                    # add LLM_API_KEY and RELATE_PW
docker compose up --build               # core demo, then open http://localhost:3000
docker compose --profile obs up         # add Prometheus and Grafana on http://localhost:3001
docker compose down                     # stop
```

### 13.6 The Relate service

The command that runs inside the `relate` container. `[tested]` outside Docker, with `--host 127.0.0.1` and with `--host 0.0.0.0`.

```bash
relate serve -d /data/opsroom --host 0.0.0.0 --http 7474 --bolt 7687 --auth relate:$RELATE_PW
```

Observed startup output with `--host 127.0.0.1`, trimmed to these three lines:

```text
auth: basic (from --auth)
serve: HTTP Query API v2 listening on http://127.0.0.1:7474 (auth: basic)
serve: Bolt listening on bolt://127.0.0.1:7687 (auth: basic)
```

- With `--host 0.0.0.0` Relate prints a warning that its surfaces are plaintext and it has no TLS. That is acceptable inside the Compose network. Published ports stay bound to localhost.
- Ports have no defaults. A surface is served only if its flag is given.
- Leave `--safe` off. It rejected an ordinary read without `LIMIT` and still allowed a delete-everything statement, so it adds friction without protecting the shared context. `[tested]`

`relate/Dockerfile` `[unverified]`:

```dockerfile
FROM debian:bookworm-slim
ARG TARGETARCH
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*
# Pin a release and verify its checksum before submission.
RUN curl -sSfL -o /usr/local/bin/relate \
      https://github.com/relatedb/relate/releases/latest/download/relate-linux-${TARGETARCH} \
 && chmod +x /usr/local/bin/relate
ENV DO_NOT_TRACK=1
ENTRYPOINT ["relate"]
```

The `relate-linux-amd64` download URL was fetched successfully. The `arm64` asset name is assumed from the README's platform list and must be checked on an Apple Silicon machine, since judges are likely to use one.

### 13.7 Compose file

`[unverified]`

```yaml
services:
  relate:
    build: ./relate
    command: serve -d /data/opsroom --host 0.0.0.0 --http 7474 --bolt 7687 --auth relate:${RELATE_PW}
    volumes: ["./data:/data"]
    ports: ["127.0.0.1:7474:7474", "127.0.0.1:7687:7687"]

  context:
    build: ./context_service
    environment:
      RELATE_URL: http://relate:7474
      RELATE_PW: ${RELATE_PW}
    ports: ["8000:8000"]
    depends_on: [relate]

  agent-aircraft: &agent
    build: ./agents
    environment: &agent_env
      ROLE: aircraft
      CONTEXT_URL: http://context:8000
      LLM_API_KEY: ${LLM_API_KEY}
      LLM_MODEL: ${LLM_MODEL}
      LANGFUSE_PUBLIC_KEY: ${LANGFUSE_PUBLIC_KEY:-}
      LANGFUSE_SECRET_KEY: ${LANGFUSE_SECRET_KEY:-}
      LANGFUSE_BASE_URL: ${LANGFUSE_BASE_URL:-}
    depends_on: [context]

  agent-crew:
    <<: *agent
    environment:
      <<: *agent_env
      ROLE: crew

  agent-passenger:
    <<: *agent
    environment:
      <<: *agent_env
      ROLE: passenger
      DEMO_STAGGER_SECONDS: "10"

  ui:
    image: nginx:alpine
    volumes: ["./ui:/usr/share/nginx/html:ro"]
    ports: ["3000:80"]

  prometheus:
    image: prom/prometheus
    profiles: [obs]
    volumes: ["./observability/prometheus.yml:/etc/prometheus/prometheus.yml:ro"]
    ports: ["9090:9090"]

  grafana:
    image: grafana/grafana
    profiles: [obs]
    ports: ["3001:3000"]
```

### 13.8 Running without Docker

Useful while developing. This path is the one that was tested for Relate.

```bash
pip install relate-db                      # Python package, import name is relate
# Command-line tool, Linux x86-64. Other platforms: see the README's install section.
curl -sL -o relate https://github.com/relatedb/relate/releases/latest/download/relate-linux-amd64
chmod +x relate
export DO_NOT_TRACK=1
python seed/seed.py                         # writes data/opsroom
./relate serve -d data/opsroom --http 7474 --bolt 7687 --auth relate:demo
```

The seed script must finish and close the store before `relate serve` starts, because only one process may write to a store.

### 13.9 Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `storage locked: .../.cypherlite.writer` | A second process tried to open the store for writing | Stop the other process, or open read-only. `[tested]` |
| HTTP 401 from port 7474 | Missing or wrong basic-auth credentials | Send `relate:$RELATE_PW`. `[tested]` |
| `SafeModeViolation` on a read | `--safe` is on and the query has no `LIMIT` | Remove `--safe`. `[tested]` |
| Startup error about a port | The port is already in use; Relate treats this as fatal | Free the port or change the mapping. `[sourced]` |
| Need to inspect data while the server runs | Only one writer is allowed | Open a read-only connection; this worked alongside a running server. `[tested]` |

## 14. Verified Relate behaviour

This section separates what we ran from what we read and what we assume. Test environment: Relate 1.2.0 (release binary and Python package `relate-db`), Linux x86-64, 2026-11-24.

### 14.1 Tested

| Id | Finding | Consequence for the design |
| --- | --- | --- |
| `T1` | The Python package opens a directory store in-process and runs Cypher with parameters. | The seed script needs no server. |
| `T2` | Uniqueness constraints, a range index and a point index were created without error. | Section 6.3 is safe to use. |
| `T3` | Every statement in section 9 ran and returned the results shown. | The query catalogue is real. |
| `T4` | One statement can increment the counter, create a node and update a flight together. | Each tool is one statement. |
| `T5` | A guarded write whose condition fails returns no rows and changes nothing: node count and counter were unchanged. | The stale-write check works as designed. |
| `T6` | `relate serve` hosted HTTP, Bolt and MCP on one store with one basic-auth credential. A request without credentials got HTTP 401. | `D2`: one client holds the password. |
| `T7` | The HTTP Query API accepts `statement` and `parameters` and returns `data.fields`, `data.values`, `bookmarks` and `timings`. | Section 7.6. |
| `T8` | A second process opening the store for writing was refused with "storage locked", both against an embedded writer and against a running server. | `D1`: one owner. |
| `T9` | A read-only connection opened alongside a running server and saw committed data. | Safe way to inspect during a demo. |
| `T10` | With `--safe` on, a read without `LIMIT` was rejected, and `MATCH (n) DETACH DELETE n` deleted all 22 nodes then in the store. | `D4`: agents get typed tools, not Cypher. |
| `T11` | The MCP endpoint lists three tools: `read_cypher`, `write_cypher`, `get_schema`. | Raw MCP access would hand agents `write_cypher`. |
| `T12` | The store after one full incident is 60 KB. | Committing it to the repo is trivial. |

### 14.2 Read in sources, not tested

| Claim | Source |
| --- | --- |
| Relate's scope is deliberate: the working set fits in memory, one graph per store, a single user or agent per process, not a multi-tenant server. | [S4](https://github.com/relatedb/relate) |
| Relate is single-writer per store; to share a graph across sessions, run one server and attach clients to it. | [S5](https://github.com/relatedb/relate-mistral) |
| `--read-only=live` follows a directory store's log while another process writes it. | [S4](https://github.com/relatedb/relate) |
| `relate clone` copies a store between directory and single-file form. | [S4](https://github.com/relatedb/relate) |
| Neo4j drivers and Neo4j Browser connect over Bolt. | [S4](https://github.com/relatedb/relate) |
| Agent coordination, where several agents share one record of work, is one of Neo4j's listed use cases. | [S3](https://neo4j.com/blog/agentic-ai/meet-relate-by-neo4j-an-embedded-database-for-ai-agents/) |
| The hackathon page says transactions let multiple agents update the same graph without overwriting each other. | [S1](https://relate.devpost.com/) |
| Relate is licensed under Apache 2.0. Some capabilities are experimental and may change during the contest. | [S2](https://relate.devpost.com/rules) |

### 14.3 Not verified

| Id | Open point | How to close it |
| --- | --- | --- |
| `V1` | Behaviour when several HTTP clients write at the same moment. | Not needed if rule `A6` holds; otherwise a 3-client stress script. |
| `V2` | The Compose file and Dockerfiles. | Run them. No Docker daemon was available during design. |
| `V3` | The Relate binary name for Linux arm64. | Check the releases page; build on an Apple Silicon machine. |
| `V4` | Neo4j Browser showing a live local Relate graph. | Connect once and screenshot it for the README. |
| `V5` | Relate has no per-agent identity. Inferred from the single `--auth` credential. | Read `docs/api/` in the repository. |
| `V6` | Relate has no way to merge two stores. Nothing found; not confirmed absent. | Read `docs/limitations.md`. We could not open it. |
| `V7` | State after a crash or restart in the middle of an incident. | Kill the server mid-run and reopen. |
| `V8` | A tail-number field in the public on-time data. | Download one month and inspect the columns. |
| `V9` | Langfuse tracing of OpenAI Responses API calls. | A ten-line spike with the Langfuse OpenAI wrapper, before writing the agents. |

## 15. Risks and open questions

The biggest risk is the model, not the database: the demo needs three model-driven agents to behave the same way on camera as in rehearsal.

### 15.1 Risks

| Id | Risk | Impact | Mitigation |
| --- | --- | --- | --- |
| `K1r` | The model does not follow the script on the recorded run. | The drift scene does not appear. | Low temperature; queries do the arithmetic; fixed stagger (section 8.6); rehearse 10 runs and record the count of clean ones. |
| `K2r` | A judge says "this is not distributed, it is one laptop". | Loses credibility on the core claim. | State the claim exactly as in section 5.4. For the video, run one agent on a second machine pointed at the same context service. |
| `K3r` | Another entry also does multi-agent coordination. Neo4j's own launch post lists it as a use case. | Lower creativity score. | Lead with what others will lack: the rejected stale write, the on/off comparison, the "Why?" path. |
| `K4r` | Relate changes during the contest. The rules call some capabilities experimental. | Queries or flags break. | Pin 1.2.0 in the Dockerfile and `requirements.txt`. |
| `K5r` | A judge on Apple Silicon cannot build the `relate` image. | Fails "clone and run". | Close `V3` early; test on a Mac. |
| `K6r` | The drift scene looks staged. | Reads as a trick. | Say plainly in the README that timing is fixed for repeatability and the rejection is enforced by the store query. Offer `DEMO_STAGGER_SECONDS=0` to run unstaged. |
| `K7r` | Committing OpenFlights data makes the public store a derived database under its share-alike terms. | License obligation on the repo's data. | Keep the hand-written seed as default, or take airports from a public-domain source. |
| `K8r` | The two hackathon pages weight the criteria differently. | Effort misallocated. | Section 2.2 covers both; do not sacrifice README quality for features. |
| `K9r` | The context service or Relate stops mid-demo. | Demo halts. | Accepted for a proof of concept. `POST /admin/reset` and a restart recover in seconds. |

Risk ids end in `r` so they are not confused with fact ids such as `K1`.

### 15.2 Decisions made and open questions

Each answer changes something concrete, named after the arrow.

Decided on 2026-11-24:

| Question | Answer | What it fixes |
| --- | --- | --- |
| Which model provider? | OpenAI | `agents/llm.py`, the tool format in section 8.8, the Langfuse wrapper |
| How many people? | One | Scope: dashboards, real flight data and MCP exposure are cut by default (section 16.2) |

Still open:

- [ ] Which OpenAI model? → sets `LLM_MODEL`; affects cost and speed of each run.
- [ ] Plain OpenAI SDK loop, or an agent framework? The recommendation is the plain loop in sections 8.2 and 8.8: fewer moving parts for one builder and easier for judges to read.
- [ ] Does your employer need to approve the entry, and are you eligible under the rules (`R9`)? Government employees and Neo4j staff cannot win.
- [ ] Was any code written before November 11? (`R1`) → must be disclosed if reused.
- [ ] Repository name and license: Apache-2.0 or MIT?
- [ ] Hosted Langfuse, or self-hosted? Hosted is recommended.
- [ ] Real flight data: in or out? The recommendation is out until the core demo is recorded.
- [ ] Expose the five tools over MCP as well as HTTP? It strengthens the "agent features" story at the cost of about a day.

## 16. Build plan

The plan is to submit on Dec 10, 2026, one day before the deadline of Dec 11, 2026 at 6:00 PM PST. In Indian Standard Time that is 7:30 AM on Saturday December 12. `[design]`

**Diagram: proposed build plan** (table version)

| Workstream | Start | End |
| --- | --- | --- |
| Context service, 5 tools | Nov 25 | Nov 28 |
| Agents and model client | Nov 28 | Dec 2 |
| Drift scene and baseline | Dec 2 | Dec 4 |
| User interface | Dec 3 | Dec 7 |
| Dashboards (optional) | Dec 6 | Dec 8 |
| Packaging and README | Dec 7 | Dec 9 |
| Video and submission | Dec 9 | Dec 10 |
| Deadline, 6 PM PST | Dec 11 | Dec 11 |

The bars are a proposal for one person. With one builder, dashboards, real flight data and MCP exposure are cut unless the core demo is recorded by December 7. The order matters more than the dates: nothing after the drift scene is worth starting until the drift scene works.

### 16.1 Stages and exit tests

| Stage | Deliverable | Done when |
| --- | --- | --- |
| Context service | Five tools over HTTP, backed by the statements in section 9 | A script replays the tested incident through the tools and ends at `seq` 6 with 29 nodes |
| Agents | Three processes running the loop with a real model | One click on "Delay F12" produces `K2`, `K3`, `K4` and `D1` with no human input |
| Drift scene and baseline | Stagger, `stale_write` recovery, baseline mode, conflict counter | 10 runs in a row: shared mode shows 1 rejection and 0 conflicts; baseline shows at least 1 conflict |
| User interface | The screen in section 11 | A person who has not seen the project can say what happened after watching one run |
| Dashboards | Langfuse session view and the Grafana row | Panel 1 shows the two modes side by side |
| Packaging | Compose file, README, committed store, repo topics | A fresh clone on a second machine runs with `docker compose up --build` and one key |
| Video and submission | Two-minute video, Devpost entry | Every row of section 2.3 is ticked |

### 16.2 Cut order if time runs short

1. Real flight data.
2. MCP exposure of the tools.
3. Grafana, keeping the two counters in the UI.
4. Langfuse.
5. The second passenger message.

Never cut: the rejected stale write, the mode switch, the "Why?" panel, the committed store, the README.

## 17. Sources

Every page below was opened on 2026-11-24. Inline citations use the ids in the first column.

### 17.1 Web pages

| Id | Source | Used for |
| --- | --- | --- |
| S1 | [Relate by Neo4j Hackathon, overview page (Devpost)](https://relate.devpost.com/) | Theme, submission checklist, README template, point weights, judges, prizes |
| S2 | [Relate by Neo4j Hackathon, Official Rules (Devpost), updated Nov 13, 2026](https://relate.devpost.com/rules) | Dates, eligibility, project requirements, equal-weight criteria, license of Relate |
| S3 | [Meet Relate by Neo4j: An Embedded Database for AI Agents (Neo4j blog), Nov 11, 2026](https://neo4j.com/blog/agentic-ai/meet-relate-by-neo4j-an-embedded-database-for-ai-agents/) | What Relate is, launch, listed use cases, relation to Neo4j and Aura |
| S4 | [Relate README (GitHub, relatedb/relate)](https://github.com/relatedb/relate) | Scope and limits, surfaces, `relate serve`, storage modes, import, telemetry, read-only modes |
| S5 | [relate-mistral integration README (GitHub, relatedb/relate-mistral)](https://github.com/relatedb/relate-mistral) | Single-writer statement, sharing one graph through one server, MCP tool names |
| S6 | [OpenFlights data page (GitHub mirror)](https://github.com/emmalanguage/openflights/blob/master/data.html) | Airport data columns, download links, license terms |
| S7 | [Airline On-Time Performance Data (US Bureau of Transportation Statistics, TranStats)](https://www.transtats.bts.gov/Tables.asp?QO_VQ=EFD) | Coverage and fields of the public flight data |
| S8 | [Integrate Langfuse with Google's Agent Development Kit (Langfuse docs)](https://langfuse.com/integrations/frameworks/google-adk.md) | Langfuse environment variables, hosted endpoints, session and metadata attributes |
| S9 | [Function calling guide (OpenAI developer docs)](https://developers.openai.com/api/docs/guides/function-calling.md) | Tool definition format, strict mode, function call and result items |
| S10 | [OpenAI SDK integration, Python (Langfuse docs)](https://langfuse.com/integrations/model-providers/openai-py.md) | Drop-in wrapper import, session and tag metadata keys, flushing |

The README was read from its raw file at `https://raw.githubusercontent.com/relatedb/relate/main/README.md`.

### 17.2 Other evidence

| Id | Source | Used for |
| --- | --- | --- |
| E1 | Output of `relate serve --help`, Relate 1.2.0 | Flags, defaults, allowed browser origins, safe mode description |
| E2 | The `SKILL.md` file bundled inside the `relate-db` 1.2.0 Python package | Python API usage, one-writer rule, parameter handling |
| E3 | Our own test scripts and their output, run 2026-11-24 | Everything tagged `[tested]` |

The test scripts are not yet in a repository. They should be committed under `seed/` and `tests/` so that every `[tested]` claim can be re-run.

### 17.3 Referenced but not opened

| Item | Why it matters |
| --- | --- |
| Relate documentation site, relatedb.ai | Could not be opened from the design environment. It holds the full CLI, Cypher and API references. |
| `docs/limitations.md` in the Relate repository | The authoritative list of what Relate does not do; closes `V5` and `V6`. |
| Relate Ideas, `github.com/jexp/relate-ideas`, linked from S1 | Shows what the organisers consider good entries; check for overlap with Ops Room. |
| The hackathon project gallery, linked from S1 | Check for competing multi-agent entries before finalising the pitch (`K3r`). |

### 17.4 Searches that found nothing

A search of the organisation's SharePoint for RelateDB and air-gapped agent material returned no results. This design rests only on the public sources and tests above.
