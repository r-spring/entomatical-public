// Plan files (F72): one standard way to hand out work. Pure of VS Code so tests drive every refusal directly.
//
// `vars`, `each`/`as`, the {{var}} placeholders, how an `each` list is split and how its item is named are taken from the parallel
// F72 build on card 3a156f's helper branch (commit 52c573d, src/workflow-file.ts: items, itemName, PLACEHOLDER, the expansion of
// `after` to every card of a repeated step), at the user's choice of 5 November 2026; here they fill the fixed fields instead of
// prompt files.
import * as fs from "fs";
import * as path from "path";
import { spawnSync } from "child_process";
import type { Catalogue } from "./checks";
import { writeFileAtomic } from "./sessions";
import { CODEX_PERMISSIONS, codexThreadPermissions } from "./codex";
import { claudeName } from "./models";
import { executionProblems, validateContract, type Contract, type Execution, type Input, type InputValues } from "./plan-contract";
import { programPath } from "./program";
import { errMsg, readJson } from "./util";

export type Review = "checks" | "model";
export interface PlanStep {
  id: string; title: string; goal: string; source?: string; files?: string[]; avoid?: string[]; checks?: string[]; reply?: string; after?: string[];
  judge?: boolean; noChangeExpected?: boolean; mayOpen?: boolean; each?: string; as?: string;
  account?: string; model?: string; effort?: string; permission?: string; contract?: Contract;
}
export interface PlanFile {
  v: 1 | 2; name: string; about?: string; review: Review; reviewer?: { account?: string; model?: string; effort?: string; permission?: string }; account?: string;
  model?: string; effort?: string; permission?: string; judge?: string; scribe?: { model?: string; documents: string[]; after: string[] };
  vars?: Record<string, string>; mayOpen?: boolean; deliveryChecks?: string[]; inputs?: Record<string, Input>; reusable?: boolean; execution?: Execution; steps: PlanStep[];
}
export interface PlanCard { key: string; step: PlanStep; after: string[]; item?: string }
export type PlanProvider = "claude" | "codex" | "grok" | "antigravity";

export function standingJudgePermission(provider: PlanProvider, configured?: string) {
  if (provider === "claude") return { permission: "plan", detail: "The standing judge uses Claude plan mode." };
  if (provider === "codex") {
    if (configured !== undefined && !Object.hasOwn(CODEX_PERMISSIONS, configured)) return { permission: null, detail: "The saved Codex permission setting is unrecognized. Its judge launch policy is unknown." };
    const { sandbox, approvalPolicy } = codexThreadPermissions({ permission: configured, role: "judge" });
    return { permission: sandbox, approvalPolicy, detail: `The standing judge uses the Codex ${sandbox} sandbox with approval policy ${approvalPolicy}.` };
  }
  const permission = configured === "ask" || configured === "bypass" ? configured : null;
  const setting = permission === "ask" ? "The board setting is ask. The board selects an advertised approval mode, which may be named plan."
    : permission === "bypass" ? "The board setting is bypass. The board allows an eligible read request once and leaves the provider mode unchanged." : "The judge uses the account’s default provider mode.";
  return { permission, detail: `Standing judge on ${provider === "grok" ? "Grok" : "Antigravity"}. ${setting} The board refuses non-read ACP permission requests it receives.` };
}

export interface PlanProfile { name: string; provider: PlanProvider; models: { id: string; efforts: string[] }[]; permissions: string[]; efforts?: string[]; pending?: boolean }
const ACP = (p: PlanProfile) => p.provider === "grok" || p.provider === "antigravity";
export interface PlanRules { catalogue?: Catalogue; models: string[]; efforts: string[]; permissions: string[]; accounts?: string[]; profiles?: PlanProfile[]; defaultAccount?: string; maxSteps: number; cards?: string[]; runtimeOf?: (model: string) => PlanProvider | undefined }

export function pickAccount<A extends { name: string; provider?: string }>(accounts: A[], name?: string | null, runtime?: string, modelRuntime: () => string | undefined = () => undefined, isLimited?: (account: A) => boolean): A | undefined {
  const antigravity = !runtime && name ? accounts.find((a) => a.name === name.trim() && a.provider === "antigravity") : undefined;
  if (antigravity) return antigravity;
  const explicit = name ? /^(codex|grok|antigravity)(?:\s*[·:]|$)/i.exec(name.trim())?.[1].toLowerCase() : undefined;
  const wanted = runtime ?? explicit ?? modelRuntime();
  const list = accounts.filter((a) => !wanted || (a.provider ?? "claude") === wanted);
  if (!name) return (isLimited ? list.find((a) => !isLimited(a)) : undefined) ?? list[0];
  const text = name.trim(), key = text.toLowerCase(), exact = list.find((a) => a.name === text);
  if (exact) return exact;
  const matches = list.filter((a) => a.name.toLowerCase() === key);
  if (matches.length > 1) throw new Error(`Account ${text} is ambiguous. Choose its exact profile label.`);
  return matches[0] ?? list.find((a) => a.provider === "codex" && (key === "codex" || a.name.replace(/^Codex\s*[·:]\s*/i, "").toLowerCase() === key))
    ?? list.find((a) => a.provider === "antigravity" && (key === "antigravity" || key === "antigravity · shared" || a.name.replace(/^Antigravity\s*[·:]\s*/i, "").toLowerCase() === key))
    ?? (key === "grok" ? list.find((a) => a.provider === key) : undefined);
}

