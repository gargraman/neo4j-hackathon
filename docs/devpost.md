# Devpost submission text

Paste each section into the matching Devpost field.

---

## Project name

Ops Room

## Elevator pitch (200 characters max)

Three AI agents run an airline's delay desk through one shared Relate graph. They never talk. When one acts on stale data, the database itself says no.

## Links ("Try it out")

- Repository: https://github.com/gargraman/neo4j-hackathon
- Demo video: TODO (YouTube or Vimeo, public or unlisted, 1 to 2 minutes, viewable without login)

## Built with (tags)

relate, neo4j, cypher, python, fastapi, openai, docker, server-sent-events, javascript, prometheus, grafana, langfuse

---

## About the project

### Inspiration

I build with AI agents, and one bug kept bothering me: an agent that's right about a world that changed a second ago. Databases solved this for people long ago with optimistic concurrency, yet most multi-agent demos skip it. Agents pass messages or share a vector store, and nothing stops two of them acting on different versions of reality.

I wanted a demo where you watch that failure happen, watch the database block it, and then ask the graph why each decision was made. Airline disruptions fit perfectly: everyone has chased a tight connection, and the work splits across specialists who depend on the same changing facts.

### What it does

Three AI agents, **aircraft**, **crew** and **passenger**, run an airline's disruption desk. They are separate processes that never message each other. All they share is one Relate graph, reached through five tools.

1. An operator delays F12, the 8:00 am to Denver, by 90 minutes. That's the only human input.
2. The aircraft agent follows the plane's rotation and delays the next two legs, F34 (11:15 am to San Francisco) and F56.
3. The crew agent finds crew C7 would go 60 minutes over its duty limit, so it cancels F56 (2:30 pm to Seattle).
4. The passenger agent, working from a read taken *before* that cancellation, rebooks Olivia onto F34. She was going to Oakland; a `point.distance` query finds San Francisco 17 km away.
5. In the same turn it tries to rebook Sam onto F56. **Relate rejects the write**: it was based on version 3, and F56 is now at version 5. Nothing is written. The agent re-reads, finds no option for Sam, and escalates to the operator.

Click **Why?** on Olivia's rebooking and one traversal walks from the decision to its facts and the agents who posted them. **Baseline mode** runs the same agents, feed and timing with only the version guard off, and Sam gets booked onto a cancelled flight. The live console shows both: a swimlane per agent, the story beats, a versioned flight board and the Why? trace, in a traveller-friendly Story view or a Technical view with ids and versions.

### How we built it

- **Relate in directory mode**, behind one long-running `relate serve`. One graph holds the world (airports with point locations, flights, rotations, crew, passengers) and the agents' shared memory (`Agent`, `Fact` and `Decision` nodes linked by `POSTED`, `ABOUT`, `MADE`, `BASED_ON`).
- **The guard is in Cypher.** A store-wide counter and a `ctx_seq` per flight version the data. Each write carries the version it read, and its `MATCH` only succeeds if the flight hasn't changed since. The database is the referee.
- **Queries do the reasoning:** variable-length paths for the cascade, temporal arithmetic for duty limits, `point.distance` on a point index for nearby airports, and a provenance traversal for Why?.
- **A FastAPI context service** owns the store and exposes five strict tools: `changes_since`, `get_context`, `run_query` (named queries only, so agents never write Cypher), `post_fact` and `record_decision`. It also streams events over SSE, serves the console and exposes `/metrics`.
- **Agents** use the OpenAI Responses API with strict function tools (rehearsed with `gpt-5-mini`). Each polls for changes, decides if one concerns it, and runs one model turn.
- **The console** is a static page with no build step and no CDN. It works offline, and a replay of two recorded live runs needs no API key.
- **Docker Compose** starts everything with one command, pins Relate v1.2.0 with a SHA-256 check, and serves a fresh copy of the seed store on every start. An optional `obs` profile adds Prometheus, Grafana and Langfuse.

### Challenges we ran into

- **A rejection had to mean "stale" and nothing else.** Bad ids once made guarded writes fail after earlier statements had run, leaving partial data. Now every id is validated under the write lock first.
- **Models route around guards.** An agent could claim it read version 999, so the service clamps the claim to its real last read.
- **Resets.** The counter restarts at 0, so a write left over from the previous run could slip through. An epoch per reset closes that.
- **Honest staging.** The crew/passenger race is real but tight, so a disclosed 10-second stagger makes it repeatable. The rejection is never faked; the README lists every knob.
- **Packaging.** The Linux Relate binary needs glibc 2.39 (no Debian bookworm) and, on amd64, an AVX2 CPU.

### Accomplishments that we're proud of

I set out to prove that **a shared, versioned graph can be the entire coordination layer for AI agents, with the database as the referee.**

- **Zero messages, one graph.** No bus, no orchestrator. Agents keep only the last version they saw and the epoch, and re-read everything else from Relate each turn.
- **Relate itself refuses the stale write.** The check is a `WHERE` clause in the write, with no Python pre-check. Rejections come back tagged `enforced_by: "relate"`, and a test pins that down.
- **A controlled experiment.** Only the guard differs between modes. Live `gpt-5-mini` runs, Dec 1 to Dec 8: shared mode was fully clean in **15 of 15** valid runs (stale write rejected, zero conflicts, Olivia rebooked, Why? citing the operator and the aircraft agent). Baseline had exactly one conflicting action in **9 of 9**. One void run, where the laptop slept, is excluded and reported.
- **Trustworthy shared context.** A refused write leaves the graph untouched, and every decision links back to its facts and their authors. The guard's loopholes (inflated versions, pre-reset writes, bad ids) are each closed and tested.
- **Anyone can check it.** 56 Python tests against a real `relate serve` with no API key, 79 console tests, and `examples/after-incident.rl`, a single-file snapshot of the graph after a clean run.

### What we learned

- A graph is a natural home for shared agent context: the world, the claims and their provenance live together, so "why" is one query.
- Optimistic concurrency maps straight onto agents. The useful unit isn't "the agent's memory", it's "the version I read".
- Prompts make agents behave most of the time. The database makes the bad write impossible.

### What's next

- Agents on separate machines against the same context service (no code changes).
- Real schedules and airport data.
- An MCP front end so other agent frameworks can use the same five tools and guard.

---

## Relate capabilities, third-party tools and AI use

**Relate capabilities used:** directory-mode store served by `relate serve`; the HTTP Query API (v2); Cypher with variable-length paths, temporal arithmetic, `point` values with a point index and `point.distance`; constraints; embedded mode (`relate-db` Python package) to build the seed store; `relate clone` for the single-file snapshot.

**Third-party tools:** Python 3.12, FastAPI, uvicorn, httpx, prometheus_client, the OpenAI Python SDK, uv, pytest, Node.js (console tests), Docker and Docker Compose. The optional `obs` profile adds Prometheus, Grafana, Langfuse and the `langfuse` Python SDK.

**AI used at runtime:** the three agents are driven by OpenAI models through the Responses API (rehearsed with `gpt-5-mini`).

**AI used to build it:** I built this with a lot of help from Claude Code (Anthropic). It drafted the design document, wrote most of the code, tests, console UI, Docker setup and documentation, and helped draft this text. The architecture decisions, the scenario and the review of every change were mine.

**Data:** all people, flights and crews are synthetic. The five airports (ORD, DEN, SFO, OAK, SEA) use their real public coordinates.

**Timeline:** started during the contest period (after Nov 11, 2026). No earlier code was reused.
