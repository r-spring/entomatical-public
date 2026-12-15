import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import { execFile, spawnSync } from "child_process";
import { Readable } from "stream";
import { promisify } from "util";
import type { PlanFile, PlanCard } from "./plan";
import type { Catalogue } from "./checks";
import type { Governance } from "./orchestrator";
import { programPath } from "./program";
import { errMsg } from "./util";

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
      const ev = raw.gate.evidence;
      if (!Array.isArray(ev) || !ev.length || ev.length > 20 || !ev.every((x) => plain(x) && safePath(x))) errors.push(`${where}.gate.evidence needs 1 to 20 repository-relative evidence files.`);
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
export interface Manifest { plan: PlanFile; cards: PlanCard[]; checks: Catalogue; sources: Record<string, string>; file: string; fileHash: string; governance: Governance }
export interface PlanApproval { id: string; hash: string; manifest: Manifest }
const HASH_CHUNK = 1 << 20, MAX_PLAN_INPUT_BYTES = 50 << 20, GIT_TIMEOUT_MS = 20_000, HASH_CACHE_MAX = 256;
const RENAME_WAIT = new Int32Array(new SharedArrayBuffer(4)), hashCache = new Map<string, { stamp: string; hash: string }>();
const readGitBlob = promisify(execFile);
class InputSizeError extends Error {}
const sizeErr = (name: string) => new InputSizeError(`Plan input ${name} exceeds the 50 MiB retention limit.`);
const differErr = (name: string) => new Error(`The saved copy of plan input ${name} differs from its approved hash. Restore that copy before continuing.`);
const recoverErr = (name: string, hash: string) => new Error(`Cannot recover the approved bytes of plan input ${name}. Restore the file with SHA-256 ${hash} to continue this run.`);

