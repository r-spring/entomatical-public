// Settings opens this editor over the board, leaving the composer draft in place.
const promptEditorSelect = el("select", { id: "prompt-editor-template", onchange: () => loadPromptTemplate(promptEditorSelect.value) });
const promptEditorName = el("input", { id: "prompt-editor-name", type: "text" });
const promptEditorDesc = el("input", { id: "prompt-editor-desc", type: "text", placeholder: "One-line purpose shown in the button tooltip" });
const promptEditorText = el("textarea", { id: "prompt-editor-text", rows: 10 });
const promptEditorEnabled = el("input", { id: "prompt-editor-enabled", type: "checkbox", role: "switch" });
const promptEditorNameError = el("span", { id: "prompt-editor-name-error", role: "alert", hidden: true });
const promptEditorTextError = el("span", { id: "prompt-editor-text-error", role: "alert", hidden: true });
const promptEditorHint = el("small", { id: "prompt-editor-hint", textContent: "Use {{subject}} to place the draft or chosen subject inside the prompt." });
promptEditorName.setAttribute("aria-describedby", promptEditorNameError.id);
promptEditorText.setAttribute("aria-describedby", `${promptEditorTextError.id} ${promptEditorHint.id}`);
const promptEditorStatus = el("div", { role: "status" });
const promptEditorError = el("div", { className: "prompt-editor-error", role: "alert", hidden: true });
const promptEditorReset = Object.assign(button("Reset to default", () => changePromptTemplate("reset"), "", "b-sec"), { type: "button" });
const promptEditorDelete = Object.assign(button("Delete template", () => changePromptTemplate("delete"), "", "b-danger"), { type: "button" });
const promptEditorFields = el("fieldset", { className: "cmp prompt-editor-fields", disabled: true },
  field("Template", promptEditorSelect), field("Display name", promptEditorName, promptEditorNameError),
  field("Tooltip (one-line purpose)", promptEditorDesc),
  field("Prompt text", promptEditorText, promptEditorHint, promptEditorTextError),
  el("label", { className: "toggle sw", htmlFor: promptEditorEnabled.id }, promptEditorEnabled, el("span", { className: "sw-t" }), "Show in composer"),
  el("div", { className: "row" }, el("button", { className: "b b-pri", type: "submit", textContent: "Save template" }), promptEditorReset, promptEditorDelete));
const promptEditor = hdrDialog("prompt-template-editor", "Prompts", null,
  el("form", { onsubmit: (e) => { e.preventDefault(); changePromptTemplate("save"); } }, promptEditorFields, promptEditorStatus, promptEditorError));

let promptEditorEntries, promptEditorEntry, promptEditorSaving = false;
function promptFieldError(input, error, message = "") {
  error.textContent = message; error.hidden = !message;
  input.setAttribute("aria-invalid", String(!!message));
}
promptEditorName.oninput = () => { if (promptEditorName.value.trim()) promptFieldError(promptEditorName, promptEditorNameError); };
promptEditorText.oninput = () => { if (promptEditorText.value.trim()) promptFieldError(promptEditorText, promptEditorTextError); };

function loadPromptTemplate(id) {
  promptEditorEntry = promptEditorEntries?.find((entry) => entry.id === id);
  promptEditorSelect.value = promptEditorEntry?.id ?? "";
  promptEditorName.value = promptEditorEntry?.name ?? "";
  promptEditorDesc.value = promptEditorEntry?.description ?? "";
  promptEditorText.value = promptEditorEntry?.prompt ?? "";
  promptEditorEnabled.checked = promptEditorEntry?.enabled ?? true;
  promptEditorHint.hidden = promptEditorReset.hidden = !promptEditorEntry?.builtin;
  promptEditorDelete.hidden = !promptEditorEntry || promptEditorEntry.builtin;
  promptFieldError(promptEditorName, promptEditorNameError);
  promptFieldError(promptEditorText, promptEditorTextError);
  promptEditorStatus.textContent = ""; promptEditorError.hidden = true;
}
function syncPromptEditor() {
  if (!promptEditor.open || !state.promptTemplates || promptEditorEntries === state.promptTemplates) return;
  const id = promptEditorSelect.value, entries = state.promptTemplates;
  const clean = promptEditorName.value === (promptEditorEntry?.name ?? "") && promptEditorDesc.value === (promptEditorEntry?.description ?? "") && promptEditorText.value === (promptEditorEntry?.prompt ?? "") && promptEditorEnabled.checked === (promptEditorEntry?.enabled ?? true);
  fillSelect(promptEditorSelect, [["", "New template"], ...entries.map((t) => [t.id, t.enabled ? t.name : `${t.name} (hidden)`])]);
  if (!promptEditorEntries || (id && !entries.some((t) => t.id === id))) { promptEditorEntries = entries; loadPromptTemplate(entries[0]?.id); }
  else { promptEditorEntries = entries; if (clean && !promptEditorSaving) loadPromptTemplate(id); else promptEditorSelect.value = id; }
  promptEditorFields.disabled = promptEditorSaving;
}
function openPromptEditor() {
  if (promptEditor.open) return;
  shutActionMenu(false); promptEditorEntries = undefined;
  openDialog(promptEditor); syncPromptEditor(); promptEditorSelect.focus(); reportFocusState();
}
function changePromptTemplate(action) {
  if (promptEditorSaving || !promptEditorEntries) return;
  const name = promptEditorName.value.trim(), prompt = promptEditorText.value;
  if (action === "save" && (!name || !prompt.trim())) {
    if (!name) promptFieldError(promptEditorName, promptEditorNameError, "Enter a display name.");
    if (!prompt.trim()) promptFieldError(promptEditorText, promptEditorTextError, "Enter prompt text.");
    (name ? promptEditorText : promptEditorName).focus();
    return;
  }
  promptEditorSaving = promptEditorFields.disabled = true;
  promptEditorError.hidden = true; promptEditorStatus.textContent = "Saving template…";
  send("changePromptTemplate", { action, id: promptEditorSelect.value, name, description: promptEditorDesc.value.trim(), prompt, enabled: promptEditorEnabled.checked });
}
function applyPromptTemplateResult(result) {
  promptEditorSaving = promptEditorFields.disabled = false;
  if (!promptEditor.open) return;
  if (result.error) { promptEditorStatus.textContent = ""; promptEditorError.textContent = result.error; promptEditorError.hidden = false; }
  else { syncPromptEditor(); loadPromptTemplate(result.id ?? promptEditorEntries?.[0]?.id); promptEditorStatus.textContent = "Templates updated."; }
  promptEditorSelect.focus();
}
