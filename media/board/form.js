// Entomatical board, new task form: fields, choices, toggles, plan prompt, profiles, context links, mic and attachments.
const subtaskOf = el("div", { className: "muted cmp-sub" });
let pendingTitle = "";
const promptBox = el("textarea", { id: "new-prompt", placeholder: "Task prompt", rows: 2 });
const accountBox = withFeatureSettings("newTask", el("select", { id: "new-account", ariaLabel: "Account for new task", title: "Account for new task" }));
const choose = (label, options) => el("select", { ariaLabel: label, title: label }, ...optList(options));

const CLAUDE_MODELS = [["opus", "Opus"], ["sonnet", "Sonnet"], ["haiku", "Haiku"], ["fable", "Fable"]];
const claudeModels = () => state.claudeModels || CLAUDE_MODELS;
const defaultChoice = (account, unknown = "Default model") => ["", state.defaultModels?.[account] ? `Default: ${state.defaultModels[account]}` : unknown];
const hiddenMark = (m, text) => m.hidden ? `${text} · hidden` : text;
const codexChoices = () => (state.codex?.models || []).map((m) => [m.model, hiddenMark(m, m.label && m.label !== m.model ? `${m.label} (${m.model})` : m.model)]);
const grokChoices = (account) => {
  const seen = acpCatalog(account)?.models || [];
  return [...seen, ...(state.grokModels?.[account] || []).filter((id) => !seen.some(([v]) => v === id)).map((id) => [id, id])];
};
const AGY_EFFORT_IN_ID = /-(low|medium|high|xhigh|max)$/;
const AGY_EFFORT_ORDER = ["low", "medium", "high", "xhigh", "max"];
const AGY_EFFORT_LABELS = { low: "Low", medium: "Medium", high: "High", xhigh: "Extra High", max: "Max" };
const AGY_FIXED_EFFORT_TIP = "Not adjustable for this model: Antigravity manages its effort automatically.";
const AGY_ORCH_EFFORT_TIP = "Orchestrator uses separate Planner and Executor settings below.";
const isAgyOrchestrator = (model) => !!model && /^gemini-pro-orchestrator(?:-[a-z0-9-]+)?$/i.test(String(model).trim());
const agyOrchData = () => state.antigravityOrchestrator || {
  planners: [{ id: "gemini-4-neon", label: "Gemini 4 Neon", efforts: ["low", "medium", "high", "xhigh"] }, { id: "gemini-4-carbon", label: "Gemini 4 Carbon", efforts: ["low", "medium", "high"] }, { id: "claude-opus-5-5", label: "Claude Opus 5.5", efforts: ["low", "medium", "high"] }],
  executors: [{ id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen", efforts: ["low", "medium", "high", "xhigh"] }, { id: "gemini-4-neon", label: "Gemini 4 Neon", efforts: ["low", "medium", "high", "xhigh"] }, { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", efforts: ["low", "medium", "high"] }],
  defaultPlannerFor: { "gemini-pro-orchestrator-neon": "gemini-4-neon", "gemini-pro-orchestrator": "gemini-4-carbon" },
  defaultExecutor: "gemini-4-hydrogen",
};
const agyOrchModelShort = (id) => {
  const m = agyOrchData(), entry = m.planners.find((p) => p.id === id) || m.executors.find((e) => e.id === id);
  return (entry?.label || id).replace(/^Gemini \d+(?:\.\d+)? |^Claude /, "");
};
const agyOrchestratorSummary = (cfg) => {
  if (!cfg || typeof cfg !== "object") return "";
  return [
    (cfg.planner || cfg.plannerEffort) && `Planner: ${[cfg.planner ? agyOrchModelShort(cfg.planner) : "default", cfg.plannerEffort].filter(Boolean).join(" ")}`,
    (cfg.executor || cfg.executorEffort) && `Executor: ${[cfg.executor ? agyOrchModelShort(cfg.executor) : "default", cfg.executorEffort].filter(Boolean).join(" ")}`,
  ].filter(Boolean).join(" · ");
};
const agyEffortLabel = (v, fallback) => AGY_EFFORT_LABELS[v] || fallback || v;
const agyListedSplit = () => {
  const named = new Map(state.antigravityModels || []), models = new Map();
  for (const id of state.antigravityListed || []) {
    const effort = AGY_EFFORT_IN_ID.exec(id)?.[1], model = effort ? id.replace(AGY_EFFORT_IN_ID, "") : id;
    const entry = models.get(model) || { label: (named.get(model) || named.get(id) || model).replace(/\s*\((low|medium|high|xhigh|extra(?:\s+high)?|max)\)$/i, ""), efforts: [] };
    if (effort && !entry.efforts.includes(effort)) entry.efforts.push(effort);
    models.set(model, entry);
  }
  return models;
};
const agyChoices = (account) => {
  const seen = acpCatalog(account)?.models || [], split = agyListedSplit();
  const listed = split.size ? [...split].map(([v, m]) => [v, m.label]) : (state.antigravityModels || []);
  return [...seen, ...listed.filter(([v]) => !seen.some(([s]) => s === v))];
};
const agyModelHasFixedEffort = (_account, model) => {
  if (!model) return false;
  if (AGY_EFFORT_IN_ID.test(model)) return true;
  if (state.antigravityEfforts && Object.prototype.hasOwnProperty.call(state.antigravityEfforts, model)) return state.antigravityEfforts[model].length === 0;
  const split = agyListedSplit().get(model);
  return split ? split.efforts.length === 0 : false;
};
const agyEffortsOf = (model) => {
  if (!model || AGY_EFFORT_IN_ID.test(model)) return [];
  if (state.antigravityEfforts && Object.prototype.hasOwnProperty.call(state.antigravityEfforts, model)) return state.antigravityEfforts[model];
  const split = agyListedSplit().get(model);
  if (split) return AGY_EFFORT_ORDER.filter((e) => split.efforts.includes(e));
  if (AGY_FALLBACK.some(([m]) => m === model)) return model === "neon" ? ["low", "medium", "high", "xhigh"] : ["low", "medium", "high"];
  return [];
};
const agyEffortChoices = (account, model) => {
  if (model) {
    if (AGY_EFFORT_IN_ID.test(model)) return [];
    const list = agyEffortsOf(model);
    if (list.length || state.antigravityEfforts?.[model] || agyListedSplit().has(model)) return list.map((e) => [e, agyEffortLabel(e)]);
    return (acpCatalog(account)?.efforts || []).map(([v, label]) => [v, agyEffortLabel(v, label)]);
  }
  const all = state.antigravityEfforts ? [...new Set(Object.values(state.antigravityEfforts).flat())] : [...agyListedSplit().values()].flatMap((m) => m.efforts);
  if (all.length) return AGY_EFFORT_ORDER.filter((e) => all.includes(e)).map((e) => [e, agyEffortLabel(e)]);
  return (acpCatalog(account)?.efforts || []).map(([v, label]) => [v, agyEffortLabel(v, label)]);
};
const GROK_EFFORT_FALLBACK = { "grok-4.5": [["low", "Low"], ["medium", "Medium"], ["high", "High"]], default: [["low", "Low"], ["medium", "Medium"], ["high", "High"], ["xhigh", "Extra High"]] };
const grokEffortChoices = (account, model, terminal = false) => {
  const fromHost = state.grokEfforts?.[account]?.[model || ""] || acpCatalog(account)?.efforts;
  if (fromHost?.length) return fromHost;
  return terminal && (state.grokModels?.[account] || []).length ? (GROK_EFFORT_FALLBACK[model] || GROK_EFFORT_FALLBACK.default) : [];
};
const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const claudeEffortsOf = (model) => (model && state.claudeEfforts?.[model]) || CLAUDE_EFFORTS;
const isCodex = (account) => (state.codex?.accounts || []).includes(account);
const externalProvider = (account) => state.externalProviders?.[account];
const isAcpTask = (task) => task.provider === "grok" || task.provider === "antigravity";
const ACP_NAMES = { grok: "Grok", antigravity: "Antigravity" };
const acpCatalog = (account) => state.acpCatalogs?.[account];
const codexModel = (model) => (state.codex?.models || []).find((m) => m.model === model);
const modelBox = withFeatureSettings("newTask", Object.assign(choose("Model for new task", []), { id: "new-model" }));
const effortBox = withFeatureSettings("newTask", Object.assign(choose("Effort for new task", []), { id: "new-effort" }));
const agyPlannerBox = withFeatureSettings("newTask", Object.assign(choose("Orchestrator planner model", []), { id: "new-agy-planner" }));
const agyPlannerEffortBox = withFeatureSettings("newTask", Object.assign(choose("Orchestrator planner effort", []), { id: "new-agy-planner-effort" }));
const agyExecutorBox = withFeatureSettings("newTask", Object.assign(choose("Orchestrator executor model", []), { id: "new-agy-executor" }));
const agyExecutorEffortBox = withFeatureSettings("newTask", Object.assign(choose("Orchestrator executor effort", []), { id: "new-agy-executor-effort" }));
function agyOrchestratorValue() {
  if (externalProvider(accountBox.value) !== "antigravity" || !isAgyOrchestrator(modelBox.value)) return undefined;
  const out = {};
  if (agyPlannerBox.value) out.planner = agyPlannerBox.value;
  if (!agyPlannerEffortBox.disabled && agyPlannerEffortBox.value) out.plannerEffort = agyPlannerEffortBox.value;
  if (agyExecutorBox.value) out.executor = agyExecutorBox.value;
  if (!agyExecutorEffortBox.disabled && agyExecutorEffortBox.value) out.executorEffort = agyExecutorEffortBox.value;
  return Object.keys(out).length ? out : undefined;
}

