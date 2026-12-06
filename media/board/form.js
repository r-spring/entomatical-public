// Entomatical board, new task form: fields, choices, toggles, plan prompt, profiles, Asana, Obsidian, Done pin, Battle Royale, mic and attachments. Loaded after core.js.
// The new-task form is built once so status updates never wipe what is being typed.
const subtaskOf = el("div", { className: "muted cmp-sub" }); // render fills it; form.css draws its × and Use no parent
// The add-task title box was removed (F101, the user, 12 November 2026): the Haiku title toggle or the prompt's first line names the card.
// A title that comes back with a refused create (or an old draft) is held here and sent with the next Add task.
let pendingTitle = "";
// The ids tie the composer's visible labels to its controls (compose.js).
const promptBox = el("textarea", { id: "new-prompt", placeholder: "Task prompt", rows: 4 });
const accountBox = el("select", { id: "new-account", ariaLabel: "Account for new task" });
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
// different models", the task form, unattended or not, Refine draft, Improve prompt, Title, Review, Finish and the plan setup): what the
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
const AGY_EFFORT_IN_ID = /-(low|medium|high|xhigh)$/;
const agyListedSplit = () => {
  const named = new Map(state.antigravityModels || []), models = new Map();
  for (const id of state.antigravityListed || []) {
    const model = id.replace(AGY_EFFORT_IN_ID, ""), effort = AGY_EFFORT_IN_ID.exec(id)?.[1];
    const entry = models.get(model) || { label: (named.get(id) || model).replace(/ \((low|medium|high|xhigh)\)$/i, ""), efforts: [] };
    if (effort && !entry.efforts.includes(effort)) entry.efforts.push(effort);
    models.set(model, entry);
  }
  return models;
};
const agyChoices = (account) => {
  const seen = acpCatalog(account)?.models || [];
  return [...seen, ...[...agyListedSplit()].filter(([v]) => !seen.some(([s]) => s === v)).map(([v, m]) => [v, m.label])];
};
const AGY_EFFORT_ORDER = ["xhigh", "high", "medium", "low"];
/** The account's advertised effort levels; else the levels `agy models` lists for the model (for every model when none is picked). */
const agyEffortChoices = (account, model) => {
  const seen = acpCatalog(account)?.efforts || [];
  if (seen.length) return seen;
  const listed = [...agyListedSplit()].filter(([v]) => !model || v === model).flatMap(([, m]) => m.efforts);
  return AGY_EFFORT_ORDER.filter((e) => listed.includes(e)).map((e) => [e, e]);
};
const grokEffortChoices = (account, model) => state.grokEfforts?.[account]?.[model || ""] || acpCatalog(account)?.efforts || [];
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
// Permission modes (PERMISSIONS in src/board.ts, CODEX_PERMISSIONS in src/codex.ts). Codex has no separate accept-edits mode.
const PERMISSION_CHOICES = [["ask", "Ask permissions"], ["edits", "Accept edits"], ["auto", "Auto mode"], ["bypass", "Bypass permissions"]];
const CODEX_PERMISSION_CHOICES = [["ask", "Ask for approvals"], ["auto", "Approve for me"], ["bypass", "Full access"]];
// ACP_PERMISSIONS in src/board.ts: a Grok or Antigravity unattended card asks or allows once automatically; there is no edits or auto mode.
const ACP_TERMINAL_DEFAULTS = "A card opened in the provider's own terminal uses the agent's default model and effort; this choice applies to its unattended runs and follow-ups.";
const ACP_PERMISSION_CHOICES = PERMISSION_CHOICES.filter(([p]) => p === "ask" || p === "bypass");
const permissionBox = Object.assign(choose("Permission mode for new task", []), { id: "new-permission" });
// Bypass (Full access on Codex) runs every tool call unasked, so its field turns amber and says so while it is picked.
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
  box.replaceChildren(...options.map(([value, text]) => el("option", { value, textContent: text })));
  box.value = options.some(([v]) => v === box.dataset.want) ? box.dataset.want : fallback;
  box.dataset.choices = key;
}
// Antigravity (F88; ANTIGRAVITY_* in src/acp.ts): only Opus, Argon (the user, 6 November 2026) and Carbon (the user, 14 November 2026),
// and agy's three effort levels, with no "Default" entry, so a task never falls back to another of its models. Opus at high is preselected: agy offers no max.
// Fix 11 (F92): a model menu offers short names, each running the newest version its provider lists (state.antigravityModels and
// state.codex.short, from src/models.ts); the label names the id it runs now.
const ANTIGRAVITY_EFFORTS = ["low", "medium", "high"];
const codexShort = (name) => (state.codex?.short || []).find((n) => n.name === name);
/** The card's model as Session details shows it: the short name and the id it runs now, e.g. "sol → gpt-6.1-sol". */
// The exact id the card's launch sends (F92, 17 November 2026), also for a card on Default model: "Default model → gpt-6.1-sol".
const modelText = (t) => t.runModel ? `${t.model || "Default model"} → ${t.runModel}` : t.model;
// F88: what agy lists for its sign-in, as [value, label] (src/acp.ts antigravityModels): the user's three (Opus, Argon, Carbon) as short
// names where it lists them, else agy's own ids; the three until it has answered. Only the user's three (ANTIGRAVITY_FAMILIES) take an effort.
const AGY_FALLBACK = [["opus", "Opus (newest)"], ["argon", "Argon (newest)"], ["carbon", "Carbon (newest)"]];
const agyModels = () => (state.antigravityModels?.length ? state.antigravityModels : AGY_FALLBACK);
const agyEffort = (model) => AGY_FALLBACK.some(([m]) => m === model);
function syncChoices() {
  const codex = isCodex(accountBox.value), acp = externalProvider(accountBox.value), models = state.codex?.models || [];
  // Unattended Grok or Antigravity (Orchestrator ticked) runs over ACP: the models, efforts and Ask its agent last advertised (run 0db6d1).
  // In the provider's own terminal: Antigravity's two models and agy's efforts, Grok's own defaults, every permission mode (F88).
  const unattended = !!acp && orchestrator.box.checked, seen = unattended ? acpCatalog(accountBox.value) : undefined;
  const name = ACP_NAMES[acp] || "", unattendedModels = !unattended ? [] : acp === "grok" ? grokChoices(accountBox.value) : agyChoices(accountBox.value);
  if (unattended) {
    setChoices(modelBox, [defaultChoice(accountBox.value, !unattendedModels.length ? "Default model (none seen yet)" : undefined), ...unattendedModels]);
    const unattendedEfforts = acp === "grok" ? grokEffortChoices(accountBox.value, modelBox.value) : agyEffortChoices(accountBox.value, modelBox.value);
    setChoices(effortBox, [["", !unattendedEfforts.length ? "Default effort (none seen yet)" : "Default effort"], ...unattendedEfforts]);
    // Ask runs it in the mode its agent advertised as asking first (askMode in src/acp.ts); an account that advertised none offers no Ask.
    setChoices(permissionBox, ACP_PERMISSION_CHOICES.filter(([p]) => p !== "ask" || seen?.ask !== null), "bypass");
  } else if (acp === "antigravity") {
    setChoices(modelBox, agyModels(), agyModels()[0][0]);
    if (agyEffort(modelBox.value)) setChoices(effortBox, ANTIGRAVITY_EFFORTS.map((e) => [e, `${e} effort`]), "high");
    else setChoices(effortBox, [["", "Default effort"]]);
  } else if (codex && planFirst.box.checked && !orchestrator.box.checked) {
    // Plan first on Codex (the user, 12 November 2026): the newest Astra at ultra effort (src/board.ts add), shown and fixed while ticked.
    // The picks stay in data-want, so unticking brings them back.
    const astra = codexShort("astra");
    setChoices(modelBox, [["astra", astra ? `${astra.label} (${astra.id})` : "Astra (none listed)"]], "astra");
    setChoices(effortBox, [["ultra", "ultra effort"]], "ultra");
  } else {
    // A Grok terminal card: every Grok model (grokChoices; the host passes the pick as --model) and the picked model's effort levels
    // (--reasoning-effort, since 3 December 2026).
    setChoices(modelBox, [defaultChoice(accountBox.value), ...(acp ? grokChoices(accountBox.value) : codex ? codexChoices() : claudeModels())]);
    const efforts = acp ? [] : !codex ? claudeEffortsOf(modelBox.value) : modelBox.value ? codexModel(codexShort(modelBox.value)?.id || modelBox.value)?.efforts || [] : [...new Set(models.flatMap((m) => m.efforts))];
    setChoices(effortBox, [["", "Default effort"], ...(acp ? grokEffortChoices(accountBox.value, modelBox.value) : efforts.map((e) => [e, `${e} effort`]))]);
  }
  // Every provider starts on its most permissive mode (F81, F88).
  if (!unattended) setChoices(permissionBox, codex ? CODEX_PERMISSION_CHOICES : PERMISSION_CHOICES, "bypass");
  const astraPlan = codex && planFirst.box.checked && !orchestrator.box.checked;
  modelBox.disabled = effortBox.disabled = astraPlan;
  modelBox.title = astraPlan ? PLAN_FIRST_ASTRA : !unattended ? "Model for new task" : seen?.models.length ? `Models ${accountBox.value} last advertised, ${stamp(seen.at)}${acp === "grok" ? ", and the others grok models lists" : ", and the others agy models lists"}` : unattendedModels.length ? (acp === "grok" ? "Models grok models lists for this profile" : "Models agy models lists") : `${name} lists no models until a session of this account has opened.`;
  effortBox.title = astraPlan ? PLAN_FIRST_ASTRA : !unattended ? "Effort for new task" : seen?.efforts.length ? `Effort levels ${accountBox.value} last advertised, ${stamp(seen.at)}` : acp === "antigravity" && agyEffortChoices(accountBox.value, modelBox.value).length ? "Effort levels agy models lists" : `${name} lists no effort levels until a session of this account has opened.`;
  permissionBox.title = unattended ? "Permission mode for an unattended Grok or Antigravity card (orchestrator, plan step or worker). A card opened in the provider's own terminal uses that provider's permissions." + " " + (seen?.ask ? `Ask runs it in the agent's advertised mode ${seen.ask}.` : seen?.ask === null ? `${accountBox.value} advertises no mode that asks for approval, so Ask is not offered.` : "Ask runs it in a mode the agent advertises as asking first; an account that advertises none refuses Ask.") : "Permission mode for new task";
  // Plan first (F78): Claude's plan mode, or Astra at ultra effort on Codex; greyed out with the reason for a Grok or Antigravity account.
  planFirst.box.disabled = !!acp;
  planFirst.label.title = acp ? PLAN_FIRST_ACP : codex ? PLAN_FIRST_CODEX : PLAN_FIRST_TIP;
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
  launchBox.hidden = (orchestrator.box.checked && state.orchestratorEnabled !== false) || !!selectedPlan || cardTerminal.box.checked || !hasProviderPanel(acp || (codex ? "codex" : undefined));
  syncPlanPrompt();
  syncPermissionHint();
}
// Beside Add task: Haiku names the task. A task's Done when comes from Refine draft or Improve prompt, applied with the draft (below);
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
/** Title's mouse-over, after a pick, an account change or the host's state. */
function drawHelperToggles() {
  // On a Claude account no helper names the task: Claude Code does (card ca0778). The pick still applies to Generate title and the
  // other providers' tasks, so the mouse-over keeps naming it.
  titleSplit.draw(state.autoStart === false ? "Auto-start is off (entomatical.autoStart), so an untitled task is not named automatically. Type a title, or use Generate title with Haiku from the card's menu." : AUTO_TITLE_TIP,
    providerOf(accountBox.value) === "claude" ? "Title: Claude Code" : undefined);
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
  for (const [box, value] of [[modelBox, used.model], [effortBox, used.effort], [permissionBox, used.permission]]) { box.dataset.want = value || ""; delete box.dataset.choices; }
}
// The Orchestrator tickbox (F69): the card gets the brief in its first message and may open cards of its own; a Claude one runs in a board terminal, the others headless. Never remembered: it is unticked after Add task.
const ORCHESTRATOR_TIP = "After plan approval this card can open and manage child cards on any supported provider within the run limits.";
const orchestrator = toggle("orchestrator", "Allow delegation", ORCHESTRATOR_TIP);
orchestrator.box.checked = false;
// Ticking Orchestrator switches a Grok or Antigravity account between its terminal choices and its unattended ones.
orchestrator.box.addEventListener("change", () => { syncChoices(); updateBindingNotes(); });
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
const panelChoice = (t) => !!t.orchestrator && !t.provider && !t.headless && !t.openedBy && !t.battle && !t.planRun && !t.role && !t.council;
const resumeIn = new Map();
// Plan first (F78): the first turn runs in Claude's plan mode (permissions.defaultMode "plan" in the task's --settings file, src/board.ts
// writeHooks), and the next turns in the permission mode picked above. Remembered like the tickboxes beside it; off by default.
const PLAN_FIRST_TIP = "The task is sent the planning prompt shown below and starts in Claude's plan mode: it reads and proposes a plan, and asks you to approve it before it changes anything. Then it writes a plan file to workflows/, where Run a plan… lists it, or does a one-step plan itself. The next turns use the permission mode picked above.";
const PLAN_FIRST_CODEX = "Codex has no plan mode, so on a Codex account the task runs on the newest Astra at ultra effort, whatever model is picked. It is sent the planning prompt shown below: it proposes a plan and waits for your approval, then writes a plan file to the main checkout's workflows/, where Run a plan… lists it, or does a one-step plan itself.";
const PLAN_FIRST_ASTRA = "Plan first on Codex runs the newest Astra at ultra effort. Untick Plan first to pick another model.";
const PLAN_FIRST_ACP = "Grok and Antigravity have no plan mode here, so Plan first is for Claude accounts.";
const planFirst = toggle("planFirst", "Plan first", PLAN_FIRST_TIP);
// On a Codex account it also fixes the model and effort menus (syncChoices).
planFirst.box.addEventListener("change", () => { syncChoices(); updateBindingNotes(); });
// Plan first's planning prompt (F99; the user, 11 November 2026: "I would like that to be printed in line so I can inspect it"), shown
// under the form while Plan first is ticked: the host's text (docs/orchestrator/PLANNER.md, its paths filled, src/extension.ts
// plannerPrompt) with the task as typed in place of {{task}}, which is what the card is sent.
const PLAN_PROMPT_TIP = "What a Plan first card is sent: this text with your task in it. A plan of two or more steps goes to workflows/ as a file, so Run a plan… lists it.";
const planPromptBox = el("textarea", { readOnly: true, rows: 12, ariaLabel: "Planning prompt" });
const planPromptView = el("details", { className: "plan-prompt", hidden: true, open: true }, el("summary", { textContent: "Planning prompt", title: PLAN_PROMPT_TIP }), planPromptBox);
function syncPlanPrompt() {
  const template = isCodex(accountBox.value) ? state.planningPromptCodex : state.planningPrompt;
  const on = planFirst.box.checked && !planFirst.box.disabled && !orchestrator.box.checked && typeof template === "string";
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
function syncProfiles() {
  const p = state.profiles;
  if (snapshotReady && draftProfile && draftProfile.ref !== "provider-defaults" &&
      !p?.entries.some((e) => e.ref === draftProfile.ref && e.revision === draftProfile.revision)) draftProfile = null;
  profileBox.hidden = !p && draftProfile === undefined;
  profileNote.hidden = !p || draftProfile === null;
  profileLists.hidden = true;
  if (profileBox.hidden) return;
  const choices = [["provider-defaults", "Provider defaults"], ...(p?.entries || []).map((e) => [e.ref, `${e.name} (${e.scope}) r${e.revision}`])];
  if (draftProfile === null) choices.unshift(["", "Choose a capability profile"]);
  setChoices(profileBox, choices, "provider-defaults");
  if (draftProfile !== undefined) profileBox.value = profileBox.dataset.want = draftProfile?.ref || "";
  if (profileNote.hidden) return;
  const e = p.entries.find((x) => x.ref === profileBox.value), why = e?.blocked?.[accountBox.value], lists = (why && e.lists?.[accountBox.value]) || [];
  // The full choice in the mouse-over and at the start of the line: a 180 px side bar cuts the menu to "Docs reader (w…" (F110 finding F3).
  profileBox.title = profileBox.selectedOptions[0]?.textContent || "Capability profile for new task";
  profileNote.textContent = [e ? (why ? `Blocked: ${e.name} r${e.revision}: ${why}` : `${e.name} r${e.revision} runs with exactly its manifest.`)
    : "Capabilities: Provider defaults (the account's own MCP servers, skills and plugins, as the provider is set up).", ...p.errors].join(" ");
  profileNote.classList.toggle("asks", !!why || p.errors.length > 0);
  profileListBody.replaceChildren(...lists.map((x) => el("p", { textContent: x })));
  profileLists.hidden = !lists.length;
}
profileBox.addEventListener("change", () => {
  if (!profileBox.value) return;
  draftProfile = shownProfile(); syncProfiles(); syncDraftBlock(); saveDrafts();
});
accountBox.addEventListener("change", syncProfiles);
// The linked Asana task (src/asana-board.ts): shown only when the workspace has an Asana project. Its context goes in with the first prompt.
const asanaBox = Object.assign(choose("Asana task for new task", []), { id: "new-link" });
let asanaGeneration;
function syncAsana() {
  const a = state.asana;
  asanaBox.hidden = state.contextSource === "obsidian" || state.contextSource === "none" || !a;
  if (asanaGeneration !== a?.generation) {
    asanaGeneration = a?.generation;
    asanaBox.value = asanaBox.dataset.want = "";
    delete asanaBox.dataset.choices;
  }
  if (!a) return;
  const open = (a.tasks || []).map((t) => [t.gid, t.name]);
  setChoices(asanaBox, [["", a.error ? "Asana: not readable" : "No Asana task"], ["new", "New Asana task"], ...open]);
  asanaBox.title = a.error || `Asana project: ${a.projectName || ""}${a.truncated ? " (only the first 500 open tasks are listed)" : ""}`;
}
asanaBox.addEventListener("change", () => { asanaBox.dataset.want = asanaBox.value; });
// The selected Obsidian folder replaces the Asana selector for new cards.
const obsidianBox = choose("Obsidian note for new task", []);
function syncObsidian() {
  const o = state.obsidian;
  obsidianBox.hidden = state.contextSource !== "obsidian" || !o;
  if (!o) return;
  obsidianBox.disabled = !!o.error;
  setChoices(obsidianBox, [["", o.error ? "Obsidian: not readable" : "No Obsidian note"], ["new", "New Obsidian note"], ...(o.notes || []).map((n) => [n, n])]);
  obsidianBox.title = o.error || `Obsidian folder: ${o.folderName || ""}${o.truncated ? " (only the first 500 notes are listed; choose a smaller folder)" : ""}`;
}
obsidianBox.addEventListener("change", () => { obsidianBox.dataset.want = obsidianBox.value; });
// Under the composer's Link to menu: picks the Asana workspace, then the project (Entomatical: Choose Asana Project). Names the project once set.
const asanaButton = Object.assign(button("Choose context source", () => send("contextSource"), "Choose an Asana project or Obsidian folder for new cards"), { className: "lnk" });
function paintAsanaButton() {
  const a = state.asana, o = state.obsidian;
  asanaButton.textContent = state.contextSource === "obsidian" ? (!o ? "Choose context source" : o.error ? "Obsidian: not readable" : `Obsidian: ${o.folderName || "folder"}`) : state.contextSource === "none" || !a ? "Choose context source" : a.error ? "Asana: not readable" : `Asana: ${a.projectName || "project"}`;
  asanaButton.title = (state.contextSource === "obsidian" ? o?.error : a?.error) || "Choose an Asana project or Obsidian folder for new cards";
}
// What Add task sends with `create`; Battle Royale (F105) sends the same fields with each of its messages.
const newTaskFields = () => ({ title: pendingTitle, prompt: promptBox.value, account: accountBox.value, model: modelBox.value, effort: effortBox.value, permission: permissionBox.value, profile: profileBox.hidden ? "" : profileBox.value, parentId, helpers: helperChain("new"),
  autoTitle: autoTitle.box.checked && !autoTitle.box.disabled,
  mayOpen: orchestrator.box.checked && state.orchestratorEnabled !== false, openIn: openInBox.hidden ? "terminal" : openInBox.value, planFirst: planFirst.box.checked && !planFirst.box.disabled, cardTerminal: cardTerminal.box.checked && !cardTerminal.box.disabled,
  ...(launchBox.hidden ? {} : { launchIn: launchBox.value }),
  asana: asanaBox.hidden ? "" : asanaBox.value, asanaProject: state.asana?.project, asanaGeneration: state.asana?.generation, obsidian: obsidianBox.hidden ? "" : obsidianBox.value,
  // Only a reference: the host keeps the criteria it saved under this request (src/extension.ts boundDone).
  ...(donePin ? { done: { requestId: donePin.requestId, kind: donePin.kind } } : {}) });
// ---- The Done when applied with the new-task draft (plan "Redesign Done when", step 2) ----
// Apply on a Refine or Improve result pins the box's text and the Done when proposed with it as one pair: { requestId, kind, text, goal,
// conditions }. It is saved with the drafts, comes back with a refused Add task, and outlives the result's own view (Keep applied draft).
let donePin = savedDrafts.donePin || undefined;
/** Add task or Battle Royale was held back because the draft changed after its Done when was applied. */
let pinRefused = false;
const pinStale = () => !!donePin && donePin.text !== promptBox.value;
const pinKey = () => donePin?.requestId || "";
/** Apply: the entry remembers the pin it replaces, for Restore. A result with no saved Done when leaves the pin as it is. */
function pinDone(entry, kind, target, text) {
  if (target !== "new") return;
  entry.pinBefore = donePin || null;
  if (entry.done && entry.doneBindable !== false) donePin = { requestId: entry.requestId, kind, text, goal: entry.done.goal,
    conditions: entry.done.conditions.map(({ text, evidence, check, basis, note }) => ({ text, evidence, check, basis, note })) };
  pinRefused = false;
}
function unpinDone(entry, target) {
  if (target !== "new" || entry.pinBefore === undefined) return;
  donePin = entry.pinBefore || undefined; delete entry.pinBefore; pinRefused = false;
}
/** Carry the entire pin. The host reports oversized saved proposals before calling a helper. */
const acceptedOf = (target) => target === "new" && donePin
  ? { goal: donePin.goal, conditions: donePin.conditions.map(({ text, evidence, check }) => ({ text, evidence, check })) } : undefined;
/** Sends the form as `type` and clears it, as Add task always has; the box always empties; the host refuses an empty prompt and a refusal puts the text back. */
let battleSubmitted;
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
  ...[modelBox, effortBox, permissionBox, asanaBox, obsidianBox].map((box) => box.dataset.want || ""),
  ...[autoTitle, planFirst, orchestrator].map(({ box }) => box.checked),
  cardTerminal.box.disabled ? cardTerminal.box.dataset.was === "true" : cardTerminal.box.checked,
  helperChain("new"), pinKey(),
]);
/** A draft edited after its Done when was applied is not sent: the form asks for a refreshed proposal, or for the Done when to be removed. */
const heldForDone = () => { if (!pinStale()) return false; pinRefused = true; refreshRefinement("new"); return true; };
const submitTask = (type) => {
  if (taskButton.disabled || heldForDone()) return;
  const fields = newTaskFields();
  const helpers = { compilation: compilations.get("new"), refinement: refinements.get("new"), pin: donePin };
  if (type === "create") {
    fields.createId = latestCreate = newRequestId();
    fields.profileRevision = shownProfile()?.revision;
    // F140: the picks, not what a fixed menu shows (Plan first on Codex); the host keeps them for the next form in this workspace.
    fields.lastUsed = { model: modelBox.dataset.want || "", effort: effortBox.dataset.want || "", permission: permissionBox.dataset.want || "" };
  } else {
    battleSubmitted = { ...helpers, at: Date.now(), knownBattles: new Set((state.tasks || []).map((t) => t.battle).filter(Boolean)) };
    send(type, fields);
  }
  const filled = promptBox.value.trim(); promptBox.value = ""; grow(promptBox);
  // A Mic still running went with the task (the user, 3 December 2026): it is stopped, and its late text stays out of the emptied box.
  if (recording) { dropDictation = true; liveText = ""; send("dictateCancel"); }
  if (filled) { pendingTitle = ""; parentId = ""; draftAccount = draftProfile = undefined; asanaBox.value = asanaBox.dataset.want = ""; obsidianBox.value = obsidianBox.dataset.want = ""; orchestrator.box.checked = false; openInBox.value = launchBox.value = "panel"; donePin = undefined; pinRefused = false; clearRefinement("new"); clearCompilation("new"); }
  if (type === "create") {
    pendingCreates.set(latestCreate, { message: { type, ...fields }, ...helpers, emptyForm: createFormKey(), at: Date.now() });
    capMap(pendingCreates);
    saveDrafts(); // Save the cleared composer and its pending submission together before dispatch.
    send(type, fields);
  } else if (filled) saveDrafts();
  if (filled) render();
};
const addTask = () => submitTask("create");
// Battle Royale (F105, the user, 14 November 2026): the button right after Add task, and its two-step warning in a popup inside the board.
// The host (src/extension.ts, src/arena.ts) answers battlePrepare with battleReady or battleRefused; battleWarn gives every running card its
// 30 seconds, battleCancel calls that off, and battle clears the arena and starts the contestants. The button shows only with the setting
// entomatical.battleRoyale.enabled on (state.battleRoyale: { size, clearArena }). The user, 17 November 2026: "a lot more offensive and
// aggressive and sarcastic", ten ways per text box, rotated: each opening of the popup takes the next set, and the tip moves on with it.
const BATTLE_TIPS = [
  (n) => `Attention, crawler! Press this and ${n} models fight over your one prompt at top effort, each in its own card terminal. Your wallet has been notified. It is crying.`,
  (n) => `The "I can't write a decent prompt so I'll throw ${n} models at it" button. Go on, you've earned it. Not really.`,
  (n) => `Press me, coward. ${n} models, one prompt, and not a single brain cell involved. Yours, specifically.`,
  (n) => `${n} models doing a job one could do, because you can't make a damn decision. Classic you.`,
  (n) => `For when one model ignoring your vague garbage prompt isn't enough. Now ${n} of them can ignore it at once.`,
  (n) => `Click here to set fire to ${n} models' worth of tokens. Very mature. Very adult. Very broke.`,
  (n) => `Oh, you again? Fine. ${n} models, one prompt, and your bank account as the guaranteed loser.`,
  (n) => `Side effects include ${n} times the bill and zero times the competence on your end of the keyboard.`,
  (n) => `Hire ${n} geniuses to clean up the mess you typed. They'll still blame you. Rightly.`,
  (n) => `Go ahead, press it. Nothing says "senior developer" like ${n} AIs doing your homework while you eat crisps.`,
];
const BATTLE_OPENS = [
  "WARNING, CRAWLER! Put the mouse down and step away from the button, you absolute walnut.",
  "Oh look, it's you again. Bored? Broke? Both? Let's find out.",
  "Congratulations, genius. You found the most expensive button in this whole damn extension.",
  "Hey, dumbass. Quick reality check before you set your money on fire.",
  "Wow. Couldn't pick one model, so you're hiring all of them? Peak leadership.",
  "Listen up, you magnificent waste of electricity.",
  "Ah, Battle Royale: the button for people whose prompts are too weak for one model.",
  "STOP. Read this. Yes, actually read it. I know that's hard for you.",
  "Back for more? Your bank called. It wants a restraining order.",
  "Alright, big shot. So your prompt deserves a whole damn tournament now?",
];
const BATTLE_CLOSES = [
  "Is this a good idea? No. Proceed anyway, like you always do?",
  "Any sane developer would press No. So, Yes?",
  "Your call, champ. It's always your call, and look where that got you.",
  "Press Yes if you hate money. Press No if you own one working brain cell.",
  "Go on. Make the worst decision of your afternoon.",
  "Proceed? I'm not your mother, but she'd say no too.",
  "Think it over. Ha, kidding, you never do. Proceed?",
  "Yes or No. Even you can manage two buttons.",
  "Last chance to pretend you're a responsible adult. Proceed?",
  "Do it. I dare you. Coward.",
];
// What happens, said every time whatever the insult around it: with the arena cleared, and without.
const battleFacts = (n, clear) => clear
  ? `Here is what you're about to do. One: every running card on every board in this window gets 30 seconds to save its work. Two: they're shut down and parked in Review, where you can resume them later if you can be bothered. Three: leftover agent processes are hunted down and killed. Four: ${n} absurdly expensive models get your one prompt, every permission, and nobody to stop them.`
  : `Here is what you're about to do: ${n} absurdly expensive models get your one prompt, every permission, and nobody to stop them. Your running cards are left alone, so they get to fight the newcomers for memory and rate limits too.`;
