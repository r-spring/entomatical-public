import * as crypto from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { readJson, saveJson, withLock } from "./jobs";
import { perPass } from "./sessions";
import { readJson as tryReadJson, tryOr } from "./util";
import { samePath as sameRoot } from "./workspace";

export type Outcome = "pending" | "accepted" | "held" | "blocked" | "deferred" | "not-applicable" | "failed" | "cancelled" | "unknown";
export const OUTCOMES: Outcome[] = ["pending", "accepted", "held", "blocked", "deferred", "not-applicable", "failed", "cancelled", "unknown"];

export interface Scope { operations: string[]; sources: string[]; destinations: string[]; toolVersion: string; bounds: string; expires?: string; binding?: { manifest: string; step: string; candidate: string; evidence: Record<string, string> } }
export interface Step {
  resources: string[]; scope?: Scope; admission?: string[]; blocker?: string;
  refs?: { inputs?: string[]; tools?: string[]; outputs?: string[] };
  checks?: string[]; closure?: boolean; priority?: number; outcome: Outcome; attempt?: string; receipt?: string; evidenceRequired?: boolean;
}
export interface StepTask { id: string; title: string; createdAt: string; sessionId?: string; dependsOn?: string[]; workflow?: Step }
export interface Attempt {
  id: string; task: string; title: string; state: "launching" | "running" | "awaiting-result" | "ended"; sessionId?: string;
  startedAt: string; endedAt?: string; resources: string[]; scope?: Scope; scopeHash?: string; admission?: string[];
  refs?: Step["refs"]; phase?: string; outcome?: Outcome; reason?: string; window: number; owner?: string; boardRoot?: string;
}
export interface RunReceipt {
  attempt: string; task: string; outcome: Exclude<Outcome, "pending" | "unknown">;
  inputs: string[]; tools: string[]; artifacts: Record<string, string>; checks: string[]; limitations: string; at: string;
  revision?: string; evidence?: Record<string, string>;
}
export interface Claim { resource: string; slot: number; attempt: string; task: string; window: number; at: string }
export interface Approval { scopeHash: string; scope: Scope; at: string; touches: number; used: string[] }
export interface Admission { name: string; at: number; expires: number; bootTime: number }

export const RESOURCES = ["local", "remote-payload", "auth-prompt", "catalog-writer", "repair", "cloud", "vm"];
export const resourceOk = (r: string) => RESOURCES.includes(r) || /^selection:[^:]+:.+$/.test(r) || /^named:[a-z0-9][a-z0-9-]{0,79}$/.test(r);
export const capacity = (resource: string, localBudget: number) => resource === "local" ? localBudget : resource === "cloud" || resource === "vm" || !resourceOk(resource) ? 0 : 1;
const WAIT: Record<string, string> = { "remote-payload": "Waiting for remote slot", "catalog-writer": "Waiting for writer", "auth-prompt": "Waiting for the authentication slot", repair: "Waiting for the repair slot" };
const waitText = (resource: string) => WAIT[resource] ?? (resource.startsWith("selection:") ? `Waiting for selection ${resource.slice(10)}` : `Waiting for ${resource}`);
export const interactive = (step: Step | undefined) => !!step && (step.resources.includes("auth-prompt") || !!step.admission?.length);
export const scopeHash = (s: Scope) => crypto.createHash("sha256").update(JSON.stringify([s.operations, s.sources, s.destinations, s.toolVersion, s.bounds, ...(s.binding ? [s.binding] : [])])).digest("hex").slice(0, s.binding ? 64 : 12);
const safe = (s: string) => s.replace(/[^A-Za-z0-9._-]/g, "_");
export const bootTime = () => Date.now() - os.uptime() * 1000;

