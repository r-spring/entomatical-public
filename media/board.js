// Entomatical board, drawing: render(), mountLook(), the host message listener, forgetDeleted and the ready message. Loaded last, after the looks.
let mounted = null; // the frame in boardRoot: { look, mode, slots }
let drawnKey = ""; // columnsKey(state) the look last drew its cards from; "" after a new frame
let lastVisibleCards = null; // last visible card-terminal set, for retryPending on unchanged snapshots
let stateRev = 0; // monotonic host state revision for incremental statePatch messages
let lastErrorKey = "\0", lastSubtaskKey = "\0", lastAccountRefs = null, lastMicKey = "\0";

// Builds the current look's frame when the look or the mode changed. Returns the frame, or null when no look file loaded.
function mountLook() {
  const look = currentLook(), mode = currentMode(), impl = LOOK_IMPLS[look];
  if (!impl) return null;
  if (mounted?.look !== look || mounted.mode !== mode) {
    keepFocus(() => {
      boardRoot.replaceChildren();
      boardRoot.dataset.look = look;
      boardRoot.dataset.mode = mode;
      const slots = impl.mount(boardRoot, mode);
      const scrollRegions = [...boardRoot.querySelectorAll("[data-scroll]")];
      trackScrollRegions(scrollRegions);
      mounted = { look, mode, slots, scrollRegions };
      boardRoot.append(accountsPop, filterPop);
      if (typeof mountMetaLordOverlays === "function") mountMetaLordOverlays(boardRoot);
    });
    drawnKey = "";
    lastVisibleCards = null;
  }
  return mounted;
}

