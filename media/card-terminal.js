// An interactive terminal belongs to a card, not to a particular render of that card.
// Keep its xterm instance and scrollback when the board redraws around it.
(() => {
  const nonce = document.currentScript?.nonce || "";
  // xterm creates style elements for cell sizing and colors. Give those elements the same
  // CSP nonce as the trusted script; do not relax style-src for arbitrary inline styles.
  // Cache bound methods so xterm's DOM renderer hot path does not allocate a closure per call.
  const boundDocMethods = new Map();
  const createElementWithNonce = (name, options) => {
    const element = document.createElement(name, options);
    if (name.toLowerCase() === "style" && nonce) element.nonce = nonce;
    return element;
  };
  const terminalDocument = new Proxy(document, {
    get(target, key) {
      if (key === "createElement") return createElementWithNonce;
      const value = Reflect.get(target, key, target);
      if (typeof value !== "function") return value;
      let bound = boundDocMethods.get(key);
      if (!bound) {
        bound = value.bind(target);
        boundDocMethods.set(key, bound);
      }
      return bound;
    },
  });

  // the user, 15 November 2026: the card's terminal uses the colour theme of VS Code's own terminal, the 16 ANSI colours included.
  // A colour the theme leaves empty keeps xterm's default.
  const ANSI = ["Black", "Red", "Green", "Yellow", "Blue", "Magenta", "Cyan", "White"];
  const terminalTheme = (style) => {
    const get = (...names) => { for (const n of names) { const v = style.getPropertyValue(n).trim(); if (v) return v; } return undefined; };
    const theme = {
      background: get("--vscode-terminal-background", "--vscode-panel-background", "--vscode-editor-background"),
      foreground: get("--vscode-terminal-foreground", "--vscode-editor-foreground"),
      cursor: get("--vscode-terminalCursor-foreground", "--vscode-terminal-foreground", "--vscode-editor-foreground"),
      selectionBackground: get("--vscode-terminal-selectionBackground", "--vscode-editor-selectionBackground"),
    };
    for (const c of ANSI) {
      theme[c.toLowerCase()] = get(`--vscode-terminal-ansi${c}`);
      theme[`bright${c}`] = get(`--vscode-terminal-ansiBright${c}`);
    }
    for (const k of Object.keys(theme)) if (theme[k] === undefined) delete theme[k];
    return theme;
  };
  window.cardTerminalTheme = terminalTheme;

  const hasXtermAssets = () => typeof globalThis.Terminal === "function" && typeof globalThis.FitAddon?.FitAddon === "function";
  let xtermLoadPromise = null;
  const loadScript = (src) => new Promise((resolve, reject) => {
    const s = document.createElement("script");
    const scriptNonce = document.body?.dataset?.nonce || nonce;
    if (scriptNonce) s.nonce = scriptNonce;
    s.src = src;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error(`Failed to load ${src}`));
    (document.head || document.body || document.documentElement).append(s);
  });
  const ensureXtermAssets = () => {
    if (hasXtermAssets()) return Promise.resolve(true);
    if (xtermLoadPromise) return xtermLoadPromise;
    const ds = document.body?.dataset;
    const xtermJs = ds?.xtermJs;
    const xtermFit = ds?.xtermFit;
    const xtermCss = ds?.xtermCss;
    if (!xtermJs) return Promise.resolve(false);
    xtermLoadPromise = (async () => {
      try {
        if (xtermCss && !document.querySelector(`link[href="${xtermCss}"]`)) {
          const link = document.createElement("link");
          link.rel = "stylesheet";
          link.href = xtermCss;
          (document.head || document.documentElement).append(link);
        }
        if (typeof globalThis.Terminal !== "function") await loadScript(xtermJs);
        if (xtermFit && typeof globalThis.FitAddon?.FitAddon !== "function") await loadScript(xtermFit);
        return hasXtermAssets();
      } catch {
        xtermLoadPromise = null;
        return false;
      }
    })();
    return xtermLoadPromise;
  };

  const FIT_DEBOUNCE_MS = 60;
  const RESIZE_DEBOUNCE_MS = 80;
  const REPLY_RE = /^(?:\u001b\[[?>=]?[\d;]*[cRnyt$]|\u001b\[[IO]|\u001b\[<[\d;]+[Mm]|\u001b\[M[\s\S]{3}|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001bP[^\u001b]*\u001b\\|\u001b\[\?[\d;]*\$y)+$/;

  window.createCardTerminals = (send) => {
    const cards = new Map();
    let cachedTheme, cachedFontFamily, cachedOptions;
    // F178: entomatical.cardTerminal.* reach the page as --term-* properties on body (media/board/ui.js applyAppearance).
    const termOptions = (style) => {
      const num = (name, def, min, max) => {
        const n = parseFloat(style.getPropertyValue(name));
        return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : def;
      };
      const cursor = style.getPropertyValue("--term-cursor").trim();
      return {
        fontSize: num("--term-font-size", 12, 6, 48),
        lineHeight: num("--term-line-height", 1, 1, 3),
        scrollback: Math.round(num("--term-scrollback", 1000, 0, 200000)),
        cursorStyle: ["block", "underline", "bar"].includes(cursor) ? cursor : "block",
      };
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
    const syncBlink = (card) => {
      if (!card.term) return;
      const blink = !!card.focused && isActive(card) && !document.hidden;
      if (card.term.options.cursorBlink !== blink) card.term.options.cursorBlink = blink;
    };
    // VS Code marks a theme change on body's class; every open terminal takes the new colours.
    try {
      new MutationObserver(() => {
        cachedTheme = undefined;
        cachedFontFamily = undefined;
        cachedOptions = undefined;
        if (!cards.size) return;
        const { theme, fontFamily, options } = readTheme();
        for (const card of cards.values()) {
          if (!card.term) continue;
          card.term.options.theme = theme;
          // F178: only a changed option is set, so a colour change does not re-measure the terminal.
          let resized = false;
          for (const [key, value] of [["fontFamily", fontFamily], ...Object.entries(options)]) {
            if (card.term.options[key] === value) continue;
            card.term.options[key] = value;
            if (key !== "cursorStyle" && key !== "scrollback") resized = true;
          }
          if (resized) fit(card, true);
        }
      }).observe(document.body, { attributes: true, attributeFilter: ["class", "style"] });
    } catch { /* no MutationObserver (tests' stand-in): the colours stay as opened */ }
    try {
      document.addEventListener("visibilitychange", () => {
        for (const card of cards.values()) syncBlink(card);
      });
    } catch { /* minimal test DOM */ }
    const sendSize = (id, card) => {
      clearTimeout(card.resizeTimer);
      card.resizeTimer = undefined;
      if (card.open && isActive(card) && card.term.cols >= 2 && card.term.cols <= 500 && card.term.rows >= 2 && card.term.rows <= 500) {
        if (card.lastSentGen === card.generation && card.lastSentCols === card.term.cols && card.lastSentRows === card.term.rows) return;
        card.lastSentGen = card.generation;
        card.lastSentCols = card.term.cols;
        card.lastSentRows = card.term.rows;
        send("terminalResize", { id, generation: card.generation, cols: card.term.cols, rows: card.term.rows });
      }
    };
    const scheduleSendSize = (id, card) => {
      clearTimeout(card.resizeTimer);
      card.resizeTimer = setTimeout(() => {
        card.resizeTimer = undefined;
        if (!card.disposed && card.term) sendSize(id, card);
      }, RESIZE_DEBOUNCE_MS);
    };
    const fit = (card, force = false) => {
      if (card.disposed || !card.open || !card.node.isConnected || !card.fit) return;
      const w = card.screen.clientWidth, h = card.screen.clientHeight;
      if (!w || !h) return;
      if (!force && card.lastWidth === w && card.lastHeight === h) return;
      card.lastWidth = w;
      card.lastHeight = h;
      card.fit.fit();
    };
    const clearPendingWrite = (card) => {
      if (card.writeRaf !== undefined) {
        if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(card.writeRaf);
        card.writeRaf = undefined;
      }
      card.writeBuf.length = 0;
    };
    const flushWrite = (card) => {
      card.writeRaf = undefined;
      if (card.disposed || !card.term || !card.writeBuf.length) return;
      const chunk = card.writeBuf.length === 1 ? card.writeBuf[0] : card.writeBuf.join("");
      card.writeBuf.length = 0;
      card.term.write(chunk);
    };
    const queueWrite = (card, data) => {
      card.writeBuf.push(data);
      if (card.writeRaf !== undefined) return;
      if (typeof requestAnimationFrame === "function") {
        card.writeRaf = requestAnimationFrame(() => flushWrite(card));
      } else {
        card.writeRaf = 1;
        queueMicrotask(() => flushWrite(card));
      }
    };
    const mount = (card) => {
      if (card.disposed || !card.node.isConnected || !card.term || !card.screen.clientWidth || !card.screen.clientHeight) return;
      if (!card.open) {
        // The scrollbar uses the real ownerDocument rather than documentOverride.
        // Its style is created synchronously during open; restore the native method immediately.
        const create = document.createElement;
        try {
          document.createElement = function(name, options) {
            const element = create.call(this, name, options);
            if (name.toLowerCase() === "style" && nonce) element.nonce = nonce;
            return element;
          };
          card.term.open(card.screen);
        } catch (error) {
          card.status.textContent = `Terminal could not open: ${error instanceof Error ? error.message : String(error)}`;
          return;
        } finally { document.createElement = create; }
        card.open = true;
        fit(card, true);
        send("terminalAttach", { id: card.id });
      } else fit(card);
    };
    const scheduleMount = (card) => {
      if (card.disposed || card.rafId !== undefined) return;
      if (typeof requestAnimationFrame === "function") {
        card.rafId = requestAnimationFrame(() => {
          card.rafId = undefined;
          mount(card);
        });
      } else {
        card.rafId = 1;
        queueMicrotask(() => {
          card.rafId = undefined;
          mount(card);
        });
      }
    };
    const scheduleFit = (card) => {
      if (card.disposed) return;
      if (!card.open) { scheduleMount(card); return; }
      clearTimeout(card.fitTimer);
      card.fitTimer = setTimeout(() => {
        card.fitTimer = undefined;
        fit(card);
      }, FIT_DEBOUNCE_MS);
    };
    const initTerm = (card) => {
      if (card.disposed || card.term || !hasXtermAssets()) return;
      const { theme, fontFamily, options } = readTheme();
      card.term = new globalThis.Terminal({
        documentOverride: terminalDocument,
        cursorBlink: false,
        ...options, // F178: fontSize (12), lineHeight (1), scrollback (1000) and cursorStyle (block) unless set
        fontFamily,
        theme,
        disableStdin: true,
      });
      card.fit = new globalThis.FitAddon.FitAddon();
      card.term.loadAddon(card.fit);
      // F89: the user's input is everything except xterm's own answers to the program's terminal queries (device attributes, cursor and
      // status reports, focus, colour and mode replies) and mouse reports, unless a key or paste just came before them.
      let userAt = 0;
      card.term.onKey(() => { userAt = Date.now(); });
      card.screen.addEventListener("paste", () => { userAt = Date.now(); }, true);
      card.screen.addEventListener("focusin", () => { card.focused = true; syncBlink(card); });
      card.screen.addEventListener("focusout", () => { card.focused = false; syncBlink(card); });
      card.term.onData((data) => { if (!card.disposed && isActive(card)) send("terminalInput", { id: card.id, generation: card.generation, data, user: Date.now() - userAt < 500 || !REPLY_RE.test(data) }); });
      card.term.onResize(() => { if (!card.disposed) scheduleSendSize(card.id, card); });
      // F142 copy on select: the terminal's selection goes to the clipboard once it stops changing (xterm has no DOM selection for
      // copy-select.js to see). Ctrl+C with a selection copies it, as in VS Code's own terminal; without one it still interrupts.
      // Ctrl+V (and Ctrl+Shift+V) is left to the browser, whose paste event xterm takes; xterm alone would send ^V to the program.
      const copySelection = () => {
        card.copyTimer = undefined;
        if (card.disposed || !card.term) return;
        if (card.term.hasSelection()) send("copyText", { text: card.term.getSelection() });
      };
      card.term.onSelectionChange(() => {
        clearTimeout(card.copyTimer);
        if (!card.disposed) card.copyTimer = setTimeout(copySelection, 200);
      });
      card.term.attachCustomKeyEventHandler((e) => {
        if (e.type !== "keydown" || !(e.ctrlKey || e.metaKey) || e.altKey) return true;
        const key = e.key.toLowerCase();
        if (key === "v") return false;
        if (key === "c" && !card.disposed && card.term?.hasSelection()) { clearTimeout(card.copyTimer); copySelection(); card.term.clearSelection(); return false; }
        return true;
      });
      if (typeof ResizeObserver === "function") {
        card.observer = new ResizeObserver(() => scheduleFit(card));
        card.observer.observe(card.screen);
      }
      if (card.status.textContent === "Loading terminal…") card.status.textContent = "Connecting…";
      scheduleMount(card);
    };
    const make = (task) => {
      const node = document.createElement("section");
      node.className = "card-terminal";
      node.dataset.terminalTask = task.id;
      node.setAttribute("aria-label", `${task.title} terminal`);
      const header = document.createElement("div");
      header.className = "card-terminal-header";
      const label = document.createElement("span"); label.textContent = "Terminal";
      const status = document.createElement("span"); status.className = "muted"; status.textContent = "Connecting…";
      header.append(label, status);
      const screen = document.createElement("div"); screen.className = "card-terminal-screen";
      node.append(header, screen);
      const card = {
        id: task.id, node, screen, status, generation: undefined, state: "connecting", open: false, focused: false,
        copyTimer: undefined, fitTimer: undefined, resizeTimer: undefined, rafId: undefined,
        writeRaf: undefined, writeBuf: [],
        lastWidth: 0, lastHeight: 0, lastSentGen: undefined, lastSentCols: 0, lastSentRows: 0,
        replaySeq: 0, disposed: false,
      };
      if (hasXtermAssets()) {
        initTerm(card);
      } else if (document.body?.dataset?.xtermJs) {
        status.textContent = "Loading terminal…";
        ensureXtermAssets().then((ok) => {
          if (card.disposed) return;
          if (ok) initTerm(card);
          else card.status.textContent = "Terminal assets unavailable";
        });
      } else {
        status.textContent = "Terminal assets unavailable";
      }
      return card;
    };
    return {
      view(task) {
        let card = cards.get(task.id);
        if (!card) { card = make(task); cards.set(task.id, card); }
        const wantLabel = `${task.title} terminal`;
        if (card.node.getAttribute("aria-label") !== wantLabel) card.node.setAttribute("aria-label", wantLabel);
        card.resumable = !!task.cardTerminalStarted;
        // A refused attach (right after a reload this window owns the board only once its takeover tick succeeds) is asked
        // again on the next render, which every board change and the 15 s usage post bring.
        if (card.open && card.retry) { card.retry = false; send("terminalAttach", { id: task.id }); }
        // Coalesce mount/fit per card to a single animation frame; ResizeObserver retries if visibility changes later.
        scheduleMount(card);
        return card.node;
      },
      message(message) {
        if (message?.type === "terminalFocus") { const c = cards.get(message.id); c?.node.scrollIntoView({ block: "nearest" }); if (message.focus) c?.term?.focus(); return true; }
        if (message?.type !== "terminalData" && message?.type !== "terminalState") return false;
        const card = cards.get(message.id);
        if (!card?.term || message.retired) return true;
        if (message.type === "terminalData") {
          if (message.generation === card.generation && typeof message.data === "string") queueWrite(card, message.data);
          return true;
        }
        if (message.generation !== card.generation) {
          clearPendingWrite(card);
          card.term.reset();
          card.generation = message.generation;
          card.replaying = false;
          card.replaySeq++;
          card.lastSentGen = undefined;
        }
        card.state = message.state;
        card.retry = message.state === "unavailable" && typeof message.error === "string";
        const ended = card.resumable ? "Ended with the last window. Press Resume to continue in a new terminal." : "Start the task to open its terminal";
        card.status.textContent = message.state === "running" ? "Live" : message.state === "exited" ? "Exited" : message.state === "unavailable" ? (typeof message.error === "string" ? message.error : ended) : String(message.state || "Connecting…");
        if (typeof message.snapshot === "string") {
          // Replayed terminal output may contain device queries. Never send generated replies
          // back to the live process a second time or accept keys until replay has finished.
          clearPendingWrite(card);
          const generation = card.generation;
          const seq = ++card.replaySeq;
          card.replaying = true;
          card.term.options.disableStdin = true;
          syncBlink(card);
          card.term.reset();
          card.term.write(message.snapshot, () => {
            if (card.disposed || !card.term || seq !== card.replaySeq || generation !== card.generation) return;
            card.replaying = false;
            card.term.options.disableStdin = !isActive(card);
            syncBlink(card);
            if (isActive(card)) { fit(card); sendSize(message.id, card); }
          });
        } else {
          card.term.options.disableStdin = !isActive(card);
          syncBlink(card);
          if (isActive(card)) { fit(card); sendSize(message.id, card); }
        }
        return true;
      },
      focus(id) { cards.get(id)?.term?.focus(); },
      retryPending(visibleIds) {
        for (const [id, card] of cards) {
          if (card.open && card.retry && (!visibleIds || visibleIds.has(id))) {
            card.retry = false;
            send("terminalAttach", { id });
          }
        }
      },
      prune(tasks, visibleIds) {
        const eligible = (task) => {
          const acp = task.provider === "grok" || task.provider === "antigravity";
          const inPanel = acp && !!task.providerPanel && !task.cardTerminalStarted;
          return !!task.worktree && (acp || !!task.cardTerminal) && !inPanel && !task.cliEditorTab;
        };
        const present = new Set(tasks.filter((task) => eligible(task) && (!visibleIds || visibleIds.has(task.id))).map((task) => task.id));
        for (const [id, card] of cards) {
          if (!present.has(id)) {
            card.disposed = true;
            if (card.rafId !== undefined) { if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(card.rafId); card.rafId = undefined; }
            clearPendingWrite(card);
            clearTimeout(card.copyTimer); card.copyTimer = undefined;
            clearTimeout(card.fitTimer); card.fitTimer = undefined;
            clearTimeout(card.resizeTimer); card.resizeTimer = undefined;
            card.observer?.disconnect();
            card.term?.dispose();
            card.term = undefined;
            cards.delete(id);
          }
        }
      },
    };
  };
})();
