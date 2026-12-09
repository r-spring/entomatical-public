// Finish ends what still has a card's folder open, and names what it does not end (28 November 2026: "find every process
// that is locked in on that folder and kill it and confirm that it's killed").
//
// On Windows a folder cannot be renamed or deleted while a process has it as its working folder, has anything inside it open, or
// runs a program stored in it. 28 November 2026, card eb6f12: seven Finishes over 21 minutes each ended with "something the board
// has no record of still has the folder open". The helpers a session starts (MCP servers, shells, a test run) name the folder
// nowhere on their command line: they have it as their working folder and nothing else, so the process list cannot find them.
// tools/folder-holders.ps1 reads the system's handles instead, which finds every process of the user's that has the folder open.
//
// Linux can unlink a live working directory. Normal Finish releases its verified cwd holders in linux-holders.ts.
import { execFile } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { programPath } from "./program";

/** One process that has the folder open. */
export interface Holder {
  pid: number;
  parent: number;
  /** Its program's file name: "node.exe". */
  name: string;
  /** Its program's full path, and its parent's ("" when it cannot be read, or when the parent has gone). */
  image: string;
  parentImage: string;
  command: string;
  /** When it started, as Windows counts it. With the pid it names one process, whatever that pid goes to later. */
  created: string;
  /** It owns a visible window: an app someone is using. */
  window: boolean;
  /** Its program is stored in the folder. */
  runs: boolean;
  /** Up to five things it has open there, relative to the folder; "." is the folder itself, as a working folder is. */
  paths: string[];
  /**
   * All it has open there are folders it only watches for changes: each is open with delete shared, and Windows deletes a folder
   * under such a handle, though it will not rename one (Board.worktreeHeld). Card 6b0ece, 4 December 2026: Codex's server watches
   * .agents\skills of each conversation it has loaded, and Finish kept the merged card's worktree for it.
   */
  watching?: boolean;
}

export interface HolderScan {
  /** What has the folder open now: after the processes asked for were ended, when any were. */
  holders: Holder[];
  /** The parents of this process (the extension host), nearest first. */
  ancestors: number[];
  /** Asked to end, and confirmed gone. */
  ended: number[];
  /** Asked to end, and still there. */
  failed: { pid: number; why: string }[];
  /** Processes whose open files could not be read: the system's and other users'. */
  unreadable: number;
  /** Handle entries skipped after hitting the blocked-handle guard. */
  skipped?: number;
}

const none = (): HolderScan => ({ holders: [], ancestors: [], ended: [], failed: [], unreadable: 0, skipped: 0 });

/** A folder nothing has open can be renamed to its own name, which moves nothing (Board.worktreeHeld). */
function free(folder: string): boolean {
  try { fs.renameSync(folder, folder); return true; } catch { return false; }
}

const SCRIPT = path.join(__dirname, "..", "tools", "folder-holders.ps1");
// The script is read and run as text: no execution policy applies to it, and no path is quoted on a command line (they are in the environment).
const BOOT = Buffer.from("& ([scriptblock]::Create([IO.File]::ReadAllText($env:ENTOMATICAL_HOLDERS_SCRIPT)))", "utf16le").toString("base64");

/**
 * What has the folder open, after ending the processes in `end` (taken from an earlier scan) and waiting for them to be gone. A folder
 * that is a link is never read: what is open behind it belongs to wherever it leads. force: read the handles even when the folder
 * can be renamed (a delete that failed all the same). temp: the folder the script's compiler may write to for a moment.
 */
export async function scanHolders(folder: string, end: readonly Holder[] = [], temp?: string, force = false): Promise<HolderScan> {
  if (process.platform !== "win32") return none();
  let real = false;
  try { real = fs.lstatSync(folder).isDirectory(); } catch { /* gone */ }
  if (!end.length && (!real || (!force && free(folder)))) return none();
  const env = { ...process.env, ENTOMATICAL_HOLDERS_SCRIPT: SCRIPT, ENTOMATICAL_HOLDERS_FOLDER: folder, ENTOMATICAL_HOLDERS_SELF: String(process.pid),
    ENTOMATICAL_HOLDERS_END: end.map((h) => `${h.pid}:${h.created}`).join(" "), ...(temp ? { TEMP: temp, TMP: temp } : {}) };
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err?: Error, value?: HolderScan) => {
      if (settled) return;
      settled = true;
      clearTimeout(late);
      if (err) reject(err);
      else resolve(value!);
    };
    const failed = (why: string) => finish(new Error(`what has ${folder} open could not be read: ${why}`));
    const child = execFile(programPath("powershell.exe"), ["-NoProfile", "-NonInteractive", "-EncodedCommand", BOOT],
      { env, encoding: "utf8", maxBuffer: 1 << 24, timeout: 60_000, windowsHide: true }, (err, stdout, stderr) => {
        if (settled) return;
        if (err) {
          if ((err as NodeJS.ErrnoException & { killed?: boolean }).killed && child.pid) {
            execFile(programPath("taskkill"), ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }, () => {});
          }
          return failed(String(stderr).trim().split(/\r?\n/).pop() || err.message);
        }
        try {
          const r = JSON.parse(stdout);
          finish(undefined, { holders: (r.holders as (Holder & { count?: number; blocking?: number })[]).map((h) => ({ ...h, pid: Number(h.pid), parent: Number(h.parent), created: String(h.created),
              watching: !h.runs && Number(h.count) > 0 && Number(h.blocking) === 0 })),
            ancestors: r.ancestors.map(Number), ended: r.ended.map(Number), failed: r.failed, unreadable: Number(r.unreadable) || 0, skipped: Number(r.skipped) || 0 });
        } catch { failed("PowerShell gave no list"); }
      });
    // The process is ended at 60 s; should its output never close all the same, kill its full tree and still answer Finish.
    const late = setTimeout(() => {
      if (settled) return;
      if (child.pid) {
        execFile(programPath("taskkill"), ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }, () => {});
      } else {
        try { child.kill(); } catch { /* already gone */ }
      }
      child.stdout?.destroy();
      child.stderr?.destroy();
      failed("PowerShell did not answer within 75 seconds");
    }, 75_000);
    late.unref?.();
  });
}

