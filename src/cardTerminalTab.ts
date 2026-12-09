import * as vscode from "vscode";
import type { CardTerminals } from "./cardTerminal";

/** The tab's name: the CLI that runs in it, then the card's title. Only a Grok card opens this tab (the "start" case in extension.ts). */
export const cardTabName = (provider: string | undefined, title: string) => `${provider === "grok" ? "Grok" : "agy"} · ${title}`;

const renames = new WeakMap<vscode.Terminal, vscode.EventEmitter<string>>();
/** Renames a tab cardTerminalTab made: the card's title can come after the start (the Title helper), or change (Rename). */
export function renameCardTab(tab: vscode.Terminal, name: string) {
  renames.get(tab)?.fire(name);
}

/** Stream the board-owned PTY into VS Code's Terminal panel. Its generation identifies this specific launch. */
export function cardTerminalTab(terms: CardTerminals, id: string, generation: string, name: string) {
  const write = new vscode.EventEmitter<string>(), exit = new vscode.EventEmitter<number | void>(), rename = new vscode.EventEmitter<string>();
  const subscriptions: vscode.Disposable[] = [write, exit, rename];
  const resize = ({ columns, rows }: vscode.TerminalDimensions) => {
    const c = Math.min(500, Math.max(2, Math.floor(columns)));
    const r = Math.min(500, Math.max(2, Math.floor(rows)));
    if (!Number.isInteger(c) || !Number.isInteger(r)) return;
    try { terms.resize(id, generation, c, r); } catch { /* ended, replaced, or board moved */ }
  };
  const dispose = () => { for (const sub of subscriptions.splice(0)) sub.dispose(); };
  try {
    const tab = vscode.window.createTerminal({
      name, location: vscode.TerminalLocation.Panel, isTransient: true,
      pty: {
        onDidWrite: write.event, onDidClose: exit.event, onDidChangeName: rename.event,
        open(size: vscode.TerminalDimensions | undefined) {
          let snapshot;
          try { snapshot = terms.attach(id); } catch { exit.fire(); dispose(); return; }
          if (!snapshot || snapshot.generation !== generation) {
            exit.fire(); dispose(); return;
          }
          write.fire(snapshot.snapshot);
          if (snapshot.state === "exited") { exit.fire(snapshot.exitCode); dispose(); return; }
          subscriptions.push(terms.onData(e => {
            if (e.id === id && e.generation === generation) write.fire(e.data);
          }), terms.onState(e => {
            if (e.id === id && e.generation === generation && e.state === "exited") { exit.fire(e.exitCode); dispose(); }
          }));
          if (size && snapshot.state === "running") resize(size);
        },
        handleInput(data: string) {
          try { terms.input(id, generation, data); } catch { /* ended, replaced, or input too large */ }
        },
        setDimensions: resize,
        close() {
          dispose();
          // The board can have already stopped, replaced or retired this generation.
          try { terms.stop(id, generation); } catch { /* no longer this tab's process */ }
        },
      },
    });
    renames.set(tab, rename);
    return tab;
  } catch (error) { dispose(); throw error; }
}
