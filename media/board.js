// Entomatical board, drawing: render(), mountLook(), host message listener, forgetDeleted and ready message. Loaded last.
let mounted = null, drawnKey = "", lastVisibleCards = null, stateRev = 0, lastRenderedLimitsSig = "";
let lastErrorKey = "\0", lastSubtaskKey = "\0", lastAccountRefs = null, lastMicKey = "\0";
let indexedTasks, indexedLive, indexedOwn, indexedFirstTurn, indexedPanelFirstTurn;
let hostRenderFrame, lastPlanChoiceRefs, columnInputs, columnKey, lastDrawnTasks;

// Task patches replace the array only when cards change. Compare that reference at draw time
// so a one-card update doesn't hash every task or the unrelated settings and catalogs.
function currentColumnsKey() {
  const refs = [];
  for (const key of Object.keys(state)) {
    if (key === "tasks" || NON_COLUMN_KEYS.has(key)) continue;
    refs.push(key, key === "asana" || key === "obsidian" ? !!state[key] : state[key]);
  }
  if (!sameRefs(refs, columnInputs)) { columnInputs = refs; columnKey = columnsKey({ ...state, tasks: undefined }); }
  return columnKey;
}
const planSetupState = () => ({ ...state, tasks: (state.tasks || []).filter((t) => !t.nativeSubagent) });
function syncPlanChoices() {
  if (!selectedPlan || !planSetup) return;
  const catalogs = [state.accounts, state.codex, state.externalProviders, state.acpCatalogs, state.claudeModels, state.claudeEfforts,
    state.defaultModels, state.grokModels, state.grokEfforts, state.antigravityModels, state.antigravityEfforts, state.antigravityListed,
    state.limits, state.hostTimezone, state.hostTimeOffsets, activeLimitsKey()];
  const refs = [...catalogs, state.tasks];
  if (planSetup.element.dataset.choices && sameRefs(lastPlanChoiceRefs, refs)) return;
  lastPlanChoiceRefs = refs;
  const available = planSetupState(), choices = stateHash([...catalogs, available.tasks.map((t) => [t.id, t.title])]);
  if (choices !== planSetup.element.dataset.choices) { planSetup.element.dataset.choices = choices; planSetup.updateState(available); }
}
function syncRenderIndexes() {
  if (indexedTasks !== state.tasks) {
    indexedTasks = state.tasks;
    const tasks = state.tasks || [], childrenByParent = new Map();
    renderTasksById = new Map(); waitingOn = new Map();
    for (const t of tasks) {
      renderTasksById.set(t.id, t);
      if (t.parentId) { const s = childrenByParent.get(t.parentId); if (s) s.push(t); else childrenByParent.set(t.parentId, [t]); }
    }
    for (const t of tasks) { if (t.status === "review") { const c = waitingOnCards(t, childrenByParent); if (c) waitingOn.set(t.id, c); } }
  }
  if (indexedLive !== state.live) { indexedLive = state.live; renderLiveSet = new Set(indexedLive); }
  if (indexedOwn !== state.own) { indexedOwn = state.own; renderOwnSet = new Set(indexedOwn); }
  if (indexedFirstTurn !== state.firstTurn) { indexedFirstTurn = state.firstTurn; renderFirstTurnSet = new Set(indexedFirstTurn); }
  if (indexedPanelFirstTurn !== state.panelFirstTurn) { indexedPanelFirstTurn = state.panelFirstTurn; renderPanelFirstTurnSet = new Set(indexedPanelFirstTurn); }
}
function mountLook() {
  const look = currentLook(), mode = currentMode(), impl = LOOK_IMPLS[look];
  if (!impl) return null;
  if (mounted?.look !== look || mounted.mode !== mode) {
    keepFocus(() => {
      promptBox.style.minHeight = "";
      boardRoot.replaceChildren();
      boardRoot.dataset.look = look; boardRoot.dataset.mode = mode;
      const slots = impl.mount(boardRoot, mode), scrollRegions = [...boardRoot.querySelectorAll("[data-scroll]")];
      trackScrollRegions(scrollRegions);
      mounted = { look, mode, slots, scrollRegions };
      boardRoot.append(accountsPop, filterPop);
      if (typeof mountMetaLordOverlays === "function") mountMetaLordOverlays(boardRoot);
      if (typeof mountChatBoardOverlays === "function") mountChatBoardOverlays(boardRoot);
    });
    drawnKey = ""; lastVisibleCards = null;
  }
  return mounted;
}

