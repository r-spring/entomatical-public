// Entomatical board, Meta Lord UI: supports three selectable looks via entomatical.metaLord.look
// ("crown" default, "drawer", "dock") with shared persistent Chat, Report & Elrond, and Parameters panes.
// Loaded after shell.js and before the board looks.

function currentMetaLordLook() {
  const l = state.metaLordLook;
  return l === "drawer" || l === "dock" || l === "crown" ? l : "crown";
}

function mlData() {
  return state.metaLord || {
    config: { enabled: false, paused: false, maxRoundsPerCard: 5, debounceMs: 4000, autoAcceptDiffs: true, autoFinish: true, deferredTestThreshold: 5, finishLatencyWarnMs: 120000, allowDiscard: false, includeGoverned: false, council: [], directives: "" },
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
const mlChatInput = el("input", { type: "text", placeholder: "Question Meta Lord or give an order…", ariaLabel: "Message Meta Lord" });
const mlChatForm = el("form", {
  className: "ml-chat-form",
  onsubmit: (e) => {
    e.preventDefault();
    const text = mlChatInput.value.trim();
    if (!text) return;
    send("metaLordSend", { text });
    mlChatInput.value = "";
  },
}, mlChatInput, dress(el("button", { type: "submit", textContent: "Send" }), "b-pri"));

const mlChatPane = el("div", { className: "ml-pane" },
  el("div", { className: "ml-row" },
    el("div", { className: "ml-chips" },
      dress(button("Report status", () => send("metaLordSend", { text: "Give me a concise status report of what you have observed and done across the board." })), "b-ghost"),
      dress(button("Explain last push", () => send("metaLordSend", { text: "Explain why you pushed or parked the most recent card and any Council of Elrond reasoning." })), "b-ghost")),
    el("div", { className: "ml-chips" }, mlRestartBtn, mlPauseBtn, mlPopBtn)),
  mlTermHost,
  mlChatEmpty,
  mlChatForm);

const mlE2eTitle = el("strong");
const mlE2eList = el("div", { className: "ml-e2e-list" });
const mlE2eStartBtn = dress(button("Start E2E test", () => send("metaLordStartE2e"), "Start a full end-to-end verification card for these completed cards"), "b-pri");
const mlE2eResetBtn = dress(button("Reset test count", () => send("metaLordClearDeferredTests"), "Clear the deferred test counter"), "b-ghost");
const mlE2eBanner = el("div", { className: "ml-e2e-banner", hidden: true },
  el("div", { className: "ml-row" }, mlE2eTitle, el("div", { className: "ml-chips" }, mlE2eStartBtn, mlE2eResetBtn)),
  mlE2eList);

const mlReportList = el("div", { className: "ml-report-list" });
const mlReportEmpty = el("div", { className: "ml-empty-chat", textContent: "No Meta Lord actions recorded yet." });
const mlReportPane = el("div", { className: "ml-pane" }, mlE2eBanner, mlReportList, mlReportEmpty);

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
mlBrainModelSel.onchange = () => { const p = mlPickParse(mlBrainModelSel.value); mlFillEffortSelect(mlBrainEffortSel, p.account, p.model, mlBrainEffortSel.value, true); };

const mlMaxRoundsInput = el("input", { type: "number", min: "0", max: "50", ariaLabel: "Max rounds per card" });
const mlDebounceInput = el("input", { type: "number", min: "1", max: "60", ariaLabel: "Settle debounce seconds" });
const mlDeferredThresholdInput = el("input", { type: "number", min: "1", max: "50", ariaLabel: "Deferred test alert limit" });
const mlLatencyWarnInput = el("input", { type: "number", min: "15", max: "600", ariaLabel: "Finish latency warn (s)" });

/** An on/off switch tile in place of a checkbox. */
function mlSwitch(title, hint) {
  const knob = el("span", { className: "ml-sw-track" }, el("span", { className: "ml-sw-knob" }));
  const btn = el("button", { type: "button", className: "ml-switch", role: "switch", title: hint },
    knob, el("span", { className: "ml-sw-text" }, el("strong", { textContent: title }), el("span", { textContent: hint })));
  const set = (on) => { btn.setAttribute("aria-checked", on ? "true" : "false"); btn.classList.toggle("on", !!on); };
  btn.onclick = () => { set(btn.getAttribute("aria-checked") !== "true"); mlSaveParams(); };
  set(false);
  return { node: btn, set, get: () => btn.getAttribute("aria-checked") === "true" };
}
const mlAutoAcceptSw = mlSwitch("Auto-accept diffs", "In the Antigravity panel");
const mlAutoFinishSw = mlSwitch("Auto-finish", "Commit, merge and push when verified");
const mlAllowDiscardSw = mlSwitch("Allow discard", "May delete a card and its worktree");
const mlIncludeGovernedSw = mlSwitch("Include Governed runs", "Watch governed cards too");
const mlDirectivesBox = el("textarea", { rows: 3, placeholder: "Standing instructions for Meta Lord…", ariaLabel: "Standing directives" });

// Council
let mlCouncilDraft = [];
let mlParamsHydratedSig = "";
const mlCouncilTable = el("div", { className: "ml-table", role: "img" });
const mlCouncilCount = el("span", { className: "ml-report-meta" });
const mlCouncilRows = el("div", { className: "ml-seats" });

function mlRenderCouncilTable() {
  const n = mlCouncilDraft.length;
  mlCouncilCount.textContent = `${n} of ${ML_MAX_SEATS} seats`;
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
    charSel.onchange = () => { m.character = charSel.value; m.role = mlChar(m.character)?.[2] || m.role; mlRenderCouncilDraft(); };
    const roleSel = el("select", { ariaLabel: `Seat ${idx + 1} charge` }, ...ML_ROLES.map(([k, l]) => el("option", { value: k, textContent: l })));
    roleSel.value = m.role || mlChar(m.character)?.[2] || "judge";
    roleSel.onchange = () => { m.role = roleSel.value; mlRenderCouncilTable(); };
    const modelSel = el("select", { ariaLabel: `Seat ${idx + 1} provider and model` });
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
      mlRenderCouncilTable();
    };
    effortSel.onchange = () => { m.effort = effortSel.value; mlRenderCouncilTable(); };
    const c = mlChar(m.character);
    const disc = el("span", { className: "ml-seat-disc", textContent: mlInitials(c?.[1] || "?") });
    disc.style.setProperty("--seat", c?.[3] || "#888");
    const removeBtn = dress(button("Remove", () => { if (mlCouncilDraft.length <= 1) return; mlCouncilDraft.splice(idx, 1); mlRenderCouncilDraft(); mlSaveParams(); }, `Remove ${c?.[1] || "this member"} from the council`), "b-ghost", "x");
    removeBtn.disabled = mlCouncilDraft.length <= 1;
    return el("div", { className: "ml-seat-row" }, disc, charSel, roleSel, modelSel, effortSel, removeBtn);
  }));
  mlAddCouncilBtn.disabled = mlCouncilDraft.length >= ML_MAX_SEATS;
}

