// Entomatical board, the new task composer: the form, refused drafts, the draft block, plan setup and composerBox, which the looks place. Loaded after helpers.js.
const errorBox = el("p");
const taskButton = Object.assign(button("Add task", addTask, "Ctrl+Enter"), { className: "primary b b-pri", disabled: true });
const addGroup = el("span", { className: "split add" }, taskButton, launchBox, openInBox);
const newRefinement = el("div", {}, refinementControls("new"));
const draftContextNote = el("p", { className: "cmp-warn", role: "alert", hidden: true });
const refusedCreateBox = el("div", { className: "cmp-refused", hidden: true });
function restoreCreate({ message, issue, compilation, refinement }) {
  pendingTitle = message.title;
  promptBox.value = message.prompt;
  parentId = issue === "parent" ? null : message.parentId;
  draftAccount = issue === "account" ? null : message.account || undefined;
  draftProfile = issue === "profile" ? null : message.profile ? { ref: message.profile, revision: message.profileRevision } : undefined;
  delete accountBox.dataset.names;
  for (const [box, value] of [[modelBox, message.model], [effortBox, message.effort], [permissionBox, message.permission]]) {
    box.dataset.want = value; delete box.dataset.choices;
  }
  orchestrator.box.checked = (message.mayOpen ?? message.orchestrator) === true;
  openInBox.value = message.openIn === "terminal" ? "terminal" : "panel";
  if (message.launchIn) launchBox.value = message.launchIn;
  planFirst.box.checked = message.planFirst;
  if (!cardTerminal.box.disabled) cardTerminal.box.checked = message.cardTerminal;
  if (compilation && !compilations.has("new")) compilations.set("new", compilation);
  if (refinement && !refinements.has("new")) refinements.set("new", refinement);
  grow(promptBox); render(); saveDrafts(); refreshRefinement("new");
}
function paintRefusedCreates() {
  if (!refusedCreates.size && refusedCreateBox.hidden) return;
  refusedCreateBox.hidden = !refusedCreates.size;
  const busy = !!selectedPlan || !!promptBox.value;
  refusedCreateBox.replaceChildren(
    ...(busy ? [el("p", { textContent: "Finish the current draft before restoring a refused draft." })] : []),
    ...[...refusedCreates].map(([id, entry]) => el("div", { className: "row" },
      Object.assign(button(`Restore refused draft: ${entry.message.prompt.split("\n")[0].slice(0, 80)}`, () => {
        if (selectedPlan || promptBox.value) return;
        refusedCreates.delete(id); restoreCreate(entry); promptBox.focus();
      }), { className: "b b-sec", disabled: busy }),
      Object.assign(button("Dismiss", () => {
        refusedCreates.delete(id); saveDrafts();
      }), { className: "b b-ghost" }))));
}
function syncDraftBlock() {
  const issues = [];
  if (parentId === null) issues.push("The saved parent is unavailable. Choose a parent with Subtask on a card, or select Use no parent.");
  if (draftAccount === null) issues.push("The saved account is unavailable. Choose an account for this draft.");
  if (draftProfile === null) issues.push("The saved capability profile is unavailable or changed. Choose a capability profile for this draft.");
  const now = Date.now();
  const acctLim = accountBox.value && typeof accountLimit === "function" ? accountLimit(state, accountBox.value, now) : undefined;
  const modLim = !acctLim && accountBox.value && modelBox.value && typeof modelLimit === "function" ? modelLimit(state, accountBox.value, modelBox.value, modelBox.selectedOptions?.[0]?.textContent || "", now) : undefined;
  const message = issues.join(" ");
  if (draftContextNote.textContent !== message) draftContextNote.textContent = message;
  draftContextNote.hidden = !message;
  const limitBlocked = !!(acctLim || modLim);
  taskButton.disabled = !snapshotReady || !!message || limitBlocked;
  taskButton.title = acctLim && typeof limitOptionText === "function"
    ? limitOptionText(accountBox.value, acctLim, state, now)
    : modLim && typeof limitModelOptionText === "function"
    ? limitModelOptionText(modelBox.value, modLim, state, now)
    : "Ctrl+Enter";
}
const planSetup = window.createPlanSetup?.({ send, onCancel: () => { send("cancelPlan"); leavePlan(); } });
function leavePlan() {
  if (!selectedPlan) return;
  const previous = selectedPlan; selectedPlan = undefined;
  promptBox.value = previous.draft;
  if (draftAccount !== null && [...accountBox.options].some((o) => o.value === previous.account)) accountBox.value = draftAccount || previous.account;
  for (const [box, value] of [[modelBox, previous.model], [effortBox, previous.effort], [permissionBox, previous.permission]]) { box.dataset.want = value || ""; box.dataset.choices = ""; }
  orchestrator.box.checked = previous.orchestrator; planFirst.box.checked = previous.planFirst;
  cardTerminal.box.disabled = false; cardTerminal.box.checked = previous.cardTerminal;
  profileBox.dataset.want = previous.profile || ""; profileBox.dataset.choices = "";
  if (planSetup) { planSetup.clear(); delete planSetup.element.dataset.choices; }
  taskForm.hidden = false;
  orchestrator.label.hidden = state.orchestratorEnabled === false;
  syncChoices(); syncProfiles(); syncComposerText(); grow(promptBox); saveDrafts(); promptBox.focus();
}
/** A control with an optional visible label tied by id (form.js gives each menu its id), and anything shown under it. */
const field = (text, control, ...more) => el("div", { className: "fld" }, text ? el("label", { htmlFor: control.id, textContent: text }) : null, control, ...more);
// The prompt row (F101): two separate buttons, in the tools row under the prompt box.
const promptRow = el("div", { className: "row prompt-row" },
  button("Run a plan…", () => send("runPlan"), "Pick a plan file from workflows/ and run its steps in order. It shows the steps first; nothing starts until you press Run."),
  button("Load handoff", () => send("loadHandoff"), "Pick a handoff doc from docs/handoffs/ and put its text in the prompt box. Nothing starts."));