// fromHost: a state message. It leaves the look's cards alone when their part of the state is unchanged (the 15-second usage re-post).
function render(fromHost = false) {
  if (fromHost && copyOnSelect?.holding()) { renderHeld = true; return; } // F142: drawn when the selection is let go
  applyAgentColors(state.agentColors);
  applyUsageMeterSettings(state.usageMeter);
  // F178: a changed appearance redraws the cards (the quiet, stale and prompt numbers) and may move the narrow/wide line.
  if (applyAppearance(state.appearance)) {
    drawnKey = "";
    if (lastWidth) lastMode = lastWidth < NARROW_BELOW ? "narrow" : "wide";
  }
  const tasks = state.tasks || [];
  renderTasksById = new Map();
  for (let i = 0; i < tasks.length; i++) renderTasksById.set(tasks[i].id, tasks[i]);
  renderLiveSet = new Set(state.live || []);
  renderOwnSet = new Set(state.own || []);
  renderFirstTurnSet = new Set(state.firstTurn || []);
  renderPanelFirstTurnSet = new Set(state.panelFirstTurn || []);
  renderAccounts();
  paintUsage();
  // F126. Setup chooser sits in setupBox inside .note-body while state.setup is true.
  const errorKey = `${state.error || ""}\0${state.setup ? 1 : 0}`;
  if (errorKey !== lastErrorKey) {
    lastErrorKey = errorKey;
    errorBox.textContent = state.error || "";
    syncSetupBox(!!state.setup);
  }
  syncNotice();
  const parent = parentId ? renderTasksById.get(parentId) : undefined;
  if (snapshotReady && parentId && !parent) parentId = null;
  const subtaskKey = parent ? `p:${parent.id}:${parent.title}` : parentId === null ? "null" : "";
  if (subtaskKey !== lastSubtaskKey) {
    lastSubtaskKey = subtaskKey;
    const clearParent = () => { parentId = ""; render(); saveDrafts(); };
    subtaskOf.replaceChildren(...(parent ? [`Subtask of ${parent.title} `, button("×", clearParent, "Not a subtask"), el("span", { textContent: "This subtask is grouped under another card. You control its lifecycle." })]
      : parentId === null ? [button("Use no parent", clearParent)] : []));
  }
  // Rebuilt only when the list or active limits change, so an open dropdown is not closed by a status update.
  if (snapshotReady && draftAccount && !state.accounts.includes(draftAccount)) draftAccount = null;
  const now = Date.now();
  const limitsSig = activeLimitsKey(now);
  if (typeof lastTickLimitsSig !== "undefined") lastTickLimitsSig = limitsSig;
  const acctRefs = [state.accounts, state.activeAccount, state.externalProviders, draftAccount === null, accountBox.dataset.names, limitsSig, state.hostTimezone, state.hostTimeOffsets];
  if (!sameRefs(acctRefs, lastAccountRefs)) {
    const names = JSON.stringify([state.accounts, state.activeAccount, state.externalProviders, draftAccount === null, limitsSig, state.hostTimezone || "", state.hostTimeOffsets || null]);
    if (accountBox.dataset.names !== names) {
      const chosen = accountBox.dataset.limitSavedWant && state.accounts.includes(accountBox.dataset.limitSavedWant) ? accountBox.dataset.limitSavedWant : accountBox.value;
      const options = (list) => list.map((a) => {
        const lim = typeof accountLimit === "function" ? accountLimit(state, a, now) : undefined;
        if (lim && typeof limitOptionText === "function") {
          const text = limitOptionText(a, lim, state, now);
          return el("option", { value: a, textContent: text, title: text, disabled: true });
        }
        return el("option", { value: a, textContent: a });
      });
      const groups = [["Claude", state.accounts.filter((a) => !isCodex(a) && !externalProvider(a))],
        ["Codex", state.accounts.filter(isCodex)], ["Grok", state.accounts.filter((a) => externalProvider(a) === "grok")],
        ["Antigravity", state.accounts.filter((a) => externalProvider(a) === "antigravity")]].filter(([, list]) => list.length);
      const placeholder = !groups.length || draftAccount === null ? el("option", { value: "", textContent: "Select account" }) : null;
      const choices = groups.length === 1 ? options(groups[0][1]) : groups.map(([label, list]) => el("optgroup", { label }, ...options(list)));
      accountBox.replaceChildren(...(placeholder ? [placeholder, ...choices] : choices));
      const changedDefault = accountBox.dataset.active !== (state.activeAccount || "");
      const used = state.lastUsed?.account; // F140
      const wanted = draftAccount !== undefined ? draftAccount || "" : state.accounts.includes(used) ? used
        : changedDefault && state.accounts.includes(state.activeAccount) ? state.activeAccount
        : state.accounts.includes(chosen) ? chosen : state.activeAccount || state.accounts[0] || "";
      const wantLim = wanted && typeof accountLimit === "function" ? accountLimit(state, wanted, now) : undefined;
      if (wantLim) {
        const p = providerOf(wanted);
        const sameFree = state.accounts.find((a) => providerOf(a) === p && !accountLimit(state, a, now));
        accountBox.dataset.limitSavedWant = wanted;
        if (sameFree) {
          accountBox.value = sameFree;
          accountBox.dataset.limitFallback = sameFree;
          accountLimitNote.textContent = typeof limitFallbackNote === "function" ? limitFallbackNote(wanted, wantLim, sameFree, state, now) : "";
          accountLimitNote.hidden = !accountLimitNote.textContent;
        } else {
          accountBox.value = wanted;
          delete accountBox.dataset.limitFallback;
          const untils = state.accounts.filter((a) => providerOf(a) === p).map((a) => accountLimit(state, a, now)).filter((l) => l && l.untilKnown).map((l) => l.until);
          const firstUntil = untils.length ? Math.min(...untils) : undefined;
          const providerLabel = p === "codex" ? "Codex" : p === "grok" ? "Grok" : p === "antigravity" ? "Antigravity" : "Claude";
          accountLimitNote.textContent = typeof limitAllProviderNote === "function" ? limitAllProviderNote(providerLabel, firstUntil, state, now) : "";
          accountLimitNote.hidden = !accountLimitNote.textContent;
        }
      } else {
        accountBox.value = wanted;
        delete accountBox.dataset.limitSavedWant;
        delete accountBox.dataset.limitFallback;
        accountLimitNote.textContent = "";
        accountLimitNote.hidden = true;
      }
      accountBox.dataset.active = state.activeAccount || "";
      accountBox.dataset.names = names;
    }
    lastAccountRefs = [state.accounts, state.activeAccount, state.externalProviders, draftAccount === null, accountBox.dataset.names, limitsSig, state.hostTimezone, state.hostTimeOffsets];
  }
  if (state.orchestratorEnabled === false) orchestrator.box.checked = false;
  syncChoices();
  syncAsana();
  syncProfiles();
  syncObsidian();
  syncGithub();
  syncDraftBlock();
  if (typeof syncInstructionWarnings === "function") syncInstructionWarnings();
  orchestrator.label.hidden = !!selectedPlan || state.orchestratorEnabled === false;
  paintContextSource();
  updateRefinementControls();
  drawHelperToggles();
  syncComposerText();
  if (typeof syncAccountHeadroom === "function") syncAccountHeadroom();
  syncFiltersUi();

  // A review card waits in Running while cards under it still work (columnOf reads waitingOn).
  const childrenByParent = new Map();
  for (let i = 0; i < tasks.length; i++) {
    const t = tasks[i];
    if (!t.parentId) continue;
    let list = childrenByParent.get(t.parentId);
    if (!list) { list = []; childrenByParent.set(t.parentId, list); }
    list.push(t);
  }
  waitingOn = new Map();
  for (let i = 0; i < tasks.length; i++) {
    const t = tasks[i];
    if (t.status === "review") {
      const n = waitingOnCards(t, childrenByParent);
      if (n) waitingOn.set(t.id, n);
    }
  }
  if (snapshotReady && boardUi.sel && !renderTasksById.has(boardUi.sel)) { boardUi.sel = null; saveBoardUi(); } // its card was deleted

  const frame = mountLook();
  if (!frame) return;
  const impl = LOOK_IMPLS[frame.look];
  impl.sync?.(frame.mode, frame.slots);
  reportHostSearch();
  showLayer(accountsPop, boardUi.accounts);
  const key = columnsKey(state, taskSig);
  if (fromHost && key === drawnKey) { if (typeof syncMetaLord === "function") syncMetaLord(null); cardTerminals?.retryPending?.(lastVisibleCards); placeAccounts(); placeFilters(); return; }
  prepareRenderSigs();
  activeVisibleCards = new Set();
  const model = boardModel(frame.look, frame.mode);
  keepFocus(() => keepScroll(() => impl.update(model, frame.mode, frame.slots)));
  if (typeof syncMetaLord === "function") syncMetaLord(activeVisibleCards);
  // card() adds each card whose terminal it drew; the terminals of all others are disposed.
  const visible = activeVisibleCards;
  activeVisibleCards = null;
  lastVisibleCards = visible;
  cardTerminals?.prune(tasks, visible);
  cardTerminals?.retryPending?.(visible);
  drawnKey = key;
  placeAccounts();
  placeFilters();
}