const TOP = ["v", "name", "about", "review", "reviewer", "account", "model", "effort", "permission", "judge", "scribe", "vars", "steps", "inputs", "execution", "reusable", "mayOpen", "deliveryChecks"];
const STEP = ["id", "title", "goal", "source", "files", "avoid", "checks", "reply", "after", "each", "as", "account", "model", "effort", "permission", "judge", "contract", "mayOpen", "noChangeExpected"];
export const CARD_ID = /^[0-9a-f]{6}$/;
const ID = /^[a-z0-9][a-z0-9-]{0,29}$/, VAR = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/, PLACEHOLDER = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g, CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;
export const MAX_EACH = 20, VAR_CAP = 2000, AUTO_FOLLOW_UPS = 2;
export const DEFAULT_REPLY = "the commit id, what changed, and anything left undone";

export const items = (text: string) => text.split(/[;\n]/.test(text) ? /[;\r\n]+/ : /[\s,]+/).map((s) => s.trim()).filter(Boolean);
export const itemName = (each: string, as?: string) => as || (each.length > 1 && each.endsWith("s") ? each.slice(0, -1) : "item");
const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isScribeSafe = (doc: string) => !path.isAbsolute(doc) && !/^[A-Za-z]:/.test(doc) && !doc.includes("\\") && !doc.split("/").some((p) => { const low = p.toLowerCase(); return !p || p === "." || p === ".." || low === ".git" || low === ".entomatical"; });
const TEXTS = ["title", "goal", "source", "reply"] as const, LISTS = ["files", "avoid"] as const;

