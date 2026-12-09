// Entomatical board, Meta Lord UI: supports three selectable looks via entomatical.metaLord.look
// ("crown" default, "drawer", "dock") with shared persistent Chat, Report & Elrond, and Parameters panes.
// Loaded after shell.js and before the board looks.

function currentMetaLordLook() {
  const l = state.metaLordLook;
  return l === "drawer" || l === "dock" || l === "crown" ? l : "crown";
}

function mlData() {
  return state.metaLord || {
    config: { enabled: false, paused: false, answerClosingQuestions: true, continueUnfinished: true, maxRoundsPerCard: 5, debounceMs: 4000, autoAcceptDiffs: true, autoFinish: true, deferredTestThreshold: 5, finishLatencyWarnMs: 120000, allowDiscard: false, includeGoverned: false, councilEnabled: true, council: [], directives: "" },
    cardId: null, cardStatus: null, live: false, online: false, starting: false, brainLimit: false, watchedCount: 0, log: [], deferredTests: { count: 0, threshold: 5, entries: [] }, activeFinishes: [],
  };
}

function mlStatusMeta() {
  const d = mlData();
  const cfg = d.config || {};
  if (!cfg.enabled) return { cls: "", text: "Off" };
  if (cfg.paused) return { cls: "paused", text: "Paused" };
  if (d.brainLimit) return { cls: "err", text: "Brain at limit" };
  if (d.starting) return { cls: "paused", text: "Starting…" };
  const online = d.online ?? d.live;
  if (!online) return { cls: "err", text: "Brain offline" };
  const n = Number(d.watchedCount) || 0;
  return { cls: "on", text: `Watching ${n}` };
}

function mlToggleEnabled() {
  const cfg = mlData().config || {};
  send("metaLordToggle", { enabled: !cfg.enabled });
}

function mlTogglePaused() {
  const cfg = mlData().config || {};
  send("metaLordPause", { paused: !cfg.paused });
}

function mlOpenPanel(tab) {
  const look = currentMetaLordLook();
  const patch = { ...(tab ? { metaLordTab: tab } : {}) };
  if (look === "dock") patch.metaLordDockOpen = true;
  else patch.metaLordOpen = true;
  setUi(patch);
}

function mlClosePanel() {
  if (currentMetaLordLook() === "dock") setUi({ metaLordDockOpen: false });
  else setUi({ metaLordOpen: false });
}

// ---- Persistent reusable inner panes (never rebuilt across 15s ticks) ----

const mlPauseBtn = dress(button("Pause loop", () => mlTogglePaused()), "b-sec");
const mlRestartBtn = dress(button("Restart brain", () => send("metaLordRestart"), "Restart Meta Lord's background session"), "b-sec");
const mlPopBtn = dress(button("Pop out terminal", () => send("metaLordFocus")), "b-sec");
const mlTermHost = el("div", { className: "ml-term-host", hidden: true });
const mlChatEmpty = el("div", { className: "ml-empty-chat" });
const mlChatSupervisor = el("div", { className: "ml-report-detail", hidden: true });
const mlSettingsSupervisor = el("div", { className: "ml-report-detail", hidden: true });
const mlChatInput = el("input", { type: "text", placeholder: "Question Meta Lord or give an order…", ariaLabel: "Message Meta Lord" });
const mlChatForm = el("form", {
  className: "ml-chat-form",
  onsubmit: (e) => {
    e.preventDefault();
    const text = mlChatInput.value.trim();
    if (!text) return;
    send("metaLordSend", { text, typed: true });
    mlChatInput.value = "";
  },
}, mlChatInput, dress(el("button", { type: "submit", textContent: "Send" }), "b-pri"));

const mlChatPane = el("div", { className: "ml-pane" },
  el("div", { className: "ml-row" },
    el("div", { className: "ml-chips" },
      dress(button("Report status", () => send("metaLordSend", { text: "Give me a concise status report of what you have observed and done across the board." })), "b-ghost"),
      dress(button("Explain last push", () => send("metaLordSend", { text: "Explain why you pushed or parked the most recent card and any Council of Elrond reasoning." })), "b-ghost")),
    el("div", { className: "ml-chips" }, mlRestartBtn, mlPauseBtn, mlPopBtn)),
  mlChatSupervisor, mlTermHost,
  mlChatEmpty,
  mlChatForm);

const mlE2eTitle = el("strong");
const mlE2eList = el("div", { className: "ml-e2e-list" });
const mlE2eStartBtn = dress(button("Review verification gaps", () => send("metaLordStartE2e"), "Open a card to review the unresolved checks"), "b-pri");
const mlE2eResetBtn = dress(button("Clear verification gaps", () => send("metaLordClearDeferredTests"), "Clear the recorded verification gaps"), "b-ghost");
const mlE2eBanner = el("div", { className: "ml-e2e-banner", hidden: true },
  el("div", { className: "ml-row" }, mlE2eTitle, el("div", { className: "ml-chips" }, mlE2eStartBtn, mlE2eResetBtn)),
  mlE2eList);

const mlReportList = el("div", { className: "ml-report-list" });
const mlReportEmpty = el("div", { className: "ml-empty-chat", textContent: "No Meta Lord actions recorded yet." });
const mlMetricTitle = el("summary");
const mlMetricText = el("div", { className: "ml-report-detail" });
const mlMetricsPanel = el("details", { hidden: true }, mlMetricTitle, mlMetricText);
const mlAttentionTitle = el("summary");
const mlAttentionList = el("div", { className: "ml-report-list" });
const mlAttentionPanel = el("details", { hidden: true }, mlAttentionTitle, mlAttentionList);
const mlReportPane = el("div", { className: "ml-pane" }, mlAttentionPanel, mlE2eBanner, mlMetricsPanel, mlReportList, mlReportEmpty);

// Parameters pane (the user, 8 December 2026): the brain and each Council member pick a provider/model in one menu (every signed-in
// account's models, grouped by account) and an effort in the next; the switches replace the old checkboxes; the Council seats members
// of Elrond's council from the book, each with a charge, drawn round a table above the seats. The lists mirror ELROND_CHARACTERS and
// ELROND_ROLES in src/metalord.ts. Default council: Gandalf the Wise, Elrond, Aragorn and Boromir.
const ML_CHARACTERS = [
  ["gandalf", "Gandalf the Wise", "judge", "#c9ccd6"], ["elrond", "Elrond", "prompt", "#8fb4e8"], ["boromir", "Boromir", "skeptic", "#d9725f"],
  ["aragorn", "Aragorn", "scope", "#6fae7b"], ["legolas", "Legolas", "evidence", "#b6d36a"], ["gimli", "Gimli", "bloat", "#d49a4a"],
  ["frodo", "Frodo", "scope", "#e0c36a"], ["bilbo", "Bilbo", "prompt", "#c7a37a"], ["gloin", "Glóin", "evidence", "#b8805a"],
  ["glorfindel", "Glorfindel", "judge", "#f0dc8a"], ["erestor", "Erestor", "skeptic", "#9a8fd0"], ["galdor", "Galdor", "bloat", "#6fc2c8"], ["treebeard", "Treebeard", "judge", "#7d9a5a"],
];
const ML_ROLES = [
  ["judge", "Judge whether it's done"], ["prompt", "Sharpen the next prompt"], ["skeptic", "Argue the other side"],
  ["scope", "Guard the original goal"], ["evidence", "Demand evidence"], ["bloat", "Hunt overcomplication"],
];
const ML_DEFAULT_COUNCIL = [
  { model: "opus", effort: "high", character: "gandalf", role: "judge" },
  { model: "opus", effort: "high", character: "elrond", role: "prompt" },
  { model: "opus", effort: "high", character: "aragorn", role: "scope" },
  { model: "opus", effort: "high", character: "boromir", role: "skeptic" },
];
const ML_MAX_SEATS = 6;
const mlChar = (key) => ML_CHARACTERS.find(([k]) => k === key);
const mlInitials = (name) => name.replace(/ the .*/, "").split(/\s+/).map((w) => w[0]).join("").slice(0, 2);

