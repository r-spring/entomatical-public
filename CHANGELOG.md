# Changelog

Source changes are listed below. Check [GitHub Releases](https://github.com/r-spring/entomatical-public/releases) for published releases and any attached packages.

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