export function validatePlanFile(raw: unknown, rules: PlanRules, vars: InputValues = {}): { plan: PlanFile; cards: PlanCard[]; judgePermission?: ReturnType<typeof standingJudgePermission> } | { errors: string[] } {
  if (!isObj(vars)) return { errors: ["Run inputs must be an object."] };
  if (!isObj(raw)) return { errors: ["A plan file is one JSON object: { \"v\": 1, \"name\": …, \"review\": …, \"steps\": [ … ] }."] };
  const r = raw, errors: string[] = [];
  const pushIf = (cond: unknown, msg: string) => { if (cond) errors.push(msg); };
  const text = (v: unknown, where: string, cap: number, required: boolean, oneLine = false) => {
    if (v === undefined) return void pushIf(required, `${where} is missing.`);
    if (typeof v !== "string" || (required && !v.trim())) return void errors.push(`${where} must be text${required ? " and not empty" : ""}.`);
    pushIf(v.length > cap, `${where} is longer than ${cap} characters.`);
    pushIf(CONTROL.test(v) || (oneLine && /[\r\n]/.test(v)), `${where} must be ${oneLine ? "one line of " : ""}plain text.`);
  };
  const list = (v: unknown, where: string) => pushIf(v !== undefined && (!Array.isArray(v) || v.length > 20 || !v.every((x) => typeof x === "string" && x.trim() && x.length <= 200 && !CONTROL.test(x) && !/[\r\n]/.test(x))), `${where} must be a list of up to 20 names or paths, each one line.`);
  const choice = (v: unknown, where: string, allowed: string[]) => pushIf(v !== undefined && (typeof v !== "string" || !allowed.includes(v)), `${where} must be one of ${allowed.join(", ")}.`);
  const account = (v: unknown, where: string) => {
    if (v === undefined) return;
    text(v, where, 200, true, true);
    pushIf(typeof v === "string" && rules.accounts && !rules.profiles && !rules.accounts.some((a) => a.toLowerCase() === v.toLowerCase()), `${where} ${v} is not a signed-in account.`);
  };
  const checkChoices = (prefix: string, obj: Record<string, unknown>, keys: ("model" | "effort" | "permission")[]) => {
    if (rules.profiles) return;
    for (const k of keys) choice(obj[k], `${prefix}${k}"`, k === "model" ? rules.models : k === "effort" ? rules.efforts : rules.permissions);
  };
  for (const k of Object.keys(r)) pushIf(!TOP.includes(k), `Unknown field "${k}" at the top. Allowed: ${TOP.join(", ")}.`);
  if (r.deliveryChecks !== undefined) {
    list(r.deliveryChecks, '"deliveryChecks"');
    pushIf(r.v !== 2 && r.review !== "model", '"deliveryChecks" requires a governed v2 plan or a v1 model-reviewed plan.');
    if (!Array.isArray(r.deliveryChecks) || !r.deliveryChecks.length) errors.push('"deliveryChecks" must name at least one check.');
    else for (const name of r.deliveryChecks) pushIf(typeof name === "string" && (!rules.catalogue || !own(rules.catalogue, name)), `Delivery check "${name}" is not in workflows/checks.json.`);
  }
  pushIf(r.mayOpen !== undefined && typeof r.mayOpen !== "boolean", '"mayOpen" must be true or false.');
  pushIf(r.mayOpen === true && (r.v !== 1 || r.review !== "model"), 'Root delegation ("mayOpen": true) requires a v1 model-reviewed plan.');
  pushIf(r.v !== 1 && r.v !== 2, `"v" must be 1 or 2.`);
  pushIf(r.v === 1 && ["inputs", "execution", "reusable"].some((k) => r[k] !== undefined), "inputs, execution and reusable require v: 2.");
  if (r.v === 2) {
    pushIf(typeof r.reusable !== "boolean", "v2 requires an explicit reusable boolean.");
    pushIf(r.vars !== undefined, "v2 uses typed inputs instead of vars.");
    pushIf(r.judge !== undefined || r.scribe !== undefined, "v2 uses governed review and owner result receipts; legacy standing roles require v1.");
    if (!isObj(r.execution)) errors.push("v2 requires execution limits and explicitly allowed child profiles.");
    else errors.push(...executionProblems(r.execution));
    pushIf(r.permission === undefined, "v2 requires explicit worker permission.");
    pushIf(r.review === "model" && !(r.reviewer as { permission?: unknown })?.permission, "v2 requires explicit reviewer.permission.");
  }
  text(r.name, `"name"`, 60, true, true); text(r.about, `"about"`, 300, false, true);
  pushIf(r.review !== "checks" && r.review !== "model", `"review" must be "checks" (the board accepts a step when its checks pass) or "model" (a reviewer model also reads its changes).`);
  if (!rules.profiles) choice(r.judge, `"judge"`, rules.models);
  if (r.scribe !== undefined) {
    if (!isObj(r.scribe)) errors.push(`"scribe" must be { "model": …, "documents": [ … ], "after": [ … ] }.`);
    else {
      const s = r.scribe;
      for (const k of Object.keys(s)) pushIf(!["model", "documents", "after"].includes(k), `Unknown field "${k}" in "scribe".`);
      if (!rules.profiles) choice(s.model, `"scribe.model"`, rules.models);
      list(s.documents, `"scribe.documents"`); list(s.after, `"scribe.after"`);
      if (!Array.isArray(s.documents) || !s.documents.length) errors.push(`"scribe.documents" must name at least one document.`);
      else for (const doc of s.documents) pushIf(typeof doc === "string" && !isScribeSafe(doc), `Scribe document "${doc}" must be a safe repository-relative path.`);
      pushIf(!Array.isArray(s.after) || !s.after.length, `"scribe.after" must name at least one milestone step.`);
    }
  }
  if (r.reviewer !== undefined) {
    pushIf(r.review !== "model", `"reviewer" is only for "review": "model".`);
    if (!isObj(r.reviewer)) errors.push(`"reviewer" must be { "model": …, "effort": … }.`);
    else {
      for (const k of Object.keys(r.reviewer)) pushIf(!["account", "model", "effort", "permission"].includes(k), `Unknown field "${k}" in "reviewer". Allowed: account, model, effort, permission.`);
      checkChoices(`"reviewer.`, r.reviewer, ["model", "effort", "permission"]);
      account(r.reviewer.account, `"reviewer.account"`);
    }
  }
  account(r.account, `"account"`); checkChoices(`"`, r, ["model", "effort", "permission"]);
  const values: InputValues = Object.create(null);
  if (r.vars !== undefined) {
    if (!isObj(r.vars)) errors.push(`"vars" must be an object of texts, for example { "features": "F14 F23" }.`);
    else for (const [k, v] of Object.entries(r.vars)) {
      if (!VAR.test(k)) errors.push(`Variable "${k}" must be a name of letters, digits and _.`);
      else if (typeof v !== "string" || v.length > VAR_CAP || CONTROL.test(v.replace(/\r?\n/g, ""))) errors.push(`Variable "${k}" must be text of up to ${VAR_CAP} characters.`);
      else values[k] = v;
    }
  }
  if (r.v === 2 && r.inputs !== undefined) {
    if (!isObj(r.inputs)) errors.push("inputs must be an object of typed input definitions.");
    else for (const [k, def] of Object.entries(r.inputs as Record<string, Input>)) {
      if (!VAR.test(k) || !isObj(def) || Object.keys(def).some((f) => !["type", "required", "default"].includes(f)) || !["text", "list"].includes(def.type) || typeof def.required !== "boolean") { errors.push(`Invalid input definition ${k}.`); continue; }
      const value = own(vars, k) ? vars[k] : def.default !== undefined ? def.default : (def.type === "list" ? [] : "");
      const valid = (s: unknown) => typeof s === "string" && s.length <= VAR_CAP && !CONTROL.test(s);
      const validValue = (v: unknown) => def.type === "text" ? valid(v) : Array.isArray(v) && v.length <= MAX_EACH && v.every((s) => valid(s) && s.trim());
      if ((def.default !== undefined && !validValue(def.default)) || !validValue(value)) errors.push(`Input ${k} must be ${def.type === "list" ? "an array of up to 20 nonblank texts" : "text"}.`);
      else if (def.required && (typeof value === "string" ? !value.trim() : !value.length)) errors.push(`Required input ${k} is empty.`);
      else values[k] = value;
    }
  }
  for (const [k, v] of Object.entries(vars)) {
    if (r.v === 2 && isObj(r.inputs) && own(r.inputs, k)) continue;
    if (!own(values, k)) errors.push(`The plan has no variable "${k}".`);
    else if (typeof v !== "string" || v.length > VAR_CAP || CONTROL.test(v)) errors.push(`Variable "${k}" must be text of up to ${VAR_CAP} characters.`);
    else values[k] = v;
  }
  if (!Array.isArray(r.steps) || !r.steps.length) return { errors: [...errors, `"steps" must be a list of at least one step.`] };
  const ids = new Set<string>();
  for (const [i, s] of r.steps.entries()) {
    const label = `Step ${i + 1}`;
    if (!isObj(s)) { errors.push(`${label} must be an object.`); continue; }
    const where = typeof s.id === "string" && s.id ? `Step "${s.id}"` : label;
    if (r.v === 2) errors.push(...validateContract(s.contract, where));
    else pushIf(s.contract !== undefined, `${where}: contract requires v: 2.`);
    for (const k of Object.keys(s)) pushIf(!STEP.includes(k), `Unknown field "${k}" in ${where}. Allowed: ${STEP.join(", ")}.`);
    if (typeof s.id !== "string" || !ID.test(s.id)) errors.push(`${where}: "id" must be lowercase letters, digits and -, up to 30 characters.`);
    else if (ids.has(s.id)) errors.push(`${where}: the id is used twice.`);
    else ids.add(s.id);
    text(s.title, `${where} "title"`, 80, true, true); text(s.goal, `${where} "goal"`, 4000, true); text(s.source, `${where} "source"`, 300, false, true);
    account(s.account, `${where} "account"`); list(s.files, `${where} "files"`); list(s.avoid, `${where} "avoid"`); list(s.checks, `${where} "checks"`);
    pushIf(s.judge !== undefined && typeof s.judge !== "boolean", `${where} "judge" must be true or false.`);
    pushIf(s.judge === true && typeof r.judge !== "string", `${where} requests a judge, but the plan has no judge model.`);
    pushIf(s.mayOpen !== undefined && typeof s.mayOpen !== "boolean", `${where} "mayOpen" must be true or false.`);
    pushIf(s.noChangeExpected !== undefined && (typeof s.noChangeExpected !== "boolean" || r.v !== 1 || r.review !== "checks"), `${where}: noChangeExpected must be a boolean on a version 1 checks-reviewed step.`);
    pushIf(r.v === 2 && s.mayOpen === true, `${where} "mayOpen": true is only supported in v1. Remove it and list each governed assignment as its own step.`);
    text(s.reply, `${where} "reply"`, 500, false); checkChoices(`${where} "`, s, ["model", "effort", "permission"]);
    pushIf(s.each !== undefined && (typeof s.each !== "string" || !own(values, s.each)), `${where}: "each" must name one of the plan's variables${Object.keys(values).length ? ` (${Object.keys(values).join(", ")})` : ""}.`);
    pushIf(s.as !== undefined && (typeof s.as !== "string" || !VAR.test(s.as)), `${where}: "as" must be a variable name.`);
    pushIf(s.as !== undefined && s.each === undefined, `${where}: "as" needs "each".`);
    const known = new Set([...Object.keys(values), ...(typeof s.each === "string" ? [itemName(s.each, typeof s.as === "string" ? s.as : undefined), "item"] : [])]);
    const used = [...TEXTS.map((k) => s[k]), ...LISTS.flatMap((k) => (Array.isArray(s[k]) ? s[k] as unknown[] : []))].filter((x): x is string => typeof x === "string");
    for (const name of new Set(used.flatMap((t) => [...t.matchAll(PLACEHOLDER)].map((m) => m[1])))) pushIf(!known.has(name), `${where}: unknown variable {{${name}}}.`);
    const checks = Array.isArray(s.checks) ? s.checks.filter((c): c is string => typeof c === "string") : [];
    pushIf(s.judge === true && !checks.length, `${where}: a judged step must name at least one acceptance check.`);
    pushIf(r.review === "checks" && !checks.length, `${where} names no checks. With "review": "checks" the board accepts a step only when its checks pass, so every step needs one from workflows/checks.json.`);
    if (checks.length && !rules.catalogue) errors.push(`${where} names checks, but this repository has no workflows/checks.json to look them up in.`);
    else for (const c of checks) pushIf(rules.catalogue && !own(rules.catalogue, c), `${where}: check "${c}" is not in workflows/checks.json (it has ${Object.keys(rules.catalogue ?? {}).join(", ") || "none"}).`);
  }
  let judgeProvider: PlanProvider | undefined;
  if (rules.profiles) {
    const profile = (name: unknown, where: string, model?: unknown): PlanProfile | undefined => {
      if (name !== undefined) text(name, where, 200, true, true);
      const requested = typeof name === "string" ? name : typeof r.account === "string" ? r.account : rules.defaultAccount;
      if (!requested) { errors.push(`${where}: choose a signed-in Claude, Codex, Grok or Antigravity account.`); return; }
      let found: PlanProfile | undefined;
      try { found = pickAccount(rules.profiles!, requested, undefined, () => typeof model === "string" && model.trim() ? rules.runtimeOf?.(model.trim()) : undefined); } catch {}
      pushIf(!found, `${where} ${requested} is not an available, unambiguous signed-in account (Claude, Codex, Grok or Antigravity).`);
      return found;
    };
    const settings = (p: PlanProfile | undefined, where: string, model: unknown, effort: unknown, permission: unknown) => {
      if (!p) return;
      const queued = (v: unknown) => !!p.pending && ACP(p) && typeof v === "string" && !!v.trim() && v.length <= 200 && !CONTROL.test(v);
      if (p.provider === "claude" && typeof model === "string") model = claudeName(model);
      pushIf(model !== undefined && !queued(model) && (typeof model !== "string" || !p.models.some((m) => m.id === model)), `${where} "model" must be one of ${p.models.map((m) => m.id).join(", ") || "the models advertised for this account"}.`);
      if (effort !== undefined && !queued(effort)) {
        const offered = typeof model === "string" ? p.models.find((m) => m.id === model)?.efforts : p.provider === "claude" ? rules.efforts : p.efforts;
        if (!offered && p.provider === "codex" && model === undefined) errors.push(`${where}: choose a Codex model when specifying effort.`);
        else pushIf(typeof effort !== "string" || !offered?.includes(effort), `${where} "effort" is not available for the selected model.`);
      }
      pushIf(permission !== undefined && (typeof permission !== "string" || !p.permissions.includes(permission)), `${where} "permission" must be one of ${p.permissions.join(", ")}.`);
    };
    const base = profile(r.account, `"account"`, r.model);
    for (const st of r.steps) {
      if (!isObj(st)) continue;
      const where = `Step "${typeof st.id === "string" ? st.id : "?"}"`, m = st.model === undefined ? r.model : st.model;
      settings(st.account === undefined && st.model === undefined ? base : profile(st.account, `${where} "account"`, m), where, m, st.effort === undefined ? r.effort : st.effort, st.permission === undefined ? r.permission : st.permission);
    }
    const reviewer = isObj(r.reviewer) ? r.reviewer : undefined;
    if (r.review === "model") settings(reviewer?.account === undefined && reviewer?.model === undefined ? base : profile(reviewer?.account, `"reviewer.account"`, reviewer?.model), `"reviewer"`, reviewer?.model, reviewer?.effort, reviewer?.permission);
    if (r.judge !== undefined) { const judge = profile(r.account, `"judge"`, r.judge); judgeProvider = judge?.provider; settings(judge, `"judge"`, r.judge, undefined, r.permission); }
    if (isObj(r.scribe)) settings(profile(r.account, `"scribe"`, r.scribe.model), `"scribe"`, r.scribe.model, undefined, r.permission);
  }
  const steps = r.steps.filter(isObj);
  if (isObj(r.scribe) && Array.isArray(r.scribe.after)) for (const id of r.scribe.after) pushIf(typeof id === "string" && !ids.has(id), `Scribe waits for unknown step "${id}".`);
  for (const st of steps) {
    if (st.after === undefined) continue;
    if (!Array.isArray(st.after) || !st.after.every((x) => typeof x === "string")) { errors.push(`Step "${st.id}" "after" must be a list of step ids.`); continue; }
    for (const d of st.after as string[]) {
      if (d === st.id) errors.push(`Step "${st.id}" waits for itself.`);
      else pushIf(!ids.has(d) && !(CARD_ID.test(d) && rules.cards?.includes(d)), `Step "${st.id}" waits for "${d}", which is neither a step of this plan nor a card on the board.`);
    }
  }
  const state = new Map<string, number>();
  const after = (id: string) => { const deps = steps.find((s) => s.id === id)?.after; return Array.isArray(deps) ? deps.filter((d): d is string => typeof d === "string" && ids.has(d) && d !== id) : []; };
  const visit = (id: string, trail: string[]): void => {
    if (state.get(id) === 2) return;
    if (state.get(id) === 1) return void errors.push(`Steps wait for each other in a circle: ${[...trail, id].join(" → ")}.`);
    state.set(id, 1); for (const d of after(id)) visit(d, [...trail, id]); state.set(id, 2);
  };
  for (const id of ids) visit(id, []);
  if (errors.length) return { errors };
  const plan: PlanFile = { ...(raw as unknown as PlanFile), ...(r.v === 1 && Object.keys(values).length ? { vars: { ...values } as Record<string, string> } : {}),
    ...(r.v === 2 && r.inputs ? { inputs: Object.fromEntries(Object.entries(r.inputs as Record<string, Input>).map(([k, d]) => [k, { ...d, default: values[k] }])) } : {}) };
  const cards: PlanCard[] = [], keysOf = new Map<string, string[]>();
  for (const s of plan.steps) {
    const value = s.each ? values[s.each] : undefined;
    const entries = s.each ? Array.isArray(value) ? value : items(value as string) : [undefined];
    if (s.each && !entries.length) { errors.push(`Step "${s.id}": its each list "${s.each}" is empty.`); continue; }
    if (entries.length > MAX_EACH) { errors.push(`Step "${s.id}": its each list "${s.each}" has ${entries.length} items; at most ${MAX_EACH}.`); continue; }
    const name = s.each ? itemName(s.each, s.as) : "", keys: string[] = [];
    entries.forEach((item, i) => {
      const v = item === undefined ? values : { ...values, [name]: item, item };
      const sub = (t: string) => t.replace(PLACEHOLDER, (m, n: string) => Array.isArray(v[n]) ? (errors.push(`Step "${s.id}": list input {{${n}}} can only be used through each.`), m) : own(v, n) ? v[n] as string : m);
      const step: PlanStep = { ...s, title: sub(s.title).trim(), goal: sub(s.goal), ...(s.source ? { source: sub(s.source) } : {}), ...(s.reply ? { reply: sub(s.reply) } : {}),
        ...(s.files ? { files: s.files.map(sub) } : {}), ...(s.avoid ? { avoid: s.avoid.map(sub) } : {}) };
      pushIf(step.title.length > 120, `Step "${s.id}": the title is longer than 120 characters once its variables are filled in.`);
      text(step.title, `Expanded step "${s.id}" title`, 120, true, true); text(step.goal, `Expanded step "${s.id}" goal`, 4000, true);
      text(step.source, `Expanded step "${s.id}" source`, 300, false, true); text(step.reply, `Expanded step "${s.id}" reply`, 500, false);
      list(step.files, `Expanded step "${s.id}" files`); list(step.avoid, `Expanded step "${s.id}" avoid`);
      const key = item === undefined ? s.id : `${s.id}[${i + 1}]`;
      cards.push({ key, step, after: [], ...(item === undefined ? {} : { item }) }); keys.push(key);
    });
    keysOf.set(s.id, keys);
  }
  for (const c of cards) c.after = (c.step.after ?? []).flatMap((a) => keysOf.get(a) ?? [a]);
  const total = cards.length + Number(!!plan.judge) + Number(!!plan.scribe);
  pushIf(total > rules.maxSteps, `This plan makes ${total} cards${total !== cards.length ? ` (${cards.length} steps and ${total - cards.length} standing roles)` : ""}; a run may have at most ${rules.maxSteps} (entomatical.orchestrator.caps total).`);
  return errors.length ? { errors } : { plan, cards, ...(judgeProvider ? { judgePermission: standingJudgePermission(judgeProvider, plan.permission ?? "bypass") } : {}) };
}

