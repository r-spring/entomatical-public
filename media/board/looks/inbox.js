// Entomatical board, Inbox look (contract 4.2): one list grouped by status, Needs you first, with the open card beside it.
// Wide: three panes that each scroll by themselves: the rail (New task, a filter per status, usage, Settings), the list, and the
// inspector, which shows the open card or, while New task is open, the composer. Narrow: one page at a time, the list, the open card
// or the composer, the last two with a "Board" bar back to the list.

// A scroll region of the frame; the shell keeps its scrollTop across redraws by its data-scroll key.
function inboxRegion(className, key, ...kids) {
  const region = el("div", { className }, ...kids);
  region.dataset.scroll = key;
  return region;
}

function inboxNewTask() {
  const b = dress(button("New task", () => openComposer()), "b-pri", "plus");
  b.dataset.focusKey = "new";
  return b;
}

function inboxNone(text) {
  return el("p", { className: "none", textContent: text });
}

// The rail's filters: All cards, then one per status, each with its count. The pressed one is the list's filter.
function inboxNavItems(model) {
  return ["all", ...STATUS_ORDER].map((k) => {
    const on = boardUi.filter === k;
    const cls = [k === "all" ? "" : STATUS_INFO[k].cls, on ? "on" : ""].filter(Boolean).join(" ");
    const b = el("button", { className: cls, onclick: () => setUi({ filter: k }) },
      k === "all" ? icon("filter") : statusIcon(k),
      el("span", { textContent: k === "all" ? "All cards" : STATUS_INFO[k].word }),
      countBadge(model.counts[k]));
    Object.assign(b.dataset, { filter: k, focusKey: `nav:${k}` });
    attrs(b, { "aria-pressed": String(on) });
    return el("li", {}, b);
  });
}

function inboxRows(cards, model, narrow) {
  return el("ul", { className: narrow ? "srows rows" : "srows" },
    ...cards.map((t) => summaryRow(summaryOf(t), { narrow, kid: model.kidOf.has(t.id) })));
}

// One status group: its heading, then its rows. A group with no cards is left out.
function inboxGroup(g, model, narrow) {
  const archived = g.key === "done" && state.archived?.length > 0;
  if (!g.cards.length && !archived) return [];
  if (g.key !== "done") return [groupHead(g.key, g.cards.length), inboxRows(g.cards, model, narrow)];
  // Done folds, as its column did, and its summaries are built only while it is open; the Done filter shows them whatever the fold
  // says. Archived runs end the group, and keep it on the list when Done has no cards (F114).
  const rows = () => [g.cards.length ? inboxRows(g.cards, model, narrow) : null, archivedRuns()].filter(Boolean);
  if (boardUi.filter === "done") return [groupHead("done", g.cards.length), ...rows()];
  const head = groupHead("done", g.cards.length, () => setUi({ doneOpen: !boardUi.doneOpen }), boardUi.doneOpen);
  return boardUi.doneOpen ? [head, ...rows()] : [head];
}

// The list under the filter, or a line saying why it is empty. Before the first state there are no cards and nothing to say.
function inboxList(model, narrow) {
  const nodes = groupsFor(model, boardUi.filter).flatMap((g) => inboxGroup(g, model, narrow));
  if (nodes.length) return nodes;
  if (model.empty) return [narrow && !model.setup ? emptyState() : inboxNone("No cards.")];
  return model.tasks.length ? [inboxNone("No cards match.")] : [];
}

// The wide inspector's card pane. The open card is drawn even while the composer covers it, so its terminal is not disposed.
function inboxPane(model) {
  if (model.open) return [card(model.open)];
  if (model.empty && !model.setup) return [emptyState()];
  return model.tasks.length ? [inboxNone("Select a card.")] : [];
}

