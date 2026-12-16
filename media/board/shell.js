// Entomatical board, shell: frame, UI state, board model, layers, search/filters, notice, setup chooser, and focus/scroll/input guards.
const LOOK_NAMES = ["lanes", "inbox", "focus", "table"];
let NARROW_BELOW = 720, lookOverride = null, modeOverride = null;
const LOOK_IMPLS = {};
const boardUi = {
  sel: null, compose: false, accounts: false, accountsProvider: "", tab: "", filter: "all", query: "", idx: 0, doneOpen: false, dismissed: "",
  pinned: [], folded: [], provider: "", account: "", stateFilter: "", filtersOpen: false, reviewRound: null,
  metaLordOpen: false, metaLordDockOpen: false,
  chatOpen: false, chatSeenId: "",
};
for (const [key, value] of Object.entries(savedDrafts.boardUi || {})) {
  if (!(key in boardUi)) continue;
  if (key === "sel" && typeof value === "string") boardUi.sel = value;
  else if (key === "reviewRound" && value && Array.isArray(value.ids)) boardUi.reviewRound = { ids: value.ids.filter((x) => typeof x === "string") };
  else if ((key === "pinned" || key === "folded") && Array.isArray(value)) boardUi[key] = value.filter((x) => typeof x === "string");
  else if (key === "stateFilter" && value === "unread") boardUi.stateFilter = "";
  else if (key === "tab" && typeof value === "string") boardUi.tab = savedDrafts.boardUi?.tabFilter ? value : "";
  else if (typeof value === typeof boardUi[key]) boardUi[key] = value;
}
let lastMode = "wide", lastWidth = 0, composerOpener = null, accountsOpener = null, accountsOpenerKey = "";
const isShown = (node) => node.getClientRects().length > 0;
const firstShown = (selector) => [...document.querySelectorAll(selector)].find(isShown);
const liveAnnouncer = el("div", { className: "vh", role: "status", attr: { "aria-live": "polite", "aria-atomic": "true" } });
document.body.append(liveAnnouncer);
function announce(text) { if (!text) return; liveAnnouncer.textContent = ""; queueMicrotask(() => { liveAnnouncer.textContent = text; }); }

let STALE_WAIT_MS = 60 * 60_000;
const isPinned = (id) => boardControlVisible("pinCards") && boardUi.pinned.includes(id);
function togglePin(id) {
  const t = renderTasksById.get(id), was = isPinned(id);
  boardUi.pinned = was ? boardUi.pinned.filter((x) => x !== id) : [id, ...boardUi.pinned];
  if (t) announce(was ? `Unpinned ${t.title}` : `Pinned ${t.title}`);
  saveBoardUi(); render();
}
function waitingAgeMs(t) { const base = Date.parse(t.statusAt || t.updatedAt || t.createdAt); return Number.isFinite(base) ? Math.max(0, Date.now() - base) : 0; }
function isStaleCard(t) {
  if (!t || t.status === "done") return false;
  const col = columnOf(t);
  return ((col === "review" || col === "needs-input") && waitingAgeMs(t) >= STALE_WAIT_MS) || (t.status === "running" && quietMinutes(t) >= QUIET_FROM);
}
const isWaitingOrBlocked = (t) => !!t && t.status !== "done" && (columnOf(t) === "needs-input" || !!t.waiting || !!t.stepHold || !!t.queueWait || !!t.blocked || !!t.waitsForReset || !!t.profileBlocked || !!t.takeoverAsk || (waitingOn.get(t.id) || 0) > 0);
const activeExtraFilterCount = () => (boardUi.provider ? 1 : 0) + (boardUi.account ? 1 : 0) + (boardUi.stateFilter ? 1 : 0);

function savedBoardUi() {
  const { sel, compose, tab, filter, query, idx, doneOpen, pinned, folded, provider, account, stateFilter, reviewRound, metaLordOpen, metaLordDockOpen, chatOpen, chatSeenId } = boardUi;
  return { sel, compose, tab, tabFilter: true, filter, query, idx, doneOpen, pinned, folded, provider, account, stateFilter, reviewRound, metaLordOpen, metaLordDockOpen, chatOpen, chatSeenId, look: currentLook() };
}
let boardUiSaveQueued = false;
function flushSaveBoardUi() { boardUiSaveQueued = false; vscode.setState({ ...(vscode.getState?.() || {}), boardUi: savedBoardUi() }); }
function saveBoardUi() {
  if (typeof queueMicrotask !== "function") { flushSaveBoardUi(); return; }
  if (!boardUiSaveQueued) { boardUiSaveQueued = true; queueMicrotask(flushSaveBoardUi); }
}
const setUi = (patch) => { Object.assign(boardUi, patch); saveBoardUi(); render(); };

function focusCard(t) {
  if (t.nativeSubagent) return;
  const live = renderLiveSet.has(t.id), firstTurn = renderFirstTurnSet.has(t.id), panelFirstTurn = renderPanelFirstTurnSet.has(t.id), review = turnEnded(t), inPanel = inProviderPanel(t);
  if (review || live && (!firstTurn || panelFirstTurn)) {
    if (t.cliEditorTab || t.vscodeTerminal || inPanel || (!((isAcpTask(t) && t.cardTerminalStarted) || t.cardTerminal) && (review || !t.idleBackground))) send("open", { id: t.id, sentAt: Date.now(), quiet: true });
    else if ((isAcpTask(t) && t.cardTerminalStarted) || t.cardTerminal) requestAnimationFrame(() => cardTerminals?.focus(t.id));
    return;
  }
  if (inPanel || (columnOf(t) === "needs-input" && (t.sessionId || t.codexEditor))) send("open", { id: t.id, sentAt: Date.now(), quiet: true });
}
function openCard(id, { toggle, focus } = {}) {
  const t = renderTasksById.get(id) || (state.tasks || []).find((x) => x.id === id);
  if (!t) return false;
  if (toggle && boardUi.sel === id) { closeCard(); return true; }
  if (t.summaryOnly) send("hydrateCard", { id });
  if (focus) focusCard(t);
  setUi({ sel: id, compose: false, accounts: false, filtersOpen: false });
  announce(`Opened ${t.title}`);
  return true;
}
function closeCard() {
  const id = boardUi.sel;
  if (typeof hideReplySelBar === "function") hideReplySelBar();
  setUi({ sel: null }); announce("Closed card");
  if (id) firstShown(`[data-focus-key="tt:${cssEsc(id)}"]`)?.focus();
}
function openComposer() {
  const active = document.activeElement;
  if (active && active !== document.body && !composerBox.contains(active)) composerOpener = active;
  setUi({ compose: true, accounts: false, filtersOpen: false, ...(currentMode() === "wide" && currentLook() !== "lanes" ? {} : { sel: null }) });
  grow(promptBox); ((taskForm.hidden && planSetup?.element) || promptBox).focus(); reportFocusState();
}
function closeComposer(opts) {
  const opener = composerOpener; composerOpener = null;
  if (opts?.clearTyping) clearTypingGrace(false);
  setUi({ compose: false });
  (opener && isShown(opener) ? opener : firstShown('[data-focus-key="new"]'))?.focus();
  if (opts?.clearTyping) sendFocusStateNow(); else reportFocusState();
}
function toggleAccounts(open = !boardUi.accounts, provider = undefined) {
  if (provider !== undefined) open = !(boardUi.accounts && boardUi.accountsProvider === provider && open !== true);
  const nextProvider = open ? (provider !== undefined ? provider : boardUi.accountsProvider) : "";
  if (open && !boardUi.accounts) { accountsOpener = document.activeElement; accountsOpenerKey = accountsOpener?.dataset?.focusKey || ""; }
  setUi({ accounts: open, accountsProvider: nextProvider, ...(open ? { filtersOpen: false } : {}) });
  if (open) accountsBox.querySelector("button:not(:disabled)")?.focus();
  else {
    const opener = accountsOpener, openerKey = accountsOpenerKey; accountsOpener = null; accountsOpenerKey = "";
    [opener, openerKey && firstShown(`[data-focus-key="${cssEsc(openerKey)}"]`), usageButton, allAccounts].find((b) => b && isShown(b))?.focus();
  }
}

