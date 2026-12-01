import * as vscode from "vscode";
import type { CardTerminals } from "./cardTerminal";

/** Display the board-owned PTY in a terminal editor. Its generation identifies this specific launch. */
export function cardTerminalTab(terms: CardTerminals, id: string, generation: string, title: string) {
  const write = new vscode.EventEmitter<string>(), exit = new vscode.EventEmitter<number | void>();
  const subscriptions: vscode.Disposable[] = [write, exit];
  const resize = ({ columns, rows }: vscode.TerminalDimensions) =>
    terms.resize(id, generation, Math.min(500, Math.max(2, columns)), Math.min(500, Math.max(2, rows)));
  const dispose = () => { for (const sub of subscriptions.splice(0)) sub.dispose(); };
  try {
    return vscode.window.createTerminal({
      name: `agy · ${title}`, location: { viewColumn: vscode.ViewColumn.Active }, isTransient: true,
      pty: {
        onDidWrite: write.event, onDidClose: exit.event,
        open(size: vscode.TerminalDimensions | undefined) {
          const snapshot = terms.attach(id);
          if (!snapshot || snapshot.generation !== generation || snapshot.state === "exited") {
            exit.fire(); dispose(); return;
          }
          subscriptions.push(terms.onData(e => {
            if (e.id === id && e.generation === generation) write.fire(e.data);
          }), terms.onState(e => {
            if (e.id === id && e.generation === generation && e.state === "exited") { exit.fire(e.exitCode); dispose(); }
          }));
          write.fire(snapshot.snapshot);
          if (size && snapshot.state === "running") resize(size);
        },
        handleInput: (data: string) => terms.input(id, generation, data),
        setDimensions: resize,
        close() {
          dispose();
          // The board can have already stopped, replaced or retired this generation.
          try { terms.stop(id, generation); } catch { /* no longer this tab's process */ }
        },
      },
    });
  } catch (error) { dispose(); throw error; }
}