let attemptsWritten = 0, claimsWritten = 0;
export class WorkflowStore {
  private readonly attemptCache = new Map<string, { stamp: string; value: Attempt }>();
  constructor(readonly dir: string) {}
  private file(kind: string, id: string) { return path.join(this.dir, kind, `${safe(id)}.json`); }
  private read<T>(kind: string, id: string): T | undefined { return tryReadJson<T | undefined>(this.file(kind, id), undefined); }
  private list<T>(kind: string): T[] {
    const dir = path.join(this.dir, kind);
    return !fs.existsSync(dir) ? [] : fs.readdirSync(dir).filter((f) => f.endsWith(".json") && !(kind === "attempts" && f.endsWith(".active-phase.json"))).flatMap((f) => tryOr(() => [readJson<T>(path.join(dir, f))], []));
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
        const st = fs.statSync(full, { bigint: true }), stamp = `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}`, hit = this.attemptCache.get(full);
        if (hit && hit.stamp === stamp) { out.push(hit.value); continue; }
        const value = readJson<Attempt>(full);
        this.attemptCache.set(full, { stamp, value }); out.push(value);
      } catch { this.attemptCache.delete(full); }
    }
    for (const key of this.attemptCache.keys()) if (!seen.has(key)) this.attemptCache.delete(key);
    return out;
  }
  private readonly listed = perPass((key: string): unknown[] => {
    if (!key.endsWith(" claims")) return this.listAttempts();
    const dir = path.join(this.dir, "claims");
    return fs.existsSync(dir) ? fs.readdirSync(dir).flatMap((r) => this.list<Claim>(path.join("claims", r))) : [];
  });
  attempt(id: string) { return this.read<Attempt>("attempts", id); }
  saveAttempt(a: Attempt) { attemptsWritten++; this.attemptCache.delete(this.file("attempts", a.id)); saveJson(this.file("attempts", a.id), a); }
  attempts() { return this.listed(`${attemptsWritten} attempts`) as Attempt[]; }
  receipt(id: string) { return this.read<RunReceipt>("receipts", id); }
  saveReceipt(r: RunReceipt) { saveJson(this.file("receipts", r.attempt), r); }
  approval(scope: Scope) { return this.read<Approval>("approvals", scopeHash(scope)); }
  approve(scope: Scope, touches = 1) {
    const file = this.file("approvals", scopeHash(scope));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    return withLock(file, () => { const a: Approval = { scopeHash: scopeHash(scope), scope, at: new Date().toISOString(), touches, used: [] }; saveJson(file, a); return a; });
  }
  admitted(name: string, now = Date.now(), boot = bootTime()) { const a = this.read<Admission>("admission", name); return !!a && a.expires > now && Math.abs(a.bootTime - boot) < 120_000; }
  admit(name: string, ttlMs: number, now = Date.now(), boot = bootTime()) { saveJson(this.file("admission", name), { name, at: now, expires: now + ttlMs, bootTime: boot } satisfies Admission); }
  claims(): Claim[] { return this.listed(`${claimsWritten} claims`) as Claim[]; }
  claim(resource: string, slots: number, attempt: Attempt, skipResourceCheck = false): boolean {
    if (!resourceOk(resource) || (!skipResourceCheck && resourceProblem([], this))) return false;
    claimsWritten++;
    const dir = path.join(this.dir, "claims", safe(resource));
    fs.mkdirSync(dir, { recursive: true });
    for (let slot = 0; slot < slots; slot++) {
      const file = path.join(dir, `${slot}.json`);
      try { fs.writeFileSync(file, JSON.stringify({ resource, slot, attempt: attempt.id, task: attempt.task, window: attempt.window, at: new Date().toISOString() } satisfies Claim), { flag: "wx" }); }
      catch (e) { const code = (e as NodeJS.ErrnoException).code; if (code === "EEXIST" || (process.platform === "win32" && (code === "EPERM" || code === "EBUSY"))) continue; throw e; }
      if (resource === "local" && fs.readdirSync(dir).filter(name => name.endsWith(".json")).length > slots) { fs.unlinkSync(file); return false; }
      return true;
    }
    return false;
  }
  release(attempt: string, resource?: string) {
    const claims = this.claims(); claimsWritten++;
    for (const c of claims) if (c.attempt === attempt && (!resource || c.resource === resource)) fs.rmSync(path.join(this.dir, "claims", safe(c.resource), `${c.slot}.json`), { force: true });
  }
}

export interface Readiness { state: "ready" | "dependency" | "resource" | "blocked" | "attempt" | "closed"; text: string }
export interface Context { localBudget: number; now?: number; owner?: string; boardRoot?: string; confirmedSession?: (a: Attempt) => boolean; verifyReceipt?: (task: StepTask, receipt: RunReceipt) => string | undefined }

export function resourceProblem(tasks: StepTask[], store: WorkflowStore): string | undefined {
  const valid = (resources: unknown) => Array.isArray(resources) && resources.every((r) => typeof r === "string" && resourceOk(r));
  return tasks.some((t) => t.workflow && !valid(t.workflow.resources)) || store.attempts().some((a) => !valid(a.resources)) || store.claims().some((c) => typeof c.resource !== "string" || !resourceOk(c.resource))
    ? "Workflow resources require explicit reconciliation: unknown or retired resource in stored tasks, attempts or claims" : undefined;
}
const depText = (t: StepTask) => `${t.title}${t.workflow?.receipt ? ` (receipt ${t.workflow.receipt})` : ""}`;
const terminal = (o: Outcome) => !["pending", "unknown"].includes(o);
function authorizationProblem(scope: Scope, now: number): string | undefined {
  if (!scope.expires) return undefined;
  const expires = Date.parse(scope.expires);
  return !Number.isFinite(expires) ? "Authorization expiry is invalid; awaiting scope review" : expires <= now ? "Authorization expired; awaiting scope review" : undefined;
}
const sameScope = (current: Scope | undefined, recorded: Scope | undefined, pin: string | undefined) =>
  (current && scopeHash(current)) === pin && (recorded && scopeHash(recorded)) === pin && current?.expires === recorded?.expires;
