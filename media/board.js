// Entomatical board, drawing: render(), mountLook(), the host message listener, forgetDeleted and the ready message. Loaded last, after the looks.
let mounted = null; // the frame in boardRoot: { look, mode, slots }
let drawnKey = ""; // columnsKey(state) the look last drew its cards from; "" after a new frame

// Builds the current look's frame when the look or the mode changed. Returns the frame, or null when no look file loaded.
function mountLook() {
  const look = currentLook(), mode = currentMode(), impl = LOOK_IMPLS[look];
  if (!impl) return null;
  if (mounted?.look !== look || mounted.mode !== mode) {
    keepFocus(() => {
      boardRoot.replaceChildren();
      boardRoot.dataset.look = look;
      boardRoot.dataset.mode = mode;
      mounted = { look, mode, slots: impl.mount(boardRoot, mode) };
      boardRoot.append(accountsPop);
    });
    drawnKey = "";
  }
  return mounted;
}

// fromHost: a state message. It leaves the look's cards alone when their part of the state is unchanged (the 15-second usage re-post).
function render(fromHost = false) {
  if (fromHost && copyOnSelect?.holding()) { renderHeld = true; return; } // F142: drawn when the selection is let go
  renderTasksById = new Map(state.tasks.map((t) => [t.id, t]));
  renderLiveSet = new Set(state.live || []);
  renderOwnSet = new Set(state.own || []);
  renderFirstTurnSet = new Set(state.firstTurn || []);
  renderPanelFirstTurnSet = new Set(state.panelFirstTurn || []);
  renderAccounts();
  paintUsage();
  // F126. Set up keeps the class lnk; shell.css draws it as a 28 px button, at the right of a one-line sentence or under a longer one.
  const setUp = state.setup ? button("Set up", () => send("setUpWorkspace"), "Make the workspace file, a git repository and a private GitHub repository, then reopen the window") : null;
  if (setUp) setUp.className = "lnk";
  errorBox.replaceChildren(state.error || "", ...(setUp ? [" ", setUp] : []));
  syncNotice();
  const parent = parentId ? renderTasksById.get(parentId) : undefined;
  if (snapshotReady && parentId && !parent) parentId = null;
  const clearParent = () => { parentId = ""; render(); saveDrafts(); };
  subtaskOf.replaceChildren(...(parent ? [`Subtask of ${parent.title} `, button("×", clearParent, "Not a subtask"), el("span", { textContent: "This subtask is grouped under another card. You control its lifecycle." })]
    : parentId === null ? [button("Use no parent", clearParent)] : []));
  // Rebuilt only when the list changes, so an open dropdown is not closed by a status update.
  if (snapshotReady && draftAccount && !state.accounts.includes(draftAccount)) draftAccount = null;
  const names = JSON.stringify([state.accounts, state.activeAccount, state.externalProviders, draftAccount === null]);
  if (accountBox.dataset.names !== names) {
    const chosen = accountBox.value;
    const options = (names) => names.map((a) => el("option", { value: a, textContent: a }));
    const groups = [["Claude", state.accounts.filter((a) => !isCodex(a) && !externalProvider(a))],
      ["Codex", state.accounts.filter(isCodex)], ["Grok", state.accounts.filter((a) => externalProvider(a) === "grok")],
      ["Antigravity", state.accounts.filter((a) => externalProvider(a) === "antigravity")]].filter(([, names]) => names.length);
    const placeholder = !groups.length || draftAccount === null ? el("option", { value: "", textContent: "Select account" }) : null;
    const choices = groups.length === 1 ? options(groups[0][1]) : groups.map(([label, names]) => el("optgroup", { label }, ...options(names)));
    accountBox.replaceChildren(...(placeholder ? [placeholder, ...choices] : choices));
    const changedDefault = accountBox.dataset.active !== (state.activeAccount || "");
    const used = state.lastUsed?.account; // F140
    accountBox.value = draftAccount !== undefined ? draftAccount || "" : state.accounts.includes(used) ? used
      : changedDefault && state.accounts.includes(state.activeAccount) ? state.activeAccount
      : state.accounts.includes(chosen) ? chosen : state.activeAccount || state.accounts[0] || "";
    accountBox.dataset.active = state.activeAccount || "";
    accountBox.dataset.names = names;
  }
  if (state.orchestratorEnabled === false) orchestrator.box.checked = false;
  syncChoices();
  syncAsana();
  syncProfiles();
  syncObsidian();
  syncDraftBlock();
  orchestrator.label.hidden = !!selectedPlan || state.orchestratorEnabled === false;
  battleButton.hidden = !state.battleRoyale; // entomatical.battleRoyale.enabled
  battleButton.title = BATTLE_TIPS[battleRound % BATTLE_TIPS.length](battleSize());
  if (!state.battleRoyale) closeBattle(battleStep === 2); // switched off while the popup is open
  paintAsanaButton();
  updateRefinementControls();
  drawHelperToggles();
  syncComposerText();

  // A review card waits in Running while cards under it still work (columnOf reads waitingOn).
  const childrenByParent = new Map();
  for (const t of state.tasks) {
    if (!t.parentId) continue;
    let list = childrenByParent.get(t.parentId);
    if (!list) { list = []; childrenByParent.set(t.parentId, list); }
    list.push(t);
  }
  waitingOn = new Map(state.tasks.map((t) => [t.id, waitingOnCards(t, childrenByParent)]));
  if (snapshotReady && boardUi.sel && !renderTasksById.has(boardUi.sel)) { boardUi.sel = null; saveBoardUi(); } // its card was deleted

  const frame = mountLook();
  if (!frame) return;
  const impl = LOOK_IMPLS[frame.look];
  impl.sync?.(frame.mode, frame.slots);
  showLayer(accountsPop, boardUi.accounts);
  const key = columnsKey(state);
  if (fromHost && key === drawnKey) { placeAccounts(); return; }
  activeVisibleCards = new Set();
  const model = boardModel(frame.look, frame.mode);
  keepFocus(() => keepScroll(() => impl.update(model, frame.mode, frame.slots)));
  // card() adds each card whose terminal it drew; the terminals of all others are disposed.
  const visible = activeVisibleCards;
  activeVisibleCards = null;
  cardTerminals?.prune(state.tasks || [], visible);
  drawnKey = key;
  placeAccounts();
}

