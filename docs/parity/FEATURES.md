# Entomatical feature and UI contract

The `windows` and `linux` sides use one source tree. Status tokens and commit identifiers below are inherited historical records; they are not fresh native acceptance of this public distribution. Historical evidence and private environment descriptions are excluded. Local string checks cannot establish behavior, provider or native editor acceptance.

## Rules

1. Keep every feature ID and its registered UI text with the implementation. A new platform check needs its own evidence; do not promote inherited status based on a build or string check.
2. Each `ui:` string has exactly one feature owner. Shared labels stay with their first owner.
3. `only-windows:` and `only-linux:` record side-specific text. The checker rejects such a difference when both sides are `done`; leave an unverified counterpart `todo`.
4. `same-text:` lists the canonical owned string first and equivalent constructed forms afterward.
5. Status starts with `done`, `todo` or `n/a`. Preserve inherited tokens and commit identifiers; fresh acceptance must state the exercised platform and evidence.
6. Features without visible text require behavioral checks. Merge conflict markers and duplicate status lines are errors. `ignore:` under `Not UI` lists strings deliberately outside visible UI ownership.

## How to check

```sh
npm run parity
node tools/parity.js --side windows
node tools/parity.js --side linux
node tools/parity.js --status
```

The checker compares board text with this registry and helper-tab text. It reports missing and unowned strings and recorded OS differences. It does not check layout, colors, host notifications, provider behavior or runtime acceptance.

## F124 Workspace name in the board header
- windows: done d39d486e (inherited historical status; not revalidated for this distribution)
- linux: done cc0e71f (inherited historical status; not revalidated for this distribution)
- what: The board view uses the current workspace name in its header, following Entomatical, instead of Board. If there is no workspace name, it retains Board. This header is supplied by the editor rather than media/board.js.

## F01 Board columns
- windows: done 4fa5ec0 (inherited historical status; not revalidated for this distribution)
- linux: done 80f4016 (inherited historical status; not revalidated for this distribution)
- what: Cards sit in five columns, Queued, Running, Needs input, Review and Done.
- ui: "Queued" "Running" "Needs input" "Review" "Done" "▾" "▸"

## F02 Hide empty board columns
- windows: todo (inherited project status)
- linux: done 59bc0138 (inherited project status)
- what: Queued, Needs input and Review appear while they have visible cards. Running and Done stay visible.

## F03 Add task form
- windows: done ed4c615 (inherited historical status; not revalidated for this distribution)
- linux: done 089d8b6 (inherited historical status; not revalidated for this distribution)
- what: The new-task form selects a title, prompt, account, model and effort before adding a card; provider choices follow the selected account.
- ui: "Task prompt" "Account for new task" "Model for new task" "Effort for new task" "Default model" "Default effort" "{} effort" "Opus" "Sonnet" "Haiku" "Fable" "Select account" "Add task" "Ctrl+Enter" "Default model (none seen yet)" "Default effort (none seen yet)" "Models {} last advertised, {}" "{} lists no models until a session of this account has opened." "Effort levels {} last advertised, {}" "{} lists no effort levels until a session of this account has opened." "Permission mode for an unattended Grok or Antigravity card (orchestrator, plan step or worker). A card opened in the provider's own terminal uses that provider's permissions." "A card opened in the provider's own terminal uses the agent's default model and effort; this choice applies to its unattended runs and follow-ups." "Ask runs it in the agent's advertised mode {}." "{} advertises no mode that asks for approval, so Ask is not offered." "Ask runs it in a mode the agent advertises as asking first; an account that advertises none refuses Ask."
- ui: "The saved account is unavailable. Choose an account for this draft." "Finish the current draft before restoring a refused draft." "Restore refused draft: {}"

## F04 Auto-start
- windows: done a31e2d2 (inherited historical status; not revalidated for this distribution)
- linux: done 1c2238a (inherited historical status; not revalidated for this distribution)
- what: A new task starts its session as soon as it is added.

## F05 Subtasks
- windows: done 1c2f0db (inherited historical status; not revalidated for this distribution)
- linux: done 9a4caed (inherited historical status; not revalidated for this distribution)
- what: A task can be a subtask of another.
- ui: "Subtask of {}" "×" "Not a subtask" "↳ {}"
- ui: "The saved parent is unavailable. Choose a parent with Subtask on a card, or select Use no parent." "Use no parent"

## F06 Acceptance checks and completion rule
- windows: done 02f7004 (inherited historical status; not revalidated for this distribution)
- linux: done 9eccb69 (inherited historical status; not revalidated for this distribution)
- what: A task's acceptance checks are commands run in its worktree when its work is ready for review.
- ui: "Acceptance checks passed." "Acceptance checks running…" "Retry checks" "Logs: {}" "Fix it" "Send this failure to the task's session and ask it to fix the cause. The checks run again when its work comes back to Review." "What failed" "End of its output"

## F52 Skin: status stripes, provider edge, button weights, tokens
- windows: done e4a6f987 (inherited project status)
- linux: todo (inherited project status)
- what: Shared style tokens control status stripes, provider edges, button weight, spacing and visual hierarchy.

## F53 Haiku title tickbox
- windows: todo (inherited project status)
- linux: todo (inherited project status)
- what: A "Haiku title" tickbox beside Add task, ticked by default, switches F04's naming of an untitled task on and off.
- ui: "Title: Haiku" "Title: {}" "Title: {}·{}" "Title" "Model" "Effort" "When the title box is empty, the task is named from its prompt as it starts automatically: Haiku, Luna for a Codex task, or the agent's default model on the task's own Grok or Antigravity account." "Auto-start is off (entomatical.autoStart), so an untitled task is not named automatically. Type a title, or use Generate title with Haiku from the card's menu."

## F54 Completion rule: Fable
- windows: todo (the Done When toggle was removed on 28 November 2026; by test only, not seen in a window. Before that: done c6002d0, inherited historical status of the removed control; not revalidated for this distribution)
- linux: todo (as on Windows. Before that: done 80f4016, inherited historical status of the removed control; not revalidated for this distribution)
- what: The new-task form has no Done When toggle (removed on 28 November 2026). A task's Done when is proposed by Refine draft or Improve prompt, pinned with the draft by Apply and saved on the card by Add task; Add task calls no model for one, and a prompt no helper shaped is added as written with no Done when. Cards made with the old toggle keep their "Done when: …" line, the line naming its writer and their checks, and Review reads them as before. An orchestrator can still ask for a written rule for a child with `board.js add --autoRule` (Fable at high effort). Before that: the "Completion rule: Fable" tickbox beside Add task asked Fable at high effort to write one rule from the prompt and project context: a goal, a done-when sentence and up to five check commands.
- ui: "Done when: {}" "Done when written by {}{}." "Checks: {}" "Previous completion-rule comparison" "{}: no rule." "{} could not write a rule: {}" "Goal: {}" "Fable could not compare the rules: {}" "Fable before the start ({}): used {}'s rule. Haiku good enough: {}." "Fable at Review: not yet. It judges once the work reaches Review and its checks have run." "Fable could not review the rules: {}" "Fable at Review ({}): Haiku good enough: {}." "Completion rules and Fable's verdicts"

## F78 Plan first
- windows: done 33dd264 (inherited historical status; not revalidated for this distribution)
- linux: done b84d640d (inherited project status)
- what: Plan first starts Claude in plan mode and returns it to the selected permission mode after the first turn. On Codex it selects the newest listed Astra at ultra effort and sends a planning prompt that asks for approval before changes. The Plan chip indicates that the first turn is active.
- ui: "Plan first" "The task is sent the planning prompt shown below and starts in Claude's plan mode: it reads and proposes a plan, and asks you to approve it before it changes anything. Then it writes a plan file to workflows/, where Run a plan… lists it, or does a one-step plan itself. The next turns use the permission mode picked above." "Codex has no plan mode, so on a Codex account the task runs on the newest Astra at ultra effort, whatever model is picked. It is sent the planning prompt shown below: it proposes a plan and waits for your approval, then writes a plan file to the main checkout's workflows/, where Run a plan… lists it, or does a one-step plan itself." "Plan first on Codex runs the newest Astra at ultra effort. Untick Plan first to pick another model." "Plan" "Claude's plan mode, until the first turn ends or its plan is approved" "Planning on Astra at ultra effort, until the first turn ends" "Astra (none listed)" "Grok and Antigravity have no plan mode here, so Plan first is for Claude accounts."

## F08 Card controls
- windows: todo (inherited project status)
- linux: done a9a6b23e (inherited project status)
- what: Start, Open, Stop and Resume on each card, plus More for the context-menu actions.
- ui: "Start" "Focus" "Stop" "Resume" "More" "Task actions (also available by right-clicking this card)" "{} d ago"

## F09 Follow-up
- windows: todo (verify the two-view disappearance and deferred Codex Enter in native VS Code)
- linux: done 1ec18a2d (inherited historical status; not revalidated for this distribution)
- what: Ctrl+Enter sends a multi-line follow-up. A confirmed dispatch clears its draft. On Windows, a Codex terminal confirms after its guarded Enter. A refused send keeps the text and helper state. When its card disappears, the text returns to the new-task form or stays separately copyable if the form is busy.
- ui: "Follow-up (Ctrl+Enter sends)" "Send" "Unsent follow-up for {}"