const knownLook = (name) => (LOOK_NAMES.includes(name) && LOOK_IMPLS[name] ? name : null);
const currentLook = () => knownLook(lookOverride) ?? knownLook(state.look) ?? knownLook(savedDrafts.boardUi?.look) ?? "lanes";
function currentMode() {
  if (modeOverride != null) return modeOverride;
  if (!lastWidth && boardRoot.clientWidth) { lastWidth = boardRoot.clientWidth; lastMode = lastWidth < NARROW_BELOW ? "narrow" : "wide"; }
  return lastMode;
}
const setLookOverride = (look) => { lookOverride = look; render(); };
const setModeOverride = (mode) => { modeOverride = mode; render(); };
const registerLook = (name, impl) => { LOOK_IMPLS[name] = impl; };

// Patches replace changed tasks. A child's update can also move an unchanged parent between columns.
const cardSearchText = new WeakMap();
function matchesQuery(t, words, column) {
  let hit = cardSearchText.get(t);
  if (hit?.column !== column) {
    const text = [t.title, sessionShort(t), t.id, t.account, modelText(t), t.sessionModelLabel, STATUS_INFO[column]?.word, providerLabel(t)].filter(Boolean).join("\n").toLowerCase();
    cardSearchText.set(t, hit = { column, text });
  }
  for (const word of words) if (!hit.text.includes(word)) return false;
  return true;
}
const sinceMs = (t) => parseTs(t.statusAt || t.updatedAt || t.createdAt) || 0, madeMs = (t) => parseTs(t.createdAt) || 0;
const CARD_SORTS = {
  waiting: (a, b) => sinceMs(a) - sinceMs(b) || madeMs(a) - madeMs(b),
  updated: (a, b) => parseTs(b.updatedAt) - parseTs(a.updatedAt),
  newest: (a, b) => madeMs(b) - madeMs(a),
  oldest: (a, b) => madeMs(a) - madeMs(b),
};
const cardSort = (key) => (CARD_SORTS[state.cardOrder?.[key]] ? state.cardOrder[key] : key === "review" || key === "needs-input" ? "waiting" : "updated");
function groupOrder(here, kidOf, key) {
  if (here.length <= 1) return here.slice();
  const by = cardSort(key), places = handPlaces(key), arrivalsLast = by === "waiting" || by === "oldest";
  const byPinThenPlace = (a, b) => {
    const ap = isPinned(a.id) ? 1 : 0, bp = isPinned(b.id) ? 1 : 0;
    if (ap !== bp) return bp - ap;
    const ah = places.get(a.id), bh = places.get(b.id);
    if (ah !== undefined && bh !== undefined) return ah - bh;
    if (ah !== bh) return (ah !== undefined) === arrivalsLast ? -1 : 1;
    return CARD_SORTS[by](a, b);
  };
  const hereIds = new Set(here.map((t) => t.id)), hereByParent = new Map(), roots = [];
  for (const t of here) {
    if (t.parentId && hereIds.has(t.parentId)) { let list = hereByParent.get(t.parentId); if (!list) hereByParent.set(t.parentId, list = []); list.push(t); }
    else roots.push(t);
  }
  if (roots.length > 1) roots.sort(byPinThenPlace);
  if (roots.length === here.length) return roots;
  const cards = [], visited = new Set();
  const visit = (root) => {
    const pending = [root];
    while (pending.length) {
      const t = pending.pop();
      if (visited.has(t.id)) continue;
      visited.add(t.id); cards.push(t);
      if (hereIds.has(t.parentId)) kidOf.add(t.id);
      const kids = hereByParent.get(t.id);
      if (!kids) continue;
      if (kids.length > 1) kids.sort(byPinThenPlace);
      for (let i = kids.length - 1; i >= 0; i--) pending.push(kids[i]);
    }
  };
  for (const r of roots) visit(r);
  if (cards.length !== here.length) for (const t of here) visit(t);
  return cards;
}
function applyReviewRound(needsCards, reviewCards, roundIds) {
  if (!Array.isArray(roundIds)) return { needs: needsCards, review: reviewCards, heldNeeds: [], heldReview: [], heldTotal: 0 };
  const kept = new Set(roundIds);
  const split = (list) => { const inRound = [], held = []; for (const t of list) (kept.has(t.id) ? inRound : held).push(t); return { inRound, held }; };
  const n = split(needsCards), r = split(reviewCards);
  return { needs: n.inRound, review: r.inRound, heldNeeds: n.held, heldReview: r.held, heldTotal: n.held.length + r.held.length };
}
function currentReviewRoundIds() {
  const folded = hiddenChildren(), ids = [];
  for (const t of state.tasks || []) if (!folded.has(t.id) && ["needs-input", "review"].includes(columnOf(t))) ids.push(t.id);
  return ids;
}
function toggleReviewRound() {
  setUi({ reviewRound: boardUi.reviewRound ? null : { ids: currentReviewRoundIds() } });
  announce(boardUi.reviewRound ? "Review round frozen" : "Review round unfrozen");
}
function advanceReviewRound() { setUi({ reviewRound: { ids: currentReviewRoundIds() } }); announce("Started next review round"); }

// Keep just the last ordering per column. Compare in input order because ties use the host's order.
const orderedColumns = new Map();
function orderedCards(key, cards, kidOf) {
  const pins = boardControlVisible("pinCards") ? boardUi.pinned : null;
  const by = cardSort(key), hand = state.cardLayout?.order?.[key];
  let hit = orderedColumns.get(key);
  if (!hit || hit.by !== by || hit.hand !== hand || hit.pins !== pins || !sameRefs(cards, hit.input)) {
    const kids = new Set();
    const sorted = groupOrder(cards, kids, key);
    hit = { by, hand, pins, input: cards, sorted, kids };
    orderedColumns.set(key, hit);
  }
  for (const id of hit.kids) kidOf.add(id);
  return hit.sorted;
}

