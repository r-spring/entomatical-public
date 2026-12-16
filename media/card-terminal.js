// An interactive terminal belongs to a card, keeping its xterm instance and scrollback across redraws.
(() => {
  const nonce = document.currentScript?.nonce || "", boundDocMethods = new Map(), nativeCreateElement = document.createElement.bind(document);
  const createElementWithNonce = (name, options) => {
    const element = nativeCreateElement(name, options);
    if (name.toLowerCase() === "style" && nonce) element.nonce = nonce;
    return element;
  };
  const terminalDocument = new Proxy(document, {
    get(target, key) {
      if (key === "createElement") return createElementWithNonce;
      const value = Reflect.get(target, key, target);
      if (typeof value !== "function") return value;
      return boundDocMethods.get(key) || boundDocMethods.set(key, value.bind(target)).get(key);
    },
  });
  const ANSI = ["Black", "Red", "Green", "Yellow", "Blue", "Magenta", "Cyan", "White"];
  const terminalTheme = (style) => {
    const get = (...names) => { for (const n of names) { const v = style.getPropertyValue(n).trim(); if (v) return v; } };
    const theme = {
      background: get("--vscode-terminal-background", "--vscode-panel-background", "--vscode-editor-background"),
      foreground: get("--vscode-terminal-foreground", "--vscode-editor-foreground"),
      cursor: get("--vscode-terminalCursor-foreground", "--vscode-terminal-foreground", "--vscode-editor-foreground"),
      selectionBackground: get("--vscode-terminal-selectionBackground", "--vscode-editor-selectionBackground"),
    };
    for (const c of ANSI) { theme[c.toLowerCase()] = get(`--vscode-terminal-ansi${c}`); theme[`bright${c}`] = get(`--vscode-terminal-ansiBright${c}`); }
    for (const k of Object.keys(theme)) if (theme[k] === undefined) delete theme[k];
    return theme;
  };
  window.cardTerminalTheme = terminalTheme;

  const hasXtermAssets = () => typeof globalThis.Terminal === "function" && typeof globalThis.FitAddon?.FitAddon === "function";
  let xtermLoadPromise = null;
  const loadScript = (src) => new Promise((resolve, reject) => {
    const s = document.createElement("script"), scriptNonce = document.body?.dataset?.nonce || nonce;
    if (scriptNonce) s.nonce = scriptNonce;
    s.src = src; s.onload = () => resolve(); s.onerror = () => reject(new Error(`Failed to load ${src}`));
    (document.head || document.body || document.documentElement).append(s);
  });
  const ensureXtermAssets = () => {
    if (hasXtermAssets()) return Promise.resolve(true);
    if (xtermLoadPromise) return xtermLoadPromise;
    const ds = document.body?.dataset, { xtermJs, xtermFit, xtermCss } = ds || {};
    if (!xtermJs) return Promise.resolve(false);
    return (xtermLoadPromise = (async () => {
      try {
        if (xtermCss && !document.querySelector(`link[href="${xtermCss}"]`)) (document.head || document.documentElement).append(Object.assign(document.createElement("link"), { rel: "stylesheet", href: xtermCss }));
        const loads = [];
        if (typeof globalThis.Terminal !== "function") loads.push(loadScript(xtermJs));
        if (xtermFit && typeof globalThis.FitAddon?.FitAddon !== "function") loads.push(loadScript(xtermFit));
        if (loads.length) await Promise.all(loads);
        return hasXtermAssets();
      } catch { xtermLoadPromise = null; return false; }
    })());
  };

  const FIT_DEBOUNCE_MS = 60, RESIZE_DEBOUNCE_MS = 80;
  const REPLY_RE = /^(?:\u001b\[[?>=]?[\d;]*[cRnyt$]|\u001b\[[IO]|\u001b\[<[\d;]+[Mm]|\u001b\[M[\s\S]{3}|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001bP[^\u001b]*\u001b\\|\u001b\[\?[\d;]*\$y)+$/;
  const scheduleFrame = (fn) => (typeof requestAnimationFrame === "function" ? requestAnimationFrame(fn) : (queueMicrotask(fn), 1));

  window.createCardTerminals = (send, options) => {
    const cards = new Map();
    let cachedTheme, cachedFontFamily, cachedOptions;
    const termOptions = (style) => {
      const num = (name, def, min, max) => { const n = parseFloat(style.getPropertyValue(name)); return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : def; };
      const cursor = style.getPropertyValue("--term-cursor").trim();
      return { fontSize: num("--term-font-size", 12, 6, 48), lineHeight: num("--term-line-height", 1, 1, 3), scrollback: Math.round(num("--term-scrollback", 1000, 0, 200000)), cursorStyle: ["block", "underline", "bar"].includes(cursor) ? cursor : "block" };
    };
    const readTheme = () => {
      if (!cachedTheme) {
        const style = getComputedStyle(document.body);
        cachedTheme = terminalTheme(style);
        cachedFontFamily = style.getPropertyValue("--term-font-family").trim() || style.getPropertyValue("--vscode-editor-font-family").trim() || "monospace";
        cachedOptions = termOptions(style);
      }
      return { theme: cachedTheme, fontFamily: cachedFontFamily, options: cachedOptions };
    };
    const isActive = (card) => card.generation != null && card.state === "running" && !card.replaying;
    const syncBlink = (card) => { if (card.term) { const b = !!card.focused && isActive(card) && !document.hidden; if (card.term.options.cursorBlink !== b) card.term.options.cursorBlink = b; } };
    try {
      new MutationObserver(() => {
        cachedTheme = cachedFontFamily = cachedOptions = undefined;
        if (!cards.size) return;
        const { theme, fontFamily, options } = readTheme();
        for (const card of cards.values()) {
          if (!card.term) continue;
          card.term.options.theme = theme;
          let resized = false;
          for (const [k, v] of [["fontFamily", fontFamily], ...Object.entries(options)]) {
            if (card.term.options[k] !== v) { card.term.options[k] = v; if (k !== "cursorStyle" && k !== "scrollback") resized = true; }
          }
          if (resized) fit(card, true);
        }
      }).observe(document.body, { attributes: true, attributeFilter: ["class", "style"] });
    } catch {}
    try { document.addEventListener("visibilitychange", () => { for (const card of cards.values()) syncBlink(card); }); } catch {}

    const sendSize = (id, card) => {
      clearTimeout(card.resizeTimer); card.resizeTimer = undefined;
      if (card.open && isActive(card) && card.term.cols >= 2 && card.term.cols <= 500 && card.term.rows >= 2 && card.term.rows <= 500) {
        if (card.lastSentGen === card.generation && card.lastSentCols === card.term.cols && card.lastSentRows === card.term.rows) return;
        card.lastSentGen = card.generation; card.lastSentCols = card.term.cols; card.lastSentRows = card.term.rows;
        send("terminalResize", { id, generation: card.generation, cols: card.term.cols, rows: card.term.rows });
      }
    };
    const scheduleSendSize = (id, card) => { clearTimeout(card.resizeTimer); card.resizeTimer = setTimeout(() => { card.resizeTimer = undefined; if (!card.disposed && card.term) sendSize(id, card); }, RESIZE_DEBOUNCE_MS); };
    const fit = (card, force = false) => {
      if (card.disposed || !card.open || !card.node.isConnected || !card.fit) return;
      const w = card.screen.clientWidth, h = card.screen.clientHeight;
      if (!w || !h || (!force && card.lastWidth === w && card.lastHeight === h)) return;
      card.lastWidth = w; card.lastHeight = h; card.fit.fit();
    };
    const clearPendingWrite = (card) => {
      if (card.writeRaf !== undefined && typeof cancelAnimationFrame === "function") cancelAnimationFrame(card.writeRaf);
      card.writeRaf = undefined; card.writeBuf.length = 0;
    };
    const queueWrite = (card, data) => {
      card.writeBuf.push(data);
      if (card.writeRaf === undefined) card.writeRaf = scheduleFrame(() => {
        card.writeRaf = undefined;
        if (card.disposed || !card.term || !card.writeBuf.length) return;
        const chunk = card.writeBuf.length === 1 ? card.writeBuf[0] : card.writeBuf.join("");
        card.writeBuf.length = 0; card.term.write(chunk);
      });
    };
    const mount = (card) => {
      if (card.disposed || !card.node.isConnected || !card.term || !card.screen.clientWidth || !card.screen.clientHeight) return;
      if (!card.open) {
        const create = document.createElement;
        try {
          document.createElement = function (name, options) {
            const element = create.call(this, name, options);
            if (name.toLowerCase() === "style" && nonce) element.nonce = nonce;
            return element;
          };
          card.term.open(card.screen);
        } catch (error) { card.status.textContent = `Terminal could not open: ${error instanceof Error ? error.message : String(error)}`; return; }
        finally { document.createElement = create; }
        card.open = true; fit(card, true);
        if (card.wantFocus) { card.wantFocus = false; card.term.focus(); }
        send("terminalAttach", { id: card.id });
      } else { fit(card); if (card.wantFocus) { card.wantFocus = false; card.term.focus(); } }
    };
    const scheduleMount = (card) => { if (!card.disposed && card.rafId === undefined) card.rafId = scheduleFrame(() => { card.rafId = undefined; mount(card); }); };
    const scheduleFit = (card) => {
      if (card.disposed) return;
      if (!card.open) { scheduleMount(card); return; }
      clearTimeout(card.fitTimer); card.fitTimer = setTimeout(() => { card.fitTimer = undefined; fit(card); }, FIT_DEBOUNCE_MS);
    };
    const initTerm = (card) => {
      if (card.disposed || card.term || !hasXtermAssets()) return;
      const { theme, fontFamily, options } = readTheme();
      card.term = new globalThis.Terminal({ documentOverride: terminalDocument, cursorBlink: false, ...options, fontFamily, theme, disableStdin: true });
      card.fit = new globalThis.FitAddon.FitAddon(); card.term.loadAddon(card.fit);
      let userAt = 0;
      card.term.onKey(() => { userAt = Date.now(); });
      card.screen.addEventListener("paste", () => { userAt = Date.now(); }, true);
      card.screen.addEventListener("focusin", () => { card.focused = true; syncBlink(card); });
      card.screen.addEventListener("focusout", () => { card.focused = false; syncBlink(card); });
      card.term.onData((data) => { if (!card.disposed && isActive(card)) send("terminalInput", { id: card.id, generation: card.generation, data, user: Date.now() - userAt < 500 || !REPLY_RE.test(data) }); });
      card.term.onResize(() => { if (!card.disposed) scheduleSendSize(card.id, card); });
      const copySelection = () => { card.copyTimer = undefined; if (!card.disposed && card.term?.hasSelection()) send("copyText", { text: card.term.getSelection() }); };
      card.term.onSelectionChange(() => { clearTimeout(card.copyTimer); if (!card.disposed) card.copyTimer = setTimeout(copySelection, 200); });
      card.term.attachCustomKeyEventHandler((e) => {
        if (e.type !== "keydown" || !(e.ctrlKey || e.metaKey) || e.altKey) return true;
        const key = e.key.toLowerCase();
        if (key === "v") return false;
        if (key === "c" && !card.disposed && card.term?.hasSelection()) { clearTimeout(card.copyTimer); copySelection(); card.term.clearSelection(); return false; }
        return true;
      });
      if (typeof ResizeObserver === "function") { card.observer = new ResizeObserver(() => scheduleFit(card)); card.observer.observe(card.screen); }
      if (card.status.textContent === "Loading terminal…") card.status.textContent = "Connecting…";
      scheduleMount(card);
    };
    const make = (task) => {
      const node = Object.assign(document.createElement("section"), { className: "card-terminal" });
      node.dataset.terminalTask = task.id; node.setAttribute("aria-label", `${task.title} terminal`);
      const header = Object.assign(document.createElement("div"), { className: "card-terminal-header" });
      const status = Object.assign(document.createElement("span"), { className: "muted", textContent: "Connecting…" });
      header.append(Object.assign(document.createElement("span"), { textContent: "Terminal" }), status);
      const screen = Object.assign(document.createElement("div"), { className: "card-terminal-screen" });
      node.append(header, screen);
      const card = { id: task.id, node, screen, status, generation: undefined, state: "connecting", open: false, focused: false, copyTimer: undefined, fitTimer: undefined, resizeTimer: undefined, rafId: undefined, writeRaf: undefined, writeBuf: [], lastWidth: 0, lastHeight: 0, lastSentGen: undefined, lastSentCols: 0, lastSentRows: 0, replaySeq: 0, disposed: false };
      if (hasXtermAssets()) initTerm(card);
      else if (document.body?.dataset?.xtermJs) {
        status.textContent = "Loading terminal…";
        ensureXtermAssets().then((ok) => { if (!card.disposed) { if (ok) initTerm(card); else card.status.textContent = "Terminal assets unavailable"; } });
      } else status.textContent = "Terminal assets unavailable";
      return card;
    };
    return {
      view(task) {
        let card = cards.get(task.id);
        if (!card) { card = make(task); cards.set(task.id, card); } else { cards.delete(task.id); cards.set(task.id, card); }
        const wantLabel = `${task.title} terminal`;
        if (card.node.getAttribute("aria-label") !== wantLabel) card.node.setAttribute("aria-label", wantLabel);
        card.resumable = !!task.cardTerminalStarted;
        if (card.open && card.retry) { card.retry = false; send("terminalAttach", { id: task.id }); }
        scheduleMount(card);
        return card.node;
      },
      message(message) {
        if (message?.type === "terminalFocus") {
          const c = cards.get(message.id);
          if (!c || options?.shouldBlockAutoFocus?.(message)) return true;
          c.node.scrollIntoView({ block: "nearest" });
          if (message.focus) { if (c.term && c.open) c.term.focus(); else c.wantFocus = true; }
          return true;
        }
        if (message?.type !== "terminalData" && message?.type !== "terminalState") return false;
        const card = cards.get(message.id);
        if (!card?.term || message.retired) return true;
        if (message.type === "terminalData") { if (message.generation === card.generation && typeof message.data === "string") queueWrite(card, message.data); return true; }
        if (message.generation !== card.generation) {
          clearPendingWrite(card); card.term.reset(); card.generation = message.generation; card.replaying = false; card.replaySeq++; card.lastSentGen = undefined;
        }
        card.state = message.state; card.retry = message.state === "unavailable" && typeof message.error === "string";
        const ended = card.resumable ? "Ended with the last window. Press Resume to continue in a new terminal." : "Start the task to open its terminal";
        card.status.textContent = message.state === "running" ? "Live" : message.state === "exited" ? "Exited" : message.state === "unavailable" ? (typeof message.error === "string" ? message.error : ended) : String(message.state || "Connecting…");
        const finishState = () => { card.term.options.disableStdin = !isActive(card); syncBlink(card); if (isActive(card)) { fit(card); sendSize(message.id, card); } };
        if (typeof message.snapshot === "string") {
          clearPendingWrite(card);
          const generation = card.generation, seq = ++card.replaySeq;
          card.replaying = true; card.term.options.disableStdin = true; syncBlink(card); card.term.reset();
          card.term.write(message.snapshot, () => { if (!card.disposed && card.term && seq === card.replaySeq && generation === card.generation) { card.replaying = false; finishState(); } });
        } else finishState();
        return true;
      },
      focus(id) { const card = cards.get(id); if (card) { if (card.term && card.open) card.term.focus(); else card.wantFocus = true; } },
      retryPending(visibleIds) { for (const [id, card] of cards) if (card.open && card.retry && (!visibleIds || visibleIds.has(id))) { card.retry = false; send("terminalAttach", { id }); } },
      prune(tasks, visibleIds) {
        if (!cards.size) return;
        const eligibleIds = new Set(tasks.filter((t) => { const acp = t.provider === "grok" || t.provider === "antigravity"; return !!t.worktree && (acp || !!t.cardTerminal) && !(acp && !!t.providerPanel && !t.cardTerminalStarted) && !t.cliEditorTab && !t.vscodeTerminal; }).map((t) => t.id));
        const disposeCard = (id, card) => {
          card.disposed = true;
          if (card.rafId !== undefined && typeof cancelAnimationFrame === "function") cancelAnimationFrame(card.rafId);
          card.rafId = undefined; clearPendingWrite(card);
          clearTimeout(card.copyTimer); clearTimeout(card.fitTimer); clearTimeout(card.resizeTimer);
          card.copyTimer = card.fitTimer = card.resizeTimer = undefined;
          card.observer?.disconnect(); card.term?.dispose(); card.term = undefined; cards.delete(id);
        };
        const detached = [];
        for (const [id, card] of [...cards]) { if (!eligibleIds.has(id)) disposeCard(id, card); else if (visibleIds && !visibleIds.has(id)) detached.push([id, card]); }
        for (let i = 0; i < detached.length - 4; i++) disposeCard(detached[i][0], detached[i][1]);
      },
    };
  };
})();