const mlAddCouncilBtn = dress(button("Add a seat", () => {
  if (mlCouncilDraft.length >= ML_MAX_SEATS) return;
  const taken = new Set(mlCouncilDraft.map((m) => m.character));
  const next = ML_CHARACTERS.find(([k]) => !taken.has(k)) || ML_CHARACTERS[0];
  mlCouncilDraft.push({ model: "opus", effort: "high", character: next[0], role: next[2] });
  mlRenderCouncilDraft();
  mlSaveParams();
}), "b-sec");
const mlResetCouncilBtn = dress(button("Default council", () => {
  mlCouncilDraft = ML_DEFAULT_COUNCIL.map((m) => ({ ...m }));
  mlRenderCouncilDraft();
  mlSaveParams();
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
  mlSaveParams();
}
const mlFastPresetBtn = dress(button("Fast", () => mlApplyPreset("fast"), "Four seats on Opus at low effort"), "b-ghost");
const mlDeepPresetBtn = dress(button("Deep", () => mlApplyPreset("deep"), "Fable, Astra, Neon and Sol at high effort"), "b-ghost");
const mlDeepEntPresetBtn = dress(button("Deep + Ent", () => mlApplyPreset("ent"), "Deep, plus Treebeard the Ent on Carbon"), "b-ghost");

// Every change saves at once (the user, 8 December 2026): menus and switches on change, numbers and directives when they are left.
function mlSaveParams() {
  const brain = mlPickParse(mlBrainModelSel.value);
  send("metaLordConfig", {
    patch: {
      account: brain.account || null,
      provider: brain.account ? mlProviderOf(brain.account) : null,
      model: brain.model || null,
      effort: mlBrainEffortSel.value || null,
      maxRoundsPerCard: Math.max(0, Math.min(50, Number(mlMaxRoundsInput.value) || 0)),
      debounceMs: Math.max(500, Math.min(60_000, (Number(mlDebounceInput.value) || 4) * 1000)),
      deferredTestThreshold: Math.max(1, Math.min(50, Number(mlDeferredThresholdInput.value) || 5)),
      finishLatencyWarnMs: Math.max(15_000, Math.min(600_000, (Number(mlLatencyWarnInput.value) || 120) * 1000)),
      autoAcceptDiffs: mlAutoAcceptSw.get(),
      autoFinish: mlAutoFinishSw.get(),
      allowDiscard: mlAllowDiscardSw.get(),
      includeGoverned: mlIncludeGovernedSw.get(),
      council: mlCouncilDraft,
      directives: mlDirectivesBox.value,
    },
  });
}

const mlLookSettingsBtn = dress(button("UI look in Settings", () => send("openSettings", { topic: "metaLord" })), "b-ghost");

const mlParamsPane = el("div", { className: "ml-pane ml-params" },
  el("div", { className: "ml-section" },
    el("strong", { textContent: "Brain" }),
    el("div", { className: "ml-brain" },
      el("label", { className: "ml-field" }, el("span", { textContent: "Provider / model" }), mlBrainModelSel),
      el("label", { className: "ml-field" }, el("span", { textContent: "Effort" }), mlBrainEffortSel))),
  el("div", { className: "ml-section" },
    el("div", { className: "ml-row" }, el("strong", { textContent: "Council of Elrond (hidden from workers)" }), mlCouncilCount),
    mlCouncilTable,
    mlCouncilRows,
    el("div", { className: "ml-chips" }, mlAddCouncilBtn, mlResetCouncilBtn, el("span", { className: "ml-report-meta", textContent: "Presets:" }), mlFastPresetBtn, mlDeepPresetBtn, mlDeepEntPresetBtn)),
  el("div", { className: "ml-switches" }, mlAutoAcceptSw.node, mlAutoFinishSw.node, mlAllowDiscardSw.node, mlIncludeGovernedSw.node),
  el("div", { className: "ml-params-grid" },
    el("label", { className: "ml-field" }, el("span", { textContent: "Max rounds per card" }), mlMaxRoundsInput),
    el("label", { className: "ml-field" }, el("span", { textContent: "Settle debounce (s)" }), mlDebounceInput),
    el("label", { className: "ml-field" }, el("span", { textContent: "Deferred test alert limit" }), mlDeferredThresholdInput),
    el("label", { className: "ml-field" }, el("span", { textContent: "Finish latency warn (s)" }), mlLatencyWarnInput)),
  el("label", { className: "ml-field" }, el("span", { textContent: "Standing directives" }), mlDirectivesBox),
  el("div", { className: "ml-row" }, el("span", { className: "ml-report-meta", textContent: "Changes save as you make them." }), mlLookSettingsBtn));
mlParamsPane.addEventListener("change", () => mlSaveParams());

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
    dress(button("Parameters", () => mlOpenPanel("params")), "b-sec"),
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
    el("span", { textContent: "Meta Lord" }), mlPillCount));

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
      dress(button("Parameters", () => setUi({ metaLordDockOpen: true, metaLordTab: "params" })), "b-ghost"),
      mlDockExpandBtn)),
  mlDockBody);