const PERMISSION_CHOICES = [["ask", "Ask permissions"], ["edits", "Accept edits"], ["auto", "Auto mode"], ["bypass", "Bypass permissions"]];
const CODEX_PERMISSION_CHOICES = [["ask", "Ask for approvals"], ["auto", "Approve for me"], ["bypass", "Full access"]];
const ANTIGRAVITY_PERMISSION_CHOICES = [["ask", "Request review"], ["edits", "Accept edits"], ["auto", "Auto"], ["plan", "Plan"], ["bypass", "Always proceed (Turbo)"]];
const GROK_PERMISSION_CHOICES = [["ask", "Default (Ask)"], ["edits", "Accept edits"], ["auto", "Auto"], ["dontAsk", "Don't ask (Deny unapproved)"], ["plan", "Plan"], ["bypass", "Always approve"]];
const permissionChoicesFor = (provider) => provider === "codex" ? CODEX_PERMISSION_CHOICES : provider === "antigravity" ? ANTIGRAVITY_PERMISSION_CHOICES : provider === "grok" ? GROK_PERMISSION_CHOICES : PERMISSION_CHOICES;
function permissionLabel(provider, permission) {
  if (!permission) return "";
  const key = permission.startsWith("bypass") ? "bypass" : permission;
  return permissionChoicesFor(provider).find(([v]) => v === key)?.[1] || PERMISSION_CHOICES.find(([v]) => v === key)?.[1] || permission;
}
const ACP_TERMINAL_DEFAULTS = "A card opened in the provider's own terminal uses the agent's default model and effort; this choice applies to its unattended runs and follow-ups.";
const ACP_PERMISSION_CHOICES = PERMISSION_CHOICES.filter(([p]) => p === "ask" || p === "bypass");
const permissionBox = withFeatureSettings("bypass", Object.assign(choose("Permission mode for new task", []), { id: "new-permission" }));
const permissionHint = withFeatureSettings("bypass", el("span", { className: "hint", hidden: true }, icon("shield"), "Skips every check"));
function syncPermissionHint() {
  const bypass = permissionBox.value === "bypass";
  permissionHint.hidden = !bypass;
  permissionBox.parentElement?.classList.toggle("warn", bypass);
}
permissionBox.addEventListener("change", syncPermissionHint);
function setChoices(box, options, fallback = "") {
  const key = JSON.stringify(options);
  if (box.dataset.choices === key) return;
  fillSelect(box, options);
  const enabled = (v) => options.some(([val, , disabled]) => val === v && !disabled);
  box.value = enabled(box.dataset.want) ? box.dataset.want : enabled(fallback) ? fallback : (options.find(([, , disabled]) => !disabled)?.[0] ?? "");
  box.dataset.choices = key;
}

