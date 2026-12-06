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
const hiddenInRun = (c, m) => c.status !== "needs-input" && !c.interrupted && !c.takenOver && !c.held && !c.asked && (m?.status !== "done" || c.status === "done");
function hiddenChildren() {
  const ids = new Set();
  for (const m of state.tasks) if (m.run) for (const c of m.run.children) if (hiddenInRun(c, m)) ids.add(c.id);
  return ids;
}
// A master's folded run children, newest first: the rows of its full card's run section and the list on its summary.
function foldedKids(t) {
  if (!t.run) return [];
  return t.run.children.filter((c) => hiddenInRun(c, t)).map((c) => renderTasksById.get(c.id)).filter(Boolean)
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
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
// The column a card is drawn in: Running while cards under it work, else its status. Its stripe and its dot go by this too.
const columnOf = (t) => (waitingOn.get(t.id) ? "running" : t.status);

// Quiet (F80): no observed session or subagent activity for 10 minutes; orange from 20.
// Not for found sessions (the host sends no lastEventAt for them). The minute timer below redraws it as the minutes go by.
const QUIET_FROM = 10, QUIET_LATE = 20;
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

// Plan "Redesign Done when", step 3: what each condition has as evidence, and who or what gave it (checks.ts conditionEvidence).
const EVIDENCE_WORDS = { pass: "Pass", fail: "Fail", stale: "Stale", running: "Running", "needs-evidence": "Needs evidence", confirmed: "Confirmed", met: "Met", "not-met": "Not met" };
const doneEditing = new Map(); // card id -> the Done when box being edited; survives redraws until Save or Cancel
// The box's text: one numbered condition per line, its check after it (done-review.ts editableDoneWhen); an older rule as it was written.
const editableDoneWhen = (c) => c.conditions?.length ? c.conditions.map((x, i) => `${i + 1}. ${x.text}${x.check ? ` [check: ${x.check}]` : ""}`).join("\n") : c.doneWhen || "";
function doneEditor(t) {
  const box = el("textarea", { rows: Math.min(12, (doneEditing.get(t.id) || "").split("\n").length + 2), value: doneEditing.get(t.id) || "", ariaLabel: "Done when" });
  box.oninput = () => doneEditing.set(t.id, box.value);
  const save = button("Save", () => { send("editDoneWhen", { id: t.id, text: box.value }); doneEditing.delete(t.id); render(); }, "Save this Done when on the card. Earlier results of a changed condition turn Stale; its checks run again when the work comes to Review.");
  const cancel = button("Cancel", () => { doneEditing.delete(t.id); render(); });
  cancel.className = "secondary";
  return el("label", { className: "done-edit" }, "Done when (one condition per line; add [check: name] to prove one with a check)", box, el("div", { className: "row" }, save, cancel));
}
function conditionItem(t, x, e) {
  const text = x.text, open = t.status !== "done";
  const kids = [el("span", { className: "condition", textContent: text, title: x.evidence ? `Evidence: ${x.evidence}` : "" })];
  if (e) {
    kids.push(" ", el("span", { className: `chip evidence ${e.state}`, textContent: EVIDENCE_WORDS[e.state] || e.state, title: e.detail }));
    kids.push(el("div", { className: "muted evidence-by", textContent: `${e.by ? `By ${e.by}` : "Not confirmed"}${e.at ? ` · ${clock(e.at)}` : ""}: ${e.detail}` }));
  }
  const row = [];
  if (e && Number.isInteger(e.log)) row.push(button("Log", () => send("openCheckLog", { id: t.id, index: e.log }), `The output of ${e.by} from the card's last check run`));
  if (open && e) {
    row.push(button("Confirm", () => send("confirmCondition", { id: t.id, text }), "Confirm this condition yourself: say what shows it is met. Saved with your name and the current commit; it turns Stale when the work changes. It never releases an automatic integration."));
    row.push(button("Attach", () => send("attachEvidence", { id: t.id, text }), "Confirm this condition with a file as its evidence (a screenshot, a log, a report)"));
    if (t.doneEvidence?.some((d) => d.text === text)) row.push(button("Clear", () => send("clearConfirmation", { id: t.id, text }), "Remove your confirmation of this condition"));
  }
  for (const b of row) b.className = "secondary small";
  if (row.length) kids.push(el("div", { className: "row" }, ...row));
  const li = el("li", {}, ...kids);
  li.dataset.evidence = e?.state || "";
  return li;
}

// The task's completion rule, or null when its card draws none (a root being configured gets an empty one).
function completionRule(t) {
  const configuringRoot = t.governedView?.isRoot || t.orchestrator && !t.orchestrator.root && t.plan && !t.approved;
  const c = t.completion || (configuringRoot ? { commands: [] } : undefined);
  return !c?.doneWhen && !c?.commands?.length && !(c && t.status !== "done") ? null : c;
}
// Fix it and Retry checks (or Run checks) for rule c, fresh on each call: the Done when section and a summary's main action use them.
function checksButtons(t, c) {
  const run = t.checks;
  // While running too: a check that never exits (a dev server, an open handle) would otherwise hold Finish, Merge and Discard for good.
  // Step 3: also when a condition's check result is Stale, missing, or only on uncommitted work (its detail says "Retry checks").
  const rerun = c?.commands?.length && run?.status !== "running" && (t.evidence || []).some((e) => e.check && (e.objective === "stale" || e.objective === "needs-evidence" || e.unclean));
  const finalChecks = t.governedView?.isRoot && c.commands?.length && t.worktree && !t.paused && !t.cancelled && t.status !== "done";
  const retry = run?.status === "error" || run?.status === "running" || rerun || finalChecks ? button(!run && finalChecks ? "Run checks" : "Retry checks", () => send("checksRetry", { id: t.id })) : null;
  if (retry) retry.className = "secondary";
  const fix = run?.status === "error" && run.failure ? button("Fix it", () => send("checksFix", { id: t.id }), "Send this failure to the task's session and ask it to fix the cause. The checks run again when its work comes back to Review.") : null;
  return { fix, retry };
}
// The task's completion rule and its latest acceptance-check run.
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
  // Step 3: each condition with its evidence (t.evidence, from the host); the conditions of an older one-line rule are Review's split.
  const ev = t.evidence || [];
  const items = c.conditions?.length ? c.conditions : ev.map((e) => ({ text: e.text, check: e.check || "" }));
  const editing = doneEditing.has(t.id);
  const edit = t.status !== "done" && !editing ? button("Edit", () => { doneEditing.set(t.id, editableDoneWhen(c)); render(); }, "Change this card's Done when. Put [check: name] after a condition to prove it with a check from workflows/checks.json. Results for a changed condition turn Stale.") : null;
  if (edit) edit.className = "secondary small";
  return el("div", { className: "completion" },
    editing ? doneEditor(t) : items.length ? el("div", { className: "done-when", title: c.goal || "" }, el("div", { className: "row" }, "Done when:", edit),
      el("ol", {}, ...items.map((x, i) => conditionItem(t, x, ev[i]))))
      : c.doneWhen ? el("div", { title: c.goal || "" }, `Done when: ${c.doneWhen}`, edit) : edit ? el("div", { className: "row" }, "No Done when.", edit) : null,
    c.writer ? el("div", { className: "muted", textContent: `Done when written by ${c.writer}${c.effort ? ` · ${c.effort} effort` : ""}.` }) : null,
    (c.haiku || c.opus) && shows("ruleComparison") ? rulesPanel(t) : null,
    c.commands?.length ? el("div", { className: "muted", textContent: `Checks: ${c.commands.join(" · ")}` }) : null,
    run ? el("div", { className: run.status === "error" ? "error" : "muted", title: run.run ? `Logs: ${run.run}` : "",
      textContent: run.status === "running" ? "Acceptance checks running…" : run.status === "complete" ? "Acceptance checks passed." : run.error }) : null,
    readout, fix || retry ? el("div", { className: "row" }, fix, retry) : null);
}

