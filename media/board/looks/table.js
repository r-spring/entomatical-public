// Entomatical board, Table look (contract 4.4): one row per card, sorted by status, and a row opens in place under itself.
// In the side bar the rows become a dense two-line list. New task is a dialog, or a sheet in the side bar.

// What the table lists, in order: {t, kid} a card, {fold} the Done heading under "All", {runs} the archived runs after Done.
function tableLines(model) {
  const lines = [];
  const all = boardUi.filter === "all";
  for (const g of groupsFor(model, boardUi.filter)) {
    const done = g.key === "done";
    // The heading also shows when only archived runs are behind it, so Restore stays reachable on a board with no Done cards.
    if (done && all && (g.cards.length || renderArchivedSig)) lines.push({ fold: g });
    if (done && all && !boardUi.doneOpen) continue;
    for (const t of g.cards) lines.push({ t, kid: model.kidOf.has(t.id) });
    if (done && renderArchivedSig) lines.push({ runs: true });
  }
  const open = model.open;
  if (open && !lines.some((l) => l.t?.id === open.id)) {
    // A folded run child, opened from its master's run section, has no row of its own: draw it as a kid right after its master.
    const at = lines.findIndex((l) => l.t && foldedKids(l.t).some((c) => c.id === open.id));
    if (at >= 0) lines.splice(at + 1, 0, { t: open, kid: true });
  }
  return lines;
}

function tableHead() {
  // Sorting is fixed (status, Queued first), so the headings are plain text; the sort icon only marks the sorted column.
  const status = attrs(el("th", { className: "c-st" }, el("span", { textContent: "Status" }), icon("sort")), { "aria-sort": "ascending" });
  return el("thead", {}, el("tr", {}, status,
    el("th", { className: "c-task", textContent: "Task" }),
    el("th", { className: "c-agent", textContent: "Agent" }),
    el("th", { className: "c-now", textContent: "Now" }),
    el("th", { className: "c-age", textContent: "Updated" }),
    el("th", { className: "c-act" }, el("span", { className: "vh", textContent: "Actions" }))));
}

function ensureTableState(slots, wide) {
  if (slots.tState) return slots.tState;
  if (wide) {
    const tbody = el("tbody");
    const table = el("table", { className: "tb" }, tableHead(), tbody);
    slots.tState = { table, list: tbody };
  } else {
    const sortline = el("p", { className: "sortline" }, icon("sort"), el("span", { textContent: "Sorted by status, Queued first" }));
    const ul = el("ul", { className: "dense" });
    slots.tState = { sortline, list: ul };
  }
  return slots.tState;
}

// An empty board shows the empty state, and a query or filter that leaves nothing says so. Before the first state
// there are no tasks and model.empty is false: the frame waits with nothing in it.
function updateTableBody(model, mode, slots) {
  const wide = mode === "wide";
  const lines = tableLines(model);
  let lead = null;
  if (!model.tasks.length) {
    lead = model.empty && !model.setup ? (slots.emptyEl || (slots.emptyEl = emptyState())) : null;
  } else if (!groupsFor(model, boardUi.filter).some((g) => g.cards.length)) {
    lead = slots.noneEl || (slots.noneEl = el("p", { className: "none", textContent: "No cards match." }));
  }
  const desired = lead ? [lead] : [];
  if (lines.length) {
    const ts = ensureTableState(slots, wide);
    const wrap = (className, node) => (wide ? el("tr", { className }, el("td", { colSpan: 6 }, node)) : el("li", { className }, node));
    const cardOpts = wide ? { nohead: true } : { nohead: true, brief: true };
    const items = [];
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (l.fold) {
        const open = !!boardUi.doneOpen;
        items.push({ kind: "fold", key: "fold:done", sig: `f:${l.fold.cards.length}:${open ? 1 : 0}`, count: l.fold.cards.length, open });
      } else if (l.runs) {
        items.push({ kind: "runs", key: "runs:done", sig: `a:${renderArchivedSig}` });
      } else {
        items.push({ kind: "row", key: `r:${l.t.id}`, sig: summarySig(l.t, { kid: l.kid, narrow: !wide }), t: l.t, kid: l.kid });
        if (l.t.id === boardUi.sel) {
          items.push({ kind: "card", key: `x:${l.t.id}`, sig: openCardSig(l.t, cardOpts), t: l.t });
          if (cardShowsTerminal(l.t) && activeVisibleCards) activeVisibleCards.add(l.t.id);
        }
      }
    }
    reconcileKeyed(ts.list, items,
      (it) => it.key,
      (it) => it.sig,
      (it) => {
        if (it.kind === "fold") return wrap("tb-fold", groupHead("done", it.count, () => setUi({ doneOpen: !boardUi.doneOpen }), it.open));
        if (it.kind === "runs") return wrap("tb-runs", archivedRuns());
        if (it.kind === "row") {
          const m = summaryOf(it.t);
          return wide ? summaryCells(m, { kid: it.kid }) : summaryRow(m, { narrow: true, kid: it.kid });
        }
        return wrap(wide ? "tb-x" : "row-x", card(it.t, cardOpts));
      });
    if (wide) {
      desired.push(ts.table);
    } else {
      if (lines.some((l) => l.t)) desired.push(ts.sortline);
      desired.push(ts.list);
    }
  }
  syncChildren(slots.body, desired);
}

function tableNewTask() {
  const b = dress(button("New task", openComposer), "b-pri");
  b.classList.add("task-btn");
  b.dataset.focusKey = "new";
  return b;
}

const tableShowComposer = (slots) => slots.layers.forEach((layer) => showLayer(layer, boardUi.compose));

registerLook("table", {
  mount(root, mode) {
    const chips = el("div", { className: "tb-chips" });
    const body = el("div", { className: "tb-body" });
    const main = attrs(el("div", { className: "scroll tb-main" }), { "data-scroll": "main" });
    let slots;
    if (mode === "wide") {
      main.append(el("div", { className: "tb-bar" }, searchBox, chips, el("span", { className: "sp" }), typeof metaLordTopControl === "function" ? metaLordTopControl() : null, themeButton(true), settingsButton(true), tableNewTask()), usageStrip, noticeBox, typeof metaLordCrownControl === "function" ? metaLordCrownControl() : null, body);
      const modal = layerModal("New task", "cmp", closeComposer);
      modal.box.append(composerBox);
      root.append(main, modal.shade, modal.box);
      slots = { chips, body, layers: [modal.shade, modal.box] };
    } else {
      main.append(el("div", { className: "l-top" }, tableNewTask(), el("span", { className: "sp" }), typeof metaLordTopControl === "function" ? metaLordTopControl() : null, themeButton(true), settingsButton(true)), searchBox, chips, usageStrip, noticeBox, typeof metaLordCrownControl === "function" ? metaLordCrownControl() : null, body);
      const sheet = layerSheet("New task", "cmp");
      sheet.append(composerBox);
      root.append(main, sheet);
      slots = { chips, body, layers: [sheet] };
    }
    tableShowComposer(slots); // the frame is mounted at load, before any update, with a composer that may have been open at reload
    return slots;
  },
  update(model, mode, slots) {
    syncFilterChips(slots.chips, model, boardUi.filter, (k) => setUi({ filter: k }));
    updateTableBody(model, mode, slots);
    tableShowComposer(slots);
  },
  search: () => true,
  cardOverlay: () => false,
  toggleOpen: true,
});
