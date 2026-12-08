// The workflow scheduler: dependency records, resource claims, run attempts and receipts for steps of a plan (the user, 3 November 2026,
// for the example workflow). Pure of VS Code so tests drive it with fake executors. Storage is <repo>/.entomatical/workflow/, one per
// repository across its worktrees and windows: a claim is a file created exclusively (wx), so two windows cannot hold the same slot.
// The board's owner heartbeat (sessions.ts claimOwner) orders ordinary board writes only; it is not the resource lock.
import * as crypto from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { readJson, saveJson, withLock } from "./jobs";
import { perPass } from "./sessions";
import { samePath as sameRoot } from "./workspace";

/** The step's outcome, separate from its card's conversation status: Review, a gone session or Mark done never make it accepted. */
export type Outcome = "pending" | "accepted" | "held" | "blocked" | "deferred" | "not-applicable" | "failed" | "cancelled" | "unknown";
export const OUTCOMES: Outcome[] = ["pending", "accepted", "held", "blocked", "deferred", "not-applicable", "failed", "cancelled", "unknown"];

/** The exact scope an operation is authorized for. A different scope (hash) is different work and needs its own review. */
export interface Scope { operations: string[]; sources: string[]; destinations: string[]; toolVersion: string; bounds: string; expires?: string;
  binding?: { manifest: string; step: string; candidate: string; evidence: Record<string, string> } }

export interface Step {
  /** What the step holds while it runs: local (the session budget), external-worker, auth-prompt, catalog-writer, repair, selection:<store>:<source_id>; cloud and vm have no capacity. */
  resources: string[];
  /** Operations carry their authorized scope; preparation steps have none. */
  scope?: Scope;
  /** Host admissions that must be current at dispatch (ssh, rclone, catalog, drive): records with an expiry and the boot they were made in. */
  admission?: string[];
  /** The unresolved decision that blocks the step. */
  blocker?: string;
  refs?: { inputs?: string[]; tools?: string[]; outputs?: string[] };
  /** Evidence the accepted receipt confirms before dependents release. */
  checks?: string[];
  /** A closure step: its dependencies are satisfied by any terminal outcome (success, hold or failure), not only accepted. */
  closure?: boolean;
  /** Dispatch order, lowest first; the plan keeps USB analysis ahead of retention investigation. */
  priority?: number;
  outcome: Outcome;
  /** The latest attempt; it stays until Record result settles it. */
  attempt?: string;
  /** The accepted receipt, which is what dependents name. Record result may re-judge a held, failed or cancelled attempt. */
  receipt?: string;
  /** v2 plans require a receipt pinned to the submitted commit and artifact contents. */
  evidenceRequired?: boolean;
}

/** The part of a board card the scheduler reads. dependsOn controls execution; parentId (grouping) does not. */
export interface StepTask { id: string; title: string; createdAt: string; sessionId?: string; dependsOn?: string[]; workflow?: Step }

export interface Attempt {
  id: string; task: string; title: string;
  state: "launching" | "running" | "awaiting-result" | "ended";
  sessionId?: string;
  startedAt: string; endedAt?: string;
  resources: string[]; scope?: Scope; scopeHash?: string;
  /** Required access/admission names fixed at dispatch, rechecked at each execution phase. */
  admission?: string[];
  /** Tool and input references fixed at dispatch: a running batch keeps its versions while development makes new ones. */
  refs?: Step["refs"];
  /** Progress the bounded runner reports (Uploading, Verifying, Cleaning up). */
  phase?: string;
  outcome?: Outcome; reason?: string;
  window: number;
  owner?: string;
  /** The dispatching board's workspace. Its tasks.json can be in a different worktree from the shared workflow store. */
  boardRoot?: string;
}
export interface RunReceipt {
  attempt: string; task: string; outcome: Exclude<Outcome, "pending" | "unknown">;
  inputs: string[]; tools: string[]; artifacts: Record<string, string>; checks: string[]; limitations: string; at: string;
  revision?: string; evidence?: Record<string, string>;
}
export interface Claim { resource: string; slot: number; attempt: string; task: string; window: number; at: string }
export interface Approval { scopeHash: string; scope: Scope; at: string; touches: number; used: string[] }
export interface Admission { name: string; at: number; expires: number; bootTime: number }

