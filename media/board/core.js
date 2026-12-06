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
  e.append(...kids.filter((k) => k != null));
  return e;
};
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

