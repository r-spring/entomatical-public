// Orchestrator rules: request validation, refusals, membership/caps, prompt prefixes, plan summary, headroom and governed runs. Pure of VS Code and fs.
import * as crypto from "crypto";
import * as path from "path";
import type { Caps, Task } from "./board";
import { inCatalogue, type Catalogue } from "./checks";
import type { StatusRecord } from "./status-line";
import type { Usage } from "./sessions";
import { limitOf } from "./limits";
import { snapshotProblem, type Selection as ProfileSelection } from "./profiles";
import { finished, needsParentIntegration } from "./queue";
import { claudeName } from "./models";
import { CHAT_MAX_TARGETS, CHAT_TEXT_CAP, validateChatTargets } from "./chat-board";
import { errMsg } from "./util";

export const DEFAULT_CAPS: Caps = { open: 4, total: 100, depth: 4, followUps: 3, pending: 3, watchers: 3, perWatcher: 4 };
export function capsFrom(raw: unknown): Caps {
  const r = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const n = (k: keyof Caps, d: number) => (typeof r[k] === "number" && Number.isFinite(r[k] as number) && (r[k] as number) >= 0 ? Math.floor(r[k] as number) : d);
  const pos = (k: keyof Caps) => (typeof r[k] === "number" && Number.isFinite(r[k] as number) && (r[k] as number) > 0 ? { [k]: r[k] as number } : {});
  return { open: n("open", 4), total: n("total", 100), depth: Math.min(8, n("depth", 4)), followUps: n("followUps", 3), pending: n("pending", 3), watchers: n("watchers", 3), perWatcher: n("perWatcher", 4), ...pos("pointsFiveHour"), ...pos("points"), ...(r.mayClaim === 1 ? { mayClaim: 1 } : {}) };
}
export const EXTRA_CAPS = ["pointsFiveHour", "points", "mayClaim"];

export const RUNTIMES = ["claude", "codex", "grok", "antigravity"] as const;
export type Runtime = typeof RUNTIMES[number];
export const OPS = ["add", "send", "receive", "chat-post", "stop", "resume", "done", "cancel", "adopt", "rebind", "ready", "note", "plan", "discard", "switch", "finish", "screen", "type",
  "claim", "claim-tree", "request-takeover", "transfer", "handoff", "turn-done", "submit", "integrate", "readiness", "council", "read", "approve", "deny", "ui", "new-task", "run-plan"] as const;
export type Op = typeof OPS[number];
export const UI_ACTIONS = ["open", "rename", "generateTitle", "writeHandoff", "switchAccount", "asana", "obsidian", "subtask", "done", "reopen", "createPr",
  "merge", "discard", "delete", "pauseRun", "resumeRun", "stopRun", "archiveRun", "finish"] as const;
export type UiAction = typeof UI_ACTIONS[number];
export const UI_VERBS: Record<UiAction, string> = { open: "focus", rename: "rename", generateTitle: "generate-title", writeHandoff: "write-handoff", switchAccount: "switch-account", asana: "asana-task", obsidian: "obsidian-note", subtask: "new-subtask", done: "mark-done", reopen: "reopen", createPr: "create-pull-request", merge: "merge", discard: "discard-worktree", delete: "delete-task", pauseRun: "pause-run", resumeRun: "resume-run", stopRun: "stop-run", archiveRun: "archive-run", finish: "finish" };
export const UI_LABELS: Record<UiAction, string> = { open: "Focus", rename: "Rename", generateTitle: "Generate title", writeHandoff: "Write handoff", switchAccount: "Switch account", asana: "Asana task", obsidian: "Obsidian note", subtask: "New subtask", done: "Mark done", reopen: "Reopen", createPr: "Create Pull Request", merge: "Merge", discard: "Discard worktree", delete: "Delete task", pauseRun: "Pause run", resumeRun: "Resume run", stopRun: "Stop run", archiveRun: "Archive run", finish: "Finish" };
export const UI_ENDING: readonly UiAction[] = ["done", "finish", "merge", "discard", "delete", "stopRun", "archiveRun"];
export const uiAsksUser = (action: UiAction, account?: string | null) =>
  ["finish", "merge", "discard", "delete", "stopRun", "archiveRun", "createPr", "asana", "obsidian", "subtask"].includes(action) || (action === "switchAccount" && !account);
const OP_ALIASES: Partial<Record<string, Op>> = { handoff: "transfer" };
export interface RunPolicy { allow: string[]; deny: string[]; noSync: boolean }
export const normalizeModel = (model: string) => claudeName(model);
export interface Request {
  v: 1; op: Op; by: string; session: string | null; at: string; nonce: string;
  title?: string; prompt?: string; parent?: string | null; account?: string | null; model?: string | null; effort?: string | null; permission?: string | null;
  planner?: string | null; plannerEffort?: string | null; executor?: string | null; executorEffort?: string | null;
  completion?: { commands: string[]; doneWhen?: string; goal?: string; conditions?: { text: string; evidence: string; check: string; basis: string }[] } | null; autoRule?: boolean; after?: string[]; start?: "auto" | "manual"; mayOpen?: boolean;
  id?: string; text?: string; self?: true; inferredEditor?: true; runtime?: Runtime;
  lines?: number; keys?: string[]; enter?: boolean; override?: boolean; role?: "judge" | "scribe" | "research"; judge?: boolean; watch?: string[]; caps?: Partial<Caps>;
  planFirst?: boolean; handoff?: string; attach?: string[]; file?: string; setup?: Record<string, unknown>; preview?: boolean; policy?: RunPolicy;
  reason?: string; to?: string; protocol?: number; profile?: string; assignment?: Assignment; delegate?: Partial<Delegation>;
  head?: string; base?: string; summary?: string; files?: string[]; claimedChecks?: string[]; limitations?: string; decisions?: string[]; covers?: string[];
  action?: "convene" | "reconcile" | "retry" | "show" | UiAction; checkpoint?: string; member?: string; dispositions?: unknown[]; turns?: number;
  targets?: string[]; priority?: boolean;
}
const ID = /^[0-9a-f]{6}$/;
export const TYPE_KEYS = ["enter", "escape", "tab", "shift-tab", "backspace", "up", "down", "right", "left", "ctrl-c", "ctrl-d", "ctrl-l", "ctrl-u", "ctrl-o", "ctrl-r", "ctrl-t"];
const FIELDS: Record<Op, string[]> = {
  add: ["title", "prompt", "parent", "account", "model", "effort", "permission", "planner", "plannerEffort", "executor", "executorEffort", "completion", "autoRule", "after", "start", "mayOpen", "runtime", "role", "judge", "watch", "profile", "assignment", "delegate"],
  send: ["id", "text", "inferredEditor"], receive: ["inferredEditor"], "chat-post": ["text", "targets", "priority", "inferredEditor"], stop: ["id"], resume: ["id"], done: ["id"], cancel: ["id"], adopt: ["id"], rebind: [], ready: [], note: ["text"], plan: ["caps", "policy"],
  discard: ["id"], switch: ["id", "account"], finish: ["self", "id"], screen: ["id", "lines"], type: ["id", "text", "keys", "enter", "override"],
  claim: ["id", "reason"], "claim-tree": ["id", "reason"], "request-takeover": ["id", "reason"], transfer: ["id", "self", "to", "reason"], handoff: ["id", "self", "to", "reason"], "turn-done": [],
  submit: ["head", "base", "summary", "files", "claimedChecks", "limitations", "decisions", "covers"], integrate: ["id"], readiness: ["id"], council: ["action", "checkpoint", "member", "dispositions"],
  read: ["id", "turns"], approve: ["id"], deny: ["id"], ui: ["id", "action", "title", "account"], "new-task": ["title", "prompt", "account", "model", "effort", "permission", "runtime", "start", "planFirst", "handoff", "attach"], "run-plan": ["file", "setup", "preview"],
};
const COMMON = ["v", "op", "by", "session", "at", "nonce", "protocol"];
export const PROMPT_CAP = 24_000, TITLE_CAP = 200;

const CTL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/, ONE_LINE_BREAK = /[\r\n\u2028\u2029]/;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const unknownKey = (o: Record<string, unknown>, allowed: readonly string[]) => Object.keys(o).find((k) => !allowed.includes(k));
const fitsCp = (v: unknown, cap: number): v is string => typeof v === "string" && [...v].length <= cap;
const fail: (msg: string) => never = (msg) => { throw new Error(msg); };
const pick = (rules: [unknown, string | (() => string | undefined)][]): string | undefined => {
  for (const [cond, msg] of rules) if (cond) { const r = typeof msg === "function" ? msg() : msg; if (r) return r; }
  return undefined;
};
const assertRules = (rules: [unknown, string | (() => string | undefined)][]) => { const m = pick(rules); if (m) fail(m); };
const reqStr = (r: Record<string, unknown>, op: string, k: string, cap: number, required: boolean): string | undefined => {
  const v = r[k];
  if (v === undefined || v === null) return required ? fail(`${op} needs ${k}`) : undefined;
  if (typeof v !== "string") fail(`${k} must be text`);
  assertRules([
    [required && !v.trim(), `${op} needs ${k}`],
    [v.length > cap, `${k} is longer than ${cap} characters`],
    [CTL.test(v), `${k} contains control characters`],
  ]);
  return v;
};
const reqList = (r: Record<string, unknown>, k: string, max: number, cap: number, ctl = /[\x00-\x1f\x7f]/, msg?: string): string[] | undefined => {
  const v = r[k];
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || v.length > max || !v.every((x) => typeof x === "string" && x.trim() && x.length <= cap && !ctl.test(x))) fail(msg ?? `${k} must be a list of up to ${max} texts`);
  return (v as string[]).map((x) => x.trim());
};
const reqId = (r: Record<string, unknown>, op: string, k: string, required: boolean, badMsg = `${k} is not a card id`) => {
  const v = reqStr(r, op, k, 6, required);
  return v !== undefined && !ID.test(v) ? fail(badMsg) : v;
};
const reqBool = (r: Record<string, unknown>, k: string): boolean | undefined => r[k] === undefined ? undefined : typeof r[k] === "boolean" ? r[k] as boolean : fail(`${k} must be true or false`);
const reqInt = (r: Record<string, unknown>, k: string, min: number, max: number): number | undefined =>
  r[k] === undefined ? undefined : typeof r[k] === "number" && Number.isInteger(r[k]) && r[k] >= min && r[k] <= max ? r[k] as number : fail(`${k} must be a whole number from ${min} to ${max}`);
const reqSelfOrId = (r: Record<string, unknown>, op: string, req: Request, missingIdMsg?: string) => {
  if (r.self === true) { if (r.id !== undefined) fail(`${op} takes a card id or self, not both`); req.self = true; return; }
  if (r.self !== undefined) fail("self must be true");
  req.id = reqId(r, op, "id", !missingIdMsg) ?? fail(missingIdMsg!);
};
const TASK_OPT_STRS: [string, number][] = [["account", 200], ["model", 40], ["effort", 20], ["permission", 20], ["planner", 40], ["plannerEffort", 20], ["executor", 40], ["executorEffort", 20]];
const SUBMIT_LISTS: [string, number, number][] = [["files", 200, 400], ["claimedChecks", 20, 400], ["decisions", 10, 500], ["covers", 40, 40]];

function validateCompletion(raw: unknown): Request["completion"] {
  if (raw === undefined || raw === null) return null;
  if (!isObj(raw)) throw new Error("completion must be an object or null");
  const bad = unknownKey(raw, ["commands", "doneWhen", "goal", "conditions"]);
  assertRules([
    [bad, () => `Unknown completion field "${bad}"`],
    [!Array.isArray(raw.commands) || raw.commands.length > 10 || !raw.commands.every((x) => fitsCp(x, 400)), "completion.commands must be an array of up to ten strings of at most 400 characters"],
    ...(["doneWhen", "goal"] as const).map((k): [boolean, string] => [raw[k] !== undefined && !fitsCp(raw[k], 1000), `completion.${k} must be text of at most 1000 characters`]),
  ]);
  const out: NonNullable<Request["completion"]> = { commands: raw.commands as string[], ...(typeof raw.doneWhen === "string" ? { doneWhen: raw.doneWhen } : {}), ...(typeof raw.goal === "string" ? { goal: raw.goal } : {}) };
  if (raw.conditions === undefined) return out;
  if (!Array.isArray(raw.conditions) || !raw.conditions.length || raw.conditions.length > 12) fail("completion.conditions must be an array of one to twelve conditions");
  out.conditions = raw.conditions.map((x, i) => {
    const at = `completion.conditions[${i}]`;
    if (!isObj(x)) throw new Error(`${at} must be an object`);
    const uk = unknownKey(x, ["text", "check", "evidence"]);
    assertRules([[uk, () => `Unknown field ${at}.${uk}`], [!fitsCp(x.text, 400) || !x.text.trim(), `${at}.text must be nonblank text of at most 400 characters`], [x.check !== undefined && !fitsCp(x.check, 80), `${at}.check must be text of at most 80 characters`], [x.evidence !== undefined && !fitsCp(x.evidence, 400), `${at}.evidence must be text of at most 400 characters`]]);
    return { text: (x.text as string).replace(/\s+/g, " ").trim(), evidence: (typeof x.evidence === "string" ? x.evidence : "").replace(/\s+/g, " ").trim(), check: (typeof x.check === "string" ? x.check : "").trim(), basis: "delegated" };
  });
  return out;
}

