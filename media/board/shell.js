// Entomatical board, shell: the frame every look draws into, the board's own UI state (saved beside the drafts), the board model,
// the layers, the search box, the notice and the accounts popover, and the clicks, keys and resizes all looks share. Loaded after
// card-parts.js and before the looks, which register themselves here.
const LOOK_NAMES = ["lanes", "inbox", "focus", "table"];
const NARROW_BELOW = 720;
const LOOK_IMPLS = {};
let lookOverride = null, modeOverride = null;
// Which card is open, the composer and accounts layers, the Lanes tab, the filter, the search, the Focus position and whether Done
// is open. All but accounts and the dismissed notice survive a reload.
const boardUi = { sel: null, compose: false, accounts: false, tab: "needs-input", filter: "all", query: "", idx: 0, doneOpen: false, dismissed: "" };
for (const [key, value] of Object.entries(savedDrafts.boardUi || {})) {
  if (key in boardUi && (typeof value === typeof boardUi[key] || (key === "sel" && typeof value === "string"))) boardUi[key] = value;
}
let lastMode = "wide"; // the mode last measured: a hidden webview measures 0 wide and keeps it
let composerOpener = null, accountsOpener = null; // what had focus when the layer opened; it gets focus back when the layer shuts

const isShown = (node) => node.getClientRects().length > 0;
const firstShown = (selector) => [...document.querySelectorAll(selector)].find(isShown);

function savedBoardUi() {
  const { sel, compose, tab, filter, query, idx, doneOpen } = boardUi;
  return { sel, compose, tab, filter, query, idx, doneOpen, look: currentLook() };
}
function saveBoardUi() {
  vscode.setState({ ...(vscode.getState?.() || {}), boardUi: savedBoardUi() });
}
function setUi(patch) {
  Object.assign(boardUi, patch);
  saveBoardUi();
  render();
}

function openCard(id, { toggle } = {}) {
  if (!(state.tasks || []).some((t) => t.id === id)) return false;
  if (toggle && boardUi.sel === id) closeCard();
  else setUi({ sel: id, compose: false, accounts: false });
  return true;
}
function closeCard() {
  const id = boardUi.sel;
  setUi({ sel: null });
  if (id) firstShown(`[data-focus-key="tt:${CSS.escape(id)}"]`)?.focus();
}
// Lanes, and every look in the side bar, show the composer where the card would be, so it shuts the card; wide Inbox, Focus and
// Table keep the card beside it.
function openComposer() {
  const active = document.activeElement;
  if (active && active !== document.body && !composerBox.contains(active)) composerOpener = active;
  setUi({ compose: true, accounts: false, ...(currentMode() === "wide" && currentLook() !== "lanes" ? {} : { sel: null }) });
  grow(promptBox);
  ((taskForm.hidden && planSetup?.element) || promptBox).focus();
}
function closeComposer() {
  const opener = composerOpener;
  composerOpener = null;
  setUi({ compose: false });
  (opener && isShown(opener) ? opener : firstShown('[data-focus-key="new"]'))?.focus();
}
function toggleAccounts(open = !boardUi.accounts) {
  if (open && !boardUi.accounts) accountsOpener = document.activeElement;
  setUi({ accounts: open });
  if (open) accountsBox.querySelector("button:not(:disabled)")?.focus(); // while usage refreshes, its button is disabled
  else [usageButton, accountsOpener].find((b) => b && isShown(b))?.focus();
}