for (const b of promptRow.children) b.prepend(icon("file"));
// FR-06: short reusable task-type templates that prefill the draft without starting anything.
const TASK_TEMPLATES = [
  ["Bug fix", ["Fix bug:", "", "Observed:", "Expected:", "Verification:"].join("\n")],
  ["Code review", ["Review changes for correctness and regressions:", "", "Scope:", "Checks:"].join("\n")],
  ["Refactor", ["Refactor while preserving behavior:", "", "Target files:", "Verification:"].join("\n")],
  ["Test coverage", ["Add focused tests covering:", "", "Cases:", "Command:"].join("\n")],
];
function applyTaskTemplate(text) {
  const cur = promptBox.value.trim();
  const isUntouched = !cur || TASK_TEMPLATES.some(([, body]) => body.trim() === cur);
  promptBox.value = isUntouched ? text : `${text}\n\n${promptBox.value}`;
  grow(promptBox);
  syncComposerText();
  saveDrafts();
  promptBox.focus();
}
const templateRow = el("div", { className: "cmp-tpl", role: "group", ariaLabel: "Templates" },
  el("span", { textContent: "Templates" }),
  ...TASK_TEMPLATES.map(([name, body]) => button(name, () => applyTaskTemplate(body), `Prefill a short ${name} prompt scaffold without starting anything`)));
// FR-20: non-blocking headroom hint under the Account select (never blocks Add task or switches accounts).
const accountHeadroomHint = el("span", { className: "muted cmp-headroom", hidden: true });
// FR-26 D2: one-line note under Account / Model when a saved pick is at a usage limit.
const accountLimitNote = el("span", { className: "muted cmp-limit-note warn", role: "status", hidden: true });
const modelLimitNote = el("span", { className: "muted cmp-limit-note warn", role: "status", hidden: true });
function syncAccountHeadroom() {
  if (typeof accountHeadroomFor !== "function") { accountHeadroomHint.hidden = true; return; }
  const info = accountHeadroomFor(accountBox.value);
  if (!info || !info.text) { accountHeadroomHint.hidden = true; return; }
  accountHeadroomHint.textContent = `Headroom: ${info.text}`;
  accountHeadroomHint.classList.toggle("warn", !!info.high);
  accountHeadroomHint.hidden = false;
}
accountBox.addEventListener("change", () => {
  syncAccountHeadroom();
  syncDraftBlock();
  if (!accountBox.dataset.limitFallback || accountBox.value !== accountBox.dataset.limitFallback) {
    accountLimitNote.textContent = "";
    accountLimitNote.hidden = true;
    delete accountBox.dataset.limitFallback;
    delete accountBox.dataset.limitSavedWant;
  }
});
// The context source's field keeps the asana-bar class its tests find it by.
const accountField = field("", accountBox, accountLimitNote, accountHeadroomHint);
const linkField = field("", asanaBox, obsidianBox, contextSourceBox);
linkField.classList.add("asana-bar");
function syncAccountColor() {
  if (!accountBox.value) { delete accountField.dataset.provider; return; }
  accountField.dataset.provider = providerOf(accountBox.value);
}
// The Workflow box (Import plan, Run ready preparation, Run authorized ready steps, the lanes) was retired on 6 November 2026
// (the user): Run a plan… is the one way to run a plan. Cards imported before keep Approve scope and Record result on the card.
// The form's nodes are the ones built at load: they are arranged here once, and render only refills them in place.
const taskForm = el("section", { className: "form cmp" }, subtaskOf,
  el("div", { className: "cmp-box" }, el("label", { className: "vh", htmlFor: promptBox.id, textContent: "Task prompt" }), withMic(promptBox),
    el("div", { className: "cmp-tools" }, el("span", { textContent: "Start from" }), promptRow),
    templateRow),
  el("div", { className: "cmp-grid" }, accountField, field("", modelBox, modelLimitNote), field("", effortBox),
    field("", permissionBox, permissionHint), field("Profile", profileBox), linkField),
  profileNote, profileLists, draftContextNote, refusedCreateBox,
  el("div", { className: "cmp-opts" }, titleSplit.wrap, planFirst.label, cardTerminal.label, orchestrator.label),
  el("div", { className: "cmp-help" }, newRefinement),
  planPromptView);
/** The composer's empty look (a dimmed Add row) follows the prompt's text. */
function syncComposerText() {
  taskForm.classList.toggle("has-text", !!promptBox.value.trim());
}
promptBox.addEventListener("input", syncComposerText);
// Built once and never appended here: each look's mount moves it into its own host (a popover, a pane, the dock or a sheet).
// The plan setup sits after the form and takes its place while a plan is loaded (taskForm.hidden).
const composerBox = el("div", { className: "cmp-wrap" },
  el("div", { className: "cmp-h" }, el("h3", { textContent: "New task" }), agentLegend(), iconButton("Close", "x", () => closeComposer())),
  taskForm, ...(planSetup ? [planSetup.element] : []));
syncPermissionHint();
syncAccountColor();
syncComposerText();
paintRefusedCreates();