const mlProviderOf = (account) => (account && typeof providerOf === "function" ? providerOf(account) : "claude");
/** [account, model] encoded as one option value; "" account is the default account. */
const mlPickValue = (account, model) => `${account || ""}\n${model || ""}`;
const mlPickParse = (v) => { const [account, model] = String(v || "\n").split("\n"); return { account: account || undefined, model: model || undefined }; };

/** Fills a provider/model select: one group per signed-in account, each listing that provider's models. */
function mlFillModelSelect(sel, current, defaultLabel, excludeOrchestrator = false) {
  const accounts = state.accounts || [];
  const models = (account) => {
    const p = mlProviderOf(account);
    try {
      const list = typeof pickModels === "function" ? pickModels(p, account) : [];
      return excludeOrchestrator ? list.filter(([v]) => !/^gemini-pro-orchestrator/i.test(v)) : list;
    } catch { return []; }
  };
  const groups = [];
  if (defaultLabel) groups.push(el("option", { value: mlPickValue("", ""), textContent: defaultLabel }));
  groups.push(el("optgroup", { label: "Default account · claude" }, ...models(undefined).map(([v, l]) => el("option", { value: mlPickValue("", v), textContent: l }))));
  for (const a of accounts) {
    const list = models(a);
    const items = defaultLabel ? [["", "Account default model"], ...list] : list;
    if (items.length) groups.push(el("optgroup", { label: `${a} · ${mlProviderOf(a)}` }, ...items.map(([v, l]) => el("option", { value: mlPickValue(a, v), textContent: `${l}` }))));
  }
  sel.replaceChildren(...groups);
  const want = mlPickValue(current.account, current.model);
  if ((current.account || current.model) && ![...sel.options].some((o) => o.value === want)) {
    const label = current.model ? `${current.account ? current.account + " · " : ""}${current.model}` : `${current.account} · Account default model`;
    sel.prepend(el("option", { value: want, textContent: label }));
  }
  sel.value = want;
}

function mlFillEffortSelect(sel, account, model, current, withDefault) {
  let list = [];
  try { list = typeof pickEfforts === "function" ? pickEfforts(mlProviderOf(account), account, model) : []; } catch { list = []; }
  if (!list.length) list = ["low", "medium", "high", "xhigh", "max"].map((e) => [e, e]);
  sel.replaceChildren(...(withDefault ? [el("option", { value: "", textContent: "Default effort" })] : []), ...list.map(([v, l]) => el("option", { value: v, textContent: l })));
  if (current && ![...sel.options].some((o) => o.value === current)) sel.append(el("option", { value: current, textContent: current }));
  sel.value = current || (withDefault ? "" : (list.find(([v]) => v === "high")?.[0] || list[0][0]));
}

// Brain
const mlBrainModelSel = el("select", { ariaLabel: "Brain provider and model" });
const mlBrainEffortSel = el("select", { ariaLabel: "Brain effort" });
mlBrainModelSel.onchange = () => {
  const p = mlPickParse(mlBrainModelSel.value);
  mlFillEffortSelect(mlBrainEffortSel, p.account, p.model, mlBrainEffortSel.value, true);
  mlSaveParams({ account: p.account || null, model: p.model || null, provider: p.account ? mlProviderOf(p.account) : null });
};
mlBrainEffortSel.onchange = () => mlSaveParams({ effort: mlBrainEffortSel.value || null });

function mlNumberField(key, title, hint, min, max, scale = 1) {
  const input = el("input", { type: "number", required: true, min: String(min), max: String(max), step: String(1 / scale), ariaLabel: title });
  const error = el("span", { id: "ml-error-" + key, role: "alert", className: "ml-validation" });
  const description = el("small", { id: "ml-hint-" + key, textContent: hint });
  input.setAttribute("aria-describedby", description.id + " " + error.id);
  input.oninput = () => { input.dataset.editing = "true"; };
  input.onchange = () => {
    const value = input.valueAsNumber;
    const valid = Number.isFinite(value) && input.validity.valid;
    input.setAttribute("aria-invalid", String(!valid));
    error.textContent = valid ? "" : `Enter a value from ${min} to ${max}.`;
    if (valid) {
      delete input.dataset.editing;
      mlSaveParams({ [key]: Math.round(value * scale) });
    }
  };
  return { node: el("label", { className: "ml-field" }, el("span", { textContent: title }), input, description, error), input };
}
const mlRoundsField = mlNumberField("maxRoundsPerCard", "Retries on the same obstacle", "Default 5. Set 0 for unlimited retries.", 0, 50);
const mlDelayField = mlNumberField("debounceMs", "Wait after a turn (seconds)", "Default 4 seconds. Gives the final reply time to arrive.", 0.5, 60, 1000);
const mlTestsField = mlNumberField("deferredTestThreshold", "Verification gaps before reminder", "Default 5 cards. One reminder per batch of outstanding checks.", 1, 50);
const mlFinishField = mlNumberField("finishLatencyWarnMs", "Warn after no Finish progress (seconds)", "Default 120 seconds per stage.", 15, 600, 1000);

