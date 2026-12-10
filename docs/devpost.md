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

I build with AI agents, and one bug kept bothering me. It isn't the agent that gets the answer wrong. It's the agent that gets the answer right, for a world that changed a second ago.

Databases solved this for people decades ago. It's called optimistic concurrency: you say which version you read, and your write only lands if nothing changed since. But almost every multi-agent demo I've seen skips it. Agents pass messages around or share a vector store, and nothing stops two of them acting on two different versions of reality.

So I wanted to build the demo I couldn't find. One where you can watch that failure happen, watch the database block it, and then ask the graph why each decision was made.

Airline disruptions felt perfect. Everyone has sprinted through a terminal for a connection they were about to miss. And the job splits naturally between specialists who all lean on the same facts while those facts keep changing.

### What it does

Ops Room is an airline's disruption desk staffed by three AI agents: **aircraft**, **crew** and **passenger**. They run as separate processes and never send each other a single message. All they share is one graph in Relate, reached through five tools.

One delay sets off the whole chain:

1. An operator delays F12, the 8:00 am to Denver, by 90 minutes. That's the only thing a human does.
2. The aircraft agent follows the plane's rotation with a variable-length path query. It delays the next two legs too: F34 (the 11:15 am to San Francisco) and F56.
3. The crew agent does the duty math. Crew C7 would end up 60 minutes over its limit, so it cancels F56 (the 2:30 pm to Seattle).
4. The passenger agent read the flights *before* that cancellation. It rebooks Olivia onto F34. She was headed to Oakland, and a `point.distance` query finds San Francisco just 17 km away.
5. This is the moment I built the project for. In the same turn, it tries to rebook Sam onto F56. **Relate rejects the write.** The agent read at version 3, and F56 is now at version 5. Nothing gets written. The agent re-reads, sees no flight that still works for Sam, and asks the operator for help.

My favourite part: click **Why?** on Olivia's rebooking. One graph traversal walks from the decision to the facts behind it, and on to the agents who reported them. The passenger agent never spoke to either of those agents, yet the evidence is right there in the graph.

Then flip on **baseline mode**. It's the same agents, same feed and same timing, with only the version guard switched off. This time Sam gets booked onto a flight that no longer exists. Seeing the two runs side by side is what made the idea click for me.

The live console shows it all: a swimlane per agent, the five story beats, a flight board with each flight's version, and the Why? trace. The Story view names flights the way travellers do ("the 2:30 pm to Seattle"). The Technical view shows the ids and versions.

### How we built it

- **Relate in directory mode, served by one long-running `relate serve`.** The graph holds two things at once. It holds the world: airports with point locations, flights, aircraft rotations, crew and passengers. It also holds the agents' shared memory: `Agent`, `Fact` and `Decision` nodes linked by `POSTED`, `ABOUT`, `MADE` and `BASED_ON`. Because provenance lives in the data model, "why" is just one query. That moment sold me on using a graph here.
- **The guard is in Cypher, not in Python.** A store-wide counter and a `ctx_seq` on every flight track versions. Every write carries the version it was based on, and the write's `MATCH` only succeeds if the flight hasn't changed since. I didn't want the app politely checking. I wanted the database to be the referee.
- **A small FastAPI context service** owns the store and exposes five strict tools: three reads (`changes_since`, `get_context`, `run_query`) and two writes (`post_fact`, `record_decision`). Agents can only run named queries, so they never write Cypher. The service also streams every event over SSE, serves the console and exposes `/metrics`.
- **Relate does the real reasoning inside the queries.** Variable-length paths drive the delay cascade, temporal arithmetic handles the crew duty limit, `point.distance` on a point index finds nearby airports, and a provenance traversal answers Why?. It was a lot of fun watching the queries do work I'd normally write in application code.
- **The agents** use the OpenAI Responses API with strict function tools. I rehearsed them with `gpt-5-mini`. Each one polls `changes_since`, decides whether a change concerns it, and runs one model turn.
- **The console** is one static page (HTML plus a few ES modules) with no build step and no CDN, so it works offline. A guided replay of two recorded live runs needs no API key, so anyone can watch the story.
- **Docker Compose** brings up Relate, the service and all three agents with one command. The Relate image pins v1.2.0 and checks the binary's SHA-256. Every start serves a fresh copy of the seeded store, so every demo begins from exactly the same point.
- **Observability is optional** (`docker compose --profile obs`). Prometheus and Grafana chart blocked writes and conflicting actions per mode. Langfuse traces every model turn, including the tool call the database refused.

### Challenges we ran into

