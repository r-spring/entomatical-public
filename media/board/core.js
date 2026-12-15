// Entomatical board, core: VS Code API, board state, DOM/button/option helpers, caching, and terminal/copy hooks.
const vscode = acquireVsCodeApi();
let state = { tasks: [], live: [], accounts: [] };
const boardControlVisible = (feature) => state.boardVisibility?.[feature] !== false;
function featureContext(feature, { keepDefaults = false, keepCard = false } = {}) {
  return JSON.stringify({
    ...(!keepCard ? { webviewSection: "entomaticalFeature" } : {}),
    entomaticalFeatureSettings: feature,
    preventDefaultContextMenuItems: !keepDefaults,
  });
}
const withFeatureSettings = (feature, node, opts) => { if (node) node.setAttribute("data-vscode-context", featureContext(feature, opts)); return node; };
const boardControl = (feature, node) => { node.dataset.boardControl = feature; node.hidden = !boardControlVisible(feature); return withFeatureSettings(feature, node); };
const syncBoardControls = (root) => { for (const node of root.querySelectorAll("[data-board-control]")) node.hidden = !boardControlVisible(node.dataset.boardControl); };
const shows = (part) => state.cards?.[part] === true;
const stamp = (at) => formatHostDate(at, state, "toLocaleString");
const ROLE_CHIPS = { sub: { textContent: "sub-orchestrator" }, judge: { textContent: "judge" }, scribe: { textContent: "scribe" }, research: { textContent: "research" } };
let selectedPlan;
const savedDrafts = vscode.getState?.() || {};
let { parentId = "", account: draftAccount, profile: draftProfile } = savedDrafts;
let snapshotReady = false;

const attrs = (e, a) => { for (const [k, v] of Object.entries(a)) if (v != null) e.setAttribute(k, v); return e; };
const el = (tag, props = {}, ...kids) => {
  const { data, attr, ...rest } = props;
  const e = Object.assign(document.createElement(tag), rest);
  if (data) Object.assign(e.dataset, data);
  if (attr) attrs(e, attr);
  if (kids.length) e.append(...kids.filter((k) => k != null));
  return e;
};
const setText = (e, t) => { if (e && e.textContent !== t) e.textContent = t; };
const setAttr = (e, k, v) => { if (e && e.getAttribute(k) !== v) e.setAttribute(k, v); };
const setCls = (e, c) => { if (e && e.className !== c) e.className = c; };
const optList = (items) => items.map(([value, textContent, disabled, title]) => el("option", { value, textContent, ...(disabled ? { disabled: true } : {}), ...(title ? { title } : {}) }));
const fillSelect = (box, items) => box.replaceChildren(...optList(items));
const isHighContrast = () => document.body.matches(".vscode-high-contrast, .vscode-high-contrast-light");
const cssEsc = (s) => (typeof CSS !== "undefined" && CSS.escape ? CSS.escape(s) : s);
const openDialog = (dlg) => { if (!dlg.isConnected) document.body.append(dlg); if (!dlg.open) dlg.showModal(); };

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
  if (h === undefined) { h = stateHash(t); taskHashCache.set(t, h); }
  return h;
}
function sameRefs(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
const send = (type, extra = {}) => vscode.postMessage({ type, ...extra });
let shouldBlockTerminalFocus = () => false;
const cardTerminals = window.createCardTerminals?.(send, { shouldBlockAutoFocus: (message) => shouldBlockTerminalFocus(message) });
let renderHeld = false, redrawHeld = false;
const copyOnSelect = window.createCopyOnSelect?.((text) => send("copyText", { text }), () => {
  if (renderHeld || redrawHeld) { const force = redrawHeld; renderHeld = redrawHeld = false; render(!force); }
});
const button = (label, onclick, title, kind, iconName) => {
  const b = el("button", { textContent: label, onclick, title: title || "" });
  if (kind) b.classList.add("b", kind);
  if (iconName) b.prepend(icon(iconName));
  return b;
};
