// Copy on select (F142, the user, 1 December 2026: "any time I select something inside of the UI, it needs to be copied to the clipboard
// automatically"). Shared by the board and the helper tab. Text selected with the mouse (drag, double- or triple-click) or the keyboard
// goes to the clipboard as the gesture ends, through the extension host (post -> vscode.env.clipboard), so it does not depend on the
// webview's own clipboard permission. An editable box is left out: selecting text there to paste over it must not overwrite what is on
// the clipboard; Ctrl+C still copies from it. A read-only box is copied like any other text. The card terminal (xterm) has no DOM
// selection: card-terminal.js copies its selection itself.
//
// Both pages redraw under the pointer (the board on each host state, the helper tab every 150 ms while a run streams), which used to wipe
// a selection while it was being made. holding() tells a page to skip a redraw: while a button is down, and for HOLD_MS after a selection
// is made while it stays. When the hold ends (the selection is cleared, or HOLD_MS passes), release() is called so the page draws what it
// skipped. Each page calls createCopyOnSelect once; acquireVsCodeApi can be called only once per webview, so the page passes its post.
(() => {
  const HOLD_MS = 2_000; // the user, 2 December 2026: two seconds at most
  const MAX = 1_000_000; // characters; the host refuses more as well
  window.createCopyOnSelect = (post, release) => {
    let down = false, since = 0, held = false, timer;
    const editable = (n) => !!n?.matches?.("textarea:not([readonly]), input:not([readonly]):not([type=button]):not([type=checkbox]):not([type=radio]), [contenteditable]:not([contenteditable=false])");
    /** The page's selected text outside editable boxes and the card terminals, or "". */
    const selected = () => {
      if (editable(document.activeElement)) return "";
      const s = document.getSelection();
      if (!s || s.isCollapsed || !s.rangeCount) return "";
      const at = s.anchorNode?.nodeType === 1 ? s.anchorNode : s.anchorNode?.parentElement;
      if (at?.closest?.(".xterm")) return "";
      return s.toString();
    };
    const readOnlyBox = () => { const a = document.activeElement; return a?.matches?.("textarea[readonly], input[readonly]") ? a.value.slice(a.selectionStart, a.selectionEnd) : ""; };
    const letGo = () => {
      clearTimeout(timer);
      if (!held || down) return;
      held = false;
      release?.();
    };
    const copy = () => {
      const text = readOnlyBox() || selected();
      if (!text) return;
      since = Date.now(); held = true;
      clearTimeout(timer); timer = setTimeout(letGo, HOLD_MS);
      post(text.length > MAX ? text.slice(0, MAX) : text);
    };
    // Capture, so a control that stops its event still lets the copy happen. setTimeout: the selection settles after the event.
    const cancelPointer = () => { if (down) { down = false; letGo(); } };
    window.addEventListener("pointerdown", (e) => { if (e.button === 0) { down = true; held = true; } }, true);
    window.addEventListener("pointerup", (e) => { if (e.button !== 0) return; down = false; setTimeout(() => { copy(); if (!selected() && !readOnlyBox()) letGo(); }, 0); }, true);
    window.addEventListener("pointercancel", cancelPointer, true);
    window.addEventListener("dragstart", cancelPointer, true);
    window.addEventListener("dragend", cancelPointer, true);
    window.addEventListener("blur", cancelPointer);
    // Shift with an arrow, Home, End or Page keys, and Ctrl+A: copied when the key is let go.
    window.addEventListener("keyup", (e) => {
      if (e.shiftKey || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a")) setTimeout(copy, 0);
    }, true);
    document.addEventListener("selectionchange", () => { if (!down && held && !selected() && !readOnlyBox()) letGo(); });
    return {
      /** True while a redraw would wipe a selection being made or just made. */
      holding: () => down || (held && Date.now() - since < HOLD_MS && !!(selected() || readOnlyBox())),
      /** For the card terminals: text selected in xterm. */
      copy: (text) => { if (typeof text === "string" && text) post(text.length > MAX ? text.slice(0, MAX) : text); },
    };
  };
})();