let lastSyncedHostState = null, lastSyncedBoardVisibility = undefined, hadThemePreview = false;
function syncAccountSelect(now, limitsSig) {
  const acctRefs = [state.accounts, state.activeAccount, state.externalProviders, draftAccount === null, accountBox.dataset.names, limitsSig, state.hostTimezone, state.hostTimeOffsets];
  if (sameRefs(acctRefs, lastAccountRefs)) return;
  const names = JSON.stringify([state.accounts, state.activeAccount, state.externalProviders, draftAccount === null, limitsSig, state.hostTimezone || "", state.hostTimeOffsets || null]);
  if (accountBox.dataset.names !== names) {
    const chosen = accountBox.dataset.limitSavedWant && state.accounts.includes(accountBox.dataset.limitSavedWant) ? accountBox.dataset.limitSavedWant : accountBox.value;
    const options = (list) => optList(list.map((a) => {
      const lim = typeof accountLimit === "function" ? accountLimit(state, a, now) : undefined;
      if (lim && typeof limitOptionText === "function") { const text = limitOptionText(a, lim, state, now); return [a, text, true, text]; }
      return [a, a];
    }));
    const groups = [["Claude", state.accounts.filter((a) => !isCodex(a) && !externalProvider(a))], ["Codex", state.accounts.filter(isCodex)],
      ["Grok", state.accounts.filter((a) => externalProvider(a) === "grok")], ["Antigravity", state.accounts.filter((a) => externalProvider(a) === "antigravity")]].filter(([, list]) => list.length);
    const placeholder = !groups.length || draftAccount === null ? el("option", { value: "", textContent: "Select account" }) : null;
    accountBox.replaceChildren(...(placeholder ? [placeholder] : []), ...(groups.length === 1 ? options(groups[0][1]) : groups.map(([label, list]) => el("optgroup", { label }, ...options(list)))));
    const changedDefault = accountBox.dataset.active !== (state.activeAccount || ""), used = state.lastUsed?.account;
    const wanted = draftAccount !== undefined ? draftAccount || "" : state.accounts.includes(used) ? used
      : changedDefault && state.accounts.includes(state.activeAccount) ? state.activeAccount
      : state.accounts.includes(chosen) ? chosen : state.activeAccount || state.accounts[0] || "";
    const wantLim = wanted && typeof accountLimit === "function" ? accountLimit(state, wanted, now) : undefined;
    accountBox.value = wanted;
    if (wantLim) {
      const p = providerOf(wanted), sameFree = state.accounts.find((a) => providerOf(a) === p && !accountLimit(state, a, now));
      accountBox.dataset.limitSavedWant = wanted;
      if (sameFree) {
        accountBox.value = accountBox.dataset.limitFallback = sameFree;
        accountLimitNote.textContent = typeof limitFallbackNote === "function" ? limitFallbackNote(wanted, wantLim, sameFree, state, now) : "";
      } else {
        delete accountBox.dataset.limitFallback;
        const untils = state.accounts.filter((a) => providerOf(a) === p).map((a) => accountLimit(state, a, now)).filter((l) => l && l.untilKnown).map((l) => l.until);
        const provName = p === "codex" ? "Codex" : ACP_NAMES[p] || "Claude";
        accountLimitNote.textContent = typeof limitAllProviderNote === "function" ? limitAllProviderNote(provName, untils.length ? Math.min(...untils) : undefined, state, now) : "";
      }
      accountLimitNote.hidden = !accountLimitNote.textContent;
    } else {
      delete accountBox.dataset.limitSavedWant; delete accountBox.dataset.limitFallback;
      accountLimitNote.textContent = ""; accountLimitNote.hidden = true;
    }
    accountBox.dataset.active = state.activeAccount || ""; accountBox.dataset.names = names;
  }
  lastAccountRefs = [state.accounts, state.activeAccount, state.externalProviders, draftAccount === null, accountBox.dataset.names, limitsSig, state.hostTimezone, state.hostTimeOffsets];
}

