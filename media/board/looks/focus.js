// Entomatical board, Focus look (contract 4.3): the card that waits on you fills the board, the other cards are a short list beside it
// (below it in the side bar), and New task is docked at the bottom. Loaded after shell.js; at load it only registers itself.

// The word after each count in the summary line, as textContent literals so the parity check (tools/parity.js) reads them.
const FOCUS_COUNT_WORDS = { "needs-input": { textContent: "need you" }, review: { textContent: "to review" }, running: { textContent: "running" }, queued: { textContent: "queued" } };
// The groups listed beside the hero, in this order. Needs you and Review are the queue the hero and Up next show.
const FOCUS_SIDE_GROUPS = ["running", "queued", "done"];

function focusCounts(model) {
  return Object.entries(FOCUS_COUNT_WORDS).map(([key, word]) =>
    el("span", { className: `f-ct ${STATUS_INFO[key].cls}${model.counts[key] ? "" : " zero"}` }, el("b", { textContent: String(model.counts[key]) }), el("span", word)));
}

// The hero's card: the open card, else the waiting card at boardUi.idx (wrapping both ways), else none.
function focusCurrent(model) {
  const q = model.queue.length;
  return model.open || (q ? model.queue[((boardUi.idx % q) + q) % q] : null);
}

// Previous and Next step through the waiting cards and wrap. They clear the open card, so the queue position decides the hero;
// from a card that is not waiting they count from the first waiting card.
function focusPager(model, at) {
  const q = model.queue.length;
  const step = (by) => setUi({ sel: null, idx: (Math.max(at, 0) + by + q) % q });
  const prev = attrs(iconButton("Previous card", "cl", () => step(-1)), { "data-focus-key": "pager:prev" });
  const next = attrs(iconButton("Next card", "right", () => step(1)), { "data-focus-key": "pager:next" });
  prev.disabled = next.disabled = q === 0;
  return el("span", { className: "pager" }, prev, el("span", { textContent: at >= 0 ? `${at + 1} of ${q} waiting on you` : "Not waiting on you" }), next);
}

function focusRows(model, tasks) {
  return el("ul", { className: "srows rows" }, ...tasks.map((t) => summaryRow(summaryOf(t), { narrow: true, kid: model.kidOf.has(t.id) })));
}

// First column: the hero, or a note when nothing waits and no card is open; then the rest of the queue as Up next.
function focusQueueColumn(model, cur) {
  const lead = cur
    ? el("article", { className: "hero" }, card(cur, { brief: true, pager: focusPager(model, model.queue.indexOf(cur)) }))
    : el("div", { className: "f-idle" }, el("h3", { textContent: "Nothing waits on you" }), el("p", { textContent: "Open a card from the lists to see it here." }));
  const rest = model.queue.filter((t) => t !== cur);
  if (!rest.length) return [lead];
  return [lead, el("h3", { className: "grp" }, el("span", { textContent: "Up next" }), countBadge(rest.length)), focusRows(model, rest)];
}

// Second column: Running, Queued and Done without the hero. A count still includes the hero. Done builds its rows, then the
// archived runs, only while it is open.
function focusSideGroups(model, cur) {
  return FOCUS_SIDE_GROUPS.flatMap((key) => {
    const group = model.groups.find((g) => g.key === key);
    const rest = group.cards.filter((t) => t !== cur);
    if (key !== "done") return [groupHead(key, group.cards.length), rest.length ? focusRows(model, rest) : null];
    const open = boardUi.doneOpen;
    return [groupHead(key, group.cards.length, () => setUi({ doneOpen: !boardUi.doneOpen }), open),
      open && rest.length ? focusRows(model, rest) : null, open ? archivedRuns() : null];
  }).filter(Boolean);
}

function focusBody(model, mode) {
  // No tasks: the empty state once the first state has come; before it, the frame alone (contract A1).
  if (!model.tasks.length) return model.empty && !model.setup ? [emptyState()] : [];
  const cur = focusCurrent(model), first = focusQueueColumn(model, cur), second = focusSideGroups(model, cur);
  if (mode === "narrow") return [...first, ...second];
  return [el("div", { className: "f-grid" }, el("div", { className: "f-col" }, ...first), el("div", { className: "f-col" }, ...second))];
}

// The dock shows the New task bar while the composer is shut and the composer itself while it is open.
function paintFocusDock(slots) {
  slots.dock.classList.toggle("open", boardUi.compose);
  showLayer(slots.mini, !boardUi.compose);
  showLayer(slots.panel, boardUi.compose);
}

// Task settings repeats the composer's account, model, effort and permission picks; a Bypass pick is marked.
function paintDockSettings(slots) {
  const picks = [accountBox, modelBox, effortBox, permissionBox].filter((box) => box.selectedIndex >= 0);
  const words = picks.map((box) => box.options[box.selectedIndex].textContent);
  slots.settings.title = words.join(" · ");
  slots.settingsText.replaceChildren(...picks.flatMap((box, i) => {
    const part = box === permissionBox && box.value === "bypass" ? el("span", { className: "warn", textContent: words[i] }) : words[i];
    return i ? [" · ", part] : [part];
  }));
}

registerLook("focus", {
  mount(root, mode) {
    const wide = mode === "wide";
    const counts = el("div", { className: "f-counts" }), body = el("div", { className: "f-body" });
    const head = wide
      ? [el("div", { className: "f-sum" }, counts, el("span", { className: "sp" }), usageButton, settingsButton(false))]
      : [el("div", { className: "l-top" }, usageButton, el("span", { className: "sp" }), settingsButton(true)), el("div", { className: "f-sum" }, counts)];
    const main = attrs(el("div", { className: "scroll f-main" }, ...head, noticeBox, body), { "data-scroll": "main" });
    const newbar = attrs(el("button", { className: "newbar", onclick: () => openComposer() },
      icon("plus"), el("span", { textContent: wide ? "New task: describe the work…" : "New task…" })), { "data-focus-key": "new" });
    const settingsText = wide ? el("span") : null;
    const settings = wide ? el("button", { className: "dock-set", ariaLabel: "Task settings", onclick: () => openComposer() }, settingsText, icon("up")) : null;
    const mini = el("div", { className: "dock-mini" }, newbar, settings);
    const panel = el("div", { className: "dock-panel" }, composerBox);
    const dock = attrs(el("div", { className: "dock" }, mini, panel), { "data-scroll": "dock" });
    root.append(main, dock);
    const slots = { counts, body, dock, mini, panel, settings, settingsText };
    paintFocusDock(slots);
    return slots;
  },
  update(model, mode, slots) {
    slots.counts.replaceChildren(...focusCounts(model));
    slots.body.replaceChildren(...focusBody(model, mode));
    paintFocusDock(slots);
  },
  sync(mode, slots) {
    if (slots.settings) paintDockSettings(slots);
  },
  search: () => false,
  cardOverlay: () => false,
  toggleOpen: false,
});