export const RESOURCES = ["local", "external-worker", "auth-prompt", "catalog-writer", "repair", "cloud", "vm"];
export const resourceOk = (r: string) => RESOURCES.includes(r) || /^selection:[^:]+:.+$/.test(r) || /^named:[a-z0-9][a-z0-9-]{0,79}$/.test(r);
export const capacity = (resource: string, localBudget: number) => resource === "local" ? localBudget : resource === "cloud" || resource === "vm" || !resourceOk(resource) ? 0 : 1;
const WAIT: Record<string, string> = { "external-worker": "Waiting for external worker", "catalog-writer": "Waiting for writer", "auth-prompt": "Waiting for the authentication slot", repair: "Waiting for the repair slot" };
const waitText = (resource: string) => WAIT[resource] ?? (resource.startsWith("selection:") ? `Waiting for selection ${resource.slice(10)}` : `Waiting for ${resource}`);
/** Steps with an owner prompt run in a terminal the owner can answer, never through an unattended first turn. */
export const interactive = (step: Step | undefined) => !!step && (step.resources.includes("auth-prompt") || !!step.admission?.length);
export const scopeHash = (s: Scope) => crypto.createHash("sha256").update(JSON.stringify([s.operations, s.sources, s.destinations, s.toolVersion, s.bounds, ...(s.binding ? [s.binding] : [])])).digest("hex").slice(0, s.binding ? 64 : 12);
const safe = (s: string) => s.replace(/[^A-Za-z0-9._-]/g, "_");
export const bootTime = () => Date.now() - os.uptime() * 1000;