let pendingMetaLordSettings = false;
window.addEventListener("message", (e) => {
  if (e.data.type === "metaLordConfigSaved") { mlConfigSaved(e.data); return; }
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
  if (e.data.cardAction) {
    const { type, id } = e.data.cardAction;
    if (type === "subtask") { parentId = id; saveDrafts(); openComposer(); }
    return;
  }
  if (e.data.boardAction) { // a button on the title bar of the view or tab (New task, Search cards), or Filters in the host's search box
    if (e.data.boardAction === "metaLordSettings") {
      if (snapshotReady) mlOpenPanel("params");
      else pendingMetaLordSettings = true;
    }
    else if (e.data.boardAction === "newTask") openComposer();
    else if (e.data.boardAction === "search") openSearch();
    else if (e.data.boardAction === "filters" && hostSearch) setUi({ filtersOpen: !boardUi.filtersOpen, accounts: false });
    return;
  }
  if (e.data.boardSearch) { hostSearchChanged(e.data.boardSearch); return; } // the host's search box (Lanes)
  if (e.data.created) {
    if (pendingCreates.delete(e.data.created)) saveDrafts();
    if (boardUi.compose) closeComposer(); // the task was added: the composer has done its job
    return;
  }
  if (e.data.accountActionComplete) { switchingAccount = undefined; renderAccounts(); return; }
  if (e.data.selectedPlan) {
    if (!planSetup) return;
    selectedPlan ||= { draft: promptBox.value, account: accountBox.value, model: modelBox.dataset.want, effort: effortBox.dataset.want, permission: permissionBox.dataset.want, orchestrator: orchestrator.box.checked, planFirst: planFirst.box.checked, cardTerminal: cardTerminal.box.checked, profile: profileBox.dataset.want };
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
      const entry = { message: pending.message, issue: e.data.createContextIssue, refinement: pending.refinement };
      if (m.createId === latestCreate && !selectedPlan && pending.emptyForm === createFormKey()) restoreCreate(entry);
      else { refusedCreates.set(m.createId, entry); capMap(refusedCreates); saveDrafts(); }
    } else if (m.type === "create") {
      pendingTitle = typeof m.title === "string" ? m.title : ""; promptBox.value = m.prompt || ""; parentId = m.parentId || ""; grow(promptBox);
      saveDrafts(); render(); refreshRefinement("new");
    } else return;
    syncComposerText();
  if (typeof syncAccountHeadroom === "function") syncAccountHeadroom();
  syncFiltersUi(); openComposer(); // the refused draft is back in the composer, or listed there to restore
    return;
  }
  if (e.data.builtPrompt) { // F180: a prompt button's prompt, written by the board with no model, replaces the prompt box. Nothing is started.
    if (typeof e.data.builtPrompt.text === "string") { applyBuiltPrompt(e.data.builtPrompt); if (typeof syncAccountHeadroom === "function") syncAccountHeadroom(); syncFiltersUi(); }
    return;
  }  if (e.data.promptChecked) { // F180: which of the parts the words found bear on that prompt, as one small model call judged; they join it now.
    if (typeof e.data.promptChecked.token === "string") applyPromptChecked(e.data.promptChecked);
    return;
  }
  if (typeof e.data.insertPrompt === "string") {
    // Load handoff (F101): the picked doc's text, under a "<!-- handoff: <path> -->" line, replaces the prompt box. Nothing is started.
    openComposer();
    if (selectedPlan) { send("cancelPlan"); leavePlan(); }
    promptBox.value = e.data.insertPrompt; grow(promptBox); promptBox.focus(); saveDrafts();
    syncComposerText();
  if (typeof syncAccountHeadroom === "function") syncAccountHeadroom();
  syncFiltersUi();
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
  if (e.data.type === "statePatch") {
    const p = e.data;
    if (p.baseRev !== stateRev) {
      send("requestFullState");
      return;
    }
    const prevTasks = state.tasks || [];
    const removed = p.remove?.length ? new Set(p.remove) : null;
    const nextTasks = removed ? prevTasks.filter((t) => !removed.has(t.id)) : prevTasks.slice();
    if (p.upsert?.length) {
      const idxById = new Map();
      for (let i = 0; i < nextTasks.length; i++) idxById.set(nextTasks[i].id, i);
      for (let i = 0; i < p.upsert.length; i++) {
        const task = p.upsert[i];
        const idx = idxById.get(task.id);
        if (idx !== undefined) nextTasks[idx] = task;
        else { idxById.set(task.id, nextTasks.length); nextTasks.push(task); }
      }
    }
    const { type, rev, baseRev, upsert, remove, ...rest } = p;
    state = { ...state, ...rest, tasks: nextTasks };
    stateRev = typeof rev === "number" ? rev : stateRev + 1;
  } else {
    state = e.data;
    stateRev = typeof e.data.rev === "number" ? e.data.rev : 0;
  }
  snapshotReady = !state.error;
  if (snapshotReady) carryDraftPicks(); // F53: once, after the host has said which picks it holds
  if (snapshotReady) startOnLastUsed();
  if (selectedPlan && planSetup) {
    const choices = JSON.stringify([state.accounts, state.codex, state.externalProviders, state.acpCatalogs, state.grokModels, state.grokEfforts, state.antigravityModels, state.antigravityEfforts, state.antigravityListed, state.limits, (state.tasks || []).map((t) => [t.id, t.title])]);
    if (choices !== planSetup.element.dataset.choices) { planSetup.element.dataset.choices = choices; planSetup.updateState(state); }
  }
  cardTerminals?.prune(state.tasks || []);
  forgetDeleted();
  document.body.classList.toggle("no-dictation", !state.dictation);
  render(true);
  if (pendingMetaLordSettings && snapshotReady) {
    pendingMetaLordSettings = false;
    mlOpenPanel("params");
  }
  let prunedCreates = false;
  if (pendingCreates.size) {
    const cutoff = Date.now() - PENDING_CREATE_TTL_MS;
    for (const [id, entry] of pendingCreates) {
      if (entry?.at && entry.at < cutoff) { pendingCreates.delete(id); prunedCreates = true; }
    }
    if (prunedCreates && latestCreate && !pendingCreates.has(latestCreate)) latestCreate = undefined;
  }
  saveDrafts(!prunedCreates);
  const micKey = `${recording}\0${state.dictation || ""}`;
  if (micKey !== lastMicKey) { lastMicKey = micKey; paintMics(); }
});
// Drop saved section state for cards and accounts that were deleted.
function forgetDeleted() {
  if (state.error) return; // no board: nothing was deleted
  const hasCardState = agentToggle.size || startIn.size || resumeIn.size || approvalDrafts.size
    || openPrompts.size || showAll.size || detailOpen.size || runOpen.size || profileOpen.size || briefOpen.size || openWhy.size;
  const kept = (hasCardState || boardUi.pinned.length) ? new Set() : null;
  const tasks = state.tasks || [];
  if (kept) for (let i = 0; i < tasks.length; i++) kept.add(tasks[i].id);
  if (hasCardState) {
    for (const map of [agentToggle, startIn, resumeIn, approvalDrafts]) {
      if (!map.size) continue;
      for (const id of map.keys()) if (!kept.has(id)) map.delete(id);
    }
    for (const set of [openPrompts, showAll, detailOpen, runOpen, profileOpen, briefOpen]) {
      if (!set.size) continue;
      for (const id of set) if (!kept.has(id)) set.delete(id);
    }
    if (openWhy.size) {
      for (const key of openWhy) {
        const space = key.indexOf(" ");
        if (space > 0 && !kept.has(key.slice(0, space))) openWhy.delete(key);
      }
    }
  }
  if (loginOpen.size && Array.isArray(state.accountRows)) {
    const activeAccounts = new Set();
    for (let i = 0; i < state.accountRows.length; i++) {
      const r = state.accountRows[i];
      activeAccounts.add(`${r.provider || "claude"}:${r.configDir}`);
    }
    for (const id of loginOpen) {
      if (!activeAccounts.has(id)) loginOpen.delete(id);
    }
  }
  if (kept) {
    const prevPinned = boardUi.pinned.length;
    if (prevPinned) boardUi.pinned = boardUi.pinned.filter((id) => kept.has(id));
    if (boardUi.pinned.length !== prevPinned) saveBoardUi();
  }
}
// Mount the GitHub issue selector into the composer's context field without touching compose.js.
if (typeof linkField !== "undefined" && typeof githubControls !== "undefined" && !githubControls.parentElement) {
  linkField.insertBefore(githubControls, contextSourceBox);
  linkField.insertBefore(githubHint, contextSourceBox);
}
// The frame and its persistent nodes (composer, accounts, search, notice) are in the page from the start; the first state fills them.
mountLook();
send("ready", { planSetupOpen: savedDrafts.planSetupOpen === true });
