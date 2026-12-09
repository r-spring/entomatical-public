import { execFile } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { promisify } from "util";
import { inside } from "./sessions";

interface LinuxHolder { pid: number; name: string; started: string }

// The comm field is parenthesized and can itself contain spaces and parentheses.
function procStat(text: string) {
  const last = text.lastIndexOf(")"), fields = text.slice(last + 2).split(" ");
  return { name: text.slice(text.indexOf("(") + 1, last), parent: Number(fields[1]), started: fields[19] };
}

/** Remember descendants while Stop still knows their parent. A detached helper can lose both its parent and the card environment. */
export function rememberChildren(pid: number, started: string, children: Map<number, string>): void {
  const pending = [{ pid, started }], seen = new Set<number>();
  const deadline = performance.now() + 200;
  while (pending.length && performance.now() < deadline) {
    const parent = pending.pop()!;
    if (seen.has(parent.pid)) continue;
    seen.add(parent.pid);
    const dir = `/proc/${parent.pid}`;
    try {
      if (procStat(fs.readFileSync(`${dir}/stat`, "utf8")).started !== parent.started) continue;
      const found = [];
      for (const tid of fs.readdirSync(`${dir}/task`)) {
        let kids: string;
        try { kids = fs.readFileSync(`${dir}/task/${tid}/children`, "utf8"); }
        catch { continue; /* the thread exited */ }
        for (const id of kids.trim().split(/\s+/).filter(Boolean)) {
          try {
            const child = procStat(fs.readFileSync(`/proc/${id}/stat`, "utf8"));
            if (child.parent === parent.pid) found.push({ pid: Number(id), started: child.started });
          } catch { /* the child exited */ }
        }
      }
      if (procStat(fs.readFileSync(`${dir}/stat`, "utf8")).started !== parent.started) continue;
      for (const child of found) children.set(child.pid, child.started);
      pending.push(...found);
    } catch { /* An unreadable or exited parent cannot establish ownership. */ }
  }
}

/**
 * Snapshot readable working directories for this effective UID, including processes whose ownership is unknown.
 * Synchronous on purpose: the whole of /proc reads in about 12 ms (1,200 processes on Linux, 29 November 2026), but awaited one by
 * one it yielded to a busy extension host 1,200 times and ran past its 2 s limit during Finish.
 */
const DIGITS_ONLY = /^\d+$/;
const EUID_LINE = /^Uid:\s+\d+\s+(\d+)/m;

export async function linuxCwdHolders(folder: string): Promise<LinuxHolder[]> {
  let root: string;
  try { root = fs.realpathSync(folder); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return []; throw e; }
  const holders: LinuxHolder[] = [], uid = String(process.geteuid!()), deadline = performance.now() + 2000;
  const pids = fs.readdirSync("/proc");
  if (!pids.includes(String(process.pid))) throw new Error("Cannot check working directories in /proc. Retry when procfs is available.");
  for (const pid of pids) {
    if (!DIGITS_ONLY.test(pid)) continue;
    if (performance.now() >= deadline) throw new Error("Checking process working directories timed out. Press Finish again.");
    try {
      const cwd = fs.readlinkSync(`/proc/${pid}/cwd`);
      if (!path.isAbsolute(cwd) || !inside(root, cwd)) continue;
      const status = fs.readFileSync(`/proc/${pid}/status`, "utf8");
      if (EUID_LINE.exec(status)?.[1] !== uid) continue;
      let stat: string;
      try { stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8"); }
      catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code === "EACCES" || code === "EPERM") throw new Error(`Process ${pid} holds the worktree and its identity could not be read.`);
        throw e;
      }
      const { name, started } = procStat(stat);
      holders.push({ pid: Number(pid), name, started });
    } catch (e) {
      if (!["ENOENT", "ESRCH", "EACCES", "EPERM"].includes((e as NodeJS.ErrnoException).code ?? "")) throw e;
    }
  }
  return holders;
}

/** Node has no pidfd signalling API. The helper verifies ownership again after opening each kernel handle. */
export async function endLinuxHelpers(repo: string, folder: string, task: string, thread: string | undefined,
  holders: LinuxHolder[], children?: ReadonlyMap<number, string>): Promise<LinuxHolder[]> {
  if (!holders.length) return [];
  const args = holders.map(h => `${h.pid}:${h.started}:${children?.get(h.pid) === h.started ? 1 : 0}`);
  const script = path.join(__dirname, "..", "tools", "finish-linux-helpers.py");
  const { stdout } = await promisify(execFile)("/usr/bin/python3", ["-I", "-S", script, repo, folder, task, thread ?? "", ...args],
    { cwd: "/", timeout: 8000 }).catch(e => {
      const why = e.stderr?.trim().split("\n").pop() || (e.killed ? "the helper check timed out" : e.code);
      throw new Error(`Could not verify Linux helper cleanup for process ${holders[0]?.pid ?? "(none)"}: ${why}.`);
    });
  const ended = new Set<number>(JSON.parse(stdout));
  return holders.filter(h => ended.has(h.pid));
}