## F10 Prompt list
- windows: done 8118686 (inherited historical status; not revalidated for this distribution)
- linux: done aa677c4 (inherited historical status; not revalidated for this distribution)
- what: Each card lists the prompts its session received, newest first; expand for more, or show all.
- ui: "Show latest only" "Show all {}" "{} prompts · {}" "Show full prompts" "↩ {}"

## F11 Answers under prompts
- windows: done a31e2d2 (inherited historical status; not revalidated for this distribution)
- linux: done 2399959 (inherited historical status; not revalidated for this distribution)
- what: The expanded prompt list shows each prompt with the final answer of the turn that handled it, for Claude and Codex sessions.
- ui: "The answer this prompt got (first 600 characters)"

## F12 Last reply
- windows: done 3433c10 (inherited historical status; not revalidated for this distribution)
- linux: done 3433c10 (inherited historical status; not revalidated for this distribution)
- what: Each card shows the first line of the latest answer.
- ui: "Latest answer (first line)"

## F13 Subagents
- windows: done ed5fa88 (inherited historical status; not revalidated for this distribution)
- linux: done 215e272 (inherited historical status; not revalidated for this distribution)
- what: A card lists its session's subagents with their state and step count.
- ui: "{} subagent{}" "✓" "●" "○"

## F14 Session details and token measurement
- windows: done 11a1c45 (inherited historical status; not revalidated for this distribution)
- linux: done d15a327 (inherited historical status; not revalidated for this distribution)
- what: Input, cache and output token counts with explicit completeness and gaps; context-window fullness shown separately.
- ui: "Session running" "No session" "Session details" "Token consumption not yet measured." "{} tokens · complete session" "Partial measurement · full consumption unknown" "Input {} · cache read {} · cache write {} · output {}" "Measured {}" "Context window {}% full · {} (separate from consumption)"

## F15 Card actions in the context menu
- windows: todo (native ACP Rename and Cancel)
- linux: done f0815f01 (inherited native editor check on two synthetic stopped cards. Rename saved the board title for Grok and Antigravity, and Escape preserved it. Reload and stale-dialog handling have automated coverage.)
- what: Right-click or More: Rename, Generate title with Haiku, Follow-up, Switch account, New subtask, Mark done or Reopen, Merge and Discard worktree, Delete task. Rename edits the board title for Grok and Antigravity in any session state. A board reload keeps Rename on the selected card. Cancelling, losing ownership or changing the target session or title leaves the current title intact. Codex also names its thread. A started Claude session uses its terminal or panel. Mark done refuses a delegated card that never started unless it was cancelled; a cancelled one goes to Done and keeps its cancelled mark.

## F17 Found sessions
- windows: done a31e2d2 (inherited historical status; not revalidated for this distribution)
- linux: done e9a773e (inherited historical status; not revalidated for this distribution)
- what: A Claude session already running in the repo shows up on the board by itself.

## F18 Notifications
- windows: done 3433c10 (inherited historical status; not revalidated for this distribution)
- linux: done 3433c10 (inherited historical status; not revalidated for this distribution)
- what: When a board task needs input or finishes, VS Code shows a message with an Open button.

## F70 Monitor cards through the board: status lines, live line, settle notices
- windows: done d39d486e (inherited historical status; not revalidated for this distribution)
- linux: done 5dd9d85 (inherited historical status; not revalidated for this distribution)
- what: All managed task environments carry card, repository, runtime and session identity. A message from outside a card's controllers waits in its inbox and preserves its completion state.
- ui: "doing: {} · {}" "What the session is doing right now, from its latest tool call" "Timeline"

## F69 A session opens cards of its own
- windows: todo (inherited historical status; not revalidated for this distribution)
- linux: done b84d640 (inherited project status)
- what: An orchestrator card on a Claude or Codex account runs in its card terminal (since 18 November 2026), where the board types its notices; Grok and Antigravity orchestrators run headless (since 6 November 2026).
- ui: "Allow delegation" "After plan approval this card can open and manage child cards on any supported provider within the run limits." "Controller: {} ({})" "Controller: external session {}" "Controller: you" "This subtask is grouped under another card. You control its lifecycle." "{} open · {} done · {} cancelled · {} of {} opened"

## F71 Master orchestrator with headless children
- windows: done d39d486e (inherited historical status; not revalidated for this distribution)
- linux: done 45f1cff (inherited historical status; not revalidated for this distribution)
- what: Root orchestrators and descendants default to Bypass permissions, persisted on the card and mapped to each provider. A rebind from a session that is not the card's own binds only after the user clicks Allow on the board.
- ui: "Cancel card" "cancelled" "delivery ready" "Launch failed: {}" "Controller: external session {} (last request {})" "headless" "taken over"

## F73 Pressure watchers
- windows: done 098a7f6 (inherited historical status; not revalidated for this distribution)
- linux: done 215e272 (inherited historical status; not revalidated for this distribution)
- what: A root can opt in at plan approval to automatic watcher cards when settled notices accumulate, with editable pending, watcher and per-watcher caps.
- ui: "Allow automatic pressure watchers" "Watchers off" "Watchers on" "Notices before a watcher" "Maximum watchers" "Cards per watcher" "Allow the board to open additional watcher cards when notices accumulate (uses run slots and model usage)" "sub-orchestrator" "watcher needs attention"

## F74 Standing judge, scribe and research
- windows: done 02f7004 (inherited historical status; not revalidated for this distribution)
- linux: done 5ab177c (inherited historical status; not revalidated for this distribution)
- what: `board.js add --role judge|scribe|research` creates fixed roles; judge and scribe sleep until a message or milestone, and research runs once in read-only mode.
- ui: "judge" "scribe" "research" "judged: {}"

## F75 Pause run, Stop run, Archive run, run row
- windows: done e4a6f987 (inherited project status)
- linux: todo (inherited project status)
- what: The root run row accounts for all descendants. Stop run also ends acceptance checks still running on the run's cards, including cards in Review. Under a Done run only its Done cards stay folded in the run row; a card that is not Done is drawn in its own column.
- ui: "{} · {} running · {} needs you · {} done · {} pp" "Show or hide this run's cards" "paused" "Archived runs ({})" "Restore" "Put this run's cards back on the board, in Done"  "Waiting on 1 card" "Waiting on {} cards" "This card's own turn ended, but a card under it is still queued or working" "This card's own turn ended, but cards under it are still queued or working"

## F76 Plan approval, reload recovery, limits handled by the board, check catalogue, run report
- windows: todo (inherited project status)
- linux: todo (inherited project status)
- what: Approval binds the plan text, limits and policy shown in the preview. A changed proposal needs fresh approval.
- ui: "Submitted plan" "Preview limits" "Updated limits are ready for approval." "Submit ORCHESTRATION.md again with board.js plan to review this proposal." "Follow-ups per card: {}. Budget points: {}. Points per five-hour window: {}. Coordinator claims: {}."
- ui: "Plan ready: {} steps. The {} pp estimate is a heuristic." "Open cards" "Total cards" "Maximum depth" "Run permissions: {}" "Allow: {}. Deny: {}. External sync opt-out: {}." "Approve" "Allow this card to delegate within the approved limits" "Edit plan" "Open ORCHESTRATION.md to edit the proposed run" "Run report" "No report yet." "{} · {} · {} pp" "Open report" "The run report as a document: the final reply, each card's outcome and cost, and where the plan is" "switched to {}" "waits for reset {}" "budget {}% used" "{} of {} points of the 5-hour window, measured from the readings at the start and end of each card's runs; {} cards have no measurable reading and count as unknown"

## F42 Cards leave Running after Esc, a declined permission or an API error
- windows: done 1824178 (inherited historical status; not revalidated for this distribution)
- linux: done b84c7bb (inherited historical status; not revalidated for this distribution)
- what: The CLI fires no Stop when the user presses Esc mid-turn or answers "No, tell Claude…" at a permission prompt, and a turn ended by an API error fires StopFailure instead.

## F135 Running until a turn's background commands end
- windows: todo (inherited project status)
- linux: todo (inherited project status)
- what: A turn with a tracked background command can stay in Running until the command ends.

## F43 A session stuck on a prompt before it starts says so
- windows: done 02f7004 (inherited historical status; not revalidated for this distribution)
- linux: done 901881c (inherited historical status; not revalidated for this distribution)
- what: When a terminal session has not reported SessionStart 20 s after the board opened its terminal, it is waiting on something in its terminal: the CLI's first-run setup, sign-in, or folder trust.
- ui: "Waiting for {} to start: answer the prompt in its terminal (Focus)"

## F67 Triple-click a card title to open its session
- windows: done 630ea57 (inherited historical status; not revalidated for this distribution)
- linux: done fe0e7da (inherited historical status; not revalidated for this distribution)
- what: Triple-clicking a card title opens and focuses its terminal, Codex editor tab or Claude panel through the existing Open action.

## F68 Board as an editor tab
- windows: done c81c642 (inherited historical status; not revalidated for this distribution)
- linux: done ccfac2b (inherited historical status; not revalidated for this distribution)
- what: The board can open as its own editor tab, not only in the sidebar.

## F79 Asked you something
- windows: done 02f7004 (inherited historical status; not revalidated for this distribution)
- linux: done 901881c (inherited historical status; not revalidated for this distribution)
- what: A detected question is surfaced on the card so the user can respond; detection alone does not establish a permission request.
- ui: "Asked you something" "The last reply ends with a question or a list of options to choose from"

