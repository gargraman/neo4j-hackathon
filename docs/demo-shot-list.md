# Ops Room demo video: shot list

Target: about 2:00. Two takes (shared, then baseline), plus a short Technical pass on the rejection, cut together. Voiceover is about 290 words, which at a calm pace fits the runtime.

The console has two views. **Story** (the default) is what a viewer who has never seen an ops desk reads: a narrator line says what just happened, and there are no ids. Flights are named the way travellers say them ("the 2:30 pm to Seattle"), and the flight board shows "2:30 pm" over a faint F56. **Technical** adds ids, graph versions, read chips and the guard clause. Record the main takes in Story and switch to Technical only for shot 9.

The two passengers are easy to remember: **Olivia** is flying to **Oakland**, **Sam** to **Seattle**.

## Before you record

| Check | Why |
|---|---|
| Laptop on power, lid open, `caffeinate -dims` running | Mac sleep caused every void rehearsal run |
| `docker compose up --build` already done, console open at `http://127.0.0.1:8000/` | No build or startup on camera |
| Chrome in full screen (Ctrl+Cmd+F) at 100% zoom, in a fresh profile (no extensions or bookmarks bar), dark theme. On a 16-inch MacBook Pro that gives a 1728×1117 page. Aim for a page at least 1100 px tall; zoom out to 90% if the screen is smaller. | The timeline needs the full height |
| One warm-up run, then **Start over** | The first model calls after startup are slower |
| Screen recorder: 1080p, 30 fps, cursor highlight on | The hover on the rejection card and the term tooltips are part of the story |
| Do not touch the **Relate's check** toggle mid-run | It is locked while a run is going anyway; the toggle applies to the next run |
| No agents or no API key? Use **Watch replay** instead | The console plays a recording of a real live run, always labelled **Replay of a recorded live run**. Keep that badge in frame and say it is a replay. |

A live shared run takes about 63 to 66 s of real time (measured over the Dec 1 runs, 62 to 69 s), and there are quiet gaps (about 17 s between the first delay and the knock-on delays) while the models think. **Jump-cut the gaps**, and put a small "sped up, model thinking time cut" caption on the first cut. Everything on screen is real; only waiting is removed. A replay has no gaps: step it with **Next**, or press **Autoplay** (space).

## Take 1: Relate's check on (shared context)

| # | Time | On screen / action | Voiceover |
|---|---|---|---|
| 1 | 0:00-0:10 | Console, empty state. Slow move from the title to the intro line: "When software agents share information, the dangerous mistake is acting on news that changed a second ago." | "When AI agents share live data, the dangerous bug isn't a wrong answer. It's a right answer built on data that changed a second ago." |
| 2 | 0:10-0:22 | Hover **Relate** in the header so its one-sentence explanation shows, then the four agent names in the timeline lane headers (Operator, Aircraft planner, Crew scheduler, Passenger desk). | "Three agents run an airline's disruption desk: aircraft, crew and passengers. They never message each other. The only thing they share is one versioned graph in Relate." |
| 3 | 0:22-0:32 | Click **Run it live**. The **Now:** line reads "The operator reports the 8:00 am to Denver is 90 min late, so later flights may be hit too." Beat 01 lights up. | "An operator delays the 8 am to Denver by ninety minutes. That's the only human input." |
| 4 | 0:32-0:42 | *(cut the gap)* The narrator line: "The plane on the 8:00 am to Denver flies the 11:15 am to San Francisco and the 2:30 pm to Seattle next. Both are late too." Beat 02 reads "The 11:15 am and the 2:30 pm late too"; both rows turn late on the flight board. | "The aircraft planner follows that plane's rotation and marks the next two flights late." |
| 5 | 0:42-0:54 | The narrator line: the crew scheduler cancels the 2:30 pm to Seattle because its crew can't legally fly it. Beat 03 reads "The 2:30 pm cancelled, the crew would work too long"; the 2:30 pm row is struck through on the board. | "The crew scheduler does the duty-time sum: crew C7 would work sixty minutes past its legal hours, so it cancels the 2:30 to Seattle." |
| 6 | 0:54-1:02 | Beat 05: the Passenger desk moves Olivia to the 11:15 am to San Francisco instead of Oakland. This is the first thing the desk does after the cancellation. | "The passenger desk looked at the flights before the cancellation. It moves Olivia onto a flight that still works." |
| 7 | 1:02-1:18 | The red card in the Passenger desk lane: "Blocked by Relate: this change was based on old information." The narrator line: "The passenger desk tries to put Sam on the 2:30 pm to Seattle, but that flight was cancelled after it last looked. Its information is out of date, so Relate refuses and nothing is saved." Hold for two seconds. Beat 04 reads **Old information blocked**. A later card says Sam needs a person's help. | "Then it tries to put Sam on the 2:30 to Seattle, which was cancelled after it last looked. Every write carries the version it read. The check is inside the write's own query, so the database refuses it. Nothing is saved. It looks again, finds no flight for Sam, and asks a person." |
| 8 | 1:18-1:30 | Click **Why?** on Olivia's rebooking. Story shows a short paragraph: it cites the operator's and the aircraft planner's reports, and says the desk never spoke to them. Both source cards light up. | "Ask why, and one graph traversal walks from the decision to the facts and the agents that reported them. Evidence from two agents the passenger desk never spoke to." |

