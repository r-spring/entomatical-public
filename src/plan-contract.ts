// Version 2 adapts plan files to the existing governed run and workflow stores.
// Scope is an integration boundary, not a filesystem or network sandbox.
import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import { spawnSync } from "child_process";
import type { PlanFile, PlanCard } from "./plan";
import type { Catalogue } from "./checks";
import type { Governance } from "./orchestrator";
import { programPath } from "./program";

export type InputValues = Record<string, string | string[]>;
export interface Input { type: "text" | "list"; required: boolean; default?: string | string[] }
export interface Execution { limits: { active: number; directChildren: number; depth: number }; allowed: string[]; defaultChild: string }
export interface Contract {
  reads: string[]; writes: string[]; artifacts: string[]; acceptance: string[]; resources: string[];
  gate?: { action: string; target: string; candidate: string; evidence: string[] };
}
export function executionProblems(raw: unknown): string[] {
  if (!object(raw) || Object.keys(raw).some((k) => !["limits", "allowed", "defaultChild"].includes(k))) return ["execution must contain limits, allowed and defaultChild."];
  const l = raw.limits;
  if (!object(l) || Object.keys(l).some((k) => !["active", "directChildren", "depth"].includes(k)) ||
    !["active", "directChildren", "depth"].every((k) => Number.isInteger(l[k]) && Number(l[k]) >= 1 && Number(l[k]) <= (k === "depth" ? 8 : 32)) || Number(l.directChildren) > Number(l.active)) return ["execution.limits needs active 1..32, directChildren 1..active and depth 1..8."];
  if (!Array.isArray(raw.allowed) || !raw.allowed.length || raw.allowed.length > 20 || !raw.allowed.every((p) => plain(p, 300)) || new Set(raw.allowed).size !== raw.allowed.length || typeof raw.defaultChild !== "string" || !raw.allowed.includes(raw.defaultChild)) return ["execution must explicitly allow and select the defaultChild profile."];
  return [];
}
export const safePath = (s: string) => !!s && !path.isAbsolute(s) && !/[:\\\x00-\x1f\x7f*?\[\]{}]/.test(s) &&
  !s.split("/").some((p) => { const low = p.toLowerCase(); return !p || p === "." || p === ".." || low === ".git" || low === ".entomatical"; });
export const within = (file: string, root: string) => file === root || file.startsWith(`${root}/`);
const plain = (s: unknown, cap = 200): s is string => typeof s === "string" && !!s.trim() && s.length <= cap && !/[\x00-\x1f\x7f]/.test(s);
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
export function validateContract(raw: unknown, where: string): string[] {
  const errors: string[] = [];
  if (!object(raw)) return [`${where} needs a contract object.`];
  for (const k of Object.keys(raw)) if (!["reads", "writes", "artifacts", "acceptance", "resources", "gate"].includes(k)) errors.push(`${where}: unknown contract field ${k}.`);
  for (const k of ["reads", "writes", "artifacts", "acceptance", "resources"]) {
    const list = raw[k];
    if (!Array.isArray(list) || list.length > 20 || !list.every((x) => plain(x)) || new Set(list).size !== list.length) { errors.push(`${where}.${k} must be up to 20 unique, nonblank lines (200 characters each).`); continue; }
    if (["reads", "writes", "artifacts"].includes(k) && !list.every(safePath)) errors.push(`${where}.${k} must contain safe repository-relative paths (no globs).`);
    if (["artifacts", "acceptance"].includes(k) && !list.length) errors.push(`${where}.${k} must not be empty.`);
    if (k === "resources" && !list.every((x) => /^named:[a-z0-9][a-z0-9-]{0,79}$/.test(x))) errors.push(`${where}.resources must use named:<lowercase-id> locks.`);
  }
  if (Array.isArray(raw.artifacts) && Array.isArray(raw.writes)) for (const f of raw.artifacts) if (typeof f === "string" && !raw.writes.some((w) => typeof w === "string" && within(f, w))) errors.push(`${where}: artifact ${f} is outside writes.`);
  if (raw.gate !== undefined) {
    if (!object(raw.gate)) errors.push(`${where}.gate must be an object.`);
    else {
      for (const k of Object.keys(raw.gate)) if (!["action", "target", "candidate", "evidence"].includes(k)) errors.push(`${where}.gate: unknown field ${k}.`);
      for (const k of ["action", "target", "candidate"]) if (!plain(raw.gate[k], 300)) errors.push(`${where}.gate.${k} must identify the exact action, target or candidate (300 characters).`);
      const evidence = raw.gate.evidence;
      if (!Array.isArray(evidence) || !evidence.length || evidence.length > 20 || !evidence.every((x) => plain(x) && safePath(x))) errors.push(`${where}.gate.evidence needs 1 to 20 repository-relative evidence files.`);
    }
  }
  return errors;
}
export const digest = (value: unknown): string => crypto.createHash("sha256").update(canonical(value)).digest("hex");
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b, "en")).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
export interface Manifest {
  plan: PlanFile; cards: PlanCard[]; checks: Catalogue; sources: Record<string, string>; file: string; fileHash: string;
  governance: Governance;
}
export interface PlanApproval { id: string; hash: string; manifest: Manifest }
const HASH_CHUNK = 1 << 20; // 1 MiB chunked reads/copies so large plan inputs never allocate a single huge buffer
const MAX_PLAN_INPUT_BYTES = 50 << 20; // 50 MiB cap for synchronous plan input retention (and the most a git blob read may buffer)
const GIT_TIMEOUT_MS = 20_000;

