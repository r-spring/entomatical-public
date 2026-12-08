// Entomatical board, helpers: Refine draft, the action menu, the Done when list and the helper chain. Loaded after drafts.js.
// the user, 4 November 2026 (Q2): Refine draft always uses the most capable model at its highest effort; the account picks
// Claude, Codex, Grok or Antigravity. The model and effort menus are for the task only. The host says which model that is (state.helperModels).
// A Grok or Antigravity account's helpers run on that same account through its agent (one headless ACP prompt). It has no fixed
// most-capable model, so they use the agent's default model (orchestrator run 0db6d1).
function refinementSelection() {
  return { account: accountBox.value, model: modelBox.value, effort: effortBox.value };
}
const helperModel = (account) => externalProvider(account) ? "the agent's default model" : (isCodex(account) ? state.helperModels?.codex : state.helperModels?.claude || "fable · max effort");
// F102 (the user, 13 November 2026): every button that calls a helper model opens, on right-click, one menu in the split buttons' look
// (.split-menu) of the provider (a signed-in account), model, effort and, for Finish, permission mode that action runs on. A pick applies
// at once and is that action's default from now on: the host keeps it (src/action-picks.ts, globalState) and applies it only on the
// provider it was picked for. The button's mouse-over names a pick; Reset to default clears it. preventDefault and stopPropagation keep
// VS Code's own card menu (data-vscode-context) off these buttons only.
const PICK_HINT = "Right-click to pick another provider, model or effort.";
const FINISH_PICK_HINT = "Right-click to pick another provider, model, effort or permission mode.";
const NO_PERMISSIONS = "This helper runs without tools, so it has no permission mode.";
// The Model group's note for a Grok account that has listed no models. A { label } so the parity check reads this lower-case text.
const NO_GROK_MODELS = { label: "grok models has listed no models for this profile yet; check its sign-in." };
// Finish on Codex, Grok or Antigravity (the user, 28 November 2026, card 59eb1b): nothing can keep those agents from pushing, so the
// conflict resolver runs there only with that provider's own Bypass key (action-picks.ts FINISH_BYPASS); the default stops at a conflict.
const FINISH_STOP = "Stop at a conflict";
const FINISH_BYPASS_NOTE = "On this account the conflict resolver runs only with Bypass permissions, because nothing can keep it from pushing here. The commit message is written here either way.";
const FINISH_CLAUDE_PERMISSIONS = ["edits", "auto", "bypass"];
const finishBypassKey = (provider) => `bypass-${provider}`;
const providerOf = (account) => isCodex(account) ? "codex" : externalProvider(account) || "claude";
const actionPick = (action) => state.actionPicks?.[action] || {};
/** Finish's picked account while it is a signed-in Codex, Grok or Antigravity account; else undefined: Finish runs on Claude, as before. */
const finishAccount = () => { const a = actionPick("finish").account; return a && state.accounts.includes(a) && providerOf(a) !== "claude" ? a : undefined; };
/** The saved pick's account before D2 fallback (null/undefined if none or not on board). */
const rawPickedAccount = (action) => { const a = actionPick(action).account; return action === "finish" ? finishAccount() : a && state.accounts.includes(a) ? a : undefined; };
/** The account an action runs on: its pick's while on the board and not limited (D2 falls back to the next free account of that provider), else its own. */
function pickedAccount(action, own) {
  const saved = rawPickedAccount(action);
  if (!saved) return own;
  const now = Date.now();
  const lim = typeof accountLimit === "function" ? accountLimit(state, saved, now) : undefined;
  if (!lim) return saved;
  const p = providerOf(saved);
  return state.accounts.find((a) => providerOf(a) === p && !accountLimit(state, a, now)) || saved;
}
/** The label of Finish's permission pick on this provider: a Claude key on Claude, only this provider's own Bypass key elsewhere. */
function finishPermission(provider) {
  const p = actionPick("finish").permission;
  if (provider === "claude") return FINISH_CLAUDE_PERMISSIONS.includes(p) ? p : "";
  return p === finishBypassKey(provider) ? p : "";
}
/** The pick's model and effort when they were picked for this provider (the host applies them only then), else undefined. */
const pickedModel = (action, provider) => { const p = actionPick(action); return p.provider === provider && (p.model || p.effort) ? p : undefined; };
// Every model the provider lists, as in the task menus (the user, 28 November 2026; until then one entry per name, and Claude's without Sonnet).
const pickModels = (provider, account) => provider === "claude" ? claudeModels() : provider === "codex" ? (state.codex?.models || []).map((m) => [m.model, hiddenMark(m, m.label || m.model)]) : provider === "grok" ? grokChoices(account) : agyChoices(account);
/** The menu entry a pick's model stands for: a Codex pick made before every model was listed holds a short name (astra), the newest id
 *  of that name; a Claude pick saved by an exact id that a short name runs since a model sync is that short name (state.claudeIds). */