/**
 * Why Finish never ends a holder, as the message names it, or undefined when it ends it. Never ended: the VS Code window the board
 * runs in and what started it; an app with a window (File Explorer, an editor, an image viewer), which may hold work nobody saved;
 * a part of such an app (a browser's or an editor's own process: started by the same program, with Chromium's --type); and Codex's
 * server for the window's conversations, unless the folder is its working folder, which makes it the card's own. A git command the
 * board itself runs there (it reads each card's folder every few seconds) is left to end by itself: ended, it could leave a lock.
 * One of these that only watches folders there (Holder.watching) does not keep the folder: Finish deletes it under them.
 */
const GIT_NAME = /^git(\.exe)?$/i;
const CHROME_TYPE = /(^|\s)--type=/;
const CODEX_NAME = /^codex(\.exe)?$/i;
const APP_SERVER_CMD = /(^|\s)app-server(\s|$)/;
const GROK_NAME = /^grok(\.exe)?$/i;
const GROK_SERVER_CMD = /(^|\s)agent\s+stdio(\s|$)/;
const ANTIGRAVITY_NAME = /^(antigravity|agy)(\.exe)?$/i;
const ANTIGRAVITY_SERVER_CMD = /(^|\s)(--server|acp)(\s|$)/;

const NODE_NAME = /^node(\.exe)?$/i;
const CODEX_CMD = /(^|[\s"'\\/])codex(\.(exe|js|cmd))?([\s"']|$)/i;
const GROK_CMD = /(^|[\s"'\\/])grok(\.(exe|js|cmd))?([\s"']|$)/i;
const ANTIGRAVITY_CMD = /(^|[\s"'\\/])(antigravity|agy)(\.(exe|js|cmd))?([\s"']|$)/i;

export function spared(h: Holder, self: { pid: number; ancestors: readonly number[] }): string | undefined {
  if (h.pid === self.pid || self.ancestors.includes(h.pid)) return "the VS Code window this board runs in";
  if (h.parent === self.pid && GIT_NAME.test(h.name)) return "a git command of the board's own";
  if (h.window) return "an app with a window";
  if (h.image && h.image.toLowerCase() === h.parentImage.toLowerCase() && CHROME_TYPE.test(h.command)) return "part of an app with a window";
  const nodeWrap = NODE_NAME.test(h.name);
  if ((CODEX_NAME.test(h.name) || (nodeWrap && CODEX_CMD.test(h.command))) && APP_SERVER_CMD.test(h.command) && (h.watching || !h.paths.includes("."))) return "Codex's server for this window's conversations";
  if ((GROK_NAME.test(h.name) || (nodeWrap && GROK_CMD.test(h.command))) && GROK_SERVER_CMD.test(h.command) && (h.watching || !h.paths.includes("."))) return "Grok's shared server";
  if ((ANTIGRAVITY_NAME.test(h.name) || (nodeWrap && ANTIGRAVITY_CMD.test(h.command))) && ANTIGRAVITY_SERVER_CMD.test(h.command) && (h.watching || !h.paths.includes("."))) return "Antigravity's shared server";
  return undefined;
}

/** "node.exe (process 1234)" */
export const holderName = (h: Pick<Holder, "name" | "pid">) => `${h.name || "a program"} (process ${h.pid})`;

/** For Finish's "Already done" and the card's timeline: "Ended 2 processes that still had its folder open: node.exe (process 12), python.exe (process 34)." */
export function endedText(ended: readonly Pick<Holder, "pid" | "name">[]): string {
  const names = ended.slice(0, 6).map(holderName).join(", ");
  return `Ended ${ended.length === 1 ? "the process" : `${ended.length} processes`} that still had its folder open: ${names}${ended.length > 6 ? " …" : ""}.`;
}

/** For the card's timeline, when its folder is not kept for a program Finish does not end that only watches a folder in it. */
export function watchedText(left: readonly Pick<Holder, "pid" | "name">[]): string {
  return `Its folder was not kept for ${left.slice(0, 6).map(holderName).join(", ")}${left.length > 6 ? " …" : ""}, which only ${left.length === 1 ? "watches" : "watch"} a folder in it for changes: a watched folder can still be deleted.`;
}

/** What is left with the folder open, and why each is: "the folder is still open in explorer.exe (process 12: an app with a window, which Finish does not end). Close it." */
export function leftText(left: readonly { holder: Holder; why: string }[]): string {
  const names = left.slice(0, 6).map((l) => `${l.holder.name || "a program"} (process ${l.holder.pid}: ${l.why})`).join("; ");
  return `the folder is still open in ${names}${left.length > 6 ? " …" : ""}. Close ${left.length === 1 ? "it" : "them"}.`;
}
