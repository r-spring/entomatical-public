// Entomatical board, shared pieces: icons, status words and colours, buttons, ages, meters, chips, and the three summary forms of a
// card (tile, list row, table row). Loaded second, after core.js. At load it uses only core.js names; its functions run at render
// time and may call any board script's names (columnOf, modelText, boardUi, openComposer and the rest).

// The icon table of the mock (docs/ui-critique/four-looks.html, I), copied as its markup so it can be compared with the mock line
// by line. ICONS turns each entry into [tag, attrs] pairs and icon() builds them with createElementNS: nothing is parsed as HTML.
// Path data written as plain strings ("M8 4.6v4…") would start with a capital, and tools/parity.js would count it as visible text.
const ICON_MARKUP = {
  alert: '<circle cx="8" cy="8" r="6.2"/><path d="M8 4.6v4M8 10.9v.4"/>',
  eye: '<path d="M1.6 8S4 3.6 8 3.6 14.4 8 14.4 8 12 12.4 8 12.4 1.6 8 1.6 8Z"/><circle cx="8" cy="8" r="2"/>',
  spin: '<path d="M8 1.8a6.2 6.2 0 1 0 6.2 6.2"/>',
  clock: '<circle cx="8" cy="8" r="6.2"/><path d="M8 4.6V8l2.3 1.5"/>',
  done: '<circle cx="8" cy="8" r="6.2"/><path d="m5.2 8.2 2 2 3.6-4.2"/>',
  x: '<path d="m4 4 8 8M12 4l-8 8"/>',
  plus: '<path d="M8 3v10M3 8h10"/>',
  search: '<circle cx="7" cy="7" r="4.3"/><path d="m10.3 10.3 3.3 3.3"/>',
  gear: '<circle cx="8" cy="8" r="2.1"/><path d="M8 1.6v2.1M8 12.3v2.1M1.6 8h2.1M12.3 8h2.1M3.5 3.5 5 5M11 11l1.5 1.5M12.5 3.5 11 5M5 11l-1.5 1.5"/>',
  layout: '<rect x="2" y="2.5" width="12" height="11" rx="1.6"/><path d="M6.5 2.5v11"/>',
  mic: '<rect x="6" y="1.8" width="4" height="7.6" rx="2"/><path d="M3.6 7.6a4.4 4.4 0 0 0 8.8 0M8 12v2.2"/>',
  clip: '<path d="m12.2 7.4-4.5 4.5a2.3 2.3 0 0 1-3.3-3.3l4.9-4.9a1.5 1.5 0 0 1 2.2 2.2l-4.6 4.6"/>',
  more: '<circle cx="3.5" cy="8" r="1.1" fill="currentColor" stroke="none"/><circle cx="8" cy="8" r="1.1" fill="currentColor" stroke="none"/><circle cx="12.5" cy="8" r="1.1" fill="currentColor" stroke="none"/>',
  down: '<path d="m4 6 4 4 4-4"/>',
  up: '<path d="m4 10 4-4 4 4"/>',
  right: '<path d="m6 4 4 4-4 4"/>',
  cl: '<path d="m10 4-4 4 4 4"/>',
  left: '<path d="M13 8H3.5M7.5 4 3.5 8l4 4"/>',
  stop: '<rect x="4.2" y="4.2" width="7.6" height="7.6" rx="1.2"/>',
  term: '<rect x="1.8" y="3" width="12.4" height="10" rx="1.6"/><path d="m4.6 6.4 2 1.6-2 1.6M8.4 9.8h2.8"/>',
  shield: '<path d="M8 1.7 13 3.8v4.1c0 3-2.1 5.2-5 6.3-2.9-1.1-5-3.3-5-6.3V3.8l5-2.1Z"/><path d="m5.6 5.6 4.8 4.8"/>',
  file: '<path d="M4 1.8h5l3 3v9.4H4V1.8Z"/><path d="M9 1.8v3h3"/>',
  refresh: '<path d="M13 8a5 5 0 1 1-1.6-3.7M13 2.8v2.6h-2.6"/>',
  filter: '<path d="M2.5 4h11M4.5 8h7M6.5 12h3"/>',
  sort: '<path d="M8 3v10M4.5 9.5 8 13l3.5-3.5"/>',
  send: '<path d="M2.5 8 13.5 3l-3 10-2.5-4.2L2.5 8Z"/>',
  pin: '<path d="M5.5 2.5h5l-.8 3.6 2 2v1.2H4.3V8.1l2-2-.8-3.6ZM8 9.3v4.4"/>',
};
const ICONS = Object.fromEntries(Object.entries(ICON_MARKUP).map(([name, markup]) => [name,
  [...markup.matchAll(/<(\w+)([^>]*)\/>/g)].map(([, tag, list]) => [tag, Object.fromEntries([...list.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, k, v]) => [k, v]))])]));
