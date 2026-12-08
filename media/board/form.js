// Entomatical board, new task form: fields, choices, toggles, plan prompt, profiles, Asana, Obsidian, Done pin, mic and attachments. Loaded after core.js.
// The new-task form is built once so status updates never wipe what is being typed.
const subtaskOf = el("div", { className: "muted cmp-sub" }); // render fills it; form.css draws its × and Use no parent
// The add-task title box was removed (F101, the user, 12 November 2026): the Haiku title toggle or the prompt's first line names the card.
// A title that comes back with a refused create (or an old draft) is held here and sent with the next Add task.
let pendingTitle = "";
// The ids tie the composer's controls to any labels (compose.js).
const promptBox = el("textarea", { id: "new-prompt", placeholder: "Task prompt", rows: 2 });
const accountBox = el("select", { id: "new-account", ariaLabel: "Account for new task", title: "Account for new task" });
const choose = (label, options) => el("select", { ariaLabel: label, title: label }, ...options.map(([value, text]) => el("option", { value, textContent: text })));
// Every model menu lists every model its provider's binary lists (the user, 28 November 2026). Claude: what the claude binary lists
// (state.claudeModels, src/models.ts claudeChoices: its four short names, then its other versions by exact id), the four until it has
// answered. Codex: the models and efforts its CLI lists (state.codex). Grok in its terminal: what `grok models` lists for the profile
// (state.grokModels). Antigravity in its terminal: what `agy models` lists (state.antigravityModels). An unattended Grok or Antigravity
// card: what its agent last advertised (state.acpCatalogs, from the board's acp-catalog.json). "" leaves the default.
const CLAUDE_MODELS = [["opus", "Opus"], ["sonnet", "Sonnet"], ["haiku", "Haiku"], ["fable", "Fable"]];
// the user, 23 November 2026: every model menu names the version ("Fable 5.2", from the host's state.claudeModels), and its first entry
// names the account's default ("Default: Fable 5.2", state.defaultModels).
const claudeModels = () => state.claudeModels || CLAUDE_MODELS;
const defaultChoice = (account, unknown = "Default model") => ["", state.defaultModels?.[account] ? `Default: ${state.defaultModels[account]}` : unknown];
// Codex's hidden models (the user, 28 November 2026: "list the hidden ones too") come last in every Codex list, each marked.
const hiddenMark = (m, text) => m.hidden ? `${text} · hidden` : text;
const codexChoices = () => (state.codex?.models || []).map((m) => [m.model, hiddenMark(m, m.label && m.label !== m.model ? `${m.label} (${m.model})` : m.model)]);
// Every Grok model menu (the user, 3 December 2026: "Anytime we're selecting Grok anything, we have to have a selection between its
// different models", the task form, unattended or not, Refine draft, Title, Review, Finish and the plan setup): what the
// account last advertised in a session (state.acpCatalogs, with Grok's own names), then every other id `grok models` lists for its profile
// (state.grokModels). The two name the same ids, so a pick runs in a terminal and over ACP alike; a Grok menu is never Default alone
// because no session of the account has opened yet.
const grokChoices = (account) => {
  const seen = acpCatalog(account)?.models || [];
  return [...seen, ...(state.grokModels?.[account] || []).filter((id) => !seen.some(([v]) => v === id)).map((id) => [id, id])];
};
// Every Grok effort menu (the user, 3 December 2026: "list the effort levels too"): the levels the host read for the picked model
// (state.grokEfforts, Board.grokEfforts; "" is the default model's), so grok-4.5 offers no xhigh; else what the account last advertised.
// Every Antigravity helper and delegation menu (F102, F123; 5 December 2026): what the account last advertised in a session
// (state.acpCatalogs), then every other model `agy models` lists (state.antigravityListed, labelled from state.antigravityModels), the
// source of the form's terminal menu, so these menus no longer stay at Default until an ACP session of the account has opened. agy's
// ids carry their effort (gemini-4-neon-high) where `agy acp` advertises the model alone (gemini-4-neon) and the effort apart, so each
// listed id is split into its model and its effort levels.
const AGY_EFFORT_IN_ID = /-(low|medium|high|xhigh|max)$/;
const AGY_EFFORT_ORDER = ["low", "medium", "high", "xhigh", "max"];
const AGY_EFFORT_LABELS = { low: "Low", medium: "Medium", high: "High", xhigh: "Extra High", max: "Max" };
const AGY_FIXED_EFFORT_TIP = "Not adjustable for this model: Antigravity manages its effort automatically.";
const AGY_ORCH_EFFORT_TIP = "Orchestrator uses separate Planner and Executor settings below.";
const isAgyOrchestrator = (model) => !!model && /^gemini-pro-orchestrator(?:-[a-z0-9-]+)?$/i.test(String(model).trim());
const agyOrchData = () => state.antigravityOrchestrator || {
  planners: [
    { id: "gemini-4-neon", label: "Gemini 4 Neon", efforts: ["low", "medium", "high", "xhigh"] },
    { id: "gemini-4-carbon", label: "Gemini 4 Carbon", efforts: ["low", "medium", "high"] },
    { id: "claude-opus-5-5", label: "Claude Opus 5.5", efforts: ["low", "medium", "high"] },
  ],
  executors: [
    { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen", efforts: ["low", "medium", "high", "xhigh"] },
    { id: "gemini-4-neon", label: "Gemini 4 Neon", efforts: ["low", "medium", "high", "xhigh"] },
    { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", efforts: ["low", "medium", "high"] },
  ],
  defaultPlannerFor: { "gemini-pro-orchestrator-neon": "gemini-4-neon", "gemini-pro-orchestrator": "gemini-4-carbon" },
  defaultExecutor: "gemini-4-hydrogen",
};
const agyOrchModelShort = (id) => {
  const m = agyOrchData();
  const entry = m.planners.find((p) => p.id === id) || m.executors.find((e) => e.id === id);
  return (entry?.label || id).replace(/^Gemini \d+(?:\.\d+)? |^Claude /, "");
};
const agyOrchestratorSummary = (cfg) => {
  if (!cfg || typeof cfg !== "object") return "";
  const parts = [];
  if (cfg.planner || cfg.plannerEffort) parts.push(`Planner: ${[cfg.planner ? agyOrchModelShort(cfg.planner) : "default", cfg.plannerEffort].filter(Boolean).join(" ")}`);
  if (cfg.executor || cfg.executorEffort) parts.push(`Executor: ${[cfg.executor ? agyOrchModelShort(cfg.executor) : "default", cfg.executorEffort].filter(Boolean).join(" ")}`);
  return parts.join(" · ");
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
  const seen = acpCatalog(account)?.models || [];
  const listed = agyListedSplit().size
    ? [...agyListedSplit()].map(([v, m]) => [v, m.label])
    : (state.antigravityModels || []);
  return [...seen, ...listed.filter(([v]) => !seen.some(([s]) => s === v))];
};
const agyModelHasFixedEffort = (_account, model) => {
  if (!model) return false;
  if (AGY_EFFORT_IN_ID.test(model)) return true;
  if (state.antigravityEfforts && Object.prototype.hasOwnProperty.call(state.antigravityEfforts, model)) {
    return state.antigravityEfforts[model].length === 0;
  }
  const split = agyListedSplit().get(model);
  return split ? split.efforts.length === 0 : false;
};
/** The effort levels for an Antigravity model (or union across models when none is picked). */
const agyEffortChoices = (account, model) => {
  if (model) {
    if (AGY_EFFORT_IN_ID.test(model)) return [];
    if (state.antigravityEfforts && Object.prototype.hasOwnProperty.call(state.antigravityEfforts, model)) {
      return state.antigravityEfforts[model].map((e) => [e, agyEffortLabel(e)]);
    }
    const split = agyListedSplit();
    if (split.has(model)) {
      const efforts = split.get(model).efforts;
      return AGY_EFFORT_ORDER.filter((e) => efforts.includes(e)).map((e) => [e, agyEffortLabel(e)]);
    }
    if (!state.antigravityModels?.length && !split.size && AGY_FALLBACK.some(([m]) => m === model)) {
      return agyEffortsOf(model).map((e) => [e, agyEffortLabel(e)]);
    }
    return (acpCatalog(account)?.efforts || []).map(([v, label]) => [v, agyEffortLabel(v, label)]);
  }
  if (state.antigravityEfforts) {
    const all = [...new Set(Object.values(state.antigravityEfforts).flat())];
    if (all.length) return AGY_EFFORT_ORDER.filter((e) => all.includes(e)).map((e) => [e, agyEffortLabel(e)]);
  }
  const split = agyListedSplit();
  if (split.size) {
    const listed = [...split.values()].flatMap((m) => m.efforts);
    if (listed.length) return AGY_EFFORT_ORDER.filter((e) => listed.includes(e)).map((e) => [e, agyEffortLabel(e)]);
  }
  return (acpCatalog(account)?.efforts || []).map(([v, label]) => [v, agyEffortLabel(v, label)]);
};
const GROK_EFFORT_FALLBACK = {
  "grok-4.5": [["low", "Low"], ["medium", "Medium"], ["high", "High"]],
  default: [["low", "Low"], ["medium", "Medium"], ["high", "High"], ["xhigh", "Extra High"]],
};
const grokEffortChoices = (account, model, terminal = false) => {
  const fromHost = state.grokEfforts?.[account]?.[model || ""] || acpCatalog(account)?.efforts;
  if (fromHost?.length) return fromHost;
  if (terminal && (state.grokModels?.[account] || []).length) return GROK_EFFORT_FALLBACK[model] || GROK_EFFORT_FALLBACK.default;
  return [];
};
const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
// The effort levels the claude binary lists for a model (state.claudeEfforts): Haiku 4.5 lists none, Opus 4.6 no xhigh. All five for "" (the default model) and until it has answered.
const claudeEffortsOf = (model) => (model && state.claudeEfforts?.[model]) || CLAUDE_EFFORTS;
const isCodex = (account) => (state.codex?.accounts || []).includes(account);
const externalProvider = (account) => state.externalProviders?.[account];
const isAcpTask = (task) => task.provider === "grok" || task.provider === "antigravity";
const ACP_NAMES = { grok: "Grok", antigravity: "Antigravity" };
const acpCatalog = (account) => state.acpCatalogs?.[account];
const codexModel = (model) => (state.codex?.models || []).find((m) => m.model === model);
const modelBox = Object.assign(choose("Model for new task", []), { id: "new-model" });
const effortBox = Object.assign(choose("Effort for new task", []), { id: "new-effort" });
const agyPlannerBox = Object.assign(choose("Orchestrator planner model", []), { id: "new-agy-planner" });
const agyPlannerEffortBox = Object.assign(choose("Orchestrator planner effort", []), { id: "new-agy-planner-effort" });
const agyExecutorBox = Object.assign(choose("Orchestrator executor model", []), { id: "new-agy-executor" });
const agyExecutorEffortBox = Object.assign(choose("Orchestrator executor effort", []), { id: "new-agy-executor-effort" });
function agyOrchestratorValue() {
  if (externalProvider(accountBox.value) !== "antigravity" || !isAgyOrchestrator(modelBox.value)) return undefined;
  const out = {};
  if (agyPlannerBox.value) out.planner = agyPlannerBox.value;
  if (!agyPlannerEffortBox.disabled && agyPlannerEffortBox.value) out.plannerEffort = agyPlannerEffortBox.value;
  if (agyExecutorBox.value) out.executor = agyExecutorBox.value;
  if (!agyExecutorEffortBox.disabled && agyExecutorEffortBox.value) out.executorEffort = agyExecutorEffortBox.value;
  return Object.keys(out).length ? out : undefined;
}
// Permission modes per provider (PERMISSIONS in src/board.ts, CODEX_PERMISSIONS in src/codex.ts, ANTIGRAVITY_PERMISSIONS and GROK_PERMISSIONS in src/acp.ts).
const PERMISSION_CHOICES = [["ask", "Ask permissions"], ["edits", "Accept edits"], ["auto", "Auto mode"], ["bypass", "Bypass permissions"]];
const CODEX_PERMISSION_CHOICES = [["ask", "Ask for approvals"], ["auto", "Approve for me"], ["bypass", "Full access"]];
const ANTIGRAVITY_PERMISSION_CHOICES = [
  ["ask", "Request review"],
  ["edits", "Accept edits"],
  ["auto", "Auto"],
  ["plan", "Plan"],
  ["bypass", "Always proceed (Turbo)"],
];
const GROK_PERMISSION_CHOICES = [
  ["ask", "Default (Ask)"],
  ["edits", "Accept edits"],
  ["auto", "Auto"],
  ["dontAsk", "Don't ask (Deny unapproved)"],
  ["plan", "Plan"],
  ["bypass", "Always approve"],
];
function permissionChoicesFor(provider, unattended = false) {
  const list = provider === "codex" ? CODEX_PERMISSION_CHOICES
    : provider === "antigravity" ? ANTIGRAVITY_PERMISSION_CHOICES
    : provider === "grok" ? GROK_PERMISSION_CHOICES
    : PERMISSION_CHOICES;
  return unattended ? list.filter(([p]) => p === "ask" || p === "bypass") : list;
}
function permissionLabel(provider, permission) {
  if (!permission) return "";
  const key = permission.startsWith("bypass") ? "bypass" : permission;
  return permissionChoicesFor(provider).find(([v]) => v === key)?.[1]
    || PERMISSION_CHOICES.find(([v]) => v === key)?.[1]
    || permission;
}
// ACP_PERMISSIONS in src/board.ts: a Grok or Antigravity unattended card asks or allows once automatically; there is no edits or auto mode.
const ACP_TERMINAL_DEFAULTS = "A card opened in the provider's own terminal uses the agent's default model and effort; this choice applies to its unattended runs and follow-ups.";
const ACP_PERMISSION_CHOICES = PERMISSION_CHOICES.filter(([p]) => p === "ask" || p === "bypass");
const permissionBox = Object.assign(choose("Permission mode for new task", []), { id: "new-permission" });
// Bypass (Full access on Codex) runs every tool call unasked, so its field turns light red and says so while it is picked.
const permissionHint = el("span", { className: "hint", textContent: "Skips every check", hidden: true });
permissionHint.prepend(icon("shield"));
function syncPermissionHint() {
  const bypass = permissionBox.value === "bypass";
  permissionHint.hidden = !bypass;
  permissionBox.parentElement?.classList.toggle("warn", bypass); // the field, once compose.js has placed the menu in it
}
permissionBox.addEventListener("change", syncPermissionHint);
/** Refills a menu only when its choices change (a refill closes an open menu). data-want is the last pick, kept for when it is offered again. */
function setChoices(box, options, fallback = "") {
  const key = JSON.stringify(options);
  if (box.dataset.choices === key) return;
  box.replaceChildren(...options.map(([value, text, disabled, title]) => el("option", { value, textContent: text, ...(disabled ? { disabled: true } : {}), ...(title ? { title } : {}) })));
  const enabled = (v) => options.some(([val, , disabled]) => val === v && !disabled);
  const first = options.find(([, , disabled]) => !disabled)?.[0] ?? "";
  box.value = enabled(box.dataset.want) ? box.dataset.want : enabled(fallback) ? fallback : first;
  box.dataset.choices = key;
}
// Antigravity (F88; ANTIGRAVITY_* in src/acp.ts): only Opus, Argon (the user, 6 November 2026) and Carbon (the user, 14 November 2026),
// and agy's three effort levels, with no "Default" entry, so a task never falls back to another of its models. Opus at high is preselected: agy offers no max.
// Fix 11 (F92): a model menu offers short names, each running the newest version its provider lists (state.antigravityModels and
// state.codex.short, from src/models.ts); the label names the id it runs now.
const ANTIGRAVITY_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const codexShort = (name) => (state.codex?.short || []).find((n) => n.name === name);
/** The card's model as Session details shows it: the short name and the id it runs now, e.g. "sol → gpt-6.1-sol". */
// The exact id the card's launch sends (F92, 17 November 2026), also for a card on Default model: "Default model → gpt-6.1-sol".
const modelText = (t) => t.runModel ? `${t.model || "Default model"} → ${t.runModel}` : t.model;
// F88: what agy lists for its sign-in, grouped by base model (src/acp.ts antigravityChoices) with per-model efforts (state.antigravityEfforts).
const AGY_FALLBACK = [["neon", "Neon (newest)"], ["opus", "Opus (newest)"], ["argon", "Argon (newest)"], ["carbon", "Carbon (newest)"]];
const agyModels = () => (state.antigravityModels?.length ? state.antigravityModels : AGY_FALLBACK);
function agyEffortsOf(model) {
  if (!model || AGY_EFFORT_IN_ID.test(model)) return [];
  if (state.antigravityEfforts && Object.prototype.hasOwnProperty.call(state.antigravityEfforts, model)) {
    return state.antigravityEfforts[model];
  }
  const split = agyListedSplit().get(model);
  if (split) return AGY_EFFORT_ORDER.filter((e) => split.efforts.includes(e));
  if (AGY_FALLBACK.some(([m]) => m === model)) return model === "neon" ? ["low", "medium", "high", "xhigh"] : ["low", "medium", "high"];
  return [];
}
/** Stable key for active limits at `now`, so expiring limits re-enable options automatically with no host message. */
function activeLimitsKey(now = Date.now()) {
  const lim = state.limits;
  if (!lim || typeof lim !== "object") return "";
  const parts = [];
  for (const acct of Object.keys(lim).sort()) {
    const entry = lim[acct];
    if (!entry) continue;
    const a = typeof accountLimit === "function" ? accountLimit(state, acct, now) : undefined;
    if (a) parts.push(`a:${acct}:${a.window}:${a.until}:${a.untilKnown ? 1 : 0}`);
    const models = entry.models;
    if (models && typeof models === "object") {
      for (const m of Object.keys(models).sort()) {
        const ml = models[m];
        if (ml && typeof ml.until === "number" && ml.until > now) parts.push(`m:${acct}:${m}:${ml.window}:${ml.until}:${ml.untilKnown ? 1 : 0}`);
      }
    }
  }
  return parts.join("|");
}
let lastChoicesRefs = null;
function syncChoices() {
  const now = Date.now();
  const limitsSig = activeLimitsKey(now);
  const cRefs = [
    accountBox.value, modelBox.value, modelBox.dataset.want, effortBox.dataset.want, permissionBox.dataset.want,
    agyPlannerBox.value, agyPlannerEffortBox.value, agyExecutorBox.value, agyExecutorEffortBox.value,
    agyPlannerBox.dataset.want, agyPlannerEffortBox.dataset.want, agyExecutorBox.dataset.want, agyExecutorEffortBox.dataset.want,
    modelBox.dataset.choices, effortBox.dataset.choices, permissionBox.dataset.choices,
    agyPlannerBox.dataset.choices, agyPlannerEffortBox.dataset.choices, agyExecutorBox.dataset.choices, agyExecutorEffortBox.dataset.choices,
    orchestrator.box.checked, planFirst.box.checked, cardTerminal.box.checked, cardTerminal.box.disabled, !!selectedPlan,
    state.codex, state.claudeModels, state.claudeEfforts, state.defaultModels, state.externalProviders,
    state.acpCatalogs, state.grokModels, state.grokEfforts, state.antigravityModels, state.antigravityEfforts, state.antigravityListed, state.antigravityOrchestrator,
    state.autoStart, state.orchestratorEnabled, state.providerPanels, state.nativePanels, state.planningPrompt,
    limitsSig, state.hostTimezone, state.hostTimeOffsets,
  ];
  if (sameRefs(cRefs, lastChoicesRefs)) {
    if (planFirst.box.checked) syncPlanPrompt();
    return;
  }
  const codex = isCodex(accountBox.value), acp = externalProvider(accountBox.value), models = state.codex?.models || [];
  // Unattended Grok or Antigravity (Orchestrator ticked) runs over ACP: the models, efforts and Ask its agent last advertised (run 0db6d1).
  // In the provider's own terminal/panel: each provider's actual models, per-model effort levels and permission modes.
  const unattended = !!acp && orchestrator.box.checked, seen = unattended ? acpCatalog(accountBox.value) : undefined;
  const name = ACP_NAMES[acp] || "", unattendedModels = !unattended ? [] : acp === "grok" ? grokChoices(accountBox.value) : agyChoices(accountBox.value);
  let modelLimited = false;
  let modelNoteText = "";
  const annotateModels = (acct, list, isClaude) => {
    const defFallback = isClaude && typeof claudeDefaultFallback === "function" ? claudeDefaultFallback(state, acct, now) : undefined;
    return list.map(([v, text]) => {
      if (!v) {
        if (defFallback && typeof limitDefaultLabel === "function") {
          const label = limitDefaultLabel(defFallback.nextName, defFallback.limitedName);
          return [v, label, false, label];
        }
        return [v, text, false];
      }
      const mLim = typeof modelLimit === "function" ? modelLimit(state, acct, v, text, now) : undefined;
      if (mLim && typeof limitModelOptionText === "function") {
        const label = limitModelOptionText(text, mLim, state, now);
        return [v, label, true, label];
      }
      return [v, text, false];
    });
  };
  let agyFixedEffort = false;
  let agyOrchUi = false;
  let agyOrchCustom = false;
  let unattendedEfforts = [];
  if (unattended) {
    const list = annotateModels(accountBox.value, [defaultChoice(accountBox.value, !unattendedModels.length ? "Default model (none seen yet)" : undefined), ...unattendedModels], false);
    setChoices(modelBox, list);
    unattendedEfforts = acp === "grok" ? grokEffortChoices(accountBox.value, modelBox.value) : agyEffortChoices(accountBox.value, modelBox.value);
    if (acp === "antigravity" && isAgyOrchestrator(modelBox.value)) {
      agyOrchUi = true;
      agyFixedEffort = true;
      setChoices(effortBox, [["", "Configured below"]]);
    } else if (acp === "antigravity" && agyModelHasFixedEffort(accountBox.value, modelBox.value)) {
      agyFixedEffort = true;
      setChoices(effortBox, [["", "Not adjustable"]]);
    } else {
      setChoices(effortBox, [["", !unattendedEfforts.length ? "Default effort (none seen yet)" : "Default effort"], ...unattendedEfforts]);
    }
  } else if (acp === "antigravity") {
    setChoices(modelBox, annotateModels(accountBox.value, agyModels(), false), agyModels()[0][0]);
    if (isAgyOrchestrator(modelBox.value)) {
      agyOrchUi = true;
      agyFixedEffort = true;
      setChoices(effortBox, [["", "Configured below"]]);
    } else {
      const agyEfforts = agyEffortsOf(modelBox.value);
      if (agyEfforts.length) {
        setChoices(effortBox, agyEfforts.map((e) => [e, agyEffortLabel(e)]), agyEfforts.includes("high") ? "high" : agyEfforts[0]);
      } else {
        agyFixedEffort = true;
        setChoices(effortBox, [["", "Not adjustable"]]);
      }
    }
  } else {
    // A Grok terminal card: every Grok model (grokChoices; the host passes the pick as --model) and the picked model's effort levels
    // (--reasoning-effort, since 3 December 2026). On Claude, models at a usage limit on the selected account are greyed out (FR-26),
    // Default stays pickable and names what it runs on, and a saved limited model falls back to Default with a one-line D2 note.
    const acct = accountBox.value;
    const isClaude = !acp && !codex;
    const rawList = [defaultChoice(acct), ...(isClaude ? claudeModels() : acp ? grokChoices(acct) : codexChoices())];
    const annotated = annotateModels(acct, rawList, isClaude);
    setChoices(modelBox, annotated, "");
    const wantModel = modelBox.dataset.want || "";
    const wantRaw = rawList.find(([v]) => v === wantModel);
    const wantLim = wantModel && typeof modelLimit === "function" ? modelLimit(state, acct, wantModel, wantRaw?.[1] || wantModel, now) : undefined;
    modelLimited = !!wantLim && annotated.some(([v, , disabled]) => v === wantModel && disabled);
    if (modelLimited) {
      const defText = annotated.find(([v]) => v === "")?.[1] || "Default";
      if (typeof limitModelFallbackNote === "function") {
        modelNoteText = limitModelFallbackNote(wantRaw?.[1] || wantModel, acct, wantLim, defText, state, now);
      }
      const mark = `${acct}\0${wantModel}`;
      if (modelBox.dataset.limited !== mark) {
        modelBox.dataset.limited = mark;
        effortBox.dataset.want = "";
      }
    }
    const efforts = acp ? [] : !codex ? claudeEffortsOf(modelBox.value) : modelBox.value ? codexModel(codexShort(modelBox.value)?.id || modelBox.value)?.efforts || [] : [...new Set(models.flatMap((m) => m.efforts))];
    setChoices(effortBox, [["", "Default effort"], ...(acp ? grokEffortChoices(acct, modelBox.value, true) : efforts.map((e) => [e, `${e} effort`]))]);
    if (modelLimited && !effortBox.dataset.want && effortBox.value) effortBox.value = "";
  }
  if (agyOrchUi) {
    const orch = agyOrchData();
    const defPlannerId = orch.defaultPlannerFor?.[modelBox.value] || "";
    const defPlanner = orch.planners.find((p) => p.id === defPlannerId);
    const defExecutor = orch.executors.find((e) => e.id === orch.defaultExecutor) || orch.executors[0];
    setChoices(agyPlannerBox, [["", defPlanner ? `Default (${defPlanner.label})` : "Default"], ...orch.planners.map((p) => [p.id, p.label])]);
    const activePlanner = orch.planners.find((p) => p.id === agyPlannerBox.value) || defPlanner;
    if (activePlanner?.efforts?.length) {
      agyPlannerEffortBox.disabled = false;
      setChoices(agyPlannerEffortBox, [["", "Default (High)"], ...activePlanner.efforts.map((e) => [e, agyEffortLabel(e)])]);
    } else {
      agyPlannerEffortBox.disabled = true;
      setChoices(agyPlannerEffortBox, [["", "Pick a Planner first"]]);
    }
    setChoices(agyExecutorBox, [["", defExecutor ? `Default (${defExecutor.label})` : "Default"], ...orch.executors.map((e) => [e.id, e.label])]);
    const activeExecutor = orch.executors.find((e) => e.id === agyExecutorBox.value) || defExecutor;
    if (activeExecutor?.efforts?.length) {
      agyExecutorEffortBox.disabled = false;
      setChoices(agyExecutorEffortBox, [["", "Default (High)"], ...activeExecutor.efforts.map((e) => [e, agyEffortLabel(e)])]);
    } else {
      agyExecutorEffortBox.disabled = true;
      setChoices(agyExecutorEffortBox, [["", "Not adjustable"]]);
    }
    agyOrchCustom = !!agyOrchestratorValue();
  }
  if (unattended) {
    // Ask runs it in the mode its agent advertised as asking first (askMode in src/acp.ts); an account that advertised none offers no Ask.
    // Custom Antigravity Orchestrator runs via agy -p, which requires Bypass permissions.
    setChoices(permissionBox, permissionChoicesFor(acp, true).filter(([p]) => p !== "ask" || (!agyOrchCustom && seen?.ask !== null)), "bypass");
  }
  if (typeof agyOrchRow !== "undefined") agyOrchRow.hidden = !agyOrchUi;
  if (typeof agyOrchNote !== "undefined") {
    const note = !agyOrchCustom ? ""
      : unattended ? "Custom Orchestrator settings run unattended via agy print mode (Bypass permissions)."
      : state.providerPanels?.antigravity ? "Custom Orchestrator settings open in the agy terminal instead of the Antigravity panel."
      : "";
    agyOrchNote.textContent = note;
    agyOrchNote.hidden = !note;
  }
  if (!modelLimited) delete modelBox.dataset.limited;
  if (typeof modelLimitNote !== "undefined") {
    if (modelLimitNote.textContent !== modelNoteText) modelLimitNote.textContent = modelNoteText;
    modelLimitNote.hidden = !modelNoteText;
  }
  // Every provider starts on its most permissive mode (F81, F88), using each provider's own permission labels.
  if (!unattended) setChoices(permissionBox, permissionChoicesFor(acp || (codex ? "codex" : "claude")), "bypass");
  effortBox.disabled = agyFixedEffort;
  modelBox.title = !unattended ? "Model for new task" : seen?.models.length ? `Models ${accountBox.value} last advertised, ${stamp(seen.at)}${acp === "grok" ? ", and the others grok models lists" : ", and the others agy models lists"}` : unattendedModels.length ? (acp === "grok" ? "Models grok models lists for this profile" : "Models agy models lists") : `${name} lists no models until a session of this account has opened.`;
  effortBox.title = agyOrchUi ? AGY_ORCH_EFFORT_TIP : agyFixedEffort ? AGY_FIXED_EFFORT_TIP : !unattended ? "Effort for new task" : seen?.efforts.length ? `Effort levels ${accountBox.value} last advertised, ${stamp(seen.at)}` : acp === "antigravity" && unattendedEfforts.length ? "Effort levels agy models lists" : `${name} lists no effort levels until a session of this account has opened.`;
  permissionBox.title = unattended ? (agyOrchCustom ? "Unattended Antigravity Orchestrator cards with custom planner/executor settings require Bypass permissions." : "Permission mode for an unattended Grok or Antigravity card (orchestrator, plan step or worker). A card opened in the provider's own terminal uses that provider's permissions." + " " + (seen?.ask ? `Ask runs it in the agent's advertised mode ${seen.ask}.` : seen?.ask === null ? `${accountBox.value} advertises no mode that asks for approval, so Ask is not offered.` : "Ask runs it in a mode the agent advertises as asking first; an account that advertises none refuses Ask.")) : "Permission mode for new task";
  // Plan first (F78): a planner helper on any provider. Greyed, with the reason, only while Allow delegation is on: a delegating card
  // plans its own run. Its mouse-over is drawn with Title's (drawHelperToggles).
  planFirst.box.disabled = planSplit.arrow.disabled = orchestrator.box.checked && state.orchestratorEnabled !== false;
  // Titles and the Orchestrator tickbox are offered for every provider: the host names and writes with Claude where the provider has no such model.
  // Title's ▾ opens the F102 menu for every provider (the user, 28 November 2026); only Auto-start off greys it, with its reason.
  autoTitle.box.disabled = state.autoStart === false;
  titleSplit.arrow.disabled = state.autoStart === false;
  orchestrator.label.title = ORCHESTRATOR_TIP;
  // F132: the panel is Claude's, so the choice is offered only for an orchestrator on a Claude account; hidden, it sends Terminal.
  openInBox.hidden = !orchestrator.box.checked || codex || !!acp || !!selectedPlan || state.orchestratorEnabled === false;
  // F131: where this window opens the provider's cards in an extension panel (state.providerPanels: Antigravity's extension, or Grok's
  // through the Grok relay), Card terminal is a free choice for them too: ticked keeps the card in its terminal.
  const providerPanel = acp && !unattended ? state.providerPanels?.[acp] : undefined;
  const termOnly = acp === "grok" && !unattended && !providerPanel;
  if (termOnly && !cardTerminal.box.disabled) { cardTerminal.box.dataset.was = String(cardTerminal.box.checked); cardTerminal.box.checked = true; cardTerminal.box.disabled = true; }
  else if (!termOnly && cardTerminal.box.disabled) { cardTerminal.box.checked = cardTerminal.box.dataset.was === "true"; cardTerminal.box.disabled = false; }
  cardTerminal.label.title = termOnly ? "Grok runs in the card's terminal." : providerPanel ? `Run this task in a terminal inside its card instead of ${providerPanel}.` : acp === "antigravity" && !unattended ? "Run agy inside the card. Leave unchecked to open agy in an editor tab." : CARD_TERMINAL_TIP;
  launchBox.hidden = (orchestrator.box.checked && state.orchestratorEnabled !== false) || !!selectedPlan || cardTerminal.box.checked || agyOrchCustom || !hasProviderPanel(acp || (codex ? "codex" : undefined));
  syncPlanPrompt();
  syncPermissionHint();
  if (typeof syncAccountColor === "function") syncAccountColor();
  lastChoicesRefs = [
    accountBox.value, modelBox.value, modelBox.dataset.want, effortBox.dataset.want, permissionBox.dataset.want,
    agyPlannerBox.value, agyPlannerEffortBox.value, agyExecutorBox.value, agyExecutorEffortBox.value,
    agyPlannerBox.dataset.want, agyPlannerEffortBox.dataset.want, agyExecutorBox.dataset.want, agyExecutorEffortBox.dataset.want,
    modelBox.dataset.choices, effortBox.dataset.choices, permissionBox.dataset.choices,
    agyPlannerBox.dataset.choices, agyPlannerEffortBox.dataset.choices, agyExecutorBox.dataset.choices, agyExecutorEffortBox.dataset.choices,
    orchestrator.box.checked, planFirst.box.checked, cardTerminal.box.checked, cardTerminal.box.disabled, !!selectedPlan,
    state.codex, state.claudeModels, state.claudeEfforts, state.defaultModels, state.externalProviders,
    state.acpCatalogs, state.grokModels, state.grokEfforts, state.antigravityModels, state.antigravityEfforts, state.antigravityListed, state.antigravityOrchestrator,
    state.autoStart, state.orchestratorEnabled, state.providerPanels, state.nativePanels, state.planningPrompt,
    limitsSig, state.hostTimezone, state.hostTimeOffsets,
  ];
}
// Beside Add task: Haiku names the task. A task's Done when comes from Refine draft, applied with the draft (below);
// the Done When toggle that wrote one at Add task was removed on 28 November 2026 (plan "Redesign Done when", step 4).
// Each toggle is drawn as a toggle button (.toggle in board.css, the user, 11 November 2026): filled when on, outlined when off, its explanation
// on mouse-over. The checkbox inside stays for the keyboard, screen readers and saved drafts; only its drawing is hidden.
// In the composer each is drawn as a switch (.sw, its track .sw-t; form.css).
const toggle = (id, label, title, on = false) => {
  const box = el("input", { type: "checkbox", id, checked: savedDrafts[id] ?? on, onchange: () => saveDrafts() });
  return { box, label: el("label", { htmlFor: id, className: "toggle sw", title }, box, el("span", { className: "sw-t" }), label) };
};
// Ticked by default: an untitled task is named before it starts (the user, 30 October 2026); unticking keeps the prompt's first line.
// A Claude task takes the title Claude Code gives its own session instead (the user, 3 December 2026, card ca0778).
const AUTO_TITLE_TIP = "When the title box is empty, a Claude task takes the title Claude Code gives its session after the first reply, and shows its prompt's first line until then. A Codex task is named by Luna, and a Grok or Antigravity task by the agent's default model on its own account, before it starts automatically.";
const autoTitle = toggle("autoTitle", "Auto title", AUTO_TITLE_TIP, true);
// A split button (the user, 13 November 2026): the toggle, a 1 px line, then ▾. Since 28 November 2026 (the user, card 59eb1b: all four
// providers, not Claude only) it is an F102 pick action, "title": ▾ and a right-click on either part open the shared action menu
// (openActionMenu) for the form's account, with Provider, Model and Effort; the host keeps the pick (src/action-picks.ts). The label
// names a pick that applies to the account that will run it, else it is "Title: Haiku" as before.
// The composer's label reads "Auto title"; that name now opens its mouse-over.
const helperName = (model) => claudeModels().find(([m]) => m === model)?.[1] || model; // "Fable 5.2"
const attrs = (e, a) => { for (const [k, v] of Object.entries(a)) e.setAttribute(k, v); return e; };
function helperToggle(t, action, name, def, text) {
  const menuLabel = `Provider, model and effort for ${name}`;
  const arrow = attrs(el("button", { type: "button", className: "split-arrow", ariaLabel: menuLabel, title: menuLabel }, icon("down")), { "aria-haspopup": "menu" });
  const wrap = el("span", { className: "split" }, t.label, arrow);
  arrow.onclick = (e) => {
    e.stopPropagation(); // the document's click listener would take this click for one outside the menu
    if (!actionMenu.hidden && menuFor?.anchor === arrow) return shutActionMenu(false);
    const r = arrow.getBoundingClientRect();
    openActionMenu(action, arrow, accountBox.value, r.left, r.bottom + 2);
  };
  // F102: a right-click on either part opens the same menu, at the pointer; not VS Code's own menu.
  wrap.addEventListener("contextmenu", (e) => {
    e.preventDefault(); e.stopPropagation();
    if (!arrow.disabled) openActionMenu(action, arrow, accountBox.value, e.clientX, e.clientY);
  });
  /** The mouse-over for the form's account (drawHelperToggles): who names the task, then the explanation and the pick hint.
   *  tip: the toggle's own explanation. namedBy: who names the task where no helper does ("Title: Claude Code"). */
  function draw(tip, namedBy) {
    const own = accountBox.value, account = pickedAccount(action, own), provider = helperProvider(action, own), p = pickedModel(action, provider);
    const fallback = provider === "claude" ? helperName(def.model) : provider === "codex" ? codexShort(def.codex)?.label || def.codex[0].toUpperCase() + def.codex.slice(1) : ACP_NAMES[provider];
    const model = p?.model ? pickModels(provider, account).find(([v]) => v === pickedId(provider, p.model))?.[1] || p.model : fallback;
    const named = namedBy || (p ? text(model, p.effort || def.effort) : text(helperName(def.model), def.effort));
    // Greyed (Title with Auto-start off): the reason on both parts and no pick hint, as nothing opens.
    t.label.title = arrow.disabled ? tip : `${named}. ${tip} ${pickHint(action, own)}`;
    arrow.title = arrow.disabled ? tip : menuLabel;
  }
  return { wrap, arrow, draw };
}
const titleSplit = helperToggle(autoTitle, "title", "Title", { model: "haiku", effort: "low", codex: "luna" },
  (name, effort) => effort === "low" ? `Title: ${name}` : `Title: ${name}·${effort}`);
let lastHelperToggleRefs = null;
/** Title's and Plan first's mouse-overs, after a pick, an account change, Allow delegation or the host's state. */
function drawHelperToggles() {
  const hRefs = [
    accountBox.value, state.autoStart, state.actionPicks, state.accounts, state.codex, state.claudeModels,
    state.externalProviders, state.acpCatalogs, state.grokModels, state.antigravityModels, state.antigravityEfforts, state.antigravityListed,
    activeLimitsKey(), planSplit.arrow.disabled, state.helperModels,
  ];
  if (sameRefs(hRefs, lastHelperToggleRefs)) return;
  lastHelperToggleRefs = hRefs;
  // On a Claude account no helper names the task: Claude Code does (card ca0778). The pick still applies to Generate title and the
  // other providers' tasks, so the mouse-over keeps naming it.
  titleSplit.draw(state.autoStart === false ? "Auto-start is off (entomatical.autoStart), so an untitled task is not named automatically. Type a title, or use Generate title with Haiku from the card's menu." : AUTO_TITLE_TIP,
    providerOf(accountBox.value) === "claude" ? "Title: Claude Code" : undefined);
  // Plan first names its planner as Refine draft names its model (helperUses): the pick's, else the provider's most capable one.
  const planner = helperProvider("plan", accountBox.value);
  planSplit.draw(planSplit.arrow.disabled ? PLAN_FIRST_DELEGATING : planner === "grok" || planner === "antigravity" ? `${PLAN_FIRST_TIP} ${PLAN_FIRST_NO_READS}` : PLAN_FIRST_TIP,
    `Plan first: ${helperUses("plan", accountBox.value)}`);
}
/** The provider the helper runs on for the form's account: its pick's account's. */
function helperProvider(action, own) {
  // Finish with no Codex, Grok or Antigravity account picked runs on Claude, also on another provider's card (its own account is not Claude's).
  if (action === "finish") { const a = finishAccount(); return a ? providerOf(a) : "claude"; }
  return providerOf(pickedAccount(action, own));
}
/** Once, on the host's first state: a Title model and effort the drafts held from before (titlePick) that differ from the defaults
 *  become the title action's Claude pick, when it has none yet; the drafts no longer keep them. (The Done When toggle and its
 *  rulePick were removed on 28 November 2026: an old draft's is read past.) */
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
// F140 (the user, 29 November 2026): once, on the host's first state, the model, effort and permission menus take the picks of the last
// Add task in this workspace (state.lastUsed; none with entomatical.newTask.rememberLastUsed off), and the account menu its account
// (render). An unsent draft keeps its own picks.
let lastUsedApplied = false;
function startOnLastUsed() {
  if (lastUsedApplied) return;
  lastUsedApplied = true;
  const used = state.lastUsed;
  if (!used || promptBox.value.trim() || selectedPlan) return;
  if (draftAccount !== null) draftAccount = undefined;
  delete accountBox.dataset.names; // render picks the account again
  for (const [box, value] of [[modelBox, used.model], [effortBox, used.effort], [permissionBox, used.permission],
    [agyPlannerBox, used.agyOrchestrator?.planner], [agyPlannerEffortBox, used.agyOrchestrator?.plannerEffort],
    [agyExecutorBox, used.agyOrchestrator?.executor], [agyExecutorEffortBox, used.agyOrchestrator?.executorEffort]]) { box.dataset.want = value || ""; delete box.dataset.choices; }
}
// The Orchestrator tickbox (F69): the card gets the brief in its first message and may open cards of its own; a Claude one runs in a board terminal, the others headless. Never remembered: it is unticked after Add task.
const ORCHESTRATOR_TIP = "After plan approval this card can open and manage child cards on any supported provider within the run limits.";
const orchestrator = toggle("orchestrator", "Allow delegation", ORCHESTRATOR_TIP);
orchestrator.box.checked = false;
// Ticking Orchestrator switches a Grok or Antigravity account between its terminal choices and its unattended ones, and greys Plan first.
orchestrator.box.addEventListener("change", () => { syncChoices(); drawHelperToggles(); });
// F132 (the user, 27 November 2026): where an orchestrator on a Claude account opens. Terminal is the terminal on its card, where the
// board types its notices. Panel is the Claude Code panel, where its session hears them through board.js listen. Shown beside
// Allow delegation while that is ticked on a Claude account (syncChoices), and beside Resume on such a card.
// the user, 3 December 2026: "I want panel to be the default. Always." Every Panel/Terminal pick (Add task, Start, Allow delegation,
// Resume) starts on Panel and none is remembered: Add task puts them back to Panel.
const OPEN_IN = [["panel", "Panel"], ["terminal", "Terminal"]];
const OPEN_IN_TIP = "Where this card's session opens. Terminal: a terminal on the card, where the board types the card's notices. Panel: the Claude Code panel, where the session listens for them.";
const openInChoice = (label) => Object.assign(choose(label, OPEN_IN), { title: OPEN_IN_TIP, className: "open-in" });
const openInBox = openInChoice("Where the new task opens");
const hasProviderPanel = (provider) => provider === "grok" || provider === "antigravity" ? !!state.providerPanels?.[provider] : !!state.nativePanels?.[provider ?? "claude"];
const launchChoice = () => Object.assign(choose("Where the task opens", OPEN_IN), { className: "open-in" });
const launchBox = launchChoice();
launchBox.value = "panel";
const startIn = new Map();
// A card whose Resume offers the choice, and what the user picked there before pressing Resume (a redraw keeps it).
const panelChoice = (t) => !!t.orchestrator && !t.provider && !t.headless && !t.openedBy && !t.planRun && !t.role && !t.council;
const resumeIn = new Map();
// Plan first (F78; redesigned 8 December 2026, the user: "I don't want it to start a task … it actually creates a plan that goes in to
// the run a plan folder"): Add task makes the card and starts nothing. A planner helper writes a plan file for the task in its own
// tab (src/plan-helper.ts), and the card then offers Run this plan now. A split switch like Title: ▾ and a right-click open the F102
// menu of the provider, model and effort the planner runs on. Remembered like the switches beside it; off by default.
const PLAN_FIRST_TIP = "Add task makes the card without starting it. A planner then writes a plan for the task in its own tab beside the board, where you see what it was sent, each file it reads, its thinking and its answer. The plan is saved to workflows/, where Run a plan… lists it, and the card gets a Run this plan now button. If the planner needs an answer first, its questions appear on the card. The plan's steps run on the account, model, effort and permission mode picked above.";
const PLAN_FIRST_NO_READS = "A Grok or Antigravity planner cannot read the project's files here: it plans from a project summary.";
const PLAN_FIRST_DELEGATING = "Plan first is off while Allow delegation is on: a delegating card plans its own run and waits for your approval.";
const planFirst = toggle("planFirst", "Plan first", PLAN_FIRST_TIP);
// Its mouse-over names the planner itself (drawHelperToggles passes it), so the defaults and the namer here are never drawn.
const planSplit = helperToggle(planFirst, "plan", "Plan first", { model: "fable", effort: "max", codex: "astra" }, (name) => name);
planFirst.box.addEventListener("change", () => syncChoices());
// Plan first's planning prompt (F99; the user, 11 November 2026: "I would like that to be printed in line so I can inspect it"), shown
// under the form while Plan first is on: the planner's method (docs/orchestrator/PLANNER.md) with this project's check names filled
// in (src/extension.ts plannerPrompt) and the task as typed in place of {{task}}. The planner's own tab shows the exact text of a run.
const PLAN_PROMPT_TIP = "What the planner is sent: its method, this project's checks, and your task last. The planner's own tab shows the exact text of each run.";
const planPromptBox = el("textarea", { readOnly: true, rows: 12, ariaLabel: "Planning prompt" });
const planPromptView = el("details", { className: "plan-prompt", hidden: true, open: true }, el("summary", { textContent: "Planning prompt", title: PLAN_PROMPT_TIP }), planPromptBox);
function syncPlanPrompt() {
  const template = state.planningPrompt;
  const on = planFirst.box.checked && !planFirst.box.disabled && !orchestrator.box.checked && typeof template === "string" && !!template;
  planPromptView.hidden = !on;
  if (!on) return;
  const text = template.split("{{task}}").join(promptBox.value.trim());
  if (planPromptBox.value !== text) { planPromptBox.value = text; planPromptBox.rows = Math.min(24, text.split("\n").length + 2); }
}
// Card terminal (F89): the Claude or Codex session runs in a terminal on its card. Its parent cards can read it and type in it, and are
// told when you type there. Grok without a provider panel always runs there.
const CARD_TERMINAL_TIP = "Run this task in a terminal inside its card instead of a VS Code terminal or the Claude panel. Its parent card (and theirs) can read that terminal and type into it, and is told when you type there.";
const cardTerminal = toggle("cardTerminal", "Card terminal", CARD_TERMINAL_TIP);
cardTerminal.box.addEventListener("change", syncChoices);
// Capability profile (phase 2, src/profiles.ts): shown only once a profile file exists. Provider defaults is its own explicit choice; a
// profile is pinned when the card is added, and its line says why Start refuses it on the chosen account (no strict route is enabled yet).
const profileBox = Object.assign(choose("Capability profile for new task", []), { id: "new-profile" });
const profileNote = el("p", { className: "muted profile-note", role: "status" });
// The whole lists a Blocked line cuts to a few names (F110 finding F2: one Claude account's line was 3,000 characters).
const profileListBody = el("div", { className: "muted" });
const profileLists = el("details", { className: "profile-lists", hidden: true }, el("summary", { textContent: "Show all" }), profileListBody);
const shownProfile = () => profileBox.value ? { ref: profileBox.value, revision: state.profiles?.entries.find((e) => e.ref === profileBox.value)?.revision } : undefined;
let lastProfilesRefs = null;
function syncProfiles() {
  const pRefs = [state.profiles, accountBox.value, profileBox.value, profileBox.dataset.want, profileBox.dataset.choices, draftProfile, snapshotReady];
  if (sameRefs(pRefs, lastProfilesRefs)) return;
  const p = state.profiles;
  if (snapshotReady && draftProfile && draftProfile.ref !== "provider-defaults" &&
      !p?.entries.some((e) => e.ref === draftProfile.ref && e.revision === draftProfile.revision)) draftProfile = null;
  profileBox.hidden = !p && draftProfile === undefined;
  profileNote.hidden = !p || draftProfile === null;
  profileLists.hidden = true;
  if (profileBox.hidden) {
    lastProfilesRefs = [state.profiles, accountBox.value, profileBox.value, profileBox.dataset.want, profileBox.dataset.choices, draftProfile, snapshotReady];
    return;
  }
  const choices = [["provider-defaults", "Provider defaults"], ...(p?.entries || []).map((e) => [e.ref, `${e.name} (${e.scope}) r${e.revision}`])];
  if (draftProfile === null) choices.unshift(["", "Choose a capability profile"]);
  setChoices(profileBox, choices, "provider-defaults");
  if (draftProfile !== undefined) profileBox.value = profileBox.dataset.want = draftProfile?.ref || "";
  if (profileNote.hidden) {
    lastProfilesRefs = [state.profiles, accountBox.value, profileBox.value, profileBox.dataset.want, profileBox.dataset.choices, draftProfile, snapshotReady];
    return;
  }
  const e = p.entries.find((x) => x.ref === profileBox.value), why = e?.blocked?.[accountBox.value], lists = (why && e.lists?.[accountBox.value]) || [];
  // The full choice in the mouse-over and at the start of the line: a 180 px side bar cuts the menu to "Docs reader (w…" (F110 finding F3).
  profileBox.title = profileBox.selectedOptions[0]?.textContent || "Capability profile for new task";
  profileNote.textContent = [e ? (why ? `Blocked: ${e.name} r${e.revision}: ${why}` : `${e.name} r${e.revision} runs with exactly its manifest.`)
    : "Capabilities: Provider defaults (the account's own MCP servers, skills and plugins, as the provider is set up).", ...p.errors].join(" ");
  profileNote.classList.toggle("asks", !!why || p.errors.length > 0);
  profileListBody.replaceChildren(...lists.map((x) => el("p", { textContent: x })));
  profileLists.hidden = !lists.length;
  lastProfilesRefs = [state.profiles, accountBox.value, profileBox.value, profileBox.dataset.want, profileBox.dataset.choices, draftProfile, snapshotReady];
}
profileBox.addEventListener("change", () => {
  if (!profileBox.value) return;
  draftProfile = shownProfile(); syncProfiles(); syncDraftBlock(); saveDrafts();
});
accountBox.addEventListener("change", syncProfiles);
// The linked Asana task (src/asana-board.ts): shown only when the workspace has an Asana project. Its context goes in with the first prompt.
const asanaBox = Object.assign(choose("Asana task for new task", []), { id: "new-link" });
let asanaGeneration, lastAsanaRefs = null;
function syncAsana() {
  const aRefs = [state.asana, state.contextSource, asanaBox.dataset.choices];
  if (sameRefs(aRefs, lastAsanaRefs)) return;
  const a = state.asana;
  asanaBox.hidden = state.contextSource === "obsidian" || state.contextSource === "github" || state.contextSource === "none" || !a;
  if (asanaGeneration !== a?.generation) {
    asanaGeneration = a?.generation;
    asanaBox.value = asanaBox.dataset.want = "";
    delete asanaBox.dataset.choices;
  }
  if (!a) { lastAsanaRefs = [state.asana, state.contextSource, asanaBox.dataset.choices]; return; }
  const open = (a.tasks || []).map((t) => [t.gid, t.name]);
  setChoices(asanaBox, [["", a.error ? "Asana: not readable" : "No Asana task"], ["new", "New Asana task"], ...open]);
  asanaBox.title = a.error || `Asana project: ${a.projectName || ""}${a.truncated ? " (only the first 500 open tasks are listed)" : ""}`;
  lastAsanaRefs = [state.asana, state.contextSource, asanaBox.dataset.choices];
}
asanaBox.addEventListener("change", () => { asanaBox.dataset.want = asanaBox.value; });
// The selected Obsidian folder replaces the Asana selector for new cards.
const obsidianBox = choose("Obsidian note for new task", []);
let lastObsidianRefs = null;
function syncObsidian() {
  const oRefs = [state.obsidian, state.contextSource, obsidianBox.dataset.choices];
  if (sameRefs(oRefs, lastObsidianRefs)) return;
  const o = state.obsidian;
  obsidianBox.hidden = state.contextSource !== "obsidian" || !o;
  if (!o) { lastObsidianRefs = [state.obsidian, state.contextSource, obsidianBox.dataset.choices]; return; }
  obsidianBox.disabled = !!o.error;
  setChoices(obsidianBox, [["", o.error ? "Obsidian: not readable" : "No Obsidian note"], ["new", "New Obsidian note"], ...(o.notes || []).map((n) => [n, n])]);
  obsidianBox.title = o.error || `Obsidian folder: ${o.folderName || ""}${o.truncated ? " (only the first 500 notes are listed; choose a smaller folder)" : ""}`;
  lastObsidianRefs = [state.obsidian, state.contextSource, obsidianBox.dataset.choices];
}
obsidianBox.addEventListener("change", () => { obsidianBox.dataset.want = obsidianBox.value; });
// Linked GitHub issue (FR-21, src/github-board.ts): shown when contextSource is "github".
const githubBox = choose("GitHub issue for new task", []);
const githubRefreshBtn = button("Refresh GitHub issues", () => send("githubRefresh"), "Refresh GitHub issues");
githubRefreshBtn.className = "b b-ghost";
const githubHint = el("span", { className: "muted cmp-limit-note", role: "status", hidden: true });
const githubControls = el("div", { className: "row", hidden: true }, githubBox, githubRefreshBtn);
let lastGithubRefs = null;
function syncGithub() {
  const gRefs = [state.github, state.contextSource, githubBox.dataset.choices];
  if (sameRefs(gRefs, lastGithubRefs)) return;
  const on = state.contextSource === "github";
  const g = state.github;
  githubControls.hidden = !on;
  if (!on) {
    githubHint.hidden = true;
    lastGithubRefs = [state.github, state.contextSource, githubBox.dataset.choices];
    return;
  }
  const issues = (g?.issues || []).map((i) => [String(i.number), `#${i.number} ${i.title}`]);
  const firstLabel = g?.loading ? "Loading…" : g?.error ? "GitHub: not readable" : "No issue";
  setChoices(githubBox, [["", firstLabel], ...issues]);
  githubBox.disabled = !!g?.error || !!g?.loading;
  githubBox.title = g?.error || (g?.repo?.nameWithOwner ? `GitHub: ${g.repo.nameWithOwner}` : "GitHub");
  githubRefreshBtn.disabled = !!g?.loading;
  const errText = g?.error || "";
  if (githubHint.textContent !== errText) githubHint.textContent = errText;
  githubHint.hidden = !errText;
  lastGithubRefs = [state.github, state.contextSource, githubBox.dataset.choices];
}
githubBox.addEventListener("change", () => { githubBox.dataset.want = githubBox.value; });
// Context source dropdown in the composer: picks an Asana project, an Obsidian folder, GitHub, or no context source directly.
const contextSourceBox = Object.assign(choose("Choose context source", []), { id: "new-context-source", className: "ctx-source" });
contextSourceBox.addEventListener("change", () => {
  const source = contextSourceBox.value;
  contextSourceBox.value = "";
  if (source) send("contextSource", { source });
});
let lastContextSourceRefs = null;
function paintContextSource() {
  const bRefs = [state.asana, state.obsidian, state.github, state.contextSource];
  if (sameRefs(bRefs, lastContextSourceRefs)) return;
  lastContextSourceRefs = bRefs;
  const a = state.asana, o = state.obsidian, g = state.github;
  const hasSource = state.contextSource === "obsidian" ? !!o : state.contextSource === "github" ? true : state.contextSource !== "none" && !!a;
  const label = state.contextSource === "obsidian" ? (!o ? "Choose context source" : o.error ? "Obsidian: not readable" : `Obsidian: ${o.folderName || "folder"}`)
    : state.contextSource === "github" ? (g?.error ? "GitHub: not readable" : g?.repo?.nameWithOwner ? `GitHub: ${g.repo.nameWithOwner}` : "GitHub")
    : state.contextSource === "none" || !a ? "Choose context source" : a.error ? "Asana: not readable" : `Asana: ${a.projectName || "project"}`;
  setChoices(contextSourceBox, [["", label], ["asana", "Asana project…"], ["obsidian", "Obsidian vault or folder…"], ["github", "GitHub"], ...(hasSource ? [["none", "No context source"]] : [])]);
  contextSourceBox.value = "";
  contextSourceBox.title = (state.contextSource === "obsidian" ? o?.error : state.contextSource === "github" ? g?.error : a?.error) || "Choose an Asana project or Obsidian folder for new cards";
}
// What Add task sends with `create`.
const newTaskFields = () => {
  const agyOrchestrator = agyOrchestratorValue();
  return { title: pendingTitle, prompt: promptBox.value, account: accountBox.value, model: modelBox.value, effort: effortBox.value, permission: permissionBox.value, profile: profileBox.hidden ? "" : profileBox.value, parentId, helpers: helperChain("new"),
    ...(agyOrchestrator ? { agyOrchestrator } : {}),
    autoTitle: autoTitle.box.checked && !autoTitle.box.disabled,
    mayOpen: orchestrator.box.checked && state.orchestratorEnabled !== false, openIn: openInBox.hidden ? "terminal" : openInBox.value, planFirst: planFirst.box.checked && !planFirst.box.disabled, cardTerminal: cardTerminal.box.checked && !cardTerminal.box.disabled,
    ...(launchBox.hidden ? {} : { launchIn: launchBox.value }),
    asana: asanaBox.hidden ? "" : asanaBox.value, asanaProject: state.asana?.project, asanaGeneration: state.asana?.generation, obsidian: obsidianBox.hidden ? "" : obsidianBox.value,
    ...(githubControls.hidden || !githubBox.value ? {} : { githubIssue: Number(githubBox.value) }) };
};
/** Sends the form as `create` and clears it; the box always empties; the host refuses an empty prompt and a refusal puts the text back. */
const MAX_SAVED_CREATES = 10;
const PENDING_CREATE_TTL_MS = 10 * 60 * 1000;
const capMap = (map, max = MAX_SAVED_CREATES) => {
  while (map.size > max) map.delete(map.keys().next().value);
};
const initialNow = Date.now();
const pendingCreates = new Map(
  (savedDrafts.pendingCreates || [])
    .filter(([, entry]) => !entry?.at || initialNow - entry.at < PENDING_CREATE_TTL_MS)
    .map(([id, entry]) => [id, entry?.at ? entry : { ...entry, at: initialNow }])
    .slice(-MAX_SAVED_CREATES)
);
const refusedCreates = new Map((savedDrafts.refusedCreates || []).slice(-MAX_SAVED_CREATES));
let latestCreate = pendingCreates.has(savedDrafts.latestCreate) ? savedDrafts.latestCreate : undefined;
// Compare the operator's draft choices. Snapshot-derived menu defaults can differ while the view loads.
const createFormKey = () => JSON.stringify([
  promptBox.value, pendingTitle, parentId, draftAccount, draftProfile,
  ...[modelBox, effortBox, permissionBox, agyPlannerBox, agyPlannerEffortBox, agyExecutorBox, agyExecutorEffortBox, asanaBox, obsidianBox, githubBox].map((box) => box.dataset.want || ""),
  ...[autoTitle, planFirst, orchestrator].map(({ box }) => box.checked),
  cardTerminal.box.disabled ? cardTerminal.box.dataset.was === "true" : cardTerminal.box.checked,
  helperChain("new"),
]);
const submitTask = (type) => {
  if (taskButton.disabled) return;
  const fields = newTaskFields();
  const helpers = { refinement: refinements.get("new") };
  fields.createId = latestCreate = newRequestId();
  fields.profileRevision = shownProfile()?.revision;
  // F140: a used-up model saves what actually ran.
  const usedAgyOrch = agyOrchestratorValue();
  fields.lastUsed = { model: modelBox.value, effort: effortBox.value, permission: permissionBox.dataset.want || "", ...(usedAgyOrch ? { agyOrchestrator: usedAgyOrch } : {}) };
  const filled = promptBox.value.trim(); promptBox.value = ""; grow(promptBox);
  // A Mic still running went with the task (the user, 3 December 2026): it is stopped, and its late text stays out of the emptied box.
  if (recording) { dropDictation = true; liveText = ""; send("dictateCancel"); }
  if (filled) { pendingTitle = ""; parentId = ""; draftAccount = draftProfile = undefined; asanaBox.value = asanaBox.dataset.want = ""; obsidianBox.value = obsidianBox.dataset.want = ""; githubBox.value = githubBox.dataset.want = ""; orchestrator.box.checked = false; openInBox.value = launchBox.value = "panel"; clearRefinement("new"); }
  pendingCreates.set(latestCreate, { message: { type, ...fields }, ...helpers, emptyForm: createFormKey(), at: Date.now() });
  capMap(pendingCreates);
  saveDrafts(); // Save the cleared composer and its pending submission together before dispatch.
  send(type, fields);
  if (filled) render();
};
const addTask = () => submitTask("create");
// Handlers use statement bodies: a DOM0 handler that returns false cancels the keystroke.
promptBox.onkeydown = (e) => { if (e.key === "Enter" && e.ctrlKey) addTask(); };
// All providers use the same draft. Provider and local-model choices are persisted by the host.
let recording = "";
let liveText = ""; // the live transcript now at the end of the dictation box
let dropDictation = false; // Add task took the box while the Mic ran: that dictation's text is dropped until it ends
const micOff = _box => "";
// Speech settings left the board for the extension's own settings (26 November 2026): the gear in the board's title bar
// opens them, and a Mic whose speech is not set up opens them at Speech (src/extension.ts dictateDirect). Sync models (F122) stayed
// on the board, in Accounts.
const syncProvider = el("select", { ariaLabel: "Provider to sync models for" }, ...[["claude", "Claude"], ["codex", "Codex"], ["grok", "Grok"], ["antigravity", "Antigravity"]].map(([value, textContent]) => el("option", { value, textContent })));
const syncRow = el("div", { className: "row" }, el("label", { textContent: "Models" }, syncProvider),
  button("Sync models", () => send("syncModels", { provider: syncProvider.value }), "Ask this provider which models it lists now and update its model list"));
const paintMic = (b) => {
  const on = recording, off = micOff(b.box);
  b.replaceChildren(icon(on ? "stop" : "mic"), on && recording !== "recording" ? "…" : on ? "Stop" : "Dictate");
  b.disabled = !on && (!!off || !!recording); // one dictation at a time
  b.title = !on ? off || state.dictation || ""
    : recording === "starting" ? "Starting microphone…"
    : recording === "stopping" ? "Finishing dictation…" : "Stop and put the text here";
};
const paintMics = () => { document.querySelectorAll(".dictate button:not(.attach)").forEach(paintMic); };
const mic = (box) => {
  const b = button("Dictate", () => {
    box.focus();
    send("dictate", { account: accountBox.value });
  });
  b.box = box;
  paintMic(b);
  return b;
};
accountBox.addEventListener("change", paintMics);
// Text boxes grow with their content up to the CSS max-height; past that the box scrolls.
// A box that is not drawn (the composer shut) has no height to measure; opening the composer grows it.
const grow = (box) => {
  if (box.offsetParent === null) return;
  box.style.height = "auto"; box.style.height = `${box.scrollHeight + 2}px`;
};
window.addEventListener("resize", () => { for (const box of document.querySelectorAll(".dictate textarea")) grow(box); });
// Attach (F127): a file reaches the session as its path in the prompt text. The paperclip asks the host for a file picker, which uses the
// files where they are. An image or a copied file pasted into the box is read here and saved by the host (src/attachments.ts). The host
// answers both with { attached: { target, text } }, one line per file, which goes in at the caret (insertAttached).
const ATTACH_MAX = 20 * 1024 * 1024; // per pasted file (ATTACH_MAX_BYTES in src/attachments.ts); a larger one is picked with the paperclip
const ATTACH_TIP = "Attach files: each file's path goes into the text for the session to open. You can also paste an image or a copied file into the box.";
const fileBase64 = (file) => new Promise((resolve) => {
  const reader = new FileReader();
  reader.onload = () => { const url = String(reader.result); resolve(url.slice(url.indexOf(",") + 1)); };
  reader.onerror = () => resolve(""); // a folder, or a file that went away: the host says it could not be read
  reader.readAsDataURL(file);
});
async function attachPasted(box, files) {
  const read = await Promise.all(files.filter((f) => f.size <= ATTACH_MAX).map(async (f) => ({ name: f.name, data: await fileBase64(f) })));
  send("attachData", { target: box.dataset.draftTarget, files: read, tooLarge: files.filter((f) => f.size > ATTACH_MAX).map((f) => f.name) });
}
function insertAttached(text) {
  const box = promptBox;
  // After the caret or the selection, on lines of its own; nothing typed is replaced.
  const at = box.selectionEnd ?? box.value.length, before = box.value.slice(0, at);
  const head = `${before}${before && !before.endsWith("\n") ? "\n" : ""}${text}\n`;
  box.value = head + box.value.slice(at).replace(/^\n/, "");
  box.setSelectionRange(head.length, head.length);
  box.dispatchEvent(new Event("input"));
  box.focus();
}
const attach = (box) => {
  const b = Object.assign(button("Attach", () => { box.focus(); send("attach", { target: box.dataset.draftTarget }); }, ATTACH_TIP), { className: "attach", ariaLabel: "Attach files" });
  b.prepend(icon("clip"));
  return b;
};
const withMic = (box) => {
  box.addEventListener("input", () => grow(box));
  // Text wins: a spreadsheet cell or a selection on a web page is copied as text and as a picture of it, and the text is what was meant.
  box.addEventListener("paste", (e) => {
    const files = [...(e.clipboardData?.files || [])];
    if (!files.length || e.clipboardData.getData("text/plain")) return;
    e.preventDefault();
    void attachPasted(box, files);
  });
  return el("div", { className: "dictate" }, box, mic(box), attach(box)); // the mic stays the first button: paintMics and the tests find it there
};