## F80 Quiet and Repeating
- windows: done 02f7004 (inherited historical status; not revalidated for this distribution)
- linux: done 901881c (inherited historical status; not revalidated for this distribution)
- what: Quiet and Repeating indicators surface inactive or repeated session activity without accepting its work.
- ui: "Repeating {} ×{}" "The same tool call with the same input, this many times in a row in this prompt" "Quiet {} min" "Minutes since the last observed session or subagent activity. A long tool call can be quiet while still running."

## F16 Worktree per task, merge and discard
- windows: done f33805a (inherited historical status; not revalidated for this distribution)
- linux: done 9a4caed (inherited historical status; not revalidated for this distribution)
- what: Each task gets its own worktree and branch.

## F55 A failed worktree checkout is undone
- windows: done 315a92d (inherited historical status; not revalidated for this distribution)
- linux: done 4fd1ca4 (inherited historical status; not revalidated for this distribution)
- what: When git cannot check out a task's worktree, Start removes what the failed checkout left and keeps a branch that existed before, so the next Start fails for the same reason again rather than with "a branch named 'task/<id>' already exists".

## F60 Finish a task with one button
- windows: todo (inherited historical status; not revalidated for this distribution)
- linux: todo (inherited project status)
- what: Finish previews the work it will stop, releases verified worktree holders, and delivers the revision that passed its checks.
- ui: "Finish" "Close the session, commit, merge with the remote's latest, push, update the local branch, then delete the worktree. Stops the card's own work if it is still running, never another card's. Shows the plan first; stops and keeps the worktree if a step fails, and if the remote (GitHub) does not accept it, asks the task's session whether to fix the cause."

## F125 Finish to an encrypted vault, for a repo with no remote to push to
- windows: done d39d486e (inherited historical status; not revalidated for this distribution)
- linux: todo (inherited historical status; not revalidated for this distribution)
- what: Projects using an encrypted vault can upload their finished revision through a configured helper.

## F44 Use panel keeps the wrapper each profile had
- windows: done a31e2d2 (inherited historical status; not revalidated for this distribution)
- linux: done 9fd48e5 (inherited historical status; not revalidated for this distribution)
- what: `claudeCode.claudeProcessWrapper` is a per-profile setting, but the wrapper set before Entomatical's is kept in one machine-wide file, `~/.entomatical/inner-wrapper`, which the Linux panel wrapper starts claude through.

## F45 A window that does not own the board changes nothing
- windows: done 8596bd83 (inherited project status)
- linux: todo (inherited project status)
- what: Only one VS Code window owns a repo's board.

## F46 Hooks keep working after an Entomatical update
- windows: done 94bd792e (inherited historical status; not revalidated for this distribution)
- linux: done f495232 (inherited historical status; not revalidated for this distribution)
- what: A task's hooks file named `hook.js` and `statusline.js` inside the versioned extension folder, which the editor deletes after an update, so every hook of a resumed session failed silently and the card stopped moving.

## F58 One panel wrapper on both machines
- windows: done e6e1451 (inherited historical status; not revalidated for this distribution)
- linux: done d961879 (inherited historical status; not revalidated for this distribution)
- what: The shared wrapper/entomatical-claude.js implements the panel wrapper on Windows and Linux, with explicit platform branches.

## F63 Quiet startup
- windows: done 788543b (inherited historical status; not revalidated for this distribution)
- linux: done 1c16150 (inherited historical status; not revalidated for this distribution)
- what: On a reload only Entomatical and the session tabs that were open come back.

## F84 Reload every window from a command
- windows: done 02f7004 (inherited historical status; not revalidated for this distribution)
- linux: done 64125f4 (inherited historical status; not revalidated for this distribution)
- what: The reload-windows command writes a reload request consumed by running extension hosts; it can end active editor sessions.

## F19 Refine draft
- windows: done 58297eb (inherited historical status; not revalidated for this distribution)
- linux: done 80f4016 (inherited historical status; not revalidated for this distribution)
- what: Proposes a clearer goal and verifiable milestones using project context, after at most three clarification questions when needed; a clear draft can stay unchanged. Each helper keeps the newest 120,000 UTF-16 code units of streamed output across its models and up to 300 activity lines of 400 units each. Failure summaries keep up to 4,000 units. Open in editor provides the full prompt or result. Cancel and Open in editor apply to the request displayed when clicked. Show progress can reopen a closed helper while its board is open. Closing the board preserves history in an open helper tab. Closing both releases the history. A card can reopen its running work review. Once that review ends, its history lasts until its panel closes.
- ui: "Refinement interrupted. Your draft is preserved; try again." "Refine draft" "Use project context to clarify this draft only where it needs it, on the most capable model at its highest effort for the selected account's provider. May ask up to three questions or leave a clear draft unchanged. Runs in its own editor tab beside the board, which stays usable meanwhile. Review before applying. Uses account usage." "Refining your draft in its own tab. The board stays usable meanwhile." "Open in editor" "Show progress" "Bring back the tab that shows this run's progress: each model's thinking and answer as they stream in" "Cancel refinement" "Use answers" "Unanswered; preserve ambiguity." "Your draft is already clear." "Proposal from {}{}" "Proposed draft" "Assumption: {}" "Apply proposal" "Your draft changed. Refine it again to avoid overwriting your edits." "Restore original" "Your draft changed after applying. Your edits were preserved. Copy from the original below if needed." "Original draft" "Keep applied draft" "Keep original" "Uses {} · {}" "Refinement interrupted. Your answers are kept; send them again." "{} Your answers are kept." "Improve with these answers" "Your draft changed after these questions were asked. Refine it again, or improve it without these answers." "Send this draft and the answers shown, suggested ones included, straight to Improve prompt" "Both buttons send the answers as shown, including suggested answers you left in place." "Show changes" "Compare the proposal with your draft in VS Code's diff editor" "Refine draft: your draft ↔ proposal" "Check: {} ({})"

## F20 Refine with a Codex model
- windows: done 02f7004 (inherited historical status; not revalidated for this distribution)
- linux: done a34e692 (inherited historical status; not revalidated for this distribution)
- what: Refine draft also runs on a Codex account with its model and effort. The helper releases the turn's final structured message after `turn.completed` and a successful process exit. On reuse, it checks the cached value against the recorded turn.
- ui: "Select an account above." "The Codex CLI lists no Astra model, so Refine and Improve cannot run on Codex."

## F21 Refinement leaves an actionable draft alone; goal and milestones only for multi-stage work
- windows: done 02f7004 (inherited historical status; not revalidated for this distribution)
- linux: done a34e692 (inherited historical status; not revalidated for this distribution)
- what: The proposal states one achievable end state, then milestones that can each be verified.

## F22 Improve prompt
- windows: done 58297eb (inherited historical status; not revalidated for this distribution)
- linux: done 80f4016 (inherited historical status; not revalidated for this distribution)
- what: Turns the current draft and the latest submitted clarification answers into an execution prompt, shown read-only.
- ui: "Improve prompt" "For a long draft or one with pasted material: turn it into a structured execution prompt, on the most capable model at its highest effort. Obligations the model assumed are held back and listed. Flags unresolved contradictions. Review before applying. Uses account usage." "Improvement interrupted. Your draft is preserved; try again." "Improving your prompt in its own tab. The board stays usable meanwhile." "Cancel improvement" "Dismiss" "Clarification is unfinished: a consequential contradiction remains. Edit the draft to resolve it, then improve it again." "Earlier: {}" "Later: {}" "Why: {}" "Improved with {} · {} effort · {} format" "Improved prompt" "Sent with your clarification answers from Refine draft." "Apply improved prompt" "Your draft changed. Improve it again to avoid overwriting your edits." "Keep improved draft" "{} requirements · {} checks · {} held back because the model assumed them · {} assumed facts sent as unconfirmed · {} questions to ask first" "Your clarification answers were not sent: the draft changed after you answered." "The model assumed these; not sent" "Requirement" "Check" "Authorized" "Requires confirmation" "Not authorized" "Possibly not carried into the prompt: {}" "Only in pasted material, not as an instruction: {}" "This prompt is {} characters, over the {}-character limit: applied, it could not be refined, improved or given a completion rule. Copy what you need instead." "Improve prompt: your draft ↔ improved prompt"

## F59 Refinement reads the project and suggests its answers
- windows: done 02f7004 (inherited historical status; not revalidated for this distribution)
- linux: done 05c7591 (inherited historical status; not revalidated for this distribution)
- what: Refinement receives bounded read-only project context and suggests answers to questions while leaving user decisions explicit.

## F65 Review prompt: Astra reviews Terra's and Sol's improvements (removed)
- windows: n/a (removed 26 November 2026)
- linux: n/a (removed 26 November 2026)
- what: Removed on 26 November 2026: the command Entomatical: Review Prompt (Experimental), its entry in a draft box's context menu, and the review behind it. A saved Review prompt result is dropped when the board loads. A right-click in a draft box shows the editor's own Cut, Copy and Paste.

## F83 Helper receipts, replay and a regression set
- windows: done 02f7004 (inherited historical status; not revalidated for this distribution)
- linux: done a34e692 (inherited historical status; not revalidated for this distribution)
- what: Helper receipts record inputs, outcomes and usage for replay. The public default regression manifest uses four authored cases and no recorded helper inputs.