const ICON_NS = "http://www.w3.org/2000/svg";

const ICON_TEMPLATES = Object.create(null);
/** A 16 px stroke icon (ui.css .ic); "spin" also turns. Hidden from screen readers: a word or an aria-label always goes beside it. */
function icon(name) {
  let tpl = ICON_TEMPLATES[name];
  if (!tpl) {
    tpl = document.createElementNS(ICON_NS, "svg");
    tpl.setAttribute("class", name === "spin" ? "ic spin" : "ic");
    tpl.setAttribute("viewBox", "0 0 16 16");
    tpl.setAttribute("aria-hidden", "true");
    for (const [tag, attributes] of ICONS[name] || []) {
      const part = document.createElementNS(ICON_NS, tag);
      for (const [k, v] of Object.entries(attributes)) part.setAttribute(k, v);
      tpl.append(part);
    }
    ICON_TEMPLATES[name] = tpl;
  }
  return tpl.cloneNode(true);
}

// The five statuses in the order every look shows them (the user, 8 December 2026: Queued, Running, Review, Needs you, Done; Needs you
// came first before). The keys are the stored statuses; the colour comes from cls (ui.css sets --c).
const STATUS_ORDER = ["queued", "running", "review", "needs-input", "done"];
const STATUS_INFO = {
  "needs-input": { word: "Needs you", icon: "alert", cls: "s-needs" },
  review: { word: "Review", icon: "eye", cls: "s-review" },
  running: { word: "Running", icon: "spin", cls: "s-running" },
  queued: { word: "Queued", icon: "clock", cls: "s-queued" },
  done: { word: "Done", icon: "done", cls: "s-done" },
};
function statusIcon(key) {
  const { icon: name, cls } = STATUS_INFO[key];
  return el("span", { className: `sti ${cls}` }, icon(name));
}
function statusPill(key) {
  const { icon: name, cls, word } = STATUS_INFO[key];
  return el("span", { className: `pill ${cls}` }, icon(name), word);
}

const AGENT_PROVIDERS = [["claude", "Claude"], ["codex", "Codex"], ["grok", "Grok"], ["antigravity", "Antigravity"]];
function applyAgentColors(colors) {
  for (const [key] of AGENT_PROVIDERS) {
    const value = typeof colors?.[key] === "string" ? colors[key].trim() : "";
    if (value && (!window.CSS?.supports || CSS.supports("color", value))) document.body.style.setProperty(`--${key}-color`, value);
    else document.body.style.removeProperty(`--${key}-color`);
  }
}
/** Compact legend showing each agent's colour coding; clicking opens entomatical.agentColors in Settings. */
function agentLegend() {
  return el("button", {
    type: "button",
    className: "agent-key",
    title: "Agent colors (click to customize in Settings)",
    ariaLabel: "Agent colors: Claude, Codex, Grok, Antigravity. Open Settings to customize.",
    onclick: () => send("openSettings", { topic: "agentColors" }),
  }, ...AGENT_PROVIDERS.map(([key, name]) => {
    const item = el("span", { className: "ak-item" }, el("span", { className: "ak-dot" }), el("span", { className: "ak-name", textContent: name }));
    item.dataset.provider = key;
    return item;
  }));
}

