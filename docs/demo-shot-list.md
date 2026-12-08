# Ops Room demo video: shot list

**Target: 1:55** (the rules allow 1 to 2 minutes). One shared take, a short Technical and Graph pass, and the end state of a baseline take, cut together. Voiceover is about 280 words at a calm pace.

**The story in one line:** three agents share one graph and never message each other. One acts on old information, and Relate refuses the write. With the check off, the same mistake gets saved.

**Names to remember:** **Olivia** flies to **Oakland**, **Sam** to **Seattle**. The console's **Story** view (the default) names flights the way travellers do, "the 2:30 pm to Seattle". **Technical** shows the ids (F56), versions and the guard. Record in Story; switch to Technical only for shot 9.

## What the judges should see

| Feature | Shot |
|---|---|
| Three separate agents, coordinating only through one Relate graph | 2 |
| Multi-hop Cypher doing the reasoning: rotation path, duty arithmetic, `point.distance` | 4, 5, 6 |
| The stale-write guard: the database refuses a write based on old information | 7 |
| Provenance: **Why?** walks from a decision to the facts and the agents behind them | 8 |
| The guard is a clause in the write's own Cypher, with the real numbers | 9 |
| The graph Relate stores; a refused write leaves no trace | 10 |
| A/B proof: same agents with the check off, and the clash gets saved | 11 |
| One command to run, and a replay that needs no API key | 12 |

## Before you record

| Check | Why |
|---|---|
| Laptop on power, lid open, `caffeinate -dims` running | Every void rehearsal run was the Mac sleeping |
| `docker compose up --build` done, console open at `http://127.0.0.1:8100/` | No startup on camera |
| Chrome full screen (Ctrl+Cmd+F), 100% zoom, fresh profile, dark theme. The page should be at least 1100 px tall (1728×1117 on a 16-inch MacBook Pro); zoom to 90% on a smaller screen | The timeline needs the height |
| One warm-up run, then **Start over** | The first model calls after startup are slow |
| Recorder at 1080p, 30 fps, cursor highlight on | Hovers and clicks are part of the story |
| No API key? Use **Watch replay** | It plays a real recorded run, labelled **Replay of a recorded live run**. Keep the label in frame and say it is a replay |

A live run takes about 60 to 90 s, with quiet gaps while the models think. **Jump-cut the gaps** and caption the first cut "sped up, model thinking time cut". Everything on screen is real; only waiting is removed. A replay has no gaps: step with **Next** or press space for **Autoplay**.

## Take 1: Relate's check on (shared)

| # | Time | On screen | Voiceover |
|---|---|---|---|
| 1 | 0:00-0:08 | Empty console. Hold on the intro line: "When software agents share information, the dangerous mistake is acting on news that changed a second ago." | "When AI agents share live data, the dangerous bug isn't a wrong answer. It's a right answer built on stale data." |
| 2 | 0:08-0:17 | Hover **Relate** in the header to show its tooltip, then pan across the four lanes: Operator, Aircraft planner, Crew scheduler, Passenger desk. | "Three agents run an airline's disruption desk. They never message each other. All they share is one versioned graph in Relate." |
| 3 | 0:17-0:24 | Click **Run it live**. The **Now:** line: "The operator reports the 8:00 am to Denver is 90 min late, so later flights may be hit too." Beat 01 lights. | "An operator delays the 8 am to Denver by ninety minutes. That's the only human input." |
| 4 | 0:24-0:32 | *(cut the gap)* Beat 02, "The 11:15 am and the 2:30 pm late too". Both rows turn late on the flight board. | "The aircraft planner follows the plane's rotation, a variable-length path in the graph, and marks the next two flights late." |
| 5 | 0:32-0:41 | Beat 03, "The 2:30 pm cancelled, the crew would work too long". That row is struck through. | "The crew scheduler does the duty-time arithmetic in Cypher: the crew would run sixty minutes over, so it cancels the 2:30 to Seattle." |
| 6 | 0:41-0:48 | Beat 05: the Passenger desk moves Olivia to the 11:15 am to San Francisco instead of Oakland. | "The passenger desk moves Olivia to San Francisco. A `point.distance` query finds it seventeen kilometres from Oakland." |
| 7 | 0:48-1:03 | **The key shot.** The red card in the Passenger desk lane: "Blocked by Relate: this change was based on old information." Hold two seconds. Beat 04 reads **Old information blocked**. A later card says Sam needs a person's help. | "Then it tries to put Sam on the 2:30 to Seattle, cancelled after it last looked. The write carries the version it read, so Relate refuses it. Nothing is saved. The agent re-checks and asks a person." |
| 8 | 1:03-1:13 | Click **Why?** on Olivia's rebooking. The panel cites the operator's and the aircraft planner's reports; both source cards light up. | "Ask why, and one graph traversal walks from the decision to its evidence: reports from two agents the passenger desk never spoke to." |

