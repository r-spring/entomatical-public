// Entomatical board, a card: per-card memory, its time, delivery and meta lines, the minute timer, the tips, the status line, the actions,
// the chips, the summary model and the full card. Loaded after compose.js.
const openPrompts = new Set(); // task ids whose prompt list is expanded
const showAll = new Set(); // task ids showing every prompt, not just the latest
const agentToggle = new Map(); // task id -> whether the user opened or closed its subagent list
let RECENT = 3; // F178: entomatical.cards.recentPrompts (applyAppearance)
const fmtPts = (n) => (Math.round(n * 10) / 10).toString(); // whole points, one decimal when the move was small

// Times on a card: when it started, and how long since it last changed.
const clock = (iso) => formatHostDate(iso, state, "toLocaleTimeString", { hour: "2-digit", minute: "2-digit" });
const ago = (iso) => {
  const m = Math.round((Date.now() - parseTs(iso)) / 60000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};
// Who last typed in a card terminal (F89): you, or a parent card through board.js type.
const terminalInputLine = (t) => t.terminalInput && (isAcpTask(t) || t.cardTerminal) ? el("div", { className: "muted",
  textContent: t.terminalInput.by === "you" ? `You typed in the terminal ${ago(t.terminalInput.at)}` : `Card ${t.terminalInput.by} typed in the terminal ${ago(t.terminalInput.at)}` }) : null;
// Where a card's work stands against the main folder (the user, 15 November 2026): delivered, waiting, or the last delivery refused.
// Only on a card the host counts (t.countsWork: a worktree and branch, not done, not a plan or workflow step). t.delivers: the board also
// delivers it every few turns and at Review; a card it counts but never delivers by itself (an orchestrator's card, the plan card, a
// branch outside task/) shows only its waiting work, with a mouse-over that promises no delivery.
const DELIVERY_OFF = "Automatic delivery is off (entomatical.deliver.everyTurns is 0). Finish delivers it.";
const NOT_DELIVERED_BY_ITSELF = "Entomatical does not deliver this card by itself. Its work reaches the main folder when it is finished.";
const deliveryLine = (t) => {
  if (!t.countsWork || !t.worktree || t.status === "done") return null;
  if (!t.delivers) return t.notInMain > 0 ? el("div", { className: "muted delivery", textContent: `Not in main folder yet: ${t.notInMain} change${t.notInMain === 1 ? "" : "s"}`, title: NOT_DELIVERED_BY_ITSELF }) : null;
  const d = t.delivery, n = state.deliverEveryTurns ?? 3, waiting = t.notInMain;
  if (d?.refused && waiting !== 0) return el("div", { className: "muted delivery refused", textContent: `Not delivered: ${d.refused}`, title: `Delivery refused ${stamp(d.at)}: ${d.refused}` });
  if (waiting > 0) return el("div", { className: "muted delivery", textContent: `Not in main folder yet: ${waiting} changes`,
    title: n > 0 ? `Next delivery in ${Math.max(n - (t.deliveryTurns || 0), 1)} turns, or when this card reaches Review. Finish delivers it now.` : DELIVERY_OFF });
  if (!d?.sha) return null;
  return el("div", { className: "muted delivery", textContent: "In main folder", title: n > 0
    ? `Delivered ${stamp(d.at)}: ${d.files} files, commit ${d.sha}. Entomatical brings this card's work into the main folder every ${n} turns and when it reaches Review.`
    : `Delivered ${stamp(d.at)}: ${d.files} files, commit ${d.sha}. ${DELIVERY_OFF}` });
};
const vaultLine = (t) => t.vaultStatus ? el("div", { className: t.vault?.state === "uploaded" ? "muted vault-status" : "waiting vault-status", textContent: t.vaultStatus }) : null;
// A card's muted line. Its own function so the timer below can redraw just this text.
const meta = (t, byId = renderTasksById) => {
  const parent = t.parentId ? (byId.get(t.parentId) ?? state.tasks.find((p) => p.id === t.parentId)) : undefined;
  const agyOrch = typeof agyOrchestratorSummary === "function" ? agyOrchestratorSummary(t.agyOrchestrator) : "";
  return [t.id, t.account || "~/.claude", modelText(t), t.effort && `${t.effort} effort`, agyOrch, t.permission && permissionLabel(t.provider, t.permission), t.adopted && "found running", t.merged && "merged", t.asana && `Asana: ${t.asana.name}`, t.obsidian && `Obsidian: ${t.obsidian.note}`, parent && `↳ ${parent.title}`, `started ${clock(t.createdAt)}`, ago(t.updatedAt)].filter(Boolean).join(" · ");
};
// The Quiet chip each task had when its summary or full card was last drawn (cardChips records it; null: none). The timer below compares
// against it, because a summary row draws no chips and a card can be off screen, so the page itself cannot say what was shown.
const quietShown = new Map();
// An idle board posts nothing, so update the card ages each minute.
function tickCardAges() {
  if (document.hidden || copyOnSelect?.holding()) { if (!document.hidden && copyOnSelect?.holding()) redrawHeld = true; return; }
  const byId = new Map((state.tasks || []).map((t) => [t.id, t]));
  paintAges(boardRoot);
  for (const cardEl of boardRoot.querySelectorAll(".card[data-task]")) {
    const t = byId.get(cardEl.dataset.task), m = t && cardEl.querySelector(".meta");
    if (m) m.textContent = meta(t, byId);
  }
  // The Quiet chip (F80) counts up in place; appearing, going, or crossing QUIET_LATE needs the card drawn again (render keeps focus and selection).
  let redraw = false;
  for (const [id, shown] of quietShown) {
    const t = byId.get(id), fresh = t ? quietChip(t) : null;
    if (!t) quietShown.delete(id);
    // Forgotten until drawn again, so a task no look draws asks for one redraw, not one a minute.
    else if (!!shown !== !!fresh || (fresh && fresh.classList.contains("late") && fresh.textContent !== shown)) { quietShown.delete(id); redraw = true; }
    else if (fresh && fresh.textContent !== shown) {
      const escaped = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(id) : id;
      for (const chip of boardRoot.querySelectorAll(`[data-id="${escaped}"] .chip.quiet, .card[data-task="${escaped}"] .d-meta .chip.quiet`)) {
        chip.textContent = fresh.textContent; chip.className = fresh.className;
      }
      quietShown.set(id, fresh.textContent);
    }
  }
  if (redraw) render();
}
setInterval(tickCardAges, 60_000);
// UI-067: smooth 1-second updates for live-line elapsed seconds without rebuilding the DOM.
function paintLiveSeconds(root) {
  if (!root || document.hidden || copyOnSelect?.holding()) return;
  for (const span of root.querySelectorAll("[data-doing-at]")) {
    const at = Number(span.dataset.doingAt);
    if (!Number.isFinite(at)) continue;
    span.textContent = `doing: ${span.dataset.doingText || ""} · ${secondsAgo(at)}`;
  }
}
setInterval(() => { if (!document.hidden && typeof boardRoot !== "undefined") paintLiveSeconds(boardRoot); }, 1000);
document.addEventListener("visibilitychange", () => { if (!document.hidden && typeof boardRoot !== "undefined") { tickCardAges(); paintLiveSeconds(boardRoot); } });

const RUN_PLAN_NOW_TIP = "Run the plan this card wrote. It shows the steps first; nothing starts until you press Run.";
// Plan first (F78; redesigned 8 December 2026): the planner's run on a card that was added and not started (planningOf, card-parts.js).
const SHOW_PLANNING_TIP = "Bring back the planner's tab: what it was sent, each file it reads, its thinking and its answer as they stream in";
const CANCEL_PLANNING_TIP = "Stop the planner. No plan file is written, and the card keeps Plan again and Start.";
const PLAN_AGAIN_TIP = "Run the planner on this task again, in its own tab. A new plan replaces this card's earlier one, which moves to workflows/archive/.";
const PLAN_ANSWERS_TIP = "Run the planner again with these answers, in its own tab.";
const START_UNPLANNED_TIP = "Start this task as an ordinary session, without a plan. A planner still working on it is stopped.";
const FINISH_TIP = "Close the session, commit, merge into the target branch (pushing to its remote first when one is configured), then delete the worktree. Stops the card's own work if it is still running, never another card's. Shows the plan first; stops and keeps the worktree if a step fails, and if a remote does not accept it, asks the task's session whether to fix the cause.";
// F131: the card's conversation runs in an extension panel (Task.providerPanel), not in a terminal.
const inProviderPanel = (t) => isAcpTask(t) && !!t.providerPanel && !t.cardTerminalStarted;
const cardShowsTerminal = (t) => !!(t && (isAcpTask(t) || t.cardTerminal) && t.worktree && !inProviderPanel(t) && !t.cliEditorTab && !t.vscodeTerminal);
// Antigravity terminal resume reopens the terminal's own conversation from agy's CLI store (src/agyStore.ts).
const REOPEN_TERMINAL_TIP = "Open this card's conversation again in a terminal on the same worktree.";

// The keys of the card's native right-click menu (package.json webview/context), read from the nearest data-vscode-context. The More
// button opens the same menu.
function cardContext(t) {
  const canCreatePr = (turnEnded(t) || columnOf(t) === "done") && !!t.branch && !t.discarded && !t.adopted && (!!state.github?.available || state.contextSource === "github");
  return JSON.stringify({ webviewSection: "entomaticalTask", taskId: t.id, entomaticalDone: t.status === "done", entomaticalCanSwitch: t.status !== "done", entomaticalAsana: (!!state.asana || !!t.asana) && t.status !== "done", entomaticalObsidian: (!!state.obsidian && state.contextSource === "obsidian" || !!t.obsidian) && t.status !== "done", entomaticalCanMerge: !!t.worktree && !t.adopted && !renderLiveSet.has(t.id), entomaticalCanFinish: !!t.worktree && !t.adopted, entomaticalCanCreatePr: canCreatePr,
    entomaticalMaster: !!t.run, entomaticalPaused: !!t.paused,
    // F117: Make orchestrator, for a card of the user's own that is not one yet (Board.makeOrchestratorRefusal asks the same and decides).
    entomaticalCanOrchestrate: state.orchestratorEnabled !== false && !t.orchestrator && !t.openedBy && !t.planRun && !t.workflow && !t.role && !t.council && !t.governedBy && t.status !== "done",
    // F129: Write handoff, on any card whose session has started and that is not Done (the host refuses a Done card too).
    entomaticalCanAsk: !!t.sessionId && t.status !== "done",
    entomaticalCanHandoffContinue: t.status !== "done" && !t.pendingHandoff && (!!t.sessionId || !!t.providerPanel || !!t.cardTerminalStarted),
    preventDefaultContextMenuItems: true });
}

// The one line that says where a card stands (contract 5.3): the first that applies, from errors down to the column's plain word.
// The texts are those of the card's own lines and chips, so a summary says what the full card says.
function statusLine(t) {
  const column = columnOf(t);
  const firstLine = (text) => (text || "").split("\n")[0];
  const line = (kind, text, title = text) => ({ text, kind, title });
  if (t.launchError) return line("err", `Launch failed: ${t.launchError}`);
  if (t.memoryOom) return line("err", `A command was ended at the memory limit (${t.memoryOom.size})`);
  if (t.checks?.status === "error") return line("err", `Check failed: ${firstLine(t.checks.error)}`, `Check failed: ${t.checks.error}`);
  if (t.selfFinish?.error) return line("err", firstLine(t.selfFinish.error), t.selfFinish.error);
  if (t.repeatStop && t.status === "needs-input") return line("warn", `Paused: repeating ${t.repeatStop.tool} ×${t.repeatStop.n}`);
  if (t.plan && !t.approved) return line("warn", "Plan ready to approve");
  if (t.stepHold && t.status !== "done") return line("warn", `Needs you: ${t.stepHold}`);
  // Plan first (F78): where the card's planner stands, while the task itself has not started.
  const planning = planningOf(t);
  if (planning === "failed") return line("err", `Planning failed: ${firstLine(t.planHelp.error)}`, `Planning failed: ${t.planHelp.error}`);
  if (planning === "questions") return line("warn", "The planner asked you something");
  if (planning === "written" && t.planReady) return line("warn", "Plan ready to run");
  if (planning === "running") return line("live", "Planning in its own tab");
  if (planning === "cancelled") return line("plain", "Planning cancelled");
  if (planning === "written") return line("plain", "Its plan file is no longer in workflows/");
  if (t.waiting) return line("warn", `Waiting for ${providerLabel(t)} to start: answer the prompt in its terminal (Focus)`);
  if (t.takeoverAsk) return line("warn", `takeover asked by ${t.takeoverAsk.by}`);
  if (t.profile?.mode === "strict" && t.profileBlocked) return line("warn", `Profile ${t.profile.snapshot.name} r${t.profile.snapshot.revision} · blocked`);
  if (t.pressureError) return line("warn", "watcher needs attention");
  if (t.asks && t.status === "review") return line("warn", "Asked you something");
  if (!t.resuming && t.interrupted && t.status === "review") return line("warn", inProviderPanel(t) ? "Interrupted: the last turn ended without finishing. Open the panel to continue." : "Interrupted: the last turn ended without finishing. Resume to continue.");
  if (t.repeating) return line("warn", `Repeating ${t.repeating.tool} ×${t.repeating.n}`);
  const quiet = quietMinutes(t);
  if (quiet >= QUIET_LATE) return line("warn", `Quiet ${quiet} min`);
  if (column === "needs-input") return line("warn", "Waiting for your answer");
  if (t.resuming) return line("plain", "Resuming: waiting for the session to start its next turn.");
  if (t.queueWait) return line("plain", t.queueWait);
  // The parity check reads a lower-case template only as a UI property's value (F70 owns "doing: {} · {}"), hence the title.
  if (column === "running" && renderLiveSet.has(t.id) && t.doing) return { ...line("live", { title: `doing: ${t.doing.text} · ${secondsAgo(t.doing.at)}` }.title), doingText: t.doing.text, doingAt: t.doing.at };
  if (waitingOn.get(t.id) === 1) return line("plain", "Waiting on 1 card");
  if (waitingOn.get(t.id) > 1) return line("plain", `Waiting on ${waitingOn.get(t.id)} cards`);
  if (column === "running") return line("plain", "Working");
  if (column === "review") return t.reply ? line("plain", firstLine(t.reply), t.reply) : line("plain", "Turn ended");
  if (column === "queued") return line("plain", "Not started");
  // Plan first (F78): a card whose plan was run went to Done without a session; it names the plan's own card.
  if (t.planHelp?.ran && !t.reply) { const run = renderTasksById.get(t.planHelp.ran); return run ? line("plain", `Its plan runs as: ${run.title}`) : line("plain", "Its plan was run"); }
  return t.reply ? line("plain", firstLine(t.reply), t.reply) : line("plain", "Finished");
}
// The status line as the full card draws it: the alert icon on a warning or an error, the spinner while the session works.
function cardLine(line) {
  const span = el("span", { textContent: line.text });
  if (line.kind === "live" && line.doingAt) { span.dataset.doingText = line.doingText || ""; span.dataset.doingAt = String(line.doingAt); }
  return el("p", { className: `ln ${line.kind}`, title: line.title },
    line.kind === "err" || line.kind === "warn" ? icon("alert") : line.kind === "live" ? statusIcon("running") : null,
    span);
}

// The card's actions (contract 5.4), fresh elements on each call. main: the one thing to do next, first of a fixed order; stop ends the
// work; rest: every other action of the full card in today's order (a summary gets none). A select stays right after its button.
function cardActions(t, full) {
  const live = renderLiveSet.has(t.id);
  const own = renderOwnSet.has(t.id); // running in a terminal this board opened
  // A Codex first turn in the background can only be stopped: its conversation opens in Codex's editor when the turn ends.
  const firstTurn = renderFirstTurnSet.has(t.id);
  const panelFirstTurn = renderPanelFirstTurnSet.has(t.id);
  const review = turnEnded(t);
  const canRestoreWorktree = !!t.worktree || (t.status !== "done" && !t.adopted);
  const reviewEditor = review && t.codexEditor && t.sessionId && canRestoreWorktree && !t.headless && !t.cardTerminal && !firstTurn;
  // Buttons by weight: primary is the one thing to do next, danger ends something, the rest are secondary (board.css).
  // sentAt: the extension logs how long a Focus click waited before it was taken (3 December 2026).
  const act = (label, type, weight = "secondary") => { const b = button(label, () => send(type, type === "open" ? { id: t.id, sentAt: Date.now() } : { id: t.id })); b.classList.add(weight); return b; };
  const actions = []; // { key, els }: what main and rest are chosen from
  const add = (key, ...els) => actions.push({ key, els: els.filter(Boolean) });
  if (review || live && (!firstTurn || panelFirstTurn)) {
    const terminalLabel = review ? "Focus" : "Focus terminal";
    if (t.cliEditorTab || t.vscodeTerminal) add("focus", act(terminalLabel, "open", "primary"));
    // Only the open card keeps its terminal (card-terminal.js prune), so a summary opens its card first and focuses the terminal
    // in the next frame, once it has opened (as board.js does for the host's terminalFocus).
    else if (((isAcpTask(t) && t.cardTerminalStarted) || t.cardTerminal) && cardShowsTerminal(t)) add("focus", Object.assign(button(terminalLabel, () => {
      if (full || boardUi.sel === t.id) cardTerminals?.focus(t.id);
      else if (openCard(t.id)) requestAnimationFrame(() => cardTerminals?.focus(t.id));
    }), { className: "primary" }));
    else if (review || !t.idleBackground) add("focus", act("Focus", "open", "primary"));
  }
  // O5: a blocked strict card offers the user's explicit switch; the host shows what would be inherited before it records the choice.
  if (t.profile?.mode === "strict" && t.profileBlocked && !live && t.status !== "done") add("profileDefaults", button("Run with Provider defaults instead", () => send("profileDefaults", { id: t.id }), "Drop this card's strict capability profile and inherit the account's own MCP servers, skills and plugins. You see the list first; the choice is recorded on the card."));
  // A card's terminal that ended (Stop, exit, window reload): Resume continues the card in a new terminal, which for Antigravity opens
  // the same conversation again (t.agyTerminal names it once the board has read it).
  const terminalResume = isAcpTask(t) && !!t.cardTerminalStarted && canRestoreWorktree && !live && !t.cancelled;
  const inPanel = inProviderPanel(t);
  // Plan first (F78): "" unless the card was added with Plan first and has not started; then its planner's state.
  const planning = planningOf(t);
  // A checks-only plan card runs no session (F72): the board runs its steps and merges them into it; Finish is its one action.
  if (t.status !== "done" && !t.sessionId && !t.cardTerminalStarted && !live && t.planRun?.review !== "checks" && !terminalResume && !inPanel) {
    const choice = !t.headless && !t.orchestrator && !t.openedBy && !t.workflow && !t.cardTerminal && (t.launchIn || hasProviderPanel(t.provider)) ? launchChoice(t.provider) : null;
    // On a planning card Start is a lesser action ("startTask" is never the main one): the planner's own actions come first.
    const startKey = planning ? "startTask" : "start", startTip = planning ? START_UNPLANNED_TIP : "";
    if (choice) {
      const wanted = startIn.get(t.id) ?? t.launchIn;
      if (wanted && [...choice.options].some(o => o.value === wanted)) choice.value = wanted;
      choice.onchange = () => startIn.set(t.id, choice.value);
      add(startKey, Object.assign(button("Start", () => { send("start", { id: t.id, launchIn: choice.value }); startIn.delete(t.id); }, startTip), { className: "primary" }), choice);
    } else add(startKey, Object.assign(act("Start", "start", "primary"), { title: startTip }));
    // FR-20: optional explicit "Schedule after reset" on queued cards when the selected account has a known future reset time.
    if (full && t.status === "queued" && !t.waitsForReset?.scheduled && typeof accountHeadroomFor === "function") {
      const hr = accountHeadroomFor(t.account || state.activeAccount);
      if (hr?.nextResetAt) {
        add("scheduleReset", Object.assign(button("Schedule after reset", () => send("scheduleReset", { id: t.id, at: hr.nextResetAt }),
          "Wait and start this card automatically after the selected account's next known reset. Ordinary Start stays available."), { className: "secondary" }));
      }
    }
  }
  if (terminalResume) add("terminalResume", Object.assign(button("Resume", () => send("resume", { id: t.id }), t.agyTerminal?.conversation ? REOPEN_TERMINAL_TIP
    : "Continue this card in a new terminal on the same worktree. The provider's earlier terminal conversation is not reopened."), { className: "secondary" }));
  if ((t.openedBy || t.orchestrator) && !live && !t.cancelled && !t.sessionId) add("cancel", act("Cancel card", "cancel"));
  // codexEditorTurn: a turn only Codex's editor holds (after a crash it never ends); Stop then moves the card to Review, Interrupted.
  // A working planner (F78) has Cancel planning where a working session has Stop.
  const stop = planning === "running" ? dress(Object.assign(button("Cancel planning", () => send("cancelPlanning", { id: t.id }), CANCEL_PLANNING_TIP), { className: "danger" }), "b-danger", "stop")
    : own || (t.codexPanelControls || t.codexEditorTurn) && (t.status === "running" || t.status === "needs-input") ? dress(act("Stop", "stop", "danger"), "b-danger", "stop") : null;
  if (inPanel) {
    // F131: Focus opens the conversation in its panel.
    if (!live && !review) add("focus", act("Focus", "open"));
  } else if (t.sessionId && canRestoreWorktree && isAcpTask(t)) {
    // Keep this branch so legacy ACP sessionId cards do not fall through to Claude/Codex Resume.
  } else if (t.sessionId && canRestoreWorktree && (!live || reviewEditor || t.idleBackground || t.interrupted && t.status === "review" || t.resuming)) {
    // F132: an orchestrator the user added on a Claude account resumes in a terminal or in the Claude Code panel. The choice beside
    // Resume starts on Panel (the user, 3 December 2026) and Resume always sends it (the host: resumeTask).
    const where = panelChoice(t) ? openInChoice("Where the card resumes") : null;
    if (where) { where.value = resumeIn.get(t.id) ?? "panel"; where.disabled = !!t.resuming; where.onchange = () => resumeIn.set(t.id, where.value); }
    const resume = button(t.resuming ? "Resuming…" : "Resume", () => { send("resume", { id: t.id, ...(where ? { openIn: where.value } : {}) }); resumeIn.delete(t.id); });
    resume.classList.add("secondary");
    resume.disabled = !!t.resuming;
    add("resume", resume, where);
  }
  // F99: the plan file this card wrote, while it is still in workflows/ (the host checks); the host runs it as Run a plan… does.
  // Not while its planner writes a new one, and not once this card's Run has started it (planHelp.ran, F78).
  if (t.planReady && t.status !== "running" && planning !== "running" && !t.planHelp?.ran) add("runPlan", Object.assign(button("Run this plan now", () => send("runPlan", { id: t.id }), RUN_PLAN_NOW_TIP), { className: "primary" }));
  // Plan first (F78). Working: its tab. Its questions: answered in the card's Plan section, which a summary opens. Ended: Plan again,
  // whose right-click picks the planner's provider, model and effort (F102).
  if (planning === "running") add("showPlanning", button("Show planning", () => send("showHelper", { requestId: t.planHelp.requestId }), SHOW_PLANNING_TIP));
  else if (planning === "questions") { if (!full) add("answerPlanner", button("Answer the planner", () => openCard(t.id), "Open the card: its Plan section has a box for each of the planner's questions")); }
  else if (planning) add("planAgain", pickable(button("Plan again", () => send("planCard", { id: t.id })), "plan", () => t.account, PLAN_AGAIN_TIP));
  // One press: close the session, commit, merge with the remote, push, update the local branch, delete the worktree. The extension confirms the plan first.
  // Never greyed out (the user, 6 November 2026): work still under way is stopped, after a warning in that dialog.
  if (t.worktree && !t.adopted) {
    const finish = pickable(button("Finish", () => send("finish", { id: t.id, sentAt: Date.now() })), "finish", () => t.account, FINISH_TIP);
    finish.classList.add("secondary");
    add("finish", finish);
  }
  const canCreatePr = (turnEnded(t) || columnOf(t) === "done") && !!t.branch && !t.discarded && !t.adopted && (!!state.github?.available || state.contextSource === "github");
  if (full && canCreatePr) {
    const pr = button("Create PR", () => send("createPr", { id: t.id }), "Preview and create a GitHub pull request for this branch");
    pr.classList.add("secondary");
    add("createPr", pr);
  }
  // F191: the pull request Finish opened when it did not push to the main branch.
  if (t.status === "done" && /^https?:\/\//i.test(t.pullRequest || "")) {
    const n = /\/pull\/(\d+)(?:[/?#]|$)/.exec(t.pullRequest);
    const open = button(n ? `Pull request #${n[1]}` : "Pull request", () => send("openPullRequest", { id: t.id }), "Open the pull request Finish opened for this card");
    open.classList.add("secondary");
    add("openPullRequest", open);
  }
  if (full && t.status !== "done" && (t.sessionId || t.providerPanel || t.cardTerminalStarted)) {
    const ho = button("Handoff & switch", () => send("handoffContinue", { id: t.id }), "Ask this session to write a handoff doc, then continue in a fresh session or on another account.");
    ho.classList.add("secondary");
    ho.disabled = !!t.pendingHandoff;
    add("handoffContinue", ho);
  }

  // Takes an action out of the list for main, its button dressed; null when the card has none.
  const pick = (key, kind = "b-pri") => {
    const i = actions.findIndex((a) => a.key === key);
    return i < 0 ? null : actions.splice(i, 1)[0].els.map((e) => e.tagName === "BUTTON" ? dress(e, kind) : e);
  };
  // A card drawn in Review: Focus first, then Finish with its arrow (the same menu as a right-click).
  const reviewMain = () => {
    const focus = pick("focus"), finish = pick("finish", focus ? "b-sec" : "b-pri");
    if (!focus && !finish) return null;
    const split = finish && withArrow(finish[0], "finish", () => t.account);
    return [...(focus || []), split].filter(Boolean);
  };
  // A summary takes the two answers to a failed check from the card's Done when section.
  const rule = full ? null : completionRule(t);
  const checks = rule ? checksButtons(t, rule) : {};
  const main = (t.repeatStop && t.status === "needs-input" ? pick("resume") : null)
    || (!full && t.plan && !t.approved ? [dress(button("Open plan", () => openCard(t.id)), "b-pri")] : null)
    || (checks.fix ? [dress(checks.fix, "b-pri"), dress(checks.retry, "b-sec")] : null)
    // In Review, Focus with Finish beside it comes before resuming an ended terminal; outside Review, Resume continues an ended terminal
    // and Focus opens a card at rest in its provider's panel.
    || pick("runPlan") || pick("showPlanning") || pick("answerPlanner") || pick("planAgain") || pick("start")
    || (review ? reviewMain() : null)
    || pick("terminalResume")
    || (inPanel ? pick("focus") : null)
    || pick("focus") || pick("resume") || pick("cancel", "b-sec") || [];
  const rest = !full ? [] : actions.flatMap(({ els }) => els.map((e) => e.tagName !== "BUTTON" ? e : dress(e, "b-sec")));
  return { main, rest, stop };
}

// A chip's kind (contract 5.2): Not done and .err are errors; a chip that asks for attention (today's .asks chips, Repeating, Unsure, a late
// Quiet, a takeover request, .warn) is a warning; the rest are plain.
const chipKindOf = (c) => c.matches(".err, .verdict-not-done") ? "err" : c.matches(".warn, .asks, .repeating, .verdict-unsure") ? "warn" : "";
// Chips of a run (F69, F71, F75, F76): who opened the card, how it runs, and what the board did to it. Fresh elements on each call.
const ML_COVERAGE_LABEL = {
  muted: "Muted", stopped: "Stopped by you", governed: "Managed by its run", completing: "Card action in progress",
  landed: "Already delivered", ready: "Ready for review", "needs-human": "Needs your decision",
  "provider-blocked": "Provider blocked", parked: "Parked", "delivery-failed": "Delivery failed",
  "retry-limit": "Retry limit reached", "awaiting-delivery": "Waiting for worker", unstarted: "Waiting to start",
  "usage-reset": "Waiting for usage reset", dependency: "Waiting for dependency", "provider-prompt": "Provider prompt waiting",
  "stale-running": "Running without recent activity",
  reopened: "Reopened · waiting for your next instruction",
};
const ML_DELIVERY_LABEL = {
  queued: "Follow-up queued", sending: "Sending follow-up", sent: "Waiting for worker acknowledgement",
  acknowledged: "Worker resumed", superseded: "Follow-up superseded", failed: "Delivery failed",
};
function mlCoverageOf(t) {
  return state.metaLord?.cardCoverage?.[t.id] || (t.metaLordMuted ? "muted" : t.metaLordState?.parkedKey ? t.metaLordState.parkReason || "parked" : "");
}
function mlCardStatusChip(t) {
  const mode = mlCoverageOf(t);
  if (!mode || (mode === "unstarted" || mode === "completing" || mode === "landed") || (!state.metaLord?.config?.enabled && !t.metaLordMuted)) return null;
  const text = mode === "awaiting-delivery" ? ML_DELIVERY_LABEL[t.metaLordDelivery?.state] : ML_COVERAGE_LABEL[mode];
  const title = (mode === "delivery-failed" || mode === "awaiting-delivery") ? t.metaLordDelivery?.reason
    : mode !== "reopened" && t.metaLordState?.parkedKey ? t.metaLordState.lastNote : undefined;
  return el("span", { className: `chip${["needs-human", "delivery-failed", "retry-limit", "provider-blocked"].includes(mode) ? " warn" : ""}`,
    textContent: `Meta Lord · ${text || mode}`, title: title || text || mode });
}
function mlCardDecision(t) {
  if (t.metaLord || (!t.metaLordDelivery && !t.metaLordState?.parkedKey && !mlCoverageOf(t))) return null;
  const mode = mlCoverageOf(t);
  const delivery = t.metaLordDelivery;
  const note = mode !== "reopened" && t.metaLordState?.parkedKey ? t.metaLordState.lastNote : "";
  const status = ML_COVERAGE_LABEL[mode] || ML_DELIVERY_LABEL[delivery?.state];
  if (!status || (!state.metaLord?.config?.enabled && !note && !delivery)) return null;
  return el("div", { className: "ml-report-item" },
    el("strong", { textContent: `Meta Lord · ${status}` }),
    note ? el("div", { textContent: note }) : null,
    delivery ? el("details", {},
      el("summary", { textContent: `Last follow-up · ${ML_DELIVERY_LABEL[delivery.state] || delivery.state}` }),
      delivery.question ? el("div", { textContent: delivery.question }) : null,
      el("div", { textContent: delivery.text }),
      delivery.reason ? el("div", { textContent: delivery.reason }) : null,
      delivery.retryAt ? el("div", { textContent: `Retry scheduled for ${stamp(delivery.retryAt)}` }) : null) : null);
}
function cardChips(t) {
  const quiet = quietChip(t);
  quietShown.set(t.id, quiet ? quiet.textContent : null);
  const chips = [
    t.controller ? el("span", { className: "chip", textContent: `Controller: external session ${t.controller.sessionId.slice(0, 8)}` })
      : (t.watchedBy || t.openedBy) ? el("span", { className: "chip", textContent: `Controller: ${t.controllerTitle || "card"} (${t.watchedBy || t.openedBy})` })
      : t.parentId ? el("span", { className: "chip", textContent: "Controller: you" }) : null,
    // Two plain literals, not one conditional: the parity check reads only a literal textContent (F72).
    t.planRun?.review === "model" ? el("span", { className: "chip", textContent: "plan · a model reviews each step" }) : null,
    t.planRun?.review === "checks" ? el("span", { className: "chip", textContent: "plan · checks decide each step" }) : null,
    t.headless ? el("span", { className: "chip", textContent: "headless" }) : null,
    // F95: the last transfer while the card stays where it put it, and an open takeover request (the user answers on its notification).
    t.transfers?.length && t.transfers.at(-1).to === t.openedBy && t.transfers.at(-1).op === "takeover" ? el("span", { className: "chip", textContent: `taken over by ${t.transfers.at(-1).to}` }) : null,
    // board.js transfer (op "transfer"; "handoff" in records before 27 November 2026).
    t.transfers?.length && t.transfers.at(-1).to === t.openedBy && ["transfer", "handoff"].includes(t.transfers.at(-1).op) ? el("span", { className: "chip", textContent: `handed to ${t.transfers.at(-1).to}` }) : null,
    t.takeoverAsk ? el("span", { className: "chip warn", textContent: `takeover asked by ${t.takeoverAsk.by}` }) : null,
    t.paused ? el("span", { className: "chip", textContent: "paused" }) : null,
    t.cancelled ? el("span", { className: "chip", textContent: "cancelled" }) : null,
    t.deliveryReady ? el("span", { className: "chip", textContent: "delivery ready" }) : null,
    // Two plain literals again (F72's reason): the parity check reads only a literal textContent.
    waitingOn.get(t.id) === 1 ? el("span", { className: "chip", textContent: "Waiting on 1 card", title: "This card's own turn ended, but a card under it is still queued or working" }) : null,
    waitingOn.get(t.id) > 1 ? el("span", { className: "chip", textContent: `Waiting on ${waitingOn.get(t.id)} cards`, title: "This card's own turn ended, but cards under it are still queued or working" }) : null,
    t.switchedTo ? el("span", { className: "chip", textContent: `switched to ${t.switchedTo}` }) : null,
    t.pendingHandoff ? el("span", { className: "chip", textContent: "Handing off…" }) : null,
    t.waitsForReset ? el("span", { className: "chip", textContent: `waits for reset ${clock(new Date(t.waitsForReset.at).toISOString())}` }) : null,
    (() => {
      if (t.status === "done" || !t.account || typeof accountLimit !== "function") return null;
      const now = Date.now();
      const lim = accountLimit(state, t.account, now) || (t.model && typeof modelLimit === "function" ? modelLimit(state, t.account, t.model, t.model, now) : undefined);
      if (!lim || typeof limitCardChip !== "function") return null;
      const text = limitCardChip(lim, state, now);
      return el("span", { className: "chip warn", textContent: text, title: text });
    })(),
    // FR-07: long-waiting Review / Needs you age chip (informational only; never stops or completes work).
    columnOf(t) === "review" && typeof waitingAgeMs === "function" && waitingAgeMs(t) >= STALE_WAIT_MS
      ? el("span", { className: "chip warn", textContent: `In Review ${shortAge(t.statusAt || t.updatedAt)}`, title: "Staleness is informational only and never stops work or marks it complete." }) : null,
    columnOf(t) === "needs-input" && typeof waitingAgeMs === "function" && waitingAgeMs(t) >= STALE_WAIT_MS
      ? el("span", { className: "chip warn", textContent: `Waiting ${shortAge(t.statusAt || t.updatedAt)}`, title: "Staleness is informational only and never stops work or marks it complete." }) : null,
    // F78 to F80: plan mode in force, a reply that asked something, the same tool call over and over, and a long silence. Hints only.
    // A blocked profile's reason opens from its chip by keyboard too (F110 finding F5: it was only a mouse-over).
    // With its setting off (F130) the chip stays, not collapsible, and the reason is its mouse-over.
    ...(t.profile?.mode === "strict" && t.profileBlocked && !shows("blockedProfile") ? [el("span", { className: "chip asks", textContent: `Profile ${t.profile.snapshot.name} r${t.profile.snapshot.revision} · blocked`, title: t.profileBlocked })] : []),
    ...(t.profile?.mode === "strict" && t.profileBlocked && shows("blockedProfile") ? [el("details", { className: "chip asks profile-chip", open: profileOpen.has(t.id), ontoggle() { this.open ? profileOpen.add(t.id) : profileOpen.delete(t.id); } },
      el("summary", { textContent: `Profile ${t.profile.snapshot.name} r${t.profile.snapshot.revision} · blocked` }), el("span", { textContent: t.profileBlocked }))] : []),
    ...(t.profile?.mode === "strict" && !t.profileBlocked ? [el("span", { className: "chip", textContent: `Profile ${t.profile.snapshot.name} r${t.profile.snapshot.revision}`,
      title: t.profileAttested
        ? `Pinned ${t.profile.snapshot.id} r${t.profile.snapshot.revision}; attested ${t.profileAttested.at} (hash ${t.profileAttested.hash.slice(0, 12)}, CLI ${t.profileAttested.cliVersion}). Checked after the first turn, so a mismatch is found late, not prevented. A strict session resumed outside the board loads everything.`
        : `Pinned ${t.profile.snapshot.id} r${t.profile.snapshot.revision}; later edits of the profile do not change this card. Checked after the first turn, so a mismatch is found late, not prevented. A strict session resumed outside the board loads everything.` })] : []),
    t.mcpHealth?.needsAuth?.length ? el("span", { className: "chip warn", textContent: `MCP needs auth (${t.mcpHealth.needsAuth.join(", ")})`, title: `MCP servers waiting for authentication in this session: ${t.mcpHealth.needsAuth.join(", ")}` }) : null,
    t.mcpHealth?.failed?.length ? el("span", { className: "chip err", textContent: `MCP failed (${t.mcpHealth.failed.join(", ")})`, title: `MCP servers failed to connect in this session: ${t.mcpHealth.failed.join(", ")}` }) : null,
    t.planFirst && t.status === "queued" && !t.sessionId ? el("span", { className: "chip", textContent: "Plan first", title: "Added with Plan first: the task has not started. A planner writes a plan file for it, and the card then offers Run this plan now." }) : null,
    t.asks && t.status === "review" ? el("span", { className: "chip asks", textContent: "Asked you something", title: "The last reply ends with a question or a list of options to choose from" }) : null,
    t.pressureError ? el("span", { className: "chip asks", textContent: "watcher needs attention", title: t.pressureError }) : null,
    t.role ? el("span", { className: "chip", ...(ROLE_CHIPS[t.role] ?? { textContent: t.role }) }) : null,
    t.judged ? el("span", { className: "chip", textContent: `judged: ${t.judged}` }) : null,
    !(t.repeatStop && t.status === "needs-input") && t.repeating ? el("span", { className: "chip repeating", textContent: `Repeating ${t.repeating.tool} ×${t.repeating.n}`, title: "The same tool call with the same input, this many times in a row in this prompt" }) : null,
    t.repeatStop && t.status === "needs-input" ? el("span", { className: "chip asks", textContent: `Paused: repeating ${t.repeatStop.tool} ×${t.repeatStop.n}`, title: t.repeatStop.desc || "Paused after identical consecutive tool calls" }) : null,
    quiet,
    governedChip(t),
    mlCardStatusChip(t),
    t.metaLordRetry?.attempts > 0 ? el("span", { className: "chip", textContent: `Retries ${t.metaLordRetry.attempts}${state.metaLord?.config?.maxRoundsPerCard ? "/" + state.metaLord.config.maxRoundsPerCard : ""}`, title: "Attempts against the current obstacle" })
      : t.metaLordState?.rounds > 0 ? el("span", { className: "chip", textContent: `Meta Lord ×${t.metaLordState.rounds}`, title: "Recorded follow-up rounds on this card" }) : null,
    // The run's measured budget (F76): points of the 5-hour window its cards moved, against caps.points; unmeasured cards are named, not counted as 0.
    t.run?.budget ? el("span", { className: "chip", textContent: `budget ${t.run.budget.percent}% used`,
      title: `${t.run.budget.used} of ${t.run.budget.cap} points of the 5-hour window, measured from the readings at the start and end of each card's runs; ${t.run.budget.unknown.length} cards have no measurable reading and count as unknown` }) : null,
  ].filter(Boolean);
  for (const c of chips) { const kind = chipKindOf(c); if (kind) c.classList.add(kind); }
  return chips;
}
// A summary's chips: at most three of the card's, errors first, then warnings, then the rest; a master's folded run; Bypass.
// A chip that says what the status line already says (Asked you something) is left out.
function summaryChips(t, line = statusLine(t)) {
  const chips = cardChips(t).filter((c) => c.textContent !== line.text);
  const kids = foldedKids(t);
  return [...["err", "warn", ""].flatMap((kind) => chips.filter((c) => chipKindOf(c) === kind)).slice(0, 3),
    kids.length ? chipEl(`Run of ${kids.length} cards`, "") : null,
    t.permission === "bypass" ? chipEl("Bypass", "warn") : null].filter(Boolean);
}
// What a summary (tile, row or table row) shows of a task (contract 3.2).
function summaryOf(t) {
  const { main, stop } = cardActions(t, false);
  const line = statusLine(t);
  return { t, id: t.id, status: columnOf(t), title: t.title, age: t.updatedAt, live: renderLiveSet.has(t.id), line,
    chips: summaryChips(t, line), kids: foldedKids(t), main, stop, context: cardContext(t),
    pinned: typeof isPinned === "function" && isPinned(t.id) };
}

// Every prompt the session got, newest first, each numbered in the order it was sent.
const promptsOf = (t) => (t.prompts?.length ? t.prompts : [{ text: t.prompt || "" }]).map((p, i) => ({ ...p, n: i + 1 })).reverse();
// Every prompt the session got, in full, each with the answer it got (its readout). Collapsed it shows the latest one's first line.
// Newest first; expanded shows the latest RECENT, "Show all" reveals the rest.
function promptListView(t, prompts) {
  if (!shows("prompts")) return null;
  const latest = prompts[0].text.split("\n")[0];
  const all = showAll.has(t.id);
  const shown = all ? prompts : prompts.slice(0, RECENT);
  const more = prompts.length > RECENT
    ? button(all ? "Show latest only" : `Show all ${prompts.length}`, () => { if (all) showAll.delete(t.id); else showAll.add(t.id); render(); })
    : null;
  if (more) more.className = "link";
  const promptList = el("details", { className: "prompts", open: openPrompts.has(t.id) },
    el("summary", { textContent: prompts.length > 1 ? `${prompts.length} prompts · ${latest}` : latest, title: "Show full prompts" }),
    el("div", { className: "prompt-list" },
      ...shown.map((p) => el("div", { className: "prompt" }, el("span", { className: "prompt-n", textContent: `#${p.n} ` }), p.text,
        p.reply ? el("div", { className: "readout", textContent: `${p.replyStatus === "partial" ? "Partial reply: " : "↩ "}${p.reply}`, title: p.replyStatus === "partial" ? "Partial reply; the turn has not completed (first 600 characters)" : "The answer this prompt got (first 600 characters)" }) : null))),
    more);
  promptList.ontoggle = () => { if (promptList.open) openPrompts.add(t.id); else openPrompts.delete(t.id); };
  return promptList;
}
// The latest answer, or the one being written. The quote look comes from the mock's detail (card.css).
function replyView(t, prompts) {
  const partial = prompts[0]?.replyStatus === "partial" ? prompts[0].reply : t.replyStatus === "partial" ? t.partialReply : undefined;
  return partial ? el("div", { className: "reply quote", textContent: `Partial reply: ${partial}`, title: "Partial reply; the turn has not completed (first 600 characters)" })
    : t.reply ? el("div", { className: "reply quote", textContent: `↩ ${t.reply}`, title: "Latest answer (first line)" }) : null;
}
// What the task cost the account, in percentage points of each window, from the readings at the start and end of each run.
// Other sessions on the same account move the same windows, so it reads "the account moved", not "this task used".
const costView = (t) => t.cost?.windows.length ? el("div", { className: "muted cost",
  textContent: `Account usage moved ${t.cost.windows.map((w) => w.reset && !w.incomplete ? `${w.name}: reset during the task${typeof w.points === "number" ? `, +${fmtPts(w.points)} pts since` : ""}` : `+${w.incomplete ? "?" : fmtPts(w.points)} pts ${w.name}`).join(" · ")}${t.cost.open ? " so far" : ""}.`,
  title: "Percentage points of the account's usage windows between the start and end of this task's runs. Other sessions on the same account count too." }) : null;
// Subagents the session delegated to, each with what it is doing right now. Open by itself while any is working.
function agentsView(t, live) {
  const agents = t.subagents || [];
  const working = agents.filter((a) => !a.done).length;
  if (!agents.length || !shows("subagents")) return null;
  const open = agentToggle.has(t.id) ? agentToggle.get(t.id) : working > 0 && live;
  const agentList = el("details", { className: "agents", open },
    el("summary", { textContent: `${agents.length} subagent${agents.length === 1 ? "" : "s"}` + (working && live ? ` · ${working} working` : "") }),
    ...agents.map((a) => el("div", { className: "agent" + (a.done ? " done" : live ? " working" : " stopped") },
      el("div", { className: "agent-head", textContent: `${a.done ? "✓" : live ? "●" : "○"} ${a.type}${a.description ? ` · ${a.description}` : ""}` }),
      el("div", { className: "muted", textContent: `${a.done ? "run ended" : live ? "now" : "stopped"}: ${a.doing}${a.known === false ? "" : ` · ${a.steps} step${a.steps === 1 ? "" : "s"}`}${a.model ? ` · ${a.model}` : ""}${a.effort ? ` · ${a.effort} effort` : ""}` }))));
  agentList.ontoggle = () => agentToggle.set(t.id, agentList.open);
  return agentList;
}
// The lines of the Now section: why the card waits, where its conversation is, what failed to start, where its work stands.
function nowBlocks(t) {
  const inPanel = inProviderPanel(t);
  // The session sits on a prompt in its terminal before it starts (first-run setup, sign-in, folder trust). Focus shows that terminal.
  // A held card's wait (Start after, or the running limit), and a last turn that ended without a Stop (src/queue.ts).
  const queued = t.queueWait ? el("div", { className: "waiting", textContent: t.queueWait }) : null;
  // A plan step the board stopped acting on (F72): why it waits for the user.
  const held = t.stepHold && t.status !== "done" ? el("div", { className: "waiting", textContent: `Needs you: ${t.stepHold}` }) : null;
  const interrupted = t.resuming ? el("div", { className: "waiting", textContent: "Resuming: waiting for the session to start its next turn." })
    : t.interrupted && t.status === "review" ? el("div", { className: "waiting", textContent: inPanel ? "Interrupted: the last turn ended without finishing. Open the panel to continue." : "Interrupted: the last turn ended without finishing. Resume to continue." }) : null;
  const waiting = t.waiting ? el("div", { className: "waiting", textContent: `Waiting for ${providerLabel(t)} to start: answer the prompt in its terminal (Focus)` }) : null;
  // F131: where the conversation is, and what the board can and cannot do there.
  const panelLine = inPanel ? el("div", { className: "muted", textContent: t.provider === "antigravity" && t.providerPanel.drives ? `In ${t.providerPanel.name}.`
    : t.providerPanel.drives ? `In ${t.providerPanel.name}, on the model and mode picked there.`
    : `In ${t.providerPanel.name}. The board cannot see that session: press Stop when its turn has ended.` }) : null;
  // FR-07: explicit Review / Needs you waiting age line on open cards.
  const col = columnOf(t);
  const waitAge = (col === "review" || col === "needs-input") && typeof waitingAgeMs === "function" && waitingAgeMs(t) >= STALE_WAIT_MS
    ? el("div", { className: "waiting", textContent: `Waiting in ${STATUS_INFO[col].word} for ${shortAge(t.statusAt || t.updatedAt)}`, title: "Staleness is informational only and never stops work or marks it complete." }) : null;
  // FR-20: non-blocking headroom hint and scheduled-reset status on queued cards.
  let headroomLine = null, scheduleRow = null;
  if (t.status === "queued" && !t.sessionId) {
    if (typeof accountHeadroomFor === "function") {
      const hr = accountHeadroomFor(t.account || state.activeAccount);
      if (hr) headroomLine = el("div", { className: hr.high ? "waiting" : "muted", textContent: `Headroom on ${hr.account}: ${hr.text}` });
    }
    if (t.waitsForReset?.scheduled) {
      scheduleRow = el("div", { className: "row" },
        el("span", { className: "waiting", textContent: `Scheduled to start after reset (${clock(new Date(t.waitsForReset.at).toISOString())})` }),
        button("Cancel schedule", () => send("cancelScheduleReset", { id: t.id })));
    }
  }
  return [waiting, waitAge, queued, headroomLine, scheduleRow, held, interrupted, panelLine,
    t.launchError ? el("div", { role: "alert", textContent: `Launch failed: ${t.launchError}` }) : null,
    t.memoryOom ? el("div", { role: "alert", textContent: `A command was ended at the memory limit (${t.memoryOom.size})` }) : null,
    deliveryLine(t), vaultLine(t), terminalInputLine(t)];
}

// FR-05: compact review evidence beside Merge/Finish (changed files, diff action, check status, limitations).
function reviewEvidenceView(t, live) {
  if (!t.worktree || t.adopted) return null;
  const edited = (t.activity?.touchedFiles || []).filter((f) => f.ops.includes("edit"));
  if (!turnEnded(t) && !t.checks && !(t.notInMain > 0) && !edited.length) return null;
  const filesSummary = edited.length === 1 ? "1 file edited" : edited.length > 1 ? `${edited.length} files edited`
    : t.notInMain === 1 ? "1 unmerged change" : t.notInMain > 1 ? `${t.notInMain} unmerged changes`
    : "No changed files observed yet";
  const checkText = t.checks?.status === "complete" ? "Checks: passed"
    : t.checks?.status === "error" ? "Checks: failed"
    : t.checks?.status === "running" ? "Checks: running"
    : t.completion?.commands?.length ? "Checks: not run yet"
    : "Checks: none configured";
  const receipt = t.checkReceipt;
  const receiptScope = receipt?.commands?.length
    ? (receipt.clean === false ? "uncommitted" : receipt.revision ? `on ${receipt.revision.slice(0, 7)}` : "")
    : "";
  const receiptItems = receipt?.commands?.length
    ? receipt.commands.map((c) => {
        const line = c.passed ? `${c.command} · passed`
          : c.timedOut ? `${c.command} · timed out`
          : `${c.command} · exit ${c.exitCode ?? "?"}`;
        return el("li", { textContent: line });
      })
    : [];
  const limits = ["Review, Done and delivery stay separate; Finish and Merge confirm before changing git."];
  const diffBtn = button("View diff", () => send("changes", { id: t.id }), "Open the worktree diff in an editor tab");
  diffBtn.className = "secondary";
  const mergeBtn = button("Merge", () => send("merge", { id: t.id }), "Merge this branch into the target branch after confirmation");
  mergeBtn.className = "secondary";
  mergeBtn.disabled = live;
  const shownFiles = edited.slice(0, 5);
  return el("div", { className: "review-ev" },
    el("div", { className: "review-ev-h" }, el("strong", { textContent: "Review evidence" }),
      el("span", { className: "chip", textContent: filesSummary }),
      el("span", { className: t.checks?.status === "error" ? "chip err" : "chip", textContent: checkText }),
      receiptScope ? el("span", { className: "chip", textContent: receiptScope }) : null),
    receiptItems.length ? el("ul", { className: "review-files" }, ...receiptItems) : null,
    shownFiles.length ? el("ul", { className: "review-files" },
      ...shownFiles.map((f) => el("li", { textContent: f.path })),
      edited.length > 5 ? el("li", { className: "muted", textContent: `+${edited.length - 5} more` }) : null) : null,
    el("div", { className: "muted", textContent: limits.join(" ") }),
    el("div", { className: "row" }, diffBtn, mergeBtn));
}

// FR-15, FR-16, FR-17: observed activity strip, category counts, context usage, child lanes, todos and touched files.
function activityView(t) {
  const a = t.activity;
  if (!a) return null;
  const hasAny = a.total > 0 || a.markers?.errors > 0 || a.markers?.prompts > 0 || a.markers?.compactions > 0
    || (a.context && a.context.source !== "unknown") || a.todos?.length || a.touchedFiles?.length || a.children?.length;
  if (!hasAny && t.status === "queued") return null;
  const parts = [];
  // FR-15: fixed time-slice activity strip.
  if (Array.isArray(a.slices) && a.slices.length) {
    const strip = attrs(el("div", { className: "act-strip" },
      ...a.slices.map((s) => {
        const cls = `act-sl ${s.state === "active" ? `cat-${s.dominant}` : `st-${s.state}`}${s.errors ? " has-err" : ""}${s.prompts ? " has-prm" : ""}${s.compactions ? " has-cmp" : ""}`;
        const tip = `${s.state === "unknown" ? "Unknown interval" : s.count ? `${s.count} (${s.dominant})` : "Idle"}${s.errors ? `, ${s.errors} err` : ""}${s.prompts ? `, ${s.prompts} prompt` : ""}${s.compactions ? `, ${s.compactions} compact` : ""}`;
        return el("span", { className: cls, title: tip });
      })), { role: "img", "aria-label": "Observed activity strip" });
    parts.push(strip);
  }
  const c = a.counts || {};
  const countChips = [
    c.read ? el("span", { className: "chip cat-read", textContent: `${c.read} read` }) : null,
    c.edit ? el("span", { className: "chip cat-edit", textContent: `${c.edit} edit` }) : null,
    c.shell ? el("span", { className: "chip cat-shell", textContent: `${c.shell} shell` }) : null,
    c.test ? el("span", { className: "chip cat-test", textContent: `${c.test} test` }) : null,
    c.web ? el("span", { className: "chip cat-web", textContent: `${c.web} web` }) : null,
    c.agent ? el("span", { className: "chip cat-agent", textContent: `${c.agent} agent` }) : null,
  ].filter(Boolean);
  const m = a.markers || {};
  if (m.errors > 0) countChips.push(el("span", { className: "chip err", textContent: m.errors === 1 ? "1 error" : `${m.errors} errors` }));
  if (m.prompts > 0) countChips.push(el("span", { className: "chip warn", textContent: m.prompts === 1 ? "1 prompt" : `${m.prompts} prompts` }));
  if (m.compactions > 0) countChips.push(el("span", { className: "chip", textContent: m.compactions === 1 ? "1 compaction" : `${m.compactions} compactions` }));
  parts.push(countChips.length ? el("div", { className: "chips act-counts" }, ...countChips)
    : el("div", { className: "muted", textContent: "No tool activity observed" }));
  if (a.hasUnknownIntervals && a.unknownReason) {
    parts.push(el("div", { className: "muted act-unknown", textContent: a.unknownReason }));
  }
  // FR-16: observed vs estimated vs unknown context usage (with soft warm/hot visual thresholds).
  if (a.context) {
    const srcWord = a.context.source === "observed" ? "Observed" : a.context.source === "estimate" ? "Estimate" : "Unknown";
    const pct = typeof a.context.percent === "number" ? a.context.percent : undefined;
    const toks = typeof a.context.tokens === "number" ? a.context.tokens : undefined;
    const ctxTier = a.context.source === "unknown" ? ""
      : (pct !== undefined ? pct >= 85 : toks !== undefined && toks >= 160_000) ? " ctx-hot"
      : (pct !== undefined ? pct >= 65 : toks !== undefined && toks >= 100_000) ? " ctx-warm" : "";
    const ctxRow = el("div", { className: `act-ctx${ctxTier}` },
      el("span", { className: a.context.source === "observed" ? "chip" : "chip warn", textContent: srcWord }),
      el("span", { className: "muted", textContent: a.context.label }),
      pct !== undefined ? meterBar(pct, a.context.label) : null);
    parts.push(ctxRow);
  }
  // FR-16: compact folded child-activity lanes on parent cards.
  if (a.children?.length) {
    parts.push(el("details", { className: "act-kids" },
      el("summary", { textContent: `Child activity (${a.children.length})` }),
      el("ul", { className: "act-kid-list" }, ...a.children.map((ch) => el("li", { className: "act-kid" },
        el("button", { type: "button", className: "lnk", textContent: ch.title, onclick: () => openCard(ch.id) }),
        el("span", { className: "muted", textContent: [ch.status, ch.doing || ch.category, ch.total ? `${ch.total}` : ""].filter(Boolean).join(" · ") }))))));
  }
  // FR-17: observed agent todo states.
  if (a.todos?.length) {
    parts.push(el("div", { className: "act-todos" },
      el("div", { className: "muted", textContent: "Agent todos (observed)" }),
      el("ul", {}, ...a.todos.map((td) => el("li", { className: `td-${td.status}` },
        el("span", { className: "td-st", textContent: td.status }), " ", el("span", { textContent: td.content }))))));
  }
  // FR-17: touched files list from real events.
  if (a.touchedFiles?.length) {
    parts.push(el("details", { className: "act-files" },
      el("summary", { textContent: `Touched files (${a.touchedFiles.length})` }),
      el("ul", {}, ...a.touchedFiles.map((f) => el("li", {},
        el("span", { className: "chip", textContent: f.ops.join("/") }), " ", el("span", { className: "act-path", textContent: f.path }))))));
  }
  return el("div", { className: "activity" }, ...parts);
}
// Plan first (F78; redesigned 8 December 2026): what the planner did for a card that was added and not started: that it works, the
// plan it wrote, its questions with a box for each answer, or why it stopped. Its buttons are the card's own (cardActions), except
// Plan with these answers, which sits under the boxes it sends. Nothing on any other card.
const planAnswerDrafts = new Map(); // card id -> { requestId, values }: what was typed in the answer boxes of that run, kept across redraws
function planFirstView(t) {
  const p = t.planHelp, phase = planningOf(t);
  if (!p || !phase) { planAnswerDrafts.delete(t.id); return null; }
  const by = [p.model, p.effort ? `${p.effort} effort` : "", p.account].filter(Boolean).join(" · ");
  const parts = [];
  if (phase === "running") {
    parts.push(el("div", { className: "muted", role: "status", textContent: `The planner is working in its own tab since ${clock(p.at)}. It shows what it was sent, each file it reads, its thinking and its answer.` }));
  } else if (phase === "failed") {
    parts.push(el("div", { role: "alert", textContent: `Planning failed: ${p.error}` }));
  } else if (phase === "cancelled") {
    parts.push(el("div", { className: "muted", textContent: "Planning was cancelled. No plan file was written." }));
  } else if (phase === "written") {
    parts.push(t.planReady ? el("div", { className: "waiting", textContent: `Plan ready: ${p.steps} step${p.steps === 1 ? "" : "s"} in ${p.file}. Run a plan… lists it too.` })
      : el("div", { className: "muted", textContent: `The plan file ${p.file} is no longer in workflows/: it was run, moved or deleted.` }));
    parts.push(p.committed ? el("div", { className: "muted", textContent: `Committed on main (${p.committed}), not pushed.` })
      : el("div", { className: "waiting", textContent: `Not committed: ${p.uncommitted}` }));
  }
  if (p.summary && (phase === "written" || phase === "questions")) parts.push(el("div", { className: "readout", textContent: p.summary }));
  if (phase === "questions") {
    const saved = planAnswerDrafts.get(t.id), drafts = saved?.requestId === p.requestId ? saved.values : [];
    planAnswerDrafts.set(t.id, { requestId: p.requestId, values: drafts });
    const boxes = (p.questions || []).map((q, i) => {
      // Each box starts on the planner's suggested answer, as Refine draft's do; an emptied box lets the planner decide.
      const box = el("textarea", { rows: 2, value: drafts[i] ?? q.suggested ?? "", ariaLabel: q.question });
      box.dataset.focusKey = `planq:${t.id}:${i}`;
      box.oninput = () => { drafts[i] = box.value; };
      parts.push(el("label", {}, q.question, el("p", { className: "muted", textContent: q.reason }), box));
      return box;
    });
    const answer = pickable(dress(button("Plan with these answers", () => send("planCard", { id: t.id, answers: boxes.map((b) => b.value) })), "b-pri"), "plan", () => t.account, PLAN_ANSWERS_TIP);
    answer.dataset.focusKey = `planq:${t.id}:go`;
    parts.push(el("p", { className: "muted", textContent: "The answers are sent as shown, suggested ones included. Empty a box to let the planner decide." }), el("div", { className: "row" }, answer));
  }
  if (phase === "written" || phase === "questions") for (const a of p.assumptions || []) parts.push(el("p", { className: "muted", textContent: `Assumption: ${a}` }));
  if (phase === "written" && p.dropped) parts.push(el("div", { className: "waiting", textContent: p.dropped }));
  if (p.answered?.length) parts.push(el("details", {}, el("summary", { textContent: "Your answers to the planner" }),
    ...p.answered.flatMap((a) => [el("p", { className: "muted", textContent: a.question }), el("p", { textContent: a.answer })])));
  if (by) parts.push(el("div", { className: "muted", textContent: `Planner: ${by}` }));
  return el("div", { className: "plan-first" }, ...parts);
}
// The plan-approval row of a master card while its plan waits for the user, or nothing (its draft is dropped then).
function planRowView(t) {
  if (!t.plan || t.approved) { approvalDrafts.delete(t.id); return null; }
  const caps = t.orchestrator?.caps || {};
  const proposed = t.plan.caps || caps;
  const capInputs = [["open", "Open cards"], ["total", "Total cards"], ["depth", "Maximum depth"], ["pending", "Notices before a watcher"], ["watchers", "Maximum watchers"], ["perWatcher", "Cards per watcher"]].map(([key, title]) => ({ key, title, input: el("input", { type: "number", required: true, min: proposed[key] === 0 ? 0 : 1, ...(key === "depth" ? { max: 8 } : {}), value: proposed[key] ?? 1, ariaLabel: title }) }));
  const PRESSURE_TIP = "Allow the board to open additional watcher cards when notices accumulate (uses run slots and model usage)";
  const pressure = el("input", { type: "checkbox", checked: false, ariaLabel: "Allow automatic pressure watchers" });
  // The on/off state sits right after the box and follows each click (F73, the user, 9 November 2026).
  const pressureState = el("strong", { className: "pressure-state", textContent: "Watchers off" });
  pressure.onchange = () => { pressureState.textContent = pressure.checked ? "Watchers on" : "Watchers off"; };
  const policy = t.plan.policy || t.runPolicy;
  // Phase 3: the user may approve the run as governed. Off unless ticked; its limits have no defaults (O2 is undecided), and the profiles
  // children may use are pinned at Approve. Phase 4: only the user's Finish on the root reaches the target, after the readiness check.
  const governedBox = el("input", { type: "checkbox", checked: false, ariaLabel: "Approve as a governed run" });
  const govInputs = [["active", "Active executions (root, coordinators, workers, judges)", 32], ["directChildren", "Direct active children per card", 32], ["depth", "Delegation depth", 8]]
    .map(([key, title, max]) => ({ key, title, input: el("input", { type: "number", min: 1, max, required: true, placeholder: "required", ariaLabel: title }) }));
  // A profile the board would refuse on the root's account says so, with the board's reason, as the new-task form does (src/profiles.ts).
  const govProfiles = [["provider-defaults", "Provider defaults"], ...((state.profiles && state.profiles.entries) || []).map((e) => [`${e.ref}@${e.revision}`, `${e.name} (${e.scope}) r${e.revision}`, e.blocked?.[t.account]])]
    .map(([ref, name, why]) => { const label = why ? `${name} · blocked` : name; return { ref, name, why, label, box: el("input", { type: "checkbox", ariaLabel: `Children may use ${label}` }) }; });
  const GOV_PROFILE_TIP = "Children of this governed run may use this profile; it is pinned when you press Approve";
  const govDefault = choose("Default child profile", [["", "No default (each add names one)"], ...govProfiles.map((p) => [p.ref, p.label])]);
  // Phase 5: a saved council only when chosen here (no default council, members or rounds: O3 and O6 are open decisions).
  const govCouncil = choose("Council", [["", "No council"], ...((state.councils && state.councils.entries) || []).map((e) => [`${e.ref}@${e.revision}`, `${e.name} r${e.revision} (${e.members} member${e.members === 1 ? "" : "s"})`])]);
  const govSection = el("fieldset", { className: "governed", hidden: true },
    el("legend", { textContent: "Governed run" }),
    el("div", { className: "muted", textContent: "No defaults: the team limits are an open decision (O2). The master plan proposes 6 active, 3 direct children and depth 2; type your own." }),
    ...govInputs.map(({ title, input }) => el("label", {}, title, input)),
    el("div", { className: "muted", textContent: "Profiles children may use" }),
    // With its setting off (F130) a blocked profile's reason is the mouse-over of its box.
    ...govProfiles.flatMap(({ ref, box, label, name, why }) => [el("label", { className: "toggle", title: why && !shows("planProfileReasons") ? why : GOV_PROFILE_TIP }, box, label),
      why && shows("planProfileReasons") ? el("details", { className: "waiting", open: openWhy.has(`${t.id} ${ref}`), ontoggle: (e) => openWhy[e.target.open ? "add" : "delete"](`${t.id} ${ref}`) },
        el("summary", { textContent: `Why ${name} is blocked on ${t.account}` }), el("p", { textContent: why })) : null]),
    el("label", {}, "Default child profile", govDefault),
    el("label", { title: "A saved council (workflows/councils.json) reviews the checkpoints it lists, read-only, before your Finish; pinned when you press Approve" }, "Council", govCouncil),
    state.councils && state.councils.error ? el("div", { className: "waiting", role: "alert", textContent: `Saved councils unreadable: ${state.councils.error}` }) : null,
    el("div", { className: "muted", textContent: "Only your Finish on the root takes a governed run to the target, after the board's readiness check; push is a separate choice there. Children reach the root's branch by Integrate (Merge on the child). Delivery and finish self stay off." }));
  governedBox.onchange = () => { govSection.hidden = !governedBox.checked; };
  const governedChoice = () => {
    if (!governedBox.checked) return undefined;
    if (!govInputs.every(({ input }) => input.reportValidity())) return null;
    const allowed = govProfiles.filter((p) => p.box.checked).map((p) => p.ref);
    govProfiles[0].box.setCustomValidity(allowed.length ? "" : "Choose at least one profile children may use");
    if (!allowed.length) { govProfiles[0].box.reportValidity(); return null; }
    return { limits: Object.fromEntries(govInputs.map(({ key, input }) => [key, Number(input.value)])), allowed, ...(govDefault.value ? { defaultChild: govDefault.value } : {}), ...(govCouncil.value ? { council: govCouncil.value } : {}) };
  };
  const editedLimits = () => Object.fromEntries(capInputs.filter(({ key, input }) => input.value === "" || Number(input.value) !== proposed[key]).map(({ key, input }) => [key, Number(input.value)]));
  const planControls = [...capInputs.map((c) => c.input), pressure, governedBox, ...govInputs.map((c) => c.input), ...govProfiles.map((p) => p.box), govDefault, govCouncil];
  const saveDraft = (pending) => approvalDrafts.set(t.id, { preview: t.plan.preview, pending,
    controls: Object.fromEntries(planControls.map((c) => [c.ariaLabel, c.type === "checkbox" ? c.checked : c.value])) });
  const approve = Object.assign(button("Approve", () => {
    const caps = editedLimits();
    if (Object.keys(caps).length) {
      if (capInputs.every(({ input }) => input.reportValidity())) {
        saveDraft([...(approvalDrafts.get(t.id)?.pending ?? []), caps]);
        send("previewPlanLimits", { id: t.id, preview: t.plan.preview, caps });
      }
      return;
    }
    const governed = governedChoice();
    if (governed !== null) send("approvePlan", { id: t.id, preview: t.plan.preview, pressureWatchers: pressure.checked, ...(governed ? { governed } : {}) });
  }, "Allow this card to delegate within the approved limits"), { className: "primary", disabled: !t.plan.preview });
  const planRow = el("div", { className: "plan" },
    el("div", { className: "waiting", textContent: `Plan ready: ${t.plan.steps} steps. The ${t.plan.points} pp estimate is a heuristic.` }),
    t.plan.limitsFrom ? el("div", { className: "waiting", textContent: "Updated limits are ready for approval." }) : null,
    t.plan.preview ? el("details", {},
      el("summary", { textContent: "Submitted plan" }), el("pre", { textContent: t.plan.text })) :
      el("div", { className: "waiting", textContent: "Submit ORCHESTRATION.md again with board.js plan to review this proposal." }),
    t.plan.preview ? el("div", { className: "muted", textContent: `Follow-ups per card: ${proposed.followUps}. Budget points: ${proposed.points ?? "no cap"}. Points per five-hour window: ${proposed.pointsFiveHour ?? "no cap"}. Coordinator claims: ${proposed.mayClaim === 1 ? "allowed" : "off"}.` }) : null,
    ...capInputs.map(({ title, input }) => el("label", {}, title, input)),
    el("div", { className: "row" }, el("label", { className: "toggle", title: PRESSURE_TIP }, pressure, pressureState), el("span", { className: "muted", textContent: PRESSURE_TIP })),
    policy ? el("div", { className: "muted", textContent: formatRunPolicy(policy) }) : null,
    t.planRun ? null : el("label", { className: "toggle", title: "Approve as a governed run: execution leases, delegable profiles, assignments and submissions" }, governedBox, "Governed run"),
    govSection,
    el("div", { className: "row" }, approve,
      button("Edit plan", () => send("editPlan", { id: t.id }), "Open ORCHESTRATION.md to edit the proposed run")));
  // render() rebuilds every card on each board update (every second while a card works): keep what was typed or ticked in this row.
  const draft = approvalDrafts.get(t.id);
  const updated = draft?.preview === t.plan.limitsFrom && draft?.pending?.some(caps => Object.entries(caps).every(([key, value]) => proposed[key] === value));
  const saved = draft && (updated || draft.preview === t.plan.preview) ? draft.controls : {};
  for (const c of planControls) if (c.ariaLabel in saved) c[c.type === "checkbox" ? "checked" : "value"] = saved[c.ariaLabel];
  pressure.onchange(); governedBox.onchange();
  if (updated) saveDraft();
  const save = () => {
    approve.textContent = Object.keys(editedLimits()).length ? "Preview limits" : "Approve";
    saveDraft(approvalDrafts.get(t.id)?.pending);
  };
  approve.textContent = Object.keys(editedLimits()).length ? "Preview limits" : "Approve";
  planRow.addEventListener("input", save);
  planRow.addEventListener("change", save);
  return planRow;
}
// The master card (F69, F75, F76): its counts, the governed project and council lines, and a row for each card folded into its run
// (a click on one opens that card).
function runBlocks(t) {
  const run = t.run;
  const caps = t.orchestrator?.caps || {};
  const orchLine = run ? el("div", { className: "muted", textContent: `${run.open} open · ${run.done} done · ${run.cancelled || 0} cancelled · ${t.orchestrator.opened} of ${caps.total ?? "?"} opened` }) : null;
  // Phase 3: the governed root's project line, from the board's actual state (board.js overview has the same groups).
  const gv = t.governedView && t.governedView.isRoot ? t.governedView.counts : null;
  const projectLine = gv ? el("div", { className: "muted", role: "status", textContent: `Project: ${gv.running} running · ${gv.queued} queued · ${gv.waiting} waiting · ${gv.blocked} blocked · ${gv.ready} ready to integrate · ${gv.decisions} decisions` }) : null;
  // Phase 5: the council's state per saved checkpoint, from the board's record; never a badge for a review that did not happen or went stale.
  const cv = t.governedView && t.governedView.isRoot ? t.governedView.council : null;
  const councilLine = cv ? el("div", { className: "row council" },
    el("span", { className: "muted", role: "status", textContent: `Council: ${cv.checkpoints.map((c) => `${c.checkpoint} ${c.state}${c.round ? ` (round ${c.round}${c.degraded ? ", degraded" : ""})` : ""}${c.decisionRequired ? ", decision required" : ""}`).join(" · ")}`,
      title: `${cv.council}. Members: ${cv.members.join("; ")}. At most ${cv.rounds} rounds per checkpoint without a pass; unavailable members: ${cv.passing.unavailable === "quorum" ? `a quorum of ${cv.passing.quorum} gives a degraded outcome` : "block"}. Finish re-checks every pass against the current candidate and target.` }),
    button("Council…", () => send("council", { id: t.id }), "Convene a checkpoint, read the full council record, or decide after the round limit")) : null;
  // The counts the run row showed before the full card listed the run's cards itself.
  const runLine = run && run.children.length ? el("div", { className: "muted", textContent: `${run.running} running · ${run.needsYou} needs you · ${run.done} done · ${run.points ?? "?"} pp` }) : null;
  const kids = foldedKids(t);
  return [orchLine, projectLine, councilLine, runLine, kids.length ? el("ul", { className: "srows" }, ...kids.map((c) => summaryRow(summaryOf(c), { narrow: true }))) : null];
}
// UI-029: plain-English summary of a card's runPolicy for optional Session details (replaces raw JSON.stringify).
function formatRunPolicy(policy) {
  if (!policy || typeof policy !== "object") return "default";
  const parts = [];
  if (Array.isArray(policy.allow)) parts.push(`allow ${policy.allow.length ? policy.allow.join(", ") : "task scope"}`);
  if (Array.isArray(policy.deny)) parts.push(`deny ${policy.deny.length ? policy.deny.join(", ") : "none"}`);
  if (typeof policy.noSync === "boolean") parts.push(`external sync ${policy.noSync ? "off" : "on"}`);
  const capLabels = [
    ["open", "max open"],
    ["total", "max total"],
    ["depth", "max depth"],
    ["followUps", "follow-ups"],
    ["points", "budget"],
    ["pointsFiveHour", "5-hour cap"],
  ];
  for (const [key, label] of capLabels) {
    if (typeof policy[key] === "number") parts.push(label + ": " + policy[key]);
  }
  if (typeof policy.mayClaim === "number") parts.push(`coordinator claims: ${policy.mayClaim === 1 ? "allowed" : "off"}`);
  if (!parts.length) {
    for (const [key, value] of Object.entries(policy)) {
      if (value === undefined || value === null || value === "") continue;
      parts.push(key + ": " + (Array.isArray(value) ? value.join(", ") : String(value)));
    }
  }
  return parts.length ? parts.join(" · ") : "default";
}
// The Details section: Session details with the meta line, or, with that part off, the Timeline and Run report on their own.
function detailsBlocks(t, live) {
  const run = t.run;
  const agentOptions = isAcpTask(t) && !t.cardTerminalStarted ? (t.acpOptions || []).filter((o) => ["model", "thought_level"].includes(o.category) && Array.isArray(o.values) && o.values.length).map((o) => {
    const now = Date.now();
    const select = el("select", { ariaLabel: o.name, disabled: live, title: "Applied on the next board-run turn. Keep agent setting leaves the provider's current setting unchanged." },
      el("option", { value: "", textContent: "Keep agent setting" }), ...o.values.map((v) => {
        const mLim = o.category === "model" && typeof modelLimit === "function" ? modelLimit(state, t.account, v.value, v.name, now) : undefined;
        const text = mLim && typeof limitModelOptionText === "function" ? limitModelOptionText(v.name, mLim, state, now) : v.name;
        return el("option", { value: v.value, textContent: text, ...(mLim ? { disabled: true, title: text } : {}) });
      }));
    select.value = t.acpSelections?.[o.id] || "";
    select.onchange = () => send("setAcpOption", { id: t.id, optionId: o.id, value: select.value });
    return el("label", {}, o.name, select);
  }) : [];
  // With its setting off (F130) the Run report is not drawn: its Open report button stays, alone.
  const openReport = run ? button("Open report", () => send("report", { id: t.id }), "The run report as a document: the final reply, each card's outcome and cost, and where the plan is") : null;
  const report = run && shows("runReport") ? el("details", { className: "report" }, el("summary", { textContent: "Run report" }),
    el("div", { className: "readout", textContent: t.finalReply || "No report yet." }),
    ...run.children.map((c) => el("div", { className: "muted", textContent: `${c.title} · ${c.status} · ${c.points ?? "?"} pp` })),
    openReport) : openReport;
  // F130: the Timeline and the Run report each have their own setting. They sit in Session details when that is drawn, and straight
  // on the card in its place when it is not.
  const detailParts = [timelineView(t), report];
  if (!shows("sessionDetails")) return detailParts;
  return [el("details", { open: detailOpen.has(t.id), ontoggle(e) { this.open ? detailOpen.add(t.id) : detailOpen.delete(t.id); } }, el("summary", { textContent: "Session details" }), el("div", { className: "muted meta", textContent: meta(t) }),
    t.controller ? el("div", { className: "muted", textContent: `Controller: external session ${t.controller.sessionId} (last request ${clock(t.controller.at)})` }) : null,
    t.runPolicy ? el("div", { className: "muted", textContent: `Run permissions: ${formatRunPolicy(t.runPolicy)}` }) : null,
    ...agentOptions, ...detailParts)];
}
// A headed section of the full card (h3 null: none), or nothing when none of its blocks is drawn.
function cardSection(key, h3, ...blocks) {
  const kids = blocks.filter(Boolean);
  if (!kids.length) return null;
  const sec = el("section", { className: "d-sec" }, h3, ...kids);
  sec.dataset.sec = key;
  return sec;
}

// A task in full (contract 5.1): header, status line, actions, then its sections. opts.nohead: the host already shows the status and
// the title. opts.brief: the prompts and details fold away. opts.pager: drawn beside the age (Focus).
function card(t, opts = {}) {
  const { brief = false, nohead = false, pager = null } = opts;
  const live = renderLiveSet.has(t.id);
  const column = columnOf(t);
  const sessionId = (t.sessionId || t.providerPanel?.conversation)?.replace(/[^a-z0-9]/gi, "").slice(-6).toUpperCase();
  const providerName = providerLabel(t), modelName = t.sessionModelLabel || providerName;
  const sessionName = modelName === providerName || modelName.startsWith(`${providerName} `) ? modelName : `${providerName} ${modelName}`;
  const sessionLabel = sessionId ? el("div", { className: "session-label", textContent: `${sessionName} Session ID: ${sessionId}` }) : null;
  const title = nohead ? null : el("h2", { className: "d-title", textContent: t.title });
  // Triple-click the title: the same "open" as the Focus button (F67). Single and double clicks keep doing nothing here.
  title?.addEventListener("click", (e) => { if (e.detail === 3) send("open", { id: t.id }); });
  const chips = cardChips(t);
  const pinned = typeof isPinned === "function" && isPinned(t.id);
  const pinBtn = attrs(iconButton(pinned ? "Unpin card" : "Pin card", "pin", () => togglePin(t.id)),
    { "aria-pressed": String(pinned), "data-focus-key": `pin:${t.id}` });
  if (pinned) pinBtn.classList.add("pinned");
  const head = el("header", { className: "d-head" },
    nohead ? el("div", { className: "d-top" }, el("span", { className: "sp" }), pinBtn)
      : el("div", { className: "d-top" }, statusPill(column), ageSpan(t.updatedAt, live && column === "running" ? "live" : "full"), pinBtn, pager),
    sessionLabel, title,
    el("div", { className: "d-meta" }, agentTag(t, "full"), chips.length ? el("div", { className: "chips" }, ...chips) : null));

  const { main, rest, stop } = cardActions(t, true);
  const mlMuteBtn = state.metaLord?.config?.enabled && !t.metaLord && t.status !== "done"
    ? (t.metaLordMuted
        ? dress(button("Unmute Meta Lord", () => send("metaLordMuteCard", { id: t.id, muted: false }), "Let Meta Lord watch this card again"), "b-sec")
        : dress(button("Mute Meta Lord", () => send("metaLordMuteCard", { id: t.id, muted: true }), "Stop Meta Lord from acting on this card"), "b-sec"))
    : null;
  // the user, 8 December 2026: ask Meta Lord about this card in its chat.
  const mlAskBtn = state.metaLord?.config?.enabled && !t.metaLord && t.status !== "done"
    ? dress(button("Ask Meta Lord", () => {
      mlOpenPanel("chat");
      send("metaLordSend", { text: `What's going on with card ${t.id} (${t.title}), and what will you do next about it?` });
    }, "Ask Meta Lord about this card in its chat"), "b-sec")
    : null;
  const reviewableByMonitor = state.metaLord?.config?.enabled && !state.metaLord.config.paused && !t.metaLord
    && !t.cancelled && ["review", "needs-input"].includes(t.status)
    && !["muted", "governed", "completing", "landed", "awaiting-delivery"].includes(mlCoverageOf(t));
  const mlReviewBtn = reviewableByMonitor
    ? dress(button("Review again", () => send("metaLordResetCard", { id: t.id }), t.metaLordReopenedAt
      ? "Inspect this reopened card while it waits for your next instruction" : "Clear the previous Metalord decision and inspect this card again"), "b-sec")
    : null;
  const acts = actionRow(main, [...rest, ...[mlReviewBtn, mlAskBtn, mlMuteBtn].filter(Boolean)], stop);
  for (const b of acts.querySelectorAll("button")) b.dataset.focusKey = `act:${t.id}:${b.getAttribute("aria-label") || b.textContent}`;

  const showTerminal = cardShowsTerminal(t);
  if (showTerminal && activeVisibleCards) activeVisibleCards.add(t.id);
  const prompts = promptsOf(t);
  // A plan step: its readiness or waiting reason, its outcome (kept apart from the column), and its own actions.
  const step = t.workflow ? stepView(t) : null;
  const promptsSec = cardSection("prompts", el("h3", { textContent: "Prompts" }), promptListView(t, prompts));
  const activitySec = cardSection("activity", el("h3", { textContent: "Activity" }), activityView(t));
  const detailsSec = cardSection("details", el("h3", { textContent: "Details" }), ...detailsBlocks(t, live));
  const body = el("div", { className: "d-body" },
    cardSection("now", el("h3", { textContent: "Now" }), ...nowBlocks(t)),
    cardSection("plan", el("h3", { textContent: "Plan" }), planRowView(t), planFirstView(t), step),
    cardSection("run", el("h3", { textContent: "Cards in this run" }), ...runBlocks(t)),
    cardSection("reply", el("h3", { textContent: "Latest reply" }), replyView(t, prompts)),
    cardSection("terminal", null, showTerminal ? cardTerminals?.view(t) : null),
    cardSection("completion", el("h3", { textContent: "Checks" }), completionView(t)),
    cardSection("review", el("h3", { textContent: "Review" }), mlCardDecision(t), reviewEvidenceView(t, live), selfFinishView(t)),
    cardSection("agents", el("h3", { textContent: "Agents" }), agentsView(t, live)),
    brief ? null : promptsSec,
    cardSection("usage", el("h3", { textContent: "Usage" }), costView(t)),
    brief ? null : activitySec,
    brief ? null : detailsSec,
    brief && (promptsSec || activitySec || detailsSec) ? el("details", { className: "more", open: briefOpen.has(t.id), ontoggle() { this.open ? briefOpen.add(t.id) : briefOpen.delete(t.id); } },
      el("summary", {}, icon("right"), el("span", { textContent: "Prompt and details" })), el("div", { className: "d-body" }, promptsSec, activitySec, detailsSec)) : null);

  const node = el("div", { className: "card d" }, head, cardLine(statusLine(t)), acts, body);
  node.dataset.task = t.id;
  node.dataset.status = column; // the column it is drawn in (columnOf), not always t.status
  node.dataset.provider = t.provider || "claude";
  node.setAttribute("data-vscode-context", cardContext(t));
  return node;
}