// A look whose file did not load is never chosen, so the board falls back to Lanes.
const knownLook = (name) => (LOOK_NAMES.includes(name) && LOOK_IMPLS[name] ? name : null);
function currentLook() {
  return knownLook(lookOverride) ?? knownLook(state.look) ?? knownLook(savedDrafts.boardUi?.look) ?? "lanes";
}
function currentMode() {
  if (modeOverride != null) return modeOverride;
  const width = boardRoot.clientWidth;
  if (width) lastMode = width < NARROW_BELOW ? "narrow" : "wide";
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
  const words = String(q || "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const text = [t.title, sessionShort(t), t.id, t.account, modelText(t), STATUS_INFO[columnOf(t)]?.word, providerLabel(t)]
    .filter(Boolean).join("\n").toLowerCase();
  return words.every((w) => text.includes(w));
}
// Newest first, one group at a time: a child sits right after its parent only when both are in the group, otherwise it is ranked
// on its own. The ids drawn after their parent go into kidOf.
function groupOrder(here, kidOf) {
  const byNewest = (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
  const hereIds = new Set(here.map((t) => t.id));
  const hereByParent = new Map();
  const roots = [];
  for (const t of here) {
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
    if (kids) kids.sort(byNewest).forEach(visit);
  };
  roots.sort(byNewest).forEach(visit);
  return cards;
}
// What every look draws from (contract 2.9). Run children folded into their master's run row are in no group.
function boardModel(look, mode) {
  const tasks = state.tasks || [];
  const query = LOOK_IMPLS[look]?.search?.(mode) ? boardUi.query : "";
  const folded = hiddenChildren();
  const kidOf = new Set();
  const groups = STATUS_ORDER.map((key) => {
    const here = tasks.filter((t) => !folded.has(t.id) && columnOf(t) === key);
    return { key, word: STATUS_INFO[key].word, cards: groupOrder(here.filter((t) => matchesQuery(t, query)), kidOf), total: here.length };
  });
  const counts = { all: 0 };
  for (const g of groups) { counts[g.key] = g.cards.length; counts.all += g.cards.length; }
  const cardsOf = (key) => groups.find((g) => g.key === key).cards;
  // Before the first state the board has no tasks but is not empty: the frame stands alone.
  const empty = snapshotReady && tasks.length === 0;
  return { look, mode, tasks, groups, kidOf, counts, queue: [...cardsOf("needs-input"), ...cardsOf("review")],
    open: renderTasksById.get(boardUi.sel) || null, empty, none: tasks.length > 0 && counts.all === 0, setup: !!state.setup };
}
function groupsFor(model, filter) {
  return filter === "all" ? model.groups : model.groups.filter((g) => g.key === filter);
}

// A redraw replaces what a region holds, never the region, so each region gets its place back by its data-scroll key.
function keepScroll(fn) {
  const kept = [...boardRoot.querySelectorAll("[data-scroll]")].map((node) => [node.dataset.scroll, node.scrollTop]);
  fn();
  for (const [key, top] of kept) {
    const node = boardRoot.querySelector(`[data-scroll="${CSS.escape(key)}"]`);
    if (node && node.scrollTop !== top) node.scrollTop = top;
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
// The accounts popover opens 52 px down, under a one-line top row. When the top row has two lines (wide Table under 990 px) the usage
// button sits lower, so the popover moves down under it instead of covering it.
function placeAccounts() {
  if (accountsPop.hidden) return;
  const opener = usageButton.getBoundingClientRect(), frame = boardRoot.getBoundingClientRect();
  const top = opener.height ? Math.round(opener.bottom - frame.top) + 4 : 0;
  accountsPop.style.setProperty("--accts-top", top > 52 && top < frame.height / 2 ? `${top}px` : "");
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
const searchBox = el("div", { className: "find" }, el("label", { className: "vh", htmlFor: "board-search", textContent: "Search cards" }), icon("search"), searchInput);
const noticeBox = el("div", { className: "note err", role: "status", hidden: true }, icon("alert"), el("div", { className: "note-body" }, errorBox),
  iconButton("Dismiss", "x", () => setUi({ dismissed: errorBox.textContent.trim() })));
const accountsPop = el("div", { className: "pop accts", role: "dialog", ariaLabel: "Accounts", hidden: true }, accountsBox);

// A click on a summary opens its card. Its controls do their own work, except the title and the run-list buttons (data-open). A
// click that ends a text selection leaves the card shut, so text can be selected and copied.
boardRoot.addEventListener("click", (e) => {
  const holder = e.target.closest?.("[data-id]");
  const control = e.target.closest?.("button, select, input, textarea, label, summary, a");
  if (!holder || (control && !control.hasAttribute("data-open")) || getSelection()?.toString().trim()) return;
  openCard(holder.dataset.id, { toggle: !!LOOK_IMPLS[currentLook()]?.toggleOpen });
});
// Escape shuts one layer: the accounts popover, else the composer, else a card shown over the board. Not while Battle Royale's
// popup is open or a card terminal has the keys.
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || e.defaultPrevented || battleStep !== 0 || e.target.closest?.(".xterm")) return;
  if (boardUi.accounts) toggleAccounts(false);
  else if (boardUi.compose) closeComposer();
  else if (boardUi.sel && LOOK_IMPLS[currentLook()]?.cardOverlay?.(currentMode())) closeCard();
  else return;
  e.preventDefault();
});
// Crossing NARROW_BELOW draws the look's other frame. data-mode is the mounted frame's mode (set by mountLook in board.js).
new ResizeObserver(() => {
  if (boardRoot.clientWidth && boardRoot.dataset.mode && currentMode() !== boardRoot.dataset.mode) render();
}).observe(boardRoot);