function validateAddLike(r: Record<string, unknown>, op: "add" | "new-task", request: Request) {
  const str = (k: string, cap: number, req: boolean) => reqStr(r, op, k, cap, req);
  if (op === "new-task") {
    request.handoff = str("handoff", 1000, false); request.attach = reqList(r, "attach", 20, 1000);
    if (reqBool(r, "planFirst")) request.planFirst = true;
    if (!str("prompt", PROMPT_CAP, false)?.trim() && !request.handoff) fail("new-task needs a prompt or a handoff");
  }
  request.title = str("title", TITLE_CAP, op === "add")?.trim() ?? ""; request.prompt = str("prompt", PROMPT_CAP, op === "add") ?? "";
  if (ONE_LINE_BREAK.test(request.title)) fail("title must be one line: it holds a line break");
  request.parent = reqId(r, op, "parent", false, "parent is not a card id") ?? null;
  for (const [k, cap] of TASK_OPT_STRS) (request as unknown as Record<string, unknown>)[k] = str(k, cap, false) ?? null;
  request.completion = validateCompletion(r.completion); request.autoRule = r.autoRule === true; request.mayOpen = r.mayOpen === true;
  assertRules([
    [r.after !== undefined && (!Array.isArray(r.after) || r.after.length > 20 || !r.after.every((x) => typeof x === "string" && ID.test(x))), "after must be a list of card ids"],
    [r.start !== undefined && r.start !== "auto" && r.start !== "manual", "start must be auto or manual"],
    [r.role !== undefined && !["judge", "scribe", "research"].includes(String(r.role)), "role must be judge, scribe or research"],
    [r.watch !== undefined && (!Array.isArray(r.watch) || !r.watch.length || r.watch.length > 20 || !r.watch.every((id) => typeof id === "string" && ID.test(id)) || new Set(r.watch).size !== r.watch.length), "watch must be a nonempty list of distinct card ids"],
  ]);
  request.after = (r.after as string[] | undefined) ?? []; request.start = (r.start as "auto" | "manual" | undefined) ?? "auto";
  if (r.role) request.role = r.role as Request["role"];
  const judge = reqBool(r, "judge"); if (judge !== undefined) request.judge = judge;
  if (r.watch) request.watch = r.watch as string[];
  assertRules([
    [request.watch && (!request.mayOpen || request.role), "watch needs --may-open and cannot be a fixed role"],
    [request.role && request.mayOpen, "A fixed role cannot open cards"], [request.role && request.judge, "A fixed role cannot itself request judgment"],
    [r.runtime !== undefined && !(RUNTIMES as readonly unknown[]).includes(r.runtime), () => `runtime must be ${RUNTIMES.slice(0, -1).join(", ")} or ${RUNTIMES.at(-1)}`],
  ]);
  if (r.runtime) request.runtime = r.runtime as Runtime;
  if (request.model && request.runtime === "claude") request.model = normalizeModel(request.model);
  if (r.profile !== undefined) request.profile = str("profile", 300, true)!.trim();
  if (r.assignment !== undefined) {
    const a = r.assignment;
    if (!isObj(a)) throw new Error("assignment must be an object");
    const bad = unknownKey(a, ["key", "outcome", "owns", "acceptance", "evidence", "returns"]);
    assertRules([
      [bad, () => `Unknown assignment field "${bad}"`],
      [typeof a.key !== "string" || !/^[A-Za-z0-9._-]{1,64}$/.test(a.key), "assignment.key must be 1 to 64 letters, digits, dot, dash or underscore"],
      [typeof a.outcome !== "string" || !a.outcome.trim() || a.outcome.length > 1000, "assignment.outcome must be a text of up to 1000 characters"],
      [typeof a.outcome === "string" && CTL.test(a.outcome), "assignment.outcome contains control characters"],
      [a.returns !== undefined && (typeof a.returns !== "string" || a.returns.length > 500 || CTL.test(a.returns)), "assignment.returns must be a text of up to 500 characters without control characters"],
    ]);
    const sub = (k: string, max: number, cap: number) => reqList(a, k, max, cap, CTL, `assignment.${k} must be a list of up to ${max} texts without control characters`);
    const owns = sub("owns", 20, 200), acceptance = sub("acceptance", 20, 40), evidence = sub("evidence", 10, 200);
    request.assignment = { key: a.key as string, outcome: (a.outcome as string).trim(), ...(owns ? { owns } : {}), ...(acceptance ? { acceptance } : {}), ...(evidence ? { evidence } : {}), ...(typeof a.returns === "string" && a.returns.trim() ? { returns: a.returns.trim() } : {}) };
  }
  if (r.delegate !== undefined) {
    const d = r.delegate;
    if (!isObj(d) || unknownKey(d, ["allowed", "defaultChild", "depth"])) throw new Error("delegate takes allowed, defaultChild and depth");
    assertRules([[d.allowed !== undefined && (!Array.isArray(d.allowed) || d.allowed.length > 20 || !d.allowed.every((x) => typeof x === "string" && x.length <= 300)), "delegate.allowed must be a list of profile refs"], [d.defaultChild !== undefined && typeof d.defaultChild !== "string", "delegate.defaultChild must be a profile ref"], [d.depth !== undefined && !Number.isInteger(d.depth), "delegate.depth must be a whole number"], [!request.mayOpen, "delegate needs --may-open: a worker opens no cards"]]);
    request.delegate = { ...(d.allowed ? { allowed: d.allowed as string[] } : {}), ...(typeof d.defaultChild === "string" ? { defaultChild: d.defaultChild } : {}), ...(d.depth !== undefined ? { depth: d.depth as number } : {}) };
  }
}

const VALIDATE_OP: Partial<Record<Op, (r: Record<string, unknown>, req: Request, op: Op) => void>> = {
  "run-plan": (r, req, op) => { req.file = reqStr(r, op, "file", 1000, true)!.trim(); if (r.setup !== undefined && (!isObj(r.setup) || JSON.stringify(r.setup).length > 100_000)) fail("setup must be an object of at most 100000 characters"); if (r.setup) req.setup = r.setup as Record<string, unknown>; if (reqBool(r, "preview")) req.preview = true; },
  submit: (r, req, op) => {
    req.head = reqStr(r, op, "head", 64, true)!.trim(); if (!/^[0-9a-f]{7,64}$/.test(req.head)) fail("head must be a commit id");
    const base = reqStr(r, op, "base", 64, false)?.trim(); if (base !== undefined) { if (!/^[0-9a-f]{7,64}$/.test(base)) fail("base must be a commit id"); req.base = base; }
    req.summary = reqStr(r, op, "summary", 4000, true)!.trim();
    for (const [k, max, cap] of SUBMIT_LISTS) { const v = reqList(r, k, max, cap); if (v) (req as unknown as Record<string, unknown>)[k] = v; }
    const lim = reqStr(r, op, "limitations", 2000, false)?.trim(); if (lim) req.limitations = lim;
  },
  council: (r, req, op) => {
    if (!["convene", "reconcile", "retry", "show"].includes(r.action as string)) fail("council action must be convene, reconcile, retry or show");
    req.action = r.action as Request["action"];
    const cp = reqStr(r, op, "checkpoint", 20, req.action !== "show");
    if (cp !== undefined) { if (!["plan", "milestone", "final"].includes(cp)) fail("checkpoint must be plan, milestone or final"); req.checkpoint = cp; }
    if (req.action === "retry") req.member = reqStr(r, op, "member", 40, true)!.trim();
    if (req.action === "reconcile") {
      if (!Array.isArray(r.dispositions) || !r.dispositions.length || r.dispositions.length > 100 || JSON.stringify(r.dispositions).length > 100_000) fail("reconcile needs dispositions: a list of 1 to 100 (finding, disposition, evidence, rationale)");
      req.dispositions = r.dispositions as unknown[];
    } else if (r.dispositions !== undefined) fail("dispositions belong to council reconcile");
    if (req.action !== "retry" && r.member !== undefined) fail("member belongs to council retry");
  },
  plan: (r, req) => {
    if (r.caps !== undefined) {
      if (!isObj(r.caps)) throw new Error("caps must be an object");
      for (const [k, v] of Object.entries(r.caps)) if (![...Object.keys(DEFAULT_CAPS), ...EXTRA_CAPS].includes(k) || typeof v !== "number" || !Number.isFinite(v) || v < 0 || !Number.isInteger(v)) fail(`Invalid cap ${k}`);
      if ((r.caps.depth as number) > 8) fail("depth must be at most 8");
      if (r.caps.mayClaim !== undefined && (r.caps.mayClaim as number) > 1) fail("mayClaim must be 0 or 1");
      req.caps = r.caps as Partial<Caps>;
    }
    if (r.policy !== undefined) {
      const p = r.policy as RunPolicy;
      if (!p || typeof p !== "object" || Object.keys(p).some((k) => !["allow", "deny", "noSync"].includes(k)) || ![p.allow, p.deny].every((a) => Array.isArray(a) && a.length <= 30 && a.every((s) => typeof s === "string" && s.length <= 200)) || typeof p.noSync !== "boolean") fail("policy needs allow/deny string lists and noSync boolean");
      req.policy = p;
    }
  },
  rebind: (_r, req) => { if (!req.session?.trim()) fail("rebind needs this session's identity"); },
  receive: () => {}, ready: () => {}, "turn-done": () => {},
  note: (r, req, op) => { req.text = reqStr(r, op, "text", 1000, true)!.trim(); },
  finish: (r, req, op) => { reqSelfOrId(r, op, req, "finish needs self: true (your own card's run) or the id of a card whose work has landed"); },
  ui: (r, req, op) => {
    req.id = reqId(r, op, "id", true)!;
    if (typeof r.action !== "string" || !(UI_ACTIONS as readonly string[]).includes(r.action)) fail(`action must be one of: ${UI_ACTIONS.join(", ")}`);
    req.action = r.action as UiAction;
    if (r.title !== undefined) { if (req.action !== "rename") fail("title goes with rename only"); req.title = reqStr(r, op, "title", TITLE_CAP, true)!.trim(); if (ONE_LINE_BREAK.test(req.title)) fail("title must be one line: it holds a line break"); }
    if (r.account !== undefined) { if (req.action !== "switchAccount") fail("account goes with switchAccount only"); req.account = reqStr(r, op, "account", 200, true)!.trim(); }
  },
  transfer: (r, req, op) => { reqSelfOrId(r, op, req); req.to = reqId(r, op, "to", true)!; const reason = reqStr(r, op, "reason", 500, false)?.trim(); if (reason) req.reason = reason; },
  send: (r, req, op) => { req.id = reqId(r, op, "id", true)!; req.text = reqStr(r, op, "text", PROMPT_CAP, true)!; },
  "chat-post": (r, req, op) => {
    req.text = reqStr(r, op, "text", CHAT_TEXT_CAP, true)!.trim();
    const prio = reqBool(r, "priority");
    if (prio !== undefined) req.priority = prio;
    if (r.targets !== undefined && r.targets !== null) {
      if (!Array.isArray(r.targets) || r.targets.length > CHAT_MAX_TARGETS || !r.targets.every((x) => typeof x === "string" && ID.test(x))) {
        fail(`targets must be a list of up to ${CHAT_MAX_TARGETS} card ids`);
      }
      req.targets = [...new Set(r.targets as string[])];
    }
    if (req.priority && !req.targets?.length) fail("chat-post: priority messages require explicit parent card target(s), never all");
  },
  switch: (r, req, op) => { req.id = reqId(r, op, "id", true)!; req.account = reqStr(r, op, "account", 200, true)!.trim(); },
  screen: (r, req, op) => { req.id = reqId(r, op, "id", true)!; const l = reqInt(r, "lines", 1, 500); if (l !== undefined) req.lines = l; },
  read: (r, req, op) => { req.id = reqId(r, op, "id", true)!; const t = reqInt(r, "turns", 1, 20); if (t !== undefined) req.turns = t; },
  type: (r, req, op) => {
    req.id = reqId(r, op, "id", true)!; req.text = reqStr(r, op, "text", 8000, false);
    if (r.keys !== undefined) { if (!Array.isArray(r.keys) || r.keys.length > 20 || r.keys.some((k) => typeof k !== "string" || !TYPE_KEYS.includes(k))) fail(`keys must be up to 20 of: ${TYPE_KEYS.join(", ")}`); req.keys = r.keys as string[]; }
    for (const k of ["enter", "override"] as const) { const b = reqBool(r, k); if (b !== undefined) req[k] = b; }
    if (!req.text && !req.keys?.length && !req.enter) fail("type needs text, keys or enter");
  },
};
for (const op of ["claim", "claim-tree", "request-takeover"] as const) VALIDATE_OP[op] = (r, req) => { req.id = reqId(r, op, "id", true)!; req.reason = reqStr(r, op, "reason", 500, true)!.trim(); };

export function validateRequest(raw: unknown, nonce: string): { request: Request } | { error: string } {
  const e = (error: string) => ({ error });
  if (!isObj(raw)) return e("Not a request object");
  const badPre = pick([
    [raw.v !== 1, "Unknown request version"],
    [typeof raw.op !== "string" || !(OPS as readonly string[]).includes(raw.op as string), () => `Unknown op ${String(raw.op)}`],
    [typeof raw.by !== "string" || !ID.test(raw.by as string), "Missing by: run this from a task session (ENTOMATICAL_TASK)"],
    [raw.session !== undefined && raw.session !== null && typeof raw.session !== "string", "session must be a string"],
    [typeof raw.session === "string" && raw.session.length > 200, "session is longer than 200 characters"],
    [typeof raw.session === "string" && /[\r\n\x00-\x1f\x7f]/.test(raw.session), "session contains control characters"],
  ]);
  if (badPre) return e(badPre);
  const op = OP_ALIASES[raw.op as string] ?? raw.op as Op, bad = Object.keys(raw).find((k) => !COMMON.includes(k) && !FIELDS[op].includes(k));
  if (bad) return e(`Unknown field "${bad}" for ${op}`);
  if (raw.protocol !== undefined && (!Number.isInteger(raw.protocol) || (raw.protocol as number) < 1)) return e("protocol must be a whole number");
  if (raw.inferredEditor !== undefined && raw.inferredEditor !== true) return e("inferredEditor must be true");
  try {
    const request: Request = { v: 1, op, by: raw.by as string, session: typeof raw.session === "string" ? raw.session : null, at: typeof raw.at === "string" ? raw.at : new Date().toISOString(), nonce,
      ...(raw.protocol !== undefined ? { protocol: raw.protocol as number } : {}), ...(raw.inferredEditor === true ? { inferredEditor: true as const } : {}) };
    if (op === "add" || op === "new-task") validateAddLike(raw, op, request);
    else if (VALIDATE_OP[op]) VALIDATE_OP[op]!(raw, request, op);
    else request.id = reqId(raw, op, "id", true)!;
    return { request };
  } catch (err) { return e(errMsg(err)); }
}

interface Lookup { get(id: string): Task | undefined; has(id: string): boolean }
interface TaskGraph { objs: Task[]; ids: string[]; opened: (string | undefined)[]; parents: (string | undefined)[]; pos: Map<string, number>; byId: Lookup; children: Map<string, Task[]>; runs: Map<string, { ids: Set<string>; cards: Task[] }>; dup: boolean }
const graphs = new WeakMap<Task[], TaskGraph>();