const providerLabel = (t) => t.provider === "codex" ? "Codex" : ACP_NAMES[t.provider] || "Claude";
const providerKey = (t) => t.provider || "claude";
// F143: the last six letters and digits of the session id, as the card's session label shows them.
const sessionShort = (t) => (t.sessionId || t.providerPanel?.conversation || "").replace(/[^a-z0-9]/gi, "").slice(-6).toUpperCase();

// The agent line's model (the user, 8 December 2026: "fable → claude-fable-5-2" says one thing twice): the model's name and version, then
// its effort, "Fable 5.2 - ExtraHigh". The name is the host's sessionModelLabel (src/models.ts modelLabel); an id with no known shape
// shows as it is. An Antigravity id that carries its effort (gemini-4-neon-high) gives the effort. Session details keep the exact id (F92).
const EFFORT_NAMES = { low: "Low", medium: "Medium", high: "High", xhigh: "ExtraHigh", max: "Max" };
function agentModel(t) {
  const effort = t.effort || (t.provider === "antigravity" ? AGY_EFFORT_IN_ID.exec(t.runModel || t.model || "")?.[1] : "");
  return [t.sessionModelLabel || t.runModel || t.model, effort && (EFFORT_NAMES[effort] || effort)].filter(Boolean).join(" - ");
}

/** Who runs the card: a provider initial, then (short) provider, model and effort, or (full) also the account. mini: the initial only. */
function agentTag(t, how) {
  const provider = providerLabel(t), key = providerKey(t);
  const badge = el("span", { className: "pb", title: provider, textContent: provider[0] });
  if (how === "mini") {
    const tag = el("span", { className: "agent-tag" }, badge, el("span", { className: "vh", textContent: provider }));
    tag.dataset.provider = key;
    return tag;
  }
  const agyOrch = typeof agyOrchestratorSummary === "function" ? agyOrchestratorSummary(t.agyOrchestrator) : "";
  const model = agentModel(t), rest = (how === "full" ? [agyOrch, t.account] : []).filter(Boolean);
  const text = [provider, model, ...rest].filter(Boolean).join(" · ");
  // The text is cut with an ellipsis in a narrow tile; the tooltip keeps all of it. The model is in the provider's colour too.
  const label = el("span", { title: text }, el("span", { className: "provider-name", textContent: provider }),
    ...(model ? [" · ", el("span", { className: "provider-model", textContent: model })] : []), ...(rest.length ? [` · ${rest.join(" · ")}`] : []));
  const tag = el("span", { className: "agent-tag" }, badge, label);
  tag.dataset.provider = key;
  return tag;
}

// A chip in a tile or a table row stays on one line and ends in an ellipsis (ui.css), so its tooltip keeps its whole text
// when the caller gave no title of its own.
function chipEl(text, kind, title) {
  const chip = el("span", { className: kind ? `chip ${kind}` : "chip", textContent: text });
  chip.title = title || text;
  if (text === "Bypass") { chip.classList.add("bypass"); chip.prepend(icon("shield")); } // light red (ui.css .chip.bypass)
  return chip;
}
// The same for the card's own chips (card.js cardChips) when a summary shows them.
const titledChips = (chips) => chips.map((c) => { if (!c.title) c.title = c.textContent; return c; });
const countBadge = (n) => el("span", { className: "count", textContent: String(n) });

let usageWarnThreshold = 75, usageCritThreshold = 85;
function applyUsageMeterSettings(cfg) {
  const warn = Number(cfg?.warningThreshold);
  const crit = Number(cfg?.criticalThreshold);
  usageWarnThreshold = Number.isFinite(warn) && warn >= 1 && warn <= 99 ? Math.round(warn) : 75;
  usageCritThreshold = Number.isFinite(crit) && crit >= 1 && crit <= 100 ? Math.max(usageWarnThreshold, Math.round(crit)) : Math.max(usageWarnThreshold, 85);
  for (const [key, prop] of [["okColor", "--meter-ok"], ["warningColor", "--meter-warn"], ["criticalColor", "--meter-hot"]]) {
    const value = typeof cfg?.[key] === "string" ? cfg[key].trim() : "";
    if (value && (!window.CSS?.supports || CSS.supports("color", value))) document.body.style.setProperty(prop, value);
    else document.body.style.removeProperty(prop);
  }
}
const usageLevel = (pct) => pct >= usageCritThreshold ? "lv-hot" : pct >= usageWarnThreshold ? "lv-warm" : "lv-ok";