const ANTIGRAVITY_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const codexShort = (name) => (state.codex?.short || []).find((n) => n.name === name);
const modelText = (t) => t.runModel ? `${t.model || "Default model"} → ${t.runModel}` : t.model;
const AGY_FALLBACK = [["neon", "Neon (newest)"], ["opus", "Opus (newest)"], ["argon", "Argon (newest)"], ["carbon", "Carbon (newest)"]];
const agyModels = () => (state.antigravityModels?.length ? state.antigravityModels : AGY_FALLBACK);

function activeLimitsKey(now = Date.now()) {
  const lim = state.limits;
  if (!lim || typeof lim !== "object") return "";
  const parts = [];
  for (const acct of Object.keys(lim).sort()) {
    const entry = lim[acct];
    if (!entry) continue;
    const a = typeof accountLimit === "function" ? accountLimit(state, acct, now) : undefined;
    if (a) parts.push(`a:${acct}:${a.window}:${a.until}:${a.untilKnown ? 1 : 0}`);
    if (entry.models && typeof entry.models === "object") {
      for (const m of Object.keys(entry.models).sort()) {
        const ml = entry.models[m];
        if (ml && typeof ml.until === "number" && ml.until > now) parts.push(`m:${acct}:${m}:${ml.window}:${ml.until}:${ml.untilKnown ? 1 : 0}`);
      }
    }
  }
  return parts.join("|");
}
const choiceStateRefs = (limitsSig) => [
  accountBox.value, modelBox.value, modelBox.dataset.want, effortBox.dataset.want, permissionBox.dataset.want,
  agyPlannerBox.value, agyPlannerEffortBox.value, agyExecutorBox.value, agyExecutorEffortBox.value,
  agyPlannerBox.dataset.want, agyPlannerEffortBox.dataset.want, agyExecutorBox.dataset.want, agyExecutorEffortBox.dataset.want,
  modelBox.dataset.choices, effortBox.dataset.choices, permissionBox.dataset.choices,
  agyPlannerBox.dataset.choices, agyPlannerEffortBox.dataset.choices, agyExecutorBox.dataset.choices, agyExecutorEffortBox.dataset.choices,
  planFirst.box.checked, cardTerminal.box.checked, goalMode.box.checked, !!selectedPlan, state.boardVisibility,
  state.codex, state.claudeModels, state.claudeEfforts, state.defaultModels, state.externalProviders,
  state.acpCatalogs, state.grokModels, state.grokEfforts, state.antigravityModels, state.antigravityEfforts, state.antigravityListed, state.antigravityOrchestrator,
  state.autoStart, state.providerPanels, state.nativePanels, state.planningPrompt, limitsSig, state.hostTimezone, state.hostTimeOffsets,
];
let lastChoicesRefs = null;
function syncChoices() {
  const now = Date.now(), limitsSig = activeLimitsKey(now), cRefs = choiceStateRefs(limitsSig);
  if (sameRefs(cRefs, lastChoicesRefs)) { if (planFirst.box.checked) syncPlanPrompt(); return; }
  const codex = isCodex(accountBox.value), acp = externalProvider(accountBox.value), models = state.codex?.models || [];
  goalSlot.hidden = !codex || !!selectedPlan || !boardControlVisible("goalMode");
  if (goalSlot.hidden) goalMode.label.remove();
  else if (!goalMode.label.parentElement) goalSlot.append(goalMode.label);
  if (!selectedPlan && !codex && snapshotReady) goalMode.box.checked = false;
  let modelLimited = false, modelNoteText = "", agyFixedEffort = false, agyOrchUi = false;
  const annotateModels = (acct, list, isClaude) => {
    const defFallback = isClaude && typeof claudeDefaultFallback === "function" ? claudeDefaultFallback(state, acct, now) : undefined;
    return list.map(([v, text]) => {
      if (!v) {
        if (defFallback && typeof limitDefaultLabel === "function") { const l = limitDefaultLabel(defFallback.nextName, defFallback.limitedName); return [v, l, false, l]; }
        return [v, text, false];
      }
      const mLim = typeof modelLimit === "function" ? modelLimit(state, acct, v, text, now) : undefined;
      if (mLim && typeof limitModelOptionText === "function") { const l = limitModelOptionText(text, mLim, state, now); return [v, l, true, l]; }
      return [v, text, false];
    });
  };
  if (acp === "antigravity") {
    setChoices(modelBox, annotateModels(accountBox.value, agyModels(), false), agyModels()[0][0]);
    if (isAgyOrchestrator(modelBox.value)) {
      agyOrchUi = agyFixedEffort = true;
      setChoices(effortBox, [["", "Configured below"]]);
    } else {
      const agyEfforts = agyEffortsOf(modelBox.value);
      if (agyEfforts.length) setChoices(effortBox, agyEfforts.map((e) => [e, agyEffortLabel(e)]), agyEfforts.includes("high") ? "high" : agyEfforts[0]);
      else { agyFixedEffort = true; setChoices(effortBox, [["", "Not adjustable"]]); }
    }
  } else {
    const acct = accountBox.value, isClaude = !acp && !codex;
    const rawList = [defaultChoice(acct), ...(isClaude ? claudeModels() : acp ? grokChoices(acct) : codexChoices())];
    const annotated = annotateModels(acct, rawList, isClaude);
    setChoices(modelBox, annotated, "");
    const wantModel = modelBox.dataset.want || "", wantRaw = rawList.find(([v]) => v === wantModel);
    const wantLim = wantModel && typeof modelLimit === "function" ? modelLimit(state, acct, wantModel, wantRaw?.[1] || wantModel, now) : undefined;
    modelLimited = !!wantLim && annotated.some(([v, , disabled]) => v === wantModel && disabled);
    if (modelLimited) {
      const defText = annotated.find(([v]) => v === "")?.[1] || "Default";
      if (typeof limitModelFallbackNote === "function") modelNoteText = limitModelFallbackNote(wantRaw?.[1] || wantModel, acct, wantLim, defText, state, now);
      const mark = `${acct}\0${wantModel}`;
      if (modelBox.dataset.limited !== mark) { modelBox.dataset.limited = mark; effortBox.dataset.want = ""; }
    }
    const efforts = acp ? [] : !codex ? claudeEffortsOf(modelBox.value) : modelBox.value ? codexModel(codexShort(modelBox.value)?.id || modelBox.value)?.efforts || [] : [...new Set(models.flatMap((m) => m.efforts))];
    setChoices(effortBox, [["", "Default effort"], ...(acp ? grokEffortChoices(acct, modelBox.value, true) : efforts.map((e) => [e, `${e} effort`]))]);
    if (modelLimited && !effortBox.dataset.want && effortBox.value) effortBox.value = "";
  }
  if (agyOrchUi) {
    const orch = agyOrchData();
    const defPlanner = orch.planners.find((p) => p.id === (orch.defaultPlannerFor?.[modelBox.value] || ""));
    const defExecutor = orch.executors.find((e) => e.id === orch.defaultExecutor) || orch.executors[0];
    for (const [mBox, eBox, list, defItem, emptyMsg] of [
      [agyPlannerBox, agyPlannerEffortBox, orch.planners, defPlanner, "Pick a Planner first"],
      [agyExecutorBox, agyExecutorEffortBox, orch.executors, defExecutor, "Not adjustable"],
    ]) {
      setChoices(mBox, [["", defItem ? `Default (${defItem.label})` : "Default"], ...list.map((p) => [p.id, p.label])]);
      const active = list.find((p) => p.id === mBox.value) || defItem;
      eBox.disabled = !active?.efforts?.length;
      setChoices(eBox, active?.efforts?.length ? [["", "Default (High)"], ...active.efforts.map((e) => [e, agyEffortLabel(e)])] : [["", emptyMsg]]);
    }
  }
  if (typeof agyOrchRow !== "undefined") agyOrchRow.hidden = !agyOrchUi;
  if (!modelLimited) delete modelBox.dataset.limited;
  if (typeof modelLimitNote !== "undefined") { setText(modelLimitNote, modelNoteText); modelLimitNote.hidden = !modelNoteText; }
  setChoices(permissionBox, permissionChoicesFor(acp || (codex ? "codex" : "claude")), "bypass");
  effortBox.disabled = agyFixedEffort;
  modelBox.title = "Model for new task";
  effortBox.title = agyOrchUi ? AGY_ORCH_EFFORT_TIP : agyFixedEffort ? AGY_FIXED_EFFORT_TIP : "Effort for new task";
  permissionBox.title = "Permission mode for new task";
  autoTitle.box.disabled = titleSplit.arrow.disabled = state.autoStart === false;
  const providerPanel = acp ? state.providerPanels?.[acp] : undefined;
  cardTerminal.label.title = acp === "grok" ? "Run Grok inside the card. Leave unchecked to use the selected session location." : providerPanel ? `Run this task in a terminal inside its card instead of ${providerPanel}.` : acp === "antigravity" ? "Run agy inside the card. Leave unchecked to open agy in an editor tab." : CARD_TERMINAL_TIP;
  setChoices(launchBox, launchOptions(acp));
  launchBox.hidden = !!selectedPlan || (codex && goalMode.box.checked) || (boardControlVisible("cardTerminal") && cardTerminal.box.checked) || (acp !== "grok" && !hasProviderPanel(acp || (codex ? "codex" : undefined)));
  syncPlanPrompt(); syncPermissionHint();
  if (typeof syncAccountColor === "function") syncAccountColor();
  lastChoicesRefs = choiceStateRefs(limitsSig);
}

