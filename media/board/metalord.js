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
    cardId: null, cardStatus: null, live: false, starting: false, brainLimit: false, watchedCount: 0, log: [], deferredTests: { count: 0, threshold: 5, entries: [] }, activeFinishes: [],
  };
}

function mlStatusMeta() {
  const d = mlData();
  const cfg = d.config || {};
  if (!cfg.enabled) return { cls: "", text: "Off" };
  if (cfg.paused) return { cls: "paused", text: "Paused" };
  if (d.brainLimit) return { cls: "err", text: "Brain at limit" };
  if (d.starting) return { cls: "paused", text: "Starting…" };
  if (!d.live) return { cls: "err", text: "Brain offline" };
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

// Parameters pane
const mlAcctSelect = el("select", { ariaLabel: "Brain account" });
const mlModelInput = el("input", { type: "text", placeholder: "Account default", ariaLabel: "Brain model" });
const mlEffortSelect = el("select", { ariaLabel: "Brain effort" },
  ...["", "low", "medium", "high", "xhigh", "max"].map((v) => el("option", { value: v, textContent: v || "Default" })));
const mlMaxRoundsInput = el("input", { type: "number", min: "0", max: "50", ariaLabel: "Max rounds per card" });
const mlDebounceInput = el("input", { type: "number", min: "1", max: "60", ariaLabel: "Settle debounce seconds" });
const mlDeferredThresholdInput = el("input", { type: "number", min: "1", max: "50", ariaLabel: "Deferred test alert limit" });
const mlLatencyWarnInput = el("input", { type: "number", min: "15", max: "600", ariaLabel: "Finish latency warn (s)" });
const mlAutoAcceptChk = el("input", { type: "checkbox" });
const mlAutoFinishChk = el("input", { type: "checkbox" });
const mlAllowDiscardChk = el("input", { type: "checkbox" });
const mlIncludeGovernedChk = el("input", { type: "checkbox" });
const mlDirectivesBox = el("textarea", { rows: 3, placeholder: "Standing instructions for Meta Lord…", ariaLabel: "Standing directives" });
const mlCouncilList = el("div", { className: "ml-council-box" });
const mlCouncilAcct = el("select", { ariaLabel: "Council member account" });
const mlCouncilModel = el("input", { type: "text", placeholder: "Model (e.g. sonnet, gpt-6.1-sol)", ariaLabel: "Council member model" });
const mlCouncilEffort = el("select", { ariaLabel: "Council member effort" },
  ...["high", "medium", "low", "max"].map((v) => el("option", { value: v, textContent: v })));
let mlCouncilDraft = [];
let mlParamsHydratedSig = "";

function mlRenderCouncilDraft() {
  mlCouncilList.replaceChildren(
    ...mlCouncilDraft.map((m, idx) => el("div", { className: "ml-council-row" },
      el("span", { textContent: `${m.account || m.provider || "default"} · ${m.model}${m.effort ? ` (${m.effort})` : ""}` }),
      dress(button("Remove", () => { mlCouncilDraft.splice(idx, 1); mlRenderCouncilDraft(); }), "b-ghost"))),
  );
}

const mlAddCouncilBtn = dress(button("Add member", () => {
  const model = mlCouncilModel.value.trim();
  if (!model) return;
  const account = mlCouncilAcct.value || undefined;
  const p = account ? (typeof providerOf === "function" ? providerOf(account) : undefined) : undefined;
  mlCouncilDraft.push({ ...(account ? { account } : {}), ...(p ? { provider: p } : {}), model, effort: mlCouncilEffort.value || "high" });
  mlCouncilModel.value = "";
  mlRenderCouncilDraft();
}), "b-sec");

const mlSaveParamsBtn = dress(button("Save parameters", () => {
  const account = mlAcctSelect.value || undefined;
  const provider = account && typeof providerOf === "function" ? providerOf(account) : undefined;
  send("metaLordConfig", {
    patch: {
      account: account || null,
      provider: provider || null,
      model: mlModelInput.value.trim() || null,
      effort: mlEffortSelect.value || null,
      maxRoundsPerCard: Math.max(0, Math.min(50, Number(mlMaxRoundsInput.value) || 0)),
      debounceMs: Math.max(500, Math.min(60_000, (Number(mlDebounceInput.value) || 4) * 1000)),
      deferredTestThreshold: Math.max(1, Math.min(50, Number(mlDeferredThresholdInput.value) || 5)),
      finishLatencyWarnMs: Math.max(15_000, Math.min(600_000, (Number(mlLatencyWarnInput.value) || 120) * 1000)),
      autoAcceptDiffs: mlAutoAcceptChk.checked,
      autoFinish: mlAutoFinishChk.checked,
      allowDiscard: mlAllowDiscardChk.checked,
      includeGoverned: mlIncludeGovernedChk.checked,
      council: mlCouncilDraft,
      directives: mlDirectivesBox.value,
    },
  });
}), "b-pri");

const mlLookSettingsBtn = dress(button("UI look in Settings", () => send("openSettings", { topic: "metaLord" })), "b-ghost");

const mlParamsPane = el("div", { className: "ml-pane ml-params" },
  el("div", { className: "ml-params-grid" },
    el("label", { className: "ml-field" }, el("span", { textContent: "Brain account" }), mlAcctSelect),
    el("label", { className: "ml-field" }, el("span", { textContent: "Brain model" }), mlModelInput),
    el("label", { className: "ml-field" }, el("span", { textContent: "Brain effort" }), mlEffortSelect),
    el("label", { className: "ml-field" }, el("span", { textContent: "Max rounds per card" }), mlMaxRoundsInput),
    el("label", { className: "ml-field" }, el("span", { textContent: "Settle debounce (s)" }), mlDebounceInput),
    el("label", { className: "ml-field" }, el("span", { textContent: "Deferred test alert limit" }), mlDeferredThresholdInput),
    el("label", { className: "ml-field" }, el("span", { textContent: "Finish latency warn (s)" }), mlLatencyWarnInput)),
  el("div", { className: "ml-checks" },
    el("label", { className: "ml-check" }, mlAutoAcceptChk, el("span", { textContent: "Auto-Accept diffs in Antigravity panel" })),
    el("label", { className: "ml-check" }, mlAutoFinishChk, el("span", { textContent: "Auto-Finish (commit / merge / push when verified)" })),
    el("label", { className: "ml-check" }, mlAllowDiscardChk, el("span", { textContent: "Allow Discard (delete card & worktree)" })),
    el("label", { className: "ml-check" }, mlIncludeGovernedChk, el("span", { textContent: "Include Governed runs" }))),
  el("div", { className: "ml-council-box" },
    el("strong", { textContent: "Council of Elrond (hidden from workers)" }),
    mlCouncilList,
    el("div", { className: "ml-council-add" }, mlCouncilAcct, mlCouncilModel, mlCouncilEffort, mlAddCouncilBtn)),
  el("label", { className: "ml-field" }, el("span", { textContent: "Standing directives" }), mlDirectivesBox),
  el("div", { className: "ml-row" }, mlSaveParamsBtn, mlLookSettingsBtn));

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
  container.replaceChildren(...defs.map(([id, label]) => el("button", {
    type: "button",
    className: `ml-tab${activeTab === id ? " on" : ""}`,
    textContent: label,
    onclick: () => setUi({ metaLordTab: id }),
  })));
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

function mlSyncAccountsSelects(selectedAccount) {
  const accounts = state.accounts || [];
  const list = selectedAccount && !accounts.includes(selectedAccount) ? [...accounts, selectedAccount] : accounts;
  const sig = JSON.stringify(list);
  if (mlAcctSelect.dataset.sig === sig) return;
  const prevBrain = mlAcctSelect.value;
  const prevCouncil = mlCouncilAcct.value;
  mlAcctSelect.dataset.sig = sig;
  mlAcctSelect.replaceChildren(el("option", { value: "", textContent: "Default account" }), ...list.map((a) => el("option", { value: a, textContent: a })));
  mlCouncilAcct.replaceChildren(el("option", { value: "", textContent: "Default account" }), ...list.map((a) => el("option", { value: a, textContent: a })));
  mlAcctSelect.value = [...mlAcctSelect.options].some((o) => o.value === prevBrain) ? prevBrain : (selectedAccount && [...mlAcctSelect.options].some((o) => o.value === selectedAccount) ? selectedAccount : "");
  mlCouncilAcct.value = [...mlCouncilAcct.options].some((o) => o.value === prevCouncil) ? prevCouncil : "";
}

function mlSyncParamsPane(cfg) {
  mlSyncAccountsSelects(cfg?.account || "");
  const sig = JSON.stringify(cfg || {});
  if (sig === mlParamsHydratedSig) return;
  if (mlParamsPane.contains(document.activeElement)) return;
  mlParamsHydratedSig = sig;
  mlAcctSelect.value = cfg.account || "";
  mlModelInput.value = cfg.model || "";
  mlEffortSelect.value = cfg.effort || "";
  mlMaxRoundsInput.value = String(cfg.maxRoundsPerCard ?? 5);
  mlDebounceInput.value = String(Math.round((cfg.debounceMs ?? 4000) / 1000));
  mlDeferredThresholdInput.value = String(cfg.deferredTestThreshold ?? 5);
  mlLatencyWarnInput.value = String(Math.round((cfg.finishLatencyWarnMs ?? 120000) / 1000));
  mlAutoAcceptChk.checked = cfg.autoAcceptDiffs !== false;
  mlAutoFinishChk.checked = cfg.autoFinish !== false;
  mlAllowDiscardChk.checked = !!cfg.allowDiscard;
  mlIncludeGovernedChk.checked = !!cfg.includeGoverned;
  mlDirectivesBox.value = cfg.directives || "";
  mlCouncilDraft = Array.isArray(cfg.council) ? cfg.council.map((m) => ({ ...m })) : [];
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

let mlLastReportSig = "";
function mlSyncReportPane(log) {
  const sig = JSON.stringify(log || []);
  if (sig === mlLastReportSig) return;
  mlLastReportSig = sig;
  mlReportEmpty.hidden = !!(log && log.length);
  mlReportList.replaceChildren(...(log || []).map((entry) => {
    const votes = entry.elrond?.votes || [];
    const when = entry.at ? stamp(entry.at) : "";
    return el("div", { className: "ml-report-item" },
      el("div", { className: "ml-report-head" },
        el("strong", { textContent: `${entry.cardTitle || entry.cardId} (${entry.cardId})` }),
        el("span", { className: "ml-report-meta", textContent: `${when}${entry.round != null ? ` · R${entry.round}` : ""} · ${entry.kind}` })),
      el("div", { textContent: entry.summary }),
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
  const offlineBrain = !!(cfg.enabled && !d.live && !d.starting);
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
  mlPillCount.textContent = cfg.enabled ? (cfg.paused ? "Paused" : String(d.watchedCount ?? 0)) : "Off";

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
