// The orchestrator's rules (spec docs/agents/README.md: 4.1, 4.3, 5.3, section 8; F69, F71, F75, F76;
// 4 November 2026): inbox requests, their validation and refusals, the run's membership and caps, the prompt prefix, the plan
// summary, settle notices, account headroom and the headless command line. Pure of VS Code and of the file system, so tests
// drive every refusal directly. The board (src/board.ts) reads and writes the files and runs the sessions.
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

export const DEFAULT_CAPS: Caps = { open: 4, total: 600, depth: 4, followUps: 3, pending: 3, watchers: 3, perWatcher: 4 };
/** Caps from settings or a root plan proposal. Approval fixes one budget for the whole tree. */
export function capsFrom(raw: unknown): Caps {
  const r = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const n = (k: keyof Caps, d: number) => (typeof r[k] === "number" && Number.isFinite(r[k] as number) && (r[k] as number) >= 0 ? Math.floor(r[k] as number) : d);
  const caps: Caps = { open: n("open", 4), total: n("total", 600), depth: Math.min(8, n("depth", 4)), followUps: n("followUps", 3), pending: n("pending", 3), watchers: n("watchers", 3), perWatcher: n("perWatcher", 4) };
  if (typeof r.pointsFiveHour === "number" && Number.isFinite(r.pointsFiveHour) && r.pointsFiveHour > 0) caps.pointsFiveHour = r.pointsFiveHour;
  if (typeof r.points === "number" && Number.isFinite(r.points) && r.points > 0) caps.points = r.points;
  if (r.mayClaim === 1) caps.mayClaim = 1;
  return caps;
}
/** Caps keys a plan may propose beyond DEFAULT_CAPS. mayClaim (F95) is 0 or 1: whether the run's coordinators may claim too. */
export const EXTRA_CAPS = ["pointsFiveHour", "points", "mayClaim"];

/** Every runtime a card can run on; Grok and Antigravity speak ACP (src/acp.ts). */
export const RUNTIMES = ["claude", "codex", "grok", "antigravity"] as const;
export type Runtime = typeof RUNTIMES[number];
export const OPS = ["add", "send", "receive", "stop", "resume", "done", "cancel", "adopt", "rebind", "ready", "note", "plan", "discard", "switch", "finish", "screen", "type",
  "claim", "claim-tree", "request-takeover", "transfer", "handoff", "turn-done", "submit", "integrate", "readiness", "council", "read", "elrond", "park", "approve", "deny", "ui"] as const;
export type Op = typeof OPS[number];
/**
 * F187 (the user, 8 December 2026: "the verbiage to match what the user sees. Focus and anything in the drop down menu"): the `ui` op
 * carries one of these, the message type handle() in src/extension.ts takes for the card's Focus button or a menu item. Each maps to
 * the board.js verb that reads as its label (UI_VERBS) and the label itself (UI_LABELS).
 */
export const UI_ACTIONS = ["open", "rename", "generateTitle", "writeHandoff", "switchAccount", "asana", "obsidian", "subtask", "done", "reopen", "createPr",
  "merge", "discard", "delete", "pauseRun", "resumeRun", "stopRun", "archiveRun", "makeOrchestrator", "finish"] as const;
export type UiAction = typeof UI_ACTIONS[number];
export const UI_VERBS: Record<UiAction, string> = { open: "focus", rename: "rename", generateTitle: "generate-title", writeHandoff: "write-handoff", switchAccount: "switch-account",
  asana: "asana-task", obsidian: "obsidian-note", subtask: "new-subtask", done: "mark-done", reopen: "reopen", createPr: "create-pull-request", merge: "merge",
  discard: "discard-worktree", delete: "delete-task", pauseRun: "pause-run", resumeRun: "resume-run", stopRun: "stop-run", archiveRun: "archive-run", makeOrchestrator: "allow-delegation", finish: "finish" };
export const UI_LABELS: Record<UiAction, string> = { open: "Focus", rename: "Rename", generateTitle: "Generate title", writeHandoff: "Write handoff", switchAccount: "Switch account",
  asana: "Asana task", obsidian: "Obsidian note", subtask: "New subtask", done: "Mark done", reopen: "Reopen", createPr: "Create Pull Request", merge: "Merge",
  discard: "Discard worktree", delete: "Delete task", pauseRun: "Pause run", resumeRun: "Resume run", stopRun: "Stop run", archiveRun: "Archive run", makeOrchestrator: "Allow delegation", finish: "Finish" };
/** F187: the actions that end a card or a run; a card's own run keeps its own way to end them (uiRefusal). */
export const UI_ENDING: readonly UiAction[] = ["done", "finish", "merge", "discard", "delete", "stopRun", "archiveRun"];
/** F187: the actions that open a dialog or picker for the user; the board starts them and answers at once (the CLI waits 20 s at most). */
export const uiAsksUser = (action: UiAction, account?: string | null) =>
  ["finish", "merge", "discard", "delete", "stopRun", "archiveRun", "createPr", "asana", "obsidian", "subtask"].includes(action) || (action === "switchAccount" && !account);
/** F95: `transfer` was `handoff` until 27 November 2026 ("handoff" now means only the docs, F101); the old name is still accepted and read as transfer. */
const OP_ALIASES: Partial<Record<string, Op>> = { handoff: "transfer" };
export interface RunPolicy { allow: string[]; deny: string[]; noSync: boolean }
/**
 * Accept both the UI aliases and the full Claude model identifiers reported by sessions: a full id becomes its family's short name,
 * unless it is another version the claude binary lists, which stays the exact id it is (models.ts claudeName, 28 November 2026).
 */
export const normalizeModel = (model: string) => claudeName(model);
export interface Request {
  v: 1; op: Op; by: string; session: string | null; at: string; nonce: string;
  title?: string; prompt?: string; parent?: string | null; account?: string | null; model?: string | null; effort?: string | null; permission?: string | null;
  planner?: string | null; plannerEffort?: string | null; executor?: string | null; executorEffort?: string | null;
  completion?: { commands: string[]; doneWhen?: string; goal?: string; conditions?: { text: string; evidence: string; check: string; basis: string }[] } | null; autoRule?: boolean; after?: string[]; start?: "auto" | "manual"; mayOpen?: boolean;
  id?: string; text?: string; self?: true; inferredEditor?: true;
  runtime?: Runtime;
  /** screen (F89): how many lines of the card terminal to return. type (F89): named keys, Enter after the text, type over the user's input. */
  lines?: number; keys?: string[]; enter?: boolean; override?: boolean;
  role?: "judge" | "scribe" | "research";
  judge?: boolean;
  watch?: string[];
  caps?: Partial<Caps>;
  policy?: RunPolicy;
  /** claim, claim-tree, request-takeover, transfer (F95): why, for the audit record and the user. transfer: the receiving card. */
  reason?: string; to?: string;
  /** Phase 3: the client's protocol (GOVERNED_PROTOCOL carries governed fields); governed runs refuse older clients. */
  protocol?: number;
  /** Phase 3 add: the child's profile ref, its bounded assignment, and a narrowed delegation for a coordinator. */
  profile?: string; assignment?: Assignment; delegate?: Partial<Delegation>;
  /** Phase 3 submit: the submission of a governed child. */
  head?: string; base?: string; summary?: string; files?: string[]; claimedChecks?: string[]; limitations?: string; decisions?: string[]; covers?: string[];
  /** Phase 5 council (the root only): convene a checkpoint, reconcile its findings, retry a member, or show the record. */
  action?: "convene" | "reconcile" | "retry" | "show" | UiAction; checkpoint?: string; member?: string; dispositions?: unknown[];
  /** Meta Lord: read packet turns, Council of Elrond question/draft, park note, skipped test reason, and deferred-test reset on add. */
  turns?: number; question?: string; draft?: string; note?: string; parkReason?: "ready" | "needs-human" | "provider-blocked"; outcomeEvidence?: string; testsSkipped?: string; clearDeferredTests?: boolean;
}
const ID = /^[0-9a-f]{6}$/;
/** The key names board.js type accepts (TERMINAL_KEYS in cardTerminal.ts holds their bytes). */
export const TYPE_KEYS = ["enter", "escape", "tab", "shift-tab", "backspace", "up", "down", "right", "left", "ctrl-c", "ctrl-d", "ctrl-l", "ctrl-u", "ctrl-o", "ctrl-r", "ctrl-t"];
const FIELDS: Record<Op, string[]> = {
  add: ["title", "prompt", "parent", "account", "model", "effort", "permission", "planner", "plannerEffort", "executor", "executorEffort", "completion", "autoRule", "after", "start", "mayOpen", "runtime", "role", "judge", "watch", "profile", "assignment", "delegate", "clearDeferredTests"],
  send: ["id", "text", "inferredEditor"], receive: ["inferredEditor"], stop: ["id"], resume: ["id"], done: ["id", "outcomeEvidence"], cancel: ["id"], adopt: ["id"], rebind: [], ready: [], note: ["text"], plan: ["caps", "policy"],
  discard: ["id"], switch: ["id", "account"], finish: ["self", "id", "testsSkipped", "outcomeEvidence"], screen: ["id", "lines"], type: ["id", "text", "keys", "enter", "override"],
  claim: ["id", "reason"], "claim-tree": ["id", "reason"], "request-takeover": ["id", "reason"], transfer: ["id", "self", "to", "reason"], handoff: ["id", "self", "to", "reason"], "turn-done": [],
  submit: ["head", "base", "summary", "files", "claimedChecks", "limitations", "decisions", "covers"],
  integrate: ["id"], readiness: ["id"], council: ["action", "checkpoint", "member", "dispositions"],
  read: ["id", "turns"], elrond: ["id", "question", "draft"], park: ["id", "note", "parkReason", "testsSkipped", "outcomeEvidence"], approve: ["id"], deny: ["id"],
  ui: ["id", "action", "title", "account"],
};
const COMMON = ["v", "op", "by", "session", "at", "nonce", "protocol"];
export const PROMPT_CAP = 24_000, TITLE_CAP = 200;