/** An on/off switch tile in place of a checkbox. */
function mlSwitch(key, title, hint) {
  const knob = el("span", { className: "ml-sw-track" }, el("span", { className: "ml-sw-knob" }));
  const btn = el("button", { type: "button", className: "ml-switch", role: "switch", title: hint },
    knob, el("span", { className: "ml-sw-text" }, el("strong", { textContent: title }), el("span", { textContent: hint })));
  const set = (on) => { btn.setAttribute("aria-checked", on ? "true" : "false"); btn.classList.toggle("on", !!on); };
  btn.onclick = () => {
    const on = btn.getAttribute("aria-checked") !== "true";
    set(on);
    mlSaveParams({ [key]: on });
  };
  set(false);
  return { node: btn, set, get: () => btn.getAttribute("aria-checked") === "true" };
}
const mlQuestionsSw = mlSwitch("answerClosingQuestions", "Answer routine closing questions", "Answer yes when the agent offers to do work already requested. Explicit approvals stay with you.");
const mlContinueSw = mlSwitch("continueUnfinished", "Continue unfinished cards", "Prompt an agent to resolve its own blocker and finish the requested work.");
const mlAutoFinishSw = mlSwitch("autoFinish", "Auto-finish verified cards", "Run Finish after checking delivery. Finish can commit, merge, push and remove the worktree.");
const mlAutoAcceptSw = mlSwitch("autoAcceptDiffs", "Accept pending Antigravity edits", "Apply a worker’s pending changes in the Antigravity panel.");
const mlAllowDiscardSw = mlSwitch("allowDiscard", "Allow discard", "Let Meta Lord request your confirmation to discard a card’s worktree and branch.");
const mlIncludeGovernedSw = mlSwitch("includeGoverned", "Include governed runs", "Include cards managed by an approved plan.");
const mlCouncilSw = mlSwitch("councilEnabled", "Allow Council consultations", "Turn off to block Council calls and keep your selected seats.");
const mlDirectivesBox = el("textarea", { rows: 3, maxLength: 8000, placeholder: "Standing instructions for Meta Lord…", ariaLabel: "Standing directives" });
mlDirectivesBox.oninput = () => { mlDirectivesBox.dataset.editing = "true"; };
mlDirectivesBox.onchange = () => { delete mlDirectivesBox.dataset.editing; mlSaveParams({ directives: mlDirectivesBox.value }); };

// Council
let mlCouncilDraft = [];
let mlParamsHydratedSig = "";
const mlCouncilTable = el("div", { className: "ml-table", role: "img" });
const mlCouncilCount = el("span", { className: "ml-report-meta" });
const mlCouncilRows = el("div", { className: "ml-seats" });

function mlRenderCouncilTable() {
  const n = mlCouncilDraft.length;
  const unavailable = state.metaLord?.councilRouteUnavailable || {};
  const supported = mlCouncilDraft.filter(m => !unavailable[m.provider || mlProviderOf(m.account)]).length;
  mlCouncilCount.textContent = supported === n ? `${n} of ${ML_MAX_SEATS} seats` :
    `${supported} of ${n} seats have tool-free access${supported <= n / 2 ? " · majority unavailable" : ""}`;
  mlCouncilTable.setAttribute("aria-label", `Council of ${n}: ${mlCouncilDraft.map((m) => mlChar(m.character)?.[1] || "Unnamed").join(", ")}`);
  const seats = mlCouncilDraft.map((m, i) => {
    const c = mlChar(m.character) || [m.character || "", "Unnamed", m.role || "judge", "#888"];
    const angle = (-90 + (360 / Math.max(n, 1)) * i) * Math.PI / 180;
    const role = ML_ROLES.find(([k]) => k === m.role)?.[1] || "";
    const seat = el("div", { className: "ml-seat-token", title: `${c[1]} — ${role}\n${m.account ? m.account + " · " : ""}${m.model}${m.effort ? " · " + m.effort : ""}` },
      el("span", { className: "ml-seat-disc", textContent: mlInitials(c[1]) }),
      el("span", { className: "ml-seat-name", textContent: c[1].replace(/ the .*/, "") }));
    seat.style.left = `${50 + 38 * Math.cos(angle)}%`;
    seat.style.top = `${50 + 36 * Math.sin(angle)}%`;
    seat.style.setProperty("--seat", c[3]);
    return seat;
  });
  mlCouncilTable.replaceChildren(
    el("div", { className: "ml-table-top" }, el("strong", { textContent: String(n) }), el("span", { textContent: "at council" })),
    ...seats);
}

function mlRenderCouncilDraft() {
  mlRenderCouncilTable();
  mlCouncilRows.replaceChildren(...mlCouncilDraft.map((m, idx) => {
    const taken = new Set(mlCouncilDraft.filter((_, j) => j !== idx).map((x) => x.character));
    const charSel = el("select", { ariaLabel: `Seat ${idx + 1} character` },
      ...ML_CHARACTERS.map(([k, name]) => el("option", { value: k, textContent: name, disabled: taken.has(k) })));
    charSel.value = m.character || "";
    charSel.onchange = () => { m.character = charSel.value; m.role = mlChar(m.character)?.[2] || m.role; mlRenderCouncilDraft(); mlSaveCouncil(); };
    const roleSel = el("select", { ariaLabel: `Seat ${idx + 1} charge` }, ...ML_ROLES.map(([k, l]) => el("option", { value: k, textContent: l })));
    roleSel.value = m.role || mlChar(m.character)?.[2] || "judge";
    roleSel.onchange = () => { m.role = roleSel.value; mlRenderCouncilTable(); mlSaveCouncil(); };
    const modelSel = el("select", { ariaLabel: `Seat ${idx + 1} provider and model` });
    const availability = el("span", { className: "ml-report-meta" });
    const showAvailability = () => {
      const reason = state.metaLord?.councilRouteUnavailable?.[m.provider || mlProviderOf(m.account)];
      availability.textContent = reason ? `Unavailable · ${reason}` : "";
      availability.hidden = !reason;
    };
    showAvailability();
    const effortSel = el("select", { ariaLabel: `Seat ${idx + 1} effort` });
    mlFillModelSelect(modelSel, m, "", true);
    mlFillEffortSelect(effortSel, m.account, m.model, m.effort, false);
    modelSel.onchange = () => {
      const p = mlPickParse(modelSel.value);
      m.account = p.account; m.model = p.model || "opus";
      m.provider = p.account ? mlProviderOf(p.account) : undefined;
      if (!m.account) delete m.account;
      if (!m.provider) delete m.provider;
      mlFillEffortSelect(effortSel, m.account, m.model, m.effort, false);
      m.effort = effortSel.value;
      showAvailability();
      mlRenderCouncilTable();
      mlSaveCouncil();
    };
    effortSel.onchange = () => { m.effort = effortSel.value; mlRenderCouncilTable(); mlSaveCouncil(); };
    const c = mlChar(m.character);
    const disc = el("span", { className: "ml-seat-disc", textContent: mlInitials(c?.[1] || "?") });
    disc.style.setProperty("--seat", c?.[3] || "#888");
    const removeBtn = dress(button("Remove", () => { if (mlCouncilDraft.length <= 1) return; mlCouncilDraft.splice(idx, 1); mlRenderCouncilDraft(); mlSaveCouncil(); }, `Remove ${c?.[1] || "this member"} from the council`), "b-ghost", "x");
    removeBtn.disabled = mlCouncilDraft.length <= 1;
    return el("div", { className: "ml-seat-row" }, disc, charSel, roleSel, modelSel, effortSel, removeBtn, availability);
  }));
  mlAddCouncilBtn.disabled = mlCouncilDraft.length >= ML_MAX_SEATS;
}

const mlAddCouncilBtn = dress(button("Add a seat", () => {
  if (mlCouncilDraft.length >= ML_MAX_SEATS) return;
  const taken = new Set(mlCouncilDraft.map((m) => m.character));
  const next = ML_CHARACTERS.find(([k]) => !taken.has(k)) || ML_CHARACTERS[0];
  mlCouncilDraft.push({ model: "opus", effort: "high", character: next[0], role: next[2] });
  mlRenderCouncilDraft();
  mlSaveCouncil();
}), "b-sec");
const mlResetCouncilBtn = dress(button("Default council", () => {
  mlCouncilDraft = ML_DEFAULT_COUNCIL.map((m) => ({ ...m }));
  mlRenderCouncilDraft();
  mlSaveCouncil();
}, "Gandalf the Wise, Elrond, Aragorn and Boromir"), "b-ghost");