function treeToneOf(rootId) {
  let h = 2166136261;
  for (let i = 0; i < rootId.length; i++) { h ^= rootId.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0) % TREE_TONE_COUNT;
}
function buildTreeIndex(tasks, folded) {
  const byId = new Map(), visible = [];
  for (const t of tasks) { byId.set(t.id, t); if (!folded.has(t.id)) visible.push(t); }
  const rootOf = new Map(), ancestorsOf = new Map(), familyCount = new Map(), descListOf = new Map();
  for (const t of visible) {
    const chain = [], seen = new Set([t.id]);
    let cur = t, cycle = null;
    while (cur.parentId && byId.has(cur.parentId)) {
      if (seen.has(cur.parentId)) { cycle = [...seen]; break; }
      const p = byId.get(cur.parentId);
      seen.add(p.id); chain.push(p); cur = p;
    }
    const rootId = cycle ? cycle.slice().sort()[0] : cur.id;
    rootOf.set(t.id, rootId);
    const ancestors = chain.reverse().map((a) => ({ id: a.id, title: a.title }));
    ancestorsOf.set(t.id, ancestors);
    familyCount.set(rootId, (familyCount.get(rootId) || 0) + 1);
    for (const a of ancestors) {
      let list = descListOf.get(a.id);
      if (!list) descListOf.set(a.id, list = []);
      list.push(t);
    }
  }
  const index = new Map();
  for (const t of visible) {
    const rootId = rootOf.get(t.id), inTree = (familyCount.get(rootId) || 0) > 1;
    const ancestors = ancestorsOf.get(t.id) || [], parent = ancestors.at(-1) || null;
    const desc = descListOf.get(t.id) || [];
    const kidSummary = desc.length ? desc.slice(0, 6).map((d) => d.title).join(", ") + (desc.length > 6 ? `, +${desc.length - 6}` : "") : "";
    index.set(t.id, {
      rootId: inTree ? rootId : "",
      rootTitle: inTree ? (byId.get(rootId)?.title || "") : "",
      tone: inTree ? treeToneOf(rootId) : -1,
      parentId: parent ? parent.id : "",
      parentTitle: parent ? parent.title : "",
      ancestors,
      totalKids: desc.length,
      kidSummary,
    });
  }
  return index;
}
function localTreeLayout(cards, treeIndex) {
  const info = new Map();
  if (!cards?.length) return info;
  const stack = [], attachedChildren = new Map(), nodes = [];
  for (const t of cards) {
    while (stack.length && stack[stack.length - 1].id !== t.parentId) stack.pop();
    const parentEntry = stack.length ? stack[stack.length - 1] : null;
    const depth = parentEntry ? parentEntry.node.depth + 1 : 0;
    const g = treeIndex?.get(t.id);
    const rootId = g?.rootId || (parentEntry ? (parentEntry.node.rootId || parentEntry.id) : "");
    const tone = g ? g.tone : (rootId ? treeToneOf(rootId) : -1);
    const node = {
      id: t.id, depth, localParentId: parentEntry ? parentEntry.id : "",
      isLast: true, hasLocalKids: false, guides: [],
      rootId, rootTitle: g?.rootTitle || (parentEntry ? (parentEntry.node.rootTitle || renderTasksById.get(rootId)?.title || "") : ""), tone,
      parentId: g?.parentId || (parentEntry ? parentEntry.id : ""), parentTitle: g?.parentTitle || (parentEntry ? (renderTasksById.get(parentEntry.id)?.title || "") : ""),
      ancestors: g?.ancestors || [],
      totalKids: g?.totalKids || 0, kidSummary: g?.kidSummary || "",
      detached: !!(g?.parentId && depth === 0),
    };
    if (parentEntry) {
      parentEntry.node.hasLocalKids = true;
      let list = attachedChildren.get(parentEntry.id);
      if (!list) attachedChildren.set(parentEntry.id, list = []);
      list.push(node);
    }
    stack.push({ id: t.id, node });
    info.set(t.id, node);
    nodes.push(node);
  }
  for (const list of attachedChildren.values()) {
    for (let i = 0; i < list.length; i++) list[i].isLast = i === list.length - 1;
  }
  for (const node of nodes) {
    if (node.depth > 1) {
      const p = info.get(node.localParentId);
      node.guides = p ? [...p.guides, !p.isLast] : [];
    }
  }
  return info;
}
function taskTreeInfo(t) {
  if (!t) return null;
  const cached = cachedBoardModel?.treeIndex?.get(t.id);
  if (cached) return cached;
  if (!t.parentId || !renderTasksById.has(t.parentId)) return null;
  const chain = [], seen = new Set([t.id]);
  let cur = t, cycle = null;
  while (cur.parentId && renderTasksById.has(cur.parentId)) {
    if (seen.has(cur.parentId)) { cycle = [...seen]; break; }
    const p = renderTasksById.get(cur.parentId);
    seen.add(p.id); chain.push(p); cur = p;
  }
  const rootId = cycle ? cycle.slice().sort()[0] : cur.id;
  const ancestors = chain.reverse().map((a) => ({ id: a.id, title: a.title })), parent = ancestors.at(-1) || null;
  return { rootId, rootTitle: renderTasksById.get(rootId)?.title || "", tone: treeToneOf(rootId), parentId: parent?.id || "", parentTitle: parent?.title || "", ancestors, totalKids: 0, kidSummary: "" };
}
const treeSig = (tr) => !tr ? "" : `${tr.depth}:${tr.isLast ? 1 : 0}${tr.hasLocalKids ? 1 : 0}${tr.detached ? 1 : 0}:${tr.guides.map((g) => (g ? 1 : 0)).join("")}:${tr.rootId}:${tr.tone}:${tr.totalKids}:${tr.kidSummary}:${tr.ancestors.map((a) => `${a.id}:${a.title}`).join("\0")}`;

let cachedBoardModel = null, cachedBoardModelDeps = null;
function boardModel(look, mode) {
  const tasks = state.tasks || [], impl = LOOK_IMPLS[look];
  const hasSearch = !!impl?.search?.(mode) && (!impl.searchOnRequest || hostSearch);
  const query = hasSearch ? boardUi.query : "", providerF = hasSearch ? boardUi.provider : "", accountF = hasSearch ? boardUi.account : "", stateF = hasSearch ? boardUi.stateFilter : "";
  const deps = [look, mode, tasks, state.cardOrder, state.cardLayout, state.setup, snapshotReady, query, providerF, accountF, stateF, boardUi.pinned, boardControlVisible("pinCards"), boardUi.folded, boardUi.reviewRound, STALE_WAIT_MS, QUIET_FROM, Math.floor(Date.now() / 60_000)];
  if (cachedBoardModel && sameRefs(deps, cachedBoardModelDeps)) {
    const open = renderTasksById.get(boardUi.sel) || null;
    return cachedBoardModel.open === open ? cachedBoardModel : { ...cachedBoardModel, open };
  }
  const words = query ? String(query).toLowerCase().split(/\s+/).filter(Boolean) : null, hasWords = !!(words && words.length);
  const folded = hiddenChildren(), treeIndex = buildTreeIndex(tasks, folded), kidOf = new Set(), buckets = Object.create(null);
  for (const key of STATUS_ORDER) buckets[key] = { cards: [], total: 0 };
  let staleCount = 0;
  for (const t of tasks) {
    if (folded.has(t.id)) continue;
    const column = columnOf(t), b = buckets[column];
    if (!b) continue;
    b.total++;
    if ((providerF && providerKey(t) !== providerF) || (accountF && (t.account || "") !== accountF) || (hasWords && !matchesQuery(t, words, column))) continue;
    const stale = isStaleCard(t);
    if (stale) staleCount++;
    if ((stateF === "stale" && !stale) || (stateF === "waiting" && !isWaitingOrBlocked(t)) || (stateF === "pinned" && !isPinned(t.id))) continue;
    b.cards.push(t);
  }
  const byKey = Object.create(null);
  const groups = STATUS_ORDER.map((key) => { const { cards, total } = buckets[key]; return (byKey[key] = { key, word: STATUS_INFO[key].word, cards: orderedCards(key, cards, kidOf), total }); });
  let roundHeld = null;
  if (impl?.reviewRound && boardUi.reviewRound && !hasWords && !providerF && !accountF && !stateF) {
    const rr = applyReviewRound(byKey["needs-input"].cards, byKey.review.cards, boardUi.reviewRound.ids);
    byKey["needs-input"].cards = rr.needs; byKey.review.cards = rr.review;
    roundHeld = { active: true, needs: rr.heldNeeds.length, review: rr.heldReview.length, total: rr.heldTotal };
  }
  const counts = { all: 0, stale: staleCount };
  for (const g of groups) { counts[g.key] = g.cards.length; counts.all += g.cards.length; }
  const result = {
    look, mode, tasks, groups, byKey, kidOf, treeIndex, counts, roundHeld, queue: [...byKey["needs-input"].cards, ...byKey.review.cards],
    open: renderTasksById.get(boardUi.sel) || null, empty: snapshotReady && tasks.length === 0,
    none: tasks.length > 0 && counts.all === 0 && !roundHeld?.total, setup: !!state.setup,
  };
  cachedBoardModel = result; cachedBoardModelDeps = deps;
  return result;
}
const groupsFor = (model, filter) => filter === "all" ? model.groups : [model.byKey[filter]].filter(Boolean);

