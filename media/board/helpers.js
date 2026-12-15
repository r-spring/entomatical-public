// Entomatical board, helpers: Refine draft, the action menu, and the helper chain. Loaded after drafts.js.
const refinementSelection = () => ({ account: accountBox.value, model: modelBox.value, effort: effortBox.value });
const helperModel = (account) => externalProvider(account) ? "the agent's default model" : (isCodex(account) ? state.helperModels?.codex : state.helperModels?.claude || "fable · max effort");
const PICK_HINT = "Right-click to pick another provider, model or effort.";
const FINISH_PICK_HINT = "Right-click to pick another provider, model, effort or permission mode.";
const NO_PERMISSIONS = "This helper runs without tools, so it has no permission mode.";
const NO_GROK_MODELS = { label: "grok models has listed no models for this profile yet; check its sign-in." };
const FINISH_STOP = "Stop at a conflict";
const FINISH_BYPASS_NOTE = "On this account the conflict resolver runs only with Bypass permissions, because nothing can keep it from pushing here. The commit message is written here either way.";
const FINISH_CLAUDE_PERMISSIONS = ["edits", "auto", "bypass"];
const finishBypassKey = (provider) => `bypass-${provider}`;
const providerOf = (account) => isCodex(account) ? "codex" : externalProvider(account) || "claude";
const actionPick = (action) => state.actionPicks?.[action] || {};
const finishAccount = () => { const a = actionPick("finish").account; return a && state.accounts.includes(a) && providerOf(a) !== "claude" ? a : undefined; };
const rawPickedAccount = (action) => { const a = actionPick(action).account; return action === "finish" ? finishAccount() : a && state.accounts.includes(a) ? a : undefined; };
function pickedAccount(action, own) {
  const saved = rawPickedAccount(action);
  if (!saved) return own;
  const now = Date.now(), lim = typeof accountLimit === "function" ? accountLimit(state, saved, now) : undefined;
  if (!lim) return saved;
  const p = providerOf(saved);
  return state.accounts.find((a) => providerOf(a) === p && !accountLimit(state, a, now)) || saved;
}
function finishPermission(provider) {
  const p = actionPick("finish").permission;
  return provider === "claude" ? (FINISH_CLAUDE_PERMISSIONS.includes(p) ? p : "") : (p === finishBypassKey(provider) ? p : "");
}
const pickedModel = (action, provider) => { const p = actionPick(action); return p.provider === provider && (p.model || p.effort) ? p : undefined; };
const pickModels = (provider, account) => provider === "claude" ? claudeModels() : provider === "codex" ? (state.codex?.models || []).map((m) => [m.model, hiddenMark(m, m.label || m.model)]) : provider === "grok" ? grokChoices(account) : agyChoices(account);
const pickedId = (provider, model) => provider === "codex" && model ? codexShort(model)?.id || model : provider === "claude" && model ? state.claudeIds?.[model] || model : model;
function pickEfforts(provider, account, model) {
  if (provider === "claude") return claudeEffortsOf(model).map((e) => [e, e]);
  if (provider === "codex") return (model ? codexModel(codexShort(model)?.id || model)?.efforts || [] : [...new Set((state.codex?.models || []).flatMap((m) => m.efforts))]).map((e) => [e, e]);
  return provider === "grok" ? grokEffortChoices(account, model) : agyEffortChoices(account, model);
}
function pickWords(action, own) {
  const pick = actionPick(action), account = pickedAccount(action, own), provider = helperProvider(action, own), p = pickedModel(action, provider);
  const model = p?.model && (pickModels(provider, account).find(([v]) => v === pickedId(provider, p.model))?.[1] || p.model);
  const permission = action === "finish" ? finishPermission(provider) : pick.permission, label = permission && permissionLabel(provider, permission);
  const effort = p?.effort, modelWords = model && effort ? `${model} · ${effort} effort` : model || (effort ? `${effort} effort` : "");
  return [action === "finish" ? finishAccount() || "" : account !== own ? account : "", modelWords, label || ""].filter(Boolean).join(" · ");
}
function pickHint(action, own) {
  const now = Date.now(), saved = rawPickedAccount(action), lim = saved && typeof accountLimit === "function" ? accountLimit(state, saved, now) : undefined;
  const effective = pickedAccount(action, own);
  const fallback = saved && lim && effective !== saved && typeof limitFallbackNote === "function" ? `${limitFallbackNote(saved, lim, effective, state, now)} ` : "";
  const words = pickWords(action, own);
  return `${fallback}${words ? `Your pick: ${words}. Right-click to change it.` : action === "finish" ? FINISH_PICK_HINT : PICK_HINT}`;
}
function helperUses(action, own) {
  const account = pickedAccount(action, own), provider = providerOf(account), p = pickedModel(action, provider);
  const fallback = provider === "claude" ? helperName("fable") : provider === "codex" ? codexShort("astra")?.label || "Astra" : ACP_NAMES[provider];
  const model = p?.model ? pickModels(provider, account).find(([v]) => v === pickedId(provider, p.model))?.[1] || p.model : fallback;
  return p?.effort && !(provider === "claude" && p.effort === "max") ? `${model}·${p.effort}` : model;
}
const actionMenu = el("div", { className: "split-menu action-menu", hidden: true, attr: { role: "menu" } });
document.body.append(actionMenu);
let menuFor;
const ACTION_NAMES = { refine: "Refine draft", finish: "Finish", title: "Title", plan: "Plan first" };
const ACTION_SETTINGS = new Map([["refine", "refineDraft"], ["finish", "finish"], ["title", "autoTitle"], ["plan", "planFirst"]]);
function drawActionMenu() {
  if (!menuFor) return;
  const { action, own } = menuFor, pick = actionPick(action);
  const account = pickedAccount(action, own), provider = helperProvider(action, own), p = pickedModel(action, provider) || {};
  const set = (next, pickedLabel) => {
    const clean = Object.fromEntries(Object.entries(next).filter(([, v]) => v));
    if (!clean.model && !clean.effort) delete clean.provider;
    state.actionPicks = { ...(state.actionPicks || {}) };
    if (Object.keys(clean).length) state.actionPicks[action] = clean; else delete state.actionPicks[action];
    send("setActionPick", { action, pick: clean });
    shutActionMenu(true); render(); updateRefinementControls();
    if (typeof drawHelperToggles === "function") drawHelperToggles();
    if (typeof announce === "function" && pickedLabel) announce(`Picked ${pickedLabel}`);
  };
  const now = Date.now();
  const item = (group, value, label, checked, onclick, disabled = false, title = "") => el("button", {
    type: "button", textContent: label, tabIndex: -1, disabled, ...(title ? { title } : {}),
    attr: { role: "menuitemradio", "data-group": group, "data-value": value, "aria-checked": String(checked), ...(disabled ? { "aria-disabled": "true" } : {}) },
    onclick: () => { if (!disabled) onclick(label); },
  });
  const group = (label, items, note) => el("div", { className: "split-group", attr: { role: "group", "aria-label": label } },
    el("span", { textContent: label }), ...items, note ? el("span", { className: "split-note", textContent: note }) : null);
  const onAccount = (value, label) => {
    const next = { ...pick, account: value };
    if (pick.provider && providerOf(value || own) !== pick.provider) Object.assign(next, { provider: "", model: "", effort: "" });
    set(next, label);
  };
  const onFinishAccount = (value, label) => {
    const next = { ...pick, account: value };
    if ((value ? providerOf(value) : "claude") !== provider) Object.assign(next, { provider: "", model: "", effort: "", permission: "" });
    set(next, label);
  };
  const finishPick = action === "finish" ? finishAccount() : undefined, savedAcc = rawPickedAccount(action);
  const BYPASS = PERMISSION_CHOICES.find(([v]) => v === "bypass")[1];
  const models = pickModels(provider, account), efforts = pickEfforts(provider, account, p.model);
  const fixedAgyEffort = provider === "antigravity" && !!p.model && !efforts.length && agyModelHasFixedEffort(account, p.model);
  const onModel = (value, label) => {
    const fits = !p.effort || pickEfforts(provider, account, value).some(([e]) => e === p.effort);
    set({ ...pick, provider, model: value, effort: fits ? p.effort : "" }, label);
  };
  const none = provider === "claude" || provider === "codex" ? undefined : provider === "grok" ? NO_GROK_MODELS.label : `${ACP_NAMES[provider]} lists no models until a session of this account has opened.`;
  const accountItem = (a, checked, onPick) => {
    const lim = typeof accountLimit === "function" ? accountLimit(state, a, now) : undefined;
    const text = lim && typeof limitOptionText === "function" ? limitOptionText(a, lim, state, now) : a;
    return item("account", a, text, checked, onPick, !!lim, lim ? text : "");
  };
  const defFallback = provider === "claude" && typeof claudeDefaultFallback === "function" ? claudeDefaultFallback(state, account, now) : undefined;
  const defModelLabel = defFallback && typeof limitDefaultLabel === "function" ? limitDefaultLabel(defFallback.nextName, defFallback.limitedName) : "Default";
  const featSetting = ACTION_SETTINGS.get(action) || "board";
  actionMenu.setAttribute("aria-label", `Provider, model and effort for ${ACTION_NAMES[action]}`);
  actionMenu.replaceChildren(
    action === "finish"
      ? group("Provider", [item("account", "", providerOf(own) === "claude" ? "Card's Claude account" : "A Claude account", !finishPick, (l) => onFinishAccount("", l)),
        ...state.accounts.filter((a) => providerOf(a) !== "claude").map((a) => accountItem(a, finishPick === a, (l) => onFinishAccount(a, l)))])
      : group("Provider", [item("account", "", "Selected account", !savedAcc, (l) => onAccount("", l)),
        ...state.accounts.map((a) => accountItem(a, savedAcc === a, (l) => onAccount(a, l)))]),
    group("Model", [item("model", "", defModelLabel, !p.model, (l) => onModel("", l), false, defFallback ? defModelLabel : ""), ...models.map(([v, label]) => {
      const mLim = typeof modelLimit === "function" ? modelLimit(state, account, v, label, now) : undefined;
      const text = mLim && typeof limitModelOptionText === "function" ? limitModelOptionText(label, mLim, state, now) : label;
      return item("model", v, text, pickedId(provider, p.model) === v, (l) => onModel(v, l), !!mLim, mLim ? text : "");
    })], models.length ? undefined : none),
    fixedAgyEffort
      ? group("Effort", [item("effort", "", "Not adjustable", !p.effort, (l) => set({ ...pick, provider, model: p.model, effort: "" }, l), !p.effort, AGY_FIXED_EFFORT_TIP)], AGY_FIXED_EFFORT_TIP)
      : group("Effort", [item("effort", "", "Default", !p.effort, (l) => set({ ...pick, provider, model: p.model, effort: "" }, l)),
        ...efforts.map(([v, label]) => item("effort", v, label, p.effort === v, (l) => set({ ...pick, provider, model: p.model, effort: v }, l)))]),
    action === "finish" && provider === "claude" ? group("Permissions", PERMISSION_CHOICES.filter(([v]) => v !== "ask").map(([v, label]) => item("permission", v, label, (finishPermission(provider) || "edits") === v, (l) => set({ ...pick, permission: v === "edits" ? "" : v }, l))))
      : action === "finish" ? group("Permissions", [item("permission", "", FINISH_STOP, !finishPermission(provider), (l) => set({ ...pick, permission: "" }, l)),
        item("permission", finishBypassKey(provider), BYPASS, !!finishPermission(provider), (l) => set({ ...pick, permission: finishBypassKey(provider) }, l))], FINISH_BYPASS_NOTE)
      : group("Permissions", [], NO_PERMISSIONS),
    el("button", { type: "button", textContent: "Reset to default", tabIndex: -1, disabled: !Object.keys(pick).length, attr: { role: "menuitem" }, onclick: () => set({}, "Reset to default") }),
    el("button", { type: "button", textContent: "Settings", tabIndex: -1, attr: { role: "menuitem", "data-action-settings": featSetting }, onclick: () => { shutActionMenu(false); send("openSettings", { feature: featSetting }); } }));
  const first = actionMenu.querySelector('[aria-checked="true"]:not(:disabled)') || actionMenu.querySelector('button:not(:disabled)');
  if (first) first.tabIndex = 0;
}
const actionMenuItems = () => [...actionMenu.querySelectorAll('[role="menuitemradio"]:not(:disabled), [role="menuitem"]:not(:disabled)')];
function focusActionMenuItem(target) {
  if (!target) return;
  for (const b of actionMenu.querySelectorAll("button")) b.tabIndex = b === target ? 0 : -1;
  target.focus();
}
actionMenu.addEventListener("keydown", (e) => {
  if (actionMenu.hidden) return;
  if (e.key === "Tab") { shutActionMenu(false); return; }
  const items = actionMenuItems();
  if (!items.length) return;
  const idx = Math.max(0, items.indexOf(document.activeElement));
  const next = { ArrowDown: (idx + 1) % items.length, ArrowUp: (idx - 1 + items.length) % items.length, Home: 0, End: items.length - 1 }[e.key];
  if (next !== undefined) { e.preventDefault(); focusActionMenuItem(items[next]); }
});
function openActionMenu(action, anchor, own, x, y) {
  menuFor = { action, anchor, own }; drawActionMenu(); actionMenu.hidden = false;
  const s = uiScale(); x /= s; y /= s;
  const vw = document.documentElement.clientWidth / s, vh = document.documentElement.clientHeight / s;
  Object.assign(actionMenu.style, { maxWidth: `${Math.min(vw - 16, 420)}px`, maxHeight: `${Math.max(80, vh - 16)}px`, left: "0px", top: "0px" });
  const box = actionMenu.getBoundingClientRect(), r = { width: box.width / s, height: box.height / s };
  actionMenu.style.left = `${Math.max(8, Math.min(x, vw - 8 - r.width))}px`;
  actionMenu.style.top = `${Math.max(8, y + r.height > vh - 8 ? y - r.height : y)}px`;
  focusActionMenuItem(actionMenu.querySelector('[aria-checked="true"]:not(:disabled)') || actionMenuItems()[0]);
}
const shutActionMenu = (focus) => {
  if (actionMenu.hidden) return;
  const anchor = menuFor?.anchor;
  menuFor = undefined; actionMenu.hidden = true; actionMenu.replaceChildren();
  if (focus && anchor?.isConnected) anchor.focus();
};
document.addEventListener("click", (e) => { if (!e.composedPath().includes(actionMenu)) shutActionMenu(false); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !actionMenu.hidden) { e.preventDefault(); shutActionMenu(true); } });
function pickable(b, action, own, tip) {
  b.title = `${tip} ${pickHint(action, own())}`;
  b.dataset.pickAction = action; b.dataset.tip = tip;
  b.addEventListener("contextmenu", (e) => { if (action === "finish" && b.disabled) return; e.preventDefault(); e.stopPropagation(); openActionMenu(action, b, own(), e.clientX, e.clientY); });
  return b;
}
function withArrow(b, action, own) {
  const kind = b.classList.contains("b-pri") ? "b-pri" : "b-sec";
  const arrow = el("button", { type: "button", className: "split-arrow", ariaLabel: `Provider, model and effort for ${ACTION_NAMES[action]}`, title: `Provider, model and effort for ${ACTION_NAMES[action]}`, disabled: action === "finish" && b.disabled, attr: { "aria-haspopup": "menu" } }, icon("down"));
  dress(arrow, kind);
  arrow.onclick = (e) => {
    e.stopPropagation();
    if (arrow.disabled) return;
    if (!actionMenu.hidden && menuFor?.anchor === arrow) return shutActionMenu(false);
    const r = arrow.getBoundingClientRect();
    openActionMenu(action, arrow, own(), r.left, r.bottom + 2);
  };
  return el("span", { className: "split" }, b, arrow);
}
function validRefinementSelection(s, action = "refine") {
  const account = s && pickedAccount(action, s.account);
  return !!(s && s.account && state.accounts.includes(s.account) && (helperModel(account) || pickedModel(action, providerOf(account))?.model));
}
function updateRefinementControl(controls) {
  const r = refinements.get(controls.dataset.refineTarget), selection = refinementSelection(), ok = validRefinementSelection(selection);
  const start = controls.querySelector("[data-refine-start]"), line = controls.querySelector("[data-refine-selection]");
  start.disabled = !!r?.pending || !ok;
  setText(start, `Refine draft: ${helperUses("refine", selection.account)}`);
  const lineText = ok ? "" : selection.account && isCodex(selection.account) ? "The Codex CLI lists no Astra model, so Refine cannot run on Codex." : "Select an account above.";
  setText(line, lineText); line.hidden = !lineText || !boardControlVisible("refineDraft");
  for (const b of controls.querySelectorAll("[data-pick-action]")) b.title = `${b.dataset.tip} ${pickHint(b.dataset.pickAction, selection.account)}`;
  for (const b of controls.querySelectorAll("[data-refine-answers]")) b.disabled = !validRefinementSelection(r?.selection, b.dataset.pickAction);
}
let lastRefineRefs = null;
function updateRefinementControls() {
  const root = typeof newRefinement !== "undefined" ? newRefinement : document;
  const rRefs = [root.firstElementChild, accountBox.value, state.accounts, state.actionPicks, state.codex, state.claudeModels, state.externalProviders, state.acpCatalogs, state.grokModels, state.antigravityModels, state.antigravityEfforts, state.antigravityListed, state.helperModels, refinements.get("new"), state.boardVisibility, typeof activeLimitsKey === "function" ? activeLimitsKey() : ""];
  if (sameRefs(rRefs, lastRefineRefs)) return;
  lastRefineRefs = rRefs;
  for (const controls of root.querySelectorAll("[data-refine-target]")) updateRefinementControl(controls);
}
const draftValue = () => promptBox.value;
function clearRefinement(target) {
  const r = refinements.get(target);
  if (r?.pending) send("cancelHelper", { requestId: r.requestId });
  refinements.delete(target);
  if (target === "new") refreshRefinement(target);
}
function refreshRefinement() {
  const draw = () => newRefinement.replaceChildren(refinementControls("new"));
  if (typeof keepFocus === "function") keepFocus(draw); else draw();
}
const setDraft = (target, value) => { promptBox.value = value; grow(promptBox); saveDrafts(); refreshRefinement(target); };
const newRequestId = () => Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
const decide = (requestId, action) => { if (requestId) send("helperDecision", { requestId, action }); };
const answerText = (r, boxes) => r.questions.map((q, i) => `${q.question}\n${boxes[i].value.trim() || "Unanswered; preserve ambiguity."}`).join("\n\n");
function requestRefinement(target, answers = "", boxes) {
  const prev = refinements.get(target);
  if (answers && prev?.kind !== "questions") return;
  if (answers && draftValue(target) !== prev.original) { prev.notice = "Your draft changed after these questions were asked. Refine the current draft before using answers."; saveDrafts(); refreshRefinement(target); return; }
  const original = answers ? prev.original : draftValue(target), selection = answers ? prev.selection : refinementSelection();
  if (!original.trim() || !validRefinementSelection(selection)) return;
  const requestId = newRequestId();
  const previous = answers && prev?.kind === "questions" ? { ...prev, answerDrafts: boxes ? boxes.map((b) => b.value) : prev.answerDrafts, notice: undefined } : undefined;
  refinements.set(target, { requestId, original, pending: true, answers, answersFor: answers ? original : undefined, selection, previous });
  saveDrafts(); refreshRefinement(target);
  send("refine", { requestId, ...selection, draft: original, answers });
}
const refinementControls = (target) => refinementSection(target);
const showChanges = (before, after, title) => button("Show changes", () => send("showDiff", { before, after, title }), "Compare the proposal with your draft in VS Code's diff editor", "b-sec");
const REFINE_TIP = "Use project context to clarify this draft only where it needs it, on the most capable model at its highest effort for the selected account's provider. May ask up to three questions or leave a clear draft unchanged. Runs in its own editor tab beside the board, which stays usable meanwhile. Review before applying. Uses account usage.";
const USE_ANSWERS_TIP = "Refine the draft again with the answers shown, suggested ones included";
function refinementSection(target) {
  const r = refinements.get(target);
  const start = pickable(button("Refine draft", () => requestRefinement(target), "", "b-sec"), "refine", () => accountBox.value, REFINE_TIP);
  start.dataset.refineStart = "";
  const selection = el("p", { className: "muted", role: "status", data: { refineSelection: "" } });
  const actions = el("div", { className: "row cmp-actions" }, boardControl("refineDraft", withArrow(start, "refine", () => accountBox.value)),
    ...(target === "new" && typeof addGroup !== "undefined" ? [addGroup] : []));
  const controls = el("section", { className: "refinement", data: { refineTarget: target, vscodeContext: JSON.stringify({ webviewSection: "draft", draftTarget: target, entomaticalFeatureSettings: "refineDraft", preventDefaultContextMenuItems: false }) } }, actions, selection);
  updateRefinementControl(controls);
  if (!r) return controls;
  const out = el("div", { className: "refine-result" }); controls.append(out);
  const dismissBtn = () => button("Dismiss", () => { clearRefinement(target); saveDrafts(); refreshRefinement(target); }, "", "b-sec");
  if (r.pending) {
    if (r.handoff) out.append(el("p", { role: "status", textContent: `Handoff detected: writing a task prompt from ${r.handoff}.` }));
    out.append(el("p", { role: "status", textContent: "Refining your draft in its own tab. The board stays usable meanwhile." }),
      dress(showProgress(r.requestId), "b-sec"),
      button("Cancel refinement", () => { send("cancelHelper", { requestId: r.requestId }); if (r.previous) refinements.set(target, r.previous); else refinements.delete(target); saveDrafts(); refreshRefinement(target); }, "", "b-sec"));
    return controls;
  }
  if (r.error) { out.append(el("p", { role: "alert", textContent: r.error }), dismissBtn()); return controls; }
  if (r.notice) out.append(el("p", { role: "alert", textContent: r.notice }));
  if (r.handoff) out.append(el("p", { className: "muted", textContent: `Handoff mode: a task prompt for a new session, written from ${r.handoff}. Apply replaces the handoff in the box.` }));
  if (r.kind === "questions") {
    const boxes = r.questions.map((q, i) => {
      const box = el("textarea", { rows: 2, value: r.answerDrafts?.[i] ?? q.suggested ?? "", ariaLabel: q.question, data: { refineFocus: `${target}:${i}` } });
      box.oninput = () => { r.answerDrafts ||= []; r.answerDrafts[i] = box.value; saveDrafts(); };
      out.append(el("label", {}, q.question, el("p", { className: "muted", textContent: q.reason }), box));
      return box;
    });
    const useAnswers = pickable(button("Use answers", () => requestRefinement(target, answerText(r, boxes), boxes), "", "b-pri"), "refine", () => accountBox.value, USE_ANSWERS_TIP);
    useAnswers.dataset.refineAnswers = "";
    out.append(el("p", { className: "muted", textContent: "Use answers sends the answers as shown, including suggested answers you left in place." }), el("div", { className: "row" }, useAnswers), dismissBtn());
    updateRefinementControl(controls);
    return controls;
  }
  out.append(el("p", { role: "status", textContent: r.kind === "unchanged" ? "Your draft is already clear." : `Proposal from ${r.model}${r.effort ? ` · ${r.effort} effort` : ""}` }));
  const appliedText = r.kind === "revision" ? r.revision : r.original;
  const applyNow = () => {
    if (draftValue(target) !== r.original) { r.notice = "Your draft changed. Refine it again to avoid overwriting your edits."; saveDrafts(); refreshRefinement(target); return; }
    r.notice = undefined; r.applied = true; decide(r.requestId, "apply"); setDraft(target, appliedText);
  };
  if (r.kind === "revision") out.append(el("div", { className: "row" }, Object.assign(button("Apply proposal", applyNow, "", "b-pri"), { disabled: !!r.applied }), showChanges(r.original, r.revision, "Refine draft: your draft ↔ proposal")));
  if (r.applied) out.append(button("Restore original", () => {
    if (draftValue(target) !== appliedText) { r.restoreConflict = true; saveDrafts(); refreshRefinement(target); return; }
    r.applied = r.restoreConflict = false; decide(r.requestId, "restore"); setDraft(target, r.original);
  }, "", "b-sec"));
  if (r.restoreConflict) out.append(el("p", { role: "alert", textContent: "Your draft changed after applying. Your edits were preserved. Copy from the original below if needed." }), el("textarea", { readOnly: true, rows: 6, value: r.original, ariaLabel: "Original draft" }));
  out.append(button(r.applied ? "Keep applied draft" : "Keep original", () => { if (!r.applied) decide(r.requestId, "keep"); clearRefinement(target); saveDrafts(); refreshRefinement(target); }, "", "b-sec"));
  if (r.kind === "revision") {
    out.append(el("textarea", { readOnly: true, rows: 6, value: r.revision, ariaLabel: "Proposed draft" }),
      ...(r.assumptions || []).map((a) => el("p", { className: "muted", textContent: `Assumption: ${a}` })),
      ...(r.lint || []).map((f) => el("p", { className: "muted", textContent: `Check: ${f.message} (${f.text})` })));
  }
  if (r.answers) out.append(el("details", {}, el("summary", { textContent: "Answers sent to Refine draft" }), el("textarea", { readOnly: true, rows: 4, value: r.answers, ariaLabel: "Answers sent to Refine draft" })));
  return controls;
}
const showProgress = (requestId) => button("Show progress", () => send("showHelper", { requestId }), "Bring back the tab that shows this run's progress: each model's thinking and answer as they stream in");
function helperChain(target) {
  const text = draftValue(target), chain = [], r = refinements.get(target);
  if (r?.applied && r.kind === "revision") chain.push({ requestId: r.requestId, kind: "refine", edited: r.revision !== text });
  return chain;
}