// Presets (the user, 8 December 2026): one click fills the council and saves. Fast: the four default seats on Opus at low effort (never
// Sonnet). Deep: Fable, Astra, Neon and Sol at high effort; Deep + Ent adds Treebeard on Carbon. Each runs on the first signed-in
// account of its provider; a model with no account or not listed falls back to Fable.
function mlPresetMember(provider, pattern) {
  const account = provider === "claude" ? undefined : (state.accounts || []).find((a) => mlProviderOf(a) === provider);
  if (provider !== "claude" && !account) return { model: "fable" };
  let list = [];
  try { list = pickModels(provider, account) || []; } catch { list = []; }
  const model = list.map(([v]) => v).filter((id) => !/^gemini-pro-orchestrator/i.test(id)).find((id) => pattern.test(id));
  if (!model) return { model: "fable" };
  return { ...(account ? { account, provider } : {}), model };
}
function mlApplyPreset(kind) {
  const seats = [...ML_DEFAULT_COUNCIL.map((m) => m.character), ...(kind === "ent" ? ["treebeard"] : [])];
  const deep = [
    mlPresetMember("claude", /^fable$/i),
    mlPresetMember("codex", /astra/i),
    mlPresetMember("antigravity", /neon/i),
    mlPresetMember("codex", /sol/i),
    mlPresetMember("antigravity", /carbon/i),
  ];
  mlCouncilDraft = seats.map((character, i) => ({
    ...(kind === "fast" ? { model: "opus" } : deep[i]),
    effort: kind === "fast" ? "low" : "high",
    character,
    role: mlChar(character)?.[2] || "judge",
  }));
  mlRenderCouncilDraft();
  mlSaveCouncil();
  if (kind !== "fast") {
    const intended = ["Fable", "Astra", "Neon", "Sol", "Carbon"];
    const fallbacks = mlCouncilDraft.flatMap((m, i) => m.model === "fable" && i > 0 ? [intended[i]] : []);
    if (fallbacks.length) mlPresetNotice.textContent = `Using Fable for unavailable models: ${fallbacks.join(", ")}.`;
  }
}
const mlFastPresetBtn = dress(button("Fast", () => mlApplyPreset("fast"), "Four seats on Opus at low effort"), "b-ghost");
const mlDeepPresetBtn = dress(button("Deep", () => mlApplyPreset("deep"), "Fable, Astra, Neon and Sol at high effort"), "b-ghost");
const mlDeepEntPresetBtn = dress(button("Deep + Ent", () => mlApplyPreset("ent"), "Deep, plus Treebeard the Ent on Carbon"), "b-ghost");

const mlSaveNotice = el("span", { role: "status", className: "ml-report-meta", textContent: "Changes save to this workspace." });
const mlPresetNotice = el("span", { role: "status", className: "ml-report-meta" });
const mlPendingSaves = new Map();
const mlLatestSaveForKey = new Map();
const mlSaveErrors = new Map();

function mlSaveParams(patch) {
  const requestId = crypto.randomUUID();
  mlPendingSaves.set(requestId, patch);
  for (const key of Object.keys(patch)) {
    mlLatestSaveForKey.set(key, requestId);
    mlSaveErrors.delete(key);
  }
  mlSaveNotice.textContent = "Saving…";
  send("metaLordConfig", { requestId, patch });
}

function mlSaveCouncil() {
  mlPresetNotice.textContent = "";
  mlSaveParams({ council: mlCouncilDraft.map((m) => ({ ...m })) });
}

function mlConfigSaved(result) {
  const patch = mlPendingSaves.get(result.requestId);
  if (!patch) return;
  mlPendingSaves.delete(result.requestId);
  const cfg = { ...mlData().config };
  const keys = Object.keys(patch).filter((k) => mlLatestSaveForKey.get(k) === result.requestId);
  for (const key of keys) {
    mlLatestSaveForKey.delete(key);
    if (result.error) mlSaveErrors.set(key, result.error);
    if (result.config) cfg[key] = result.config[key];
  }
  if (state.metaLord) state.metaLord.config = cfg;
  mlSyncParamsPane(cfg, keys);
  const errors = [...new Set(mlSaveErrors.values())];
  mlSaveNotice.textContent = errors.length ? `Could not save settings. ${errors.join(" ")}`
    : mlPendingSaves.size ? "Saving…" : "Saved to this workspace.";
}

const mlLookSettingsBtn = dress(button("UI look in Settings", () => send("openSettings", { topic: "metaLord" })), "b-ghost");

const mlParamsPane = el("div", { className: "ml-pane ml-params" },
  el("div", { className: "ml-section" },
    el("strong", { textContent: "Workspace behavior" }),
    mlQuestionsSw.node, mlContinueSw.node, mlAutoFinishSw.node),
  el("div", { className: "ml-section" },
    el("strong", { textContent: "Permissions" }),
    el("div", { className: "ml-switches" }, mlAutoAcceptSw.node, mlAllowDiscardSw.node, mlIncludeGovernedSw.node)),
  el("label", { className: "ml-field" }, el("span", { textContent: "Standing directives" }), mlDirectivesBox),
  el("details", { className: "ml-advanced" },
    el("summary", { textContent: "Advanced settings" }),
    el("div", { className: "ml-section" }, el("strong", { textContent: "Supervisor model" }), mlSettingsSupervisor,
    el("span", { className: "ml-report-meta", textContent: "Changing the active supervisor’s account, model or effort restarts its session." }),
    el("div", { className: "ml-brain" },
      el("label", { className: "ml-field" }, el("span", { textContent: "Provider / model" }), mlBrainModelSel),
      el("label", { className: "ml-field" }, el("span", { textContent: "Effort" }), mlBrainEffortSel))),
  el("div", { className: "ml-section" },
    el("div", { className: "ml-row" }, el("strong", { textContent: "Council of Elrond (hidden from workers)" }), mlCouncilCount),
    mlCouncilSw.node,
    el("span", { className: "ml-report-meta", textContent: "Boards without saved seats use Gandalf, Elrond, Aragorn and Boromir." }),
    mlCouncilTable,
    mlCouncilRows,
    el("div", { className: "ml-chips" }, mlAddCouncilBtn, mlResetCouncilBtn, el("span", { className: "ml-report-meta", textContent: "Presets:" }), mlFastPresetBtn, mlDeepPresetBtn, mlDeepEntPresetBtn), mlPresetNotice),
  el("div", { className: "ml-params-grid" },
    mlRoundsField.node, mlDelayField.node, mlTestsField.node, mlFinishField.node)),
  el("div", { className: "ml-row" }, mlSaveNotice, mlLookSettingsBtn));

// ---- Look 3 (default): Watchtower Crown Bar + Bring Forward Modal ----
const mlCrownToggle = el("button", { type: "button", className: "ml-toggle", onclick: mlToggleEnabled },
  el("span", { className: "ml-dot" }), el("span", { textContent: "Off" }));