const BATTLE_SECONDS = [
  (n) => `New achievement: Money Is No Object! Oh, you must be SO rich. Your reward: the same answer, ${n} times, slightly different.`,
  (n) => `Achievement unlocked: Can't Pick A Model! ${n} answers incoming, and you'll still copy-paste the wrong one.`,
  (n) => `Bold. Stupid, but bold. ${n} models are sharpening their knives over your half-baked prompt.`,
  (n) => `You actually pressed Yes. Of course you did. ${n} times the tokens, same old you.`,
  (n) => `Fantastic. ${n} frontier models are about to read the prompt you wrote in four seconds. They're embarrassed for you.`,
  (n) => `Achievement unlocked: Climate Villain! ${n} data centres just sighed in unison.`,
  (n) => `Oh good, you're committed. To being wrong, mostly. ${n} contestants are warming up.`,
  (n) => `Brave little crawler. ${n} models enter, one answer survives, and you still won't read it properly.`,
  (n) => `Look at you, CEO of ${n} robots and still unable to name a variable.`,
  (n) => `Yes? Really? Fine. ${n} models, one prompt, and a bill you'll pretend not to see.`,
];
const BATTLE_GOS = [
  "Yes, I'm sure! Now make them fight!",
  "Yes, burn my money!",
  "Yes, I have no self-control!",
  "Yes, I'm an idiot, release them!",
  "Do it, I hate my wallet!",
  "Yes! Let the bloodbath begin!",
  "Fight, you expensive bastards!",
  "Yes, and I won't read any of it!",
  "Unleash hell (and the invoice)!",
  "Yes, I'm sure, stop judging me!",
];
let battleRound = Math.floor(Math.random() * BATTLE_TIPS.length); // where the rotation starts in this webview
const battleSize = () => state.battleRoyale?.size || 4;
const battleButton = button("Battle Royale", () => openBattle(), BATTLE_TIPS[battleRound](battleSize()));
battleButton.className = "battle-button"; // the neon look (battle.css)
battleButton.hidden = true; // until the host says the setting is on
const battleNote = el("p", { role: "alert", className: "battle-note", hidden: true }); // a refused battlePrepare or battleWarn says why here
const battleText = el("p", { id: "battle-text" });
const battleCount = el("p", { className: "muted", hidden: true });
const battleWater = el("p", { className: "battle-water", hidden: true });
const battleYes = button("Yes", () => battleYesClicked());
const battleNo = button("No", () => closeBattle(true));
battleYes.className = "danger";
const battleDialog = attrs(el("div", { className: "battle-dialog", role: "dialog" }, battleText, battleCount, battleWater, el("div", { className: "row" }, battleYes, battleNo)),
  { "aria-modal": "true", "aria-labelledby": "battle-text" });
