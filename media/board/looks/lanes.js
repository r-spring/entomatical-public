// Entomatical board, Lanes look (contract 4.1): a lane of short tiles per status that has cards, with an empty lane and Done folded
// to a rail; in the side bar five counter toggles above all active lanes stacked by status (or the chosen lane when a counter is
// toggled on). A card opens in a drawer from the right, and New task opens over the board. New task and Search cards are buttons on
// the title bar, not here, and the search box is VS Code's own input box.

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

// What a lane with no cards folds to (the user, 8 December 2026: "collapsed like the done card is, unless there's something in
// there"): Done's rail, with the lane's own icon and word. It has nothing to open, so it is not a button.
function makeLanesEmptyRail(key) {
  const { word, cls } = STATUS_INFO[key];
  return attrs(el("div", { className: `rail ${cls}`, ariaLabel: `${word}, 0` }, statusIcon(key), el("span", { textContent: word }), countBadge(0)),
    { role: "group", "data-lane": key });
}

function lanesMoveTab(e) {
  const cur = e.target?.closest?.(".ctr");
  const at = cur ? STATUS_ORDER.indexOf(cur.dataset.tab) : -1;
  if (at < 0) return;
  const n = STATUS_ORDER.length;
  const to = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: n - 1 }[e.key];
  if (to === undefined) return;
  e.preventDefault();
  const key = STATUS_ORDER[(to + n) % n];
  boardRoot.querySelector(`[data-focus-key="tab:${key}"]`)?.focus();
}