function buildGraph(tasks: Task[]): TaskGraph {
  const n = tasks.length;
  const get = (id: string): Task | undefined => {
    const i = g.pos.get(id);
    if (i === undefined) return tasks.find((t) => t.id === id);
    const t = tasks[i];
    return t === g.objs[i] && t.id === id ? t : buildGraph(tasks).byId.get(id);
  };
  const g: TaskGraph = { objs: tasks.slice(), ids: new Array(n), opened: new Array(n), parents: new Array(n), pos: new Map(), byId: { get, has: (id) => get(id) !== undefined }, children: new Map(), runs: new Map(), dup: false };
  for (let i = 0; i < n; i++) {
    const t = tasks[i];
    g.ids[i] = t.id; g.opened[i] = t.openedBy; g.parents[i] = t.parentId;
    if (g.pos.has(t.id)) g.dup = true; else g.pos.set(t.id, i);
    if (t.openedBy) (g.children.get(t.openedBy) ?? g.children.set(t.openedBy, []).get(t.openedBy)!).push(t);
  }
  graphs.set(tasks, g);
  return g;
}
const taskIndex = (tasks: Task[]) => { const g = graphs.get(tasks); return g && g.objs.length === tasks.length ? g : buildGraph(tasks); };
function taskGraph(tasks: Task[]): TaskGraph {
  const old = graphs.get(tasks), n = tasks.length;
  if (old && old.objs.length === n && tasks.every((t, i) => t === old.objs[i] && t.id === old.ids[i] && t.openedBy === old.opened[i] && t.parentId === old.parents[i])) return old;
  return buildGraph(tasks);
}
function runOf(g: TaskGraph, rootId: string): { ids: Set<string>; cards: Task[] } {
  const hit = g.runs.get(rootId);
  if (hit) return hit;
  const inRun = new Set([rootId]), stack = [rootId];
  while (stack.length) for (const t of g.children.get(stack.pop()!) ?? []) if (!inRun.has(t.id)) { inRun.add(t.id); stack.push(t.id); }
  inRun.delete(rootId);
  const run = { ids: inRun, cards: inRun.size ? g.objs.filter((t) => t.id !== rootId && inRun.has(t.id)) : [] };
  g.runs.set(rootId, run);
  return run;
}
const topIn = (g: TaskGraph, task: Task): Task => {
  const seen = new Set<string>();
  for (let t = task; ; ) { const up = t.openedBy ? g.byId.get(t.openedBy) : undefined; if (!up || seen.has(up.id)) return t; seen.add(t.id); t = up; }
};
const subtaskRefusal = (verb: string, target: Task) => `${verb}: card ${target.id} is a subtask of ${target.openedBy}; only the cards above it control it`;
const primaryOnly = (verb: string, by: Task) => `${verb}: card ${by.id} is a subtask of ${by.openedBy}; only a primary card (one with no parent) acts on cards outside its own tree`;
/**
 * Every card above it, by who opened each, is on the board and cancelled or Done: nothing controls it any more, so a primary card the user
 * directs may stop or cancel it (the user, 15 December 2026: "why won't it let you kill or cancel other cards directly?"). An opener that is
 * missing does not count: unknown is not ended.
 */
function orphanIn(g: TaskGraph, task: Task): boolean {
  const seen = new Set([task.id]);
  for (let t = task; t.openedBy;) {
    const up = g.byId.get(t.openedBy);
    if (!up || seen.has(up.id) || !(up.cancelled || up.status === "done")) return false;
    seen.add(up.id); t = up;
  }
  return seen.size > 1;
}
const ORPHAN_OPS = new Set<string>(["stop", "cancel"]);
function ancestorsIn(g: TaskGraph, task: Task): Task[] {
  const out: Task[] = [], seen = new Set([task.id]);
  for (let t: Task | undefined = task; t?.parentId && out.length < 20;) {
    const p = g.byId.get(t.parentId);
    if (!p || seen.has(p.id)) break;
    seen.add(p.id); out.push(p); t = p;
  }
  return out;
}
const runRootIn = (g: TaskGraph, task: Task) => task.orchestrator ? g.byId.get(task.orchestrator.root ?? task.id) ?? task : undefined;
const depthIn = (g: TaskGraph, task: Task) => { let d = 0; for (let t: Task | undefined = task; t?.openedBy && d < 10; d++) t = g.byId.get(t.openedBy); return d; };
const masterIn = (g: TaskGraph, task: Task) => { let t: Task | undefined = task; for (let i = 0; t?.openedBy && i < 10; i++) t = g.byId.get(t.openedBy); return t; };

export const ancestorsOf = (task: Task, tasks: Task[]) => ancestorsIn(taskIndex(tasks), task);
export const runRoot = (task: Task, tasks: Task[]) => runRootIn(taskIndex(tasks), task);
export const runCards = (rootId: string, tasks: Task[]) => runOf(taskGraph(tasks), rootId).cards.slice();
export const depthOf = (task: Task, tasks: Task[]) => depthIn(taskIndex(tasks), task);
export const masterOf = (task: Task, tasks: Task[]) => masterIn(taskIndex(tasks), task);
export const adHocRun = (root?: Task) => !!root?.orchestrator?.adHoc && !root.plan && !root.planRun && !root.governed;
export const canRunChildren = (root?: Task) => !!root?.approved || adHocRun(root);

export function planCapacityWait(task: Task, tasks: Task[], starting?: (id: string) => boolean): string | undefined {
  const g = taskGraph(tasks), root = task.openedBy ? masterIn(g, task) : undefined;
  if (!root?.planRun || !root.orchestrator) return undefined;
  const parents = new Set<string>();
  for (let id = task.openedBy; id && !parents.has(id); id = g.byId.get(id)?.openedBy) parents.add(id);
  const open = runOf(g, root.id).cards.filter((t) => t.id !== task.id && !parents.has(t.id) && !t.cancelled && t.status !== "done"
    && (!!t.sessionId || t.cardTerminalStarted || t.status === "running" || t.status === "needs-input" || starting?.(t.id))).length;
  const cap = root.orchestrator.caps.open;
  return open >= cap ? `Waiting for run capacity (${open} of ${cap} open)` : undefined;
}

export interface RightsContext {
  enabled: boolean; now: number; lastRequestAt: Map<string, number>; rateMs?: number;
  live?: (task: Task) => boolean; starting?: (id: string) => boolean; unprocessed: (by: string) => number;
  capsOf: (root: Task) => Caps; catalogue?: Catalogue; accountSignedIn: (name: string) => boolean;
  accountUsage: (name: string | null) => Usage | undefined; accountLimitRefusal?: (name: string, model?: string) => string | undefined;
  models: string[]; efforts: string[]; permissions: string[]; provider?: Runtime; everReady?: (task: Task) => boolean;
  alive?: (task: Task) => boolean; wallNow?: number; idleSince?: (task: Task) => number; claimGraceMs?: number;
  menu?: () => { asana: boolean; obsidian: boolean; github: boolean };
}

