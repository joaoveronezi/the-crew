# The Crew City

The dashboard's main view is a small isometric pixel-art town. Every agent of a run is a character, and every
character's place and activity comes from the run's real state: its `events.jsonl`, the drivers' status files and the
contracts. You can tell what the crew is doing by watching it; click anything for the technical details.

![The Crew City during the demo run](city/city.png)

```sh
node .claude/skills/crew/dashboard.mjs        # then open http://127.0.0.1:4777
```

| URL | what it shows |
| --- | --- |
| `/` | the city, following the most recent run (pick another in the top bar) |
| `/?run=<run-id>` | the city for one run |
| `/?replay=<run-id>` | a recorded run, replayed from its `events.jsonl` with play, pause, seek and speed |
| `/?demo` | the bundled example run, replayed. Costs nothing, needs no run |
| `/chat` | the chat view: every run a thread, every task a conversation |

The page is read-only. Clicking inspects; nothing on it can change a run, start a process or reach the agents.

## Reading the city

| place | what happens there |
| --- | --- |
| **The Crew HQ** | the boss (your session): planning, replans at the drafting table, merge decisions at the desk. A beacon on the roof means someone must decide: amber for the boss, red for you |
| **Coordination Office (OPS)** | an orchestrator per batch. Drivers queue here for a free slot, and come here with environment problems, where the triage mechanic works |
| **Coding Studio** | coders at their desks. A coder types only while its `claude -p` call is running |
| **Checks Factory** | the driver runs the contract's checks and gates on a machine; the package rides the belt and the chimney smokes. Checks are machines, not agents: they are scripts with exit codes |
| **Review Office** | reviewers read the diff and stamp the package: green ✓ approve, red ✗ changes |
| **Git & Ship** | syncing with the base branch, pushes, PRs and CI; delivered packages pile up here only after `merged` |
| **Fountain Plaza** | drivers of tasks waiting for a dependency to be merged sit on the benches with a clock |
| **Café** | agents with nothing to do right now: their change is with someone else. Resting, not stopped |
| **Park** | the crews of finished tasks (the six most recent; older crews go home) |

Every task has a **driver**, a courier in a cap with the task's tag under its feet, carrying the task's **package**:
plain while in progress, red-stamped after failed checks or a rejected review, green-stamped once approved, purple
and sealed when a GitHub PR waits for your merge. Speech bubbles are short fixed phrases chosen by event type
("Tests passed!", "Needs changes (2).", "Boss, we have a problem."); the original messages stay in the activity
panel. No model is ever called to make the city talk.

## How events become behavior

```text
events.jsonl, drivers/*.json, contracts/      (written by the crew; unchanged)
        │  dashboard.mjs snapshot(), every second over SSE; /replay sends the whole run once
        ▼
model.mjs      one stage per task (status events win; between them the driver's phase), run status, alerts
        ▼
behavior.mjs   who exists (cast), where each should be and what it does (intents), reactions to new events (moments)
        ▼
sim.mjs        spots, A* paths, walking, interruptions, animation choice — presentation only
        ▼
render.mjs     canvas: ground, depth-sorted sprites, overlays; camera and hit tests      app.mjs: panels, inspector, input
```

The crew never waits for the city, and the city never writes anything. If an agent has moved on while its character
is still walking, the character turns around from where it is. A burst of events replaces the pending reaction instead
of queuing it, and a reload or reconnect places everyone directly where they are now instead of replaying history.

| task stage | from | driver | coder / reviewer |
| --- | --- | --- | --- |
| waiting for dependencies | not started, a `depends_on` not merged | plaza bench, clock | — |
| queued | not started, or `retry`/`replanned` waiting for a slot | OPS queue | café |
| preparing / coding | phase `prepare` / `code` | at the studio, package on the coder's desk | coder at a desk, typing while its call runs |
| checking | phase `verify` | at a check machine | café |
| reviewing | phase `review` | at the review office, package on the reviewer's desk | reviewer at a desk |
| syncing, publishing, CI | phase `sync`, `publish`, `ci` | Git & Ship counter | café |
| reporting / ready to merge | phase `handoff` / `ready_to_merge` | HQ, package on the boss's desk | café |
| PR awaits your merge | `ready_to_merge` with github delivery | Git & Ship, sealed package in the outbox | café |
| needs a new plan / escalated | `needs_replan` / `escalate` | runs to HQ; the boss goes to the drafting table | café |
| environment problem | `help` | OPS, with the triage mechanic | café |
| blocked / abandoned | `blocked` / `abandoned` | café | café |
| merged | `merged`, `needs_human` | celebrates, then the park | park |
| paused | a started task whose driver isn't running | asleep where it was | asleep at its desk |