- **A rejection had to mean "stale" and nothing else.** In my first design, a bad passenger or fact id could make the guarded write match zero rows *after* earlier statements had already run. That looked exactly like a stale write and left half-written data behind. Now every id is checked under the write lock before any statement runs, so the guard can only ever fail because of staleness.
- **Models will route around a guard if you let them.** Nothing stops an agent from claiming it read at version 999. So the service remembers each agent's real last read and clamps the claimed version to it.
- **Resets.** A reset puts the version counter back to 0, so a write still in flight from the last run could have slipped through. An epoch that goes up on every reset closed that gap.
- **Telling the story honestly.** The race between the crew and passenger agents is real, but it's tight. A fixed, disclosed 10-second stagger makes the scene repeatable. The rejection itself is never faked. The README lists every knob under "Honest staging".
- **Packaging.** The Linux Relate binary needs glibc 2.39, which ruled out Debian bookworm. On amd64 it also needs an x86-64-v3 (AVX2) CPU. I learned both of those the hard way.

### Accomplishments that we're proud of

I set out to prove one idea: **a shared, versioned graph can be the entire coordination layer for AI agents, with the database as the referee.** Here's what I can actually show.

- **Three agents coordinated with zero messages.** There's no message bus, no chat between agents and no orchestrator handing out tasks. The aircraft, crew and passenger agents only read and write one Relate graph. The cascade, the cancellation and both rebookings all came out of that shared context.
- **The graph is the agents' only memory.** Between turns an agent keeps two numbers: the last version it saw and the store epoch. Everything else it re-reads from Relate every turn. So no agent can drift into a private picture of the world. If it's not in the graph, the agent doesn't know it.
- **Relate itself refuses the stale write.** The version check is a `WHERE` clause inside the write's Cypher, and the service runs no check of its own first. When Sam's rebooking is refused, the rejection comes back tagged `enforced_by: "relate"`, and a test pins that down. That was the claim I most wanted to make honestly.
- **A controlled experiment, not a cherry-picked clip.** Same agents, same feed, same timing; only the guard flips. With real `gpt-5-mini` runs from Dec 1 to Dec 8, shared mode was fully clean in **15 of 15** valid runs: the stale write was rejected, there were zero conflicting actions, Olivia was rebooked, and Why? cited the operator and the aircraft agent. Baseline produced exactly one conflicting action in **9 of 9** runs. One void run, where my laptop went to sleep, is excluded and reported.
- **Shared context comes with provenance built in.** Every decision is linked in the graph to the facts it was based on, and every fact to the agent that posted it. So "why did you do that?" is one traversal, and the answer is evidence from agents the decider never spoke to.
- **A refused write leaves the graph untouched.** No half-applied rebooking, no orphan decision. The rejection only shows up in the event stream and the counters, so the shared context stays something every agent can trust.
- **I closed the ways around the guard.** A model can't claim a newer read than it made, because the service clamps the version to its real last read. A write from before a reset is refused by epoch. A bad id is rejected before anything runs, so a refusal always means stale. Each of these has its own test.
- **Relate does the domain reasoning, not just storage.** Rotation cascades, crew duty limits, nearby airports and Why? are all Cypher: variable-length paths, temporal arithmetic, `point.distance` on a point index, and provenance traversal.
- **Anyone can check it.** 56 Python tests run the full incident and its failure paths against a real `relate serve` with no API key, plus 79 console tests. `examples/after-incident.rl` is a single-file snapshot of the shared context after a clean run, so you can inspect every fact, decision and link without starting anything.

### What we learned

- **A graph is a natural home for shared agent context.** The world, the agents' claims and where those claims came from all live in one model. A multi-hop question like "why" becomes a single query.
- **Optimistic concurrency maps straight onto agents.** The useful unit isn't "the agent's memory". It's "the version I read".
- **Put the guarantee in the data layer.** Prompts make agents behave well most of the time. The database makes the bad write impossible.

### What's next

- Run the agents on separate machines against the same context service. No code changes needed.
- Swap the synthetic scenario for real schedules and airport data.
- Add an MCP front end, so agents from other frameworks can use the same five tools and the same guard.

---

## Relate capabilities, third-party tools and AI use

**Relate capabilities used:** a directory-mode store served by `relate serve`; the HTTP Query API (v2); Cypher with variable-length paths, temporal arithmetic, `point` values with a point index and `point.distance`; constraints; embedded mode (the `relate-db` Python package) to build the seed store; and `relate clone` for the single-file snapshot.

**Third-party tools:** Python 3.12, FastAPI, uvicorn, httpx, prometheus_client, the OpenAI Python SDK, uv, pytest, Node.js (console tests), Docker and Docker Compose. The optional `obs` profile adds Prometheus, Grafana, Langfuse and the `langfuse` Python SDK.

**AI used at runtime:** the three agents are driven by OpenAI models through the Responses API (rehearsed with `gpt-5-mini`).

**AI used to build it:** I built this project with a lot of help from Claude Code (Anthropic). It drafted the design document, wrote most of the code, tests, console UI, Docker setup and documentation, and helped draft this text. The architecture decisions, the scenario and the review of every change were mine.

**Data:** all people, flights and crews are synthetic. The five airports (ORD, DEN, SFO, OAK, SEA) use their real public coordinates.

**Timeline:** the project was started during the contest period (after Nov 11, 2026). No earlier code was reused.