Olivia's rebooking is D2 and Sam's refused write is D3 in the committed recordings, and Olivia's comes first; beat 05 and the Technical view show the actual id in a live run. For a clean pickup shot, open `http://127.0.0.1:8000/#why=D2` (use the id from beat 05).

## Technical pass on the rejection (about 15 s, optional)

| # | Time | On screen / action | Voiceover |
|---|---|---|---|
| 9 | 1:30-1:45 | Switch to **Technical** (header). Reads are chips placed at the graph version they saw: the `3 reads` chip (click it to list each read) sits just above the cancellation (D1), which is the version Sam's rebooking was based on. Scroll to the red rejection card: the **guard line** shows the real clause cut from the store's write query, with the numbers filled in, `5 <= 3`, false. The card is flagged "Rejected by Relate (nothing written)". | "Here is the same moment with the numbers. The 2:30 to Seattle is flight F56 here. The agent's read was at version three. F56 had moved to version five. The clause in the write's own Cypher evaluates to false, so no row matches and nothing is written." |

## Take 2: Relate's check off (baseline)

Record a full baseline run separately, or step the baseline replay with **Watch replay** then **Check off**. Use only its end state in the edit.

| # | Time | On screen / action | Voiceover |
|---|---|---|---|
| 10 | 1:45-1:55 | Click **Off** next to **Relate's check**, then **Run it live**. Cut to the end state: beat 04 is red (**Clash**), the card says Sam is booked onto a cancelled flight, **Clashes** reads 1. | "Same agents, same timing, check off. Sam is booked onto a flight that no longer exists." |
| 11 | 1:55-2:08 | Step the replay to its last step (or let a live run go quiet): the **What the shared graph changed** summary card appears. Rows that differ come first: Sam (asked a person for help, versus booked onto a cancelled flight, then passed to a person) and the changes based on old information (1 refused by Relate, nothing saved, versus 1 saved anyway). Olivia's row is the same either way: rebooked to San Francisco, 17 km from Oakland. End on the repo URL as a caption. | "Rehearsed live on Dec 1 with the check inside the database: five of five shared runs clean, four of four baseline runs with the clash. One `docker compose up`, and you can watch it with no key at all." |

## Bonus shots (cut if over time)

| Shot | What to show | Line |
|---|---|---|
| Graph tab | Click **Graph** next to **Timeline**. The nodes and relationships fill in as the agents write: Agent, Fact, Decision, Flight. The refused write is a faint dashed "refused" outline with a dashed link, not a node: nothing was added to the graph. | "This is the graph Relate actually stores. A refused write leaves no trace in it." |
| Grafana | With `docker compose --profile obs up --build`, open `http://127.0.0.1:3001`. Point at **Outdated writes blocked, by agent** (1 for the passenger desk) and **Conflicting actions, by mode** (0 in shared). | "Every run is measured. One outdated write blocked, zero conflicts." |
| Langfuse | Open `http://127.0.0.1:3000` (needs the two `LANGFUSE_INIT_PROJECT_*` lines uncommented in `.env`). Open the `turn:passenger` trace and the `record_decision` span whose output says `stale_write`. | "And here is the model's own turn, with the refused call inside it." |

## Shots to grab as stills (thumbnail, Devpost gallery)

1. Story view at the rejection step: the narrator line, the red card and the lit beats (this is `docs/img/console.png`).
2. The Why? panel with the two source cards highlighted.
3. Technical view with the `3 reads` chip above the cancellation and the guard line `5 <= 3`.
4. Baseline end state with the red **Clash** beat, and the summary card.
5. The Graph tab after a shared run.

## If something goes wrong on a take

| Symptom | Do |
|---|---|
| **Run it live** is greyed out | No agents are connected (no key, or they are still starting). Wait a few seconds, check `docker compose ps`, or use **Watch replay**. |
| No card after the first delay for more than 40 s | The laptop slept or the API stalled. **Start over** and run again. |
| Beat 04 never lights up in shared mode | The race went the other way (rare). Start over and re-run. Don't fake it. |
| Olivia's rebook missing | Re-run. In rehearsals this didn't happen after the prompt fixes, but the model is not deterministic. |
| "Context service unreachable" banner | `docker compose ps`; restart with `docker compose up -d`. |
