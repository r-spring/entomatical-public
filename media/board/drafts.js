// Entomatical board, drafts: restores the saved new task draft, saves it, and listens to the form's fields. Loaded after accounts.js.
const refinements = new Map((savedDrafts.refinements || []).filter(([id]) => id === "new").map(([id, { deep, ...r }]) => [id, !r.pending ? r
  // A "Use answers" round interrupted by a reload gives its questions and typed answers back (F59-6 in session 3482f4's review).
  : r.previous ? { ...r.previous, notice: "Refinement interrupted. Your answers are kept; send them again." }
  : { ...r, pending: false, error: "Refinement interrupted. Your draft is preserved; try again." }]));
promptBox.value = savedDrafts.prompt || "";
pendingTitle = typeof savedDrafts.title === "string" ? savedDrafts.title : "";
modelBox.dataset.want = savedDrafts.model || "";
effortBox.dataset.want = savedDrafts.effort || "";
permissionBox.dataset.want = savedDrafts.permission || "";
agyPlannerBox.dataset.want = savedDrafts.agyPlanner || "";
agyPlannerEffortBox.dataset.want = savedDrafts.agyPlannerEffort || "";
agyExecutorBox.dataset.want = savedDrafts.agyExecutor || "";
agyExecutorEffortBox.dataset.want = savedDrafts.agyExecutorEffort || "";
syncChoices();
promptBox.dataset.draftTarget = "new";
// Use VS Code's Cut, Copy and Paste in the draft.
promptBox.setAttribute("data-vscode-context", JSON.stringify({ webviewSection: "draft", draftTarget: "new", preventDefaultContextMenuItems: false }));
const SAVE_DRAFTS_MS = 250;
let saveDraftsTimer, lastDraftSaveAt = 0, lastSavedDraft;
function draftSnapshot() {
  const prompt = selectedPlan ? selectedPlan.draft : promptBox.value;
  if (snapshotReady && prompt.trim()) {
    if (draftAccount === undefined && accountBox.value) draftAccount = accountBox.value;
    if (draftProfile === undefined && !profileBox.hidden) draftProfile = shownProfile();
  }
  return {
    prompt, title: pendingTitle, parentId, account: draftAccount, profile: draftProfile,
    planSetupOpen: !!selectedPlan,
    model: selectedPlan ? selectedPlan.model : modelBox.dataset.want,
    effort: selectedPlan ? selectedPlan.effort : effortBox.dataset.want,
    permission: selectedPlan ? selectedPlan.permission : permissionBox.dataset.want,
    agyPlanner: agyPlannerBox.dataset.want,
    agyPlannerEffort: agyPlannerEffortBox.dataset.want,
    agyExecutor: agyExecutorBox.dataset.want,
    agyExecutorEffort: agyExecutorEffortBox.dataset.want,
    accountsOpen: accountsChoice,
    autoTitle: autoTitle.box.checked,
    planFirst: selectedPlan ? selectedPlan.planFirst : planFirst.box.checked,
    cardTerminal: selectedPlan ? selectedPlan.cardTerminal : cardTerminal.box.disabled ? cardTerminal.box.dataset.was === "true" : cardTerminal.box.checked,
    latestCreate: pendingCreates.size ? latestCreate : undefined,
  };
}
function draftFieldsEqual(a, b) {
  if (!a || !b) return false;
  return a.prompt === b.prompt && a.title === b.title && a.parentId === b.parentId && a.account === b.account
    && (a.profile === b.profile || (a.profile != null && b.profile != null && a.profile.ref === b.profile.ref && a.profile.revision === b.profile.revision))
    && a.planSetupOpen === b.planSetupOpen && a.model === b.model && a.effort === b.effort && a.permission === b.permission
    && a.agyPlanner === b.agyPlanner && a.agyPlannerEffort === b.agyPlannerEffort && a.agyExecutor === b.agyExecutor && a.agyExecutorEffort === b.agyExecutorEffort
    && a.accountsOpen === b.accountsOpen && a.autoTitle === b.autoTitle && a.planFirst === b.planFirst
    && a.cardTerminal === b.cardTerminal && a.latestCreate === b.latestCreate;
}
function saveDrafts(onlyIfFieldsChanged = false) {
  clearTimeout(saveDraftsTimer); saveDraftsTimer = undefined;
  syncPlanPrompt();
  paintRefusedCreates();
  if (typeof paintPromptNote === "function") paintPromptNote(); // F180: the note leaves with the prompt it describes
  const snap = draftSnapshot();
  if (onlyIfFieldsChanged && draftFieldsEqual(snap, lastSavedDraft)) return;
  lastSavedDraft = snap;
  lastDraftSaveAt = Date.now();
  vscode.setState?.({
    ...snap,
    pendingCreates: [...pendingCreates], refusedCreates: [...refusedCreates],
    refinements: [...refinements],
    // The board's own choices (open card, composer, tab, filter; shell.js) share this state and must survive a drafts save.
    boardUi: typeof savedBoardUi === "function" ? savedBoardUi() : savedDrafts.boardUi,
  });
}
function scheduleSaveDrafts() {
  syncPlanPrompt();
  paintRefusedCreates();
  const now = Date.now();
  if (!saveDraftsTimer && now - lastDraftSaveAt >= SAVE_DRAFTS_MS) { saveDrafts(); return; }
  clearTimeout(saveDraftsTimer);
  saveDraftsTimer = setTimeout(() => { saveDraftsTimer = undefined; saveDrafts(); }, SAVE_DRAFTS_MS);
}
const flushPendingDrafts = () => { if (saveDraftsTimer) saveDrafts(); };
window.addEventListener("pagehide", flushPendingDrafts);
window.addEventListener("beforeunload", flushPendingDrafts);
promptBox.addEventListener("blur", flushPendingDrafts);
promptBox.addEventListener("input", scheduleSaveDrafts);
for (const box of [modelBox, effortBox, permissionBox, agyPlannerBox, agyPlannerEffortBox, agyExecutorBox, agyExecutorEffortBox]) box.addEventListener("change", () => { box.dataset.want = box.value; });
permissionBox.addEventListener("change", () => saveDrafts());
accountBox.addEventListener("change", () => {
  if (!accountBox.value) return;
  const replacing = draftAccount === null;
  draftAccount = accountBox.value;
  if (replacing) render();
});
for (const box of [accountBox, modelBox, effortBox, agyPlannerBox, agyPlannerEffortBox, agyExecutorBox, agyExecutorEffortBox]) box.addEventListener("change", () => { syncChoices(); saveDrafts(); updateRefinementControls(); drawHelperToggles(); });
