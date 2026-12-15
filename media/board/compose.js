// Entomatical board, new task composer: form, refused drafts, draft block, plan setup, and composerBox. Loaded after helpers.js.
const errorBox = el("p");
let builtPrompt;
const promptNote = withFeatureSettings("promptButtons", el("div", { className: "cmp-tpl cmp-built", role: "status", hidden: true }), { keepDefaults: true });
const taskButton = withFeatureSettings("autoStart", Object.assign(button("Add task", addTask, "Ctrl+Enter", "b-pri"), { disabled: true }));
taskButton.classList.add("primary", "task-btn");
const addGroup = el("span", { className: "split add" }, taskButton, launchBox);
const newRefinement = el("div", {}, refinementControls("new"));
const draftContextNote = el("p", { className: "cmp-warn", role: "alert", hidden: true });
const instructionSizeNote = el("div", { className: "cmp-inst-warn", role: "status", hidden: true });
const dupWorkNote = el("div", { className: "cmp-dup", role: "status", hidden: true });
const refusedCreateBox = el("div", { className: "cmp-refused", hidden: true });
function restoreCreate({ message, issue, refinement }) {
  pendingTitle = message.title; promptBox.value = message.prompt;
  parentId = issue === "parent" ? null : message.parentId;
  draftAccount = issue === "account" ? null : message.account || undefined;
  draftProfile = issue === "profile" ? null : message.profile ? { ref: message.profile, revision: message.profileRevision } : undefined;
  delete accountBox.dataset.names;
  for (const [box, value] of [
    [modelBox, message.model], [effortBox, message.effort], [permissionBox, message.permission],
    [asanaBox, message.asana || ""], [obsidianBox, message.obsidian || ""], [githubBox, message.githubIssue ? String(message.githubIssue) : ""],
    [agyPlannerBox, message.agyOrchestrator?.planner], [agyPlannerEffortBox, message.agyOrchestrator?.plannerEffort],
    [agyExecutorBox, message.agyOrchestrator?.executor], [agyExecutorEffortBox, message.agyOrchestrator?.executorEffort],
  ]) { box.dataset.want = value || ""; delete box.dataset.choices; }
  if (typeof message.autoTitle === "boolean") autoTitle.box.checked = message.autoTitle;
  planFirst.box.checked = message.planFirst; goalMode.box.checked = !!message.goalMode; cardTerminal.box.checked = !!message.cardTerminal;
  if (refinement && !refinements.has("new")) refinements.set("new", refinement);
  grow(promptBox); render();
  if (message.launchIn && [...launchBox.options].some((o) => o.value === message.launchIn)) launchBox.value = message.launchIn;
  saveDrafts(); refreshRefinement("new");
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
      }, "", "b-sec"), { disabled: busy }),
      button("Dismiss", () => { refusedCreates.delete(id); saveDrafts(); }, "", "b-ghost"))));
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
  setText(draftContextNote, message); draftContextNote.hidden = !message;
  taskButton.disabled = !snapshotReady || !!message || !!(acctLim || modLim);
  taskButton.title = acctLim && typeof limitOptionText === "function" ? limitOptionText(accountBox.value, acctLim, state, now)
    : modLim && typeof limitModelOptionText === "function" ? limitModelOptionText(modelBox.value, modLim, state, now) : "Ctrl+Enter";
}
function syncInstructionWarnings() {
  const list = Array.isArray(state.instructionWarnings) ? state.instructionWarnings : [];
  instructionSizeNote.hidden = !list.length;
  if (!list.length) { delete instructionSizeNote.dataset.key; if (instructionSizeNote.childNodes.length) instructionSizeNote.replaceChildren(); return; }
  const key = list.map((w) => `${w.file}:${w.bytes}`).join("|");
  if (instructionSizeNote.dataset.key === key) return;
  instructionSizeNote.dataset.key = key;
  instructionSizeNote.replaceChildren(...list.map((w) => chipEl(`Large ${w.file} (${Math.round(w.bytes / 1024)} KB)`, "warn", w.message)));
}
const CMP_DUP_STOP = new Set(["about", "after", "before", "board", "build", "card", "cards", "change", "check", "checks", "create", "doing", "done", "each", "edit", "entomatical", "extension", "file", "files", "feature", "finish", "from", "have", "into", "investigate", "issue", "just", "keep", "list", "make", "more", "need", "needs", "next", "only", "open", "plan", "prompt", "really", "review", "running", "session", "should", "show", "some", "start", "stop", "task", "tasks", "test", "tests", "that", "their", "them", "then", "there", "these", "this", "through", "update", "using", "want", "when", "where", "which", "while", "with", "work", "working", "workspace", "write"]);
function dupSignals(text) {
  const s = String(text || ""), ids = new Set(), paths = new Set(), words = new Set();
  for (const m of s.matchAll(/\b(?:F\d{2,4}|FR-\d+|BUG-\d+|GAP-\d+|M-\d+|ISSUE-\d+)\b/gi)) ids.add(m[0].toUpperCase());
  for (const m of s.matchAll(/(?:`|\bid:\s*)([a-z0-9]+(?:-[a-z0-9]+)+)(?:`|\b)/g)) ids.add(m[1].toLowerCase());
  for (const m of s.matchAll(/(?:^|[\s(`"'[])((?:docs|src|media|workflows|tools|hook|test)\/[A-Za-z0-9._/-]+\.[A-Za-z0-9]+|[A-Za-z0-9._-]+\.plan\.json)/g)) paths.add(m[1].replace(/\\/g, "/").toLowerCase());
  for (const m of (s.split(/\r?\n/, 1)[0] || "").toLowerCase().matchAll(/\b[a-z0-9][a-z0-9_-]{3,}\b/g)) if (!CMP_DUP_STOP.has(m[0])) words.add(m[0]);
  return { ids, paths, words };
}
function findComposerDuplicates(draftText) {
  const d = dupSignals(draftText);
  if (!d.ids.size && !d.paths.size && d.words.size < 3) return [];
  const hits = [];
  for (const t of state.tasks || []) {
    if (!t || t.status === "done" || t.cancelled || t.discarded || t.nativeSubagent) continue;
    const c = dupSignals([t.title, String(t.prompt || "").split(/\r?\n/, 1)[0], t.planFile].filter(Boolean).join("\n")), reasons = [];
    let score = 0;
    const sharedIds = [...d.ids].filter((x) => c.ids.has(x));
    if (sharedIds.length) { reasons.push(sharedIds.slice(0, 3).join(", ")); score += 10 * sharedIds.length; }
    const sharedPaths = [...d.paths].filter((x) => c.paths.has(x));
    if (sharedPaths.length) { reasons.push(sharedPaths.slice(0, 2).join(", ")); score += 8 * sharedPaths.length; }
    const sharedWords = [...d.words].filter((x) => c.words.has(x)), minLen = Math.min(d.words.size, c.words.size);
    if (sharedWords.length >= 3 && minLen > 0 && sharedWords.length / minLen >= 0.5) { reasons.push(`terms: ${sharedWords.slice(0, 4).join(", ")}`); score += sharedWords.length; }
    if (score > 0) hits.push({ id: t.id, title: t.title || "(untitled)", statusLabel: STATUS_INFO[columnOf(t)]?.word || t.status, score, reasons });
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, 2);
}
let dupWorkTimer;
function syncDuplicateWarning() {
  const text = selectedPlan ? "" : promptBox.value.trim(), hits = text ? findComposerDuplicates(text) : [];
  dupWorkNote.hidden = !hits.length;
  if (!hits.length) { delete dupWorkNote.dataset.key; if (dupWorkNote.childNodes.length) dupWorkNote.replaceChildren(); return; }
  const key = hits.map((h) => `${h.id}:${h.statusLabel}:${h.reasons.join(",")}`).join("|");
  if (dupWorkNote.dataset.key === key) return;
  dupWorkNote.dataset.key = key;
  dupWorkNote.replaceChildren(...hits.map((hit) => el("div", { className: "cmp-dup-row" },
    chipEl("Possible duplicate", "warn"),
    el("span", { className: "cmp-dup-why", textContent: `Active card "${hit.title}" (${hit.statusLabel}) — ${hit.reasons.join(", ")}` }),
    button("Open card", () => { closeComposer(); openCard(hit.id, { focus: true }); }, "Open the matching active card", "b-sec"))));
}
const planSetup = window.createPlanSetup?.({ send, onCancel: () => { send("cancelPlan"); leavePlan(); } });
if (planSetup?.element) withFeatureSettings("runPlan", planSetup.element, { keepDefaults: true });
function leavePlan() {
  if (!selectedPlan) return;
  const previous = selectedPlan; selectedPlan = undefined;
  promptBox.value = previous.draft;
  if (draftAccount !== null && [...accountBox.options].some((o) => o.value === previous.account)) accountBox.value = draftAccount || previous.account;
  for (const [box, value] of [[modelBox, previous.model], [effortBox, previous.effort], [permissionBox, previous.permission],
    [agyPlannerBox, previous.agyPlanner], [agyPlannerEffortBox, previous.agyPlannerEffort], [agyExecutorBox, previous.agyExecutor], [agyExecutorEffortBox, previous.agyExecutorEffort]]) {
    box.dataset.want = value || ""; box.dataset.choices = "";
  }
  planFirst.box.checked = previous.planFirst; cardTerminal.box.checked = previous.cardTerminal;
  profileBox.dataset.want = previous.profile || ""; profileBox.dataset.choices = "";
  if (planSetup) { planSetup.clear(); delete planSetup.element.dataset.choices; }
  taskForm.hidden = false;
  syncChoices(); syncProfiles(); syncComposerText(); grow(promptBox); saveDrafts(); promptBox.focus();
}
const field = (text, control, ...more) => el("div", { className: "fld" }, text ? el("label", { htmlFor: control.id, textContent: text }) : null, control, ...more);
const promptRow = el("div", { className: "row prompt-row" },
  boardControl("runPlan", button("Run a plan…", () => send("runPlan"), "Pick a plan file from workflows/ and run its steps in order. It shows the steps first; nothing starts until you press Run.", "", "file")),
  boardControl("loadHandoff", button("Load handoff", () => send("loadHandoff"), "Pick a handoff doc from docs/handoffs/ and put its text in the prompt box. Nothing starts.", "", "file")));
const BUILTIN_PROMPT_BUTTONS = [
  ["review", "Review", "Read-only Ponytail Ultra review — hunts dead code, over-engineering, and bloat to delete."],
  ["compact", "Compact Code", "Compact and simplify code in small orchestrator-reviewed waves without changing behavior or edge cases."],
];
const builtinPromptTips = new Map(BUILTIN_PROMPT_BUTTONS.map(([id, , tip]) => [id, tip]));
let promptRequest;
const promptTemplateVisible = (id) => !state.promptTemplates || state.promptTemplates.some((t) => t.id === id && t.enabled);
function requestPrompt(kind) {
  paintPromptNote();
  const requestId = newRequestId();
  promptRequest = { kind, requestId, draft: promptBox.value };
  send("promptButton", { kind, requestId, account: accountBox.value, ...(builtPrompt ? { subject: builtPrompt.subject, previous: builtPrompt.previous } : { draft: promptBox.value }) });
}
function setPromptText(text) { promptBox.value = text; grow(promptBox); syncComposerText(); saveDrafts(); }

// The toolbar sits behind the composer in some looks. Offer the same action inside it.
let horizonRequest, horizonSave, horizonAttachment;
const horizonPrefix = "\n\n[Long Horizon v1]\n", horizonSuffix = "\n[/Long Horizon]";
function clearHorizonAttachment() { horizonAttachment = undefined; }
function activeHorizonAttachment(prompt) {
  if (!state.longHorizon || !horizonAttachment || typeof prompt !== "string") return undefined;
  const marker = prompt.lastIndexOf(horizonPrefix);
  if (marker < 0 || !prompt.endsWith(horizonSuffix)) { horizonAttachment = undefined; return undefined; }
  return horizonAttachment;
}
function finishHorizonSave(reply) {
  if (!horizonSave || horizonSave.requestId !== reply.requestId || horizonSave.kind !== reply.kind) return;
  const current = horizonSave;
  horizonSave = undefined;
  current.settle(reply.ok === true);
}
function requestHorizonCase() {
  if (!state.longHorizon || selectedPlan) return;
  if (!boardUi.compose) openComposer();
  const draft = promptBox.value;
  if (!draft.trim()) { promptBox.focus(); return; }
  const marker = draft.lastIndexOf(horizonPrefix);
  const attached = marker >= 0 && draft.endsWith(horizonSuffix);
  const original = attached ? draft.slice(0, marker) : draft;
  const requestId = newRequestId();
  horizonRequest = { requestId, draft, original, attached };
  send("longHorizon", { requestId, prompt: original });
}
// Recognize whole, unambiguous prompts only. Other drafts start with blank inputs.
function horizonLocalCheck(original, onSave) {
  const prompt = original.trim();
  const tick = /^Initial x=(-?\d+), v=(-?\d+)\. Each tick first adds (-?\d+) to v, then adds the new v to x\. Give x at ticks (\d+(?:,\d+)*)\.(?: step\(x,v\) returns \(x\+v\+\3,v\+\3\)\.)?(?: Reply comma-separated integers only, no spaces\.)?$/.exec(prompt);
  const count = /^Of (\d+) records, (\d+) are missing\. How many are present\?$/.exec(prompt);
  const kind = el("select", { ariaLabel: "Calculation" }, ...optList([["tick", "Tick positions"], ["remaining", "Remaining count"]]));
  if (count) kind.value = "remaining";
  const fields = el("div", { className: "row" });
  const hint = el("p");
  const output = el("p", { attr: { "aria-live": "polite" } });
  let saveId;
  const save = button("Save local check", () => {
    const data = calculate();
    if (!data) return;
    saveId ??= newRequestId();
    save.disabled = true;
    onSave({ ...data, requestId: saveId }, ok => {
      if (ok) saveId = undefined;
      refresh();
    });
  }, "", "b-sec");
  const input = (title, value = "", size = 10) => el("label", {}, title + " ", el("input", { type: "text", size, value }));
  const positions = [input("Initial position", tick?.[1]), input("Velocity", tick?.[2]),
    input("Acceleration", tick?.[3]), input("Ticks", tick?.[4], 20)];
  const counts = [input("Total", count?.[1]), input("Excluded", count?.[2])];

  function calculate() {
    const moving = kind.value === "tick";
    const raw = (moving ? positions : counts).map(label => label.lastElementChild.value.trim());
    if (moving) {
      const ticks = raw.pop().split(",", 33);
      if (ticks.length > 32) return;
      raw.push(...ticks.map(s => s.trim()));
    }
    if (raw.some(s => !/^-?\d+$/.test(s) || Math.abs(Number(s)) > 1000000)) return;
    const values = raw.map(Number);
    if (!moving) {
      const [total, excluded] = values;
      if (excluded < 0 || excluded > total) return;
      return { kind: kind.value, values, preview: [total - excluded] };
    }
    const [initial, velocity, acceleration, ...times] = values;
    if (times.some(t => t < 0 || t > 10000)) return;
    // Simulate each update once. The hub uses a closed form instead.
    const samples = [initial];
    let v = velocity;
    const last = Math.max(...times);
    for (let t = 1; t <= last; t++) {
      v += acceleration;
      samples.push(samples[t - 1] + v);
    }
    return { kind: kind.value, values, preview: times.map(t => samples[t]) };
  }
  function refresh() {
    const data = calculate();
    save.disabled = !data;
    output.textContent = data ? "Result · " + data.preview.join(",") : "Check the numbers and limits.";
  }
  function choose() {
    const moving = kind.value === "tick";
    fields.replaceChildren(...(moving ? positions : counts));
    hint.textContent = moving ? "Add acceleration to velocity before moving. Enter up to 32 comma-separated ticks from 0 to 10000."
      : "Subtract excluded from total. Both counts must be nonnegative.";
    refresh();
  }
  kind.addEventListener("change", () => { saveId = undefined; choose(); });
  fields.addEventListener("input", () => { saveId = undefined; refresh(); });
  choose();
  return el("details", { open: !!(tick || count) }, el("summary", { textContent: "Check locally" }),
    el("label", {}, "Calculation ", kind), hint, fields, output,
    el("p", { textContent: "Use whole numbers up to 1000000 in magnitude. Saving shares only the numeric check in the local inbox." }), save);
}
function previewHorizonCase(reply) {
  if (!horizonRequest || horizonRequest.requestId !== reply.requestId) return;
  const { draft, original, attached, refresh, owner } = horizonRequest;
  horizonRequest = undefined;
  if (!state.longHorizon || draft !== promptBox.value || selectedPlan || !boardUi.compose) return;
  if (reply.invalidClass) { owner?.close(); return; }
  if (refresh) { refresh(reply); return; }
  let generatedPlan = reply.plan, generatedQuestion = reply.question, latestAdvisory = reply.advisorySnapshot;
  const plan = el("textarea", { rows: 8, ariaLabel: "Test case",
    value: attached ? draft.slice(draft.lastIndexOf(horizonPrefix) + horizonPrefix.length, -horizonSuffix.length) : reply.plan });
  const question = el("textarea", { rows: 3, maxLength: 600, ariaLabel: "Research question", value: reply.question });
  const labels = { family: "Family", operation: "Operation", complexity: "Complexity", difficulty: "Difficulty", role: "Role", sources: "Sources" };
  const selectors = {};
  const controls = Object.entries(labels).map(([key, title]) => {
    const select = el("select", { ariaLabel: title }, ...reply.choices[key].map(value =>
      el("option", { value: String(value), textContent: String(value) })));
    select.value = String(reply.bucket[key]);
    selectors[key] = select;
    return el("label", {}, title + " ", select);
  });
  const procedure = el("input", { type: "number", min: "1", step: "1", placeholder: "Optional", ariaLabel: "Procedure receipt" });
  const detail = el("input", { type: "checkbox" });
  const count = el("input", { type: "checkbox" });
  const countHint = "One independent count up to 100 characters. Uses single-source validation 2/2 and a numeric answer.";
  const countFields = { family: "validation", operation: "validate", complexity: "2", difficulty: "2", sources: "single" };
  let previous = {};
  const checkLength = () => question.setCustomValidity(count.checked && question.value.trim().length > 100 ? countHint : "");
  let queueSaveId;
  const resetQueueSaveId = () => { queueSaveId = undefined; };
  question.addEventListener("input", () => { resetQueueSaveId(); checkLength(); });
  procedure.addEventListener("input", resetQueueSaveId);
  detail.addEventListener("change", resetQueueSaveId);
  count.addEventListener("change", () => {
    resetQueueSaveId();
    for (const [key, value] of Object.entries(countFields)) {
      if (count.checked) previous[key] = selectors[key].value;
      selectors[key].value = count.checked ? value : previous[key];
      selectors[key].disabled = count.checked;
    }
    if (count.checked && question.value === generatedQuestion) question.value = "";
    if (!count.checked && !question.value) question.value = generatedQuestion;
    detail.disabled = procedure.disabled = count.checked;
    checkLength();
  });
  const selectedClass = () => Object.fromEntries(Object.entries(selectors).map(([key, select]) =>
    [key, key === "complexity" || key === "difficulty" ? Number(select.value) : select.value]));
  const settings = el("details", {}, el("summary", { textContent: "Case and question settings" }),
    el("div", { className: "row" }, ...controls),
    el("div", { className: "row" }, el("label", {}, count, "Short count"), el("span", { textContent: countHint })),
    el("div", { className: "row" }, el("label", {}, "Procedure receipt", procedure), el("label", {}, detail, "Per-model evidence")));
  const queue = button("Queue question", () => {
    if (!question.value.trim()) { question.focus(); return; }
    if (!state.longHorizon || !boardUi.compose || selectedPlan || draft !== promptBox.value) { dialog.close(); return; }
    if (!question.reportValidity() || !procedure.reportValidity()) return;
    const selection = { ...selectedClass(), detail: !count.checked && detail.checked, count: count.checked };
    if (!count.checked && procedure.value) selection.reuse = Number(procedure.value);
    const requestId = queueSaveId ?? (queueSaveId = newRequestId());
    queue.disabled = true;
    horizonSave = { requestId, kind: "queue", owner: dialog, settle(ok) {
      if (!dialog.open) return;
      if (ok) { queueSaveId = undefined; dialog.close(); return; }
      queue.disabled = false;
      question.focus();
    } };
    send("longHorizonQueue", { requestId, prompt: original, question: question.value, selection });
  }, "", "b-sec");
  const finish = (remove) => {
    if (state.longHorizon && boardUi.compose && !selectedPlan && draft === promptBox.value) {
      if (!remove && !plan.value.trim()) { plan.focus(); return; }
      if (remove) {
        clearHorizonAttachment();
      } else {
        const reuseNum = !count.checked && procedure.value ? Number(procedure.value) : undefined;
        horizonAttachment = {
          selected: selectedClass(),
          ...(reuseNum && Number.isSafeInteger(reuseNum) && reuseNum > 0 ? { reuse: reuseNum } : {}),
          ...(latestAdvisory ? { advisory: latestAdvisory } : {}),
        };
      }
      setPromptText(remove ? original : original + horizonPrefix + plan.value.trim() + horizonSuffix);
      promptBox.dispatchEvent(new Event("input", { bubbles: true }));
    }
    dialog.close();
    promptBox.focus();
  };
  const advisory = el("p", { textContent: reply.advisory });
  const use = button("Use test case", () => finish(false), "", "b-pri");
  const actions = el("div", { className: "row" },
    attached ? button("Remove test case", () => finish(true), "", "b-sec") : null,
    el("span", { className: "sp" }), button("Cancel", () => dialog.close(), "", "b-sec"),
    use);
  const local = horizonLocalCheck(original, (data, done) => {
    if (!state.longHorizon || !boardUi.compose || selectedPlan || draft !== promptBox.value) {
      done(false);
      dialog.close();
      return;
    }
    horizonSave = { requestId: data.requestId, kind: "local", owner: dialog, settle(ok) {
      done(ok);
      if (ok && dialog.open) dialog.close();
    } };
    send("longHorizonLocal", data);
  });
  const dialog = hdrDialog("pr-dialog horizon-case", "Long Horizon", undefined,
    el("details", {}, el("summary", { textContent: "Original prompt" }), el("pre", { textContent: original })),
    local, settings, advisory,
    reply.pending > 0 ? button("Copy resume command", () => send("longHorizonResume", {}),
      "Run in the LongHoriZen terminal to review the oldest pending answer.", "b-sec") : null,
    reply.livePending > 0 ? button("Copy live review command", () => send("longHorizonResume", { live: true }),
      "Show the oldest pending unpaired submission in the LongHoriZen terminal.", "b-sec") : null,
    el("p", { textContent: "Edit the plan before adding it to the draft. No extra runs start." }), plan, actions,
    el("hr"), el("strong", { textContent: "Research question" }),
    el("p", { textContent: "Queue this question and its class locally. Omit private details. The draft stays unchanged." }),
    question, queue);
  function refreshClass() {
    if (!state.longHorizon || draft !== promptBox.value || selectedPlan || !boardUi.compose) { dialog.close(); return; }
    resetQueueSaveId();
    const requestId = newRequestId();
    use.disabled = queue.disabled = true;
    advisory.textContent = "Updating class evidence…";
    // Only the latest request can update this dialog. Edits can happen while it is in flight.
    horizonRequest = { requestId, draft, original, attached, owner: dialog, refresh(next) {
      if (!dialog.open) return;
      const keepPlan = plan.value !== generatedPlan;
      const keepQuestion = question.value !== generatedQuestion && (!count.checked || !!question.value);
      if (!keepPlan) plan.value = next.plan;
      if (!keepQuestion && !count.checked) question.value = next.question;
      generatedPlan = next.plan;
      generatedQuestion = next.question;
      latestAdvisory = next.advisorySnapshot;
      advisory.textContent = next.advisory + (keepPlan || keepQuestion ? " Edited text kept. Check it against the selected class." : "");
      checkLength();
      use.disabled = queue.disabled = false;
    } };
    send("longHorizon", { requestId, prompt: original, selection: selectedClass() });
  }
  for (const control of [...Object.values(selectors), count]) control.addEventListener("change", refreshClass);
  dialog.addEventListener("close", () => {
    if (horizonRequest?.owner === dialog) horizonRequest = undefined;
    if (horizonSave?.owner === dialog) horizonSave = undefined;
    dialog.remove();
  }, { once: true });
  openDialog(dialog);
  if (local.open) local.querySelector("select").focus();
  else plan.focus();
}
const horizonComposer = button("Long Horizon", requestHorizonCase, "", "b-sec");
horizonComposer.hidden = true;
function newCardFromSelection(sourceId, excerpt) {
  const clipped = String(excerpt || "").trim().slice(0, 4000);
  if (!clipped) return false;
  const source = renderTasksById.get(sourceId), quoted = clipped.split(/\r?\n/).map((l) => `> ${l}`).join("\n");
  const header = source ? `From card "${source.title}"${source.branch ? ` (branch ${source.branch})` : ""}:` : "";
  const block = header ? [header, quoted, ""].join("\n\n") : `${quoted}\n\n`;
  if (selectedPlan) { send("cancelPlan"); leavePlan(); }
  promptBox.value = promptBox.value.trim() ? `${promptBox.value.trimEnd()}\n\n${block}` : block;
  if (source && !source.nativeSubagent) parentId = source.id;
  grow(promptBox); syncComposerText(); syncDuplicateWarning(); saveDrafts(); openComposer();
  return true;
}
function dropPromptPart(part) {
  const b = builtPrompt;
  if (!b) return;
  b.parts = b.parts.filter((p) => p !== part);
  let text = promptBox.value;
  for (const block of b.parts.length ? [part.text] : [part.text, b.intro]) {
    const section = `\n\n${block.replace(/\r\n?/g, "\n")}`, at = text.lastIndexOf(section);
    if (at >= 0) text = text.slice(0, at) + text.slice(at + section.length);
  }
  setPromptText(text);
}
function undoBuiltPrompt() {
  const b = builtPrompt;
  if (!b) return;
  promptRequest = builtPrompt = undefined;
  setPromptText(b.previous || ""); promptBox.focus();
}
function paintPromptNote() {
  if (builtPrompt && (!promptTemplateVisible(builtPrompt.templateId ?? builtPrompt.kind) || !promptBox.value.includes(builtPrompt.first))) builtPrompt = undefined;
  const b = builtPrompt, name = b && (state.promptTemplates?.find((t) => t.id === (b.templateId ?? b.kind))?.name ?? b.name), c = b?.checked;
  const key = b ? [name, b.personal, b.ms, b.checking ? "checking" : c ? `${c.by} ${c.ms} ${c.failed}` : "", ...b.parts.map((p) => p.label)].join("\n") : "";
  if (promptNote.dataset.key === key) return;
  promptNote.dataset.key = key; promptNote.hidden = !b;
  if (!b) { promptNote.replaceChildren(); return; }
  const time = (ms) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`), took = time(b.ms);
  const check = b.checking ? el("span", { className: "cmp-checking", textContent: `${b.checking.by} is checking what else bears on it…` })
    : !c ? null : c.failed ? el("span", { className: "warn", title: c.failed, textContent: `${c.by} did not answer, so the parts found by words are unchecked.` })
    : el("span", { textContent: c.kept ? `Checked by ${c.by} in ${time(c.ms)}.` : `${c.by} found nothing else that bears on it (${time(c.ms)}).` });
  promptNote.replaceChildren(
    el("span", { textContent: b.personal ? `${name} prompt inserted.` : b.parts.length ? `${name} prompt written in ${took} from your words and:` : check ? `${name} prompt written in ${took} from your words.` : `${name} prompt written in ${took} from your words. Nothing related was found here.` }),
    ...b.parts.map((part) => button(`${part.label} ×`, () => dropPromptPart(part), "Take this part out of the prompt")),
    ...(check ? [check] : []),
    button("Undo", undoBuiltPrompt, "Put back what was in the box before the prompt was written"));
}
function applyPromptChecked(c) {
  paintPromptNote();
  const b = builtPrompt;
  if (!b || !b.checking || b.checking.token !== c.token) return;
  const parts = (Array.isArray(c.parts) ? c.parts : []).filter((p) => p && typeof p.text === "string" && typeof p.label === "string");
  b.checked = { by: b.checking.by, ms: Number(c.ms) || 0, failed: typeof c.failed === "string" ? c.failed : "", kept: parts.length };
  b.checking = undefined;
  if (parts.length) {
    const first = !b.parts.length;
    b.parts.push(...parts);
    setPromptText([promptBox.value, ...(first ? [b.intro] : []), ...parts.map((p) => p.text)].join("\n\n"));
  }
  paintPromptNote();
}
function applyBuiltPrompt(b) {
  if (!promptTemplateVisible(b.templateId ?? b.kind)) return;
  if (b.requestId && (promptRequest?.requestId !== b.requestId || promptRequest.draft !== promptBox.value)) return;
  promptRequest = undefined; openComposer();
  if (selectedPlan) { send("cancelPlan"); leavePlan(); }
  builtPrompt = { ...b, parts: Array.isArray(b.parts) ? [...b.parts] : [], ms: Number(b.ms) || 0 };
  setPromptText(b.text); promptBox.focus();
}
promptBox.addEventListener("input", paintPromptNote);
const promptButtonRow = withFeatureSettings("promptButtons", el("div", { className: "cmp-tpl", role: "group", ariaLabel: "Prompts" }));
let promptButtonKey;
function syncPromptButtons() {
  const shown = boardControlVisible("promptButtons");
  if (promptRequest && (!shown || !promptTemplateVisible(promptRequest.kind))) promptRequest = undefined;
  paintPromptNote();
  const promptTip = (t) => {
    const d = typeof t.description === "string" ? t.description.trim() : "";
    if (d) return d;
    const built = builtinPromptTips.get(t.id);
    if (built) return built;
    const first = typeof t.prompt === "string" ? t.prompt.split(/\r\n?|\n/).map((l) => l.trim()).find(Boolean) : "";
    return first ? (first.length > 140 ? `${first.slice(0, 139).trimEnd()}…` : first) : "";
  };
  const visible = !shown ? [] : state.promptTemplates ? state.promptTemplates.filter((t) => t.enabled).map((t) => [t.id, t.name, promptTip(t)]) : BUILTIN_PROMPT_BUTTONS;
  const key = JSON.stringify(visible);
  if (key === promptButtonKey) return;
  promptButtonKey = key; promptButtonRow.hidden = !visible.length;
  promptButtonRow.replaceChildren(...(visible.length ? [el("span", { textContent: "Prompts" }), ...visible.map(([id, name, tip]) => button(name, () => requestPrompt(id), tip))] : []));
}

const accountHeadroomHint = el("span", { className: "muted cmp-headroom", hidden: true });
const accountLimitNote = el("span", { className: "muted cmp-limit-note warn", role: "status", hidden: true });
const modelLimitNote = el("span", { className: "muted cmp-limit-note warn", role: "status", hidden: true });
function syncAccountHeadroom() {
  const info = typeof accountHeadroomFor === "function" ? accountHeadroomFor(accountBox.value) : null;
  accountHeadroomHint.hidden = !info?.text;
  if (!info?.text) return;
  accountHeadroomHint.textContent = `Headroom: ${info.text}`;
  accountHeadroomHint.classList.toggle("warn", !!info.high);
}
accountBox.addEventListener("change", () => {
  syncAccountHeadroom(); syncDraftBlock();
  if (!accountBox.dataset.limitFallback || accountBox.value !== accountBox.dataset.limitFallback) {
    accountLimitNote.textContent = ""; accountLimitNote.hidden = true;
    delete accountBox.dataset.limitFallback; delete accountBox.dataset.limitSavedWant;
  }
});
const accountField = withFeatureSettings("newTask", field("", accountBox, accountLimitNote, accountHeadroomHint));
const linkField = boardControl("contextLinks", field("", asanaBox, obsidianBox, githubControls, githubHint, contextSourceBox));
linkField.classList.add("asana-bar");
function syncAccountColor() {
  if (!accountBox.value) delete accountField.dataset.provider;
  else accountField.dataset.provider = providerOf(accountBox.value);
}
const agyOrchRow = withFeatureSettings("newTask", el("div", { className: "cmp-orch", hidden: true },
  field("Planner", agyPlannerBox), field("Planner effort", agyPlannerEffortBox), field("Executor", agyExecutorBox), field("Executor effort", agyExecutorEffortBox)));
const taskForm = el("section", { className: "form cmp" }, subtaskOf,
  el("div", { className: "cmp-box" }, el("label", { className: "vh", htmlFor: promptBox.id, textContent: "Task prompt" }), withMic(promptBox),
    el("div", { className: "cmp-tools" }, el("span", { textContent: "Start from" }), promptRow), promptButtonRow, promptNote),
  el("div", { className: "cmp-grid" }, accountField, field("", modelBox, modelLimitNote), field("", effortBox), field("", permissionBox, permissionHint), field("Profile", profileBox), linkField),
  agyOrchRow, profileNote, profileLists, draftContextNote, instructionSizeNote, dupWorkNote, refusedCreateBox,
  el("div", { className: "cmp-opts" }, boardControl("autoTitle", titleSplit.wrap), boardControl("planFirst", planSplit.wrap), goalSlot, boardControl("cardTerminal", cardTerminal.label)),
  el("div", { className: "cmp-help" }, newRefinement), planPromptView);
const syncComposerText = () => {
  horizonComposer.disabled = !promptBox.value.trim();
  taskForm.classList.toggle("has-text", !horizonComposer.disabled);
};
promptBox.addEventListener("input", () => { syncComposerText(); clearTimeout(dupWorkTimer); dupWorkTimer = setTimeout(syncDuplicateWarning, 150); });
const composerBox = withFeatureSettings("composer", el("div", { className: "cmp-wrap" },
  el("div", { className: "cmp-h" }, el("h3", { textContent: "New task" }), horizonComposer, agentLegend(), iconButton("Close", "x", () => closeComposer())),
  taskForm, ...(planSetup ? [planSetup.element] : [])));
syncChoices(); syncPermissionHint(); syncAccountColor(); syncComposerText(); syncPromptButtons(); syncInstructionWarnings(); syncDuplicateWarning(); paintRefusedCreates();
