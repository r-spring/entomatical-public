// Entomatical board, card parts: runs, completion, review, timeline, rules, and per-draw lookups. Loaded after card.js.
function archivedRuns() {
  const runs = state.archived || [];
  if (!runs.length) return null;
  return withFeatureSettings("orchestrator", el("details", { className: "archived" }, el("summary", { textContent: `Archived runs (${runs.length})` }),
    ...runs.map((r) => el("div", { className: "row" },
      el("span", { className: "muted", textContent: [r.title, formatHostDate(r.archivedAt, state, "toLocaleDateString"), r.cards + " cards"].join(" · ") }),
      button("Open report", () => send("archivedReport", { key: r.key }), "The run report as a document: the final reply, each card's outcome and cost, and where the plan is"),
      button("Export", () => send("exportRun", { key: r.key }), "The run's export as JSON: exact specification, settings, profile, harness, source and review identities, retained evidence with its gaps, and sessions and usage points by role; secrets redacted"),
      button("Restore", () => send("restoreRun", { key: r.key }), "Put this run's cards back on the board, in Done")))), { keepDefaults: true });
}
const runOpen = new Set(), approvalDrafts = new Map(), openWhy = new Set();
const hiddenInRun = (c, m) => c.status !== "needs-input" && !c.interrupted && !c.held && !c.asked && (m?.status !== "done" || c.status === "done");
function hiddenChildren() {
  const ids = new Set();
  for (const m of state.tasks || []) if (m.run) for (const c of m.run.children) if (hiddenInRun(c, m)) ids.add(c.id);
  return ids;
}
function foldedKids(t) {
  return !t.run ? [] : t.run.children.filter((c) => hiddenInRun(c, t)).map((c) => renderTasksById.get(c.id)).filter(Boolean).sort((a, b) => parseTs(b.updatedAt) - parseTs(a.updatedAt));
}
function waitingOnCards(t, childrenByParent) {
  if (t.status !== "review") return 0;
  const run = (t.orchestrator || t.planRun) && !t.asks && !t.interrupted && !t.deliveryReady;
  let n = 0;
  const seen = new Set([t.id]), pending = [t.id];
  while (pending.length) {
    for (const c of childrenByParent.get(pending.pop()) || []) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      if (!c.cancelled && !c.discarded && (c.status === "running" || (run && (c.status === "needs-input" || (c.status === "queued" && !c.blocked))))) n++;
      pending.push(c.id);
    }
  }
  return n;
}
let waitingOn = new Map();
const asksYou = (t) => !!t.asks && t.status === "review";
const planningOf = (t) => (t.planHelp && t.status === "queued" && !t.sessionId ? t.planHelp.state : "");
const planNeedsYou = (t) => planningOf(t) === "questions" || (planningOf(t) === "written" && !!t.planReady);
const columnOf = (t) => (asksYou(t) || planNeedsYou(t) ? "needs-input" : waitingOn.get(t.id) || planningOf(t) === "running" ? "running" : t.status);
const turnEnded = (t) => asksYou(t) || columnOf(t) === "review";

