import * as vscode from "vscode";

/**
 * F142 copy on select (the user, 1 December 2026). A webview posts { type: "copyText", text } when something is selected in it
 * (media/copy-select.js, and the card terminal's selection in media/card-terminal.js); the text goes to the clipboard here, and the
 * status bar says so for two seconds.
 */
export function copyText(text: unknown): void {
  if (typeof text !== "string" || !text || text.length > 1_000_000) return;
  void vscode.env.clipboard.writeText(text).then(
    () => vscode.window.setStatusBarMessage(`Entomatical: copied ${text.length} character${text.length === 1 ? "" : "s"}`, 2000),
    () => undefined);
}