const referenceProblem = (current: Step["refs"], dispatched: Step["refs"]) =>
  (["inputs", "tools", "outputs"] as const).some((key) => JSON.stringify(current?.[key] ?? []) !== JSON.stringify(dispatched?.[key] ?? []))
    ? "Input, tool or output references changed since dispatch; awaiting scope review" : undefined;

export function readiness(task: StepTask, tasks: StepTask[], store: WorkflowStore, ctx: Context): Readiness {
  const s = task.workflow;
  if (!s) return { state: "ready", text: "Ready" };
  const resources = resourceProblem([task, ...tasks], store);
  if (resources) return { state: "blocked", text: resources };
  const now = ctx.now ?? Date.now();
  if (s.outcome === "accepted") return { state: "closed", text: `Accepted · receipt ${s.receipt}` };
  if (s.outcome === "held") return { state: "closed", text: `Held (attempt ${s.attempt}): ${store.receipt(s.attempt!)?.limitations || "no reason given"}` };
  if (["blocked", "deferred", "not-applicable"].includes(s.outcome)) return { state: "closed", text: `${s.outcome}: ${store.receipt(s.attempt!)?.limitations || "awaiting a new decision"}` };
  const a = s.attempt ? store.attempt(s.attempt) : undefined;
  if (a && !terminal(s.outcome)) {
    const text = s.outcome === "unknown" ? `Interrupted: attempt ${a.id} has no result yet (${a.reason ?? "no acknowledgement"}). Record its result`
      : a.state === "launching" ? "Starting" : a.state === "running" ? `Running${a.phase ? ` · ${a.phase}` : ""}`
      : a.state === "awaiting-result" ? "Turn finished. Continue the conversation or record its result." : `Session ended: Record its result (attempt ${a.id})`;
    return { state: "attempt", text };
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
    if (cap === 0) return { state: "blocked", text: `${r} compute is unavailable under current workflow policy` };
    const held = claims.filter((c) => c.resource === r).length;
    if (held >= cap) return { state: "resource", text: r === "local" ? `Waiting for a local session slot (${held} of ${cap} in use)` : waitText(r) };
  }
  return { state: "ready", text: "Ready" };
}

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
  if (!sameScope(s.scope, a.scope, a.scopeHash)) return "Scope changed since dispatch; awaiting scope review";
  if (a.scope) {
    const ap = store.approval(a.scope);
    if (!ap || ap.scopeHash !== a.scopeHash || !sameScope(a.scope, ap.scope, a.scopeHash)) return "Scope is not approved for this attempt; awaiting scope review";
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
  const r = readiness({ ...task, workflow: { ...s, attempt: undefined, resources: [], scope: undefined } }, tasks, store, ctx);
  return r.state !== "ready" ? r.text : undefined;
}

export function admit(task: StepTask, store: WorkflowStore, ctx: Context, window = process.pid): Attempt | undefined {
  if (resourceProblem([task], store)) return undefined;
  const s = task.workflow!;
  const a: Attempt = { id: crypto.randomBytes(4).toString("hex"), task: task.id, title: task.title, state: "launching", startedAt: new Date().toISOString(),
    resources: s.resources, scope: s.scope, scopeHash: s.scope && scopeHash(s.scope), admission: s.admission?.slice(), refs: s.refs, window, owner: ctx.owner, boardRoot: ctx.boardRoot };
  let spentApproval: { file: string; scope: Scope } | undefined;
  try {
    for (const r of s.resources) if (!store.claim(r, capacity(r, ctx.localBudget), a, true)) { store.release(a.id); return undefined; }
    if (s.scope) {
      const file = path.join(store.dir, "approvals", `${scopeHash(s.scope)}.json`), scope = s.scope;
      if (!fs.existsSync(file)) { store.release(a.id); return undefined; }
      const spent = withLock(file, () => {
        const ap = store.approval(scope);
        if (!ap || !sameScope(scope, ap.scope, ap.scopeHash) || authorizationProblem(scope, ctx.now ?? Date.now()) || ap.used.length >= ap.touches) return false;
        ap.used.push(a.id); saveJson(file, ap); return true;
      });
      if (!spent) { store.release(a.id); return undefined; }
      spentApproval = { file, scope };
    }
    store.saveAttempt(a);
  } catch (e) {
    if (spentApproval) try {
      withLock(spentApproval.file, () => {
        const ap = store.approval(spentApproval!.scope), idx = ap ? ap.used.indexOf(a.id) : -1;
        if (ap && idx >= 0) { ap.used.splice(idx, 1); saveJson(spentApproval!.file, ap); }
      });
    } catch {}
    store.release(a.id); throw e;
  }
  s.attempt = a.id; s.outcome = "pending"; s.receipt = undefined;
  return a;
}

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