export const finalCheckNames = (plan: PlanFile, cards: PlanCard[]): string[] =>
  plan.deliveryChecks ?? (plan.v === 2 ? [...new Set(cards.flatMap(c => c.step.checks ?? []))] : []);

export function finalCheckRule(plan: PlanFile, cards: PlanCard[], catalogue: Catalogue | undefined) {
  const names = finalCheckNames(plan, cards);
  if (!names.length || !catalogue || names.some((name) => !catalogue[name])) return undefined;
  return { commands: names.map(name => catalogue[name].run), doneWhen: `Delivery checks pass: ${names.join(", ")}.` };
}

export const stepCommands = (step: PlanStep, catalogue: Catalogue | undefined) => (step.checks ?? []).map((n) => catalogue?.[n]?.run).filter((c): c is string => !!c);

export function stepPrompt(plan: PlanFile, cards: PlanCard[], index: number, planCard: string, catalogue: Catalogue | undefined, inputDirectory?: string): string {
  const { step, after } = cards[index];
  const checks = (step.checks ?? []).map((n) => `${n} (${catalogue?.[n]?.run ?? "?"})`);
  const before = after.flatMap((k) => { const c = cards.find((x) => x.key === k); return c ? [`"${c.step.title}"`] : []; });
  return [
    `Step ${index + 1} of ${cards.length} of plan "${plan.name}" (plan card ${planCard}).${before.length ? ` Your branch starts from the plan's branch, which already holds ${before.join(", ")}.` : ""}`,
    `Goal:\n${step.goal.trim()}${step.source ? `\n\nThe full task is written down: read ${inputDirectory ? path.join(inputDirectory, step.source) : step.source.trim()} before you start, and follow it.` : ""}`,
    [
      `Work in: ${step.files?.length ? step.files.join(", ") : "the files the goal needs"}.`,
      `Do not touch: ${step.avoid?.length ? `${step.avoid.join(", ")}. Also never` : "never"} push, merge into main, or change settings, AGENTS.md or CLAUDE.md.`,
      checks.length ? `When you finish, the board runs these checks in your worktree: ${checks.join(", ")}. It sends failures back. Run a targeted check yourself only when needed to diagnose a problem.` : "",
      plan.v === 1 && step.mayOpen ? "You may open your own cards for parts of this step (node ~/.entomatical/board.js add; the brief above says how). Merge each card you accept into this branch, mark it Done, and run board.js ready before your last reply. The board accepts this step only when every card you opened is Done or cancelled." : "",
      step.noChangeExpected ? "This plan explicitly allows a passing verification step with no new commit." : "Commit your work on this branch before you finish.",
      "Nobody can answer questions while you work. If something blocks you, stop and say what blocked you in your last reply.",
      `Your last reply must contain: ${(step.reply ?? DEFAULT_REPLY).trim()}.`,
    ].filter(Boolean).join("\n"),
  ].join("\n\n");
}

