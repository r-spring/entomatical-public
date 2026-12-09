// Entomatical board, shell: the frame every look draws into, the board's own UI state (saved beside the drafts), the board model,
// the layers, the search box, the notice and the accounts popover, and the clicks, keys and resizes all looks share. Loaded after
// card-parts.js and before the looks, which register themselves here.
const LOOK_NAMES = ["lanes", "inbox", "focus", "table"];
let NARROW_BELOW = 720; // F178: entomatical.appearance.narrowWidth (applyAppearance)
const LOOK_IMPLS = {};
let lookOverride = null, modeOverride = null;
// Which card is open, the composer and accounts layers, the narrow Lanes filter, the filter, the search, the Focus position and whether Done
// is open. All but accounts, filtersOpen and the dismissed notice survive a reload.
const boardUi = {
  sel: null, compose: false, accounts: false, accountsProvider: "", tab: "", filter: "all", query: "", idx: 0, doneOpen: false, dismissed: "",
  pinned: [],
  folded: [], // the lanes folded to a rail by hand in wide Lanes (lanes.js); Done has doneOpen
  provider: "", account: "", stateFilter: "", filtersOpen: false,
  metaLordOpen: false, metaLordTab: "chat", metaLordDockOpen: false,
};
// Saved keys this build no longer has (seen, seenReady, digestDismissed from the removed away digest) are read past.
for (const [key, value] of Object.entries(savedDrafts.boardUi || {})) {
  if (!(key in boardUi)) continue;
  if (key === "sel" && typeof value === "string") boardUi.sel = value;
  else if ((key === "pinned" || key === "folded") && Array.isArray(value)) boardUi[key] = value.filter((x) => typeof x === "string");
  else if (key === "stateFilter" && value === "unread") boardUi.stateFilter = ""; // the removed Unread only filter
  else if (key === "tab" && typeof value === "string") boardUi.tab = savedDrafts.boardUi?.tabFilter ? value : "";
  else if (typeof value === typeof boardUi[key]) boardUi[key] = value;
}
let lastMode = "wide", lastWidth = 0; // the mode last measured: a hidden webview measures 0 wide and keeps it
let composerOpener = null, accountsOpener = null, accountsOpenerKey = ""; // what had focus when the layer opened; it gets focus back when the layer shuts

const isShown = (node) => node.getClientRects().length > 0;
const firstShown = (selector) => [...document.querySelectorAll(selector)].find(isShown);

// FR-04: aria-live="polite" status announcer for keyboard actions, pinning and filters.
const liveAnnouncer = attrs(el("div", { className: "vh", role: "status" }), { "aria-live": "polite", "aria-atomic": "true" });
document.body.append(liveAnnouncer);
function announce(text) {
  if (!text) return;
  liveAnnouncer.textContent = "";
  queueMicrotask(() => { liveAnnouncer.textContent = text; });
}

let STALE_WAIT_MS = 60 * 60_000; // F178: entomatical.cards.staleAfterMinutes (applyAppearance)

// FR-04: pinning persisted in boardUi.pinned.
const isPinned = (id) => boardUi.pinned.includes(id);
function togglePin(id) {
  const t = renderTasksById.get(id);
  if (isPinned(id)) {
    boardUi.pinned = boardUi.pinned.filter((x) => x !== id);
    if (t) announce(`Unpinned ${t.title}`);
  } else {
    boardUi.pinned = [id, ...boardUi.pinned];
    if (t) announce(`Pinned ${t.title}`);
  }
  saveBoardUi();
  render();
}

// FR-07: long-waiting & stale visibility (never stops or completes work from staleness alone).
function waitingAgeMs(t) {
  const base = Date.parse(t.statusAt || t.updatedAt || t.createdAt);
  return Number.isFinite(base) ? Math.max(0, Date.now() - base) : 0;
}
function isStaleCard(t) {
  if (!t || t.status === "done") return false;
  const col = columnOf(t);
  if ((col === "review" || col === "needs-input") && waitingAgeMs(t) >= STALE_WAIT_MS) return true;
  if (t.status === "running" && quietMinutes(t) >= QUIET_FROM) return true;
  return false;
}
function isWaitingOrBlocked(t) {
  if (!t || t.status === "done") return false;
  return columnOf(t) === "needs-input" || !!t.waiting || !!t.stepHold || !!t.queueWait || !!t.blocked || !!t.waitsForReset
    || !!t.profileBlocked || !!t.takeoverAsk || (waitingOn.get(t.id) || 0) > 0;
}
function activeExtraFilterCount() {
  return (boardUi.provider ? 1 : 0) + (boardUi.account ? 1 : 0) + (boardUi.stateFilter ? 1 : 0);
}

function savedBoardUi() {
  const { sel, compose, tab, filter, query, idx, doneOpen, pinned, folded, provider, account, stateFilter, metaLordOpen, metaLordTab, metaLordDockOpen } = boardUi;
  return { sel, compose, tab, tabFilter: true, filter, query, idx, doneOpen, pinned, folded, provider, account, stateFilter, metaLordOpen, metaLordTab, metaLordDockOpen, look: currentLook() };
}
function saveBoardUi() {
  vscode.setState({ ...(vscode.getState?.() || {}), boardUi: savedBoardUi() });
}
function setUi(patch) {
  Object.assign(boardUi, patch);
  saveBoardUi();
  render();
}

/** Focuses the card's session or in-card terminal when the user selects it, matching the Focus action (card.js). */
function focusCard(t) {
  const live = renderLiveSet.has(t.id);
  const firstTurn = renderFirstTurnSet.has(t.id);
  const panelFirstTurn = renderPanelFirstTurnSet.has(t.id);
  const review = turnEnded(t);
  const inPanel = inProviderPanel(t);
  if (review || live && (!firstTurn || panelFirstTurn)) {
    if (t.cliEditorTab || t.vscodeTerminal || inPanel) send("open", { id: t.id, sentAt: Date.now(), quiet: true });
    else if ((isAcpTask(t) && t.cardTerminalStarted) || t.cardTerminal) requestAnimationFrame(() => cardTerminals?.focus(t.id));
    else if (review || !t.idleBackground) send("open", { id: t.id, sentAt: Date.now(), quiet: true });
    return;
  }
  if (inPanel || (columnOf(t) === "needs-input" && (t.sessionId || t.codexEditor))) {
    send("open", { id: t.id, sentAt: Date.now(), quiet: true });
  }
}

