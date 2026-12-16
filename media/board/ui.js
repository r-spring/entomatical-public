// Entomatical board, shared UI pieces: icons, status words/colours, buttons, chips, dialogs, ages, meters, and card summaries.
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
  goal: '<circle cx="8" cy="8" r="6"/><circle cx="8" cy="8" r="2"/>',
  pauseGoal: '<path d="M5.5 3.5v9M10.5 3.5v9" stroke-width="2.5"/>',
  resumeGoal: '<path d="M5 3v10l8-5Z" fill="currentColor"/>',
  term: '<rect x="1.8" y="3" width="12.4" height="10" rx="1.6"/><path d="m4.6 6.4 2 1.6-2 1.6M8.4 9.8h2.8"/>',
  shield: '<path d="M8 1.7 13 3.8v4.1c0 3-2.1 5.2-5 6.3-2.9-1.1-5-3.3-5-6.3V3.8l5-2.1Z"/><path d="m5.6 5.6 4.8 4.8"/>',
  file: '<path d="M4 1.8h5l3 3v9.4H4V1.8Z"/><path d="M9 1.8v3h3"/>',
  refresh: '<path d="M13 8a5 5 0 1 1-1.6-3.7M13 2.8v2.6h-2.6"/>',
  filter: '<path d="M2.5 4h11M4.5 8h7M6.5 12h3"/>',
  sort: '<path d="M8 3v10M4.5 9.5 8 13l3.5-3.5"/>',
  send: '<path d="M2.5 8 13.5 3l-3 10-2.5-4.2L2.5 8Z"/>',
  pin: '<path d="M5.5 2.5h5l-.8 3.6 2 2v1.2H4.3V8.1l2-2-.8-3.6ZM8 9.3v4.4"/>',
  chat: '<path d="M2.5 3.2h11v7.6h-5l-3.2 2.4v-2.4H2.5V3.2Z"/>',
  branch: '<circle cx="4.5" cy="3.8" r="1.6"/><circle cx="11.5" cy="12" r="1.6"/><path d="M4.5 5.4v3.4c0 1.8 1.4 3.2 3.2 3.2h2.2"/>',
};
const ICONS = Object.fromEntries(Object.entries(ICON_MARKUP).map(([name, markup]) => [name,
  [...markup.matchAll(/<(\w+)([^>]*)\/>/g)].map(([, tag, list]) => [tag, Object.fromEntries([...list.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, k, v]) => [k, v]))])]));
const ICON_NS = "http://www.w3.org/2000/svg";
const ICON_TEMPLATES = Object.create(null);
function icon(name) {
  let tpl = ICON_TEMPLATES[name];
  if (!tpl) {
    tpl = document.createElementNS(ICON_NS, "svg");
    attrs(tpl, { class: name === "spin" ? "ic spin" : "ic", viewBox: "0 0 16 16", "aria-hidden": "true" });
    for (const [tag, attributes] of ICONS[name] || []) tpl.append(attrs(document.createElementNS(ICON_NS, tag), attributes));
    ICON_TEMPLATES[name] = tpl;
  }
  return tpl.cloneNode(true);
}

const STATUS_ORDER = ["queued", "running", "review", "needs-input", "done"];
const STATUS_INFO = {
  "needs-input": { word: "Needs you", icon: "alert", cls: "s-needs" },
  review: { word: "Review", icon: "eye", cls: "s-review" },
  running: { word: "Running", icon: "spin", cls: "s-running" },
  queued: { word: "Queued", icon: "clock", cls: "s-queued" },
  done: { word: "Done", icon: "done", cls: "s-done" },
};
const statusIcon = (key) => el("span", { className: `sti ${STATUS_INFO[key].cls}` }, icon(STATUS_INFO[key].icon));
const statusPill = (key) => el("span", { className: `pill ${STATUS_INFO[key].cls}` }, icon(STATUS_INFO[key].icon), STATUS_INFO[key].word);