export interface StepCard { id: string; card: PlanCard }
export function stepTable(rows: StepCard[]): string {
  const idOf = (k: string) => rows.find((r) => r.card.key === k)?.id ?? k;
  return rows.map(({ id, card: { step, after } }) => `- ${id}  "${step.title}"  checks: ${step.checks?.length ? step.checks.join(", ") : "none"}${step.noChangeExpected ? "  Verification only: a pass may have no new commit" : ""}${step.judge ? "  JUDGE REQUIRED: do not merge until a pass for the exact revision" : ""}${step.mayOpen ? "  MAY OPEN CARDS: it accepts its own cards; it is ready for you only after it ran board.js ready" : ""}${after.length ? `  waits for: ${after.map(idOf).join(", ")}` : ""}`).join("\n");
}
const varLine = (plan: PlanFile) => plan.vars && Object.keys(plan.vars).length ? `\nVariables: ${Object.entries(plan.vars).map(([k, v]) => `${k} = ${v}`).join("; ")}` : "";

export const planCardText = (plan: PlanFile, file: string, rows: StepCard[]) =>
  `Plan "${plan.name}" from ${file}.${plan.about ? ` ${plan.about}` : ""}${varLine(plan)}\n\nThe board runs these steps in order. When a step's checks pass${plan.judge ? " and its requested judge verdict passes" : ""}, it merges the step into this card's branch and marks it Done.${plan.scribe ? " The scribe updates the approved documents at configured milestones." : ""} Press Finish on this card when every step is Done.\n\n${stepTable(rows)}`;

