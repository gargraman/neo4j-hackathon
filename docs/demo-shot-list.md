# Ops Room demo video: shot list

Target: about 1:45. Two recorded takes (shared, then baseline), cut together. Voiceover is about 250 words, which at a calm pace fits the runtime.

## Before you record

| Check | Why |
|---|---|
| Laptop on power, lid open, `caffeinate -dims` running | Mac sleep caused every void rehearsal run |
| `docker compose up --build` already done, console open at `http://127.0.0.1:8000/` | No build or startup on camera |
| Chrome in full screen (Ctrl+Cmd+F) at 100% zoom, in a fresh profile (no extensions or bookmarks bar), dark theme. On a 16-inch MacBook Pro that gives a 1728×1117 page (checked: K1 to K7 fit with about 115 px to spare). Aim for a page at least 1100 px tall; zoom out to 90% if the screen is smaller. | The timeline needs the full height. A 1440×1100 page shows K1 through K7 without scrolling; at 900 px tall the first cards scroll off |
| One warm-up run, then **Reset** | The first model calls after startup are slower |
| Screen recorder: 1080p, 30 fps, cursor highlight on | The hover on the red card is part of the story |
| Do not touch the mode toggle mid-run | It is locked while a run is going anyway; the toggle applies to the next run |

A shared run takes about 85 s of real time, and there are quiet gaps (about 17 s between K1 and K2) while the models think. **Jump-cut the gaps**, and put a small "sped up, model thinking time cut" caption on the first cut. Everything on screen is real; only waiting is removed.

## Take 1: shared context (guard on)

| # | Time | On screen / action | Voiceover |
|---|---|---|---|
| 1 | 0:00–0:10 | Console, empty state. Slow move from the title to the four lane headers. | "When AI agents share live data, the dangerous bug isn't a wrong answer. It's a right answer built on data that changed a second ago." |
| 2 | 0:10–0:22 | Hover the lane headers, then the flight board. | "Three agents run an airline's disruption desk: aircraft, crew and passengers. They never message each other. The only thing they share is one versioned graph in Relate." |
| 3 | 0:22–0:32 | Click **Run scenario**. K1 lands in the operator lane, beat 01 lights up, F12 shows +90. | "An operator delays flight F12 by ninety minutes. That's the only human input." |
| 4 | 0:32–0:42 | *(cut the gap)* K2 and K3 land in the aircraft lane, beat 02, F34 and F56 delayed. | "The aircraft agent follows that plane's rotation with a path query and delays the next two legs." |
| 5 | 0:42–0:54 | K4 and D1 land in the crew lane, beat 03. F56 row is struck through, `ver` jumps to 5. | "The crew agent does the duty-time arithmetic: crew C7 would go sixty minutes over its limit, so it cancels F56. That flight is now at version five." |
| 6 | 0:54–1:10 | The red **Rejected: stale write** card in the passenger lane. Hover the **D1 (crew)** link so the D1 card lights up. Hold for two seconds. | "But the passenger agent read the flights at version three, before the cancellation, and tried to rebook Sam onto F56. The write carries the version it read. The guard is inside the write's own Cypher, so the database rejects it. Nothing is written." |
| 7 | 1:10–1:16 | K7 (note to operator) and D2 (Priya to F34) are visible, beats 04 and 05 lit. | "The agent re-reads, finds no flight that still works for Sam, asks a human, and rebooks Priya onto a flight that still works." |
| 8 | 1:16–1:28 | Click **Why?** on Priya's rebooking. The trace shows K1 (operator) and K2 (aircraft); both cards light up; the Cypher box is visible. | "Ask why, and one graph traversal walks from the decision to the facts and the agents that reported them. Evidence from two other agents the passenger agent never spoke to." |

Priya's decision is usually `D2`; beat 05 in the story strip shows the actual id. For a clean pickup shot, open `http://127.0.0.1:8000/#why=D2` (use the id from beat 05).

## Take 2: baseline (guard off)

Record a full baseline run separately. Use only its end state in the edit.

| # | Time | On screen / action | Voiceover |
|---|---|---|---|
| 9 | 1:28–1:40 | Click **Baseline**, then **Run scenario**. Cut straight to the end state: beat 04 is red ("Conflict"), the red **Conflict** card says "F56 was already cancelled at seq 5 by D1 (crew)", Conflicts = 1. | "Same agents, same timing, guard off. Sam is booked onto a flight that no longer exists." |
| 10 | 1:40–1:50 | Optional split screen: shared end state (Stale blocked 1, Conflicts 0) next to baseline (Conflicts 1). End on the repo URL as a caption. | "Rehearsed live: seven of seven shared runs clean, ten of ten baseline runs with the conflict. One `docker compose up` and an OpenAI key, and it's yours to run." |

## Shots to grab as stills (thumbnail, Devpost gallery)

1. Shared end state with the red rejection card and all five beats lit.
2. The Why? panel with K1 and K2 highlighted in the timeline.
3. Baseline end state with the red Conflict beat.

## If something goes wrong on a take

| Symptom | Do |
|---|---|
| No card after K1 for more than 40 s | The laptop slept or the API stalled. **Reset** and run again. |
| Beat 04 never lights up in shared mode | The race went the other way (rare). Reset and re-run. Don't fake it. |
| Priya's rebook missing | Re-run. In rehearsals this didn't happen after the prompt fixes, but the model is not deterministic. |
| "Context service unreachable" banner | `docker compose ps`; restart with `docker compose up -d`. |