## Technical and Graph pass

| # | Time | On screen | Voiceover |
|---|---|---|---|
| 9 | 1:13-1:26 | Switch to **Technical**. Scroll to the red card: the guard line shows the clause cut from the real write query, with the numbers filled in, `5 <= 3`, false. The card says "Rejected by Relate (nothing written)". | "Same moment, with numbers. The agent read F56 at version three; it was already at five. The check is a clause in the write's own Cypher. False, so nothing is written." |
| 10 | 1:26-1:35 | Click **Graph** next to **Timeline**. Agent, Fact, Decision and Flight nodes and their links. The refused write is a faint dashed outline, not a node. | "This is the graph Relate stores: who reported what, and which decision rests on which fact. The refused write left no trace." |

## Take 2: Relate's check off (baseline)

Record a baseline run separately (click **Off** next to **Relate's check**, then **Run it live**), or step the baseline replay. Use only its end state.

| # | Time | On screen | Voiceover |
|---|---|---|---|
| 11 | 1:35-1:46 | Beat 04 is red, **Clash**; the card says Sam is booked onto a cancelled flight; **Clashes** reads 1. Step to the end: the **What the shared graph changed** card puts Sam's two outcomes side by side. | "Same agents, same timing, check off. Sam is booked onto a flight that no longer exists. The only difference is the check inside the database." |
| 12 | 1:46-1:55 | Caption with the repo URL and `docker compose up`. | "One command runs it; the replay needs no key. Rehearsed live: fifteen of fifteen shared runs clean, nine of nine baseline clashes." |

Olivia's rebooking is D2 and Sam's refused write is D3 in the recordings; in a live run, beat 05 shows the actual id. For a pickup shot of shot 8, open `http://127.0.0.1:8100/#why=D2`.

## Optional extras (only if under time, or for the Devpost gallery)

Both need `docker compose --profile obs up --build`.

| Shot | What to show | Line |
|---|---|---|
| Grafana, `http://127.0.0.1:3001` | **Outdated writes blocked**: the passenger line (green) steps 0 to 1. **Conflicting actions**: shared (green) stays 0; after a baseline run, baseline (red) steps to 1. | "Every run is measured: one outdated write blocked, zero clashes." |
| Langfuse, `http://127.0.0.1:3000` (log in `demo@opsroom.local` / `opsroom-demo`) | The `turn:passenger` trace and its red `tool:record_decision` span whose output says `stale_write` with `"enforced_by": "relate"`. Needs the two `LANGFUSE_INIT_PROJECT_*` lines in `.env`. | "And here is the model's own turn, with the refused call inside it." |

For a clean Grafana chart: `docker compose restart context` (zeroes the counters), wait 5 minutes with the lid open, set Grafana to **Last 5 minutes**, then run. If port 3000 is taken, set `LANGFUSE_PORT` in `.env` (e.g. 3100) and use that port.

## Stills for the thumbnail and Devpost gallery

1. Story view at the refusal: narrator line, red card, lit beats (this is `docs/img/console.png`).
2. The Why? panel with both source cards lit.
3. Technical view with the guard line `5 <= 3`.
4. The Graph tab after a shared run.
5. Baseline end state: red **Clash** beat and the summary card.

## If a take goes wrong

| Symptom | Do |
|---|---|
| **Run it live** is greyed out | No agents connected (no key, or still starting). Check `docker compose ps`, or use **Watch replay** |
| Nothing after the first delay for 40 s | The laptop slept or the API stalled. **Start over** |
| Beat 04 never lights in shared mode | The race went the other way (rare). Start over. Don't fake it |
| Olivia's rebooking missing | Re-run; the model is not deterministic |
| "Context service unreachable" banner | `docker compose up -d` |
