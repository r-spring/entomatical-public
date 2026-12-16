// Entomatical board, Lanes look: status lanes (folded to rails when empty/collapsed), drawer card view, and popover composer.
function lanesTile(t, tree) {
  return arrangeTile(summaryTile(summaryOf(t), { tree }), t);
}
function syncLanesContent(container, afterNode, model, group) {
  const cards = group.cards;
  let noneEl = null;
  if (!cards.length) {
    noneEl = container._none || (container._none = el("p", { className: "none", textContent: "No cards here." }));
    if (noneEl.parentNode !== container) container.append(noneEl);
  } else if (container._none?.parentNode === container) container._none.remove();
  const archEl = group.key === "done" ? cachedArchivedRuns(container, "_arch", "_archSig") : null;
  if (archEl) {
    if (archEl.parentNode !== container || container.lastChild !== archEl) container.append(archEl);
  } else if (container._arch?.parentNode === container) container._arch.remove();
  if (noneEl && archEl && noneEl.nextSibling !== archEl) container.insertBefore(noneEl, archEl);
  const trees = localTreeLayout(cards, model.treeIndex);
  reconcileKeyed(container, cards, (t) => t.id, (t) => {
    const tr = trees.get(t.id);
    return `${summarySig(t, { kid: (tr?.depth || 0) > 0, tree: tr })}|${state.cardLayout?.heights?.[t.id] || ""}`;
  }, (t) => lanesTile(t, trees.get(t.id)), afterNode, noneEl || archEl || null);
}

