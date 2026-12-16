// Entomatical board, Meta Lord UI (F179): crown (default), drawer, dock, and report pane.
const currentMetaLordLook = () => (["drawer", "dock", "crown"].includes(state.metaLordLook) ? state.metaLordLook : "crown");
const mlData = () => state.metaLord || { config: { enabled: false, paused: false }, watchedCount: 0, cardCoverage: {}, finishAsks: [], log: [] };
function mlStatusMeta() {
  const d = mlData(), cfg = d.config || {};
  return !cfg.enabled ? { cls: "", text: "Off" } : cfg.paused ? { cls: "paused", text: "Paused" } : { cls: "on", text: `Watching ${Number(d.watchedCount) || 0}` };
}
const mlToggleEnabled = () => send("metaLordToggle", { enabled: !mlData().config?.enabled });
const mlOpenPanel = () => setUi(currentMetaLordLook() === "dock" ? { metaLordDockOpen: true } : { metaLordOpen: true });
const mlClosePanel = () => setUi(currentMetaLordLook() === "dock" ? { metaLordDockOpen: false } : { metaLordOpen: false });

const mlReportList = el("div", { className: "ml-report-list" });
const mlReportEmpty = el("div", { className: "ml-empty-chat", textContent: "No Meta Lord actions recorded yet." });
const mlReportIntro = el("div", { className: "ml-report-meta", textContent: "When a card goes idle with one plain offer, Meta Lord answers yes. It leaves anything that deletes, sends, publishes, merges, installs or spends for you." });
const mlReportAsks = el("div", { className: "ml-finish-asks", hidden: true });
const mlReportFilterRow = el("div", { className: "ml-report-filters" });
const mlReportPane = el("div", { className: "ml-pane" }, mlReportIntro, mlReportAsks, mlReportFilterRow, mlReportList, mlReportEmpty);
const mlReportKind = (entry) => (entry.kind === "error" && /^Finish slow \(/.test(entry.summary) ? "progress" : entry.kind);
const ML_REPORT_FILTERS = [["", "All"], ["nudge", "Answered"], ["inspect", "Left for you"], ["error", "Errors"]];
let mlReportFilter = "", mlLastReportLog = [], mlLastReportSig = "", mlLastAsksSig = "";
function makeMlFinishAskItem(ask, opts = {}) {
  const yes = button("Yes", () => {
    yes.disabled = no.disabled = true;
    send("metaLordFinishAsk", { id: ask.cardId, turn: ask.turn, accept: true });
  }, "Have Meta Lord run Finish on this card", "b-pri");
  const no = button("No", () => {
    yes.disabled = no.disabled = true;
    send("metaLordFinishAsk", { id: ask.cardId, turn: ask.turn, accept: false });
  }, "Leave this card as it is for you", "b-sec");
  return el("div", { className: "ml-finish-ask", data: { card: ask.cardId } },
    opts.hideCard ? null : el("div", { className: "ml-report-head" },
      el("button", { type: "button", className: "ml-report-open", title: "Open this card", onclick: () => { mlClosePanel(); openCard(ask.cardId, { focus: true }); } },
        el("strong", { textContent: ask.cardTitle || ask.cardId })),
      ask.at ? el("span", { className: "ml-report-meta", textContent: stamp(ask.at) }) : null),
    ask.question ? el("div", { className: "ml-report-why", textContent: ask.question }) : null,
    el("div", { className: "ml-finish-ask-reason", textContent: `Left for you: ${ask.reason}` }),
    el("div", { className: "ml-finish-ask-row" },
      el("span", { className: "ml-finish-ask-q", textContent: "Want me to finish this?" }),
      el("div", { className: "ml-finish-ask-btns" }, yes, no)));
}
function mlSyncFinishAsks(asks) {
  const list = Array.isArray(asks) ? asks : [], sig = JSON.stringify(list);
  if (sig === mlLastAsksSig) return;
  mlLastAsksSig = sig;
  mlCrownAsks.hidden = mlReportAsks.hidden = !list.length;
  mlCrownAsks.replaceChildren(...list.map((a) => makeMlFinishAskItem(a)));
  mlReportAsks.replaceChildren(...list.map((a) => makeMlFinishAskItem(a)));
}
function mlDrawReportFilters() {
  mlReportFilterRow.replaceChildren(...ML_REPORT_FILTERS.map(([k, label]) => el("button", {
    className: `b ${k === mlReportFilter ? "b-sec" : "b-ghost"}`, textContent: label, attr: { "aria-pressed": String(k === mlReportFilter) },
    onclick: () => { mlReportFilter = k; mlLastReportSig = ""; mlSyncReportPane(mlLastReportLog); },
  })));
}
function mlSyncReportPane(log) {
  const sig = mlReportFilter + JSON.stringify(log || []);
  if (sig === mlLastReportSig) return;
  mlLastReportSig = sig; mlLastReportLog = log || [];
  mlDrawReportFilters();
  const shown = mlLastReportLog.filter((e) => !mlReportFilter || mlReportKind(e) === mlReportFilter);
  mlReportEmpty.hidden = !!shown.length;
  mlReportEmpty.textContent = mlReportFilter ? "No matching actions in the recent report." : "No Meta Lord actions recorded yet.";
  mlReportList.replaceChildren(...shown.map((entry) => el("div", { className: "ml-report-item" },
    el("div", { className: "ml-report-head" },
      el("button", { type: "button", className: "ml-report-open", title: "Open this card", onclick: () => { mlClosePanel(); openCard(entry.cardId, { focus: true }); } }, el("strong", { textContent: entry.cardTitle || entry.cardId })),
      el("span", { className: "ml-report-meta", textContent: entry.at ? stamp(entry.at) : "" })),
    entry.question ? el("div", { className: "ml-report-why", textContent: entry.question }) : null,
    el("div", { textContent: entry.summary }))));
}

const makeMlToggle = () => el("button", { type: "button", className: "ml-toggle", onclick: mlToggleEnabled }, el("span", { className: "ml-dot" }), el("span", { textContent: "Off" }));
const makeMlPanelHead = (badge, toggleBtn) => el("div", { className: "ml-head" },
  el("div", { className: "ml-head-left" }, el("strong", { textContent: "Meta Lord" }), badge, toggleBtn),
  el("div", { className: "ml-head-right" }, button("Close", mlClosePanel, "", "b-ghost", "x")));

const mlCrownToggle = makeMlToggle(), mlCrownBadge = el("span", { className: "ml-badge" }), mlCrownSub = el("div", { className: "ml-crown-sub" }), mlCrownAsks = el("div", { className: "ml-finish-asks", hidden: true });
const mlCrownBar = withFeatureSettings("metaLord", el("section", { className: "ml-crown", ariaLabel: "Meta Lord", hidden: true },
  el("div", { className: "ml-crown-left" }, mlCrownToggle, el("div", { className: "ml-crown-info" }, el("div", { className: "ml-crown-head" }, el("span", { className: "ml-crown-title", textContent: "Meta Lord" }), mlCrownBadge), mlCrownSub)),
  el("div", { className: "ml-crown-acts" }, button("Report", () => mlOpenPanel(), "", "b-sec")),
  mlCrownAsks));
const mlShade = el("div", { className: "ml-shade", hidden: true, onclick: mlClosePanel });
const mlModalBody = el("div", { className: "ml-body", data: { scroll: "ml-modal" } }), mlModalBadge = el("span", { className: "ml-badge" }), mlModalToggle = makeMlToggle();
const mlModal = withFeatureSettings("metaLord", el("div", { className: "ml-modal", role: "dialog", ariaLabel: "Meta Lord", hidden: true, data: { scroll: "ml-modal-wrap" }, attr: { "aria-modal": "true" } },
  makeMlPanelHead(mlModalBadge, mlModalToggle), mlModalBody), { keepDefaults: true });

const mlPillDot = el("span", { className: "ml-dot" }), mlPillSwText = el("span", { textContent: "Off" }), mlPillCount = el("span", { className: "ml-pill-n" });
const mlTopPill = withFeatureSettings("metaLord", el("div", { className: "ml-pill", hidden: true },
  el("button", { type: "button", className: "ml-pill-sw", title: "Toggle Meta Lord On/Off", onclick: mlToggleEnabled }, mlPillDot, mlPillSwText),
  el("button", { type: "button", className: "ml-pill-open", onclick: () => setUi({ metaLordOpen: !boardUi.metaLordOpen }) }, el("span", { textContent: "Meta Lord" }), mlPillCount)));
const mlDrawerBody = el("div", { className: "ml-body", data: { scroll: "ml-drawer" } }), mlDrawerBadge = el("span", { className: "ml-badge" }), mlDrawerToggle = makeMlToggle();
const mlDrawer = withFeatureSettings("metaLord", el("aside", { className: "ml-drawer", role: "dialog", ariaLabel: "Meta Lord", hidden: true },
  makeMlPanelHead(mlDrawerBadge, mlDrawerToggle), mlDrawerBody), { keepDefaults: true });

const mlDockToggle = makeMlToggle(), mlDockBadge = el("span", { className: "ml-badge" }), mlDockLatest = el("span", { className: "ml-dock-latest" });
const mlDockLeftCol = el("div", { className: "ml-dock-col", data: { scroll: "ml-dock-left" } }), mlDockBody = el("div", { className: "ml-dock-body", hidden: true }, mlDockLeftCol);
const mlDock = withFeatureSettings("metaLord", el("section", { className: "ml-dock", ariaLabel: "Meta Lord", hidden: true },
  el("div", { className: "ml-dock-bar" },
    el("div", { className: "ml-dock-left" }, mlDockToggle, el("strong", { textContent: "Meta Lord" }), mlDockBadge, mlDockLatest),
    el("div", { className: "ml-dock-acts" }, button("Report", () => setUi({ metaLordDockOpen: !boardUi.metaLordDockOpen }), "", "b-sec"))),
  mlDockBody), { keepDefaults: true });

function mlPaintToggleBtn(btn, enabled, paused) {
  btn.classList.toggle("on", enabled);
  const dot = btn.querySelector(".ml-dot"), lbl = btn.lastElementChild;
  if (dot) dot.className = `ml-dot${enabled ? (paused ? " paused" : " on") : ""}`;
  if (lbl) lbl.textContent = enabled ? "On" : "Off";
}
function mlPaintBadge(node, meta) {
  node.className = `ml-badge${meta.cls ? " " + meta.cls : ""}`;
  node.replaceChildren(el("span", { className: `ml-dot${meta.cls ? " " + meta.cls : ""}` }), el("span", { textContent: meta.text }));
}
const metaLordTopControl = () => mlTopPill;
const metaLordCrownControl = () => mlCrownBar;
const mountMetaLordOverlays = (root) => { if (mlShade.parentNode !== root) root.append(mlShade, mlModal, mlDrawer, mlDock); };
function metaLordPopup() {
  const look = currentMetaLordLook();
  if (look === "crown" && boardUi.metaLordOpen && !mlModal.hidden) return { el: mlModal, close: mlClosePanel };
  if (look === "drawer" && boardUi.metaLordOpen && !mlDrawer.hidden) return { el: mlDrawer, close: mlClosePanel };
  return null;
}
function syncMetaLord() {
  const on = !!state.metaLord, look = currentMetaLordLook();
  mlCrownBar.hidden = !on || look !== "crown"; mlTopPill.hidden = !on || look !== "drawer"; mlDock.hidden = !on || look !== "dock";
  if (on && look === "dock") boardRoot.dataset.mlDock = boardUi.metaLordDockOpen ? "expanded" : "collapsed";
  else delete boardRoot.dataset.mlDock;
  const modalOpen = on && look === "crown" && !!boardUi.metaLordOpen, drawerOpen = on && look === "drawer" && !!boardUi.metaLordOpen, dockOpen = on && look === "dock" && !!boardUi.metaLordDockOpen;
  mlShade.hidden = mlModal.hidden = !modalOpen; mlDrawer.hidden = !drawerOpen; mlDockBody.hidden = !dockOpen;
  if (!on) return;
  const d = mlData(), cfg = d.config || {}, meta = mlStatusMeta(), latest = d.log?.[0], asks = Array.isArray(d.finishAsks) ? d.finishAsks : [];
  const latestLine = latest ? `${latest.cardTitle || latest.cardId} · ${latest.summary}` : (cfg.enabled ? meta.text : "Off");
  const mlErr = !!(cfg.enabled && latest && mlReportKind(latest) === "error"), counts = new Map();
  for (const mode of Object.values(d.cardCoverage || {})) counts.set(mode, (counts.get(mode) || 0) + 1);
  const reasonText = [...counts].map(([mode, n]) => `${n} ${(ML_COVERAGE_LABEL[mode] || mode).toLowerCase()}`).join(" · ");
  for (const btn of [mlCrownToggle, mlModalToggle, mlDrawerToggle, mlDockToggle]) mlPaintToggleBtn(btn, !!cfg.enabled, !!cfg.paused);
  for (const badge of [mlCrownBadge, mlModalBadge, mlDrawerBadge, mlDockBadge]) mlPaintBadge(badge, meta);
  mlCrownSub.textContent = mlDockLatest.textContent = latestLine;
  mlPillDot.className = `ml-dot${meta.cls ? " " + meta.cls : ""}`;
  mlPillSwText.textContent = cfg.enabled ? "On" : "Off"; mlPillCount.textContent = asks.length ? `${meta.text} · ${asks.length} to finish` : meta.text;
  mlTopPill.classList.toggle("ml-err", mlErr); mlCrownBar.classList.toggle("ml-err", mlErr);
  for (const node of [mlTopPill, mlCrownBar, mlDock]) node.classList.toggle("ml-ask", !!asks.length);
  mlTopPill.title = mlErr ? `Meta Lord's last action failed: ${latest.summary}` : "";
  mlPillCount.title = mlCrownBadge.title = mlDockBadge.title = cfg.enabled ? reasonText : "";
  mlDock.classList.toggle("expanded", dockOpen);
  if (modalOpen) syncChildren(mlModalBody, [mlReportPane]);
  else if (drawerOpen) syncChildren(mlDrawerBody, [mlReportPane]);
  else if (dockOpen) syncChildren(mlDockLeftCol, [mlReportPane]);
  mlSyncFinishAsks(asks);
  mlSyncReportPane(d.log);
}
