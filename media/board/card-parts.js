// Entomatical board, card parts: runs, completion, review, timeline, rules, and the per-draw lookups. Loaded after card.js.
// The Done column's footer (F75): runs Archive run moved to .entomatical/archive, by title and date, each with its report and Restore.
function archivedRuns() {
  const runs = state.archived || [];
  if (!runs.length) return null;
  return el("details", { className: "archived" }, el("summary", { textContent: `Archived runs (${runs.length})` }),
    ...runs.map((r) => el("div", { className: "row" },
      el("span", { className: "muted", textContent: [r.title, formatHostDate(r.archivedAt, state, "toLocaleDateString"), r.cards + " cards"].join(" · ") }),
      button("Open report", () => send("archivedReport", { key: r.key }), "The run report as a document: the final reply, each card's outcome and cost, and where the plan is"),
      button("Export", () => send("exportRun", { key: r.key }), "The run's export as JSON: exact specification, settings, profile, harness, source and review identities, retained evidence with its gaps, and sessions and usage points by role; secrets redacted"),
      button("Restore", () => send("restoreRun", { key: r.key }), "Put this run's cards back on the board, in Done"))));
}
// A run's children sit under the master's run row unless they need attention or a plan step is held.
const runOpen = new Set(); // masters whose children are shown; no longer read, since the full card always lists them (forgetDeleted prunes it)
const approvalDrafts = new Map(); // card id -> what the user typed or ticked in its plan-approval row, by control aria-label
const openWhy = new Set(); // "<card id> <profile ref>" of the blocked-profile reasons open in a plan-approval row
// Under a Done run only its Done cards stay folded in the run row; an unfinished one goes back to its own column, where it can be
// seen and closed (25 November 2026: three Review cards were out of sight under Done plans).
const hiddenInRun = (c, m) => c.status !== "needs-input" && !c.interrupted && !c.held && !c.asked && (m?.status !== "done" || c.status === "done");
function hiddenChildren() {
  const ids = new Set();
  for (const m of state.tasks || []) if (m.run) for (const c of m.run.children) if (hiddenInRun(c, m)) ids.add(c.id);
  return ids;
}
// A master's folded run children, newest first: the rows of its full card's run section and the list on its summary.
function foldedKids(t) {
  if (!t.run) return [];
  return t.run.children.filter((c) => hiddenInRun(c, t)).map((c) => renderTasksById.get(c.id)).filter(Boolean)
    .sort((a, b) => parseTs(b.updatedAt) - parseTs(a.updatedAt));
}

// A card whose own turn ended (status review) while cards under it still work stays in Running (F75): how many are still active
// under it, or 0 when it belongs in Review. Display only; the stored status is untouched. A running card under it counts for every
// card (the user, 28 November 2026: nothing sits in Review while it or a card under it still works). The ones waiting for input and
// the queued ones not blocked count too for an orchestrator or plan card, unless it asks the user something, is interrupted or has
// declared ready. Cancelled and discarded cards do not count.
function waitingOnCards(t, childrenByParent) {
  if (t.status !== "review") return 0;
  const run = (t.orchestrator || t.planRun) && !t.asks && !t.interrupted && !t.deliveryReady;
  let n = 0;
  const seen = new Set([t.id]);
  const visit = (id) => {
    const kids = childrenByParent.get(id);
    if (!kids) return;
    for (const c of kids) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      if (!c.cancelled && !c.discarded && (c.status === "running" || (run && (c.status === "needs-input" || (c.status === "queued" && !c.blocked))))) n++;
      visit(c.id);
    }
  };
  visit(t.id);
  return n;
}
let waitingOn = new Map(); // task id -> waitingOnCards, worked out once per draw
// A card whose last reply asked the user something (F79). It is drawn in Needs you (the user, 8 December 2026: "anytime you detect that a
// card has asked me something, it needs to move into the ... needs you column"). Display only: its stored status stays review.
const asksYou = (t) => !!t.asks && t.status === "review";
// Plan first (F78): the state of the planner's run on a card that was added and not started (t.planHelp, src/plan-helper.ts):
// running, questions, written, failed or cancelled; "" on any other card. Display only, as asksYou: the stored status stays queued.
const planningOf = (t) => (t.planHelp && t.status === "queued" && !t.sessionId ? t.planHelp.state : "");
// Its planner asked the user something, or its plan waits for his Run: both are his move, so the card is drawn in Needs you.
const planNeedsYou = (t) => planningOf(t) === "questions" || (planningOf(t) === "written" && !!t.planReady);
// The column a card is drawn in: Needs you when its reply or its planner asked or its plan is ready to run, Running while cards
// under it or its planner work, else its status. Its stripe and its dot go by this too.
const columnOf = (t) => (asksYou(t) || planNeedsYou(t) ? "needs-input" : waitingOn.get(t.id) || planningOf(t) === "running" ? "running" : t.status);
// A card whose turn is over: in Review, or in Needs you because its reply asked. Review's actions and evidence go by this (Focus,
// Create PR, the review evidence), so a card that asked keeps them.
const turnEnded = (t) => asksYou(t) || columnOf(t) === "review";

