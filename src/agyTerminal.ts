import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { ANTIGRAVITY_AUTH_ENV } from "./acp";

// Only fixed text goes through the shell. Pass the prompt and model flags straight to agy's argv.
// shortcut: "node" is looked up by the user's terminal shell, which Entomatical does not control (audit of 3 December 2026, finding 1).
const launch = [
  `node -e "const fs = require('node:fs'), file = process.env.ENTOMATICAL_AGY_LAUNCH;`,
  `delete process.env.ENTOMATICAL_AGY_LAUNCH;`,
  `const run = JSON.parse(fs.readFileSync(file, 'utf8'));`,
  `for (const key of Object.keys(process.env)) if (run.clear.includes(key.toUpperCase())) delete process.env[key];`,
  `const child = require('node:child_process').spawn(run.file, run.args, { cwd: run.cwd, stdio: 'inherit' });`,
  `child.on('error', error => console.error(error.message));`,
  `child.on('close', code => { fs.rmSync(file, { force: true }); process.exitCode = code ?? 1; });"`,
].join(" ");

export function launchAgyTerminal(o: { name: string; cwd: string; env: Record<string, string>; file: string; args: string[]; notice?: string }): vscode.Terminal {
  const settings = vscode.workspace.getConfiguration("entomatical.antigravity.terminal");
  const shellPath = settings.get<string>("shellPath", "").trim();
  const args = settings.get<string[]>("shellArgs", []);
  const preserveFocus = settings.get<boolean>("preserveFocus", false);
  const clear = [...ANTIGRAVITY_AUTH_ENV, "CODEX_THREAD_ID", "CLAUDE_CODE_SESSION_ID"];
  const file = path.join(o.env.TMPDIR, `agy-${crypto.randomUUID()}.json`);
  fs.writeFileSync(file, JSON.stringify({ file: o.file, args: o.args, cwd: o.cwd, clear }), { mode: 0o600 });
  let term: vscode.Terminal;
  try {
    term = vscode.window.createTerminal({
      name: o.name, cwd: o.cwd, env: { ...o.env, ENTOMATICAL_AGY_LAUNCH: file },
      location: vscode.TerminalLocation.Panel, isTransient: true, iconPath: new vscode.ThemeIcon("robot"),
      ...(shellPath ? { shellPath, shellArgs: args } : {}), ...(o.notice ? { message: o.notice } : {}),
    });
  } catch (error) {
    fs.rmSync(file, { force: true });
    throw error;
  }

  const send = () => {
    clearTimeout(fallback);
    ready.dispose();
    if (term.shellIntegration) term.shellIntegration.executeCommand(launch);
    else term.sendText(launch);
  };
  const ready = vscode.window.onDidChangeTerminalShellIntegration(({ terminal }) => { if (terminal === term) send(); });
  const fallback = setTimeout(send, 2000);
  const finished = (stat: fs.Stats) => { if (stat.nlink === 0) term.dispose(); };
  const closed = vscode.window.onDidCloseTerminal(terminal => {
    if (terminal !== term) return;
    closed.dispose();
    ready.dispose();
    clearTimeout(fallback);
    fs.unwatchFile(file, finished);
    fs.rmSync(file, { force: true });
  });
  fs.watchFile(file, { interval: 500, persistent: false }, finished);
  if (term.shellIntegration) send();
  term.show(preserveFocus);
  return term;
}
