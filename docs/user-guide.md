# Entomatical user guide

**Visual guide** · Open cards, focus a session and review changes inside VS Code or VSCodium. [https://github.com/r-spring/entomatical-public/blob/main/docs/visual-guide.md](https://github.com/r-spring/entomatical-public/blob/main/docs/visual-guide.md)

The detailed reference below began with Entomatical 0.10.2. Availability and native verification vary by provider, editor and operating system. Start with the [README](https://github.com/r-spring/entomatical-public#readme) for prerequisites and VSIX installation.

## Set up the workspace

Entomatical needs three things in the window before the board runs: a folder open, that folder a local git repository's top folder (`git init` with an initial commit), and the window saved as a workspace (**File → Save Workspace As…**, a `.code-workspace` file). No GitHub account, `gh` CLI, or remote repository is required — local Git is enough. If any is missing, the board shows "Entomatical needs a saved workspace with a git repository folder." followed by the steps to fix it, and the **Repository** chooser lets you pick **Local** (the default), **Private**, or **Public**—and when **Private** or **Public** is picked, choose a host or network (**GitHub**, **GitLab**, **Forgejo**, **Bitbucket**, or **Radicle**, with an optional remote URL for remote forges)—before pressing **Set up**; running **Entomatical: Set Up This Workspace** from the Command Palette offers the same choices via Quick Picks, then reloads the window. You decide later whether to stay local-only, connect any Git remote (GitHub, GitLab, Codeberg/Forgejo, Bitbucket, SSH, etc.), or configure an encrypted vault (`entomatical.finish.vaults`). In a multi-folder workspace the first folder holds the board.

All worktrees and temporary folders stay inside that folder, under the git-ignored `.entomatical/`: worktrees in `.entomatical/wt/<card>`, temporary folders in `.entomatical/tmp/`. Each card's sessions and acceptance checks get `.entomatical/tmp/<card>` as `TMP`, `TEMP` and `TMPDIR`, deleted when the card is finished or deleted; helper calls use `.entomatical/tmp/helpers`, dictation `.entomatical/tmp/speech`, and `npm test` in Entomatical's own repository `.entomatical/tmp/t-*`. A marker file, `.entomatical/tmp/ENTOMATICAL-TEMP-ROOT`, makes git (through `GIT_CEILING_DIRECTORIES`), `board.js` and the board's own searches stop there, so nothing made below it is taken for the repository or board above.

## The board

Open the board from the **Entomatical** view in the activity bar, or run **Entomatical: Open Board in Editor Tab** for more room. Both show the same cards in the same look.

Every look sorts cards by status, in this order: **Needs you**, **Review**, **Running**, **Queued** and **Done**. Done stays folded until you open it.

### Summaries and the open card

Until you open it, a card is a short summary: its title, how long ago it changed, one status line (what it is doing, or what it needs from you), the agent, its chips and its main action, such as **Start**, **Focus**, **Resume**, **Finish** or **Open plan**. A run's master shows **Run of N cards** and lists the run's cards.

1. Click a summary, or its title, to open the card. You can also move across card summaries with **j**/**k** or **↑**/**↓**, press **Enter** to open a card, and press **Escape** to close overlays. One card is open at a time, so opening another one closes the first.
2. The open card has everything else, in sections that appear only when they have something to show: **Now**, **Plan**, **Cards in this run**, **Latest reply**, **Review evidence** (observed changed files, check status, and direct **View diff** and **Merge** actions beside **Finish**), the card terminal, **Activity** (a 12-slice observed activity strip, read/edit/shell/test/web/agent counts, observed/estimated/unknown context budget cues with soft warm/hot thresholds, folded child-activity lanes, observed agent todos, and touched files), **Agents**, **Prompts**, **Usage** and **Details**. Open cards also offer **Pin card** / **Unpin card** to keep priority cards at the top of their status group. The controls described in the rest of this guide are in the open card.
3. **…** (More actions), or a right-click on a summary or a card, opens the card's menu: Rename, Switch account, Merge, Finish, Mark done, Delete task and the rest. Custom action menus support arrow keys, Home/End and close automatically on selection.
4. Close the card with **Close**, with **Board** in the side bar, or with Escape where the card covers the board. In Table, click the open row again.

The settings under Settings › Entomatical › Cards choose which parts the open card shows. They are all on unless you turned one off.

### Let Meta Lord say yes to plain offers (experimental)

Turn on **Settings › Entomatical › Meta Lord: Experimental**, then switch **Meta Lord** On at the top of the board. Its switch applies to the current workspace. When a card goes idle in Review or Needs you and its last reply ends with one plain offer, such as “Want me to draft the supplier email?”, Meta Lord answers “Yes, please draft the supplier email.” It leaves the card for you, and says why on the card, when the offer would delete, send, publish, merge, install or spend, when it asks you to choose, when the card waits on a prompt or approval, and after five answers in a row. **Report** lists what it answered and what it left.

**Continue unfinished cards** lets the monitor prompt a worker when the original task still has work left. **Auto-finish verified cards** separately lets it run Finish after checking delivery. You can leave Auto-finish off and still have the monitor answer questions and keep work moving. The report shows whether the worker received the instruction, what evidence supported Finish, and which cards need attention. Open **Advanced settings** for timing, retry limits and Council settings.

### The top of the board

- **New task** opens the composer (see [Create a task](#create-a-task)). In Focus it is the bar docked at the bottom. In Lanes it is on the title bar of the board view and of the board tab, not on the board.
- **Search cards** keeps the cards whose title, session label, id, account, model, provider or status word holds every word you type. Escape in the box clears it. Beside Search, **Filters** lets you narrow cards by provider, account, and waiting, stale, or pinned state (alongside the **Stale** filter chip). Inbox, Table and Lanes have search; Focus does not. Lanes has no search box on the board: the magnifier (**Search cards**) on the title bar opens VS Code's own input box at the top of the window, because VS Code allows no text box in a title bar. The lanes follow what you type, and the box stays open while you use the cards. Its **Filters** button opens the same filters. Escape, or the magnifier again, closes the box and clears the search and the filters.
- The **Agent colors** legend shows the color for each provider (Claude, Codex, Grok, Antigravity) and opens Settings › Entomatical › Agent Colors to customize them live.
- The usage button shows the IDE default account's fullest usage window and opens **Accounts** (see [Accounts and usage](#accounts-and-usage)).
- **Theme** picks the board's look (**Lanes**, **Inbox**, **Focus** or **Table**) without opening Settings, as the layout icon in the view or tab title bar and **Entomatical: Choose Theme** do.
- **Settings** opens Entomatical's settings, as the gear in the view's title bar does.

Lanes has no **Theme** or **Settings** button on the board: use the layout icon and the gear on the title bar.

An error shows in a notice under the top row, for example when the workspace still needs setting up (with its **Set up** link). **Dismiss** hides it until a different error arrives. A board with no cards shows **No cards yet** with **New task** and **Load handoff**.

The open card, the composer, the Lanes tab, filters, search, pinned cards, your place in Focus and Done's fold are kept when the board reloads.

**Order.** The **Card order** group in Settings has a drop-down per column: longest in this column first (Review and Needs you start on it), latest activity first, newest card first or oldest card first. In Lanes you can also drag a card up or down, or press Alt with an arrow key while its title has the focus. The button that appears in the column heading undoes it.

**Size.** In Lanes, pull a card's bottom edge to make it taller or shorter, the gap beside a column to change the column's width, and the left edge of the open card to widen it. Double-click an edge to go back to the automatic size.

### Choose a look

1. Click the layout icon in the board's title bar, click **Theme** on the board (every look but Lanes has it), or run **Entomatical: Choose Theme** from the Command Palette (or change `entomatical.theme` under **Entomatical › Appearance: Layout** in Settings).
2. Pick **Lanes**, **Inbox**, **Focus** or **Table**. The board redraws in that look. The side bar and the editor tab always use the same one.

| Look | Good for | Layout |
|---|---|---|
| Lanes (default) | Seeing every status side by side | A lane of short cards per status, in the order Queued, Running, Review, Needs you. A lane with no cards folds into a narrow rail until it has one, and Done is a rail on the right (click it to show Done, **Fold Done** to fold it again). A card opens in a drawer on the right. **New task** and the magnifier (**Search cards**) are on the title bar, before the layout icon and the gear; **New task** opens the composer over the board. |
| Inbox | Going through cards one at a time | On the left: **New task**, a filter for each status with its count, the Usage block and **Settings**. In the middle: the list, grouped by status. On the right: the open card, the composer while it is open, or **Select a card.** |
| Focus | Answering the cards that wait on you | The cards that wait on you are a queue: Needs you first, then Review. The first one fills the board. **Previous card** and **Next card** step through them ("1 of 3 waiting on you"), and **Up next** lists the rest. Running, Queued and Done are a short list beside it. Click any row to show that card in the big space. The composer is docked at the bottom, and **Task settings** beside it shows the account, model, effort and permissions it will use. |
| Table | Many cards at once | One row per card, sorted by status, with Status, Task, Agent, Now and Updated columns and the main action. Filter chips sit beside the search. Click a row to open its card under it. **New task** opens the composer as a dialog. Under 1,040 px the Agent and Updated columns hide. |

### Change how the board looks

**Theme** lists the looks first. Under them:

- **Color preset** sets all status and agent colors at once: **Follow VS Code** (the default), **Vivid**, **Soft**, **Color-blind safe** or **Monochrome**. Each has a dark and a light version. High contrast themes keep their own colors.
- **Density** makes cards and rows **Compact**, **Comfortable** (the default) or **Spacious**.
- **Size** makes the whole board larger or smaller, from 80% to 200%.
- **Customize colors…**, **All appearance settings…** and **Card terminal settings…** open the rest in Settings.
- **Reset appearance** puts every appearance and color setting back to its default. It asks first, and the look stays.

In Settings, the groups are **Appearance: Layout**, **Appearance: Colors**, **Appearance: Cards**, **Appearance: Text and Motion** and **Card Terminal**. A color setting takes any CSS color, such as `#e69f00` or `orange`; leave it empty for the default. A color you set wins over the preset. Every change shows at once in the side bar and the board tab.

### In the side bar

When the board is narrower than 720 px, as it usually is in the side bar, each look draws its narrow layout. An editor tab wider than that gets the wide one.

- **Lanes:** five counters, one per status with its count, over all non-empty active lanes (**Needs you**, **Review**, **Running**, **Queued**) stacked by status underneath. Click any counter to filter to that lane (including **Done**); click it again to show all active lanes. The arrow keys, Home and End move between the counters. An open card fills the panel, and **New task** opens the composer as a floating card over the board that closes when you click outside it.
- **Inbox:** the list, with search and filter chips (**All** and the five statuses). The open card and the composer each open as a page of their own.
- **Focus:** the waiting card on top, then Up next and the other groups, with **New task…** at the bottom.
- **Table:** a two-line list, "Sorted by status, Queued first", with search and filter chips. A card opens under its row.
- In every look the usage button reads **Usage** with the fullest account's percentage, and Settings is the gear icon. **Board** at the top of a card or composer page goes back to the list.

### Accounts and usage

The usage button at the top of the board shows each signed-in account's fullest usage window, the one closest to its limit: up to two at full width (one when the top row is short of room), with **+N** for the others, and the fullest one in the side bar. Before any reading arrives it reads **Accounts**. In Inbox the left rail has a **Usage** block with up to three accounts instead, and **All accounts** under it. A meter turns orange from 75% and red from 90%.

Click the usage button, or **All accounts**, to open **Accounts** over the board:

- Each account shows its provider and plan, a meter for each usage window, and a line with the reset time and when the reading was taken. **Manage login** under it signs in, signs in again or logs out.
- **Default** marks the Claude account that new Claude chats use. **Use in IDE** on another Claude account makes it the default.
- The up and down arrows set the order in which accounts are tried when a card hits a usage limit.
- **Refresh usage** (the circular arrow) reads sign-ins and usage again. **Updated … ago** beside it says how old the newest reading is.
- **Daily usage** inside Accounts aggregates percentage-point readings by day and account with per-task drill-down, keeping concurrent-session overlap, midnight crossings, resets and unknown readings explicit.
- **Usage-limit lockout:** When an account or a model on it reaches a real usage limit (a 100% reading with a future reset, or a provider limit refusal recorded in `~/.entomatical/usage/limits.json` and shared across folders on that login), it is greyed out across the composer, right-click helper menus, Plan setup, card model menus, and Switch account quick picks with its limit and reset time on hover. Saved picks fall back to the next available choice with a one-line note while keeping your saved pick for after reset, automatic paths skip limited choices, and starting or resuming an existing card on a limited account/model offers **Start anyway** or **Switch account**. Estimates and headroom warnings never lock out a choice.
- **Reset-time scheduling:** The composer and queued cards show non-blocking headroom hints when usage readings are available. On a queued card whose selected account has a known reset time, **Schedule after reset** waits to start the card automatically after that reset (**Cancel schedule** cancels it; ordinary **Start** remains available).
- **Add account** adds a Claude, Codex, Grok or Antigravity account. **Sync models** asks the chosen provider which models it lists now.
- **Close**, Escape or the usage button closes Accounts.

## Set up a provider

Install the provider's CLI and complete its sign-in before starting work. It must be reachable from the editor's environment. An editor extension alone does not supply the standalone CLI Entomatical needs. Use available model/effort choices rather than a fixed model list. Provider access and usage remain your responsibility.

| Provider | Session setup | Limits |
|---|---|---|
| Claude Code | Use `claude`. Where its editor extension is installed, tasks open in its panel: the first Start turns panel mode on and says which setting it changed. **Card terminal** in the composer keeps a task in a terminal; **Entomatical: Open Tasks in Claude Code Panel** turns panel mode on by hand. | Panel mode configures Entomatical's process wrapper. CLI/editor upgrades can change this integration. |
| Codex | Use a separately installed `codex`. Sign in through **Entomatical: Add Codex Account** or the CLI. Tasks open in Codex's editor while the Codex extension is installed, else in a terminal. | One local Codex account. Hook and repository-trust approvals may be needed. |
| Grok | Use its CLI and signed-in profile; **Add account** › **Grok** in Accounts starts browser login. | On Linux and macOS, where the Grok extension (`pawelhuryn.grok-vscode-phuryn`) is installed, Entomatical points its `grok.cliPath` at the Grok relay (`~/.entomatical/entomatical-grok`, which runs the real `grok` named in `~/.entomatical/grok-inner`) and says so once; after a window reload, ordinary tasks open a new session in the Grok panel, in the task's worktree, with the prompt shown there as a quoted line, on the model and mode picked in that panel. **Stop** on the card reaches that session. After a window reload, **Focus** loads the card's conversation into the Grok panel again, with its earlier prompts shown as quoted blocks. Elsewhere, and with **Card terminal** on in the composer, ordinary tasks use a card terminal and the agent's default model/effort. Unattended runs use the agent protocol and advertised choices. The relay relies on how the extension talks to its CLI, which an extension update can change. |
| Antigravity | Use `agy`; **Add account** › **Antigravity** in Accounts connects its Google sign-in. | Shared local sign-in. Where the Antigravity extension is installed, ordinary tasks open a conversation in its panel, in the task's worktree, on the model and mode picked in that panel; **Card terminal** in the composer keeps the card terminal. Unattended runs use the agent protocol. Choices depend on CLI discovery. The panel integration uses the extension's commands and its local server, which an extension update can change. |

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

New tasks are written in the composer. It stays closed until you open it, and where it opens depends on the look: a floating card over the board in Lanes (at any width), in the right-hand pane in Inbox (a page of its own in the side bar), in the dock at the bottom in Focus, and a floating dialog over a shade in Table (at any width). Clicking outside the floating card in Lanes or Table closes it without activating what sits behind it.

1. Open it with **New task** (on the title bar in Lanes, the bar docked at the bottom in Focus). In Focus, **Task settings** beside the bar opens it too.
2. Write the prompt in the box. **Dictate** (the microphone) speaks it in; see [Optional speech](#optional-speech). **Attach** adds files or pasted images. **Start from** under the box offers **Run a plan…** and **Load handoff**. Under them, **Prompts** has four buttons, **Fix**, **Build**, **Review** and **Investigate**: each turns the words in the box into a full prompt for that kind of task, and adds what the board finds in the workspace about them (the error log, the backlog, recorded decisions, the feature register and related Done cards). The prompt lands in well under a second and nothing starts. What you picked or named is in it at once. What the board only found by matching words (related Done cards, register sections, recorded decisions, a backlog row) follows about five seconds later: one call to Claude Opus keeps only what really bears on your request, and the note says **Opus is checking what else bears on it…** until then. Press **Add task** sooner and the prompt goes as the box shows it. `entomatical.prompts.checkLeads` turns the check off. With an empty box the button offers a list to pick from instead: recent errors, open backlog rows, or cards. A note under the buttons lists what was added; the × on an item takes it out of the prompt, and **Undo** puts back what you had.
3. Choose the account, model, effort and permission mode from the compact composer pickers (simplified in 0.9.1 without redundant field labels). **Default** leaves the provider's choice, and the session's own model picker can still change that session. While Bypass is picked, "Skips every check" shows beside it. **Profile** and the **Choose context source** dropdown (Asana, Obsidian, GitHub, or none) are optional; see [Optional context links](#optional-context-links).
4. Set the switches you want: **Auto title**, **Plan first** and **Card terminal**. **Refine draft** below them is optional; see [Titles and prompt helpers](#titles-and-prompt-helpers).
5. Select **Add task**, or press Ctrl+Enter. It stays dimmed until the prompt has text. The menus beside it choose where the task opens.

**Close** (×) or Escape shuts the composer and keeps your draft. In Lanes and in the side bar, opening the composer closes the open card. In Inbox, Focus and Table at full width the card stays open, and shows again when the composer closes.

New cards auto-start unless `entomatical.autoStart` is off. Positive `entomatical.maxRunning` limits automatic starts; `0` means no limit. Manual **Start** can go ahead despite that limit. A failed auto-start leaves the card saved for retry.

Start creates or reuses `.entomatical/wt/<id>` on `task/<id>`. Subtasks branch from their parent. Worktrees separate working copies; they do not restrict tools, accounts or access beyond the session's permission settings. Found external sessions need not have board-created worktrees.

**Card terminal** embeds a resizable terminal. Ordinary Antigravity and Grok cards open in their provider's panel when available. Grok's panel requires the relay. With no provider panel, an ordinary Antigravity card opens in VS Code's Terminal panel and Grok opens in its card terminal. **Focus** brings the session into view. Continue the conversation or answer a request directly in the panel or terminal.

**Plan first** writes a plan for the task instead of starting it. Switched on, **Add task** adds the card and starts nothing. A planner then works in its own tab beside the board, where you see what it was sent, each file it reads, its thinking and its answer. It can read the project and cannot change it; a Grok or Antigravity planner cannot read files there and plans from a project summary. The plan is saved as `workflows/<date>-<name>.plan.json` in the main checkout and committed there (never pushed), so **Run a plan…** lists it, and the card gets **Run this plan now**, which shows the steps first: nothing starts until you press Run. The plan's steps use the account, model, effort and permission mode you picked for the card.

While the planner works the card is shown in Running, with **Show planning** and **Cancel planning**. If the planner needs an answer first, the card moves to Needs you and its Plan section has a box for each question, filled with a suggested answer: change what you like, empty a box to let the planner decide, and press **Plan with these answers**. A card whose plan is ready is in Needs you too. **Plan again** writes a new plan and moves the earlier one to `workflows/archive/`; **Start** is still there when you would rather run the task as it is. Once you run the plan from its card, the card goes to Done and names the plan's card.

The arrow beside **Plan first** picks the planner's provider, model and effort, as for the other helpers. Unpicked, it is the card's own account on its most capable model. **Planning prompt** in the composer shows the method the planner follows (`docs/orchestrator/PLANNER.md`) with your task last. Delegation needs no switch: a Claude card opens work cards of its own with `board.js add`, within the run limits, and a plan it submits with `board.js plan` waits for your approval.

### Titles and prompt helpers

The composer has no title box. With **Auto title** on, a provider-specific helper names the task; its tooltip says which model, and on a Claude account the task takes the title Claude Code gives its session. With it off, the prompt's first line is the title. The arrow beside **Auto title** picks the provider, model and effort of the naming helper.

**Rename** and **Generate title with Haiku** use provider-specific naming paths. Claude terminal sessions can use `/rename` while idle; a session in another window must be renamed there. Saved-title readback does not guarantee immediate live-tab synchronization; reopening a Claude tab may be needed.

**Refine draft** turns a rough request into an editable task prompt. It brings the deliverable and permission boundaries forward, groups scattered requirements, and carries corrections and exceptions into the proposal. A clear request can come back unchanged. If the helper needs a decision, it can ask up to three questions. Work already authorized can stay in the proposal with the remaining decision reserved for you. **Apply proposal** puts the wording in the input box. You can edit it, keep your draft or restore the original. **Show progress** opens the helper tab and shows the selected model. You can cancel a call, and unfinished calls time out after ten minutes. Drafts and finished proposals survive a webview reload.

### Acceptance checks

An orchestrator's or plan step's acceptance checks run in its worktree at Review, with running/passed/failed states, **Retry checks** and logs under `.entomatical/checks/<id>`. Generated commands judged to change files or reach the network are dropped with a warning. This is not a general sandbox for sessions or workflow commands. Passing checks do not prove task acceptance by themselves. (Per-card Done when completion rules and automated Review against Done when were retired in 0.9.1.)

## Status, review and integration

For a whole-run review, the board also lists requirements from your original request and subsequent human instructions. A missing deliverable keeps the run open. If you withdraw a requirement, use the exact waiver shown in the review question. Finish checks the current scope again before delivery.

| State or hint | Meaning |
|---|---|
| Queued | Saved; waiting for start, dependency or capacity. |
| Running | Session activity is being observed. |
| Needs you | Open the session to address a permission or interaction request. |
| Review | A turn ended or the session stopped without its normal completion hook. Assess the work. |
| Done | Marked done or completed through integration/cleanup; discarded work is distinguished in dependency handling. |
| Asked you something | A heuristic detected a question in the last reply. The card is shown in Needs you and keeps Review's actions. |
| Quiet / Repeating | No recent activity or repeated identical tool input. Neither stops work or changes state. |

Prompt/tool hooks generally indicate Running, permission requests Needs you, and turn completion Review. Exits/interrupts have provider-specific handling. A summary's status line says what the card is doing or what it needs (with live-line seconds ticking smoothly in place); summaries and open cards also surface Review age and waiting reason (with a **Stale** filter chip) so long-waiting work stays visible without stopping sessions or marking work complete. The open card shows prompts and replies, the latest reply, observed activity and context budget cues, activity times and recorded workers. Quiet starts after ten minutes without activity and becomes orange at twenty; Repeating detects five identical consecutive calls. These hints are not diagnoses. A worker ending a turn does not establish its goal was achieved.

Notifications open board-created sessions that need input or ended a turn; found sessions do not notify. `entomatical.notifications` controls them. Done starts folded in every look. Secondary actions are in the card's **…** (More actions) menu, which is also its right-click menu; use source control for diffs.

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
| Create PR | On Review and Done cards in a GitHub repository (with `gh` installed and signed in), previews the base/head branch, commits, dirty/push state and any existing PR, then creates a Pull Request only after explicit confirmation. |
| Delete task | Remove the card, optionally discarding the worktree too. |

Finish can invoke Claude for commit messages or conflict resolution, even for another provider's task; those calls require Claude access and use quota. A later failure reports the step and earlier actions, keeping the worktree where applicable. Earlier commits/pushes are not automatically undone. Finish/Merge can also write to linked context below.

On Windows, Finish ends every process that still has the card's worktree folder open, then confirms it has gone before it removes the folder. That includes a process using the folder as its working folder, one with a file inside it open, and one running a program stored there. It does this right after closing the session (before commit and merge) and again just before the folder is removed. Discard, Merge and a run's cleanup do the same, but only when no session the board knows uses the folder, this card's or another card's. Only Finish ends another card's session, or one no card holds, that runs in the folder, once the card's own session has closed. Each process ended is listed in the card's timeline ("Ended 2 processes that still had its folder open: node.exe (process 12), …").

Finish never ends the VS Code window the board runs in, an app with a visible window (File Explorer, an editor) or a part of one, Codex's shared server (unless the folder is its working folder), or a git command of the board's own (a git the board itself runs there, left to end by itself). If one of those still has the folder open, Finish keeps the worktree whole and names it: "…because the folder is still open in explorer.exe (process 12: an app with a window, which Finish does not end). Close it. Then press Finish again: it only retries the cleanup." If nothing it can end is found (the system's and other users' programs cannot be read), it says so and asks you to wait a moment before pressing **Finish** again.

On Linux, Finish does not end these processes. It still refuses while a process has its working folder inside the worktree. On Linux, and for a Codex running in WSL, Finish still closes a Codex card's verified local MCP helpers as before, which needs Python 3 with `psutil`; if another session uses the folder or helper ownership is unclear, it keeps the folder and records the reason.

## Larger jobs

Cards can exchange high-priority messages across Claude, Codex, Grok and Antigravity. A parent checks its inbox between steps. A direct send can wake a running Codex turn, appear after a Claude tool call, or wake a listening card. The sender gets confirmation when the board queues the message. For confirmation that a person or agent acted on it, ask the recipient to reply.

For a dynamic delegation plan, expand **Submitted plan** to read the text you are approving. If you change a limit, choose **Preview limits**, review the updated values, then **Approve**. A changed or missing plan file requires the planning card to submit it again.

Use one card for a bounded job. **Run a plan…** executes known steps in `workflows/<name>.plan.json` or private `.entomatical/workflows/<name>.plan.json`; starter plans live in `workflows/`. Variables and per-item steps are supported. Choose a plan to open its setup. **Setup** contains variables (including typed `text` and `list` inputs for version 2 governed plans), worker defaults and optional review roles; **Steps** shows each step and its exceptions; **Dependencies** and **Presets** hold the optional editors. The run status and **Review effective run settings** stay available as you switch sections; **Run plan** creates a plan card and its step cards only when validation succeeds (with SHA-256 hash-bound preview approval and stale-preview refusal for version 2 plans, keeping version 1 plans compatible). The dependency editor supports drag or move buttons and explicit dependency changes; **Save dependency edits as new plan** saves those edits separately. Personal settings presets contain execution choices, not task text or variables. Cancel returns to your ordinary task draft. A changed source must be selected again.

Ready steps may wait for capacity. Check-based review can automatically integrate passing steps into the plan branch; model review adds a reviewer. Final Finish remains separate. When a run finishes, its plan file normally moves to `archive/` in its folder (committed on main for `workflows/`), so the list shows only plans not yet run. A plan with variables stays available for reuse, a version 2 plan stays where it is (another run is refused unless it is marked `reusable`), and a changed source file is not archived by that run. A plan chosen outside the workflow folders stays where it is.

An **Orchestrator** plans and divides work as results arrive. Approve its root plan, scope and caps before workers open. Limits cover open/total cards, depth and follow-ups; budgets depend on available measurements. Automatic watchers require explicit approval opt-in, consume slots/model calls and are not enabled by older approvals. Optional judge, scribe and research roles have scoped duties. A judge verdict does not mark work Done. Board child cards and provider-native subagents are distinct.

An orchestrator on a Claude account opens in a terminal on its card unless you pick **Panel** beside **Resume** on its card. In a terminal the board types the card's notices: a child settled, a message, the plan's approval. The board cannot type into the Claude Code panel, so there the session runs `board.js listen` under Claude Code's Monitor tool, and each notice wakes it. A Monitor lasts 30 minutes at most; the session starts it again. While nothing listens the card shows **notices waiting**, and the session can read them with `board.js receive`.

Some unattended paths default to **Bypass permissions**. Scope instructions do not create a technical sandbox. Run policy `noSync` exports `ENTOMATICAL_NO_SYNC=1` for cooperating external hooks; it does not block networking, suppress hooks that ignore it, or disable linked Asana/Obsidian writebacks.

Run menus offer Pause, Resume, Stop and Archive run. The installed board supplies CLI instructions to its task sessions. Source contributors can inspect `tools/board.js`, `src/plan.ts`, `workflows/` and the runtime role briefs `docs/orchestrator/BRIEF.md` and `docs/orchestrator/REVIEWER.md` for advanced behavior.

## Optional context links

Ordinary cards need no external context source. Choose a source from the composer's **Choose context source** dropdown, with **Entomatical: Choose Context Source**, or via `entomatical.contextSource` (`none`, `asana`, `obsidian`, `github`). Changing the selection does not unlink existing cards or stop their completion writebacks. Unlink cards separately.

**Asana:** use **Entomatical: Set Asana Token** and **Entomatical: Choose Asana Project** (shown in the Command Palette while `entomatical.contextSource` is `asana`). `ASANA_PAT` takes precedence over SecretStorage. Link an existing task or create one when requested. Bounded descriptions/recent comments enter session context. **Finish or Merge posts a comment with up to 3,000 characters of the last reply; Mark done does not.** Existing task names/descriptions are not edited/deleted. Lists are bounded and report truncation. Clearing the project stops list refresh but does not unlink cards.

**Obsidian:** choose a vault/folder accessible to the extension host, link a Markdown note or choose **New Obsidian note**. Up to 6,000 characters enter session context. **Finish or Merge appends up to 3,000 characters of the last reply; Mark done does not.** Existing text stays and deleted notes are not recreated. Discovery lists up to 500 notes, excluding hidden folders/symlinks. **Entomatical: Refresh Obsidian Notes** reloads it (shown in the Command Palette while `entomatical.contextSource` is `obsidian`); the card's **Obsidian note** menu changes/unlinks a note.

**GitHub:** requires the standalone `gh` CLI installed on `PATH` and signed in (`gh auth login`) inside a GitHub repository. With `entomatical.contextSource` set to `github`, the composer lists open issues so you can link one and pass its bounded description and recent comments (up to 12,000 characters) into the card's initial context. On Review and Done cards, **Create PR** prepares a Pull Request from the card's branch and shows a preview (base/head branch, commits, dirty/push status, and any existing PR) for explicit confirmation before publishing. Existing Git, Asana and Obsidian workflows remain unchanged.

Linking after a conversation started does not retroactively send its context. A writeback failure warns without undoing integration. Using linked context sends that content to the selected coding provider in the prompt.

## Optional speech

Speech is separate from coding-provider access. Speech settings are in VS Code's Settings under Entomatical → Speech: open them with the gear in the board's title bar, or **Entomatical: Speech Settings**. Select Local Whisper, Local Parakeet, OpenAI, Groq or Deepgram as the provider; the links in the settings' descriptions choose the folder and model or set the API key. A **Dictate** click while speech is not set up opens these settings and says what is missing. Enable editor microphone access. Linux needs `arecord` from `alsa-utils`; Windows uses the packaged recorder. Local engines/models are separately installed.

### Dictate into a terminal

Focus a running VS Code terminal and press **F8**, or run **Entomatical: Dictate into Terminal**. F8 again stops recording and inserts any final transcript. The transcript goes to the terminal selected when recording began, even if focus moves. Entomatical inserts it as pasted text without pressing Enter. Review it before submitting it to a shell or coding agent. Closing that terminal cancels dictation and discards late text.

This uses the same saved speech provider, model, API key and microphone as board dictation. The status bar shows recording/transcription progress; **Entomatical: Cancel Dictation** cancels it. F8 is bound while a VS Code terminal has focus; it is not a shortcut inside the board's embedded card terminal. If `terminal.integrated.sendKeybindingsToShell` is on, turn it off to use the shortcut. Entomatical adds its command to the global `terminal.integrated.commandsToSkipShell` setting so the shortcut stays in the editor. Live microphone acceptance for this shortcut remains pending on Windows and Linux.

**Whisper:** **Entomatical: Choose Local Speech Folder**, then **Entomatical: Choose Local Speech Model**. Live dictation needs compatible `whisper-cli` and `whisper-stream` plus a Whisper GGML model. Parakeet/VAD models are excluded; a recognized header cannot establish full-file integrity.

**Parakeet:** select its own folder and TDT GGML model; files beside Whisper can be discovered automatically. It never substitutes the Whisper executable/model. It records until Stop, silence or its limit, then transcribes locally with automatic language detection. **Entomatical: Parakeet Tools** exposes threads/GPU/device, segment diagnostics, quiet output, multi-file transcription and text export. Use **Entomatical: Parakeet: Show Installed CLI Help** to inspect the executable's options; codec support varies by build.

**Cloud:** select the service and run **Entomatical: Set Speech API Key**. Keys are per-provider in SecretStorage; **Entomatical: Remove Speech API Key** removes the selected key. Audio uploads after recording stops. Charges, quota, retention and model availability follow that service. Coding sign-in does not supply speech API credentials.

`entomatical.speech.language` accepts a language code or `auto`; Parakeet detects automatically and ignores it. `entomatical.speech.silenceSeconds` sets local silence stopping, from 0.5 to 60 seconds. Microphone recording is bounded to two minutes, with a separate transcription timeout. Failure never silently switches engines/services. Retired saved providers, including Claude dictation, resolve to Local Whisper without deleting the old setting; this migration behavior is distinct from failure fallback.

Local record-then-transcribe uses temporary audio/transcript files and attempts cleanup afterward. Parakeet details contain speech and local paths; capture is in memory until replaced/shutdown, but opened/saved documents may persist in editor backups. Local audio processing does not keep later submitted coding prompts local.

## Usage and settings

**Claude usage.** An account's row in Accounts and the account picker label tiers such as `max_20x` as reported by Claude Code. The CLI tier alone cannot confirm account verification. The board shows account-wide percentages and withholds a window when its meters disagree. Model-specific meters such as Fable’s weekly limit are outside these totals.

Automatic account switching requires measured usage below 95% for both windows, or a CLI meter list that reports only weekly meters with account-wide weekly usage below 95%. If a valid list reports no applicable meters, Refresh clears the earlier numbers. A missing endpoint in any finished run makes that window’s total unknown for the task. Other windows with complete readings still contribute to their own totals.

Refresh records when Entomatical received the CLI reply. Claude Code 2.1.331 can reuse a snapshot less than 60 seconds old. After a failed upstream fetch it can also return cached named readings without the original observation time. Two successful refreshes can therefore repeat one observation. They cannot independently establish how much allowance a turn consumed. The board marks its local reading stale after fifteen minutes and awaits another reading when a reset passes. If the CLI request itself fails, the board shows the error and retains the earlier reading.

Codex reports the usage windows for its plan. For SuperGrok, Accounts shows the percentage used from the shared weekly allowance, the reset time when available, and when the board last read it. Refresh queries the selected Grok profile without starting a model turn. Cards can read the same figures with `board.js accounts`. [Grok usage limits](https://docs.x.ai/grok/faq#how-do-supergroks-weekly-usage-limits-work)

**Session details** shows worker model/effort only when recorded and renders any run policy in plain English (never raw JSON). Cards show no token counts.

**Command Palette.** All user-facing commands are grouped under the **Entomatical** category with concise titles. Context-specific commands appear only when relevant (for example Asana/Obsidian commands when that context source is selected, and **Cancel Dictation** only while recording), while card-context and internal commands stay out of the palette.

| Setting | Purpose |
|---|---|
| (all) | The gear in the board's title bar, or **Settings** on the board, opens them in VS Code's Settings. |
| `entomatical.theme` | The board's look: `lanes` (the default), `inbox`, `focus` or `table`. See [Choose a look](#choose-a-look). |
| `entomatical.cards.order.*` | The order of the cards in each column (`queued`, `running`, `review`, `needsYou`, `done`): `waiting`, `updated`, `newest` or `oldest`. |
| `entomatical.agentColors.*` | Customize provider colors (`claude`, `codex`, `grok`, `antigravity`) live across the board legend, composer, accounts and cards; leave empty to use the theme defaults. |
| `entomatical.appearance.*` | Layout widths, color preset, density, corner radius, stripe and edge widths, Needs you tint, tile title lines, which marks show, size, fonts and animations. See [Change how the board looks](#change-how-the-board-looks). |
| `entomatical.statusColors.*`, `entomatical.uiColors.*`, `entomatical.activityColors.*`, `entomatical.usageMeter.*` | Colors of the five statuses, of the board itself (accent, backgrounds, borders, text, links, focus, errors, Bypass), of the activity strip, and of the usage bars with their thresholds. Empty: the default. |
| `entomatical.cardTerminal.*` | The terminal in an open card: font size, font, line height, cursor shape, scrollback and height. |
| `entomatical.cards.*` | Which parts the open card shows: prompts, session details, timeline, run report, agents, check failures, and blocked profile reasons. All on by default. (`entomatical.cards.review` and `entomatical.cards.ruleComparison` are deprecated.) Also how many recent prompts it lists (`recentPrompts`) and when a card counts as quiet or long-waiting (`quietAfterMinutes`, `quietWarnMinutes`, `staleAfterMinutes`). |
| `entomatical.autoStart`, `entomatical.maxRunning` | Automatic starts and capacity. |
| `entomatical.openTabs.claude`, `.codex`, `.antigravity` | Where that provider's conversation opens as a tab: `otherTabs` (the default: the editor group with your other conversation tabs), `first`, `active` (the group you used last) or `right`. Terminals are not affected. Grok has no such setting: its extension shows the chat in its own side bar view. |
| `entomatical.terminal.autoTrustFolder` | On by default (`true`). Pre-records folder trust in each provider's persisted config before opening a card's terminal (or Claude/Codex panel) so new worktrees open without a folder-trust gate. Turn off to restore provider trust prompts. |
| `entomatical.prompts.checkLeads` | On by default (`true`). After a prompt button writes its prompt, one call to Claude Opus at low effort keeps only the word matches that bear on the request: about five seconds and 7,000 tokens a press. Off: the word matches go in at once, unchecked. |
| `entomatical.memory` | Linux only. Set `claude`, `codex`, `grok`, or `antigravity` to a size such as `6G` or to `auto` (available memory minus 2 GiB, rounded down to MiB with a 4 GiB minimum). The default is `{}`, which leaves each CLI wrapper's default in effect. Entomatical does not apply the limit itself: it hands the value, as `CLAUDE_SCOPE_MEM_MAX`, to a process wrapper of your own (the `claudeCode.claudeProcessWrapper` you had before Entomatical's, recorded in `~/.entomatical/inner-wrapper` and chained), which must set the limit, for example in a `systemd-run --user --scope -p MemoryMax=…` scope. Without such a wrapper no limit is set, and Entomatical says so once. Applies to new terminal and card-terminal sessions, to the Grok and Antigravity cards the board runs unattended, and to Claude panel launches. Codex panels pick up changes when their app-server next starts, and Grok panels (through the Grok relay) when their next session starts. The Antigravity extension panel manages its own processes. |
| `entomatical.notifications` | Session notifications. |
| `entomatical.quietStartup` | On by default. In windows with an active board, restores board focus, closes the secondary sidebar, and turns off workspace and global `chatgpt.openOnStartup`; windows without a board keep their sidebar, view and workspace settings untouched (only clearing global `chatgpt.openOnStartup` if `true`). |
| `entomatical.codexPath` | Codex CLI override. |
| `entomatical.antigravity.terminal.*` | VS Code's default terminal profile opens Antigravity terminal cards. Set `shellPath` and optional `shellArgs` to use another local shell. The shell needs Node.js on `PATH`. Set `preserveFocus` to keep keyboard focus where it was when the terminal opens. |
| `entomatical.contextSource`, `entomatical.asana.project`, `entomatical.obsidian.folder` | Context selection (`none`, `asana`, `obsidian`, `github`) and locations; existing links remain. |
| `entomatical.speech.*` | Provider, paths, models, language, silence and Parakeet controls. |
| `entomatical.orchestrator.enabled`, `entomatical.orchestrator.caps` | Enable coordination and set enforced limits/optional measured budgets. |
| `entomatical.orchestrator.childNotifications` | Child notifications; off by default. |
| `entomatical.orchestrator.claimAfterMinutes` | Idle-holder takeover threshold. Takeover (F95) is checked live on Windows; the Linux check is still pending. |

## Troubleshooting

- **Missing CLI/account:** verify installation/sign-in in the editor environment and refresh Accounts. Check Codex path/WSL settings. An editor extension alone is insufficient.
- **WSL is not answering:** use **Check Now**, recover WSL if necessary, then accept **Reload Window** when it answers. Shutting WSL down also ends its other running processes; preserve work before doing so. Entomatical will not switch these tasks to Windows Codex.
- **Waiting at start:** inspect provider folder-trust and hook approval in the session. One hook approval does not approve others.
- **Worktree start failure:** inspect Git's error, existing branches/worktrees and Windows path length. Preserve remaining files before cleanup.
- **Read-only board:** another editor window owns the repository's board. Use it or close that owner; ownership transfers when it closes or stops refreshing.
- **Generic Codex tab:** saved thread naming and tab naming differ. The observed Codex extension may show the correct conversation header but a generic tab. Use header/card identity. Terminal mode gives new tasks a separate task terminal; it does not migrate or repair existing editor tabs.
- **Missing found session:** Claude discovery uses undocumented session registry files. Codex discovery uses Linux process/session matching and is Linux-only; it is not universal discovery. Found Codex sessions can move to Done when closed.
- **Speech error:** check recorder/microphone, executable/model compatibility or selected cloud key/quota. Failure does not trigger fallback.
- **Passed checks, wrong result:** examine the requirements and actual output; checks prove their assertions, not the entire goal.

For development checks and their limits, see the [development guide](https://github.com/r-spring/entomatical-public/blob/main/docs/development.md). Report reproducible bugs in [GitHub Issues](https://github.com/r-spring/entomatical-public/issues); use the [security policy](https://github.com/r-spring/entomatical-public/blob/main/SECURITY.md) for suspected vulnerabilities.
