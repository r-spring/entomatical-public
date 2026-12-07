// Entomatical board, core: the VS Code API, the board state, el, send, button, and the card terminal and copy-on-select hooks. Loaded first.
// Entomatical webview. Builds the board with DOM calls only (no innerHTML), so task text is never parsed as HTML.
const vscode = acquireVsCodeApi();
let state = { tasks: [], live: [], accounts: [] };
// F130 (27 November 2026): the prompts and each collapsible of a card are drawn only when their setting is on
// (entomatical.cards.<part>, sent as state.cards). Every one is off by default, so a state without them draws none.
const shows = (part) => state.cards?.[part] === true;
const stamp = (at) => formatHostDate(at, state, "toLocaleString");
// A card's role chip (F73, F74), each label spelled out so the parity check (tools/parity.js) finds it on the board.
const ROLE_CHIPS = { sub: { textContent: "sub-orchestrator" }, judge: { textContent: "judge" }, scribe: { textContent: "scribe" }, research: { textContent: "research" } };
let selectedPlan;
const savedDrafts = vscode.getState?.() || {};
// Undefined uses the form defaults (including older drafts). Null keeps Add blocked until an explicit replacement.
let { parentId = "", account: draftAccount, profile: draftProfile } = savedDrafts;
let snapshotReady = false;

const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  if (kids.length) e.append(...kids.filter((k) => k != null));
  return e;
};
// Cached ISO timestamp parsing and per-task structural hashing (reused across columnsKey, summarySig, and openCardSig).
const TS_CACHE_LIMIT = 4096;
const tsCache = new Map();
function parseTs(iso) {
  if (!iso) return NaN;
  if (typeof iso === "number") return iso;
  let ms = tsCache.get(iso);
  if (ms !== undefined) return ms;
  ms = Date.parse(iso);
  if (tsCache.size >= TS_CACHE_LIMIT) tsCache.delete(tsCache.keys().next().value);
  tsCache.set(iso, ms);
  return ms;
}
const taskHashCache = new WeakMap();
function taskSig(t) {
  if (!t || typeof t !== "object") return "";
  let h = taskHashCache.get(t);
  if (h === undefined) {
    h = stateHash(t);
    taskHashCache.set(t, h);
  }
  return h;
}
function sameRefs(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
const send = (type, extra = {}) => vscode.postMessage({ type, ...extra });
const cardTerminals = window.createCardTerminals?.(send);
// F142 copy on select (media/copy-select.js): a selection goes to the clipboard, and a host update waits while one is being made, then draws.
let renderHeld = false, redrawHeld = false;
const copyOnSelect = window.createCopyOnSelect?.((text) => send("copyText", { text }), () => {
  if (renderHeld || redrawHeld) {
    const force = redrawHeld;
    renderHeld = redrawHeld = false;
    render(!force);
  }
});
const button = (label, onclick, title) => el("button", { textContent: label, onclick, title: title || "" });

