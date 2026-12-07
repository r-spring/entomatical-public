// Entomatical board, Lanes look (contract 4.1): a lane of short tiles per status, with Done folded to a rail; in the side bar
// one lane at a time, picked with five counter tabs. A card opens in a drawer from the right, and New task opens over the board.

function lanesTile(t, kid) {
  const tile = summaryTile(summaryOf(t));
  if (kid) tile.classList.add("kid");
  return tile;
}

// Reconciles a lane's tiles in place between afterNode (the <h2 class="col-h">, or null in narrow panel) and any empty/archived tail.
function syncLanesContent(container, afterNode, model, group) {
  const cards = group.cards;
  let noneEl = null;
  if (!cards.length) {
    noneEl = container._none || (container._none = el("p", { className: "none", textContent: "No cards here." }));
    if (noneEl.parentNode !== container) container.append(noneEl);
  } else if (container._none?.parentNode === container) {
    container._none.remove();
  }
  let archEl = null;
  if (group.key === "done" && renderArchivedSig) {
    if (container._archSig !== renderArchivedSig || !container._arch) {
      if (container._arch?.parentNode === container) container._arch.remove();
      container._arch = archivedRuns();
      container._archSig = renderArchivedSig;
    }
    archEl = container._arch;
    if (archEl && (archEl.parentNode !== container || container.lastChild !== archEl)) container.append(archEl);
  } else if (container._arch?.parentNode === container) {
    container._arch.remove();
  }
  if (noneEl && archEl && noneEl.nextSibling !== archEl) container.insertBefore(noneEl, archEl);
  const endNode = noneEl || archEl || null;
  reconcileKeyed(container, cards,
    (t) => t.id,
    (t) => summarySig(t, { kid: model.kidOf.has(t.id) }),
    (t) => lanesTile(t, model.kidOf.has(t.id)),
    afterNode, endNode);
}

function makeLanesColumn(key, ...headEnd) {
  const word = STATUS_INFO[key].word;
  const badge = countBadge(0);
  const head = el("h2", { className: "col-h" }, statusIcon(key), el("span", { textContent: word }), badge, ...headEnd);
  const sec = el("section", { className: `col ${STATUS_INFO[key].cls}`, ariaLabel: word }, head);
  return { sec, head, badge };
}

function lanesMoveTab(e) {
  const tab = STATUS_ORDER.includes(boardUi.tab) ? boardUi.tab : "needs-input";
  const n = STATUS_ORDER.length, at = STATUS_ORDER.indexOf(tab);
  const to = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: n - 1 }[e.key];
  if (to === undefined) return;
  e.preventDefault();
  const key = STATUS_ORDER[(to + n) % n];
  setUi({ tab: key });
  // The redraw gave focus back to the tab that had it; the chosen tab takes it now.
  boardRoot.querySelector(`[data-focus-key="tab:${key}"]`)?.focus();
}

function ensureLanesWide(slots) {
  if (slots.wideState) return slots.wideState;
  const cols = el("div", { className: "cols" });
  const lanes = new Map();
  for (const key of STATUS_ORDER) {
    if (key === "done") continue;
    lanes.set(key, makeLanesColumn(key));
  }
  const fold = attrs(iconButton("Fold Done", "right", () => setUi({ doneOpen: false })), { "aria-expanded": "true", "data-focus-key": "grp:done" });
  const doneCol = makeLanesColumn("done", el("span", { className: "sp" }), fold);
  const railBadge = countBadge(0);
  // Done folds to a narrow rail and opens as a fifth lane. The rail and the fold button share a focus key, so focus passes from
  // one to the other when they swap.
  const rail = attrs(el("button", { className: "rail", ariaLabel: "Show Done", onclick: () => setUi({ doneOpen: true }) },
    statusIcon("done"), el("span", { textContent: "Done" }), railBadge),
    { "aria-expanded": "false", "data-focus-key": "grp:done" });
  slots.wideState = { cols, lanes, doneCol, rail, railBadge };
  return slots.wideState;
}

function ensureLanesNarrow(slots) {
  if (slots.narrowState) return slots.narrowState;
  // The side bar's five counters are one tablist: the chosen lane's tab is the only tab stop, and the arrow keys, Home and End
  // pick another lane.
  const counters = attrs(el("div", { className: "counters", ariaLabel: "Lanes" }), { role: "tablist" });
  const tabs = new Map();
  for (const key of STATUS_ORDER) {
    const word = STATUS_INFO[key].word;
    const countEl = el("b", { textContent: "0" });
    const btn = attrs(el("button", {
      className: `ctr ${STATUS_INFO[key].cls}`, id: `lanes-tab-${key}`, tabIndex: -1,
      ariaLabel: `${word}, 0`, onclick: () => setUi({ tab: key }),
    }, countEl, el("span", { textContent: word })), {
      role: "tab", "aria-selected": "false", "aria-controls": "lanes-panel", "data-tab": key, "data-focus-key": `tab:${key}`,
    });
    tabs.set(key, { btn, countEl, word });
    counters.append(btn);
  }
  counters.onkeydown = lanesMoveTab;
  const panel = attrs(el("div", { className: "col", id: "lanes-panel" }), { role: "tabpanel", "aria-labelledby": "lanes-tab-needs-input" });
  slots.narrowState = { counters, tabs, panel };
  return slots.narrowState;
}