const AGENT_PROVIDERS = [["claude", "Claude"], ["codex", "Codex"], ["grok", "Grok"], ["antigravity", "Antigravity"]];
const appliedAgentColors = Object.create(null);
function applyCssColorVars(pairs, cache) {
  for (const [val, prop] of pairs) {
    const raw = typeof val === "string" ? val.trim() : "";
    const next = raw && (!window.CSS?.supports || CSS.supports("color", raw)) ? raw : "";
    if (cache[prop] === next) continue;
    cache[prop] = next;
    if (next) document.body.style.setProperty(prop, next);
    else document.body.style.removeProperty(prop);
  }
}
function applyAgentColors(colors) {
  applyCssColorVars(AGENT_PROVIDERS.map(([k]) => [colors?.[k], `--${k}-color`]), appliedAgentColors);
}
function agentLegend() {
  return withFeatureSettings("agentKey", el("button", {
    type: "button", className: "agent-key", title: "Agent colors (click to customize in Settings)",
    ariaLabel: "Agent colors: Claude, Codex, Grok, Antigravity. Open Settings to customize.",
    onclick: () => send("openSettings", { topic: "agentColors" }),
  }, ...AGENT_PROVIDERS.map(([provider, name]) => el("span", { className: "ak-item", data: { provider } },
    el("span", { className: "ak-dot" }), el("span", { className: "ak-name", textContent: name })))));
}

const providerLabel = (t) => t.provider === "codex" ? "Codex" : ACP_NAMES[t.provider] || "Claude";
const providerKey = (t) => t.provider || "claude";
const sessionShort = (t) => (t.sessionId || t.providerPanel?.conversation || "").replace(/[^a-z0-9]/gi, "").slice(-6).toUpperCase();
const EFFORT_NAMES = { low: "Low", medium: "Medium", high: "High", xhigh: "ExtraHigh", max: "Max" };
function agentModel(t) {
  const effort = t.effort || (t.provider === "antigravity" ? AGY_EFFORT_IN_ID.exec(t.runModel || t.model || "")?.[1] : "");
  return [t.sessionModelLabel || t.runModel || t.model, effort && (EFFORT_NAMES[effort] || effort)].filter(Boolean).join(" - ");
}
function agentTag(t, how) {
  const provider = providerLabel(t), key = providerKey(t);
  const badge = el("span", { className: "pb", title: provider, textContent: provider[0] });
  if (how === "mini") {
    return withFeatureSettings("providerBadges", el("span", { className: "agent-tag", data: { provider: key } }, badge, el("span", { className: "vh", textContent: provider })), { keepCard: true });
  }
  const agyOrch = typeof agyOrchestratorSummary === "function" ? agyOrchestratorSummary(t.agyOrchestrator) : "";
  const model = agentModel(t), rest = (how === "full" ? [agyOrch, t.account] : []).filter(Boolean);
  const label = el("span", { title: [provider, model, ...rest].filter(Boolean).join(" · ") }, el("span", { className: "provider-name", textContent: provider }),
    ...(model ? [" · ", el("span", { className: "provider-model", textContent: model })] : []), ...(rest.length ? [` · ${rest.join(" · ")}`] : []));
  return withFeatureSettings("providerBadges", el("span", { className: "agent-tag", data: { provider: key } }, badge, label), { keepCard: true });
}

function chipEl(textOrProps, kind, title) {
  const props = typeof textOrProps === "string" ? { textContent: textOrProps } : { ...textOrProps };
  const chip = el("span", { ...props, className: kind ? `chip ${kind}` : "chip" });
  chip.title = title || props.title || chip.textContent;
  if (chip.textContent === "Bypass") { chip.classList.add("bypass"); chip.prepend(icon("shield")); withFeatureSettings("bypass", chip, { keepCard: true }); }
  return chip;
}
const titledChips = (chips) => chips.map((c) => { if (!c.title) c.title = c.textContent; return c; });
const countBadge = (n) => el("span", { className: "count", textContent: String(n) });

