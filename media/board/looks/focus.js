// Entomatical board, Focus look (contract 4.3): the card that waits on you fills the board, the other cards are a short list beside it
// (below it in the side bar), and New task is docked at the bottom. Loaded after shell.js; at load it only registers itself.

// The word after each count in the summary line, as textContent literals so the parity check (tools/parity.js) reads them.
// In the board's status order (STATUS_ORDER in ui.js).
const FOCUS_COUNT_WORDS = { queued: { textContent: "queued" }, running: { textContent: "running" }, review: { textContent: "to review" }, "needs-input": { textContent: "need you" } };
// The groups listed beside the hero, in this order. Needs you and Review are the queue the hero and Up next show.
const FOCUS_SIDE_GROUPS = ["queued", "running", "done"];

function syncFocusCounts(slots, model) {
  if (!slots.countMap) {
    slots.countMap = new Map();
    const items = [];
    for (const [key, word] of Object.entries(FOCUS_COUNT_WORDS)) {
      const b = el("b", { textContent: "0" });
      const span = el("span", { className: `f-ct ${STATUS_INFO[key].cls} zero` }, b, el("span", word));
      slots.countMap.set(key, { span, b, baseCls: `f-ct ${STATUS_INFO[key].cls}` });
      items.push(span);
    }
    slots.counts.replaceChildren(...items);
  }
  for (const [key, rec] of slots.countMap) {
    const n = model.counts[key];
    rec.span.classList.toggle("zero", !n);
    const text = String(n);
    if (rec.b.textContent !== text) rec.b.textContent = text;
  }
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

function ensureFocusState(slots) {
  if (slots.fState) return slots.fState;
  const firstCol = el("div", { className: "f-col" });
  const secondCol = el("div", { className: "f-col" });
  const grid = el("div", { className: "f-grid" }, firstCol, secondCol);
  const idle = el("div", { className: "f-idle" }, el("h3", { textContent: "Nothing waits on you" }), el("p", { textContent: "Open a card from the lists to see it here." }));
  const upNextBadge = countBadge(0);
  const upNextHead = el("h3", { className: "grp" }, el("span", { textContent: "Up next" }), upNextBadge);
  const upNextUl = el("ul", { className: "srows rows" });
  const side = new Map();
  for (const key of FOCUS_SIDE_GROUPS) {
    const ul = el("ul", { className: "srows rows" });
    let head, badge, btn = null, chev = null;
    if (key === "done") {
      head = groupHead("done", 0, () => setUi({ doneOpen: !boardUi.doneOpen }), false);
      btn = head.querySelector("button");
      badge = head.querySelector(".count");
      chev = btn.lastElementChild;
    } else {
      head = groupHead(key, 0);
      badge = head.querySelector(".count");
    }
    side.set(key, { head, badge, btn, chev, open: false, ul, archEl: null, archSig: "" });
  }
  slots.fState = { grid, firstCol, secondCol, idle, upNextHead, upNextBadge, upNextUl, side, heroCache: null };
  return slots.fState;
}

function syncFocusRows(ul, model, tasks) {
  reconcileKeyed(ul, tasks,
    (t) => t.id,
    (t) => summarySig(t, { narrow: true, kid: model.kidOf.has(t.id) }),
    (t) => summaryRow(summaryOf(t), { narrow: true, kid: model.kidOf.has(t.id) }));
}

function updateFocusBody(model, mode, slots) {
  // No tasks: the empty state once the first state has come; before it, the frame alone (contract A1).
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
  const f = ensureFocusState(slots);
  const cur = focusCurrent(model);
  let lead;
  if (cur) {
    const at = model.queue.indexOf(cur);
    const pagerSig = `${at}/${model.queue.length}`;
    const sig = openCardSig(cur, { brief: true, pagerSig });
    const prev = f.heroCache;
    if (prev && prev.id === cur.id && prev.sig === sig) {
      lead = prev.node;
      if (cardShowsTerminal(cur) && activeVisibleCards) activeVisibleCards.add(cur.id);
    } else {
      lead = el("article", { className: "hero" }, card(cur, { brief: true, pager: focusPager(model, at) }));
      f.heroCache = { id: cur.id, sig, node: lead };
    }
  } else {
    f.heroCache = null;
    lead = f.idle;
  }

  const first = [lead];
  const restQueue = model.queue.filter((t) => t !== cur);
  if (restQueue.length) {
    const countText = String(restQueue.length);
    if (f.upNextBadge.textContent !== countText) f.upNextBadge.textContent = countText;
    syncFocusRows(f.upNextUl, model, restQueue);
    first.push(f.upNextHead, f.upNextUl);
  }

  // Second column: Running, Queued and Done without the hero. A count still includes the hero. Done builds its rows, then the
  // archived runs, only while it is open.
  const second = [];
  for (const key of FOCUS_SIDE_GROUPS) {
    const group = model.byKey[key];
    const rec = f.side.get(key);
    const countText = String(group.cards.length);
    if (rec.badge.textContent !== countText) rec.badge.textContent = countText;
    const rest = group.cards.filter((t) => t !== cur);
    if (key !== "done") {
      second.push(rec.head);
      if (rest.length) {
        syncFocusRows(rec.ul, model, rest);
        second.push(rec.ul);
      }
      continue;
    }
    const open = !!boardUi.doneOpen;
    if (rec.open !== open) {
      rec.open = open;
      rec.btn.setAttribute("aria-expanded", String(open));
      const nextIcon = icon(open ? "down" : "right");
      rec.chev.replaceWith(nextIcon);
      rec.chev = nextIcon;
    }
    second.push(rec.head);
    if (open) {
      if (rest.length) {
        syncFocusRows(rec.ul, model, rest);
        second.push(rec.ul);
      }
      if (renderArchivedSig) {
        if (rec.archSig !== renderArchivedSig || !rec.archEl) {
          rec.archEl = archivedRuns();
          rec.archSig = renderArchivedSig;
        }
        if (rec.archEl) second.push(rec.archEl);
      }
    }
  }

  if (mode === "narrow") {
    syncChildren(slots.body, [...first, ...second]);
  } else {
    syncChildren(f.firstCol, first);
    syncChildren(f.secondCol, second);
    syncChildren(slots.body, [f.grid]);
  }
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
  const title = words.join(" · ");
  const sig = `${title}|${permissionBox.value === "bypass" ? 1 : 0}`;
  if (slots.lastDockSettingsSig === sig) return;
  slots.lastDockSettingsSig = sig;
  slots.settings.title = title;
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
      ? [el("div", { className: "f-sum" }, counts, el("span", { className: "sp" }), typeof metaLordTopControl === "function" ? metaLordTopControl() : null, themeButton(false), settingsButton(false))]
      : [el("div", { className: "l-top" }, counts, el("span", { className: "sp" }), typeof metaLordTopControl === "function" ? metaLordTopControl() : null, themeButton(true), settingsButton(true))];
    const main = attrs(el("div", { className: "scroll f-main" }, ...head, usageStrip, noticeBox, typeof metaLordCrownControl === "function" ? metaLordCrownControl() : null, body), { "data-scroll": "main" });
    const newbar = attrs(el("button", { className: "newbar task-btn", onclick: () => openComposer() }, el("span", { textContent: "New task" })), { "data-focus-key": "new" });
    const settingsText = wide ? el("span") : null;
    const settings = wide ? el("button", { className: "dock-set", ariaLabel: "Task settings", onclick: () => openComposer() }, settingsText, icon("up")) : null;
    const mini = el("div", { className: "dock-mini" }, newbar, settings ? el("span", { className: "sp" }) : null, settings);
    const panel = el("div", { className: "dock-panel" }, composerBox);
    const dock = attrs(el("div", { className: "dock" }, mini, panel), { "data-scroll": "dock" });
    root.append(main, dock);
    const slots = { counts, body, dock, mini, panel, settings, settingsText };
    paintFocusDock(slots);
    return slots;
  },
  update(model, mode, slots) {
    syncFocusCounts(slots, model);
    updateFocusBody(model, mode, slots);
    paintFocusDock(slots);
  },
  sync(mode, slots) {
    if (slots.settings) paintDockSettings(slots);
  },
  search: () => false,
  cardOverlay: () => false,
  toggleOpen: false,
});