/** Counts this process's attempt and claim writes separately: a claim write does not invalidate cached attempts. */
let attemptsWritten = 0;
let claimsWritten = 0;
export class WorkflowStore {
  /** Per-file (dev:ino:size:mtimeNs) cache of parsed attempt records so unchanged historical files are not re-parsed on every pass. */
  private readonly attemptCache = new Map<string, { stamp: string; value: Attempt }>();
  constructor(readonly dir: string) {}
  private file(kind: string, id: string) { return path.join(this.dir, kind, `${safe(id)}.json`); }
  private read<T>(kind: string, id: string): T | undefined { try { return readJson<T>(this.file(kind, id)); } catch { return undefined; } }
  private list<T>(kind: string): T[] {
    const dir = path.join(this.dir, kind);
    if (!fs.existsSync(dir)) return [];
    // The runner's active-phase mutex is metadata beside attempt records, not an attempt snapshot.
    return fs.readdirSync(dir).filter((f) => f.endsWith(".json") && !(kind === "attempts" && f.endsWith(".active-phase.json"))).flatMap((f) => { try { return [readJson<T>(path.join(dir, f))]; } catch { return []; } });
  }
  private listAttempts(): Attempt[] {
    const dir = path.join(this.dir, "attempts");
    if (!fs.existsSync(dir)) { this.attemptCache.clear(); return []; }
    const out: Attempt[] = [], seen = new Set<string>();
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith(".json") || f.endsWith(".active-phase.json")) continue;
      const full = path.join(dir, f);
      seen.add(full);
      try {
        const st = fs.statSync(full, { bigint: true });
        const stamp = `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}`;
        const hit = this.attemptCache.get(full);
        if (hit && hit.stamp === stamp) { out.push(hit.value); continue; }
        const value = readJson<Attempt>(full);
        this.attemptCache.set(full, { stamp, value });
        out.push(value);
      } catch {
        this.attemptCache.delete(full);
      }
    }
    for (const key of this.attemptCache.keys()) if (!seen.has(key)) this.attemptCache.delete(key);
    return out;
  }
  /**
   * Attempt and claim records, read once per read pass (sessions.ts readPass): a redraw asks readiness of every workflow card, and attempt
   * files are never deleted. Separate write counters ensure claim/release writes do not invalidate cached attempts.
   */
  private readonly listed = perPass((key: string): unknown[] => {
    if (!key.endsWith(" claims")) return this.listAttempts();
    const dir = path.join(this.dir, "claims");
    return fs.existsSync(dir) ? fs.readdirSync(dir).flatMap((r) => this.list<Claim>(path.join("claims", r))) : [];
  });
  attempt(id: string) { return this.read<Attempt>("attempts", id); }
  saveAttempt(a: Attempt) {
    attemptsWritten++;
    const file = this.file("attempts", a.id);
    this.attemptCache.delete(file);
    saveJson(file, a);
  }
  attempts() { return this.listed(`${attemptsWritten} attempts`) as Attempt[]; }
  receipt(id: string) { return this.read<RunReceipt>("receipts", id); }
  saveReceipt(r: RunReceipt) { saveJson(this.file("receipts", r.attempt), r); }
  approval(scope: Scope) { return this.read<Approval>("approvals", scopeHash(scope)); }
  approve(scope: Scope, touches = 1) {
    const file = this.file("approvals", scopeHash(scope));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    return withLock(file, () => {
      const a: Approval = { scopeHash: scopeHash(scope), scope, at: new Date().toISOString(), touches, used: [] };
      saveJson(file, a);
      return a;
    });
  }
  /** Whether the named admission is current: unexpired and recorded in this boot. */
  admitted(name: string, now = Date.now(), boot = bootTime()) {
    const a = this.read<Admission>("admission", name);
    return !!a && a.expires > now && Math.abs(a.bootTime - boot) < 120_000;
  }
  admit(name: string, ttlMs: number, now = Date.now(), boot = bootTime()) { saveJson(this.file("admission", name), { name, at: now, expires: now + ttlMs, bootTime: boot } satisfies Admission); }
  claims(): Claim[] { return this.listed(`${claimsWritten} claims`) as Claim[]; }
  /** Takes one free slot of a compatible resource. Exclusive file creation makes it atomic across windows. */
  claim(resource: string, slots: number, attempt: Attempt, skipResourceCheck = false): boolean {
    if (!resourceOk(resource) || (!skipResourceCheck && resourceProblem([], this))) return false;
    claimsWritten++;
    const dir = path.join(this.dir, "claims", safe(resource));
    fs.mkdirSync(dir, { recursive: true });
    for (let slot = 0; slot < slots; slot++) {
      const c: Claim = { resource, slot, attempt: attempt.id, task: attempt.task, window: attempt.window, at: new Date().toISOString() };
      const file = path.join(dir, `${slot}.json`);
      try { fs.writeFileSync(file, JSON.stringify(c), { flag: "wx" }); }
      catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code === "EEXIST" || (process.platform === "win32" && (code === "EPERM" || code === "EBUSY"))) continue;
        throw e;
      }
      // A reduced budget can leave a higher numbered local slot occupied while a lower one is free.
      if (resource === "local" && fs.readdirSync(dir).filter(name => name.endsWith(".json")).length > slots) {
        fs.unlinkSync(file);
        return false;
      }
      return true;
    }
    return false;
  }
  /** Releases the attempt's claims (all, or one resource's). */
  release(attempt: string, resource?: string) {
    const claims = this.claims();
    claimsWritten++;
    for (const c of claims) if (c.attempt === attempt && (!resource || c.resource === resource)) fs.rmSync(path.join(this.dir, "claims", safe(c.resource), `${c.slot}.json`), { force: true });
  }
}

export interface Readiness { state: "ready" | "dependency" | "resource" | "blocked" | "attempt" | "closed"; text: string }
export interface Context { localBudget: number; now?: number; owner?: string; boardRoot?: string; confirmedSession?: (a: Attempt) => boolean; verifyReceipt?: (task: StepTask, receipt: RunReceipt) => string | undefined }

/** Keep incompatible state readable for reconciliation, but never schedule or continue through an unknown resource namespace. */
export function resourceProblem(tasks: StepTask[], store: WorkflowStore): string | undefined {
  const valid = (resources: unknown) => Array.isArray(resources) && resources.every((r) => typeof r === "string" && resourceOk(r));
  if (tasks.some((t) => t.workflow && !valid(t.workflow.resources)) ||
      store.attempts().some((a) => !valid(a.resources)) ||
      store.claims().some((c) => typeof c.resource !== "string" || !resourceOk(c.resource)))
    return "Workflow resources require explicit reconciliation: unknown or retired resource in stored tasks, attempts or claims";
  return undefined;
}

const depText = (t: StepTask) => `${t.title}${t.workflow?.receipt ? ` (receipt ${t.workflow.receipt})` : ""}`;
const terminal = (o: Outcome) => !["pending", "unknown"].includes(o);

