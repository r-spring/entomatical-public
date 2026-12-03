# Entomatical user guide

This guide covers Entomatical 0.8.39. Availability and native verification vary by provider, editor and operating system. Start with the [README](https://github.com/r-spring/entomatical-public#readme) for prerequisites and VSIX installation.

## Set up the workspace

Entomatical needs three things in the window before the board runs: a folder open, that folder a git repository's top folder (`git init`), and the window saved as a workspace (**File → Save Workspace As…**, a `.code-workspace` file). If any is missing, the board shows "Entomatical needs a saved workspace with a git repository folder." followed by the steps to fix it; reload the window afterwards. In a multi-folder workspace the first folder holds the board.

All worktrees and temporary folders stay inside that folder, under the git-ignored `.entomatical/`: worktrees in `.entomatical/wt/<card>`, temporary folders in `.entomatical/tmp/`. Each card's sessions and acceptance checks get `.entomatical/tmp/<card>` as `TMP`, `TEMP` and `TMPDIR`, deleted when the card is finished or deleted; helper calls use `.entomatical/tmp/helpers`, dictation `.entomatical/tmp/speech`, and `npm test` in Entomatical's own repository `.entomatical/tmp/t-*`. A marker file, `.entomatical/tmp/ENTOMATICAL-TEMP-ROOT`, makes git (through `GIT_CEILING_DIRECTORIES`), `board.js` and the board's own searches stop there, so nothing made below it is taken for the repository or board above.

## Set up a provider

Install the provider's CLI and complete its sign-in before starting work. It must be reachable from the editor's environment. An editor extension alone does not supply the standalone CLI Entomatical needs. Use available model/effort choices rather than a fixed model list. Provider access and usage remain your responsibility.

| Provider | Session setup | Limits |
|---|---|---|
| Claude Code | Use `claude`. Where its editor extension is installed, tasks open in its panel: the first Start turns panel mode on and says which setting it changed. **Card terminal** on the form keeps a task in a terminal; **Entomatical: Open Tasks in Claude Code Panel** turns panel mode on by hand. | Panel mode configures Entomatical's process wrapper. CLI/editor upgrades can change this integration. |
| Codex | Use a separately installed `codex`. Sign in through **Entomatical: Add Codex Account** or the CLI. Tasks open in Codex's editor while the Codex extension is installed, else in a terminal. | One local Codex account. Hook and repository-trust approvals may be needed. |
| Grok | Use its CLI and signed-in profile; the board's Grok connection controls start browser login. | On Linux and macOS, where the Grok extension (`pawelhuryn.grok-vscode-phuryn`) is installed, Entomatical points its `grok.cliPath` at the Grok relay (`~/.entomatical/entomatical-grok`, which runs the real `grok` named in `~/.entomatical/grok-inner`) and says so once; after a window reload, ordinary tasks open a new session in the Grok panel, in the task's worktree, with the prompt shown there as a quoted line, on the model and mode picked in that panel. **Stop** on the card reaches that session. After a window reload, **Focus** loads the card's conversation into the Grok panel again, with its earlier prompts shown as quoted blocks. Elsewhere, and with **Card terminal** ticked on the form, ordinary tasks use a card terminal and the agent's default model/effort. Unattended runs use the agent protocol and advertised choices. The relay relies on how the extension talks to its CLI, which an extension update can change. |
| Antigravity | Use `agy` and **+ Connect Antigravity** for its Google sign-in. | Shared local sign-in. Where the Antigravity extension is installed, ordinary tasks open a conversation in its panel, in the task's worktree, on the model and mode picked in that panel; **Card terminal** on the form keeps the card terminal. Unattended runs use the agent protocol. Choices depend on CLI discovery. The panel integration uses the extension's commands and its local server, which an extension update can change. |

Grok and Antigravity terminals clear inherited API credentials to use their selected local sign-in. Initial prompts travel as process arguments, visible to local processes with permission to inspect them. Card-terminal output is held in memory and can be lost after reload or a new terminal start.

Use **Where the task opens** beside **Add task** or **Start** to choose **Panel** or **Terminal** when the provider panel is available. Claude and Codex use VS Code's integrated terminal. Antigravity opens in VS Code's Terminal panel. Grok opens in an editor tab. **Card terminal** embeds the terminal in the task card.

### Claude panel and history

Entomatical sets `claudeCode.claudeProcessWrapper`. A Windows launcher starts the shared Node wrapper; Linux runs the wrapper directly. Ordinary calls pass through; board launches receive the task worktree, hooks, account folder and prompt. A pre-existing wrapper is recorded and chained.

Entomatical hard-links Claude transcripts into the repository's project history and, where needed, the selected account's history. These are additional names for the same transcript, not copies or transferred logins. Board conversations can therefore appear in local panel history before and after worktree cleanup. Launch files retain task/account information for reopening.

**Entomatical: Switch Claude Account** or **Use in IDE** changes the account for new Claude panel chats by updating `CLAUDE_CONFIG_DIR` in Claude Code's `environmentVariables`, preserving other entries. Existing sessions keep their accounts; reload if the panel shows the previous one. Browser login can land on the account already signed into the website: verify the reported identity. Login management runs the provider CLI; web settings open with the browser's current account.

### Codex startup and approval

On Windows with `chatgpt.runCodexInWindowsSubsystemForLinux` enabled, Entomatical discovers the first WSL distribution whose name starts with Ubuntu and uses `codex` on its login PATH. Otherwise discovery uses `entomatical.codexPath`, then `chatgpt.cliExecutable`, then `codex` on PATH. It does not use the Codex extension's bundled CLI. Reload after changing the CLI path or WSL setting.

If WSL does not answer at startup, Codex tasks fail to start rather than silently switching to Windows Codex. **Check Now** requests another check; Entomatical also retries in the background at thirty-second intervals. When WSL answers again, use **Reload Window**. Windows Codex also refuses to resume a session recorded in WSL; enable the WSL setting and reload to resume it there.

When the WSL distribution has a running systemd user manager and `systemd-run`, Entomatical launches Codex in a scope with a memory limit of 33% of the VM and a 2 GiB swap limit. It requests an 85% combined memory limit for its Codex slice and sets `OOMPolicy=continue`. Without that user manager or command, Codex launches directly without these limits. These settings do not guarantee recovery from every out-of-memory condition.

Identity, models, effort and rate limits come from the CLI's app-server protocol. Entomatical can ask you to approve its status hook and trust the repository. Codex writes approved settings through its configuration API. Declining leaves the card queued; unrelated hooks retain their own approval requirements. A changed Entomatical hook definition asks again.

With the Codex extension installed, Entomatical configures a relay that preserves the previous CLI and shares Codex's app-server. Reload VS Code after the relay is enabled. **Panel** opens the conversation before the first turn and receives Ask and Auto approval requests there. Ask starts read-only, Auto starts with workspace-write, and Bypass starts with full access and approval set to never. Judge and research cards always start with a read-only sandbox. **Terminal** runs interactively in the worktree with Stop and Resume. If Entomatical cannot connect to the panel, an explicit Panel card stays queued so you can retry or choose Terminal.

When a Codex editor card reaches Review, use **Focus** to bring its conversation forward. The card stays in Review. **Resume**, beside it, sends `Resume.` to start another turn.

When resuming an older editor conversation, the board reapplies the selected permissions in a terminal on the same thread if it cannot confirm the editor started that thread with the required sandbox and approval policy. An ordinary older card without a permission selection can still reopen in the editor. An unrecognized saved permission blocks Start and Resume until corrected.


## Create a task

Choose a title, prompt, account and optional model/effort. **Default** leaves the provider's choice. The session's own model picker can still change that session.

New cards auto-start unless `entomatical.autoStart` is off. Positive `entomatical.maxRunning` limits automatic starts; `0` means no limit. Manual **Start** can go ahead despite that limit. A failed auto-start leaves the card saved for retry.

Start creates or reuses `.entomatical/wt/<id>` on `task/<id>`. Subtasks branch from their parent. Worktrees separate working copies; they do not restrict tools, accounts or access beyond the session's permission settings. Found external sessions need not have board-created worktrees.

**Card terminal** embeds a resizable terminal. Ordinary Antigravity and Grok cards open in their provider's panel when available. Grok's panel requires the relay. With no provider panel, an ordinary Antigravity card opens in VS Code's Terminal panel and Grok opens in its card terminal. **Focus** brings the session into view. Continue the conversation or answer a request directly in the panel or terminal.

**Plan first** is Claude-only for an ordinary card's first turn. It restores the selected permission mode after that turn or plan approval. It is unavailable for other providers and does not replace orchestrator approval. Ticked, the form shows the **Planning prompt** the card is sent (`docs/orchestrator/PLANNER.md` with your task last): after you approve the plan, the card writes it as a plan file in `workflows/`, so **Run a plan…** lists it.

### Titles and prompt helpers

The automatic-title checkbox currently reads **Haiku title**. A typed title wins and avoids its helper call. With no title, the checked option generates a name using a provider-specific helper; unchecked, the prompt's first line is used. The UI label does not imply one helper model across providers.

**Rename** and **Generate title with Haiku** use provider-specific naming paths. Claude terminal sessions can use `/rename` while idle; a session in another window must be renamed there. Saved-title readback does not guarantee immediate live-tab synchronization; reopening a Claude tab may be needed.

**Refine draft** turns a rough request into an editable task prompt. It brings the deliverable and permission boundaries forward, groups scattered requirements, and carries corrections and exceptions into the proposal. A clear request can come back unchanged. If the helper needs a decision, it can ask up to three questions. Work already authorized can stay in the proposal with the remaining decision reserved for you. **Apply proposal** puts the wording in the input box and pins its proposed Done when for a new card. You can edit it, keep your draft or restore the original. **Show progress** opens the helper tab and shows the selected model. You can cancel a call, and unfinished calls time out after ten minutes. Drafts and finished proposals survive a webview reload.

**Improve prompt** prepares an execution prompt on the selected account's refinement helper, with a Done when that keeps any conditions already applied. Apply and Restore refuse to overwrite intervening edits; contradictions are reported without applying anything. It uses quota, does not start work, and has no established guarantee of improving results.

### Completion rules

A task's Done when is written with its prompt, by **Refine draft** or **Improve prompt**. The new-task form has no separate Done When button (removed on 28 November 2026), and **Add task** calls no model for one.

- **Propose.** A Refine or Improve result lists the Done when it proposes under its text: the goal and numbered conditions, each with its evidence and either a suggested check from `workflows/checks.json` or “Evidence still to collect”. When a Done when is already applied to the draft, the proposal keeps its conditions and says which are new.
- **Apply.** **Apply** (or **Apply Done when** when the draft was already clear) pins the text and its Done when together under the prompt box. The pair survives a reload. **Restore original** brings back the pair applied before; **Remove Done when** drops it and leaves the draft.
- **Add task.** The card gets the applied Done when as its one completion record, and the session's first prompt ends with the same conditions. If you edit the draft after Apply, Add task and Battle Royale are held (“Not sent.”) until you refine or improve again, or remove the Done when.
- **Raw Add task.** A prompt no helper shaped is added as written. The card has no Done when until you write one with **Edit** on the card.
- **On the card.** Each condition shows **Pass**, **Fail**, **Stale** or **Needs evidence** and where that came from: its check's last run (with **Log**), the last Review, or your own **Confirm** or **Attach**. **Edit** changes the conditions; results of a changed condition turn Stale.
- **Delegated work.** An orchestrator's child whose conditions name checks is integrated only when each of those is Pass on its current clean commit. A card that depends on it starts after that checked commit is merged into the parent's worktree. Your own confirmation does not release this gate.

Cards made before this change keep their Done when, the line naming who wrote it, and their checks; Review reads them as before. An orchestrator can still ask for a written rule for a child (`board.js add --autoRule`, Fable at high effort) or pass one in a rule file.

An orchestrator's checks run in the worktree at Review, with running/passed/failed states, **Retry checks** and logs under `.entomatical/checks/<id>`. Generated commands judged to change files or reach the network are dropped with a warning. This is not a general sandbox for sessions or workflow commands. Passing checks do not prove task acceptance by themselves.

### Review against Done when

**Review** appears on a card that has a Done when and work to look at. A reviewer model (Fable on Claude, the newest Astra on Codex, at medium effort; the agent's default model on Grok and Antigravity) reads the card's diff and untracked files against each Done when condition. It uses account usage and runs only when you press it. While it runs the card shows “Reviewing…”.

- **Done** (green chip), **Not done** or **Unsure** (orange chip) is the verdict; the card lists the findings.
- On Not done, **Accept prompt** sends the reviewer's prompt to the card's session, or puts it on the clipboard when the session cannot take it.
- On Unsure, answer the reviewer's questions (each starts with a suggested answer) and press **Send answers** to review again. It is off while the card is not in Review (its session is running again, say); your answers are kept until it is back.
- **Open findings** opens the review's findings, reasoning and prompt in an editor tab.

An orchestrator that runs `board.js finish self` is reviewed the same way at its Stop, and on Done the board finishes the run by itself (“Finishing: …” on the card, then **Open report**). The verdict is a model's judgement, not proof the work is right.

## Status, review and integration

For a whole-run review, the board also lists requirements from your original request and subsequent human instructions. A missing deliverable keeps the run open. If you withdraw a requirement, use the exact waiver shown in the review question. Finish checks the current scope again before delivery.

| State or hint | Meaning |
|---|---|
| Queued | Saved; waiting for start, dependency or capacity. |
| Running | Session activity is being observed. |
| Needs input | Open the session to address a permission or interaction request. |
| Review | A turn ended or the session stopped without its normal completion hook. Assess the work. |
| Done | Marked done or completed through integration/cleanup; discarded work is distinguished in dependency handling. |
| Asked you something | A heuristic detected a question in the last reply. |
| Quiet / Repeating | No recent activity or repeated identical tool input. Neither stops work or changes state. |

Prompt/tool hooks generally indicate Running, permission requests Needs input, and turn completion Review. Exits/interrupts have provider-specific handling. Cards show prompt/reply excerpts, latest reply, activity times and recorded workers. Quiet starts after ten minutes without activity and becomes orange at twenty; Repeating detects five identical consecutive calls. These hints are not diagnoses. A worker ending a turn does not establish its goal was achieved.

Notifications open board-created sessions that need input or ended a turn; found sessions do not notify. `entomatical.notifications` controls them. The Done column starts collapsed. Secondary actions are in **More** or the card's native context menu; use source control for diffs.

### Stop, resume and switching

On a Codex card connected to the panel relay, **Focus** opens the conversation in Codex. Type your next message there. **Stop** interrupts the active turn, including one started in Codex's own composer. A permission request or question still needs an answer in the Codex panel.

**Stop** ends ordinary terminal sessions and their children; closing a Claude panel ends that panel session. Background/editor interruption is provider-specific. Stopping does not integrate work.

Claude/Codex can resume provider conversations when the session identity is available. Codex terminal Resume uses the tracked thread ID, otherwise the newest session for that worktree. A resume without SessionStart retains the original ID; a different thread selected through `--last` is not necessarily followed.

**Resume on a Grok or Antigravity terminal card starts a new conversation in the same worktree**, with a reminder that earlier work remains. Existing agent-protocol conversations have separate resume and history behavior.

**Switch account** is an operational recovery control on unfinished cards. Terminal sessions require confirmation before stopping; other panels/windows must be closed there. Cross-provider changes start a new conversation in the existing worktree after confirmation. Claude account changes can retain the conversation through a transcript hard link. An unavailable assigned login causes start to fail rather than silently selecting another.

### Integration actions

Inspect the worktree's actual diff and untracked files first.

| Action | Consequences |
|---|---|
| Mark done / Reopen | Change status without committing, merging or pushing. |
| Merge | Integrate the committed branch into the repository's current branch, then remove its worktree/branch. Refuses live sessions, running checks, uncommitted task work or tracked destination changes. Does not push. Parent commits may be included with a subtask. |
| Finish | Confirm a concrete plan that can close the session, commit remaining files, integrate upstream, **push**, update the local branch, notify related sessions and remove the worktree. Without upstream, integration is local. If the card's own work is still running (its session mid-turn, a subagent, a Codex first turn, its acceptance checks), the plan's first step names it, and Finish stops it only after you confirm; its notice afterwards says the work was stopped and that what it had written was committed as it was. It refuses work it cannot stop (a turn in Codex's editor, or a provider panel the board cannot drive): stop it there first. It never stops another card: while other cards of the card's run are still running it refuses, and you stop them or wait. |
| Discard worktree | Remove worktree/branch and discard unmerged work after confirmation. |
| Delete task | Remove the card, optionally discarding the worktree too. |

Finish can invoke Claude for commit messages or conflict resolution, even for another provider's task; those calls require Claude access and use quota. A later failure reports the step and earlier actions, keeping the worktree where applicable. Earlier commits/pushes are not automatically undone. Finish/Merge can also write to linked context below.

On Windows, Finish ends every process that still has the card's worktree folder open, then confirms it has gone before it removes the folder. That includes a process using the folder as its working folder, one with a file inside it open, and one running a program stored there. It does this right after closing the session (before commit and merge) and again just before the folder is removed. Discard, Merge and a run's cleanup do the same, but only when no session the board knows uses the folder, this card's or another card's. Only Finish ends another card's session, or one no card holds, that runs in the folder, once the card's own session has closed. Each process ended is listed in the card's timeline ("Ended 2 processes that still had its folder open: node.exe (process 12), …").

Finish never ends the VS Code window the board runs in, an app with a visible window (File Explorer, an editor) or a part of one, Codex's shared server (unless the folder is its working folder), or a git command of the board's own (a git the board itself runs there, left to end by itself). If one of those still has the folder open, Finish keeps the worktree whole and names it: "…because the folder is still open in explorer.exe (process 12: an app with a window, which Finish does not end). Close it. Then press Finish again: it only retries the cleanup." If nothing it can end is found (the system's and other users' programs cannot be read), it says so and asks you to wait a moment before pressing **Finish** again.

On Linux, Finish does not end these processes. It still refuses while a process has its working folder inside the worktree. On Linux, and for a Codex running in WSL, Finish still closes a Codex card's verified local MCP helpers as before, which needs Python 3 with `psutil`; if another session uses the folder or helper ownership is unclear, it keeps the folder and records the reason.

## Larger jobs

Cards can exchange high-priority messages across Claude, Codex, Grok and Antigravity. A parent checks its inbox between steps. A direct send can wake a running Codex turn, appear after a Claude tool call, or wake a listening card. The sender gets confirmation when the board queues the message. For confirmation that a person or agent acted on it, ask the recipient to reply.

In **Battle Royale**, each contestant starts from the same Git commit. Their work stays on their branches through turns and Review. Open **Finish** on the contestant you want and confirm the selection. After that result lands, the other contestants cannot deliver into the same contest.

For a dynamic delegation plan, expand **Submitted plan** to read the text you are approving. If you change a limit, choose **Preview limits**, review the updated values, then **Approve**. A changed or missing plan file requires the planning card to submit it again.

Use one card for a bounded job. **Run a plan…** executes known steps in `workflows/<name>.plan.json` or private `.entomatical/workflows/<name>.plan.json`; starter plans live in `workflows/`. Variables and per-item steps are supported. Choose a plan to open its setup. **Setup** contains variables, worker defaults and optional review roles; **Steps** shows each step and its exceptions; **Dependencies** and **Presets** hold the optional editors. The run status and **Review effective run settings** stay available as you switch sections; **Run plan** creates a plan card and its step cards only when validation succeeds. The dependency editor supports drag or move buttons and explicit dependency changes; **Save dependency edits as new plan** saves those edits separately. Personal settings presets contain execution choices, not task text or variables. Cancel returns to your ordinary task draft. A changed source must be selected again. A version 2 plan (governed assignments, typed inputs) does not use the setup: it asks for each input, then shows a preview with dependencies, checks, roles and the effective manifest, and **Run** there is the approval.

Ready steps may wait for capacity. Check-based review can automatically integrate passing steps into the plan branch; model review adds a reviewer. Final Finish remains separate. When a run finishes, its plan file normally moves to `archive/` in its folder (committed on main for `workflows/`), so the list shows only plans not yet run. A plan with variables stays available for reuse, a version 2 plan stays where it is (another run is refused unless it is marked `reusable`), and a changed source file is not archived by that run. A plan chosen outside the workflow folders stays where it is.

An **Orchestrator** plans and divides work as results arrive. Approve its root plan, scope and caps before workers open. Limits cover open/total cards, depth and follow-ups; budgets depend on available measurements. Automatic watchers require explicit approval opt-in, consume slots/model calls and are not enabled by older approvals. Optional judge, scribe and research roles have scoped duties. A judge verdict does not mark work Done. Board child cards and provider-native subagents are distinct.

An orchestrator on a Claude account opens in a terminal on its card unless you pick **Panel** beside **Allow delegation**, or beside **Resume** on its card. In a terminal the board types the card's notices: a child settled, a message, the plan's approval. The board cannot type into the Claude Code panel, so there the session runs `board.js listen` under Claude Code's Monitor tool, and each notice wakes it. A Monitor lasts 30 minutes at most; the session starts it again. While nothing listens the card shows **notices waiting**, and the session can read them with `board.js receive`.

Some unattended paths default to **Bypass permissions**. Scope instructions do not create a technical sandbox. Run policy `noSync` exports `ENTOMATICAL_NO_SYNC=1` for cooperating external hooks; it does not block networking, suppress hooks that ignore it, or disable linked Asana/Obsidian writebacks.

Run menus offer Pause, Resume, Stop and Archive run. The installed board supplies CLI instructions to its task sessions. Source contributors can inspect `tools/board.js`, `src/plan.ts`, `workflows/` and the runtime role briefs `docs/orchestrator/BRIEF.md` and `docs/orchestrator/REVIEWER.md` for advanced behavior.

## Optional context links

Ordinary cards need neither Asana nor Obsidian. Choose the source with **Entomatical: Choose Context Source** or `entomatical.contextSource` (`none`, `asana`, `obsidian`). Changing the selection does not unlink existing cards or stop their completion writebacks. Unlink cards separately.

**Asana:** use **Entomatical: Set Asana Token** and **Entomatical: Choose Asana Project**. `ASANA_PAT` takes precedence over SecretStorage. Link an existing task or create one when requested. Bounded descriptions/recent comments enter session context. **Finish or Merge posts a comment with up to 3,000 characters of the last reply; Mark done does not.** Existing task names/descriptions are not edited/deleted. Lists are bounded and report truncation. Clearing the project stops list refresh but does not unlink cards.

**Obsidian:** choose a vault/folder accessible to the extension host, link a Markdown note or choose **New Obsidian note**. Up to 6,000 characters enter session context. **Finish or Merge appends up to 3,000 characters of the last reply; Mark done does not.** Existing text stays and deleted notes are not recreated. Discovery lists up to 500 notes, excluding hidden folders/symlinks. **Entomatical: Refresh Obsidian Notes** reloads it; the card's **Obsidian note** menu changes/unlinks a note.

Linking after a conversation started does not retroactively send its context. A writeback failure warns without undoing integration. Using linked context sends that content to the selected coding provider in the prompt.

## Optional speech

Speech is separate from coding-provider access. Speech settings are in VS Code's Settings under Entomatical → Speech: open them with the gear in the board's title bar, or **Entomatical: Speech Settings**. Select Local Whisper, Local Parakeet, OpenAI, Groq or Deepgram as the provider; the links in the settings' descriptions choose the folder and model or set the API key. A **Mic** click while speech is not set up opens these settings and says what is missing. Enable editor microphone access. Linux needs `arecord` from `alsa-utils`; Windows uses the packaged recorder. Local engines/models are separately installed.

### Dictate into a terminal

Focus a running VS Code terminal and press **F8**, or run **Entomatical: Dictate into Terminal**. F8 again stops recording and inserts any final transcript. The transcript goes to the terminal selected when recording began, even if focus moves. Entomatical inserts it as pasted text without pressing Enter. Review it before submitting it to a shell or coding agent. Closing that terminal cancels dictation and discards late text.

This uses the same saved speech provider, model, API key and microphone as board dictation. The status bar shows recording/transcription progress; **Entomatical: Cancel Dictation** cancels it. F8 is bound while a VS Code terminal has focus; it is not a shortcut inside the board's embedded card terminal. If `terminal.integrated.sendKeybindingsToShell` is on, turn it off to use the shortcut. Entomatical adds its command to the global `terminal.integrated.commandsToSkipShell` setting so the shortcut stays in the editor. Live microphone acceptance for this shortcut remains pending on Windows and Linux.

### Dictate into a terminal

Focus a running VS Code terminal and press **F8**, or run **Entomatical: Dictate into Terminal**. F8 again stops recording and inserts any final transcript. The transcript goes to the terminal selected when recording began, even if focus moves. Entomatical inserts it as pasted text without pressing Enter. Review it before submitting it to a shell or coding agent. Closing that terminal cancels dictation and discards late text.

This uses the same saved speech provider, model, API key and microphone as board dictation. The status bar shows recording/transcription progress; **Entomatical: Cancel Dictation** cancels it. F8 is bound while a VS Code terminal has focus; it is not a shortcut inside the board's embedded card terminal. If `terminal.integrated.sendKeybindingsToShell` is on, turn it off to use the shortcut. Entomatical adds its command to the global `terminal.integrated.commandsToSkipShell` setting so the shortcut stays in the editor. Live microphone acceptance for this shortcut remains pending on Windows and Linux.

**Whisper:** **Entomatical: Choose Local Speech Folder**, then **Entomatical: Choose Local Speech Model**. Live dictation needs compatible `whisper-cli` and `whisper-stream` plus a Whisper GGML model. Parakeet/VAD models are excluded; a recognized header cannot establish full-file integrity.

**Parakeet:** select its own folder and TDT GGML model; files beside Whisper can be discovered automatically. It never substitutes the Whisper executable/model. It records until Stop, silence or its limit, then transcribes locally with automatic language detection. **Entomatical: Parakeet Tools** exposes threads/GPU/device, segment diagnostics, quiet output, multi-file transcription and text export. Use **Entomatical: Parakeet: Show Installed CLI Help** to inspect the executable's options; codec support varies by build.

**Cloud:** select the service and run **Entomatical: Set Speech API Key**. Keys are per-provider in SecretStorage; **Entomatical: Remove Speech API Key** removes the selected key. Audio uploads after recording stops. Charges, quota, retention and model availability follow that service. Coding sign-in does not supply speech API credentials.

`entomatical.speech.language` accepts a language code or `auto`; Parakeet detects automatically and ignores it. `entomatical.speech.silenceSeconds` sets local silence stopping, from 0.5 to 60 seconds. Microphone recording is bounded to two minutes, with a separate transcription timeout. Failure never silently switches engines/services. Retired saved providers, including Claude dictation, resolve to Local Whisper without deleting the old setting; this migration behavior is distinct from failure fallback.

Local record-then-transcribe uses temporary audio/transcript files and attempts cleanup afterward. Parakeet details contain speech and local paths; capture is in memory until replaced/shutdown, but opened/saved documents may persist in editor backups. Local audio processing does not keep later submitted coding prompts local.

## Usage and settings

**Claude usage.** The Accounts row and picker label tiers such as `max_20x` as reported by Claude Code. The CLI tier alone cannot confirm account verification. The board shows account-wide percentages and withholds a window when its meters disagree. Model-specific meters such as Fable’s weekly limit are outside these totals.

Automatic account switching requires measured usage below 95% for both windows, or a CLI meter list that reports only weekly meters with account-wide weekly usage below 95%. If a valid list reports no applicable meters, Refresh clears the earlier numbers. A missing endpoint in any finished run makes that window’s total unknown for the task. Other windows with complete readings still contribute to their own totals.

Refresh records when Entomatical received the CLI reply. Claude Code 2.1.331 can reuse a snapshot less than 60 seconds old. After a failed upstream fetch it can also return cached named readings without the original observation time. Two successful refreshes can therefore repeat one observation. They cannot independently establish how much allowance a turn consumed. The board marks its local reading stale after fifteen minutes and awaits another reading when a reset passes. If the CLI request itself fails, the board shows the error and retains the earlier reading.

Codex reports the usage windows for its plan. For SuperGrok, Accounts shows the percentage used from the shared weekly allowance, the reset time when available, and when the board last read it. Refresh queries the selected Grok profile without starting a model turn. Cards can read the same figures with `board.js accounts`. The Grok and Antigravity rows also show local session token totals. Antigravity needs SQLite in the editor’s Node runtime for those totals. [Grok usage limits](https://docs.x.ai/grok/faq#how-do-supergroks-weekly-usage-limits-work)

**Session details** separates available input/cache/output measurements from context fullness. Codex counts reasoning inside output and does not report cache writes. Worker model/effort appears only when recorded. The Claude ledger's **Efficiency summary** reports calls per prompt, mean/last context and token share after the first completed turn, not quality. Unsupported/unread ledgers show **No ledger data yet**. The local ledger CLI, `node ~/.entomatical/ledger/ledger.js`, supports `summary <session>` and `compare --since <date>`; use your home-directory equivalent on Windows.
| Setting | Purpose |
|---|---|
| (all) | The gear in the board's title bar opens them in VS Code's Settings. |
| `entomatical.autoStart`, `entomatical.maxRunning` | Automatic starts and capacity. |
| `entomatical.memory` | Linux only. Set `claude`, `codex`, `grok`, or `antigravity` to a size such as `6G` or to `auto` (available memory minus 2 GiB, rounded down to MiB with a 4 GiB minimum). The default is `{}`, which leaves each CLI wrapper's default in effect. Applies to new terminal, card-terminal and headless sessions and to Claude panel launches. Codex panels pick up changes when their app-server next starts, and Grok panels (through the Grok relay) when their next session starts. The Antigravity extension panel manages its own processes. |
| `entomatical.notifications` | Session notifications. |
| `entomatical.quietStartup` | Restore board/session focus, close secondary sidebar and turn off Codex open-on-startup; on by default. |
| `entomatical.codexPath` | Codex CLI override. |
| `entomatical.antigravity.terminal.*` | VS Code's default terminal profile opens Antigravity terminal cards. Set `shellPath` and optional `shellArgs` to use another local shell. The shell needs Node.js on `PATH`. Set `preserveFocus` to keep keyboard focus where it was when the terminal opens. |
| `entomatical.contextSource`, `entomatical.asana.project`, `entomatical.obsidian.folder` | Context selection/locations; existing links remain. |
| `entomatical.speech.*` | Provider, paths, models, language, silence and Parakeet controls. |
| `entomatical.orchestrator.enabled`, `entomatical.orchestrator.caps` | Enable coordination and set enforced limits/optional measured budgets. |
| `entomatical.orchestrator.childNotifications` | Child notifications; off by default. |
| `entomatical.orchestrator.claimAfterMinutes` | Idle-holder takeover threshold. Takeover (F95) is checked live on Windows; the Linux check is still pending. |

## Troubleshooting

- **Missing CLI/account:** verify installation/sign-in in the editor environment and refresh Accounts. Check Codex path/WSL settings. An editor extension alone is insufficient.
- **WSL is not answering:** use **Check Now**, recover WSL if necessary, then accept **Reload Window** when it answers. Shutting WSL down also ends its other running processes; preserve work before doing so. Entomatical will not switch these tasks to Windows Codex.
- **WSL is not answering:** use **Check Now**, recover WSL if necessary, then accept **Reload Window** when it answers. Shutting WSL down also ends its other running processes; preserve work before doing so. Entomatical will not switch these tasks to Windows Codex.
- **Waiting at start:** inspect provider folder-trust and hook approval in the session. One hook approval does not approve others.
- **Worktree start failure:** inspect Git's error, existing branches/worktrees and Windows path length. Preserve remaining files before cleanup.
- **Read-only board:** another editor window owns the repository's board. Use it or close that owner; ownership transfers when it closes or stops refreshing.
- **Generic Codex tab:** saved thread naming and tab naming differ. The observed Codex extension may show the correct conversation header but a generic tab. Use header/card identity. Terminal mode gives new tasks a separate task terminal; it does not migrate or repair existing editor tabs.
- **Missing found session:** Claude discovery uses undocumented session registry files. Codex discovery uses Linux process/session matching and is Linux-only; it is not universal discovery. Found Codex sessions can move to Done when closed.
- **Speech error:** check recorder/microphone, executable/model compatibility or selected cloud key/quota. Failure does not trigger fallback.
- **Passed checks, wrong result:** examine the requirements and actual output; checks prove their assertions, not the entire goal.

For development checks and their limits, see the [development guide](https://github.com/r-spring/entomatical-public/blob/main/docs/development.md). Report reproducible bugs in [GitHub Issues](https://github.com/r-spring/entomatical-public/issues); use the [security policy](https://github.com/r-spring/entomatical-public/blob/main/SECURITY.md) for suspected vulnerabilities.