function openCard(id, { toggle, focus } = {}) {
  const t = renderTasksById.get(id) || (state.tasks || []).find((x) => x.id === id);
  if (!t) return false;
  if (toggle && boardUi.sel === id) { closeCard(); return true; }
  setUi({ sel: id, compose: false, accounts: false, filtersOpen: false });
  announce(`Opened ${t.title}`);
  if (focus) focusCard(t);
  return true;
}
function closeCard() {
  const id = boardUi.sel;
  setUi({ sel: null });
  announce("Closed card");
  if (id) firstShown(`[data-focus-key="tt:${CSS.escape(id)}"]`)?.focus();
}
// Lanes, and every look in the side bar, show the composer where the card would be, so it shuts the card; wide Inbox, Focus and
// Table keep the card beside it.
function openComposer() {
  const active = document.activeElement;
  if (active && active !== document.body && !composerBox.contains(active)) composerOpener = active;
  setUi({ compose: true, accounts: false, filtersOpen: false, ...(currentMode() === "wide" && currentLook() !== "lanes" ? {} : { sel: null }) });
  grow(promptBox);
  ((taskForm.hidden && planSetup?.element) || promptBox).focus();
}
function closeComposer() {
  const opener = composerOpener;
  composerOpener = null;
  setUi({ compose: false });
  (opener && isShown(opener) ? opener : firstShown('[data-focus-key="new"]'))?.focus();
}
function toggleAccounts(open = !boardUi.accounts, provider = undefined) {
  if (provider !== undefined) {
    if (boardUi.accounts && boardUi.accountsProvider === provider && open !== true) {
      open = false;
    } else {
      open = true;
    }
  }
  const nextProvider = open ? (provider !== undefined ? provider : boardUi.accountsProvider) : "";
  if (open && !boardUi.accounts) {
    accountsOpener = document.activeElement;
    accountsOpenerKey = accountsOpener?.dataset?.focusKey || "";
  }
  setUi({ accounts: open, accountsProvider: nextProvider, ...(open ? { filtersOpen: false } : {}) });
  if (open) accountsBox.querySelector("button:not(:disabled)")?.focus(); // while usage refreshes, its button is disabled
  else {
    const opener = accountsOpener, openerKey = accountsOpenerKey;
    accountsOpener = null; accountsOpenerKey = "";
    [opener, openerKey && firstShown(`[data-focus-key="${CSS.escape(openerKey)}"]`), usageButton, allAccounts].find((b) => b && isShown(b))?.focus();
  }
}

// A look whose file did not load is never chosen, so the board falls back to Lanes.
const knownLook = (name) => (LOOK_NAMES.includes(name) && LOOK_IMPLS[name] ? name : null);
function currentLook() {
  return knownLook(lookOverride) ?? knownLook(state.look) ?? knownLook(savedDrafts.boardUi?.look) ?? "lanes";
}
function currentMode() {
  if (modeOverride != null) return modeOverride;
  if (!lastWidth) {
    const width = boardRoot.clientWidth;
    if (width) { lastWidth = width; lastMode = width < NARROW_BELOW ? "narrow" : "wide"; }
  }
  return lastMode;
}
// Test hooks: draw a look or a mode whatever the setting and the width say. null goes back to them.
function setLookOverride(look) {
  lookOverride = look;
  render();
}
function setModeOverride(mode) {
  modeOverride = mode;
  render();
}
function registerLook(name, impl) {
  LOOK_IMPLS[name] = impl;
}