const pickedId = (provider, model) => provider === "codex" && model ? codexShort(model)?.id || model : provider === "claude" && model ? state.claudeIds?.[model] || model : model;
function pickEfforts(provider, account, model) {
  if (provider === "claude") return claudeEffortsOf(model).map((e) => [e, e]);
  if (provider === "codex") return (model ? codexModel(codexShort(model)?.id || model)?.efforts || [] : [...new Set((state.codex?.models || []).flatMap((m) => m.efforts))]).map((e) => [e, e]);
  if (provider === "grok") return grokEffortChoices(account, model);
  return agyEffortChoices(account, model);
}
/** What a pick changes, for the button's mouse-over: its account, model and effort, permission mode. Empty when nothing applies. */
function pickWords(action, own) {
  const pick = actionPick(action), account = pickedAccount(action, own), provider = helperProvider(action, own), p = pickedModel(action, provider);
  const model = p?.model && (pickModels(provider, account).find(([v]) => v === pickedId(provider, p.model))?.[1] || p.model);
  // Finish names its picked account even where it is the card's own, and a permission only where it applies to that provider.
  const permission = action === "finish" ? finishPermission(provider) : pick.permission;
  const label = permission && permissionLabel(provider, permission);
  // Model and effort in one template when both are picked, so the parity check reads "{} · {} effort" as drawn.
  const effort = p?.effort, modelWords = model && effort ? `${model} · ${effort} effort` : model || (effort ? `${effort} effort` : "");
  return [action === "finish" ? finishAccount() || "" : account !== own ? account : "", modelWords, label || ""].filter(Boolean).join(" · ");
}
function pickHint(action, own) {
  const now = Date.now();
  const saved = rawPickedAccount(action);
  const lim = saved && typeof accountLimit === "function" ? accountLimit(state, saved, now) : undefined;
  const effective = pickedAccount(action, own);
  let fallback = "";
  if (saved && lim && effective !== saved && typeof limitFallbackNote === "function") {
    fallback = `${limitFallbackNote(saved, lim, effective, state, now)} `;
  }
  const words = pickWords(action, own);
  return `${fallback}${words ? `Your pick: ${words}. Right-click to change it.` : action === "finish" ? FINISH_PICK_HINT : PICK_HINT}`;
}
/** Refine draft's model for its button, short as Title's ("Title: Haiku"; the user, 3 December 2026: no line under them
 *  naming model, effort and account): the pick's model, else the most capable one (helperModel: Fable on Claude, the newest Astra on
 *  Codex, the agent's own on Grok or Antigravity); "·effort" only for a picked effort that is not Claude's default max. */
