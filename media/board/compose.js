// Entomatical board, the new task composer: the form, refused drafts, the draft block, plan setup and composerBox, which the looks place. Loaded after helpers.js.
const errorBox = el("p");
// F180, declared first because saveDrafts (drafts.js) calls paintPromptNote from the moment this file's functions exist:
// the prompt a button last put in the box (the board's builtPrompt message), with its parts and the draft it replaced, and its note.
let builtPrompt;
const promptNote = el("div", { className: "cmp-tpl cmp-built", role: "status", hidden: true });
const taskButton =Object.assign(button("Add task", addTask, "Ctrl+Enter"), { className: "primary b b-pri", disabled: true });
const addGroup = el("span", { className: "split add" }, taskButton, launchBox, openInBox);
const newRefinement = el("div", {}, refinementControls("new"));
const draftContextNote = el("p", { className: "cmp-warn", role: "alert", hidden: true });
const instructionSizeNote = el("div", { className: "cmp-inst-warn", role: "status", hidden: true });
const refusedCreateBox = el("div", { className: "cmp-refused", hidden: true });
function restoreCreate({ message, issue, refinement }) {
  pendingTitle = message.title;
  promptBox.value = message.prompt;
  parentId = issue === "parent" ? null : message.parentId;
  draftAccount = issue === "account" ? null : message.account || undefined;
  draftProfile = issue === "profile" ? null : message.profile ? { ref: message.profile, revision: message.profileRevision } : undefined;
  delete accountBox.dataset.names;
  for (const [box, value] of [
    [modelBox, message.model], [effortBox, message.effort], [permissionBox, message.permission],
    [asanaBox, message.asana || ""], [obsidianBox, message.obsidian || ""], [githubBox, message.githubIssue ? String(message.githubIssue) : ""],
    [agyPlannerBox, message.agyOrchestrator?.planner], [agyPlannerEffortBox, message.agyOrchestrator?.plannerEffort],
    [agyExecutorBox, message.agyOrchestrator?.executor], [agyExecutorEffortBox, message.agyOrchestrator?.executorEffort],
  ]) {
    box.dataset.want = value || ""; delete box.dataset.choices;
  }
  orchestrator.box.checked = (message.mayOpen ?? message.orchestrator) === true;
  openInBox.value = message.openIn === "terminal" ? "terminal" : "panel";
  if (message.launchIn) launchBox.value = message.launchIn;
  planFirst.box.checked = message.planFirst;
  if (cardTerminal.box.disabled) cardTerminal.box.dataset.was = String(!!message.cardTerminal);
  else cardTerminal.box.checked = !!message.cardTerminal;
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
function syncInstructionWarnings() {
  const list = Array.isArray(state.instructionWarnings) ? state.instructionWarnings : [];
  instructionSizeNote.hidden = !list.length;
  if (!list.length) {
    delete instructionSizeNote.dataset.key;
    if (instructionSizeNote.childNodes.length) instructionSizeNote.replaceChildren();
    return;
  }
  const key = list.map((w) => `${w.file}:${w.bytes}`).join("|");
  if (instructionSizeNote.dataset.key === key) return;
  instructionSizeNote.dataset.key = key;
  instructionSizeNote.replaceChildren(...list.map((w) =>
    el("span", {
      className: "chip warn",
      textContent: `Large ${w.file} (${Math.round(w.bytes / 1024)} KB)`,
      title: w.message,
    })
  ));
}
const planSetup = window.createPlanSetup?.({ send, onCancel: () => { send("cancelPlan"); leavePlan(); } });
function leavePlan() {
  if (!selectedPlan) return;
  const previous = selectedPlan; selectedPlan = undefined;
  promptBox.value = previous.draft;
  if (draftAccount !== null && [...accountBox.options].some((o) => o.value === previous.account)) accountBox.value = draftAccount || previous.account;
  for (const [box, value] of [[modelBox, previous.model], [effortBox, previous.effort], [permissionBox, previous.permission],
    [agyPlannerBox, previous.agyPlanner], [agyPlannerEffortBox, previous.agyPlannerEffort],
    [agyExecutorBox, previous.agyExecutor], [agyExecutorEffortBox, previous.agyExecutorEffort]]) { box.dataset.want = value || ""; box.dataset.choices = ""; }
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
// F180 (8 December 2026): four prompt buttons replace FR-06's fill-in templates (F170). A click sends the box's words to the
// board, which writes a full prompt from them and from what it can read in this workspace without a model (src/prompt-buttons.ts);
// with an empty box the board offers a pick list. The prompt lands in the box with Undo. Nothing starts.
// What the board only found by matching words (related cards, register sections, decisions, a backlog row) comes a few seconds later,
// after one small model call has said which of it bears on the request (the board's promptChecked message).
const PROMPT_BUTTONS = [
  ["fix", "Fix", "Write a bug-fix prompt from your words, the error log and related Done cards. With an empty box, pick a recent error. Nothing starts."],
  ["build", "Build", "Write a build prompt from your words, the backlog, recorded decisions and related Done cards. With an empty box, pick an open backlog row. Nothing starts."],
  ["review", "Review", "Write a read-only review prompt for a card's work. With an empty box, pick a card in Review or a recent Done card. Nothing starts."],
  ["investigate", "Investigate", "Write a read-only prompt that asks for an answer with its evidence. With an empty box, pick a recent error or a Done card. Nothing starts."],
];
/** A second button on a built prompt writes again from the same words or pick, and Undo still returns the first draft. */
function requestPrompt(kind) {
  const again = builtPrompt && promptBox.value.includes(builtPrompt.first);
  send("promptButton", { ...(again ? { kind, subject: builtPrompt.subject, previous: builtPrompt.previous } : { kind, draft: promptBox.value }), account: accountBox.value });
}
function setPromptText(text) {
  promptBox.value = text; grow(promptBox); syncComposerText(); saveDrafts();
}
/** A chip's ×: that part leaves the prompt, and the sentence above the parts leaves with the last of them. */
function dropPromptPart(part) {
  const b = builtPrompt;
  if (!b) return;
  b.parts = b.parts.filter((p) => p !== part);
  let text = promptBox.value.replace(part.text, "");
  if (!b.parts.length) text = text.replace(b.intro, "");
  setPromptText(text.replace(/\n{3,}/g, "\n\n").trim());
}
function undoBuiltPrompt() {
  const b = builtPrompt;
  if (!b) return;
  builtPrompt = undefined;
  setPromptText(b.previous || ""); promptBox.focus();
}
/** Under the Prompts row while the box still holds a built prompt: how long it took, what it was written from, and Undo. */
function paintPromptNote() {
  if (builtPrompt && !promptBox.value.includes(builtPrompt.first)) builtPrompt = undefined; // added, cleared or replaced
  const b = builtPrompt;
  const c = b && b.checked;
  const key = b ? [b.name, b.ms, b.checking ? "checking" : c ? `${c.by} ${c.ms} ${c.failed}` : "", ...b.parts.map((p) => p.label)].join("\n") : "";
  if (promptNote.dataset.key === key) return;
  promptNote.dataset.key = key; promptNote.hidden = !b;
  if (!b) { promptNote.replaceChildren(); return; }
  const time = (ms) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);
  const took = time(b.ms);
  // The check's line: while the model reads, then what it did. A failed check's reason is the line's tooltip.
  const check = b.checking ? el("span", { className: "cmp-checking", textContent: `${b.checking.by} is checking what else bears on it…` })
    : !c ? null
    : c.failed ? el("span", { className: "warn", title: c.failed, textContent: `${c.by} did not answer, so the parts found by words are unchecked.` })
    : el("span", { textContent: c.kept ? `Checked by ${c.by} in ${time(c.ms)}.` : `${c.by} found nothing else that bears on it (${time(c.ms)}).` });
  promptNote.replaceChildren(
    el("span", { textContent: b.parts.length ? `${b.name} prompt written in ${took} from your words and:` : check ? `${b.name} prompt written in ${took} from your words.` : `${b.name} prompt written in ${took} from your words. Nothing related was found here.` }),
    ...b.parts.map((part) => button(`${part.label} ×`, () => dropPromptPart(part), "Take this part out of the prompt")),
    ...(check ? [check] : []),
    button("Undo", undoBuiltPrompt, "Put back what was in the box before the prompt was written"));
}
/** The model's answer about what the words found: the parts it kept join the prompt at its end, if the box still holds that prompt. */
function applyPromptChecked(c) {
  paintPromptNote(); // forgets a prompt the box no longer holds
  const b = builtPrompt;
  if (!b || !b.checking || b.checking.token !== c.token) return;
  const parts = (Array.isArray(c.parts) ? c.parts : []).filter((p) => p && typeof p.text === "string" && typeof p.label === "string");
  b.checked = { by: b.checking.by, ms: Number(c.ms) || 0, failed: typeof c.failed === "string" ? c.failed : "", kept: parts.length };
  b.checking = undefined;
  if (parts.length) {
    const first = !b.parts.length; // then the background's sentence is not in the box yet
    b.parts.push(...parts);
    setPromptText([promptBox.value.trimEnd(), ...(first ? [b.intro] : []), ...parts.map((p) => p.text)].join("\n\n"));
  }
  paintPromptNote();
}
/** The board's answer to a prompt button: the prompt replaces the box's text. A plan being set up is left first, as Load handoff does. */
function applyBuiltPrompt(b) {
  openComposer();
  if (selectedPlan) { send("cancelPlan"); leavePlan(); }
  builtPrompt = { ...b, parts: Array.isArray(b.parts) ? [...b.parts] : [], ms: Number(b.ms) || 0 };
  setPromptText(b.text); promptBox.focus();
}
promptBox.addEventListener("input", paintPromptNote);
const promptButtonRow = el("div", { className: "cmp-tpl", role: "group", ariaLabel: "Prompts" },
  el("span", { textContent: "Prompts" }),
  ...PROMPT_BUTTONS.map(([kind, name, tip]) => button(name, () => requestPrompt(kind), tip)));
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
const agyOrchRow = el("div", { className: "cmp-orch", hidden: true },
  field("Planner", agyPlannerBox),
  field("Planner effort", agyPlannerEffortBox),
  field("Executor", agyExecutorBox),
  field("Executor effort", agyExecutorEffortBox));
const agyOrchNote = el("p", { className: "muted cmp-orch-note", hidden: true });
const taskForm = el("section", { className: "form cmp" }, subtaskOf,
  el("div", { className: "cmp-box" }, el("label", { className: "vh", htmlFor: promptBox.id, textContent: "Task prompt" }), withMic(promptBox),
    el("div", { className: "cmp-tools" }, el("span", { textContent: "Start from" }), promptRow),
    promptButtonRow, promptNote),
  el("div", { className: "cmp-grid" }, accountField, field("", modelBox, modelLimitNote), field("", effortBox),
    field("", permissionBox, permissionHint), field("Profile", profileBox), linkField),
  agyOrchRow, agyOrchNote,
  profileNote, profileLists, draftContextNote, instructionSizeNote, refusedCreateBox,
  el("div", { className: "cmp-opts" }, titleSplit.wrap, planSplit.wrap, cardTerminal.label, orchestrator.label),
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
syncChoices();
syncPermissionHint();
syncAccountColor();
syncComposerText();
syncInstructionWarnings();
paintRefusedCreates();
