// In-memory source-step edits only. The extension host validates all graph semantics.
(function (root) {
  const copy = (value) => (typeof structuredClone === "function" ? structuredClone(value) : JSON.parse(JSON.stringify(value)));
  function edit(plan, action) {
    const next = copy(plan), steps = next.steps, index = steps.findIndex((s) => s.id === action.id);
    if (index < 0 || steps.filter((s) => s.id === action.id).length !== 1) throw new Error("Choose a unique source step.");
    const step = steps[index];
    if (action.type === "move") {
      const to = index + action.direction;
      if (![1, -1].includes(action.direction) || to < 0 || to >= steps.length) return next;
      steps.splice(to, 0, steps.splice(index, 1)[0]);
    } else if (action.type === "addDependency") {
      if (typeof action.dependency !== "string" || !action.dependency) throw new Error("Choose a dependency.");
      if (!(step.after || []).includes(action.dependency)) step.after = [...(step.after || []), action.dependency];
    } else if (action.type === "removeDependency") {
      step.after = (step.after || []).filter((id) => id !== action.dependency);
    } else throw new Error("Unknown graph edit.");
    return next;
  }
  function mount(container, options) {
    let plan = copy(options.plan), original = copy(plan), history = [];
    const doc = container.ownerDocument;
    const element = (tag, text) => { const n = doc.createElement(tag); if (text !== undefined) n.textContent = text; return n; };
    const button = (text, run, disabled = false) => { const n = Object.assign(element("button", text), { type: "button", disabled }); n.addEventListener("click", run); return n; };
    function change(action) {
      const next = edit(plan, action); if (JSON.stringify(next) === JSON.stringify(plan)) return;
      const focusedLabel = doc.activeElement?.textContent;
      history.push(copy(plan)); plan = next; render();
      const buttons = [...(container.querySelectorAll?.("button") || [])];
      (buttons.find((b) => !b.disabled && b.textContent === focusedLabel) || buttons.find((b) => !b.disabled && b.textContent.includes(action.id)))?.focus();
      options.onChange?.(copy(plan), action);
    }
    const undo = () => { if (history.length) { plan = history.pop(); render(); options.onChange?.(copy(plan), { type: "undo" }); } };
    const reset = () => { history = []; plan = copy(original); render(); options.onChange?.(copy(plan), { type: "reset" }); };
    function render() {
      const previous = new Map([...(container.querySelectorAll?.("select[aria-label]") || [])].map((s) => [s.getAttribute("aria-label"), s.value]));
      const openGoals = new Set([...(container.querySelectorAll?.("li[data-step] > details") || [])].filter((d) => d.open).map((d) => d.parentElement.dataset.step));
      const focused = doc.hasFocus?.() !== false && container.contains?.(doc.activeElement) ? doc.activeElement?.getAttribute?.("aria-label") : undefined;
      container.replaceChildren(
        element("h3", "Dependencies"),
        element("p", "Reordering changes display order only. Dependency edits require host validation before running or saving."),
        button("Undo dependency edit", undo, !history.length), button("Cancel dependency edits", reset, !history.length),
        ...(options.onSaveAs ? [button("Save dependency edits as new plan", () => options.onSaveAs(copy(plan)))] : []));
      const list = element("ol"); container.append(list);
      const stepTitles = new Map(plan.steps.map((s) => [s.id, s.title]));
      const cardTitles = new Map((options.externalCards || []).map((c) => (typeof c === "string" ? [c, c] : [c.id, c.title])));
      const allIds = [...new Set([...stepTitles.keys(), ...cardTitles.keys()])].filter(Boolean), expandedByStep = new Map();
      for (const card of options.expanded || []) { const sid = card.sourceStepId || card.step?.id; if (sid) (expandedByStep.get(sid) || expandedByStep.set(sid, []).get(sid)).push(card); }
      plan.steps.forEach((step, index) => {
        const row = element("li"); row.dataset.step = step.id; row.draggable = true;
        row.addEventListener("dragstart", (e) => { e.stopPropagation(); e.dataTransfer.setData("application/x-entomatical-step", step.id); });
        row.addEventListener("dragover", (e) => { e.preventDefault(); e.stopPropagation(); });
        row.addEventListener("drop", (e) => {
          e.preventDefault(); e.stopPropagation();
          const id = e.dataTransfer.getData("application/x-entomatical-step"), from = plan.steps.findIndex((s) => s.id === id), to = plan.steps.findIndex((s) => s.id === step.id);
          if (from < 0 || from === to) return;
          const next = copy(plan); next.steps.splice(to, 0, next.steps.splice(from, 1)[0]);
          history.push(copy(plan)); plan = next; render(); options.onChange?.(copy(plan), { type: "reorder", id, before: step.id });
        });
        row.append(element("strong", `${step.id}: ${step.title || step.id}`));
        if (step.each) row.append(element("p", `Repeated group: ${step.each}. These edits apply to every generated card.`));
        if (step.goal) { const details = element("details"); details.open = openGoals.has(step.id); details.append(element("summary", "Goal"), element("p", step.goal)); row.append(details); }
        row.append(button(`Move ${step.id} up`, () => change({ type: "move", id: step.id, direction: -1 }), index === 0),
          button(`Move ${step.id} down`, () => change({ type: "move", id: step.id, direction: 1 }), index === plan.steps.length - 1));
        const dependencies = element("ul"), afterSet = new Set(step.after || []);
        for (const id of step.after || []) {
          const title = stepTitles.get(id) || cardTitles.get(id), source = stepTitles.has(id) ? "" : cardTitles.has(id) ? " (board card)" : " (unresolved)";
          const item = element("li", `${title && title !== id ? `${title} (${id})` : id}${source} `);
          item.append(button(`Remove ${id} from ${step.id}`, () => change({ type: "removeDependency", id: step.id, dependency: id })));
          dependencies.append(item);
        }
        const select = element("select"); select.setAttribute("aria-label", `Dependency for ${step.id}`);
        const ids = allIds.filter((id) => id !== step.id && !afterSet.has(id));
        for (const id of ids) { const title = stepTitles.get(id) || cardTitles.get(id); select.append(Object.assign(element("option", title && title !== id ? `${title} (${id})` : id), { value: id })); }
        const wanted = previous.get(`Dependency for ${step.id}`);
        if (wanted && !afterSet.has(wanted)) {
          if (!ids.includes(wanted)) select.append(Object.assign(element("option", `${wanted} (no longer available)`), { value: wanted }));
          select.value = wanted;
        }
        select.disabled = !ids.length;
        const canAdd = () => ids.includes(select.value);
        const addBtn = button(`Add dependency to ${step.id}`, () => { if (canAdd()) change({ type: "addDependency", id: step.id, dependency: select.value }); }, !canAdd());
        select.addEventListener("change", () => { addBtn.disabled = !canAdd(); });
        row.append(dependencies, select, addBtn);
        const expanded = expandedByStep.get(step.id) || [];
        if (expanded.length) row.append(element("p", `Expanded cards: ${expanded.map((c) => c.key || c.id).join(", ")}`));
        list.append(row);
      });
      if (focused) [...(container.querySelectorAll?.("select[aria-label]") || [])].find((s) => s.getAttribute("aria-label") === focused)?.focus();
    }
    render();
    return { update(next) { options = { ...options, ...next }; if (next.plan) { plan = copy(next.plan); original = copy(plan); history = []; } render(); }, undo, reset, destroy() { container.replaceChildren(); } };
  }
  const api = { edit, mount };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.PlanGraph = api;
})(typeof globalThis === "undefined" ? this : globalThis);