const mlCrownBadge = el("span", { className: "ml-badge" });
const mlCrownSub = el("div", { className: "ml-crown-sub" });
const mlCrownRestartBtn = dress(button("Restart brain", () => send("metaLordRestart"), "Restart Meta Lord's background session"), "b-sec");
const mlCrownBar = el("section", { className: "ml-crown", ariaLabel: "Meta Lord Watchtower", hidden: true },
  el("div", { className: "ml-crown-left" },
    mlCrownToggle,
    el("div", { className: "ml-crown-info" },
      el("div", { className: "ml-crown-head" }, el("span", { className: "ml-crown-title", textContent: "Meta Lord" }), mlCrownBadge),
      mlCrownSub)),
  el("div", { className: "ml-crown-acts" },
    mlCrownRestartBtn,
    dress(button("Report", () => mlOpenPanel("report")), "b-sec"),
    dress(button("Meta Lord settings", () => mlOpenPanel("params")), "b-sec"),
    dress(button("Bring forward", () => mlOpenPanel("chat")), "b-pri")));

const mlShade = el("div", { className: "ml-shade", hidden: true, onclick: mlClosePanel });
const mlModalBody = attrs(el("div", { className: "ml-body" }), { "data-scroll": "ml-modal" });
const mlModalBadge = el("span", { className: "ml-badge" });
const mlModalToggle = el("button", { type: "button", className: "ml-toggle", onclick: mlToggleEnabled },
  el("span", { className: "ml-dot" }), el("span", { textContent: "Off" }));
const mlModalTabs = el("div", { className: "ml-tabs" });
const mlModal = attrs(el("div", { className: "ml-modal", role: "dialog", ariaLabel: "Meta Lord", ariaModal: "true", hidden: true },
  el("div", { className: "ml-head" },
    el("div", { className: "ml-head-left" }, el("strong", { textContent: "Meta Lord" }), mlModalBadge, mlModalToggle),
    el("div", { className: "ml-head-right" }, dress(button("Close", mlClosePanel), "b-ghost", "x"))),
  mlModalTabs,
  mlModalBody), { "data-scroll": "ml-modal-wrap" });

// ---- Look 1: Top-Bar Split Pill + Right Slide-Over Drawer ----
const mlPillDot = el("span", { className: "ml-dot" });
const mlPillSwText = el("span", { textContent: "Off" });
const mlPillCount = el("span", { className: "ml-pill-n" });
const mlTopPill = el("div", { className: "ml-pill", hidden: true },
  el("button", { type: "button", className: "ml-pill-sw", title: "Toggle Meta Lord On/Off", onclick: mlToggleEnabled }, mlPillDot, mlPillSwText),
  el("button", { type: "button", className: "ml-pill-open", onclick: () => setUi({ metaLordOpen: !boardUi.metaLordOpen }) },
    el("span", { textContent: "Meta Lord" }), mlPillCount),
  el("button", { type: "button", className: "ml-pill-open", ariaLabel: "Meta Lord settings", title: "Meta Lord settings", onclick: () => mlOpenPanel("params") }, icon("gear")));

const mlDrawerBody = attrs(el("div", { className: "ml-body" }), { "data-scroll": "ml-drawer" });
const mlDrawerBadge = el("span", { className: "ml-badge" });
const mlDrawerToggle = el("button", { type: "button", className: "ml-toggle", onclick: mlToggleEnabled },
  el("span", { className: "ml-dot" }), el("span", { textContent: "Off" }));
const mlDrawerTabs = el("div", { className: "ml-tabs" });
const mlDrawer = el("aside", { className: "ml-drawer", role: "dialog", ariaLabel: "Meta Lord", hidden: true },
  el("div", { className: "ml-head" },
    el("div", { className: "ml-head-left" }, el("strong", { textContent: "Meta Lord" }), mlDrawerBadge, mlDrawerToggle),
    el("div", { className: "ml-head-right" }, dress(button("Close", mlClosePanel), "b-ghost", "x"))),
  mlDrawerTabs,
  mlDrawerBody);

// ---- Look 2: Persistent Bottom Command Dock ----
const mlDockToggle = el("button", { type: "button", className: "ml-toggle", onclick: mlToggleEnabled },
  el("span", { className: "ml-dot" }), el("span", { textContent: "Off" }));
const mlDockBadge = el("span", { className: "ml-badge" });
const mlDockLatest = el("span", { className: "ml-dock-latest" });
const mlDockExpandBtn = dress(button("Bring forward", () => setUi({ metaLordDockOpen: !boardUi.metaLordDockOpen })), "b-sec");
const mlDockLeftCol = attrs(el("div", { className: "ml-dock-col" }), { "data-scroll": "ml-dock-left" });
const mlDockRightTabs = el("div", { className: "ml-tabs" });
const mlDockRightHost = el("div", { className: "ml-pane" });
const mlDockRightCol = attrs(el("div", { className: "ml-dock-col" }, mlDockRightTabs, mlDockRightHost), { "data-scroll": "ml-dock-right" });
const mlDockBody = el("div", { className: "ml-dock-body", hidden: true }, mlDockLeftCol, mlDockRightCol);
const mlDock = el("section", { className: "ml-dock", ariaLabel: "Meta Lord Command Dock", hidden: true },
  el("div", { className: "ml-dock-bar" },
    el("div", { className: "ml-dock-left" }, mlDockToggle, el("strong", { textContent: "Meta Lord" }), mlDockBadge, mlDockLatest),
    el("div", { className: "ml-dock-acts" },
      dress(button("Meta Lord settings", () => mlOpenPanel("params")), "b-ghost"),
      mlDockExpandBtn)),
  mlDockBody);

const ML_TAB_DEFS = [["chat", "Chat"], ["report", "Report & Elrond"], ["params", "Settings"]];
function mlSyncTabs(container, activeTab, defs = ML_TAB_DEFS) {
  const key = defs.map(([id, label]) => `${id}\0${label}`).join("\n");
  if (container._tabKey !== key) {
    container._tabKey = key;
    container.replaceChildren(...defs.map(([id, label]) => el("button", {
      type: "button",
      className: `ml-tab${activeTab === id ? " on" : ""}`,
      textContent: label,
      onclick: () => setUi({ metaLordTab: id }),
    })));
    return;
  }
  const kids = container.children;
  for (let i = 0; i < defs.length; i++) {
    const btn = kids[i];
    if (btn) btn.className = `ml-tab${activeTab === defs[i][0] ? " on" : ""}`;
  }
}

function mlPaintToggleBtn(btn, enabled, paused) {
  btn.classList.toggle("on", enabled);
  const dot = btn.querySelector(".ml-dot");
  if (dot) dot.className = `ml-dot${enabled ? (paused ? " paused" : " on") : ""}`;
  const lbl = btn.lastElementChild;
  if (lbl) lbl.textContent = enabled ? "On" : "Off";
}

function mlPaintBadge(node, meta) {
  node.className = `ml-badge${meta.cls ? " " + meta.cls : ""}`;
  node.replaceChildren(el("span", { className: `ml-dot${meta.cls ? " " + meta.cls : ""}` }), el("span", { textContent: meta.text }));
}

