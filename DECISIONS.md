# Decisions

Generated from the decision log of the plan's brainstorm when a plan lands; edit the decisions in the brainstorm, not here.

## Stores live in ~/.pi/memory_store, one per repository (decision-1)

Per machine, not committed; only rendered views go into the repository.

From: question-1, idea-1

## Rendered on every merge to main by the factory and by /repomix (decision-2)

The factory renders the committable view at each merge to main; /repomix renders too and injects the module map programmatically (not agent output). The /repomix agent reads the repomix output and cross-checks the map for concise, relevant, current content.

From: question-2, idea-1

## repo-map is its own small repository, a plugin of memory-store built on its log primitive (decision-3)

Little code: tree, descriptions, facts, staleness, render.

From: question-4, idea-1

## architecture.md stays a pure /repomix output, not part of the repo-map (decision-4)



From: question-6, idea-1

## Today's stores move with a one-time migration script (decision-5)

Run by the supervisor at deploy, then deleted.

From: question-7, idea-1

## Agents stop reading .docs/; the memory store is the source of truth (decision-6)

Whatever agents write in the repo-map may also be rendered to .docs/<name>.md for humans.

From: idea-1

## Stale module-map parts are refreshed by /repomix and by scouts (decision-7)

repo-map computes the stale entries; /repomix refreshes all of them; between runs scouts get the stale lines of their area to update.

From: question-5, idea-1

## memory-store becomes a TypeScript (Bun) package that absorbs the record/log primitive, schemas and renderers (decision-8)

The factory's records.ts, field schemas and jsonl-to-markdown rendering move into memory-store; the factory and repo-map call it as a library. Plugins (repo-map, factory logs) declare their schemas and renderers there.

From: question-8, question-3, idea-1

## The repo-map's subjects are free, with three fixed rules (decision-9)

One subject per file; every claim cites file:line; every file has a one-line subject for the index. The module map is the only fixed part.

From: question-9, idea-1

## The planner names every reading list; map files are ordered oldest change first (decision-10)

Every path except the fast lane goes through the planner; the architect does not always run. Planner names an orchestrator's map files, the orchestrator a coder's. In every context, map files are ordered by last change, oldest first, so the cached prefix survives.

From: question-10, idea-1

## Module map: stored as one log entry per path, rendered as an indented tree with one line per entry (decision-11)

Stored: {path, line, stamp} per described path in a jsonl log (agent-friendly: one entry is one write, diffable, stale per entry). The tree is computed from git ls-files at render. Rendered to the same markdown for agents and humans: indented list, folders with trailing '/', '— description' after each name, no box-drawing characters (they cost tokens), ★ for entry points, generated/vendored folders and test folders collapsed to one line. Undescribed paths render with '— ?' so the gap is visible.

From: idea-1

## New repositories ~/git/memory-store and ~/git/repo-map (TypeScript, Bun), registered with the factory (decision-12)



From: question-11, idea-1

## memory-store drops its MCP server: CLI plus library (decision-13)

Pi tools come from the plugins.

From: question-12, idea-1

## The module map describes every path that is not gitignored (decision-14)

Every folder and every file from git ls-files, no collapsing; this replaces the collapsing in decision-11.

From: question-13, idea-1

## The module map takes an optional exclude list beside .gitignore (decision-15)