const actionResetRev = new Map();
let renderGlobalSummarySig = "", renderGlobalCardSig = "", renderArchivedSig = "";
function prepareRenderSigs() {
  renderGlobalSummarySig = stateHash([
    !!state.asana, !!state.obsidian, !!state.github?.available, !!state.pr?.available, state.pr?.repo?.host || "", state.contextSource || "",
    state.boardVisibility || null, !!state.metaLord?.config?.enabled, !!state.metaLord?.config?.paused, state.metaLord?.config?.maxRoundsPerCard || 0,
    state.providerPanels || null, state.nativePanels || null, state.actionPicks || null, state.hostTimezone || "", state.hostTimeOffsets || null,
    typeof activeLimitsKey === "function" ? activeLimitsKey() : "", QUIET_FROM, QUIET_LATE, STALE_WAIT_MS,
  ]);
  renderGlobalCardSig = stateHash([renderGlobalSummarySig, state.cards || null, state.deliverEveryTurns ?? 3, state.profiles || null, state.councils || null, RECENT]);
  renderArchivedSig = state.archived?.length ? stateHash([state.archived, state.hostTimezone || "", state.hostTimeOffsets || null]) : "";
}
const liveShapeCache = new WeakMap();
function liveShapeSig(t) {
  let shape = liveShapeCache.get(t);
  if (shape === undefined) { const { doing, liveHeartbeat, updatedAt, lastEventAt, _rev, ...rest } = t; liveShapeCache.set(t, shape = stateHash(rest)); }
  return shape;
}
function summarySig(t, { kid = false, narrow = false, tree = null } = {}) {
  const id = t.id, st = t.status === "running" && (t.doing?.at || t.liveHeartbeat) && renderLiveSet.has(id) ? statusLine(t) : null;
  const shape = st && st.kind === "live" && (st.doingAt || st.liveHeartbeat) ? `live:${liveShapeSig(t)}` : taskSig(t);
  let sig = `${shape}|${boardUi.sel === id ? 1 : 0}${kid ? 1 : 0}${narrow ? 1 : 0}${isPinned(id) ? 1 : 0}${isStaleCard(t) ? 1 : 0}${renderLiveSet.has(id) ? 1 : 0}${renderOwnSet.has(id) ? 1 : 0}${renderFirstTurnSet.has(id) ? 1 : 0}${renderPanelFirstTurnSet.has(id) ? 1 : 0}${finishClicked.has(id) ? 1 : 0}|${actionResetRev.get(id) || 0}|${waitingOn.get(id) || 0}|${startIn.get(id) || ""}|${resumeIn.get(id) || ""}|${renderGlobalSummarySig}|${state.metaLord?.cardCoverage?.[id] || ""}`;
  if (tree) sig += `|tr${treeSig(tree)}`;
  if (t.nativeSubagent) sig += `|p${renderTasksById.get(t.parentId)?.title || ""}`;
  if (t.status === "running") { const qm = quietMinutes(t); if (qm >= QUIET_FROM) sig += `|q${qm}`; }
  if (t.run) {
    const kids = foldedKids(t);
    if (kids.length) sig += `|r${kids.map((k) => `,${k.id}:${taskSig(k)}:${columnOf(k)}`).join("")}`;
  }
  return sig;
}
function openCardSig(t, { brief = false, nohead = false, pagerSig = "" } = {}) {
  const id = t.id;
  let sig = `${summarySig(t)}|${renderGlobalCardSig}|${brief ? 1 : 0}${nohead ? 1 : 0}|${pagerSig}`;
  if (t.status === "queued" && !t.sessionId && typeof accountHeadroomFor === "function") { const hr = accountHeadroomFor(t.account || state.activeAccount); sig += `|hr:${hr?.text || ""}:${hr?.nextResetAt || ""}`; }
  if (t.parentId) {
    const ti = taskTreeInfo(t);
    sig += `|p${renderTasksById.get(t.parentId)?.title || ""}|pa${ti?.ancestors?.map((a) => `${a.id}:${a.title}`).join("\0") || ""}`;
  }
  if (t.dependsOn?.length) sig += `|dep${t.dependsOn.map((d) => renderTasksById.get(d)?.title || d).join("\0")}`;
  const mlAsk = state.metaLord?.finishAsks?.find((a) => a.cardId === id);
  if (mlAsk) sig += `|mla:${mlAsk.turn}`;
  if (t.run) for (const k of foldedKids(t)) sig += `|rk${summarySig(k, { narrow: true })}`;
  return sig + `|ui:${openPrompts.has(id) ? 1 : 0}${showAll.has(id) ? 1 : 0}${detailOpen.has(id) ? 1 : 0}${profileOpen.has(id) ? 1 : 0}${briefOpen.has(id) ? 1 : 0}:${agentToggle.has(id) ? (agentToggle.get(id) ? 1 : 0) : -1}`;
}