## F23 Unified speech dictation
- windows: done (inherited historical status; not revalidated for this distribution)
- linux: done 9315dbc (inherited historical status; not revalidated for this distribution)
- what: One Entomatical offers local Whisper, local Parakeet, OpenAI, Groq and Deepgram. Dictation belongs to the sidebar, editor board or F8 terminal that started it. Closing another surface lets the original receive its final transcript. Closing the owner cancels the recording and discards late text. Cancel also blocks another recording until the recorder, silence meter and any local transcription have closed. Each child still running after two seconds gets a forceful termination signal. Stop keeps the final transcript. Live Whisper retains utterances containing Unicode letters or numbers, including the final utterance on Stop. The speech settings are in the editor's Settings under Entomatical → Speech (they left the board's panel on 26 November 2026); a Mic click before speech is set up opens them.
- ui: "Mic" "Starting microphone…" "Finishing dictation…" "Stop and put the text here"

## F24 Accounts list and IDE default
- windows: done 2fbb5dc5 (inherited project status)
- linux: todo (inherited project status)
- what: Lists every Claude, Codex, Grok and Antigravity account with who it is signed in as, its plan, and Use in IDE for the default account of new Claude chats.
- ui: "IDE default applies to new Claude chats in all VS Code windows. Existing sessions keep their accounts. Codex accounts are picked per task." "Claude" "Codex" "Accounts · Claude IDE default: {}" "Not signed in" "Folder: {}" "Meant for {}. Log in again to fix." "Same login as folder {}; these folders share a quota." "Switching…" "IDE default" "Use in IDE" "Choose the default for new Claude chats and board tasks"

## F25 Provider names in colour
- windows: done 85a070c (inherited historical status; not revalidated for this distribution)
- linux: done d4a3920 (inherited historical status; not revalidated for this distribution)
- what: Each account row names its provider in that provider's colour.

## F26 Add, sign in and sign out
- windows: done a31e2d2 (inherited historical status; not revalidated for this distribution)
- linux: done e9a773e (inherited historical status; not revalidated for this distribution)
- what: + Add Claude account adds a Claude folder, also for an email Codex is signed in with; it recognizes an existing login only in a usable Claude folder.
- change: Claude sign-in requires the login process to exit successfully and a fresh status from the selected folder. A bound folder also requires its expected email. Cancellation, timeout, unreadable status and identity mismatch cannot confirm a login. The final account row must agree with the fresh verification before the success notice and quota request. Add skips folders marked as belonging to another email when checking for an existing login. Linux fixtures cover these outcomes. In VSCodium 1.143.1, a synthetic Claude CLI in a disposable account folder produced a failure on exit 1, a refusal on identity mismatch and a success on a matching identity. The same editor refused a changed identity after rescan, allowed Add in the correct folder and recognized that usable login on the next Add. Native Windows and live browser sign-in remain unverified for this change.
- ui: "Add account" "Manage login" "Sign in again" "Log in" "Log out" "{} · Not supported yet" "Gemini" "Microsoft Copilot" "Perplexity" "Kimi" "Mistral" "Poe" "GitHub Copilot" "DeepSeek"

## F86 Grok profiles and shared Antigravity sign-in
- windows: done ae982f7 (inherited historical status; not revalidated for this distribution)
- linux: done 9315dbc (inherited historical status; not revalidated for this distribution)
- what: Adds labelled Grok profile folders and a row for Antigravity's shared Google sign-in.
- ui: "Uses Antigravity's shared Google sign-in" "Grok" "Antigravity" "Sign in" "Open {}" "Hide" "Move this profile and its history to the trash" "Hide this row without changing the Google sign-in" "Follow-up" "Keep agent setting" "Applied on the next follow-up. Keep agent setting leaves the provider's current setting unchanged."

## F87 Grok and Antigravity task sessions
- windows: done (inherited historical status; not revalidated for this distribution)
- linux: done 195f929 (inherited historical status; not revalidated for this distribution)
- what: New ordinary Grok and Antigravity tasks open a provider-native interactive terminal in their card.
- ui: "Partial reply:" "↩" "Partial reply; the turn has not completed (first 600 characters)" "Partial reply: {}" "Focus terminal" "Start terminal" "Continue this card in a new terminal on the same worktree. The provider's earlier terminal conversation is not reopened."

## F88 Grok and Antigravity choices on the new-task form
- windows: todo (inherited project status)
- linux: todo (inherited project status)
- what: Grok and Antigravity choices reflect provider-advertised models and efforts; configured supported short names resolve to the newest listed version. Provider defaults and permission checks remain unchanged.
- ui: "Opus (newest)" "Argon (newest)" "Carbon (newest)"

## F91 Stop a headless run that keeps getting refused
- windows: done 10299d5 (inherited historical status; not revalidated for this distribution)
- linux: done 1039a2c (inherited historical status; not revalidated for this distribution)
- what: A headless Claude card's own hook stops its run when the same call is refused twice in one prompt, or 8 calls in a row are refused with no successful call between.
- ui: "Stopped after {} refused calls" "This headless run needed approval that nobody can give here. Send a follow-up with another way to do it, or resume it with Bypass permissions." "Resume with Bypass" "Set this card to Bypass permissions and continue the same session: the calls refused before are allowed now." "Last refused: {}"

## F92 Model names always mean the newest version
- windows: done 8ae6b752 (inherited historical status; not revalidated for this distribution)
- linux: done d435ecc1 (inherited native VSCodium development-host checks). Unlisted Codex and Antigravity models refused Start without leaving task branches or worktrees. A cold Antigravity probe preserved both complete card records immediately and after 181 seconds. Separate Codex Default and stored Sol launches used the provider’s exact default and newest Sol ID. Four Claude cards reported their full model IDs in SessionStart and replies. Title helpers saved their results with matching model receipts for Grok and Antigravity with no model selected, and for Claude with an explicit full Haiku ID.
- what: A short model name always runs the newest version of that model on its provider, today and after every release, and a full id of any version runs the newest too.

## F89 Card terminal for Claude and Codex, read and typed by parent cards
- windows: todo (inherited historical status; not revalidated for this distribution)
- linux: done b84d640d (inherited project status)
- what: Card terminals support Claude and Codex sessions, with parent screen/type operations that refuse typing over unread user input unless override is explicit. Every card terminal watches for a selection prompt that no start-up answer matches: one that stays 30 s becomes one "Waiting at: …" event in the card's Timeline, and nothing is typed at it. The terminal permits inline cell colours and caches the board ownership check for one second during typing and output.
- ui: "Card terminal" "Run this task in a terminal inside its card instead of a VS Code terminal or the Claude panel. Its parent card (and theirs) can read that terminal and type into it, and is told when you type there." "You typed in the terminal {}" "Card {} typed in the terminal {}" "Grok and Antigravity always run in the card's terminal."

## F27 Account settings gear
- windows: done a31e2d2 (inherited historical status; not revalidated for this distribution)
- linux: done 3c02608 (inherited historical status; not revalidated for this distribution)
- what: Under Manage login, a gear opens the account's settings page on the web: claude.ai usage settings for Claude, chatgpt.com settings for Codex.
- ui: "⚙" "Open settings on {}{}. Your browser shows the account it is signed into." "Account settings on {}"

## F28 Remove an account
- windows: done a31e2d2 (inherited historical status; not revalidated for this distribution)
- linux: done ac6ad93 (inherited historical status; not revalidated for this distribution)
- what: Under Manage login, Remove moves an extra account folder to the trash after confirmation.
- ui: "Remove" "Move this account folder to the trash"

## F29 Lock folders are not accounts
- windows: done a31e2d2 (inherited historical status; not revalidated for this distribution)
- linux: done ac6ad93 (inherited historical status; not revalidated for this distribution)
- what: The Claude CLI's "<folder>.lock" folders, made while it refreshes a login, are never listed as accounts.

## F30 Usage per account
- windows: done a31e2d2 (inherited historical status; not revalidated for this distribution)
- linux: done 4e60d7e (inherited historical status; not revalidated for this distribution)
- what: 5-hour and weekly usage per signed-in account, with how old the reading is.
- ui: "Refresh" "Refresh sign-ins and usage. Usage also updates after sign-in." "Refreshing…" "Refreshing usage…" "Usage not available yet. Select Refresh to request it." "{} min ago" "{} h ago" "Updates when Claude reports usage." "Weekly limit"

## F36 A Claude usage limit moves to the next account
- windows: done a31e2d2 (inherited historical status; not revalidated for this distribution)
- linux: done 76f7fbd (inherited historical status; not revalidated for this distribution)
- what: When a Claude helper call hits a usage limit, it runs again on the next signed-in Claude account folder and records which account answered.

## F39 The account that answered after a usage limit becomes the default
- windows: done ee999fa (inherited historical status; not revalidated for this distribution)
- linux: done 38d6346 (inherited historical status; not revalidated for this distribution)
- what: When a Claude call hits a usage limit and another signed-in account answers, that account becomes the default Claude account, so later calls start there, and VS Code says "Entomatical: <account> hit a usage limit; <other account> is now the default account." This applies to Refine draft, Improve prompt and Generate title.

## F41 Switch a task's account
- windows: done 2e4edba7 (inherited project status)
- linux: todo (inherited project status)
- what: More → Switch account on any card that is not done, for example when its account has reached its usage limit.

## F48 Fable limit carries on with Opus
- windows: done a31e2d2 (inherited historical status; not revalidated for this distribution)
- linux: done 832120b (inherited historical status; not revalidated for this distribution)
- what: Once a Claude account hits its Fable limit, work carries on with Opus and below.

## F49 Provider-specific usage windows
- windows: done 284036c (inherited historical status; not revalidated for this distribution)
- linux: done 8a87fcc (inherited historical status; not revalidated for this distribution)
- what: A provider whose subscription limits differ from Claude's shows and applies its own.
- ui: "{}-hour limit" "{}-day limit"