function authorizationProblem(scope: Scope, now: number): string | undefined {
  if (!scope.expires) return undefined;
  const expires = Date.parse(scope.expires);
  if (!Number.isFinite(expires)) return "Authorization expiry is invalid; awaiting scope review";
  if (expires <= now) return "Authorization expired; awaiting scope review";
  return undefined;
}

function sameScope(current: Scope | undefined, recorded: Scope | undefined, pin: string | undefined): boolean {
  return (current && scopeHash(current)) === pin && (recorded && scopeHash(recorded)) === pin && current?.expires === recorded?.expires;
}

function referenceProblem(current: Step["refs"], dispatched: Step["refs"]): string | undefined {
  if ((["inputs", "tools", "outputs"] as const).some((key) => JSON.stringify(current?.[key] ?? []) !== JSON.stringify(dispatched?.[key] ?? [])))
    return "Input, tool or output references changed since dispatch; awaiting scope review";
  return undefined;
}

/** Why a step cannot be dispatched now, or Ready. Dependency waits (I need this result) and resource waits (ready, but held) are told apart. */
export function readiness(task: StepTask, tasks: StepTask[], store: WorkflowStore, ctx: Context): Readiness {
  const s = task.workflow;
  if (!s) return { state: "ready", text: "Ready" };
  const resources = resourceProblem([task, ...tasks], store);
  if (resources) return { state: "blocked", text: resources };
  const now = ctx.now ?? Date.now();
  if (s.outcome === "accepted") return { state: "closed", text: `Accepted · receipt ${s.receipt}` };
  // A hold stays until the owner re-judges the attempt with Record result; failed and cancelled fall through to the gates (a scoped
  // step's spent touch stops it there).
  if (s.outcome === "held") return { state: "closed", text: `Held (attempt ${s.attempt}): ${store.receipt(s.attempt!)?.limitations || "no reason given"}` };
  if (["blocked", "deferred", "not-applicable"].includes(s.outcome)) return { state: "closed", text: `${s.outcome}: ${store.receipt(s.attempt!)?.limitations || "awaiting a new decision"}` };
  const a = s.attempt ? store.attempt(s.attempt) : undefined;
  if (a && !terminal(s.outcome)) {
    if (s.outcome === "unknown") return { state: "attempt", text: `Interrupted: attempt ${a.id} has no result yet (${a.reason ?? "no acknowledgement"}). Record its result` };
    if (a.state === "launching") return { state: "attempt", text: "Starting" };
    if (a.state === "running") return { state: "attempt", text: `Running${a.phase ? ` · ${a.phase}` : ""}` };
    if (a.state === "awaiting-result") return { state: "attempt", text: "Turn finished. Continue the conversation or record its result." };
    return { state: "attempt", text: `Session ended: Record its result (attempt ${a.id})` };
  }
  if (a && store.claims().some((c) => c.attempt === a.id)) return { state: "attempt", text: `${s.outcome[0].toUpperCase()}${s.outcome.slice(1)} (attempt ${a.id}) still holds resources: Record its result` };
  if (s.blocker) return { state: "blocked", text: `Awaiting resolution of ${s.blocker}` };
  for (const id of task.dependsOn ?? []) {
    const d = tasks.find((t) => t.id === id);
    if (!d) return { state: "dependency", text: `Needs missing step ${id}` };
    const o = d.workflow?.outcome ?? "pending";
    if (s.closure ? !terminal(o) : o !== "accepted") return { state: "dependency", text: s.closure ? `Needs ${d.title} to end` : `Needs accepted result of ${depText(d)}` };
    if ((s.evidenceRequired || d.workflow?.evidenceRequired) && !s.closure) {
      const receipt = d.workflow?.receipt && store.receipt(d.workflow.receipt);
      const why = !receipt || receipt.outcome !== "accepted" || !receipt.revision || !receipt.evidence || !ctx.verifyReceipt ? "Missing verified evidence receipt" : ctx.verifyReceipt(d, receipt);
      if (why) return { state: "dependency", text: `${d.title}: ${why}` };
    }
  }
  if (s.scope) {
    const why = authorizationProblem(s.scope, now);
    if (why) return { state: "blocked", text: why };
    const ap = store.approval(s.scope);
    if (!ap) return { state: "blocked", text: `Awaiting scope review (${scopeHash(s.scope)})` };
    if (!sameScope(s.scope, ap.scope, ap.scopeHash)) return { state: "blocked", text: "Scope changed since approval; awaiting scope review" };
    if (ap.used.length >= ap.touches) return { state: "blocked", text: `Touch budget spent (${ap.used.length} of ${ap.touches}, attempt ${ap.used.at(-1)}); no retry. Awaiting scope review` };
  }
  for (const name of s.admission ?? []) if (!store.admitted(name, now)) return { state: "blocked", text: `Needs current ${name} admission` };
  const claims = store.claims();
  for (const r of s.resources) {
    const cap = capacity(r, ctx.localBudget);
    if (cap === 0) return { state: "blocked", text: `${r} compute is unavailable under current recovery policy` };
    const held = claims.filter((c) => c.resource === r).length;
    if (held >= cap) return { state: "resource", text: r === "local" ? `Waiting for a local session slot (${held} of ${cap} in use)` : waitText(r) };
  }
  return { state: "ready", text: "Ready" };
}