// Quiet (F80): no observed session or subagent activity for 10 minutes; orange from 20.
// Not for found sessions (the host sends no lastEventAt for them). The minute timer below redraws it as the minutes go by.
let QUIET_FROM = 10, QUIET_LATE = 20; // F178: entomatical.cards.quietAfterMinutes and quietWarnMinutes (applyAppearance)
const quietMinutes = (t) => (t.status === "running" && !t.resuming && typeof t.lastEventAt === "number" ? Math.max(0, Math.floor((Date.now() - t.lastEventAt) / 60000)) : -1);
// Phase 3: a governed root says its leases and limits; a member says its run, profile, assignment and submission. Text, not colour.
function governedChip(t) {
  const v = t.governedView;
  if (!v) return null;
  if (v.isRoot) return el("span", { className: "chip", textContent: `Governed · ${v.active} of ${v.limit} active`,
    title: `Governed run: at most ${v.limit} sessions at once, ${v.directChildren} direct children per card, depth ${v.depth}. Children may use ${v.allowed.join(", ")}${v.defaultChild ? ` (default ${v.defaultChild})` : " (no default)"}. Only your Finish reaches the target, after the readiness check; delivery and finish self stay off.` });
  if (v.council) return el("span", { className: "chip", textContent: `Council member ${v.council.member} · ${v.council.checkpoint} round ${v.council.round}`,
    title: `Read-only review of one fixed council package for governed run ${v.root}. Its judgment counts only if its worktree stays unchanged; it opens no cards.` });
  return el("span", { className: v.missing || v.conflict ? "chip asks" : "chip", textContent: v.conflict ? `Governed · conflict in ${v.conflict.join(", ")}` : v.integrated ? `Governed · integrated ${v.integrated.slice(0, 7)}` : v.submitted ? `Governed · submitted ${v.submitted.slice(0, 7)}` : `Governed · ${v.root}`,
    title: `${v.missing ? `Governed run ${v.root} has no root on the board; this card is blocked. ` : `Card of governed run ${v.root}. `}Profile ${v.profile || "none"}${v.key ? `; assignment ${v.key}` : ""}${v.lease ? "; holds an execution lease" : ""}. Merge integrates its submitted commit into its opener's branch after the readiness check; it never reaches the target by itself.` });
}
function quietChip(t) {
  const m = quietMinutes(t);
  if (m < QUIET_FROM) return null;
  return el("span", { className: "chip quiet" + (m >= QUIET_LATE ? " late warn" : ""), textContent: `Quiet ${m} min`, title: "Minutes since the last observed session or subagent activity. A long tool call can be quiet while still running." });
}
// Seconds since the live line's event, as "12 s" or "3 min" (plain concatenation: not board text).
const secondsAgo = (ms) => { const s = Math.max(0, Math.round((Date.now() - ms) / 1000)); return s < 60 ? s + " s" : Math.round(s / 60) + " min"; };
// The card's last twenty events, one line each (F70): the drawer's timeline.
function timelineView(t) {
  if (!t.timeline?.length || !shows("timeline")) return null;
  return el("details", { className: "timeline" }, el("summary", { textContent: "Timeline" }), ...t.timeline.map((l) => el("div", { className: "muted", textContent: l.text })));
}

// A plan step (workflow.ts): "Ready", a dependency wait ("Needs accepted result of …"), a resource wait ("Waiting for external worker"), a policy
// blocker ("Awaiting resolution of …"), or its attempt. The outcome line is the step's, never the column's: Review or Done do not accept it.
function stepView(t) {
  const w = t.workflow, r = t.readiness || { state: "ready", text: "Ready" };
  const actions = [];
  if (w.scope && /scope review/.test(r.text)) actions.push(button("Approve scope", () => send("approveScope", { id: t.id }), "Remember the owner's authorization of exactly this scope, for one dispatch."));
  if (w.attempt) actions.push(button("Record result", () => send("closeStep", { id: t.id }), "Say how this step went: accepted, held, failed or cancelled. It frees what the step was holding. Only accepted lets the steps waiting for it start."));
  return el("div", { className: "step" },
    el("div", { className: "readiness " + r.state, textContent: r.text }),
    el("div", { className: "muted", textContent: `Outcome: ${w.outcome}${w.attempt ? ` · attempt ${w.attempt}` : ""}${w.receipt ? ` · receipt ${w.receipt}` : ""}${w.resources.length ? ` · holds ${w.resources.join(", ")}` : ""}` }),
    t.dependsOn?.length ? el("div", { className: "muted", textContent: `Depends on: ${t.dependsOn.map((id) => renderTasksById.get(id)?.title ?? id).join(" · ")}` }) : null,
    actions.length ? el("div", { className: "row" }, ...actions) : null);
}