export const reviewerPrompt = (brief: string, plan: PlanFile, file: string, rows: StepCard[], repo: string) =>
  `${brief.trim()}\n\n---\n\nPlan "${plan.name}" from ${file}.${plan.about ? ` ${plan.about}` : ""}${varLine(plan)}${plan.deliveryChecks ? `\nBoard-run delivery checks: ${plan.deliveryChecks.join(", ")}. After integration, call board.js ready to start them. While they run, wait and check board.js show self. Repair failures on the plan branch. Call ready again for the current commit; only its success declares delivery ready.` : ""}\n${plan.mayOpen ? "Run approval allows you to open additional worker cards with board.js add --title T --prompt-file F [--runtime R]. Apply the same run limits and accept these cards before declaring ready." : "The plan lists your assignments. You may manage the listed cards. Opening additional cards requires a plan approved for delegation."}\nRepository: ${repo}. Step worktrees are .entomatical/wt/<card id> under it.\n\nSteps:\n${stepTable(rows)}${plan.judge ? "\n\nFor every marked step, do not merge or mark Done unless its standing judge has returned pass for the same checked commit. A fail or missing verdict is a hold, not a merge instruction." : ""}\n\nThis first turn: reply "Ready." and end your turn. The board wakes you when steps finish.`;

export function planPreview(plan: PlanFile, cards: PlanCard[], catalogue: Catalogue | undefined): string[] {
  if (plan.v === 2) return [plan.about ?? plan.name, `Governed run: ${plan.execution!.limits.active} active executions; ${plan.execution!.limits.directChildren} direct children; depth ${plan.execution!.limits.depth}; child profile ${plan.execution!.defaultChild}.`,
    `Final checks on the integrated commit: ${finalCheckNames(plan, cards).map(n => catalogue?.[n]?.run ?? n).join(", ") || "none selected"}.`,
    `Reusable: ${plan.reusable}. Reviewer permissions: ${plan.reviewer?.permission ?? "no model reviewer"}. Scope is enforced at integration, not an OS or network sandbox.`,
    ...cards.map(({ key, step, after }) => `${key}: ${step.title}; after ${after.join(", ") || "none"}; worker permissions ${step.permission ?? plan.permission}; reads ${step.contract!.reads.join(", ")}; allowed writes ${step.contract!.writes.join(", ")}; evidence ${step.contract!.artifacts.join(", ")}; locks ${step.contract!.resources.join(", ") || "none"}; ${step.contract!.gate ? `operator gate: ${step.contract!.gate.action}; target ${step.contract!.gate.target}; candidate ${step.contract!.gate.candidate}` : "preparation (no operator gate)"}.`),
    "Run pins the effective manifest. Approve scope authorizes one dispatch; hardware authentication remains separate. Record result supplies acceptance evidence. Only accepted, integrated results release dependencies. Finish remains the owner's action."];
  const who = plan.review === "model" ? `A reviewer model${plan.reviewer?.model ? ` (${plan.reviewer.model})` : ""}${plan.reviewer?.account ?? plan.account ? ` on ${plan.reviewer?.account ?? plan.account}` : " on the default account"}${plan.reviewer?.effort ? ` · ${plan.reviewer.effort} effort` : ""} reads each finished step's changes, then merges it or sends one fix (reviewer permissions: ${plan.reviewer?.permission ?? "bypass"}).`
    : plan.judge || plan.scribe ? "The board runs the specified checks and event-driven standing roles before merging accepted work." : "The board merges each step when its checks pass. No model runs between steps.";
  const titleOf = (k: string) => cards.find((c) => c.key === k)?.step.title ?? k;
  return [
    plan.about ?? "", who,
    ...(plan.deliveryChecks ? [`Required on the integrated commit: ${plan.deliveryChecks.map(n => catalogue?.[n]?.run ?? n).join(", ")}.`] : []),
    ...(plan.mayOpen ? ["The reviewer may open additional cards within this run’s limits."] : []),
    ...(plan.judge ? [`Standing judge: ${plan.judge} on ${plan.account ?? "the default account"}; reviews the steps marked judge before acceptance. Claude uses plan mode, Codex uses a read-only sandbox, and the board refuses non-read ACP permission requests.`] : []),
    ...(plan.scribe ? [`Standing scribe: ${plan.scribe.model ?? "default model"} on ${plan.account ?? "the default account"}; ${plan.permission ?? "bypass"} permissions; updates ${plan.scribe.documents.join(", ")} after ${plan.scribe.after.join(", ")}.`] : []),
    ...(plan.judge || plan.scribe ? ["Standing roles start only when needed and use model calls when awakened."] : []),
    "",
    ...cards.map(({ step: s, after }, i) => `${i + 1}. ${s.title}${s.noChangeExpected ? " (verification only, no new commit required)" : ""}${after.length ? ` · after ${after.map(titleOf).join(", ")}` : ""} · account: ${s.account ?? plan.account ?? "default"} · checks: ${(s.checks ?? []).map((n) => catalogue?.[n]?.run ?? n).join(", ") || "none"}${s.judge ? " · judged" : ""}${s.mayOpen ? " · may open its own cards" : ""}${s.model ?? plan.model ? ` · ${s.model ?? plan.model}` : ""}${s.effort ?? plan.effort ? ` · ${s.effort ?? plan.effort} effort` : ""} · ${s.permission ?? plan.permission ?? "bypass"} permissions`),
    "", "Run makes the plan card and its steps, and starts the steps that wait for nothing.",
  ].filter((l, i) => i > 0 || l);
}