let scrollDirty = false;
function reconcileChildren(container, nodes, afterNode = null, endNode = null) {
  const kept = new Set(nodes);
  let removed = 0, cur = afterNode ? afterNode.nextSibling : container.firstChild;
  while (cur && cur !== endNode) { const next = cur.nextSibling; if (!kept.has(cur)) { cur.remove(); removed++; } cur = next; }
  if (removed > 1) scrollDirty = true;
  cur = afterNode ? afterNode.nextSibling : container.firstChild;
  for (const want of nodes) { if (cur === want) cur = cur.nextSibling; else container.insertBefore(want, cur || endNode); }
}
function reconcileKeyed(container, items, keyFn, sigFn, renderFn, afterNode = null, endNode = null) {
  const cache = container._rk || (container._rk = new Map()), nextCache = new Map(), nodes = new Array(items.length);
  let allHit = items.length === cache.size;
  for (let i = 0; i < items.length; i++) {
    const item = items[i], key = keyFn(item), sig = sigFn(item), prev = cache.get(key);
    const node = prev && prev.sig === sig && prev.node.parentNode === container ? prev.node : (allHit = false, renderFn(item));
    nodes[i] = node; nextCache.set(key, { node, sig });
  }
  if (allHit) {
    let cur = afterNode ? afterNode.nextSibling : container.firstChild, inOrder = true;
    for (const n of nodes) { if (cur !== n) { inOrder = false; break; } cur = cur.nextSibling; }
    if (inOrder && cur === endNode) { container._rk = nextCache; return; }
  }
  reconcileChildren(container, nodes, afterNode, endNode);
  container._rk = nextCache;
}
function memoCard(container, t, opts = {}, fallbackFn = null, fallbackKey = "") {
  if (!t) {
    container._mc = null;
    if (container._mFallback !== fallbackKey || (container._mFallbackLen > 0 && container.childNodes.length === 0)) {
      const nodes = fallbackFn ? fallbackFn() : [];
      container.replaceChildren(...nodes); container._mFallback = fallbackKey; container._mFallbackLen = nodes.length; scrollDirty = true;
    }
    return;
  }
  const sig = openCardSig(t, opts), prev = container._mc;
  if (prev && prev.id === t.id && prev.sig === sig && prev.node.parentNode === container) {
    if (cardShowsTerminal(t) && activeVisibleCards) activeVisibleCards.add(t.id);
    return;
  }
  const cardNode = card(t, opts), node = opts.wrap ? opts.wrap(cardNode) : cardNode;
  container.replaceChildren(node);
  container._mc = { id: t.id, sig, node }; container._mFallback = null; container._mFallbackLen = 0; scrollDirty = true;
}
function syncChildren(parent, desired) {
  const kids = parent.childNodes;
  if (kids.length === desired.length && desired.every((n, i) => kids[i] === n)) return;
  scrollDirty = true;
  reconcileChildren(parent, desired);
}

function trackScrollRegions(regions) {
  for (const node of regions) {
    if (node._scrollTracked) continue;
    node._scrollTracked = true; node._scrollTop = 0;
    node.addEventListener("scroll", () => { node._scrollTop = node.scrollTop; }, { passive: true });
  }
}
function keepScroll(fn) {
  const regions = mounted?.scrollRegions || boardRoot.querySelectorAll("[data-scroll]"), kept = [];
  for (const node of regions) {
    if (node.hidden) continue;
    const top = node._scrollTracked ? (node._scrollTop || 0) : node.scrollTop;
    if (top > 0) kept.push([node, node.dataset.scroll, top]);
  }
  scrollDirty = false; fn();
  if (!scrollDirty || !kept.length) return;
  for (const [orig, key, top] of kept) {
    const node = orig.isConnected ? orig : boardRoot.querySelector(`[data-scroll="${cssEsc(key)}"]`);
    if (node && node.scrollTop !== top) { node.scrollTop = top; node._scrollTop = top; }
  }
}
const FOCUS_FIELDS = ["data-refine-focus", "data-review-answer"];
function keepFocus(fn) {
  const active = document.activeElement;
  if (!active || active === document.body) { fn(); return; }
  const field = FOCUS_FIELDS.find((attr) => active.matches(`textarea[${attr}]`)), fieldValue = field && active.getAttribute(field);
  const terminal = active.closest(".xterm")?.closest(".card-terminal")?.dataset.terminalTask;
  const planTask = active.closest(".plan") ? active.closest(".card[data-task]")?.dataset.task : undefined;
  const planLabel = planTask && (active.ariaLabel || active.textContent), key = active.dataset?.focusKey;
  const selection = typeof active.selectionStart === "number" ? [active.selectionStart, active.selectionEnd, active.selectionDirection] : null;
  fn();
  if (document.activeElement === active) return;
  if (terminal) { cardTerminals?.focus(terminal); return; }
  const target = active.isConnected ? (document.hasFocus() ? active : null)
    : (field && document.querySelector(`textarea[${field}="${cssEsc(fieldValue)}"]`))
      || (planTask && [...document.querySelectorAll(`.card[data-task="${cssEsc(planTask)}"] .plan :is(input, select, button, summary)`)].find((e) => (e.ariaLabel || e.textContent) === planLabel))
      || (key && firstShown(`[data-focus-key="${cssEsc(key)}"]`));
  if (!target) return;
  target.focus({ preventScroll: true });
  if (selection && typeof target.selectionStart === "number") target.setSelectionRange(...selection);
}

function syncNotice() {
  const text = errorBox.textContent.trim(), newer = typeof state.newerVersion === "string" ? state.newerVersion.trim() : "", isReload = !text && !!newer;
  errorBox.hidden = isReload; reloadBox.hidden = !isReload;
  noticeBox.classList.toggle("err", !isReload); noticeBox.classList.toggle("info", isReload);
  if (isReload) {
    if (reloadBox.dataset.ver !== newer) {
      reloadBox.dataset.ver = newer;
      reloadBox.replaceChildren(el("span", { textContent: `Newer version v${newer} installed` }),
        button("Reload window", () => send("reloadWindow"), "Reload this window to use the newer installed version of Entomatical", "b-sec"));
    }
    noticeBox.hidden = `reload:${newer}` === boardUi.dismissed;
  } else {
    noticeBox.hidden = !text || text === boardUi.dismissed;
  }
}
const showLayer = (node, on) => { node.hidden = !on; };
function placeAccounts() {
  if (accountsPop.hidden) return;
  const anchor = [usageStrip, usageButton].find((n) => n && isShown(n));
  if (!anchor) { accountsPop.style.setProperty("--accts-top", ""); return; }
  const opener = anchor.getBoundingClientRect(), frame = boardRoot.getBoundingClientRect(), s = uiScale(), top = opener.height ? Math.round((opener.bottom - frame.top) / s) + 4 : 0;
  accountsPop.style.setProperty("--accts-top", top > 36 && top < frame.height / s / 2 ? `${top}px` : "");
}
const themeButton = (iconOnly) => boardControl("theme", iconOnly ? iconButton("Theme", "layout", () => send("chooseTheme")) : button("Theme", () => send("chooseTheme"), "", "b-ghost", "layout"));
const filterProviderBox = choose("Filter by provider", [["", "All providers"], ...AGENT_PROVIDERS]);
const filterAccountBox = choose("Filter by account", [["", "All accounts"]]);
const pinnedFilterOption = el("option", { value: "pinned", textContent: "Pinned only" });
const filterStateBox = el("select", { ariaLabel: "Filter by state" },
  ...optList([["", "All states"], ["waiting", "Waiting or blocked"], ["stale", "Stale or long-waiting"]]), pinnedFilterOption);
filterProviderBox.onchange = () => setUi({ provider: filterProviderBox.value });
filterAccountBox.onchange = () => setUi({ account: filterAccountBox.value });
filterStateBox.onchange = () => setUi({ stateFilter: filterStateBox.value });
const clearFiltersBtn = button("Clear filters", () => { searchInput.value = ""; setUi({ provider: "", account: "", stateFilter: "", query: "", filter: "all" }); }, "", "b-ghost");
const filterPop = withFeatureSettings("filters", el("div", { className: "pop flt-pop", role: "dialog", ariaLabel: "Filters", hidden: true, data: { scroll: "filters" } },
  el("div", { className: "flt-head" }, el("strong", { textContent: "Filters" }), clearFiltersBtn, iconButton("Close", "x", () => setUi({ filtersOpen: false }))),
  el("div", { className: "flt-grid" }, filterProviderBox, filterAccountBox, filterStateBox),
  el("p", { className: "muted flt-hint", textContent: "Shortcuts: j/k or ↑/↓ navigate cards, Enter opens, Esc closes" })));