// F178: the appearance settings (src/appearance.ts resolveAppearance) as custom properties and data-* attributes on body, where the
// tokens of ui.css and board.css live (inline wins over their theme rules), and the numbers the scripts read. Applied only when the
// object changed; returns true then, so render() redraws the cards. A colour the browser does not accept is skipped.
let appearanceSig = "", appearanceVars = [], appearanceData = [];
function applyAppearance(a) {
  const sig = JSON.stringify(a || null);
  if (sig === appearanceSig) return false;
  appearanceSig = sig;
  const body = document.body, style = body.style;
  for (const name of appearanceVars) style.removeProperty(name);
  for (const name of appearanceData) delete body.dataset[name];
  appearanceVars = [];
  appearanceData = [];
  const okName = (name) => /^--[\w-]+$/.test(name);
  const setVar = (name, value) => { if (okName(name)) { style.setProperty(name, value); appearanceVars.push(name); } };
  for (const c of Array.isArray(a?.colors) ? a.colors : []) {
    const value = typeof c?.value === "string" ? c.value.trim() : "";
    if (!value || /[;{}]/.test(value) || (window.CSS?.supports && !CSS.supports("color", value))) continue;
    for (const name of c.vars || []) setVar(name, value);
    for (const [name, tpl] of Object.entries(c.derive || {})) setVar(name, String(tpl).split("$").join(value));
    if (typeof c.flag === "string" && /^[a-z]\w*$/i.test(c.flag)) {
      body.dataset[c.flag] = "1";
      appearanceData.push(c.flag);
    }
  }
  for (const [name, value] of Object.entries(a?.vars || {})) if (typeof value === "string" && !/[;{}]/.test(value)) setVar(name, value);
  for (const [name, value] of Object.entries(a?.data || {})) {
    if (!/^[a-z]\w*$/i.test(name)) continue;
    body.dataset[name] = String(value);
    appearanceData.push(name);
  }
  const n = a?.numbers || {};
  const num = (v, d, min) => (Number.isFinite(v) && v >= min ? v : d);
  NARROW_BELOW = num(n.narrowWidth, 720, 1);
  STALE_WAIT_MS = num(n.staleMinutes, 60, 1) * 60_000;
  QUIET_FROM = num(n.quietMinutes, 10, 1);
  QUIET_LATE = Math.max(QUIET_FROM, num(n.quietWarnMinutes, 20, 1));
  RECENT = num(n.recentPrompts, 3, 1);
  return true;
}
/** F178: the board's size setting (appearance.scale) as a factor, for the places that turn a measured position into a style. */
function uiScale() {
  const s = parseFloat(document.body.style.getPropertyValue("--ui-scale"));
  return Number.isFinite(s) && s > 0 ? s : 1;
}
/** A 0 to 100 bar in its parent's level colour (lv-*). label names what it measures, for screen readers. */
function meterBar(pct, label) {
  const clamped = Math.min(100, Math.max(0, pct));
  const fill = el("i");
  fill.style.width = `${clamped}%`;
  if (clamped === 0) fill.dataset.zero = "1";
  const bar = el("span", { className: "meter", ariaLabel: label }, fill);
  bar.setAttribute("role", "meter");
  bar.setAttribute("aria-valuemin", "0");
  bar.setAttribute("aria-valuemax", "100");
  bar.setAttribute("aria-valuenow", String(Math.round(clamped)));
  return bar;
}

