// Entomatical board, drafts: restores and saves the new task draft and listens to form fields. Loaded after accounts.js.
const refinements = new Map((savedDrafts.refinements || []).filter(([id]) => id === "new").map(([id, { deep, ...r }]) => [id, !r.pending ? r
  : r.previous ? { ...r.previous, notice: "Refinement interrupted. Your answers are kept; send them again." }
  : { ...r, pending: false, error: "Refinement interrupted. Your draft is preserved; try again." }]));
promptBox.value = savedDrafts.prompt || "";
pendingTitle = typeof savedDrafts.title === "string" ? savedDrafts.title : "";
const WANT_FIELDS = [["model", modelBox], ["effort", effortBox], ["permission", permissionBox],
  ["agyPlanner", agyPlannerBox], ["agyPlannerEffort", agyPlannerEffortBox], ["agyExecutor", agyExecutorBox], ["agyExecutorEffort", agyExecutorEffortBox]];
for (const [k, box] of WANT_FIELDS) box.dataset.want = savedDrafts[k] || "";
syncChoices();
promptBox.dataset.draftTarget = "new";
promptBox.setAttribute("data-vscode-context", JSON.stringify({ webviewSection: "draft", draftTarget: "new", entomaticalFeatureSettings: "composer", preventDefaultContextMenuItems: false }));
const SAVE_DRAFTS_MS = 250;
let saveDraftsTimer, lastDraftSaveAt = 0, lastSavedDraft;
function draftSnapshot() {
  const prompt = selectedPlan ? selectedPlan.draft : promptBox.value;
  if (snapshotReady && prompt.trim()) {
    if (draftAccount === undefined && accountBox.value) draftAccount = accountBox.value;
    if (draftProfile === undefined && !profileBox.hidden) draftProfile = shownProfile();
  }
  return {
    prompt, title: pendingTitle, parentId, account: draftAccount, profile: draftProfile, planSetupOpen: !!selectedPlan,
    model: selectedPlan ? selectedPlan.model : modelBox.dataset.want, effort: selectedPlan ? selectedPlan.effort : effortBox.dataset.want,
    permission: selectedPlan ? selectedPlan.permission : permissionBox.dataset.want,
    agyPlanner: agyPlannerBox.dataset.want, agyPlannerEffort: agyPlannerEffortBox.dataset.want,
    agyExecutor: agyExecutorBox.dataset.want, agyExecutorEffort: agyExecutorEffortBox.dataset.want,
    accountsOpen: accountsChoice, autoTitle: autoTitle.box.checked,
    planFirst: selectedPlan ? selectedPlan.planFirst : planFirst.box.checked, goalMode: goalMode.box.checked,
    cardTerminal: selectedPlan ? selectedPlan.cardTerminal : cardTerminal.box.checked,
    latestCreate: pendingCreates.size ? latestCreate : undefined,
  };
}
function draftFieldsEqual(a, b) {
  if (!a || !b) return false;
  for (const k of ["prompt", "title", "parentId", "account", "planSetupOpen", "model", "effort", "permission",
    "agyPlanner", "agyPlannerEffort", "agyExecutor", "agyExecutorEffort", "accountsOpen", "autoTitle", "planFirst", "goalMode", "cardTerminal", "latestCreate"]) {
    if (a[k] !== b[k]) return false;
  }
  return a.profile === b.profile || (a.profile != null && b.profile != null && a.profile.ref === b.profile.ref && a.profile.revision === b.profile.revision);
}
function saveDrafts(onlyIfFieldsChanged = false) {
  clearTimeout(saveDraftsTimer); saveDraftsTimer = undefined;
  syncPlanPrompt(); paintRefusedCreates();
  if (typeof paintPromptNote === "function") paintPromptNote();
  const snap = draftSnapshot();
  if (onlyIfFieldsChanged && draftFieldsEqual(snap, lastSavedDraft)) return;
  lastSavedDraft = snap; lastDraftSaveAt = Date.now();
  vscode.setState?.({
    ...snap, pendingCreates: [...pendingCreates], refusedCreates: [...refusedCreates], refinements: [...refinements],
    boardUi: typeof savedBoardUi === "function" ? savedBoardUi() : savedDrafts.boardUi,
  });
}
function scheduleSaveDrafts() {
  syncPlanPrompt(); paintRefusedCreates();
  if (!saveDraftsTimer && Date.now() - lastDraftSaveAt >= SAVE_DRAFTS_MS) { saveDrafts(); return; }
  clearTimeout(saveDraftsTimer);
  saveDraftsTimer = setTimeout(() => { saveDraftsTimer = undefined; saveDrafts(); }, SAVE_DRAFTS_MS);
}
const flushPendingDrafts = () => { if (saveDraftsTimer) saveDrafts(); };
window.addEventListener("pagehide", flushPendingDrafts);
window.addEventListener("beforeunload", flushPendingDrafts);
promptBox.addEventListener("blur", flushPendingDrafts);
promptBox.addEventListener("input", scheduleSaveDrafts);
for (const [, box] of WANT_FIELDS) box.addEventListener("change", () => { box.dataset.want = box.value; });
permissionBox.addEventListener("change", () => saveDrafts());
accountBox.addEventListener("change", () => {
  if (!accountBox.value) return;
  const replacing = draftAccount === null;
  draftAccount = accountBox.value;
  if (replacing) render();
});
for (const box of [accountBox, modelBox, effortBox, agyPlannerBox, agyPlannerEffortBox, agyExecutorBox, agyExecutorEffortBox]) {
  box.addEventListener("change", () => { syncChoices(); saveDrafts(); updateRefinementControls(); drawHelperToggles(); });
}