export interface Transfer { op: "takeover" | "transfer" | "handoff"; via: "claim" | "claim-tree" | "request" | "transfer" | "handoff" | "operator" | "adopt"; id: string; from: string | null; to: string; by: string; reason?: string; approvedBy?: string; at: string }
export const isTransferOp = (op: string | undefined) => op === "transfer" || op === "handoff";
export const CLAIM_GRACE_MS = 30 * 60_000, CLAIM_HOLD_MS = 60 * 60_000;
const hhmm = (ms: number) => new Date(ms).toISOString().slice(11, 16) + " UTC";
const agoText = (ms: number, now: number) => { const m = Math.max(0, Math.round((now - ms) / 60_000)); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
const wall = (ctx: RightsContext) => ctx.wallNow ?? Date.now();
const idleFrom = (t: Task, ctx: RightsContext) => ctx.idleSince?.(t) ?? (Date.parse(t.statusAt ?? t.updatedAt) || 0);
export const isLive = (t: Task, ctx: RightsContext) => t.status === "running" || !!(ctx.alive ?? ctx.live)?.(t);
function holdersIn(g: TaskGraph, task: Task): { id: string; task?: Task }[] {
  const out: { id: string; task?: Task }[] = [], seen = new Set([task.id]);
  for (let id = task.openedBy; id && !seen.has(id) && out.length < 12;) { seen.add(id); const t = g.byId.get(id); out.push({ id, task: t }); id = t?.openedBy; }
  if (task.watchedBy && !seen.has(task.watchedBy)) out.push({ id: task.watchedBy, task: g.byId.get(task.watchedBy) });
  return out;
}
export const holderIdle = (t: Task | undefined, ctx: RightsContext, grace: number) => !t || t.status === "done" || t.cancelled || (!isLive(t, ctx) && wall(ctx) - idleFrom(t, ctx) >= grace);
export const holderState = (t: Task | undefined, ctx: RightsContext) =>
  !t ? "no longer on the board" : t.cancelled ? "cancelled"
    : t.status === "done" ? `done ${agoText(Date.parse(t.statusAt ?? t.updatedAt) || 0, wall(ctx))}`
    : isLive(t, ctx) ? (t.status === "running" ? "running" : `${t.status}, session live`)
    : `${t.status}, idle since ${agoText(idleFrom(t, ctx), wall(ctx))}`;
const askHint = (id: string) => `Ask with \`board.js request-takeover ${id} --reason "..."\``;
const heldClaim = (t: Task, ctx: RightsContext): Transfer | undefined => {
  const last = t.transfers?.at(-1);
  return last && (last.via === "claim" || last.via === "claim-tree") && wall(ctx) - Date.parse(last.at) < CLAIM_HOLD_MS ? last : undefined;
};
export const isOwn = (by: Task, t: Task, tasks: Task[]) => isOwnIn(taskGraph(tasks), by, t);
const isOwnIn = (g: TaskGraph, by: Task, t: Task) => t.watchedBy === by.id || runOf(g, by.id).ids.has(t.id);
function claimAuthority(by: Task, g: TaskGraph, ctx: RightsContext, id: string): string | undefined {
  const root = runRootIn(g, by) ?? by;
  return pick([
    [by.orchestrator?.root && !(ctx.capsOf(root).mayClaim ?? 0), () => `claim: only the run's root may claim, or a coordinator whose approved plan has mayClaim 1. ${askHint(id)}.`],
    [!root.approved || root.paused, "Run must be approved and unpaused"],
  ]);
}
const samePlanFile = (by: Task, target: Task, g: TaskGraph) => { const mine = (runRootIn(g, by) ?? by).planRun?.file, theirs = masterIn(g, target)?.planRun?.file; return !!mine && mine === theirs; };

function subtreeCapRefusal(g: TaskGraph, root: Task, parent: Task, subtree: Task[], maxHeight: number, caps: Caps, checkOpenOnZero = false): string | undefined {
  const inRun = runOf(g, root.id), added = subtree.filter((t) => !inRun.ids.has(t.id)), addedOpen = added.filter((t) => t.status !== "done" && !t.cancelled).length;
  return pick([
    [!root.planRun && (checkOpenOnZero || addedOpen > 0) && inRun.cards.filter((t) => t.status !== "done" && !t.cancelled).length + addedOpen > caps.open, `open cap (${caps.open})`],
    [added.length > 0 && (root.orchestrator?.opened ?? 0) + added.length > caps.total, `total cap (${caps.total})`],
    [depthIn(g, parent) + 1 + maxHeight > caps.depth, `depth cap (${caps.depth})`],
  ]);
}
function ancestorOwnerRefusal(g: TaskGraph, by: Task, target: Task): string | undefined {
  for (let owner = by.openedBy, depth = 0; owner && depth < 10; depth++, owner = g.byId.get(owner)?.openedBy)
    if (target.openedBy === owner) return `Card ${target.id} is assigned to ancestor ${owner}; only that coordinator can change this assignment`;
  return undefined;
}
function claimRefusalIn(g: TaskGraph, by: Task, target: Task, ctx: RightsContext): string | undefined {
  const root = runRootIn(g, by) ?? by, auth = claimAuthority(by, g, ctx, target.id);
  const pre = auth ?? pick([
    [target.id === by.id || isOwnIn(g, by, target), `claim: card ${target.id} is already yours`],
    [runOf(g, target.id).ids.has(by.id), `claim: card ${target.id} holds your own card; that would create a cycle`],
    [!target.openedBy && target.orchestrator, `claim: card ${target.id} is a run's root; \`board.js claim-tree ${target.id} --reason "..."\` takes what its run left behind`],
    [!target.openedBy, () => `Card ${target.id} is the user's: no orchestrator opened it. ${root.planRun ? askHint(target.id) : `Adopt it (\`board.js adopt ${target.id}\`), or ${askHint(target.id).replace(/^Ask/, "ask")}`}.`],
  ]) ?? ancestorOwnerRefusal(g, by, target);
  if (pre) return pre;
  const subtree = [target, ...runOf(g, target.id).cards], done = subtree.find((t) => t.status === "done");
  if (done) return `claim: card ${done.id}${done === target ? "" : ` under ${target.id}`} is Done. This run's finish would merge and push its branch, so a Done card stays as it is; nothing was moved.`;
  const base = depthIn(g, target), capWhy = subtreeCapRefusal(g, root, by, subtree, Math.max(...subtree.map((t) => depthIn(g, t) - base)), ctx.capsOf(root));
  if (capWhy) return capWhy;
  for (const t of subtree) { const hold = heldClaim(t, ctx); if (hold) return `Card ${t.id}${t === target ? "" : ` under ${target.id}`} was claimed by ${hold.to} at ${hhmm(Date.parse(hold.at))}; it stays with ${hold.to} for an hour so collectors do not pass it back and forth. Message ${hold.to} (\`board.js send ${hold.to} --text "..."\`).`; }
  const liveBelow = isLive(target, ctx) ? undefined : subtree.slice(1).find((t) => isLive(t, ctx));
  if (isLive(target, ctx) || liveBelow) return isLive(target, ctx) ? `Card ${target.id} has a live session (${target.status}); claim never moves a live session. ${askHint(target.id)}.` : `Card ${liveBelow!.id} under ${target.id} has a live session; claim never moves a live session. ${askHint(target.id)}.`;
  const h = holdersIn(g, target).find((x) => !holderIdle(x.task, ctx, samePlanFile(by, target, g) ? 0 : ctx.claimGraceMs ?? CLAIM_GRACE_MS));
  return h ? `Card ${target.id} is controlled by ${h.id} (${holderState(h.task, ctx)}). ${askHint(target.id)} or message the owner (\`board.js send ${h.id} --text "..."\`).` : undefined;
}

export interface ClaimTree { tops: Task[]; moved: string[]; live: string[]; waiting: string[] }
export const claimTree = (by: Task, root: Task, tasks: Task[], ctx: RightsContext) => claimTreeIn(taskGraph(tasks), by, root, ctx);
function claimTreeIn(g: TaskGraph, by: Task, root: Task, ctx: RightsContext): ClaimTree | { error: string } {
  const pre = claimAuthority(by, g, ctx, root.id) ?? pick([
    [!root.orchestrator, `claim-tree: card ${root.id} is not an orchestrator; use claim ${root.id}`],
    [root.id === by.id || isOwnIn(g, by, root) || runOf(g, root.id).ids.has(by.id), `claim-tree: card ${root.id} is in your own run`],
  ]);
  if (pre) return { error: pre };
  const grace = samePlanFile(by, root, g) ? 0 : ctx.claimGraceMs ?? CLAIM_GRACE_MS;
  const busyH = [{ id: root.id, task: root }, ...holdersIn(g, root)].find((h) => !holderIdle(h.task, ctx, grace));
  if (busyH) return { error: `Card ${busyH.id} is ${holderState(busyH.task, ctx)}; claim-tree takes only a finished or idle run. ${askHint(root.id)} or message it (\`board.js send ${busyH.id} --text "..."\`).` };
  const cards = runOf(g, root.id).cards.filter((t) => !isOwnIn(g, by, t)), live = cards.filter((t) => isLive(t, ctx)), liveSet = new Set(live);
  const watching = new Map<string, string[]>();
  for (const w of cards) if (w.watchedBy) (watching.get(w.watchedBy) ?? watching.set(w.watchedBy, []).get(w.watchedBy)!).push(w.id);
  const blocked = new Set<string>();
  const blockWithFamily = (t: Task) => { blocked.add(t.id); for (const a of holdersIn(g, t)) blocked.add(a.id); for (const d of runOf(g, t.id).ids) blocked.add(d); for (const w of watching.get(t.id) ?? []) blocked.add(w); };
  for (const l of live) blockWithFamily(l);
  for (const t of cards) if (heldClaim(t, ctx)) blockWithFamily(t);
  for (const t of cards) if (t.status === "done") for (const a of holdersIn(g, t)) blocked.add(a.id);
  const movable = cards.filter((t) => !blocked.has(t.id) && t.status !== "done" && !t.cancelled), ids = new Set(movable.map((t) => t.id));
  const hasMovableAncestor = (t: Task) => {
    const seen = new Set([t.id]);
    for (let id = t.openedBy; id && !seen.has(id); id = g.byId.get(id)?.openedBy) {
      seen.add(id);
      if (ids.has(id)) return true;
    }
    return false;
  };
  const tops = movable.filter((t) => !hasMovableAncestor(t));
  const moved = [...new Set([...tops, ...tops.flatMap((t) => runOf(g, t.id).cards)].map((t) => t.id))];
  if (moved.length > 0) {
    const myRoot = runRootIn(g, by) ?? by;
    const maxHeight = tops.reduce((max, top) => Math.max(max, ...[top, ...runOf(g, top.id).cards].map((t) => depthIn(g, t) - depthIn(g, top))), 0);
    const capWhy = subtreeCapRefusal(g, myRoot, by, moved.map((id) => g.byId.get(id)!).filter(Boolean), maxHeight, ctx.capsOf(myRoot));
    if (capWhy) return { error: capWhy };
  }
  return { tops, moved, live: live.map((t) => t.id), waiting: cards.filter((t) => blocked.has(t.id) && !liveSet.has(t)).map((t) => t.id) };
}
export const heldBy = (by: Task, tasks: Task[]) => (taskGraph(tasks).children.get(by.id) ?? []).filter((t) => t.status !== "done" && !t.cancelled);

function ownershipRefusalIn(g: TaskGraph, by: Task, target: Task, ctx: RightsContext): string {
  const root = runRootIn(g, by) ?? by;
  if (!target.openedBy && target.orchestrator) {
    const tree = by.orchestrator ? claimTreeIn(g, by, target, ctx) : { error: "not an orchestrator" };
    return `Card ${target.id} is the root of another run (${holderState(target, ctx)}); a root stays with the user. ${"error" in tree || !tree.moved.length ? askHint(target.id) : `You may \`board.js claim-tree ${target.id} --reason "..."\` to take the ${tree.moved.length} open card${tree.moved.length === 1 ? "" : "s"} it left behind`}.`;
  }
  if (!target.openedBy) return `Card ${target.id} is not yours: no orchestrator opened it (the user's card). ${root.planRun ? askHint(target.id) : `Adopt it (\`board.js adopt ${target.id}\`), or ${askHint(target.id).replace(/^Ask/, "ask")}`}.`;
  const owner = target.openedBy, state = holderState(g.byId.get(owner), ctx);
  const claim = by.orchestrator ? claimRefusalIn(g, by, target, ctx) : "not an orchestrator";
  return !claim ? `Card ${target.id} is controlled by ${owner} (${state}). You may \`board.js claim ${target.id} --reason "..."\` (owner terminal${samePlanFile(by, target, g) ? ", same plan file" : ""}).`
    : `Card ${target.id} is controlled by ${owner} (${state}). ${askHint(target.id)} or message the owner (\`board.js send ${owner} --text "..."\`).`;
}

export const ownRuntimeSession = (t: Task) => (t.provider === "grok" || t.provider === "antigravity" ? t.boardSessionId : t.sessionId);
export const externallyRebound = (t: Task) => !!t.controller && t.controller.sessionId !== ownRuntimeSession(t);
export const boundSession = (t: Task) => t.controller?.sessionId ?? t.orchestrator?.session ?? ownRuntimeSession(t);
const short = (s: string) => s.slice(0, 8);

export function governedRefusal(req: Request, by: Task, target: Task | undefined, gov: { id: string; root?: Task }, tasks: Task[]): string | undefined {
  const root = gov.root;
  const pre = pick([
    [!root, `Governed run ${gov.id} has no root on the board any more; its cards are blocked until the user repairs or cancels them`],
    [["add", "submit", "switch", "resume", "integrate"].includes(req.op) && (req.protocol ?? 1) < GOVERNED_PROTOCOL, () => `This card belongs to governed run ${root!.id}, which needs board.js protocol ${GOVERNED_PROTOCOL} to carry profiles, assignments and submissions; this client sent ${req.protocol ?? 1}. Update board.js (the extension places it at ~/.entomatical/board.js)`],
    [target && target.id !== by.id && root && governedRootOf(target, tasks)?.id !== root.id && !["send", "screen", "type"].includes(req.op), () => `${req.op}: card ${target!.id} is outside governed run ${root!.id}`],
  ]);
  if (pre) return pre;
  switch (req.op) {
    case "add": {
      if (req.watch) return "add: watchers are not supported in governed runs (phase 3)";
      const allowance = allowanceOf(by);
      if (!allowance) return "Governed run: this card has no delegation allowance (a worker opens no cards)";
      if (!req.assignment) return "Governed run: add needs an assignment (--assignment-file: key, outcome, and optionally owns, acceptance, evidence, returns)";
      const p = childProfile(allowance, root!.governed!, req.profile); if ("error" in p) return p.error;
      const d = narrowDelegation(allowance, req.delegate, !!req.mayOpen); if ("error" in d) return d.error;
      if (governedDepth(by, root!.id, tasks) + 1 > root!.governed!.limits.depth) return `Governed run: depth limit (${root!.governed!.limits.depth})`;
      const cycle = dependencyCycle(tasks, { id: "(new)", dependsOn: req.after ?? [] });
      if (cycle) return `Governed run: Start after links form a cycle (${cycle.join(" → ")})`;
      const outId = (req.after ?? []).find((id) => { const d2 = tasks.find((t) => t.id === id); return d2 && governedRootOf(d2, tasks)?.id !== root!.id; });
      return outId ? `Governed run: after ${outId} is outside this run` : undefined;
    }
    case "submit": return pick([[by.governed, "submit: the root does not submit; it integrates"], [!by.assignment, "submit: this card has no assignment"], [!by.worktree || !by.branch, "submit: no worktree to submit from"], [by.status === "done" || by.cancelled, `submit: card ${by.id} is ${by.cancelled ? "cancelled" : "done"}`]]);
    case "council": return by.governed ? (by.governed.council ? undefined : `council: governed run ${root!.id} has no council (the user chooses one when he approves the run)`) : `council: only the root of governed run ${root!.id} convenes and reconciles its council; members review read-only`;
    case "integrate": return !target ? "integrate needs the card id of a child you opened" : (target.openedBy ?? target.parentId) !== by.id ? `integrate: only the card that opened ${target.id} (${target.openedBy ?? target.parentId ?? "none"}) integrates it into its branch` : undefined;
    case "done": return target && !target.submission ? `done: card ${target.id} has no validated submission (board.js submit); a governed card is accepted against its submission` : undefined;
    case "finish": return targetEffectRefusal(by, tasks, req.id ? "finish <id>" : "finish self");
    case "plan": return req.caps || req.policy ? `plan: governed run ${root!.id} keeps the limits and permissions the user approved; a request cannot change them` : undefined;
    case "adopt": case "claim": case "claim-tree": case "transfer": case "handoff": case "request-takeover":
      return `${req.op}: moving cards into or out of governed run ${root!.id} is not supported (phase 3)`;
  }
  return undefined;
}

export const ANY_CARD_OPS: readonly string[] = ["stop", "resume", "cancel"];

type MenuEnv = { live: boolean; asana: boolean; obsidian: boolean; github: boolean };
const MENU_RULES: Partial<Record<UiAction, (t: Task, e: MenuEnv) => string | undefined>> = {
  writeHandoff: (t) => !t.sessionId ? "has no session yet" : t.status === "done" ? "is Done" : undefined,
  switchAccount: (t) => t.status === "done" ? "is Done" : undefined,
  asana: (t, e) => !(e.asana || t.asana) ? "has no Asana link and Asana is not set up in this window" : t.status === "done" ? "is Done" : undefined,
  obsidian: (t, e) => !(e.obsidian || t.obsidian) ? "has no Obsidian note and Obsidian is not the context source" : t.status === "done" ? "is Done" : undefined,
  done: (t) => t.status === "done" ? "is Done already" : undefined,
  reopen: (t) => t.status !== "done" ? "is not Done" : undefined,
  finish: (t) => !t.worktree ? "has no worktree" : t.adopted ? "is an adopted session" : undefined,
  merge: (t, e) => !t.worktree ? "has no worktree" : t.adopted ? "is an adopted session" : e.live ? "has a live session" : undefined,
  discard: (t, e) => !t.worktree ? "has no worktree" : t.adopted ? "is an adopted session" : e.live ? "has a live session" : undefined,
  createPr: (t, e) => t.status !== "review" && t.status !== "done" ? "is not in Review or Done" : !t.branch || t.discarded || t.adopted ? "has no branch for a pull request" : !e.github ? "is on a board without GitHub" : undefined,
  pauseRun: (t) => !(t.orchestrator && !t.orchestrator.root) ? "runs no run" : t.paused ? "is paused already" : undefined,
  resumeRun: (t) => !(t.orchestrator && !t.orchestrator.root) ? "runs no run" : !t.paused ? "is not paused" : undefined,
  stopRun: (t) => !(t.orchestrator && !t.orchestrator.root) ? "runs no run" : undefined,
  archiveRun: (t) => !(t.orchestrator && !t.orchestrator.root) ? "runs no run" : t.status !== "done" ? "is not Done" : undefined,
};
export function menuRefusal(action: UiAction, t: Task, env: MenuEnv): string | undefined {
  const why = MENU_RULES[action]?.(t, env);
  return why && `${UI_VERBS[action]}: card ${t.id} ${why}, so its menu has no ${UI_LABELS[action]}`;
}

function uiRefusal(req: Request, by: Task, target: Task | undefined, g: TaskGraph, tasks: Task[], ctx: RightsContext): string | undefined {
  if (!target) return `No card ${req.id}`;
  const action = req.action as UiAction, verb = UI_VERBS[action], gov = action === "open" ? undefined : governedRootIn(g, tasks, by) ?? governedRootIn(g, tasks, target);
  const alt = action === "done" ? "done" : action === "finish" || action === "merge" ? "integrate" : "cancel";
  return pick([
    [gov, () => `${verb}: governed run ${gov!.id} keeps its own rules; message the card's holder instead (board.js send)`],
    [action !== "open" && !isOwnIn(g, by, target) && target.id !== by.id && target.openedBy, subtaskRefusal(verb, target)],
    [action !== "open" && !isOwnIn(g, by, target) && target.id !== by.id && by.openedBy, primaryOnly(verb, by)],
    [action === "subtask" && target.id !== by.id, `${verb}: a card adds subtasks only under itself (board.js add)`],
    [UI_ENDING.includes(action) && target.id === by.id, `${verb}: card ${target.id} is your own card, and its run's rules apply: when your work is delivered, use \`board.js finish self\``],
    [UI_ENDING.includes(action) && isOwnIn(g, by, target), `${verb}: you hold card ${target.id}, and its run's rules apply: use \`board.js ${alt} ${target.id}\``],
  ]) ?? menuRefusal(action, target, { live: !!(ctx.alive ?? ctx.live)?.(target), ...(ctx.menu?.() ?? { asana: false, obsidian: false, github: false }) });
}

export function finishAsButton(req: Request, tasks: Task[]): boolean {
  if (req.op !== "finish" || !req.id) return false;
  const g = taskGraph(tasks), by = g.byId.get(req.by), target = g.byId.get(req.id);
  return !!by && !!target && (!by.orchestrator || (!!target.openedBy && target.id !== by.id && !isOwnIn(g, by, target)));
}

const SELF_OPS = new Set(["send", "receive", "chat-post", "rebind", "screen", "type", "turn-done", "submit", "readiness", "read", "ui", "approve", "deny", "new-task", "run-plan", ...ANY_CARD_OPS]);
const NO_OWN_CHECK = new Set(["send", "chat-post", "adopt", "screen", "type", "claim", "claim-tree", "request-takeover", "readiness"]);
const CROSS_RUN_OPS = new Set(["adopt", "claim", "claim-tree", "transfer", "handoff", "request-takeover"]);

export function refusal(req: Request, tasks: Task[], ctx: RightsContext): string | undefined {
  const g = taskGraph(tasks), by = g.byId.get(req.by);
  const fixing = req.op === "finish" && !req.id && !!by?.finishFix && !by.finishFix.auto && !by.finishFix.manual;
  const authErr = pick([
    [!ctx.enabled && req.op !== "turn-done" && !fixing, "Orchestrator disabled (entomatical.orchestrator.enabled is off)"],
    [(req.op === "receive" || req.op === "send" || req.op === "chat-post" || req.op === "rebind") && g.dup && tasks.some(t => t !== by && t.id === req.by), "Ambiguous card id on this board."],
    [!by || (!by.orchestrator && !fixing && !SELF_OPS.has(req.op)), () => req.op === "turn-done" ? `No card ${req.by}` : "Not an orchestrator"],
    [!req.session?.trim(), "Not bound: the request names no session. Run board.js inside the card's own session; a chat that only knows the card id cannot act for it"],
  ]);
  if (authErr) return authErr;
  const identity = boundSession(by!), last = ctx.lastRequestAt.get(req.by), rate = ctx.rateMs ?? 1000;
  const preErr = pick([
    [req.op !== "rebind" && !identity, "Not bound: the card has no session yet"],
    [req.op !== "rebind" && identity && req.session !== identity, () => `Not bound: session ${short(req.session!)} is not this card's controller (${short(identity!)}). Run board.js rebind explicitly from the current session`],
    [(req.op === "send" || req.op === "receive" || req.op === "chat-post") && req.inferredEditor && (by!.provider !== "codex" || by!.codexEditor !== true || by!.status === "done" || by!.cancelled || by!.sessionId !== req.session), `${req.op}: this thread no longer belongs to an active Codex editor on this board.`],
    [(req.op === "send" || req.op === "receive" || req.op === "chat-post") && by!.codexEditor && by!.sessionId === req.session && tasks.some(t => t !== by && t.sessionId === req.session), "Ambiguous editor thread on this board."],
    [rate > 0 && last !== undefined && ctx.now - last < rate, "Rate: at most one request per second"],
    [ctx.unprocessed(req.by) > 20, "Rate: more than 20 requests waiting"],
  ]);
  if (preErr) return preErr;
  if (by!.council && req.op !== "turn-done") return `${req.op}: card ${by!.id} is a read-only council member; it sends no board requests (its judgment is its final reply)`;
  const target = req.id ? g.byId.get(req.id) : undefined;
  if (req.op === "ui") return uiRefusal(req, by!, target, g, tasks, ctx);
  if (req.op === "new-task" || req.op === "run-plan") { const gr = governedRootIn(g, tasks, by!); return gr ? `${req.op}: governed run ${gr.id} takes new work through its plan` : undefined; }
  if (req.op === "approve" || req.op === "deny") {
    if (!target) return `No card ${req.id}`;
    if (by!.openedBy) return primaryOnly(req.op, by!);
    const gov = governedRootIn(g, tasks, by!) ?? governedRootIn(g, tasks, target);
    if (gov) return `${req.op}: governed run ${gov.id} keeps its own rules; message the card's holder instead (board.js send)`;
    const plan = req.op === "approve" && !!target.plan && !target.approved && !!target.plan.preview, ask = target.takeoverAsk;
    if (!plan && !ask) return `${req.op}: nothing waits for an answer on card ${target.id}`;
    const top = (t: Task) => masterIn(g, t) ?? t, mine = top(by!).id, asker = ask && g.byId.get(ask.by);
    const own = plan ? target.id === by!.id || target.id === mine || runOf(g, target.id).ids.has(by!.id) : ask!.by === by!.id || (!!asker && top(asker).id === mine);
    return own ? `${req.op}: that is your own run's request; the user or a card outside the run answers it` : undefined;
  }
  const root = runRootIn(g, by!) ?? by!, caps = ctx.capsOf(root);
  if (target && ANY_CARD_OPS.includes(req.op) && !isOwnIn(g, by!, target)) {
    const gov = governedRootIn(g, tasks, by!) ?? governedRootIn(g, tasks, target);
    if (gov) return `${req.op}: governed run ${gov.id} keeps its own rules; message the card's holder instead (board.js send)`;
    if (target.openedBy && !(ORPHAN_OPS.has(req.op) && orphanIn(g, target))) return subtaskRefusal(req.op, target);
    return by!.openedBy ? primaryOnly(req.op, by!) : undefined;
  }
  if (req.id) {
    if (!target) return `No card ${req.id}`;
    if (req.op === "send" && (target.openedBy || by!.openedBy) && topIn(g, target).id !== topIn(g, by!).id) return target.openedBy ? subtaskRefusal(req.op, target) : primaryOnly(req.op, by!);
    if (!NO_OWN_CHECK.has(req.op) && !(req.op === "finish" && !target.openedBy) && !(req.op === "read" && target.id === by!.id) && !runOf(g, by!.id).ids.has(target.id) && target.watchedBy !== req.by)
      return ownershipRefusalIn(g, by!, target, ctx);
  }
  const govIdOf = (t: Task) => governedRootIn(g, tasks, t)?.id ?? ((b) => b ? b.governedBy ?? b.id : undefined)(governedBelow(t, tasks));
  const gov = req.op === "turn-done" ? undefined : governedRootIn(g, tasks, by!);
  if (gov) { const why = governedRefusal(req, by!, target, gov, tasks); if (why) return why; }
  else if (target && CROSS_RUN_OPS.has(req.op) && (governedRootIn(g, tasks, target) || governedBelow(target, tasks)))
    return `${req.op}: card ${target.id} belongs to governed run ${govIdOf(target)}; moving cards into or out of a governed run is not supported (phase 3)`;
  else if (req.op === "submit") return "submit: only a card of a governed run makes a submission";
  else if (req.op === "council") return "council: only a governed run has a council";
  else if (req.op === "integrate") {
    if (!target || (target.watchedBy ?? target.openedBy) !== by!.id) return `integrate needs a child you hold directly${target ? " (holder " + (target.watchedBy ?? target.openedBy ?? "none") + ")" : ""}`;
    const blocked = targetEffectRefusal(target, tasks, "Integration") ?? targetEffectRefusal(by!, tasks, "Integration");
    const iErr = blocked ?? pick([
      [!canRunChildren(root) || root.paused || root.cancelled || root.status === "done" || by!.cancelled || by!.status === "done", "Integration needs an approved, active run."],
      [externallyRebound(target) || target.cancelled || target.discarded, "Integration needs a child still controlled by this run."],
    ]);
    if (iErr) return iErr;
    if (target.status === "done" && target.integrated?.into === by!.id) return undefined;
    if (target.stepHold) return target.stepHold;
  } else if (req.op === "add" && (req.profile || req.assignment || req.delegate)) return "add: --profile, --assignment-file and --delegate-file need a governed run (the user approves one); nothing was made, so nothing runs on Provider defaults by mistake";
  const isOpen = (t: Task) => t.status !== "done" && !t.cancelled, isBusy = (t: Task) => t.status === "running" || t.status === "needs-input" || !!ctx.live?.(t);
  const openCount = (rootId: string) => runOf(g, rootId).cards.filter(isOpen).length;
  const hasOpenDesc = (id: string) => runOf(g, id).cards.some(isOpen), hasOpenWatch = (id: string) => tasks.some((t) => t.watchedBy === id && t.openedBy !== id && isOpen(t));
  switch (!gov && req.op === "integrate" ? "done" : req.op) {
    case "submit": case "integrate": case "readiness": case "council": case "read": case "receive": case "note": return undefined;
    case "chat-post": {
      const checked = validateChatTargets(req.targets, !!req.priority, tasks, by!.id);
      return "error" in checked ? `chat-post: ${checked.error}` : undefined;
    }
    case "add": {
      const cards = runOf(g, root.id).cards, depth = depthIn(g, by!) + 1;
      const wErr = pick([
        [by!.status === "done" || by!.cancelled || root.status === "done" || root.cancelled, "add: this card or its run has ended"],
        [root.planRun && by!.id === root.id && (!root.planRun.mayOpen || root.planRun.review !== "model" || root.planRun.approval), "add: this run follows a plan file, which lists every step; its reviewer opens no cards (F72)"],
        [root.planRun && by!.id === root.id && (req.watch || req.role === "judge" || req.role === "scribe"), "add: the saved plan fixes its standing roles and step reviewers. Open a worker or a delegating child for additional work."],
        [root.paused, () => root.paused === "budget" ? `Run paused: points budget reached (caps.points ${caps.points ?? "?"}); the user's Resume run continues it` : "Run paused"],
        [!canRunChildren(root), "Plan not approved"],
        [req.parent && req.parent !== req.by, "add: the parent must be your own card (subtasks only in this version)"],
        [(req.role === "judge" || req.role === "scribe") && cards.some((t) => t.role === req.role && isOpen(t)), `A ${req.role} already stands in this run`],
        [req.judge && !cards.some((t) => t.role === "judge" && isOpen(t)), "Open a standing judge before requesting judgment"],
        [req.judge && !req.autoRule && !req.completion?.commands.length, "A judged card needs acceptance checks"],
        [req.judge && root.planRun, "add: --judge is not available to a card a plan step opens (the plan's judge reviews the plan's own steps); give the card acceptance checks instead"],
        [req.watch && by!.id !== root.id, "Only the root may assign a watcher"],
        [req.watch && req.watch.length > caps.perWatcher, `perWatcher cap (${caps.perWatcher})`],
        [req.watch && cards.filter((t) => t.orchestrator && isOpen(t)).length >= caps.watchers, `watchers cap (${caps.watchers})`],
        [req.watch?.some((id) => !cards.some((t) => t.id === id && t.openedBy === root.id && (t.watchedBy ?? root.id) === root.id && !t.orchestrator && !t.role && !externallyRebound(t) && isOpen(t))), "watch: every card must be an available direct child of this root"],
        [!root.planRun && cards.filter(isOpen).length >= caps.open, `open cap (${caps.open})`],
        [(root.orchestrator?.opened ?? 0) >= caps.total, `total cap (${caps.total})`],
        [depth > caps.depth, `depth cap (${caps.depth})`],
        [req.mayOpen && by!.role === "sub", "A pressure watcher may not open another coordinator"],
        [req.mayOpen && depth >= caps.depth, `may-open: a card at depth ${depth} may not open cards (depth cap ${caps.depth})`],
        [req.account && !ctx.accountSignedIn(req.account), `Account not signed in: ${req.account}`],
        [req.account, () => ctx.accountLimitRefusal?.(req.account!, req.model ?? undefined)],
      ]);
      if (wErr) return wErr;
      if (caps.pointsFiveHour !== undefined) {
        const usage = ctx.accountUsage(req.account ?? null);
        if (usage?.fiveHour === undefined) return `pointsFiveHour cap (${caps.pointsFiveHour}): five-hour usage is unknown`;
        if (usage.fiveHour >= caps.pointsFiveHour) return `pointsFiveHour cap (${caps.pointsFiveHour}): the account has used ${usage.fiveHour}`;
      }
      const modelProvider = ctx.provider ?? req.runtime ?? (!req.account ? (by!.provider ?? "claude") : /^(?:antigravity|grok|codex)(?:\s*[·:]|$)/i.test(req.account) ? undefined : "claude");
      return pick([
        [req.model && !ctx.models.includes(req.model) && !(modelProvider === "claude" && ctx.models.includes(normalizeModel(req.model))), () => `Unknown model ${req.model}. Valid models: ${ctx.models.join(", ")}`],
        [req.effort && !ctx.efforts.includes(req.effort), () => `Unknown effort ${req.effort}. Valid efforts: ${ctx.efforts.join(", ")}`],
        [req.permission && !ctx.permissions.includes(req.permission), () => `Unknown permission ${req.permission}. Valid permissions: ${ctx.permissions.join(", ")}`],
        [(req.after ?? []).find((id) => !g.byId.has(id)), () => `after: no card ${(req.after ?? []).find((id) => !g.byId.has(id))}`],
        [req.completion?.commands.find((c) => !ctx.catalogue || !inCatalogue(c, ctx.catalogue)), () => `Check not in workflows/checks.json: ${req.completion!.commands.find((c) => !ctx.catalogue || !inCatalogue(c, ctx.catalogue))}`],
      ]);
    }
    case "send": return isOwnIn(g, by!, target!) && (target!.followUps ?? 0) >= caps.followUps ? `follow-up cap (${caps.followUps})` : undefined;
    case "resume": return pick([
      [target!.status === "running" || ctx.live?.(target!), "busy"],
      [root.paused || !canRunChildren(root), "Run must be approved and unpaused"],
      [ctx.starting?.(target!.id), "busy"],
      [root.planRun && (!target!.sessionId || target!.cancelled || target!.status === "done"), () => planCapacityWait(target!, tasks, ctx.starting)],
      [!root.planRun && (target!.cancelled || target!.status === "done") && openCount(root.id) >= caps.open, `open cap (${caps.open})`],
      [!target!.sessionId && !target!.headless && !(target!.openedBy && target!.cardTerminal), "not started"],
    ]);
    case "stop": return isBusy(target!) ? undefined : target!.status === "queued" && !target!.sessionId ? "not running (never started: no process to stop)" : "not running";
    case "done": {
      const recover = req.op === "integrate" && target!.status === "done" && target!.integrated?.into !== by!.id;
      return pick([
        [target && (target.watchedBy ?? target.openedBy) !== by!.id, () => `Only the direct holder (${target!.watchedBy ?? target!.openedBy ?? "none"}) can accept ${target!.id}.`],
        [target!.status === "done" && !recover, "done"],
        [target!.cancelled || target!.launchError || !(ctx.everReady ? ctx.everReady(target!) : target!.sessionId), "Never started successfully; use cancel, not done"],
        [(!recover && target!.status !== "review") || ctx.live?.(target!), "Not ready for completion"],
        [target!.interrupted, "Interrupted work is not complete"],
        [(req.op === "integrate" || needsParentIntegration(target!)) && target!.dependsOn?.some((id) => !tasks.some((t) => t.id === id && t.status === "done" && finished(t, tasks))), "A dependency is still outstanding."],
        [target!.judging || target!.scribe?.active, "The standing role is still working on an assignment"],
        [target!.judge && target!.judged !== "pass", "A passing judge verdict is required"],
        [target!.completion?.commands.length && target!.checks?.status !== "complete", "Acceptance checks have not passed"],
        [target!.orchestrator && !target!.deliveryReady, "Orchestrator must declare ready first"],
        [hasOpenDesc(target!.id), "Descendants are not finished"],
        [hasOpenWatch(target!.id), "Watched cards are not finished"],
      ]);
    }
    case "cancel": return isBusy(target!) ? "Stop the card before cancelling it" : undefined;
    case "claim": return claimRefusalIn(g, by!, target!, ctx);
    case "claim-tree": {
      const plan = claimTreeIn(g, by!, target!, ctx);
      return "error" in plan ? plan.error : plan.moved.length ? undefined : `claim-tree: nothing to take under ${target!.id}${plan.live.length ? `; live, left alone: ${plan.live.join(", ")}` : ""}${plan.waiting.length ? `; waiting for a live card or held: ${plan.waiting.join(", ")}` : ""}`;
    }
    case "request-takeover": {
      const asked = target!.takeoverAsk;
      return pick([
        [target!.id === by!.id || isOwnIn(g, by!, target!), `request-takeover: card ${target!.id} is already yours`],
        [runOf(g, target!.id).ids.has(by!.id), `request-takeover: card ${target!.id} holds your own card; that would create a cycle`],
        [target!.status === "done", `request-takeover: card ${target!.id} is Done; nothing to take over`],
        [asked, () => asked!.by === by!.id ? `request-takeover: you already asked at ${hhmm(Date.parse(asked!.at))}; the user's answer comes as a message` : `Card ${target!.id} already has a takeover request from ${asked!.by}; wait for the user's answer`],
      ]);
    }
    case "transfer": case "handoff": {
      const to = req.to === undefined ? undefined : g.byId.get(req.to), toGov = to && govIdOf(to);
      const tPre = pick([
        [!to, `No card ${req.to}`],
        [to?.id === by!.id, "transfer: that card is you"],
        [to && !to.orchestrator, () => `transfer: card ${to!.id} is not an orchestrator, so it cannot hold cards`],
        [to && (to.status === "done" || to.cancelled), () => `transfer: card ${to!.id} is ${to!.cancelled ? "cancelled" : "done"}; give it to a coordinator that still works`],
        [toGov, () => `${req.op}: card ${to!.id} belongs to or holds governed run ${toGov}; moving cards into or out of a governed run is not supported (phase 3)`],
      ]);
      if (tPre) return tPre;
      const cards = req.self ? heldBy(by!, tasks).filter((t) => t.id !== to!.id) : [target!];
      if (!cards.length) return "transfer: you hold no open cards";
      const seen = new Set<string>(), subtree: Task[] = [];
      let maxHeight = 0;
      for (const c of cards) {
        if (c.id === to!.id || runOf(g, c.id).ids.has(to!.id)) return `transfer: card ${to!.id} is under ${c.id}; that would create a cycle`;
        const base = depthIn(g, c);
        for (const t of [c, ...runOf(g, c.id).cards]) {
          const tGov = govIdOf(t);
          if (tGov) return `${req.op}: card ${t.id} belongs to or holds governed run ${tGov}; moving cards into or out of a governed run is not supported (phase 3)`;
          if (!seen.has(t.id)) { seen.add(t.id); subtree.push(t); }
          maxHeight = Math.max(maxHeight, depthIn(g, t) - base);
        }
      }
      const toRoot = runRootIn(g, to!) ?? to!;
      if (!toRoot.approved || toRoot.paused || toRoot.status === "done" || toRoot.cancelled) return "transfer: destination run must be approved, unpaused and open";
      const toRun = runOf(g, toRoot.id), done = subtree.filter((t) => !toRun.ids.has(t.id)).find((t) => t.status === "done");
      return done ? `transfer: card ${done.id} is Done; a Done card cannot be transferred into another run` : subtreeCapRefusal(g, toRoot, to!, subtree, maxHeight, ctx.capsOf(toRoot));
    }
    case "adopt": {
      if (root.planRun) {
        const tree = !target!.openedBy && target!.orchestrator, why = tree ? (((p) => "error" in p ? p.error : p.moved.length ? undefined : "nothing")(claimTreeIn(g, by!, target!, ctx))) : claimRefusalIn(g, by!, target!, ctx);
        return `adopt: this run follows a plan file, which lists every step (F72). ${why ? `${askHint(target!.id)}, or message its owner.` : `You may \`board.js ${tree ? "claim-tree" : "claim"} ${target!.id} --reason "..."\` instead.`}`;
      }
      const below = runOf(g, target!.id), subtree = [target!, ...below.cards], done = subtree.find((t) => t.status === "done");
      const open = subtree.find((t) => (t.provider === "grok" || t.provider === "antigravity") && t.cardTerminalStarted && ctx.live?.(t));
      const pre = pick([
        [target!.id === by!.id || below.ids.has(by!.id), "Adoption would create a cycle"],
        [done, () => `adopt: card ${done!.id}${done === target ? "" : ` under ${target!.id}`} is Done. This run's finish would merge and push its branch, so a Done card stays as it is; nothing was moved.`],
        [open, () => `Card ${open!.id} is open in ${open!.provider === "grok" ? "Grok" : "Antigravity"}'s own terminal; stop it first, as an adopted card runs unattended over ACP`],
      ]);
      if (pre) return pre;
      if (target!.openedBy === by!.id) return undefined;
      const anc = ancestorOwnerRefusal(g, by!, target!);
      if (anc) return anc;
      if (!root.approved || root.paused) return "Run must be approved and unpaused";
      const base = depthIn(g, target!);
      return subtreeCapRefusal(g, root, by!, subtree, Math.max(...subtree.map((t) => depthIn(g, t) - base)), caps, true);
    }
    case "rebind": return by!.status === "done" || by!.cancelled ? `rebind: card ${by!.id} is closed` : undefined;
    case "turn-done": return pick([[(by!.provider !== "grok" && by!.provider !== "antigravity") || !by!.cardTerminalStarted, `turn-done: card ${by!.id} is not a Grok or Antigravity card terminal; its turns end on their own`], [ctx.live && !ctx.live(by!), `turn-done: card ${by!.id} has no live terminal`], [by!.status !== "running", `turn-done: card ${by!.id} is ${by!.status}, not running`]]);
    case "screen": case "type": return ancestorsIn(g, target!).some((a) => a.id === by!.id) ? undefined : `Only an ancestor of card ${target!.id} (its parent, grandparent and so on) may read or type in its terminal`;
    case "ready": return pick([[!canRunChildren(root), "Plan not approved"], [runOf(g, by!.id).cards.some((t) => isOpen(t) && !(by!.planRun && (t.role === "judge" || t.role === "scribe"))), "Descendants are not finished"], [hasOpenWatch(by!.id), "Watched cards are not finished"]]);
    case "plan": return pick([[by!.planRun, "plan: this card runs a plan file; the user approved it by pressing Run"], [by!.orchestrator?.root && adHocRun(root), "Only the root can propose a plan for an on-demand run"], [by!.orchestrator?.root && (req.caps || req.policy), "Only the root may propose run caps or permissions"]]);
    case "discard": return pick([[isBusy(target!), "busy: stop it first"], [!target!.worktree || !target!.branch, "discard: no worktree (already finished or discarded)"], [hasOpenDesc(target!.id), "discard: its own cards are still open"]]);
    case "switch": {
      const usage = ctx.accountUsage(req.account!);
      return pick([
        [isBusy(target!), "busy: stop it first"], [root.paused || !root.approved, "Run must be approved and unpaused"],
        [!ctx.accountSignedIn(req.account!), `Account not signed in: ${req.account}`], [(target!.account ?? "").toLowerCase() === req.account!.toLowerCase(), `switch: already on ${req.account}`],
        [ctx.accountLimitRefusal?.(req.account!, target!.model), () => ctx.accountLimitRefusal!(req.account!, target!.model)!],
        [usage?.quotaCoverage === "incomplete", `switch: ${req.account} has incomplete quota readings`],
        [usage?.fiveHour !== undefined && usage.fiveHour >= 95, () => `switch: ${req.account} has no headroom (5-hour window ${usage!.fiveHour} % used)`],
        [usage?.week !== undefined && usage.week >= 95, () => `switch: ${req.account} has no headroom (weekly window ${usage!.week} % used)`],
      ]);
    }
    case "finish": {
      if (target) return pick([
        [target.id === by!.id, "finish: for your own card use `board.js finish self`"],
        [by!.status === "done" || by!.cancelled || root.status === "done" || root.cancelled, "finish: the asking card or its run is closed"],
        [by!.orchestrator?.root || root.planRun, "finish: only the root of an ordinary run asks the board to finish a card"],
        [root.paused || !root.approved, "Run must be approved and unpaused"],
        [governedRootIn(g, tasks, target), () => `finish: card ${target.id} belongs to governed run ${governedRootIn(g, tasks, target)!.id}; it reaches the target only through that run's readiness check`],
        [!target.openedBy && target.orchestrator, `finish: card ${target.id} is the root of a run; a root stays with the user`],
        [target.status === "done", "done"],
        [target.status !== "review" || ctx.live?.(target), `finish: card ${target.id} is not in Review with its session ended`],
        [!target.worktree, `finish: card ${target.id} has no worktree, so there is nothing to remove`],
        [hasOpenDesc(target.id), "Descendants are not finished"],
      ]);
      if (by!.finishFix && !by!.finishFix.auto && !by!.finishFix.manual) return pick([[by!.status === "done" || by!.cancelled, `finish: card ${by!.id} is ${by!.cancelled ? "cancelled" : "done"}`], [!by!.worktree, "finish: nothing to finish (the card has no worktree)"], [by!.finishFix.asked, "finish: already asked; the board runs the user's Finish again when this turn ends"]]);
      const blocking = runOf(g, by!.id).cards.filter((t) => !t.cancelled && t.status !== "done" && t.status !== "review");
      return pick([
        [by!.orchestrator?.root, "finish: only the master asks to finish"], [!by!.worktree, "finish: nothing to finish (the card has no worktree)"],
        [blocking.length, () => `finish: ${blocking.length} card${blocking.length === 1 ? " of the run is" : "s of the run are"} not ready to finish (${blocking.map((t) => `${t.id} ("${t.title}", ${t.status})`).join(", ")}). Wait for running/queued cards, or resolve or cancel cards in Needs input.`],
        [by!.finishAsked, "finish: already asked; the board finishes the run when this turn ends, or the card waits for the user"],
      ]);
    }
  }
}

export function archiveSet(master: Task, tasks: Task[]): { cards: Task[]; outside: Task[] } {
  const cards = [master, ...runCards(master.id, tasks)], ids = new Set(cards.map((t) => t.id));
  return { cards, outside: tasks.filter((t) => !ids.has(t.id) && ((t.parentId && ids.has(t.parentId)) || (t.dependsOn ?? []).some((d) => ids.has(d)))) };
}

export interface Budget { cap: number; used: number; percent: number; unknown: string[] }
export function runBudget(root: Task, tasks: Task[], fiveHourOf: (t: Task) => number | undefined): Budget | undefined {
  const cap = root.orchestrator?.caps.points;
  if (!cap) return undefined;
  let used = 0;
  const unknown: string[] = [];
  for (const t of [root, ...runCards(root.id, tasks)]) { const p = fiveHourOf(t); if (p === undefined) unknown.push(t.id); else used += p; }
  used = Math.round(used * 10) / 10;
  return { cap, used, percent: Math.floor((used / cap) * 100), unknown };
}
export const budgetStep = (b: Budget | undefined, noticed: number | undefined): 80 | 100 | undefined => !b ? undefined : b.percent >= 100 && (noticed ?? 0) < 100 ? 100 : b.percent >= 80 && (noticed ?? 0) < 80 ? 80 : undefined;
export const BUDGET_NOTICE = (b: Budget) => `Budget: this run has used ${b.used} of its ${b.cap} points of the 5-hour window (${b.percent} %)${b.unknown.length ? `; ${b.unknown.length} card${b.unknown.length === 1 ? " has" : "s have"} no measurable reading and count as unknown` : ""}. ` + (b.percent >= 100 ? "The board paused the run: add is refused until the user resumes it. Cards already running finish their turn." : "At 100 % the board pauses the run: open no more cards than the plan needs.");
export function checksWait(task: Task, tasks: Task[]): string | undefined {
  if (!task.orchestrator) return undefined;
  if (task.plan && !task.approved) return "the plan waits for approval";
  const open = runCards(task.id, tasks).filter((t) => t.status !== "done" && !t.cancelled).length;
  return open ? `${open} card${open === 1 ? "" : "s"} of its run still open` : undefined;
}
export const cardMessage = (id: string, title: string, text: string) => `Message from card ${id} (${title.replace(/\s*[\r\n\u2028\u2029]+\s*/g, " ")}):\n${text.replace(/^(?=[ \t]*(?:Message from card|End of the message from card)\b)/gim, "> ")}\nEnd of the message from card ${id}.`;
export const prefixPrompt = (title: string, id: string, prompt: string, date = new Date()) => `Opened by orchestrator "${title}" (${id}) on ${date.toISOString().slice(0, 10)}.\n\n${prompt}`;
export const masterPrompt = (brief: string, prompt: string) => `You are an orchestrator card on the Entomatical. The brief below says what you may do and how; your card id is in $ENTOMATICAL_TASK.\n\n${brief.trim()}\n\n---\n\nYour task:\n\n${prompt}`;
// shortcut: the shell that runs this text looks up "node", and Entomatical does not control it (audit of 3 December 2026, finding 1).
export const panelListenNote = (cli: string) => `You run in the Claude Code panel. Start \`node "${cli}" listen\` with the Monitor tool (timeout_ms 1800000) as soon as you begin, unless one is running. A high-priority alert means run board.js receive now, during this turn. Child and plan notices can also wake you. When the Monitor expires, start it again.`;
export const assignedPrompt = (brief: string, id: string, panelNote?: string) => `the user enabled delegation for this card (${id}). Nothing is approved yet: write your plan, run board.js plan and end your turn, and the user approves it on the card. Your task stays what it was. ${panelNote ?? "A panel session can collect its queued messages with board.js receive."}\n\n${brief.trim()}`;
export const watcherFallback = (ids: string[]) => `Supervise only these existing cards: ${ids.join(", ")}. Inspect each result and its checks; follow up within the run limits. Merge every card you accept into your own branch (git merge --no-edit task/<id>), unless the run policy's deny list or the root explicitly forbids you merging. Report every outcome and call board.js ready only after all assigned cards are Done or cancelled. Never push, finish the root, or change run limits.`;
export function watcherPrompt(brief: string | undefined, ids: string[], rootId: string, policy: RunPolicy | undefined, followUps: number): string {
  const body = (brief ?? "").replace(/^﻿?---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, "").trim();
  if (!body) return watcherFallback(ids);
  const list = (xs: string[] | undefined) => (xs?.length ? xs.join(", ") : "none");
  return `${body}\n\n---\n\n## Your assignment\n\n- Cards: ${ids.join(", ")}\n- Root: ${rootId}\n- Run policy allow: ${list(policy?.allow)}\n- Run policy deny: ${list(policy?.deny)}\n- Follow-up guideline (advisory): ${followUps} per card\n- Merge: merge every card you accept into your own branch (git merge --no-edit task/<id>), unless the deny list above or the root explicitly forbids you merging; the root merges your branch later\n`;
}
export const watcherModel = (root: Pick<Task, "provider" | "model" | "effort">): { model?: string; effort?: string } => !root.provider ? { model: "opus", effort: "medium" } : root.provider === "codex" ? { model: "sol", effort: "medium" } : { model: root.model, effort: root.effort };
export function planSummary(markdown: string, perCard = 2): { steps: number; points: number } {
  const lines = markdown.split(/\r?\n/), item = (l: string) => /^\s{0,3}(?:[-*+]|\d+[.)])\s+\S/.test(l);
  let section: string[] = [], inSection = false, found = false;
  for (const l of lines) if (/^#{1,6}\s/.test(l)) { if (found && section.some(item)) break; if (/^#{1,6}\s.*(steps?|plan|cards?)\b/i.test(l)) { section = []; inSection = true; found = true; } else inSection = false; } else if (inSection) section.push(l);
  const steps = (found ? section : lines).filter((l) => item(l) && !/^\s{0,3}[-*+]\s+\[x\]/i.test(l)).length;
  return { steps, points: Math.round(steps * perCard * 10) / 10 };
}
export const isSettled = (r: StatusRecord) => r.status === "done" || r.status === "needs-input" || (r.status === "review" && r.checks !== "running");
export const settleKey = (r: StatusRecord) => JSON.stringify([r.status, r.checks, r.chips.includes("interrupted"), r.chips.includes("needs input"), r.last]);
export const noticeText = (lines: string[]) => (lines.length === 1 ? `Child settled: ${lines[0]}` : `Children settled:\n${lines.map((l) => `- ${l}`).join("\n")}`);
export const INTERRUPTED_NUDGE = "Your previous turn was interrupted by a window reload or a stop. Read the state of your worktree and continue the task from where you left off.";
export const APPROVED_NOTICE = (time: string, by = "the user") => `Plan approved by ${by} at ${time}. Open your first cards now (board.js add), then wait for them (board.js wait --mine --timeout 600).`;
export function bestAccount(accounts: (Pick<Usage, "week" | "fiveHour" | "quotaCoverage"> & { name: string; limited?: boolean; configDir?: string; provider?: string; email?: string })[], except?: string): string | undefined {
  const isLim = (a: { name: string; limited?: boolean; configDir?: string; provider?: string; email?: string }) => a.limited ?? ((a.configDir !== undefined || a.email !== undefined || /@/.test(a.name)) && !!limitOf(a));
  const ok = accounts.filter(a => a.name !== except && !isLim(a) && a.quotaCoverage !== "incomplete" && a.week !== undefined && a.week < 95 && (a.fiveHour !== undefined ? a.fiveHour < 95 : a.quotaCoverage === "weekly-only"));
  ok.sort((a, b) => a.week! - b.week! || (a.fiveHour === undefined ? (b.fiveHour === undefined ? 0 : 1) : b.fiveHour === undefined ? -1 : a.fiveHour - b.fiveHour));
  return ok[0]?.name;
}
export const headlessFiles = (dir: string, id: string) => ({ promptFile: path.join(dir, "launch", `${id}.prompt.txt`), followUpFile: path.join(dir, "launch", `${id}.followup.txt`), script: path.join(dir, "launch", `${id}.run.${process.platform === "win32" ? "cmd" : "sh"}`), stream: path.join(dir, "stream", `${id}.jsonl`), stderr: path.join(dir, "stream", `${id}.stderr.txt`) });
export const HEADLESS_ALLOW = [...["node", "npm", "npx", "git", "ls", "cat", "echo", "mkdir", "cp", "test", "pwsh", "powershell", "python", "sh"].map((c) => `Bash(${c} *)`), ...["node", "npm", "npx", "git", "python", "Get-ChildItem", "Get-Content", "Select-String", "Test-Path", "Copy-Item", "New-Item"].map((c) => `PowerShell(${c} *)`)];
export const managedPermissions = (defaultMode: string, managed: boolean, messaging = false): { defaultMode: string; allow?: string[] } =>
  managed && (defaultMode === "acceptEdits" || defaultMode === "auto") ? { defaultMode, allow: messaging ? [...HEADLESS_ALLOW, "mcp__entomatical_board__board_send", "mcp__entomatical_board__board_receive", "mcp__entomatical_board__chat_post", "mcp__entomatical_board__chat_read"] : HEADLESS_ALLOW } : { defaultMode };
export interface RunSummary { running: number; needsYou: number; done: number; open: number; cancelled: number; points: number | null; budget?: Budget; children: { id: string; title: string; status: string; points: number | null; interrupted?: boolean; /** @deprecated No longer populated after 3dcc7009; kept optional for legacy callers. */ takenOver?: boolean; cancelled?: boolean; held?: boolean; asked?: boolean }[] }
export function runSummary(root: Task, tasks: Task[], pointsOf: (t: Task) => number | null): RunSummary {
  const children = runCards(root.id, tasks).map((t) => ({ id: t.id, title: t.title, status: t.status, points: pointsOf(t), interrupted: !t.cancelled && t.interrupted && t.status === "review" || undefined, cancelled: t.cancelled || undefined, held: !!t.stepHold && t.status !== "done" || undefined, asked: !!t.takeoverAsk || undefined }));
  const points = children.reduce<number | null>((sum, c) => sum === null || c.points === null ? null : sum + c.points, 0);
  return { running: children.filter((c) => c.status === "running").length, needsYou: children.filter((c) => c.status === "needs-input" || c.interrupted || c.held || c.asked).length, done: children.filter((c) => c.status === "done").length, open: children.filter((c) => c.status !== "done" && !c.cancelled).length, cancelled: children.filter((c) => c.cancelled).length, points: points === null ? null : Math.round(points * 10) / 10, children };
}

export const GOVERNED_PROTOCOL = 3, PROVIDER_DEFAULTS = "provider-defaults";
export const GOVERNED_CAPABILITY = { protocol: GOVERNED_PROTOCOL, ops: ["add --profile --assignment-file --delegate-file", "submit", "overview --since", "integrate <child>", "readiness <id>", "council convene|reconcile|retry|show"],
  targetEffects: "only the user's Finish on the root, after the readiness check (phase 4); push is a separate choice in that Finish; children integrate into their opener's branch (integrate, or the user's Merge)", unsupported: ["watchers", "adopt", "claim", "claim-tree", "transfer", "request-takeover", "finish self", "plan-file runs"] };
export interface GovernedLimits { active: number; directChildren: number; depth: number }
export interface Delegation { allowed: string[]; defaultChild?: string; depth: number }
export interface Lease { card: string; op: string; at: string; state: "reserved" | "active"; owner?: string }
export interface Governance {
  v: 1; revision: number; at: string; setBy: "user-selection"; limits: GovernedLimits;
  profiles: Record<string, ProfileSelection>; delegation: Delegation; leases: Lease[]; seq: number;
  keys?: Record<string, { card: string; hash: string }>; noticed?: string;
  target?: { ref: string; sha: string }; council?: import("./council").CouncilRun;
}
export interface Assignment { key: string; outcome: string; owns?: string[]; acceptance?: string[]; evidence?: string[]; returns?: string }
export interface Submission { head: string; base: string; claimedBase?: string; summary: string; files: string[]; claimedFiles?: string[]; checksClaimed?: string[]; checks: string; limitations?: string; decisions?: string[]; covers?: string[]; at: string }

export const profileRef = (sel: ProfileSelection | undefined) => !sel ? undefined : sel.mode === "provider-defaults" ? PROVIDER_DEFAULTS : `${sel.snapshot.id}@${sel.snapshot.revision}`;
const posInt = (v: unknown, min: number, max: number) => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;

export function validateGovernance(raw: unknown, pin: (id: string) => ProfileSelection, now = new Date(), revision = 1): { governance: Governance } | { error: string } {
  const r = isObj(raw) ? raw : undefined;
  if (!r) return { error: "Governed run: no configuration" };
  const bad = unknownKey(r, ["limits", "allowed", "defaultChild", "council"]), l = r.limits;
  if (bad) return { error: `Governed run: unknown field ${bad}` };
  if (!l || typeof l !== "object") return { error: "Governed run: choose the limits (active executions, direct children, depth); there are no defaults" };
  const lim = l as Record<string, unknown>, badLim = unknownKey(lim, ["active", "directChildren", "depth"]);
  const err = pick([[badLim, `Governed run: unknown limit ${badLim}`], [!posInt(lim.active, 1, 32), "Governed run: active executions must be a whole number from 1 to 32 (it counts the root, coordinators, workers and judges)"], [!posInt(lim.directChildren, 1, 32) || (lim.directChildren as number) > (lim.active as number), "Governed run: direct children must be a whole number from 1 to the active limit"], [!posInt(lim.depth, 1, 8), "Governed run: depth must be a whole number from 1 to 8"], [!Array.isArray(r.allowed) || !r.allowed.length || r.allowed.length > 20 || !r.allowed.every((x) => typeof x === "string" && x.length <= 300) || new Set(r.allowed).size !== r.allowed.length, "Governed run: choose at least one profile children may use (Provider defaults counts only when chosen)"]]);
  if (err) return { error: err };
  const profiles: Record<string, ProfileSelection> = {}, allowed: string[] = [];
  for (const want of r.allowed as string[]) {
    if (want === PROVIDER_DEFAULTS) { profiles[want] = { mode: "provider-defaults" }; allowed.push(want); continue; }
    const [id, rev] = want.split("@");
    let sel: ProfileSelection;
    try { sel = pin(id); } catch (e) { return { error: `Governed run: ${errMsg(e)}` }; }
    const sErr = pick([[sel.mode !== "strict", `Governed run: ${want} is not a profile`], [rev !== undefined && sel.mode === "strict" && Number(rev) !== sel.snapshot.revision, () => `Governed run: ${want} is unavailable; ${id} is at revision ${sel.mode === "strict" ? sel.snapshot.revision : ""}`]]);
    if (sErr) return { error: sErr };
    const ref = profileRef(sel)!;
    if (profiles[ref]) return { error: `Governed run: ${ref} is listed twice` };
    profiles[ref] = sel; allowed.push(ref);
  }
  let defaultChild: string | undefined;
  if (r.defaultChild !== undefined && r.defaultChild !== null && r.defaultChild !== "") {
    if (typeof r.defaultChild !== "string") return { error: "Governed run: default child profile must be one of the allowed profiles" };
    defaultChild = allowed.find((a) => a === r.defaultChild || a.split("@")[0] === r.defaultChild);
    if (!defaultChild) return { error: `Governed run: default child profile ${r.defaultChild} is not among the allowed profiles` };
  }
  return { governance: { v: 1, revision, at: now.toISOString(), setBy: "user-selection", limits: { active: lim.active as number, directChildren: lim.directChildren as number, depth: lim.depth as number }, profiles, delegation: { allowed, ...(defaultChild ? { defaultChild } : {}), depth: lim.depth as number }, leases: [], seq: 0 } };
}
export const governedRootOf = (task: Task, tasks: Task[]) => governedRootIn(taskIndex(tasks), tasks, task);
function governedRootIn(g: TaskGraph, tasks: Task[], task: Task): { id: string; root?: Task } | undefined {
  const seen = new Set<string>();
  for (let t: Task | undefined = task, i = 0; t && i < 25 && !seen.has(t.id); i++) {
    seen.add(t.id);
    if (t.governed) return { id: t.id, root: t };
    if (t.governedBy) { const id = t.governedBy, first = g.byId.get(id); return { id, root: first?.governed ? first : tasks.find((x) => x.id === id && !!x.governed) }; }
    const up: string | undefined = t.openedBy ?? t.parentId; t = up ? g.byId.get(up) : undefined;
  }
  return undefined;
}
export function governedDepth(task: Task, rootId: string, tasks: Task[]): number {
  const g = taskIndex(tasks);
  let d = 0;
  for (let t: Task | undefined = task; t && t.id !== rootId && d < 25; d++) { const up: string | undefined = t.openedBy ?? t.parentId; t = up ? g.byId.get(up) : undefined; }
  return d;
}
export const allowanceOf = (t: Task): Delegation | undefined => t.governed ? t.governed.delegation : t.delegation;
export function childProfile(allowance: Delegation | undefined, g: Governance, requested?: string | null): { ref: string; selection: ProfileSelection } | { error: string } {
  if (!allowance) return { error: "Governed run: this card has no delegation allowance (a worker opens no cards)" };
  const ref = requested ? allowance.allowed.find((a) => a === requested || a.split("@")[0] === requested) ?? requested : allowance.defaultChild;
  const selection = ref ? g.profiles[ref] : undefined;
  const err = pick([
    [!ref, () => `Governed run: choice required. There is no default child profile; name one with --profile (${allowance.allowed.join(", ")})`],
    [!allowance.allowed.includes(ref!), () => `Governed run: profile ${ref} is not in this card's delegation allowance (${allowance.allowed.join(", ")})`],
    [!selection, () => `Governed run: profile ${ref} is not pinned in the run's approved configuration`],
    [selection?.mode === "strict" && snapshotProblem(selection), () => `Governed run: profile ${ref} is unavailable (${snapshotProblem(selection!)})`],
  ]);
  return err ? { error: err } : { ref: ref!, selection: selection! };
}
export function narrowDelegation(parent: Delegation | undefined, req: Partial<Delegation> | undefined, mayOpen: boolean): { delegation?: Delegation } | { error: string } {
  if (!mayOpen) return req ? { error: "delegate needs --may-open: a worker opens no cards" } : {};
  if (!parent) return { error: "Governed run: this card has no delegation allowance" };
  if (parent.depth < 2) return { error: `Governed run: depth. A coordinator here could not open cards (this card has ${parent.depth} edge${parent.depth === 1 ? "" : "s"} of delegation left)` };
  const allowed = req?.allowed ?? parent.allowed, outside = allowed.filter((a) => !parent.allowed.includes(a)), depth = req?.depth ?? parent.depth - 1;
  const err = pick([[outside.length, () => `Governed run: delegate ${outside.join(", ")} is outside this card's allowance (${parent.allowed.join(", ")}); a descendant never gets more than its parent`], [!allowed.length, "Governed run: a coordinator needs at least one profile to delegate"], [req?.defaultChild !== undefined && !allowed.includes(req.defaultChild), `Governed run: default child ${req?.defaultChild} is not among the delegated profiles`], [!Number.isInteger(depth) || depth < 1 || depth > parent.depth - 1, `Governed run: delegate depth must be from 1 to ${parent.depth - 1}`]]);
  if (err) return { error: err };
  const defaultChild = req?.defaultChild ?? (parent.defaultChild && allowed.includes(parent.defaultChild) ? parent.defaultChild : undefined);
  return { delegation: { allowed: [...allowed], ...(defaultChild ? { defaultChild } : {}), depth } };
}
export function governedBelow(task: Task, tasks: Task[]): Task | undefined {
  const g = taskGraph(tasks);
  const under = (t: Task) => { for (let x: Task | undefined = t, i = 0; x && i < 25; i++) { if (x.openedBy === task.id) return true; x = x.openedBy ? g.byId.get(x.openedBy) : undefined; } return false; };
  return runOf(g, task.id).cards.find((t) => (t.governed || t.governedBy) && under(t));
}
export function targetEffectRefusal(task: Task, tasks: Task[], what: string): string | undefined {
  const g = governedRootIn(taskIndex(tasks), tasks, task), held = g ? undefined : governedBelow(task, tasks);
  return g ? `${what} is blocked: card ${task.id} belongs to governed run ${g.id}, and ${what.toLowerCase()} is not an explicit authorization. A governed run reaches the target only through the user's Finish on its root after the readiness check (push is a separate choice there); a child reaches its run branch only through integrate (board.js integrate, or the user's Merge).`
    : held ? `${what} is blocked: governed card ${held.id} (run ${held.governedBy ?? held.id}) sits under card ${task.id}; a governed card's work reaches the target only through its own run's readiness check.` : undefined;
}
export interface LeaseView { live: (t: Task) => boolean; starting: (t: Task) => boolean; now: number; graceMs?: number }
export function releasable(l: Lease, t: Task | undefined, v: LeaseView): boolean {
  if (!t) return true;
  if (v.live(t) || t.status === "running") return false;
  if (l.state === "active") return true;
  const settledSince = ["review", "needs-input", "done"].includes(t.status) && (Date.parse(t.statusAt ?? "") || 0) > (Date.parse(l.at) || 0);
  return settledSince || !!t.launchError || !!t.cancelled || (!v.starting(t) && v.now - (Date.parse(l.at) || 0) > (v.graceMs ?? 120_000));
}
export function reconcileLeases(g: Governance, tasks: Task[], v: LeaseView): { leases: Lease[]; released: Lease[]; changed: boolean } {
  const leases: Lease[] = [], released: Lease[] = [], byId = taskIndex(tasks).byId;
  let changed = false;
  for (const l of g.leases) {
    const t = byId.get(l.card);
    if (releasable(l, t, v)) { released.push(l); changed = true; }
    else if (l.state === "reserved" && t && (v.live(t) || t.status === "running")) { leases.push({ ...l, state: "active" }); changed = true; }
    else leases.push(l);
  }
  return { leases, released, changed };
}
export interface Waiter { task: Task; kind: "continuation" | "judge" | "start" }
const KIND_RANK = { continuation: 0, judge: 1, start: 2 } as const, KIND_TEXT = { continuation: "parent continuation", judge: "judge", start: "ready card" } as const;
const opener = (t: Task, rootId: string) => t.id === rootId ? undefined : t.openedBy ?? t.parentId;
export const waiterKind = (t: Task): Waiter["kind"] => t.role === "judge" || t.council ? "judge" : (t.governed || t.delegation) && t.sessionId ? "continuation" : "start";
function leaseGroups(g: Governance, tasks: Task[], rootId: string): Map<string | undefined, number> {
  const byId = taskIndex(tasks).byId, counts = new Map<string | undefined, number>();
  for (const l of g.leases) { const x = byId.get(l.card); if (x) { const p = opener(x, rootId); counts.set(p, (counts.get(p) ?? 0) + 1); } }
  return counts;
}
export const admissionOrder = (waiting: Waiter[], g: Governance, tasks: Task[], rootId: string) => orderByLeaseGroups(waiting, leaseGroups(g, tasks, rootId), rootId);
const orderByLeaseGroups = (waiting: Waiter[], counts: Map<string | undefined, number>, rootId: string) => {
  const gA = (p: string | undefined) => counts.get(p) ?? 0, since = (t: Task) => Date.parse(t.statusAt ?? t.createdAt) || 0;
  return [...waiting].sort((a, b) => KIND_RANK[a.kind] - KIND_RANK[b.kind] || gA(opener(a.task, rootId)) - gA(opener(b.task, rootId)) || since(a.task) - since(b.task) || a.task.id.localeCompare(b.task.id));
};
export function admission(card: Task, root: Task, tasks: Task[], waiting: Waiter[]): string | undefined {
  const g = root.governed!, held = new Set(g.leases.map((l) => l.card));
  if (held.has(card.id)) return undefined;
  const limit = g.limits.active, used = g.leases.length;
  if (used >= limit) return `Waiting for an execution lease: ${used} of ${limit} active in governed run ${root.id}`;
  const counts = leaseGroups(g, tasks, root.id), fits = (t: Task) => { const p = opener(t, root.id); return !p || (counts.get(p) ?? 0) < g.limits.directChildren; };
  if (!fits(card)) return `Waiting for an execution lease: card ${opener(card, root.id)} already has ${g.limits.directChildren} direct children active`;
  const all = waiting.some((w) => w.task.id === card.id) ? waiting : [...waiting, { task: card, kind: waiterKind(card) }];
  const ahead = orderByLeaseGroups(all.filter((w) => fits(w.task) && !held.has(w.task.id)), counts, root.id).slice(0, limit - used);
  return ahead.some((w) => w.task.id === card.id) ? undefined : `Waiting for an execution lease: the free ${limit - used === 1 ? "slot is" : "slots are"} reserved for ${ahead.map((w) => `${w.task.id} (${KIND_TEXT[w.kind]})`).join(", ")}`;
}
export function deadlock(root: Task, tasks: Task[], waiting: Waiter[]): string | undefined {
  const g = root.governed!;
  if (g.leases.length < g.limits.active || !waiting.length) return undefined;
  const byId = taskIndex(tasks).byId, holders = g.leases.map((l) => byId.get(l.card));
  return holders.some((t) => !t || t.status === "running" || (t.status === "queued" && !t.sessionId)) ? undefined
    : `Capacity deadlock in governed run ${root.id}: all ${g.limits.active} execution leases are held by sessions that are not working (${holders.map((t) => `${t!.id} ${t!.status}`).join(", ")}) while ${waiting.length} ready card${waiting.length === 1 ? "" : "s"} wait (${waiting.map((w) => w.task.id).join(", ")}). A lease is released only when its session has ended: finish that turn or stop one of the holders.`;
}
export function dependencyBlock(task: Task, tasks: Task[]): string | undefined {
  if (!task.dependsOn?.length) return undefined;
  const byId = taskIndex(tasks).byId;
  for (const id of task.dependsOn) {
    const d = byId.get(id);
    if (!d) return `Blocked: dependency ${id} is missing; a governed run never counts a deleted card as accepted. Cancel this card or reassign the work`;
    if (d.discarded || d.cancelled || (d.launchError && d.status !== "done")) return `Blocked: dependency ${d.id} (${d.title}) failed (${d.discarded ? "discarded" : d.cancelled ? "cancelled" : "launch failed"}); reassign it or cancel this card`;
  }
  return undefined;
}
export function dependencyCycle(tasks: Task[], extra?: { id: string; dependsOn: string[] }): string[] | undefined {
  const edges = new Map(tasks.map((t) => [t.id, t.dependsOn ?? []])), state = new Map<string, 1 | 2>(), stack: string[] = [];
  if (extra) edges.set(extra.id, extra.dependsOn);
  const visit = (id: string): string[] | undefined => {
    if (state.get(id) === 2) return undefined;
    if (state.get(id) === 1) return [...stack.slice(stack.indexOf(id)), id];
    state.set(id, 1); stack.push(id);
    for (const d of edges.get(id) ?? []) if (edges.has(d)) { const c = visit(d); if (c) return c; }
    stack.pop(); state.set(id, 2); return undefined;
  };
  for (const id of edges.keys()) { const c = visit(id); if (c) return c; }
  return undefined;
}
const normPath = (p: string) => p.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
export const pathsMeet = (a: string, b: string) => { const x = normPath(a), y = normPath(b); return x === y || x.startsWith(y + "/") || y.startsWith(x + "/"); };
export function overlaps(cards: Task[]): { a: string; b: string; paths: string[] }[] {
  const open = cards.filter((t) => t.status !== "done" && !t.cancelled && !t.discarded).map((t) => ({ id: t.id, paths: [...(t.assignment?.owns ?? []), ...(t.submission?.files ?? [])] })).filter((x) => x.paths.length);
  const out: { a: string; b: string; paths: string[] }[] = [];
  for (let i = 0; i < open.length; i++) for (let j = i + 1; j < open.length; j++) {
    const paths = [...new Set(open[i].paths.filter((p) => open[j].paths.some((q) => pathsMeet(p, q))).map(normPath))];
    if (paths.length) out.push({ a: open[i].id, b: open[j].id, paths: paths.slice(0, 10) });
  }
  return out;
}
export const payloadHash = (x: unknown): string => crypto.createHash("sha256").update(JSON.stringify(x) ?? "undefined").digest("hex");
export function governedBrief(root: Task): Record<string, unknown> {
  const g = root.governed!;
  return { root: root.id, title: root.title, outcome: root.prompt.slice(0, 600), decisions: [`Governed configuration selected by the user at ${g.at} (revision ${g.revision})`],
    allowances: { limits: g.limits, allowed: g.delegation.allowed, defaultChild: g.delegation.defaultChild ?? null, rootProfile: profileRef(root.profile) ?? PROVIDER_DEFAULTS },
    targetEffects: "the user's Finish on the root after the readiness check (board.js readiness self); push only when he chooses it; children integrate into their opener's branch",
    council: g.council ? { name: g.council.snapshot.name, ref: `${g.council.snapshot.id}@${g.council.snapshot.revision}`, checkpoints: g.council.snapshot.checkpoints, rounds: g.council.snapshot.limits.rounds, how: "board.js council convene <checkpoint> once the candidate is clean and its checks passed; then board.js council reconcile <checkpoint> --file F.json for every material finding. Finish needs each checkpoint passed for the current candidate." } : "not configured" };
}
export interface OverviewView { waitOf: (t: Task) => string | undefined; live: (t: Task) => boolean; current: (t: Task) => boolean | undefined; waiting: Waiter[]; budget?: Budget; council?: unknown }
export function governedOverview(root: Task, tasks: Task[], v: OverviewView): Record<string, unknown> {
  const g = root.governed!, graph = taskIndex(tasks), members = tasks.filter((t) => t.id !== root.id && governedRootIn(graph, tasks, t)?.id === root.id);
  const line = (t: Task, extra: Record<string, unknown> = {}) => ({ id: t.id, title: t.title.slice(0, 80), by: opener(t, root.id) ?? null, ...(t.assignment ? { key: t.assignment.key } : {}), profile: profileRef(t.profile) ?? PROVIDER_DEFAULTS, ...extra });
  const groups: Record<string, unknown[]> = { running: [], queued: [], waiting: [], blocked: [], ready: [], completed: [], cancelled: [] }, decisions: { id: string; text: string }[] = [];
  for (const t of members) {
    if (t.council) continue;
    const wait = v.waitOf(t);
    if (t.conflict && t.status !== "done" && !t.cancelled && !t.discarded) decisions.push({ id: t.id, text: `integration into ${t.conflict.into} conflicts in ${t.conflict.files.join(", ")}: serialize the work or name one integration owner` });
    if (t.cancelled || t.discarded) groups.cancelled.push(line(t));
    else if (t.status === "done") groups.completed.push(line(t, { ...(t.submission ? { head: t.submission.head.slice(0, 12) } : {}), ...(t.integrated ? { integrated: { into: t.integrated.into, after: t.integrated.after.slice(0, 12) } } : {}) }));
    else if (t.status === "running") groups.running.push(line(t));
    else if (t.status === "needs-input" || t.launchError) { decisions.push({ id: t.id, text: t.launchError ? `launch failed: ${t.launchError.slice(0, 200)}` : "needs input" }); groups.waiting.push(line(t)); }
    else if (t.submission && t.status === "review") groups.ready.push(line(t, { head: t.submission.head.slice(0, 12), files: t.submission.files.length, checks: t.completion?.commands.length ? t.checks?.status ?? "not run" : "none required", current: v.current(t) ?? "unknown" }));
    else if (wait?.startsWith("Blocked")) groups.blocked.push(line(t, { reason: wait }));
    else if (t.status === "queued") groups.queued.push(line(t, wait ? { reason: wait } : {}));
    else groups.waiting.push(line(t, { live: v.live(t) }));
  }
  const dl = deadlock(root, tasks, v.waiting); if (dl) decisions.push({ id: root.id, text: dl });
  for (const o of overlaps(members)) decisions.push({ id: o.a, text: `overlap with ${o.b} on ${o.paths.join(", ")}: serialize (--after) or name one integration owner` });
  return { protocol: GOVERNED_PROTOCOL, seq: g.seq, root: { id: root.id, status: root.status, live: v.live(root) }, leases: { active: g.leases.length, limit: g.limits.active, holders: g.leases.map((l) => ({ card: l.card, state: l.state, since: l.at })) }, ...groups, decisions, council: v.council ?? "not configured", budget: v.budget ? { used: v.budget.used, cap: v.budget.cap, unknown: v.budget.unknown } : "no points budget set", evidence: "board.js show <id> (status, checks, recent events); board.js events <id>; checks receipts under .entomatical/checks/<id>/" };
}