function anchorLaneOrder(lockedIds, liveCards) {
  if (!Array.isArray(lockedIds) || !liveCards.length) return { cards: liveCards, arrivals: 0, orderHeld: false };
  const byId = new Map(liveCards.map((t) => [t.id, t])), kept = new Set(), cards = [];
  for (const id of lockedIds) { const t = byId.get(id); if (t && !kept.has(t.id)) { kept.add(t.id); cards.push(t); } }
  let arrivals = 0;
  for (const t of liveCards) if (!kept.has(t.id)) { kept.add(t.id); cards.push(t); arrivals++; }
  return { cards, arrivals, orderHeld: liveCards.some((t, i) => cards[i] !== t) };
}
const laneAnchors = new Map();
function clearLaneAnchor(key) { const entry = laneAnchors.get(key); if (entry) { if (entry.timer) clearTimeout(entry.timer); laneAnchors.delete(key); } }
function clearAllLaneAnchors() { for (const key of [...laneAnchors.keys()]) clearLaneAnchor(key); }
function makeLanesColumn(key, foldBtn) {
  const word = STATUS_INFO[key].word, badge = countBadge(0);
  const undo = Object.assign(iconButton(`Undo the dragged order of ${word}`, "refresh", () => { clearLaneAnchor(key); saveLayout({ order: { [key]: null } }); }), { hidden: true });
  const anchorBtn = Object.assign(button("Order held", () => { clearLaneAnchor(key); render(); }, "Background updates are held so cards stay under your cursor. Click to apply now.", "b-ghost"), { hidden: true });
  anchorBtn.classList.add("lane-pill");
  const roundBtn = key === "review" || key === "needs-input" ? button("Freeze batch", () => toggleReviewRound(), "Freeze the current Needs you and Review batch so newly arriving cards wait for the next round", "b-ghost") : null;
  if (roundBtn) roundBtn.classList.add("lane-pill");
  const head = withFeatureSettings(`order.${key}`, el("h2", { className: "col-h" }, statusIcon(key), el("span", { textContent: word }), badge, anchorBtn, roundBtn, el("span", { className: "sp" }), undo, foldBtn));
  const sec = el("section", { className: `col ${STATUS_INFO[key].cls}`, ariaLabel: word, data: { lane: key } }, foldBtn ? edgeGrip("lane") : null, head);
  sec.addEventListener("pointerenter", () => {
    if (sec.classList.contains("arranging")) return;
    const prev = laneAnchors.get(key);
    if (prev?.timer) { clearTimeout(prev.timer); prev.timer = null; }
    if (!prev) {
      const ids = [...sec.querySelectorAll(":scope > .tile[data-id]")].map((n) => n.dataset.id).filter(Boolean);
      if (ids.length) laneAnchors.set(key, { ids, pending: false, timer: null });
    }
  });
  sec.addEventListener("pointerleave", () => {
    const entry = laneAnchors.get(key);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => { const wasPending = entry.pending; laneAnchors.delete(key); if (wasPending) render(); }, 350);
  });
  return { sec, head, badge, undo, anchorBtn, roundBtn };
}
function syncLanesColumn(col, model, group) {
  const countText = String(group.cards.length), places = handPlaces(group.key);
  setText(col.badge, countText);
  col.undo.hidden = !group.cards.some((t) => places.has(t.id));
  if (col.roundBtn) {
    const frozen = !!boardUi.reviewRound;
    setText(col.roundBtn, frozen ? "Frozen" : "Freeze batch");
    col.roundBtn.setAttribute("aria-pressed", String(frozen));
  }
  if (col.sec.classList.contains("arranging")) clearLaneAnchor(group.key);
  const entry = laneAnchors.get(group.key);
  let renderGroup = group;
  if (entry) {
    const res = anchorLaneOrder(entry.ids, group.cards);
    entry.ids = res.cards.map((t) => t.id); entry.pending = res.orderHeld || res.arrivals > 0;
    col.anchorBtn.hidden = !entry.pending;
    if (entry.pending) setText(col.anchorBtn, res.arrivals > 0 ? `${res.arrivals} new` : "Order held");
    renderGroup = { ...group, cards: res.cards };
  } else col.anchorBtn.hidden = true;
  syncLanesContent(col.sec, col.head, model, renderGroup);
}
function makeLanesEmptyRail(key) {
  const { word, cls } = STATUS_INFO[key];
  return withFeatureSettings(`order.${key}`, el("div", { className: `rail ${cls}`, ariaLabel: `${word}, 0`, data: { lane: key }, attr: { role: "group" } }, statusIcon(key), el("span", { textContent: word }), countBadge(0)));
}
function lanesMoveTab(e) {
  const at = STATUS_ORDER.indexOf(e.target?.closest?.(".ctr")?.dataset.tab);
  if (at < 0) return;
  const n = STATUS_ORDER.length, to = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: n - 1 }[e.key];
  if (to === undefined) return;
  e.preventDefault();
  boardRoot.querySelector(`[data-focus-key="tab:${STATUS_ORDER[(to + n) % n]}"]`)?.focus();
}
function ensureLanesWide(slots) {
  if (slots.wideState) return slots.wideState;
  const cols = el("div", { className: "cols" }), lanes = new Map();
  for (const key of STATUS_ORDER) {
    if (key === "done") continue;
    const word = STATUS_INFO[key].word, foldBtn = attrs(iconButton(`Fold ${word}`, "right", () => setUi({ folded: [...new Set([...boardUi.folded, key])] })), { "aria-expanded": "true", "data-focus-key": `grp:${key}` });
    const foldedBadge = countBadge(0);
    const foldedRail = withFeatureSettings(`order.${key}`, el("button", { className: `rail ${STATUS_INFO[key].cls}`, ariaLabel: `Show ${word}`,
      data: { focusKey: `grp:${key}` }, attr: { "aria-expanded": "false" }, onclick: () => setUi({ folded: boardUi.folded.filter((k) => k !== key) }),
    }, statusIcon(key), el("span", { textContent: word }), foldedBadge));
    lanes.set(key, { ...makeLanesColumn(key, foldBtn), emptyRail: makeLanesEmptyRail(key), foldedRail, foldedBadge, filled: false });
  }
  const doneCol = makeLanesColumn("done", attrs(iconButton("Fold Done", "right", () => setUi({ doneOpen: false })), { "aria-expanded": "true", "data-focus-key": "grp:done" }));
  const railBadge = countBadge(0);
  const rail = withFeatureSettings("order.done", el("button", { className: "rail", ariaLabel: "Show Done", data: { focusKey: "grp:done" }, attr: { "aria-expanded": "false" }, onclick: () => setUi({ doneOpen: true }) },
    statusIcon("done"), el("span", { textContent: "Done" }), railBadge));
  return (slots.wideState = { cols, lanes, doneCol, rail, railBadge });
}
function ensureLanesNarrow(slots) {
  if (slots.narrowState) return slots.narrowState;
  const counters = withFeatureSettings("statusColors", el("div", { className: "counters", ariaLabel: "Lanes", attr: { role: "group" } })), tabs = new Map(), lanes = new Map();
  for (const key of STATUS_ORDER) {
    const word = STATUS_INFO[key].word, countEl = el("b", { textContent: "0" });
    const btn = el("button", { className: `ctr ${STATUS_INFO[key].cls}`, id: `lanes-tab-${key}`, ariaLabel: `${word}, 0`,
      data: { tab: key, focusKey: `tab:${key}` }, attr: { "aria-pressed": "false" }, onclick: () => setUi({ tab: boardUi.tab === key ? "" : key }),
    }, countEl, el("span", { textContent: word }));
    tabs.set(key, { btn, countEl, word }); counters.append(btn);
    if (key !== "done") lanes.set(key, makeLanesColumn(key));
  }
  counters.onkeydown = lanesMoveTab;
  return (slots.narrowState = { counters, tabs, lanes, stack: el("div", { className: "narrow-lanes" }), single: el("div", { className: "col" }), panel: el("div", { className: "narrow-panel", id: "lanes-panel" }), noneEl: el("p", { className: "none", textContent: "No cards here." }) });
}
function lanesRoundBar(model, slots) {
  if (!model.roundHeld?.active) return null;
  if (!slots.roundBar) {
    const label = el("span", { className: "round-msg" });
    const nextBtn = button("Next round", () => advanceReviewRound(), "Bring newly arrived Needs you and Review cards into the active batch", "b-sec");
    slots.roundBar = { bar: el("div", { className: "round-bar", role: "status" }, label, nextBtn, button("Unfreeze", () => toggleReviewRound(), "Stop holding newly arrived cards out of Review and Needs you", "b-ghost")), label, nextBtn };
  }
  const held = model.roundHeld.total;
  setText(slots.roundBar.label, held > 0 ? `Review round frozen · ${held} waiting` : "Review round frozen");
  slots.roundBar.nextBtn.disabled = held === 0;
  return slots.roundBar.bar;
}
function updateLanesBody(model, mode, slots) {
  const roundBar = lanesRoundBar(model, slots);
  if (!model.tasks.length) {
    clearAllLaneAnchors();
    syncEmptyArchive(slots, model, roundBar ? [roundBar] : []);
    return;
  }
  if (model.none) {
    clearAllLaneAnchors();
    const noneEl = slots.noneMatchEl || (slots.noneMatchEl = el("p", { className: "none", textContent: "No cards match." }));
    syncChildren(slots.body, roundBar ? [roundBar, noneEl] : [noneEl]);
    return;
  }
  if (mode === "wide") {
    const w = ensureLanesWide(slots), colEls = [];
    setCls(w.cols, `cols${boardUi.doneOpen ? " open" : ""}${lanesShared() ? " shared" : ""}`);
    for (const key of STATUS_ORDER) {
      if (key === "done") continue;
      const g = model.byKey[key], col = w.lanes.get(key);
      if (!g.cards.length) { clearLaneAnchor(key); if (col.filled) { syncLanesContent(col.sec, col.head, model, g); col.filled = false; } colEls.push(col.emptyRail); continue; }
      if (boardUi.folded.includes(key)) { clearLaneAnchor(key); setText(col.foldedBadge, String(g.cards.length)); colEls.push(col.foldedRail); continue; }
      col.filled = true; syncLanesColumn(col, model, g); growLane(col.sec, laneShare(key)); colEls.push(col.sec);
    }
    const done = model.byKey.done;
    if (boardUi.doneOpen) { syncLanesColumn(w.doneCol, model, done); growLane(w.doneCol.sec, laneShare("done")); colEls.push(w.doneCol.sec); }
    else { clearLaneAnchor("done"); setText(w.railBadge, String(done.cards.length)); colEls.push(w.rail); }
    if (colEls.some((lane) => lane.matches(".col:is(.s-running, .s-review)"))) {
      const firstOpen = colEls.findIndex((lane) => lane.classList.contains("col")), before = colEls.slice(0, firstOpen), after = colEls.slice(firstOpen);
      syncChildren(w.cols, [...before, ...after.filter((l) => l.classList.contains("col")), ...after.filter((l) => l.classList.contains("rail"))]);
    } else syncChildren(w.cols, colEls);
    syncChildren(slots.body, roundBar ? [roundBar, w.cols] : [w.cols]);
    return;
  }
  const n = ensureLanesNarrow(slots), tab = STATUS_ORDER.includes(boardUi.tab) ? boardUi.tab : "";
  for (const g of model.groups) {
    const t = n.tabs.get(g.key), on = g.key === tab, countText = String(g.cards.length);
    setText(t.countEl, countText);
    if (t.btn.ariaLabel !== `${t.word}, ${countText}`) t.btn.ariaLabel = `${t.word}, ${countText}`;
    setAttr(t.btn, "aria-pressed", String(on));
  }
  if (tab) { clearAllLaneAnchors(); syncLanesContent(n.single, null, model, model.byKey[tab]); syncChildren(n.panel, [n.single]); }
  else {
    clearLaneAnchor("done");
    const colEls = [];
    for (const key of STATUS_ORDER) {
      if (key === "done") continue;
      const g = model.byKey[key];
      if (!g.cards.length) { clearLaneAnchor(key); continue; }
      const col = n.lanes.get(key); syncLanesColumn(col, model, g); colEls.push(col.sec);
    }
    syncChildren(n.stack, colEls.length ? colEls : [n.noneEl]); syncChildren(n.panel, [n.stack]);
  }
  syncChildren(slots.body, roundBar ? [roundBar, n.counters, n.panel] : [n.counters, n.panel]);
}