function ensureLanesWide(slots) {
  if (slots.wideState) return slots.wideState;
  const cols = el("div", { className: "cols" });
  const lanes = new Map();
  for (const key of STATUS_ORDER) {
    if (key === "done") continue;
    // A lane with cards folds by hand, as Done does (the user, 8 December 2026: "I should be able to collapse them whether they
    // have a card in them or not"): Fold <lane> in its heading, and a rail with its count that opens it again. The two share a
    // focus key. The choice is kept in boardUi.folded; a lane with no cards is its empty rail either way.
    const word = STATUS_INFO[key].word;
    const foldBtn = attrs(iconButton(`Fold ${word}`, "right", () => setUi({ folded: [...new Set([...boardUi.folded, key])] })),
      { "aria-expanded": "true", "data-focus-key": `grp:${key}` });
    const foldedBadge = countBadge(0);
    const foldedRail = attrs(el("button", { className: `rail ${STATUS_INFO[key].cls}`, ariaLabel: `Show ${word}`,
      onclick: () => setUi({ folded: boardUi.folded.filter((k) => k !== key) }) }, statusIcon(key), el("span", { textContent: word }), foldedBadge),
      { "aria-expanded": "false", "data-focus-key": `grp:${key}` });
    lanes.set(key, { ...makeLanesColumn(key, el("span", { className: "sp" }), foldBtn), emptyRail: makeLanesEmptyRail(key), foldedRail, foldedBadge, filled: false });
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
  // The side bar's five counters act as toggle filters over the stacked active lanes below; arrow keys, Home and End move focus across them.
  const counters = attrs(el("div", { className: "counters", ariaLabel: "Lanes" }), { role: "group" });
  const tabs = new Map();
  for (const key of STATUS_ORDER) {
    const word = STATUS_INFO[key].word;
    const countEl = el("b", { textContent: "0" });
    const btn = attrs(el("button", {
      className: `ctr ${STATUS_INFO[key].cls}`, id: `lanes-tab-${key}`,
      ariaLabel: `${word}, 0`, onclick: () => setUi({ tab: boardUi.tab === key ? "" : key }),
    }, countEl, el("span", { textContent: word })), {
      "aria-pressed": "false", "data-tab": key, "data-focus-key": `tab:${key}`,
    });
    tabs.set(key, { btn, countEl, word });
    counters.append(btn);
  }
  counters.onkeydown = lanesMoveTab;
  const lanes = new Map();
  for (const key of STATUS_ORDER) {
    if (key === "done") continue;
    lanes.set(key, makeLanesColumn(key));
  }
  const stack = el("div", { className: "narrow-lanes" });
  const single = el("div", { className: "col" });
  const panel = el("div", { className: "narrow-panel", id: "lanes-panel" });
  const noneEl = el("p", { className: "none", textContent: "No cards here." });
  slots.narrowState = { counters, tabs, lanes, stack, single, panel, noneEl };
  return slots.narrowState;
}

function updateLanesBody(model, mode, slots) {
  // With no tasks the board shows its empty state, except while setup is needed (the notice carries it) and before the first
  // state arrives, when the frame stands alone.
  if (!model.tasks.length) {
    if (model.empty && !model.setup) {
      const emptyEl = slots.emptyEl || (slots.emptyEl = emptyState());
      let archEl = null;
      if (renderArchivedSig) {
        if (slots.emptyArchSig !== renderArchivedSig || !slots.emptyArchEl) {
          slots.emptyArchEl = archivedRuns();
          slots.emptyArchSig = renderArchivedSig;
        }
        archEl = slots.emptyArchEl;
      }
      syncChildren(slots.body, archEl ? [emptyEl, archEl] : [emptyEl]);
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
      // An empty lane is its rail; the tiles it held go once, when it empties.
      if (!g.cards.length) {
        if (col.filled) { syncLanesContent(col.sec, col.head, model, g); col.filled = false; }
        colEls.push(col.emptyRail);
        continue;
      }
      const countText = String(g.cards.length);
      if (boardUi.folded.includes(key)) {
        if (col.foldedBadge.textContent !== countText) col.foldedBadge.textContent = countText;
        colEls.push(col.foldedRail);
        continue;
      }
      col.filled = true;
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
    if (colEls.some((lane) => lane.matches(".col:is(.s-running, .s-review)"))) {
      const firstOpen = colEls.findIndex((lane) => lane.classList.contains("col"));
      const before = colEls.slice(0, firstOpen);
      const after = colEls.slice(firstOpen);
      // Keep the open lanes together without putting keyboard focus in a different order.
      syncChildren(w.cols, [
        ...before,
        ...after.filter((lane) => lane.classList.contains("col")),
        ...after.filter((lane) => lane.classList.contains("rail")),
      ]);
    } else {
      syncChildren(w.cols, colEls);
    }
    syncChildren(slots.body, [w.cols]);
    return;
  }
  const n = ensureLanesNarrow(slots);
  const tab = STATUS_ORDER.includes(boardUi.tab) ? boardUi.tab : "";
  for (const g of model.groups) {
    const t = n.tabs.get(g.key);
    const on = g.key === tab;
    const countText = String(g.cards.length);
    if (t.countEl.textContent !== countText) t.countEl.textContent = countText;
    const label = `${t.word}, ${countText}`;
    if (t.btn.ariaLabel !== label) t.btn.ariaLabel = label;
    const pressed = String(on);
    if (t.btn.getAttribute("aria-pressed") !== pressed) t.btn.setAttribute("aria-pressed", pressed);
  }
  if (tab) {
    syncLanesContent(n.single, null, model, model.byKey[tab]);
    syncChildren(n.panel, [n.single]);
  } else {
    const colEls = [];
    for (const key of STATUS_ORDER) {
      if (key === "done") continue;
      const g = model.byKey[key];
      if (!g.cards.length) continue;
      const col = n.lanes.get(key);
      const countText = String(g.cards.length);
      if (col.badge.textContent !== countText) col.badge.textContent = countText;
      syncLanesContent(col.sec, col.head, model, g);
      colEls.push(col.sec);
    }
    syncChildren(n.stack, colEls.length ? colEls : [n.noneEl]);
    syncChildren(n.panel, [n.stack]);
  }
  syncChildren(slots.body, [n.counters, n.panel]);
}

registerLook("lanes", {
  mount(root, mode) {
    const wide = mode === "wide";
    // New task, Search cards, Theme and Settings are buttons on the title bar of the view or tab (package.json: view/title and
    // editor/title), so the board has no row of them, and no search box: Search cards opens VS Code's own (shell.js: hostSearch).
    const body = el("div", { className: "l-body" });
    // Meta Lord keeps its pill and crown bar in Lanes: the pill sits alone on a slim top row, since the other buttons moved to the title bar.
    const mlTop = typeof metaLordTopControl === "function" ? el("div", { className: "l-top" }, el("span", { className: "sp" }), metaLordTopControl()) : null;
    const main = attrs(el("div", { className: "scroll l-main" }, mlTop, usageStrip, noticeBox, typeof metaLordCrownControl === "function" ? metaLordCrownControl() : null, body), { "data-scroll": "main" });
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
  search: () => true,
  searchOnRequest: true,
  cardOverlay: () => true,
  toggleOpen: false,
});
