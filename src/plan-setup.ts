import { MAX_EACH, VAR_CAP } from "./plan";
import type { InputValues } from "./plan-contract";

type ObjectValue = Record<string, unknown>;
const object = (v: unknown): v is ObjectValue => !!v && typeof v === "object" && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
const own = (v: object, k: string) => Object.prototype.hasOwnProperty.call(v, k);
const runtime = ["account", "model", "effort", "permission"], control = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;

export function applyPlanSetup(raw: unknown, draft: unknown): { raw: unknown; vars: InputValues } | { errors: string[] } {
  if (!object(raw)) return { errors: ["The selected plan must be a JSON object."] };
  if (!object(draft)) return { errors: ["Plan setup must be an object."] };
  const errors: string[] = [];
  const allowed = (value: ObjectValue, keys: string[], where: string) => { for (const k of Object.keys(value)) if (!keys.includes(k)) errors.push(`${where}: unknown field "${k}".`); };
  allowed(draft, ["defaults", "vars", "inputs", "steps", "reviewer", "judge", "scribe", "order", "dependencies"], "Plan setup");
  let result: ObjectValue;
  try { result = structuredClone(raw); } catch { return { errors: ["The selected plan must contain cloneable JSON data."] }; }
  const settings = (value: unknown, target: ObjectValue, keys: string[], where: string) => {
    if (!object(value)) { errors.push(`${where} must be an object.`); return; }
    allowed(value, keys, where);
    for (const key of keys) {
      if (!own(value, key)) continue;
      const v = value[key];
      if (v === null || v === "") delete target[key];
      else if (typeof v !== "string" || v.length > 200 || !v.trim() || control.test(v) || /[\r\n]/.test(v)) errors.push(`${where}.${key} must be one line of text up to 200 characters, or null to inherit.`);
      else target[key] = v;
    }
  };
  if (own(draft, "defaults")) settings(draft.defaults, result, runtime, "Defaults");
  const vars: InputValues = {};
  const setVar = (name: string, value: unknown) => Object.defineProperty(vars, name, { value, enumerable: true, configurable: true, writable: true });
  const textErr = (label: string) => `${label} must be text up to ${VAR_CAP} characters without control characters.`;
  const validText = (v: unknown): v is string => typeof v === "string" && v.length <= VAR_CAP && !control.test(v);
  if (own(draft, "vars")) {
    if (!object(draft.vars)) errors.push("Variables must be an object of declared variable names and text values.");
    else if (raw.v === 2 && Object.keys(draft.vars).length) errors.push("v2 uses typed inputs instead of vars.");
    else for (const [name, value] of Object.entries(draft.vars)) {
      if (!object(raw.vars) || !own(raw.vars, name)) errors.push(`The plan has no variable "${name}".`);
      else if (!validText(value)) errors.push(textErr(`Variable "${name}"`));
      else setVar(name, value);
    }
  }
  if (own(draft, "inputs")) {
    if (raw.v !== 2) errors.push("Typed inputs require a v2 plan.");
    else if (!object(draft.inputs)) errors.push("Inputs must be an object of declared input names and typed values.");
    else for (const [name, value] of Object.entries(draft.inputs)) {
      if (!object(raw.inputs) || !own(raw.inputs, name)) { errors.push(`The plan has no input "${name}".`); continue; }
      const def = raw.inputs[name];
      if (!object(def) || (def.type !== "text" && def.type !== "list")) continue;
      if (def.type === "text") { if (!validText(value)) errors.push(textErr(`Input "${name}"`)); else setVar(name, value); }
      else if (!Array.isArray(value) || value.length > MAX_EACH || !value.every((item) => validText(item) && item.trim())) errors.push(`Input "${name}" must be a list of up to ${MAX_EACH} nonblank items without control characters.`);
      else setVar(name, [...value]);
    }
  }
  if (own(draft, "steps")) {
    if (!object(draft.steps)) errors.push("Step overrides must be an object keyed by source step id.");
    else {
      const steps = Array.isArray(result.steps) ? result.steps : [];
      for (const [id, value] of Object.entries(draft.steps)) {
        const matches = steps.filter((s): s is ObjectValue => object(s) && s.id === id);
        if (matches.length !== 1) errors.push(`Step "${id}" must identify exactly one source step of the selected plan.`);
        else settings(value, matches[0], runtime, `Step "${id}"`);
      }
    }
  }
  if (own(draft, "order") || own(draft, "dependencies")) {
    const steps = Array.isArray(result.steps) ? result.steps : [], ids = steps.map((s) => object(s) ? s.id : undefined);
    if (!steps.length || ids.some((id) => typeof id !== "string") || new Set(ids).size !== ids.length) errors.push("Graph edits require unique source step ids.");
    else {
      if (own(draft, "order")) {
        const order = draft.order;
        if (!Array.isArray(order) || order.length !== ids.length || new Set(order).size !== ids.length || !order.every((id) => typeof id === "string" && ids.includes(id))) errors.push("Step order must contain each original source step id exactly once.");
        else result.steps = order.map((id) => steps[ids.indexOf(id)]);
      }
      if (own(draft, "dependencies")) {
        if (!object(draft.dependencies)) errors.push("Dependencies must be an object keyed by source step id.");
        else for (const [id, value] of Object.entries(draft.dependencies)) {
          if (!ids.includes(id)) errors.push(`Dependencies name unknown source step "${id}".`);
          else if (!Array.isArray(value) || value.length > 1000 || new Set(value).size !== value.length || !value.every((v) => typeof v === "string" && /^[a-z0-9][a-z0-9-]{0,29}$/.test(v))) errors.push(`Dependencies for step "${id}" must be a list of distinct step or board card ids.`);
          else (steps[ids.indexOf(id)] as ObjectValue).after = [...value];
        }
      }
    }
  }
  if (own(draft, "reviewer")) { const rev = object(result.reviewer) ? result.reviewer : {}; settings(draft.reviewer, rev, ["account", "model", "effort"], "Reviewer"); if (own(result, "reviewer") || Object.keys(rev).length) result.reviewer = rev; }
  if (own(draft, "judge")) {
    if (draft.judge === "") errors.push("Judge model must be selected.");
    const target: ObjectValue = { model: result.judge };
    settings({ model: draft.judge }, target, ["model"], "Judge");
    if (own(target, "model")) result.judge = target.model; else delete result.judge;
  }
  if (own(draft, "scribe")) {
    if (!object(draft.scribe)) errors.push("Scribe must be an object.");
    else {
      const scribe = object(result.scribe) ? result.scribe : {};
      allowed(draft.scribe, ["model", "documents", "after"], "Scribe");
      if (own(draft.scribe, "model")) settings({ model: draft.scribe.model }, scribe, ["model"], "Scribe");
      for (const key of ["documents", "after"]) if (own(draft.scribe, key)) {
        const value = draft.scribe[key];
        if (!Array.isArray(value) || value.length > 20 || !value.every((v) => typeof v === "string" && v.trim() && v.length <= 200 && !control.test(v) && !/[\r\n]/.test(v))) errors.push(`Scribe.${key} must be a list of up to 20 one-line names or paths.`);
        else scribe[key] = [...value];
      }
      result.scribe = scribe;
    }
  }
  return errors.length ? { errors } : { raw: result, vars };
}