const filterToggleCount = el("span", { className: "flt-n", hidden: true });
const filterToggle = boardControl("filters", el("button", { className: "flt-btn", ariaLabel: "Filters", title: "Filters", data: { focusKey: "filters-toggle" }, attr: { "aria-expanded": "false" },
  onclick: (e) => { e.stopPropagation(); setUi({ filtersOpen: !boardUi.filtersOpen, accounts: false }); } }, icon("filter"), filterToggleCount));
let filterAccountRefs, filterAccounts;
function syncFiltersUi() {
  if (!boardControlVisible("filters") && (boardUi.filtersOpen || activeExtraFilterCount())) { Object.assign(boardUi, { provider: "", account: "", stateFilter: "", filtersOpen: false }); saveBoardUi(); }
  const pinFilter = boardControlVisible("pinCards");
  pinnedFilterOption.hidden = !pinFilter;
  if (!pinFilter && boardUi.stateFilter === "pinned") { boardUi.stateFilter = ""; saveBoardUi(); }
  const refs = [state.accounts, state.tasks];
  if (!sameRefs(refs, filterAccountRefs)) {
    const names = new Set(state.accounts || []);
    for (const t of state.tasks || []) if (t.account) names.add(t.account);
    filterAccounts = [...names];
    const key = JSON.stringify(filterAccounts);
    if (filterAccountBox.dataset.list !== key) { fillSelect(filterAccountBox, [["", "All accounts"], ...filterAccounts.map((a) => [a, a])]); filterAccountBox.dataset.list = key; }
    filterAccountRefs = refs;
  }
  const accounts = filterAccounts;
  if (snapshotReady && boardUi.account && !accounts.includes(boardUi.account)) { boardUi.account = ""; saveBoardUi(); }
  filterProviderBox.value = boardUi.provider || ""; filterAccountBox.value = accounts.includes(boardUi.account) ? boardUi.account : ""; filterStateBox.value = boardUi.stateFilter || "";
  const activeCount = activeExtraFilterCount();
  filterToggleCount.textContent = String(activeCount); filterToggleCount.hidden = activeCount === 0;
  filterToggle.classList.toggle("on", activeCount > 0 || boardUi.filtersOpen);
  filterToggle.setAttribute("aria-expanded", String(boardUi.filtersOpen));
  clearFiltersBtn.disabled = activeCount === 0 && !boardUi.query && boardUi.filter === "all";
}
function placeFilters() {
  if (!boardControlVisible("filters") || !boardUi.filtersOpen) { showLayer(filterPop, false); return; }
  const boxShown = isShown(searchBox), popShown = boxShown || hostSearch;
  showLayer(filterPop, popShown);
  if (!popShown) return;
  const frame = boardRoot.getBoundingClientRect(), s = uiScale();
  let top = 8, left = Math.max(8, Math.round((frame.width / s - 280) / 2));
  if (boxShown) {
    const r = searchBox.getBoundingClientRect();
    top = Math.max(8, Math.round((r.bottom - frame.top) / s) + 4);
    left = Math.max(8, Math.min(Math.round((r.left - frame.left) / s), Math.max(8, frame.width / s - 288)));
  }
  filterPop.style.top = `${top}px`; filterPop.style.left = `${left}px`;
}
const settingsButton = (iconOnly) => withFeatureSettings("board", iconOnly ? iconButton("Settings", "gear", () => send("openSettings")) : button("Settings", () => send("openSettings"), "", "b-ghost", "gear"));
const layerPopover = (label, scrollKey) => el("div", { className: "pop", role: "dialog", ariaLabel: label, hidden: true, data: { scroll: scrollKey } });
const layerModal = (label, scrollKey, onShade) => ({
  shade: el("div", { className: "shade", hidden: true, onclick: () => onShade() }),
  box: el("div", { className: "pop modal", role: "dialog", ariaLabel: label, hidden: true, data: { scroll: scrollKey }, attr: { "aria-modal": "true" } }),
});
function layerDrawer(label, scrollKey, narrow, onClose) {
  const close = button(narrow ? "Board" : "Close", () => onClose(), "", "b-ghost", narrow ? "left" : "x");
  close.dataset.focusKey = "close";
  const body = el("div", { className: "dr-body", data: { scroll: scrollKey } });
  return { el: el("aside", { className: "drawer", role: "dialog", ariaLabel: label, hidden: true }, el("div", { className: "dr-bar" }, close), body), body };
}
const pageBar = (onBack) => {
  const back = button("Board", () => onBack(), "", "b-ghost", "left");
  back.dataset.focusKey = "back";
  return el("div", { className: "page-bar" }, back);
};

const boardRoot = withFeatureSettings("board", el("div", { className: "vs", id: "board" }));
document.body.append(boardRoot);
const searchInput = withFeatureSettings("filters", el("input", { id: "board-search", type: "search", placeholder: "Search cards", value: boardUi.query }), { keepDefaults: true });
let searchInputRaf;
searchInput.addEventListener("input", () => {
  boardUi.query = searchInput.value; saveBoardUi();
  if (typeof requestAnimationFrame !== "function") { render(); return; }
  if (searchInputRaf === undefined) searchInputRaf = requestAnimationFrame(() => { searchInputRaf = undefined; render(); });
});
searchInput.addEventListener("keydown", (e) => { if (e.key === "Escape" && searchInput.value) { e.preventDefault(); searchInput.value = ""; setUi({ query: "" }); } });
const searchBox = withFeatureSettings("filters", el("div", { className: "find" }, el("label", { className: "vh", htmlFor: "board-search", textContent: "Search cards" }), icon("search"), searchInput, filterToggle));

let hostSearch = false, hostSearchSent = "";
const hostSearchKey = () => `${activeExtraFilterCount()}\0${boardUi.query}`;
function openSearch() {
  const impl = LOOK_IMPLS[currentLook()];
  if (!impl?.search?.(currentMode())) return;
  if (!impl.searchOnRequest) { if (isShown(searchBox)) { searchInput.focus(); searchInput.select(); } return; }
  setUi({ compose: false, accounts: false, sel: null });
  send("searchCards", { query: boardUi.query, filters: activeExtraFilterCount() });
}
function hostSearchChanged(m) {
  if (m.open === false) { hostSearch = false; searchInput.value = ""; setUi({ query: "", provider: "", account: "", stateFilter: "", filtersOpen: false }); return; }
  const query = typeof m.query === "string" ? m.query : "";
  hostSearch = true; searchInput.value = query; boardUi.query = query; hostSearchSent = hostSearchKey(); setUi({});
}
function reportHostSearch() {
  if (!hostSearch) return;
  if (!LOOK_IMPLS[currentLook()]?.searchOnRequest) { hostSearch = false; send("searchClose"); return; }
  const key = hostSearchKey();
  if (key !== hostSearchSent) { hostSearchSent = key; send("searchState", { query: boardUi.query, filters: activeExtraFilterCount() }); }
}