/** A request file's content against the fixed schema: unknown keys refused, texts capped, enums checked. */
export function validateRequest(raw: unknown, nonce: string): { request: Request } | { error: string } {
  const e = (error: string) => ({ error });
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return e("Not a request object");
  const r = raw as Record<string, unknown>;
  if (r.v !== 1) return e("Unknown request version");
  if (typeof r.op !== "string" || !(OPS as readonly string[]).includes(r.op)) return e(`Unknown op ${String(r.op)}`);
  const op = OP_ALIASES[r.op] ?? r.op as Op;
  if (typeof r.by !== "string" || !ID.test(r.by)) return e("Missing by: run this from a task session (ENTOMATICAL_TASK)");
  if (r.session !== undefined && r.session !== null) {
    if (typeof r.session !== "string") return e("session must be a string");
    if (r.session.length > 200) return e("session is longer than 200 characters");
    if (/[\r\n\x00-\x1f\x7f]/.test(r.session)) return e("session contains control characters");
  }
  for (const k of Object.keys(r)) if (!COMMON.includes(k) && !FIELDS[op].includes(k)) return e(`Unknown field "${k}" for ${op}`);
  const str = (k: string, cap: number, required: boolean): string | undefined => {
    const v = r[k];
    if (v === undefined || v === null) { if (required) throw new Error(`${op} needs ${k}`); return undefined; }
    if (typeof v !== "string") throw new Error(`${k} must be text`);
    if (required && !v.trim()) throw new Error(`${op} needs ${k}`);
    if (v.length > cap) throw new Error(`${k} is longer than ${cap} characters`);
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(v)) throw new Error(`${k} contains control characters`);
    return v;
  };
  try {
    const request: Request = { v: 1, op, by: r.by, session: typeof r.session === "string" ? r.session : null, at: typeof r.at === "string" ? r.at : new Date().toISOString(), nonce };
    if (r.outcomeEvidence !== undefined) request.outcomeEvidence = str("outcomeEvidence", 1200, true)!.trim();
    if (r.protocol !== undefined) { if (!Number.isInteger(r.protocol) || (r.protocol as number) < 1) return e("protocol must be a whole number"); request.protocol = r.protocol as number; }
    if (r.inferredEditor !== undefined) {
      if (r.inferredEditor !== true) return e("inferredEditor must be true");
      request.inferredEditor = true;
    }
    const list = (k: string, max: number, cap: number, re?: RegExp): string[] | undefined => {
      const v = r[k];
      if (v === undefined || v === null) return undefined;
      if (!Array.isArray(v) || v.length > max || !v.every((x) => typeof x === "string" && x.trim() && x.length <= cap && !/[\x00-\x1f\x7f]/.test(x) && (!re || re.test(x)))) throw new Error(`${k} must be a list of up to ${max} texts`);
      return (v as string[]).map((x) => x.trim());
    };
    if (op === "add") {
      request.title = str("title", TITLE_CAP, true)!.trim(); request.prompt = str("prompt", PROMPT_CAP, true)!;
      // A title is one line (audit of 4 December 2026, finding 12): the board puts it into its own lines, such as a message's header.
      if (/[\r\n\u2028\u2029]/.test(request.title)) return e("title must be one line: it holds a line break");
      request.parent = str("parent", 6, false) ?? null;
      if (request.parent && !ID.test(request.parent)) return e("parent is not a card id");
      request.account = str("account", 200, false) ?? null; request.model = str("model", 40, false) ?? null; request.effort = str("effort", 20, false) ?? null; request.permission = str("permission", 20, false) ?? null;
      request.planner = str("planner", 40, false) ?? null; request.plannerEffort = str("plannerEffort", 20, false) ?? null;
      request.executor = str("executor", 40, false) ?? null; request.executorEffort = str("executorEffort", 20, false) ?? null;
      if (r.completion !== undefined && r.completion !== null) {
        if (typeof r.completion !== "object" || Array.isArray(r.completion)) return e("completion must be an object or null");
        const c = r.completion as Record<string, unknown>;
        for (const k of Object.keys(c)) if (!["commands", "doneWhen", "goal", "conditions"].includes(k)) return e(`Unknown completion field "${k}"`);
        // JSON Schema maxLength measures Unicode code points, not UTF-16 code units.
        const fits = (v: unknown, cap: number): v is string => typeof v === "string" && [...v].length <= cap;
        if (!Array.isArray(c.commands) || c.commands.length > 10 || !c.commands.every((x) => fits(x, 400))) return e("completion.commands must be an array of up to ten strings of at most 400 characters");
        for (const k of ["doneWhen", "goal"]) if (c[k] !== undefined && !fits(c[k], 1000)) return e(`completion.${k} must be text of at most 1000 characters`);
        request.completion = { commands: c.commands, ...(typeof c.doneWhen === "string" ? { doneWhen: c.doneWhen } : {}), ...(typeof c.goal === "string" ? { goal: c.goal } : {}) };
        // The board writes the numbered condition list and binds named catalogue checks.
        if (c.conditions !== undefined) {
          if (!Array.isArray(c.conditions) || !c.conditions.length || c.conditions.length > 12) return e("completion.conditions must be an array of one to twelve conditions");
          const conditions: NonNullable<NonNullable<Request["completion"]>["conditions"]> = [];
          for (const [i, x] of c.conditions.entries()) {
            const at = `completion.conditions[${i}]`;
            if (!x || typeof x !== "object" || Array.isArray(x)) return e(`${at} must be an object`);
            for (const k of Object.keys(x)) if (!["text", "check", "evidence"].includes(k)) return e(`Unknown field ${at}.${k}`);
            if (!fits(x.text, 400) || !x.text.trim()) return e(`${at}.text must be nonblank text of at most 400 characters`);
            if (x.check !== undefined && !fits(x.check, 80)) return e(`${at}.check must be text of at most 80 characters`);
            if (x.evidence !== undefined && !fits(x.evidence, 400)) return e(`${at}.evidence must be text of at most 400 characters`);
            conditions.push({ text: x.text.replace(/\s+/g, " ").trim(), evidence: (x.evidence ?? "").replace(/\s+/g, " ").trim(), check: (x.check ?? "").trim(), basis: "delegated" });
          }
          request.completion.conditions = conditions;
        }
      } else request.completion = null;
      request.autoRule = r.autoRule === true;
      if (r.after !== undefined && (!Array.isArray(r.after) || r.after.length > 20 || !r.after.every((x) => typeof x === "string" && ID.test(x)))) return e("after must be a list of card ids");
      request.after = (r.after as string[] | undefined) ?? [];
      if (r.start !== undefined && r.start !== "auto" && r.start !== "manual") return e("start must be auto or manual");
      request.start = (r.start as "auto" | "manual" | undefined) ?? "auto";
      request.mayOpen = r.mayOpen === true;
      if (r.role !== undefined && !["judge", "scribe", "research"].includes(String(r.role))) return e("role must be judge, scribe or research");
      if (r.role) request.role = r.role as Request["role"];
      if (r.judge !== undefined && typeof r.judge !== "boolean") return e("judge must be true or false");
      if (r.judge !== undefined) request.judge = r.judge === true;
      if (r.clearDeferredTests !== undefined && typeof r.clearDeferredTests !== "boolean") return e("clearDeferredTests must be true or false");
      if (r.clearDeferredTests === true) request.clearDeferredTests = true;
      if (r.watch !== undefined && (!Array.isArray(r.watch) || !r.watch.length || r.watch.length > 20 || !r.watch.every((id) => typeof id === "string" && ID.test(id)) || new Set(r.watch).size !== r.watch.length)) return e("watch must be a nonempty list of distinct card ids");
      if (r.watch) request.watch = r.watch as string[];
      if (request.watch && (!request.mayOpen || request.role)) return e("watch needs --may-open and cannot be a fixed role");
      if (request.role && request.mayOpen) return e("A fixed role cannot open cards");
      if (request.role && request.judge) return e("A fixed role cannot itself request judgment");
      if (r.runtime !== undefined && !(RUNTIMES as readonly unknown[]).includes(r.runtime)) return e(`runtime must be ${RUNTIMES.slice(0, -1).join(", ")} or ${RUNTIMES.at(-1)}`);
      if (r.runtime) request.runtime = r.runtime as Runtime;
      if (request.model) request.model = normalizeModel(request.model);
      // Phase 3: requests only name a profile and narrow; nothing here can widen the run's trusted configuration.
      if (r.profile !== undefined) request.profile = str("profile", 300, true)!.trim();
      if (r.assignment !== undefined) {
        const a = r.assignment as Record<string, unknown>;
        if (!a || typeof a !== "object" || Array.isArray(a)) return e("assignment must be an object");
        for (const k of Object.keys(a)) if (!["key", "outcome", "owns", "acceptance", "evidence", "returns"].includes(k)) return e(`Unknown assignment field "${k}"`);
        if (typeof a.key !== "string" || !/^[A-Za-z0-9._-]{1,64}$/.test(a.key)) return e("assignment.key must be 1 to 64 letters, digits, dot, dash or underscore");
        if (typeof a.outcome !== "string" || !a.outcome.trim() || a.outcome.length > 1000) return e("assignment.outcome must be a text of up to 1000 characters");
        const ctl = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/; // pasted into prompts and notices
        if (ctl.test(a.outcome)) return e("assignment.outcome contains control characters");
        const sub = (k: string, max: number, cap: number) => { const v = a[k]; if (v === undefined) return undefined; if (!Array.isArray(v) || v.length > max || !v.every((x) => typeof x === "string" && x.trim() && x.length <= cap && !ctl.test(x))) throw new Error(`assignment.${k} must be a list of up to ${max} texts without control characters`); return (v as string[]).map((x) => x.trim()); };
        if (a.returns !== undefined && (typeof a.returns !== "string" || a.returns.length > 500 || ctl.test(a.returns))) return e("assignment.returns must be a text of up to 500 characters without control characters");
        const owns = sub("owns", 20, 200), acceptance = sub("acceptance", 20, 40), evidence = sub("evidence", 10, 200);
        request.assignment = { key: a.key, outcome: a.outcome.trim(), ...(owns ? { owns } : {}), ...(acceptance ? { acceptance } : {}), ...(evidence ? { evidence } : {}), ...(typeof a.returns === "string" && a.returns.trim() ? { returns: a.returns.trim() } : {}) };
      }
      if (r.delegate !== undefined) {
        const d = r.delegate as Record<string, unknown>;
        if (!d || typeof d !== "object" || Array.isArray(d) || Object.keys(d).some((k) => !["allowed", "defaultChild", "depth"].includes(k))) return e("delegate takes allowed, defaultChild and depth");
        if (d.allowed !== undefined && (!Array.isArray(d.allowed) || d.allowed.length > 20 || !d.allowed.every((x) => typeof x === "string" && x.length <= 300))) return e("delegate.allowed must be a list of profile refs");
        if (d.defaultChild !== undefined && typeof d.defaultChild !== "string") return e("delegate.defaultChild must be a profile ref");
        if (d.depth !== undefined && !Number.isInteger(d.depth)) return e("delegate.depth must be a whole number");
        request.delegate = { ...(d.allowed ? { allowed: d.allowed as string[] } : {}), ...(typeof d.defaultChild === "string" ? { defaultChild: d.defaultChild } : {}), ...(d.depth !== undefined ? { depth: d.depth as number } : {}) };
        if (!request.mayOpen) return e("delegate needs --may-open: a worker opens no cards");
      }
    } else if (op === "submit") {
      request.head = str("head", 64, true)!.trim();
      if (!/^[0-9a-f]{7,64}$/.test(request.head)) return e("head must be a commit id");
      const base = str("base", 64, false)?.trim();
      if (base !== undefined) { if (!/^[0-9a-f]{7,64}$/.test(base)) return e("base must be a commit id"); request.base = base; }
      request.summary = str("summary", 4000, true)!.trim();
      const files = list("files", 200, 400), checks = list("claimedChecks", 20, 400), decisions = list("decisions", 10, 500), covers = list("covers", 40, 40);
      if (files) request.files = files; if (checks) request.claimedChecks = checks; if (decisions) request.decisions = decisions; if (covers) request.covers = covers;
      const limitations = str("limitations", 2000, false)?.trim();
      if (limitations) request.limitations = limitations;
    } else if (op === "council") {
      if (!["convene", "reconcile", "retry", "show"].includes(r.action as string)) return e("council action must be convene, reconcile, retry or show");
      request.action = r.action as Request["action"];
      const cp = str("checkpoint", 20, request.action !== "show");
      if (cp !== undefined) { if (!["plan", "milestone", "final"].includes(cp)) return e("checkpoint must be plan, milestone or final"); request.checkpoint = cp; }
      if (request.action === "retry") { request.member = str("member", 40, true)!.trim(); }
      if (request.action === "reconcile") {
        if (!Array.isArray(r.dispositions) || !r.dispositions.length || r.dispositions.length > 100 || JSON.stringify(r.dispositions).length > 100_000) return e("reconcile needs dispositions: a list of 1 to 100 (finding, disposition, evidence, rationale)");
        request.dispositions = r.dispositions as unknown[];
      } else if (r.dispositions !== undefined) return e("dispositions belong to council reconcile");
      if (request.action !== "retry" && r.member !== undefined) return e("member belongs to council retry");
    } else if (op === "plan") {
      if (r.caps !== undefined) {
        if (!r.caps || typeof r.caps !== "object" || Array.isArray(r.caps)) return e("caps must be an object");
        for (const [k, v] of Object.entries(r.caps)) if (![...Object.keys(DEFAULT_CAPS), ...EXTRA_CAPS].includes(k) || typeof v !== "number" || !Number.isFinite(v) || v < 0 || !Number.isInteger(v)) return e(`Invalid cap ${k}`);
        if ((r.caps as Caps).depth > 8) return e("depth must be at most 8");
        if ((r.caps as Caps).mayClaim !== undefined && (r.caps as Caps).mayClaim! > 1) return e("mayClaim must be 0 or 1");
        request.caps = r.caps as Partial<Caps>;
      }
      if (r.policy !== undefined) {
        const p = r.policy as RunPolicy;
        if (!p || typeof p !== "object" || Object.keys(p).some((k) => !["allow", "deny", "noSync"].includes(k)) || ![p.allow, p.deny].every((a) => Array.isArray(a) && a.length <= 30 && a.every((s) => typeof s === "string" && s.length <= 200)) || typeof p.noSync !== "boolean") return e("policy needs allow/deny string lists and noSync boolean");
        request.policy = p;
      }
    } else if (op === "rebind" || op === "receive" || op === "ready" || op === "turn-done") {
      if (op === "rebind" && !request.session?.trim()) return e("rebind needs this session's identity");
    } else if (op === "note") request.text = str("text", 1000, true)!.trim();
    else if (op === "finish") {
      // Two forms, never both. `finish self` is a request: the board reviews the run and finishes it on Done (F97 section 9).
      // `finish <id>` (F120) closes another card whose work is in the target already. Neither is a merge, push, install or publish verb.
      if (r.self === true) { if (r.id !== undefined) return e("finish takes a card id or self, not both"); request.self = true; }
      else if (r.self !== undefined) return e("self must be true");
      else {
        const id = str("id", 6, false);
        if (id === undefined) return e("finish needs self: true (your own card's run) or the id of a card whose work has landed");
        if (!ID.test(id)) return e("id is not a card id");
        request.id = id;
        const ts = str("testsSkipped", 500, false)?.trim();
        if (ts) request.testsSkipped = ts;
      }
    } else if (op === "ui") {
      // F187: a card's Focus button or one of its menu items; title only for rename, account only for switchAccount.
      request.id = str("id", 6, true)!;
      if (!ID.test(request.id)) return e("id is not a card id");
      if (typeof r.action !== "string" || !(UI_ACTIONS as readonly string[]).includes(r.action)) return e(`action must be one of: ${UI_ACTIONS.join(", ")}`);
      request.action = r.action as UiAction;
      if (r.title !== undefined) {
        if (request.action !== "rename") return e("title goes with rename only");
        request.title = str("title", TITLE_CAP, true)!.trim();
        if (/[\r\n\u2028\u2029]/.test(request.title)) return e("title must be one line: it holds a line break");
      }
      if (r.account !== undefined) {
        if (request.action !== "switchAccount") return e("account goes with switchAccount only");
        request.account = str("account", 200, true)!.trim();
      }
    } else if (op === "transfer") {
      // F95: one card (with its subtree) or `self`, every open card the caller opened, to another orchestrator card.
      if (r.self === true) { if (r.id !== undefined) return e("transfer takes a card id or self, not both"); request.self = true; }
      else if (r.self !== undefined) return e("self must be true");
      else { request.id = str("id", 6, true)!; if (!ID.test(request.id)) return e("id is not a card id"); }
      request.to = str("to", 6, true)!;
      if (!ID.test(request.to)) return e("to is not a card id");
      const reason = str("reason", 500, false)?.trim();
      if (reason) request.reason = reason;
    } else {
      request.id = str("id", 6, true)!;
      if (!ID.test(request.id)) return e("id is not a card id");
      if (op === "claim" || op === "claim-tree" || op === "request-takeover") request.reason = str("reason", 500, true)!.trim();
      if (op === "send") request.text = str("text", PROMPT_CAP, true)!;
      if (op === "switch") request.account = str("account", 200, true)!.trim();
      if (op === "screen" && r.lines !== undefined) {
        if (typeof r.lines !== "number" || !Number.isInteger(r.lines) || r.lines < 1 || r.lines > 500) return e("lines must be a whole number from 1 to 500");
        request.lines = r.lines;
      }
      if (op === "type") {
        // Text may hold tabs and newlines (a newline sends it as one paste) but no other control characters: those go as named keys.
        request.text = str("text", 8000, false);
        if (r.keys !== undefined) {
          if (!Array.isArray(r.keys) || r.keys.length > 20 || r.keys.some((k) => typeof k !== "string" || !TYPE_KEYS.includes(k))) return e(`keys must be up to 20 of: ${TYPE_KEYS.join(", ")}`);
          request.keys = r.keys as string[];
        }
        for (const k of ["enter", "override"] as const) if (r[k] !== undefined) { if (typeof r[k] !== "boolean") return e(`${k} must be true or false`); request[k] = r[k] as boolean; }
        if (!request.text && !request.keys?.length && !request.enter) return e("type needs text, keys or enter");
      }
      if (op === "read" && r.turns !== undefined) {
        if (typeof r.turns !== "number" || !Number.isInteger(r.turns) || r.turns < 1 || r.turns > 20) return e("turns must be a whole number from 1 to 20");
        request.turns = r.turns;
      }
      if (op === "elrond") {
        request.question = str("question", 4000, true)!.trim();
        request.draft = str("draft", PROMPT_CAP, false);
      }
      if (op === "park") {
        if (r.parkReason !== undefined) {
          if (r.parkReason !== "ready" && r.parkReason !== "needs-human" && r.parkReason !== "provider-blocked") return e("park reason must be ready, needs-human, or provider-blocked");
          request.parkReason = r.parkReason;
        }
        const note = str("note", 1000, false)?.trim();
        if (note) request.note = note;
        const ts = str("testsSkipped", 500, false)?.trim();
        if (ts) request.testsSkipped = ts;
      }
    }
    return { request };
  } catch (err) { return e(err instanceof Error ? err.message : String(err)); }
}

// ---- The task graph, indexed (performance overhaul, December 2026) ----
// The rules below walk opener and parent chains and collect runs on every request and every board pass. Each step was a
// `tasks.find` (O(n)), and a run's membership a fixed-point sweep (O(n x depth)), so a claim-tree or a governed overview on a busy
// board went quadratic. The index is kept per tasks array. Membership (runs, children) is checked against the array on every use
// (same length, the same objects, unchanged id, openedBy and parentId: O(n) compares, no allocation), so a card added, removed,
// replaced or moved to another opener is never answered from a stale index. A lookup by id needs less: each hit is checked in O(1)
// (the card is still at its place in the array and still has that id; otherwise the index is rebuilt), and a miss is answered by a
// scan, as before. Lookups return what `tasks.find` would: the first card with that id (a board never holds two).

interface Lookup { get(id: string): Task | undefined; has(id: string): boolean }
interface TaskGraph {
  objs: Task[]; ids: string[]; opened: (string | undefined)[]; parents: (string | undefined)[];
  /** Where each id first appears in objs. */
  pos: Map<string, number>;
  byId: Lookup;
  /** Cards by their openedBy, in board order. */
  children: Map<string, Task[]>;
  /** runCards memo: the ids under a root, and the cards in board order. */
  runs: Map<string, { ids: Set<string>; cards: Task[] }>;
  /** Two cards shared an id when the index was built (never on a real board). */
  dup: boolean;
}
const graphs = new WeakMap<Task[], TaskGraph>();

function buildGraph(tasks: Task[]): TaskGraph {
  const n = tasks.length;
  const get = (id: string): Task | undefined => {
    const i = g.pos.get(id);
    if (i === undefined) return tasks.find((t) => t.id === id);
    const t = tasks[i];
    return t === g.objs[i] && t.id === id ? t : buildGraph(tasks).byId.get(id);
  };
  const g: TaskGraph = { objs: tasks.slice(), ids: new Array(n), opened: new Array(n), parents: new Array(n), pos: new Map(), byId: { get, has: (id) => get(id) !== undefined },
    children: new Map(), runs: new Map(), dup: false };
  for (let i = 0; i < n; i++) {
    const t = tasks[i];
    g.ids[i] = t.id; g.opened[i] = t.openedBy; g.parents[i] = t.parentId;
    if (g.pos.has(t.id)) g.dup = true; else g.pos.set(t.id, i);
    if (t.openedBy) { const kids = g.children.get(t.openedBy); if (kids) kids.push(t); else g.children.set(t.openedBy, [t]); }
  }
  graphs.set(tasks, g);
  return g;
}
/** The index for lookups by id only: rebuilt when the array's length changed; each hit checks itself. */
function taskIndex(tasks: Task[]): TaskGraph {
  const g = graphs.get(tasks);
  return g && g.objs.length === tasks.length ? g : buildGraph(tasks);
}
/** The index for membership (children, runs): checked against the whole array first. */
function taskGraph(tasks: Task[]): TaskGraph {
  const old = graphs.get(tasks), n = tasks.length;
  if (old && old.objs.length === n) {
    let i = 0;
    for (; i < n; i++) { const t = tasks[i]; if (t !== old.objs[i] || t.id !== old.ids[i] || t.openedBy !== old.opened[i] || t.parentId !== old.parents[i]) break; }
    if (i === n) return old;
  }
  return buildGraph(tasks);
}

/** The cards whose openedBy chain reaches rootId (never rootId itself), as ids and in board order. Memoized while the index holds. */
function runOf(g: TaskGraph, rootId: string): { ids: Set<string>; cards: Task[] } {
  const hit = g.runs.get(rootId);
  if (hit) return hit;
  const inRun = new Set([rootId]), stack = [rootId];
  while (stack.length) for (const t of g.children.get(stack.pop()!) ?? []) if (!inRun.has(t.id)) { inRun.add(t.id); stack.push(t.id); }
  inRun.delete(rootId);
  const cards = inRun.size ? g.objs.filter((t) => t.id !== rootId && inRun.has(t.id)) : [];
  const run = { ids: inRun, cards };
  g.runs.set(rootId, run);
  return run;
}

function ancestorsIn(g: TaskGraph, task: Task): Task[] {
  const out: Task[] = [], seen = new Set([task.id]);
  for (let t: Task | undefined = task; t?.parentId && out.length < 20;) {
    const p = g.byId.get(t.parentId);
    if (!p || seen.has(p.id)) break;
    seen.add(p.id); out.push(p); t = p;
  }
  return out;
}
const runRootIn = (g: TaskGraph, task: Task): Task | undefined => task.orchestrator ? g.byId.get(task.orchestrator.root ?? task.id) ?? task : undefined;
function depthIn(g: TaskGraph, task: Task): number {
  let d = 0;
  for (let t: Task | undefined = task; t?.openedBy && d < 10; d++) t = g.byId.get(t.openedBy);
  return d;
}
function masterIn(g: TaskGraph, task: Task): Task | undefined {
  let t: Task | undefined = task;
  for (let i = 0; t?.openedBy && i < 10; i++) t = g.byId.get(t.openedBy);
  return t;
}

/** A card's ancestors by parentId: its parent, grandparent and so on (F89). */
export const ancestorsOf = (task: Task, tasks: Task[]): Task[] => ancestorsIn(taskIndex(tasks), task);
/** The run's top orchestrator for a card with orchestrator rights (itself, or its root for a --may-open child). */
export const runRoot = (task: Task, tasks: Task[]): Task | undefined => runRootIn(taskIndex(tasks), task);
/** Every card of the run below the root: the cards whose openedBy chain reaches it, in board order. */
export const runCards = (rootId: string, tasks: Task[]): Task[] => runOf(taskGraph(tasks), rootId).cards.slice();
/** How far below the master a card sits: 0 for the master, 1 for its children. */
export const depthOf = (task: Task, tasks: Task[]): number => depthIn(taskIndex(tasks), task);
/** The master of the run a card belongs to (its openedBy chain's top, or itself when it is a master). */
export const masterOf = (task: Task, tasks: Task[]): Task | undefined => masterIn(taskIndex(tasks), task);