function helperUses(action, own) {
  const account = pickedAccount(action, own), provider = providerOf(account), p = pickedModel(action, provider);
  const fallback = provider === "claude" ? helperName("fable") : provider === "codex" ? codexShort("astra")?.label || "Astra" : ACP_NAMES[provider];
  const model = p?.model ? pickModels(provider, account).find(([v]) => v === pickedId(provider, p.model))?.[1] || p.model : fallback;
  return p?.effort && !(provider === "claude" && p.effort === "max") ? `${model}·${p.effort}` : model;
}
const actionMenu = attrs(el("div", { className: "split-menu action-menu", hidden: true }), { role: "menu" });
document.body.append(actionMenu);
let menuFor; // { action, anchor, own }: the button the menu was opened on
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
    // UI-065: close menu on pick and return focus to its opener, announcing the selection.
    shutActionMenu(true);
    render();
    updateRefinementControls();
    if (typeof announce === "function" && pickedLabel) announce(`Picked ${pickedLabel}`);
  };
  const now = Date.now();
  const item = (group, value, label, checked, onclick, disabled = false, title = "") => attrs(el("button", { type: "button", textContent: label, tabIndex: -1, disabled, ...(title ? { title } : {}), onclick: () => { if (!disabled) onclick(label); } }), { role: "menuitemradio", "data-group": group, "data-value": value, "aria-checked": String(checked), ...(disabled ? { "aria-disabled": "true" } : {}) });
  const group = (label, items, note) => attrs(el("div", { className: "split-group" }, el("span", { textContent: label }), ...items,
    note ? el("span", { className: "split-note", textContent: note }) : null), { role: "group", "aria-label": label });
  const onAccount = (value, label) => {
    const next = { ...pick, account: value };
    // A model and effort picked for another provider do not carry over to this account's.
    if (pick.provider && providerOf(value || own) !== pick.provider) Object.assign(next, { provider: "", model: "", effort: "" });
    set(next, label);
  };
  // Finish (card 59eb1b): the first entry is Claude, as before; then every signed-in Codex, Grok and Antigravity account (Finish does
  // not run on another Claude account). A Provider change clears the model, effort and permission picked for another provider.
  const onFinishAccount = (value, label) => {
    const next = { ...pick, account: value };
    if ((value ? providerOf(value) : "claude") !== provider) Object.assign(next, { provider: "", model: "", effort: "", permission: "" });
    set(next, label);
  };
  const finishPick = action === "finish" ? finishAccount() : undefined;
  const savedAcc = rawPickedAccount(action);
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
  actionMenu.setAttribute("aria-label", `Provider, model and effort for ${ACTION_NAMES[action]}`);
  actionMenu.replaceChildren(
    action === "finish" ? group("Provider", [item("account", "", providerOf(own) === "claude" ? "Card's Claude account" : "A Claude account", !finishPick, (l) => onFinishAccount("", l)),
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
    attrs(el("button", { type: "button", textContent: "Reset to default", tabIndex: -1, disabled: !Object.keys(pick).length, onclick: () => set({}, "Reset to default") }), { role: "menuitem" }));
  // UI-064: roving tabindex across custom menu items (exactly one item has tabIndex = 0).
  const first = actionMenu.querySelector('[aria-checked="true"]:not(:disabled)') || actionMenu.querySelector('button:not(:disabled)');
  if (first) first.tabIndex = 0;
}
const ACTION_NAMES = { refine: "Refine draft", finish: "Finish", title: "Title", plan: "Plan first" };
function actionMenuItems() {
  return [...actionMenu.querySelectorAll('[role="menuitemradio"]:not(:disabled), [role="menuitem"]:not(:disabled)')];
}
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
  if (e.key === "ArrowDown") { e.preventDefault(); focusActionMenuItem(items[(idx + 1) % items.length]); }
  else if (e.key === "ArrowUp") { e.preventDefault(); focusActionMenuItem(items[(idx - 1 + items.length) % items.length]); }
  else if (e.key === "Home") { e.preventDefault(); focusActionMenuItem(items[0]); }
  else if (e.key === "End") { e.preventDefault(); focusActionMenuItem(items[items.length - 1]); }
});
function openActionMenu(action, anchor, own, x, y) {
  menuFor = { action, anchor, own };
  drawActionMenu();
  actionMenu.hidden = false;
  // At the pointer, moved back inside the panel where it would pass its right or bottom edge. x, y and the measured box are on
  // screen; the menu's style is in the page's own pixels, which the size setting (F178, zoom on body) scales.
  const s = uiScale();
  x /= s; y /= s;
  const vw = document.documentElement.clientWidth / s, vh = document.documentElement.clientHeight / s;
  actionMenu.style.maxWidth = `${Math.min(vw - 16, 420)}px`; actionMenu.style.maxHeight = `${Math.max(80, vh - 16)}px`; actionMenu.style.left = "0px"; actionMenu.style.top = "0px";
  const box = actionMenu.getBoundingClientRect(), r = { width: box.width / s, height: box.height / s };
  actionMenu.style.left = `${Math.max(8, Math.min(x, vw - 8 - r.width))}px`;
  actionMenu.style.top = `${Math.max(8, y + r.height > vh - 8 ? y - r.height : y)}px`;
  focusActionMenuItem(actionMenu.querySelector('[aria-checked="true"]:not(:disabled)') || actionMenuItems()[0]);
}
const shutActionMenu = (focus) => {
  if (actionMenu.hidden) return;
  const anchor = menuFor?.anchor;
  menuFor = undefined;
  actionMenu.hidden = true;
  actionMenu.replaceChildren();
  if (focus && anchor?.isConnected) anchor.focus();
};
// The path is taken at dispatch, so a pick (which redraws the menu and detaches the clicked item) does not count as a click outside.
document.addEventListener("click", (e) => { if (!e.composedPath().includes(actionMenu)) shutActionMenu(false); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !actionMenu.hidden) { e.preventDefault(); shutActionMenu(true); } });
/** Makes a helper button right-clickable into the menu, and puts the current pick on its mouse-over. own: the account it runs on unpicked. */
function pickable(b, action, own, tip) {
  b.title = `${tip} ${pickHint(action, own())}`;
  b.dataset.pickAction = action; b.dataset.tip = tip;
  b.addEventListener("contextmenu", (e) => { e.preventDefault(); e.stopPropagation(); openActionMenu(action, b, own(), e.clientX, e.clientY); });
  return b;
}
/** Refine draft as a split button like Title (the user, 14 November 2026): ▾ opens the same menu as a right-click, under it.
 *  The arrow takes b's kind (b-pri or b-sec), so dress b before passing it here. */