let mlModelsSig = "";
function mlSyncParamsPane(saved, reset = []) {
  const cfg = { ...saved };
  for (const [key, requestId] of mlLatestSaveForKey) cfg[key] = mlPendingSaves.get(requestId)[key];
  const modelsSig = JSON.stringify([state.accounts, state.claudeModels, state.codex?.models, state.grokModels, state.antigravityModels]);
  const sig = JSON.stringify(cfg || {});
  if (!reset.length && sig === mlParamsHydratedSig && modelsSig === mlModelsSig) return;
  const previous = mlParamsHydratedSig && JSON.parse(mlParamsHydratedSig);
  const modelsChanged = modelsSig !== mlModelsSig || !previous;
  mlParamsHydratedSig = sig;
  mlModelsSig = modelsSig;
  if (modelsChanged || ["account", "model", "effort"].some((key) => reset.includes(key) || previous[key] !== cfg[key])) {
    const brain = { account: cfg.account || undefined, model: cfg.model || undefined };
    mlFillModelSelect(mlBrainModelSel, brain, "Account default model");
    mlFillEffortSelect(mlBrainEffortSel, brain.account, brain.model, cfg.effort || "", true);
  }
  for (const [field, key, fallback, scale] of [
    [mlRoundsField, "maxRoundsPerCard", 5, 1], [mlDelayField, "debounceMs", 4000, 1000],
    [mlTestsField, "deferredTestThreshold", 5, 1], [mlFinishField, "finishLatencyWarnMs", 120000, 1000],
  ]) {
    if (!field.input.dataset.editing && (reset.includes(key) || !previous || cfg[key] !== previous[key])) {
      field.input.value = String((cfg[key] ?? fallback) / scale);
      field.input.removeAttribute("aria-invalid");
      field.node.querySelector(".ml-validation").textContent = "";
    }
  }
  mlQuestionsSw.set(cfg.answerClosingQuestions !== false);
  mlContinueSw.set(cfg.continueUnfinished !== false);
  mlAutoAcceptSw.set(cfg.autoAcceptDiffs !== false);
  mlAutoFinishSw.set(cfg.autoFinish !== false);
  mlAllowDiscardSw.set(!!cfg.allowDiscard);
  mlIncludeGovernedSw.set(!!cfg.includeGoverned);
  mlCouncilSw.set(cfg.councilEnabled !== false);
  if (!mlDirectivesBox.dataset.editing && (reset.includes("directives") || !previous || cfg.directives !== previous.directives)) mlDirectivesBox.value = cfg.directives || "";
  const council = Array.isArray(cfg.council) && cfg.council.length ? cfg.council : ML_DEFAULT_COUNCIL;
  if (modelsChanged || JSON.stringify(council) !== JSON.stringify(mlCouncilDraft)) {
    mlCouncilDraft = council.map((m) => ({ ...m }));
    mlRenderCouncilDraft();
  }
}

let mlLastE2eSig = "";
function mlSyncE2eBanner(dt) {
  const count = Number(dt?.count) || 0;
  const threshold = Number(dt?.threshold) || 5;
  const entries = Array.isArray(dt?.entries) ? dt.entries : [];
  const sig = JSON.stringify([count, threshold, entries]);
  if (sig === mlLastE2eSig) return;
  mlLastE2eSig = sig;
  mlE2eBanner.hidden = count === 0;
  if (!count) return;
  const due = count >= threshold;
  mlE2eBanner.classList.toggle("ml-e2e-due", due);
  mlE2eTitle.textContent = `Verification gaps · ${count} (reminder at ${threshold})`;
  mlE2eStartBtn.hidden = false;
  mlE2eList.replaceChildren(...entries.slice().reverse().map((e) =>
    el("div", { className: "ml-e2e-item", textContent: `${e.cardTitle || e.cardId} · ${e.reason}` }),
  ));
}

