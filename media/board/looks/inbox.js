// Entomatical board, Inbox look (contract 4.2): one list grouped by status, Queued first, with the open card beside it.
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
  const b = dress(button("New task", () => openComposer()), "b-pri");
  b.classList.add("task-btn");
  b.dataset.focusKey = "new";
  return b;
}

function inboxNone(text) {
  return el("p", { className: "none", textContent: text });
}

// The rail's filters: All cards, then one per status, each with its count. Persistent DOM updated in place.
function syncInboxNav(slots, model) {
  if (!slots.navItems) {
    slots.navItems = new Map();
    const frag = [];
    for (const k of ["all", ...STATUS_ORDER]) {
      const badge = countBadge(0);
      const b = el("button", { className: "", onclick: () => setUi({ filter: k }) },
        k === "all" ? icon("filter") : statusIcon(k),
        el("span", { textContent: k === "all" ? "All cards" : STATUS_INFO[k].word }),
        badge);
      Object.assign(b.dataset, { filter: k, focusKey: `nav:${k}` });
      attrs(b, { "aria-pressed": "false" });
      slots.navItems.set(k, { b, badge });
      frag.push(el("li", {}, b));
    }
    slots.nav.replaceChildren(...frag);
  }
  for (const [k, { b, badge }] of slots.navItems) {
    const on = boardUi.filter === k;
    const cls = [k === "all" ? "" : STATUS_INFO[k].cls, on ? "on" : ""].filter(Boolean).join(" ");
    if (b.className !== cls) b.className = cls;
    const pressed = String(on);
    if (b.getAttribute("aria-pressed") !== pressed) b.setAttribute("aria-pressed", pressed);
    const n = String(model.counts[k]);
    if (badge.textContent !== n) badge.textContent = n;
  }
}

function ensureInboxGroup(slots, key, narrow) {
  if (!slots.groupMap) slots.groupMap = new Map();
  let g = slots.groupMap.get(key);
  if (!g) {
    const ul = el("ul", { className: narrow ? "srows rows" : "srows" });
    const plainHead = groupHead(key, 0);
    const plainBadge = plainHead.querySelector(".count");
    let toggleHead = null, toggleBtn = null, toggleBadge = null, toggleIcon = null;
    if (key === "done") {
      toggleHead = groupHead("done", 0, () => setUi({ doneOpen: !boardUi.doneOpen }), false);
      toggleBtn = toggleHead.querySelector("button");
      toggleBadge = toggleHead.querySelector(".count");
      toggleIcon = toggleBtn.lastElementChild;
    }
    g = { ul, plainHead, plainBadge, toggleHead, toggleBtn, toggleBadge, toggleIcon, toggleOpen: false, archEl: null, archSig: "" };
    slots.groupMap.set(key, g);
  }
  return g;
}