const toggle = (id, label, title, on = false) => {
  const box = el("input", { type: "checkbox", id, checked: savedDrafts[id] ?? on, onchange: () => saveDrafts() });
  return { box, label: el("label", { htmlFor: id, className: "toggle sw", title }, box, el("span", { className: "sw-t" }), label) };
};
const AUTO_TITLE_TIP = "When the title box is empty, a Claude task takes the title Claude Code gives its session after the first reply, and shows its prompt's first line until then. A Codex task is named by Luna, and a Grok or Antigravity task by the agent's default model on its own account, before it starts automatically.";
const autoTitle = toggle("autoTitle", "Auto title", AUTO_TITLE_TIP, true);
const helperName = (model) => claudeModels().find(([m]) => m === model)?.[1] || model;
function helperToggle(t, action, name, def, text) {
  const menuLabel = `Provider, model and effort for ${name}`;
  const arrow = el("button", { type: "button", className: "split-arrow", ariaLabel: menuLabel, title: menuLabel, attr: { "aria-haspopup": "menu" } }, icon("down"));
  const wrap = el("span", { className: "split" }, t.label, arrow);
  arrow.onclick = (e) => {
    e.stopPropagation();
    if (!actionMenu.hidden && menuFor?.anchor === arrow) return shutActionMenu(false);
    const r = arrow.getBoundingClientRect();
    openActionMenu(action, arrow, accountBox.value, r.left, r.bottom + 2);
  };
  wrap.addEventListener("contextmenu", (e) => {
    if (arrow.disabled) return;
    e.preventDefault(); e.stopPropagation();
    openActionMenu(action, arrow, accountBox.value, e.clientX, e.clientY);
  });
  function draw(tip, namedBy) {
    const own = accountBox.value, account = pickedAccount(action, own), provider = helperProvider(action, own), p = pickedModel(action, provider);
    const fallback = provider === "claude" ? helperName(def.model) : provider === "codex" ? codexShort(def.codex)?.label || def.codex[0].toUpperCase() + def.codex.slice(1) : ACP_NAMES[provider];
    const model = p?.model ? pickModels(provider, account).find(([v]) => v === pickedId(provider, p.model))?.[1] || p.model : fallback;
    const named = namedBy || text(model, (p && p.effort) || def.effort);
    t.label.title = arrow.disabled ? tip : `${named}. ${tip} ${pickHint(action, own)}`;
    arrow.title = arrow.disabled ? tip : menuLabel;
  }
  return { wrap, arrow, draw };
}
const titleSplit = helperToggle(autoTitle, "title", "Title", { model: "haiku", effort: "low", codex: "luna" }, (name, effort) => effort === "low" ? `Title: ${name}` : `Title: ${name}·${effort}`);
let lastHelperToggleRefs = null;
function drawHelperToggles() {
  const hRefs = [accountBox.value, state.autoStart, state.actionPicks, state.accounts, state.codex, state.claudeModels, state.externalProviders, state.acpCatalogs, state.grokModels, state.antigravityModels, state.antigravityEfforts, state.antigravityListed, activeLimitsKey(), state.helperModels];
  if (sameRefs(hRefs, lastHelperToggleRefs)) return;
  lastHelperToggleRefs = hRefs;
  titleSplit.draw(state.autoStart === false ? "Auto-start is off (entomatical.autoStart), so an untitled task is not named automatically. Type a title, or use Generate title with Haiku from the card's menu." : AUTO_TITLE_TIP, providerOf(accountBox.value) === "claude" ? "Title: Claude Code" : undefined);
  const planner = helperProvider("plan", accountBox.value);
  planSplit.draw(planner === "grok" || planner === "antigravity" ? `${PLAN_FIRST_TIP} ${PLAN_FIRST_NO_READS}` : PLAN_FIRST_TIP, `Plan first: ${helperUses("plan", accountBox.value)}`);
}
function helperProvider(action, own) {
  if (action === "finish") { const a = finishAccount(); return a ? providerOf(a) : "claude"; }
  return providerOf(pickedAccount(action, own));
}
let draftPicksCarried = false;
function carryDraftPicks() {
  if (draftPicksCarried) return;
  draftPicksCarried = true;
  for (const [key, action, def] of [["titlePick", "title", { model: "haiku", effort: "low" }]]) {
    const saved = savedDrafts[key];
    if (!saved || typeof saved !== "object" || state.actionPicks?.[action]) continue;
    const pick = { provider: "claude" };
    if (typeof saved.model === "string" && saved.model && saved.model !== def.model) pick.model = saved.model;
    if (CLAUDE_EFFORTS.includes(saved.effort) && saved.effort !== def.effort) pick.effort = saved.effort;
    if (!pick.model && !pick.effort) continue;
    state.actionPicks = { ...(state.actionPicks || {}), [action]: pick };
    send("setActionPick", { action, pick });
  }
}
let lastUsedApplied = false;
function startOnLastUsed() {
  if (lastUsedApplied) return;
  lastUsedApplied = true;
  const used = state.lastUsed;
  if (!used || promptBox.value.trim() || selectedPlan) return;
  if (draftAccount !== null) draftAccount = undefined;
  delete accountBox.dataset.names;
  for (const [box, value] of [[modelBox, used.model], [effortBox, used.effort], [permissionBox, used.permission],
    [agyPlannerBox, used.agyOrchestrator?.planner], [agyPlannerEffortBox, used.agyOrchestrator?.plannerEffort],
    [agyExecutorBox, used.agyOrchestrator?.executor], [agyExecutorEffortBox, used.agyOrchestrator?.executorEffort]]) { box.dataset.want = value || ""; delete box.dataset.choices; }
}