const battleOverlay = el("div", { className: "battle-overlay", hidden: true }, battleDialog);
let battleStep = 0; // 0 closed, 1 the first text, 2 after the first Yes (the cards have been warned)
let waterTimer, water = 0;
const paintWater = () => { battleWater.textContent = `Estimated water about to evaporate: ${water.toLocaleString("en-US")} litres`; };
function openBattle() {
  if (taskButton.disabled || heldForDone()) return;
  battleNote.hidden = true; battleNote.textContent = "";
  // An empty prompt goes straight to the host, which refuses it as it refuses an empty Add task.
  if (!promptBox.value.trim()) { submitTask("battle"); return; }
  battleStep = 1;
  battleButton.classList.add("battle-armed");
  const i = battleRound % BATTLE_OPENS.length, n = battleSize(), clear = state.battleRoyale?.clearArena !== false;
  battleText.textContent = `${BATTLE_OPENS[i]} ${battleFacts(n, clear)} ${BATTLE_CLOSES[i]}`;
  battleText.dataset.round = String(i); // the second text and the last Yes come from the same set
  battleCount.hidden = battleWater.hidden = true; battleCount.textContent = "";
  battleYes.textContent = "Yes";
  battleOverlay.hidden = false;
  send("battlePrepare", newTaskFields());
  battleNo.focus();
}
function battleYesClicked() {
  if (taskButton.disabled) { closeBattle(true); return; }
  if (battleStep === 1) {
    battleStep = 2;
    send("battleWarn", newTaskFields());
    const i = Number(battleText.dataset.round);
    battleText.textContent = BATTLE_SECONDS[i](battleSize()) + (state.battleRoyale?.clearArena !== false ? " The arena is being swept while you read this." : "");
    battleYes.textContent = BATTLE_GOS[i];
    // Millions of litres, rising by silly amounts several times a second; one fixed silly number when motion is reduced.
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    water = still ? 8675309 : 3000000 + Math.floor(Math.random() * 5000000);
    paintWater(); battleWater.hidden = false;
    clearInterval(waterTimer);
    if (!still) waterTimer = setInterval(() => { water += 1000 + Math.floor(Math.random() * 250000); paintWater(); }, 150);
    battleNo.focus();
    return;
  }
  closeBattle(false);
  submitTask("battle");
}
/** Closes the popup and puts the button back. `cancel`: No or Escape, which calls off the warning the first Yes sent. The prompt stays. */
function closeBattle(cancel) {
  if (!battleStep) return;
  if (cancel && battleStep === 2) send("battleCancel", newTaskFields());
  battleStep = 0;
  battleRound++; battleButton.title = BATTLE_TIPS[battleRound % BATTLE_TIPS.length](battleSize()); // the next set, the tip with it
  clearInterval(waterTimer); waterTimer = undefined;
  battleOverlay.hidden = true;
  battleButton.classList.remove("battle-armed");
  battleButton.focus();
}
document.addEventListener("keydown", (e) => {
  if (!battleStep) return;
  if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeBattle(true); return; }
  // Tab stays inside the popup while it is open.
  if (e.key === "Tab") {
    const keys = [battleYes, battleNo], i = keys.indexOf(document.activeElement);
    e.preventDefault(); keys[(i + (e.shiftKey ? keys.length - 1 : 1)) % keys.length].focus();
  }
}, true);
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