class InputSizeError extends Error {}

/** Never follow a source symlink outside the repository or accept a missing input as an approved value. */
function resolveSourceFile(repo: string, rel: string): string {
  if (!safePath(rel)) throw new Error(`Unsafe plan source: ${rel}`);
  const root = fs.realpathSync(repo), real = fs.realpathSync(path.join(repo, rel));
  if (!real.startsWith(root + path.sep) || !fs.statSync(real).isFile() ||
      path.relative(root, real).split(path.sep).some((p) => { const low = p.toLowerCase(); return low === ".git" || low === ".entomatical"; })) {
    throw new Error(`Plan source is not a file in the repository: ${rel}`);
  }
  return real;
}
/** Hashes by file identity: the same path with the same device, inode, size, mtime and ctime is not read again (launch checks re-verify every input). */
const HASH_CACHE_MAX = 256;
const hashCache = new Map<string, { stamp: string; hash: string }>();
function hashFile(file: string): string {
  const fd = fs.openSync(file, "r");
  try {
    const st = fs.fstatSync(fd, { bigint: true });
    const stamp = `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
    const cacheable = Math.abs(Date.now() - Number(st.mtimeNs / 1_000_000n)) >= 100;
    const hit = cacheable ? hashCache.get(file) : undefined;
    if (hit?.stamp === stamp) return hit.hash;
    const h = crypto.createHash("sha256");
    const buf = Buffer.allocUnsafe(HASH_CHUNK);
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (!n) break;
      h.update(n === buf.length ? buf : buf.subarray(0, n));
    }
    const hash = h.digest("hex");
    if (cacheable) {
      hashCache.delete(file);
      if (hashCache.size >= HASH_CACHE_MAX) hashCache.delete(hashCache.keys().next().value!);
      hashCache.set(file, { stamp, hash });
    }
    return hash;
  } finally { fs.closeSync(fd); }
}
export const sourceHash = (repo: string, rel: string) => hashFile(resolveSourceFile(repo, rel));

function writeChunk(fd: number, buf: Buffer, len: number) {
  let pos = 0;
  while (pos < len) pos += fs.writeSync(fd, buf, pos, len - pos);
}
const RENAME_WAIT = new Int32Array(new SharedArrayBuffer(4));
function atomicRename(tmp: string, target: string) {
  for (let attempt = 1; ; attempt++) {
    try {
      fs.renameSync(tmp, target);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (attempt >= 4 || (code !== "EPERM" && code !== "EBUSY")) throw err;
      Atomics.wait(RENAME_WAIT, 0, 0, 50 * attempt); // sleeps without spinning a core
    }
  }
}
function copyFileChecked(src: string, target: string, expectedHash: string, name: string): boolean {
  const tmp = `${target}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  const srcFd = fs.openSync(src, "r");
  let dstFd: number | undefined;
  try {
    if (fs.fstatSync(srcFd).size > MAX_PLAN_INPUT_BYTES) {
      throw new InputSizeError(`Plan input ${name} exceeds the 50 MiB retention limit.`);
    }
    dstFd = fs.openSync(tmp, "w");
    const h = crypto.createHash("sha256");
    const buf = Buffer.allocUnsafe(HASH_CHUNK);
    for (;;) {
      const n = fs.readSync(srcFd, buf, 0, buf.length, null);
      if (!n) break;
      h.update(n === buf.length ? buf : buf.subarray(0, n));
      writeChunk(dstFd, buf, n);
    }
    fs.fsyncSync(dstFd);
    fs.closeSync(dstFd); dstFd = undefined;
    if (h.digest("hex") !== expectedHash) { fs.rmSync(tmp, { force: true }); return false; }
    atomicRename(tmp, target);
    return true;
  } catch (err) {
    if (dstFd !== undefined) { try { fs.closeSync(dstFd); } catch { /* ignore */ } }
    fs.rmSync(tmp, { force: true });
    throw err;
  } finally {
    fs.closeSync(srcFd);
  }
}
/** One git call reads the blob, capped at the retention limit (a larger blob ends the read with ENOBUFS); nothing is written unless it hashes right. */
function gitCatFileChecked(repo: string, object: string, target: string, expectedHash: string, name: string): boolean {
  const res = spawnSync(programPath("git"), ["cat-file", "blob", object], { cwd: repo, windowsHide: true, timeout: GIT_TIMEOUT_MS, maxBuffer: MAX_PLAN_INPUT_BYTES, stdio: ["ignore", "pipe", "ignore"] });
  if ((res.error as NodeJS.ErrnoException | undefined)?.code === "ENOBUFS") throw new InputSizeError(`Plan input ${name} exceeds the 50 MiB retention limit.`);
  if (res.error || res.status !== 0 || !res.stdout) return false;
  const blob = res.stdout;
  if (crypto.createHash("sha256").update(blob).digest("hex") !== expectedHash) return false;
  const tmp = `${target}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  let dstFd: number | undefined;
  try {
    dstFd = fs.openSync(tmp, "w");
    writeChunk(dstFd, blob, blob.length);
    fs.fsyncSync(dstFd);
    fs.closeSync(dstFd); dstFd = undefined;
    atomicRename(tmp, target);
    return true;
  } catch (err) {
    if (dstFd !== undefined) { try { fs.closeSync(dstFd); } catch { /* ignore */ } }
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

/** Keep the approved bytes outside the mutable project. Older runs can recover a matching copy from their original commit. */
export function retainPlanInputs(repo: string, directory: string, m: Manifest): void {
  directory = path.resolve(directory);
  const directories = new Set([path.dirname(path.dirname(directory))]); // the board's existing storage directory
  function ensureDirectory(dir: string) {
    dir = path.resolve(dir);
    if (directories.has(dir)) return;
    const parent = path.dirname(dir);
    if (parent !== dir) ensureDirectory(parent);
    const entry = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (entry && !entry.isDirectory()) throw new Error(`The saved plan input directory is not an ordinary directory: ${dir}`);
    if (!entry) fs.mkdirSync(dir, { recursive: true });
    directories.add(dir);
  }
  for (const [name, hash] of Object.entries(m.sources)) {
    if (!safePath(name) || !/^[0-9a-f]{64}$/.test(hash)) throw new Error("Invalid approved plan input.");
    const target = path.join(directory, name);
    ensureDirectory(path.dirname(target));
    const entry = fs.lstatSync(target, { throwIfNoEntry: false });
    if (entry) {
      if (!entry.isFile() || sourceHash(directory, name) !== hash) throw new Error(`The saved copy of plan input ${name} differs from its approved hash. Restore that copy before continuing.`);
      continue;
    }
    let retained = false;
    try {
      const src = resolveSourceFile(repo, name);
      retained = copyFileChecked(src, target, hash, name);
    } catch (err) {
      if (err instanceof InputSizeError) throw err;
      /* a file from an older run may have moved */
    }
    if (!retained) {
      const commit = m.governance.target?.sha;
      if (commit && /^[0-9a-f]{40,64}$/.test(commit)) {
        try {
          retained = gitCatFileChecked(repo, `${commit}:${name}`, target, hash, name);
        } catch (err) {
          if (err instanceof InputSizeError) throw err;
          /* a previously uncommitted input might exist only in its original working copy */
        }
      }
    }
    if (!retained) throw new Error(`Cannot recover the approved bytes of plan input ${name}. Restore the file with SHA-256 ${hash} to continue this run.`);
  }
}
export function manifest(repo: string, file: string, plan: PlanFile, cards: PlanCard[], catalogue: Catalogue | undefined, governance: Governance): Manifest {
  const names = [...new Set(cards.flatMap(({ step: s }) => [...(s.source ? [s.source] : []), ...(s.contract?.reads ?? []), ...(s.contract?.gate?.evidence ?? [])]))].sort();
  const checks = Object.fromEntries([...new Set([...cards.flatMap((c) => c.step.checks ?? []), ...(plan.deliveryChecks ?? [])])].sort().map((n) => [n, catalogue![n]]));
  return { plan, cards, checks, sources: Object.fromEntries(names.map((n) => [n, sourceHash(repo, n)])), file,
    fileHash: hashFile(file), governance };
}
export function manifestProblem(repo: string, m: Manifest, catalogue: Catalogue | undefined): string | undefined {
  try {
    if (hashFile(m.file) !== m.fileHash) return "The plan file changed after preview; preview and approve it again.";
    for (const [name, hash] of Object.entries(m.sources)) if (sourceHash(repo, name) !== hash) return `Plan source ${name} changed after approval; preview and approve a new run.`;
    for (const [name, check] of Object.entries(m.checks)) if (digest(catalogue?.[name]) !== digest(check)) return `Check ${name} changed after approval; preview and approve a new run.`;
  } catch (e) { return `Approved plan input is unavailable: ${e instanceof Error ? e.message : e}`; }
  return undefined;
}