let QUIET_FROM = 10, QUIET_LATE = 20;
const quietMinutes = (t) => (t.status === "running" && !t.resuming && typeof t.lastEventAt === "number" ? Math.max(0, Math.floor((Date.now() - t.lastEventAt) / 60000)) : -1);
function governedChip(t) {
  const v = t.governedView;
  if (!v) return null;
  if (v.isRoot) return chipEl(`Governed · ${v.active} of ${v.limit} active`, "", `Governed run: at most ${v.limit} sessions at once, ${v.directChildren} direct children per card, depth ${v.depth}. Children may use ${v.allowed.join(", ")}${v.defaultChild ? ` (default ${v.defaultChild})` : " (no default)"}. Only your Finish reaches the target, after the readiness check; delivery and finish self stay off.`);
  if (v.council) return chipEl(`Council member ${v.council.member} · ${v.council.checkpoint} round ${v.council.round}`, "", `Read-only review of one fixed council package for governed run ${v.root}. Its judgment counts only if its worktree stays unchanged; it opens no cards.`);
  return chipEl(v.conflict ? `Governed · conflict in ${v.conflict.join(", ")}` : v.integrated ? `Governed · integrated ${v.integrated.slice(0, 7)}` : v.submitted ? `Governed · submitted ${v.submitted.slice(0, 7)}` : `Governed · ${v.root}`,
    v.missing || v.conflict ? "asks" : "",
    `${v.missing ? `Governed run ${v.root} has no root on the board; this card is blocked. ` : `Card of governed run ${v.root}. `}Profile ${v.profile || "none"}${v.key ? `; assignment ${v.key}` : ""}${v.lease ? "; holds an execution lease" : ""}. Merge integrates its submitted commit into its opener's branch after the readiness check; it never reaches the target by itself.`);
}
function quietChip(t) {
  const m = quietMinutes(t);
  return m < QUIET_FROM ? null : withFeatureSettings("quiet", chipEl(`Quiet ${m} min`, m >= QUIET_LATE ? "quiet late warn" : "quiet", "Minutes since the last observed session or subagent activity. A long tool call can be quiet while still running."), { keepCard: true });
}
const secondsAgo = (ms) => { const s = Math.max(0, Math.round((Date.now() - ms) / 1000)); return s < 60 ? `${s} s` : `${Math.round(s / 60)} min`; };
function timelineView(t) {
  return t.timeline?.length && shows("timeline") ? withFeatureSettings("timeline", el("details", { className: "timeline" }, el("summary", { textContent: "Timeline" }), ...t.timeline.map((l) => el("div", { className: "muted", textContent: l.text }))), { keepDefaults: true }) : null;
}
function stepView(t) {
  const w = t.workflow, r = t.readiness || { state: "ready", text: "Ready" }, actions = [];
  if (w.scope && /scope review/.test(r.text)) actions.push(button("Approve scope", () => send("approveScope", { id: t.id }), "Remember the owner's authorization of exactly this scope, for one dispatch."));
  if (w.attempt) actions.push(button("Record result", () => send("closeStep", { id: t.id }), "Say how this step went: accepted, held, failed or cancelled. It frees what the step was holding. Only accepted lets the steps waiting for it start."));
  return el("div", { className: "step" }, el("div", { className: `readiness ${r.state}`, textContent: r.text }),
    el("div", { className: "muted", textContent: `Outcome: ${w.outcome}${w.attempt ? ` · attempt ${w.attempt}` : ""}${w.receipt ? ` · receipt ${w.receipt}` : ""}${w.resources.length ? ` · holds ${w.resources.join(", ")}` : ""}` }),
    t.dependsOn?.length ? el("div", { className: "muted", textContent: `Depends on: ${t.dependsOn.map((id) => renderTasksById.get(id)?.title ?? id).join(" · ")}` }) : null,
    actions.length ? el("div", { className: "row" }, ...actions) : null);
}
function completionRule(t) { const c = t.completion; return !c?.commands?.length && !t.checks ? null : (c || { commands: [] }); }
function checksButtons(t, c) {
  const run = t.checks, finalChecks = t.governedView?.isRoot && c.commands?.length && t.worktree && !t.paused && !t.cancelled && t.status !== "done";
  const retry = run?.status === "error" || run?.status === "running" || finalChecks ? Object.assign(button(!run && finalChecks ? "Run checks" : "Retry checks", () => send("checksRetry", { id: t.id })), { className: "secondary" }) : null;
  const fix = run?.status === "error" && run.failure ? button("Fix it", () => send("checksFix", { id: t.id }), "Send this failure to the task's session and ask it to fix the cause. The checks run again when its work comes back to Review.") : null;
  return { fix, retry };
}
function completionView(t) {
  const c = completionRule(t), run = t.checks;
  if (!c) return null;
  const { fix, retry } = checksButtons(t, c), f = run?.status === "error" ? run.failure : undefined;
  const readout = f && (f.lines.length || f.tail) && shows("checkFailure") ? el("details", { className: "check-failure" },
    el("summary", { textContent: "What failed" }), f.lines.length ? el("pre", { textContent: f.lines.join("\n") }) : null,
    f.tail ? el("div", { className: "muted", textContent: "End of its output" }) : null, f.tail ? el("pre", { textContent: f.tail }) : null) : null;
  return el("div", { className: "completion" },
    c.commands?.length ? el("div", { className: "muted", textContent: `Checks: ${c.commands.join(" · ")}` }) : null,
    run ? el("div", { className: run.status === "error" ? "error" : "muted", title: run.run ? `Logs: ${run.run}` : "",
      textContent: run.status === "running" ? "Acceptance checks running…" : run.status === "complete" ? "Acceptance checks passed." : run.error }) : null,
    readout, fix || retry ? el("div", { className: "row" }, fix, retry) : null);
}
const showLogButton = (t) => withFeatureSettings("errorLog", button("Show log", () => send("showErrorLog", { id: t.id }), "Open the Entomatical Output channel, where each Finish that did not complete is logged"));
function selfFinishView(t) {
  const sf = t.selfFinish;
  if (!sf || !(sf.report || sf.error || t.finishAsked)) return null;
  return withFeatureSettings("finish", el("div", { className: "completion" },
    sf.step ? el("div", { className: "muted", role: "status", textContent: `Finishing: ${sf.step}` }) : null,
    sf.error ? el("div", { className: "error", role: "alert", textContent: sf.error }) : null,
    sf.report ? button("Open report", () => send("openReview", { id: t.id, kind: "report" })) : null,
    sf.error ? showLogButton(t) : null), { keepDefaults: true });
}
const detailOpen = new Set(), profileOpen = new Set(), briefOpen = new Set();
let activeVisibleCards = null;
let renderTasksById = new Map(), renderLiveSet = new Set(), renderOwnSet = new Set(), renderFirstTurnSet = new Set(), renderPanelFirstTurnSet = new Set();