/** Checks a live attempt again at its execution boundary: its claims, approval, admissions and dependencies must still hold. */
export function validateAttempt(task: StepTask, tasks: StepTask[], store: WorkflowStore, ctx: Context): string | undefined {
  const resources = resourceProblem([task, ...tasks], store);
  if (resources) return resources;
  const s = task.workflow, a = s?.attempt ? store.attempt(s.attempt) : undefined;
  if (!s || !a) return "No attempt to continue";
  if (a.task !== task.id || a.boardRoot && ctx.boardRoot && !sameRoot(a.boardRoot, ctx.boardRoot)) return "This attempt belongs to a different card or workspace.";
  const changedOwner = s.evidenceRequired && a.owner !== ctx.owner;
  const continuing = () => !!s.evidenceRequired && !!task.sessionId && (!a.sessionId || a.sessionId === task.sessionId) && !!ctx.confirmedSession?.(a);
  if (changedOwner && !continuing()) return "An earlier board owner dispatched this attempt. No confirmed conversation is available to continue; record its result before a new dispatch; no replay.";
  if (s.evidenceRequired && a.sessionId && task.sessionId !== a.sessionId) return "The saved conversation changed. Record the result before a new dispatch.";
  if (a.scope?.binding && (a.state === "ended" || a.state === "awaiting-result") && !continuing()) return "This operator-gated dispatch has ended; record its result. A new attempt needs a new approval; no replay.";
  const outcome = s.outcome === "pending" ? a.outcome ?? s.outcome : s.outcome;
  if (outcome !== "pending" && !(outcome === "unknown" && !a.scope && continuing())) return `Attempt ${a.id} is ${outcome}: Record its result; no retry`;
  if (!sameScope(s.scope, a.scope, a.scopeHash))
    return "Scope changed since dispatch; awaiting scope review";
  if (a.scope) {
    const ap = store.approval(a.scope);
    if (!ap || ap.scopeHash !== a.scopeHash || !sameScope(a.scope, ap.scope, a.scopeHash)) return "Scope is not approved for this attempt; awaiting scope review";
    // Its touch must be one this approval granted: a re-approval starts a new budget that this attempt did not spend.
    const touch = ap.used.indexOf(a.id);
    if (touch < 0 || touch >= ap.touches) return `Scope is not approved for this attempt: attempt ${a.id} has no touch of the current approval; no retry. Awaiting scope review`;
    const why = authorizationProblem(a.scope, ctx.now ?? Date.now());
    if (why) return why;
  }
  const refs = referenceProblem(s.refs, a.refs);
  if (refs) return refs;
  if (JSON.stringify(s.admission ?? []) !== JSON.stringify(a.admission ?? [])) return "Admission requirements changed since dispatch; awaiting scope review";
  const claims = store.claims();
  for (const r of a.resources) if (r !== "local" && !claims.some((c) => c.resource === r && c.attempt === a.id)) return `Attempt ${a.id} no longer holds ${r}`;
  // Continuing uses this attempt's already-consumed touch; only a new dispatch checks the remaining touch budget.
  // The scope is checked above, not by readiness: admit() spent this attempt's own touch, which readiness counts as "budget spent"
  // and so refused every approved scoped step at its launch (found live on Windows, 5 November 2026, F66).
  // An ended conversation still needs current scope, claims, blockers, dependencies and admissions before reopen.
  const probe: StepTask = { ...task, workflow: { ...s, attempt: undefined, resources: [], scope: undefined } };
  const r = readiness(probe, tasks, store, ctx);
  if (r.state !== "ready") return r.text;
  return undefined;
}