function mlReportKind(entry) {
  // Older logs counted a timer warning as an error even when Finish subsequently succeeded.
  return entry.kind === "error" && /^Finish slow \(/.test(entry.summary) ? "progress" : entry.kind;
}
function mlWhy(entry) {
  const e = entry.elrond;
  if (e?.decision) {
    return e.summary || `Council voted ${e.decision}`;
  }
  return entry.reason || "";
}
// the user, 8 December 2026: filter chips over the report (All, Nudges, Parked, Council, Errors); a click on an entry's title opens its card.
const ML_REPORT_FILTERS = [["", "All"], ["question", "Closing questions"], ["nudge", "Nudges"], ["park", "Parked"], ["elrond", "Council"], ["error", "Errors"]];
let mlReportFilter = "";
let mlLastReportLog = [];
const mlReportFilterRow = el("div", { className: "ml-report-filters" });
function mlDrawReportFilters() {
  mlReportFilterRow.replaceChildren(...ML_REPORT_FILTERS.map(([k, label]) => {
    const b = dress(button(label, () => { mlReportFilter = k; mlLastReportSig = ""; mlSyncReportPane(mlLastReportLog); }), k === mlReportFilter ? "b-sec" : "b-ghost");
    b.setAttribute("aria-pressed", String(k === mlReportFilter));
    return b;
  }));
}
mlReportPane.insertBefore(mlReportFilterRow, mlReportList);
let mlLastReportSig = "";
function mlSyncReportPane(log) {
  const sig = mlReportFilter + JSON.stringify(log || []);
  if (sig === mlLastReportSig) return;
  mlLastReportSig = sig;
  mlLastReportLog = log || [];
  mlDrawReportFilters();
  const shown = mlLastReportLog.filter((e) => !mlReportFilter || mlReportKind(e) === mlReportFilter
    || (mlReportFilter === "elrond" && e.elrond) || (mlReportFilter === "question" && e.question));
  mlReportEmpty.hidden = !!shown.length;
  mlReportEmpty.textContent = mlReportFilter ? "No matching actions in the recent report." : "No Meta Lord actions recorded yet.";
  const expanded = new Set([...mlReportList.querySelectorAll("details[open]")].map((row) => row.dataset.entry));
  mlReportList.replaceChildren(...shown.map((entry) => {
    const council = entry.elrond;
    const votes = council?.votes || [];
    const when = entry.at ? stamp(entry.at) : "";
    const why = mlWhy(entry);
    const evidence = [];
    if (entry.detail) evidence.push(el("div", { className: "ml-report-detail", textContent: entry.detail }));
    if (council) {
      evidence.push(el("div", { textContent: council.summary }));
      if (council.draft) evidence.push(el("div", { className: "ml-report-detail", textContent: `Proposed follow-up · ${council.draft}` }));
      if (council.refinedPrompt && council.refinedPrompt !== council.draft) evidence.push(el("div", { className: "ml-report-detail", textContent: `Council follow-up · ${council.refinedPrompt}` }));
      for (const vote of votes) evidence.push(el("div", { className: "ml-vote", textContent: [
        vote.member, vote.actualModel, vote.fallbackNote, vote.verdict, vote.reasoning,
        vote.refinedPrompt ? `Seat suggestion · ${vote.refinedPrompt}` : "",
      ].filter(Boolean).join(" · ") }));
      if (council.failedSeats?.length) evidence.push(el("div", { textContent: `Failed seats · ${council.failedSeats.join(", ")}` }));
      if (Number.isFinite(council.costUsd)) evidence.push(el("div", { textContent: `Council cost · US$${council.costUsd.toFixed(4)}` }));
    }
    const key = [entry.cardId, entry.at, entry.summary].join("|");
    const more = evidence.length ? el("details", { open: expanded.has(key) }, el("summary", { textContent: "Decision details" }), ...evidence) : null;
    if (more) more.dataset.entry = key;
    return el("div", { className: "ml-report-item" },
      el("div", { className: "ml-report-head" },
        el("button", { type: "button", className: "ml-report-open", title: "Open this card", onclick: () => { mlClosePanel(); openCard(entry.cardId, { focus: true }); } },
          el("strong", { textContent: entry.cardTitle || entry.cardId })),
        el("span", { className: "ml-report-meta", textContent: `${when}${entry.round != null ? ` · R${entry.round}` : ""} · ${mlReportKind(entry)}` })),
      entry.question || council?.question ? el("div", { className: "ml-report-why", textContent: entry.question || council.question }) : null,
      el("div", { textContent: [ML_COVERAGE_LABEL[entry.parkReason], entry.summary].filter(Boolean).join(" · ") }),
      why ? el("div", { className: "ml-report-why", textContent: why }) : null, more);
  }));
}

function mlSyncReportMetrics(m) {
  mlMetricsPanel.hidden = !m?.entries;
  if (!m?.entries) return;
  mlMetricTitle.textContent = `Recorded outcomes · last ${m.entries} log entries`;
  mlMetricText.textContent = [
    `${m.closingQuestionsAnswered} closing questions answered`, `${m.acknowledged} worker acknowledgements`,
    `${m.duplicatesSuppressed} duplicates suppressed`, `${m.ready} ready for review`,
    `${m.needsHuman} need your decision`, `${m.providerBlocked} provider blocked`,
    `${m.councils} councils${m.councilSeatsRequested != null ? ` (${m.councilSeatsRequested} seats requested)` : ""}`,
    m.finishedCards ? `${m.finishedCards} cards finished in this window · ${m.finishedCardsOpenNow} currently open` : "",
    m.finishedCards && m.councilSeatsForFinishedCards != null ? `${m.councilSeatsForFinishedCards} council seats requested for those finished cards` : "",
    m.medianQuestionToResumeMs != null ? `${Math.round(m.medianQuestionToResumeMs / 1000)}s median from question to resumed work` : "",
    "Older entries may lack delivery and decision details.",
  ].filter(Boolean).join(" · ");
}

let mlAttentionSig = "";
function mlSyncAttention(d) {
  const coverage = d.cardCoverage || {};
  const rows = Object.entries(coverage).filter(([, mode]) =>
    ["needs-human", "provider-blocked", "retry-limit", "delivery-failed", "provider-prompt", "reopened"].includes(mode))
    .map(([id, mode]) => {
      const task = renderTasksById.get(id);
      const canResume = mode === "reopened" && task && !task.resuming
        && (task.providerPanel || task.cardTerminalStarted || (task.sessionId && !isAcpTask(task)));
      return { id, mode, title: task?.title || id, canResume: !!canResume };
    });
  if (d.config?.enabled && !d.config.paused) {
    for (const t of state.tasks || []) {
      if (t.metaLord || t.metaLordMuted || t.cancelled || coverage[t.id] || quietMinutes(t) < QUIET_LATE) continue;
      rows.push({ id: t.id, mode: "stale-running", title: t.title, lastActivity: t.lastEventAt });
    }
  }
  const sig = JSON.stringify(rows);
  if (sig !== mlAttentionSig) {
    mlAttentionSig = sig;
    mlAttentionPanel.hidden = !rows.length;
    mlAttentionTitle.textContent = `Cards needing attention (${rows.length})`;
    mlAttentionList.replaceChildren(...rows.map(({ id, mode, title, lastActivity, canResume }) =>
      el("div", { className: "ml-row" },
        button([title, ML_COVERAGE_LABEL[mode], lastActivity ? stamp(lastActivity) : ""].filter(Boolean).join(" · "),
          () => { mlClosePanel(); openCard(id, { focus: true }); }, "Open this card"),
        canResume ? button("Resume", () => { mlClosePanel(); openCard(id); send("resume", { id }); }, "Resume this reopened card") : null)));
  }
  return rows.length;
}

function mlSyncChatPane(d, chatVisible, visibleCards) {
  const cfg = d.config || {};
  mlPauseBtn.textContent = cfg.paused ? "Resume loop" : "Pause loop";
  mlPauseBtn.disabled = !cfg.enabled;
  const mlCard = d.cardId ? renderTasksById.get(d.cardId) : undefined;
  mlPopBtn.disabled = !mlCard;
  const showTerm = !!(chatVisible && mlCard && ((mlCard.cardTerminal && (mlCard.sessionId || d.live)) || (isAcpTask(mlCard) && mlCard.cardTerminalStarted)));
  mlTermHost.hidden = !showTerm;
  if (showTerm && cardTerminals) {
    const view = cardTerminals.view(mlCard);
    if (view && mlTermHost.firstChild !== view) mlTermHost.replaceChildren(view);
    if (visibleCards) visibleCards.add(mlCard.id);
    else if (typeof activeVisibleCards !== "undefined" && activeVisibleCards) activeVisibleCards.add(mlCard.id);
  }
  mlChatEmpty.hidden = showTerm;
  if (!showTerm) {
    mlChatEmpty.textContent = !cfg.enabled
      ? "Turn Meta Lord On to start monitoring cards and chat with its session."
      : mlCard?.reply
        ? `Latest reply: ${mlCard.reply}`
        : d.starting ? "Meta Lord is starting."
          : (d.online ?? d.live) ? "Meta Lord is available. Send a message or open its terminal."
            : "Meta Lord is offline. Restart it to continue monitoring.";
  }
}

function mlSyncSupervisor(d) {
  const current = d.supervisor;
  const next = d.nextSupervisor;
  const cfg = d.config || {};
  const lines = [];
  if (current?.hasSession) {
    const label = d.live ? "Active supervisor" : "Last supervisor session";
    lines.push([label, d.workspaceName, current.provider, current.account || "Account unreported",
      current.model || (current.cardModel ? `Launch model ${current.cardModel}` : "Model unreported"),
      current.effort ? `Effort ${current.effort}` : current.cardEffort ? `Configured effort ${current.cardEffort}` : "Effort unreported",
    ].filter(Boolean).join(" · "));
    if (current.fallback) lines.push(current.fallback);
  }
  if (next) {
    const model = next.model || state.defaultModels?.[next.account];
    lines.push([next.accountAvailable ? "Next start" : "Next start awaits an available account", next.provider || "Default provider", next.account || "Default account",
      model || "Account default model", next.effort ? `Effort ${next.effort}` : "Provider default effort"].join(" · "));
    if ((cfg.account && cfg.account !== next.account) || (cfg.provider && cfg.provider !== next.provider)) {
      lines.push(["Saved selection", cfg.provider, cfg.account, cfg.model, cfg.effort].filter(Boolean).join(" · "));
    }
  }
  for (const element of [mlChatSupervisor, mlSettingsSupervisor]) {
    element.hidden = lines.length === 0;
    element.textContent = lines.join("\n");
  }
}

function metaLordTopControl() { return mlTopPill; }
function metaLordCrownControl() { return mlCrownBar; }

function mountMetaLordOverlays(root) {
  if (!mlShade.parentNode || mlShade.parentNode !== root) root.append(mlShade, mlModal, mlDrawer, mlDock);
}

function metaLordPopup() {
  const look = currentMetaLordLook();
  if (look === "crown" && boardUi.metaLordOpen && !mlModal.hidden) return { el: mlModal, close: mlClosePanel };
  if (look === "drawer" && boardUi.metaLordOpen && !mlDrawer.hidden) return { el: mlDrawer, close: mlClosePanel };
  return null;
}

function syncMetaLord(visibleCards) {
  const d = mlData();
  const cfg = d.config || {};
  const look = currentMetaLordLook();
  const meta = mlStatusMeta();
  const latest = d.log?.[0];
  const dt = d.deferredTests || { count: 0, threshold: cfg.deferredTestThreshold || 5, entries: [] };
  const finCount = Array.isArray(d.activeFinishes) ? d.activeFinishes.length : 0;
  const online = d.online ?? d.live;
  const offlineBrain = !!(cfg.enabled && !online && !d.starting);
  mlRestartBtn.hidden = !offlineBrain;
  mlCrownRestartBtn.hidden = !offlineBrain;
  const baseLine = latest ? `${latest.cardTitle || latest.cardId} · ${latest.summary}` : (cfg.enabled ? meta.text : "Off");
  const summaryLine = dt.count >= dt.threshold
    ? `${dt.count} verification gaps · ${baseLine}`
    : baseLine;
  const latestLine = finCount > 0
    ? `${d.activeFinishes.map((f) => f.verb).filter((v, i, a) => a.indexOf(v) === i).join(" / ") || "Finish"} in progress (${finCount}) · ${summaryLine}`
    : summaryLine;
  const activeTab = ["chat", "report", "params"].includes(boardUi.metaLordTab) ? boardUi.metaLordTab : "chat";

  // Top-level visibility per selected look
  mlCrownBar.hidden = look !== "crown";
  mlTopPill.hidden = look !== "drawer";
  mlDock.hidden = look !== "dock";

  if (look === "dock") {
    boardRoot.dataset.mlDock = boardUi.metaLordDockOpen ? "expanded" : "collapsed";
  } else {
    delete boardRoot.dataset.mlDock;
  }

  // Paint toggles & badges across shells
  mlPaintToggleBtn(mlCrownToggle, !!cfg.enabled, !!cfg.paused);
  mlPaintBadge(mlCrownBadge, meta);
  mlCrownSub.textContent = latestLine;

  mlPillDot.className = `ml-dot${meta.cls ? " " + meta.cls : ""}`;
  mlPillSwText.textContent = cfg.enabled ? "On" : "Off";
  // the user, 8 December 2026: the pill and crown turn red while Meta Lord's latest action is an error.
  const mlErr = !!(cfg.enabled && latest && mlReportKind(latest) === "error");
  mlTopPill.classList.toggle("ml-err", mlErr);
  mlCrownBar.classList.toggle("ml-err", mlErr);
  mlTopPill.title = mlErr ? `Meta Lord's last action failed: ${latest.summary}` : "";
  const coverage = Object.values(d.cardCoverage || {});
  const reasonCounts = new Map();
  for (const reason of coverage) reasonCounts.set(reason, (reasonCounts.get(reason) || 0) + 1);
  const reasonText = [...reasonCounts].map(([reason, n]) => `${n} ${(ML_COVERAGE_LABEL[reason] || reason).toLowerCase()}`).join(" · ");
  const actionable = mlSyncAttention(d);
  mlPillCount.textContent = [meta.text, cfg.enabled && actionable ? `${actionable} need attention` : ""].filter(Boolean).join(" · ");
  if (cfg.enabled && reasonText) {
    mlPillCount.title = reasonText;
    mlCrownBadge.title = reasonText;
    mlDockBadge.title = reasonText;
  } else {
    mlPillCount.title = mlCrownBadge.title = mlDockBadge.title = "";
  }
  const coverageLine = cfg.enabled && actionable ? `${actionable} need attention · ${latestLine}` : latestLine;
  mlCrownSub.textContent = coverageLine;

  mlPaintToggleBtn(mlDockToggle, !!cfg.enabled, !!cfg.paused);
  mlPaintBadge(mlDockBadge, meta);
  mlDockLatest.textContent = coverageLine;
  mlDockExpandBtn.textContent = boardUi.metaLordDockOpen ? "Collapse" : "Bring forward";
  mlDock.classList.toggle("expanded", !!boardUi.metaLordDockOpen);
  mlDockBody.hidden = !boardUi.metaLordDockOpen;

  mlPaintToggleBtn(mlModalToggle, !!cfg.enabled, !!cfg.paused);
  mlPaintBadge(mlModalBadge, meta);
  mlPaintToggleBtn(mlDrawerToggle, !!cfg.enabled, !!cfg.paused);
  mlPaintBadge(mlDrawerBadge, meta);

  const modalOpen = look === "crown" && !!boardUi.metaLordOpen;
  const drawerOpen = look === "drawer" && !!boardUi.metaLordOpen;
  const dockExpanded = look === "dock" && !!boardUi.metaLordDockOpen;

  mlShade.hidden = !modalOpen;
  mlModal.hidden = !modalOpen;
  mlDrawer.hidden = !drawerOpen;

  const paneFor = (tab) => (tab === "report" ? mlReportPane : tab === "params" ? mlParamsPane : mlChatPane);

  if (modalOpen) {
    mlSyncTabs(mlModalTabs, activeTab);
    syncChildren(mlModalBody, [paneFor(activeTab)]);
  } else if (drawerOpen) {
    mlSyncTabs(mlDrawerTabs, activeTab);
    syncChildren(mlDrawerBody, [paneFor(activeTab)]);
  } else if (dockExpanded) {
    const rightTab = activeTab === "params" ? "params" : "report";
    mlSyncTabs(mlDockRightTabs, rightTab, ML_TAB_DEFS.slice(1));
    syncChildren(mlDockLeftCol, [mlChatPane]);
    syncChildren(mlDockRightHost, [rightTab === "params" ? mlParamsPane : mlReportPane]);
  }

  const chatVisible = (modalOpen && activeTab === "chat") || (drawerOpen && activeTab === "chat") || dockExpanded;
  mlSyncChatPane(d, chatVisible, visibleCards);
  mlSyncSupervisor(d);
  mlSyncE2eBanner(dt);
  mlSyncReportMetrics(d.metrics);
  mlSyncReportPane(d.log);
  mlSyncParamsPane(cfg);
}