registerLook("lanes", {
  mount(root, mode) {
    clearAllLaneAnchors();
    const wide = mode === "wide", body = el("div", { className: "l-body" }), chatTop = chatTopCtrl(), mlTop = mlTopCtrl();
    const main = el("div", { className: "scroll l-main", data: { scroll: "main" } }, (chatTop || mlTop) ? el("div", { className: "l-top" }, el("span", { className: "sp" }), chatTop, mlTop) : null, usageStrip, noticeBox, mlCrownCtrl(), body);
    const drawer = layerDrawer("Card", "drawer", !wide, () => closeCard());
    if (wide) drawer.el.append(edgeGrip("card"));
    const composer = layerPopover("New task", "cmp");
    composer.classList.add("cmp-pop"); composer.removeAttribute("data-scroll");
    composer.append(el("div", { className: "pop-body", data: { scroll: "cmp" } }, composerBox), edgeGrip("cmp-w"), edgeGrip("cmp-h"), edgeGrip("cmp-wh"));
    root.append(main, drawer.el, composer);
    return { body, drawer, composer };
  },
  update(model, mode, slots) {
    updateLanesBody(model, mode, slots);
    memoCard(slots.drawer.body, model.open, {}, null, "closed");
    if (mode === "wide") sizeDrawer(slots.drawer.el);
    showLayer(slots.drawer.el, !!model.open);
    showLayer(slots.composer, boardUi.compose);
    sizeComposer(slots.composer);
  },
  search: () => true, searchOnRequest: true, cardOverlay: () => true, toggleOpen: false, reviewRound: true,
});