// The task's acceptance checks rule, or null when its card has none.
function completionRule(t) {
  const c = t.completion;
  return !c?.commands?.length && !t.checks ? null : (c || { commands: [] });
}
// Fix it and Retry checks (or Run checks) for rule c, fresh on each call: the Checks section and a summary's main action use them.
function checksButtons(t, c) {
  const run = t.checks;
  // While running too: a check that never exits (a dev server, an open handle) would otherwise hold Finish, Merge and Discard for good.
  const finalChecks = t.governedView?.isRoot && c.commands?.length && t.worktree && !t.paused && !t.cancelled && t.status !== "done";
  const retry = run?.status === "error" || run?.status === "running" || finalChecks ? button(!run && finalChecks ? "Run checks" : "Retry checks", () => send("checksRetry", { id: t.id })) : null;
  if (retry) retry.className = "secondary";
  const fix = run?.status === "error" && run.failure ? button("Fix it", () => send("checksFix", { id: t.id }), "Send this failure to the task's session and ask it to fix the cause. The checks run again when its work comes back to Review.") : null;
  return { fix, retry };
}
// The task's deterministic acceptance checks and latest run result.
function completionView(t) {
  const c = completionRule(t), run = t.checks;
  if (!c) return null;
  const { fix, retry } = checksButtons(t, c);
  // A failed check names what failed and shows why (the lines naming the failure, then the end of its output), with Fix it.
  const f = run?.status === "error" ? run.failure : undefined;
  const readout = f && (f.lines.length || f.tail) && shows("checkFailure") ? el("details", { className: "check-failure" },
    el("summary", { textContent: "What failed" }),
    f.lines.length ? el("pre", { textContent: f.lines.join("\n") }) : null,
    f.tail ? el("div", { className: "muted", textContent: "End of its output" }) : null,
    f.tail ? el("pre", { textContent: f.tail }) : null) : null;
  return el("div", { className: "completion" },
    c.commands?.length ? el("div", { className: "muted", textContent: `Checks: ${c.commands.join(" · ")}` }) : null,
    run ? el("div", { className: run.status === "error" ? "error" : "muted", title: run.run ? `Logs: ${run.run}` : "",
      textContent: run.status === "running" ? "Acceptance checks running…" : run.status === "complete" ? "Acceptance checks passed." : run.error }) : null,
    readout, fix || retry ? el("div", { className: "row" }, fix, retry) : null);
}

// F103: an automatic finish that did not complete is in the error log; Show log opens the Entomatical Output channel.
const showLogButton = (t) => button("Show log", () => send("showErrorLog", { id: t.id }), "Open the Entomatical Output channel, where each Finish that did not complete is logged");
// An orchestrator's self-finish, while its request stands (the step it is on or stopped at), its error, or its report.
function selfFinishView(t) {
  const sf = t.selfFinish;
  if (!sf || !(sf.report || sf.error || t.finishAsked)) return null;
  return el("div", { className: "completion" },
    sf.step ? el("div", { className: "muted", role: "status", textContent: `Finishing: ${sf.step}` }) : null,
    sf.error ? el("div", { className: "error", role: "alert", textContent: sf.error }) : null,
    sf.report ? button("Open report", () => send("openReview", { id: t.id, kind: "report" })) : null,
    sf.error ? showLogButton(t) : null);
}

const detailOpen = new Set();
const profileOpen = new Set(); // cards whose blocked-profile chip is open
const briefOpen = new Set(); // cards whose "Prompt and details" fold is open where the card is drawn brief (Focus, narrow Table)
let activeVisibleCards = null; // populated during render() so cardTerminals.prune() disposes hidden/collapsed card terminals
let renderTasksById = new Map(), renderLiveSet = new Set(), renderOwnSet = new Set(), renderFirstTurnSet = new Set(), renderPanelFirstTurnSet = new Set();
