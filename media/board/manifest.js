// The board page's own stylesheets and scripts, in load order, as paths relative to media/. Every page that loads the board takes
// them from here: src/extension.ts builds the webview's tags from this list, and the test pages write their tags from it. What loads
// before the board (xterm, card-terminal.js, usage.js, copy-select.js, plan-graph.js, plan-presets.js, plan-setup.js) and plan-setup.css,
// after the board's styles, stay named where each page names them.
// A classic script in a page (it sets the global ENTOMATICAL_BOARD) and a CommonJS module in Node, as media/usage.js is.
var ENTOMATICAL_BOARD = {
  styles: ["board.css", "board/ui.css", "board/shell.css", "board/form.css", "board/helpers.css", "board/accounts.css", "board/card.css",
    "board/pr.css", "board/metalord.css", "board/chat.css",
    "board/looks/lanes.css", "board/looks/inbox.css", "board/looks/focus.css", "board/looks/table.css",
    "board/appearance.css"],
  scripts: ["board/core.js", "board/ui.js", "board/form.js", "board/accounts.js", "board/drafts.js", "board/helpers.js", "board/compose.js", "board/prompt-editor.js", "board/theme-editor.js", "board/pr.js", "board/card.js",
    "board/card-parts.js", "board/shell.js", "board/arrange.js", "board/metalord.js", "board/chat.js", "board/looks/lanes.js", "board/looks/inbox.js", "board/looks/focus.js", "board/looks/table.js", "board.js"],
};
if (typeof module !== "undefined") module.exports = ENTOMATICAL_BOARD;
