# Devpost submission text

Paste each section into the matching Devpost field. 

---

## Project name

Ops Room

## Elevator pitch (200 characters max)

Three AI agents handle an airline delay through one versioned Relate graph and never message each other. When one acts on stale data, the database rejects the write.

## Links ("Try it out")

- Repository: https://github.com/gargraman/neo4j-hackathon
- Demo video: TODO (YouTube or Vimeo, public or unlisted, 1 to 2 minutes, viewable without login)

## Built with (tags)

relate, neo4j, cypher, python, fastapi, openai, docker, server-sent-events, javascript, prometheus, grafana, langfuse

---

## About the project

### Inspiration

When AI agents share live data, the dangerous bug isn't a wrong answer. It's a right answer built on data that changed a second ago.

Databases solved this for humans decades ago with optimistic concurrency. Most multi-agent demos skip it: agents pass messages, or share a vector store, and nothing stops two of them acting on different versions of the world. We wanted a demo where that failure is visible, where it gets blocked, and where the graph can explain afterwards why each decision was made.

Airline disruption control was a good fit. Everyone has lived through a missed connection, and the work splits naturally across specialists who all depend on the same changing facts.

### What it does

Three agents run an airline's disruption desk: **aircraft**, **crew** and **passenger**. They are separate processes. They never message each other. The only thing they share is one graph in Relate, reached through five tools.

One delay sets off a chain:

1. An operator delays flight F12 (the 8:00 am to Denver) by 90 minutes. That's the only human input.
2. The aircraft agent follows the plane's rotation with a variable-length path query and delays the next two legs, F34 (the 11:15 am to San Francisco) and F56.
3. The crew agent works out that crew C7 would go 60 minutes over its duty limit, so it cancels F56 (the 2:30 pm to Seattle).
4. The passenger agent had read the flights *before* that cancellation, and tries to rebook Sam onto F56. **The write is rejected**: it was based on a read at version 3, but F56 is now at version 5. Nothing is written. The agent re-reads, finds no flight that still works for Sam, and asks the operator for help.
5. It rebooks Olivia onto F34. She was flying to Oakland, and a `point.distance` query finds San Francisco 17 km away.

Ask **Why?** on Olivia's rebooking and one graph traversal walks from the decision to the facts it was based on and the agents that reported them. That's evidence from two other agents the passenger agent never spoke to.

**Baseline mode** runs the same agents on the same feed with the same timing, with the version guard switched off. Sam gets booked onto a flight that no longer exists. The live console shows both runs: a swimlane per agent, the five story beats, the flight board with each flight's version, and the Why? trace. Its Story view names flights the way travellers do ("the 2:30 pm to Seattle"), and a Technical view shows the ids and versions.

### How we built it

- **Relate in directory mode**, served by one long-running `relate serve` process. The graph holds the world (airports with point locations, flights, aircraft rotations, crew, passengers) and the agents' shared memory (`Agent`, `Fact` and `Decision` nodes, linked by `POSTED`, `ABOUT`, `MADE` and `BASED_ON`). Provenance is part of the data model, so "why" is a single query.
- **The guard is in Cypher, not application code.** A store-wide counter and a `ctx_seq` on every flight version the data. Every write carries the version it read at, and the write's `MATCH` only succeeds if the flight hasn't changed since. The database is the referee.
- **A small FastAPI context service** owns the store and exposes five strict tools: three reads (`changes_since`, `get_context`, `run_query`) and two writes (`post_fact`, `record_decision`). Agents can only run named queries; they never write Cypher. The service also streams every event over SSE, serves the console, and exposes `/metrics`.
- **Relate does the reasoning work in the queries:** variable-length rotation paths for the cascade, duty arithmetic on temporals for the crew limit, `point.distance` on a point index for nearby airports, and provenance traversal for Why?.
- **Agents** use the OpenAI Responses API with strict function tools (rehearsed with `gpt-5-mini`). Each one polls `changes_since`, decides whether the change concerns it, and runs one model turn.
- **The console** is one static HTML file with no build step and no CDN.
- **Docker Compose** brings up Relate, the service and the three agents with one command. The Relate image pins v1.2.0 and verifies the binary's SHA-256. Every start serves a fresh copy of the seeded store, so every demo starts from the same point.

