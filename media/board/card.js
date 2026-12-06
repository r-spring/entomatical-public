// Entomatical board, a card: per-card memory, its time, delivery and meta lines, the minute timer, the tips, the status line, the actions,
// the chips, the summary model and the full card. Loaded after compose.js.
const openPrompts = new Set(); // task ids whose prompt list is expanded
const showAll = new Set(); // task ids showing every prompt, not just the latest
const agentToggle = new Map(); // task id -> whether the user opened or closed its subagent list
const RECENT = 3;
const fmtPts = (n) => (Math.round(n * 10) / 10).toString(); // whole points, one decimal when the move was small

// Times on a card: when it started, and how long since it last changed.
const clock = (iso) => formatHostDate(iso, state, "toLocaleTimeString", { hour: "2-digit", minute: "2-digit" });
const ago = (iso) => {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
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
// A card's muted line. Its own function so the timer below can redraw just this text.
const meta = (t, byId = renderTasksById) => {
  const parent = t.parentId ? (byId.get(t.parentId) ?? state.tasks.find((p) => p.id === t.parentId)) : undefined;
  return [t.id, t.account || "~/.claude", modelText(t), t.effort && `${t.effort} effort`, t.permission && (PERMISSION_CHOICES.find(([p]) => p === t.permission)?.[1] || t.permission), t.adopted && "found running", t.merged && "merged", t.asana && `Asana: ${t.asana.name}`, t.obsidian && `Obsidian: ${t.obsidian.note}`, parent && `↳ ${parent.title}`, `started ${clock(t.createdAt)}`, ago(t.updatedAt)].filter(Boolean).join(" · ");
};
// The Quiet chip each task had when its summary or full card was last drawn (cardChips records it; null: none). The timer below compares
// against it, because a summary row draws no chips and a card can be off screen, so the page itself cannot say what was shown.
const quietShown = new Map();
// An idle board posts nothing, so update the card ages each minute.
setInterval(() => {
  if (copyOnSelect?.holding()) { renderHeld = true; return; }
  const byId = new Map(state.tasks.map((t) => [t.id, t]));
  paintAges(boardRoot);
  for (const cardEl of boardRoot.querySelectorAll(".card[data-task]")) {
    const t = byId.get(cardEl.dataset.task), m = t && cardEl.querySelector(".meta");
    if (m) m.textContent = meta(t, byId);
  }
  // The Quiet chip (F80) counts up in place; appearing or going needs the card drawn again (render keeps focus and selection).
  let redraw = false;
  for (const [id, shown] of quietShown) {
    const t = byId.get(id), fresh = t ? quietChip(t) : null;
    if (!t) quietShown.delete(id);
    // Forgotten until drawn again, so a task no look draws asks for one redraw, not one a minute.
    else if (!!shown !== !!fresh) { quietShown.delete(id); redraw = true; }
    else if (fresh && fresh.textContent !== shown) {
      const escaped = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(id) : id;
      for (const chip of boardRoot.querySelectorAll(`[data-id="${escaped}"] .chip.quiet, .card[data-task="${escaped}"] .d-meta .chip.quiet`)) {
        chip.textContent = fresh.textContent; chip.className = fresh.className;
      }
      quietShown.set(id, fresh.textContent);
    }
  }
  if (redraw) {
    if (copyOnSelect?.holding()) { redrawHeld = true; return; }
    render();
  }
}, 60_000);

// F91 (hook/hook.js refusalStop): a headless Claude run stops itself when the same call is refused twice in one prompt, or 8 in a row.
const REFUSAL_STOP_TIP = "This headless run needed approval. Open the session to give another instruction, or use Resume with Bypass.";
const REFUSAL_RESUME_TIP = "Set this card to Bypass permissions and continue the same session: the calls refused before are allowed now.";
const RUN_PLAN_NOW_TIP = "Run the plan this card wrote. It shows the steps first; nothing starts until you press Run.";
const HAND_BACK_TIP = "Give this card back to the board. Its open session is closed, and the board sends it what was waiting.";
const REVIEW_TIP = "Review this card's work against its Done when, on Fable or Astra at medium effort. Uses account usage.";
const FINISH_TIP = "Close the session, commit, merge with the remote's latest, push, update the local branch, then delete the worktree. Stops the card's own work if it is still running, never another card's. Shows the plan first; stops and keeps the worktree if a step fails, and if the remote (GitHub) does not accept it, asks the task's session whether to fix the cause.";
// F131: the card's conversation runs in an extension panel (Task.providerPanel), not in a terminal.
const inProviderPanel = (t) => isAcpTask(t) && !!t.providerPanel && !t.cardTerminalStarted;
// F131 (6 December 2026): an Antigravity card has one conversation, and a terminal can open it as well as the panel (src/agyStore.ts),
// so the card moves between the two without starting over. A Grok conversation cannot be opened that way.
const CONTINUE_IN_TERMINAL_TIP = "Open this card's conversation in a terminal instead of the panel, with everything in it. Nothing starts over.";
const OPEN_IN_PANEL_TIP = "Go back to this card's conversation in the Antigravity panel.";
const REOPEN_TERMINAL_TIP = "Open this card's conversation again in a terminal on the same worktree.";

// The keys of the card's native right-click menu (package.json webview/context), read from the nearest data-vscode-context. The More
// button opens the same menu.
function cardContext(t) {
  return JSON.stringify({ webviewSection: "entomaticalTask", taskId: t.id, entomaticalDone: t.status === "done", entomaticalCanSwitch: t.status !== "done", entomaticalAsana: !!state.asana && t.status !== "done", entomaticalObsidian: (!!state.obsidian && state.contextSource === "obsidian" || !!t.obsidian) && t.status !== "done", entomaticalCanMerge: !!t.worktree && !t.adopted && !renderLiveSet.has(t.id), entomaticalCanFinish: !!t.worktree && !t.adopted,
    entomaticalMaster: !!t.run, entomaticalPaused: !!t.paused,
    // F117: Make orchestrator, for a card of the user's own that is not one yet (Board.makeOrchestratorRefusal asks the same and decides).
    entomaticalCanOrchestrate: state.orchestratorEnabled !== false && !t.orchestrator && !t.openedBy && !t.planRun && !t.workflow && !t.battle && !t.role && !t.council && !t.governedBy && t.status !== "done",
    // F129: Write handoff, on any card whose session has started and that is not Done (the host refuses a Done card too).
    entomaticalCanAsk: !!t.sessionId && t.status !== "done",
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
  const finishOrReview = t.selfFinish?.error || t.doneReviewRun?.error;
  if (finishOrReview) return line("err", firstLine(finishOrReview), finishOrReview);
  if (t.refusalStop && t.status === "needs-input") return line("warn", `Stopped after ${t.refusalStop.n} refused calls`);
  if (t.plan && !t.approved) return line("warn", "Plan ready to approve");
  if (t.stepHold && t.status !== "done") return line("warn", `Needs you: ${t.stepHold}`);
  if (t.waiting) return line("warn", `Waiting for ${providerLabel(t)} to start: answer the prompt in its terminal (Focus)`);
  if (t.takeoverAsk) return line("warn", `takeover asked by ${t.takeoverAsk.by}`);
  if (t.profile?.mode === "strict" && t.profileBlocked) return line("warn", `Profile ${t.profile.snapshot.name} r${t.profile.snapshot.revision} · blocked`);
  if (t.pressureError) return line("warn", "watcher needs attention");
  if (t.doneReview?.verdict === "not-done") return line("err", "Review: not done");
  if (t.doneReview?.verdict === "unsure") return line("warn", "Review: unsure");
  if (t.asks && t.status === "review") return line("warn", "Asked you something");
  if (!t.resuming && t.interrupted && t.status === "review") return line("warn", inProviderPanel(t) ? "Interrupted: the last turn ended without finishing. Open the panel to continue." : "Interrupted: the last turn ended without finishing. Resume to continue.");
  if (t.repeating) return line("warn", `Repeating ${t.repeating.tool} ×${t.repeating.n}`);
  const quiet = quietMinutes(t);
  if (quiet >= QUIET_LATE) return line("warn", `Quiet ${quiet} min`);
  if (column === "needs-input") return line("warn", "Waiting for your answer");
  if (t.resuming) return line("plain", "Resuming: waiting for the session to start its next turn.");
  if (t.queueWait) return line("plain", t.queueWait);
  // The parity check reads a lower-case template only as a UI property's value (F70 owns "doing: {} · {}"), hence the title.
  if (column === "running" && renderLiveSet.has(t.id) && t.doing) return line("live", { title: `doing: ${t.doing.text} · ${secondsAgo(t.doing.at)}` }.title);
  if (waitingOn.get(t.id) === 1) return line("plain", "Waiting on 1 card");
  if (waitingOn.get(t.id) > 1) return line("plain", `Waiting on ${waitingOn.get(t.id)} cards`);
  if (column === "running") return line("plain", "Working");
  if (column === "review") return t.reply ? line("plain", firstLine(t.reply), t.reply) : line("plain", "Turn ended");
  if (column === "queued") return line("plain", "Not started");
  return t.reply ? line("plain", firstLine(t.reply), t.reply) : line("plain", "Finished");
}
// The status line as the full card draws it: the alert icon on a warning or an error, the spinner while the session works.
function cardLine(line) {
  return el("p", { className: `ln ${line.kind}`, title: line.title },
    line.kind === "err" || line.kind === "warn" ? icon("alert") : line.kind === "live" ? statusIcon("running") : null,
    el("span", { textContent: line.text }));
}

// The card's actions (contract 5.4), fresh elements on each call. main: the one thing to do next, first of a fixed order; stop ends the
// work; rest: every other action of the full card in today's order (a summary gets none). A select stays right after its button.
function cardActions(t, full) {
  const live = renderLiveSet.has(t.id);
  const own = renderOwnSet.has(t.id); // running in a terminal this board opened
  // A Codex first turn in the background can only be stopped: its conversation opens in Codex's editor when the turn ends.
  const firstTurn = renderFirstTurnSet.has(t.id);
  const panelFirstTurn = renderPanelFirstTurnSet.has(t.id);
  const review = columnOf(t) === "review";
  const reviewEditor = review && t.codexEditor && t.sessionId && t.worktree && !t.headless && !t.cardTerminal && !firstTurn;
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
    else if ((isAcpTask(t) && t.cardTerminalStarted) || t.cardTerminal) add("focus", Object.assign(button(terminalLabel, () => {
      if (full || boardUi.sel === t.id) cardTerminals?.focus(t.id);
      else if (openCard(t.id)) requestAnimationFrame(() => cardTerminals?.focus(t.id));
    }), { className: "primary" }));
    else if (review || !t.idleBackground) add("focus", act("Focus", "open", "primary"));
  }
  // O5: a blocked strict card offers the user's explicit switch; the host shows what would be inherited before it records the choice.
  if (t.profile?.mode === "strict" && t.profileBlocked && !live && t.status !== "done") add("profileDefaults", button("Run with Provider defaults instead", () => send("profileDefaults", { id: t.id }), "Drop this card's strict capability profile and inherit the account's own MCP servers, skills and plugins. You see the list first; the choice is recorded on the card."));
  // A card's terminal that ended (Stop, exit, window reload): Resume continues the card in a new terminal, which for Antigravity opens
  // the same conversation again (t.agyTerminal names it once the board has read it); Start terminal starts over.
  const terminalResume = isAcpTask(t) && !!t.cardTerminalStarted && !!t.worktree && !live && !t.cancelled;
  const inPanel = inProviderPanel(t);
  // A checks-only plan card runs no session (F72): the board runs its steps and merges them into it; Finish is its one action.
  if (t.status !== "done" && !t.sessionId && !live && t.planRun?.review !== "checks" && !terminalResume && !inPanel) {
    const choice = !t.headless && !t.orchestrator && !t.openedBy && !t.workflow && !t.battle && !t.cardTerminal && (t.launchIn || hasProviderPanel(t.provider)) ? launchChoice() : null;
    if (choice) {
      choice.value = startIn.get(t.id) ?? t.launchIn ?? "panel";
      choice.onchange = () => startIn.set(t.id, choice.value);
      add("start", Object.assign(button("Start", () => { send("start", { id: t.id, launchIn: choice.value }); startIn.delete(t.id); }), { className: "primary" }), choice);
    } else add("start", act("Start", "start", "primary"));
  }
  if (terminalResume) add("terminalResume", Object.assign(button("Resume", () => send("resume", { id: t.id }), t.agyTerminal?.conversation ? REOPEN_TERMINAL_TIP
    : "Continue this card in a new terminal on the same worktree. The provider's earlier terminal conversation is not reopened."), { className: "primary" }));
  if ((t.openedBy || t.orchestrator) && !live && !t.cancelled && !t.sessionId) add("cancel", act("Cancel card", "cancel"));
  // codexEditorTurn: a turn only Codex's editor holds (after a crash it never ends); Stop then moves the card to Review, Interrupted.
  const stop = own || (t.codexPanelControls || t.codexEditorTurn) && (t.status === "running" || t.status === "needs-input") ? dress(act("Stop", "stop", "danger"), "b-danger", "stop") : null;
  if (inPanel) {
    // F131: Focus opens the conversation in its panel. An Antigravity conversation can go on in a terminal instead (the host checks
    // that agy's store still holds it); for Grok, Start terminal opens a new conversation.
    if (!live && !review) add("focus", act("Focus", "open"));
    if (!live && t.worktree && t.status !== "done") add("startTerminal", t.provider === "antigravity" && t.providerPanel.conversation
      ? Object.assign(button("Continue in terminal", () => send("startTerminal", { id: t.id }), CONTINUE_IN_TERMINAL_TIP), { className: "secondary" })
      : act("Start terminal", "startTerminal"));
  } else if (t.sessionId && t.worktree && isAcpTask(t)) {
    if (!live) add("startTerminal", act("Start terminal", "startTerminal"));
  } else if (terminalResume) {
    // An Antigravity card that left its panel for a terminal goes back to it (the host refuses while the panel holds an older copy).
    if (t.provider === "antigravity" && t.providerPanel?.conversation && hasProviderPanel("antigravity")) add("openInPanel", Object.assign(button("Open in panel", () => send("openInPanel", { id: t.id }), OPEN_IN_PANEL_TIP), { className: "secondary" }));
    add("startTerminal", act("Start terminal", "startTerminal"));
  } else if (t.sessionId && t.worktree && (!live || reviewEditor || t.idleBackground || t.interrupted && t.status === "review" || t.resuming)) {
    // F91: a headless run its own hook stopped after refused calls continues in the same session with Bypass permissions.
    if (t.refusalStop && !live) add("resumeBypass", Object.assign(button("Resume with Bypass", () => send("resumeBypass", { id: t.id }), REFUSAL_RESUME_TIP), { className: "primary" }));
    // F132: an orchestrator the user added on a Claude account resumes in a terminal or in the Claude Code panel. The choice beside
    // Resume starts on Panel (the user, 3 December 2026) and Resume always sends it (the host: resumeTask).
    const where = panelChoice(t) ? openInChoice("Where the card resumes") : null;
    if (where) { where.value = resumeIn.get(t.id) ?? "panel"; where.disabled = !!t.resuming; where.onchange = () => resumeIn.set(t.id, where.value); }
    const resume = button(t.resuming ? "Resuming…" : "Resume", () => { send("resume", { id: t.id, ...(where ? { openIn: where.value } : {}) }); resumeIn.delete(t.id); });
    resume.classList.add("secondary");
    resume.disabled = !!t.resuming;
    add("resume", resume, where);
  }
  // F136: a card the user took over by resuming it goes back to the board, which drives it hidden again (the host decides which cards).
  if (t.canHandBack) add("handBack", Object.assign(button("Hand Back", () => send("handBack", { id: t.id }), HAND_BACK_TIP), { className: "secondary" }));
  // F97: a reviewer model checks the work against the Done when. The host decides which cards are reviewable.
  // F102: right-click picks the reviewer's account, model and effort for every card's Review.
  if (t.reviewable) add("review", pickable(act("Review", "reviewWork"), "review", () => t.account, REVIEW_TIP));
  // F99: the plan file this card wrote, while it is still in workflows/ (the host checks); the host runs it as Run a plan… does.
  if (t.planReady && t.status !== "running") add("runPlan", Object.assign(button("Run this plan now", () => send("runPlan", { id: t.id }), RUN_PLAN_NOW_TIP), { className: "primary" }));
  // One press: close the session, commit, merge with the remote, push, update the local branch, delete the worktree. The extension confirms the plan first.
  // Never greyed out (the user, 6 November 2026): work still under way is stopped, after a warning in that dialog.
  if (t.worktree && !t.adopted) {
    const finish = pickable(button("Finish", () => send("finish", { id: t.id, sentAt: Date.now() })), "finish", () => t.account, FINISH_TIP);
    finish.classList.add("secondary");
    add("finish", finish);
  }

  // Takes an action out of the list for main, its button dressed; null when the card has none.
  const pick = (key, kind = "b-pri") => {
    const i = actions.findIndex((a) => a.key === key);
    return i < 0 ? null : actions.splice(i, 1)[0].els.map((e) => e.tagName === "BUTTON" ? dress(e, kind) : e);
  };
  // A card drawn in Review: Finish with its arrow (the same menu as a right-click), then Review.
  const reviewMain = () => {
    const finish = pick("finish"), check = pick("review", "b-sec");
    if (!finish && !check) return null;
    const split = finish && withArrow(finish[0], "finish", () => t.account);
    if (split) dress(split.lastChild, "b-pri");
    return [split, ...(check || [])].filter(Boolean);
  };
  // A summary takes the two answers to a failed check from the card's Done when section.
  const rule = full ? null : completionRule(t);
  const checks = rule ? checksButtons(t, rule) : {};
  const main = (t.refusalStop ? pick("resume") : null)
    || (!full && t.plan && !t.approved ? [dress(button("Open plan", () => openCard(t.id)), "b-pri")] : null)
    || (checks.fix ? [dress(checks.fix, "b-pri"), dress(checks.retry, "b-sec")] : null)
    // What continues the card's own conversation comes first: Resume on an ended terminal, Focus on a card at rest in its provider's
    // panel. Start terminal is last: it starts a new conversation, so it is never the one button of a card that has another way on
    // (in 0.9.0 it came before Focus, and a panel card's summary offered nothing else).
    || pick("runPlan") || pick("start") || pick("terminalResume") || (inPanel ? pick("focus") : null)
    || (review ? reviewMain() : null)
    || pick("focus") || pick("resume") || pick("handBack", "b-sec") || pick("cancel", "b-sec") || pick("startTerminal") || [];
  const rest = !full ? [] : actions.flatMap(({ key, els }) => els.map((e) => e.tagName !== "BUTTON" ? e
    : key === "resumeBypass" ? dress(e, "b-warn", "shield") : dress(e, "b-sec")));
  return { main, rest, stop };
}

// A chip's kind (contract 5.2): Not done is an error; a chip that asks for attention (today's .asks chips, Repeating, Unsure, a late
// Quiet, a takeover request) is a warning; the rest are plain.
const chipKindOf = (c) => c.classList.contains("verdict-not-done") ? "err" : c.matches(".warn, .asks, .repeating, .verdict-unsure") ? "warn" : "";
// Chips of a run (F69, F71, F75, F76): who opened the card, how it runs, and what the board did to it. Fresh elements on each call.
function cardChips(t) {
  const quiet = quietChip(t);
  quietShown.set(t.id, quiet ? quiet.textContent : null);
  const chips = [
    t.controller ? el("span", { className: "chip", textContent: `Controller: external session ${t.controller.sessionId.slice(0, 8)}` })
      : (t.watchedBy || t.openedBy) && !t.takenOver ? el("span", { className: "chip", textContent: `Controller: ${t.controllerTitle || "card"} (${t.watchedBy || t.openedBy})` })
      : t.parentId || t.takenOver ? el("span", { className: "chip", textContent: "Controller: you" }) : null,
    // Two plain literals, not one conditional: the parity check reads only a literal textContent (F72).
    t.planRun?.review === "model" ? el("span", { className: "chip", textContent: "plan · a model reviews each step" }) : null,
    t.planRun?.review === "checks" ? el("span", { className: "chip", textContent: "plan · checks decide each step" }) : null,
    t.headless && !t.takenOver ? el("span", { className: "chip", textContent: "headless" }) : null,
    t.takenOver ? el("span", { className: "chip", textContent: "taken over" }) : null,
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
    t.waitsForReset ? el("span", { className: "chip", textContent: `waits for reset ${clock(new Date(t.waitsForReset.at).toISOString())}` }) : null,
    // F78 to F80: plan mode in force, a reply that asked something, the same tool call over and over, and a long silence. Hints only.
    ...specChips(t),
    // A blocked profile's reason opens from its chip by keyboard too (F110 finding F5: it was only a mouse-over).
    // With its setting off (F130) the chip stays, not collapsible, and the reason is its mouse-over.
    ...(t.profile?.mode === "strict" && t.profileBlocked && !shows("blockedProfile") ? [el("span", { className: "chip asks", textContent: `Profile ${t.profile.snapshot.name} r${t.profile.snapshot.revision} · blocked`, title: t.profileBlocked })] : []),
    ...(t.profile?.mode === "strict" && t.profileBlocked && shows("blockedProfile") ? [el("details", { className: "chip asks profile-chip", open: profileOpen.has(t.id), ontoggle() { this.open ? profileOpen.add(t.id) : profileOpen.delete(t.id); } },
      el("summary", { textContent: `Profile ${t.profile.snapshot.name} r${t.profile.snapshot.revision} · blocked` }), el("span", { textContent: t.profileBlocked }))] : []),
    ...(t.profile?.mode === "strict" && !t.profileBlocked ? [el("span", { className: "chip", textContent: `Profile ${t.profile.snapshot.name} r${t.profile.snapshot.revision}`,
      title: `Pinned ${t.profile.snapshot.id} r${t.profile.snapshot.revision}; later edits of the profile do not change this card.` })] : []),
    t.planFirst && t.status !== "done" ? el("span", { className: "chip", textContent: "Plan", title: t.provider === "codex" ? "Planning on Astra at ultra effort, until the first turn ends" : "Claude's plan mode, until the first turn ends or its plan is approved" }) : null,
    t.asks && t.status === "review" ? el("span", { className: "chip asks", textContent: "Asked you something", title: "The last reply ends with a question or a list of options to choose from" }) : null,
    t.pressureError ? el("span", { className: "chip asks", textContent: "watcher needs attention", title: t.pressureError }) : null,
    t.role ? el("span", { className: "chip", ...(ROLE_CHIPS[t.role] ?? { textContent: t.role }) }) : null,
    t.judged ? el("span", { className: "chip", textContent: `judged: ${t.judged}` }) : null,
    // F97: the last review's verdict. Three plain literals (the parity check reads only a literal textContent).
    // A Done the card has worked past is no longer about what is there (workedAfter: a follow-up was sent after it).
    t.doneReview?.verdict === "done" ? el("span", { className: "chip verdict-done", textContent: t.doneReview.workedAfter ? "Done, worked since" : "Done", title: t.doneReview.workedAfter ? "This review is older than the card's latest work. Press Review to review it again." : "" }) : null,
    t.doneReview?.verdict === "not-done" ? el("span", { className: "chip verdict-not-done", textContent: "Not done" }) : null,
    t.doneReview?.verdict === "unsure" ? el("span", { className: "chip verdict-unsure", textContent: "Unsure" }) : null,
    t.repeating ? el("span", { className: "chip repeating", textContent: `Repeating ${t.repeating.tool} ×${t.repeating.n}`, title: "The same tool call with the same input, this many times in a row in this prompt" }) : null,
    t.refusalStop && t.status === "needs-input" ? el("span", { className: "chip asks", textContent: `Stopped after ${t.refusalStop.n} refused calls`, title: REFUSAL_STOP_TIP + (t.refusalStop.desc ? ` Last refused: ${t.refusalStop.desc}` : "") }) : null,
    quiet,
    governedChip(t),
    // The run's measured budget (F76): points of the 5-hour window its cards moved, against caps.points; unmeasured cards are named, not counted as 0.
    t.run?.budget ? el("span", { className: "chip", textContent: `budget ${t.run.budget.percent}% used`,
      title: `${t.run.budget.used} of ${t.run.budget.cap} points of the 5-hour window, measured from the readings at the start and end of each card's runs; ${t.run.budget.unknown.length} cards have no measurable reading and count as unknown` }) : null,
  ].filter(Boolean);
  for (const c of chips) { const kind = chipKindOf(c); if (kind) c.classList.add(kind); }
  return chips;
}
// A summary's chips: at most three of the card's, errors first, then warnings, then the rest; a master's folded run; Bypass.
// A chip that says what the status line already says (Stopped after n refused calls, Asked you something) is left out.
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
    chips: summaryChips(t, line), kids: foldedKids(t), main, stop, context: cardContext(t), battle: !!t.battle };
}

