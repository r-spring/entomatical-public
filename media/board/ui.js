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
};
const ICONS = Object.fromEntries(Object.entries(ICON_MARKUP).map(([name, markup]) => [name,
  [...markup.matchAll(/<(\w+)([^>]*)\/>/g)].map(([, tag, list]) => [tag, Object.fromEntries([...list.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, k, v]) => [k, v]))])]));
const ICON_NS = "http://www.w3.org/2000/svg";

/** A 16 px stroke icon (ui.css .ic); "spin" also turns. Hidden from screen readers: a word or an aria-label always goes beside it. */
function icon(name) {
  const svg = document.createElementNS(ICON_NS, "svg");
  svg.setAttribute("class", name === "spin" ? "ic spin" : "ic");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  for (const [tag, attributes] of ICONS[name] || []) {
    const part = document.createElementNS(ICON_NS, tag);
    for (const [k, v] of Object.entries(attributes)) part.setAttribute(k, v);
    svg.append(part);
  }
  return svg;
}

// The five statuses in the order every look shows them. The keys are the stored statuses; the colour comes from cls (ui.css sets --c).
const STATUS_ORDER = ["needs-input", "review", "running", "queued", "done"];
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

const providerLabel = (t) => t.provider === "codex" ? "Codex" : ACP_NAMES[t.provider] || "Claude";
const providerKey = (t) => t.provider || "claude";
// F143: the last six letters and digits of the session id, as the card's session label shows them.
const sessionShort = (t) => (t.sessionId || t.providerPanel?.conversation || "").replace(/[^a-z0-9]/gi, "").slice(-6).toUpperCase();

/** Who runs the card: a provider initial, then (short) provider and model, or (full) also effort and account. mini: the initial only. */
function agentTag(t, how) {
  const provider = providerLabel(t), key = providerKey(t);
  const badge = el("span", { className: "pb", title: provider, textContent: provider[0] });
  if (how === "mini") {
    const tag = el("span", { className: "agent-tag" }, badge, el("span", { className: "vh", textContent: provider }));
    tag.dataset.provider = key;
    return tag;
  }
  const rest = [modelText(t), ...(how === "full" ? [t.effort && `${t.effort} effort`, t.account] : [])].filter(Boolean);
  const text = [provider, ...rest].join(" · ");
  // The text is cut with an ellipsis in a narrow tile; the tooltip keeps all of it.
  const label = el("span", { title: text }, el("span", { className: "provider-name", textContent: provider }), ...(rest.length ? [` · ${rest.join(" · ")}`] : []));
  const tag = el("span", { className: "agent-tag" }, badge, label);
  tag.dataset.provider = key;
  return tag;
}

// A chip in a tile or a table row stays on one line and ends in an ellipsis (ui.css), so its tooltip keeps its whole text
// when the caller gave no title of its own.
function chipEl(text, kind, title) {
  const chip = el("span", { className: kind ? `chip ${kind}` : "chip", textContent: text });
  chip.title = title || text;
  if (text === "Bypass") chip.prepend(icon("shield"));
  return chip;
}
// The same for the card's own chips (card.js cardChips) when a summary shows them.
const titledChips = (chips) => chips.map((c) => { if (!c.title) c.title = c.textContent; return c; });
const countBadge = (n) => el("span", { className: "count", textContent: String(n) });

const usageLevel = (pct) => pct >= 90 ? "lv-hot" : pct >= 75 ? "lv-warm" : "lv-ok";
/** A 0 to 100 bar in its parent's level colour (lv-*). label names what it measures, for screen readers. */
function meterBar(pct, label) {
  const fill = el("i");
  fill.style.width = `${Math.min(100, Math.max(0, pct))}%`;
  const bar = el("span", { className: "meter", ariaLabel: label }, fill);
  bar.setAttribute("role", "meter");
  bar.setAttribute("aria-valuemin", "0");
  bar.setAttribute("aria-valuemax", "100");
  bar.setAttribute("aria-valuenow", String(Math.round(pct)));
  return bar;
}

// Ages. The span keeps its time and form in data-age and data-age-form, so the minute timer can rewrite them in place (paintAges).
function shortAge(iso) {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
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
  const add = dress(button("New task", () => openComposer()), "b-pri", "plus");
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
    return b;
  };
  const chips = el("div", { className: "fchips", ariaLabel: "Filter by status" },
    chip("all", "All", model.counts.all), ...STATUS_ORDER.map((key) => chip(key, STATUS_INFO[key].word, model.counts[key])));
  chips.setAttribute("role", "group");
  return chips;
}

// Summaries: a card's short forms. Each takes a SummaryModel (card-parts.js summaryOf) and attaches no click handler: the shell
// opens the card from a click anywhere on it, and the title is a real button so Enter and Space open it too.

// What every summary root carries: the shell's click delegation reads data-id, VS Code's card menu reads data-vscode-context.
function summaryRoot(tag, className, m, ...kids) {
  const on = boardUi.sel === m.id;
  const root = el(tag, { className: `${className} ${STATUS_INFO[m.status].cls}${on ? " on" : ""}` }, ...kids);
  Object.assign(root.dataset, { id: m.id, status: m.status, provider: providerKey(m.t), vscodeContext: m.context });
  if (m.battle) root.dataset.battle = m.t.battle;
  if (on) root.setAttribute("aria-current", "true");
  return root;
}
function summaryTitle(m) {
  const title = el("button", { className: "tt", textContent: m.title });
  Object.assign(title.dataset, { open: "", focusKey: `tt:${m.id}` });
  return title;
}
// The one status line. Rows and table rows leave out what their status icon already says: the alert on a needs-input card's
// warning, and the spinner on a live line.
function summaryLine(m, inRow) {
  const { text, kind, title } = m.line;
  const mark = kind === "err" || (kind === "warn" && !(inRow && m.status === "needs-input")) ? icon("alert")
    : kind === "live" && !inRow ? statusIcon("running") : null;
  const line = el("p", { className: `ln ${kind}` }, mark, el("span", { textContent: text }));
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
    el("div", { className: "t-h" }, el("h3", {}, summaryTitle(m)), ageSpan(m.age, "short")),
    summaryLine(m, false),
    m.kids.length ? summaryKids(m.kids) : null,
    el("div", { className: "t-m" }, agentTag(m.t, "short"), ...titledChips(m.chips)),
    actionRow(m.main, [], m.stop));
}
function summaryRow(m, { narrow = false, kid = false } = {}) {
  // A row has no status word of its own, so a screen reader gets it here, hidden beside the icon.
  return summaryRoot("li", kid ? "srow kid" : "srow", m, statusIcon(m.status), el("span", { className: "vh", textContent: STATUS_INFO[m.status].word }),
    el("div", { className: "row-m" },
      el("div", { className: "row-t" }, summaryTitle(m), ageSpan(m.age, "short")),
      el("div", { className: "row-s" }, summaryLine(m, true), kid ? null : agentTag(m.t, narrow ? "mini" : "short"))));
}
function summaryCells(m, { kid = false } = {}) {
  return summaryRoot("tr", kid ? "r kid" : "r", m,
    el("td", { className: "c-st" }, statusPill(m.status)),
    el("td", { className: "c-task" }, el("div", {}, summaryTitle(m), ...(kid ? [] : titledChips(m.chips)))),
    el("td", { className: "c-agent" }, kid ? null : agentTag(m.t, "short")),
    el("td", { className: "c-now" }, summaryLine(m, true)),
    el("td", { className: "c-age" }, ageSpan(m.age, "short")),
    el("td", { className: "c-act" }, kid ? null : actionRow(m.main.slice(0, 1), [], m.stop)));
}