## F50 Accounts collapse while tasks run; usage stays on the summary line
- windows: done 38a3433 (inherited historical status; not revalidated for this distribution)
- linux: done 8a87fcc (inherited historical status; not revalidated for this distribution)
- what: The Accounts section is open while no task is running, so limits can be compared and the default chosen.

## F51 What a task cost in percentage points
- windows: done ee999fa (inherited historical status; not revalidated for this distribution)
- linux: done d3832d5 (inherited historical status; not revalidated for this distribution)
- what: Each account keeps a usage history beside its latest reading.
- ui: "Account usage moved {}{}." "{}: reset during the task{}" "Percentage points of the account's usage windows between the start and end of this task's runs. Other sessions on the same account count too."

## F57 A Claude Max account shows no 5-hour limit
- windows: done 02f7004 (inherited historical status; not revalidated for this distribution)
- linux: done 3896a63 (inherited historical status; not revalidated for this distribution)
- what: Claude Max usage readings omit a missing five-hour limit and show available provider-reported windows; the implementation follows the received plan and usage data.

## F31 Codex tasks
- windows: done 3ac7bd9 (inherited historical status; not revalidated for this distribution)
- linux: done e115bb2 (inherited historical status; not revalidated for this distribution)
- what: With entomatical.codexStart "terminal", a task on a Codex account runs the Codex CLI in its own terminal and worktree, with start, follow-up, stop and resume.

## F32 Codex status hook, approved once
- windows: done a748243 (inherited historical status; not revalidated for this distribution)
- linux: done 5915ea2 (inherited historical status; not revalidated for this distribution)
- what: Codex card status comes from per-session hook settings with one hook command for every task, the events file in ENTOMATICAL_EVENTS.

## F33 Codex tokens, spawned agents and found sessions
- windows: done 3ac7bd9 (inherited historical status; not revalidated for this distribution)
- linux: done d15a327 (inherited historical status; not revalidated for this distribution)
- what: A Codex card shows token counts, spawned agents and verified sessions already running in the repository. On Linux, discovery requires one writable rollout for the matching thread and working directory. Stop checks the writer again and uses its process descriptor. If ownership or system signal support cannot be verified, the board directs the user to the session's original terminal.
- ui: "Codex usage updates on Refresh and when the board opens."

## F37 Codex tasks continue in Codex's editor
- windows: done 02f7004 (inherited historical status; not revalidated for this distribution)
- linux: done 1e499c9 (inherited historical status; not revalidated for this distribution)
- what: Focus brings a Codex editor conversation forward. Resume starts another turn.

## F47 Codex asks once to trust the repo
- windows: done 676c31c (inherited historical status; not revalidated for this distribution)
- linux: done 4f5b0fa (inherited historical status; not revalidated for this distribution)
- what: Codex folder trust must be completed before queued task input is sent; a waiting terminal remains visible to the user.

## F61 Codex runs the installed codex, in WSL when the Codex extension does
- windows: done 068f57c (inherited historical status; not revalidated for this distribution)
- linux: done a147963 (inherited historical status; not revalidated for this distribution)
- what: Codex uses its installed binary and follows the Codex extension’s WSL selection when configured, preserving platform path conversion.

## F64 Asana as the context store
- windows: done 02f7004 (inherited historical status; not revalidated for this distribution)
- linux: done 013d77d (inherited historical status; not revalidated for this distribution)
- what: A card can be linked to a task in the workspace's Asana project, and context flows both ways. A linked card offers Unlink before accessing Asana. Change Asana task opens the project picker.
- ui: "Asana task for new task" "No Asana task" "Asana: not readable" "New Asana task" "Asana project: {}{}" "Asana: {}"

## F85 Obsidian as a context store
- windows: done 676c31c (inherited historical status; not revalidated for this distribution)
- linux: done 64125f4 (inherited historical status; not revalidated for this distribution)
- what: Choose context source offers an Asana project, an Obsidian vault or folder, or no source for new cards; existing links remain active.
- ui: "Choose context source" "Choose an Asana project or Obsidian folder for new cards" "Obsidian note for new task" "Obsidian: not readable" "No Obsidian note" "New Obsidian note" "Obsidian folder: {}{}" "Obsidian: {}"

## F66 Workflow: dependency scheduler with resource gates
- windows: done e529dcf (inherited historical status; not revalidated for this distribution)
- linux: done 64125f4 (inherited historical status; not revalidated for this distribution)
- what: Workflow steps separate grouping from accepted dependencies and enforce exclusive resources, admissions, scope hashes, blockers, attempt receipts and closure outcomes. The public external-worker slot remains single-job; cloud and vm have no capacity.
- ui: "Ready" "Approve scope" "Remember the owner's authorization of exactly this scope, for one dispatch." "Record result" "Say how this step went: accepted, held, failed or cancelled. It frees what the step was holding. Only accepted lets the steps waiting for it start." "Outcome: {}{}{}{}" "Depends on: {}"

## F34 Codex self-test
- windows: done a440560 (inherited historical status; not revalidated for this distribution)
- linux: done d4a3920 (inherited historical status; not revalidated for this distribution)
- what: A self-test drives a Codex task through start, an approval, Esc, a spawned agent, token measurement, resume and a found session in an isolated editor window.

## F56 Every API call and every usage reading is recorded
- windows: done 02f7004 (inherited historical status; not revalidated for this distribution)
- linux: done efdcd68 (inherited historical status; not revalidated for this distribution)
- what: The ledger records each API call, token usage and usage-window readings, with gaps retained rather than invented measurements.

## F81 Permission mode menu
- windows: done c7dcb02 (inherited historical status; not revalidated for this distribution)
- linux: done 901881c (inherited historical status; not revalidated for this distribution)
- what: The permission menu applies each provider’s supported task modes and keeps their approval and unattended-execution restrictions.
- ui: "Permission mode for new task" "Ask permissions" "Accept edits" "Auto mode" "Bypass permissions"

## F82 A running limit, and interrupted runs
- windows: done 436ad91 (inherited historical status; not revalidated for this distribution)
- linux: done 7d02c29 (inherited historical status; not revalidated for this distribution)
- what: Start after gates dispatch on another card; the running limit gates automatic starts; interrupted runs remain explicit.
- ui: "Interrupted: the last turn ended without finishing. Resume to continue." "Resuming…" "Resuming: waiting for the session to start its next turn."

## F77 Efficiency summary
- windows: done 02f7004 (inherited historical status; not revalidated for this distribution)
- linux: done 64125f4 (inherited historical status; not revalidated for this distribution)
- what: Efficiency summaries fold session ledger calls and events into prompt, call, context, token and usage-window measurements, retaining gaps and counting rules.
- ui: "No ledger data yet" "The call ledger covers Claude sessions and reads them every 30 seconds" "{} prompts · {} calls · {}/prompt · ctx {} mean, {} end · tail {}%{}" "From the call ledger: calls per prompt, mean context per call (input + cache read + cache write), the last call's context, and the share of tokens spent on prompts after the first Stop. node ~/.entomatical/ledger/ledger.js summary <session> has the per-prompt table."

## F72 Plan files: one standard way to hand out work
- windows: done 68a3c4a (inherited historical status; not revalidated for this distribution)
- linux: done e7e7529 (inherited historical status; not revalidated for this distribution)
- what: Plan files define bounded steps, dependencies, checks, models, ownership and review policy; loading, discovery and schema validation remain enforced.
- ui: "Run a plan…" "Pick a plan file from workflows/ and run its steps in order. It shows the steps first; nothing starts until you press Run." "plan · a model reviews each step" "plan · checks decide each step" "Needs you: {}"

## F90 Curate live run view (removed)
- windows: n/a (inherited historical status; not revalidated for this distribution)
- linux: n/a (inherited historical status; not revalidated for this distribution)
- what: Removed: the read-only live run view moved out of Entomatical into a separate extension.

## F93 Grok and Antigravity tokens and sign-in
- windows: done 22bbc32 (inherited historical status; not revalidated for this distribution)
- linux: done 5feec9b (inherited historical status; not revalidated for this distribution)
- what: Account rows show Grok and Antigravity sign-in and token data when available. Unreadable call rows in a matched Antigravity conversation leave its decoded subtotal partial. Valid metadata without usage adds no gap. Grok requires both input and output counters. An explicit zero counts as measured. Incomplete models or sessions leave valid subtotals partial. The board's Model efficiency table was removed on 26 November 2026 (see F106).
- ui: "Grok and Antigravity rows show what their CLIs record on this computer. Neither reports plan limits." "{}M" "{}k" "{}: 24 h {} tokens" "Signed in" "Profile {}" "Shared Google sign-in{}" "This computer: 24 h {} tokens ({} output) · 7 days {} ({} output)" "Every Grok session of this profile on this computer, from its usage.json, by each turn's end. Grok reports no plan limits." "This computer, conversations active in the last 24 h: {} tokens ({} output) · 7 days {} ({} output)" "Antigravity: conversations active in the last 24 hours" "Each Antigravity conversation's whole total, counted when it last changed: Antigravity records no time per call. Antigravity reports no plan limits."

## F94 Done-when verdict
- windows: done 28bde12 (inherited historical status; not revalidated for this distribution)
- linux: done 7569e8a (inherited historical status; not revalidated for this distribution)
- what: A completion-rule verdict reports whether the done-when condition is met without treating a finished conversation as accepted delivery.
- ui:

## F95 Take over a card another run left behind
- windows: done d39d486e (inherited historical status; not revalidated for this distribution)
- linux: done f9255fd (inherited historical status; not revalidated for this distribution)
- what: Card ownership can be claimed, requested and handed off under the existing live-owner and user approval checks; operator actions retain their signed authorization boundary. Adopting a tree with a user-controlled card requires approval.
- ui: "taken over by {}" "handed to {}" "takeover asked by {}"

## F96 Scoped sub-agents
- windows: done a01583c (inherited historical status; not revalidated for this distribution)
- linux: done cc0e71f (inherited historical status; not revalidated for this distribution)
- what: Scoped agent roles use routing, a read-only fence and bounded receipts; public role fixtures are examples, not active configuration.

## F97 Review a card against its Done when
- windows: todo (inherited project status)
- linux: todo (inherited project status)
- what: Whole-run review covers the original request, follow-up instructions and child conditions.
- ui: "Review this card's work against its Done when, on Fable or Astra at medium effort. Uses account usage." "Reviewing… ({} · {} effort)" "Reviewing… (the agent's default model)" "Not done" "Unsure" "Done, worked since" "This review is older than the card's latest work. Press Review to review it again." "Review: {}" "Accept prompt" "Send this prompt to the card's session" "Sent to the session." "On the clipboard: paste it into the session." "Open findings" "Open the review's findings, reasoning and prompt in an editor tab" "Send answers" "The reviewer reviews this card again with your answers" "Send answers is off: {} Your answers are kept." "Prompt for the session" "Review findings" "Finishing: {}" "Cancel review"

## F98 New plan files go where Run a plan… lists them
- windows: done c6002d0 (inherited historical status; not revalidated for this distribution)
- linux: done (inherited historical status; not revalidated for this distribution)
- what: A plan file a card writes in its worktree is also placed where Run a plan… lists it, so it can be run before the card is finished.

## F100 Toggle buttons for every on/off choice
- windows: done (inherited historical status; not revalidated for this distribution)
- linux: done 1ec18a2d (inherited historical status; not revalidated for this distribution)
- what: Every on/off choice on the board is a toggle button that shows its state by colour and explains itself on mouse-over.

## F99 Plan first writes a plan file; a finished plan is archived
- windows: done d39d486e (inherited historical status; not revalidated for this distribution)
- linux: done b77fa799 (inherited native VSCodium development-host evidence across revisions). An approved two-step plan ran from its card and was archived on completion. A one-step plan ran without a file. A variables plan remained available for reuse. A later check opened inline setup from a card with a recorded plan. On the final tested build, the planning reply and forced continuation both carried the full Haiku model ID. The same session's next Stop after a one-shot hook block recorded `stop_hook_active: true`.
- what: Plan first writes the approved plan to a plan file, keeps the card's chosen Claude model during planning, and archives a finished plan.
- ui: "Planning prompt" "What a Plan first card is sent: this text with your task in it. A plan of two or more steps goes to workflows/ as a file, so Run a plan… lists it." "Run this plan now" "Run the plan this card wrote. It shows the steps first; nothing starts until you press Run."

## F101 Prompt row: Load handoff
- windows: todo (inherited project status)
- linux: todo (inherited project status)
- what: A row above the prompt box holds Run a plan… and Load handoff; Load handoff puts a chosen handoff file from the repository's handoff folder into the prompt box.
- ui: "Load handoff" "Pick a handoff doc from docs/handoffs/ and put its text in the prompt box. Nothing starts."

## F102 Right-click a helper button to pick its provider, model and effort
- windows: todo (inherited project status)
- linux: todo (inherited project status)
- what: A right-click on a helper button (Refine draft, Improve prompt, Use answers, Review, Finish) opens a menu to pick the provider account, model, effort and, for Finish, permission mode that action uses by default.
- ui: "Right-click to pick another provider, model or effort." "Right-click to pick another provider, model, effort or permission mode." "Card's Claude account" "A Claude account" "Stop at a conflict" "On this account the conflict resolver runs only with Bypass permissions, because nothing can keep it from pushing here. The commit message is written here either way." "This helper runs without tools, so it has no permission mode." "Your pick: {}. Right-click to change it." "{} · {} effort" "Provider, model and effort for {}" "Provider" "Card's account" "Selected account" "Default" "Permissions" "Reset to default" "Refine draft uses {} · {}; Improve prompt uses {} · {}" "Refine the draft again with the answers shown, suggested ones included"

## F103 Error log for Review and Finish
- windows: done 8845279 (inherited historical status; not revalidated for this distribution)
- linux: done a147963 (inherited historical status; not revalidated for this distribution)
- what: Every Review or Finish that ends without completing is recorded as one line in the board's error log with its stage, provider, model and redacted error output, and can be opened from the notice.
- ui: "Show log" "Open the Entomatical Output channel, where each Review or Finish that did not complete is logged"

## F104 Everything stays inside the workspace
- windows: done c6002d0 (inherited historical status; not revalidated for this distribution)
- linux: done ccfac2b (inherited historical status; not revalidated for this distribution)
- what: Entomatical runs only in a saved workspace whose folder is a git repository's top folder, and keeps its worktrees and temporary folders inside that workspace.

## F105 Battle Royale
- windows: todo (inherited project status)
- linux: todo (inherited historical status; not revalidated for this distribution)
- what: Battle contestants share a starting commit. Selecting a winner authorizes delivery of that contestant.
- ui: "Battle Royale" "Cards to shut down: {} · runs: {}" "Yes" "No" "Estimated water about to evaporate: {} litres" "Yes, I'm sure! Now make them fight!" "Attention, crawler! Press this and {} models fight over your one prompt at top effort, each in its own card terminal. Your wallet has been notified. It is crying." "The \"I can't write a decent prompt so I'll throw {} models at it\" button. Go on, you've earned it. Not really." "Press me, coward. {} models, one prompt, and not a single brain cell involved. Yours, specifically." "{} models doing a job one could do, because you can't make a damn decision. Classic you." "For when one model ignoring your vague garbage prompt isn't enough. Now {} of them can ignore it at once." "Click here to set fire to {} models' worth of tokens. Very mature. Very adult. Very broke." "Oh, you again? Fine. {} models, one prompt, and your bank account as the guaranteed loser." "Side effects include {} times the bill and zero times the competence on your end of the keyboard." "Hire {} geniuses to clean up the mess you typed. They'll still blame you. Rightly." "Go ahead, press it. Nothing says \"senior developer\" like {} AIs doing your homework while you eat crisps." "WARNING, CRAWLER! Put the mouse down and step away from the button, you absolute walnut." "Oh look, it's you again. Bored? Broke? Both? Let's find out." "Congratulations, genius. You found the most expensive button in this whole damn extension." "Hey, dumbass. Quick reality check before you set your money on fire." "Wow. Couldn't pick one model, so you're hiring all of them? Peak leadership." "Listen up, you magnificent waste of electricity." "Ah, Battle Royale: the button for people whose prompts are too weak for one model." "STOP. Read this. Yes, actually read it. I know that's hard for you." "Back for more? Your bank called. It wants a restraining order." "Alright, big shot. So your prompt deserves a whole damn tournament now?" "Is this a good idea? No. Proceed anyway, like you always do?" "Any sane developer would press No. So, Yes?" "Your call, champ. It's always your call, and look where that got you." "Press Yes if you hate money. Press No if you own one working brain cell." "Go on. Make the worst decision of your afternoon." "Proceed? I'm not your mother, but she'd say no too." "Think it over. Ha, kidding, you never do. Proceed?" "Yes or No. Even you can manage two buttons." "Last chance to pretend you're a responsible adult. Proceed?" "Do it. I dare you. Coward." "Here is what you're about to do. One: every running card on every board in this window gets 30 seconds to save its work. Two: they're shut down and parked in Review, where you can resume them later if you can be bothered. Three: leftover agent processes are hunted down and killed. Four: {} absurdly expensive models get your one prompt, every permission, and nobody to stop them." "Here is what you're about to do: {} absurdly expensive models get your one prompt, every permission, and nobody to stop them. Your running cards are left alone, so they get to fight the newcomers for memory and rate limits too." "New achievement: Money Is No Object! Oh, you must be SO rich. Your reward: the same answer, {} times, slightly different." "Achievement unlocked: Can't Pick A Model! {} answers incoming, and you'll still copy-paste the wrong one." "Bold. Stupid, but bold. {} models are sharpening their knives over your half-baked prompt." "You actually pressed Yes. Of course you did. {} times the tokens, same old you." "Fantastic. {} frontier models are about to read the prompt you wrote in four seconds. They're embarrassed for you." "Achievement unlocked: Climate Villain! {} data centres just sighed in unison." "Oh good, you're committed. To being wrong, mostly. {} contestants are warming up." "Brave little crawler. {} models enter, one answer survives, and you still won't read it properly." "Look at you, CEO of {} robots and still unable to name a variable." "Yes? Really? Fine. {} models, one prompt, and a bill you'll pretend not to see." "Yes, burn my money!" "Yes, I have no self-control!" "Yes, I'm an idiot, release them!" "Do it, I hate my wallet!" "Yes! Let the bloodbath begin!" "Fight, you expensive bastards!" "Yes, and I won't read any of it!" "Unleash hell (and the invoice)!" "Yes, I'm sure, stop judging me!" "The arena is being swept while you read this."

