// The helper tab (src/helper-tab.ts) for Refine draft, Improve prompt and a card's Review. DOM calls only, no innerHTML, so draft and
// model text are never parsed as HTML. It shows one run: its status and clock, each model's thinking and answer as they stream in,
// the activity lines, what was sent, and the result. Nothing is applied from here; the board keeps Apply and the answer boxes.
const vscode = acquireVsCodeApi();
const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids.filter((k) => k != null));
  return e;
};
let run;
const act = (action) => { if (run) vscode.postMessage({ ...action, requestId: run.requestId }); };
// F142 copy on select (media/copy-select.js): a selection goes to the clipboard, and the streamed text is not redrawn while one is
// being made; what arrived meanwhile is drawn when it is let go.
let paintHeld = false;
const copyOnSelect = window.createCopyOnSelect?.((text) => vscode.postMessage({ type: "copyText", text }), () => { if (paintHeld) { paintHeld = false; paint(); } });
const head = el("h2");
const status = el("p", { role: "status" });
const cancel = el("button", { textContent: "Cancel", onclick: () => act({ type: "cancel" }) });
cancel.classList.add("danger");
const live = el("section", { className: "helper-live", ariaLabel: "Live output" });
const result = el("section", { className: "helper-result" });
const log = el("pre", { className: "helper-log", ariaLabel: "Activity" });
const sentText = el("pre", { className: "helper-log" });
// The full text in an editor tab: the boxes here scroll, the editor shows it whole for reading, copying or printing.
const opener = (what, label) => el("button", { textContent: "Open in editor", ariaLabel: label, onclick: () => act({ type: "open", what }) });
const openResult = opener("result", "Open the whole result in an editor tab");
document.body.append(head, status, el("div", { className: "row" }, cancel),
  el("h3", { textContent: "Live output" }), live,
  // the user, 11 November 2026: the options sit above the returned text.
  el("h3", { textContent: "Result" }), el("div", { className: "row" }, openResult), result,
  el("h3", { textContent: "Activity" }), log,
  el("details", {}, el("summary", { textContent: "What was sent" }), sentText, el("div", { className: "row" }, opener("sent", "Open everything that was sent in an editor tab"))));

