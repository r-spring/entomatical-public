// Windows folder-handle inspection via tools/folder-holders.ps1; Linux uses linux-holders.ts.
import { execFile } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { programPath } from "./program";
import { tryOr } from "./util";

export interface Holder {
  pid: number;
  parent: number;
  name: string;
  image: string;
  parentImage: string;
  command: string;
  created: string;
  window: boolean;
  runs: boolean;
  paths: string[];
  watching?: boolean;
}

export interface HolderScan {
  holders: Holder[];
  ancestors: number[];
  ended: number[];
  failed: { pid: number; why: string }[];
  unreadable: number;
  skipped?: number;
}

const none = (): HolderScan => ({ holders: [], ancestors: [], ended: [], failed: [], unreadable: 0, skipped: 0 });
const free = (folder: string) => tryOr(() => { fs.renameSync(folder, folder); return true; }, false);
const SCRIPT = path.join(__dirname, "..", "tools", "folder-holders.ps1");
const BOOT = Buffer.from("& ([scriptblock]::Create([IO.File]::ReadAllText($env:ENTOMATICAL_HOLDERS_SCRIPT)))", "utf16le").toString("base64");

export async function scanHolders(folder: string, end: readonly Holder[] = [], temp?: string, force = false): Promise<HolderScan> {
  if (process.platform !== "win32") return none();
  const real = tryOr(() => fs.lstatSync(folder).isDirectory(), false);
  if (!end.length && (!real || (!force && free(folder)))) return none();
  const env = { ...process.env, ENTOMATICAL_HOLDERS_SCRIPT: SCRIPT, ENTOMATICAL_HOLDERS_FOLDER: folder, ENTOMATICAL_HOLDERS_SELF: String(process.pid),
    ENTOMATICAL_HOLDERS_END: end.map((h) => `${h.pid}:${h.created}`).join(" "), ...(temp ? { TEMP: temp, TMP: temp } : {}) };
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err?: Error, value?: HolderScan) => {
      if (settled) return;
      settled = true;
      clearTimeout(late);
      if (err) reject(err); else resolve(value!);
    };
    const failed = (why: string) => finish(new Error(`what has ${folder} open could not be read: ${why}`));
    const killTree = (pid?: number) => {
      if (pid) execFile(programPath("taskkill"), ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, () => {});
    };
    const child = execFile(programPath("powershell.exe"), ["-NoProfile", "-NonInteractive", "-EncodedCommand", BOOT],
      { env, encoding: "utf8", maxBuffer: 1 << 24, timeout: 60_000, windowsHide: true }, (err, stdout, stderr) => {
        if (settled) return;
        if (err) {
          if ((err as NodeJS.ErrnoException & { killed?: boolean }).killed) killTree(child.pid);
          return failed(String(stderr).trim().split(/\r?\n/).pop() || err.message);
        }
        try {
          const r = JSON.parse(stdout);
          finish(undefined, {
            holders: (r.holders as (Holder & { count?: number; blocking?: number })[]).map((h) => ({ ...h, pid: Number(h.pid), parent: Number(h.parent), created: String(h.created),
              watching: !h.runs && Number(h.count) > 0 && Number(h.blocking) === 0 })),
            ancestors: r.ancestors.map(Number), ended: r.ended.map(Number), failed: r.failed, unreadable: Number(r.unreadable) || 0, skipped: Number(r.skipped) || 0,
          });
        } catch { failed("PowerShell gave no list"); }
      });
    const late = setTimeout(() => {
      if (settled) return;
      if (child.pid) killTree(child.pid); else tryOr(() => child.kill(), undefined);
      child.stdout?.destroy();
      child.stderr?.destroy();
      failed("PowerShell did not answer within 75 seconds");
    }, 75_000);
    late.unref?.();
  });
}

const GIT_NAME = /^git(\.exe)?$/i;
const CHROME_TYPE = /(^|\s)--type=/;
const NODE_NAME = /^node(\.exe)?$/i;
const SERVER_RULES: [RegExp, RegExp, RegExp, string][] = [
  [/^codex(\.exe)?$/i, /(^|[\s"'\\/])codex(\.(exe|js|cmd))?([\s"']|$)/i, /(^|\s)app-server(\s|$)/, "Codex's server for this window's conversations"],
  [/^grok(\.exe)?$/i, /(^|[\s"'\\/])grok(\.(exe|js|cmd))?([\s"']|$)/i, /(^|\s)agent\s+stdio(\s|$)/, "Grok's shared server"],
  [/^(antigravity|agy)(\.exe)?$/i, /(^|[\s"'\\/])(antigravity|agy)(\.(exe|js|cmd))?([\s"']|$)/i, /(^|\s)(--server|acp)(\s|$)/, "Antigravity's shared server"],
];

export function isSharedServer(h: Holder): string | undefined {
  const nodeWrap = NODE_NAME.test(h.name);
  for (const [bin, cmd, srv, why] of SERVER_RULES) {
    if ((bin.test(h.name) || (nodeWrap && cmd.test(h.command))) && srv.test(h.command)) return why;
  }
  return undefined;
}

export function spared(h: Holder, self: { pid: number; ancestors: readonly number[] }): string | undefined {
  if (h.pid === self.pid || self.ancestors.includes(h.pid)) return "the VS Code window this board runs in";
  if (h.parent === self.pid && GIT_NAME.test(h.name)) return "a git command of the board's own";
  if (h.window) return "an app with a window";
  if (h.image && h.image.toLowerCase() === h.parentImage.toLowerCase() && CHROME_TYPE.test(h.command)) return "part of an app with a window";
  const server = isSharedServer(h);
  if (server && (h.watching || !h.paths.includes("."))) return server;
  return undefined;
}

export const holderName = (h: Pick<Holder, "name" | "pid">) => `${h.name || "a program"} (process ${h.pid})`;

export function endedText(ended: readonly Pick<Holder, "pid" | "name">[]): string {
  const names = ended.slice(0, 6).map(holderName).join(", ");
  return `Ended ${ended.length === 1 ? "the process" : `${ended.length} processes`} that still had its folder open: ${names}${ended.length > 6 ? " …" : ""}.`;
}

export function watchedText(left: readonly Pick<Holder, "pid" | "name">[]): string {
  return `Its folder was not kept for ${left.slice(0, 6).map(holderName).join(", ")}${left.length > 6 ? " …" : ""}, which only ${left.length === 1 ? "watches" : "watch"} a folder in it for changes: a watched folder can still be deleted.`;
}

export function leftText(left: readonly { holder: Holder; why: string }[]): string {
  const names = left.slice(0, 6).map((l) => `${l.holder.name || "a program"} (process ${l.holder.pid}: ${l.why})`).join("; ");
  return `the folder is still open in ${names}${left.length > 6 ? " …" : ""}. Close ${left.length === 1 ? "it" : "them"}.`;
}