window.addEventListener("message", (e) => {
  // A card terminal asks for focus (its Focus button, or the host): open its card first, so the terminal is drawn before it is focused.
  if (e.data.type === "terminalFocus" && e.data.id !== boardUi.sel && openCard(e.data.id)) {
    requestAnimationFrame(() => cardTerminals?.message(e.data));
    return;
  }
  if (cardTerminals?.message(e.data)) return;
  if (e.data.refinement) {
    const r = e.data.refinement, current = refinements.get(r.target);
    if (!current || current.requestId !== r.requestId || !current.pending && !current.error) return;
    // A reload already marked it interrupted; the cancel the reload caused must not replace that message (second review, item 2).
    if (r.error && !current.pending) return;
    // A failed "Use answers" round gives its questions and typed answers back (F59-6); a late result clears an earlier error (F19-3).
    if (r.error && current.previous) refinements.set(r.target, { ...current.previous, notice: `${r.error} Your answers are kept.` });
    else { const { previous, ...rest } = current; refinements.set(r.target, { ...rest, ...r, error: r.error, pending: false }); }
    saveDrafts(); refreshRefinement(r.target); return;
  }
  if (e.data.refinementMode) {
    const s = e.data.refinementMode, current = refinements.get(s.target);
    if (current?.pending && current.requestId === s.requestId) { current.handoff = s.handoff; saveDrafts(); refreshRefinement(s.target); }
    return;
  }
  if (e.data.compilation) {
    const c = e.data.compilation, current = compilations.get(c.target);
    if (!current || current.requestId !== c.requestId) return;
    if (c.error && !current.pending) return;
    compilations.set(c.target, { ...current, ...c, error: c.error, pending: false });
    saveDrafts(); refreshRefinement(c.target); return;
  }
  if (e.data.cardAction) {
    const { type, id } = e.data.cardAction;
    if (type === "subtask") { parentId = id; saveDrafts(); openComposer(); }
    return;
  }
  if (e.data.created) {
    if (pendingCreates.delete(e.data.created)) saveDrafts();
    if (boardUi.compose) closeComposer(); // the task was added: the composer has done its job
    return;
  }
  if (e.data.accountActionComplete) { switchingAccount = undefined; renderAccounts(); return; }
  if (e.data.selectedPlan) {
    if (!planSetup) return;
    selectedPlan ||= { draft: promptBox.value, account: accountBox.value, model: modelBox.dataset.want, effort: effortBox.dataset.want, permission: permissionBox.dataset.want, orchestrator: orchestrator.box.checked, planFirst: planFirst.box.checked, cardTerminal: cardTerminal.box.disabled ? cardTerminal.box.dataset.was === "true" : cardTerminal.box.checked, profile: profileBox.dataset.want };
    // openComposer focuses plan setup, since the form is hidden by then.
    try { planSetup.load(e.data.selectedPlan, state); delete planSetup.element.dataset.choices; taskForm.hidden = true; saveDrafts(); openComposer(); }
    catch (error) { send("cancelPlan"); leavePlan(); errorBox.textContent = `Cannot load this plan: ${error.message}`; syncNotice(); }
    return;
  }
  if (e.data.planValidation) { planSetup?.validation(e.data.planValidation); return; }
  if (e.data.planPresets) { if (e.data.planPresets.selectionId === planSetup?.getSelection()?.selectionId) planSetup.setPresets(e.data.planPresets.presets); return; }
  if (e.data.planStarted) { leavePlan(); return; }
  if (e.data.planReady) { if (selectedPlan && planSetup) planSetup.setDraft(planSetup.getDraft()); return; }
  if (e.data.failed) {
    if (e.data.failed.type === "accountUse") { switchingAccount = undefined; renderAccounts(); }
    // The extension refused it: put the text back where it was typed.
    const m = e.data.failed;
    if (m.type === "create" && m.createId) {
      const pending = pendingCreates.get(m.createId);
      if (!pending) return;
      pendingCreates.delete(m.createId);
      const entry = { message: pending.message, issue: e.data.createContextIssue, compilation: pending.compilation, refinement: pending.refinement, pin: pending.pin };
      if (m.createId === latestCreate && !selectedPlan && pending.emptyForm === createFormKey()) restoreCreate(entry);
      else { refusedCreates.set(m.createId, entry); capMap(refusedCreates); saveDrafts(); }
    } else if (m.type === "create" || m.type === "battle") {
      pendingTitle = typeof m.title === "string" ? m.title : ""; promptBox.value = m.prompt || ""; parentId = m.parentId || ""; grow(promptBox);
      if (m.type === "battle") {
        if (battleSubmitted?.compilation && !compilations.has("new")) compilations.set("new", battleSubmitted.compilation);
        if (battleSubmitted?.refinement && !refinements.has("new")) refinements.set("new", battleSubmitted.refinement);
        if (battleSubmitted?.pin && !donePin) donePin = battleSubmitted.pin;
        battleSubmitted = undefined;
      }
      saveDrafts(); render(); refreshRefinement("new");
    } else return;
    syncComposerText(); openComposer(); // the refused draft is back in the composer, or listed there to restore
    return;
  }
  // Battle Royale's popup (F105): the host's answer to battlePrepare or battleWarn. A refusal closes the popup and says why under the form.
  if (e.data.battleReady) {
    const r = e.data.battleReady;
    if (battleStep && state.battleRoyale?.clearArena !== false) { battleCount.textContent = `Cards to shut down: ${r.cards} · runs: ${r.runs}`; battleCount.hidden = false; }
    return;
  }
  if ("battleRefused" in e.data) {
    closeBattle(false);
    battleNote.textContent = String(e.data.battleRefused || ""); battleNote.hidden = !battleNote.textContent;
    return;
  }
  if (typeof e.data.insertPrompt === "string") {
    // Load handoff (F101): the picked doc's text, under a "<!-- handoff: <path> -->" line, replaces the prompt box. Nothing is started.
    openComposer();
    if (selectedPlan) { send("cancelPlan"); leavePlan(); }
    promptBox.value = e.data.insertPrompt; grow(promptBox); promptBox.focus(); saveDrafts();
    syncComposerText();
    return;
  }
  if (e.data.attached) { openComposer(); insertAttached(String(e.data.attached.text || "")); return; } // F127
  if ("dictating" in e.data) {
    recording = e.data.dictating || ""; if (!recording) liveText = "";
    if (!recording || recording === "starting") dropDictation = false; // that dictation ended, or a new one began
    paintMics(); return;
  }
  const live = typeof e.data.dictatedLive === "string";
  if (live || typeof e.data.dictated === "string") {
    if (dropDictation) return;
    if (!boardUi.compose) openComposer(); // the text goes into the prompt box, so it must be in sight
    // Live text (Parakeet) replaces the previous live text, and the final text replaces that.
    const box = promptBox;
    const text = live ? e.data.dictatedLive : e.data.dictated;
    // Typed after the live text meanwhile: nothing is removed, the new text is appended.
    const head = (liveText && box.value.endsWith(liveText) ? box.value.slice(0, -liveText.length) : box.value).trimEnd();
    box.value = (head ? head + " " : "") + text;
    liveText = live ? text : "";
    box.dispatchEvent(new Event("input"));
    box.focus();
    return;
  }
  state = e.data;
  if (battleSubmitted && (Date.now() - battleSubmitted.at >= 120_000
      || (state.tasks || []).some((t) => t.battle && !battleSubmitted.knownBattles.has(t.battle)))) {
    battleSubmitted = undefined;
  }
  snapshotReady = !state.error;
  if (snapshotReady) carryDraftPicks(); // F53: once, after the host has said which picks it holds
  if (snapshotReady) startOnLastUsed();
  if (selectedPlan && planSetup) {
    const choices = JSON.stringify([state.accounts, state.codex, state.externalProviders, state.acpCatalogs, state.grokModels, state.grokEfforts, (state.tasks || []).map((t) => [t.id, t.title])]);
    if (choices !== planSetup.element.dataset.choices) { planSetup.element.dataset.choices = choices; planSetup.updateState(state); }
  }
  cardTerminals?.prune(state.tasks || []);
  forgetDeleted();
  document.body.classList.toggle("no-dictation", !state.dictation);
  render(true);
  let prunedCreates = false;
  const cutoff = Date.now() - PENDING_CREATE_TTL_MS;
  for (const [id, entry] of pendingCreates) {
    if (entry?.at && entry.at < cutoff) { pendingCreates.delete(id); prunedCreates = true; }
  }
  if (prunedCreates && latestCreate && !pendingCreates.has(latestCreate)) latestCreate = undefined;
  saveDrafts(!prunedCreates);
  paintMics();
});
// Drop saved section state for cards and accounts that were deleted.
function forgetDeleted() {
  if (state.error) return; // no board: nothing was deleted
  const kept = new Set(state.tasks.map((t) => t.id));
  const gone = (id) => !kept.has(id);
  for (const map of [agentToggle, startIn, resumeIn, approvalDrafts, doneEditing, reviewOpen]) {
    for (const id of [...map.keys()].filter(gone)) map.delete(id);
  }
  for (const set of [openPrompts, showAll, detailOpen, runOpen, rulesOpen, profileOpen, briefOpen]) {
    for (const id of [...set].filter(gone)) set.delete(id);
  }
  for (const key of [...openWhy]) {
    const space = key.indexOf(" ");
    if (space > 0 && gone(key.slice(0, space))) openWhy.delete(key);
  }
  const activeReceipts = new Set(state.tasks.map((t) => t.doneReview?.receipt).filter(Boolean));
  for (const receipt of [...reviewAnswers.keys()]) {
    if (!activeReceipts.has(receipt)) reviewAnswers.delete(receipt);
  }
  if (Array.isArray(state.accountRows)) {
    const activeAccounts = new Set(state.accountRows.map((r) => `${r.provider || "claude"}:${r.configDir}`));
    for (const id of [...loginOpen]) {
      if (!activeAccounts.has(id)) loginOpen.delete(id);
    }
  }
}
// The frame and its persistent nodes (composer, accounts, search, notice) are in the page from the start; the first state fills them.
mountLook();
send("ready", { planSetupOpen: savedDrafts.planSetupOpen === true });
