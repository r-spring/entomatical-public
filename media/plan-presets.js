// Personal presets carry execution settings only. Storage and validation belong to the host.
(function (root) {
  const fields = ["account", "model", "effort", "permission"];
  const pick = (value, keys) => Object.fromEntries(keys.filter((key) => typeof value?.[key] === "string").map((key) => [key, value[key]]));
  function capture(plan) {
    const settings = { ...pick(plan, fields), steps: Object.fromEntries((plan.steps || []).map((step) => [step.id, pick(step, fields)]).filter(([, values]) => Object.keys(values).length)) };
    if (plan.reviewer) settings.reviewer = pick(plan.reviewer, ["account", "model", "effort"]);
    if (typeof plan.judge === "string" && plan.judge) settings.judge = plan.judge;
    if (typeof plan.scribe?.model === "string") settings.scribe = { model: plan.scribe.model };
    return settings;
  }
  const clean = (settings) => capture({ ...settings, steps: Object.entries(settings?.steps || {}).map(([id, values]) => ({ ...values, id })) });
  function apply(plan, settings) {
    const next = typeof structuredClone === "function" ? structuredClone(plan) : JSON.parse(JSON.stringify(plan)), safe = clean(settings);
    for (const key of fields) { delete next[key]; if (key in safe) next[key] = safe[key]; }
    delete next.reviewer;
    if (safe.reviewer && next.review === "model") next.reviewer = safe.reviewer;
    if (next.review === "model" && plan.reviewer?.permission !== undefined) next.reviewer = { ...next.reviewer, permission: plan.reviewer.permission };
    if (typeof next.judge === "string" && safe.judge !== undefined) next.judge = safe.judge;
    if (next.scribe) { delete next.scribe.model; if (safe.scribe) next.scribe.model = safe.scribe.model; }
    for (const step of next.steps) for (const key of fields) { delete step[key]; if (safe.steps[step.id] && key in safe.steps[step.id]) step[key] = safe.steps[step.id][key]; }
    return next;
  }
  function replacementSummary(plan, settings) {
    const after = apply(plan, settings), removed = [];
    const compare = (before, next, prefix, keys) => { for (const key of keys) if (typeof before?.[key] === "string" && before[key] && before[key] !== next?.[key]) removed.push(`${prefix}${key}: ${before[key]} → ${next?.[key] ?? "inherit/default"}`); };
    compare(plan, after, "defaults.", fields);
    compare(plan.reviewer, after.reviewer, "reviewer.", ["account", "model", "effort"]);
    compare(plan, after, "", ["judge"]); compare(plan.scribe, after.scribe, "scribe.", ["model"]);
    plan.steps.forEach((step, i) => compare(step, after.steps[i], `steps.${step.id}.`, fields));
    return removed;
  }
  function mount(container, options) {
    const doc = container.ownerDocument;
    let destroyed = false;
    function render() {
      const selectedId = container.querySelector?.('select[aria-label="Personal settings preset"]')?.value;
      const typedName = container.querySelector?.('input[aria-label="Preset name"]')?.value || "";
      container.replaceChildren();
      const mk = (tag, props = {}) => Object.assign(doc.createElement(tag), props);
      const select = mk("select"); select.setAttribute("aria-label", "Personal settings preset");
      const list = options.presets || [];
      if (!list.length) { select.append(mk("option", { value: "", textContent: "No saved presets" })); select.disabled = true; }
      for (const preset of list) select.append(mk("option", { value: preset.id, textContent: preset.name }));
      const name = mk("input", { maxLength: 100, placeholder: "Name your settings", value: typedName }); name.setAttribute("aria-label", "Preset name");
      if (list.some((p) => p.id === selectedId)) select.value = selectedId;
      const current = () => list.find((p) => p.id === select.value);
      const labeled = (label, input) => { const w = mk("label", { className: "plan-setup-field" }); w.append(mk("span", { textContent: label }), input); return w; };
      const fieldsBox = mk("div", { className: "plan-presets-fields" }); fieldsBox.append(labeled("Saved preset", select), labeled("Preset name", name));
      const notice = mk("p"); notice.setAttribute("role", "status");
      const actions = mk("div", { className: "plan-presets-actions" });
      container.append(mk("p", { textContent: "Save execution choices for another plan. Task text, variables and credentials are never saved." }), fieldsBox, notice, actions);
      const btn = (textContent, onclick, disabled = false) => { const b = mk("button", { type: "button", textContent, disabled }); b.addEventListener("click", onclick); actions.append(b); };
      const named = () => { const value = name.value.trim(); if (!value) { notice.textContent = "Enter a preset name first."; name.focus?.(); } else notice.textContent = ""; return value; };
      btn("Save personal preset", () => { const value = named(); if (value) options.onSave?.(value, capture(options.plan)); });
      btn("Apply personal preset", async () => {
        const preset = current(); if (!preset) return;
        const removed = replacementSummary(options.plan, preset.settings);
        if (removed.length && (!options.confirm || !(await options.confirm(removed, preset)))) return;
        if (!destroyed) options.onApply?.(apply(options.plan, preset.settings), preset.id);
      }, !list.length);
      btn("Rename personal preset", () => { const value = named(); if (current() && value) options.onRename?.(current().id, value); }, !list.length);
      btn("Delete personal preset", () => { if (current()) options.onDelete?.(current().id); }, !list.length);
    }
    render();
    return { update(next) { if (!destroyed) { options = { ...options, ...next }; render(); } }, destroy() { destroyed = true; container.replaceChildren(); } };
  }
  const api = { capture, apply, replacementSummary, mount };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.PlanPresets = api;
})(typeof globalThis === "undefined" ? this : globalThis);