const OPEN_IN = [["panel", "Panel"], ["terminal", "Terminal"]];
const OPEN_IN_TIP = "Where this card's session opens. Terminal: a terminal on the card, where the board types the card's notices. Panel: the Claude Code panel, where the session listens for them.";
const openInChoice = (label) => withFeatureSettings("openTabs", Object.assign(choose(label, OPEN_IN), { title: OPEN_IN_TIP, className: "open-in" }));
const hasProviderPanel = (provider) => provider === "grok" || provider === "antigravity" ? !!state.providerPanels?.[provider] : !!state.nativePanels?.[provider ?? "claude"];
const launchOptions = (provider) => provider === "grok" ? (hasProviderPanel(provider) ? [OPEN_IN[1], OPEN_IN[0]] : [OPEN_IN[1]]) : OPEN_IN;
const launchChoice = (provider) => withFeatureSettings("openTabs", Object.assign(choose("Where the task opens", launchOptions(provider)), { className: "open-in" }));
const launchBox = launchChoice();
launchBox.value = "panel";
const startIn = new Map(), resumeIn = new Map();
const panelChoice = (t) => !!t.orchestrator && !t.provider && !t.headless && !t.openedBy && !t.planRun && !t.role && !t.council;

const PLAN_FIRST_TIP = "Add task makes the card without starting it. A planner then writes a plan for the task in its own tab beside the board, where you see what it was sent, each file it reads, its thinking and its answer. The plan is saved to workflows/, where Run a plan… lists it, and the card gets a Run this plan now button. If the planner needs an answer first, its questions appear on the card. The plan's steps run on the account, model, effort and permission mode picked above.";
const PLAN_FIRST_NO_READS = "A Grok or Antigravity planner cannot read the project's files here: it plans from a project summary.";
const planFirst = toggle("planFirst", "Plan first", PLAN_FIRST_TIP);
const goalMode = toggle("goalMode", "Goal mode", "Use this task as a goal in the Codex IDE panel. Replaces Plan first and Card terminal.");
const goalSlot = withFeatureSettings("goalMode", el("span", { hidden: true }));
const planSplit = helperToggle(planFirst, "plan", "Plan first", { model: "fable", effort: "max", codex: "astra" }, (name) => name);
const PLAN_PROMPT_TIP = "What the planner is sent: its method, this project's checks, and your task last. The planner's own tab shows the exact text of each run.";
const planPromptBox = el("textarea", { readOnly: true, rows: 12, ariaLabel: "Planning prompt" });
const planPromptView = withFeatureSettings("planFirst", el("details", { className: "plan-prompt", hidden: true, open: true }, el("summary", { textContent: "Planning prompt", title: PLAN_PROMPT_TIP }), planPromptBox), { keepDefaults: true });
function syncPlanPrompt() {
  const template = state.planningPrompt;
  const on = boardControlVisible("planFirst") && planFirst.box.checked && typeof template === "string" && !!template;
  planPromptView.hidden = !on;
  if (!on) return;
  const text = template.split("{{task}}").join(promptBox.value.trim());
  if (planPromptBox.value !== text) { planPromptBox.value = text; planPromptBox.rows = Math.min(24, text.split("\n").length + 2); }
}
const CARD_TERMINAL_TIP = "Run this task in a terminal inside its card instead of a VS Code terminal or the Claude panel. Its parent card (and theirs) can read that terminal and type into it, and is told when you type there.";
const cardTerminal = toggle("cardTerminal", "Card terminal", CARD_TERMINAL_TIP);
for (const choice of [planFirst, cardTerminal, goalMode]) {
  choice.box.addEventListener("change", () => {
    if (choice.box.checked) { if (choice === goalMode) planFirst.box.checked = cardTerminal.box.checked = false; else goalMode.box.checked = false; }
    syncChoices(); saveDrafts();
  });
}