## F106 Tokens per passed task (the board's Model efficiency line removed; the prompt outcome report kept)
- windows: done c6002d0 (inherited historical status; not revalidated for this distribution)
- linux: done 1ec18a2d (inherited historical status; not revalidated for this distribution)
- what: The board's Model efficiency box, its tokens-per-passed-task line and `ledger.js compare --board` were removed on 26 November 2026: with most Done cards unverified, the numbers showed which work each model was given rather than how efficient it was. Each card's outcome (passed, failed or unverified) is still worked out for the run record and the prompt outcome report. The prompt outcome report joins Create and Battle receipts by allocated card ID. A restored draft recovers its helper attribution from host evidence. A helper without supporting evidence is marked unknown. The report reserves recorded IDs first. An older receipt without an ID contributes only when its prompt prefix matches one remaining card and no other receipt competes for that card.
- ui:

## F107 Refine draft: a handoff becomes a task prompt
- windows: done c6002d0 (inherited historical status; not revalidated for this distribution)
- linux: done 80f4016 (inherited historical status; not revalidated for this distribution)
- what: Refine draft recognises a handoff file in the prompt box and turns it into a task prompt.
- ui: "Handoff detected: writing a task prompt from {}." "Handoff mode: a task prompt for a new session, written from {}. Apply replaces the handoff in the box."

## F108 A card's work reaches the main folder every three turns
- windows: done c6002d0 (inherited historical status; not revalidated for this distribution)
- linux: done b84d640d (inherited project status)
- what: A card's work is delivered to the main folder at a set number of turns and at Review, so work parked in a worktree stays visible. A board delivers one card at a time; Finish, Merge and Discard wait for a delivery under way, and a Merge or Discard of a card that Finish already holds is refused.
- ui: "In main folder" "Delivered {}: {} files, commit {}. Entomatical brings this card's work into the main folder every {} turns and when it reaches Review." "Delivered {}: {} files, commit {}. {}" "Not in main folder yet: {} changes" "Next delivery in {} turns, or when this card reaches Review. Finish delivers it now." "Automatic delivery is off (entomatical.deliver.everyTurns is 0). Finish delivers it." "Not delivered: {}" "Delivery refused {}: {}" "Not in main folder yet: {} change{}" "Entomatical does not deliver this card by itself. Its work reaches the main folder when it is finished."

## F109 Improve keeps its specification through Add task and resume
- windows: done d39d486e (inherited historical status; not revalidated for this distribution)
- linux: done (inherited historical status; not revalidated for this distribution)
- what: An Improve result shows the settings the task will run with, and the exact improved specification is kept through Add task and resume. Resume records one launch for the first turn or one resume for a continuation. Opening a busy or waiting session or clicking again during dispatch adds no receipt.
- ui: "Runs with your settings: {}" "Capabilities: Provider defaults (the account's own MCP servers, skills and plugins, as the provider is set up). Improve does not change these settings." "Settings changed after Improve ({}). Improve again to keep the improved specification, or send the text as written without it." "Your draft changed after Apply, so it will be sent as written, without the improved specification. Improve again to keep it." "The improved specification could not be saved, so the text will be sent as written, without it." "Improved spec r{}" "Accepted from Improve prompt: {}{}. Settings: {}.{} Capabilities: {}." "Set by the form's options: {}." "Plan first on Codex runs Astra at ultra effort." "Delegation defaults to Bypass permissions." "Settings changed since Improve" "Prompt differs from the improved specification" "The saved specification no longer renders to the text that was accepted." "The first prompt no longer contains the accepted text." "Specification unreadable"

## F110 Capability profile choice (strict profiles blocked until verified)
- windows: done d39d486e (inherited historical status; not revalidated for this distribution)
- linux: done (inherited historical status; not revalidated for this distribution)
- what: Tasks can pick a capability profile (MCP servers, skills and plugins per provider); strict profiles stay blocked until their enforcement is verified.
- ui: "Capability profile for new task" "Capabilities: Provider defaults (the account's own MCP servers, skills and plugins, as the provider is set up)." "Provider defaults" "{} ({}) r{}" "Blocked: {} r{}: {}" "Show all" "{} r{} runs with exactly its manifest." "Profile {} r{} · blocked" "Profile {} r{}" "Pinned {} r{}; later edits of the profile do not change this card." "Provider defaults" "Run with Provider defaults instead" "Drop this card's strict capability profile and inherit the account's own MCP servers, skills and plugins. You see the list first; the choice is recorded on the card."
- ui: "Choose a capability profile" "The saved capability profile is unavailable or changed. Choose a capability profile for this draft."

## F111 Governed runs: delegable profiles, execution leases, assignments, submissions, project view
- windows: done d39d486e (inherited historical status; not revalidated for this distribution)
- linux: done 1ec18a2d (inherited historical status; not revalidated for this distribution)
- what: A root orchestrator can start a governed run with explicit limits, delegable profiles, execution leases, assignments and submissions, shown in a project view.
- ui: "Approve as a governed run" "Active executions (root, coordinators, workers, judges)" "Direct active children per card" "Delegation depth" "required" "Children may use {}" "Default child profile" "No default (each add names one)" "Governed run" "No defaults: the team limits are an open decision (O2). The master plan proposes 6 active, 3 direct children and depth 2; type your own." "Profiles children may use" "Only your Finish on the root takes a governed run to the target, after the board's readiness check; push is a separate choice there. Children reach the root's branch by Integrate (Merge on the child). Delivery and finish self stay off." "Choose at least one profile children may use" "Approve as a governed run: execution leases, delegable profiles, assignments and submissions" "Project: {} running · {} queued · {} waiting · {} blocked · {} ready to integrate · {} decisions" "Governed · {} of {} active" "Governed run: at most {} sessions at once, {} direct children per card, depth {}. Children may use {}{}. Only your Finish reaches the target, after the readiness check; delivery and finish self stay off." "Governed · submitted {}" "Governed · {}" "{}Profile {}{}{}. Merge integrates its submitted commit into its opener's branch after the readiness check; it never reaches the target by itself." "Governed run {} has no root on the board; this card is blocked." "Card of governed run {}." "Children of this governed run may use this profile; it is pinned when you press Approve" "{} · blocked" "Why {} is blocked on {}"

## F112 Governed integration and Finish: revision-bound readiness, separate push, operation recovery
- windows: done d39d486e (inherited historical status; not revalidated for this distribution)
- linux: done 6178625e (inherited historical status; not revalidated for this distribution)
- what: A governed run integrates each child's submitted commit and finishes only after a revision-bound readiness check; pushing is a separate step and interrupted operations can be recovered.
- ui: "Governed · conflict in {}" "Governed · integrated {}"

## F113 Milestone council: saved members, fixed packages, independent read-only judgments, reconciliation and the readiness gate
- windows: todo (inherited historical status; not revalidated for this distribution)
- linux: done 0bd7c705 (inherited historical status; not revalidated for this distribution)
- what: A saved milestone council gives independent read-only judgments on fixed review packages and reconciles them before the readiness gate.
- ui: "Council: {}" "Council…" "Council" "No council" "{} r{} ({} member{})" "Council member {} · {} round {}" "Saved councils unreadable: {}" "{}. Members: {}. At most {} rounds per checkpoint without a pass; unavailable members: {}. Finish re-checks every pass against the current candidate and target." "Convene a checkpoint, read the full council record, or decide after the round limit" "A saved council (workflows/councils.json) reviews the checkpoints it lists, read-only, before your Finish; pinned when you press Approve" "Read-only review of one fixed council package for governed run {}. Its judgment counts only if its worktree stays unchanged; it opens no cards."

## F114 Run evidence: archive manifest, retained evidence, Export and measurements by role
- windows: todo (inherited historical status; not revalidated for this distribution)
- linux: done 0df09a31 (inherited historical status; not revalidated for this distribution)
- what: Archiving a run writes a manifest of its retained evidence, which can be exported, with measurements by role. The comparison CLI accepts both task ledger formats and reports zero runs for an empty board. Archive and operations directories are optional. The CLI validates card status and outcome fields, archive evidence kinds, and operation receipts before counting runs. An archive filename must name its master, with an optional timestamp suffix. Each operation ID can occur only once per archive. Unreadable or invalid inputs produce an error naming the source.
- ui: "Export" "The run's export as JSON: exact specification, settings, profile, harness, source and review identities, retained evidence with its gaps, and tokens by role (unknown stays unknown); secrets redacted"

## F115 Identifier rename: `entomatical` settings, commands, folders and extension id; an unmoved old folder stops the board
- windows: done d39d486e (inherited historical status; not revalidated for this distribution)
- linux: done 430189b2 (inherited native VSCodium checks in isolated development hosts). An old workspace folder and an old home folder each blocked the board with one migration error. After each disposable cutover, reloading the same window showed its queued fixture card. The home marker survived its move. Coverage was limited to these fixtures and the development build.
- what: Settings, commands, views, data folders and environment variables use the lower-case `entomatical` identifier; a data folder left under the old identifier stops the board and names the migration step.