/** Plan definitions pre-create all assignments. A queued sibling only occupies a slot once its launch begins. */
export function planCapacityWait(task: Task, tasks: Task[], starting?: (id: string) => boolean): string | undefined {
  const g = taskGraph(tasks);
  const root = task.openedBy ? masterIn(g, task) : undefined;
  if (!root?.planRun || !root.orchestrator) return undefined;
  const parents = new Set<string>();
  for (let id = task.openedBy; id && !parents.has(id); id = g.byId.get(id)?.openedBy) parents.add(id);
  const open = runOf(g, root.id).cards.filter(t => t.id !== task.id && !parents.has(t.id) && !t.cancelled && t.status !== "done"
    && (!!t.sessionId || t.cardTerminalStarted || t.status === "running" || t.status === "needs-input" || starting?.(t.id))).length;
  const cap = root.orchestrator.caps.open;
  return open >= cap ? `Waiting for run capacity (${open} of ${cap} open)` : undefined;
}

export interface RightsContext {
  enabled: boolean;
  now: number;
  /** When each orchestrator's last request was processed (ms). */
  lastRequestAt: Map<string, number>;
  /** The least time between two requests of one orchestrator (section 8 item 6: 1000 ms; tests shorten it). */
  rateMs?: number;
  /** Whether the card's process is still alive (a hidden run ending, a terminal): busy even when its events say Review. */
  live?: (task: Task) => boolean;
  /** A queued card with a launch already in preparation occupies a plan slot. */
  starting?: (id: string) => boolean;
  /** Requests of one orchestrator still unprocessed in the inbox. */
  unprocessed: (by: string) => number;
  capsOf: (root: Task) => Caps;
  catalogue?: Catalogue;
  accountSignedIn: (name: string) => boolean;
  /** The provider of a signed-in account ("codex"), undefined for Claude or an unknown name. */
  providerOf?: (name: string) => string | undefined;
  accountUsage: (name: string | null) => Usage | undefined;
  /** FR-26: host refusal text when the chosen account (or model on it) is at a usage limit. */
  accountLimitRefusal?: (name: string, model?: string) => string | undefined;
  models: string[]; efforts: string[]; permissions: string[];
  /** Real session evidence, not merely an allocated session id. */
  everReady?: (task: Task) => boolean;
  /** F95: whether any session of the card runs anywhere (Board.live: terminals, card terminals, Codex, found sessions); default `live`. */
  alive?: (task: Task) => boolean;
  /** F95: the wall clock (ms), for how long a holder has been idle; `now` above is a monotonic clock. */
  wallNow?: number;
  /** F95: when a card last did anything (ms): its column change or its last activity. Default: statusAt, else updatedAt. */
  idleSince?: (task: Task) => number;
  /** F95: how long a holder in Review, Queued or Needs input must have been idle before its cards may be claimed (default 30 min). */
  claimGraceMs?: number;
  /** Current board settings and live facts, read again when a supervisor command runs. */
  metaLord?: Pick<import("./metalord").MetaLordConfig, "enabled" | "paused" | "allowDiscard" | "autoFinish" | "includeGoverned" | "answerClosingQuestions" | "continueUnfinished"> & {
    closingQuestion?: (task: Task) => string | undefined;
    waitingForApproval?: (task: Task) => boolean;
    instructionRefusal?: (text: string, target?: Task) => string | undefined;
  };
  /** F187: what the board's menu reads beside the card (media/board/card.js cardContext): Asana, Obsidian and GitHub in this window. */
  menu?: () => { asana: boolean; obsidian: boolean; github: boolean };
}

// ---- F95: claim, claim-tree, request-takeover and transfer (docs/agents/README.md) ----

/**
 * One change of a card's controller, kept on the card (last 10) and in .entomatical/transfers.jsonl. Records written before
 * 27 November 2026 say "handoff" where newer ones say "transfer" (op and via); both read the same (isTransferOp).
 */
