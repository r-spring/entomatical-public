# Changelog

Source changes are listed below. Check [GitHub Releases](https://github.com/r-spring/entomatical-public/releases) for published releases and any attached packages.

## Unreleased

- **Global Focus Board command (`entomatical.focusBoard`)**: Press `Ctrl+Alt+E` (`Cmd+Alt+E` on macOS) or run *Entomatical: Focus Board* from any tab to focus the board for immediate `j`/`k` navigation (F200).
- **Codex & Grok automatic usage-limit failover**: Multi-account Codex and Grok cards automatically fall back to the next non-limited priority account instead of waiting an hour (F201).
- **Deterministic Finish push-race retry**: Transient `cannot lock ref` / `atomic push failed` push races automatically fetch, merge cleanly, and retry without spawning an agent or opening a premature PR (F202).
- **Stale-window reload banner**: Shows a dismissible `Newer version vX.Y.Z installed` banner with **Reload window** when a newer build is installed on disk (F203).
- **Context-budget Handoff link**: Warm/hot context meters (`>=65%` or `>=100k` tokens) on active cards now include an inline **Handoff & switch** button (F204).
- **Zero-LLM duplicate-work warning (`FR-09`)**: Alerts in the New task composer (with an **Open card** jump) and on `board.js add` / `new-task` when a draft overlaps an active card's feature ID, path, or title without blocking Start (F205).
- **New card from selection**: Highlighting reply or prompt text on an open card offers **New card from selection** beside Copy-on-select to prefill a fresh subtask without auto-starting (F206).
- **Plain-word Timeline & open-todos cue**: Timelines translate tool calls into plain words (`running tests (pass)`), fold consecutive identical events (`Read ×6`), and flag Review cards that stopped with unchecked agent todos (F207).
- **Live-line heartbeat & subagent progress**: Running card live lines show elapsed command time, last-output age (`cmd 4m12s · output 3s ago`), and `N/M subagents` progress ticking in place every second (F208).
- **Position-locked Live Lanes & Review Rounds**: Hovering a Lanes column holds background reorders until released, and an opt-in **Freeze batch** toggle holds newly arrived Needs you/Review cards for **Next round** (F209).
- **Full Antigravity prompt, reply & tool capture**: Antigravity conversations extract structured prompts, tool calls, errors, and final replies into `.entomatical/events/<id>.jsonl` and `.entomatical/index/cards.jsonl` for Activity strips and `board.js search` (F210).
- **Native subagent child cards for all providers**: Passive native subagent child-card tracking now covers Codex, Grok, and Antigravity alongside Claude, and error/limit-ended subagents settle cleanly out of Running (F211).
- **Visible in-card terminals for board-run Grok & Antigravity**: Delegated child and plan-step cards on Grok and Antigravity run in visible in-card terminals with Stop, input, and Resume, retiring unattended hidden ACP runs (F212).
- **Account limit burn-rate ETA**: The Accounts popover displays an inline `runs out ~HH:MM` estimate beside usage meters burning fast (`>=20%` used, positive slope, before reset) with zero model calls (F213).
- **Zero-token Handoff extraction & indexing**: Load handoff extracts `## Handoff prompt` and referenced paths when present, and `board.js search` / F180 prompt buttons index `docs/handoffs/*.md` (F214).
- **Read-only transcript viewer tab**: Open Review and Done cards offer **View transcript** to inspect saved `.jsonl` or event-log turns in a read-only editor tab without spawning or resuming a session (F215).
- **Opt-in diff review action**: Review cards offer **Review diff with…** in the card menu to open a standalone visible read-only card scoped to the branch's `git diff` on any account and model (F216).
- **Public-release hardening**: Launch/API billing and past-due subscription failures surface actionable notices instead of raw exit codes, settings cover automatic account failover (`entomatical.accounts.autoFailover`) and retention pruning (`entomatical.retention.doneDays`), and public export CI runs a clean-`HOME` smoke check (F217).
- **Card order** has its own group in Settings: a drop-down per column with Longest in this column first (Review and Needs you start on it), Latest activity first, Newest card first and Oldest card first (F197).
- Lanes: **drag a card up or down** to put it where you want it, or press Alt with an arrow key. A button in the column heading undoes it (F197).
- Lanes: **resize any card** by its bottom edge, a column by the gap beside it, and the open card by its left edge. A taller card shows more of its newest answer. Double-click an edge for the automatic size (F197).
- **Conversations open with your other tabs.** A Claude Code, Codex or Antigravity conversation opens in the editor group that holds your other conversation tabs, instead of sometimes making a new group on the right. Settings › Entomatical › Tabs changes it for each provider (F196).
- **Any card delegates, on any runtime.** `board.js add` opens a subtask with any provider, model, effort and account, from any card; a subtask may open its own. A child's permission is never wider than its parent's, and only the cards above a subtask control it. Only a primary card (one with no parent) acts on other cards (F189, F193).
- **`board.js new-task`** is the Add task form for a card: a separate card that stands on its own, named when untitled, with `--plan-first`, `--handoff F` and `--attach a,b` (F193).
- **`board.js run-plan <plan.json>`** is Run a plan…: `--setup F.json` takes the setup screen's fields and `--preview` shows what Run would make without running (F193).
- `entomatical.orchestrator.caps` lists each cap in Settings; the default `total` is 100 (was 600).
- The approval card scrolls through the submitted plan to **Approve**. Refreshing the same proposal keeps it open at the line you were reading.

## 0.11.0

### Changed

- **No hidden sessions.** A Claude or Codex card the board runs by itself (a card another card opened, a plan's step, judge, scribe or reviewer) now runs in the terminal inside its card, where you can watch it and type; it no longer runs out of sight. Its session opens for each turn and closes a few seconds after the turn ends; the last screen stays on the card. A reload of the window interrupts a turn that is running. Grok and Antigravity cards the board runs still go over ACP for now. The stop after repeated refused calls (F91) is removed: such a card asks in its terminal.
- **Plan first** writes a plan file instead of starting the task (F78). Switched on, **Add task** adds the card and starts nothing; a planner works in its own tab beside the board, showing what it was sent, each file it reads, its thinking and its answer. It can read the project and cannot change it. The plan is saved to `workflows/` and committed on `main`, so **Run a plan…** lists it and the card gets **Run this plan now**. A planner that needs an answer asks on the card, up to three questions with a suggested answer each. It works on every provider, and the arrow beside the switch picks its provider, model and effort.
- A Claude Code or Codex card's session is given, at its start, the lessons digest of the repository it works in (`.claude/retrospective/library/QUICKREF.md`), when the repository has one (F182).
- A refinement is sent the opening of `AGENTS.md` where a repository has one, and of `CLAUDE.md` where it has none. A plan step's "Do not touch" line names both files.
- The `ab-reviewer` and `ab-test-gate` sub-agent types are gone; four `ab-*` types remain.
- The board's status order is **Queued, Running, Review, Needs you, Done** in every look (it was Needs you, Review, Running, Queued, Done): Lanes' lanes and counters, Inbox's filters and list, Table's rows and chips, and Focus's counts and side lists. Table's side bar line reads "Sorted by status, Queued first".
- Lanes: a lane with no cards folds to a narrow rail, as Done does, and opens again with its first card. The lanes that have cards share the width, up to 480 px each.
- A card whose last reply asked you something is shown in **Needs you** instead of Review, with its "Asked you something" line. It keeps Review's actions (Focus, Finish, Create PR). Grok, Antigravity and background Codex cards are now detected as well.

### Fixed

- A Claude task the board starts shows its title on its Claude Code tab. The card took the title Claude Code writes for the session, but the tab stayed untitled: Claude Code tells its panel a session's name, not a title it generated itself.
- The editor tab of a Grok task started on **Terminal** reads "Grok" and the card's title, and follows the title when it changes. It read "agy" and the prompt's first line.

### Removed

- **Improve prompt** is gone from the New task form, with the saved specifications, the card chips and the evaluation set that belonged to it. It did not work well enough to use. **Refine draft** is unchanged.
- Plan first's first turn in Claude's plan mode, with its "Plan" chip, and on a Codex account its switch to Astra at ultra effort and its own planning prompt (`docs/orchestrator/PLANNER-CODEX.md`). A Plan first card no longer starts a session to plan.

## 0.10.2

### Added

- Appearance settings (F178): color presets (Follow VS Code, Vivid, Soft, Color-blind safe, Monochrome), colors for the five statuses, the board itself, Bypass and the activity strip, density, corner radius, stripe and edge widths, Needs you tint (reaching Table rows, Focus's hero and card buttons as well), layout widths, which marks show, board size, fonts, animations, card terminal font, size, cursor, scrollback and height, and the quiet, long-waiting and recent-prompt numbers. The Theme picker offers Color preset, Density, Size, Card terminal settings, and Reset appearance under the looks. Every default leaves the board as it was.
- Done-card index (F181): when a card reaches Done the board records its title, prompt, changed files, commit, the feature and backlog ids it names and its session's last message in `.entomatical/index/cards.jsonl`, with no model. `node ~/.entomatical/board.js search "<words>"` lists the Done cards nearest those words, and `board.js index --rebuild` builds the index again; cards finished before this are indexed on the first start.
- Prompt buttons (F180): **Fix**, **Build**, **Review** and **Investigate** under the composer's prompt box write a full prompt from the words in the box and from what the board finds in the workspace (the error log, the backlog, recorded decisions, the feature register and related Done cards); nothing starts. The prompt lands at once. What was only found by matching words joins it about five seconds later, after one call to Claude Opus at low effort has kept what really bears on the request (`entomatical.prompts.checkLeads`, on by default). With an empty box they offer a list to pick from. Each gathered part can be taken out, and **Undo** puts the draft back.

### Changed

- Lanes: **New task** and **Search cards** moved from the board's top row to the title bar of the board view and of the board tab, before Theme and Settings, and the row's own Theme and Settings buttons were removed. Search cards opens VS Code's own input box at the top of the window, and the lanes follow what is typed there, in the side bar too.
- Needs you and Review list the card that has waited there longest first, instead of the most recently changed one. Pinned cards still come before the rest, and the other groups keep the newest first.
- Cleaned up retired internal plans, handoff archives, and legacy check catalogue entries.

### Removed

- The composer's fill-in **Templates** (Bug fix, Code review, Refactor, Test coverage). The prompt buttons take their place.

## 0.10.1

### Changed

- Replaced the extension and Activity Bar icons with the new cerulean **Dimensional Plane** icon (`media/icon.png` at 256×256 and matching monochrome `media/icon.svg`), and set a matching dark cerulean Marketplace `galleryBanner`.
- Overhauled UI settings and theming, highlighted Claude references in orange, and styled Bypass permissions warnings in light red.

### Removed

- Removed the "What changed" away digest, unread dots, and the Unread-only filter.

## 0.10.0

### Added

- **GitHub issues and Pull Requests:** Choose **GitHub** as a context source (`entomatical.contextSource`) to link cards to open issues via the `gh` CLI, refresh with **Entomatical: Refresh GitHub Issues**, and preview and create Pull Requests from Review or Done cards (**Entomatical: Create Pull Request**).
- **Unified usage-limit lockout and Availability:** Accounts and models that hit a usage limit are locked out and greyed out across the host, workers, board CLI and webview, with an Availability block on the board, Antigravity 5-hour and weekly usage bars from `agy usage`, and per-model Antigravity effort levels in every menu.
- **Board attention, pinning, templates, review evidence and activity:** Added away digest and unread markers, card pinning and extended filters, keyboard navigation (`j`/`k`, arrows, Enter, Escape) and accessible menus, compact **Review evidence** beside Merge and Finish (changed files, check status, direct **View diff**), reusable task-type prompt templates, long-waiting/stale cues, an observed **Activity** strip with context budget cues, agent todos and touched files, and a daily usage rollup with optional reset-time scheduling.
- **Theme switcher and agent colour key:** Added a **Theme** button and **Entomatical: Choose Theme** command, plus an agent colour legend and customizable `entomatical.agentColors.*` settings.
- **Automatic folder trust:** Added `entomatical.terminal.autoTrustFolder` to pre-trust a card's folder in Claude Code, Codex, Grok and Antigravity configs before opening a terminal.
- **Local-first workspace setup with host choices:** Workspace setup now offers **Local** (default, no GitHub account or remote required), **Private**, or **Public**, with host/network choices (**GitHub**, **GitLab**, **Forgejo**, **Bitbucket**, or **Radicle**) for remote setups.
- **Strict capability profile verification:** Added post-start transcript attestation, persisted config revision handling, and strict launch recipe wiring.

### Changed

- Simplified the new-task composer UI and mirrored Antigravity and Grok model, effort and permission menus.
- Moved **Start terminal** into the card context menu, placed **Finish** beside **Focus** on Review cards across all providers (ahead of **Resume** on ended-terminal Review cards), auto-fitted card popups to content, and closed floating pop-ups on click-away without triggering elements behind them.
- Cards across providers move to **Needs you** when paused on interactive questions.
- Orchestrator child cards finish automatically upon completion.
- Decluttered the Command Palette by scoping context-specific commands, and overhauled board, extension, hook, wrapper and webview performance (keyed reconciliation, `statePatch` IPC, CSS containment, PTY/xterm batching, lazy startup, `cardSummaryCache`, O(1) indexing, and coalesced git refreshes and persistence).

### Removed

- Removed Battle Royale and Battle Arena (extracted to a standalone repository).
- Retired per-card Done when completion rules and automated Review against Done when (settings kept deprecated for backwards compatibility with older cards).
- Removed Antigravity panel/terminal switching on cards, obsolete `takenOver` state, and legacy cutover scripts.

### Fixed

- Prevented Antigravity language server disconnects on reload and extension restart, recovered editor tabs when Focus/open fails, kept Antigravity swarm and Grok terminal cards in Working, and honoured active-child flags and SQLite `not_fully_idle` when tracking Running state.
- Protected worktree-only submodule commits across Merge, Finish and delivery, and hardened Finish conflict-resolver scoping, untracked/secret staging guards, merge abort, `--ff` and target-branch safety, Windows launcher resolution, wrapper launch-key checks for resume and strict-profile launches, speech environment isolation, and Linux helper pruning.
- Fixed a webview load `ReferenceError` in `defaultUsage`, persistent Stale filter chip toggle, filter clearing/scoping, high-contrast CSS, table agent-tag layout, `localTime` formatting, idempotent card-owned helper release on Stop/Cancel/Delete/shutdown, and keeping `codexPanelRuns` across handoffs.

## 0.9.1

### Changed

- Restored the status and provider colour skin across all four board looks: a status stripe on the left edge, a provider bar on the top edge, coloured provider badges and names, status accents on filter chips, Inbox navigation and Lanes counter tabs, orange emphasis on **Needs you** cards, and muted titles on **Done** cards (with high-contrast theme overrides).

### Fixed

- A card in the Antigravity or Grok panel shows **Focus** first again. In 0.9.0 the one button on its summary was **Start terminal**, and pressing it replaced the card's conversation with a new one.
- An Antigravity card keeps one conversation. **Continue in terminal** opens the panel's conversation in a terminal with everything in it, and **Open in panel** takes the card back. While the panel still shows the conversation as it was before the terminal added to it, Open in panel says so and offers Reload Window.
- **Resume** on an ended Antigravity terminal opens the same conversation again. Before, it started a new one and told it the earlier work was in the worktree. This also holds for a terminal an earlier version started: its conversation is found by the card's worktree.
- A card that lost its panel conversation to Start terminal in 0.9.0 gets **Open in panel**: the conversation was never deleted.
- Continue in terminal does not stop at agy's first-run welcome screen (colour scheme, imports) when agy's own terminal has already been set up on the machine.
- A start in the Antigravity panel right after a window reload no longer fails with "does not offer" the card's model while the panel is still listing its models.

## 0.9.0

### Added

- The board comes in four looks. Choose one under Settings › Entomatical › Themes (`entomatical.theme`). Lanes is the default, and the side bar and the editor tab use the same look.
- **Lanes:** a lane of short cards for each status, Needs you first, with Done folded to the side. An opened card shows in a drawer on the right.
- **Inbox:** one list grouped by status, with filters and usage on the left and the open card on the right.
- **Focus:** the card that waits on you fills the board. Previous card and Next card step through the others that wait, and the rest of the board is a short list beside it.
- **Table:** one row per card, sorted by status. A row opens in place under itself.
- **Search cards**, at the top of Inbox, Table and Lanes at full width, finds cards by title, session label, account, model, provider or status. Escape clears it.
- The usage button at the top of the board shows the accounts closest to a limit, orange from 75% and red from 90%. It opens Accounts over the board: each account's meters and sign-in, the default Claude account, Add account and Sync models. Close or Escape shuts it.
- A **Settings** button on the board opens Entomatical's settings.
- Accounts are a priority list. The up and down arrows on an account in Accounts move it among its provider's accounts, and the new-task menu, the account pickers and the helpers' fallback accounts follow that order.
- A Claude card that hits a usage limit carries on by itself: at its Fable limit on the newest Opus, at a 5-hour or weekly limit on the next account in the order that has room, with one notification naming both accounts. A card whose session is in another window still waits for Resume.
- When you tell a card to, it can stop, start, cancel or message any other card on its board. Each Claude and Codex session is told how when it starts.
- A Finish that stops offers **Close**, **Show Output** and **Try fixing it**. Try fixing it sends the card's session the error, so it can fix the cause and finish the card itself. The error log keeps the full cause of every Finish that stops.
- The command **Entomatical: Put Claude Code, Codex and Grok Settings Back** restores the settings Entomatical changed in those extensions. Run it in each profile before you uninstall.

### Changed

- Cards are short summaries until you open one: the title, its age, one status line (what the card is doing or what it needs from you), the agent and the main action. Click a summary to open the full card with its sections: Now, Plan, Cards in this run, Latest reply, Done when, Review, Agents, Prompts, Usage and Details. One card is open at a time.
- The new task form is now the composer. It stays closed until you select **New task**, and in Focus it is docked at the bottom of the board. Close or Escape shuts it and keeps the draft. Ctrl+Enter still adds the task.
- In the composer, **Mic** is now **Dictate**, 📎 is **Attach**, and the title switch reads **Auto title** (its tooltip names who titles the task). **Choose context source** sits under **Link to**, and **Run a plan…** and **Load handoff** sit under the prompt box. "Skips every check" shows under Permissions while Bypass is picked.
- At side bar width (under 720 px) each look draws a narrow layout. Lanes shows one lane at a time under five counters, and an open card fills the panel. Inbox shows the open card and the composer as pages of their own. In both, **Board** goes back. Table becomes a two-line list, and Focus stacks the waiting card above the lists.
- Needs input is now called **Needs you**.
- Errors show in a notice at the top of the board. **Dismiss** hides it until a different error arrives.
- In Accounts, **Log in** is now **Sign in**, and Refresh is the **Refresh usage** icon button.
- The card part settings under Settings › Entomatical › Cards now default to on, so an open card shows its prompts, details, agents and review. A value you set yourself is kept.
- The open card, the composer, the Lanes tab, the filter, the search and Done's fold are kept when the board reloads.
- A new task with no title starts at once under its prompt's first line. Its title goes on the card when it is ready.
- **Switch account** and the status bar account picker open at once, while the sign-in check runs.
- Without Node.js 18 or newer on PATH, Entomatical leaves the Claude Code, Codex and Grok settings alone and says why.

### Removed

- The five-column board and its collapsed stacks in the side bar.
- The Accounts fold that opened by itself while no card was running. Accounts opens only when you ask, from the usage button or Inbox's **All accounts**.
- The greyed "Not supported yet" providers in **Add account**. It lists Claude, Codex, Grok and Antigravity.
- Token counts on cards, and the `entomatical.cards.tokenCounts` setting that showed them.

### Fixed

- On Windows, Git, Node.js, the agent programs and the speech tools start by their full path from PATH, never from a copy in a card's folder.
- A card file or speech board that came with a repository starts nothing by itself, and the Claude panel takes a launch file only with the board's one-time key.
- A Claude card with an account no longer uses an API key or token from the editor's environment.
- A board file with a row that is not a card is set aside, and the board says which row.
- On Windows, Finish deletes a worktree that another program only watches, such as Codex's server.
- Stop on a Codex panel card with no turn running moves it to Review, Interrupted, instead of leaving it Running.
- A card that works again after a Done review shows Done, worked since.
- A Panel orchestrator gets its child cards' notices again.
- A Claude panel session no longer shows as a second card while its start waits.
- On Windows, Codex no longer uses the Microsoft Store PowerShell alias, which its sandbox cannot start.
- An Antigravity panel start no longer fails when Antigravity already has a project of the same name. The Antigravity helper and delegation menus list the models `agy models` lists.
- Smaller fixes from two code audits, among them Finish's and Merge's Git checks, the Linux Finish helper on Python 3.9, and milestone council members whose judgments were refused.

## 0.8.39

### Added

- A Start that fails is written to the error log with the step it reached. When Codex's panel cannot take a start, the error says why.
- Settings › Entomatical › Logging turns the error log on or off and sets its folder, its maximum size, and whether a full log is trimmed, rotated or left to grow.
- Every Grok model menu lists all the models of the account, and every Grok effort menu lists the effort levels of the picked model. A Grok terminal card takes an effort.
- Each Focus and Finish click writes its timing to the Entomatical Output channel.

### Changed

- The Panel or Terminal choice on Add task, Start, Allow delegation and Resume lists Panel first and starts on it.
- Without the Antigravity extension, an ordinary Antigravity task opens in VS Code's Terminal panel. The `entomatical.antigravity.terminal.*` settings choose its shell.
- With Title on and no title typed, a Claude task takes the title Claude Code gives its session. On a Claude account the toggle reads "Title: Claude Code".
- Refine draft and Improve prompt name their model on the button.
- The provider actions in the Accounts dropdown line up.
- Focus and Finish respond faster.

### Fixed

- The Claude panel's mode picker shows the permission mode picked on the card.
- Add task stops a dictation that is still running, so its late text stays out of the emptied box.
- Memory leaks, unbounded growth and smaller bugs found in a sweep of the whole code base.

## 0.8.38

### Changed

- Removed the board's Follow-up composer and menu command. Continue the conversation in the provider panel or terminal.
- Cards show a short session label above their title, and Review cards show Focus first.
- Selecting text on the board, in a helper tab, or in a card terminal copies it to the clipboard.
- Grok and Antigravity accounts use their provider colors.
- The Codex permission menu uses the same labels as the Codex panel.

### Fixed

- On Windows, Codex cards can open in the Codex panel. The task launch settings let you choose the launch surface.
- When a Claude Code panel command is missing, Entomatical activates Claude Code and retries once. If the command is still unavailable, it prompts you to reload the window.

## 0.8.37

### Fixed

- On Linux, Antigravity follow-ups from the board go directly to the card’s conversation with its selected model. Cards without a saved model use the first model in the board’s Antigravity menu.

## 0.8.36

The GitHub release includes the changes since 0.8.29. Antigravity cards open under the board project, use the selected panel model and can run in a dedicated CLI tab. Finish closes Grok panel sessions and releases helpers for nested Codex sessions. Dictation handles a board closing during microphone setup, and SuperGrok accounts show their shared weekly allowance.

The Linux x64 and Windows x64 downloads include only the current build output. The public source includes the build scripts, runtime sources, licenses and user guides. Download the matching VSIX and verify it against `SHA256SUMS`. [Release downloads](https://github.com/r-spring/entomatical-public/releases/tag/v0.8.36)

### Fixed

- Finish can release a Codex card’s helpers when its editor was launched from another Codex session.

## 0.8.35

### Fixed

- Finish closes a Grok card’s panel session before removing its worktree. Finished terminal cards release their terminal view and no longer show Start.

## 0.8.34

### Changed

- Without the Antigravity extension, ordinary Antigravity tasks open the interactive agy CLI in a dedicated editor tab. Select Card terminal to run it inside the card.

## 0.8.33

### Fixed

- Antigravity panel tasks use the model selected on the card for the first turn. The board reports a launch error when the panel cannot supply that model.

## 0.8.32

### Fixed

- New Antigravity tasks appear under the project for the board repository. Each conversation still runs in its card’s Git worktree.

## 0.8.31

### Fixed

- Antigravity opens its panel before Git prepares the task worktree. A progress notification stays visible during checkout, and the board sends the task once the worktree is ready.

## 0.8.30

### Fixed

- SuperGrok accounts show the percentage used from their shared weekly allowance and its reset time. Cards can read the same figures with `board.js accounts`, and parity checks use that weekly meter.
- Closing the board editor while Mic checks speech settings now cancels that request. The first Mic click in the sidebar starts recording, and a late settings result from the closed editor can no longer interrupt it or open Speech Settings.
- Linux and Windows packages now include only JavaScript emitted by the current TypeScript project, even when an earlier build left retired modules in the output directory.

## 0.8.29

### Changed

- The board hides **Queued**, **Needs input**, and **Review** when they have no visible cards. On a Codex editor card in Review, **Focus** opens the conversation and **Resume** starts another turn.
- **Refine draft** and **Improve prompt** can propose **Done when** conditions. **Apply** saves the prompt and conditions together. Each condition on the card shows its check result and can be edited and confirmed.
- When you add or resume a Claude orchestrator card, you can choose the Claude Code panel or the card terminal. **Hand Back** returns a card you took over to the board so it can handle waiting notices. Completed handoffs move to the archive.

### Fixed

- Plan approval records the proposal and limits you reviewed. Changed proposals need fresh approval, and an incompatible saved plan identifies the step to fix before it starts.
- Whole-run review accounts for follow-up instructions and child work. Finish delivers the revision that passed its checks. In a Battle Royale, only the selected contestant can deliver.
- On Linux, Finish releases verified helpers that still hold the card's worktree open.

## 0.8.28

### Fixed

- **Switch account on a card with running subagents (F41):** a card's subagents can run as Claude Code background sessions, which Claude Code's own daemon hosts and no window holds. The board refused them as "This session is open in another window", so a card whose account had reached its limit could not be moved. Switch account on the parent card now stops every background session it started and moves each one to the chosen account, where it waits in Review with Resume. Switch account and Resume on a background session's own card stop it and continue it on the board, and that card shows Resume where Open was. A background session's card that is resumed continues on the model it ran on. Rename and the other refusals on such a card say it is a background session and what works.

## 0.8.26

### Fixed

- **Board freezes with many cards (F68):** the board's redraw and its 3-second tick read the same Codex rollouts, account lists and session folders again for every card, and formatted every timeline time again. With 181 cards this froze the window's extension host for up to 5 seconds at a time, which made Claude Code's speech-to-text in that window slow or fail. Each is now read once per pass, and a formatted time is kept (25 November 2026). Every card's view is still built again on every redraw; that is in the request list as M-08.

## 0.8.25

### Removed

- **3D lattice tab (F121):** the command "Entomatical: Open 3D Lattice", its tab and the board code that served its Open card are gone. The lattice is being remade as a separate app (25 November 2026).

## 0.8.24

### Changed

- **Claude and Codex orchestrators run in their card terminal (F69):** a card added with Orchestrator ticked on a Claude or Codex account is no longer headless. It runs in the terminal inside its card, Open shows that terminal, and the board types plan approvals and "Child settled" notices into it. Grok and Antigravity orchestrators still run headless (18 November 2026).
- **Every card terminal watches for an unknown prompt (F89):** a selection prompt that no start-up answer matches and that stays 30 s becomes one "Waiting at: …" line in the card's Timeline, on every card terminal, not only a battle card's. Nothing is typed at it (18 November 2026).

### Fixed

- **Finish of a card whose worktree folder moved (F60):** when the card's folder is gone but git has its branch checked out in another worktree folder, Finish lands the work from that folder and deletes it, instead of failing to check the branch out again.

## 0.8.23

### Added

- **An orchestrator can close a card whose work has landed (F120):** `board.js finish <id>`, for the root of an approved run. The card is one of its run or one of your own, in Review with its session ended, its worktree clean and every commit of its branch in the target already (on the remote too, when there is one). The board removes that card's worktree and branch and marks it Done. Nothing is committed, merged or pushed, and the main folder is not changed; a card that needs any of those is refused and stays your Finish. Git-ignored files in that worktree are deleted with it, as with your Finish button.
- **A plan step may open its own cards (F119):** `"mayOpen": true` on a step of a plan file makes that step a coordinator under the plan card. It opens cards with `board.js add`, accepts them itself, and the board accepts the step only when every card it opened is Done or cancelled. The plan's reviewer and its plain steps still open none (17 November 2026).
- **Make orchestrator (F117):** right-click a card of your own and choose Make orchestrator. The card gets an orchestrator's rights with the default caps, and its session is sent the orchestrator brief. Nothing is approved by it: the session still proposes its run with `board.js plan`, and you approve it on the card (17 November 2026).

### Changed

- **The project is now called Entomatical** (16 November 2026). This first step renames what people read: the extension's display name, command titles, board and dialog text, and the living documents. Settings (`entomatical.*`), command ids, the `.entomatical` and `~/.entomatical` folders, `ENTOMATICAL_*` variables, file names and the GitHub repository keep the old name for now. Dated evidence, postmortems and archived plans are left as they were recorded.

### Fixed

- **A renamed or moved workspace folder keeps its cards (F118):** the board's saved paths into its own `.entomatical` folder (a card's worktree, check run, failure log, and review file and receipt) follow the folder. Before, cards kept the old folder's path, and Finish made the old folder again and then stopped (17 November 2026, after the folder became `Entomatical`). Run `git worktree repair` once after a rename; that part is git's.
- **Finish's conflict message is plain text:** when the headless Claude run does not merge a conflict, the dialog shows the end of its reply without markdown marks (`**`, backticks, list and heading marks), and the cut starts at a word (16 November 2026).

## 0.8.22

### Changed

- **Everything stays inside the workspace (F104):** Entomatical now runs only in a window with a saved workspace file, a folder open, and that folder a git repository's top folder; otherwise the board lists the missing steps (13 November 2026). Worktrees stay in `.entomatical/wt/`, and every temporary folder moves from the system temp folder to `.entomatical/tmp/`: each card's sessions and acceptance checks get `.entomatical/tmp/<card>` as TMP, TEMP and TMPDIR (deleted with the card's worktree or the card), and helper calls, dictation and `npm test` use folders there too. A marker file stops git, `board.js` and the board's searches at that folder.
- **One Codex for Entomatical and the Codex extension (F61):** the warning that the Codex extension runs a different bundled version has a button, **Set chatgpt.cliExecutable**, which writes the Codex that Entomatical runs into the user's `chatgpt.cliExecutable` and offers Reload Window (15 November 2026).

### Fixed

- **Resume from the user's terminal (F95):** `board.js resume <id> --operator` on a card of his own now reopens its session with "Resume." as its next message, as the card's Resume button does. Before, the session reopened with no message, sat idle, and the card stayed Interrupted although the command answered "Resumed" (seen after `board.js reload-windows`, 15 November 2026). A card whose session never came up is refused instead.
- **Accounts (F41, F24):** cards start again after a restart ("Account … is not available" when two folders shared an email, or before the first login check answered), and each Claude folder keeps its own account: a login as another email is logged out at once, and a folder signed in as another email is not offered to any card.

## 0.8.21

### Added

- **Error log for Review and Finish (F103):** every Review or Finish that ends without completing (13 November 2026), whether a thrown error, a model or runner error, a usage limit, a timeout, a refusal, an invalid reply, a cancel or a window reload mid-run, is one JSON line in the board's `.entomatical/errors.jsonl` (kept under 2 MB) with the stage it reached, the card, the provider, account, model and effort, the duration, the runner's exit code and the end of its stderr, with credential-like text redacted. Each line also goes to the new "Entomatical" Output channel. A review's failure notice and a self-finish error show Show log, Finish's error dialog has it too, and "Entomatical: Open error log" opens the file.

## 0.8.20

### Added

- **Right-click a helper button (F102):** Refine draft, Improve prompt, Use answers, Improve with these answers, a card's Review and a card's Finish open one menu on a right-click (13 November 2026), in the split buttons' look, to pick the account (provider), model and effort that action runs on, and for Finish the conflict resolver's permission mode (Accept edits, Auto mode, Bypass permissions). A pick is that action's default from then on, kept per profile in VS Code's globalState and named on the button's mouse-over; Reset to default clears it, and no pick is the old behaviour exactly. Haiku title and Done when open their own ▾ menu on a right-click. A right-click elsewhere on a card still opens VS Code's card menu.

## 0.8.19

### Changed

- **Haiku title and Done when: model and effort (F53, F54):** both toggles beside Add task are split buttons (13 November 2026); ▾ opens a small menu of the Claude model (Haiku, Opus, Fable) and effort (low to max) that helper runs on, the label names a pick other than the default (for example "Opus·high title"), and the pick is remembered. It applies where the helper runs on Claude; elsewhere ▾ is greyed with the reason.

## 0.8.18

### Changed

- **Board columns in a mid-width tab (F01):** below 1180 px the columns form three stacks, Queued over Running, Needs input over Review, and Done, so Review starts right under Needs input instead of below the tallest column of the row above. At 1180 px and wider the five columns sit side by side as before; a side bar still shows one column.
- **Sub-agent models (F96):** the Opus effort cap is lifted (12 November 2026): an Opus sub-agent may run at any effort (low, medium, high, xhigh, max), and a call naming none still gets medium. Haiku stays at max only; Fable and Sonnet are still refused; a fork now also passes from an Opus session at any effort.
- **Plan first on Codex (F78):** Plan first is no longer greyed for a Codex account (12 November 2026). Ticked there, the card runs the newest Astra at ultra effort whatever model was picked, and is sent a Codex planning prompt (`docs/orchestrator/PLANNER-CODEX.md`) that asks it to wait for approval and write the plan file into the main checkout's `workflows/`.

### Fixed

- **Narrow and wide panels (F01):** the board no longer scrolls sideways when an account's usage chip is wider than the panel, and a path or identifier with no spaces wraps inside its card instead of being cut at the card's edge (Launch failed, a sub-agent's line, the timeline, chips, archived runs). Buttons and toggles are 24 px tall.

## 0.8.17

### Changed

- **Sub-agent models (F96):** the Agent hook holds every sub-agent to Opus at medium or low effort, or Haiku at max effort; it fills in a model or effort the call leaves out and refuses Fable, Sonnet and any other effort. A fork passes only from a session that is itself within that rule. The six `ab-*` agents are defined on Opus.

### Fixed

- **Review (F97):** a card whose commits are already in `main` is reviewed on its own commits instead of "Commits since the branch point: none"; an orchestrator is reviewed on its cards' merged work. The files named in Done when come first under the size cap, then source, tests, docs and data files.
- Windows headless children start when a path holds `%NAME%` (F71).

## 0.8.16

### Added

- **Toggle buttons (F100):** Haiku title, Done when: Fable, Plan first, Card terminal, Orchestrator and a plan's Watchers box are toggle buttons that change colour when on and explain themselves on mouse-over.
- **Plan first writes a plan file (F99):** a Plan first card is sent a visible planning prompt, writes its plan to `workflows/`, and a finished plan run's file moves to `workflows/archive/`.
- **Review against Done when (F97):** a Review button judges a card's work against its Done when; an orchestrator that a review finds Done finishes its run by itself.
- **Scoped sub-agents (F96)**, **takeover of cards another run left behind (F95)**, and plan files a card writes go to the main checkout's `workflows/` (F98).

### Changed

- Finish: when the remote refuses the push, the card's own session is asked to explain and offer a fix (F60).
- The board rebuilds at most once per 500 ms and not while hidden; transcripts are read from where the last read stopped (F68).
- Card terminal: Stop on Windows ends the session's whole process tree; Claude's folder-trust prompt with the "❯" cursor is answered (F89).
- Subagent lines read "1 step" / "N steps" and skip helper stops with no transcript (F13).

### Fixed

- Windows headless children: card titles with cmd.exe special characters and paths with `%` start correctly (F71).
- Windows wrapper updates copy to a `.new` file first, so a failed copy keeps the old wrapper (F58).
- Audit fixes to Finish, usage-limit fallback, auto-finish check timeouts, and operator `send` to a paused run.

## 0.8.15

### Added

- **F8 terminal dictation:** focus a running VS Code terminal and press F8, or run **Entomatical: Dictate into Terminal**. It uses the saved speech provider, inserts text into the original terminal without pressing Enter, and stops recording on a second F8. Live microphone acceptance for this shortcut remains pending on Windows and Linux.

### Fixed

- When Codex is configured for WSL and WSL does not answer at startup, Entomatical blocks Codex starts instead of silently falling back to Windows Codex. Background checks and **Check Now** detect recovery, then offer **Reload Window**.
- Windows Codex refuses to resume a session recorded in WSL and explains how to restore the WSL setting.
- WSL Codex launches request systemd memory limits: 33% of VM memory and 2 GiB swap per session, with an 85% combined memory limit for the Codex slice and `OOMPolicy=continue`. Without a running systemd user manager or `systemd-run`, sessions launch directly without these limits.

### Documentation

- Updated onboarding, provider setup, task/worktree review, speech and data-flow guidance.
- Added build, packaging, contribution and security-reporting guidance, with links to the selected GitHub repository.

## 0.8.14

- Limited each subagent transcript read to the last 8 MiB of unread data, avoiding oversized string reads. When earlier data is skipped, displayed step counts cover the portion read.

## Earlier notes

The sections below record version notes that were not already in this file. There is no separate note for 0.7.7, 0.7.13 or 0.7.15. Limits named here are what that version shipped.

## 0.8.9

### Added

- **Orchestrator, phases 0 to 2 (F69, F70, F71, F75, F76).** An ordinary card could open, follow up, stop and close cards of its own. Children ran headless. The board kept the bookkeeping.
- Read side: `ENTOMATICAL_TASK` and `ENTOMATICAL_REPO` in every task session; `.entomatical/status.jsonl` with one record per card change; a live line (`doing: Bash npm test · 12 s`) and a Timeline in Session details from the hook's 80-character tool description; `board.js list`, `show`, `wait`, `watch` and `events`; the check catalogue `workflows/checks.json`, which the completion-rule writer keeps to.
- Orchestrator tickbox beside Add task. The card ran headless with the orchestrator brief in its first message, wrote `ORCHESTRATION.md` and ran `board.js plan`. The card showed `Plan ready: n cards, about n pp. Approve?` with Approve and Edit plan. Then `board.js add`, `send`, `stop`, `resume`, `done` and `note` through `.entomatical/inbox/`. Each request was checked for ownership, caps, depth, follow-ups, one request per second, the catalogue and a paused run. Open showed the run or its prompts and replies. Resume took a child over. When a child settled, the board sent the orchestrator one batched message with the child's status line, by a hidden resume. A headless child that hit a usage limit moved to the account with the most headroom and carried on, or waited for the reset. Notifications covered started, needs you, finished with Open report, and a `note`.
- Run row on the master card (`<title> · n running · n needs you · n done · n pp`) with its children collapsed under it. More → Pause run, Resume run, Stop run.
- Settings shipped here: `entomatical.orchestrator.enabled`, `entomatical.orchestrator.caps` and `entomatical.orchestrator.childNotifications`. The caps in 0.8.9 were open 4, total 12, depth 2 and followUps 3. The setting's current default total is 600.
- Probes on Windows, 4 November 2026, changed three design points before ship: the per-task settings file's `env` carries `ENTOMATICAL_TASK` on every Claude launch path; `--autocompact` goes no lower than 100k; a window reload is an interruption (the hidden run is not restored; sometimes it dies, sometimes the pty host keeps it).

### Fixed before this version shipped

- A tool call during a turn did not redraw the board, so the live line never showed.
- A headless master could not read the brief outside its worktree, so the brief is inline.
- Approval was dropped while the master's hidden run was still ending; notices are queued and retried.
- `board.js wait` sliced `status.jsonl` by characters and missed changes after lines with `·`; it reads bytes.
- A hidden run's session file reads idle during a long tool call; headless cards no longer use that idle check.
- After the merge with the Linux round of 4 November 2026: a usage-limited child stays silent to its orchestrator until the board runs it again.

### Not in 0.8.9

- `--top` children, `discard` and `switch`, finish self, Archive run, the points budget, workflow files and Preview, sub-orchestrators, judge and scribe, Codex children, and the WSL `board.js` path. Several of these shipped in later versions. 0.8.24 runs Claude and Codex orchestrators in the card terminal; this version's children were headless.
- The four-ideas chips (Asked you something, Quiet, Repeating) were unbuilt. The status record carried `asks`, `repeating` and `judged` as null.

### Known when 0.8.9 shipped

- Pause run, Stop run, the usage-limit switch, the `note` verb and the run notifications were covered by tests only. Nothing in this version was run on Linux.

## 0.8.4

### Added

- **Asana context store (F64).** Entomatical: Choose Asana Project picks a workspace, then a project (Escape on the project list goes back to the workspaces). The token is `ASANA_PAT`, or Entomatical: Set Asana Token (secret storage). It stays in memory and is sent only to app.asana.com.
- The new-task form offers no Asana task, a new Asana task created in the project from the card's title and prompt, or one of the project's open tasks. More → Asana task links, changes or unlinks a card later.
- When a linked card's session starts, the first prompt gains the Asana task's name, link, due date, assignee, description (up to 6,000 characters) and latest 10 comments.
- After Finish or Merge, a comment with the session's last reply is posted on the Asana task. That step is listed first in the Finish plan.
- Entomatical does not edit or delete an existing Asana task's name or description. A failed Asana call is a warning; start, Finish and Merge continue.

### Known when 0.8.4 shipped

- Creating a task and posting a comment were tested with a fake fetch only. A live read-only check on 2 November 2026 listed 13 projects, read 44 open tasks from one project, and built a 1,358-character context block.

## 0.7.16

### Changed

- Codex tasks started in editor mode launch the background first turn with `codex exec --sandbox workspace-write`. Before this version the omitted sandbox left those turns read-only, so implementation stopped even when the task asked for edits. The sandbox applies to the task worktree. Existing hook approval, repository trust, Stop, stdin delivery and editor handoff stayed in place.

### Upgrade

- Reload VS Code after installing so the new launcher loads.
- Existing Codex conversations keep their session permissions.
- This version copied the shared change into the separate speech edition with `tools/sync-speech.js`. 0.8.0 unified speech and retired that sync tool.

### Known when 0.7.16 shipped

- A fresh task through the installed editor remained the F37 acceptance check. Unit tests and an installed-package check did not replace it.
- An initial Windows test run inherited `WSLENV` from a WSL caller and failed a terminal environment assertion. The native run cleared that variable. No product code was changed for that environment difference.

## 0.7.14

### Added

- **Both builds share the Claude panel (F62).** `claudeCode.claudeProcessWrapper` is one setting, and each build used to treat any wrapper but its own as panel off, so they took it from each other. Use panel puts that build's wrapper outside the one already set and records the previous one as its inner wrapper. A build counts as on while its wrapper is anywhere in the chain. The outer wrapper applies its own board's launch file and tells the inner one it did (`ENTOMATICAL_LAUNCHED`). `ENTOMATICAL_WRAPPERS` stops a wrapper from starting one that already ran. Both variables are removed before claude starts. Use terminal in the inner build leaves the chain alone and only stops that build using the panel.
- `tools/sync-speech.js` copied this tree into the speech edition. It renamed state folders, ids and the package name, merged into that edition's `speech-dictation` branch, and checked that no Entomatical folder or setting name was left in its code. 0.8.0 retired the two-edition sync tool and made speech one installation.

### Changed

- Older docs were removed and remain in git history: the 29–31 October gaps list, handoff, next-session prompt and orchestrator brief, the forecast panel report, and the release notes for 0.5.0 to 0.6.4. `HANDOFF.md` became a short reading list.

### Known when 0.7.14 shipped

- Not seen live with both builds installed in one profile. F62 was `todo` on both machines.

## 0.7.12

### Added

- **Finish (F60).** One button commits the task's work, merges it, pushes it and removes the worktree, after a confirmation that lists the plan. Each step runs only if the earlier ones succeeded. A failure stops with a pop-up naming the step and what was already done, and the worktree is kept. Pressing Finish again resumes without repeating a merge.
  1. Check: owner window, idle session, no running subagent, and an upstream for the target branch. The unmerged 0.6.5 draft also required a forecast goal to be closed. The rebase onto 0.7.11 dropped that guard, because 0.7.6 had removed the forecast panel.
  2. The task's own session commits its uncommitted work, resumed in a terminal if needed.
  3. If the main checkout has uncommitted edits to files the task also changes, the task's session messages the one live Claude session working there. If they cannot agree, Fable (max effort, tool-free, the task's account) rules, and both carry out the ruling. The wait is up to 5 minutes for the commit, and 5 more after a ruling. Edits in files the task does not touch are left alone. Codex tasks cannot message Claude sessions, so Finish stops.
  4. Merge into the main checkout's branch. On a conflict the task's session merges that branch into its own and resolves it, then the merge is retried.
  5. Push the target branch to its upstream.
  6. Tell parent and subtask sessions running in board terminals that the task is going away.
  7. Stop the session and delete the worktree and branch.
- The adjudicator runs through `textJob`, which falls back to Opus when every account has hit its Fable limit.
- Finish refuses a Codex background first turn and a Codex task that continues in Codex's editor. Later Finish notes in this file describe the behavior that replaced parts of this introduction.

### Known when 0.7.12 shipped

- The live self-test of every step ran on 28 October, before the rebase onto 0.7.11. Two defects found then were fixed before ship: the self-test repo's permissions, and Finish mistaking the task's own terminal session for one open elsewhere.
- A live adjudicator call answered and told the task session to merge and push itself, which conflicts with Finish. The adjudicator prompt was changed to state what each session may do. The live end-to-end run did not need a ruling, so adjudication inside Finish was covered by automated tests only.
- F60 stayed `todo` on both machines until a self-test on the rebased code. Later releases continued Finish; this section is the introduction.

## 0.7.11

### Changed

- Windows parity pass: 34 features moved from `todo` to `done` on Windows that evening (52 of 55 done on that machine). The live runs found eight bugs the existing tests had not.

### Fixed

- Dictation (F23): `stop()` no longer calls `kill()` on a recorder that never started, which threw `kill EINVAL` on Windows. Dictation itself still waited for a person at the mic.
- Completion rule (F54): the Review model also sees files the work added but did not commit (`git ls-files --others`).
- Acceptance checks (F06): the detached-worker test waits for its worker to exit before removing its folder, and a test covers a worker that died mid-run.
- Cards (F42): a Claude card's status is read only from hook events since its latest SessionStart, so a resumed card whose turn ended with Esc or a declined permission no longer flips back to Needs input.
- Codex follow-ups on Windows (F31): Enter is sent on its own, half a second after the text. Codex's TUI treated an Enter sent with the paste as part of the paste.
- Codex editor mode (F37): Stop during the background first turn no longer leaves the card Running with Merge and Discard hidden.
- Board ownership (F45): a window that does not own the board refuses Start before the panel question, so that profile's wrapper setting is not changed on the way to the refusal.
- Worktrees (F16): Delete card and worktree right after Stop retries a folder the stopped session still holds, for about four seconds, instead of failing with EPERM and leaving an empty folder.
- Switch account in the panel (F41): the ended session's Claude tab is closed before the resume, so a new tab resumes on the new account.
- Panel launches (F04): the wrapper takes no launch file for Claude Code's config-cache probe (`CLAUDE_CODE_CONFIG_PROBE=1`). A task started right after Use panel no longer receives the probe's empty session.
- Codex self-test (F34, Windows only): the approval step uses PowerShell `New-Item` (Git's `touch.exe` crashed in Codex's Windows sandbox) and waits for the prompt before answering it.

### Known when 0.7.11 shipped

- Still `todo` on Windows then: F14 (resume a stopped panel task with another model), F23 (dictation needs a person speaking) and F34 (one more self-test run). Features whose shared code changed were `todo` again on Linux, with the step to check: F04, F37, F41, F42, F45.
- Claude Code's folder-trust question in a new worktree defaulted to "No, exit". Once one worktree was trusted, the next ones asked nothing. 0.8.16 answers that prompt.
- The Codex extension labelled every `exec` thread's tab "Codex". A card's title showed only in the conversation header.
- Codex wrote trust entries for throwaway repos under the system temp folder into `~/.codex/config.toml`.
- The ledger counted 435 of 89,386 calls twice (433 from one September transcript the CLI wrote twice, and 2 subagent partial counts past the HOLD window) and filed sessions hard-linked into several account folders under `main`. Recorded in this version, not fixed here.
- A merged Done parent that never ran still showed Start. The F41 fix left an empty locked editor group where the old tab was.

## 0.7.10

### Changed

- **One panel wrapper (F58).** `wrapper/entomatical-claude.js` is the panel wrapper on both machines. On Windows, `entomatical-claude.exe` is `wrapper/launcher.cs` only: it starts the `.js` beside it with `node` from PATH and ends those processes with the launcher. Entomatical copies both files into the user `.entomatical` folder when it starts. The Windows compiler still builds only the launcher and the mic recorder.
- `CLAUDE_CONFIG_DIR` set to `~/.claude` files usage under "main", as the board already reads it.

### Upgrade

- Windows panel sessions need Node.js on PATH.

### Known when 0.7.10 shipped

- A panel task in the installed extension, and the Linux machine, were not yet checked.

## 0.7.9

### Changed

- A Claude account whose `claude auth status` reports `subscriptionType` `max` (or a name starting with `max`) shows its weekly limit only: in its Accounts row, in the collapsed summary, and in the Switch account quick pick. The rule is `fiveHourShown` in `media/usage.js`. Other Claude plans keep both limits. Codex windows are shown as Codex reports them.
- Display only. The usage readings, the usage-limit handling and the card's "Account usage moved" line still use a 5-hour figure whenever the CLI reports one.

## 0.7.8

### Changed

- The CLI's usage query is appended to `<key>.readings.jsonl`, on Refresh and every 15 minutes in the one window that runs the ledger. Each pass starts one short CLI process per signed-in Claude account and spends no tokens.
- `wrapper/entomatical-claude.js` no longer carries a usage figure past its reset time.

### Known when 0.7.8 shipped

- On 31 October 2026 the CLI reported a 5-hour window for the account filed as "main" only. Other signed-in accounts came back with no five-hour figure until the CLI reported one.

## 0.7.6

### Removed

- **Forecast panel (F07, F35, F38, F40):** the Independent forecast tickbox, the estimates and reviews, the Waiting for estimates gate on Start, Resume and follow-ups, Goal satisfied, Retry unfinished work, and the rule that kept a goal's cards from Merge and Discard. `src/forecast.ts`, `docs/forecast-panel.md`, `test/forecast.test.js` and `UsageCollector.goal` are gone.
- A completion rule's `mode` (approval OR checks) is kept on saved tasks and nothing reads it.

### Changed

- Every task with check commands runs them itself (`src/checks.ts`). A goal's top card used to leave them to the panel.
- Shared helpers moved to `src/jobs.ts` (file helpers, project facts, starting a detached worker) and `src/worker.ts` (the tool-free text runner, its account fallback, and the check worker).

### Upgrade

- `.entomatical/forecasts/`, `.entomatical/forecast-usage/` and `~/.entomatical/forecast-history/` are not read and are not deleted.
- Tasks that were held by an unfinished goal become free as soon as this version loads.

### Known when 0.7.6 shipped

- The test run for this version was on Linux. Windows was not run.

## 0.7.5

### Added

- **Haiku title (F53).** The tickbox beside Add task, on by default, switches untitled-task naming on and off (Haiku, or Luna for Codex, low effort).
- **Haiku completion rule (F54).** Ticked, Haiku reads the prompt and the project facts (tracked files and package scripts) and returns a goal, a done-when sentence and up to five check commands. It is told which shell runs them (PowerShell 5.1 on Windows, `/bin/sh` on Linux), to use only scripts the project has, and to only check. Commands that delete, install, commit, push, reset or make a web request are dropped with a warning. With no checkable goal, Fable (high effort) writes one; if Fable fails, including a usage limit on every account, Astra is tried, then Opus. The rule is appended to the prompt and stored on the task.
- **Checks at Review (F06).** A task's checks run in its worktree each time the card comes to Review, not on a quiet move after Stop or a closed session. The card shows the done-when line, the checks, and passed or failed. Recording a result leaves the card's place unchanged.

### Changed

- Text boxes stop growing at 40% of the panel height and scroll after that, so a long prompt no longer pushes the board out of view.
- The forecast panel's Completion rule box was removed. New rules are approval OR passing checks. Saved goals keep their rule.

### Upgrade

- A failed worktree checkout removes the branch it made and the folder it filled. A branch that already existed is kept. A leftover folder is named instead of tripping git. A path past Windows' 260-character limit says to run `git config --global core.longpaths true`.

### Known when 0.7.5 shipped

- One board test, "a terminal session with no SessionStart after the wait…", failed the same way on `origin/main` and was not from this change.
- The installed extension and the Linux machine were not seen. A real Haiku run found a check that compared against `HEAD` and failed once the session committed; the instruction was changed to say not to.

## 0.7.4

### Changed

- **Provider-specific usage windows.** Where a provider's limits differ from Claude's, the board shows the limits that provider uses. Claude keeps its five-hour and weekly labels. Codex reports `windows: [{ minutes, pct, resets }]`, one per window at the length the CLI reports, shortest first: "5-hour limit" at 300 minutes, "Weekly limit" at 10080, otherwise an hour or day count. A plan with one window shows one row. Codex Pro has no five-hour limit (OpenAI pricing and help pages, read 29 October 2026). A Pro plan seen in tests reports one window of 10080 minutes.
- Cached windows are validated (a positive length; percent and reset blanked when invalid). An empty list is dropped.
- **Accounts collapse while tasks run (F50).** Open while nothing runs; collapsed once a task is Running or Needs input, with each signed-in account's usage on the summary line. Opening or closing it by hand is remembered until it is moved again.
- **What a task cost in percentage points (F51).** Each account keeps `~/.entomatical/usage/<key>.history.jsonl` (a line per changed reading or every 15 minutes, trimmed past 1 MB). A task records its account's reading when the card enters Running and again at Review or Done. The card says "Account usage moved +4 pts 5-hour · +1 pt weekly." (" so far" while running; a window that reset during a run says so). It is the account's movement, including other sessions on that account. Found sessions are not metered.
- **Skin, stage 1 (F52).** Status stripe and provider edge on every card, a loud Needs input, a breathing dot on running cards, buttons by weight, spacing and type tokens, muted text by colour instead of opacity, and light and high-contrast variants. No visible string changed.

### Known when 0.7.4 shipped

- A Codex Pro account's row was not looked at by hand on the board. Linux was not run.
- The version note also pointed at a UI ideas plan. That plan file is not in the current tree; the skin change above is what shipped.

## 0.7.3

### Fixed

- Switch account no longer requires the card's old account name to resolve. A renamed login, or two folders on one email, left older cards pointing at names that no longer existed, and Switch failed before listing anyone. It now rechecks sign-ins, lists every other signed-in account, and finds the conversation in whichever account folder holds it.
- Cards remember their account folder (`Task.configDir`, set on add and on Switch). Start and Resume fall back to that folder when the name no longer matches. The error for an unknown account points to Switch account.

### Added

- A Claude card can move to the Codex account, and a Codex card to any Claude account. A queued task starts there. A started task asks first, then starts a new session in the same worktree, because neither CLI can continue the other's conversation. The prompt gets a note (`CONTINUE_NOTE`) that the earlier work is already in the worktree. The old session's events are kept as `<id>.jsonl.<time>.before-switch`. Model and effort fall back to that provider's defaults unless it offers the same.
- The list says when a Claude folder is on the same login as the card's account, since that folder shares its usage limit.
- The menu item shows on every card that is not done.

### Known when 0.7.3 shipped

- Switch account had not been clicked through the board by hand. A real resume of a carried transcript was checked from the CLI: the same session id resumed in the folder it was carried to, and failed in a folder it was not carried to.

## 0.7.2

### Added

- **Switch account** on a Claude card that is not done, under More or right-click. The quick pick lists the other signed-in Claude accounts with their 5-hour and weekly usage. A running terminal session is stopped after a confirmation. A queued task then starts on the new account; a started task resumes there.
- Refuses a Codex task (one Codex account at that date), a session still running, and a started session whose saved conversation is missing.
- `carryTranscript` hard-links the session transcript and its session folder into the new account's project folder, so `claude --resume` finds it under that account. It copies only where a hard link is refused. No login or credential file is read.

### Known when 0.7.2 shipped

- Not clicked by hand on a real limited account, in a terminal or in the panel. 0.7.3 is the rework after renamed accounts and Codex cards failed in use.

## 0.7.1

### Added

- **Setting `entomatical.codexStart`:** `editor` (default) or `terminal`. Editor mode needs the Codex extension (`openai.chatgpt`). Without it, Codex tasks stay in a terminal.
- Editor mode runs the first turn in the background as `codex exec` in the task's worktree. The prompt goes in on stdin. The same approved hooks move the card, Stop ends the run and everything it started, and the output goes to `.entomatical/codex/<id>.log`. When the turn ends, the conversation opens in Codex's editor tab (`vscode.openWith` on `openai-codex://route/local/<thread>`). Open and Resume reopen it there. Turns typed in that tab move the card through the rollout file.
- A Codex card follows the SessionStart that names a rollout file. The memory-consolidation thread, which fires hooks with no rollout file, no longer competes with it.

### Known when 0.7.1 shipped

- Opening a handed-over conversation in Codex's editor and continuing it there was not verified on either machine.
- What `codex exec` does when a command needs approval under the Codex settings was not verified.
- The Codex extension exported no API that could start a prompted thread inside the editor. The first turn outside it, then the handover, was the route that kept the task in its worktree.

## 0.7.0

### Changed

- One extension for both machines. The Linux port was merged into `main` with the Windows work since the branches split on 25 October. Both machines build from `main`.
- Linux runs in VSCodium with the Node panel wrapper `wrapper/entomatical-claude.js` and `npm run install-linux`. From that port: Codex status from session-flag hooks; token counts, subagents and found sessions from rollout files; per-model effort lists; Refine on a Codex model; a Codex self-test; Remove under Manage login; a gear that opens the account's settings; cards listing each prompt with its readout, newest first; Refine draft stating one achievable end state, then milestones.
- From the Windows line already on `main`: Improve prompt, collapsible empty columns, provider colours in Accounts, deleting a card of an unfinished forecast goal, and `docs/parity/FEATURES.md` with its wording check.
- **Codex hook approval instead of a trust bypass.** The first Codex start or resume asks once. Approve has Codex record the approval itself (`config/batchWrite` on `hooks.state`), so only this extension's own hook runs.
- One Codex account (`~/.codex`). The 0.6.0 Windows build's `~/.codex-accounts` folders are gone; none were in use.
- In 0.7.0, Improve ran on Claude accounts only and said so when a Codex account was selected. Later versions run Improve on the selected account's provider.
- The fake Codex app-server used by tests runs on Windows too, so the Codex discovery and board tests no longer skip there.

### Known when 0.7.0 shipped

- On Linux: approving the hook, and the Codex self-test without the bypass flag, were not verified.
- On Windows: a Codex task whose prompt goes in as Codex's start argument, and dictation and the account gear in a real window, were not verified.