## F116 Run a plan setup
- windows: done d39d486e (inherited historical status; not revalidated for this distribution)
- linux: done 7667e6f0 (inherited native checks of v1 plans in isolated VSCodium development hosts). Pointer and keyboard checks covered setup, graph edits, Save As cancellation and collision, cross-plan presets, stale-source refusal and draft restoration after cancel and reload. A checks-only run used scripted webview controls and real worker and helper sessions. In real Claude model-reviewed runs, the preset preserved the target reviewer’s edits permission at launch and resume. All four roles ran. Plan-level Stop interrupted a worker and Resume restored the original sessions through delivery readiness. A preview-only retest showed Claude plan mode for the judge in both disclosures. With an edits reviewer and no scribe, changing the sole worker from edits to bypass changed the warning count from zero to one.
- what: Run a plan shows assignments before approval and identifies incompatible saved steps before Start.
- ui: "The reviewer may open additional cards within this run’s limits." "Run a plan setup" "Cannot load this plan: {}" "View original plan file" "Worker defaults" "Apply defaults to all steps" "Review and standing roles" "Run summary" "Review effective run settings" "Run plan" "Cancel plan" "Save dependency edits as new plan" "Setup" "Steps" "Dependencies" "Presets" "Saved preset" "Preset name" "No saved presets"

## F117 Allow delegation on an existing card
- windows: done d39d486e (inherited historical status; not revalidated for this distribution)
- linux: done c375855a (inherited native VSCodium development-host checks). An existing Review card received the delegation brief in its terminal, posted a note and submitted a plan that showed an Approve button. The converted card, a plan, its step and a Done card all omitted Allow delegation from their menus. A native editor session ran the staged CLI by its absolute path and received its own queued brief once. A second read returned an empty list.
- what: Allow delegation on a card's menu lets its agent propose work and manage children after approval.

## F118 A renamed or moved workspace folder keeps its cards
- windows: done d39d486e (inherited historical status; not revalidated for this distribution)
- linux: done a19883b7 (inherited VSCodium development-host evidence). After the closed workspace was renamed, the saved worktree followed it. Resume restored the same conversation, Open focused its terminal and Finish landed the work after Git worktree repair. A headless board check also verified all five saved path fields.
- what: Cards keep working after the workspace folder is renamed or moved: their saved paths into the board's folder follow it.

## F119 A plan step may open its own cards
- windows: todo (inherited project status)
- linux: done 34a9c1dd (inherited project status)
- what: A plan step marked `mayOpen` is a coordinator that may open its own cards; the step is accepted only when every card it opened is Done or cancelled. The effective settings identify each step with that permission.

## F120 An orchestrator closes a card whose work has landed (`board.js finish <id>`)
- windows: done d39d486e (inherited historical status; not revalidated for this distribution)
- linux: done b161fe8b (inherited native VSCodium development-host checks). An earlier real Codex root closed a landed child and received a refusal for an unmerged child. The post-merge run repeated both with a synthetic controller, approval and child records. A live writer kept its worktree through refusal. Retry after exit removed it without moving main. With a vault configured, Finish used local main, refused a child outside it and made zero helper calls.
- what: `board.js finish <id>` lets an orchestrator close a card whose work is already in the target branch; it never commits, merges or pushes. A stopped writer can delay removal. Once the writer exits, the caller can retry cleanup. In a vault-configured repository this command checks the local branch and leaves uploads to the user.

## F122 Sync models: a provider's model list from the provider
- windows: todo (inherited historical status; not revalidated for this distribution)
- linux: todo (inherited project status)
- what: A Sync models button asks one provider which models it lists now and updates that provider's model list: Codex `model/list`, Antigravity `agy models`, Grok `grok models`, and for Claude the Anthropic API `/v1/models` with ANTHROPIC_API_KEY (without the key the sync says so and nothing changes).
- ui: "Models" "Sync models" "Provider to sync models for" "Ask this provider which models it lists now and update its model list"

## F123 Model menus list every model by name and version; the default is named
- windows: todo (inherited historical status; not revalidated for this distribution)
- linux: todo (inherited project status)
- what: The new-task form and Run a plan setup list every model the provider's CLI lists, each with its name and version, and a listed exact id is stored and run as picked; a short name still runs the newest version (F92). The first entry names the account's default model where it is known ("Default: Fable 5.2") and stays "Default model" where it is not. The helper picks keep one entry per name, the newest version, labelled with it.
- ui: "Default: {}" "{} · hidden"

## F126 Set up this workspace: one click instead of setting it up by hand and reloading
- windows: todo (inherited project status)
- linux: todo (inherited project status)
- what: Set up this workspace creates the repository and saved workspace needed by the board.
- ui: "Set up" "Make the workspace file, a git repository and a private GitHub repository, then reopen the window"

## F127 Attach a file or paste an image into a prompt box
- windows: todo (inherited project status)
- linux: todo (inherited project status)
- what: Attach files and paste images into the task prompt.
- ui: "📎" "Attach files" "Attach files: each file's path goes into the text for the session to open. You can also paste an image or a copied file into the box."

## F128 Settings gear; speech settings in Settings; the Mic opens them when speech is not set up
- windows: todo (inherited project status)
- linux: todo (inherited project status)
- what: The settings gear opens editor settings. The microphone opens speech setup when it needs configuration. Closing a board during setup cancels its request so another board can record on the first click.

## F129 A finished handoff leaves Load handoff; Write handoff asks a card for one
- windows: todo (inherited project status)
- linux: todo (inherited project status)
- what: Write handoff asks a card to prepare a handoff. Completing a card archives its named handoff.

## F130 Card parts off by default: the token counts, the prompts and each collapsible have their own setting
- windows: todo (inherited project status)
- linux: todo (inherited project status)
- what: Settings control the token counts, prompts and collapsible sections shown on cards.

## F131 Provider panels: Antigravity in its extension's panel, Grok in an extension the settings name, Claude without asking
- windows: todo (inherited project status)
- linux: todo (inherited project status)
- what: The board can open the provider's installed editor panel when the selected provider and mode support it.
- ui: "Run this task in a terminal inside its card instead of {}." "In {}, on the model and mode picked there." "In {}. The board cannot see that session: press Stop when its turn has ended." "Interrupted: the last turn ended without finishing. A follow-up continues it."

## F132 Panel or Terminal for an orchestrator card
- windows: todo (inherited project status)
- linux: todo (inherited project status)
- what: When adding or resuming a Claude orchestrator card, choose the Claude Code panel or the card terminal.
- ui: "Terminal" "Panel" "Where this card's session opens. Terminal: a terminal on the card, where the board types the card's notices. Panel: the Claude Code panel, where the session listens for them." "Where the new task opens" "Where the card resumes"

## F133 Done when applied with the draft: Apply pins the prompt and its criteria, Add task saves them on the card
- windows: todo (inherited project status)
- linux: todo (inherited project status)
- what: Apply saves the proposed prompt and its Done when conditions together. Add task records both on the card.
- ui: "No Done when was proposed: {}{}" "The applied Done when is still in place. Run the helper again to refresh it with the draft." "This Done when could not be saved. Run the helper again to apply it with the draft."
- ui: "Done when, proposed with this text" "Evidence: {}" "Suggested check: {} (not run)" "Evidence still to collect" "Note: {}" "kept from the Done when you applied" "from your request" "new, proposed by the helper" "No Done when was proposed: {}" "Shown only: sending a follow-up does not change the card's Done when." "This Done when could not be saved, so Apply will not keep it." "Applied with the draft." "Apply pins it with the prompt; Add task then saves it on the card and sends it to the session." "Changes from the Done when you applied: {} kept{}." "The applied Done when has more than ten conditions, so it was not sent with this request and is not kept here." "The applied goal is kept; the helper proposed: {}" "Kept although the helper left them out: {}" "Not in workflows/checks.json, so not suggested: {}" "Apply Done when" "Keep your draft as it is and pin this Done when with it" "Done when applied with this draft ({}). Add task saves it on the card and sends it to the session." "{}Your draft changed after this Done when was applied. Refine or improve the draft again for a refreshed Done when, which keeps these conditions, or remove it to add the task without one." "Not sent." "Remove Done when" "Add the task without this Done when. The draft stays as it is." "The Done when applied to this draft changed after this proposal was requested, so it is outdated. Run it again to get one that keeps the applied Done when." "Done when:"

## F134 Done when evidence on the card: Pass, Fail, Stale or Needs evidence per condition, edited and confirmed on the card
- windows: todo (inherited project status)
- linux: todo (inherited project status)
- what: Each Done when condition shows its evidence and check status on the card and can be edited and confirmed.
- ui: "Edit" "Save" "Cancel" "No Done when." "Done when (one condition per line; add [check: name] to prove one with a check)" "Pass" "Fail" "Stale" "Needs evidence" "Confirmed" "Met" "Not met" "By {}" "Not confirmed" "Log" "Confirm" "Attach" "Clear" "Done when" "Save this Done when on the card. Earlier results of a changed condition turn Stale; its checks run again when the work comes to Review." "The output of {} from the card's last check run" "Confirm this condition yourself: say what shows it is met. Saved with your name and the current commit; it turns Stale when the work changes. It never releases an automatic integration." "Confirm this condition with a file as its evidence (a screenshot, a log, a report)" "Remove your confirmation of this condition" "Change this card's Done when. Put [check: name] after a condition to prove it with a check from workflows/checks.json. Results for a changed condition turn Stale."

## F136 Hand Back: a card the user took over goes back to the board
- windows: todo (inherited project status)
- linux: todo (inherited project status)
- what: Hand Back returns a taken-over card to the board so pending notices can be delivered.
- ui: "Hand Back" "Give this card back to the board. Its open session is closed, and the board sends it what was waiting."

## Not UI
- ignore: "Enter" "Escape" "Tab" "{}px" "{}:manage"
