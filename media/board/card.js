// Entomatical board, a card: per-card state, time/delivery/meta lines, live timer, status line, actions, chips, and full card view.
const openPrompts = new Set(), showAll = new Set(), finishClicked = new Set(), agentToggle = new Map();
const isFinishing = (t) => !!t.finishing || finishClicked.has(t.id);
let RECENT = 3;
const fmtPts = (n) => (Math.round(n * 10) / 10).toString();
const clock = (iso) => formatHostDate(iso, state, "toLocaleTimeString", { hour: "2-digit", minute: "2-digit" });
const ago = (iso) => {
  const m = Math.round((Date.now() - parseTs(iso)) / 60000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};
const terminalInputLine = (t) => t.terminalInput && (isAcpTask(t) || t.cardTerminal)
  ? el("div", { className: "muted", textContent: t.terminalInput.by === "you" ? `You typed in the terminal ${ago(t.terminalInput.at)}` : `Card ${t.terminalInput.by} typed in the terminal ${ago(t.terminalInput.at)}` }) : null;

const DELIVERY_OFF = "Automatic delivery is off (entomatical.deliver.everyTurns is 0). Finish delivers it.";
const NOT_DELIVERED_BY_ITSELF = "Entomatical does not deliver this card by itself. Its work reaches the main folder when it is finished.";
const deliveryLine = (t) => {
  if (!t.countsWork || !t.worktree || t.status === "done") return null;
  if (!t.delivers) return t.notInMain > 0 ? withFeatureSettings("delivery", el("div", { className: "muted delivery", textContent: `Not in main folder yet: ${t.notInMain} change${t.notInMain === 1 ? "" : "s"}`, title: NOT_DELIVERED_BY_ITSELF }), { keepDefaults: true }) : null;
  const d = t.delivery, n = state.deliverEveryTurns ?? 3, waiting = t.notInMain;
  if (d?.refused && waiting !== 0) return withFeatureSettings("delivery", el("div", { className: "muted delivery refused", textContent: `Not delivered: ${d.refused}`, title: `Delivery refused ${stamp(d.at)}: ${d.refused}` }), { keepDefaults: true });
  if (waiting > 0) return withFeatureSettings("delivery", el("div", { className: "muted delivery", textContent: `Not in main folder yet: ${waiting} change${waiting === 1 ? "" : "s"}`,
    title: n > 0 ? `Next delivery in ${Math.max(n - (t.deliveryTurns || 0), 1)} turns, or when this card reaches Review. Finish delivers it now.` : DELIVERY_OFF }), { keepDefaults: true });
  if (!d?.sha) return null;
  return withFeatureSettings("delivery", el("div", { className: "muted delivery", textContent: "In main folder", title: n > 0
    ? `Delivered ${stamp(d.at)}: ${d.files} files, commit ${d.sha}. Entomatical brings this card's work into the main folder every ${n} turns and when it reaches Review.`
    : `Delivered ${stamp(d.at)}: ${d.files} files, commit ${d.sha}. ${DELIVERY_OFF}` }), { keepDefaults: true });
};
const vaultLine = (t) => t.vaultStatus ? withFeatureSettings("vault", el("div", { className: t.vault?.state === "uploaded" ? "muted vault-status" : "waiting vault-status", textContent: t.vaultStatus }), { keepDefaults: true }) : null;
const meta = (t, byId = renderTasksById) => {
  const parent = t.parentId ? (byId.get(t.parentId) ?? state.tasks.find((p) => p.id === t.parentId)) : undefined;
  const agyOrch = typeof agyOrchestratorSummary === "function" ? agyOrchestratorSummary(t.agyOrchestrator) : "";
  return [t.id, t.account || "~/.claude", modelText(t), t.effort && `${t.effort} effort`, agyOrch, t.permission && permissionLabel(t.provider, t.permission),
    t.adopted && "found running", t.merged && "merged", t.asana && `Asana: ${t.asana.name}`, t.obsidian && `Obsidian: ${t.obsidian.note}`,
    parent && `↳ ${parent.title}`, `started ${clock(t.createdAt)}`, ago(t.updatedAt)].filter(Boolean).join(" · ");
};
const quietShown = new Map();
function tickCardAges() {
  if (document.hidden || copyOnSelect?.holding()) { if (!document.hidden && copyOnSelect?.holding()) redrawHeld = true; return; }
  const byId = renderTasksById;
  paintAges(boardRoot);
  for (const cardEl of boardRoot.querySelectorAll(".card[data-task]")) {
    const t = byId.get(cardEl.dataset.task), m = t && cardEl.querySelector(".meta");
    if (m) m.textContent = meta(t, byId);
  }
  let redraw = false;
  for (const [id, shown] of quietShown) {
    const t = byId.get(id), fresh = t ? quietChip(t) : null;
    if (!t) quietShown.delete(id);
    else if (!!shown !== !!fresh || (fresh && fresh.classList.contains("late") && fresh.textContent !== shown)) { quietShown.delete(id); redraw = true; }
    else if (fresh && fresh.textContent !== shown) {
      const escaped = cssEsc(id);
      for (const chip of boardRoot.querySelectorAll(`[data-id="${escaped}"] .chip.quiet, .card[data-task="${escaped}"] .d-meta .chip.quiet`)) {
        chip.textContent = fresh.textContent; chip.className = fresh.className;
      }
      quietShown.set(id, fresh.textContent);
    }
  }
  if (redraw) render();
}
setInterval(tickCardAges, 60_000);
function compactDur(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const totalMin = Math.floor(totalSec / 60), sec = totalSec % 60;
  if (totalMin < 60) return sec ? `${totalMin}m${sec}s` : `${totalMin}m`;
  const hr = Math.floor(totalMin / 60), min = totalMin % 60;
  return min ? `${hr}h${min}m` : `${hr}h`;
}
function taskHeartbeat(t) {
  if (t.liveHeartbeat) return t.liveHeartbeat;
  const agents = Array.isArray(t.subagents) ? t.subagents : [];
  return agents.length ? { subagentsDone: agents.filter((a) => a.done).length, subagentsTotal: agents.length } : undefined;
}
function heartbeatText(hb, now = Date.now()) {
  if (!hb) return "";
  const parts = [];
  if (typeof hb.cmdStartedAt === "number" && Number.isFinite(hb.cmdStartedAt)) {
    parts.push(`cmd ${compactDur(now - hb.cmdStartedAt)}`);
    if (typeof hb.lastOutputAt === "number" && Number.isFinite(hb.lastOutputAt)) parts.push(`output ${compactDur(now - hb.lastOutputAt)} ago`);
  }
  if (typeof hb.subagentsTotal === "number" && hb.subagentsTotal > 0) parts.push(`${Math.max(0, Math.min(hb.subagentsTotal, hb.subagentsDone ?? 0))}/${hb.subagentsTotal} subagents`);
  return parts.join(" · ");
}
function formatLiveStatusText(doingText, doingAt, hb, now = Date.now()) {
  const hbStr = heartbeatText(hb, now);
  if (doingText && Number.isFinite(doingAt)) {
    const base = { title: `doing: ${doingText} · ${secondsAgo(doingAt)}` }.title;
    return hbStr ? `${base} · ${hbStr}` : base;
  }
  return hbStr;
}
function readHeartbeatDataset(span) {
  const d = span.dataset, num = (k) => (d[k] ? Number(d[k]) : undefined);
  const cmdStartedAt = num("hbStart"), subagentsTotal = num("hbTotal");
  if (!Number.isFinite(cmdStartedAt) && !(Number.isFinite(subagentsTotal) && subagentsTotal > 0)) return undefined;
  return { cmdStartedAt, lastOutputAt: num("hbOut"), subagentsDone: num("hbDone"), subagentsTotal };
}
function writeLiveDataset(span, doingText, doingAt, hb) {
  const nStr = (v) => (typeof v === "number" && Number.isFinite(v) ? String(v) : "");
  Object.assign(span.dataset, { liveLine: "1", doingText: doingText || "", doingAt: nStr(doingAt), hbStart: nStr(hb?.cmdStartedAt), hbOut: nStr(hb?.lastOutputAt), hbDone: nStr(hb?.subagentsDone), hbTotal: nStr(hb?.subagentsTotal) });
}
function paintLiveSeconds(root, syncTask = false) {
  if (!root || document.hidden || copyOnSelect?.holding()) return;
  const now = Date.now();
  for (const span of root.querySelectorAll("[data-live-line]")) {
    if (syncTask) {
      const row = span.closest("[data-task], [data-id]"), task = row && renderTasksById.get(row.dataset.task || row.dataset.id);
      if (task) {
        writeLiveDataset(span, task.doing?.text || "", task.doing?.at, taskHeartbeat(task));
        const full = row.matches(".card"), age = row.querySelector(full ? ".d-top > [data-age]" : "[data-age]");
        if (age && age.dataset.age !== (task.updatedAt || "")) { age.dataset.age = task.updatedAt || ""; age.textContent = ageText(age.dataset.age, age.dataset.ageForm); }
        if (full) { const detail = row.querySelector(".meta"), metaText = detail && meta(task); if (detail) setText(detail, metaText); }
      }
    }
    const text = formatLiveStatusText(span.dataset.doingText || "", span.dataset.doingAt ? Number(span.dataset.doingAt) : NaN, readHeartbeatDataset(span), now);
    if (!text) continue;
    setText(span, text);
    if (span.parentElement.title !== text) span.parentElement.title = text;
  }
}
setInterval(() => { if (!document.hidden && typeof boardRoot !== "undefined" && typeof renderLiveSet !== "undefined" && renderLiveSet.size) paintLiveSeconds(boardRoot); }, 1000);
function syncBoardVisibility() {
  document.body?.classList?.toggle("page-hidden", document.hidden);
  if (!document.hidden && typeof boardRoot !== "undefined") { tickCardAges(); paintLiveSeconds(boardRoot, true); }
}
if (typeof document !== "undefined") {
  document.body?.classList?.toggle("page-hidden", document.hidden);
  document.addEventListener("visibilitychange", syncBoardVisibility);
}

const RUN_PLAN_NOW_TIP = "Run the plan this card wrote. It shows the steps first; nothing starts until you press Run.";
const SHOW_PLANNING_TIP = "Bring back the planner's tab: what it was sent, each file it reads, its thinking and its answer as they stream in";
const CANCEL_PLANNING_TIP = "Stop the planner. No plan file is written, and the card keeps Plan again and Start.";
const PLAN_AGAIN_TIP = "Run the planner on this task again, in its own tab. A new plan replaces this card's earlier one, which moves to workflows/archive/.";
const PLAN_ANSWERS_TIP = "Run the planner again with these answers, in its own tab.";
const START_UNPLANNED_TIP = "Start this task as an ordinary session, without a plan. A planner still working on it is stopped.";
const FINISH_TIP = "Close the session, commit, merge into the target branch (pushing to its remote first when one is configured), then delete the worktree. Stops the card's own work if it is still running, never another card's. Shows the plan first; stops and keeps the worktree if a step fails, and if a remote does not accept it, asks the task's session whether to fix the cause.";
const inProviderPanel = (t) => isAcpTask(t) && !!t.providerPanel && !t.cardTerminalStarted;
const cardShowsTerminal = (t) => !!(t && (isAcpTask(t) || t.cardTerminal) && t.worktree && !inProviderPanel(t) && !t.cliEditorTab && !t.vscodeTerminal);
const REOPEN_TERMINAL_TIP = "Open this card's conversation again in a terminal on the same worktree.";
const resumeColumn = (t) => ["review", "needs-input"].includes(columnOf(t));
function resumeFromCard(t) {
  if (!resumeColumn(t) || t.resuming) return;
  const focus = renderLiveSet.has(t.id) && (isAcpTask(t) || t.status === "needs-input");
  openCard(t.id, { focus });
  if (!focus && (isAcpTask(t) ? t.cardTerminalStarted || t.providerPanel : t.sessionId)) send("resume", { id: t.id });
}
const canCreatePr = (t) => (turnEnded(t) || columnOf(t) === "done") && !!t.branch && !t.discarded && !t.adopted && (!!state.pr?.available || !!state.github?.available || state.contextSource === "github");
function cardContext(t) {
  if (t.nativeSubagent) return JSON.stringify({ webviewSection: "subagent", entomaticalFeatureSettings: "subagents", preventDefaultContextMenuItems: true });
  return JSON.stringify({
    webviewSection: "entomaticalTask", entomaticalFeatureSettings: "cards", taskId: t.id, entomaticalDone: t.status === "done",
    entomaticalCanSwitch: t.status !== "done", entomaticalAsana: (!!state.asana || !!t.asana) && t.status !== "done",
    entomaticalObsidian: (!!state.obsidian && state.contextSource === "obsidian" || !!t.obsidian) && t.status !== "done",
    entomaticalCanMerge: !!t.worktree && !t.adopted && !renderLiveSet.has(t.id), entomaticalCanFinish: !!t.worktree && !t.adopted && !isFinishing(t),
    entomaticalCanCreatePr: canCreatePr(t), entomaticalResumeColumn: resumeColumn(t), entomaticalMaster: !!t.run, entomaticalPaused: !!t.paused,
    entomaticalCanAsk: !!t.sessionId && t.status !== "done",
    entomaticalHasTranscript: t.status === "done" || t.status === "review" || !!t.sessionId || !!t.transcript || !!t.cardTerminalStarted || !!t.providerPanel,
    entomaticalReviewDiff: columnOf(t) === "review" && !!t.worktree && !!t.branch && !t.adopted,
    entomaticalCanHandoffContinue: t.status !== "done" && !t.pendingHandoff && (!!t.sessionId || !!t.providerPanel || !!t.cardTerminalStarted),
    preventDefaultContextMenuItems: true,
  });
}

function statusLine(t) {
  const column = columnOf(t), firstLine = (text) => (text || "").split("\n")[0], line = (kind, text, title = text) => ({ text, kind, title });
  if (t.nativeSubagent) { const parent = renderTasksById.get(t.parentId); return line("plain", parent ? `Subagent of ${parent.title}` : t.nativeSubagent.type); }
  if (t.launchError) return line("err", `Launch failed: ${t.launchError}`);
  if (t.memoryOom) return line("err", `A command was ended at the memory limit (${t.memoryOom.size})`);
  if (t.checks?.status === "error") return line("err", `Check failed: ${firstLine(t.checks.error)}`, `Check failed: ${t.checks.error}`);
  if (t.selfFinish?.error) return line("err", firstLine(t.selfFinish.error), t.selfFinish.error);
  if (t.repeatStop && t.status === "needs-input") return line("warn", `Paused: repeating ${t.repeatStop.tool} ×${t.repeatStop.n}`);
  if (t.plan && !t.approved) return line("warn", "Plan ready to approve");
  if (t.stepHold && t.status !== "done") return line("warn", `Needs you: ${t.stepHold}`);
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
  const goal = cardGoal(t);
  if (column === "needs-input" && goal && !["active", "complete"].includes(goal.status)) return line("warn", goalLabel(goal));
  if (quietMinutes(t) >= QUIET_LATE) return line("warn", `Quiet ${quietMinutes(t)} min`);
  if (column === "needs-input") return line("warn", "Waiting for your answer");
  if (t.resuming) return line("plain", "Resuming: waiting for the session to start its next turn.");
  if (t.queueWait) return line("plain", t.queueWait);
  if (column === "running" && renderLiveSet.has(t.id)) {
    const hb = taskHeartbeat(t), liveText = formatLiveStatusText(t.doing?.text || "", t.doing?.at, hb);
    if (liveText) return { ...line("live", liveText), doingText: t.doing?.text || "", doingAt: t.doing?.at, liveHeartbeat: hb };
  }
  if (waitingOn.get(t.id) === 1) return line("plain", "Waiting on 1 card");
  if (waitingOn.get(t.id) > 1) return line("plain", `Waiting on ${waitingOn.get(t.id)} cards`);
  if (column === "running") return line("plain", "Working");
  if (column === "review") return t.reply ? line("plain", firstLine(t.reply), t.reply) : line("plain", "Turn ended");
  if (column === "queued") return line("plain", "Not started");
  if (t.planHelp?.ran && !t.reply) { const run = renderTasksById.get(t.planHelp.ran); return run ? line("plain", `Its plan runs as: ${run.title}`) : line("plain", "Its plan was run"); }
  return t.reply ? line("plain", firstLine(t.reply), t.reply) : line("plain", "Finished");
}

// Keep cardActions compatible with test/reopen-resume.test.js's minimal VM mocks (button, dress, el, pickable, withArrow, send).
function cardActions(t, full) {
  if (t.nativeSubagent) return { main: [], rest: [], stop: null };
  const live = renderLiveSet.has(t.id), own = renderOwnSet.has(t.id), firstTurn = renderFirstTurnSet.has(t.id), panelFirstTurn = renderPanelFirstTurnSet.has(t.id);
  const review = turnEnded(t), canRestoreWorktree = !!t.worktree || (t.status !== "done" && !t.adopted);
  const reviewEditor = review && t.codexEditor && t.sessionId && canRestoreWorktree && !t.headless && !t.cardTerminal && !firstTurn;
  const act = (label, type, weight = "secondary") => { const b = button(label, () => send(type, type === "open" ? { id: t.id, sentAt: Date.now() } : { id: t.id })); b.classList.add(weight); return b; };
  const actions = [], add = (key, ...els) => actions.push({ key, els: els.filter(Boolean) });
  if (review || live && (!firstTurn || panelFirstTurn)) {
    const terminalLabel = review ? "Focus" : "Focus terminal";
    if (t.cliEditorTab || t.vscodeTerminal) add("focus", act(terminalLabel, "open", "primary"));
    else if (((isAcpTask(t) && t.cardTerminalStarted) || t.cardTerminal) && cardShowsTerminal(t)) add("focus", Object.assign(button(terminalLabel, () => {
      if (full || boardUi.sel === t.id) cardTerminals?.focus(t.id);
      else if (openCard(t.id)) requestAnimationFrame(() => cardTerminals?.focus(t.id));
    }), { className: "primary" }));
    else if (review || !t.idleBackground) add("focus", act("Focus", "open", "primary"));
  }
  if (t.profile?.mode === "strict" && t.profileBlocked && !live && t.status !== "done") add("profileDefaults", button("Run with Provider defaults instead", () => send("profileDefaults", { id: t.id }), "Drop this card's strict capability profile and inherit the account's own MCP servers, skills and plugins. You see the list first; the choice is recorded on the card."));
  const terminalResume = isAcpTask(t) && !!t.cardTerminalStarted && canRestoreWorktree && !live && !t.cancelled, inPanel = inProviderPanel(t), planning = planningOf(t);
  if (t.status !== "done" && !t.sessionId && !t.cardTerminalStarted && !live && t.planRun?.review !== "checks" && !terminalResume && !inPanel) {
    const choice = !t.goalMode && !t.headless && !t.orchestrator && !t.openedBy && !t.workflow && !t.cardTerminal && (t.launchIn || hasProviderPanel(t.provider)) ? launchChoice(t.provider) : null;
    if (choice) {
      const wanted = startIn.get(t.id) ?? t.launchIn;
      if (wanted && [...choice.options].some((o) => o.value === wanted)) choice.value = wanted;
      choice.onchange = () => startIn.set(t.id, choice.value);
    }
    const startBtn = Object.assign(button("Start", () => {
      startBtn.disabled = true; startBtn.textContent = "Starting…";
      send("start", choice ? { id: t.id, launchIn: choice.value } : { id: t.id });
      if (choice) startIn.delete(t.id);
    }, planning ? START_UNPLANNED_TIP : ""), { className: "primary" });
    add(planning ? "startTask" : "start", startBtn, choice);
    if (full && boardControlVisible("scheduleReset") && t.status === "queued" && !t.waitsForReset?.scheduled && typeof accountHeadroomFor === "function") {
      const hr = accountHeadroomFor(t.account || state.activeAccount);
      if (hr?.nextResetAt) add("scheduleReset", withFeatureSettings("scheduleReset", Object.assign(button("Schedule after reset", () => send("scheduleReset", { id: t.id, at: hr.nextResetAt }),
        "Wait and start this card automatically after the selected account's next known reset. Ordinary Start stays available."), { className: "secondary" })));
    }
  }
  if (terminalResume) {
    const trBtn = Object.assign(button("Resume", () => { trBtn.disabled = true; trBtn.textContent = "Resuming…"; send("resume", { id: t.id }); },
      t.agyTerminal?.conversation ? REOPEN_TERMINAL_TIP : "Continue this card in a new terminal on the same worktree. The provider's earlier terminal conversation is not reopened."), { className: "secondary" });
    add("terminalResume", trBtn);
  }
  if ((t.openedBy || t.orchestrator) && !live && !t.cancelled && !t.sessionId) add("cancel", act("Cancel card", "cancel"));
  const stopBtn = own || (t.codexPanelControls || t.codexEditorTurn) && (t.status === "running" || t.status === "needs-input")
    ? (() => { const b = dress(Object.assign(button("Stop", () => { b.disabled = true; b.textContent = "Stopping…"; send("stop", { id: t.id }); }), { className: "danger" }), "b-danger", "stop"); return b; })() : null;
  const stop = planning === "running" ? dress(Object.assign(button("Cancel planning", () => send("cancelPlanning", { id: t.id }), CANCEL_PLANNING_TIP), { className: "danger" }), "b-danger", "stop") : stopBtn;
  if (inPanel) { if (!live && !review) add("focus", act("Focus", "open")); }
  else if (t.sessionId && canRestoreWorktree && !isAcpTask(t) && (!live || reviewEditor || t.idleBackground || t.interrupted && t.status === "review" || t.resuming)) {
    const where = panelChoice(t) ? openInChoice("Where the card resumes") : null;
    if (where) { where.value = resumeIn.get(t.id) ?? "panel"; where.disabled = !!t.resuming; where.onchange = () => resumeIn.set(t.id, where.value); }
    const resume = Object.assign(button(t.resuming ? "Resuming…" : "Resume", () => {
      resume.disabled = true; resume.textContent = "Resuming…"; if (where) where.disabled = true;
      send("resume", { id: t.id, ...(where ? { openIn: where.value } : {}) }); resumeIn.delete(t.id);
    }), { className: "secondary", disabled: !!t.resuming });
    add("resume", resume, where);
  }
  if (t.planReady && t.status !== "running" && planning !== "running" && !t.planHelp?.ran) add("runPlan", Object.assign(button("Run this plan now", () => send("runPlan", { id: t.id }), RUN_PLAN_NOW_TIP), { className: "primary" }));
  if (planning === "running") add("showPlanning", button("Show planning", () => send("showHelper", { requestId: t.planHelp.requestId }), SHOW_PLANNING_TIP));
  else if (planning === "questions") { if (!full) add("answerPlanner", button("Answer the planner", () => openCard(t.id), "Open the card: its Plan section has a box for each of the planner's questions")); }
  else if (planning) add("planAgain", pickable(button("Plan again", () => send("planCard", { id: t.id })), "plan", () => t.account, PLAN_AGAIN_TIP));
  if (t.worktree && !t.adopted) {
    const finish = pickable(button("Finish", () => { if (isFinishing(t)) return; finishClicked.add(t.id); drawnKey = ""; render(); send("finish", { id: t.id, sentAt: Date.now() }); }), "finish", () => t.account, FINISH_TIP);
    finish.classList.add("secondary"); finish.disabled = isFinishing(t);
    add("finish", finish);
  }
  if (full && canCreatePr(t) && boardControlVisible("createPr") && !t.pullRequest) {
    add("createPr", Object.assign(withFeatureSettings("createPr", button("Create PR", () => (typeof openPrCreateDialog === "function" ? openPrCreateDialog(t.id) : send("createPr", { id: t.id })), "Preview and create a GitHub pull request for this branch")), { className: "secondary" }));
  }
  if (t.status === "done" && /^https?:\/\//i.test(t.pullRequest || "")) {
    const n = /\/(?:pull|-\/merge_requests|pullrequest|pull-requests)\/(\d+)(?:[/?#]|$)/i.exec(t.pullRequest);
    add("openPullRequest", Object.assign(withFeatureSettings("createPr", button(n ? `Pull request #${n[1]}` : "Pull request", () => send("openPullRequest", { id: t.id }), "Open the pull request Finish opened for this card")), { className: "secondary" }));
  }
  if (full && boardControlVisible("handoffContinue") && t.status !== "done" && (t.sessionId || t.providerPanel || t.cardTerminalStarted)) {
    add("handoffContinue", Object.assign(withFeatureSettings("handoffContinue", button("Handoff & switch", () => send("handoffContinue", { id: t.id }), "Ask this session to write a handoff doc, then continue in a fresh session or on another account.")), { className: "secondary", disabled: !!t.pendingHandoff }));
  }
  if (full && (t.status === "done" || t.status === "review") && (t.sessionId || t.transcript || t.cardTerminalStarted || t.providerPanel)) {
    add("viewTranscript", Object.assign(button("View transcript", () => send("viewTranscript", { id: t.id }), "Open the saved conversation transcript in a read-only tab without starting or resuming a session"), { className: "secondary" }));
  }
  const pick = (key, kind = "b-pri") => { const i = actions.findIndex((a) => a.key === key); return i < 0 ? null : actions.splice(i, 1)[0].els.map((e) => e.tagName === "BUTTON" ? dress(e, kind) : e); };
  const reviewMain = () => {
    const focus = pick("focus"), finish = pick("finish", focus ? "b-sec" : "b-pri");
    return focus || finish ? [...(focus || []), finish && withArrow(finish[0], "finish", () => t.account)].filter(Boolean) : null;
  };
  const rule = full ? null : completionRule(t), checks = rule ? checksButtons(t, rule) : {};
  const main = (t.repeatStop && t.status === "needs-input" ? pick("resume") : null)
    || (!full && t.plan && !t.approved ? [dress(button("Open plan", () => openCard(t.id)), "b-pri")] : null)
    || (checks.fix ? [dress(checks.fix, "b-pri"), dress(checks.retry, "b-sec")] : null)
    || pick("runPlan") || pick("showPlanning") || pick("answerPlanner") || pick("planAgain") || pick("start")
    || (review ? reviewMain() : null) || pick("terminalResume") || (inPanel ? pick("focus") : null)
    || pick("focus") || pick("resume") || pick("cancel", "b-sec") || [];
  const rest = !full ? [] : actions.flatMap(({ els }) => els.map((e) => e.tagName !== "BUTTON" ? e : dress(e, "b-sec")));
  return { main, rest, stop };
}

const chipKindOf = (c) => c.matches(".err") ? "err" : c.matches(".warn, .asks, .repeating") ? "warn" : "";
const ML_COVERAGE_LABEL = {
  muted: "Muted", stopped: "Stopped by you", governed: "Managed by its run", completing: "Card action in progress",
  landed: "Already delivered", ready: "Ready for review", "needs-human": "Needs your decision",
  "provider-blocked": "Provider blocked", parked: "Parked", "delivery-failed": "Delivery failed",
  "retry-limit": "Retry limit reached", "awaiting-delivery": "Waiting for worker", unstarted: "Waiting to start",
  "usage-reset": "Waiting for usage reset", dependency: "Waiting for dependency", "provider-prompt": "Provider prompt waiting",
  "stale-running": "Running without recent activity", reopened: "Reopened · waiting for your next instruction",
  answered: "Answered", left: "Left for you",
};
const ML_DELIVERY_LABEL = { queued: "Follow-up queued", sending: "Sending follow-up", sent: "Waiting for worker acknowledgement", acknowledged: "Worker resumed", superseded: "Follow-up superseded", failed: "Delivery failed" };
const mlCoverageOf = (t) => (!state.metaLord ? "" : state.metaLord.cardCoverage?.[t.id] || (t.metaLordMuted ? "muted" : ""));
const mlNoteOf = (t, mode) => (mode === "answered" || mode === "left") ? t.metaLordState?.lastNote : undefined;
function mlCardStatusChip(t) {
  const mode = mlCoverageOf(t);
  if (!mode || ["unstarted", "completing", "landed"].includes(mode) || (!state.metaLord?.config?.enabled && !t.metaLordMuted)) return null;
  const text = mode === "awaiting-delivery" ? ML_DELIVERY_LABEL[t.metaLordDelivery?.state] : ML_COVERAGE_LABEL[mode];
  const title = (mode === "delivery-failed" || mode === "awaiting-delivery") ? t.metaLordDelivery?.reason : mlNoteOf(t, mode);
  return withFeatureSettings("metaLord", chipEl(`Meta Lord · ${text || mode}`, ["needs-human", "delivery-failed", "retry-limit", "provider-blocked", "left"].includes(mode) ? "warn" : "", title || text || mode), { keepCard: true });
}
function mlCardDecision(t) {
  const mode = mlCoverageOf(t);
  if (!mode) return null;
  const delivery = t.metaLordDelivery, note = mlNoteOf(t, mode) || "", status = ML_COVERAGE_LABEL[mode] || ML_DELIVERY_LABEL[delivery?.state];
  if (!status || (!state.metaLord?.config?.enabled && !note && !delivery)) return null;
  const ask = state.metaLord?.finishAsks?.find((a) => a.cardId === t.id);
  return withFeatureSettings("metaLord", el("div", { className: "ml-report-item" },
    el("strong", { textContent: `Meta Lord · ${status}` }),
    ask && typeof makeMlFinishAskItem === "function" ? makeMlFinishAskItem(ask, { hideCard: true }) : (note ? el("div", { textContent: note }) : null),
    delivery ? el("details", {}, el("summary", { textContent: `Last follow-up · ${ML_DELIVERY_LABEL[delivery.state] || delivery.state}` }),
      delivery.question ? el("div", { textContent: delivery.question }) : null, el("div", { textContent: delivery.text }),
      delivery.reason ? el("div", { textContent: delivery.reason }) : null,
      delivery.retryAt ? el("div", { textContent: `Retry scheduled for ${stamp(delivery.retryAt)}` }) : null) : null), { keepDefaults: true });
}
function openTodoCount(t) {
  if (!t || !turnEnded(t) || t.status === "done" || t.cancelled || !Array.isArray(t.activity?.todos)) return 0;
  return t.activity.todos.filter((td) => td && (td.status === "pending" || td.status === "in_progress")).length;
}
function cardChips(t) {
  if (t.nativeSubagent) return [];
  const quiet = quietChip(t), lastTx = t.transfers?.at(-1), sameTo = lastTx && lastTx.to === t.openedBy;
  quietShown.set(t.id, quiet ? quiet.textContent : null);
  const openTodos = openTodoCount(t), staleAge = typeof waitingAgeMs === "function" ? waitingAgeMs(t) : 0, col = columnOf(t);
  const limitChip = (() => {
    if (t.status === "done" || !t.account || typeof accountLimit !== "function") return null;
    const now = Date.now(), lim = accountLimit(state, t.account, now) || (t.model && typeof modelLimit === "function" ? modelLimit(state, t.account, t.model, t.model, now) : undefined);
    return lim && typeof limitCardChip === "function" ? chipEl({ textContent: limitCardChip(lim, state, now) }, "warn") : null;
  })();
  const prof = t.profile?.mode === "strict" ? t.profile.snapshot : null;
  const chips = [
    t.controller ? chipEl(`Controller: external session ${t.controller.sessionId.slice(0, 8)}`)
      : (t.watchedBy || t.openedBy) ? chipEl(`Controller: ${t.controllerTitle || "card"} (${t.watchedBy || t.openedBy})`)
      : t.parentId ? chipEl("Controller: you") : null,
    t.planRun?.review === "model" ? chipEl({ textContent: "plan · a model reviews each step" }) : null,
    t.planRun?.review === "checks" ? chipEl({ textContent: "plan · checks decide each step" }) : null,
    t.headless ? chipEl({ textContent: "headless" }) : null,
    sameTo && lastTx.op === "takeover" ? chipEl({ textContent: `taken over by ${lastTx.to}` }) : null,
    sameTo && ["transfer", "handoff"].includes(lastTx.op) ? chipEl({ textContent: `handed to ${lastTx.to}` }) : null,
    t.takeoverAsk ? chipEl({ textContent: `takeover asked by ${t.takeoverAsk.by}` }, "warn") : null,
    t.paused ? chipEl({ textContent: "paused" }) : null,
    t.cancelled ? chipEl({ textContent: "cancelled" }) : null,
    t.deliveryReady ? chipEl({ textContent: "delivery ready" }) : null,
    waitingOn.get(t.id) === 1 ? chipEl("Waiting on 1 card", "", "This card's own turn ended, but a card under it is still queued or working") : null,
    waitingOn.get(t.id) > 1 ? chipEl(`Waiting on ${waitingOn.get(t.id)} cards`, "", "This card's own turn ended, but cards under it are still queued or working") : null,
    t.switchedTo ? chipEl({ textContent: `switched to ${t.switchedTo}` }) : null,
    t.pendingHandoff ? chipEl("Handing off…") : null,
    t.pendingTitle ? chipEl("Renaming when idle") : null,
    t.waitsForReset ? withFeatureSettings("scheduleReset", chipEl({ textContent: `waits for reset ${clock(new Date(t.waitsForReset.at).toISOString())}` }), { keepCard: true }) : null,
    limitChip,
    col === "review" && staleAge >= STALE_WAIT_MS ? withFeatureSettings("stale", chipEl(`In Review ${shortAge(t.statusAt || t.updatedAt)}`, "warn", "Staleness is informational only and never stops work or marks it complete."), { keepCard: true }) : null,
    col === "needs-input" && staleAge >= STALE_WAIT_MS ? withFeatureSettings("stale", chipEl(`Waiting ${shortAge(t.statusAt || t.updatedAt)}`, "warn", "Staleness is informational only and never stops work or marks it complete."), { keepCard: true }) : null,
    prof && t.profileBlocked && !shows("blockedProfile") ? withFeatureSettings("blockedProfile", chipEl(`Profile ${prof.name} r${prof.revision} · blocked`, "asks", t.profileBlocked), { keepCard: true }) : null,
    prof && t.profileBlocked && shows("blockedProfile") ? withFeatureSettings("blockedProfile", withToggle(el("details", { className: "chip asks profile-chip" },
      el("summary", { textContent: `Profile ${prof.name} r${prof.revision} · blocked` }), el("span", { textContent: t.profileBlocked })), profileOpen, t.id), { keepCard: true }) : null,
    prof && !t.profileBlocked ? chipEl(`Profile ${prof.name} r${prof.revision}`, "",
      t.profileAttested ? `Pinned ${t.profile.snapshot.id} r${prof.revision}; attested ${t.profileAttested.at} (hash ${t.profileAttested.hash.slice(0, 12)}, CLI ${t.profileAttested.cliVersion}). Checked after the first turn, so a mismatch is found late, not prevented. A strict session resumed outside the board loads everything.`
        : `Pinned ${t.profile.snapshot.id} r${prof.revision}; later edits of the profile do not change this card. Checked after the first turn, so a mismatch is found late, not prevented. A strict session resumed outside the board loads everything.`) : null,
    t.mcpHealth?.needsAuth?.length ? chipEl(`MCP needs auth (${t.mcpHealth.needsAuth.join(", ")})`, "warn", `MCP servers waiting for authentication in this session: ${t.mcpHealth.needsAuth.join(", ")}`) : null,
    t.mcpHealth?.failed?.length ? chipEl(`MCP failed (${t.mcpHealth.failed.join(", ")})`, "err", `MCP servers failed to connect in this session: ${t.mcpHealth.failed.join(", ")}`) : null,
    t.planFirst && t.status === "queued" && !t.sessionId ? withFeatureSettings("planFirst", chipEl("Plan first", "", "Added with Plan first: the task has not started. A planner writes a plan file for it, and the card then offers Run this plan now."), { keepCard: true }) : null,
    t.asks && t.status === "review" ? chipEl("Asked you something", "asks", "The last reply ends with a question or a list of options to choose from") : null,
    openTodos === 1 ? chipEl("Stopped with 1 open todo", "warn", "This card ended its turn with 1 unchecked agent todo still pending or in progress.") : null,
    openTodos > 1 ? chipEl(`Stopped with ${openTodos} open todos`, "warn", "This card ended its turn with unchecked agent todos still pending or in progress.") : null,
    t.pressureError ? chipEl({ textContent: "watcher needs attention" }, "asks", t.pressureError) : null,
    t.role ? el("span", { className: "chip", ...(ROLE_CHIPS[t.role] ?? { textContent: t.role }) }) : null,
    t.judged ? chipEl({ textContent: `judged: ${t.judged}` }) : null,
    !(t.repeatStop && t.status === "needs-input") && t.repeating ? withFeatureSettings("repeatStop", chipEl(`Repeating ${t.repeating.tool} ×${t.repeating.n}`, "repeating", "The same tool call with the same input, this many times in a row in this prompt"), { keepCard: true }) : null,
    t.repeatStop && t.status === "needs-input" ? withFeatureSettings("repeatStop", chipEl(`Paused: repeating ${t.repeatStop.tool} ×${t.repeatStop.n}`, "asks", t.repeatStop.desc || "Paused after identical consecutive tool calls"), { keepCard: true }) : null,
    quiet, governedChip(t), mlCardStatusChip(t),
    !state.metaLord ? null : t.metaLordRetry?.attempts > 0 ? withFeatureSettings("metaLord", chipEl(`Retries ${t.metaLordRetry.attempts}${state.metaLord?.config?.maxRoundsPerCard ? "/" + state.metaLord.config.maxRoundsPerCard : ""}`, "", "Attempts against the current obstacle"), { keepCard: true })
      : t.metaLordState?.rounds > 0 ? withFeatureSettings("metaLord", chipEl(`Meta Lord ×${t.metaLordState.rounds}`, "", "Recorded follow-up rounds on this card"), { keepCard: true }) : null,
    t.run?.budget ? chipEl({ textContent: `budget ${t.run.budget.percent}% used` }, "", `${t.run.budget.used} of ${t.run.budget.cap} points of the 5-hour window, measured from the readings at the start and end of each card's runs; ${t.run.budget.unknown.length} cards have no measurable reading and count as unknown`) : null,
    ...(typeof prStatusChips === "function" ? prStatusChips(t) : []),
  ].filter(Boolean);
  for (const c of chips) { const kind = chipKindOf(c); if (kind) c.classList.add(kind); }
  return chips;
}
function summaryChips(t, line = statusLine(t)) {
  const chips = cardChips(t).filter((c) => c.textContent !== line.text), kids = foldedKids(t);
  return [...["err", "warn", ""].flatMap((kind) => chips.filter((c) => chipKindOf(c) === kind)).slice(0, 3),
    kids.length ? chipEl(`Run of ${kids.length} cards`, "") : null, t.permission === "bypass" ? chipEl("Bypass", "warn") : null].filter(Boolean);
}
function summaryOf(t) {
  const { main, stop } = cardActions(t, false), line = statusLine(t);
  return { t, id: t.id, status: columnOf(t), title: t.title, age: t.updatedAt, live: renderLiveSet.has(t.id), line,
    chips: summaryChips(t, line), kids: foldedKids(t), main, stop, context: cardContext(t), pinned: typeof isPinned === "function" && isPinned(t.id) };
}

const promptsOf = (t) => (t.prompts?.length ? t.prompts : [{ text: t.prompt || "" }]).map((p, i) => ({ ...p, n: i + 1 })).reverse();
function promptListView(t, prompts) {
  if (!shows("prompts")) return null;
  const latest = prompts[0].text.split("\n")[0], all = showAll.has(t.id);
  const more = prompts.length > RECENT ? Object.assign(button(all ? "Show latest only" : `Show all ${prompts.length}`, () => { showAll[all ? "delete" : "add"](t.id); render(); }), { className: "link" }) : null;
  return withToggle(el("details", { className: "prompts" },
    el("summary", { textContent: prompts.length > 1 ? `${prompts.length} prompts · ${latest}` : latest, title: "Show full prompts" }),
    el("div", { className: "prompt-list" }, ...(all ? prompts : prompts.slice(0, RECENT)).map((p) => el("div", { className: "prompt" }, el("span", { className: "prompt-n", textContent: `#${p.n} ` }), p.text,
      p.reply ? el("div", { className: "readout", textContent: `${p.replyStatus === "partial" ? "Partial reply: " : "↩ "}${p.reply}`, title: p.replyStatus === "partial" ? "Partial reply; the turn has not completed (first 600 characters)" : "The answer this prompt got (first 600 characters)" }) : null))),
    more), openPrompts, t.id);
}
function replyView(t, prompts) {
  const partial = prompts[0]?.replyStatus === "partial" ? prompts[0].reply : t.replyStatus === "partial" ? t.partialReply : undefined;
  return partial ? el("div", { className: "reply quote", textContent: `Partial reply: ${partial}`, title: "Partial reply; the turn has not completed (first 600 characters)" })
    : t.reply ? el("div", { className: "reply quote", textContent: `↩ ${t.reply}`, title: "Latest answer (first line)" }) : null;
}
const costView = (t) => boardControlVisible("cardUsage") && t.cost?.windows.length ? el("div", { className: "muted cost",
  textContent: `Account usage moved ${t.cost.windows.map((w) => w.reset && !w.incomplete ? `${w.name}: reset during the task${typeof w.points === "number" ? `, +${fmtPts(w.points)} pts since` : ""}` : `+${w.incomplete ? "?" : fmtPts(w.points)} pts ${w.name}`).join(" · ")}${t.cost.open ? " so far" : ""}.`,
  title: "Percentage points of the account's usage windows between the start and end of this task's runs. Other sessions on the same account count too." }) : null;
function subagentActivity(a, live) {
  return el("div", { className: "agent" + (a.done ? " done" : live ? " working" : " stopped") },
    el("div", { className: "agent-head", textContent: `${a.done ? "✓" : live ? "●" : "○"} ${a.type}${a.description ? ` · ${a.description}` : ""}` }),
    el("div", { className: "muted", textContent: `${a.done ? "run ended" : live ? "now" : "stopped"}: ${a.doing}${a.known === false ? "" : ` · ${a.steps} step${a.steps === 1 ? "" : "s"}`}${a.model ? ` · ${a.model}` : ""}${a.effort ? ` · ${a.effort} effort` : ""}` }));
}
function agentsView(t, live) {
  const agents = t.subagents || [], working = agents.filter((a) => !a.done).length;
  if (!agents.length || !shows("subagents")) return null;
  const open = agentToggle.has(t.id) ? agentToggle.get(t.id) : working > 0 && live;
  const agentList = el("details", { className: "agents", open },
    el("summary", { textContent: `${agents.length} subagent${agents.length === 1 ? "" : "s"}` + (working && live ? ` · ${working} working` : "") }),
    ...agents.map((a) => subagentActivity(a, live)));
  agentList.ontoggle = () => agentToggle.set(t.id, agentList.open);
  return agentList;
}
function nowBlocks(t) {
  const inPanel = inProviderPanel(t), col = columnOf(t);
  let headroomLine = null, scheduleRow = null;
  if (t.status === "queued" && !t.sessionId) {
    const hr = typeof accountHeadroomFor === "function" ? accountHeadroomFor(t.account || state.activeAccount) : null;
    if (hr) headroomLine = el("div", { className: hr.high ? "waiting" : "muted", textContent: `Headroom on ${hr.account}: ${hr.text}` });
    if (t.waitsForReset?.scheduled) {
      scheduleRow = withFeatureSettings("scheduleReset", el("div", { className: "row" },
        el("span", { className: "waiting", textContent: `Scheduled to start after reset (${clock(new Date(t.waitsForReset.at).toISOString())})` }),
        button("Cancel schedule", () => send("cancelScheduleReset", { id: t.id }))));
    }
  }
  return [
    t.waiting ? el("div", { className: "waiting", textContent: `Waiting for ${providerLabel(t)} to start: answer the prompt in its terminal (Focus)` }) : null,
    (col === "review" || col === "needs-input") && typeof waitingAgeMs === "function" && waitingAgeMs(t) >= STALE_WAIT_MS
      ? withFeatureSettings("stale", el("div", { className: "waiting", textContent: `Waiting in ${STATUS_INFO[col].word} for ${shortAge(t.statusAt || t.updatedAt)}`, title: "Staleness is informational only and never stops work or marks it complete." }), { keepDefaults: true }) : null,
    t.queueWait ? el("div", { className: "waiting", textContent: t.queueWait }) : null,
    headroomLine, scheduleRow,
    t.stepHold && t.status !== "done" ? el("div", { className: "waiting", textContent: `Needs you: ${t.stepHold}` }) : null,
    t.resuming ? el("div", { className: "waiting", textContent: "Resuming: waiting for the session to start its next turn." })
      : t.interrupted && t.status === "review" ? el("div", { className: "waiting", textContent: inPanel ? "Interrupted: the last turn ended without finishing. Open the panel to continue." : "Interrupted: the last turn ended without finishing. Resume to continue." }) : null,
    inPanel ? el("div", { className: "muted", textContent: t.provider === "antigravity" && t.providerPanel.drives ? `In ${t.providerPanel.name}.`
      : t.providerPanel.drives ? `In ${t.providerPanel.name}, on the model and mode picked there.`
      : `In ${t.providerPanel.name}. The board cannot see that session: press Stop when its turn has ended.` }) : null,
    t.launchError ? el("div", { role: "alert", textContent: `Launch failed: ${t.launchError}` }) : null,
    t.memoryOom ? el("div", { role: "alert", textContent: `A command was ended at the memory limit (${t.memoryOom.size})` }) : null,
    deliveryLine(t), vaultLine(t), terminalInputLine(t),
  ];
}
function reviewEvidenceView(t, live) {
  if (!boardControlVisible("reviewEvidence") || !t.worktree || t.adopted) return null;
  const edited = (t.activity?.touchedFiles || []).filter((f) => f.ops.includes("edit"));
  if (!turnEnded(t) && !t.checks && !(t.notInMain > 0) && !edited.length) return null;
  const filesSummary = edited.length === 1 ? "1 file edited" : edited.length > 1 ? `${edited.length} files edited`
    : t.notInMain === 1 ? "1 unmerged change" : t.notInMain > 1 ? `${t.notInMain} unmerged changes` : "No changed files observed yet";
  const checkText = t.checks?.status === "complete" ? "Checks: passed" : t.checks?.status === "error" ? "Checks: failed"
    : t.checks?.status === "running" ? "Checks: running" : t.completion?.commands?.length ? "Checks: not run yet" : "Checks: none configured";
  const receipt = t.checkReceipt, receiptScope = receipt?.commands?.length ? (receipt.clean === false ? "uncommitted" : receipt.revision ? `on ${receipt.revision.slice(0, 7)}` : "") : "";
  const receiptItems = (receipt?.commands || []).map((c) => el("li", { textContent: c.passed ? `${c.command} · passed` : c.timedOut ? `${c.command} · timed out` : `${c.command} · exit ${c.exitCode ?? "?"}` }));
  const shownFiles = edited.slice(0, 5);
  return withFeatureSettings("reviewEvidence", el("div", { className: "review-ev" },
    el("div", { className: "review-ev-h" }, el("strong", { textContent: "Review evidence" }),
      chipEl({ textContent: filesSummary }), chipEl({ textContent: checkText }, t.checks?.status === "error" ? "err" : ""),
      receiptScope ? chipEl({ textContent: receiptScope }) : null),
    receiptItems.length ? el("ul", { className: "review-files" }, ...receiptItems) : null,
    shownFiles.length ? el("ul", { className: "review-files" }, ...shownFiles.map((f) => el("li", { textContent: f.path })),
      edited.length > 5 ? el("li", { className: "muted", textContent: `+${edited.length - 5} more` }) : null) : null,
    el("div", { className: "muted", textContent: "Review, Done and delivery stay separate; Finish and Merge confirm before changing git." }),
    el("div", { className: "row" },
      Object.assign(button("View diff", () => send("changes", { id: t.id }), "Open the worktree diff in an editor tab"), { className: "secondary" }),
      Object.assign(button("Merge", () => send("merge", { id: t.id }), "Merge this branch into the target branch after confirmation"), { className: "secondary", disabled: live }))), { keepDefaults: true });
}

function activityView(t) {
  const a = t.activity;
  if (!boardControlVisible("activity") || !a) return null;
  if (!(a.total > 0 || a.markers?.errors > 0 || a.markers?.prompts > 0 || a.markers?.compactions > 0 || (a.context && a.context.source !== "unknown") || a.todos?.length || a.touchedFiles?.length || a.children?.length) && t.status === "queued") return null;
  const parts = [];
  if (Array.isArray(a.slices) && a.slices.length) {
    parts.push(el("div", { className: "act-strip", attr: { role: "img", "aria-label": "Observed activity strip" } }, ...a.slices.map((s) => el("span", {
      className: `act-sl ${s.state === "active" ? `cat-${s.dominant}` : `st-${s.state}`}${s.errors ? " has-err" : ""}${s.prompts ? " has-prm" : ""}${s.compactions ? " has-cmp" : ""}`,
      title: `${s.state === "unknown" ? "Unknown interval" : s.count ? `${s.count} (${s.dominant})` : "Idle"}${s.errors ? `, ${s.errors} err` : ""}${s.prompts ? `, ${s.prompts} prompt` : ""}${s.compactions ? `, ${s.compactions} compact` : ""}`,
    }))));
  }
  const c = a.counts || {}, m = a.markers || {};
  const countChips = [
    c.read ? chipEl({ textContent: `${c.read} read` }, "cat-read") : null,
    c.edit ? chipEl({ textContent: `${c.edit} edit` }, "cat-edit") : null,
    c.shell ? chipEl({ textContent: `${c.shell} shell` }, "cat-shell") : null,
    c.test ? chipEl({ textContent: `${c.test} test` }, "cat-test") : null,
    c.web ? chipEl({ textContent: `${c.web} web` }, "cat-web") : null,
    c.agent ? chipEl({ textContent: `${c.agent} agent` }, "cat-agent") : null,
    m.errors > 0 ? chipEl({ textContent: m.errors === 1 ? "1 error" : `${m.errors} errors` }, "err") : null,
    m.prompts > 0 ? chipEl({ textContent: m.prompts === 1 ? "1 prompt" : `${m.prompts} prompts` }, "warn") : null,
    m.compactions > 0 ? chipEl({ textContent: m.compactions === 1 ? "1 compaction" : `${m.compactions} compactions` }) : null,
  ].filter(Boolean);
  parts.push(countChips.length ? el("div", { className: "chips act-counts" }, ...countChips) : el("div", { className: "muted", textContent: "No tool activity observed" }));
  if (a.hasUnknownIntervals && a.unknownReason) parts.push(el("div", { className: "muted act-unknown", textContent: a.unknownReason }));
  if (a.context) {
    const srcWord = a.context.source === "observed" ? "Observed" : a.context.source === "estimate" ? "Estimate" : "Unknown";
    const pct = typeof a.context.percent === "number" ? a.context.percent : undefined, toks = typeof a.context.tokens === "number" ? a.context.tokens : undefined;
    const ctxTier = a.context.source === "unknown" ? "" : (pct !== undefined ? pct >= 85 : toks !== undefined && toks >= 160_000) ? " ctx-hot" : (pct !== undefined ? pct >= 65 : toks !== undefined && toks >= 100_000) ? " ctx-warm" : "";
    const ctxHandoff = ctxTier && boardControlVisible("handoffContinue") && t.status !== "done" && (t.sessionId || t.providerPanel || t.cardTerminalStarted)
      ? Object.assign(withFeatureSettings("handoffContinue", button("Handoff & switch", () => send("handoffContinue", { id: t.id }), "Context is getting full. Write a handoff doc and continue in a fresh session.", "b-sec")), { disabled: !!t.pendingHandoff }) : null;
    parts.push(el("div", { className: `act-ctx${ctxTier}` }, chipEl(srcWord, a.context.source === "observed" ? "" : "warn"),
      el("span", { className: "muted", textContent: a.context.label }), pct !== undefined ? meterBar(pct, a.context.label) : null, ctxHandoff));
  }
  if (a.children?.length) parts.push(el("details", { className: "act-kids" }, el("summary", { textContent: `Child activity (${a.children.length})` }),
    el("ul", { className: "act-kid-list" }, ...a.children.map((ch) => el("li", { className: "act-kid" },
      el("button", { type: "button", className: "lnk", textContent: ch.title, onclick: () => openCard(ch.id) }),
      el("span", { className: "muted", textContent: [ch.status, ch.doing || ch.category, ch.total && `${ch.total}`].filter(Boolean).join(" · ") }))))));
  if (a.todos?.length) {
    const openN = openTodoCount(t);
    parts.push(el("div", { className: "act-todos" },
      el("div", { className: "row" }, el("div", { className: "muted", textContent: "Agent todos (observed)" }),
        openN === 1 ? chipEl({ textContent: "1 open" }, "warn") : openN > 1 ? chipEl({ textContent: `${openN} open` }, "warn") : null),
      el("ul", {}, ...a.todos.map((td) => el("li", { className: `td-${td.status}` }, el("span", { className: "td-st", textContent: td.status }), " ", el("span", { textContent: td.content }))))));
  }
  if (a.touchedFiles?.length) parts.push(el("details", { className: "act-files" }, el("summary", { textContent: `Touched files (${a.touchedFiles.length})` }),
    el("ul", {}, ...a.touchedFiles.map((f) => el("li", {}, chipEl({ textContent: f.ops.join("/") }), " ", el("span", { className: "act-path", textContent: f.path }))))));
  return el("div", { className: "activity" }, ...parts);
}

const planAnswerDrafts = new Map();
function planFirstView(t) {
  const p = t.planHelp, phase = planningOf(t);
  if (!p || !phase) { planAnswerDrafts.delete(t.id); return null; }
  const by = [p.model, p.effort ? `${p.effort} effort` : "", p.account].filter(Boolean).join(" · "), parts = [];
  if (phase === "running") parts.push(el("div", { className: "muted", role: "status", textContent: `The planner is working in its own tab since ${clock(p.at)}. It shows what it was sent, each file it reads, its thinking and its answer.` }));
  else if (phase === "failed") parts.push(el("div", { role: "alert", textContent: `Planning failed: ${p.error}` }));
  else if (phase === "cancelled") parts.push(el("div", { className: "muted", textContent: "Planning was cancelled. No plan file was written." }));
  else if (phase === "written") {
    parts.push(t.planReady ? el("div", { className: "waiting", textContent: `Plan ready: ${p.steps} step${p.steps === 1 ? "" : "s"} in ${p.file}. Run a plan… lists it too.` })
      : el("div", { className: "muted", textContent: `The plan file ${p.file} is no longer in workflows/: it was run, moved or deleted.` }),
    p.committed ? el("div", { className: "muted", textContent: `Committed on main (${p.committed}), not pushed.` }) : el("div", { className: "waiting", textContent: `Not committed: ${p.uncommitted}` }));
  }
  if (p.summary && (phase === "written" || phase === "questions")) parts.push(el("div", { className: "readout", textContent: p.summary }));
  if (phase === "questions") {
    const saved = planAnswerDrafts.get(t.id), drafts = saved?.requestId === p.requestId ? saved.values : [];
    planAnswerDrafts.set(t.id, { requestId: p.requestId, values: drafts });
    const boxes = (p.questions || []).map((q, i) => {
      const box = el("textarea", { rows: 2, value: drafts[i] ?? q.suggested ?? "", ariaLabel: q.question, data: { focusKey: `planq:${t.id}:${i}` } });
      box.oninput = () => { drafts[i] = box.value; };
      parts.push(el("label", {}, q.question, el("p", { className: "muted", textContent: q.reason }), box));
      return box;
    });
    const answer = pickable(button("Plan with these answers", () => send("planCard", { id: t.id, answers: boxes.map((b) => b.value) }), "", "b-pri"), "plan", () => t.account, PLAN_ANSWERS_TIP);
    answer.dataset.focusKey = `planq:${t.id}:go`;
    parts.push(el("p", { className: "muted", textContent: "The answers are sent as shown, suggested ones included. Empty a box to let the planner decide." }), el("div", { className: "row" }, answer));
  }
  if (phase === "written" || phase === "questions") for (const a of p.assumptions || []) parts.push(el("p", { className: "muted", textContent: `Assumption: ${a}` }));
  if (phase === "written" && p.dropped) parts.push(el("div", { className: "waiting", textContent: p.dropped }));
  if (p.answered?.length) parts.push(el("details", {}, el("summary", { textContent: "Your answers to the planner" }), ...p.answered.flatMap((a) => [el("p", { className: "muted", textContent: a.question }), el("p", { textContent: a.answer })])));
  if (by) parts.push(el("div", { className: "muted", textContent: `Planner: ${by}` }));
  return withFeatureSettings("planFirst", el("div", { className: "plan-first" }, ...parts), { keepDefaults: true });
}
function planRowView(t) {
  if (!t.plan || t.approved) { approvalDrafts.delete(t.id); return null; }
  const proposed = t.plan.caps || t.orchestrator?.caps || {};
  const capInputs = [["open", "Open cards"], ["total", "Total cards"], ["depth", "Maximum depth"], ["pending", "Notices before a watcher"], ["watchers", "Maximum watchers"], ["perWatcher", "Cards per watcher"]].map(([key, title]) =>
    ({ key, title, input: el("input", { type: "number", required: true, min: proposed[key] === 0 ? 0 : 1, ...(key === "depth" ? { max: 8 } : {}), value: proposed[key] ?? 1, ariaLabel: title }) }));
  const PRESSURE_TIP = "Allow the board to open additional watcher cards when notices accumulate (uses run slots and model usage)";
  const pressure = el("input", { type: "checkbox", checked: false, ariaLabel: "Allow automatic pressure watchers" });
  const pressureState = el("strong", { className: "pressure-state", textContent: "Watchers off" });
  pressure.onchange = () => { pressureState.textContent = pressure.checked ? "Watchers on" : "Watchers off"; };
  const policy = t.plan.policy || t.runPolicy, governedBox = el("input", { type: "checkbox", checked: false, ariaLabel: "Approve as a governed run" });
  const govInputs = [["active", "Active executions (root, coordinators, workers, judges)", 32], ["directChildren", "Direct active children per card", 32], ["depth", "Delegation depth", 8]]
    .map(([key, title, max]) => ({ key, title, input: el("input", { type: "number", min: 1, max, required: true, placeholder: "required", ariaLabel: title }) }));
  const govProfiles = [["provider-defaults", "Provider defaults"], ...((state.profiles && state.profiles.entries) || []).map((e) => [`${e.ref}@${e.revision}`, `${e.name} (${e.scope}) r${e.revision}`, e.blocked?.[t.account]])]
    .map(([ref, name, why]) => ({ ref, name, why, label: why ? `${name} · blocked` : name, box: el("input", { type: "checkbox", ariaLabel: `Children may use ${why ? `${name} · blocked` : name}` }) }));
  const GOV_PROFILE_TIP = "Children of this governed run may use this profile; it is pinned when you press Approve";
  const govDefault = choose("Default child profile", [["", "No default (each add names one)"], ...govProfiles.map((p) => [p.ref, p.label])]);
  const govCouncil = choose("Council", [["", "No council"], ...((state.councils && state.councils.entries) || []).map((e) => [`${e.ref}@${e.revision}`, `${e.name} r${e.revision} (${e.members} member${e.members === 1 ? "" : "s"})`])]);
  const govSection = el("fieldset", { className: "governed", hidden: true },
    el("legend", { textContent: "Governed run" }),
    el("div", { className: "muted", textContent: "No defaults: the team limits are an open decision (O2). The master plan proposes 6 active, 3 direct children and depth 2; type your own." }),
    ...govInputs.map(({ title, input }) => el("label", {}, title, input)),
    el("div", { className: "muted", textContent: "Profiles children may use" }),
    ...govProfiles.flatMap(({ ref, box, label, name, why }) => [el("label", { className: "toggle", title: why && !shows("planProfileReasons") ? why : GOV_PROFILE_TIP }, box, label),
      why && shows("planProfileReasons") ? withFeatureSettings("planProfileReasons", withToggle(el("details", { className: "waiting" }, el("summary", { textContent: `Why ${name} is blocked on ${t.account}` }), el("p", { textContent: why })), openWhy, `${t.id} ${ref}`), { keepDefaults: true }) : null]),
    el("label", {}, "Default child profile", govDefault),
    el("label", { title: "A saved council (workflows/councils.json) reviews the checkpoints it lists, read-only, before your Finish; pinned when you press Approve" }, "Council", govCouncil),
    state.councils?.error ? el("div", { className: "waiting", role: "alert", textContent: `Saved councils unreadable: ${state.councils.error}` }) : null,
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
  const draft = approvalDrafts.get(t.id);
  const submitted = t.plan.preview ? el("details", { open: draft?.preview === t.plan.preview && !!draft.submittedOpen }, el("summary", { textContent: "Submitted plan" }), el("pre", { textContent: t.plan.text })) : null;
  const saveDraft = (pending) => approvalDrafts.set(t.id, { preview: t.plan.preview, pending, submittedOpen: !!submitted?.open, controls: Object.fromEntries(planControls.map((c) => [c.ariaLabel, c.type === "checkbox" ? c.checked : c.value])) });
  if (submitted) submitted.ontoggle = () => { if (submitted.isConnected) saveDraft(approvalDrafts.get(t.id)?.pending); };
  const approve = Object.assign(button("Approve", () => {
    const caps = editedLimits();
    if (Object.keys(caps).length) { if (capInputs.every(({ input }) => input.reportValidity())) { saveDraft([...(approvalDrafts.get(t.id)?.pending ?? []), caps]); send("previewPlanLimits", { id: t.id, preview: t.plan.preview, caps }); } return; }
    const governed = governedChoice();
    if (governed !== null) send("approvePlan", { id: t.id, preview: t.plan.preview, pressureWatchers: pressure.checked, ...(governed ? { governed } : {}) });
  }, "Allow this card to delegate within the approved limits"), { className: "primary", disabled: !t.plan.preview });
  const planRow = el("div", { className: "plan" },
    el("div", { className: "waiting", textContent: `Plan ready: ${t.plan.steps} steps. The ${t.plan.points} pp estimate is a heuristic.` }),
    t.plan.limitsFrom ? el("div", { className: "waiting", textContent: "Updated limits are ready for approval." }) : null,
    submitted || el("div", { className: "waiting", textContent: "Submit ORCHESTRATION.md again with board.js plan to review this proposal." }),
    t.plan.preview ? el("div", { className: "muted", textContent: `Follow-ups per card: ${proposed.followUps}. Budget points: ${proposed.points ?? "no cap"}. Points per five-hour window: ${proposed.pointsFiveHour ?? "no cap"}. Coordinator claims: ${proposed.mayClaim === 1 ? "allowed" : "off"}.` }) : null,
    ...capInputs.map(({ title, input }) => el("label", {}, title, input)),
    el("div", { className: "row" }, el("label", { className: "toggle", title: PRESSURE_TIP }, pressure, pressureState), el("span", { className: "muted", textContent: PRESSURE_TIP })),
    policy ? el("div", { className: "muted", textContent: formatRunPolicy(policy) }) : null,
    t.planRun ? null : el("label", { className: "toggle", title: "Approve as a governed run: execution leases, delegable profiles, assignments and submissions" }, governedBox, "Governed run"),
    govSection, el("div", { className: "row" }, approve, button("Edit plan", () => send("editPlan", { id: t.id }), "Open ORCHESTRATION.md to edit the proposed run")));
  const updated = draft?.preview === t.plan.limitsFrom && draft?.pending?.some((caps) => Object.entries(caps).every(([k, v]) => proposed[k] === v));
  const saved = draft && (updated || draft.preview === t.plan.preview) ? draft.controls : {};
  for (const c of planControls) if (c.ariaLabel in saved) c[c.type === "checkbox" ? "checked" : "value"] = saved[c.ariaLabel];
  pressure.onchange(); governedBox.onchange();
  if (updated) saveDraft();
  const save = () => { approve.textContent = Object.keys(editedLimits()).length ? "Preview limits" : "Approve"; saveDraft(approvalDrafts.get(t.id)?.pending); };
  approve.textContent = Object.keys(editedLimits()).length ? "Preview limits" : "Approve";
  planRow.addEventListener("input", save); planRow.addEventListener("change", save);
  return withFeatureSettings("orchestrator", planRow, { keepDefaults: true });
}
function runBlocks(t) {
  const run = t.run, caps = t.orchestrator?.caps || {}, gv = t.governedView?.isRoot ? t.governedView.counts : null, cv = t.governedView?.isRoot ? t.governedView.council : null, kids = foldedKids(t);
  return [
    run ? el("div", { className: "muted", textContent: `${run.open} open · ${run.done} done · ${run.cancelled || 0} cancelled · ${t.orchestrator.opened} of ${caps.total ?? "?"} opened` }) : null,
    gv ? el("div", { className: "muted", role: "status", textContent: `Project: ${gv.running} running · ${gv.queued} queued · ${gv.waiting} waiting · ${gv.blocked} blocked · ${gv.ready} ready to integrate · ${gv.decisions} decisions` }) : null,
    cv ? el("div", { className: "row council" },
      el("span", { className: "muted", role: "status", textContent: `Council: ${cv.checkpoints.map((c) => `${c.checkpoint} ${c.state}${c.round ? ` (round ${c.round}${c.degraded ? ", degraded" : ""})` : ""}${c.decisionRequired ? ", decision required" : ""}`).join(" · ")}`,
        title: `${cv.council}. Members: ${cv.members.join("; ")}. At most ${cv.rounds} rounds per checkpoint without a pass; unavailable members: ${cv.passing.unavailable === "quorum" ? `a quorum of ${cv.passing.quorum} gives a degraded outcome` : "block"}. Finish re-checks every pass against the current candidate and target.` }),
      button("Council…", () => send("council", { id: t.id }), "Convene a checkpoint, read the full council record, or decide after the round limit")) : null,
    run && run.children.length ? el("div", { className: "muted", textContent: `${run.running} running · ${run.needsYou} needs you · ${run.done} done · ${run.points ?? "?"} pp` }) : null,
    kids.length ? el("ul", { className: "srows" }, ...kids.map((c) => summaryRow(summaryOf(c), { narrow: true }))) : null,
  ];
}
function formatRunPolicy(policy) {
  if (!policy || typeof policy !== "object") return "default";
  const parts = [];
  if (Array.isArray(policy.allow)) parts.push(`allow ${policy.allow.length ? policy.allow.join(", ") : "task scope"}`);
  if (Array.isArray(policy.deny)) parts.push(`deny ${policy.deny.length ? policy.deny.join(", ") : "none"}`);
  if (typeof policy.noSync === "boolean") parts.push(`external sync ${policy.noSync ? "off" : "on"}`);
  for (const [key, label] of [["open", "max open"], ["total", "max total"], ["depth", "max depth"], ["followUps", "follow-ups"], ["points", "budget"], ["pointsFiveHour", "5-hour cap"]]) {
    if (typeof policy[key] === "number") parts.push(`${label}: ${policy[key]}`);
  }
  if (typeof policy.mayClaim === "number") parts.push(`coordinator claims: ${policy.mayClaim === 1 ? "allowed" : "off"}`);
  if (!parts.length) for (const [k, v] of Object.entries(policy)) if (v !== undefined && v !== null && v !== "") parts.push(`${k}: ${Array.isArray(v) ? v.join(", ") : String(v)}`);
  return parts.length ? parts.join(" · ") : "default";
}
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
  const openReport = run ? button("Open report", () => send("report", { id: t.id }), "The run report as a document: the final reply, each card's outcome and cost, and where the plan is") : null;
  const report = run && shows("runReport") ? withFeatureSettings("runReport", el("details", { className: "report" }, el("summary", { textContent: "Run report" }),
    el("div", { className: "readout", textContent: t.finalReply || "No report yet." }),
    ...run.children.map((c) => el("div", { className: "muted", textContent: `${c.title} · ${c.status} · ${c.points ?? "?"} pp` })), openReport), { keepDefaults: true }) : openReport;
  const detailParts = [timelineView(t), report];
  if (!shows("sessionDetails")) return detailParts;
  return [withFeatureSettings("sessionDetails", withToggle(el("details", {}, el("summary", { textContent: "Session details" }),
    el("div", { className: "muted meta", textContent: meta(t) }),
    t.controller ? el("div", { className: "muted", textContent: `Controller: external session ${t.controller.sessionId} (last request ${clock(t.controller.at)})` }) : null,
    t.runPolicy ? el("div", { className: "muted", textContent: `Run permissions: ${formatRunPolicy(t.runPolicy)}` }) : null,
    ...agentOptions, ...detailParts), detailOpen, t.id), { keepDefaults: true })];
}
function cardSection(key, h3, ...blocks) {
  const kids = blocks.filter(Boolean);
  return kids.length ? el("section", { className: "d-sec", data: { sec: key } }, h3, ...kids) : null;
}

function card(t, opts = {}) {
  const { brief = false, nohead = false, pager = null } = opts, live = renderLiveSet.has(t.id), column = columnOf(t);
  const sessionId = sessionShort(t), providerName = providerLabel(t), modelName = t.sessionModelLabel || providerName;
  const sessionName = modelName === providerName || modelName.startsWith(`${providerName} `) ? modelName : `${providerName} ${modelName}`;
  const title = nohead ? null : el("h2", { className: "d-title", textContent: t.title });
  if (!t.nativeSubagent) title?.addEventListener("click", (e) => { if (e.detail === 3) send("open", { id: t.id }); });
  const chips = cardChips(t), pinned = typeof isPinned === "function" && isPinned(t.id);
  const pinBtn = boardControlVisible("pinCards") ? withFeatureSettings("pinCards", Object.assign(iconButton(pinned ? "Unpin card" : "Pin card", "pin", () => togglePin(t.id)),
    { attr: undefined }), undefined) : null;
  if (pinBtn) { attrs(pinBtn, { "aria-pressed": String(pinned), "data-focus-key": `pin:${t.id}` }); if (pinned) pinBtn.classList.add("pinned"); }
  const treeInfo = typeof taskTreeInfo === "function" ? taskTreeInfo(t) : null;
  const parentLink = !nohead && treeInfo?.parentId ? treeOrigin(treeInfo, true) : null;
  const head = el("header", { className: "d-head" },
    nohead ? pinBtn && el("div", { className: "d-top" }, el("span", { className: "sp" }), pinBtn)
      : el("div", { className: "d-top" }, statusPill(column), ageSpan(t.updatedAt, live && column === "running" ? "live" : "full"), pinBtn, pager),
    parentLink,
    sessionId ? el("div", { className: "session-label", textContent: `${sessionName} Session ID: ${sessionId}` }) : null, title,
    el("div", { className: "d-meta" }, agentTag(t, "full"), chips.length ? el("div", { className: "chips" }, ...chips) : null));
  const progress = goalProgress(t, brief);
  const node = el("div", { className: "card d", data: { task: t.id, status: column, provider: t.provider || "claude", ...(treeInfo?.rootId ? { treeRoot: treeInfo.rootId, ...(treeInfo.tone >= 0 ? { treeTone: String(treeInfo.tone) } : {}) } : {}) }, attr: { "data-vscode-context": cardContext(t) } },
    head, brief ? null : progress, statusLineEl(statusLine(t), brief ? progress : null));
  if (t.nativeSubagent) { node.append(subagentActivity(t.nativeSubagent, t.status === "running")); return node; }
  const { main, rest, stop } = cardActions(t, true), mlOn = state.metaLord?.config?.enabled;
  const mlMuteBtn = mlOn && t.status !== "done" ? withFeatureSettings("metaLord", button(t.metaLordMuted ? "Unmute Meta Lord" : "Mute Meta Lord",
    () => send("metaLordMuteCard", { id: t.id, muted: !t.metaLordMuted }), t.metaLordMuted ? "Let Meta Lord watch this card again" : "Stop Meta Lord from acting on this card", "b-sec")) : null;
  const mlReviewBtn = mlOn && !state.metaLord.config.paused && !t.cancelled && ["review", "needs-input"].includes(t.status) && !["muted", "awaiting-delivery"].includes(mlCoverageOf(t))
    ? withFeatureSettings("metaLord", button("Review again", () => send("metaLordResetCard", { id: t.id }), "Have Meta Lord look at this card's last reply again", "b-sec")) : null;
  const acts = actionRow(main, [...rest, ...[mlReviewBtn, mlMuteBtn].filter(Boolean)], stop);
  for (const b of acts.querySelectorAll("button")) b.dataset.focusKey = `act:${t.id}:${b.getAttribute("aria-label") || b.textContent}`;
  const showTerminal = cardShowsTerminal(t);
  if (showTerminal && activeVisibleCards) activeVisibleCards.add(t.id);
  const prompts = promptsOf(t);
  const promptsSec = withFeatureSettings("prompts", cardSection("prompts", el("h3", { textContent: "Prompts" }), promptListView(t, prompts)), { keepDefaults: true });
  const activitySec = withFeatureSettings("activity", cardSection("activity", el("h3", { textContent: "Activity" }), activityView(t)), { keepDefaults: true });
  const detailsSec = cardSection("details", el("h3", { textContent: "Details" }), ...detailsBlocks(t, live));
  node.append(acts, el("div", { className: "d-body" },
    cardSection("now", el("h3", { textContent: "Now" }), ...nowBlocks(t)),
    cardSection("plan", el("h3", { textContent: "Plan" }), planRowView(t), planFirstView(t), t.workflow ? stepView(t) : null),
    withFeatureSettings("orchestrator", cardSection("run", el("h3", { textContent: "Cards in this run" }), ...runBlocks(t)), { keepDefaults: true }),
    cardSection("reply", el("h3", { textContent: "Latest reply" }), replyView(t, prompts)),
    withFeatureSettings("cardTerminal", cardSection("terminal", null, showTerminal ? cardTerminals?.view(t) : null), { keepDefaults: true }),
    withFeatureSettings("checkFailure", cardSection("completion", el("h3", { textContent: "Checks" }), completionView(t)), { keepDefaults: true }),
    withFeatureSettings("createPr", cardSection("pr", el("h3", { textContent: "Pull Request" }), typeof prCardSection === "function" ? prCardSection(t) : null), { keepDefaults: true }),
    cardSection("review", el("h3", { textContent: "Review" }), mlCardDecision(t), reviewEvidenceView(t, live), selfFinishView(t)),
    withFeatureSettings("subagents", cardSection("agents", el("h3", { textContent: "Agents" }), agentsView(t, live)), { keepDefaults: true }),
    brief ? null : promptsSec,
    withFeatureSettings("cardUsage", cardSection("usage", el("h3", { textContent: "Usage" }), costView(t)), { keepDefaults: true }),
    brief ? null : activitySec, brief ? null : detailsSec,
    brief && (promptsSec || activitySec || detailsSec) ? withToggle(el("details", { className: "more" },
      el("summary", {}, icon("right"), el("span", { textContent: "Prompt and details" })), el("div", { className: "d-body" }, promptsSec, activitySec, detailsSec)), briefOpen, t.id) : null));
  return node;
}

let replySelBar = null, replySelPayload = null;
function hideReplySelBar() { replySelPayload = null; if (replySelBar) replySelBar.hidden = true; }
function syncReplySelectionAction() {
  if (!replySelBar || typeof document === "undefined") return;
  if (document.activeElement?.matches?.("textarea:not([readonly]), input:not([readonly]), [contenteditable]:not([contenteditable=false])")) { hideReplySelBar(); return; }
  const sel = document.getSelection?.();
  if (!sel || sel.isCollapsed || !sel.rangeCount) { hideReplySelBar(); return; }
  const trimmed = sel.toString().trim();
  if (trimmed.length < 3) { hideReplySelBar(); return; }
  const anchorEl = sel.anchorNode?.nodeType === 1 ? sel.anchorNode : sel.anchorNode?.parentElement;
  if (!anchorEl || anchorEl.closest?.(".xterm, .sel-action")) { hideReplySelBar(); return; }
  const cardEl = anchorEl.closest?.(".card[data-task]"), sourceRegion = anchorEl.closest?.(".reply, .readout, .prompt");
  if (!cardEl || !sourceRegion || !cardEl.contains(sourceRegion) || !cardEl.dataset.task) { hideReplySelBar(); return; }
  replySelPayload = { taskId: cardEl.dataset.task, text: trimmed };
  replySelBar.hidden = false;
  try {
    const rect = sel.getRangeAt(0).getBoundingClientRect();
    if (rect && (rect.width > 0 || rect.height > 0)) {
      const s = typeof uiScale === "function" ? uiScale() : 1;
      const vw = (window.innerWidth || 400) / s, vh = (window.innerHeight || 400) / s;
      const rLeft = rect.left / s, rTop = rect.top / s, rBottom = rect.bottom / s;
      const left = Math.max(8, Math.min(vw - 196, rLeft));
      const top = rBottom + 36 <= vh ? rBottom + 6 : Math.max(8, rTop - 34);
      Object.assign(replySelBar.style, { left: `${Math.round(left)}px`, top: `${Math.round(top)}px`, right: "", bottom: "" });
      return;
    }
  } catch {}
  Object.assign(replySelBar.style, { left: "", top: "", right: "12px", bottom: "12px" });
}
if (typeof document !== "undefined" && document.body) {
  replySelBar = el("div", { className: "sel-action", hidden: true },
    button("New card from selection", () => {
      const payload = replySelPayload; hideReplySelBar(); document.getSelection?.()?.removeAllRanges?.();
      if (payload && typeof newCardFromSelection === "function") newCardFromSelection(payload.taskId, payload.text);
    }, "Open New task prefilled with the selected text and source card context", "b-sec"));
  replySelBar.addEventListener("pointerdown", (e) => { e.preventDefault(); e.stopPropagation(); });
  document.body.append(replySelBar);
  document.addEventListener("selectionchange", syncReplySelectionAction);
  window.addEventListener("pointerup", () => setTimeout(syncReplySelectionAction, 0), true);
  window.addEventListener("keyup", () => setTimeout(syncReplySelectionAction, 0), true);
  window.addEventListener("keydown", (e) => { if (e.key === "Escape") hideReplySelBar(); }, true);
}