export interface Transfer { op: "takeover" | "transfer" | "handoff"; via: "claim" | "claim-tree" | "request" | "transfer" | "handoff" | "operator" | "adopt"; id: string; from: string | null; to: string; by: string; reason?: string; approvedBy?: string; at: string }
/** A record of a card given to another orchestrator (board.js transfer, or handoff before 27 November 2026), not taken over. */
export const isTransferOp = (op: string | undefined) => op === "transfer" || op === "handoff";
export const CLAIM_GRACE_MS = 30 * 60_000;
/** An automatically claimed card stays with its claimer this long, so two orphan collectors cannot pass it back and forth. */
export const CLAIM_HOLD_MS = 60 * 60_000;
const hhmm = (ms: number) => new Date(ms).toISOString().slice(11, 16) + " UTC";
const agoText = (ms: number, now: number) => { const m = Math.max(0, Math.round((now - ms) / 60_000)); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
const wall = (ctx: RightsContext) => ctx.wallNow ?? Date.now();
const idleFrom = (t: Task, ctx: RightsContext) => ctx.idleSince?.(t) ?? (Date.parse(t.statusAt ?? t.updatedAt) || 0);
/** A session is running for the card: its column says so, or its process is still alive. */
export const isLive = (t: Task, ctx: RightsContext) => t.status === "running" || !!(ctx.alive ?? ctx.live)?.(t);
/** The cards that hold a card: its opener chain up to the master, then its watcher when that is another card. Ids of deleted cards stay. */
export const holdersOf = (task: Task, tasks: Task[]) => holdersIn(taskIndex(tasks), task);
function holdersIn(g: TaskGraph, task: Task): { id: string; task?: Task }[] {
  const out: { id: string; task?: Task }[] = [], seen = new Set([task.id]);
  for (let id = task.openedBy; id && !seen.has(id) && out.length < 12;) { seen.add(id); const t = g.byId.get(id); out.push({ id, task: t }); id = t?.openedBy; }
  if (task.watchedBy && !seen.has(task.watchedBy)) out.push({ id: task.watchedBy, task: g.byId.get(task.watchedBy) });
  return out;
}
/** Whether a holder has let go of its cards: gone, Done, cancelled, or idle with no live session for `grace` ms. */
export function holderIdle(t: Task | undefined, ctx: RightsContext, grace: number): boolean {
  if (!t || t.status === "done" || t.cancelled) return true;
  if (isLive(t, ctx)) return false;
  return wall(ctx) - idleFrom(t, ctx) >= grace;
}
/** A holder's state in a refusal: "running", "done 23 h ago", "review, idle 12 min ago", "no longer on the board". */
export function holderState(t: Task | undefined, ctx: RightsContext): string {
  if (!t) return "no longer on the board";
  if (t.cancelled) return "cancelled";
  if (t.status === "done") return `done ${agoText(Date.parse(t.statusAt ?? t.updatedAt) || 0, wall(ctx))}`;
  if (isLive(t, ctx)) return t.status === "running" ? "running" : `${t.status}, session live`;
  return `${t.status}, idle since ${agoText(idleFrom(t, ctx), wall(ctx))}`;
}
const askHint = (id: string) => `Ask with \`board.js request-takeover ${id} --reason "..."\``;
/** The last automatic claim of a card still inside its hold. */
function heldClaim(t: Task, ctx: RightsContext): Transfer | undefined {
  const last = t.transfers?.at(-1);
  return last && (last.via === "claim" || last.via === "claim-tree") && wall(ctx) - Date.parse(last.at) < CLAIM_HOLD_MS ? last : undefined;
}
/** Whether a card is already the caller's: in its run (openedBy chain) or watched by it. */
export const isOwn = (by: Task, t: Task, tasks: Task[]) => isOwnIn(taskGraph(tasks), by, t);
const isOwnIn = (g: TaskGraph, by: Task, t: Task) => t.watchedBy === by.id || runOf(g, by.id).ids.has(t.id);
/** The caller's right to claim at all (root, or a coordinator whose run's caps carry mayClaim 1) under an approved, unpaused run. */
function claimAuthority(by: Task, g: TaskGraph, ctx: RightsContext, id: string): string | undefined {
  const root = runRootIn(g, by) ?? by;
  if (by.orchestrator?.root && !(ctx.capsOf(root).mayClaim ?? 0)) return `claim: only the run's root may claim, or a coordinator whose approved plan has mayClaim 1. ${askHint(id)}.`;
  if (!root.approved || root.paused) return "Run must be approved and unpaused";
  return undefined;
}
/** A plan-file run claiming from an earlier run of the same plan file (supersession): no idle wait for the old holders. */
const samePlanFile = (by: Task, target: Task, g: TaskGraph) => { const mine = (runRootIn(g, by) ?? by).planRun?.file, theirs = masterIn(g, target)?.planRun?.file; return !!mine && mine === theirs; };

/** Why `claim` may not move this card to the caller automatically, or undefined when it may (F95 item 1). */
export const claimRefusal = (by: Task, target: Task, tasks: Task[], ctx: RightsContext) => claimRefusalIn(taskGraph(tasks), by, target, ctx);
function claimRefusalIn(g: TaskGraph, by: Task, target: Task, ctx: RightsContext): string | undefined {
  const authority = claimAuthority(by, g, ctx, target.id);
  if (authority) return authority;
  if (target.id === by.id || isOwnIn(g, by, target)) return `claim: card ${target.id} is already yours`;
  if (runOf(g, target.id).ids.has(by.id)) return `claim: card ${target.id} holds your own card; that would create a cycle`;
  const root = runRootIn(g, by) ?? by;
  if (!target.openedBy && target.orchestrator) return `claim: card ${target.id} is a run's root; \`board.js claim-tree ${target.id} --reason "..."\` takes what its run left behind`;
  if (!target.openedBy) return `Card ${target.id} is the user's: no orchestrator opened it. ${root.planRun ? askHint(target.id) : `Adopt it (\`board.js adopt ${target.id}\`), or ${askHint(target.id).replace(/^Ask/, "ask")}`}.`;
  for (let owner = by.openedBy, depth = 0; owner && depth < 10; depth++) {
    if (target.openedBy === owner) return `Card ${target.id} is assigned to ancestor ${owner}; only that coordinator can change this assignment`;
    owner = g.byId.get(owner)?.openedBy;
  }
  const subtree = [target, ...runOf(g, target.id).cards];
  const done = subtree.find((t) => t.status === "done");
  if (done) return `claim: card ${done.id}${done === target ? "" : ` under ${target.id}`} is Done. This run's finish would merge and push its branch, so a Done card stays as it is; nothing was moved.`;
  const caps = ctx.capsOf(root);
  const inRun = runOf(g, root.id);
  const added = subtree.filter((t) => !inRun.ids.has(t.id));
  const addedOpen = added.filter((t) => t.status !== "done" && !t.cancelled).length;
  if (!root.planRun && addedOpen > 0 && inRun.cards.filter((t) => t.status !== "done" && !t.cancelled).length + addedOpen > caps.open) return `open cap (${caps.open})`;
  if (added.length > 0 && (root.orchestrator?.opened ?? 0) + added.length > caps.total) return `total cap (${caps.total})`;
  const base = depthIn(g, target), height = Math.max(...subtree.map((t) => depthIn(g, t) - base));
  if (depthIn(g, by) + 1 + height > caps.depth) return `depth cap (${caps.depth})`;
  for (const t of subtree) {
    const hold = heldClaim(t, ctx);
    if (hold) return `Card ${t.id}${t === target ? "" : ` under ${target.id}`} was claimed by ${hold.to} at ${hhmm(Date.parse(hold.at))}; it stays with ${hold.to} for an hour so collectors do not pass it back and forth. Message ${hold.to} (\`board.js send ${hold.to} --text "..."\`).`;
  }
  if (isLive(target, ctx)) return `Card ${target.id} has a live session (${target.status}); claim never moves a live session. ${askHint(target.id)}.`;
  const below = subtree.slice(1).find((t) => isLive(t, ctx));
  if (below) return `Card ${below.id} under ${target.id} has a live session; claim never moves a live session. ${askHint(target.id)}.`;
  const grace = samePlanFile(by, target, g) ? 0 : ctx.claimGraceMs ?? CLAIM_GRACE_MS;
  for (const h of holdersIn(g, target)) if (!holderIdle(h.task, ctx, grace))
    return `Card ${target.id} is controlled by ${h.id} (${holderState(h.task, ctx)}). ${askHint(target.id)} or message the owner (\`board.js send ${h.id} --text "..."\`).`;
  return undefined;
}

/** What `claim-tree` takes from a finished or dead root (F95 item 2): the tops it moves, every card that moves, and what stays and why. */
export interface ClaimTree { tops: Task[]; moved: string[]; live: string[]; waiting: string[] }
export const claimTree = (by: Task, root: Task, tasks: Task[], ctx: RightsContext) => claimTreeIn(taskGraph(tasks), by, root, ctx);
function claimTreeIn(g: TaskGraph, by: Task, root: Task, ctx: RightsContext): ClaimTree | { error: string } {
  const authority = claimAuthority(by, g, ctx, root.id);
  if (authority) return { error: authority };
  if (!root.orchestrator) return { error: `claim-tree: card ${root.id} is not an orchestrator; use claim ${root.id}` };
  if (root.id === by.id || isOwnIn(g, by, root) || runOf(g, root.id).ids.has(by.id)) return { error: `claim-tree: card ${root.id} is in your own run` };
  const grace = samePlanFile(by, root, g) ? 0 : ctx.claimGraceMs ?? CLAIM_GRACE_MS;
  for (const h of [{ id: root.id, task: root }, ...holdersIn(g, root)]) if (!holderIdle(h.task, ctx, grace))
    return { error: `Card ${h.id} is ${holderState(h.task, ctx)}; claim-tree takes only a finished or idle run. ${askHint(root.id)} or message it (\`board.js send ${h.id} --text "..."\`).` };
  const cards = runOf(g, root.id).cards.filter((t) => !isOwnIn(g, by, t));
  const live = cards.filter((t) => isLive(t, ctx)), liveSet = new Set(live);
  // Watchers among the run's cards, by the card they watch: one pass instead of one per blocked card.
  const watching = new Map<string, string[]>();
  for (const w of cards) if (w.watchedBy) { const list = watching.get(w.watchedBy); if (list) list.push(w.id); else watching.set(w.watchedBy, [w.id]); }
  // A live or claim-held card keeps its holders and everything under it: the cards above it up to the root, and the cards it holds or watches.
  const blocked = new Set<string>();
  const blockWithFamily = (t: Task) => {
    blocked.add(t.id);
    for (const a of holdersIn(g, t)) blocked.add(a.id);
    for (const d of runOf(g, t.id).ids) blocked.add(d);
    for (const w of watching.get(t.id) ?? []) blocked.add(w);
  };
  for (const l of live) blockWithFamily(l);
  for (const t of cards) if (heldClaim(t, ctx)) blockWithFamily(t);
  for (const t of cards) if (t.status === "done") for (const a of holdersIn(g, t)) blocked.add(a.id);
  const movable = cards.filter((t) => !blocked.has(t.id) && t.status !== "done" && !t.cancelled);
  const ids = new Set(movable.map((t) => t.id));
  const tops = movable.filter((t) => !t.openedBy || !ids.has(t.openedBy));
  const moved = [...new Set([...tops, ...tops.flatMap((t) => runOf(g, t.id).cards)].map((t) => t.id))];
  if (moved.length > 0) {
    const myRoot = runRootIn(g, by) ?? by;
    const caps = ctx.capsOf(myRoot);
    const inRun = runOf(g, myRoot.id);
    const added = moved.map((id) => g.byId.get(id)!).filter((t) => t && !inRun.ids.has(t.id));
    const addedOpen = added.filter((t) => t.status !== "done" && !t.cancelled).length;
    if (!myRoot.planRun && addedOpen > 0 && inRun.cards.filter((t) => t.status !== "done" && !t.cancelled).length + addedOpen > caps.open) return { error: `open cap (${caps.open})` };
    if (added.length > 0 && (myRoot.orchestrator?.opened ?? 0) + added.length > caps.total) return { error: `total cap (${caps.total})` };
    const maxHeight = tops.reduce((max, top) => {
      const base = depthIn(g, top);
      return Math.max(max, ...[top, ...runOf(g, top.id).cards].map((t) => depthIn(g, t) - base));
    }, 0);
    if (depthIn(g, by) + 1 + maxHeight > caps.depth) return { error: `depth cap (${caps.depth})` };
  }
  return { tops, moved, live: live.map((t) => t.id), waiting: cards.filter((t) => blocked.has(t.id) && !liveSet.has(t)).map((t) => t.id) };
}
/** transfer self: every open card the caller opened. */
export const heldBy = (by: Task, tasks: Task[]) => tasks.filter((t) => t.openedBy === by.id && t.status !== "done" && !t.cancelled);

/** The ownership refusal (F95 item 6): who controls the card, how it stands, and the verb that would work, ids filled in. */
export const ownershipRefusal = (by: Task, target: Task, tasks: Task[], ctx: RightsContext) => ownershipRefusalIn(taskGraph(tasks), by, target, ctx);
function ownershipRefusalIn(g: TaskGraph, by: Task, target: Task, ctx: RightsContext): string {
  const root = runRootIn(g, by) ?? by;
  if (!target.openedBy && target.orchestrator) {
    const tree = by.orchestrator ? claimTreeIn(g, by, target, ctx) : { error: "not an orchestrator" };
    return `Card ${target.id} is the root of another run (${holderState(target, ctx)}); a root stays with the user. ${"error" in tree || !tree.moved.length ? askHint(target.id) : `You may \`board.js claim-tree ${target.id} --reason "..."\` to take the ${tree.moved.length} open card${tree.moved.length === 1 ? "" : "s"} it left behind`}.`;
  }
  if (!target.openedBy) return `Card ${target.id} is not yours: no orchestrator opened it (the user's card). ${root.planRun ? askHint(target.id) : `Adopt it (\`board.js adopt ${target.id}\`), or ${askHint(target.id).replace(/^Ask/, "ask")}`}.`;
  const owner = target.openedBy, state = holderState(g.byId.get(owner), ctx);
  const claim = by.orchestrator ? claimRefusalIn(g, by, target, ctx) : "not an orchestrator";
  if (!claim) return `Card ${target.id} is controlled by ${owner} (${state}). You may \`board.js claim ${target.id} --reason "..."\` (owner terminal${samePlanFile(by, target, g) ? ", same plan file" : ""}).`;
  return `Card ${target.id} is controlled by ${owner} (${state}). ${askHint(target.id)} or message the owner (\`board.js send ${owner} --text "..."\`).`;
}

/** The card's own runtime session (without an external rebind controller). */
export const ownRuntimeSession = (t: Task) => (t.provider === "grok" || t.provider === "antigravity" ? t.boardSessionId : t.sessionId);
/** True only when a card was rebound to a session other than its own runtime session. */
export const externallyRebound = (t: Task) => !!t.controller && t.controller.sessionId !== ownRuntimeSession(t);
/** The explicit controller, including cards rebound by versions before controller was a separate field. */
export const boundSession = (t: Task) => t.controller?.sessionId ?? t.orchestrator?.session
  ?? ownRuntimeSession(t);
const short = (s: string) => s.slice(0, 8);

/**
 * Phase 3: what a governed run refuses on top of section 8. Older clients cannot carry its fields; requests never widen the trusted
 * configuration; unsupported modes (watchers, moving cards in or out, finish self) stay blocked.
 */
export function governedRefusal(req: Request, by: Task, target: Task | undefined, gov: { id: string; root?: Task }, tasks: Task[]): string | undefined {
  const root = gov.root;
  // Phase 5: a council member reviews one fixed package independently; it sends nothing (no messages to peers or the root, no typing, no requests).
  if (by.council) return `${req.op}: card ${by.id} is a read-only council member; it sends no board requests (its judgment is its final reply)`;
  if (!root) return `Governed run ${gov.id} has no root on the board any more; its cards are blocked until the user repairs or cancels them`;
  if (["add", "submit", "switch", "resume", "integrate"].includes(req.op) && (req.protocol ?? 1) < GOVERNED_PROTOCOL)
    return `This card belongs to governed run ${root.id}, which needs board.js protocol ${GOVERNED_PROTOCOL} to carry profiles, assignments and submissions; this client sent ${req.protocol ?? 1}. Update board.js (the extension places it at ~/.entomatical/board.js)`;
  if (target && target.id !== by.id && governedRootOf(target, tasks)?.id !== root.id && !["send", "screen", "type"].includes(req.op)) return `${req.op}: card ${target.id} is outside governed run ${root.id}`;
  switch (req.op) {
    case "add": {
      if (req.watch) return "add: watchers are not supported in governed runs (phase 3)";
      const allowance = allowanceOf(by);
      if (!allowance) return "Governed run: this card has no delegation allowance (a worker opens no cards)";
      if (!req.assignment) return "Governed run: add needs an assignment (--assignment-file: key, outcome, and optionally owns, acceptance, evidence, returns)";
      const p = childProfile(allowance, root.governed!, req.profile);
      if ("error" in p) return p.error;
      const d = narrowDelegation(allowance, req.delegate, !!req.mayOpen);
      if ("error" in d) return d.error;
      if (governedDepth(by, root.id, tasks) + 1 > root.governed!.limits.depth) return `Governed run: depth limit (${root.governed!.limits.depth})`;
      const cycle = dependencyCycle(tasks, { id: "(new)", dependsOn: req.after ?? [] });
      if (cycle) return `Governed run: Start after links form a cycle (${cycle.join(" → ")})`;
      for (const id of req.after ?? []) { const d2 = tasks.find((t) => t.id === id); if (d2 && governedRootOf(d2, tasks)?.id !== root.id) return `Governed run: after ${id} is outside this run`; }
      return undefined;
    }
    case "submit": {
      if (by.governed) return "submit: the root does not submit; it integrates";
      if (!by.assignment) return "submit: this card has no assignment";
      if (!by.worktree || !by.branch) return "submit: no worktree to submit from";
      if (by.status === "done" || by.cancelled) return `submit: card ${by.id} is ${by.cancelled ? "cancelled" : "done"}`;
      return undefined;
    }
    case "council": return by.governed ? (by.governed.council ? undefined : `council: governed run ${root.id} has no council (the user chooses one when he approves the run)`) : `council: only the root of governed run ${root.id} convenes and reconciles its council; members review read-only`;
    case "integrate": return !target ? "integrate needs the card id of a child you opened" : (target.openedBy ?? target.parentId) !== by.id ? `integrate: only the card that opened ${target.id} (${target.openedBy ?? target.parentId ?? "none"}) integrates it into its branch` : undefined;
    case "done": return target && !target.submission ? `done: card ${target.id} has no validated submission (board.js submit); a governed card is accepted against its submission` : undefined;
    case "finish": return targetEffectRefusal(by, tasks, req.id ? "finish <id>" : "finish self");
    case "plan": return req.caps || req.policy ? `plan: governed run ${root.id} keeps the limits and permissions the user approved; a request cannot change them` : undefined;
    case "adopt": case "claim": case "claim-tree": case "transfer": case "handoff": case "request-takeover":
      return `${req.op}: moving cards into or out of governed run ${root.id} is not supported (phase 3)`;
  }
  return undefined;
}

/**
 * F153 (the user, 4 December 2026): any card may stop, start (resume) or cancel any card on the board, as the user's own terminal does
 * (Board.handleOperator), when it is told to; `send` was already open to every card. A card it holds keeps its run's rules below.
 */
export const ANY_CARD_OPS: readonly string[] = ["stop", "resume", "cancel"];

/**
 * F187: the host's copy of the card menu's conditions, the `when` keys of package.json's webview/context menu that
 * media/board/card.js cardContext sets. Undefined when the menu offers the action for this card, else why it does not.
 */
export function menuRefusal(action: UiAction, t: Task, env: { live: boolean; asana: boolean; obsidian: boolean; github: boolean; orchestratorEnabled: boolean }): string | undefined {
  const verb = UI_VERBS[action], done = t.status === "done", master = !!t.orchestrator && !t.orchestrator.root;
  const why = (s: string) => `${verb}: card ${t.id} ${s}, so its menu has no ${UI_LABELS[action]}`;
  switch (action) {
    case "writeHandoff": return !t.sessionId ? why("has no session yet") : done ? why("is Done") : undefined;
    case "switchAccount": return done ? why("is Done") : undefined;
    case "asana": return !(env.asana || t.asana) ? why("has no Asana link and Asana is not set up in this window") : done ? why("is Done") : undefined;
    case "obsidian": return !(env.obsidian || t.obsidian) ? why("has no Obsidian note and Obsidian is not the context source") : done ? why("is Done") : undefined;
    case "done": return done ? why("is Done already") : undefined;
    case "reopen": return !done ? why("is not Done") : undefined;
    case "finish": return !t.worktree ? why("has no worktree") : t.adopted ? why("is an adopted session") : undefined;
    case "merge": case "discard": return !t.worktree ? why("has no worktree") : t.adopted ? why("is an adopted session") : env.live ? why("has a live session") : undefined;
    case "createPr": return !((t.status === "review" || done)) ? why("is not in Review or Done") : !t.branch || t.discarded || t.adopted ? why("has no branch for a pull request")
      : !env.github ? why("is on a board without GitHub") : undefined;
    case "pauseRun": return !master ? why("runs no run") : t.paused ? why("is paused already") : undefined;
    case "resumeRun": return !master ? why("runs no run") : !t.paused ? why("is not paused") : undefined;
    case "stopRun": return !master ? why("runs no run") : undefined;
    case "archiveRun": return !master ? why("runs no run") : !done ? why("is not Done") : undefined;
    case "makeOrchestrator": return !env.orchestratorEnabled ? why("is on a board with delegation off")
      : t.orchestrator || t.openedBy || t.planRun || t.workflow || t.role || t.council || t.governedBy ? why("is not one of the user's own ordinary cards") : done ? why("is Done") : undefined;
    default: return undefined; // open, rename, generateTitle, subtask, delete: on every card
  }
}

/** F187: a card's Focus button and menu item (op `ui`), for any card of the board. Every refusal is one line that says why. */
function uiRefusal(req: Request, by: Task, target: Task | undefined, g: TaskGraph, tasks: Task[], ctx: RightsContext): string | undefined {
  if (!target) return `No card ${req.id}`;
  const action = req.action as UiAction, verb = UI_VERBS[action];
  if (action !== "open") {
    const gov = governedRootIn(g, tasks, by) ?? governedRootIn(g, tasks, target);
    if (gov) return `${verb}: governed run ${gov.id} keeps its own rules; message the card's holder instead (board.js send)`;
  }
  if (UI_ENDING.includes(action)) {
    if (target.id === by.id) return `${verb}: card ${target.id} is your own card, and its run's rules apply: when your work is delivered, use \`board.js finish self\``;
    if (isOwnIn(g, by, target)) {
      const alt = action === "done" ? "done" : action === "finish" || action === "merge" ? "integrate" : "cancel";
      return `${verb}: you hold card ${target.id}, and its run's rules apply: use \`board.js ${alt} ${target.id}\``;
    }
  }
  const menu = ctx.menu?.() ?? { asana: false, obsidian: false, github: false };
  return menuRefusal(action, target, { live: !!(ctx.alive ?? ctx.live)?.(target), ...menu, orchestratorEnabled: ctx.enabled });
}

/**
 * F187: `finish <id>` keeps its meaning and rules; where they refuse who is asking (not an orchestrator or Meta Lord, or a target
 * with an opener that is not the caller's own) it becomes the card's Finish button (op `ui`). Board.handleRequest asks this only
 * after refusal() said no to the finish.
 */
export function finishAsButton(req: Request, tasks: Task[]): boolean {
  if (req.op !== "finish" || !req.id) return false;
  const g = taskGraph(tasks), by = g.byId.get(req.by), target = g.byId.get(req.id);
  if (!by || !target) return false;
  return !by.metaLord && (!by.orchestrator || (!!target.openedBy && target.id !== by.id && !isOwnIn(g, by, target)));
}

/** Apply the monitor's limits before dispatching either a board verb or its menu equivalent. */
function metaLordActionRefusal(req: Request, by: Task, target: Task | undefined, tasks: Task[], g: TaskGraph, ctx: RightsContext): string | undefined {
  const policy = ctx.metaLord;
  const op = req.op;
  if (op === "ui" && req.action === "open") return undefined; // Focusing a card neither supervises nor alters it.
  const inspect = ["read", "screen", "readiness", "receive", "turn-done"].includes(op);
  if (!inspect && (!policy?.enabled || policy.paused || by.cancelled || by.discarded || by.status === "done"))
    return `${op}: Meta Lord supervision is off or paused`;
  if (op === "ui" && req.action && ["done", "finish", "merge"].includes(req.action))
    return `${req.action}: use Meta Lord's verified finish command`;
  if ((op === "discard" || (op === "ui" && ["delete", "discard"].includes(req.action!))) && !policy?.allowDiscard)
    return `${op}: Allow Discard is off in Meta Lord parameters`;
  if ((op === "finish" || op === "done") && !policy?.autoFinish)
    return `${op}: Auto-Finish is off in Meta Lord parameters`;
  if (["claim", "claim-tree", "transfer", "handoff", "adopt", "integrate"].includes(op))
    return `${op}: the card's holder controls ownership and integration`;
  if (op === "type") return "type: use send for a worker follow-up. the user handles interactive prompts.";
  if (op === "cancel" || (op === "ui" && ["reopen", "resumeRun"].includes(req.action!)))
    return `${op}: the user controls this card's lifecycle`;
  if (op === "add" && req.watch?.length) return "add: Meta Lord supervises cards directly and cannot reassign another card's watcher";

  const subject = target ?? (req.parent ? g.byId.get(req.parent) : undefined);
  const instruction = op === "send" ? req.text : op === "add" ? req.prompt : undefined;
  if (instruction) {
    const why = policy?.instructionRefusal?.(instruction, subject);
    if (why) return why;
  }
  if (!subject) return undefined;
  const governed = governedRootIn(g, tasks, subject) ?? governedBelow(subject, tasks);
  if (governed && !policy?.includeGoverned)
    return `${op}: card ${subject.id} belongs to a governed run, and Include Governed is off in Meta Lord parameters`;
  if (inspect) return undefined;
  if (subject.metaLordReopenedAt) return `${op}: the user reopened this card. Resume it with his next instruction.`;
  if (subject.metaLordMuted || subject.metaLordUserStopped || subject.paused || masterIn(g, subject)?.paused)
    return `${op}: supervision is on hold for card ${subject.id}. the user can resume it on the board.`;
  if (subject.status === "running" && !subject.launchError && ["send", "park", "done", "finish", "stop", "switch", "discard"].includes(op))
    return `${op}: card ${subject.id} is running. Wait for its current turn.`;
  if (op === "park" || op === "elrond") return undefined;
  if (governed && !(op === "send" && governed.id === subject.id && subject.governed))
    return `${op}: governed run ${governed.id} controls this work. Contact its root card.`;
  if (op === "approve" || op === "deny") {
    if (subject.takeoverAsk || (subject.plan?.preview && !subject.approved))
      return `${op}: the user answers this plan or takeover through its approval control`;
    return `${op}: nothing waits for an answer on card ${subject.id}`;
  }
  if (subject.takeoverAsk || (subject.plan?.preview && !subject.approved) || subject.status === "needs-input" || policy?.waitingForApproval?.(subject))
    return `${op}: card ${subject.id} is waiting on an approval or interactive prompt. Use its existing approval control.`;
  if (subject.cancelled || subject.discarded || subject.status === "done") {
    if (op === "done" || op === "finish") return "done";
    if (!(op === "discard" || (op === "ui" && ["discard", "delete", "archiveRun", "rename", "generateTitle"].includes(req.action!))))
      return `${op}: card ${subject.id} is already closed`;
  }
  if (op === "send" && (!policy?.answerClosingQuestions || !policy.continueUnfinished)) {
    const closing = policy?.closingQuestion?.(subject);
    if (closing && !policy?.answerClosingQuestions) return "send: Answer closing questions is off";
    if (!closing && !policy?.continueUnfinished) return "send: Continue unfinished cards is off";
  }
  const recovery = op === "resume" || op === "switch" || (op === "ui" && req.action === "switchAccount");
  if ((recovery || (op === "add" && !!req.parent)
    || (op === "ui" && ["writeHandoff", "subtask", "makeOrchestrator"].includes(req.action!))) && !policy?.continueUnfinished)
    return `${op}: Continue unfinished cards is off`;
  if (recovery && subject.status === "review" && !subject.launchError && !subject.interrupted && !subject.waitsForReset
    && !(subject.metaLordState?.parkedKey && subject.metaLordState.parkReason === "provider-blocked") && subject.metaLordDelivery?.state !== "failed")
    return `${op}: use send for a settled worker's next turn so its closing question, delivery and retry policy apply`;
  return undefined;
}

/** Section 8, in order: the one-line refusal, or undefined when the request may go ahead. */
export function refusal(req: Request, tasks: Task[], ctx: RightsContext): string | undefined {
  const g = taskGraph(tasks);
  const by = g.byId.get(req.by);
  // "Try fixing it" (the user, 4 December 2026): a card whose Finish did not complete, sent the error by the user, finishes itself with
  // `finish self` once it fixed the cause, whether or not it orchestrates, and with the orchestrator off. Its case below has the rest.
  const fixing = req.op === "finish" && !req.id && !!by?.finishFix && !by.finishFix.auto;
  // turn-done is a Grok or Antigravity card terminal's own turn end (F87), not orchestration: it works with the orchestrator off.
  if (!ctx.enabled && !by?.metaLord && req.op !== "turn-done" && !fixing) return "Orchestrator disabled (entomatical.orchestrator.enabled is off)";
  if ((req.op === "receive" || req.op === "send" || req.op === "rebind") && g.dup && tasks.some(t => t !== by && t.id === req.by)) return "Ambiguous card id on this board.";
  // A card terminal's ancestors may read and type in it whether or not they orchestrate (F89).
  if (!by || (!by.orchestrator && !by.metaLord && !fixing && !["send", "receive", "rebind", "screen", "type", "turn-done", "submit", "readiness", "read", "ui", "approve", "deny", ...ANY_CARD_OPS].includes(req.op))) return req.op === "turn-done" ? `No card ${req.by}` : "Not an orchestrator";
  // Knowing a card id is not enough to act for it. Detached sessions bind explicitly; ordinary requests need the current controller.
  if (!req.session?.trim()) return "Not bound: the request names no session. Run board.js inside the card's own session; a chat that only knows the card id cannot act for it";
  const identity = boundSession(by);
  if (req.op !== "rebind" && !identity) return "Not bound: the card has no session yet";
  if (req.op !== "rebind" && req.session !== identity) return `Not bound: session ${short(req.session)} is not this card's controller (${short(identity!)}). Run board.js rebind explicitly from the current session`;
  if (req.op === "send" || req.op === "receive") {
    if (req.inferredEditor && (by.provider !== "codex" || by.codexEditor !== true || by.status === "done" || by.cancelled || by.sessionId !== req.session))
      return `${req.op}: this thread no longer belongs to an active Codex editor on this board.`;
    if (by.codexEditor && by.sessionId === req.session && tasks.some(t => t !== by && t.sessionId === req.session)) return "Ambiguous editor thread on this board.";
  }
  const last = ctx.lastRequestAt.get(req.by);
  if ((ctx.rateMs ?? 1000) > 0 && last !== undefined && ctx.now - last < (ctx.rateMs ?? 1000)) return "Rate: at most one request per second";
  if (ctx.unprocessed(req.by) > 20) return "Rate: more than 20 requests waiting";
  const target = req.id ? g.byId.get(req.id) : undefined;
  if (by.metaLord) {
    if (req.id && !target) return `No card ${req.id}`;
    if (req.op === "finish" && req.self && (!req.id || target?.id === by.id)) return "Meta Lord cannot target itself with finish";
    if (!target && req.op !== "add" && req.op !== "receive" && req.op !== "rebind" && req.op !== "ready" && req.op !== "note" && req.op !== "plan" && req.op !== "council" && req.op !== "submit" && req.op !== "turn-done") {
      return `${req.op}: missing card id`;
    }
    if (target?.id === by.id && ["stop", "cancel", "discard", "park", "done", "finish"].includes(req.op)) return `Meta Lord cannot target itself with ${req.op}`;
    const why = metaLordActionRefusal(req, by, target, tasks, g, ctx);
    if (why) return why;
    if (req.op === "ui") return uiRefusal(req, by, target, g, tasks, ctx);
    if (req.op === "add") {
      if (req.parent) {
        const parentCard = g.byId.get(req.parent);
        if (!parentCard) return `No card ${req.parent}`;
      }
      if (req.account && !ctx.accountSignedIn(req.account)) return `Account not signed in: ${req.account}`;
      if (req.account) { const limited = ctx.accountLimitRefusal?.(req.account, req.model ?? undefined); if (limited) return limited; }
      if (req.model && !ctx.models.includes(normalizeModel(req.model))) return `Unknown model ${req.model}. Valid models: ${ctx.models.join(", ")}`;
      if (req.effort && !ctx.efforts.includes(req.effort)) return `Unknown effort ${req.effort}. Valid efforts: ${ctx.efforts.join(", ")}`;
      if (req.permission && !ctx.permissions.includes(req.permission)) return `Unknown permission ${req.permission}. Valid permissions: ${ctx.permissions.join(", ")}`;
      for (const id of req.after ?? []) if (!g.byId.has(id)) return `after: no card ${id}`;
      if (req.completion) for (const c of req.completion.commands) if (!ctx.catalogue || !inCatalogue(c, ctx.catalogue)) return `Check not in workflows/checks.json: ${c}`;
    }
    if (req.op === "discard" && !target!.worktree && !target!.branch) return `discard: card ${target!.id} has no worktree or branch`;
    if (req.op === "cancel" && (ctx.live?.(target!) || target!.status === "running" || target!.status === "needs-input")) return "Stop the card before cancelling it";
    if (req.op === "stop" && target!.status !== "running" && target!.status !== "needs-input" && !ctx.live?.(target!)) return "not running";
    if (req.op === "resume" && (target!.status === "running" || ctx.live?.(target!) || ctx.starting?.(target!.id))) return "busy";
    // A takeover request still has to pass the ordinary ownership, cycle and outstanding-request checks below.
    if (req.op !== "request-takeover") return undefined;
  }
  if (req.op === "ui") return uiRefusal(req, by, target, g, tasks, ctx);
  if (req.op === "elrond" || req.op === "park") return `${req.op}: only Meta Lord may run ${req.op}`;
  // F188 (the user, 8 December 2026): any card may answer a plan or a takeover request that waits on the user, when he tells it to; never
  // its own run's. It need not hold the card, so the ownership rules below do not apply. Governed runs keep their own rules, from either side.
  if (req.op === "approve" || req.op === "deny") {
    if (!target) return `No card ${req.id}`;
    const gov = governedRootIn(g, tasks, by) ?? governedRootIn(g, tasks, target);
    if (gov) return `${req.op}: governed run ${gov.id} keeps its own rules; message the card's holder instead (board.js send)`;
    const plan = req.op === "approve" && !!target.plan && !target.approved && !!target.plan.preview, ask = target.takeoverAsk;
    if (!plan && !ask) return `${req.op}: nothing waits for an answer on card ${target.id}`;
    const top = (t: Task) => masterIn(g, t) ?? t, mine = top(by).id, asker = ask && g.byId.get(ask.by);
    const own = plan ? target.id === by.id || target.id === mine || runOf(g, target.id).ids.has(by.id)
      : ask!.by === by.id || (!!asker && top(asker).id === mine);
    return own ? `${req.op}: that is your own run's request; the user or a card outside the run answers it` : undefined;
  }
  const root = runRootIn(g, by) ?? by;
  const caps = ctx.capsOf(root);
  // F153: a card the caller does not hold. Governed runs keep their own rules, from either side.
  if (target && ANY_CARD_OPS.includes(req.op) && !isOwnIn(g, by, target)) {
    const gov = governedRootIn(g, tasks, by) ?? governedRootIn(g, tasks, target);
    return gov ? `${req.op}: governed run ${gov.id} keeps its own rules; message the card's holder instead (board.js send)` : undefined;
  }
  if (req.id) {
    if (!target) return `No card ${req.id}`;
    // `finish <id>` also takes a card of the user's own (no opener); its own case below decides the rest.
    if (!["send", "adopt", "screen", "type", "claim", "claim-tree", "request-takeover", "readiness"].includes(req.op) && !(req.op === "finish" && !target.openedBy)
      && !(req.op === "read" && target.id === by.id)
      && !runOf(g, by.id).ids.has(target.id) && target.watchedBy !== req.by)
      return ownershipRefusalIn(g, by, target, ctx);
  }
  const gov = req.op === "turn-done" ? undefined : governedRootIn(g, tasks, by);
  if (gov) { const why = governedRefusal(req, by, target, gov, tasks); if (why) return why; }
  else if (target && ["adopt", "claim", "claim-tree", "transfer", "handoff", "request-takeover"].includes(req.op) && (governedRootIn(g, tasks, target) || governedBelow(target, tasks))) {
    const tGov = governedRootIn(g, tasks, target)?.id ?? governedBelow(target, tasks)!.governedBy ?? governedBelow(target, tasks)!.id;
    return `${req.op}: card ${target.id} belongs to governed run ${tGov}; moving cards into or out of a governed run is not supported (phase 3)`;
  }
  else if (req.op === "submit") return "submit: only a card of a governed run makes a submission";
  else if (req.op === "council") return "council: only a governed run has a council";
  else if (req.op === "integrate") {
    if (!target || (target.watchedBy ?? target.openedBy) !== by.id) return `integrate needs a child you hold directly${target ? " (holder " + (target.watchedBy ?? target.openedBy ?? "none") + ")" : ""}`;
    const blocked = targetEffectRefusal(target, tasks, "Integration") ?? targetEffectRefusal(by, tasks, "Integration");
    if (blocked) return blocked;
    if (!root.approved || root.paused || root.cancelled || root.status === "done" || by.cancelled || by.status === "done") return "Integration needs an approved, active run.";
    if (externallyRebound(target) || target.cancelled || target.discarded) return "Integration needs a child still controlled by this run.";
    if (target.status === "done" && target.integrated?.into === by.id) return undefined;
    if (target.stepHold) return target.stepHold;
  } else if (req.op === "add" && (req.profile || req.assignment || req.delegate)) return "add: --profile, --assignment-file and --delegate-file need a governed run (the user approves one); nothing was made, so nothing runs on Provider defaults by mistake";
  // Ordinary integration also closes the child, so it must satisfy every completion rule below.
  switch (!gov && req.op === "integrate" ? "done" : req.op) {
    case "submit": case "integrate": case "readiness": case "council": case "read": return undefined; // checked above; the board runs them
    case "add": {
      // F119: a step the plan file marks "mayOpen": true is a coordinator under the plan card and opens cards as any coordinator does.
      if (by.status === "done" || by.cancelled || root.status === "done" || root.cancelled) return "add: this card or its run has ended";
      if (root.planRun && by.id === root.id) {
        if (!root.planRun.mayOpen || root.planRun.review !== "model" || root.planRun.approval) return "add: this run follows a plan file, which lists every step; its reviewer opens no cards (F72)";
        if (req.watch || req.role === "judge" || req.role === "scribe") return "add: the saved plan fixes its standing roles and step reviewers. Open a worker or a delegating child for additional work.";
      }
      if (root.paused) return root.paused === "budget" ? `Run paused: points budget reached (caps.points ${caps.points ?? "?"}); the user's Resume run continues it` : "Run paused";
      if (!root.approved) return "Plan not approved";
      if (req.parent && req.parent !== req.by) return "add: the parent must be your own card (subtasks only in this version)";
      const cards = runOf(g, root.id).cards;
      if ((req.role === "judge" || req.role === "scribe") && cards.some((t) => t.role === req.role && !t.cancelled && t.status !== "done")) return `A ${req.role} already stands in this run`;
      if (req.judge && !cards.some((t) => t.role === "judge" && !t.cancelled && t.status !== "done")) return "Open a standing judge before requesting judgment";
      if (req.judge && !req.autoRule && !req.completion?.commands.length) return "A judged card needs acceptance checks";
      // F119: a plan's standing judge is released for the plan's own steps only (judgeReady, Board.stepSettled); a card a step opened would wait for ever.
      if (req.judge && root.planRun) return "add: --judge is not available to a card a plan step opens (the plan's judge reviews the plan's own steps); give the card acceptance checks instead";
      if (req.watch) {
        if (by.id !== root.id) return "Only the root may assign a watcher";
        if (req.watch.length > caps.perWatcher) return `perWatcher cap (${caps.perWatcher})`;
        if (cards.filter((t) => t.orchestrator && t.status !== "done" && !t.cancelled).length >= caps.watchers) return `watchers cap (${caps.watchers})`;
        if (req.watch.some((id) => !cards.some((t) => t.id === id && t.openedBy === root.id && (t.watchedBy ?? root.id) === root.id && !t.orchestrator && !t.role && !externallyRebound(t) && t.status !== "done" && !t.cancelled))) return "watch: every card must be an available direct child of this root";
      }
      // A plan run makes all its steps before any starts, so its open cap limits started cards (Board.planCapacityWait), not cards made:
      // a card a step opens waits in Queued for a free slot instead of being refused here (F119).
      if (!root.planRun && cards.filter((t) => t.status !== "done" && !t.cancelled).length >= caps.open) return `open cap (${caps.open})`;
      if ((root.orchestrator?.opened ?? 0) >= caps.total) return `total cap (${caps.total})`;
      const depth = depthIn(g, by) + 1;
      if (depth > caps.depth) return `depth cap (${caps.depth})`;
      if (req.mayOpen && by.role === "sub") return "A pressure watcher may not open another coordinator";
      if (req.mayOpen && depth >= caps.depth) return `may-open: a card at depth ${depth} may not open cards (depth cap ${caps.depth})`;
      if (req.account && !ctx.accountSignedIn(req.account)) return `Account not signed in: ${req.account}`;
      if (req.account) {
        const limited = ctx.accountLimitRefusal?.(req.account, req.model ?? undefined);
        if (limited) return limited;
      }
      if (caps.pointsFiveHour !== undefined) {
        const usage = ctx.accountUsage(req.account ?? null);
        if (usage?.fiveHour === undefined) return `pointsFiveHour cap (${caps.pointsFiveHour}): five-hour usage is unknown`;
        if (usage.fiveHour >= caps.pointsFiveHour) return `pointsFiveHour cap (${caps.pointsFiveHour}): the account has used ${usage.fiveHour}`;
      }
      if (req.model && !ctx.models.includes(normalizeModel(req.model))) return `Unknown model ${req.model}. Valid models: ${ctx.models.join(", ")}`;
      if (req.effort && !ctx.efforts.includes(req.effort)) return `Unknown effort ${req.effort}. Valid efforts: ${ctx.efforts.join(", ")}`;
      if (req.permission && !ctx.permissions.includes(req.permission)) return `Unknown permission ${req.permission}. Valid permissions: ${ctx.permissions.join(", ")}`;
      for (const id of req.after ?? []) if (!g.byId.has(id)) return `after: no card ${id}`;
      if (req.completion) for (const c of req.completion.commands) if (!ctx.catalogue || !inCatalogue(c, ctx.catalogue)) return `Check not in workflows/checks.json: ${c}`;
      return undefined;
    }
    case "send":
      return isOwnIn(g, by, target!) && (target!.followUps ?? 0) >= caps.followUps
        ? `follow-up cap (${caps.followUps})`
        : undefined;
    case "receive": return undefined;
    case "resume": {
      if (target!.status === "running" || ctx.live?.(target!)) return "busy";
      if (root.paused || !root.approved) return "Run must be approved and unpaused";
      if (ctx.starting?.(target!.id)) return "busy";
      if (root.planRun && (!target!.sessionId || target!.cancelled || target!.status === "done")) {
        const wait = planCapacityWait(target!, tasks, ctx.starting);
        if (wait) return wait;
      } else if (!root.planRun && (target!.cancelled || target!.status === "done") && runOf(g, root.id).cards.filter((t) => t.status !== "done" && !t.cancelled).length >= caps.open) return `open cap (${caps.open})`;
      if (!target!.sessionId && !target!.headless && !(target!.openedBy && target!.cardTerminal)) return "not started";
      return undefined;
    }
    // Stop also ends a hidden process that is still exiting after its Review event.
    case "stop": return target!.status === "running" || target!.status === "needs-input" || ctx.live?.(target!) ? undefined
      : target!.status === "queued" && !target!.sessionId ? "not running (never started: no process to stop)" : "not running";
    case "done": {
      if (target && (target.watchedBy ?? target.openedBy) !== by.id) return `Only the direct holder (${target.watchedBy ?? target.openedBy ?? "none"}) can accept ${target.id}.`;
      const recoverLanding = req.op === "integrate" && target!.status === "done" && target!.integrated?.into !== by.id;
      if (target!.status === "done" && !recoverLanding) return "done";
      if (target!.cancelled || target!.launchError || !(ctx.everReady ? ctx.everReady(target!) : target!.sessionId)) return "Never started successfully; use cancel, not done";
      if ((!recoverLanding && target!.status !== "review") || ctx.live?.(target!)) return "Not ready for completion";
      if (target!.interrupted) return "Interrupted work is not complete";
      if ((req.op === "integrate" || needsParentIntegration(target!)) && target!.dependsOn?.some(id =>
        !tasks.some(t => t.id === id && t.status === "done" && finished(t, tasks)))) return "A dependency is still outstanding.";
      if (target!.judging || target!.scribe?.active) return "The standing role is still working on an assignment";
      if (target!.judge && target!.judged !== "pass") return "A passing judge verdict is required";
      if (target!.completion?.commands.length && target!.checks?.status !== "complete") return "Acceptance checks have not passed";
      if (target!.orchestrator && !target!.deliveryReady) return "Orchestrator must declare ready first";
      if (runOf(g, target!.id).cards.some((t) => t.status !== "done" && !t.cancelled)) return "Descendants are not finished";
      if (tasks.some((t) => t.watchedBy === target!.id && t.openedBy !== target!.id && t.status !== "done" && !t.cancelled)) return "Watched cards are not finished";
      return undefined;
    }
    case "cancel": return ctx.live?.(target!) || target!.status === "running" || target!.status === "needs-input" ? "Stop the card before cancelling it" : undefined;
    case "claim": return claimRefusalIn(g, by, target!, ctx);
    case "claim-tree": {
      const plan = claimTreeIn(g, by, target!, ctx);
      if ("error" in plan) return plan.error;
      return plan.moved.length ? undefined : `claim-tree: nothing to take under ${target!.id}${plan.live.length ? `; live, left alone: ${plan.live.join(", ")}` : ""}${plan.waiting.length ? `; waiting for a live card or held: ${plan.waiting.join(", ")}` : ""}`;
    }
    case "request-takeover": {
      if (target!.id === by.id || isOwnIn(g, by, target!)) return `request-takeover: card ${target!.id} is already yours`;
      if (runOf(g, target!.id).ids.has(by.id)) return `request-takeover: card ${target!.id} holds your own card; that would create a cycle`;
      if (target!.status === "done") return `request-takeover: card ${target!.id} is Done; nothing to take over`;
      const asked = target!.takeoverAsk;
      if (asked) return asked.by === by.id ? `request-takeover: you already asked at ${hhmm(Date.parse(asked.at))}; the user's answer comes as a message` : `Card ${target!.id} already has a takeover request from ${asked.by}; wait for the user's answer`;
      return undefined;
    }
    case "transfer": case "handoff": {
      const to = req.to === undefined ? undefined : g.byId.get(req.to);
      if (!to) return `No card ${req.to}`;
      if (to.id === by.id) return "transfer: that card is you";
      if (!to.orchestrator) return `transfer: card ${to.id} is not an orchestrator, so it cannot hold cards`;
      if (to.status === "done" || to.cancelled) return `transfer: card ${to.id} is ${to.cancelled ? "cancelled" : "done"}; give it to a coordinator that still works`;
      const govOf = (t: Task) => governedRootIn(g, tasks, t)?.id ?? ((b) => b ? b.governedBy ?? b.id : undefined)(governedBelow(t, tasks));
      const toGov = govOf(to);
      if (toGov) return `${req.op}: card ${to.id} belongs to or holds governed run ${toGov}; moving cards into or out of a governed run is not supported (phase 3)`;
      const cards = req.self ? heldBy(by, tasks).filter((t) => t.id !== to.id) : [target!];
      if (!cards.length) return "transfer: you hold no open cards";
      const seen = new Set<string>();
      const subtree: Task[] = [];
      let maxHeight = 0;
      for (const c of cards) {
        if (c.id === to.id || runOf(g, c.id).ids.has(to.id)) return `transfer: card ${to.id} is under ${c.id}; that would create a cycle`;
        const base = depthIn(g, c);
        for (const t of [c, ...runOf(g, c.id).cards]) {
          const tGov = govOf(t);
          if (tGov) return `${req.op}: card ${t.id} belongs to or holds governed run ${tGov}; moving cards into or out of a governed run is not supported (phase 3)`;
          if (!seen.has(t.id)) { seen.add(t.id); subtree.push(t); }
          maxHeight = Math.max(maxHeight, depthIn(g, t) - base);
        }
      }
      const toRoot = runRootIn(g, to) ?? to;
      if (!toRoot.approved || toRoot.paused || toRoot.status === "done" || toRoot.cancelled) return "transfer: destination run must be approved, unpaused and open";
      const toCaps = ctx.capsOf(toRoot);
      const toRun = runOf(g, toRoot.id);
      const added = subtree.filter((t) => !toRun.ids.has(t.id));
      const done = added.find((t) => t.status === "done");
      if (done) return `transfer: card ${done.id} is Done; a Done card cannot be transferred into another run`;
      const addedOpen = added.filter((t) => t.status !== "done" && !t.cancelled).length;
      if (!toRoot.planRun && addedOpen > 0 && toRun.cards.filter((t) => t.status !== "done" && !t.cancelled).length + addedOpen > toCaps.open) return `open cap (${toCaps.open})`;
      if (added.length > 0 && (toRoot.orchestrator?.opened ?? 0) + added.length > toCaps.total) return `total cap (${toCaps.total})`;
      if (depthIn(g, to) + 1 + maxHeight > toCaps.depth) return `depth cap (${toCaps.depth})`;
      return undefined;
    }
    case "adopt": {
      if (root.planRun) {
        const tree = !target!.openedBy && target!.orchestrator, why = tree ? (((p) => "error" in p ? p.error : p.moved.length ? undefined : "nothing")(claimTreeIn(g, by, target!, ctx))) : claimRefusalIn(g, by, target!, ctx);
        return `adopt: this run follows a plan file, which lists every step (F72). ${why ? `${askHint(target!.id)}, or message its owner.` : `You may \`board.js ${tree ? "claim-tree" : "claim"} ${target!.id} --reason "..."\` instead.`}`;
      }
      const below = runOf(g, target!.id);
      if (target!.id === by.id || below.ids.has(by.id)) return "Adoption would create a cycle";
      const subtree = [target!, ...below.cards];
      // Audit of 4 December 2026, finding 8: finish self merges and pushes every Done card of the run that still has a branch
      // (src/auto-finish.ts), so a Done card, which the user may have chosen not to merge, is never taken into a run.
      { const done = subtree.find((t) => t.status === "done");
        if (done) return `adopt: card ${done.id}${done === target ? "" : ` under ${target!.id}`} is Done. This run's finish would merge and push its branch, so a Done card stays as it is; nothing was moved.`; }
      // Grok and Antigravity cards are adopted like any other and then run unattended over ACP (runHeadlessAcp). One open in its
      // provider's own terminal is not: the board cannot steer that terminal, so it is stopped first.
      { const open = subtree.find((t) => (t.provider === "grok" || t.provider === "antigravity") && t.cardTerminalStarted && ctx.live?.(t));
        if (open) return `Card ${open.id} is open in ${open.provider === "grok" ? "Grok" : "Antigravity"}'s own terminal; stop it first, as an adopted card runs unattended over ACP`; }
      if (target!.openedBy === by.id) return undefined;
      for (let owner = by.openedBy, depth = 0; owner && depth < 10; depth++) {
        if (target!.openedBy === owner) return `Card ${target!.id} is assigned to ancestor ${owner}; only that coordinator can change this assignment`;
        owner = g.byId.get(owner)?.openedBy;
      }
      if (!root.approved || root.paused) return "Run must be approved and unpaused";
      const inRun = runOf(g, root.id);
      const added = subtree.filter((t) => !inRun.ids.has(t.id));
      if (inRun.cards.filter((t) => t.status !== "done" && !t.cancelled).length + added.filter((t) => t.status !== "done" && !t.cancelled).length > caps.open) return `open cap (${caps.open})`;
      if ((root.orchestrator?.opened ?? 0) + added.length > caps.total) return `total cap (${caps.total})`;
      const base = depthIn(g, target!), height = Math.max(...subtree.map((t) => depthIn(g, t) - base));
      if (depthIn(g, by) + 1 + height > caps.depth) return `depth cap (${caps.depth})`;
      return undefined;
    }
    case "rebind": return by.status === "done" || by.cancelled ? `rebind: card ${by.id} is closed` : undefined;
    // F87 (the user, 9 November 2026: "Grok and Antigravity can decide for themselves"): the agent in a Grok or Antigravity card terminal
    // says its turn ended; the board does not read its screen. Only the caller's own card, bound by its session above, and only while it runs.
    case "turn-done": {
      if ((by.provider !== "grok" && by.provider !== "antigravity") || !by.cardTerminalStarted) return `turn-done: card ${by.id} is not a Grok or Antigravity card terminal; its turns end on their own`;
      if (ctx.live && !ctx.live(by)) return `turn-done: card ${by.id} has no live terminal`;
      if (by.status !== "running") return `turn-done: card ${by.id} is ${by.status}, not running`;
      return undefined;
    }
    case "screen": case "type":
      return ancestorsIn(g, target!).some((a) => a.id === by.id) ? undefined
        : `Only an ancestor of card ${target!.id} (its parent, grandparent and so on) may read or type in its terminal`;
    case "ready": {
      if (!root.approved) return "Plan not approved";
      if (runOf(g, by.id).cards.some((t) => t.status !== "done" && !t.cancelled && !(by.planRun && (t.role === "judge" || t.role === "scribe")))) return "Descendants are not finished";
      if (tasks.some((t) => t.watchedBy === by.id && t.openedBy !== by.id && t.status !== "done" && !t.cancelled)) return "Watched cards are not finished";
      return undefined;
    }
    case "note": return undefined;
    case "plan": return by.planRun ? "plan: this card runs a plan file; the user approved it by pressing Run" : by.orchestrator?.root && (req.caps || req.policy) ? "Only the root may propose run caps or permissions"
      : undefined;
    // The ancestor check (section 8 item 5) needs git and runs on the board after this; nothing here deletes anything.
    case "discard": {
      if (target!.status === "running" || target!.status === "needs-input" || ctx.live?.(target!)) return "busy: stop it first";
      if (!target!.worktree || !target!.branch) return "discard: no worktree (already finished or discarded)";
      if (runOf(g, target!.id).cards.some((t) => t.status !== "done" && !t.cancelled)) return "discard: its own cards are still open";
      return undefined;
    }
    case "switch": {
      if (target!.status === "running" || target!.status === "needs-input" || ctx.live?.(target!)) return "busy: stop it first";
      if (root.paused || !root.approved) return "Run must be approved and unpaused";
      if (!ctx.accountSignedIn(req.account!)) return `Account not signed in: ${req.account}`;
      if ((target!.account ?? "").toLowerCase() === req.account!.toLowerCase()) return `switch: already on ${req.account}`;
      const limited = ctx.accountLimitRefusal?.(req.account!, target!.model);
      if (limited) return limited;
      const usage = ctx.accountUsage(req.account!);
      if (usage?.quotaCoverage === "incomplete") return `switch: ${req.account} has incomplete quota readings`;
      const used = usage?.fiveHour;
      if (used !== undefined && used >= 95) return `switch: ${req.account} has no headroom (5-hour window ${used} % used)`;
      if (usage?.week !== undefined && usage.week >= 95) return `switch: ${req.account} has no headroom (weekly window ${usage.week} % used)`;
      return undefined;
    }
    // A request: only the master, only with its run closed, once. The self-finish (src/auto-finish.ts) acts on it after a Done review.
    case "finish": {
      // `finish <id>` (the user, 18 November 2026): the root of an approved run asks the board to close another card whose work is in
      // the target already: a card of its run, or one of the user's own. These are the rights; Board.finishLanded checks the git side
      // (clean worktree, every commit landed) and removes the worktree. Nothing is merged or pushed, and the checks are not asked for.
      if (target) {
        if (target.id === by.id) return "finish: for your own card use `board.js finish self`";
        if (by.status === "done" || by.cancelled || root.status === "done" || root.cancelled) return "finish: the asking card or its run is closed";
        if (by.orchestrator?.root || root.planRun) return "finish: only the root of an ordinary run asks the board to finish a card";
        if (root.paused || !root.approved) return "Run must be approved and unpaused";
        const governed = governedRootIn(g, tasks, target);
        if (governed) return `finish: card ${target.id} belongs to governed run ${governed.id}; it reaches the target only through that run's readiness check`;
        if (!target.openedBy && target.orchestrator) return `finish: card ${target.id} is the root of a run; a root stays with the user`;
        if (target.status === "done") return "done";
        if (target.status !== "review" || ctx.live?.(target)) return `finish: card ${target.id} is not in Review with its session ended`;
        if (!target.worktree) return `finish: card ${target.id} has no worktree, so there is nothing to remove`;
        if (runOf(g, target.id).cards.some((t) => t.status !== "done" && !t.cancelled)) return "Descendants are not finished";
        return undefined;
      }
      // "Try fixing it": the user's own Finish runs again at this card's Stop (Board.handleRequest, finishRetry), not the run's self-finish.
      if (by.finishFix && !by.finishFix.auto) return by.status === "done" || by.cancelled ? `finish: card ${by.id} is ${by.cancelled ? "cancelled" : "done"}`
        : !by.worktree ? "finish: nothing to finish (the card has no worktree)"
        : by.finishFix.asked ? "finish: already asked; the board runs the user's Finish again when this turn ends" : undefined;
      if (by.orchestrator?.root) return "finish: only the master asks to finish";
      if (!by.worktree) return "finish: nothing to finish (the card has no worktree)";
      // Settled children (Review or Done) and cancelled children can be auto-finished with the run; running, queued, or Needs input block.
      const blocking = runOf(g, by.id).cards.filter((t) => !t.cancelled && t.status !== "done" && t.status !== "review");
      if (blocking.length) {
        const list = blocking.map((t) => `${t.id} ("${t.title}", ${t.status})`).join(", ");
        return `finish: ${blocking.length} card${blocking.length === 1 ? " of the run is" : "s of the run are"} not ready to finish (${list}). Wait for running/queued cards, or resolve or cancel cards in Needs input.`;
      }
      if (by.finishAsked) return "finish: already asked; the board finishes the run when this turn ends, or the card waits for the user";
      return undefined;
    }
  }
}

/**
 * What Archive run moves (4.7): the master and every card of its run. `outside` are cards left on the board that would lose their
 * parent or a Start after card (a card the user added under one of them): the archive stops for those rather than orphan them.
 */
export function archiveSet(master: Task, tasks: Task[]): { cards: Task[]; outside: Task[] } {
  const cards = [master, ...runCards(master.id, tasks)];
  const ids = new Set(cards.map((t) => t.id));
  const outside = tasks.filter((t) => !ids.has(t.id) && ((t.parentId && ids.has(t.parentId)) || (t.dependsOn ?? []).some((d) => ids.has(d))));
  return { cards, outside };
}

/** A run's measured points budget (13.3 item 13): points of the 5-hour window its cards' runs moved, against caps.points. */
export interface Budget { cap: number; used: number; percent: number; unknown: string[] }
/**
 * The run's budget, or undefined when it has none. `fiveHourOf` gives a card's measured points, or undefined when its runs have no
 * comparable reading (no reading at start or end, a window that reset): such a card counts as unknown, never as zero, and is listed.
 * Not the per-account pointsFiveHour cap, which is one account's absolute reading.
 */
export function runBudget(root: Task, tasks: Task[], fiveHourOf: (t: Task) => number | undefined): Budget | undefined {
  const cap = root.orchestrator?.caps.points;
  if (!cap) return undefined;
  let used = 0;
  const unknown: string[] = [];
  for (const t of [root, ...runCards(root.id, tasks)]) { const p = fiveHourOf(t); if (p === undefined) unknown.push(t.id); else used += p; }
  used = Math.round(used * 10) / 10;
  return { cap, used, percent: Math.floor((used / cap) * 100), unknown };
}
/** What the budget asks of the board now: tell the master at 80 %, pause the run at 100 %; each once (`noticed` is the last one done). */
export function budgetStep(b: Budget | undefined, noticed: number | undefined): 80 | 100 | undefined {
  if (!b) return undefined;
  if (b.percent >= 100 && (noticed ?? 0) < 100) return 100;
  if (b.percent >= 80 && (noticed ?? 0) < 80) return 80;
  return undefined;
}
export const BUDGET_NOTICE = (b: Budget) => `Budget: this run has used ${b.used} of its ${b.cap} points of the 5-hour window (${b.percent} %)${b.unknown.length ? `; ${b.unknown.length} card${b.unknown.length === 1 ? " has" : "s have"} no measurable reading and count as unknown` : ""}. `
  + (b.percent >= 100 ? "The board paused the run: add is refused until the user resumes it. Cards already running finish their turn." : "At 100 % the board pauses the run: open no more cards than the plan needs.");

/**
 * Why an orchestrator's own acceptance checks wait, or undefined when they run at this Review (run d60bfd: the final product checks
 * ran at the plan-only stop, before setup, and failed). Ordinary cards never wait.
 */
export function checksWait(task: Task, tasks: Task[]): string | undefined {
  if (!task.orchestrator) return undefined;
  if (task.plan && !task.approved) return "the plan waits for approval";
  const open = runCards(task.id, tasks).filter((t) => t.status !== "done" && !t.cancelled).length;
  return open ? `${open} card${open === 1 ? "" : "s"} of its run still open` : undefined;
}

/**
 * A card's message as its reader gets it (audit of 4 December 2026, finding 12): the board's header, the card's text, and a closing
 * line the board writes. A line of the text that starts like either of the board's two lines gets "> " in front, so a card can neither
 * end its message early nor start a second one inside it: everything between the two lines is that card's. The title goes on one
 * line (a card made before a title had to be one line).
 */
export const cardMessage = (id: string, title: string, text: string) =>
  `Message from card ${id} (${title.replace(/\s*[\r\n\u2028\u2029]+\s*/g, " ")}):\n${text.replace(/^(?=[ \t]*(?:Message from card|End of the message from card)\b)/gim, "> ")}\nEnd of the message from card ${id}.`;

/** The line the board writes before a child's prompt (4.1), so a reader or a resumed session knows who asked. */
export const prefixPrompt = (title: string, id: string, prompt: string, date = new Date()) =>
  `Opened by orchestrator "${title}" (${id}) on ${date.toISOString().slice(0, 10)}.\n\n${prompt}`;

/**
 * The orchestrator card's first message: the brief's text first, then the user's prompt (section 7). Inline, not a path: a headless run
 * may not read files outside its worktree (seen 4 November 2026: `Read ~/.entomatical/BRIEF.md` was denied and the master stopped).
 */
export const masterPrompt = (brief: string, prompt: string) =>
  `You are an orchestrator card on the Entomatical. The brief below says what you may do and how; your card id is in $ENTOMATICAL_TASK.\n\n${brief.trim()}\n\n---\n\nYour task:\n\n${prompt}`;

/**
 * F132: what an orchestrator in the Claude Code panel is told: after its first message when it starts there (Board.startInPanel),
 * with Resume in the panel, and when the user allows delegation on a card that is in the panel. The board cannot type its notices
 * there, so the session runs the board's stream of them under Claude Code's Monitor tool, where every printed line wakes it
 * (measured on card f69592, 27 November 2026). The path is absolute and quoted, as cardTerminalTurnNote's is. A Monitor lasts 30
 * minutes at most.
 */
// shortcut: the shell that runs this text looks up "node", and Entomatical does not control it (audit of 3 December 2026, finding 1).
export const panelListenNote = (cli: string) =>
  `You run in the Claude Code panel. Start \`node "${cli}" listen\` with the Monitor tool (timeout_ms 1800000) as soon as you begin, unless one is running. A high-priority alert means run board.js receive now, during this turn. Child and plan notices can also wake you. When the Monitor expires, start it again.`;

/**
 * F117: the message to a card the user made an orchestrator after it was added (Make orchestrator). Its session never had the brief, so
 * it gets it now, inline as masterPrompt gives it. Nothing is approved by the change itself. A card in the panel is also told how
 * to hear its notices (panelListenNote).
 */
export const assignedPrompt = (brief: string, id: string, panelNote?: string) =>
  `the user enabled delegation for this card (${id}). Nothing is approved yet: write your plan, run board.js plan and end your turn, and the user approves it on the card. Your task stays what it was. ${panelNote ?? "A panel session can collect its queued messages with board.js receive."}\n\n${brief.trim()}`;

/** The pressure watcher's prompt before docs/orchestrator/WATCHER.md was wired (F73); still sent when that brief cannot be read. */
export const watcherFallback = (ids: string[]) =>
  `Supervise only these existing cards: ${ids.join(", ")}. Inspect each result and its checks; follow up within the run limits. Merge every card you accept into your own branch (git merge --no-edit task/<id>), unless the run policy's deny list or the root explicitly forbids you merging. Report every outcome and call board.js ready only after all assigned cards are Done or cancelled. Never push, finish the root, or change run limits.`;

/**
 * A pressure watcher's first message (F73): WATCHER.md's body without its YAML frontmatter, then its assignment (card ids, root id,
 * the run policy, the advisory follow-up guideline). Inline like masterPrompt, since a headless run may not read outside its worktree. A brief that
 * is missing or empty gives watcherFallback.
 */
export function watcherPrompt(brief: string | undefined, ids: string[], rootId: string, policy: RunPolicy | undefined, followUps: number): string {
  const body = (brief ?? "").replace(/^﻿?---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, "").trim();
  if (!body) return watcherFallback(ids);
  const list = (xs: string[] | undefined) => (xs?.length ? xs.join(", ") : "none");
  return `${body}\n\n---\n\n## Your assignment\n\n- Cards: ${ids.join(", ")}\n- Root: ${rootId}\n` +
    `- Run policy allow: ${list(policy?.allow)}\n- Run policy deny: ${list(policy?.deny)}\n- Follow-up guideline (advisory): ${followUps} per card\n` +
    `- Merge: merge every card you accept into your own branch (git merge --no-edit task/<id>), unless the deny list above or the root explicitly forbids you merging; the root merges your branch later\n`;
}

/**
 * A pressure watcher's model and effort (the user, 9 November 2026): Claude runs Opus at medium, Codex runs Sol (the newest, GPT 6.1 Sol)
 * at medium. Grok and Antigravity have neither, so they keep the root's model and effort.
 */
export function watcherModel(root: Pick<Task, "provider" | "model" | "effort">): { model?: string; effort?: string } {
  if (!root.provider) return { model: "opus", effort: "medium" };
  if (root.provider === "codex") return { model: "sol", effort: "medium" };
  return { model: root.model, effort: root.effort };
}

/** The plan's size from ORCHESTRATION.md: list items under a Steps or Plan heading (else every top-level list item), and points at `perCard` each. */
export function planSummary(markdown: string, perCard = 2): { steps: number; points: number } {
  const lines = markdown.split(/\r?\n/);
  const item = (l: string) => /^\s{0,3}(?:[-*+]|\d+[.)])\s+\S/.test(l);
  let section: string[] = [], inSection = false, found = false;
  for (const l of lines) {
    if (/^#{1,6}\s/.test(l)) {
      // Once the section has items, the next heading ends it, even one naming steps, plans or cards: a "## Cards" record table after
      // "## Steps" used to start the section over and leave zero steps (card 1a3337, 26 November 2026).
      if (found && section.some(item)) break;
      // Before any item, a matching heading starts over: "# Plan" then "## Steps" counts only under "## Steps".
      if (/^#{1,6}\s.*(steps?|plan|cards?)\b/i.test(l)) { section = []; inSection = true; found = true; }
      else inSection = false;
      continue;
    }
    if (inSection) section.push(l);
  }
  const items = (found ? section : lines).filter((l) => item(l) && !/^\s{0,3}[-*+]\s+\[x\]/i.test(l));
  const steps = items.length;
  return { steps, points: Math.round(steps * perCard * 10) / 10 };
}

/** A settled card: its watcher has something to act on (4.2). Checks still running are not settled. */
export const isSettled = (r: StatusRecord) => r.status === "done" || r.status === "needs-input" || (r.status === "review" && r.checks !== "running");
/** What a settle notice is about: a new notice goes only when this changed since the last one (the wake guard, section 8 item 7). */
export const settleKey = (r: StatusRecord) => JSON.stringify([r.status, r.checks, r.chips.includes("interrupted"), r.chips.includes("needs input"), r.last]);
/** One notice for the children that settled together, one line each (4.2). */
export const noticeText = (lines: string[]) => (lines.length === 1 ? `Child settled: ${lines[0]}` : `Children settled:\n${lines.map((l) => `- ${l}`).join("\n")}`);
export const INTERRUPTED_NUDGE = "Your previous turn was interrupted by a window reload or a stop. Read the state of your worktree and continue the task from where you left off.";
export const APPROVED_NOTICE = (time: string, by = "the user") => `Plan approved by ${by} at ${time}. Open your first cards now (board.js add), then wait for them (board.js wait --mine --timeout 600).`;

/** The signed-in Claude account with the most headroom: 5-hour window under 95 % and the lowest weekly use, skipping limited accounts; undefined when none has room. */
export function bestAccount(accounts: (Pick<Usage, "week" | "fiveHour" | "quotaCoverage"> & { name: string; limited?: boolean; configDir?: string; provider?: string; email?: string })[], except?: string): string | undefined {
  const isLimited = (a: { name: string; limited?: boolean; configDir?: string; provider?: string; email?: string }) => {
    if (a.limited === true) return true;
    if (a.limited === false) return false;
    if (a.configDir !== undefined || a.email !== undefined || /@/.test(a.name)) return !!limitOf(a);
    return false;
  };
  const ok = accounts.filter(a => a.name !== except && !isLimited(a) && a.quotaCoverage !== "incomplete" && a.week !== undefined && a.week < 95 &&
    (a.fiveHour !== undefined ? a.fiveHour < 95 : a.quotaCoverage === "weekly-only"));
  // On a weekly tie prefer a measured five-hour window. Weekly-only accounts keep their input order on a tie.
  ok.sort((a, b) => {
    if (a.week !== b.week) return a.week! - b.week!;
    if (a.fiveHour === undefined) return b.fiveHour === undefined ? 0 : 1;
    return b.fiveHour === undefined ? -1 : a.fiveHour - b.fiveHour;
  });
  return ok[0]?.name;
}

/**
 * Where an older build's hidden Claude run kept its files under the board folder. No card writes them since 8 December 2026 (no
 * hidden sessions); deleting a card still removes any an older build left (Board's per-card clean-up).
 */
export const headlessFiles = (dir: string, id: string) => ({
  promptFile: path.join(dir, "launch", `${id}.prompt.txt`), followUpFile: path.join(dir, "launch", `${id}.followup.txt`),
  script: path.join(dir, "launch", `${id}.run.${process.platform === "win32" ? "cmd" : "sh"}`),
  stream: path.join(dir, "stream", `${id}.jsonl`), stderr: path.join(dir, "stream", `${id}.stderr.txt`),
});
/**
 * The commands a card the board runs, in Accept edits or Auto mode, may run without asking (managedPermissions). Found when such a card
 * ran hidden, with nobody to answer a prompt: without these the project's own commands (git merge, npm test, node board.js) were
 * refused (4 November 2026).
 * Both shells: on Windows sessions run git through the PowerShell tool, whose rules are separate from Bash's. Checked live 6 November
 * 2026: PowerShell(git merge *) let `git merge --no-edit` run in a headless Accept edits session; without it the call was refused.
 */
export const HEADLESS_ALLOW = [
  ...["node", "npm", "npx", "git", "ls", "cat", "echo", "mkdir", "cp", "test", "pwsh", "powershell", "python", "sh"].map((c) => `Bash(${c} *)`),
  ...["node", "npm", "npx", "git", "python", "Get-ChildItem", "Get-Content", "Select-String", "Test-Path", "Copy-Item", "New-Item"].map((c) => `PowerShell(${c} *)`),
];
/**
 * A Claude card's permissions block for its --settings file. Ask stays strict on purpose; Bypass needs no list; plan mode only reads.
 * A card the user runs has a person to answer, so only a card the board runs by itself (`managed`: in its card terminal since
 * 8 December 2026, headless before) gets the list.
 */
export function managedPermissions(defaultMode: string, managed: boolean, messaging = false): { defaultMode: string; allow?: string[] } {
  return managed && (defaultMode === "acceptEdits" || defaultMode === "auto")
    ? { defaultMode, allow: messaging ? [...HEADLESS_ALLOW, "mcp__entomatical_board__board_send", "mcp__entomatical_board__board_receive"] : HEADLESS_ALLOW } : { defaultMode };
}

/** A run's summary for the master card's run row and report (4.7, 13.2 item 8). */
export interface RunSummary { running: number; needsYou: number; done: number; open: number; cancelled: number; points: number | null; budget?: Budget; children: { id: string; title: string; status: string; points: number | null; interrupted?: boolean; /** @deprecated No longer populated after 3dcc7009; kept optional for legacy callers. */ takenOver?: boolean; cancelled?: boolean; held?: boolean; asked?: boolean }[] }
export function runSummary(root: Task, tasks: Task[], pointsOf: (t: Task) => number | null): RunSummary {
  const children = runCards(root.id, tasks).map((t) => ({ id: t.id, title: t.title, status: t.status, points: pointsOf(t), interrupted: !t.cancelled && t.interrupted && t.status === "review" || undefined, cancelled: t.cancelled || undefined,
    held: !!t.stepHold && t.status !== "done" || undefined, // a plan step the board left to the user (F72)
    asked: !!t.takeoverAsk || undefined })); // another card asked the user to take it over (F95)
  const needsYou = children.filter((c) => c.status === "needs-input" || c.interrupted || c.held || c.asked).length;
  const points = children.reduce<number | null>((sum, child) => sum === null || child.points === null ? null : sum + child.points, 0);
  return { running: children.filter((c) => c.status === "running").length, needsYou, done: children.filter((c) => c.status === "done").length,
    open: children.filter((c) => c.status !== "done" && !c.cancelled).length, cancelled: children.filter((c) => c.cancelled).length, points: points === null ? null : Math.round(points * 10) / 10, children };
}

// ---- Phase 3 (master plan section 8, docs/plans/MASTER-PLAN-capability-profiles-and-orchestration.md): governed runs ----
// A root the user approves as governed carries trusted limits, the profiles its run may delegate (pinned snapshots) and a default child
// profile. Its own execution profile is the card's `profile` (phase 2); what it may delegate is `governed.delegation`. Children get a
// narrowed `delegation`, never a wider one. Execution leases bound how many sessions may run at once, separately from open-card caps.
// No numerical default exists (O2 is open): every limit is typed in at approval. Pure: the board supplies liveness and files.

/** The board.js protocol that can carry governed fields (profile, assignment, delegate, submit). Older clients are refused in governed runs. */
export const GOVERNED_PROTOCOL = 3;
export const PROVIDER_DEFAULTS = "provider-defaults";
/** What capabilities.json says about governed runs (Board.publishCapabilities). */
export const GOVERNED_CAPABILITY = { protocol: GOVERNED_PROTOCOL, ops: ["add --profile --assignment-file --delegate-file", "submit", "overview --since", "integrate <child>", "readiness <id>", "council convene|reconcile|retry|show"],
  targetEffects: "only the user's Finish on the root, after the readiness check (phase 4); push is a separate choice in that Finish; children integrate into their opener's branch (integrate, or the user's Merge)", unsupported: ["watchers", "adopt", "claim", "claim-tree", "transfer", "request-takeover", "finish self", "plan-file runs"] };
export interface GovernedLimits { active: number; directChildren: number; depth: number }
/** What a card may delegate: exact profile refs (`<scoped id>@<revision>` or provider-defaults), the default for an unnamed child, and edges left below it. */
export interface Delegation { allowed: string[]; defaultChild?: string; depth: number }
/** One execution slot: reserved before a launch, active once the session is seen, released only when the session is known to have ended. */
export interface Lease { card: string; op: string; at: string; state: "reserved" | "active"; /** Phase 4: the board instance that reserved it (launch reconciliation after a crash). */ owner?: string }
export interface Governance {
  v: 1; revision: number; at: string; setBy: "user-selection";
  limits: GovernedLimits;
  /** ref → pinned selection, copied when the user approved; children pin from here, never from the live profile files. */
  profiles: Record<string, ProfileSelection>;
  delegation: Delegation;
  leases: Lease[];
  /** Material event sequence of this run (board.js overview --since). */
  seq: number;
  /** Idempotent add: `<opener>:<assignment key>` → the card made for it and a hash of its payload. */
  keys?: Record<string, { card: string; hash: string }>;
  /** The deadlock text last announced, so it is announced once. */
  noticed?: string;
  /** Phase 4: the target branch and its commit when the user approved the run (drift baseline). Unset for runs governed before phase 4. */
  target?: { ref: string; sha: string };
  /** Phase 5: the council the user chose at approval (pinned revision) and its rounds. Unset: no council (not configured). */
  council?: import("./council").CouncilRun;
}
/** A bounded assignment: what the child owns and must return. */
export interface Assignment { key: string; outcome: string; owns?: string[]; acceptance?: string[]; evidence?: string[]; returns?: string }
/** A validated submission: the exact revision, the files git says changed, and the board's check status beside what the child claimed. */
export interface Submission { head: string; base: string; claimedBase?: string; summary: string; files: string[]; claimedFiles?: string[]; checksClaimed?: string[]; checks: string; limitations?: string; decisions?: string[]; covers?: string[]; at: string }

export const profileRef = (sel: ProfileSelection | undefined): string | undefined =>
  !sel ? undefined : sel.mode === "provider-defaults" ? PROVIDER_DEFAULTS : `${sel.snapshot.id}@${sel.snapshot.revision}`;

const posInt = (v: unknown, min: number, max: number) => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
/**
 * the user's governed configuration from the approval row, checked. `pin` reads the current profile files (phase 2's pin) and throws for an
 * unknown, archived or altered profile. A ref may name its revision; a revision other than the newest is unavailable for new pins.
 */
export function validateGovernance(raw: unknown, pin: (id: string) => ProfileSelection, now = new Date(), revision = 1): { governance: Governance } | { error: string } {
  const r = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : undefined;
  if (!r) return { error: "Governed run: no configuration" };
  // council is pinned by Board.govern (src/council.ts pinCouncil); here it is only allowed.
  for (const k of Object.keys(r)) if (!["limits", "allowed", "defaultChild", "council"].includes(k)) return { error: `Governed run: unknown field ${k}` };
  const l = r.limits as Record<string, unknown> | undefined;
  // No default for any limit (O2 is undecided): a missing one is a choice still to make, never a number filled in here.
  if (!l || typeof l !== "object") return { error: "Governed run: choose the limits (active executions, direct children, depth); there are no defaults" };
  for (const k of Object.keys(l)) if (!["active", "directChildren", "depth"].includes(k)) return { error: `Governed run: unknown limit ${k}` };
  if (!posInt(l.active, 1, 32)) return { error: "Governed run: active executions must be a whole number from 1 to 32 (it counts the root, coordinators, workers and judges)" };
  if (!posInt(l.directChildren, 1, 32) || (l.directChildren as number) > (l.active as number)) return { error: "Governed run: direct children must be a whole number from 1 to the active limit" };
  if (!posInt(l.depth, 1, 8)) return { error: "Governed run: depth must be a whole number from 1 to 8" };
  if (!Array.isArray(r.allowed) || !r.allowed.length || r.allowed.length > 20 || !r.allowed.every((x) => typeof x === "string" && x.length <= 300) || new Set(r.allowed).size !== r.allowed.length)
    return { error: "Governed run: choose at least one profile children may use (Provider defaults counts only when chosen)" };
  const profiles: Record<string, ProfileSelection> = {}, allowed: string[] = [];
  for (const want of r.allowed as string[]) {
    if (want === PROVIDER_DEFAULTS) { profiles[want] = { mode: "provider-defaults" }; allowed.push(want); continue; }
    const [id, rev] = want.split("@");
    let sel: ProfileSelection;
    try { sel = pin(id); } catch (e) { return { error: `Governed run: ${e instanceof Error ? e.message : String(e)}` }; }
    if (sel.mode !== "strict") return { error: `Governed run: ${want} is not a profile` };
    if (rev !== undefined && Number(rev) !== sel.snapshot.revision) return { error: `Governed run: ${want} is unavailable; ${id} is at revision ${sel.snapshot.revision}` };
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
  return { governance: { v: 1, revision, at: now.toISOString(), setBy: "user-selection", limits: { active: l.active as number, directChildren: l.directChildren as number, depth: l.depth as number },
    profiles, delegation: { allowed, ...(defaultChild ? { defaultChild } : {}), depth: l.depth as number }, leases: [], seq: 0 } };
}

/** The governed run a card belongs to: its own root, its `governedBy` marker, or the first governed card up its opener and parent chain. */
export const governedRootOf = (task: Task, tasks: Task[]) => governedRootIn(taskIndex(tasks), tasks, task);
function governedRootIn(g: TaskGraph, tasks: Task[], task: Task): { id: string; root?: Task } | undefined {
  const seen = new Set<string>();
  for (let t: Task | undefined = task, i = 0; t && i < 25 && !seen.has(t.id); i++) {
    seen.add(t.id);
    if (t.governed) return { id: t.id, root: t };
    if (t.governedBy) {
      const id = t.governedBy, first = g.byId.get(id);
      return { id, root: first?.governed ? first : tasks.find((x) => x.id === id && !!x.governed) };
    }
    const up: string | undefined = t.openedBy ?? t.parentId;
    t = up ? g.byId.get(up) : undefined;
  }
  return undefined;
}
/** Edges from the governed root down to the card (opener, else parent). */
export function governedDepth(task: Task, rootId: string, tasks: Task[]): number {
  const g = taskIndex(tasks);
  let d = 0;
  for (let t: Task | undefined = task; t && t.id !== rootId && d < 25; d++) { const up: string | undefined = t.openedBy ?? t.parentId; t = up ? g.byId.get(up) : undefined; }
  return d;
}
/** What the card may delegate: the root's allowance, a coordinator's narrowed one, nothing for a worker. */
export const allowanceOf = (t: Task): Delegation | undefined => t.governed ? t.governed.delegation : t.delegation;

/** The child's profile: the named ref, else the allowance's default; refused outside the allowance or when nothing is pinned for it. */
export function childProfile(allowance: Delegation | undefined, g: Governance, requested?: string | null): { ref: string; selection: ProfileSelection } | { error: string } {
  if (!allowance) return { error: "Governed run: this card has no delegation allowance (a worker opens no cards)" };
  const ref = requested ? allowance.allowed.find((a) => a === requested || a.split("@")[0] === requested) ?? requested : allowance.defaultChild;
  if (!ref) return { error: `Governed run: choice required. There is no default child profile; name one with --profile (${allowance.allowed.join(", ")})` };
  if (!allowance.allowed.includes(ref)) return { error: `Governed run: profile ${ref} is not in this card's delegation allowance (${allowance.allowed.join(", ")})` };
  const selection = g.profiles[ref];
  if (!selection) return { error: `Governed run: profile ${ref} is not pinned in the run's approved configuration` };
  if (selection.mode === "strict") { const why = snapshotProblem(selection); if (why) return { error: `Governed run: profile ${ref} is unavailable (${why})` }; }
  return { ref, selection };
}
/** A coordinator child's allowance: a subset of the parent's refs, a default among them, and fewer edges. Undefined for a worker. */
export function narrowDelegation(parent: Delegation | undefined, req: Partial<Delegation> | undefined, mayOpen: boolean): { delegation?: Delegation } | { error: string } {
  if (!mayOpen) return req ? { error: "delegate needs --may-open: a worker opens no cards" } : {};
  if (!parent) return { error: "Governed run: this card has no delegation allowance" };
  if (parent.depth < 2) return { error: `Governed run: depth. A coordinator here could not open cards (this card has ${parent.depth} edge${parent.depth === 1 ? "" : "s"} of delegation left)` };
  const allowed = req?.allowed ?? parent.allowed;
  const outside = allowed.filter((a) => !parent.allowed.includes(a));
  if (outside.length) return { error: `Governed run: delegate ${outside.join(", ")} is outside this card's allowance (${parent.allowed.join(", ")}); a descendant never gets more than its parent` };
  if (!allowed.length) return { error: "Governed run: a coordinator needs at least one profile to delegate" };
  if (req?.defaultChild !== undefined && !allowed.includes(req.defaultChild)) return { error: `Governed run: default child ${req.defaultChild} is not among the delegated profiles` };
  const depth = req?.depth ?? parent.depth - 1;
  if (!Number.isInteger(depth) || depth < 1 || depth > parent.depth - 1) return { error: `Governed run: delegate depth must be from 1 to ${parent.depth - 1}` };
  const defaultChild = req?.defaultChild ?? (parent.defaultChild && allowed.includes(parent.defaultChild) ? parent.defaultChild : undefined);
  return { delegation: { allowed: [...allowed], ...(defaultChild ? { defaultChild } : {}), depth } };
}

/** The first governed card in this card's run below it (openedBy chain: the cards its Finish merges), or undefined. A manual subtask is not merged by its parent. */
export function governedBelow(task: Task, tasks: Task[]): Task | undefined {
  const g = taskIndex(tasks);
  const under = (t: Task) => { for (let x: Task | undefined = t, i = 0; x && i < 25; i++) { const up: string | undefined = x.openedBy; if (up === task.id) return true; x = up ? g.byId.get(up) : undefined; } return false; };
  return tasks.find((t) => t.id !== task.id && (t.governed || t.governedBy) && under(t));
}
/**
 * Why a route that is not an explicit authorization (periodic delivery, self-finish, finish self, plan merges and archival, a root's Merge)
 * is refused for this card, or undefined for a legacy card. Phase 4: a governed run reaches the target only through the user's Finish on its
 * root after Board.readiness passes; a child reaches its run branch only through integrate (board.js integrate, or the user's Merge).
 */
export function targetEffectRefusal(task: Task, tasks: Task[], what: string): string | undefined {
  const g = governedRootIn(taskIndex(tasks), tasks, task);
  if (!g) {
    // A legacy card that holds governed cards below it (moved there by any route) would carry their work to the target with its own.
    const held = governedBelow(task, tasks);
    return held ? `${what} is blocked: governed card ${held.id} (run ${held.governedBy ?? held.id}) sits under card ${task.id}; a governed card's work reaches the target only through its own run's readiness check.` : undefined;
  }
  return `${what} is blocked: card ${task.id} belongs to governed run ${g.id}, and ${what.toLowerCase()} is not an explicit authorization. A governed run reaches the target only through the user's Finish on its root after the readiness check (push is a separate choice there); a child reaches its run branch only through integrate (board.js integrate, or the user's Merge).`;
}

export interface LeaseView { live: (t: Task) => boolean; starting: (t: Task) => boolean; now: number; graceMs?: number }
/** A lease ends only when its session is known to have ended: no live process, no launch under way, not Running. A reservation that never came up ends after a launch error, a cancel or the grace time. */
export function releasable(l: Lease, t: Task | undefined, v: LeaseView): boolean {
  if (!t) return true;
  if (v.live(t) || t.status === "running") return false;
  if (l.state === "active") return true;
  // A reservation whose run already came and settled (its column changed after the reservation) ended, even between two looks;
  // so did one whose launch failed or whose card was cancelled. Otherwise a launch still on its way keeps it; else the grace time.
  const settledSince = ["review", "needs-input", "done"].includes(t.status) && (Date.parse(t.statusAt ?? "") || 0) > (Date.parse(l.at) || 0);
  if (settledSince || t.launchError || t.cancelled) return true;
  return !v.starting(t) && v.now - (Date.parse(l.at) || 0) > (v.graceMs ?? 120_000);
}
/** Leases after a look at the board: which stay (a reservation seen live becomes active) and which end. */
export function reconcileLeases(g: Governance, tasks: Task[], v: LeaseView): { leases: Lease[]; released: Lease[]; changed: boolean } {
  const leases: Lease[] = [], released: Lease[] = [];
  let changed = false;
  const byId = taskIndex(tasks).byId;
  for (const l of g.leases) {
    const t = byId.get(l.card);
    if (releasable(l, t, v)) { released.push(l); changed = true; continue; }
    if (l.state === "reserved" && t && (v.live(t) || t.status === "running")) { leases.push({ ...l, state: "active" }); changed = true; } else leases.push(l);
  }
  return { leases, released, changed };
}

/** A card that wants a lease now: a parent continuation (notices waiting), a judge with work, or a ready card to start. */
export interface Waiter { task: Task; kind: "continuation" | "judge" | "start" }
const KIND_RANK = { continuation: 0, judge: 1, start: 2 } as const;
const KIND_TEXT = { continuation: "parent continuation", judge: "judge", start: "ready card" } as const;
const opener = (t: Task, rootId: string) => t.id === rootId ? undefined : t.openedBy ?? t.parentId;
export const waiterKind = (t: Task): Waiter["kind"] => t.role === "judge" || t.council ? "judge" : (t.governed || t.delegation) && t.sessionId ? "continuation" : "start";
/** Active leases per opener group (opener of each lease's card; cards no longer on the board count in no group). */
function leaseGroups(g: Governance, tasks: Task[], rootId: string): Map<string | undefined, number> {
  const byId = taskIndex(tasks).byId, counts = new Map<string | undefined, number>();
  for (const l of g.leases) { const x = byId.get(l.card); if (x) { const p = opener(x, rootId); counts.set(p, (counts.get(p) ?? 0) + 1); } }
  return counts;
}
/** Admission order: parent continuations, then judges, then new work; within a class the group with fewest active leases first (round robin), then the oldest wait (aging). */
export function admissionOrder(waiting: Waiter[], g: Governance, tasks: Task[], rootId: string): Waiter[] {
  const counts = leaseGroups(g, tasks, rootId), groupActive = (p: string | undefined) => counts.get(p) ?? 0;
  const since = (t: Task) => Date.parse(t.statusAt ?? t.createdAt) || 0;
  return [...waiting].sort((a, b) => KIND_RANK[a.kind] - KIND_RANK[b.kind] || groupActive(opener(a.task, rootId)) - groupActive(opener(b.task, rootId)) || since(a.task) - since(b.task) || a.task.id.localeCompare(b.task.id));
}
/**
 * Why the card may not take an execution lease now, or undefined. A card holding one keeps it (a duplicate launch shares it). Otherwise
 * the run's active limit, its opener's direct-children limit, and the slots reserved for waiters ahead of it in admission order.
 */
export function admission(card: Task, root: Task, tasks: Task[], waiting: Waiter[]): string | undefined {
  const g = root.governed!;
  const held = new Set(g.leases.map((l) => l.card)), holds = (id: string) => held.has(id);
  if (holds(card.id)) return undefined;
  const limit = g.limits.active, used = g.leases.length;
  if (used >= limit) return `Waiting for an execution lease: ${used} of ${limit} active in governed run ${root.id}`;
  const counts = leaseGroups(g, tasks, root.id), groupActive = (p: string) => counts.get(p) ?? 0;
  const fits = (t: Task) => { const p = opener(t, root.id); return !p || groupActive(p) < g.limits.directChildren; };
  if (!fits(card)) return `Waiting for an execution lease: card ${opener(card, root.id)} already has ${g.limits.directChildren} direct children active`;
  const all = waiting.some((w) => w.task.id === card.id) ? waiting : [...waiting, { task: card, kind: waiterKind(card) }];
  const ahead = admissionOrder(all.filter((w) => fits(w.task) && !holds(w.task.id)), g, tasks, root.id).slice(0, limit - used);
  if (ahead.some((w) => w.task.id === card.id)) return undefined;
  return `Waiting for an execution lease: the free ${limit - used === 1 ? "slot is" : "slots are"} reserved for ${ahead.map((w) => `${w.task.id} (${KIND_TEXT[w.kind]})`).join(", ")}`;
}
/** Every lease held by a session that is not working while ready cards wait: nobody can progress until a holder ends its session. */
export function deadlock(root: Task, tasks: Task[], waiting: Waiter[]): string | undefined {
  const g = root.governed!;
  if (g.leases.length < g.limits.active || !waiting.length) return undefined;
  const byId = taskIndex(tasks).byId, holders = g.leases.map((l) => byId.get(l.card));
  if (holders.some((t) => !t || t.status === "running" || (t.status === "queued" && !t.sessionId))) return undefined; // working, or still launching
  return `Capacity deadlock in governed run ${root.id}: all ${g.limits.active} execution leases are held by sessions that are not working (${holders.map((t) => `${t!.id} ${t!.status}`).join(", ")}) while ${waiting.length} ready card${waiting.length === 1 ? "" : "s"} wait (${waiting.map((w) => w.task.id).join(", ")}). A lease is released only when its session has ended: finish that turn or stop one of the holders.`;
}

/** Governed runs never count a missing or failed dependency as accepted (the legacy queue skips a deleted one). */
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
/** A cycle in Start after links among these cards (and an optional new card's), as ids in order, or undefined. */
export function dependencyCycle(tasks: Task[], extra?: { id: string; dependsOn: string[] }): string[] | undefined {
  const edges = new Map(tasks.map((t) => [t.id, t.dependsOn ?? []]));
  if (extra) edges.set(extra.id, extra.dependsOn);
  const state = new Map<string, 1 | 2>(), stack: string[] = [];
  const visit = (id: string): string[] | undefined => {
    if (state.get(id) === 2) return undefined;
    if (state.get(id) === 1) return [...stack.slice(stack.indexOf(id)), id];
    state.set(id, 1); stack.push(id);
    for (const d of edges.get(id) ?? []) if (edges.has(d)) { const c = visit(d); if (c) return c; }
    stack.pop(); state.set(id, 2);
    return undefined;
  };
  for (const id of edges.keys()) { const c = visit(id); if (c) return c; }
  return undefined;
}
const normPath = (p: string) => p.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
export const pathsMeet = (a: string, b: string) => { const x = normPath(a), y = normPath(b); return x === y || x.startsWith(y + "/") || y.startsWith(x + "/"); };
/** Open assignments whose declared ownership or submitted files meet: a coordination signal, not proof of a conflict. */
export function overlaps(cards: Task[]): { a: string; b: string; paths: string[] }[] {
  const open = cards.filter((t) => t.status !== "done" && !t.cancelled && !t.discarded).map((t) => ({ id: t.id, paths: [...(t.assignment?.owns ?? []), ...(t.submission?.files ?? [])] })).filter((x) => x.paths.length);
  const out: { a: string; b: string; paths: string[] }[] = [];
  for (let i = 0; i < open.length; i++) for (let j = i + 1; j < open.length; j++) {
    const paths = [...new Set(open[i].paths.filter((p) => open[j].paths.some((q) => pathsMeet(p, q))).map(normPath))];
    if (paths.length) out.push({ a: open[i].id, b: open[j].id, paths: paths.slice(0, 10) });
  }
  return out;
}
/** A stable digest of an assignment payload, for idempotent add (same key, same payload: the same card; another payload: refused). */
export const payloadHash = (x: unknown): string => crypto.createHash("sha256").update(JSON.stringify(x) ?? "undefined").digest("hex");

/** The compact, authoritative brief: derived from the root's prompt and the user's governed configuration. Not editable. */
export function governedBrief(root: Task): Record<string, unknown> {
  const g = root.governed!;
  return { root: root.id, title: root.title, outcome: root.prompt.slice(0, 600),
    decisions: [`Governed configuration selected by the user at ${g.at} (revision ${g.revision})`],
    allowances: { limits: g.limits, allowed: g.delegation.allowed, defaultChild: g.delegation.defaultChild ?? null, rootProfile: profileRef(root.profile) ?? PROVIDER_DEFAULTS },
    targetEffects: "the user's Finish on the root after the readiness check (board.js readiness self); push only when he chooses it; children integrate into their opener's branch",
    council: g.council ? { name: g.council.snapshot.name, ref: `${g.council.snapshot.id}@${g.council.snapshot.revision}`, checkpoints: g.council.snapshot.checkpoints, rounds: g.council.snapshot.limits.rounds,
      how: "board.js council convene <checkpoint> once the candidate is clean and its checks passed; then board.js council reconcile <checkpoint> --file F.json for every material finding. Finish needs each checkpoint passed for the current candidate." } : "not configured" };
}

export interface OverviewView { waitOf: (t: Task) => string | undefined; live: (t: Task) => boolean; current: (t: Task) => boolean | undefined; waiting: Waiter[]; budget?: Budget; council?: unknown }
/** The project overview from actual state: what runs, waits, is blocked, is ready to integrate, and what needs a decision. Evidence by reference. */
export function governedOverview(root: Task, tasks: Task[], v: OverviewView): Record<string, unknown> {
  const g = root.governed!;
  const graph = taskIndex(tasks);
  const members = tasks.filter((t) => t.id !== root.id && governedRootIn(graph, tasks, t)?.id === root.id);
  const line = (t: Task, extra: Record<string, unknown> = {}) => ({ id: t.id, title: t.title.slice(0, 80), by: opener(t, root.id) ?? null, ...(t.assignment ? { key: t.assignment.key } : {}), profile: profileRef(t.profile) ?? PROVIDER_DEFAULTS, ...extra });
  const groups: Record<string, unknown[]> = { running: [], queued: [], waiting: [], blocked: [], ready: [], completed: [], cancelled: [] };
  const decisions: { id: string; text: string }[] = [];
  for (const t of members) {
    if (t.council) continue; // a council member is a reviewer, listed under council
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
  const dl = deadlock(root, tasks, v.waiting), ov = overlaps(members);
  if (dl) decisions.push({ id: root.id, text: dl });
  for (const o of ov) decisions.push({ id: o.a, text: `overlap with ${o.b} on ${o.paths.join(", ")}: serialize (--after) or name one integration owner` });
  return { protocol: GOVERNED_PROTOCOL, seq: g.seq, root: { id: root.id, status: root.status, live: v.live(root) },
    leases: { active: g.leases.length, limit: g.limits.active, holders: g.leases.map((l) => ({ card: l.card, state: l.state, since: l.at })) },
    ...groups, decisions, council: v.council ?? "not configured", budget: v.budget ? { used: v.budget.used, cap: v.budget.cap, unknown: v.budget.unknown } : "no points budget set",
    evidence: "board.js show <id> (status, checks, recent events); board.js events <id>; checks receipts under .entomatical/checks/<id>/" };
}