const clock = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
// The machine's zone from the extension host (local-time.ts): the webview's own can differ, as on the board (board.js `stamp`).
let logClock = {};
const time = (at) => formatHostDate(at, logClock, "toLocaleTimeString", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
// The running clock is its own element outside the status live region, so a screen reader is not read the time every second (F19-5).
const ticking = el("span", { className: "muted" });
status.after(ticking);
let statusTimer;
function syncStatusTimer() {
  const want = run?.status === "running";
  if (want && statusTimer === undefined) statusTimer = setInterval(paintStatus, 1000);
  else if (!want && statusTimer !== undefined) {
    if (typeof clearInterval === "function") clearInterval(statusTimer);
    statusTimer = undefined;
  }
}
function paintStatus() {
  if (!run) { syncStatusTimer(); return; }
  const took = clock((run.finishedAt || Date.now()) - run.startedAt);
  const text = run.status === "running" ? `Running · ${run.stage ? `${run.stage} · ` : ""}${run.detail}. The board stays usable meanwhile.`
    : run.status === "done" ? `Finished in ${took} · ${run.model ? `${run.model} · ` : ""}${run.detail}`
    : run.status === "cancelled" ? `Cancelled after ${took}.` : `Failed after ${took}.`;
  if (status.textContent !== text) status.textContent = text;
  const nextTick = run.status === "running" ? took : "";
  if (ticking.textContent !== nextTick) ticking.textContent = nextTick;
  cancel.hidden = run.status !== "running";
  openResult.hidden = run.status !== "done";
  syncStatusTimer();
}
// Each model's output in its own block; keep a block scrolled to the end while it was at the end, so new text stays in view.
// Reuse existing <pre> blocks in place so 150 ms streaming updates only touch changed segments instead of rebuilding the whole tree.
let liveEmptyState = null;
let liveStructureKey = "";
const livePres = new Map();
function paintLive() {
  const segments = (run.segments || []).filter(Boolean);
  const sources = [...new Set(segments.map((s) => s.source))];
  if (!sources.length) {
    const emptyState = run.status === "running" ? "running" : "ended";
    if (liveEmptyState !== emptyState) {
      liveEmptyState = emptyState;
      liveStructureKey = "";
      livePres.clear();
      live.replaceChildren(el("p", { className: "muted", textContent: run.status === "running"
        ? "Nothing streamed yet. Thinking and the answer appear here as the model writes them." : "Nothing was streamed for this run." }));
    }
    return;
  }
  liveEmptyState = null;
  const groups = sources.map((source) => ({
    source,
    items: segments.filter((s) => s.source === source).map((s, i) => ({ s, key: `${source}:${i}` })),
  }));
  const structureKey = groups.map((g) => `${g.source}\0${g.items.map((x) => `${x.key}\x01${x.s.stream}`).join("\x02")}`).join("\x03");
  if (structureKey === liveStructureKey) {
    // Split into read -> write -> scroll phases to avoid interleaved layout thrashing across segments.
    const updates = [];
    for (const g of groups) {
      for (const { s, key } of g.items) {
        const entry = livePres.get(key);
        if (!entry || entry.text === s.text) continue;
        updates.push({
          entry,
          text: s.text,
          atEnd: entry.pre.scrollTop + entry.pre.clientHeight >= entry.pre.scrollHeight - 4,
          prevTop: entry.pre.scrollTop,
        });
      }
    }
    if (!updates.length) return;
    for (let i = 0; i < updates.length; i++) {
      updates[i].entry.pre.textContent = updates[i].text;
      updates[i].entry.text = updates[i].text;
    }
    const scrollTargets = new Array(updates.length);
    for (let i = 0; i < updates.length; i++) {
      scrollTargets[i] = updates[i].atEnd ? updates[i].entry.pre.scrollHeight : updates[i].prevTop;
    }
    for (let i = 0; i < updates.length; i++) {
      updates[i].entry.pre.scrollTop = scrollTargets[i];
    }
    return;
  }
  const scrollState = new Map();
  for (const [key, entry] of livePres) {
    scrollState.set(key, {
      end: entry.pre.scrollTop + entry.pre.clientHeight >= entry.pre.scrollHeight - 4,
      top: entry.pre.scrollTop,
    });
  }
  const nextPres = new Map();
  live.replaceChildren(...groups.map(({ source, items }) => el("div", { className: "helper-source" },
    source ? el("h4", { textContent: source }) : null,
    ...items.map(({ s, key }) => {
      const prev = livePres.get(key);
      let pre;
      if (prev && prev.stream === s.stream) {
        pre = prev.pre;
        if (prev.text !== s.text) pre.textContent = s.text;
      } else {
        pre = el("pre", { className: `helper-stream ${s.stream}`, textContent: s.text });
        pre.dataset.key = key;
      }
      nextPres.set(key, { pre, stream: s.stream, text: s.text });
      return el("div", {}, el("div", { className: "muted", textContent: s.stream === "thinking" ? "Thinking" : "Answer, as it is written" }), pre);
    }))));
  livePres.clear();
  for (const [key, entry] of nextPres) {
    livePres.set(key, entry);
    const k = scrollState.get(key);
    entry.pre.scrollTop = !k || k.end ? entry.pre.scrollHeight : k.top;
  }
  liveStructureKey = structureKey;
}
let lastResultStatus, lastResultError, lastResultRef;
function paintResult() {
  if (run.status === "running") {
    if (lastResultStatus === "running") return;
    lastResultStatus = "running"; lastResultError = undefined; lastResultRef = undefined;
    return result.replaceChildren(el("p", { className: "muted", textContent: "Waiting for the result…" }));
  }
  if (run.status !== "done") {
    const err = run.error || "No result.";
    if (lastResultStatus === run.status && lastResultError === err) return;
    lastResultStatus = run.status; lastResultError = err; lastResultRef = undefined;
    return result.replaceChildren(el("p", { role: "alert", textContent: err }));
  }
  if (lastResultStatus === "done" && lastResultRef === run.result) return;
  lastResultStatus = "done"; lastResultError = undefined; lastResultRef = run.result;
  // The Done when the same call proposed (plan "Redesign Done when", step 2): a preview. Apply on the board pins it with the prompt.
  const d = run.result.done;
  const done = d ? el("section", { ariaLabel: "Proposed Done when" }, el("h4", { textContent: "Done when (proposed, not applied)" }), el("p", { textContent: `Goal: ${d.goal}` }),
    el("ol", {}, ...d.conditions.map((c) => el("li", {}, c.text, el("div", { className: "muted",
      textContent: [c.evidence ? `Evidence: ${c.evidence}` : "", c.check ? `Suggested check: ${c.check} (not run)` : "Evidence still to collect",
        c.basis === "accepted" ? "kept from the Done when you applied" : c.basis === "stated" ? "from your request" : "", c.note ? `Note: ${c.note}` : ""].filter(Boolean).join(" · ") })))),
    el("p", { className: "muted", textContent: d.where })) : null;
  result.replaceChildren(el("pre", { className: "helper-text", textContent: run.result.text }), ...(done ? [done] : []),
    ...run.result.notes.filter((n) => !d?.lines.includes(n)).map((n) => el("p", { className: "muted", textContent: n })));
}
let lastLogRef, lastLogClockRef, lastSentRef;
function paint() {
  if (!run) { syncStatusTimer(); return; }
  if (head.textContent !== run.title) head.textContent = run.title;
  if (document.title !== run.title) document.title = run.title;
  paintStatus();
  paintLive();
  paintResult();
  // Unchanged log array reference is not re-formatted every 150 ms.
  if (run.log !== lastLogRef || logClock !== lastLogClockRef) {
    lastLogRef = run.log;
    lastLogClockRef = logClock;
    const atBottom = log.scrollTop + log.clientHeight >= log.scrollHeight - 4;
    const logText = run.log.length ? run.log.map((l) => `${time(l.at)}  ${l.text}`).join("\n") : "Starting…";
    if (log.textContent !== logText) log.textContent = logText;
    if (atBottom) log.scrollTop = log.scrollHeight;
  }
  if (run.sent !== lastSentRef) {
    lastSentRef = run.sent;
    if (sentText.textContent !== run.sent) sentText.textContent = run.sent;
  }
}
// A batched post carries only what streams (status, stage, log, segments): merged into the run the last full post gave.
window.addEventListener("message", (e) => {
  if (!e.data?.run) return;
  if (!e.data.partial) logClock = { hostTimezone: e.data.hostTimezone, hostTimeOffsets: e.data.hostTimeOffsets };
  if (e.data.partial) {
    if (!run || run.requestId !== e.data.run.requestId) return;
    run = { ...run, ...e.data.run };
    // Only the text appended since the last post: added to its segment, or a new segment.
    if (e.data.append) { run.segments = run.segments.slice(); for (const a of e.data.append) run.segments[a.i] = { source: a.source, stream: a.stream, text: (run.segments[a.i]?.text ?? "") + a.text }; }
  } else {
    if (run && run.requestId !== e.data.run.requestId) {
      liveEmptyState = null; liveStructureKey = ""; livePres.clear();
      lastResultStatus = lastResultError = lastResultRef = undefined;
      lastLogRef = lastSentRef = undefined;
    }
    run = e.data.run;
  }
  if (copyOnSelect?.holding()) { paintHeld = true; return; }
  paint();
});
vscode.postMessage({ type: "ready" });