/** Persists a new attempt (before any launch), takes its claims and spends its touch. Undefined when a slot was lost to another window. */
export function admit(task: StepTask, store: WorkflowStore, ctx: Context, window = process.pid): Attempt | undefined {
  if (resourceProblem([task], store)) return undefined;
  const s = task.workflow!;
  const a: Attempt = { id: crypto.randomBytes(4).toString("hex"), task: task.id, title: task.title, state: "launching", startedAt: new Date().toISOString(),
    resources: s.resources, scope: s.scope, scopeHash: s.scope && scopeHash(s.scope), admission: s.admission?.slice(), refs: s.refs, window, owner: ctx.owner, boardRoot: ctx.boardRoot };
  // Any throw after the first claim (a claim, the touch, the attempt record) gives every claim and spent touch back: no record would ever release them.
  let spentApproval: { file: string; scope: Scope } | undefined;
  try {
    for (const r of s.resources) if (!store.claim(r, capacity(r, ctx.localBudget), a, true)) { store.release(a.id); return undefined; }
    if (s.scope) {
      // Another window can spend a touch of the same approval since readiness looked: it is read, checked and written under one lock.
      const file = path.join(store.dir, "approvals", `${scopeHash(s.scope)}.json`), scope = s.scope;
      if (!fs.existsSync(file)) { store.release(a.id); return undefined; }
      const spent = withLock(file, () => {
        const ap = store.approval(scope);
        const expiresAt = scope.expires ? Date.parse(scope.expires) : NaN;
        const expired = Number.isFinite(expiresAt) && expiresAt <= (ctx.now ?? Date.now());
        if (!ap || !sameScope(scope, ap.scope, ap.scopeHash) || expired || ap.used.length >= ap.touches) return false;
        ap.used.push(a.id);
        saveJson(file, ap);
        return true;
      });
      if (!spent) { store.release(a.id); return undefined; }
      spentApproval = { file, scope };
    }
    store.saveAttempt(a);
  } catch (e) {
    if (spentApproval) {
      try {
        withLock(spentApproval.file, () => {
          const ap = store.approval(spentApproval!.scope);
          if (!ap) return;
          const idx = ap.used.indexOf(a.id);
          if (idx >= 0) { ap.used.splice(idx, 1); saveJson(spentApproval!.file, ap); }
        });
      } catch { /* best-effort rollback; preserve original error */ }
    }
    store.release(a.id);
    throw e;
  }
  s.attempt = a.id; s.outcome = "pending"; s.receipt = undefined;
  return a;
}

/**
 * Releases claims nothing can settle any more: their attempt record was never written (a minute after the claim, so an admit in flight in
 * another window keeps its own), or this board's task is gone, so no Record result will come. `legacy`: this board also owns attempts
 * recorded before boardRoot was (the main checkout's board).
 */
export function releaseStranded(store: WorkflowStore, boardRoot: string, onBoard: (task: string) => boolean, legacy: boolean, now = Date.now()) {
  const root = path.resolve(boardRoot);
  for (const c of store.claims()) {
    if (!fs.existsSync(path.join(store.dir, "attempts", `${safe(c.attempt)}.json`))) {
      const at = Date.parse(c.at);
      if (!Number.isFinite(at) || now - at > 60_000) store.release(c.attempt);
      continue;
    }
    const a = store.attempt(c.attempt);
    if (a && (a.boardRoot ? sameRoot(a.boardRoot, root) : legacy) && !onBoard(a.task)) store.release(c.attempt);
  }
}