A driver whose heartbeat is older than five minutes gets a `?`: the orchestrator treats it as hung too. When the
dashboard stops answering, the city turns grey, freezes, and says it is showing the last known state.

Replay works on any recorded run. Its phases between events are inferred from the driver loop's fixed order (a short
`prepare` after a first launch, `sync` briefly after an approval), because the status files only hold the last phase.

## Interface

- **Top bar**: run status, tasks merged, tasks in progress, live agents (orchestrators, drivers and running coder or
  reviewer calls), elapsed time, cost, the City/Chat switch and settings (all names, task tags, reduced motion,
  replay, demo).
- **Sidebar** (collapsible): run and batches, progress, decisions waiting on the boss or you, tasks, crew.
- **Inspector**: click a character (role, task, stage, time in it, round, model, live call, recent messages,
  findings, follow), a building or place (its stage, tasks there and queued for it, failures, who is there), or a
  task (dependencies, reviews, last checks, contract, delivery, history, its crew, highlighted in the city).
- **Activity** (collapsible): every event with the agent's own text, filtered by task, agent and kind.
- **Camera**: drag or arrow keys to pan, wheel, pinch or +/− to zoom, ⌂ to see everything, ⤢ to hide the panels.

`prefers-reduced-motion` (or the setting) places characters instead of walking them and stops the idle animations.

## Performance

Measured in headless Chrome on an Apple-silicon Mac, 1440×900, with the GPU enabled, on the demo:

| | main thread busy | JS per frame (median / p95) |
| --- | --- | --- |
| every character walking (replay at 8×) | ~14% | 0.8 / 1.3 ms |
| nothing walking | ~2.5% | 1.1 / 2.9 ms |
| tab hidden | 0 (the loop stops) | — |

It draws at full frame rate only while something moves, and at 8 frames per second otherwise. Sprites are drawn once
at load into per-character sprite sheets; the ground is one image. JS heap stays under 5 MB. Without a GPU (software
rasterizing, as in `--disable-gpu`), the walking case costs about 25% at 1× and 43% at 2× pixel density.

## Assets

All art is original and drawn as code in [`skill/city/art.mjs`](../skill/city/art.mjs): a pixel painter with an exact
2:1 isometric projection, a 5×7 sign font, and a character builder that combines a role's clothes and accessory
(the boss's fedora, the orchestrator's headset, the driver's cap, the coder's headphones, the reviewer's glasses, the
mechanic's hard hat) with a skin, hair and palette chosen from the character's id. Nothing is downloaded and no
image service is used; the art ships under the project's MIT license. `node scripts/city-art.mjs` exports the same
sprites as PNG sheets to [`docs/city/assets`](city/assets) for review.

## Development

- `skill/city/demo/` is a recorded run in the crew's own format (contracts, a batch, `events.jsonl`), and the demo
  replays it like any run. Its events are checked against the state machine by the tests.
- `npm test` runs the city's unit tests (`test/city.test.mjs`) and, when Chrome is installed, the browser tests
  (`test/city.browser.test.mjs`): the demo's clicks and filters, a phone-sized screen, live updates from a run
  directory, a refresh, and a lost and restored connection.
- `?bench` logs frame costs to the console.

## Limits

- The city shows what the run's files say, polled every second; anything faster than that is merged.
- Replay infers the phase between events, so a replay can't show how long setup or a sync really took.
- A coder's or reviewer's "typing" follows whether its `claude -p` call is alive, not what it is writing; the live
  call's last tool use is in the inspector.
- The town has fixed workstations (5 coder desks, 5 reviewer desks, 6 check machines). More concurrent agents stand
  nearby instead, and the building badges count them.
- The art is programmer art held to a consistent style, not the work of a pixel artist.