// Every word of the query must be found in the card's title, session, id, account, model, status word or provider.
function matchesQuery(t, q) {
  const words = Array.isArray(q) ? q : String(q || "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const text = [t.title, sessionShort(t), t.id, t.account, modelText(t), t.sessionModelLabel, STATUS_INFO[columnOf(t)]?.word, providerLabel(t)]
    .filter(Boolean).join("\n").toLowerCase();
  for (let i = 0; i < words.length; i++) if (!text.includes(words[i])) return false;
  return true;
}
function matchesExtraFilters(t) {
  if (boardUi.provider && providerKey(t) !== boardUi.provider) return false;
  if (boardUi.account && (t.account || "") !== boardUi.account) return false;
  if (boardUi.stateFilter === "waiting" && !isWaitingOrBlocked(t)) return false;
  if (boardUi.stateFilter === "stale" && !isStaleCard(t)) return false;
  if (boardUi.stateFilter === "pinned" && !isPinned(t.id)) return false;
  return true;
}
// Pinned first, then newest first, one group at a time: a child sits right after its parent only when both are in the group,
// otherwise it is ranked on its own. The ids drawn after their parent go into kidOf.
// Review and Needs you are the exception (the user, 8 December 2026): the card that has sat there longest comes first, by the
// clock its "In Review" or "Waiting" age reads (waitingAgeMs); the older card wins a tie.
function groupOrder(here, kidOf, key) {
  if (here.length <= 1) return here.slice();
  const longestFirst = key === "review" || key === "needs-input";
  const since = (t) => parseTs(t.statusAt || t.updatedAt || t.createdAt) || 0;
  const byPinThenNewest = (a, b) => {
    const ap = isPinned(a.id) ? 1 : 0, bp = isPinned(b.id) ? 1 : 0;
    if (ap !== bp) return bp - ap;
    if (longestFirst) return since(a) - since(b) || (parseTs(a.createdAt) || 0) - (parseTs(b.createdAt) || 0);
    return parseTs(b.updatedAt) - parseTs(a.updatedAt);
  };
  const hereIds = new Set();
  for (let i = 0; i < here.length; i++) hereIds.add(here[i].id);
  const hereByParent = new Map();
  const roots = [];
  for (let i = 0; i < here.length; i++) {
    const t = here[i];
    if (t.parentId && hereIds.has(t.parentId)) {
      let list = hereByParent.get(t.parentId);
      if (!list) { list = []; hereByParent.set(t.parentId, list); }
      list.push(t);
    } else roots.push(t);
  }
  const cards = [];
  const visited = new Set();
  const visit = (t) => {
    if (visited.has(t.id)) return;
    visited.add(t.id);
    cards.push(t);
    if (hereIds.has(t.parentId)) kidOf.add(t.id);
    const kids = hereByParent.get(t.id);
    if (kids) {
      if (kids.length > 1) kids.sort(byPinThenNewest);
      for (let i = 0; i < kids.length; i++) visit(kids[i]);
    }
  };
  if (roots.length > 1) roots.sort(byPinThenNewest);
  for (let i = 0; i < roots.length; i++) visit(roots[i]);
  return cards;
}
// What every look draws from (contract 2.9). Run children folded into their master's run row are in no group.
function boardModel(look, mode) {
  const tasks = state.tasks || [];
  const impl = LOOK_IMPLS[look];
  const hasSearch = !!impl?.search?.(mode) && (!impl.searchOnRequest || hostSearch); // Lanes: only while the host's box is open
  const query = hasSearch ? boardUi.query : "";
  const words = query ? String(query).toLowerCase().split(/\s+/).filter(Boolean) : null;
  const hasWords = !!(words && words.length);
  const hasExtra = hasSearch && !!(boardUi.provider || boardUi.account || boardUi.stateFilter);
  const folded = hiddenChildren();
  const kidOf = new Set();
  const buckets = Object.create(null);
  for (let i = 0; i < STATUS_ORDER.length; i++) buckets[STATUS_ORDER[i]] = [];
  let staleCount = 0;
  for (let i = 0; i < tasks.length; i++) {
    const t = tasks[i];
    if (folded.has(t.id)) continue;
    if (t.metaLord) continue;
    const b = buckets[columnOf(t)];
    if (b) b.push(t);
    if ((!hasWords || matchesQuery(t, words))
      && (!boardUi.provider || providerKey(t) === boardUi.provider)
      && (!boardUi.account || (t.account || "") === boardUi.account)
      && isStaleCard(t)) {
      staleCount++;
    }
  }
  const byKey = Object.create(null);
  const groups = STATUS_ORDER.map((key) => {
    const here = buckets[key];
    const matched = (hasWords || hasExtra)
      ? here.filter((t) => (!hasWords || matchesQuery(t, words)) && (!hasExtra || matchesExtraFilters(t)))
      : here;
    const g = { key, word: STATUS_INFO[key].word, cards: groupOrder(matched, kidOf, key), total: here.length };
    byKey[key] = g;
    return g;
  });
  const counts = { all: 0, stale: staleCount };
  for (let i = 0; i < groups.length; i++) { const g = groups[i]; counts[g.key] = g.cards.length; counts.all += g.cards.length; }
  // Before the first state the board has no tasks but is not empty: the frame stands alone.
  const empty = snapshotReady && tasks.length === 0;
  return { look, mode, tasks, groups, byKey, kidOf, counts, queue: [...byKey["needs-input"].cards, ...byKey.review.cards],
    open: renderTasksById.get(boardUi.sel) || null, empty, none: tasks.length > 0 && counts.all === 0, setup: !!state.setup };
}
function groupsFor(model, filter) {
  return filter === "all" ? model.groups : [model.byKey[filter]].filter(Boolean);
}

// Per-render global signatures and zero-dependency keyed DOM reconciliation + open-card memoization shared by all 4 looks.
let renderGlobalSummarySig = "", renderGlobalCardSig = "", renderArchivedSig = "";
function prepareRenderSigs() {
  renderGlobalSummarySig = stateHash([
    !!state.asana, !!state.obsidian, !!state.github?.available, state.contextSource || "", state.orchestratorEnabled !== false,
    !!state.metaLord?.config?.enabled, !!state.metaLord?.config?.paused, state.metaLord?.config?.maxRoundsPerCard || 0,
    state.providerPanels || null, state.nativePanels || null, state.actionPicks || null,
    state.hostTimezone || "", state.hostTimeOffsets || null,
    typeof activeLimitsKey === "function" ? activeLimitsKey() : "",
    QUIET_FROM, QUIET_LATE, STALE_WAIT_MS,
  ]);
  renderGlobalCardSig = stateHash([
    renderGlobalSummarySig, state.cards || null, state.deliverEveryTurns ?? 3,
    state.profiles || null, state.councils || null, RECENT,
  ]);
  renderArchivedSig = state.archived?.length
    ? stateHash([state.archived, state.hostTimezone || "", state.hostTimeOffsets || null])
    : "";
}
function summarySig(t, { kid = false, narrow = false } = {}) {
  const id = t.id;
  let sig = `${taskSig(t)}|${boardUi.sel === id ? 1 : 0}${kid ? 1 : 0}${narrow ? 1 : 0}${isPinned(id) ? 1 : 0}${isStaleCard(t) ? 1 : 0}${renderLiveSet.has(id) ? 1 : 0}${renderOwnSet.has(id) ? 1 : 0}${renderFirstTurnSet.has(id) ? 1 : 0}${renderPanelFirstTurnSet.has(id) ? 1 : 0}|${waitingOn.get(id) || 0}|${startIn.get(id) || ""}|${resumeIn.get(id) || ""}|${renderGlobalSummarySig}`;
  sig += `|${state.metaLord?.cardCoverage?.[id] || ""}`;
  if (t.status === "running") {
    const qm = quietMinutes(t);
    if (qm >= QUIET_FROM) sig += `|q${qm}`;
    if (t.doing && renderLiveSet.has(id)) sig += `|d${secondsAgo(t.doing.at)}`;
  }
  if (t.run) {
    const kids = foldedKids(t);
    if (kids.length) {
      let fk = "";
      for (let i = 0; i < kids.length; i++) {
        const k = kids[i];
        fk += `,${k.id}:${taskSig(k)}:${columnOf(k)}`;
      }
      sig += `|r${fk}`;
    }
  }
  return sig;
}
function openCardSig(t, { brief = false, nohead = false, pagerSig = "" } = {}) {
  const id = t.id;
  let sig = `${summarySig(t)}|${renderGlobalCardSig}|${brief ? 1 : 0}${nohead ? 1 : 0}|${pagerSig}`;
  if (t.status === "queued" && !t.sessionId && typeof accountHeadroomFor === "function") sig += `|hr:${accountHeadroomFor(t.account || state.activeAccount)?.text || ""}`;
  if (t.parentId) sig += `|p${renderTasksById.get(t.parentId)?.title || ""}`;
  if (t.dependsOn?.length) sig += `|dep${t.dependsOn.map((d) => renderTasksById.get(d)?.title || d).join("\0")}`;
  if (t.run) {
    const kids = foldedKids(t);
    for (let i = 0; i < kids.length; i++) sig += `|rk${summarySig(kids[i], { narrow: true })}`;
  }
  sig += `|ui:${openPrompts.has(id) ? 1 : 0}${showAll.has(id) ? 1 : 0}${detailOpen.has(id) ? 1 : 0}${profileOpen.has(id) ? 1 : 0}${briefOpen.has(id) ? 1 : 0}:${agentToggle.has(id) ? (agentToggle.get(id) ? 1 : 0) : -1}`;
  return sig;
}
let scrollDirty = false;
// Keyed DOM reconciler: keeps unchanged nodes untouched (only moving them when sibling order changes).
// Optional afterNode / endNode bound the reconciled slice inside a container with persistent header/footer nodes.
function reconcileKeyed(container, items, keyFn, sigFn, renderFn, afterNode = null, endNode = null) {
  let cache = container._rk;
  if (!cache) { cache = new Map(); container._rk = cache; }
  const len = items.length;
  const nextCache = new Map();
  const nodes = new Array(len);
  let allHit = len === cache.size;
  for (let i = 0; i < len; i++) {
    const item = items[i];
    const key = keyFn(item);
    const sig = sigFn(item);
    const prev = cache.get(key);
    let node;
    if (prev && prev.sig === sig && prev.node.parentNode === container) {
      node = prev.node;
    } else {
      allHit = false;
      node = renderFn(item);
    }
    nodes[i] = node;
    nextCache.set(key, { node, sig });
  }
  // Fast path: every node hit cache — check if sibling order already matches with zero DOM mutations.
  if (allHit) {
    let cur = afterNode ? afterNode.nextSibling : container.firstChild;
    let inOrder = true;
    for (let i = 0; i < len; i++) {
      if (cur !== nodes[i]) { inOrder = false; break; }
      cur = cur.nextSibling;
    }
    if (inOrder && cur === endNode) {
      container._rk = nextCache;
      return;
    }
  }
  const kept = new Set(nodes);
  let removed = 0;
  let cur = afterNode ? afterNode.nextSibling : container.firstChild;
  while (cur && cur !== endNode) {
    const next = cur.nextSibling;
    if (!kept.has(cur)) { cur.remove(); removed++; }
    cur = next;
  }
  if (removed > 1) scrollDirty = true;
  cur = afterNode ? afterNode.nextSibling : container.firstChild;
  for (let i = 0; i < len; i++) {
    const want = nodes[i];
    if (cur === want) cur = cur.nextSibling;
    else container.insertBefore(want, cur || endNode);
  }
  container._rk = nextCache;
}
// Memoizes the open card inside `container`; preserves the card DOM (and any mounted xterm terminal) across unrelated ticks.
function memoCard(container, t, opts = {}, fallbackFn = null, fallbackKey = "") {
  if (!t) {
    container._mc = null;
    if (container._mFallback !== fallbackKey || (container._mFallbackLen > 0 && container.childNodes.length === 0)) {
      const nodes = fallbackFn ? fallbackFn() : [];
      container.replaceChildren(...nodes);
      container._mFallback = fallbackKey;
      container._mFallbackLen = nodes.length;
      scrollDirty = true;
    }
    return;
  }
  const sig = openCardSig(t, opts);
  const prev = container._mc;
  if (prev && prev.id === t.id && prev.sig === sig && prev.node.parentNode === container) {
    if (cardShowsTerminal(t) && activeVisibleCards) activeVisibleCards.add(t.id);
    return;
  }
  const cardNode = card(t, opts);
  const node = opts.wrap ? opts.wrap(cardNode) : cardNode;
  container.replaceChildren(node);
  container._mc = { id: t.id, sig, node };
  container._mFallback = null;
  container._mFallbackLen = 0;
  scrollDirty = true;
}

// Updates parent's childNodes to match desired list with zero DOM mutations when already identical.
function syncChildren(parent, desired) {
  const kids = parent.childNodes;
  if (kids.length === desired.length) {
    let same = true;
    for (let i = 0; i < desired.length; i++) {
      if (kids[i] !== desired[i]) { same = false; break; }
    }
    if (same) return;
  }
  scrollDirty = true;
  const kept = new Set(desired);
  let cur = parent.firstChild;
  while (cur) {
    const next = cur.nextSibling;
    if (!kept.has(cur)) cur.remove();
    cur = next;
  }
  cur = parent.firstChild;
  for (let i = 0; i < desired.length; i++) {
    const want = desired[i];
    if (cur === want) cur = cur.nextSibling;
    else parent.insertBefore(want, cur);
  }
}

// A redraw replaces what a region holds, never the region, so each region gets its place back by its data-scroll key.
// Tracks scrollTop passively via scroll events so 1-card keyed updates never force synchronous layout reads.
function trackScrollRegions(regions) {
  for (let i = 0; i < regions.length; i++) {
    const node = regions[i];
    if (node._scrollTracked) continue;
    node._scrollTracked = true;
    node._scrollTop = 0;
    node.addEventListener("scroll", () => { node._scrollTop = node.scrollTop; }, { passive: true });
  }
}
function keepScroll(fn) {
  const regions = mounted?.scrollRegions || boardRoot.querySelectorAll("[data-scroll]");
  const kept = [];
  for (let i = 0; i < regions.length; i++) {
    const node = regions[i];
    if (node.hidden) continue;
    const top = node._scrollTracked ? (node._scrollTop || 0) : node.scrollTop;
    if (top > 0) kept.push([node, node.dataset.scroll, top]);
  }
  scrollDirty = false;
  fn();
  if (!scrollDirty || !kept.length) return;
  for (let i = 0; i < kept.length; i++) {
    const [orig, key, top] = kept[i];
    const node = orig.isConnected ? orig : boardRoot.querySelector(`[data-scroll="${CSS.escape(key)}"]`);
    if (node && node.scrollTop !== top) { node.scrollTop = top; node._scrollTop = top; }
  }
}
// A background workbench retains its active textarea. Carry that field and its selection across a redraw. The redrawn element is
// found again by what it stands for: a refine or review answer box by its attribute, a card terminal by its task, a control of a
// plan-approval row by its label, anything else by its data-focus-key. An element the redraw only moved is focused again.
const FOCUS_FIELDS = ["data-refine-focus", "data-review-answer"];
function keepFocus(fn) {
  const active = document.activeElement;
  if (!active || active === document.body) { fn(); return; }
  const field = FOCUS_FIELDS.find((attr) => active.matches(`textarea[${attr}]`));
  const fieldValue = field && active.getAttribute(field);
  const terminal = active.closest(".xterm")?.closest(".card-terminal")?.dataset.terminalTask;
  const planTask = active.closest(".plan") ? active.closest(".card[data-task]")?.dataset.task : undefined; // a control of a plan-approval row
  const planLabel = planTask && (active.ariaLabel || active.textContent);
  const key = active.dataset?.focusKey;
  const selection = typeof active.selectionStart === "number" ? [active.selectionStart, active.selectionEnd, active.selectionDirection] : null;
  fn();
  if (document.activeElement === active) return;
  if (terminal) { cardTerminals?.focus(terminal); return; }
  const target = active.isConnected ? (document.hasFocus() ? active : null)
    : (field && document.querySelector(`textarea[${field}="${CSS.escape(fieldValue)}"]`))
      || (planTask && [...document.querySelectorAll(`.card[data-task="${CSS.escape(planTask)}"] .plan :is(input, select, button, summary)`)]
        .find((e) => (e.ariaLabel || e.textContent) === planLabel))
      || (key && firstShown(`[data-focus-key="${CSS.escape(key)}"]`));
  if (!target) return;
  target.focus({ preventScroll: true });
  if (selection && typeof target.selectionStart === "number") target.setSelectionRange(...selection);
}

// The notice shows the host's error line (with its Set up button, F126) until it is dismissed; a different line shows again.
function syncNotice() {
  const text = errorBox.textContent.trim();
  noticeBox.hidden = !text || text === boardUi.dismissed;
}
function showLayer(node, on) {
  node.hidden = !on;
}
// The accounts popover opens right below the live provider strip (or usage button) when visible.
function placeAccounts() {
  if (accountsPop.hidden) return;
  const anchor = [usageStrip, usageButton].find((n) => n && isShown(n));
  if (!anchor) { accountsPop.style.setProperty("--accts-top", ""); return; }
  const opener = anchor.getBoundingClientRect(), frame = boardRoot.getBoundingClientRect();
  // Measured on screen, set in the page's own pixels, which the size setting (F178) scales.
  const s = uiScale(), top = opener.height ? Math.round((opener.bottom - frame.top) / s) + 4 : 0;
  accountsPop.style.setProperty("--accts-top", top > 36 && top < frame.height / s / 2 ? `${top}px` : "");
}
function themeButton(iconOnly) {
  const open = () => send("chooseTheme");
  return iconOnly ? iconButton("Theme", "layout", open) : dress(button("Theme", open), "b-ghost", "layout");
}
// FR-04: compact filter popover anchored under the search box's Filters toggle.
const filterProviderBox = el("select", { ariaLabel: "Filter by provider" },
  el("option", { value: "", textContent: "All providers" }),
  ...[["claude", "Claude"], ["codex", "Codex"], ["grok", "Grok"], ["antigravity", "Antigravity"]]
    .map(([value, textContent]) => el("option", { value, textContent })));
const filterAccountBox = el("select", { ariaLabel: "Filter by account" }, el("option", { value: "", textContent: "All accounts" }));
const filterStateBox = el("select", { ariaLabel: "Filter by state" },
  el("option", { value: "", textContent: "All states" }),
  el("option", { value: "waiting", textContent: "Waiting or blocked" }),
  el("option", { value: "stale", textContent: "Stale or long-waiting" }),
  el("option", { value: "pinned", textContent: "Pinned only" }));
filterProviderBox.onchange = () => setUi({ provider: filterProviderBox.value });
filterAccountBox.onchange = () => setUi({ account: filterAccountBox.value });
filterStateBox.onchange = () => setUi({ stateFilter: filterStateBox.value });
const clearFiltersBtn = dress(button("Clear filters", () => {
  searchInput.value = "";
  setUi({ provider: "", account: "", stateFilter: "", query: "", filter: "all" });
}), "b-ghost");
const filterPop = attrs(el("div", { className: "pop flt-pop", role: "dialog", ariaLabel: "Filters", hidden: true },
  el("div", { className: "flt-head" }, el("strong", { textContent: "Filters" }), clearFiltersBtn, iconButton("Close", "x", () => setUi({ filtersOpen: false }))),
  el("div", { className: "flt-grid" }, filterProviderBox, filterAccountBox, filterStateBox),
  el("p", { className: "muted flt-hint", textContent: "Shortcuts: j/k or ↑/↓ navigate cards, Enter opens, Esc closes" })), { "data-scroll": "filters" });
const filterToggleCount = el("span", { className: "flt-n", hidden: true });
const filterToggle = el("button", { className: "flt-btn", ariaLabel: "Filters", title: "Filters", onclick: (e) => { e.stopPropagation(); setUi({ filtersOpen: !boardUi.filtersOpen, accounts: false }); } }, icon("filter"), filterToggleCount);
filterToggle.setAttribute("aria-expanded", "false");
filterToggle.dataset.focusKey = "filters-toggle";
function syncFiltersUi() {
  const accounts = [...new Set([...(state.accounts || []), ...(state.tasks || []).map((t) => t.account).filter(Boolean)])];
  const key = JSON.stringify(accounts);
  if (filterAccountBox.dataset.list !== key) {
    filterAccountBox.replaceChildren(el("option", { value: "", textContent: "All accounts" }),
      ...accounts.map((a) => el("option", { value: a, textContent: a })));
    filterAccountBox.dataset.list = key;
  }
  if (snapshotReady && boardUi.account && !accounts.includes(boardUi.account)) {
    boardUi.account = "";
    saveBoardUi();
  }
  filterProviderBox.value = boardUi.provider || "";
  filterAccountBox.value = accounts.includes(boardUi.account) ? boardUi.account : "";
  filterStateBox.value = boardUi.stateFilter || "";
  const activeCount = activeExtraFilterCount();
  filterToggleCount.textContent = String(activeCount);
  filterToggleCount.hidden = activeCount === 0;
  filterToggle.classList.toggle("on", activeCount > 0 || boardUi.filtersOpen);
  filterToggle.setAttribute("aria-expanded", String(boardUi.filtersOpen));
  clearFiltersBtn.disabled = activeCount === 0 && !boardUi.query && boardUi.filter === "all";
}
function placeFilters() {
  const boxShown = isShown(searchBox);
  const popShown = boardUi.filtersOpen && (boxShown || hostSearch);
  showLayer(filterPop, popShown);
  if (popShown) {
    const frame = boardRoot.getBoundingClientRect(), s = uiScale(); // F178: screen to page pixels
    let top = 8, left = Math.max(8, Math.round((frame.width / s - 280) / 2)); // Lanes: at the top, centred, under the host's box
    if (boxShown) {
      const r = searchBox.getBoundingClientRect();
      top = Math.max(8, Math.round((r.bottom - frame.top) / s) + 4);
      left = Math.max(8, Math.min(Math.round((r.left - frame.left) / s), Math.max(8, frame.width / s - 288)));
    }
    filterPop.style.top = `${top}px`;
    filterPop.style.left = `${left}px`;
  }
}
function settingsButton(iconOnly) {
  const open = () => send("openSettings");
  return iconOnly ? iconButton("Settings", "gear", open) : dress(button("Settings", open), "b-ghost", "gear");
}
// The layers a look shows over its frame: dialogs, hidden until the look shows them, whose content scrolls under its own key.
function layerPopover(label, scrollKey) {
  return attrs(el("div", { className: "pop", role: "dialog", ariaLabel: label, hidden: true }), { "data-scroll": scrollKey });
}
function layerSheet(label, scrollKey) {
  return attrs(el("div", { className: "sheet", role: "dialog", ariaLabel: label, hidden: true }), { "data-scroll": scrollKey });
}
function layerModal(label, scrollKey, onShade) {
  const box = attrs(el("div", { className: "pop modal", role: "dialog", ariaLabel: label, ariaModal: "true", hidden: true }), { "data-scroll": scrollKey });
  return { shade: el("div", { className: "shade", hidden: true, onclick: () => onShade() }), box };
}
function layerDrawer(label, scrollKey, narrow, onClose) {
  const close = attrs(dress(button(narrow ? "Board" : "Close", () => onClose()), "b-ghost", narrow ? "left" : "x"), { "data-focus-key": "close" });
  const body = attrs(el("div", { className: "dr-body" }), { "data-scroll": scrollKey });
  return { el: el("aside", { className: "drawer", role: "dialog", ariaLabel: label, hidden: true }, el("div", { className: "dr-bar" }, close), body), body };
}
function pageBar(onBack) {
  return el("div", { className: "page-bar" }, attrs(dress(button("Board", () => onBack()), "b-ghost", "left"), { "data-focus-key": "back" }));
}

// The frame: fixed to the webview, so the page never scrolls; each look scrolls its own regions.
const boardRoot = el("div", { className: "vs", id: "board" });
document.body.append(boardRoot);
const searchInput = el("input", { id: "board-search", type: "search", placeholder: "Search cards", value: boardUi.query });
searchInput.addEventListener("input", () => setUi({ query: searchInput.value }));
searchInput.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || !searchInput.value) return;
  e.preventDefault();
  searchInput.value = "";
  setUi({ query: "" });
});
const searchBox = el("div", { className: "find" }, el("label", { className: "vh", htmlFor: "board-search", textContent: "Search cards" }), icon("search"), searchInput, filterToggle);
// Lanes has no search box on the board (searchOnRequest). Its Search cards button is on the title bar of the view or tab, and a
// title bar takes buttons only, so the box is VS Code's own input box, which the host opens at the top of the window. hostSearch is
// set while that box is open: only then do the query and the filters apply, so a board with no box in sight is never filtered. The
// host sends each change (boardSearch), the board sends back what it changed itself (searchState), and closing the box clears both.
let hostSearch = false, hostSearchSent = "";
const hostSearchKey = () => `${activeExtraFilterCount()}\0${boardUi.query}`;
// The host's Search cards button. Lanes shuts what covers the lanes and asks the host for its box, giving the text it holds; a
// look with a search box of its own puts the cursor in it.
function openSearch() {
  const impl = LOOK_IMPLS[currentLook()];
  if (!impl?.search?.(currentMode())) return; // Focus has no search
  if (!impl.searchOnRequest) {
    if (isShown(searchBox)) { searchInput.focus(); searchInput.select(); }
    return;
  }
  setUi({ compose: false, accounts: false, sel: null });
  send("searchCards", { query: boardUi.query, filters: activeExtraFilterCount() });
}
// boardSearch from the host: { query } while its box is open, on every change; { open: false } when the box closed.
function hostSearchChanged(m) {
  if (m.open === false) {
    hostSearch = false;
    searchInput.value = "";
    setUi({ query: "", provider: "", account: "", stateFilter: "", filtersOpen: false });
    return;
  }
  const query = typeof m.query === "string" ? m.query : "";
  hostSearch = true;
  searchInput.value = query;
  boardUi.query = query;
  hostSearchSent = hostSearchKey();
  setUi({});
}
// Run at every draw. While the host's box is open it is told what the board changed by itself (a filter picked in the Filters
// popover, Clear filters), and it is closed when the look changed to one with a search box of its own.
function reportHostSearch() {
  if (!hostSearch) return;
  if (!LOOK_IMPLS[currentLook()]?.searchOnRequest) { hostSearch = false; send("searchClose"); return; }
  const key = hostSearchKey();
  if (key === hostSearchSent) return;
  hostSearchSent = key;
  send("searchState", { query: boardUi.query, filters: activeExtraFilterCount() });
}
// F126: Single-row Repository visibility chooser (Local | Private | Public) + Host / Network pills when Private or Public is chosen.
const SETUP_VIS_OPTIONS = [
  { id: "local", label: "Local", sub: "Local only", desc: "Local git repository only. Stay local or add any remote later." },
  { id: "private", label: "Private", sub: "Remote / P2P" },
  { id: "public", label: "Public", sub: "Remote / P2P" },
];
const SETUP_HOST_OPTIONS = [
  { id: "github", label: "GitHub", sub: "gh CLI / URL", desc: "GitHub repository via gh CLI, or connect a GitHub remote URL.", needsUrl: true },
  { id: "gitlab", label: "GitLab", sub: "glab CLI / URL", desc: "GitLab repository via glab CLI, or connect a GitLab remote URL.", needsUrl: true },
  { id: "forgejo", label: "Forgejo", sub: "Codeberg / URL", desc: "Connect a Forgejo, Codeberg, or Gitea remote URL to origin.", needsUrl: true },
  { id: "bitbucket", label: "Bitbucket", sub: "Remote URL", desc: "Connect a Bitbucket remote URL to origin.", needsUrl: true },
  { id: "radicle", label: "Radicle", sub: "Peer-to-peer", desc: "Peer-to-peer Radicle repository via rad CLI alongside local Git.", needsUrl: false },
];
let selectedSetupVis = "local";
let selectedSetupHost = "github";
const setupDesc = el("p", { className: "setup-desc" });
const setupUrlInput = el("input", { type: "text", className: "setup-url", placeholder: "Remote URL (optional)", ariaLabel: "Remote repository URL", hidden: true });
function makeSetupRadioGroup(ariaLabel, options, getSelected, setSelected) {
  const buttons = options.map((opt) => {
    const btn = el("button", { type: "button", className: "setup-opt", role: "radio", title: opt.desc || opt.label },
      el("span", { className: "setup-opt-name", textContent: opt.label }),
      el("span", { className: "setup-opt-sub", textContent: opt.sub }));
    btn.dataset.repoOption = opt.id;
    btn.addEventListener("click", () => { setSelected(opt.id); syncSetupRepoUi(); });
    return btn;
  });
  const group = el("div", { className: "setup-opts", role: "radiogroup", ariaLabel }, ...buttons);
  group.addEventListener("keydown", (e) => {
    const n = options.length;
    const cur = options.findIndex((o) => o.id === getSelected());
    const next = { ArrowRight: (cur + 1) % n, ArrowDown: (cur + 1) % n, ArrowLeft: (cur - 1 + n) % n, ArrowUp: (cur - 1 + n) % n, Home: 0, End: n - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    setSelected(options[next].id);
    syncSetupRepoUi();
    buttons[next].focus();
  });
  return { group, buttons };
}
const setupVis = makeSetupRadioGroup("Repository", SETUP_VIS_OPTIONS, () => selectedSetupVis, (id) => { selectedSetupVis = id; });
const setupHost = makeSetupRadioGroup("Host / Network", SETUP_HOST_OPTIONS, () => selectedSetupHost, (id) => { selectedSetupHost = id; });
const setupHostWrap = el("div", { className: "setup-group", hidden: true },
  el("div", { className: "setup-head", textContent: "Host / Network" }),
  setupHost.group);
const setupSubmitBtn = dress(button("Set up", () => send("setUpWorkspace", {
  visibility: selectedSetupVis,
  repoSystem: selectedSetupVis === "local" ? "local" : selectedSetupHost,
  ...(setupUrlInput.hidden ? {} : { remoteUrl: setupUrlInput.value.trim() }),
}), "Make the workspace file and initialize the selected repository system, then reopen the window"), "b-pri");
const setupBox = el("div", { className: "setup-panel", hidden: true },
  el("div", { className: "setup-head", textContent: "Repository" }),
  setupVis.group,
  setupHostWrap,
  setupDesc,
  setupUrlInput,
  el("div", { className: "setup-acts" }, setupSubmitBtn));
function syncSetupGroup(options, buttons, activeId) {
  for (let i = 0; i < options.length; i++) {
    const btn = buttons[i], on = options[i].id === activeId;
    btn.classList.toggle("on", on);
    btn.setAttribute("aria-checked", on ? "true" : "false");
    btn.tabIndex = on ? 0 : -1;
  }
}
function syncSetupRepoUi() {
  const vis = SETUP_VIS_OPTIONS.find((o) => o.id === selectedSetupVis) || SETUP_VIS_OPTIONS[0];
  const host = SETUP_HOST_OPTIONS.find((o) => o.id === selectedSetupHost) || SETUP_HOST_OPTIONS[0];
  const isLocal = vis.id === "local";
  syncSetupGroup(SETUP_VIS_OPTIONS, setupVis.buttons, vis.id);
  syncSetupGroup(SETUP_HOST_OPTIONS, setupHost.buttons, host.id);
  setupHostWrap.hidden = isLocal;
  setupDesc.textContent = isLocal ? vis.desc : host.desc;
  setupUrlInput.hidden = isLocal || !host.needsUrl;
}
function syncSetupBox(show) {
  setupBox.hidden = !show;
  if (show) syncSetupRepoUi();
}
const noticeBox = el("div", { className: "note err", role: "status", hidden: true }, icon("alert"), el("div", { className: "note-body" }, errorBox, setupBox),
  iconButton("Dismiss", "x", () => setUi({ dismissed: errorBox.textContent.trim() })));
const accountsPop = el("div", { className: "pop accts", role: "dialog", ariaLabel: "Accounts", hidden: true }, accountsBox);

/** The topmost floating dialog over the board, in the same order Escape shuts them. */
function topPopup() {
  const mlTop = typeof metaLordPopup === "function" && metaLordPopup();
  if (mlTop) return mlTop;
  if (boardUi.filtersOpen && !filterPop.hidden) return { el: filterPop, close: () => setUi({ filtersOpen: false }) };
  if (boardUi.accounts && !accountsPop.hidden) return { el: accountsPop, close: () => toggleAccounts(false) };
  if (boardUi.compose) {
    const dlg = composerBox.closest('[role="dialog"]');
    if (dlg && !dlg.hidden) return { el: dlg, close: closeComposer };
  }
  if (boardUi.sel && LOOK_IMPLS[currentLook()]?.cardOverlay?.(currentMode())) {
    const dlg = boardRoot.querySelector('aside.drawer[role="dialog"]');
    if (dlg && !dlg.hidden) return { el: dlg, close: closeCard };
  }
  return null;
}

// Clicking outside any floating pop-up acts like clicking its X: closes that pop-up and does not trigger what sits behind it.
// Tracking mousedown against the dialog container keeps a text selection that starts inside a pop-up and ends outside it
// from closing the pop-up, even if a host redraw replaces inner nodes mid-drag.
let popupDownEl = null;
const isAccountsTrigger = (top, target) => top?.el === accountsPop && !!target.closest?.(".usage-strip .up-pill, .usage-btn, .ib-usage .up-pill, .ib-usage .lnk");
boardRoot.addEventListener("mousedown", (e) => {
  if (e.button !== 0) { popupDownEl = null; return; }
  if (typeof actionMenu !== "undefined" && !actionMenu.hidden) {
    popupDownEl = null;
    if (!e.target.closest?.(".split-arrow")) e.preventDefault();
    return;
  }
  const top = topPopup();
  popupDownEl = top && top.el.contains(e.target) ? top.el : null;
  if (top && !popupDownEl && !isAccountsTrigger(top, e.target)) e.preventDefault();
}, true);
window.addEventListener("blur", () => { popupDownEl = null; });
window.addEventListener("pointercancel", () => { popupDownEl = null; });
boardRoot.addEventListener("click", (e) => {
  const downEl = popupDownEl;
  popupDownEl = null;
  if (typeof actionMenu !== "undefined" && !actionMenu.hidden) {
    if (typeof shutActionMenu === "function" && !e.target.closest?.(".split-arrow")) {
      shutActionMenu(false);
      e.preventDefault();
      e.stopPropagation();
    }
    return;
  }
  const top = topPopup();
  if (!top || top.el.contains(e.target) || downEl === top.el || isAccountsTrigger(top, e.target)) return;
  e.preventDefault();
  e.stopPropagation();
  top.close();
}, true);

// A click on a summary opens its card. Its controls do their own work, except the title and the run-list buttons (data-open). A
// click that ends a text selection leaves the card shut, so text can be selected and copied.
boardRoot.addEventListener("click", (e) => {
  const holder = e.target.closest?.("[data-id]");
  const control = e.target.closest?.("button, select, input, textarea, label, summary, a");
  if (!holder || (control && !control.hasAttribute("data-open")) || getSelection()?.toString().trim()) return;
  openCard(holder.dataset.id, { toggle: !!LOOK_IMPLS[currentLook()]?.toggleOpen, focus: true });
});
// Keyboard navigation (FR-04): j/k or ArrowUp/ArrowDown across visible card summaries, Enter to open, Escape to close layers.
document.addEventListener("keydown", (e) => {
  if (e.defaultPrevented || e.target.closest?.(".xterm")) return;
  if (typeof actionMenu !== "undefined" && !actionMenu.hidden) return;
  if (e.key === "Escape") {
    const mlTop = typeof metaLordPopup === "function" && metaLordPopup();
    if (mlTop) mlTop.close();
    else if (boardUi.filtersOpen) setUi({ filtersOpen: false });
    else if (boardUi.accounts) toggleAccounts(false);
    else if (boardUi.compose) closeComposer();
    else if (boardUi.sel && LOOK_IMPLS[currentLook()]?.cardOverlay?.(currentMode())) closeCard();
    else if (hostSearch) send("searchClose"); // Lanes: nothing else is open, so Escape ends the search in the host's box
    else return;
    e.preventDefault();
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.target.closest?.("input, textarea, select, [contenteditable]")) return;
  if (boardUi.accounts || boardUi.compose || boardUi.filtersOpen || (typeof metaLordPopup === "function" && metaLordPopup()) || (boardUi.sel && LOOK_IMPLS[currentLook()]?.cardOverlay?.(currentMode()))) return;
  if (e.key === "j" || e.key === "k" || e.key === "ArrowDown" || e.key === "ArrowUp") {
    const titles = [...boardRoot.querySelectorAll("[data-id] > * button.tt, [data-id] button.tt")].filter(isShown);
    if (!titles.length) return;
    const step = e.key === "j" || e.key === "ArrowDown" ? 1 : -1;
    const cur = titles.indexOf(document.activeElement);
    const next = cur < 0 ? (step > 0 ? 0 : titles.length - 1) : (cur + step + titles.length) % titles.length;
    e.preventDefault();
    titles[next].focus();
  }
});
// Crossing NARROW_BELOW draws the look's other frame. data-mode is the mounted frame's mode (set by mountLook in board.js).
new ResizeObserver((entries) => {
  const w = entries[0]?.contentRect?.width ?? boardRoot.clientWidth;
  if (w) {
    lastWidth = w;
    lastMode = w < NARROW_BELOW ? "narrow" : "wide";
    if (boardRoot.dataset.mode && currentMode() !== boardRoot.dataset.mode) render();
  }
}).observe(boardRoot);