// Ages. The span keeps its time and form in data-age and data-age-form, so the minute timer can rewrite them in place (paintAges).
function shortAge(iso) {
  const m = Math.round((Date.now() - parseTs(iso)) / 60000);
  if (!Number.isFinite(m)) return "";
  return m < 1 ? "now" : m < 60 ? `${m} min` : m < 1440 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} d`;
}
function ageText(iso, form) {
  if (form === "live") return "Active now";
  const age = shortAge(iso);
  if (form === "short" || !age) return age;
  return age === "now" ? "Updated just now" : `Updated ${age} ago`;
}
function ageSpan(iso, form) {
  const span = el("span", { className: "age", textContent: ageText(iso, form) });
  Object.assign(span.dataset, { age: iso || "", ageForm: form });
  return span;
}
function paintAges(root) {
  for (const span of root.querySelectorAll("[data-age]")) span.textContent = ageText(span.dataset.age, span.dataset.ageForm);
}

// Buttons. A button's kind is a class (ui.css); its icon goes before its words.
function dress(b, kind, iconName) {
  b.classList.add("b", kind);
  if (iconName) b.prepend(icon(iconName));
  return b;
}
const iconButton = (label, iconName, onclick) => el("button", { className: "b b-ghost b-ico", ariaLabel: label, title: label, onclick }, icon(iconName));
// F08: More opens VS Code's own card menu, the one a right-click opens, under the button. VS Code builds it from the
// data-vscode-context of the summary or card around the button, which the bubbling contextmenu event reaches.
function moreButton() {
  const more = el("button", { className: "b b-sec b-ico", ariaLabel: "More actions", title: "Task actions (also available by right-clicking this card)" }, icon("more"));
  more.setAttribute("aria-haspopup", "menu");
  more.onclick = () => {
    const r = more.getBoundingClientRect();
    more.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: r.left, clientY: r.bottom }));
  };
  return more;
}
/** The action row: the main action first, Stop and More always at the right end. Stop and More sit in one span, so a row that
 *  wraps moves them together to the right of the next line and never leaves More alone at the start of a line. */
const actionRow = (main, rest, stop) => el("div", { className: "acts" }, ...main, ...rest, el("span", { className: "sp" }),
  el("span", { className: "acts-end" }, stop, moreButton()));

function emptyState() {
  const add = dress(button("New task", () => openComposer()), "b-pri");
  add.classList.add("task-btn");
  add.dataset.focusKey = "new";
  const handoff = dress(button("Load handoff", () => send("loadHandoff"), "Pick a handoff doc from docs/handoffs/ and put its text in the prompt box. Nothing starts."), "b-sec");
  return el("div", { className: "empty" }, el("h3", { textContent: "No cards yet" }),
    el("p", { textContent: "Describe a task and a session starts on it in its own worktree." }), el("div", { className: "acts" }, add, handoff));
}

/** A status heading with its count. With onToggle the heading is one button that folds the group open or shut. */
function groupHead(key, count, onToggle, open) {
  const { word, cls } = STATUS_INFO[key];
  const parts = [statusIcon(key), word, countBadge(count)];
  if (!onToggle) return el("h3", { className: `grp ${cls}` }, ...parts);
  const toggle = el("button", { className: "grp-btn", onclick: onToggle }, ...parts, icon(open ? "down" : "right"));
  toggle.setAttribute("aria-expanded", String(!!open));
  toggle.dataset.focusKey = `grp:${key}`;
  return el("h3", { className: `grp ${cls}` }, toggle);
}

function filterChips(model, filter, onPick) {
  const chip = (key, label, n) => {
    const b = el("button", { className: key === filter ? "fc on" : "fc", onclick: () => onPick(key) },
      key === "all" ? null : attrs(el("span", { className: "fc-dot" }), { "aria-hidden": "true" }), label, el("b", { textContent: String(n) }));
    if (key !== "all") b.classList.add(STATUS_INFO[key].cls);
    b.setAttribute("aria-pressed", String(key === filter));
    b.dataset.focusKey = `filter:${key}`;
    b.dataset.filter = key;
    return b;
  };
  const staleOn = boardUi.stateFilter === "stale";
  const staleCount = model.counts.stale || 0;
  const staleChip = staleCount > 0 || staleOn ? (() => {
    const b = el("button", {
      className: staleOn ? "fc fc-stale on" : "fc fc-stale",
      title: "Filter stale or long-waiting cards",
      onclick: () => setUi({ stateFilter: boardUi.stateFilter === "stale" ? "" : "stale" }),
    }, "Stale", el("b", { textContent: String(staleCount) }));
    b.setAttribute("aria-pressed", String(staleOn));
    b.dataset.filterStale = "";
    b.dataset.focusKey = "filter:stale";
    return b;
  })() : null;
  const chips = el("div", { className: "fchips", ariaLabel: "Filter by status" },
    chip("all", "All", model.counts.all), ...STATUS_ORDER.map((key) => chip(key, STATUS_INFO[key].word, model.counts[key])), staleChip);
  chips.setAttribute("role", "group");
  return chips;
}
/** Updates persistent filter chips in place so counts and active state change with zero element recreation. */
function syncFilterChips(container, model, filter, onPick) {
  let chips = container._fchips;
  if (!chips || chips.parentNode !== container) {
    chips = filterChips(model, filter, onPick);
    container._fchips = chips;
    container._fcBtns = new Map([...chips.children].filter((b) => b.dataset.filter).map((b) => [b.dataset.filter, [b, b.querySelector("b")]]));
    container._staleBtn = chips.querySelector("[data-filter-stale]") || null;
    container.replaceChildren(chips);
    return;
  }
  for (const [key, [b, countEl]] of container._fcBtns) {
    const on = key === filter;
    const statusCls = key === "all" ? "" : ` ${STATUS_INFO[key].cls}`;
    const nextClass = `${on ? "fc on" : "fc"}${statusCls}`;
    if (b.className !== nextClass) b.className = nextClass;
    const pressed = String(on);
    if (b.getAttribute("aria-pressed") !== pressed) b.setAttribute("aria-pressed", pressed);
    const nextCount = String(model.counts[key]);
    if (countEl.textContent !== nextCount) countEl.textContent = nextCount;
  }
  const staleOn = boardUi.stateFilter === "stale";
  const staleCount = model.counts.stale || 0;
  if (staleCount > 0 || staleOn) {
    if (!container._staleBtn || container._staleBtn.parentNode !== chips) {
      const b = el("button", {
        className: staleOn ? "fc fc-stale on" : "fc fc-stale",
        title: "Filter stale or long-waiting cards",
        onclick: () => setUi({ stateFilter: boardUi.stateFilter === "stale" ? "" : "stale" }),
      }, "Stale", el("b", { textContent: String(staleCount) }));
      b.setAttribute("aria-pressed", String(staleOn));
      b.dataset.filterStale = "";
      b.dataset.focusKey = "filter:stale";
      chips.append(b);
      container._staleBtn = b;
    } else {
      const b = container._staleBtn;
      const nextClass = staleOn ? "fc fc-stale on" : "fc fc-stale";
      if (b.className !== nextClass) b.className = nextClass;
      const pressed = String(staleOn);
      if (b.getAttribute("aria-pressed") !== pressed) b.setAttribute("aria-pressed", pressed);
      const countEl = b.querySelector("b");
      if (countEl && countEl.textContent !== String(staleCount)) countEl.textContent = String(staleCount);
    }
  } else if (container._staleBtn && container._staleBtn.parentNode === chips) {
    container._staleBtn.remove();
    container._staleBtn = null;
  }
}

// Summaries: a card's short forms. Each takes a SummaryModel (card-parts.js summaryOf) and attaches no click handler: the shell
// opens the card from a click anywhere on it, and the title is a real button so Enter and Space open it too.

// What every summary root carries: the shell's click delegation reads data-id, VS Code's card menu reads data-vscode-context.
function summaryRoot(tag, className, m, ...kids) {
  const on = boardUi.sel === m.id;
  const extra = `${on ? " on" : ""}${m.pinned ? " pinned" : ""}`;
  const root = el(tag, { className: `${className} ${STATUS_INFO[m.status].cls}${extra}` }, ...kids);
  Object.assign(root.dataset, { id: m.id, status: m.status, provider: providerKey(m.t), vscodeContext: m.context });
  if (m.pinned) root.dataset.pinned = "true";
  if (on) root.setAttribute("aria-current", "true");
  return root;
}
function summaryBadges(m) {
  const parts = [];
  if (m.pinned) parts.push(el("span", { className: "pin-mark", ariaLabel: "Pinned", title: "Pinned" }, icon("pin")));
  return parts;
}
function summaryTitle(m) {
  const title = el("button", { className: "tt", textContent: m.title });
  Object.assign(title.dataset, { open: "", focusKey: `tt:${m.id}` });
  return title;
}
// The one status line. Rows and table rows leave out what their status icon already says: the alert on a needs-input card's
// warning, and the spinner on a live line.
function summaryLine(m, inRow) {
  const { text, kind, title, doingText, doingAt } = m.line;
  const mark = kind === "err" || (kind === "warn" && !(inRow && m.status === "needs-input")) ? icon("alert")
    : kind === "live" && !inRow ? statusIcon("running") : null;
  const span = el("span", { textContent: text });
  if (kind === "live" && doingAt) { span.dataset.doingText = doingText || ""; span.dataset.doingAt = String(doingAt); }
  const line = el("p", { className: `ln ${kind}` }, mark, span);
  if (title) line.title = title;
  return line;
}
// The cards a run folds away (foldedKids), each one a button that opens that card.
function summaryKids(kids) {
  return el("ul", { className: "kids", ariaLabel: "Cards in this run" }, ...kids.map((k) => {
    const status = columnOf(k), { word, cls } = STATUS_INFO[status];
    const open = el("button", { className: "k-open" }, statusIcon(status), el("span", { className: "k-t", textContent: k.title }), el("span", { className: "k-s", textContent: word }));
    Object.assign(open.dataset, { id: k.id, open: "", focusKey: `kid:${k.id}` });
    const item = el("li", { className: cls }, open);
    item.dataset.provider = providerKey(k);
    return item;
  }));
}

function summaryTile(m) {
  return summaryRoot("article", "tile", m,
    el("div", { className: "t-h" }, ...summaryBadges(m), el("h3", {}, summaryTitle(m)), ageSpan(m.age, "short")),
    summaryLine(m, false),
    m.kids.length ? summaryKids(m.kids) : null,
    el("div", { className: "t-m" }, agentTag(m.t, "short"), ...titledChips(m.chips)),
    actionRow(m.main, [], m.stop));
}
function summaryRow(m, { narrow = false, kid = false } = {}) {
  // A row has no status word of its own, so a screen reader gets it here, hidden beside the icon.
  return summaryRoot("li", kid ? "srow kid" : "srow", m, statusIcon(m.status), el("span", { className: "vh", textContent: STATUS_INFO[m.status].word }),
    el("div", { className: "row-m" },
      el("div", { className: "row-t" }, ...summaryBadges(m), summaryTitle(m), ageSpan(m.age, "short")),
      el("div", { className: "row-s" }, summaryLine(m, true), kid ? null : agentTag(m.t, narrow ? "mini" : "short"))));
}
function summaryCells(m, { kid = false } = {}) {
  return summaryRoot("tr", kid ? "r kid" : "r", m,
    el("td", { className: "c-st" }, statusPill(m.status)),
    el("td", { className: "c-task" }, el("div", {}, ...summaryBadges(m), summaryTitle(m), ...(kid ? [] : titledChips(m.chips)))),
    el("td", { className: "c-agent" }, kid ? null : agentTag(m.t, "short")),
    el("td", { className: "c-now" }, summaryLine(m, true)),
    el("td", { className: "c-age" }, ageSpan(m.age, "short")),
    el("td", { className: "c-act" }, kid ? null : actionRow(m.main.slice(0, m.main[1]?.classList?.contains("split") ? 2 : 1), [], m.stop)));
}