function resolveSourceFile(repo: string, rel: string): string {
  if (!safePath(rel)) throw new Error(`Unsafe plan source: ${rel}`);
  const root = fs.realpathSync(repo), real = fs.realpathSync(path.join(repo, rel));
  if (!real.startsWith(root + path.sep) || !fs.statSync(real).isFile() ||
      path.relative(root, real).split(path.sep).some((p) => { const low = p.toLowerCase(); return low === ".git" || low === ".entomatical"; }))
    throw new Error(`Plan source is not a file in the repository: ${rel}`);
  return real;
}
function hashFile(file: string): string {
  const fd = fs.openSync(file, "r");
  try {
    const st = fs.fstatSync(fd, { bigint: true }), stamp = `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
    const cacheable = Math.abs(Date.now() - Number(st.mtimeNs / 1_000_000n)) >= 100;
    const hit = cacheable ? hashCache.get(file) : undefined;
    if (hit?.stamp === stamp) return hit.hash;
    const h = crypto.createHash("sha256"), buf = Buffer.allocUnsafe(HASH_CHUNK);
    for (let n: number; (n = fs.readSync(fd, buf, 0, buf.length, null)) > 0;) h.update(n === buf.length ? buf : buf.subarray(0, n));
    const hash = h.digest("hex");
    if (cacheable) { hashCache.delete(file); if (hashCache.size >= HASH_CACHE_MAX) hashCache.delete(hashCache.keys().next().value!); hashCache.set(file, { stamp, hash }); }
    return hash;
  } finally { fs.closeSync(fd); }
}
export const sourceHash = (repo: string, rel: string) => hashFile(resolveSourceFile(repo, rel));

function writeChunk(fd: number, buf: Buffer, len: number) { for (let pos = 0; pos < len;) pos += fs.writeSync(fd, buf, pos, len - pos); }
function atomicRename(tmp: string, target: string) {
  for (let a = 1; ; a++) {
    try { fs.renameSync(tmp, target); return; } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (a >= 4 || (code !== "EPERM" && code !== "EBUSY")) throw err;
      Atomics.wait(RENAME_WAIT, 0, 0, 50 * a);
    }
  }
}
function writeTempAtomic(target: string, fill: (fd: number) => boolean): boolean {
  const tmp = `${target}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  let dstFd: number | undefined;
  try {
    dstFd = fs.openSync(tmp, "w");
    if (!fill(dstFd)) { fs.closeSync(dstFd); dstFd = undefined; fs.rmSync(tmp, { force: true }); return false; }
    fs.fsyncSync(dstFd); fs.closeSync(dstFd); dstFd = undefined;
    atomicRename(tmp, target);
    return true;
  } catch (err) { if (dstFd !== undefined) try { fs.closeSync(dstFd); } catch {} fs.rmSync(tmp, { force: true }); throw err; }
}
function copyFileChecked(src: string, target: string, expectedHash: string, name: string): boolean {
  const srcFd = fs.openSync(src, "r");
  try {
    if (fs.fstatSync(srcFd).size > MAX_PLAN_INPUT_BYTES) throw sizeErr(name);
    return writeTempAtomic(target, (dstFd) => {
      const h = crypto.createHash("sha256"), buf = Buffer.allocUnsafe(HASH_CHUNK);
      for (let n: number; (n = fs.readSync(srcFd, buf, 0, buf.length, null)) > 0;) { h.update(n === buf.length ? buf : buf.subarray(0, n)); writeChunk(dstFd, buf, n); }
      return h.digest("hex") === expectedHash;
    });
  } finally { fs.closeSync(srcFd); }
}
function gitCatFileChecked(repo: string, object: string, target: string, expectedHash: string, name: string): boolean {
  const res = spawnSync(programPath("git"), ["cat-file", "blob", object], { cwd: repo, windowsHide: true, timeout: GIT_TIMEOUT_MS, maxBuffer: MAX_PLAN_INPUT_BYTES, stdio: ["ignore", "pipe", "ignore"] });
  if ((res.error as NodeJS.ErrnoException | undefined)?.code === "ENOBUFS") throw sizeErr(name);
  if (res.error || res.status !== 0 || !res.stdout || crypto.createHash("sha256").update(res.stdout).digest("hex") !== expectedHash) return false;
  return writeTempAtomic(target, (dstFd) => { writeChunk(dstFd, res.stdout, res.stdout.length); return true; });
}

function inputTarget(directory: string) {
  directory = path.resolve(directory);
  const directories = new Set([path.dirname(path.dirname(directory))]);
  const ensureDirectory = (dir: string) => {
    dir = path.resolve(dir);
    if (directories.has(dir)) return;
    const parent = path.dirname(dir);
    if (parent !== dir) ensureDirectory(parent);
    const entry = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (entry && !entry.isDirectory()) throw new Error(`The saved plan input directory is not an ordinary directory: ${dir}`);
    if (!entry) fs.mkdirSync(dir, { recursive: true });
    directories.add(dir);
  };
  return (name: string, hash: string) => {
    if (!safePath(name) || !/^[0-9a-f]{64}$/.test(hash)) throw new Error("Invalid approved plan input.");
    const target = path.join(directory, name);
    ensureDirectory(path.dirname(target));
    return target;
  };
}

export function retainPlanInputs(repo: string, directory: string, m: Manifest): void {
  const targetFor = inputTarget(directory), commit = m.governance.target?.sha;
  for (const [name, hash] of Object.entries(m.sources)) {
    const target = targetFor(name, hash), entry = fs.lstatSync(target, { throwIfNoEntry: false });
    if (entry) { if (!entry.isFile() || sourceHash(directory, name) !== hash) throw differErr(name); continue; }
    let retained = false;
    try { retained = copyFileChecked(resolveSourceFile(repo, name), target, hash, name); } catch (err) { if (err instanceof InputSizeError) throw err; }
    if (!retained && commit && /^[0-9a-f]{40,64}$/.test(commit)) try { retained = gitCatFileChecked(repo, `${commit}:${name}`, target, hash, name); } catch (err) { if (err instanceof InputSizeError) throw err; }
    if (!retained) throw recoverErr(name, hash);
  }
}
async function verifyInput(openStream: () => Readable, hash: string, name: string, target?: string): Promise<boolean> {
  const digest = crypto.createHash("sha256"), tmp = target && `${target}.${process.pid}.${crypto.randomBytes(8).toString("hex")}.tmp`;
  let output: fs.promises.FileHandle | undefined, ownsTemp = false, copied = 0;
  try {
    if (tmp) { output = await fs.promises.open(tmp, "wx"); ownsTemp = true; }
    for await (const chunk of openStream()) {
      const bytes = chunk as Buffer;
      if ((copied += bytes.length) > MAX_PLAN_INPUT_BYTES) throw sizeErr(name);
      digest.update(bytes);
      if (output) await output.writeFile(bytes);
    }
    if (digest.digest("hex") !== hash) return false;
    if (output && tmp && target) {
      await output.sync(); await output.close(); output = undefined;
      for (let a = 1; ; a++) {
        try { await fs.promises.rename(tmp, target); ownsTemp = false; break; } catch (err) {
          const code = (err as NodeJS.ErrnoException).code;
          if (a >= 4 || (code !== "EPERM" && code !== "EBUSY")) throw err;
          await new Promise(resolve => setTimeout(resolve, 50 * a));
        }
      }
    }
    return true;
  } finally { try { await output?.close(); } finally { if (tmp && ownsTemp) await fs.promises.rm(tmp, { force: true }); } }
}

export async function retainPlanInputsAsync(repo: string, directory: string, m: Manifest): Promise<void> {
  const targetFor = inputTarget(directory), commit = m.governance.target?.sha;
  for (const [name, hash] of Object.entries(m.sources)) {
    const target = targetFor(name, hash), existing = fs.lstatSync(target, { throwIfNoEntry: false });
    if (existing) {
      if (!existing.isFile() || !await verifyInput(() => fs.createReadStream(resolveSourceFile(directory, name)), hash, name)) throw differErr(name);
      continue;
    }
    try { if (await verifyInput(() => fs.createReadStream(resolveSourceFile(repo, name)), hash, name, target)) continue; }
    catch (err) { if (err instanceof InputSizeError) throw err; }
    if (commit && /^[0-9a-f]{40,64}$/.test(commit)) {
      try {
        const { stdout } = await readGitBlob(programPath("git"), ["cat-file", "blob", `${commit}:${name}`], { cwd: repo, encoding: "buffer", windowsHide: true, timeout: GIT_TIMEOUT_MS, maxBuffer: MAX_PLAN_INPUT_BYTES });
        if (await verifyInput(() => Readable.from([stdout]), hash, name, target)) continue;
      } catch (err) {
        if (err instanceof InputSizeError) throw err;
        if ((err as NodeJS.ErrnoException).code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") throw sizeErr(name);
      }
    }
    throw recoverErr(name, hash);
  }
}

export function manifest(repo: string, file: string, plan: PlanFile, cards: PlanCard[], catalogue: Catalogue | undefined, governance: Governance): Manifest {
  const names = [...new Set(cards.flatMap(({ step: s }) => [...(s.source ? [s.source] : []), ...(s.contract?.reads ?? []), ...(s.contract?.gate?.evidence ?? [])]))].sort();
  const checks = Object.fromEntries([...new Set([...cards.flatMap((c) => c.step.checks ?? []), ...(plan.deliveryChecks ?? [])])].sort().map((n) => [n, catalogue![n]]));
  return { plan, cards, checks, sources: Object.fromEntries(names.map((n) => [n, sourceHash(repo, n)])), file, fileHash: hashFile(file), governance };
}
export function manifestProblem(repo: string, m: Manifest, catalogue: Catalogue | undefined): string | undefined {
  try {
    if (hashFile(m.file) !== m.fileHash) return "The plan file changed after preview; preview and approve it again.";
    for (const [name, hash] of Object.entries(m.sources)) if (sourceHash(repo, name) !== hash) return `Plan source ${name} changed after approval; preview and approve a new run.`;
    for (const [name, check] of Object.entries(m.checks)) if (digest(catalogue?.[name]) !== digest(check)) return `Check ${name} changed after approval; preview and approve a new run.`;
  } catch (e) { return `Approved plan input is unavailable: ${errMsg(e)}`; }
  return undefined;
}