/** The session came up (running) or its conversation ended (ended); a gone session is unknown. Local budget frees at the end; the rest waits for Record result. */
export function mark(task: StepTask, store: WorkflowStore, state: "running" | "ended", unknown?: string) {
  const s = task.workflow, a = s?.attempt ? store.attempt(s.attempt) : undefined;
  if (!s || !a || a.state === "ended" || terminal(s.outcome) || s.outcome === "unknown") return;
  if (state === "running") { a.state = "running"; if (s.evidenceRequired && task.sessionId) a.sessionId ??= task.sessionId; store.saveAttempt(a); return; }
  Object.assign(a, { state: s.evidenceRequired && task.sessionId && !unknown ? "awaiting-result" : "ended", endedAt: new Date().toISOString(), ...(unknown ? { outcome: "unknown", reason: unknown } : {}) }); store.saveAttempt(a);
  if (unknown) s.outcome = "unknown";
  store.release(a.id, "local");
}

/** Resumes an ended attempt's conversation: the same attempt, holding the same exclusive resources, with a local slot taken again. */
export function reopen(task: StepTask, store: WorkflowStore, ctx: Context): string | undefined {
  const s = task.workflow, a = s?.attempt ? store.attempt(s.attempt) : undefined;
  if (!s || !a) return "No attempt to reopen";
  const betweenTurns = a.state === "ended" || a.state === "awaiting-result";
  if (!betweenTurns && (!s.evidenceRequired || a.owner === ctx.owner)) return undefined;
  if (a.resources.includes("local") && !store.claims().some((c) => c.attempt === a.id && c.resource === "local") && !store.claim("local", ctx.localBudget, a)) return "Waiting for a local session slot";
  Object.assign(a, { state: "running", endedAt: undefined, owner: ctx.owner, window: process.pid });
  if (s.outcome === "unknown" || a.outcome === "unknown") { s.outcome = "pending"; a.outcome = undefined; a.reason = undefined; }
  store.saveAttempt(a);
  return undefined;
}

const sha = (f: string) => { try { return crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex"); } catch { return "missing"; } };

/**
 * Record result (formerly Accept/close result): the owner's judgement of the attempt, recorded as a private receipt (attempt, inputs, tools, artifact hashes,
 * checks, limitations) that survives Finish removing the worktree. Only accepted releases dependents; every outcome releases the claims.
 */
export function close(task: StepTask, store: WorkflowStore, outcome: RunReceipt["outcome"], limitations: string, checksPassed = true, evidence?: { revision: string; evidence: Record<string, string> }): RunReceipt {
  const s = task.workflow, a = s?.attempt ? store.attempt(s.attempt) : undefined;
  if (!s || !a) throw new Error("No attempt record found for this card.");
  if (!OUTCOMES.includes(outcome) || ["pending", "unknown"].includes(outcome)) throw new Error("Invalid result outcome.");
  if (["blocked", "deferred", "not-applicable"].includes(outcome) && !limitations.trim()) throw new Error("This outcome requires a reason or applicability decision; it is not an accepted result.");
  if (outcome === "accepted" && s.evidenceRequired && (!evidence?.revision || !Object.keys(evidence.evidence).length)) throw new Error("Accepted plan results need exact commit and artifact evidence.");
  if (outcome === "accepted" && !checksPassed) throw new Error("Its checks did not pass, so the result cannot be accepted. Hold or fail it.");
  if (outcome === "accepted") {
    const resources = resourceProblem([task], store);
    if (resources) throw new Error(resources);
  }
  if (outcome === "accepted" && !sameScope(s.scope, a.scope, a.scopeHash)) throw new Error("Scope changed since dispatch; awaiting scope review");
  const refs = referenceProblem(s.refs, a.refs);
  if (outcome === "accepted" && refs) throw new Error(refs);
  const artifacts = Object.fromEntries((a.refs?.outputs ?? []).map((f) => [f, sha(f)]));
  if (outcome === "accepted" && Object.values(artifacts).includes("missing")) throw new Error("A declared output artifact is missing or unreadable. Hold or fail the result.");
  const r: RunReceipt = { attempt: a.id, task: task.id, outcome, inputs: a.refs?.inputs ?? [], tools: a.refs?.tools ?? [],
    artifacts, checks: s.checks ?? [], limitations, at: new Date().toISOString(), ...evidence };
  store.saveReceipt(r);
  Object.assign(a, { state: "ended", endedAt: a.endedAt ?? r.at, outcome }); store.saveAttempt(a);
  store.release(a.id);
  s.outcome = outcome; s.receipt = outcome === "accepted" ? a.id : undefined;
  return r;
}