export interface FoundPlan { file: string; rel: string; shared: boolean; name?: string; about?: string; vars?: Record<string, string>; error?: string }
const NOT_PLANS = new Set(["checks.json"]), DATED = /^\d{4}-\d{2}-\d{2}-/;
export function findPlanFiles(repo: string): FoundPlan[] {
  const out: FoundPlan[] = [], dated = (n: string) => DATED.test(n);
  const order = (a: string, b: string) => (dated(a) !== dated(b) ? (dated(a) ? -1 : 1) : dated(a) && a.slice(0, 10) !== b.slice(0, 10) ? (a.slice(0, 10) < b.slice(0, 10) ? 1 : -1) : a < b ? -1 : a > b ? 1 : 0);
  for (const [dir, shared] of [[path.join(repo, "workflows"), true], [path.join(repo, ".entomatical", "workflows"), false]] as const) {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.name.toLowerCase().endsWith(".json") && !NOT_PLANS.has(e.name.toLowerCase())).sort((a, b) => order(a.name, b.name)); } catch { continue; }
    for (const e of entries) {
      const file = path.join(dir, e.name);
      if (!e.isFile()) try { if (e.isDirectory() || !fs.statSync(file).isFile()) continue; } catch { continue; }
      out.push(describePlanFile(repo, file, shared));
    }
  }
  return out;
}

export function describePlanFile(repo: string, file: string, shared = false): FoundPlan {
  const rel = path.relative(repo, file).split(path.sep).join("/");
  try {
    const p = loadPlanFile(file) as Partial<PlanFile>;
    if (!isObj(p) || !Array.isArray(p.steps)) return { file, rel, shared, error: "not a plan file (it has no \"steps\" list)" };
    const vars = isObj(p.vars) ? Object.fromEntries(Object.entries(p.vars).filter(([, v]) => typeof v === "string")) as Record<string, string> : undefined;
    return { file, rel, shared, name: typeof p.name === "string" ? p.name : undefined, about: typeof p.about === "string" ? p.about : undefined, ...(vars ? { vars } : {}) };
  } catch (e) { return { file, rel, shared, error: errMsg(e) }; }
}