function withArrow(b, action, own) {
  const kind = b.classList.contains("b-pri") ? "b-pri" : "b-sec";
  const arrow = attrs(dress(el("button", { type: "button", className: "split-arrow", ariaLabel: `Provider, model and effort for ${ACTION_NAMES[action]}`, title: `Provider, model and effort for ${ACTION_NAMES[action]}` }), kind, "down"), { "aria-haspopup": "menu" });
  arrow.onclick = (e) => {
    e.stopPropagation(); // the document's click listener would take this click for one outside the menu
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
  const r = refinements.get(controls.dataset.refineTarget);
  const selection = refinementSelection(), ok = validRefinementSelection(selection);
  const start = controls.querySelector('[data-refine-start]');
  start.disabled = !!r?.pending || !ok;
  // F102: the button names its model as Title does; a picked account is on its mouse-over. The line under it only says why it cannot run.
  const startText = `Refine draft: ${helperUses("refine", selection.account)}`;
  if (start.textContent !== startText) start.textContent = startText;
  const line = controls.querySelector('[data-refine-selection]');
  const lineText = ok ? "" : selection.account && isCodex(selection.account) ? "The Codex CLI lists no Astra model, so Refine cannot run on Codex." : "Select an account above.";
  if (line.textContent !== lineText) line.textContent = lineText;
  line.hidden = !lineText;
  for (const b of controls.querySelectorAll('[data-pick-action]')) b.title = `${b.dataset.tip} ${pickHint(b.dataset.pickAction, selection.account)}`;
  for (const b of controls.querySelectorAll('[data-refine-answers]')) {
    b.disabled = !validRefinementSelection(r?.selection, b.dataset.pickAction);
  }
}
let lastRefineRefs = null;
function updateRefinementControls() {
  const root = typeof newRefinement !== "undefined" ? newRefinement : document;
  const rRefs = [
    root.firstElementChild, accountBox.value, state.accounts, state.actionPicks, state.codex,
    state.claudeModels, state.externalProviders, state.acpCatalogs, state.grokModels,
    state.antigravityModels, state.antigravityEfforts, state.antigravityListed, state.helperModels,
    refinements.get("new"),
    typeof activeLimitsKey === "function" ? activeLimitsKey() : "",
  ];
  if (sameRefs(rRefs, lastRefineRefs)) return;
  lastRefineRefs = rRefs;
  for (const controls of root.querySelectorAll('[data-refine-target]')) updateRefinementControl(controls);
}
function draftValue() { return promptBox.value; }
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
function setDraft(target, value) {
  promptBox.value = value; grow(promptBox);
  saveDrafts(); refreshRefinement(target);
}
const newRequestId = () => Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
/** The user's Apply, Keep or Restore on a finished proposal, for its receipt (item 1.3). */
const decide = (requestId, action) => { if (requestId) send("helperDecision", { requestId, action }); };
/** Clarification answers as sent: each question with its box's text; an empty or spaces-only box is unanswered (F59-7). */
const answerText = (r, boxes) => r.questions.map((q, i) => `${q.question}\n${boxes[i].value.trim() || "Unanswered; preserve ambiguity."}`).join("\n\n");
function requestRefinement(target, answers = "", boxes) {
  const prev = refinements.get(target);
  if (answers && prev?.kind !== "questions") return;
  if (answers && draftValue(target) !== prev.original) {
    prev.notice = "Your draft changed after these questions were asked. Refine the current draft before using answers.";
    saveDrafts(); refreshRefinement(target); return;
  }
  const original = answers ? prev.original : draftValue(target);
  const selection = answers ? prev.selection : refinementSelection();
  if (!original.trim() || !validRefinementSelection(selection)) return;
  const requestId = newRequestId();
  // A "Use answers" round keeps the questions and the typed answers, so a failure or cancel gives them back (F59-6).
  const previous = answers && prev?.kind === "questions" ? { ...prev, answerDrafts: boxes ? boxes.map((b) => b.value) : prev.answerDrafts, notice: undefined } : undefined;
  refinements.set(target, { requestId, original, pending: true, answers, answersFor: answers ? original : undefined, selection, previous }); saveDrafts(); refreshRefinement(target);
  send("refine", { requestId, ...selection, draft: original, answers });
}
function refinementControls(target) {
  return refinementSection(target);
}
/** Opens the proposal next to the text it would replace in VS Code's diff editor (item 2.5). */
const showChanges = (before, after, title) => dress(button("Show changes", () => send("showDiff", { before, after, title }), "Compare the proposal with your draft in VS Code's diff editor"), "b-sec");
const REFINE_TIP = "Use project context to clarify this draft only where it needs it, on the most capable model at its highest effort for the selected account's provider. May ask up to three questions or leave a clear draft unchanged. Runs in its own editor tab beside the board, which stays usable meanwhile. Review before applying. Uses account usage.";
const USE_ANSWERS_TIP = "Refine the draft again with the answers shown, suggested ones included";
function refinementSection(target) {
  const r = refinements.get(target);
  const start = pickable(dress(button("Refine draft", () => requestRefinement(target)), "b-sec"), "refine", () => accountBox.value, REFINE_TIP);
  start.dataset.refineStart = "";
  const selection = el("p", { className: "muted", role: "status" }); selection.dataset.refineSelection = "";
  const actions = el("div", { className: "row cmp-actions" }, withArrow(start, "refine", () => accountBox.value),
    ...(target === "new" && typeof addGroup !== "undefined" ? [addGroup] : []));
  const controls = el("section", { className: "refinement" }, actions, selection);
  controls.dataset.refineTarget = target;
  controls.setAttribute("data-vscode-context", JSON.stringify({ webviewSection: "draft", draftTarget: target, preventDefaultContextMenuItems: false }));
  updateRefinementControl(controls);
  if (!r) return controls;
  // Refine's run, error, questions or proposal sit in one bordered box under the buttons.
  const out = el("div", { className: "refine-result" });
  controls.append(out);
  if (r.pending) {
    // The run itself shows in its own tab (src/helper-tab.ts); the result still comes back here.
    // Handoff mode (plan 70d079 step 4): the host says when it found a handoff, before the call.
    if (r.handoff) out.append(el("p", { role: "status", textContent: `Handoff detected: writing a task prompt from ${r.handoff}.` }));
    out.append(el("p", { role: "status", textContent: "Refining your draft in its own tab. The board stays usable meanwhile." }),
      dress(showProgress(r.requestId), "b-sec"), dress(button("Cancel refinement", () => {
      send("cancelHelper", { requestId: r.requestId });
      if (r.previous) refinements.set(target, r.previous); else refinements.delete(target);
      saveDrafts(); refreshRefinement(target);
    }), "b-sec")); return controls;
  }
  if (r.error) {
    out.append(el("p", { role: "alert", textContent: r.error }), dress(button("Dismiss", () => { clearRefinement(target); saveDrafts(); refreshRefinement(target); }), "b-sec"));
    return controls;
  }
  if (r.notice) out.append(el("p", { role: "alert", textContent: r.notice }));
  if (r.handoff) out.append(el("p", { className: "muted", textContent: `Handoff mode: a task prompt for a new session, written from ${r.handoff}. Apply replaces the handoff in the box.` }));
  if (r.kind === "questions") {
    const boxes = r.questions.map((q, i) => {
      // Pre-filled with the helper's suggested answer until you edit it; clearing the box means no answer.
      const box = el("textarea", { rows: 2, value: r.answerDrafts?.[i] ?? q.suggested ?? "", ariaLabel: q.question });
      box.dataset.refineFocus = `${target}:${i}`;
      box.oninput = () => { r.answerDrafts ||= []; r.answerDrafts[i] = box.value; saveDrafts(); };
      out.append(el("label", {}, q.question, el("p", { className: "muted", textContent: q.reason }), box)); return box;
    });
    const useAnswers = pickable(dress(button("Use answers", () => requestRefinement(target, answerText(r, boxes), boxes)), "b-pri"), "refine", () => accountBox.value, USE_ANSWERS_TIP);
    useAnswers.dataset.refineAnswers = "";
    out.append(el("p", { className: "muted", textContent: "Use answers sends the answers as shown, including suggested answers you left in place." }), el("div", { className: "row" }, useAnswers));
    updateRefinementControl(controls);
  } else {
    out.append(el("p", { role: "status", textContent: r.kind === "unchanged" ? "Your draft is already clear." : `Proposal from ${r.model}${r.effort ? ` · ${r.effort} effort` : ""}` }));
    // the user, 11 November 2026: the options sit above the returned text, so they are in view without scrolling past it.
    // What Apply leaves in the box: the revision, or the draft itself when only its Done when is applied (an already clear draft).
    const appliedText = r.kind === "revision" ? r.revision : r.original;
    const applyNow = () => {
      if (draftValue(target) !== r.original) { r.notice = "Your draft changed. Refine it again to avoid overwriting your edits."; saveDrafts(); refreshRefinement(target); return; }
      r.notice = undefined;
      r.applied = true; decide(r.requestId, "apply"); setDraft(target, appliedText);
    };
    if (r.kind === "revision") {
      const apply = dress(button("Apply proposal", applyNow), "b-pri"); apply.disabled = !!r.applied;
      out.append(el("div", { className: "row" }, apply, showChanges(r.original, r.revision, "Refine draft: your draft ↔ proposal")));
    }
    if (r.applied) out.append(dress(button("Restore original", () => {
      if (draftValue(target) !== appliedText) { r.restoreConflict = true; saveDrafts(); refreshRefinement(target); return; }
      r.applied = false; r.restoreConflict = false; decide(r.requestId, "restore"); setDraft(target, r.original);
    }), "b-sec"));
    if (r.restoreConflict) out.append(el("p", { role: "alert", textContent: "Your draft changed after applying. Your edits were preserved. Copy from the original below if needed." }), el("textarea", { readOnly: true, rows: 6, value: r.original, ariaLabel: "Original draft" }));
    out.append(dress(button(r.applied ? "Keep applied draft" : "Keep original", () => { if (!r.applied) decide(r.requestId, "keep"); clearRefinement(target); saveDrafts(); refreshRefinement(target); }), "b-sec"));
    if (r.kind === "revision") {
      out.append(el("textarea", { readOnly: true, rows: 6, value: r.revision, ariaLabel: "Proposed draft" }));
      for (const a of r.assumptions || []) out.append(el("p", { className: "muted", textContent: `Assumption: ${a}` }));
      // Advisory checks from the host (src/prompt-lint.ts): missing files or scripts, leaked helper paths, a much longer text.
      for (const f of r.lint || []) out.append(el("p", { className: "muted", textContent: `Check: ${f.message} (${f.text})` }));
    }
    if (r.answers) out.append(el("details", {}, el("summary", { textContent: "Answers sent to Refine draft" }),
      el("textarea", { readOnly: true, rows: 4, value: r.answers, ariaLabel: "Answers sent to Refine draft" })));
    return controls;
  }
  out.append(dress(button("Dismiss", () => { clearRefinement(target); saveDrafts(); refreshRefinement(target); }), "b-sec"));
  return controls;
}
// Refine and Review each run in their own tab (src/helper-tab.ts); this brings a running one's tab back if it was closed.
const showProgress = (requestId) => button("Show progress", () => send("showHelper", { requestId }), "Bring back the tab that shows this run's progress: each model's thinking and answer as they stream in");
/** What helpers shaped the draft, sent with Add task so the host can record provenance: an applied Refine revision, and whether
 *  the text was edited after it. */
function helperChain(target) {
  const text = draftValue(target), chain = [];
  const r = refinements.get(target);
  if (r?.applied && r.kind === "revision") chain.push({ requestId: r.requestId, kind: "refine", edited: r.revision !== text });
  return chain;
}