const SETUP_VIS_OPTIONS = [
  { id: "local", label: "Local", sub: "Local only", desc: "Local git repository only. Stay local or add any remote later." },
  { id: "private", label: "Private", sub: "Remote / P2P" }, { id: "public", label: "Public", sub: "Remote / P2P" },
];
const SETUP_HOST_OPTIONS = [
  { id: "github", label: "GitHub", sub: "gh CLI / URL", desc: "GitHub repository via gh CLI, or connect a GitHub remote URL.", needsUrl: true },
  { id: "gitlab", label: "GitLab", sub: "glab CLI / URL", desc: "GitLab repository via glab CLI, or connect a GitLab remote URL.", needsUrl: true },
  { id: "forgejo", label: "Forgejo", sub: "Codeberg / URL", desc: "Connect a Forgejo, Codeberg, or Gitea remote URL to origin.", needsUrl: true },
  { id: "bitbucket", label: "Bitbucket", sub: "Remote URL", desc: "Connect a Bitbucket remote URL to origin.", needsUrl: true },
  { id: "radicle", label: "Radicle", sub: "Peer-to-peer", desc: "Peer-to-peer Radicle repository via rad CLI alongside local Git.", needsUrl: false },
];
let selectedSetupVis = "local", selectedSetupHost = "github";
const setupDesc = el("p", { className: "setup-desc" }), setupUrlInput = el("input", { type: "text", className: "setup-url", placeholder: "Remote URL (optional)", ariaLabel: "Remote repository URL", hidden: true });
function makeSetupRadioGroup(ariaLabel, options, getSelected, setSelected) {
  const buttons = options.map((opt) => el("button", {
    type: "button", className: "setup-opt", role: "radio", title: opt.desc || opt.label, data: { repoOption: opt.id },
    onclick: () => { setSelected(opt.id); syncSetupRepoUi(); },
  }, el("span", { className: "setup-opt-name", textContent: opt.label }), el("span", { className: "setup-opt-sub", textContent: opt.sub })));
  const group = el("div", { className: "setup-opts", role: "radiogroup", ariaLabel }, ...buttons);
  group.addEventListener("keydown", (e) => {
    const n = options.length, cur = options.findIndex((o) => o.id === getSelected());
    const next = { ArrowRight: (cur + 1) % n, ArrowDown: (cur + 1) % n, ArrowLeft: (cur - 1 + n) % n, ArrowUp: (cur - 1 + n) % n, Home: 0, End: n - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault(); setSelected(options[next].id); syncSetupRepoUi(); buttons[next].focus();
  });
  return { group, buttons };
}
const setupVis = makeSetupRadioGroup("Repository", SETUP_VIS_OPTIONS, () => selectedSetupVis, (id) => { selectedSetupVis = id; });
const setupHost = makeSetupRadioGroup("Host / Network", SETUP_HOST_OPTIONS, () => selectedSetupHost, (id) => { selectedSetupHost = id; });
const setupHostWrap = el("div", { className: "setup-group", hidden: true }, el("div", { className: "setup-head", textContent: "Host / Network" }), setupHost.group);
const setupSubmitBtn = button("Set up", () => send("setUpWorkspace", {
  visibility: selectedSetupVis, repoSystem: selectedSetupVis === "local" ? "local" : selectedSetupHost,
  ...(setupUrlInput.hidden ? {} : { remoteUrl: setupUrlInput.value.trim() }),
}), "Make the workspace file and initialize the selected repository system, then reopen the window", "b-pri");
const setupBox = el("div", { className: "setup-panel", hidden: true }, el("div", { className: "setup-head", textContent: "Repository" }), setupVis.group, setupHostWrap, setupDesc, setupUrlInput, el("div", { className: "setup-acts" }, setupSubmitBtn));
function syncSetupGroup(options, buttons, activeId) {
  for (let i = 0; i < options.length; i++) {
    const btn = buttons[i], on = options[i].id === activeId;
    btn.classList.toggle("on", on); btn.setAttribute("aria-checked", String(on)); btn.tabIndex = on ? 0 : -1;
  }
}
function syncSetupRepoUi() {
  const vis = SETUP_VIS_OPTIONS.find((o) => o.id === selectedSetupVis) || SETUP_VIS_OPTIONS[0];
  const host = SETUP_HOST_OPTIONS.find((o) => o.id === selectedSetupHost) || SETUP_HOST_OPTIONS[0], isLocal = vis.id === "local";
  syncSetupGroup(SETUP_VIS_OPTIONS, setupVis.buttons, vis.id); syncSetupGroup(SETUP_HOST_OPTIONS, setupHost.buttons, host.id);
  setupHostWrap.hidden = isLocal; setupDesc.textContent = isLocal ? vis.desc : host.desc; setupUrlInput.hidden = isLocal || !host.needsUrl;
}
function syncSetupBox(show) { setupBox.hidden = !show; if (show) syncSetupRepoUi(); }

const reloadBox = el("div", { className: "note-reload", hidden: true });
const noticeBox = withFeatureSettings("errorLog", el("div", { className: "note err", role: "status", hidden: true }, icon("alert"), el("div", { className: "note-body" }, errorBox, setupBox, reloadBox),
  iconButton("Dismiss", "x", () => setUi({ dismissed: errorBox.textContent.trim() || (state.newerVersion ? `reload:${state.newerVersion}` : "") }))), { keepDefaults: true });
const accountsPop = withFeatureSettings("accounts", el("div", { className: "pop accts", role: "dialog", ariaLabel: "Accounts", hidden: true }, accountsBox));

function topPopup() {
  const cbTop = typeof chatBoardPopup === "function" && chatBoardPopup();
  if (cbTop) return cbTop;
  const mlTop = typeof metaLordPopup === "function" && metaLordPopup();
  if (mlTop) return mlTop;
  if (boardUi.filtersOpen && !filterPop.hidden) return { el: filterPop, close: () => setUi({ filtersOpen: false }) };
  if (boardUi.accounts && !accountsPop.hidden) return { el: accountsPop, close: () => toggleAccounts(false) };
  if (boardUi.compose) { const dlg = composerBox.closest('[role="dialog"]'); if (dlg && !dlg.hidden) return { el: dlg, close: closeComposer }; }
  if (boardUi.sel && LOOK_IMPLS[currentLook()]?.cardOverlay?.(currentMode())) {
    const dlg = boardRoot.querySelector('aside.drawer[role="dialog"]');
    if (dlg && !dlg.hidden) return { el: dlg, close: closeCard };
  }
  return null;
}

let popupDownEl = null;
const isAccountsTrigger = (top, target) => top?.el === accountsPop && !!target.closest?.(".usage-strip .up-pill, .usage-btn, .ib-usage .up-pill, .ib-usage .lnk");
const isChatTrigger = (top, target) => top?.el?.classList?.contains("cb-drawer") && !!target.closest?.(".cb-btn");
boardRoot.addEventListener("mousedown", (e) => {
  if (e.button !== 0) { popupDownEl = null; return; }
  if (typeof actionMenu !== "undefined" && !actionMenu.hidden) { popupDownEl = null; if (!e.target.closest?.(".split-arrow")) e.preventDefault(); return; }
  const top = topPopup();
  popupDownEl = top && top.el.contains(e.target) ? top.el : null;
  if (top && !popupDownEl && !isAccountsTrigger(top, e.target) && !isChatTrigger(top, e.target)) e.preventDefault();
}, true);
window.addEventListener("blur", () => { popupDownEl = null; });
window.addEventListener("pointercancel", () => { popupDownEl = null; });
boardRoot.addEventListener("click", (e) => {
  const downEl = popupDownEl; popupDownEl = null;
  if (typeof actionMenu !== "undefined" && !actionMenu.hidden) {
    if (typeof shutActionMenu === "function" && !e.target.closest?.(".split-arrow")) { shutActionMenu(false); e.preventDefault(); e.stopPropagation(); }
    return;
  }
  const top = topPopup();
  if (!top || top.el.contains(e.target) || downEl === top.el || isAccountsTrigger(top, e.target) || isChatTrigger(top, e.target)) return;
  e.preventDefault(); e.stopPropagation(); top.close();
}, true);
boardRoot.addEventListener("click", (e) => {
  const holder = e.target.closest?.("[data-id]"), control = e.target.closest?.("button, select, input, textarea, label, summary, a");
  if (!holder || (control ? !control.hasAttribute("data-open") : !!getSelection()?.toString().trim())) return;
  openCard(holder.dataset.id, { toggle: !!LOOK_IMPLS[currentLook()]?.toggleOpen, focus: true });
});
let hoveredTreeRoot = "";
function setTreeHover(rootId) {
  const next = rootId || "";
  if (next === hoveredTreeRoot) return;
  if (hoveredTreeRoot) for (const n of boardRoot.querySelectorAll(".tree-hi")) n.classList.remove("tree-hi");
  hoveredTreeRoot = next;
  if (next) for (const n of boardRoot.querySelectorAll(`[data-tree-root="${cssEsc(next)}"]`)) n.classList.add("tree-hi");
}
boardRoot.addEventListener("pointerover", (e) => {
  const holder = e.target.closest?.("[data-tree-root]");
  setTreeHover(holder?.dataset.treeRoot || "");
});
boardRoot.addEventListener("pointerleave", () => setTreeHover(""));
const anyModalDialogOpen = () => promptEditor.open || (typeof prAnyDialogOpen === "function" && prAnyDialogOpen()) || !!document.querySelector("dialog.horizon-case[open]");
document.addEventListener("keydown", (e) => {
  if (e.defaultPrevented || anyModalDialogOpen() || themeEditor.contains(e.target) || e.target.closest?.(".xterm")) return;
  if (typeof actionMenu !== "undefined" && !actionMenu.hidden) return;
  if (e.key === "Escape") {
    const cbTop = typeof chatBoardPopup === "function" && chatBoardPopup();
    const mlTop = typeof metaLordPopup === "function" && metaLordPopup();
    if (cbTop) cbTop.close();
    else if (mlTop) mlTop.close();
    else if (boardUi.filtersOpen) setUi({ filtersOpen: false });
    else if (boardUi.accounts) toggleAccounts(false);
    else if (boardUi.compose) closeComposer();
    else if (boardUi.sel && LOOK_IMPLS[currentLook()]?.cardOverlay?.(currentMode())) closeCard();
    else if (hostSearch) send("searchClose");
    else return;
    e.preventDefault(); return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.("input, textarea, select, [contenteditable]")) return;
  if (boardUi.accounts || boardUi.compose || boardUi.filtersOpen || (typeof chatBoardPopup === "function" && chatBoardPopup()) || (typeof metaLordPopup === "function" && metaLordPopup()) || (boardUi.sel && LOOK_IMPLS[currentLook()]?.cardOverlay?.(currentMode()))) return;
  if (["j", "k", "ArrowDown", "ArrowUp"].includes(e.key)) {
    const titles = [...boardRoot.querySelectorAll("[data-id] > * button.tt, [data-id] button.tt")].filter(isShown);
    if (!titles.length) return;
    const step = e.key === "j" || e.key === "ArrowDown" ? 1 : -1, cur = titles.indexOf(document.activeElement);
    e.preventDefault(); titles[cur < 0 ? (step > 0 ? 0 : titles.length - 1) : (cur + step + titles.length) % titles.length].focus();
  }
});
new ResizeObserver((entries) => {
  const w = entries[0]?.contentRect?.width ?? boardRoot.clientWidth;
  if (w) { lastWidth = w; lastMode = w < NARROW_BELOW ? "narrow" : "wide"; if (boardRoot.dataset.mode && currentMode() !== boardRoot.dataset.mode) render(); }
}).observe(boardRoot);

const TYPING_GRACE_MS = 2000, NON_TEXT_INPUTS = new Set(["button", "checkbox", "color", "file", "hidden", "image", "radio", "range", "reset", "submit"]);
const isEditableElement = (node) => {
  if (!node || node.nodeType !== 1) return false;
  const tag = String(node.tagName || "").toLowerCase();
  if (tag === "textarea") return !node.readOnly && !node.disabled;
  if (tag === "input") return !node.readOnly && !node.disabled && !NON_TEXT_INPUTS.has((node.type || "text").toLowerCase());
  return !!node.isContentEditable || !!node.closest?.(".xterm");
};
let isComposing = false, lastTypingAt = 0, typingGraceTimer, lastFocusStateKey = "", focusReportQueued = false;
const isComposeOpen = () => !!boardUi.compose;
const isTypingNow = () => isComposing || (document.hasFocus() && isEditableElement(document.activeElement)) || (Date.now() - lastTypingAt < TYPING_GRACE_MS);
function sendFocusStateNow() {
  focusReportQueued = false;
  if (state.focusSync !== true) return;
  const payload = {
    composeOpen: isComposeOpen(),
    typing: anyModalDialogOpen() || themeEditor.contains(document.activeElement) || isTypingNow(),
    promptFocused: document.hasFocus() && isComposeOpen() && document.activeElement === promptBox,
    dictating: Boolean(recording), hasFocus: document.hasFocus(),
  };
  const key = Object.values(payload).join("|");
  if (key === lastFocusStateKey) return;
  lastFocusStateKey = key; send("focusState", payload);
}
function reportFocusState() { if (state.focusSync === true && !focusReportQueued) { focusReportQueued = true; queueMicrotask(sendFocusStateNow); } }
function clearTypingGrace(notify = true) { isComposing = false; lastTypingAt = 0; clearTimeout(typingGraceTimer); typingGraceTimer = undefined; if (notify) sendFocusStateNow(); }
function noteTypingActivity() {
  lastTypingAt = Date.now(); clearTimeout(typingGraceTimer);
  typingGraceTimer = setTimeout(() => { typingGraceTimer = undefined; reportFocusState(); }, TYPING_GRACE_MS + 50);
  reportFocusState();
}
shouldBlockTerminalFocus = (message) => {
  if (anyModalDialogOpen() || themeEditor.contains(document.activeElement) || isComposeOpen() || recording) return true;
  if (isTypingNow()) { const activeTerm = document.activeElement?.closest?.(".card-terminal")?.dataset.terminalTask; if (!activeTerm || activeTerm !== message?.id) return true; }
  return !message?.focus && !document.hasFocus();
};
document.addEventListener("compositionstart", () => { isComposing = true; noteTypingActivity(); }, true);
document.addEventListener("compositionend", () => { isComposing = false; noteTypingActivity(); }, true);
for (const type of ["input", "paste"]) document.addEventListener(type, (e) => { if (isEditableElement(e.target)) noteTypingActivity(); }, true);
document.addEventListener("keydown", (e) => { if (!/^(shift|control|alt|meta)$/i.test(e.key) && !(e.key === "Enter" && e.ctrlKey && e.target === promptBox) && isEditableElement(e.target)) noteTypingActivity(); }, true);
for (const type of ["focusin", "focusout"]) document.addEventListener(type, reportFocusState, true);
for (const type of ["focus", "blur"]) window.addEventListener(type, reportFocusState);
document.addEventListener("visibilitychange", reportFocusState);