const ML_TAB_DEFS = [["chat", "Chat"], ["report", "Report & Elrond"], ["params", "Parameters"]];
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
function mlSyncParamsPane(cfg) {
  const modelsSig = JSON.stringify([state.accounts, state.claudeModels, state.codex?.models?.length, state.grokModels, state.antigravityModels]);
  const sig = JSON.stringify(cfg || {});
  if (sig === mlParamsHydratedSig && modelsSig === mlModelsSig) return;
  if (mlParamsPane.contains(document.activeElement)) return;
  if (sig === mlParamsHydratedSig) {
    // Only the model lists changed: refill the menus and keep what is picked.
    mlModelsSig = modelsSig;
    const brain = mlPickParse(mlBrainModelSel.value);
    mlFillModelSelect(mlBrainModelSel, brain, "Account default model");
    mlFillEffortSelect(mlBrainEffortSel, brain.account, brain.model, mlBrainEffortSel.value, true);
    mlRenderCouncilDraft();
    return;
  }
  mlParamsHydratedSig = sig;
  mlModelsSig = modelsSig;
  const brain = { account: cfg.account || undefined, model: cfg.model || undefined };
  mlFillModelSelect(mlBrainModelSel, brain, "Account default model");
  mlFillEffortSelect(mlBrainEffortSel, brain.account, brain.model, cfg.effort || "", true);
  mlMaxRoundsInput.value = String(cfg.maxRoundsPerCard ?? 5);
  mlDebounceInput.value = String(Math.round((cfg.debounceMs ?? 4000) / 1000));
  mlDeferredThresholdInput.value = String(cfg.deferredTestThreshold ?? 5);
  mlLatencyWarnInput.value = String(Math.round((cfg.finishLatencyWarnMs ?? 120000) / 1000));
  mlAutoAcceptSw.set(cfg.autoAcceptDiffs !== false);
  mlAutoFinishSw.set(cfg.autoFinish !== false);
  mlAllowDiscardSw.set(!!cfg.allowDiscard);
  mlIncludeGovernedSw.set(!!cfg.includeGoverned);
  mlDirectivesBox.value = cfg.directives || "";
  mlCouncilDraft = (Array.isArray(cfg.council) && cfg.council.length ? cfg.council : ML_DEFAULT_COUNCIL).map((m) => ({ ...m }));
  mlRenderCouncilDraft();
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
  mlE2eTitle.textContent = due
    ? `End-to-end test recommended (${count}/${threshold} cards skipped tests)`
    : `Deferred tests: ${count}/${threshold} before full E2E reminder`;
  mlE2eStartBtn.hidden = !due;
  mlE2eList.replaceChildren(...entries.slice(-5).reverse().map((e) =>
    el("div", { className: "ml-e2e-item", textContent: `• ${e.cardTitle || e.cardId} (${e.cardId}): ${e.reason}` }),
  ));
}