function render(fromHost = false) {
  if (hostRenderFrame !== undefined) { cancelAnimationFrame(hostRenderFrame); hostRenderFrame = undefined; }
  if (fromHost && copyOnSelect?.holding()) { renderHeld = true; return; }
  const hostChanged = fromHost || state !== lastSyncedHostState;
  lastSyncedHostState = state;
  const preview = boardThemePreview();
  if (hostChanged || preview || hadThemePreview) {
    hadThemePreview = !!preview;
    applyAgentColors(preview?.agentColors ?? state.agentColors);
    applyUsageMeterSettings(state.usageMeter);
    if (applyAppearance(preview?.appearance ?? state.appearance)) { drawnKey = ""; if (lastWidth) lastMode = lastWidth < NARROW_BELOW ? "narrow" : "wide"; }
  }
  const tasks = state.tasks || [];
  const now = Date.now(), limitsSig = activeLimitsKey(now), limitsChanged = limitsSig !== lastRenderedLimitsSig;
  lastRenderedLimitsSig = limitsSig;
  if (typeof lastTickLimitsSig !== "undefined") lastTickLimitsSig = limitsSig;
  syncRenderIndexes();
  if (hostChanged || boardUi.accounts || limitsChanged) renderAccounts();
  paintUsage();
  const errorKey = `${state.error || ""}\0${state.setup ? 1 : 0}\0${state.newerVersion || ""}`;
  if (errorKey !== lastErrorKey) { lastErrorKey = errorKey; errorBox.textContent = state.error || ""; syncSetupBox(!!state.setup); syncNotice(); }
  else syncNotice();
  const parent = parentId ? renderTasksById.get(parentId) : undefined;
  if (snapshotReady && parentId && !parent) parentId = null;
  const subtaskKey = parent ? `p:${parent.id}:${parent.title}` : parentId === null ? "null" : "";
  if (subtaskKey !== lastSubtaskKey) {
    lastSubtaskKey = subtaskKey;
    const clearParent = () => { parentId = ""; render(); saveDrafts(); };
    subtaskOf.replaceChildren(...(parent ? [`Subtask of ${parent.title} `, button("×", clearParent, "Not a subtask"), el("span", { textContent: "This subtask is grouped under another card. You control its lifecycle." })]
      : parentId === null ? [button("Use no parent", clearParent)] : []));
  }
  if (snapshotReady && draftAccount && !state.accounts.includes(draftAccount)) draftAccount = null;
  if (hostChanged || boardUi.compose || limitsChanged) {
    syncAccountSelect(now, limitsSig);
    syncChoices(); syncAsana(); syncProfiles(); syncObsidian(); syncGithub(); syncDraftBlock();
    if (typeof syncInstructionWarnings === "function") syncInstructionWarnings();
    if (typeof syncDuplicateWarning === "function") syncDuplicateWarning();
    paintContextSource(); updateRefinementControls(); drawHelperToggles(); syncComposerText(); syncPromptButtons(); syncPromptEditor();
    if (typeof syncAccountHeadroom === "function") syncAccountHeadroom();
  }
  if (typeof syncPrListDialog === "function") syncPrListDialog();
  syncFiltersUi();
  if (snapshotReady && boardUi.sel && !renderTasksById.has(boardUi.sel)) { boardUi.sel = null; saveBoardUi(); }
  const frame = mountLook();
  if (!frame) return;
  LOOK_IMPLS[frame.look].sync?.(frame.mode, frame.slots);
  reportHostSearch(); showLayer(accountsPop, boardUi.accounts);
  const open = renderTasksById.get(boardUi.sel), hr = open?.status === "queued" && !open.sessionId && typeof accountHeadroomFor === "function" ? accountHeadroomFor(open.account || state.activeAccount) : undefined;
  const openAsk = open ? state.metaLord?.finishAsks?.find((a) => a.cardId === open.id) : undefined;
  const key = `${currentColumnsKey()}\0${state.setup ? 1 : 0}${snapshotReady ? 1 : 0}\0${hr?.text || ""}\0${hr?.nextResetAt || ""}\0${openAsk?.turn || ""}\0${limitsSig}`;
  if (fromHost && state.tasks === lastDrawnTasks && key === drawnKey) { if (typeof syncMetaLord === "function") syncMetaLord(null); if (typeof syncChatBoard === "function") syncChatBoard(); cardTerminals?.retryPending?.(lastVisibleCards); placeAccounts(); placeFilters(); return; }
  prepareRenderSigs(); activeVisibleCards = new Set();
  keepFocus(() => keepScroll(() => LOOK_IMPLS[frame.look].update(boardModel(frame.look, frame.mode), frame.mode, frame.slots)));
  if (hostChanged || state.boardVisibility !== lastSyncedBoardVisibility) { lastSyncedBoardVisibility = state.boardVisibility; syncBoardControls(boardRoot); }
  if (menuFor?.anchor.closest("[data-board-control][hidden]")) shutActionMenu(false);
  if (renderLiveSet.size) paintLiveSeconds(boardRoot, true);
  if (typeof syncMetaLord === "function") syncMetaLord(activeVisibleCards);
  if (typeof syncChatBoard === "function") syncChatBoard();
  const visible = activeVisibleCards; activeVisibleCards = null; lastVisibleCards = visible;
  cardTerminals?.prune(tasks, visible); cardTerminals?.retryPending?.(visible);
  drawnKey = key; lastDrawnTasks = tasks; placeAccounts(); placeFilters();
}