const profileBox = withFeatureSettings("blockedProfile", Object.assign(choose("Capability profile for new task", []), { id: "new-profile" }));
const profileNote = withFeatureSettings("blockedProfile", el("p", { className: "muted profile-note", role: "status" }), { keepDefaults: true });
const profileListBody = el("div", { className: "muted" });
const profileLists = withFeatureSettings("blockedProfile", el("details", { className: "profile-lists", hidden: true }, el("summary", { textContent: "Show all" }), profileListBody), { keepDefaults: true });
const shownProfile = () => profileBox.value ? { ref: profileBox.value, revision: state.profiles?.entries.find((e) => e.ref === profileBox.value)?.revision } : undefined;
let lastProfilesRefs = null;
function syncProfiles() {
  const pRefs = [state.profiles, accountBox.value, profileBox.value, profileBox.dataset.want, profileBox.dataset.choices, draftProfile, snapshotReady];
  if (sameRefs(pRefs, lastProfilesRefs)) return;
  const p = state.profiles;
  if (snapshotReady && draftProfile && draftProfile.ref !== "provider-defaults" && !p?.entries.some((e) => e.ref === draftProfile.ref && e.revision === draftProfile.revision)) draftProfile = null;
  profileBox.hidden = !p && draftProfile === undefined;
  profileNote.hidden = !p || draftProfile === null;
  profileLists.hidden = true;
  if (profileBox.hidden) { lastProfilesRefs = pRefs; return; }
  const choices = [["provider-defaults", "Provider defaults"], ...(p?.entries || []).map((e) => [e.ref, `${e.name} (${e.scope}) r${e.revision}`])];
  if (draftProfile === null) choices.unshift(["", "Choose a capability profile"]);
  setChoices(profileBox, choices, "provider-defaults");
  if (draftProfile !== undefined) profileBox.value = profileBox.dataset.want = draftProfile?.ref || "";
  if (profileNote.hidden) { lastProfilesRefs = [state.profiles, accountBox.value, profileBox.value, profileBox.dataset.want, profileBox.dataset.choices, draftProfile, snapshotReady]; return; }
  const e = p.entries.find((x) => x.ref === profileBox.value), why = e?.blocked?.[accountBox.value], lists = (why && e.lists?.[accountBox.value]) || [];
  profileBox.title = profileBox.selectedOptions[0]?.textContent || "Capability profile for new task";
  profileNote.textContent = [e ? (why ? `Blocked: ${e.name} r${e.revision}: ${why}` : `${e.name} r${e.revision} runs with exactly its manifest.`) : "Capabilities: Provider defaults (the account's own MCP servers, skills and plugins, as the provider is set up).", ...p.errors].join(" ");
  profileNote.classList.toggle("asks", !!why || p.errors.length > 0);
  profileListBody.replaceChildren(...lists.map((x) => el("p", { textContent: x })));
  profileLists.hidden = !lists.length;
  lastProfilesRefs = [state.profiles, accountBox.value, profileBox.value, profileBox.dataset.want, profileBox.dataset.choices, draftProfile, snapshotReady];
}
profileBox.addEventListener("change", () => { if (!profileBox.value) return; draftProfile = shownProfile(); syncProfiles(); syncDraftBlock(); saveDrafts(); });
accountBox.addEventListener("change", syncProfiles);

const asanaBox = Object.assign(choose("Asana task for new task", []), { id: "new-link" });
let asanaGeneration, lastAsanaRefs = null;
function syncAsana() {
  const aRefs = [state.asana, state.contextSource, asanaBox.dataset.choices];
  if (sameRefs(aRefs, lastAsanaRefs)) return;
  const a = state.asana;
  asanaBox.hidden = ["obsidian", "github", "none"].includes(state.contextSource) || !a;
  if (asanaGeneration !== a?.generation) { asanaGeneration = a?.generation; asanaBox.value = asanaBox.dataset.want = ""; delete asanaBox.dataset.choices; }
  if (a) {
    setChoices(asanaBox, [["", a.error ? "Asana: not readable" : "No Asana task"], ["new", "New Asana task"], ...(a.tasks || []).map((t) => [t.gid, t.name])]);
    asanaBox.title = a.error || `Asana project: ${a.projectName || ""}${a.truncated ? " (only the first 500 open tasks are listed)" : ""}`;
  }
  lastAsanaRefs = [state.asana, state.contextSource, asanaBox.dataset.choices];
}
asanaBox.addEventListener("change", () => { asanaBox.dataset.want = asanaBox.value; });

const obsidianBox = choose("Obsidian note for new task", []);
let lastObsidianRefs = null;
function syncObsidian() {
  const oRefs = [state.obsidian, state.contextSource, obsidianBox.dataset.choices];
  if (sameRefs(oRefs, lastObsidianRefs)) return;
  const o = state.obsidian;
  obsidianBox.hidden = state.contextSource !== "obsidian" || !o;
  if (o) {
    obsidianBox.disabled = !!o.error;
    setChoices(obsidianBox, [["", o.error ? "Obsidian: not readable" : "No Obsidian note"], ["new", "New Obsidian note"], ...(o.notes || []).map((n) => [n, n])]);
    obsidianBox.title = o.error || `Obsidian folder: ${o.folderName || ""}${o.truncated ? " (only the first 500 notes are listed; choose a smaller folder)" : ""}`;
  }
  lastObsidianRefs = [state.obsidian, state.contextSource, obsidianBox.dataset.choices];
}
obsidianBox.addEventListener("change", () => { obsidianBox.dataset.want = obsidianBox.value; });