// the user, 8 December 2026: each report entry says in one line why Meta Lord acted: the council's decision and its first reason when it
// voted, else the first sentence of the entry's detail.
function mlWhy(entry) {
  const e = entry.elrond;
  if (e?.decision) {
    const reason = (e.votes || []).find((v) => v.verdict === e.decision)?.reasoning || e.summary || "";
    return `council voted ${e.decision}${reason ? ` — ${reason}` : ""}`.slice(0, 240);
  }
  const first = String(entry.detail || "").split(/(?<=[.!?])\s|\n/)[0].trim();
  return first && first !== entry.summary ? first.slice(0, 240) : "";
}
// the user, 8 December 2026: filter chips over the report (All, Nudges, Parked, Council, Errors); a click on an entry's title opens its card.
const ML_REPORT_FILTERS = [["", "All"], ["nudge", "Nudges"], ["park", "Parked"], ["elrond", "Council"], ["error", "Errors"]];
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
  const shown = mlLastReportLog.filter((e) => !mlReportFilter || e.kind === mlReportFilter || (mlReportFilter === "elrond" && e.elrond));
  mlReportEmpty.hidden = !!shown.length;
  mlReportList.replaceChildren(...shown.map((entry) => {
    const votes = entry.elrond?.votes || [];
    const when = entry.at ? stamp(entry.at) : "";
    return el("div", { className: "ml-report-item" },
      el("div", { className: "ml-report-head" },
        el("button", { type: "button", className: "ml-report-open", title: "Open this card", onclick: () => { mlClosePanel(); openCard(entry.cardId, { focus: true }); } },
          el("strong", { textContent: `${entry.cardTitle || entry.cardId} (${entry.cardId})` })),
        el("span", { className: "ml-report-meta", textContent: `${when}${entry.round != null ? ` · R${entry.round}` : ""} · ${entry.kind}` })),
      el("div", { textContent: entry.summary }),
      mlWhy(entry) ? el("div", { className: "ml-report-why", textContent: `Why: ${mlWhy(entry)}` }) : null,
      entry.detail ? el("div", { className: "ml-report-detail", textContent: entry.detail }) : null,
      votes.length ? el("div", { className: "ml-elrond" },
        el("span", { className: "ml-report-meta", textContent: "Council of Elrond (hidden from worker)" }),
        ...votes.map((v) => el("div", { className: "ml-vote", textContent: `${v.member}: ${v.verdict} — ${v.reasoning}` }))) : null);
  }));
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
        : `Meta Lord card ${d.cardId || ""} (${d.cardStatus || "starting"}) is running. Send a message below or click Pop out terminal.`;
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
  const baseLine = latest ? `${latest.cardTitle || latest.cardId}: ${latest.summary}` : (cfg.enabled ? "Monitoring workspace cards silently." : "Off — click On to start supervising cards.");
  const summaryLine = dt.count >= dt.threshold
    ? `E2E test recommended (${dt.count}/${dt.threshold}) · ${baseLine}`
    : baseLine;
  const latestLine = finCount > 0
    ? `Finishing ${finCount} card(s) · ${summaryLine}`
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
  const mlErr = !!(cfg.enabled && latest?.kind === "error");
  mlTopPill.classList.toggle("ml-err", mlErr);
  mlCrownBar.classList.toggle("ml-err", mlErr);
  mlTopPill.title = mlErr ? `Meta Lord's last action failed: ${latest.summary}` : "";
  // the user, 8 December 2026: the pill says what Meta Lord is doing without opening it: watching, parked (verified waiting on him), muted.
  const mlTasks = Array.isArray(state.tasks) ? state.tasks : [];
  const parked = mlTasks.filter((t) => t.status !== "done" && t.metaLordState?.parkedKey).length;
  const muted = mlTasks.filter((t) => t.status !== "done" && t.metaLordMuted).length;
  mlPillCount.textContent = cfg.enabled
    ? (cfg.paused ? "Paused" : [`watching ${d.watchedCount ?? 0}`, parked ? `parked ${parked}` : "", muted ? `muted ${muted}` : ""].filter(Boolean).join(" · "))
    : "Off";
  mlCrownSub.textContent = cfg.enabled && (parked || muted)
    ? `${[parked ? `${parked} parked` : "", muted ? `${muted} muted` : ""].filter(Boolean).join(", ")} · ${latestLine}`
    : latestLine;

  mlPaintToggleBtn(mlDockToggle, !!cfg.enabled, !!cfg.paused);
  mlPaintBadge(mlDockBadge, meta);
  mlDockLatest.textContent = latestLine;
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
    mlSyncTabs(mlDockRightTabs, rightTab, [["report", "Report & Elrond"], ["params", "Parameters"]]);
    syncChildren(mlDockLeftCol, [mlChatPane]);
    syncChildren(mlDockRightHost, [rightTab === "params" ? mlParamsPane : mlReportPane]);
  }

  const chatVisible = (modalOpen && activeTab === "chat") || (drawerOpen && activeTab === "chat") || dockExpanded;
  mlSyncChatPane(d, chatVisible, visibleCards);
  mlSyncE2eBanner(dt);
  mlSyncReportPane(d.log);
  mlSyncParamsPane(cfg);
}