// F97: a running review, its error, or the last verdict with the findings, the prompt for the session and the reviewer's questions.
const reviewOpen = new Map(); // card -> review panel opened or closed by hand; survives redraws. Untouched, a Not done or Unsure opens itself.
const reviewAnswers = new Map(); // review receipt -> typed answers to its questions: a newer review's questions start from its own suggestions
const readOnlyBox = (text, label) => el("textarea", { readOnly: true, rows: Math.min(24, text.split("\n").length + 2), value: text, ariaLabel: label });
// F97 section 9: an orchestrator's self-finish, while its request stands (the step it is on or stopped at), its error, or its report.
function doneReviewView(t) {
  const sf = t.selfFinish, panel = reviewPanel(t);
  if (!sf || !(sf.report || sf.error || t.finishAsked)) return panel;
  return el("div", {}, el("div", { className: "completion" },
    sf.step ? el("div", { className: "muted", role: "status", textContent: `Finishing: ${sf.step}` }) : null,
    sf.error ? el("div", { className: "error", role: "alert", textContent: sf.error }) : null,
    sf.report ? button("Open report", () => send("openReview", { id: t.id, kind: "report" })) : null,
    sf.error ? showLogButton(t) : null), panel);
}
// F103: a review or an automatic finish that did not complete is in the error log; Show log opens the Entomatical Output channel.
const showLogButton = (t) => button("Show log", () => send("showErrorLog", { id: t.id }), "Open the Entomatical Output channel, where each Review or Finish that did not complete is logged");
function reviewPanel(t) {
  const run = t.doneReviewRun, r = t.doneReview;
  if (run) {
    if (run.error) return el("div", { className: "completion" }, el("div", { className: "error", role: "alert", textContent: run.error }),
      button("Dismiss", () => send("dismissReview", { id: t.id })), showLogButton(t));
    return el("div", { className: "completion" },
      el("div", { className: "muted", role: "status", textContent: run.model ? `Reviewing… (${run.model} · ${run.effort} effort)` : "Reviewing… (the agent's default model)" }),
      el("div", { className: "row" }, showProgress(run.requestId), button("Cancel review", () => send("cancelReview", { id: t.id }))));
  }
  if (!r) return null;
  const accept = r.verdict === "not-done" && !r.sent ? button("Accept prompt", () => send("acceptReview", { id: t.id }), "Send this prompt to the card's session") : null;
  const openFindings = button("Open findings", () => send("openReview", { id: t.id, kind: "findings" }), "Open the review's findings, reasoning and prompt in an editor tab");
  // With its setting off (F130) the panel is not drawn: the verdict chip and these two buttons stay. An Unsure review's questions are
  // answered in the panel, so they need it on.
  if (!shows("review")) return el("div", { className: "completion" }, el("div", { className: "row" }, accept, openFindings));
  const word = r.verdict === "done" ? "Done" : r.verdict === "not-done" ? "Not done" : "Unsure";
  const kids = [el("summary", { textContent: `Review: ${word}` })];
  if (t.reviewFindings) kids.push(el("label", {}, "Review findings", readOnlyBox(t.reviewFindings, "Review findings")));
  if (r.verdict === "not-done" && r.prompt) kids.push(el("label", {}, "Prompt for the session", readOnlyBox(r.prompt, "Prompt for the session")));
  const row = [];
  if (accept) row.push(accept);
  if (r.sent === "copied") kids.push(el("div", { className: "muted", textContent: "On the clipboard: paste it into the session." }));
  else if (r.sent) kids.push(el("div", { className: "muted", textContent: "Sent to the session." }));
  if (r.verdict === "unsure" && r.questions?.length) {
    const saved = reviewAnswers.get(r.receipt) || [];
    const boxes = r.questions.map((q, i) => {
      const box = el("textarea", { rows: 2, value: saved[i] ?? q.suggested ?? "", ariaLabel: q.question });
      box.dataset.reviewAnswer = JSON.stringify([t.id, r.receipt, i]);
      box.oninput = () => { saved[i] = box.value; reviewAnswers.set(r.receipt, saved); };
      kids.push(el("label", {}, q.question, box)); return box;
    });
    // The host refuses a review of a card not in Review (canReview): the button waits, and the typed answers stay (reviewAnswers).
    const sendAnswers = button("Send answers", () => send("reviewWork", { id: t.id, answers: answerText(r, boxes) }), "The reviewer reviews this card again with your answers");
    sendAnswers.disabled = !!t.reviewBlocked;
    row.push(sendAnswers);
    if (t.reviewBlocked) kids.push(el("div", { className: "muted", textContent: `Send answers is off: ${t.reviewBlocked} Your answers are kept.` }));
  }
  row.push(openFindings);
  kids.push(el("div", { className: "row" }, ...row));
  return el("div", { className: "completion" }, el("details", { className: "rules", open: reviewOpen.get(t.id) ?? r.verdict !== "done", ontoggle(e) { reviewOpen.set(t.id, e.target.open); } }, ...kids));
}