let pendingMetaLordSettings = false;
window.addEventListener("message", (e) => {
  const d = e.data;
  if (!d || typeof d !== "object") return;
  if (d.type === "longHorizonPreview") { previewHorizonCase(d); return; }
  if (d.type === "longHorizonSaved") { finishHorizonSave(d); return; }
  if (hostRenderFrame !== undefined && d.type !== "statePatch" && !Array.isArray(d.tasks)) render(true);
  if (d.type === "terminalFocus" && d.id !== boardUi.sel && openCard(d.id)) { requestAnimationFrame(() => cardTerminals?.message(d)); return; }
  if (cardTerminals?.message(d)) return;
  if (d.refinement) {
    const r = d.refinement, current = refinements.get(r.target);
    if (!current || current.requestId !== r.requestId || (!current.pending && !current.error) || (r.error && !current.pending)) return;
    if (r.error && current.previous) refinements.set(r.target, { ...current.previous, notice: `${r.error} Your answers are kept.` });
    else { const { previous, ...rest } = current; refinements.set(r.target, { ...rest, ...r, error: r.error, pending: false }); }
    saveDrafts(); refreshRefinement(r.target); return;
  }
  if (d.refinementMode) {
    const s = d.refinementMode, current = refinements.get(s.target);
    if (current?.pending && current.requestId === s.requestId) { current.handoff = s.handoff; saveDrafts(); refreshRefinement(s.target); }
    return;
  }
  if (d.cardAction) {
    const { type, id } = d.cardAction;
    if (type === "subtask") { parentId = id; saveDrafts(); openComposer(); }
    if (type === "resume") { const task = renderTasksById.get(id); if (task) resumeFromCard(task); }
    return;
  }
  if (d.boardAction) {
    const a = d.boardAction;
    if (a === "metaLordSettings") { if (snapshotReady) mlOpenPanel(); else pendingMetaLordSettings = true; }
    else if (a === "newTask") openComposer();
    else if (a === "focus") {
      const target = (boardUi.compose && isShown(promptBox) ? promptBox : null) || (boardUi.sel && firstShown(`[data-id="${cssEsc(boardUi.sel)}"] button.tt`)) || firstShown("[data-id] button.tt");
      if (target) target.focus(); else { boardRoot.tabIndex = -1; boardRoot.focus(); }
    } else if (a === "pullRequests") { if (typeof openPrListDialog === "function") openPrListDialog(); }
    else if (a === "editPromptTemplates") openPromptEditor();
    else if (a === "editBoardThemes") openBoardThemeEditor();
    else if (a === "search") openSearch();
    else if (a === "filters" && hostSearch && boardControlVisible("filters")) setUi({ filtersOpen: !boardUi.filtersOpen, accounts: false });
    return;
  }
  if (d.boardSearch) { hostSearchChanged(d.boardSearch); return; }
  if (d.promptTemplateResult) { applyPromptTemplateResult(d.promptTemplateResult); return; }
  if (d.boardThemeResult) { applyBoardThemeResult(d.boardThemeResult); return; }
  if (d.prPreview) { if (typeof applyPrPreview === "function") applyPrPreview(d.prPreview); return; }
  if (d.prCreated) { if (typeof applyPrCreated === "function") applyPrCreated(d.prCreated); return; }
  if (d.prCreateError) { if (typeof applyPrCreateError === "function") applyPrCreateError(d.prCreateError); return; }
  if (d.prCommentsLoaded) { if (typeof applyPrCommentsLoaded === "function") applyPrCommentsLoaded(d.prCommentsLoaded); return; }
  if (d.prCommentsSent) { if (typeof applyPrCommentsSent === "function") applyPrCommentsSent(d.prCommentsSent); return; }
  if (d.prCommentsError) { if (typeof applyPrCommentsError === "function") applyPrCommentsError(d.prCommentsError); return; }
  if (d.prCardCreated) { if (typeof prListDialog !== "undefined" && prListDialog.open) prListDialog.close(); if (d.prCardCreated.taskId) openCard(d.prCardCreated.taskId, { focus: true }); return; }
  if (d.created) {
    const pending = pendingCreates.get(d.created);
    if (!pending) return;
    pendingCreates.delete(d.created); saveDrafts();
    if (boardUi.compose && !selectedPlan && d.created === latestCreate && pending.emptyForm === createFormKey()) closeComposer();
    return;
  }
  if (d.accountActionComplete) { switchingAccount = undefined; renderAccounts(); return; }
  if (d.finishActionComplete) { if (finishClicked.delete(d.finishActionComplete)) { drawnKey = ""; render(); } return; }
  if (d.selectedPlan) {
    if (!planSetup) return;
    selectedPlan ||= { draft: promptBox.value, account: accountBox.value, ...readWants(), planFirst: planFirst.box.checked, cardTerminal: cardTerminal.box.checked, profile: profileBox.dataset.want };
    try { planSetup.load(d.selectedPlan, planSetupState()); delete planSetup.element.dataset.choices; taskForm.hidden = true; saveDrafts(); openComposer(); }
    catch (error) { send("cancelPlan"); leavePlan(); errorBox.textContent = `Cannot load this plan: ${error.message}`; syncNotice(); }
    return;
  }
  if (d.planValidation) { planSetup?.validation(d.planValidation); return; }
  if (d.planPresets) { if (d.planPresets.selectionId === planSetup?.getSelection()?.selectionId) planSetup.setPresets(d.planPresets.presets); return; }
  if (d.planStarted) { leavePlan(); return; }
  if (d.planReady) { if (selectedPlan && planSetup) planSetup.setDraft(planSetup.getDraft()); return; }
  if (d.failed) {
    const m = d.failed;
    if (m.type === "accountUse") { switchingAccount = undefined; renderAccounts(); }
    if (m.type === "finish") { if (finishClicked.delete(m.id)) { drawnKey = ""; render(); } return; }
    if (["start", "stop", "resume"].includes(m.type)) { if (m.id) actionResetRev.set(m.id, (actionResetRev.get(m.id) || 0) + 1); drawnKey = ""; render(); return; }
    if (m.type === "chatPost") { if (typeof cbRestoreFailed === "function") cbRestoreFailed(m); return; }
    if (m.type === "create" && m.createId) {
      const pending = pendingCreates.get(m.createId);
      if (!pending) return;
      pendingCreates.delete(m.createId);
      const entry = { message: pending.message, issue: d.createContextIssue, refinement: pending.refinement };
      if (m.createId === latestCreate && !selectedPlan && pending.emptyForm === createFormKey()) restoreCreate(entry);
      else { refusedCreates.set(m.createId, entry); capMap(refusedCreates); saveDrafts(); }
    } else if (m.type === "create") {
      pendingTitle = typeof m.title === "string" ? m.title : ""; promptBox.value = m.prompt || ""; parentId = m.parentId || ""; grow(promptBox);
      saveDrafts(); render(); refreshRefinement("new");
    } else return;
    syncComposerText(); if (typeof syncAccountHeadroom === "function") syncAccountHeadroom(); syncFiltersUi(); openComposer();
    return;
  }
  if (d.builtPrompt) { if (typeof d.builtPrompt.text === "string") { applyBuiltPrompt(d.builtPrompt); if (typeof syncAccountHeadroom === "function") syncAccountHeadroom(); syncFiltersUi(); } return; }
  if (d.promptChecked) { if (typeof d.promptChecked.token === "string") applyPromptChecked(d.promptChecked); return; }
  if (typeof d.insertPrompt === "string") {
    openComposer(); if (selectedPlan) { send("cancelPlan"); leavePlan(); }
    promptBox.value = d.insertPrompt; grow(promptBox); promptBox.focus(); saveDrafts();
    syncComposerText(); if (typeof syncAccountHeadroom === "function") syncAccountHeadroom(); syncFiltersUi();
    return;
  }
  if (d.attached) { openComposer(); insertAttached(String(d.attached.text || "")); return; }
  if ("dictating" in d) {
    recording = d.dictating || ""; if (!recording) liveText = "";
    if (!recording || recording === "starting") dropDictation = false;
    paintMics(); reportFocusState(); return;
  }
  const live = typeof d.dictatedLive === "string";
  if (live || typeof d.dictated === "string") {
    if (dropDictation) return;
    if (!boardUi.compose) openComposer();
    const box = promptBox, text = live ? d.dictatedLive : d.dictated;
    const head = (liveText && box.value.endsWith(liveText) ? box.value.slice(0, -liveText.length) : box.value).trimEnd();
    box.value = `${head ? `${head} ` : ""}${text}`; liveText = live ? text : "";
    box.dispatchEvent(new Event("input")); box.focus(); return;
  }
  if (d.type === "statePatch") {
    if (d.baseRev !== stateRev) { send("requestFullState"); return; }
    const { type, rev, baseRev, upsert, remove, order, ...rest } = d;
    let nextTasks = state.tasks || [];
    if (upsert?.length === 1 && !remove?.length && order === undefined) {
      // A single update preserves the host order. Copy the array without rebuilding the whole id map.
      const task = upsert[0], index = nextTasks.findIndex((t) => t.id === task.id);
      nextTasks = nextTasks.slice();
      nextTasks[index < 0 ? nextTasks.length : index] = task;
    } else if (remove?.length || upsert?.length || order !== undefined) {
      const byId = new Map(nextTasks.map((t) => [t.id, t]));
      for (const id of remove || []) byId.delete(id);
      for (const task of upsert || []) byId.set(task.id, task);
      if (order !== undefined) {
        if (!Array.isArray(order) || order.length !== byId.size || new Set(order).size !== byId.size || order.some((id) => typeof id !== "string" || !byId.has(id))) { send("requestFullState"); return; }
        nextTasks = order.map((id) => byId.get(id));
      } else nextTasks = [...byId.values()];
    }
    state = { ...state, ...rest, tasks: nextTasks };
    stateRev = typeof rev === "number" ? rev : stateRev + 1;
  } else if (Array.isArray(d.tasks)) { state = d; stateRev = typeof d.rev === "number" ? d.rev : 0; }
  else return;
  if (finishClicked.size && Array.isArray(state.tasks)) for (const t of state.tasks) if (finishClicked.has(t.id) && (t.finishing || !t.worktree || t.status === "done")) finishClicked.delete(t.id);
  snapshotReady = !state.error; reportFocusState();
  if (snapshotReady) { carryDraftPicks(); startOnLastUsed(); }
  if (boardUi.sel) { const selTask = (state.tasks || []).find((t) => t.id === boardUi.sel); if (selTask?.summaryOnly) send("hydrateCard", { id: selTask.id }); }
  syncPlanChoices(); cardTerminals?.prune(state.tasks || []); forgetDeleted();
  document.body.classList.toggle("no-dictation", !state.dictation);
  if (d.type === "statePatch" && !("look" in d) && !pendingMetaLordSettings && typeof requestAnimationFrame === "function") {
    if (hostRenderFrame === undefined) hostRenderFrame = requestAnimationFrame(() => { hostRenderFrame = undefined; render(true); });
  } else render(true);
  if (pendingMetaLordSettings && snapshotReady) { pendingMetaLordSettings = false; mlOpenPanel(); }
  let prunedCreates = false;
  if (pendingCreates.size) {
    const cutoff = Date.now() - PENDING_CREATE_TTL_MS;
    for (const [id, entry] of pendingCreates) if (entry?.at && entry.at < cutoff) { pendingCreates.delete(id); prunedCreates = true; }
    if (prunedCreates && latestCreate && !pendingCreates.has(latestCreate)) latestCreate = undefined;
  }
  saveDrafts(!prunedCreates);
  const micKey = `${recording}\0${state.dictation || ""}\0${boardControlVisible("dictate")}`;
  if (micKey !== lastMicKey) { lastMicKey = micKey; paintMics(); }
});
function forgetDeleted() {
  if (state.error) return;
  const hasCardState = agentToggle.size || startIn.size || resumeIn.size || approvalDrafts.size || planAnswerDrafts.size || actionResetRev.size || openPrompts.size || showAll.size || finishClicked.size || detailOpen.size || profileOpen.size || briefOpen.size || openWhy.size;
  const kept = hasCardState || boardUi.pinned.length ? new Set((state.tasks || []).map((t) => t.id)) : null;
  if (hasCardState) {
    for (const map of [agentToggle, startIn, resumeIn, approvalDrafts, planAnswerDrafts, actionResetRev]) if (map.size) for (const id of map.keys()) if (!kept.has(id)) map.delete(id);
    for (const set of [openPrompts, showAll, finishClicked, detailOpen, profileOpen, briefOpen]) if (set.size) for (const id of set) if (!kept.has(id)) set.delete(id);
    for (const key of openWhy) { const sp = key.indexOf(" "); if (sp > 0 && !kept.has(key.slice(0, sp))) openWhy.delete(key); }
  }
  if (loginOpen.size && Array.isArray(state.accountRows)) {
    const active = new Set(state.accountRows.map((r) => `${r.provider || "claude"}:${r.configDir}`));
    for (const id of loginOpen) if (!active.has(id)) loginOpen.delete(id);
  }
  if (kept && boardUi.pinned.length) {
    const next = boardUi.pinned.filter((id) => kept.has(id));
    if (next.length !== boardUi.pinned.length) { boardUi.pinned = next; saveBoardUi(); }
  }
}
mountLook();
send("ready", { planSetupOpen: savedDrafts.planSetupOpen === true, composeOpen: isComposeOpen(), ...(boardUi.sel ? { sel: boardUi.sel } : {}) });