export function mark(task: StepTask, store: WorkflowStore, state: "running" | "ended", unknown?: string) {
  const s = task.workflow, a = s?.attempt ? store.attempt(s.attempt) : undefined;
  if (!s || !a || a.state === "ended" || terminal(s.outcome) || s.outcome === "unknown") return;
  if (state === "running") { a.state = "running"; if (s.evidenceRequired && task.sessionId) a.sessionId ??= task.sessionId; store.saveAttempt(a); return; }
  Object.assign(a, { state: s.evidenceRequired && task.sessionId && !unknown ? "awaiting-result" : "ended", endedAt: new Date().toISOString(), ...(unknown ? { outcome: "unknown", reason: unknown } : {}) }); store.saveAttempt(a);
  if (unknown) s.outcome = "unknown";
  store.release(a.id, "local");
}

export function reopen(task: StepTask, store: WorkflowStore, ctx: Context): string | undefined {
  const s = task.workflow, a = s?.attempt ? store.attempt(s.attempt) : undefined;
  if (!s || !a) return "No attempt to reopen";
  if (a.state !== "ended" && a.state !== "awaiting-result" && (!s.evidenceRequired || a.owner === ctx.owner)) return undefined;
  if (a.resources.includes("local") && !store.claims().some((c) => c.attempt === a.id && c.resource === "local") && !store.claim("local", ctx.localBudget, a)) return "Waiting for a local session slot";
  Object.assign(a, { state: "running", endedAt: undefined, owner: ctx.owner, window: process.pid });
  if (s.outcome === "unknown" || a.outcome === "unknown") { s.outcome = "pending"; a.outcome = undefined; a.reason = undefined; }
  store.saveAttempt(a);
  return undefined;
}

const sha = (f: string) => tryOr(() => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex"), "missing");

export function close(task: StepTask, store: WorkflowStore, outcome: RunReceipt["outcome"], limitations: string, checksPassed = true, evidence?: { revision: string; evidence: Record<string, string> }): RunReceipt {
  const s = task.workflow, a = s?.attempt ? store.attempt(s.attempt) : undefined;
  if (!s || !a) throw new Error("No attempt record found for this card.");
  if (!OUTCOMES.includes(outcome) || ["pending", "unknown"].includes(outcome)) throw new Error("Invalid result outcome.");
  if (["blocked", "deferred", "not-applicable"].includes(outcome) && !limitations.trim()) throw new Error("This outcome requires a reason or applicability decision; it is not an accepted result.");
  if (outcome === "accepted") {
    if (s.evidenceRequired && (!evidence?.revision || !Object.keys(evidence.evidence).length)) throw new Error("Accepted plan results need exact commit and artifact evidence.");
    if (!checksPassed) throw new Error("Its checks did not pass, so the result cannot be accepted. Hold or fail it.");
    const resources = resourceProblem([task], store); if (resources) throw new Error(resources);
    if (!sameScope(s.scope, a.scope, a.scopeHash)) throw new Error("Scope changed since dispatch; awaiting scope review");
    const refs = referenceProblem(s.refs, a.refs); if (refs) throw new Error(refs);
  }
  const artifacts = Object.fromEntries((a.refs?.outputs ?? []).map((f) => [f, sha(f)]));
  if (outcome === "accepted" && Object.values(artifacts).includes("missing")) throw new Error("A declared output artifact is missing or unreadable. Hold or fail the result.");
  const r: RunReceipt = { attempt: a.id, task: task.id, outcome, inputs: a.refs?.inputs ?? [], tools: a.refs?.tools ?? [], artifacts, checks: s.checks ?? [], limitations, at: new Date().toISOString(), ...evidence };
  store.saveReceipt(r);
  Object.assign(a, { state: "ended", endedAt: a.endedAt ?? r.at, outcome }); store.saveAttempt(a);
  store.release(a.id);
  s.outcome = outcome; s.receipt = outcome === "accepted" ? a.id : undefined;
  return r;
}