// Reconciles the grouped list in place, keeping persistent group headings and <ul> containers and only rebuilding changed rows.
function syncInboxList(slots, model, narrow) {
  const nodes = [];
  for (const g of groupsFor(model, boardUi.filter)) {
    const archived = g.key === "done" && !!renderArchivedSig;
    if (!g.cards.length && !archived) continue;
    const rec = ensureInboxGroup(slots, g.key, narrow);
    const countText = String(g.cards.length);
    if (g.key !== "done") {
      if (rec.plainBadge.textContent !== countText) rec.plainBadge.textContent = countText;
      reconcileKeyed(rec.ul, g.cards,
        (t) => t.id,
        (t) => summarySig(t, { narrow, kid: model.kidOf.has(t.id) }),
        (t) => summaryRow(summaryOf(t), { narrow, kid: model.kidOf.has(t.id) }));
      nodes.push(rec.plainHead, rec.ul);
      continue;
    }
    // Done folds, as its column did, and its summaries are built only while it is open; the Done filter shows them whatever the fold
    // says. Archived runs end the group, and keep it on the list when Done has no cards (F114).
    const showBody = boardUi.filter === "done" || boardUi.doneOpen;
    if (boardUi.filter === "done") {
      if (rec.plainBadge.textContent !== countText) rec.plainBadge.textContent = countText;
      nodes.push(rec.plainHead);
    } else {
      if (rec.toggleBadge.textContent !== countText) rec.toggleBadge.textContent = countText;
      const open = !!boardUi.doneOpen;
      if (rec.toggleOpen !== open) {
        rec.toggleOpen = open;
        rec.toggleBtn.setAttribute("aria-expanded", String(open));
        const nextIcon = icon(open ? "down" : "right");
        rec.toggleIcon.replaceWith(nextIcon);
        rec.toggleIcon = nextIcon;
      }
      nodes.push(rec.toggleHead);
    }
    if (showBody) {
      if (g.cards.length) {
        reconcileKeyed(rec.ul, g.cards,
          (t) => t.id,
          (t) => summarySig(t, { narrow, kid: model.kidOf.has(t.id) }),
          (t) => summaryRow(summaryOf(t), { narrow, kid: model.kidOf.has(t.id) }));
        nodes.push(rec.ul);
      }
      if (archived) {
        if (rec.archSig !== renderArchivedSig || !rec.archEl) {
          rec.archEl = archivedRuns();
          rec.archSig = renderArchivedSig;
        }
        if (rec.archEl) nodes.push(rec.archEl);
      }
    }
  }
  if (nodes.length) {
    syncChildren(slots.groups, nodes);
    return;
  }
  if (model.empty) {
    const emptyNode = narrow && !model.setup
      ? (slots.listEmptyEl || (slots.listEmptyEl = emptyState()))
      : (slots.listNoCardsEl || (slots.listNoCardsEl = inboxNone("No cards.")));
    syncChildren(slots.groups, [emptyNode]);
    return;
  }
  if (model.tasks.length) {
    const matchNode = slots.listNoMatchEl || (slots.listNoMatchEl = inboxNone("No cards match."));
    syncChildren(slots.groups, [matchNode]);
    return;
  }
  syncChildren(slots.groups, []);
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
  queueMicrotask(() => { region.scrollTop = top; region._scrollTop = top; });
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
    el("nav", { className: "ib-rail", ariaLabel: "Board" }, inboxNewTask(), nav, usageRail, typeof metaLordTopControl === "function" ? metaLordTopControl() : null, themeButton(false), settingsButton(false)),
    inboxRegion("ib-list", "list", el("div", { className: "ib-find" }, searchBox, noticeBox), typeof metaLordCrownControl === "function" ? metaLordCrownControl() : null, groups),
    insp));
  const slots = { nav, groups, insp, cmp, pane, tops: new Map() };
  inboxShowPane(slots);
  return slots;
}

function inboxUpdateWide(model, slots) {
  inboxPlaceScroll(slots, slots.insp, boardUi.compose ? "cmp" : `card:${model.open?.id ?? ""}`);
  inboxShowPane(slots);
  syncInboxNav(slots, model);
  syncInboxList(slots, model, false);
  // The wide inspector's card pane. The open card is drawn even while the composer covers it, so its terminal is not disposed.
  const fallbackKey = model.empty && !model.setup ? "empty" : model.tasks.length ? "select" : "blank";
  memoCard(slots.pane, model.open, {}, () => (
    model.empty && !model.setup ? [emptyState()] : model.tasks.length ? [inboxNone("Select a card.")] : []
  ), fallbackKey);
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
    el("div", { className: "l-top" }, inboxNewTask(), el("span", { className: "sp" }), typeof metaLordTopControl === "function" ? metaLordTopControl() : null, themeButton(true), settingsButton(true)),
    searchBox, chips, usageStrip, noticeBox, typeof metaLordCrownControl === "function" ? metaLordCrownControl() : null, groups);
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
  syncFilterChips(slots.chips, model, boardUi.filter, (k) => setUi({ filter: k }));
  syncInboxList(slots, model, true);
  memoCard(slots.pane, model.open, {}, null, "blank");
}

registerLook("inbox", {
  mount: (root, mode) => (mode === "wide" ? inboxMountWide(root) : inboxMountNarrow(root)),
  update: (model, mode, slots) => (mode === "wide" ? inboxUpdateWide(model, slots) : inboxUpdateNarrow(model, slots)),
  search: () => true,
  cardOverlay: (mode) => mode === "narrow",
  toggleOpen: false,
});
