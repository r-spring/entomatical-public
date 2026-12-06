// Entomatical board, Lanes look (contract 4.1): a lane of short tiles per status, with Done folded to a rail; in the side bar
// one lane at a time, picked with five counter tabs. A card opens in a drawer from the right, and New task opens over the board.

// A lane's tiles in the model's order. A child drawn right after its parent is indented under it (F05).
function lanesTiles(model, group) {
  return group.cards.map((t) => {
    const tile = summaryTile(summaryOf(t));
    if (model.kidOf.has(t.id)) tile.classList.add("kid");
    return tile;
  });
}

// What a lane holds: its tiles, or a line saying it is empty. Done ends with the archived runs, as the Done column always has.
function lanesLane(model, group) {
  const tiles = lanesTiles(model, group);
  const runs = group.key === "done" ? archivedRuns() : null;
  return [...(tiles.length ? tiles : [el("p", { className: "none", textContent: "No cards here." })]), ...(runs ? [runs] : [])];
}

function lanesColumn(model, group, ...headEnd) {
  return el("section", { className: `col ${STATUS_INFO[group.key].cls}`, ariaLabel: group.word },
    el("h2", { className: "col-h" }, statusIcon(group.key), el("span", { textContent: group.word }), countBadge(group.cards.length), ...headEnd),
    ...lanesLane(model, group));
}

// Done folds to a narrow rail and opens as a fifth lane. The rail and the fold button share a focus key, so focus passes from
// one to the other when they swap.
function lanesDone(model, group) {
  if (!boardUi.doneOpen) {
    return attrs(el("button", { className: "rail", ariaLabel: "Show Done", onclick: () => setUi({ doneOpen: true }) },
      statusIcon("done"), el("span", { textContent: "Done" }), countBadge(group.cards.length)),
      { "aria-expanded": "false", "data-focus-key": "grp:done" });
  }
  const fold = attrs(iconButton("Fold Done", "right", () => setUi({ doneOpen: false })), { "aria-expanded": "true", "data-focus-key": "grp:done" });
  return lanesColumn(model, group, el("span", { className: "sp" }), fold);
}

function lanesColumns(model) {
  const done = model.groups.find((g) => g.key === "done");
  return el("div", { className: boardUi.doneOpen ? "cols open" : "cols" },
    ...model.groups.filter((g) => g !== done).map((g) => lanesColumn(model, g)), lanesDone(model, done));
}

// The side bar's five counters are one tablist: the chosen lane's tab is the only tab stop, and the arrow keys, Home and End
// pick another lane.
function lanesCounters(model, tab) {
  const counters = attrs(el("div", { className: "counters", ariaLabel: "Lanes" }), { role: "tablist" });
  counters.append(...model.groups.map((g) => attrs(el("button", {
    className: `ctr ${STATUS_INFO[g.key].cls}`, id: `lanes-tab-${g.key}`, tabIndex: g.key === tab ? 0 : -1,
    ariaLabel: `${g.word}, ${g.cards.length}`, onclick: () => setUi({ tab: g.key }),
  }, el("b", { textContent: String(g.cards.length) }), el("span", { textContent: g.word })), {
    role: "tab", "aria-selected": String(g.key === tab), "aria-controls": "lanes-panel", "data-tab": g.key, "data-focus-key": `tab:${g.key}`,
  })));
  counters.onkeydown = (e) => lanesMoveTab(e, tab);
  return counters;
}

function lanesMoveTab(e, tab) {
  const n = STATUS_ORDER.length, at = STATUS_ORDER.indexOf(tab);
  const to = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: n - 1 }[e.key];
  if (to === undefined) return;
  e.preventDefault();
  const key = STATUS_ORDER[(to + n) % n];
  setUi({ tab: key });
  // The redraw gave focus back to the tab that had it; the chosen tab takes it now.
  boardRoot.querySelector(`[data-focus-key="tab:${key}"]`)?.focus();
}

function lanesTabs(model) {
  const tab = STATUS_ORDER.includes(boardUi.tab) ? boardUi.tab : "needs-input";
  const panel = attrs(el("div", { className: "col", id: "lanes-panel" }, ...lanesLane(model, model.groups.find((g) => g.key === tab))),
    { role: "tabpanel", "aria-labelledby": `lanes-tab-${tab}` });
  return [lanesCounters(model, tab), panel];
}

function lanesBody(model, mode) {
  // With no tasks the board shows its empty state, except while setup is needed (the notice carries it) and before the first
  // state arrives, when the frame stands alone.
  if (!model.tasks.length) return model.empty && !model.setup ? [emptyState()] : [];
  if (model.none) return [el("p", { className: "none", textContent: "No cards match." })];
  return mode === "wide" ? [lanesColumns(model)] : lanesTabs(model);
}

registerLook("lanes", {
  mount(root, mode) {
    const wide = mode === "wide";
    const newbar = attrs(el("button", { className: "newbar", onclick: () => openComposer() }, icon("plus"), el("span", { textContent: "New task…" })),
      { "data-focus-key": "new" });
    const body = el("div", { className: "l-body" });
    const main = attrs(el("div", { className: "scroll l-main" },
      el("div", { className: "l-top" }, newbar, wide ? searchBox : null, usageButton, settingsButton(!wide)), noticeBox, body), { "data-scroll": "main" });
    const drawer = layerDrawer("Card", "drawer", !wide, () => closeCard());
    const composer = wide ? layerPopover("New task", "cmp") : layerSheet("New task", "cmp");
    if (wide) composer.classList.add("cmp-pop");
    composer.append(composerBox);
    root.append(main, drawer.el, composer);
    return { body, drawer, composer };
  },
  update(model, mode, slots) {
    slots.body.replaceChildren(...lanesBody(model, mode));
    slots.drawer.body.replaceChildren(...(model.open ? [card(model.open)] : []));
    showLayer(slots.drawer.el, !!model.open);
    showLayer(slots.composer, boardUi.compose);
  },
  search: (mode) => mode === "wide",
  cardOverlay: () => true,
  toggleOpen: false,
});
