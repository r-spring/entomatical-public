// Entomatical board, arranging by hand (F197): drag tiles, resize tiles/lanes/open card/composer.
const enteredAt = (t) => t.statusAt || t.createdAt || "";
const NO_PLACES = new Map();
function handPlaces(key) {
  const hand = state.cardLayout?.order?.[key];
  if (!hand || hand.by !== cardSort(key)) return NO_PLACES;
  const places = new Map();
  hand.ids.forEach(([id, at], i) => { const t = renderTasksById.get(id); if (t && enteredAt(t) === at) places.set(id, i); });
  return places;
}
function changeLayout(change) {
  const was = state.cardLayout || {}, next = { ...was, ...change };
  for (const part of ["order", "heights", "lanes", "composer"]) if (change[part]) next[part] = { ...was[part], ...change[part] };
  state.cardLayout = next;
}
function saveLayout(change) { changeLayout(change); send("cardLayout", { change }); render(); }
const laneShare = (key) => state.cardLayout?.lanes?.[key] || 1;
const lanesShared = () => Object.values(state.cardLayout?.lanes || {}).some(Boolean);
const growLane = (lane, share) => { lane.style.flexGrow = String(100 * share); };
function sizeDrawer(drawer) {
  const width = state.cardLayout?.drawer;
  drawer.style.width = width ? `${width}px` : ""; drawer.style.maxWidth = width ? "100%" : "";
}
function fitComposerPrompt(composer) {
  if (!composer || composer.hidden || !composer.classList.contains("sized-h") || taskForm.hidden || composer.offsetParent === null) {
    if (promptBox.style.minHeight) promptBox.style.minHeight = "";
    return;
  }
  const body = composer.querySelector(":scope > .pop-body");
  if (!body) return;
  const scrolled = body.scrollTop;
  promptBox.style.minHeight = ""; grow(promptBox);
  const css = getComputedStyle(body), inner = body.clientHeight - parseFloat(css.paddingTop) - parseFloat(css.paddingBottom);
  const spare = Math.floor(inner - composerBox.offsetHeight) - 2;
  if (spare > 0) promptBox.style.minHeight = `${promptBox.offsetHeight + spare}px`;
  body.scrollTop = scrolled;
}
function sizeComposer(composer) {
  const size = state.cardLayout?.composer, w = size?.w, h = size?.h;
  composer.style.width = w ? `${w}px` : ""; composer.style.height = h ? `${h}px` : "";
  composer.classList.toggle("sized-h", !!h); fitComposerPrompt(composer);
}
function edgeGrip(kind) {
  return withFeatureSettings(kind === "card" ? "drawerWidth" : kind === "lane" ? "layout" : kind.startsWith("cmp") ? "composer" : "tileSize",
    el("span", { className: "edge", title: "Drag to resize. Double-click for the automatic size.", data: { edge: kind }, attr: { "aria-hidden": "true" }, onclick: (e) => e.stopPropagation() }));
}
function arrangeTile(tile, t) {
  tile.append(edgeGrip("tile"));
  const height = state.cardLayout?.heights?.[t.id];
  if (!height) return tile;
  tile.classList.add("sized"); tile.style.height = `${height}px`;
  const line = tile.querySelector(":scope > .ln"), last = t.prompts?.at(-1), text = t.partialReply || last?.reply || t.reply || last?.text || t.prompt;
  if (text) { const more = el("p", { className: "t-more", textContent: text }); if (text.startsWith(line.textContent)) line.replaceWith(more); else line.after(more); }
  return tile;
}
function laneBlocks(tile) {
  const parentOf = (n) => (n.classList.contains("kid") ? renderTasksById.get(n.dataset.id)?.parentId : ""), blocks = [];
  let under = new Set();
  for (const n of tile.parentElement.querySelectorAll(":scope > .tile")) {
    const id = n.dataset.id, parent = parentOf(n);
    if (parent === parentOf(tile) && isPinned(id) === isPinned(tile.dataset.id)) { blocks.push([n]); under = new Set([id]); }
    else if (parent && under.has(parent)) { blocks.at(-1).push(n); under.add(id); }
  }
  return blocks;
}
function placeTile(blocks, from, to) {
  const id = blocks[from][0].dataset.id, beside = blocks[to][0].dataset.id, t = renderTasksById.get(id);
  if (!t || from === to) return;
  const key = columnOf(t), folded = hiddenChildren();
  const ids = groupOrder((state.tasks || []).filter((x) => columnOf(x) === key && !folded.has(x.id)), new Set(), key).map((x) => x.id).filter((x) => x !== id);
  const at = ids.indexOf(beside);
  if (at < 0) return;
  ids.splice(at + (to > from ? 1 : 0), 0, id);
  if (typeof clearLaneAnchor === "function") clearLaneAnchor(key);
  saveLayout({ order: { [key]: { by: cardSort(key), ids: ids.map((x) => [x, enteredAt(renderTasksById.get(x))]) } } });
  announce(`Moved ${t.title} to place ${to + 1} of ${blocks.length}`);
}
const between = (n, min, max) => Math.max(min, Math.min(max, n));
function dragTile(tile, from) {
  const blocks = laneBlocks(tile), mine = blocks.findIndex((b) => b[0] === tile);
  if (blocks.length < 2) return null;
  const lane = tile.parentElement, scroller = tile.closest("[data-scroll]"), scale = uiScale(), scrolled = scroller.scrollTop;
  lane.classList.add("arranging");
  const boxes = blocks.map((b) => ({ top: b[0].getBoundingClientRect().top, bottom: b.at(-1).getBoundingClientRect().bottom }));
  const own = boxes[mine], span = own.bottom - own.top + boxes[1].top - boxes[0].bottom;
  const slide = (block, by) => { for (const n of block) n.style.transform = by ? `translateY(${by / scale}px)` : ""; };
  for (const n of blocks[mine]) n.classList.add("lifted");
  let y = from.y, to = mine, frame;
  const place = () => {
    const by = between(y - from.y + (scroller.scrollTop - scrolled) * scale, boxes[0].top - own.top, boxes.at(-1).bottom - own.bottom);
    to = mine;
    boxes.forEach((box, i) => {
      if (i === mine) { slide(blocks[i], by); return; }
      const middle = (box.top + box.bottom) / 2, up = i > mine && own.bottom + by > middle, down = i < mine && own.top + by < middle;
      to += up ? 1 : down ? -1 : 0; slide(blocks[i], up ? -span : down ? span : 0);
    });
  };
  const creep = () => {
    frame = requestAnimationFrame(creep);
    const view = scroller.getBoundingClientRect(), was = scroller.scrollTop;
    if (y < view.top + 32) scroller.scrollTop -= 8; else if (y > view.bottom - 32) scroller.scrollTop += 8;
    if (scroller.scrollTop !== was) place();
  };
  frame = requestAnimationFrame(creep);
  return {
    cursor: "move", move: (e) => { y = e.clientY; place(); },
    end: (done) => {
      cancelAnimationFrame(frame); lane.classList.remove("arranging");
      for (const block of blocks) { slide(block, 0); for (const n of block) n.classList.remove("lifted"); }
      if (done) placeTile(blocks, mine, to);
    },
  };
}
function pullTile(node, from) {
  const id = node.dataset.id, saved = state.cardLayout?.heights?.[id] ?? null, scale = uiScale(), start = node.getBoundingClientRect().height / scale;
  let height = start;
  changeLayout({ heights: { [id]: start } }); render();
  const tile = boardRoot.querySelector(`.tile[data-id="${cssEsc(id)}"]`);
  if (!tile) return null;
  const css = getComputedStyle(tile);
  const least = tile.querySelector(".t-h").offsetHeight + ["paddingTop", "paddingBottom", "borderTopWidth", "borderBottomWidth"].reduce((s, k) => s + parseFloat(css[k]), 0);
  return {
    cursor: "height", move: (e) => { height = Math.round(Math.max(least, start + (e.clientY - from.y) / scale)); tile.style.height = `${height}px`; },
    end: (done) => { if (done) saveLayout({ heights: { [id]: height } }); else { changeLayout({ heights: { [id]: saved } }); render(); } },
  };
}
function pullLane(lane, from) {
  const open = [...lane.parentElement.children].filter((n) => n.classList.contains("col")), next = open[open.indexOf(lane) + 1];
  if (!next) return null;
  const keyOf = (n) => STATUS_ORDER.find((k) => n.classList.contains(STATUS_INFO[k].cls));
  const a = keyOf(lane), b = keyOf(next), share = laneShare(a) + laneShare(b);
  lane.parentElement.classList.add("shared");
  const width = lane.getBoundingClientRect().width, both = width + next.getBoundingClientRect().width, least = Math.min(120 * uiScale(), both / 2);
  let mine = laneShare(a);
  return {
    cursor: "width",
    move: (e) => { mine = share * between(width + e.clientX - from.x, least, both - least) / both; growLane(lane, mine); growLane(next, share - mine); },
    end: (done) => { if (done) saveLayout({ lanes: { [a]: mine, [b]: share - mine } }); else render(); },
  };
}
function pullCard(drawer, from) {
  const scale = uiScale(), start = drawer.getBoundingClientRect().width / scale;
  let width = start; drawer.style.maxWidth = "100%";
  return {
    cursor: "width",
    move: (e) => { width = Math.round(between(start - (e.clientX - from.x) / scale, 260, Math.max(260, boardRoot.clientWidth))); drawer.style.width = `${width}px`; },
    end: (done) => { if (done) saveLayout({ drawer: width }); else render(); },
  };
}
function pullComposer(xDir, yDir, cursor) {
  return (composer, from) => {
    const scale = uiScale(), rect = composer.getBoundingClientRect(), startW = rect.width / scale, startH = rect.height / scale;
    const centered = composer.classList.contains("modal"), css = getComputedStyle(composer), mult = centered ? 2 : 1;
    const padX = centered ? 2 * (parseFloat(css.getPropertyValue("--modal-gap")) || 12) : 2 * (parseFloat(css.left) || 10);
    const padY = centered ? 48 : (parseFloat(css.top) || 10) + 36;
    const maxW = Math.max(140, boardRoot.clientWidth - padX), maxH = Math.max(140, boardRoot.clientHeight - padY);
    const minW = Math.min(260, maxW), minH = Math.min(180, maxH);
    let w = startW, h = startH;
    if (yDir) composer.classList.add("sized-h");
    return {
      cursor,
      move: (e) => {
        if (xDir) { w = Math.round(between(startW + xDir * mult * (e.clientX - from.x) / scale, minW, maxW)); composer.style.width = `${w}px`; }
        if (yDir) { h = Math.round(between(startH + yDir * (e.clientY - from.y) / scale, minH, maxH)); composer.style.height = `${h}px`; }
        if (composer.classList.contains("sized-h")) fitComposerPrompt(composer); else if (xDir) grow(promptBox);
      },
      end: (done) => { if (!done) { render(); return; } const next = {}; if (xDir) next.w = w; if (yDir) next.h = h; saveLayout({ composer: next }); },
    };
  };
}
const EDGE_PULLS = { tile: pullTile, lane: pullLane, card: pullCard, "cmp-w": pullComposer(1, 0, "width"), "cmp-wl": pullComposer(-1, 0, "width"), "cmp-h": pullComposer(0, 1, "height"), "cmp-wh": pullComposer(1, 1, "both"), "cmp-whl": pullComposer(-1, 1, "both-sw") };
let pressed = null, gesture = null, gestureJustEnded = false;
boardRoot.addEventListener("pointerdown", (e) => {
  pressed = null;
  if (e.button !== 0 || e.pointerType === "touch" || !actionMenu.hidden) return;
  const grip = e.target.closest(".edge"), tile = e.target.closest(".tile");
  if (!grip?.dataset.edge?.startsWith("cmp-") && currentLook() !== "lanes") return;
  const top = topPopup();
  if (top && (!grip || !top.el.contains(grip))) return;
  const at = { x: e.clientX, y: e.clientY };
  if (grip && EDGE_PULLS[grip.dataset.edge]) pressed = { start: EDGE_PULLS[grip.dataset.edge], node: grip.parentElement, at };
  else if (tile && !e.target.closest("button:not(.tt), select, input, textarea, label, summary, a")) pressed = { start: dragTile, node: tile, at, tile: true };
});
boardRoot.addEventListener("pointermove", (e) => {
  if (gesture) { gesture.move(e); return; }
  if (!pressed) return;
  if (!(e.buttons & 1)) { pressed = null; return; }
  const dx = Math.abs(e.clientX - pressed.at.x), dy = Math.abs(e.clientY - pressed.at.y);
  if (pressed.tile && (dy < 6 || dy <= dx)) { if (dx >= 6 && getSelection()?.toString()) pressed = null; return; }
  if (Math.max(dx, dy) < 3) return;
  const { start, node, at } = pressed; pressed = null;
  if (!node.isConnected) return;
  gesture = start(node, at);
  if (!gesture) return;
  getSelection()?.removeAllRanges(); boardRoot.setPointerCapture(e.pointerId); boardRoot.dataset.gesture = gesture.cursor; gesture.move(e);
});
function endGesture(done) {
  pressed = null;
  if (!gesture) return;
  const ended = gesture; gesture = null; delete boardRoot.dataset.gesture;
  gestureJustEnded = true; setTimeout(() => { gestureJustEnded = false; }, 0);
  ended.end(done);
}
boardRoot.addEventListener("pointerup", () => endGesture(true));
for (const type of ["pointercancel", "lostpointercapture"]) boardRoot.addEventListener(type, () => endGesture(false));
window.addEventListener("blur", () => endGesture(false));
window.addEventListener("click", (e) => { if (gestureJustEnded) { e.preventDefault(); e.stopPropagation(); } }, true);
boardRoot.addEventListener("dblclick", (e) => {
  const kind = e.target.closest(".edge")?.dataset.edge;
  if (!kind) return;
  saveLayout(kind === "tile" ? { heights: { [e.target.closest(".edge").parentElement.dataset.id]: null } }
    : kind === "lane" ? { lanes: Object.fromEntries(STATUS_ORDER.map((k) => [k, null])) }
    : kind === "card" ? { drawer: null }
    : kind === "cmp-w" || kind === "cmp-wl" ? { composer: { w: null } }
    : kind === "cmp-h" ? { composer: { h: null } } : { composer: null });
});
window.addEventListener("keydown", (e) => {
  if (gesture && e.key === "Escape") { e.preventDefault(); e.stopPropagation(); endGesture(false); return; }
  if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
  const tile = currentLook() === "lanes" && !topPopup() && e.target.closest?.(".tile");
  if (!tile) return;
  e.preventDefault();
  const blocks = laneBlocks(tile), from = blocks.findIndex((b) => b[0] === tile), to = from + (e.key === "ArrowUp" ? -1 : 1);
  if (blocks[to]) placeTile(blocks, from, to);
}, true);