// Historical comparisons remain readable on cards created before single-model completion rules.
const rulesOpen = new Set(); // cards whose panel is open; survives redraws
const yesNo = (b) => (b ? "yes" : "no");
function rulesText(c) {
  const rule = (name, r) => !r ? `${name}: no rule.` : r.error ? `${name} could not write a rule: ${r.error}`
    : [`${name} (${r.model}):`, `Goal: ${r.goal}`, `Done when: ${r.doneWhen}`, `Checks: ${r.commands.length ? r.commands.join(" · ") : "none"}`].join("\n");
  const j = c.judgment, rv = c.review;
  const before = !j ? "" : j.error ? `Fable could not compare the rules: ${j.error}` : [`Fable before the start (${j.model}): used ${j.pick === "opus" ? "Opus" : "Haiku"}'s rule. Haiku good enough: ${yesNo(j.haikuGoodEnough)}.`, j.verdict].join("\n");
  const after = !rv ? "Fable at Review: not yet. It judges once the work reaches Review and its checks have run."
    : rv.error ? `Fable could not review the rules: ${rv.error}` : [`Fable at Review (${rv.model}): Haiku good enough: ${yesNo(rv.haikuGoodEnough)}.`, rv.checks, rv.verdict].join("\n");
  return [rule("Haiku", c.haiku), rule("Opus", c.opus), before, after].filter(Boolean).join("\n\n");
}
function rulesPanel(t) {
  const text = rulesText(t.completion);
  return el("details", { className: "rules", open: rulesOpen.has(t.id), ontoggle(e) { if (e.target.open) rulesOpen.add(t.id); else rulesOpen.delete(t.id); } },
    el("summary", { textContent: "Previous completion-rule comparison" }),
    el("textarea", { readOnly: true, rows: Math.min(24, text.split("\n").length + 2), value: text, ariaLabel: "Completion rules and Fable's verdicts" }));
}

const detailOpen = new Set();
const profileOpen = new Set(); // cards whose blocked-profile chip is open
const briefOpen = new Set(); // cards whose "Prompt and details" fold is open where the card is drawn brief (Focus, narrow Table)
let activeVisibleCards = null; // populated during render() so cardTerminals.prune() disposes hidden/collapsed card terminals
let renderTasksById = new Map(), renderLiveSet = new Set(), renderOwnSet = new Set(), renderFirstTurnSet = new Set(), renderPanelFirstTurnSet = new Set();