const githubBox = choose("GitHub issue for new task", []);
const githubRefreshBtn = button("Refresh GitHub issues", () => send("githubRefresh"), "Refresh GitHub issues", "b-ghost");
const githubHint = el("span", { className: "muted cmp-limit-note", role: "status", hidden: true });
const githubControls = el("div", { className: "row", hidden: true }, githubBox, githubRefreshBtn);
let lastGithubRefs = null;
function syncGithub() {
  const gRefs = [state.github, state.contextSource, githubBox.dataset.choices];
  if (sameRefs(gRefs, lastGithubRefs)) return;
  const on = state.contextSource === "github", g = state.github;
  githubControls.hidden = !on;
  if (!on) { githubHint.hidden = true; lastGithubRefs = gRefs; return; }
  setChoices(githubBox, [["", g?.loading ? "Loading…" : g?.error ? "GitHub: not readable" : "No issue"], ...(g?.issues || []).map((i) => [String(i.number), `#${i.number} ${i.title}`])]);
  githubBox.disabled = githubRefreshBtn.disabled = !!g?.loading;
  if (g?.error) githubBox.disabled = true;
  githubBox.title = g?.error || (g?.repo?.nameWithOwner ? `GitHub: ${g.repo.nameWithOwner}` : "GitHub");
  setText(githubHint, g?.error || "");
  githubHint.hidden = !g?.error;
  lastGithubRefs = [state.github, state.contextSource, githubBox.dataset.choices];
}
githubBox.addEventListener("change", () => { githubBox.dataset.want = githubBox.value; });

const contextSourceBox = Object.assign(choose("Choose context source", []), { id: "new-context-source", className: "ctx-source" });
contextSourceBox.addEventListener("change", () => { const source = contextSourceBox.value; contextSourceBox.value = ""; if (source) send("contextSource", { source }); });
let lastContextSourceRefs = null;
function paintContextSource() {
  const bRefs = [state.asana, state.obsidian, state.github, state.contextSource];
  if (sameRefs(bRefs, lastContextSourceRefs)) return;
  lastContextSourceRefs = bRefs;
  const a = state.asana, o = state.obsidian, g = state.github, cs = state.contextSource;
  const hasSource = cs === "obsidian" ? !!o : cs === "github" ? true : cs !== "none" && !!a;
  const label = cs === "obsidian" ? (!o ? "Choose context source" : o.error ? "Obsidian: not readable" : `Obsidian: ${o.folderName || "folder"}`)
    : cs === "github" ? (g?.error ? "GitHub: not readable" : g?.repo?.nameWithOwner ? `GitHub: ${g.repo.nameWithOwner}` : "GitHub")
    : cs === "none" || !a ? "Choose context source" : a.error ? "Asana: not readable" : `Asana: ${a.projectName || "project"}`;
  setChoices(contextSourceBox, [["", label], ["asana", "Asana project…"], ["obsidian", "Obsidian vault or folder…"], ["github", "GitHub"], ...(hasSource ? [["none", "No context source"]] : [])]);
  contextSourceBox.value = "";
  contextSourceBox.title = (cs === "obsidian" ? o?.error : cs === "github" ? g?.error : a?.error) || "Choose an Asana project or Obsidian folder for new cards";
}

const newTaskFields = () => {
  const agyOrchestrator = agyOrchestratorValue();
  const longHorizon = typeof activeHorizonAttachment === "function" ? activeHorizonAttachment(promptBox.value) : undefined;
  return {
    title: pendingTitle, prompt: promptBox.value, account: accountBox.value, model: modelBox.value, effort: effortBox.value, permission: permissionBox.value,
    profile: profileBox.hidden ? "" : profileBox.value, parentId, helpers: helperChain("new"),
    ...(agyOrchestrator ? { agyOrchestrator } : {}),
    ...(longHorizon ? { longHorizon } : {}),
    autoTitle: !autoTitle.box.disabled && (!boardControlVisible("autoTitle") || autoTitle.box.checked),
    planFirst: boardControlVisible("planFirst") && planFirst.box.checked,
    cardTerminal: boardControlVisible("cardTerminal") && cardTerminal.box.checked,
    ...(boardControlVisible("goalMode") && isCodex(accountBox.value) && !selectedPlan && goalMode.box.checked ? { goalMode: true, launchIn: "panel" } : launchBox.hidden ? {} : { launchIn: launchBox.value }),
    ...(boardControlVisible("contextLinks") ? {
      asana: asanaBox.hidden ? "" : asanaBox.value, asanaProject: state.asana?.project, asanaGeneration: state.asana?.generation,
      obsidian: obsidianBox.hidden ? "" : obsidianBox.value, ...(githubControls.hidden || !githubBox.value ? {} : { githubIssue: Number(githubBox.value) }),
    } : {}),
  };
};
const MAX_SAVED_CREATES = 10, PENDING_CREATE_TTL_MS = 10 * 60 * 1000;
const capMap = (map, max = MAX_SAVED_CREATES) => { while (map.size > max) map.delete(map.keys().next().value); };
const initialNow = Date.now();
const pendingCreates = new Map((savedDrafts.pendingCreates || []).filter(([, e]) => !e?.at || initialNow - e.at < PENDING_CREATE_TTL_MS).map(([id, e]) => [id, e?.at ? e : { ...e, at: initialNow }]).slice(-MAX_SAVED_CREATES));
const refusedCreates = new Map((savedDrafts.refusedCreates || []).slice(-MAX_SAVED_CREATES));
let latestCreate = pendingCreates.has(savedDrafts.latestCreate) ? savedDrafts.latestCreate : undefined;
const createFormKey = () => JSON.stringify([
  promptBox.value, pendingTitle, parentId, draftAccount, draftProfile,
  ...[modelBox, effortBox, permissionBox, agyPlannerBox, agyPlannerEffortBox, agyExecutorBox, agyExecutorEffortBox, asanaBox, obsidianBox, githubBox].map((box) => box.dataset.want || ""),
  autoTitle.box.checked, planFirst.box.checked, goalMode.box.checked, cardTerminal.box.checked, helperChain("new"),
]);
const submitTask = (type) => {
  if (taskButton.disabled) return;
  const fields = newTaskFields(), helpers = { refinement: refinements.get("new") };
  fields.createId = latestCreate = newRequestId();
  fields.profileRevision = shownProfile()?.revision;
  const usedAgyOrch = agyOrchestratorValue();
  fields.lastUsed = { model: modelBox.value, effort: effortBox.value, permission: permissionBox.dataset.want || "", ...(usedAgyOrch ? { agyOrchestrator: usedAgyOrch } : {}) };
  const filled = promptBox.value.trim(); promptBox.value = ""; grow(promptBox);
  if (recording) { dropDictation = true; liveText = ""; send("dictateCancel"); }
  if (filled) {
    pendingTitle = ""; parentId = ""; draftAccount = draftProfile = undefined;
    for (const b of [asanaBox, obsidianBox, githubBox]) b.value = b.dataset.want = "";
    launchBox.selectedIndex = 0; goalMode.box.checked = false; clearRefinement("new");
    if (typeof clearHorizonAttachment === "function") clearHorizonAttachment();
  }
  pendingCreates.set(latestCreate, { message: { type, ...fields }, ...helpers, emptyForm: createFormKey(), at: Date.now() });
  capMap(pendingCreates); saveDrafts();
  const closeNow = filled && type === "create" && boardUi.compose && !selectedPlan;
  if (closeNow) closeComposer({ clearTyping: true });
  else if (filled && typeof clearTypingGrace === "function") clearTypingGrace(true);
  send(type, fields);
  if (filled && !closeNow) render();
};
const addTask = () => submitTask("create");
promptBox.onkeydown = (e) => {
  if (e.key === "Enter" && e.ctrlKey) addTask();
  else if (e.key === "Tab" && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && !e.isComposing && !taskButton.disabled && !taskButton.hidden) { e.preventDefault(); taskButton.focus(); }
};