// Every prompt the session got, newest first, each numbered in the order it was sent.
const promptsOf = (t) => (t.prompts || [{ text: t.prompt }]).map((p, i) => ({ ...p, n: i + 1 })).reverse();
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
  const partial = prompts[0].replyStatus === "partial" ? prompts[0].reply : undefined;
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
  return [waiting, queued, held, interrupted, panelLine,
    t.launchError ? el("div", { role: "alert", textContent: `Launch failed: ${t.launchError}` }) : null,
    t.memoryOom ? el("div", { role: "alert", textContent: `A command was ended at the memory limit (${t.memoryOom.size})` }) : null,
    deliveryLine(t), terminalInputLine(t)];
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
    policy ? el("div", { className: "muted", textContent: `Allow: ${policy.allow.join(", ") || "task scope"}. Deny: ${policy.deny.join(", ") || "none specified"}. External sync opt-out: ${policy.noSync ? "on" : "off"}.` }) : null,
    t.planRun || t.battle ? null : el("label", { className: "toggle", title: "Approve as a governed run: execution leases, delegable profiles, assignments and submissions" }, governedBox, "Governed run"),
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
// The Details section: Session details with the meta line, or, with that part off, the Timeline and Run report on their own.
function detailsBlocks(t, live) {
  const run = t.run;
  const agentOptions = isAcpTask(t) && !t.cardTerminalStarted ? (t.acpOptions || []).filter((o) => ["model", "thought_level"].includes(o.category) && Array.isArray(o.values) && o.values.length).map((o) => {
    const select = el("select", { ariaLabel: o.name, disabled: live, title: "Applied on the next board-run turn. Keep agent setting leaves the provider's current setting unchanged." },
      el("option", { value: "", textContent: "Keep agent setting" }), ...o.values.map((v) => el("option", { value: v.value, textContent: v.name })));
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
    t.runPolicy ? el("div", { className: "muted", textContent: `Run permissions: ${JSON.stringify(t.runPolicy)}` }) : null,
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
  // A Battle Royale card (F105, the user, 14 November 2026): its provider's name and a Battle Royale tag over the title, in neon (battle.css).
  const battleHead = t.battle ? el("div", { className: "battle-head" },
    el("span", { className: "battle-provider", textContent: providerLabel(t) }),
    el("span", { className: "battle-tag", textContent: "Battle Royale" })) : null;
  const sessionId = (t.sessionId || t.providerPanel?.conversation)?.replace(/[^a-z0-9]/gi, "").slice(-6).toUpperCase();
  const providerName = providerLabel(t), modelName = t.sessionModelLabel || providerName;
  const sessionName = modelName === providerName || modelName.startsWith(`${providerName} `) ? modelName : `${providerName} ${modelName}`;
  const sessionLabel = sessionId ? el("div", { className: "session-label", textContent: `${sessionName} Session ID: ${sessionId}` }) : null;
  const title = nohead ? null : el("h2", { className: "d-title", textContent: t.title });
  // Triple-click the title: the same "open" as the Focus button (F67). Single and double clicks keep doing nothing here.
  title?.addEventListener("click", (e) => { if (e.detail === 3) send("open", { id: t.id }); });
  const chips = cardChips(t);
  const head = el("header", { className: "d-head" },
    nohead ? null : el("div", { className: "d-top" }, statusPill(column), ageSpan(t.updatedAt, live && column === "running" ? "live" : "full"), pager),
    battleHead, sessionLabel, title,
    el("div", { className: "d-meta" }, agentTag(t, "full"), chips.length ? el("div", { className: "chips" }, ...chips) : null));

  const { main, rest, stop } = cardActions(t, true);
  const acts = actionRow(main, rest, stop);
  for (const b of acts.querySelectorAll("button")) b.dataset.focusKey = `act:${t.id}:${b.getAttribute("aria-label") || b.textContent}`;

  const showTerminal = (isAcpTask(t) || t.cardTerminal) && t.worktree && !inProviderPanel(t) && !t.cliEditorTab && !t.vscodeTerminal;
  if (showTerminal && activeVisibleCards) activeVisibleCards.add(t.id);
  const prompts = promptsOf(t);
  // A plan step: its readiness or waiting reason, its outcome (kept apart from the column), and its own actions.
  const step = t.workflow ? stepView(t) : null;
  const promptsSec = cardSection("prompts", el("h3", { textContent: "Prompts" }), promptListView(t, prompts));
  const detailsSec = cardSection("details", el("h3", { textContent: "Details" }), ...detailsBlocks(t, live));
  const body = el("div", { className: "d-body" },
    cardSection("now", el("h3", { textContent: "Now" }), ...nowBlocks(t)),
    cardSection("plan", el("h3", { textContent: "Plan" }), planRowView(t), step),
    cardSection("run", el("h3", { textContent: "Cards in this run" }), ...runBlocks(t)),
    cardSection("reply", el("h3", { textContent: "Latest reply" }), replyView(t, prompts)),
    cardSection("terminal", null, showTerminal ? cardTerminals?.view(t) : null),
    cardSection("completion", el("h3", { textContent: "Done when" }), completionView(t)),
    cardSection("review", el("h3", { textContent: "Review" }), doneReviewView(t)),
    cardSection("agents", el("h3", { textContent: "Agents" }), agentsView(t, live)),
    brief ? null : promptsSec,
    cardSection("usage", el("h3", { textContent: "Usage" }), costView(t)),
    brief ? null : detailsSec,
    brief && (promptsSec || detailsSec) ? el("details", { className: "more", open: briefOpen.has(t.id), ontoggle() { this.open ? briefOpen.add(t.id) : briefOpen.delete(t.id); } },
      el("summary", {}, icon("right"), el("span", { textContent: "Prompt and details" })), el("div", { className: "d-body" }, promptsSec, detailsSec)) : null);

  const node = el("div", { className: "card d" }, head, cardLine(statusLine(t)), acts, body);
  node.dataset.task = t.id;
  node.dataset.status = column; // the column it is drawn in (columnOf), not always t.status
  node.dataset.provider = t.provider || "claude";
  if (t.battle) node.dataset.battle = t.battle; // F105: the neon look (battle.css)
  node.setAttribute("data-vscode-context", cardContext(t));
  return node;
}