export function placeOrchestratorBrief(docs: string, brief: string): void {
  const agents = path.join(docs, "agents"), target = path.join(path.dirname(brief), "agents"), stampFile = brief + ".stamp.json", stamps: Record<string, string> = Object.create(null);
  const saved = readJson<{ docs?: string; brief?: string; files?: Record<string, string> } | undefined>(stampFile, undefined);
  const previous = saved?.docs === docs && saved?.brief === brief && isObj(saved.files) ? saved.files as Record<string, string> : {};
  const stampOfFile = (file: string) => { const s = fs.statSync(file, { bigint: true, throwIfNoEntry: false }); return s && `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`; };
  const place = (from: string, file: string, transform?: (s: string) => string) => {
    const key = path.relative(docs, from), source = stampOfFile(from), destination = stampOfFile(file);
    if (source && destination && previous[key] === `${source}/${destination}`) { stamps[key] = previous[key]; return; }
    const raw = fs.readFileSync(from, "utf8"), text = transform ? transform(raw) : raw;
    if (!destination || fs.readFileSync(file, "utf8") !== text) { fs.mkdirSync(path.dirname(file), { recursive: true }); writeFileAtomic(file, text); }
    stamps[key] = `${source}/${stampOfFile(file)}`;
  };
  for (const rel of fs.readdirSync(agents, { recursive: true, encoding: "utf8" })) { const from = path.join(agents, rel); if (fs.statSync(from).isFile()) place(from, path.join(target, rel)); }
  place(path.join(docs, "orchestrator", "BRIEF.md"), brief, (t) => t.replace("{{guide}}", () => path.join(target, "README.md")).replace("{{schema}}", () => path.join(target, "schemas", "orchestrator.schema.json")));
  if (JSON.stringify(stamps) !== JSON.stringify(previous)) try { writeFileAtomic(stampFile, JSON.stringify({ docs, brief, files: stamps })); } catch {}
}

export function git(dir: string, args: string[]): { ok: boolean; out: string } {
  const r = spawnSync(programPath("git"), ["-C", dir, ...args], { encoding: "utf8", windowsHide: true, timeout: 20000 });
  return { ok: r.status === 0, out: String((r.status === 0 ? r.stdout : r.stderr || r.stdout) || r.error || "").trim() };
}
const IN_PROGRESS = ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply"];
export function noCommit(repo: string): string | undefined {
  const r = git(repo, ["rev-parse", "--abbrev-ref", "HEAD", ...IN_PROGRESS.flatMap((p) => ["--git-path", p])]);
  const [head, ...markers] = r.out.split(/\r?\n/);
  if (!r.ok) return `git could not read the main checkout: ${r.out}`;
  if (head !== "main") return `the main checkout is on ${head}, not main`;
  const hit = IN_PROGRESS.findIndex((p, i) => markers[i] && fs.existsSync(path.resolve(repo, markers[i])));
  return hit < 0 ? undefined : hit < 3 ? `a ${IN_PROGRESS[hit].replace(/_HEAD$/, "").replace("_", "-").toLowerCase()} is under way in the main checkout` : "a rebase is under way in the main checkout";
}
const stampOf = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);

export function archivePlanFile(repo: string, rel: string, card?: string, now = new Date()): { to: string; committed?: string; skipped?: string } | undefined {
  const file = path.resolve(repo, rel), dir = path.dirname(file), shared = path.join(repo, "workflows"), mine = path.join(repo, ".entomatical", "workflows");
  const same = (a: string, b: string) => process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
  const isShared = same(dir, shared);
  if ((!isShared && !same(dir, mine)) || !fs.existsSync(file)) return undefined;
  const archive = path.join(dir, "archive");
  fs.mkdirSync(archive, { recursive: true });
  const name = path.basename(file);
  let target = path.join(archive, name);
  if (fs.existsSync(target)) target = path.join(archive, name.replace(/(\.plan)?\.json$/i, (ext) => `-${stampOf(now)}${ext}`));
  const relOf = (f: string) => path.relative(repo, f).split(path.sep).join("/"), from = relOf(file), to = relOf(target);
  fs.renameSync(file, target);
  if (!isShared) return { to };
  const why = noCommit(repo);
  if (why) return { to, skipped: why };
  const paths = git(repo, ["ls-files", "--error-unmatch", "--", from]).ok ? [from, to] : [to];
  const add = git(repo, ["add", "-A", "--", ...paths]);
  if (!add.ok) return { to, skipped: `git add failed: ${add.out}` };
  if (git(repo, ["diff", "--cached", "--quiet", "--", ...paths]).ok) return { to };
  const msg = `Archive plan file ${from}${card ? ` (plan card ${card})` : ""}\n\nMoved to ${to} by Entomatical (F99) when its run finished, so Run a plan… no longer lists it.`;
  const done = git(repo, ["commit", "-m", msg, "--", ...paths]);
  if (!done.ok) return { to, skipped: `git commit failed: ${done.out}` };
  const committed = /^\[main (?:\(root-commit\) )?([0-9a-f]{4,64})\]/m.exec(done.out)?.[1] ?? ((s) => s.ok ? s.out : "?")(git(repo, ["rev-parse", "--short", "HEAD"]));
  return { to, committed };
}

export function loadPlanFile(file: string): unknown {
  const text = fs.readFileSync(file, "utf8");
  try { return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text); } catch (e) { throw new Error(`not valid JSON (${errMsg(e)})`); }
}