// The shell's keepScroll puts each scroll region back where it was after a redraw. When a region starts to show another view (another
// card, the composer, or the list again after a pushed page), it goes instead to where that view was last left, or to the top. Queued,
// because keepScroll restores after update returns, and the list page was hidden while a page covered it, so keepScroll held nothing.
function inboxPlaceScroll(slots, region, view) {
  if (slots.view === view) return;
  if (slots.region) slots.tops.set(slots.view, slots.region.scrollTop);
  slots.view = view;
  slots.region = region;
  const top = slots.tops.get(view) || 0;
  queueMicrotask(() => { region.scrollTop = top; });
}

// Wide: the composer takes the inspector while it is open; the open card comes back when it closes.
function inboxShowPane(slots) {
  showLayer(slots.cmp, boardUi.compose);
  showLayer(slots.pane, !boardUi.compose);
}

function inboxMountWide(root) {
  const nav = el("ul", { className: "ib-nav" });
  const groups = el("div", { className: "ib-groups" });
  const cmp = el("div", { className: "ib-cmp" }, composerBox);
  const pane = el("div", { className: "ib-card" });
  const insp = inboxRegion("ib-insp", "insp", cmp, pane);
  root.append(el("div", { className: "ib" },
    el("nav", { className: "ib-rail", ariaLabel: "Board" }, inboxNewTask(), nav, usageRail, settingsButton(false)),
    inboxRegion("ib-list", "list", el("div", { className: "ib-find" }, searchBox, noticeBox), groups),
    insp));
  const slots = { nav, groups, insp, cmp, pane, tops: new Map() };
  inboxShowPane(slots);
  return slots;
}

function inboxUpdateWide(model, slots) {
  inboxPlaceScroll(slots, slots.insp, boardUi.compose ? "cmp" : `card:${model.open?.id ?? ""}`);
  inboxShowPane(slots);
  slots.nav.replaceChildren(...inboxNavItems(model));
  slots.groups.replaceChildren(...inboxList(model, false));
  slots.pane.replaceChildren(...inboxPane(model));
}

// Narrow: exactly one page shows.
function inboxShowPage(slots, page) {
  for (const p of [slots.listPage, slots.cardPage, slots.cmpPage]) showLayer(p, p === page);
}

function inboxMountNarrow(root) {
  const chips = el("div", { className: "ib-chips" });
  const groups = el("div", { className: "ib-groups" });
  const pane = el("div", { className: "ib-card" });
  const listPage = inboxRegion("scroll ib-page", "main",
    el("div", { className: "l-top" }, inboxNewTask(), el("span", { className: "sp" }), usageButton, settingsButton(true)),
    searchBox, chips, noticeBox, groups);
  const cardPage = inboxRegion("scroll ib-page", "page", pageBar(() => closeCard()), pane);
  const cmpPage = inboxRegion("scroll ib-page", "cmp", pageBar(() => closeComposer()), composerBox);
  root.append(listPage, cardPage, cmpPage);
  const slots = { listPage, cardPage, cmpPage, chips, groups, pane, tops: new Map() };
  inboxShowPage(slots, boardUi.compose ? cmpPage : listPage);
  return slots;
}

function inboxUpdateNarrow(model, slots) {
  const page = boardUi.compose ? slots.cmpPage : model.open ? slots.cardPage : slots.listPage;
  inboxPlaceScroll(slots, page, page === slots.cmpPage ? "cmp" : page === slots.listPage ? "list" : `card:${model.open.id}`);
  inboxShowPage(slots, page);
  slots.chips.replaceChildren(filterChips(model, boardUi.filter, (k) => setUi({ filter: k })));
  slots.groups.replaceChildren(...inboxList(model, true));
  slots.pane.replaceChildren(...(model.open ? [card(model.open)] : []));
}

registerLook("inbox", {
  mount: (root, mode) => (mode === "wide" ? inboxMountWide(root) : inboxMountNarrow(root)),
  update: (model, mode, slots) => (mode === "wide" ? inboxUpdateWide(model, slots) : inboxUpdateNarrow(model, slots)),
  search: () => true,
  cardOverlay: (mode) => mode === "narrow",
  toggleOpen: false,
});