let usageWarnThreshold = 75, usageCritThreshold = 85;
const appliedMeterColors = Object.create(null);
function applyUsageMeterSettings(cfg) {
  const warn = Number(cfg?.warningThreshold), crit = Number(cfg?.criticalThreshold);
  usageWarnThreshold = Number.isFinite(warn) && warn >= 1 && warn <= 99 ? Math.round(warn) : 75;
  usageCritThreshold = Number.isFinite(crit) && crit >= 1 && crit <= 100 ? Math.max(usageWarnThreshold, Math.round(crit)) : Math.max(usageWarnThreshold, 85);
  applyCssColorVars([["okColor", "--meter-ok"], ["warningColor", "--meter-warn"], ["criticalColor", "--meter-hot"]].map(([k, p]) => [cfg?.[k], p]), appliedMeterColors);
}
const usageLevel = (pct) => pct >= usageCritThreshold ? "lv-hot" : pct >= usageWarnThreshold ? "lv-warm" : "lv-ok";

let appearanceSig = "", appearanceRef = undefined, appearanceVars = [], appearanceData = [];
function applyAppearance(a) {
  const val = a || null;
  if (val === appearanceRef) return false;
  appearanceRef = val;
  const sig = JSON.stringify(val);
  if (sig === appearanceSig) return false;
  appearanceSig = sig;
  const body = document.body, style = body.style;
  for (const name of appearanceVars) style.removeProperty(name);
  for (const name of appearanceData) delete body.dataset[name];
  appearanceVars = []; appearanceData = [];
  const setVar = (name, value) => { if (/^--[\w-]+$/.test(name)) { style.setProperty(name, value); appearanceVars.push(name); } };
  const setData = (name, value) => { if (/^[a-z]\w*$/i.test(name)) { body.dataset[name] = String(value); appearanceData.push(name); } };
  for (const c of Array.isArray(a?.colors) ? a.colors : []) {
    const value = typeof c?.value === "string" ? c.value.trim() : "";
    if (!value || /[;{}]/.test(value) || (window.CSS?.supports && !CSS.supports("color", value))) continue;
    for (const name of c.vars || []) setVar(name, value);
    for (const [name, tpl] of Object.entries(c.derive || {})) setVar(name, String(tpl).split("$").join(value));
    if (typeof c.flag === "string") setData(c.flag, "1");
  }
  for (const [name, value] of Object.entries(a?.vars || {})) if (typeof value === "string" && !/[;{}]/.test(value)) setVar(name, value);
  for (const [name, value] of Object.entries(a?.data || {})) setData(name, value);
  const n = a?.numbers || {}, num = (v, d, min) => (Number.isFinite(v) && v >= min ? v : d);
  NARROW_BELOW = num(n.narrowWidth, 720, 1);
  STALE_WAIT_MS = num(n.staleMinutes, 60, 1) * 60_000;
  QUIET_FROM = num(n.quietMinutes, 10, 1);
  QUIET_LATE = Math.max(QUIET_FROM, num(n.quietWarnMinutes, 20, 1));
  RECENT = num(n.recentPrompts, 3, 1);
  return true;
}
function uiScale() {
  const s = parseFloat(document.body.style.getPropertyValue("--ui-scale"));
  return Number.isFinite(s) && s > 0 ? s : 1;
}
function makeMeter(className, pct, label, data) {
  const clamped = Math.min(100, Math.max(0, pct));
  const fill = el("i", clamped === 0 ? { data: { zero: "1" } } : {});
  fill.style.width = `${clamped}%`;
  return el("span", { className, ariaLabel: label, data, attr: { role: "meter", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(Math.round(clamped)) } }, fill);
}
const meterBar = (pct, label) => makeMeter("meter", pct, label);