Three layers: .git/ is always excluded (hardcoded); .gitignore is respected; an optional .repomapignore in the repository root (gitignore syntax, e.g. assets/**, *.lock) leaves out further tracked paths. Excluded paths are neither described nor reported stale. Without .repomapignore: every tracked path. Extends decision-14.

From: idea-1

## Entities relate to each other generically; the view renders the roots as cards with their related entities layered inside (decision-16)

Any record (idea, question, decision, plan, specification) and factory entity (plan, wave, task) may name the entities it comes from; that is the only link kind. Roots are entities nothing points above: usually ideas, but any entity can be a root and there can be many. No fixed hierarchy is handcrafted; a question raised by a decision is simply a question that names that decision.

From: question-14, idea-2, idea-5

## Factory work starts from the brainstorm: the supervisor writes plan and specifications, the owner approves, brainstorm.flush writes the plan file (decision-17)

brainstorm.flush already writes the plan file (plans.write) from the approved specifications. The supervisor never calls plans.write directly for brainstorm work. Each goal written by flush carries the ideas of its specification, so the tree shows the plan's waves and tasks under those ideas. A plan spanning several repositories is one brainstorm plan flushed per repository.

From: question-15, idea-2

## Every agent's context is traceable and visualized (decision-18)

Per agent: its exact first context (system prompt, first message, the files they name) shown as its parts in order with their size in tokens and which part was cached, so inefficiencies stand out; per repository the rendered .docs/. Opened from the tree and the agents table.

From: question-16, idea-2

## The tree replaces the grouped lists (decision-19)

Cards layered by relation, roots at the top; open questions marked, with a filter 'open only'. The exact rendering stays open and is easy to change.

From: question-17, idea-2, idea-5

## One action table in the factory code is the single source of action texts (decision-20)

The schema, a help action and the README reference are generated from it; whatever is easiest to keep in sync.

From: question-18, idea-3

## Each role gets exactly the tools and actions it needs, declared in one place (decision-21)

Agents' own tools get the same slimming. Per role one declaration of its tools and factory actions, next to the role's context declaration in src/context-launcher.ts.

From: question-19, idea-3

## Every failed tool call is logged deterministically and shown in plans.report (decision-22)

Per call: role, agent, tool, action, error. The retro reads them; no separate before/after study.

From: question-20, idea-3

## The fast lane merges through the merge queue with gates (decision-23)

Parallel fast-lane tasks build freely; at the end each rebases on the current target and runs the repository's gates on exactly that tree before the target fast-forwards; red goes back to its coder. No review, no orchestrator. Optional hint when a running fast-lane task touches the same files.

From: idea-8

## The planner is dropped (decision-24)

The brainstorm turns the owner's ideas into precise, ordered specifications; that was the planner's job. Flush declares the waves directly.

From: idea-8

## One wave per goal, led by one lead (decision-25)

One specification is one goal is one wave; its lead (today's orchestrator) reads, designs, writes the contracts it provides and the tasks, and rules on failures. Order between goals is stated in the specification (builds on).

From: idea-8

## No size limit on goals (decision-26)

The owner judges a goal's size; a lead that finds its goal too big asks the supervisor.

From: idea-8

## The architect stays, started by the supervisor for big changes (decision-27)

For large changes where long-term, integrable interfaces matter: before the goals start, the architect reads the code and the goals and writes the contracts between them. The supervisor asks for it on the plan; it never runs by default.

From: idea-8

## The map is not rendered into the repository (decision-28)

No .docs/map and no render on merge; nobody reads it back and it costs a suite run per landing. Replaces decision-2 for the map.

From: idea-8

## The architect is requested by a clickable circle at the top right of a plan card (decision-29)

Set by the supervisor or the owner before approval; with it set, approval starts the architect first and the leads once its contracts exist.

From: idea-8

## Pending plan-file versions go; a store per repository under ~/.pi/memory_store/<repo> stays (decision-30)

Reverses the ruling of 2026-12-01: the brainstorm's approval is the one hold. Everything else of the plan-file buffer is removed.

From: idea-8

## The review's removal list is accepted as a block (decision-31)

Coordination between small waves (mergeOnly, recut, held, order_wave, file exclusion), unused stages and waves.approve, placeholders, .state.json, the README action reference, memory-store's plugin seam with render/stale, acceptance tests removed after the gates, render on merge, module_map_write and the description log, rewriteStaleMap, maxMapChars and the whole-map form, legacy readers and leftovers.

From: idea-8

## Approval starts the plan (decision-32)

Approving a brainstorm plan flushes it and starts its waves (one per specification) in the repository each specification names; no separate flush or plans.start. Open points, decisions taken on the owner's behalf and feedback come back as records linked to the plan.

From: idea-8

## The brainstorm links by one relation, from (decision-33)

idea, ideas and closes_questions go; a question names its idea in from, a decision names the questions it answers in from.

From: idea-8

## Role prompts lose their scaffolding (decision-34)

The about 120 rule lines in the orchestrator, coder and reviewer prompts and the five-field test kinds shrink to what a strong model needs; each rule kept only if a measured failure still needs it.

From: idea-8

## The supervisor's factory tool offers only the protocol's actions (decision-35)

Repair and setup actions stay reachable through help and the CLI.

From: idea-8

## Review trimmed (decision-36)

The fit pass only for waves with two or more tasks; a 'file missing or unchanged' finding is checked against the diff's paths before a round is charged; minor findings fixed once per plan.

From: idea-8

## A red suite is rerun on the base before a ruling (decision-37)

Failures that exist on the base are reported, not charged to the wave.

From: idea-8

## The lead starts during the gate proof; a failed proof is repaired by waves.retry (decision-38)

No cancel and new tag.

From: idea-8

## Contracts stay as they are: memories (decision-39)

Contract facts stay memories in the plan store. Turning them into documents gains little (two tool error classes) and would lose memories' facilities should contracts ever need staleness.

From: idea-8

## Agent sessions run under a stable path, so a resumed session keeps its prompt cache (decision-40)

Each wave's and task's sessions start in a fixed path (a symlink to whatever slot is free); nothing in a system prompt depends on a slot path. Measured by the cold-resume log before and after. After lean.

From: idea-8

## Notices are one line per event, details on request (decision-41)

A merged wave: tag, state, cost, open points of the wave and plan, needs-you if any. Commit lists, task lists, histories and the plan's whole wave list only through waves.get / plans.report. Lead questions, blocks and failures stay complete.

From: idea-10

## A notice is delivered once; a reminder only when its state changed (decision-42)

No 'still open after 10 min' repeats of an unchanged state, no re-delivery after a restart.

From: idea-10

## The brainstorm diff carries the owner's and agents' edits verbatim, factory records as a count (decision-43)

Points, feedback and decisions the factory writes appear per plan as one line: 'plan X: N points (M open), K feedback, J decisions'; the supervisor reads them with brainstorm.get when needed. Records written by the owner or the supervisor stay verbatim.

From: idea-10

## Contract facts show their ids and the schema says what an op needs (decision-44)

contract_write add returns the new fact's id; update or retire of a path holding one fact needs no id; a new fact path without description gets a default; the brief prints each contract fact's id.

From: idea-10

## Factory briefs and full-file reads are never compacted (decision-45)

The brief and files an agent reads whole come back whole; long ones are paged with offset, never silently cut.

From: idea-10

## read_diff says when it is cut and lists every changed path (decision-46)

A truncated diff names the paths and line counts it left out.

From: idea-10

## Exempt reads from RTK compaction by mutating rangeless `read` calls to offset 1 in factory-agent.ts's tool_call handler (decision-47)

pi-rtk-optimizer has no path exemption and its only config lives in the user's global agent dir (missing key = enabled); an explicit range is its one exemption. Pi's own read then pages explicitly at 2000 lines/50KB. This covers briefs and every whole-file read with ~5 lines, without touching user config or prompts.

Wave quiet/specification-13

From: plan-12

## Fact ids appear only in the orchestrator and architect briefs (readContract withIds flag); stamps, change notes, coder prefixes stay id-free (decision-48)

Only those roles write contracts; ids in diffed or stamped texts would turn every id into a spurious change.

Wave quiet/specification-13

From: plan-12

## update/retire without id infer the id only when the path holds exactly one fact; several facts are refused with their ids listed (decision-49)

Guessing among several facts would silently change the wrong one.

Wave quiet/specification-13

From: plan-12

## Default description only when the fact path has no fact yet (decision-50)

memory-store overwrites an existing memory's description whenever one is passed.

Wave quiet/specification-13

From: plan-12

## read_diff keeps cutting at PATCH_MAX_CHARS but its marker names the file the cut falls in (left-out lines) and every later file with its line count, uncapped (decision-51)

The requirement asks every left-out path with its line count; the header list's PATHS_MAX cap must not hide any of them.

Wave quiet/specification-13

From: plan-12

## No docs task (decision-52)

No README/VIEWS concept changes; tool descriptions are updated in the tasks themselves.

Wave quiet/specification-13

From: plan-12

## The supervisor is woken only when a plan is done, something went wrong, or an agent addresses it (decision-53)

Everything else is readable on demand and may arrive without waking, one line each. A wake for a failure or a question carries the full current state; a finished plan arrives as one summary (built features per goal, decisions taken on the owner's behalf, frictions, open points, cost, time) from which the supervisor writes the final report to the owner.

From: idea-10

## Only the notice's agent text becomes one line (`lineNotice`, `cardLine` in src/cards.ts); the card that people see in Pi's TUI and gigachad-bot keeps its rows (commits, milestone waves, plan landing) (decision-54)

The goal is the supervisor's context. People read cards, not the agent text (AGENTS.md: two readers, two forms), so their view keeps its detail.

Wave quiet/specification-12

From: plan-12

## Each notice builder chooses one-line or complete explicitly. One-line: merged or cancelled wave, contract changed, reviewer fix tasks started, gates passed or flaky, after_land exit 0, architect done. Complete: every question, block, failure, silence, interrupted or unreachable notice, reviewer and orchestrator notes, the untold-message notice and scout reports (decision-55)

Tone alone does not separate them: scout reports and reviewer notes are quiet cards, but their text is what the supervisor needs whole. The requirement keeps lead questions, blocks and failures complete.

Wave quiet/specification-12

From: plan-12

## The one line is cardText's head (title, id, state, progress, tag, cost), plus the `open points` and `plan` rows, plus `next`. It carries no separate 'needs you' marker (decision-56)

Only informational notices are one-line, and they never need an answer (waveNeedsAttention is false for merged/cancelled). A notice that needs the supervisor is complete and starts a turn, so the complete form is the needs-you signal.

Wave quiet/specification-12

From: plan-12

## No reminders at all: a notice key is sent once, and the first-look resend after a restart is removed; notified.ts keeps only the set of delivered keys (decision-57)

Every key already names the state it reports (task round/at, wave stage-event index, silentSince), so a changed state is a new key, delivered once. Timed reminders only repeated unchanged states. This removes code instead of adding a state fingerprint.

Wave quiet/specification-12

From: plan-12

## Brainstorm diff: `by` user or supervisor is shown verbatim; every other `by` is the factory's and is counted as distinct items per record per plan record (found via the item's `from`, or the plan record itself). The unlinked-decisions list leaves out decisions not written by user or supervisor (decision-58)

The factory writes points (factory), feedback (agent roles), decisions (orchestrator) and the plan's factory_plans edit (factory) under varying `by` values. The people's two role names are the stable side to test against. Listing every orchestrator decision on each new idea would bring back the noise the goal removes.

Wave quiet/specification-12

From: plan-12

## No contract for this wave (decision-59)

The three tasks share no interface or file. The docs task waits for all three and reads the code as built.

Wave quiet/specification-12

From: plan-12

## The plan summary is computed by the wave runner when the plan lands and stored as the text of the existing `by: "plan"` note. The notifier delivers that text verbatim as the one waking notice (contract fact plan-done-note) (decision-60)

One mechanism: the runner already does the I/O for landing and the report, and notices stay pure over wave events. No second notice path, and no I/O added to notify.ts.

Wave quiet/specification-12

From: plan-12

## Waking stays the notifier's existing rule (needsAnswer || startsTurn). The wave only changes which notices set those flags: the plan note startsTurn; failing proofs and failed land hooks needsAnswer; a plan wave's milestone-ending merge loses startsTurn (decision-61)

The owner asked for one small mechanism. Flags per notice are the existing seam, so the notifier needs no change.

Wave quiet/specification-12

From: plan-12

## A milestone of waves without a plan keeps waking with its complete notice (decision-62)

Those waves have no landing note. Their milestone end is the only 'nothing left to start' signal for the supervisor.

Wave quiet/specification-12

From: plan-12

## A plan whose waves all ended without a merge does not wake through a plan summary (decision-63)

landFinishedPlan lands only after a merge. Such a plan was given up (cancels by the supervisor, or failures, and failures wake through (b)).

Wave quiet/specification-12

From: plan-12

## The orchestrator's question, a passed-on question and plan_failed build on waveCard with the note text verbatim (decision-64)

The owner requires that a waking notice carry the full current state needed to act (wave, goal, tasks, open points) beside the question or error.

Wave quiet/specification-12

From: plan-12

## The docs for the new rules are a second documenter task (docs-wake) after docs, plan-summary and wake-rules (decision-65)

change_task cannot extend the pending docs task's `after`. Both docs tasks edit README/VIEWS, so they are ordered.

Wave quiet/specification-12

From: plan-12

## The lead's closing fields are optional params of orchestration_done, carried into the existing `orchestrated` wave event. The last event per wave stands, and every turn restates the fields in full (decision-66)

One existing path from the lead's tool into wave state. A lead cannot know which turn is its last, so 'latest replaces' needs no closing signal and no merge logic.

Wave quiet/specification-12

From: plan-12

## Breaking changes come from the leads' `breaking` entries plus migration scripts found by git diff (added scripts/migrate-*.ts per merged wave's merge range). Removed actions and fields are not detected from the code (decision-67)

The added migration scripts can be found reliably and cheaply. Detecting removed actions, fields or formats from a diff would need a parser per kind, so the lead names those.

Wave quiet/specification-12

From: plan-12

## S1 to S4 in planSummary are a separate task after plan-summary, not a message to its running coder (decision-68)

They need the WaveEvent type that lead-closing changes in src/waves.ts, a file plan-summary does not own. Ordering the work avoids a coder guessing that shape.

Wave quiet/specification-12

From: plan-12

## The docs for the closing fields are a third documenter task (docs-closing) after docs-wake and summary-closing (decision-69)

A pending task's `after` cannot be extended, and every docs task edits README.md, so they run in order.

Wave quiet/specification-12

From: plan-12

## A landed plan gets one plan card (decision-70)

Head: plan, landing commit on the target, cost, time. Per specification: its title and cost, its goal collapsed, its tasks each with its commit subject; then minors (fixed/open); then the plan summary (deviations, what changes for the owner, migrations, follow-ups).

From: idea-11

## A wave card shows only its own wave (decision-71)

Tasks with their commits, time, review, open points. No list of the plan's other waves.

From: idea-11

## Conventional commit subjects are aligned in two columns (decision-72)

type(scope) forms one column, the text another, in every card and list that shows commit subjects or titles.

From: idea-11

## The supervisor's plan summary keeps goals and commit subjects (decision-73)

Per specification its goal and its commit subjects (per commit, and the squashed landing subject), because they serve planning and answers; ids, times per step and repeated sibling lists stay out.

From: idea-11

## The card shape is contract cards-plan in store gigachad-bot/plan-card. It adds kind `plan` and the fields tasks, landing, time, specifications, minors and summary to card v1. The supervisor was asked to hand it to the agent-factory-dev wave plan-card/specification-14 (1d9e7d20), which produces it. (decision-74)

The producer wave had written no shape yet when this wave was orchestrated. Without one exact shape both sides would guess. Structured fields (not prose rows) follow its requirement that Pi's TUI and gigachad-bot render the same data.

Wave plan-card/specification-15

From: plan-13

## One parser, `splitConventionalTitle` in features/pi/factoryCard.ts, and one cell pair, `ConventionalTitleCells` in FactoryCard.tsx. The caller owns the grid, so the prefix column aligns over a whole list. (decision-75)

The frontend had no conventional-title parser. One home keeps every list split the same way. Alignment needs one CSS grid per list, not per row.

Wave plan-card/specification-15

From: plan-13

## Consecutive `commit` rows of older wave-merge cards are grouped into one aligned commit list. (decision-76)

Notices already in transcripts carry their commit subjects as rows, and the alignment requirement applies to them too.

Wave plan-card/specification-15

From: plan-13

## The wave card's own-wave rule is met by drawing the structured `tasks` field. The reader does not filter rows. (decision-77)

Which rows a card carries is the factory's choice (contract cards: draw as computed). The frontend cannot reliably tell which rows belong to a sibling wave.

Wave plan-card/specification-15

From: plan-13

## Task plan-card comes after aligned-titles. (decision-78)

Both edit factoryCard.ts and FactoryCard.tsx, and the plan card uses the aligned cells.

Wave plan-card/specification-15

From: plan-13

## Commit subjects come from WaveMerge.subjects (already recorded at each wave's merge); no per-task subject field is added (decision-79)

The subjects are exactly the wave's task commits, oldest first. Task titles are conventional commit subjects, so the subject stands for the task. A per-task copy would be a second home for the same data

Wave plan-card/specification-14

From: plan-13

## The plan card is computed once at landing and stored as a FactoryCard on the by:"plan" note event (card field); notify delivers it as is (decision-80)

Its data (lead closings, points, costs, git migrations) needs I/O that the pure notify cannot do. Storing it at the event keeps one view model per event. No migration: older landing notes are already delivered

Wave plan-card/specification-14

From: plan-13

## The plan card's agent text (cardText) is the supervisor's plan summary; planSummary is removed (decision-81)

One structure for both forms (AGENTS.md: two readers, same event data); the text keeps goal and commit subjects per specification and loses wave tags/ids

Wave plan-card/specification-14

From: plan-13

## The plan card keeps kind "wave" and FactoryCard stays v:1 with the new optional fields commits/groups (decision-82)

gigachad-bot drops unknown card kinds and ignores unknown fields; a new kind would hide the card there until it is updated

Wave plan-card/specification-14

From: plan-13

## The squashed landing subject of a specification is its wave's title when merge.ref is set and merge.commits >= 2 (decision-83)

squashMessage's first line is the wave title, and a wave of one commit lands as that commit (wave-review.ts landedSquash)

Wave plan-card/specification-14

From: plan-13

## The landing commit's short sha stays in the plan card's landed row, also in the agent text (decision-84)

Requirement 1 asks for the landing commit; 'no ids' is read as no wave/task ids and no sibling lists

Wave plan-card/specification-14

From: plan-13

## Plan-less milestone merges still wake the supervisor but no longer list the milestone's waves or sum their open points (decision-85)

Requirement: wave merge cards without sibling lists; the wake itself is unchanged

Wave plan-card/specification-14

From: plan-13

## The TUI shows no task keys: commits render as two columns, type(scope) and text (decision-86)

The goal asks for two columns, and the commit subject is the task's title

Wave plan-card/specification-14

From: plan-13

## The card shape is gigachad-bot's contract cards-plan: kind plan, CardCommit {sha, subject}, CardTask, CardSpecification (cost in dollars), CardSection, the fields tasks/landing/time/specifications/minors/summary (decision-87)

The supervisor gave it as the one shape both repositories build; the earlier groups/commits shape is dropped

Wave plan-card/specification-14

From: plan-13

## CardSpecification gains an optional factory field landed: CardCommit[] (each squashed serving wave's commit, subject = wave title) (decision-88)

Requirement 4 keeps the squashed landing subject per specification; cards-plan has no place for it and readers ignore unknown fields

Wave plan-card/specification-14

From: plan-13

## A task's commit is {sha: short(TaskView.merged), subject: task title}; WaveView.tasks gains merged (decision-89)

The pure waveCard needs the commit in the view. Wave task titles are required to be conventional subjects, and such a title is used as the commit title unchanged, so no git read and no stored copy of the subject are needed

Wave plan-card/specification-14

From: plan-13

## FactoryCard.cost stays in cents; only CardSpecification.cost is in dollars (decision-90)

cards-plan says so explicitly (v1 field unchanged). This was asked of the supervisor because its message could be read as all costs in dollars

Wave plan-card/specification-14

From: plan-13

## Closing entries, lead decisions, frictions and open points are plan-level summary sections, not per specification (decision-91)

cards-plan has summary as CardSection[] at the plan level

Wave plan-card/specification-14

From: plan-13

## The plan card is computed once at landing and stored on the by:"plan" note event; notify delivers it as is; planSummary is removed (decision-92)

Its data needs I/O that pure notify cannot do; one view model per event, and its cardText is the supervisor's summary

Wave plan-card/specification-14

From: plan-13

## Plan-less milestone merges still wake the supervisor but list no other wave (decision-93)

Requirement: wave cards without sibling lists; the wake itself is unchanged

Wave plan-card/specification-14

From: plan-13

## The card shape is gigachad-bot's contract cards-plan: kind plan, CardCommit {sha, subject}, CardTask, CardSpecification (cost in dollars), CardSection, the fields tasks/landing/time/specifications/minors/summary (decision-94)

The supervisor gave it as the one shape both repositories build

Wave plan-card/specification-14

From: plan-13

## CardSpecification gains an optional factory field landed: CardCommit[] (each squashed serving wave's commit, subject = wave title) (decision-95)

Requirement 4 keeps the squashed landing subject per specification; the supervisor accepted it

Wave plan-card/specification-14

From: plan-13

## A task's commit is {sha: short(TaskView.merged), subject: task title}; WaveView.tasks gains merged (decision-96)

Pure waveCard needs the commit in the view; wave task titles are conventional subjects used unchanged as commit titles

Wave plan-card/specification-14

From: plan-13

## FactoryCard.cost stays in cents and CardSpecification.cost is in dollars; each field's doc comment names its unit (decision-97)

The supervisor confirmed it: readers in gigachad-bot and Pi's TUI depend on the v1 cents field

Wave plan-card/specification-14

From: plan-13

## Closing entries, lead decisions, frictions and open points are plan-level summary sections; only non-empty ones are sent (decision-98)

cards-plan has summary as CardSection[] at the plan level

Wave plan-card/specification-14

From: plan-13

## The plan card is computed once at landing and stored on the by:"plan" note event; notify delivers it as is; planSummary is removed (decision-99)

Its data needs I/O that pure notify cannot do; one view model per event, and its cardText is the supervisor's summary

Wave plan-card/specification-14

From: plan-13

## Plan-less milestone merges still wake the supervisor but list no other wave (decision-100)

Requirement: wave cards without sibling lists; the wake is unchanged

Wave plan-card/specification-14

From: plan-13

## A plan lands by itself through one path (decision-101)

No DECISIONS.md commit at landing; when the landing waits for a gate proof, the proof's end lands it. The plan summary and the approval's next pass run on every landing path.

From: idea-12

## Lead decisions stay with their wave (decision-102)

Leads' decisions are not copied into the brainstorm; the views read them from the wave. The owner's log holds the owner's and supervisor's records.

From: idea-12

## Leftovers of lean go (decision-103)

Tracked rendered .docs/map and .docs/module-map.md are removed; test stores never reach the real memory-store root; leaked ones are deleted; repo-map is tested against the memory-store the factory runs.

From: idea-12

## An edit of an approved specification reaches its running wave (decision-104)

Editing a specification whose wave runs delivers the change to that wave's lead as a goal change; the brainstorm stays the true record of what is built.

From: idea-12

## The pin target is the fixed hash 082014b4d08e2a507a44ff24bf5f2e76a5f33c84, not 'whatever /home/noob/git/memory-store HEAD is' (decision-105)

The requirement is the commit the factory runs: /home/noob/git/agent-factory-dev/bun.lock line 201 names this hash. It equals memory-store HEAD today, but a moving HEAD must not silently pin something the factory does not run.

Wave tidy/specification-18

From: plan-14

## The pin task changes bun.lock only; a failing install or type check on the new pin is reported, not fixed in ts/ (decision-106)

All names repo-map imports from memory-store are exported at 082014b, and the behaviour changes (update keeps the id, retire deletes, an empty memory is removed, legacy `retired` facts are ignored) match what repo-map's code and tests rely on per the read of the diff 07bb082..082014b. Tests were not run while planning: task_gates is empty, so `bun test` first runs at the merge gate. A failure there is a new finding that needs a ruling, not a quiet code change in a lockfile commit.

Wave tidy/specification-18

From: plan-14

## package.json keeps the dependency without a commit fragment; the commit stays pinned in bun.lock only (decision-107)

This is the existing convention (factory.yaml header) and the goal names the lockfile. One place that pins both repo-map and the factory is the review's later step, not this wave.

Wave tidy/specification-18

From: plan-14

## Only .docs/map and .docs/module-map.md are deleted; no .gitignore entry and no .repomapignore are added (decision-108)

The review keeps .docs/ free for authored documents; nothing renders into it any more, so there is nothing to ignore.

Wave tidy/specification-18

From: plan-14

## Two tasks without order, both on the small tier, without tests (decision-109)

Lockfile and .docs/ share no file, each is one mechanical commit with the files and the change named; a lock pin and a file deletion are verified by the gates and `git ls-files`, a test would only repeat the value.

Wave tidy/specification-18

From: plan-14

## Map: the three plugin-seam facts of map/memory-store/api were retired, the API trap fact and map/repo/scaffold were rewritten (decision-110)

They described ts/plugin/, `update` under a new id and a `./plugin` export, all gone at the memory-store commit the factory runs; a coder reading them would build against a removed API.

Wave tidy/specification-18

From: plan-14

## Goal delivery reuses PLAN_HANDLERS["waves.update"] with goal, request and title, the same values declareReadyWaves passes to waves.start (decision-111)

updateWave already returns a started wave to orchestrating and pokes its runner; a second delivery path would duplicate it

Wave tidy/specification-17

From: plan-14

## The specification is the source of its wave's goal: on any approval pass, an open wave whose goal or title differs from its specification is updated, so a waves.update {goal} on a specification's wave is overwritten by the next brainstorm write of that plan (decision-112)

Requirement: the wave's goal follows the specification; three diverging paths was the reported problem (review2 N2)

Wave tidy/specification-17

From: plan-14

## The merged-wave refusal happens before the write (brainstorm.call before log.perform, the supervisor's brainstorm tool before execute), via one exported check in feature-brainstorm.ts (decision-113)

A written-then-refused edit would leave the brainstorm out of step with what was built, which is the problem being fixed

Wave tidy/specification-17

From: plan-14

## The refusal also covers waves in reviewing and merging, not only merged; a cancelled wave or no wave is no refusal (decision-114)

waves.update refuses a goal in those stages, so such an edit could not reach the wave either; the approval pass skips those stages silently so it never throws

Wave tidy/specification-17

From: plan-14

## startApprovedPlan answers {declared, updated, waiting}; the brainstorm tool's outcome text names the changed waves (decision-115)

The supervisor sees that the edit reached a wave

Wave tidy/specification-17

From: plan-14

## The guard lives in the library (`ts/store/paths.ts`), not in a bunfig preload of this repository (decision-116)

The leaked fixtures came from dependents' tests whose run missed their preload (`agent-factory-dev/src/test-preload.ts:31` sets MEMORY_STORE_ROOT); memory-store's own tests all use mkdtemp roots. Only a guard on the fall-back itself still fails when a preload is missed, and it reaches the CLI spawned by a test through the inherited environment

Wave tidy/specification-19

From: plan-14

## A test run is detected by `process.env.NODE_ENV === "test"`, read at call time (decision-117)

`bun test` sets it without any configuration, so no preload or new env var can be forgotten; read at call time so the lasting test can show both sides. Not verified by a run in this session: the task stops and reports if plain `bun test` does not set it

Wave tidy/specification-19

From: plan-14

## Refused is every root that resolves to the real root (unset fallback, MEMORY_STORE_ROOT naming it, explicit root naming it), by equality of the absolute path only (decision-118)

A shell or service that exports MEMORY_STORE_ROOT=~/.pi/memory_store would otherwise pass a check for 'unset' and still write there. No symlink or inside-directory check: no failure justifies them

Wave tidy/specification-19

From: plan-14

## Reads are refused like writes, with the existing error code `refused` (decision-119)

Read and write share `resolveRoot`; one guard in one place, no second path and no new code in the ErrorCode union that dependents enumerate

Wave tidy/specification-19

From: plan-14

## The assertions of `ts/store/paths.test.ts:63-66` (defaultRoot returns the home path under bun test) are changed by the task (decision-120)

They describe exactly the behaviour the goal removes; they stay true only outside a test run and the new table test covers that side

Wave tidy/specification-19

From: plan-14

## No `.gitignore` entry for `.docs/`, the whole tracked content of `.docs/` is deleted (decision-121)

Nothing renders into `.docs/` any more and the review keeps `.docs/` free for authored documents; the five files are all that is tracked there

Wave tidy/specification-19

From: plan-14

## Out of scope: refusing a relative root, deleting the fixture stores already in `~/.pi/memory_store`, the test kit of agent-factory-dev (decision-122)

The goal's requirements name only the tracked `.docs` files and the loud failure; the fixtures are data outside the repository and the test kit is another repository's

Wave tidy/specification-19

From: plan-14

## The landing note (plan card) and startApprovedPlan move into feature-plans.ts landPlan, noted on the plan's wave that ended last (decision-123)

landPlan is the one path the runner, a hand plans.finish and the post-proof landing share; keeping them in wave-plan.ts left hand landings without summary and approval pass

Wave tidy/specification-16

From: plan-14

## A proof's end lands a waiting plan by poking a final wave of the plan whose central branch it proved, so landFinishedPlan runs again; gates-prove gets no landing code (decision-124)

Reuses the runner's guards (once per end, minors wave, failure note) and needs about five lines; gates-prove is a core module and may not import wave-plan

Wave tidy/specification-16

From: plan-14

## plans.finish answers {store, branch, target, proof} while the tip's proof runs instead of refusing, and the runner writes no note for it (decision-125)

Waiting is not a failure; a plan_failed note woke the supervisor for nothing. A failing proof reaches the supervisor through its own proof notice

Wave tidy/specification-16

From: plan-14

## The tracked DECISIONS.md is deleted together with .docs/map and .docs/module-map.md (decision-126)

It is a render of the brainstorm into git that is no longer refreshed; a stale copy beside the brainstorm breaks one home per piece of data

Wave tidy/specification-16

From: plan-14

## Plan summary reads lead decisions from the wave contract's decisions facts; their text format gets one home in src/contracts.ts (writer for orchestration_done, reader for the summary) (decision-127)

The contract fact already holds them; reading it avoids a second copy, and one home keeps writer and reader in step

Wave tidy/specification-16

From: plan-14

## The MEMORY_STORE_ROOT guard sits at the top level of src/core-test-kit.ts only (decision-128)

wave-test-kit and scenario-kit import it, so 64 of 86 test files are covered by one check; the preload sets the variable, so the guard fires only when the preload was not loaded

Wave tidy/specification-16

From: plan-14