### Challenges we ran into

- **Making a rejection mean "stale" and nothing else.** In the first design, a bad passenger or fact id made the guarded write match zero rows *after* earlier statements had already run. The result looked like a stale write and left partial data behind. Now every id is validated under the write lock before any statement runs, so the guard can only fail on staleness.
- **Models will route around a guard if they can.** An agent can simply claim it read at version 999. The service records each agent's real last read and clamps the claimed version to it.
- **Resets.** After a reset the version counter goes back to 0, so a write still in flight from the previous run would have passed the guard. An epoch that increments on every reset fixes this.
- **Telling the story honestly.** The race between the crew and passenger agents is real but tight. A fixed, disclosed 10-second stagger makes the scene repeatable. The rejection itself is never faked. The README lists every knob under "Honest staging".
- **Packaging.** The Linux Relate binary needs glibc 2.39, which ruled out Debian bookworm. On amd64 it also needs an x86-64-v3 (AVX2) CPU.

### Accomplishments that we're proud of

- Rehearsed live with real models, with the guard in the Cypher (Dec 1 to Dec 8, `gpt-5-mini`). Shared mode: **15 of 15** valid runs fully clean (the stale write rejected, zero conflicting actions, Olivia rebooked, Why? citing the operator and the aircraft agent). Baseline: **9 of 9** runs with exactly one conflicting action. One void run, where the laptop slept, is excluded and reported.
- A rejected write leaves nothing in the store. The only trace is in the event stream and the counters, which is exactly what you want.
- 54 Python tests, including the full incident and its negative paths against a real `relate serve` with no API key, plus 79 console tests.
- Judges can open `examples/after-incident.rl`, a single-file snapshot of the graph after a clean run, without starting anything.

### What we learned

- A graph is a natural home for shared agent context. The world, the agents' claims and their provenance live in one model, and a multi-hop question like "why" is one query.
- Optimistic concurrency translates directly to agents. The useful unit isn't "the agent's memory", it's "the version I read".
- Put the guarantee in the data layer. Prompts make agents behave well most of the time; the database makes the bad write impossible.

### What's next

- Run the agents on separate machines against the same context service (no code changes needed).
- Ingest real schedules and airport data instead of the synthetic scenario.
- Tracing for every model turn, and an MCP front end so other agent frameworks can use the same five tools.

---

## Relate capabilities, third-party tools and AI use

**Relate capabilities used:** directory-mode store served by `relate serve`; the HTTP Query API (v2); Cypher with variable-length paths, temporal arithmetic, `point` values with a point index and `point.distance`; constraints; embedded mode (the `relate-db` Python package) to build the seed store; `relate clone` for the single-file snapshot.

**Third-party tools:** Python 3.12, FastAPI, uvicorn, httpx, prometheus_client, the OpenAI Python SDK, uv, pytest, Node.js (console tests), Docker and Docker Compose. The optional `obs` profile adds Prometheus, Grafana, Langfuse and the `langfuse` Python SDK.

**AI used at runtime:** the three agents are driven by OpenAI models through the Responses API (rehearsed with `gpt-5-mini`).

**AI used to build it:** this project was built with significant help from Claude Code (Anthropic). The AI assistant drafted the design document, wrote most of the code, tests, console UI, Docker setup and documentation, and helped draft this text. The architecture decisions, the scenario and the review of every change were mine.

**Data:** all people, flights and crews are synthetic. The five airports (ORD, DEN, SFO, OAK, SEA) use their real public coordinates.

**Timeline:** the project was started during the contest period (after Nov 11, 2026). No earlier code was reused.