let recording = "", liveText = "", dropDictation = false;
const micOff = () => "";
const syncProvider = choose("Provider to sync models for", AGENT_PROVIDERS);
const syncRow = withFeatureSettings("accounts", el("div", { className: "row" }, el("label", { textContent: "Models" }, syncProvider),
  button("Sync models", () => send("syncModels", { provider: syncProvider.value }), "Ask this provider which models it lists now and update its model list")));
const paintMic = (b) => {
  const on = recording, off = micOff(b.box);
  b.hidden = !on && !boardControlVisible("dictate");
  b.replaceChildren(icon(on ? "stop" : "mic"), on && recording !== "recording" ? "…" : on ? "Stop" : "Dictate");
  b.disabled = !on && (!!off || !!recording);
  b.title = !on ? off || state.dictation || "" : recording === "starting" ? "Starting microphone…" : recording === "stopping" ? "Finishing dictation…" : "Stop and put the text here";
};
const paintMics = () => document.querySelectorAll(".dictate button:not(.attach)").forEach(paintMic);
const mic = (box) => {
  const b = button("Dictate", () => { box.focus(); send("dictate", { account: accountBox.value }); });
  b.box = box; paintMic(b);
  return withFeatureSettings("dictate", b);
};
accountBox.addEventListener("change", paintMics);
const grow = (box) => { if (box.offsetParent !== null) { box.style.height = "auto"; box.style.height = `${box.scrollHeight + 2}px`; } };
let resizeGrowFrame;
function growVisibleTextareas() {
  resizeGrowFrame = undefined;
  const boxes = [...document.querySelectorAll(".dictate textarea")].filter((box) => box.offsetParent !== null);
  for (const box of boxes) box.style.height = "auto";
  const heights = boxes.map((box) => box.scrollHeight + 2);
  boxes.forEach((box, i) => { box.style.height = `${heights[i]}px`; });
}
window.addEventListener("resize", () => {
  if (typeof requestAnimationFrame !== "function") growVisibleTextareas();
  else if (resizeGrowFrame === undefined) resizeGrowFrame = requestAnimationFrame(growVisibleTextareas);
});

const ATTACH_MAX = 20 * 1024 * 1024;
const ATTACH_TIP = "Attach files: each file's path goes into the text for the session to open. You can also paste an image or a copied file into the box.";
const fileBase64 = (file) => new Promise((resolve) => {
  const reader = new FileReader();
  reader.onload = () => { const url = String(reader.result); resolve(url.slice(url.indexOf(",") + 1)); };
  reader.onerror = () => resolve("");
  reader.readAsDataURL(file);
});
async function attachPasted(box, files) {
  const read = await Promise.all(files.filter((f) => f.size <= ATTACH_MAX).map(async (f) => ({ name: f.name, data: await fileBase64(f) })));
  send("attachData", { target: box.dataset.draftTarget, files: read, tooLarge: files.filter((f) => f.size > ATTACH_MAX).map((f) => f.name) });
}
function insertAttached(text) {
  const box = promptBox, at = box.selectionEnd ?? box.value.length, before = box.value.slice(0, at);
  const head = `${before}${before && !before.endsWith("\n") ? "\n" : ""}${text}\n`;
  box.value = head + box.value.slice(at).replace(/^\n/, "");
  box.setSelectionRange(head.length, head.length);
  box.dispatchEvent(new Event("input")); box.focus();
}
const attach = (box) => boardControl("attach", Object.assign(button("Attach", () => { box.focus(); send("attach", { target: box.dataset.draftTarget }); }, ATTACH_TIP, "", "clip"), { className: "attach", ariaLabel: "Attach files" }));
const withMic = (box) => {
  box.addEventListener("input", () => grow(box));
  box.addEventListener("paste", (e) => {
    const files = [...(e.clipboardData?.files || [])];
    if (!files.length || e.clipboardData.getData("text/plain")) return;
    e.preventDefault(); void attachPasted(box, files);
  });
  return el("div", { className: "dictate" }, box, mic(box), attach(box));
};
