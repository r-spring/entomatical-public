// Entomatical board, Table look (contract 4.4): one row per card, sorted by status, and a row opens in place under itself.
// In the side bar the rows become a dense two-line list. New task is a dialog, or a sheet in the side bar.

// What the table lists, in order: {t, kid} a card, {fold} the Done heading under "All", {runs} the archived runs after Done.
function tableLines(model) {
  const lines = [];
  const all = boardUi.filter === "all";
  for (const g of groupsFor(model, boardUi.filter)) {
    const done = g.key === "done";
    // The heading also shows when only archived runs are behind it, so Restore stays reachable on a board with no Done cards.
    if (done && all && (g.cards.length || state.archived?.length)) lines.push({ fold: g });
    if (done && all && !boardUi.doneOpen) continue;
    for (const t of g.cards) lines.push({ t, kid: model.kidOf.has(t.id) });
    const runs = done ? archivedRuns() : null;
    if (runs) lines.push({ runs });
  }
  const open = model.open;
  if (open && !lines.some((l) => l.t?.id === open.id)) {
    // A folded run child, opened from its master's run section, has no row of its own: draw it as a kid right after its master.
    const at = lines.findIndex((l) => l.t && foldedKids(l.t).some((c) => c.id === open.id));
    if (at >= 0) lines.splice(at + 1, 0, { t: open, kid: true });
  }
  return lines;
}

// The rows of the lines: table rows when wide, list items when narrow. The open card's full view follows its row.
function tableItems(lines, mode) {
  const wide = mode === "wide";
  const wrap = (className, node) => wide ? el("tr", { className }, el("td", { colSpan: 6 }, node)) : el("li", { className }, node);
  return lines.flatMap((l) => {
    if (l.fold) return [wrap("tb-fold", groupHead("done", l.fold.cards.length, () => setUi({ doneOpen: !boardUi.doneOpen }), boardUi.doneOpen))];
    if (l.runs) return [wrap("tb-runs", l.runs)];
    const m = summaryOf(l.t);
    const row = wide ? summaryCells(m, { kid: l.kid }) : summaryRow(m, { narrow: true, kid: l.kid });
    if (l.t.id !== boardUi.sel) return [row];
    return [row, wrap(wide ? "tb-x" : "row-x", card(l.t, wide ? { nohead: true } : { nohead: true, brief: true }))];
  });
}

function tableHead() {
  // Sorting is fixed (status, Needs you first), so the headings are plain text; the sort icon only marks the sorted column.
  const status = attrs(el("th", { className: "c-st" }, el("span", { textContent: "Status" }), icon("sort")), { "aria-sort": "ascending" });
  return el("thead", {}, el("tr", {}, status,
    el("th", { className: "c-task", textContent: "Task" }),
    el("th", { className: "c-agent", textContent: "Agent" }),
    el("th", { className: "c-now", textContent: "Now" }),
    el("th", { className: "c-age", textContent: "Updated" }),
    el("th", { className: "c-act" }, el("span", { className: "vh", textContent: "Actions" }))));
}

function tableList(lines, mode) {
  const items = tableItems(lines, mode);
  if (mode === "wide") return [el("table", { className: "tb" }, tableHead(), el("tbody", {}, ...items))];
  const sortline = lines.some((l) => l.t) ? el("p", { className: "sortline" }, icon("sort"), el("span", { textContent: "Sorted by status, Needs you first" })) : null;
  return [sortline, el("ul", { className: "dense" }, ...items)];
}

// An empty board shows the empty state, and a query or filter that leaves nothing says so. Before the first state
// there are no tasks and model.empty is false: the frame waits with nothing in it.
function tableBody(model, mode) {
  const lines = tableLines(model);
  let lead = null;
  if (!model.tasks.length) lead = model.empty && !model.setup ? emptyState() : null;
  else if (!groupsFor(model, boardUi.filter).some((g) => g.cards.length)) lead = el("p", { className: "none", textContent: "No cards match." });
  return [lead, ...(lines.length ? tableList(lines, mode) : [])].filter(Boolean);
}

function tableNewTask() {
  const b = dress(button("New task", openComposer), "b-pri", "plus");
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
      main.append(el("div", { className: "tb-bar" }, searchBox, chips, el("span", { className: "sp" }), usageButton, settingsButton(true), tableNewTask()), noticeBox, body);
      const modal = layerModal("New task", "cmp", closeComposer);
      modal.box.append(composerBox);
      root.append(main, modal.shade, modal.box);
      slots = { chips, body, layers: [modal.shade, modal.box] };
    } else {
      main.append(el("div", { className: "l-top" }, tableNewTask(), el("span", { className: "sp" }), usageButton, settingsButton(true)), searchBox, chips, noticeBox, body);
      const sheet = layerSheet("New task", "cmp");
      sheet.append(composerBox);
      root.append(main, sheet);
      slots = { chips, body, layers: [sheet] };
    }
    tableShowComposer(slots); // the frame is mounted at load, before any update, with a composer that may have been open at reload
    return slots;
  },
  update(model, mode, slots) {
    slots.chips.replaceChildren(filterChips(model, boardUi.filter, (k) => setUi({ filter: k })));
    slots.body.replaceChildren(...tableBody(model, mode));
    tableShowComposer(slots);
  },
  search: () => true,
  cardOverlay: () => false,
  toggleOpen: true,
});