function updateLanesBody(model, mode, slots) {
  // With no tasks the board shows its empty state, except while setup is needed (the notice carries it) and before the first
  // state arrives, when the frame stands alone.
  if (!model.tasks.length) {
    if (model.empty && !model.setup) {
      const emptyEl = slots.emptyEl || (slots.emptyEl = emptyState());
      syncChildren(slots.body, [emptyEl]);
    } else {
      syncChildren(slots.body, []);
    }
    return;
  }
  if (model.none) {
    const noneEl = slots.noneMatchEl || (slots.noneMatchEl = el("p", { className: "none", textContent: "No cards match." }));
    syncChildren(slots.body, [noneEl]);
    return;
  }
  if (mode === "wide") {
    const w = ensureLanesWide(slots);
    const nextClass = boardUi.doneOpen ? "cols open" : "cols";
    if (w.cols.className !== nextClass) w.cols.className = nextClass;
    const colEls = [];
    for (const key of STATUS_ORDER) {
      if (key === "done") continue;
      const g = model.byKey[key], col = w.lanes.get(key);
      const countText = String(g.cards.length);
      if (col.badge.textContent !== countText) col.badge.textContent = countText;
      syncLanesContent(col.sec, col.head, model, g);
      colEls.push(col.sec);
    }
    const done = model.byKey.done;
    const doneCount = String(done.cards.length);
    if (boardUi.doneOpen) {
      if (w.doneCol.badge.textContent !== doneCount) w.doneCol.badge.textContent = doneCount;
      syncLanesContent(w.doneCol.sec, w.doneCol.head, model, done);
      colEls.push(w.doneCol.sec);
    } else {
      if (w.railBadge.textContent !== doneCount) w.railBadge.textContent = doneCount;
      colEls.push(w.rail);
    }
    syncChildren(w.cols, colEls);
    syncChildren(slots.body, [w.cols]);
    return;
  }
  const n = ensureLanesNarrow(slots);
  const tab = STATUS_ORDER.includes(boardUi.tab) ? boardUi.tab : "needs-input";
  for (const g of model.groups) {
    const t = n.tabs.get(g.key);
    const on = g.key === tab;
    const countText = String(g.cards.length);
    if (t.countEl.textContent !== countText) t.countEl.textContent = countText;
    const label = `${t.word}, ${countText}`;
    if (t.btn.ariaLabel !== label) t.btn.ariaLabel = label;
    const tabIdx = on ? 0 : -1;
    if (t.btn.tabIndex !== tabIdx) t.btn.tabIndex = tabIdx;
    const sel = String(on);
    if (t.btn.getAttribute("aria-selected") !== sel) t.btn.setAttribute("aria-selected", sel);
  }
  const labelledBy = `lanes-tab-${tab}`;
  if (n.panel.getAttribute("aria-labelledby") !== labelledBy) n.panel.setAttribute("aria-labelledby", labelledBy);
  syncLanesContent(n.panel, null, model, model.byKey[tab]);
  syncChildren(slots.body, [n.counters, n.panel]);
}

registerLook("lanes", {
  mount(root, mode) {
    const wide = mode === "wide";
    const newbar = attrs(el("button", { className: "newbar", onclick: () => openComposer() }, el("span", { textContent: "New task" })),
      { "data-focus-key": "new" });
    const body = el("div", { className: "l-body" });
    const main = attrs(el("div", { className: "scroll l-main" },
      el("div", { className: "l-top" }, newbar, el("span", { className: "sp" }), wide ? searchBox : null, themeButton(!wide), settingsButton(!wide)), usageStrip, noticeBox, digestBox, body), { "data-scroll": "main" });
    const drawer = layerDrawer("Card", "drawer", !wide, () => closeCard());
    const composer = wide ? layerPopover("New task", "cmp") : layerSheet("New task", "cmp");
    if (wide) composer.classList.add("cmp-pop");
    composer.append(composerBox);
    root.append(main, drawer.el, composer);
    return { body, drawer, composer };
  },
  update(model, mode, slots) {
    updateLanesBody(model, mode, slots);
    memoCard(slots.drawer.body, model.open, {}, null, "closed");
    showLayer(slots.drawer.el, !!model.open);
    showLayer(slots.composer, boardUi.compose);
  },
  search: (mode) => mode === "wide",
  cardOverlay: () => true,
  toggleOpen: false,
});