function shortAge(iso) {
  const m = Math.round((Date.now() - parseTs(iso)) / 60000);
  if (!Number.isFinite(m)) return "";
  return m < 1 ? "now" : m < 60 ? `${m} min` : m < 1440 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} d`;
}
function ageText(iso, form) {
  if (form === "live") return "Active now";
  const age = shortAge(iso);
  return (form === "short" || !age) ? age : age === "now" ? "Updated just now" : `Updated ${age} ago`;
}
const ageSpan = (iso, form) => withFeatureSettings("ages", el("span", { className: "age", textContent: ageText(iso, form), data: { age: iso || "", ageForm: form } }), { keepCard: true });
const paintAges = (root) => { for (const span of root.querySelectorAll("[data-age]")) span.textContent = ageText(span.dataset.age, span.dataset.ageForm); };

function dress(b, kind, iconName) {
  b.classList.add("b", kind);
  if (iconName) b.prepend(icon(iconName));
  return b;
}
const iconButton = (label, iconName, onclick) => el("button", { className: "b b-ghost b-ico", ariaLabel: label, title: label, onclick }, icon(iconName));
function moreButton() {
  const more = el("button", { className: "b b-sec b-ico", ariaLabel: "More actions", title: "Task actions (also available by right-clicking this card)", attr: { "aria-haspopup": "menu" } }, icon("more"));
  more.onclick = () => { const r = more.getBoundingClientRect(); more.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: r.left, clientY: r.bottom })); };
  return more;
}
const actionRow = (main, rest, stop) => el("div", { className: "acts" }, ...main, ...rest, el("span", { className: "sp" }), el("span", { className: "acts-end" }, stop, moreButton()));

function newTaskBtn(kind = "b-pri") {
  const b = withFeatureSettings("autoStart", dress(button("New task", () => openComposer()), kind));
  b.classList.add("task-btn");
  b.dataset.focusKey = "new";
  return b;
}
function emptyState() {
  return el("div", { className: "empty" }, el("h3", { textContent: "No cards yet" }),
    el("p", { textContent: "Describe a task and a session starts on it in its own worktree." }),
    el("div", { className: "acts" }, newTaskBtn(), boardControl("loadHandoff", button("Load handoff", () => send("loadHandoff"), "Pick a handoff doc from docs/handoffs/ and put its text in the prompt box. Nothing starts.", "b-sec"))));
}
function groupHead(key, count, onToggle, open) {
  const { word, cls } = STATUS_INFO[key], parts = [statusIcon(key), word, countBadge(count)];
  if (!onToggle) return withFeatureSettings(`order.${key}`, el("h3", { className: `grp ${cls}` }, ...parts));
  return withFeatureSettings(`order.${key}`, el("h3", { className: `grp ${cls}` },
    el("button", { className: "grp-btn", onclick: onToggle, data: { focusKey: `grp:${key}` }, attr: { "aria-expanded": String(!!open) } }, ...parts, icon(open ? "down" : "right"))));
}

function makeStaleChip(staleOn, staleCount) {
  return withFeatureSettings("stale", el("button", {
    className: staleOn ? "fc fc-stale on" : "fc fc-stale", title: "Filter stale or long-waiting cards",
    data: { filterStale: "", focusKey: "filter:stale" }, attr: { "aria-pressed": String(staleOn) },
    onclick: () => setUi({ stateFilter: boardUi.stateFilter === "stale" ? "" : "stale" }),
  }, "Stale", el("b", { textContent: String(staleCount) })));
}
function filterChips(model, filter, onPick) {
  const chip = (key, label, n) => el("button", {
    className: `${key === filter ? "fc on" : "fc"}${key === "all" ? "" : ` ${STATUS_INFO[key].cls}`}`,
    data: { focusKey: `filter:${key}`, filter: key }, attr: { "aria-pressed": String(key === filter) },
    onclick: () => onPick(key),
  }, key === "all" ? null : el("span", { className: "fc-dot", attr: { "aria-hidden": "true" } }), label, el("b", { textContent: String(n) }));
  const staleOn = boardUi.stateFilter === "stale", staleCount = model.counts.stale || 0;
  return withFeatureSettings("statusColors", el("div", { className: "fchips", ariaLabel: "Filter by status", attr: { role: "group" } },
    chip("all", "All", model.counts.all), ...STATUS_ORDER.map((key) => chip(key, STATUS_INFO[key].word, model.counts[key])),
    staleCount > 0 || staleOn ? makeStaleChip(staleOn, staleCount) : null));
}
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
    setCls(b, `${on ? "fc on" : "fc"}${key === "all" ? "" : ` ${STATUS_INFO[key].cls}`}`);
    setAttr(b, "aria-pressed", String(on));
    setText(countEl, String(model.counts[key]));
  }
  const staleOn = boardUi.stateFilter === "stale", staleCount = model.counts.stale || 0;
  if (staleCount > 0 || staleOn) {
    if (!container._staleBtn || container._staleBtn.parentNode !== chips) {
      container._staleBtn = makeStaleChip(staleOn, staleCount);
      chips.append(container._staleBtn);
    } else {
      const b = container._staleBtn;
      setCls(b, staleOn ? "fc fc-stale on" : "fc fc-stale");
      setAttr(b, "aria-pressed", String(staleOn));
      setText(b.querySelector("b"), String(staleCount));
    }
  } else if (container._staleBtn?.parentNode === chips) {
    container._staleBtn.remove();
    container._staleBtn = null;
  }
}

function summaryRoot(tag, className, m, ...kids) {
  const on = boardUi.sel === m.id;
  return el(tag, {
    className: `${className} ${STATUS_INFO[m.status].cls}${on ? " on" : ""}${m.pinned ? " pinned" : ""}`,
    data: { id: m.id, status: m.status, provider: providerKey(m.t), vscodeContext: m.context, ...(m.pinned ? { pinned: "true" } : {}) },
    attr: on ? { "aria-current": "true" } : undefined,
  }, ...kids);
}
const summaryBadges = (m) => m.pinned ? [withFeatureSettings("pinCards", el("span", { className: "pin-mark", ariaLabel: "Pinned", title: "Pinned" }, icon("pin")), { keepCard: true })] : [];
const summaryTitle = (m) => el("button", { className: "tt", textContent: m.title, data: { open: "", focusKey: `tt:${m.id}` } });
function cardGoal(t) {
  const g = t.codexGoal;
  return t.provider === "codex" && !t.nativeSubagent && t.codexEditor && t.sessionId && g?.threadId === t.sessionId ? g : null;
}
function goalLabel(g) {
  return g.status === "active" ? "Goal active" : g.status === "paused" ? "Goal paused" : ["blocked", "stalled"].includes(g.status) ? "Goal blocked"
    : g.status === "complete" ? "Goal complete" : /limited/i.test(g.status) ? "Goal limited" : "Goal unavailable";
}
function goalProgress(t, compact) {
  const g = cardGoal(t);
  if (!g) return null;
  const active = g.status === "active", resumable = ["paused", "blocked", "stalled"].includes(g.status), seconds = g.timeUsedSeconds;
  const elapsed = !Number.isFinite(seconds) ? "" : seconds < 60 ? `${seconds}s` : seconds < 3600 ? `${Math.floor(seconds / 60)}m` : `${Math.floor(seconds / 3600)}h`;
  const used = g.tokensUsed?.toLocaleString(), tokens = !used ? "" : g.tokenBudget != null ? `${used} / ${g.tokenBudget.toLocaleString()} tokens` : `${used} tokens`;
  const info = [goalLabel(g), elapsed, tokens].filter(Boolean).join(" · ");
  const control = (active || resumable) && t.codexPanelControls && !t.cancelled && t.status !== "done"
    ? iconButton(active ? "Pause goal" : "Resume goal", active ? "pauseGoal" : "resumeGoal", (e) => {
      e.stopPropagation(); send(active ? "pauseGoal" : "resumeGoal", { id: t.id, threadId: t.sessionId });
    }) : null;
  if (control) control.dataset.focusKey = `goal:${t.id}`;
  const meter = g.tokenBudget > 0 && Number.isFinite(g.tokensUsed) ? el("meter", { min: 0, max: g.tokenBudget, value: g.tokensUsed, ariaLabel: tokens, title: tokens }) : null;
  const mark = withFeatureSettings("goalMode", el("span", { className: "goal-mark", title: [info, g.objective].join("\n"), ariaLabel: info, data: { phase: g.status } },
    icon("goal"), compact ? meter || elapsed : info, compact ? null : meter, control), { keepCard: true });
  return compact ? mark : withFeatureSettings("goalMode", el("div", { className: "goal-details" }, mark, el("div", { textContent: g.objective })), { keepCard: true });
}
function statusLineEl(line, progress, { inRow = false, status = "" } = {}) {
  const { text, kind, title, doingText, doingAt, liveHeartbeat } = line;
  const mark = kind === "err" || (kind === "warn" && !(inRow && status === "needs-input")) ? icon("alert") : kind === "live" && !inRow && !progress ? statusIcon("running") : null;
  const span = el("span", { textContent: text });
  if (kind === "live" && (doingAt || liveHeartbeat)) writeLiveDataset(span, doingText || "", doingAt, liveHeartbeat);
  return el("p", { className: `ln ${kind}`, ...(title ? { title } : {}) }, progress, mark, span);
}
const summaryLine = (m, inRow) => statusLineEl(m.line, goalProgress(m.t, true), { inRow, status: m.status });
function summaryKids(kids) {
  return el("ul", { className: "kids", ariaLabel: "Cards in this run" }, ...kids.map((k) => {
    const status = columnOf(k), { word, cls } = STATUS_INFO[status];
    return el("li", { className: cls, data: { provider: providerKey(k) } },
      el("button", { className: "k-open", data: { id: k.id, open: "", focusKey: `kid:${k.id}` } }, statusIcon(status), el("span", { className: "k-t", textContent: k.title }), el("span", { className: "k-s", textContent: word })),
      goalProgress(k, true));
  }));
}
const TREE_TONE_COUNT = 6, TREE_MAX_DEPTH = 4;
function treeGutter(tree) {
  if (!tree || tree.depth <= 0) return null;
  const vis = Math.min(tree.depth, TREE_MAX_DEPTH), parts = [];
  for (let lvl = 0; lvl < vis - 1; lvl++) {
    if (tree.guides[lvl]) parts.push(el("i", { className: "tg-v", attr: { style: `--lvl:${lvl}` } }));
  }
  if (!tree.isLast) parts.push(el("i", { className: "tg-v", attr: { style: `--lvl:${vis - 1}` } }));
  parts.push(el("i", { className: "tg-b", attr: { style: `--lvl:${vis - 1}` } }));
  return el("span", { className: "tree-g", attr: { "aria-hidden": "true" } }, ...parts);
}
function treeOrigin(tree, always = false) {
  if (!tree?.parentId || (!always && !tree.detached)) return null;
  const chain = tree.ancestors?.length ? tree.ancestors : [{ id: tree.parentId, title: tree.parentTitle || tree.parentId }];
  const shown = chain.length > 2 ? [chain[0], { id: "", title: "…" }, chain[chain.length - 1]] : chain;
  const label = shown.map((a) => a.title).join(" › "), fullPath = chain.map((a) => a.title).join(" › ");
  return el("button", {
    type: "button", className: "tree-of", title: `Open parent: ${fullPath}`, ariaLabel: `Open parent: ${fullPath}`,
    onclick: (e) => { e.stopPropagation(); openCard(tree.parentId, { focus: true }); },
  }, icon("branch"), el("span", { className: "tree-of-name", textContent: label }));
}
function treeRootBadge(tree) {
  if (!tree || !tree.totalKids) return null;
  const n = tree.totalKids, text = n === 1 ? "1 subtask" : `${n} subtasks`;
  return el("span", { className: "tree-tag", title: tree.kidSummary ? `Subtasks in this tree: ${tree.kidSummary}` : text },
    icon("branch"), el("span", { textContent: text }));
}
function applyTreeAttrs(node, tree) {
  if (!tree) return node;
  if (tree.rootId) {
    node.dataset.treeRoot = tree.rootId;
    if (tree.tone >= 0) node.dataset.treeTone = String(tree.tone);
    if (typeof hoveredTreeRoot === "string" && hoveredTreeRoot === tree.rootId) node.classList.add("tree-hi");
  }
  if (tree.depth > 0) {
    node.classList.add("kid");
    const vis = Math.min(tree.depth, TREE_MAX_DEPTH);
    node.dataset.treeDepth = String(vis);
    node.style.setProperty("--tree-depth", String(vis));
    if (tree.isLast) node.classList.add("tree-last");
  }
  if (tree.hasLocalKids) node.classList.add("tree-has-kids");
  if (tree.detached) node.classList.add("tree-detached");
  return node;
}

function summaryTile(m, { tree = null } = {}) {
  const tile = summaryRoot("article", "tile", m,
    treeGutter(tree), treeOrigin(tree),
    el("div", { className: "t-h" }, ...summaryBadges(m), el("h3", {}, summaryTitle(m)), ageSpan(m.age, "short")),
    summaryLine(m, false), m.kids.length ? summaryKids(m.kids) : null,
    el("div", { className: "t-m" }, treeRootBadge(tree), agentTag(m.t, "short"), ...titledChips(m.chips)),
    m.t.nativeSubagent ? null : actionRow(m.main, [], m.stop));
  return applyTreeAttrs(tile, tree);
}
function summaryRow(m, { narrow = false, kid = false, tree = null } = {}) {
  const isKid = kid || (tree?.depth > 0);
  const row = summaryRoot("li", isKid ? "srow kid" : "srow", m,
    treeGutter(tree), statusIcon(m.status), el("span", { className: "vh", textContent: STATUS_INFO[m.status].word }),
    el("div", { className: "row-m" }, treeOrigin(tree),
      el("div", { className: "row-t" }, ...summaryBadges(m), summaryTitle(m), ageSpan(m.age, "short")),
      el("div", { className: "row-s" }, summaryLine(m, true), treeRootBadge(tree), isKid ? null : agentTag(m.t, narrow ? "mini" : "short"))));
  return applyTreeAttrs(row, tree);
}
function summaryCells(m, { kid = false, tree = null } = {}) {
  const isKid = kid || (tree?.depth > 0);
  const tr = summaryRoot("tr", isKid ? "r kid" : "r", m,
    el("td", { className: "c-st" }, statusPill(m.status)),
    el("td", { className: "c-task" }, treeGutter(tree), treeOrigin(tree), el("div", {}, ...summaryBadges(m), summaryTitle(m), treeRootBadge(tree), ...(isKid ? [] : titledChips(m.chips)))),
    el("td", { className: "c-agent" }, isKid ? null : agentTag(m.t, "short")),
    el("td", { className: "c-now" }, summaryLine(m, true)),
    el("td", { className: "c-age" }, ageSpan(m.age, "short")),
    el("td", { className: "c-act" }, isKid || m.t.nativeSubagent ? null : actionRow(m.main.slice(0, m.main[1]?.classList?.contains("split") ? 2 : 1), [], m.stop)));
  return applyTreeAttrs(tr, tree);
}

// Shared UI builders across looks and dialogs.
function hdrDialog(cls, title, onClose, ...body) {
  const d = el("dialog", { className: `vs ${cls}`, ariaLabel: title },
    el("header", { className: "row" }, el("h3", { textContent: title }), el("span", { className: "sp" }), iconButton("Close", "x", onClose || (() => d.close()))),
    ...body);
  d.addEventListener("close", () => reportFocusState());
  return d;
}
function withToggle(node, set, id) {
  node.open = set.has(id);
  node.ontoggle = () => set[node.open ? "add" : "delete"](id);
  return node;
}
function cachedArchivedRuns(holder, elKey = "archEl", sigKey = "archSig") {
  if (!renderArchivedSig) return null;
  if (holder[sigKey] !== renderArchivedSig || !holder[elKey]) {
    if (holder[elKey]?.parentNode) holder[elKey].remove();
    holder[elKey] = archivedRuns();
    holder[sigKey] = renderArchivedSig;
  }
  return holder[elKey];
}
function syncEmptyArchive(slots, model, prefix = []) {
  if (!model.empty || model.setup) { syncChildren(slots.body, prefix); return; }
  const emptyEl = slots.emptyEl || (slots.emptyEl = emptyState());
  const archEl = cachedArchivedRuns(slots, "emptyArchEl", "emptyArchSig");
  syncChildren(slots.body, archEl ? [...prefix, emptyEl, archEl] : [...prefix, emptyEl]);
}
function syncDoneToggle(rec, open, btnProp, openProp, chevProp) {
  if (rec[openProp] === open) return;
  rec[openProp] = open;
  rec[btnProp].setAttribute("aria-expanded", String(open));
  const next = icon(open ? "down" : "right");
  rec[chevProp].replaceWith(next);
  rec[chevProp] = next;
}
const mlTopCtrl = () => (typeof metaLordTopControl === "function" ? metaLordTopControl() : null);
const mlCrownCtrl = () => (typeof metaLordCrownControl === "function" ? metaLordCrownControl() : null);
const chatTopCtrl = () => (typeof chatBoardTopControl === "function" ? chatBoardTopControl() : null);
