// This modeless editor previews on this webview's board. The host persists only Save theme and Restore default.
const themeEditor = el("dialog", { className: "vs theme-editor", ariaLabel: "Appearance" });
const themeChoice = el("select", { id: "board-theme-choice", onchange: () => loadBoardTheme(themeChoice.value) });
const themeName = el("input", { id: "board-theme-name", type: "text", placeholder: "Name this theme", required: true });
const groupsBox = el("div", { className: "theme-groups" });
const themeStatus = el("p", { className: "theme-status", role: "status" });
const themeError = el("p", { role: "alert", className: "theme-error", hidden: true });
const themeContrast = el("p", { className: "theme-contrast", hidden: true, textContent: "High contrast uses VS Code’s colors and outlines." });
const themeButtonControl = (label, run, style = "b-sec") => Object.assign(button(label, run, "", style), { type: "button" });
const themeClose = themeButtonControl("Cancel preview", closeBoardThemeEditor, "b-ghost");
const themeDuplicate = themeButtonControl("Duplicate theme", duplicateBoardTheme);
const themeImport = themeButtonControl("Import theme", () => runBoardThemeAction("import"));
const themeExport = themeButtonControl("Export theme", () => submitBoardTheme("export"));
const themeRestore = themeButtonControl("Restore default theme", () => runBoardThemeAction("restore"), "b-ghost");
const themeSave = el("button", { className: "b b-pri", type: "submit", textContent: "Save theme" });
const themeFields = el("fieldset", { className: "theme-fields", disabled: true },
  el("div", { className: "theme-picker" }, field("Theme", themeChoice), themeDuplicate, themeImport, themeExport),
  field("Theme name", themeName), themeRestore, themeContrast, groupsBox);
themeEditor.append(
  el("header", { className: "row" }, el("h3", { textContent: "Appearance" }), el("span", { className: "sp" }), themeClose),
  el("form", { className: "theme-form cmp", noValidate: true, onsubmit: (e) => { e.preventDefault(); submitBoardTheme("save"); } },
    el("div", { className: "theme-scroll" }, themeFields),
    el("footer", { className: "theme-footer" }, themeStatus, themeError, themeSave)),
);

let themeCatalog, themeDraft, themePending, themePreview, themePreviewTimer, themeRequest = 0, themePreviewRequest = 0, themeEditorContrast = false;
const themeInputs = new Map();
const showBoardThemeError = (message = "") => { themeError.textContent = message; themeError.hidden = !message; };
function setBoardThemeBusy(busy) {
  themeFields.disabled = themeSave.disabled = busy;
  themeClose.disabled = busy && !!themePending && ["save", "restore"].includes(themePending.action);
}
function openBoardThemeEditor() {
  if (themeEditor.open) { themeChoice.focus(); return; }
  shutActionMenu(false); themeCatalog = themeDraft = themePreview = undefined; themePreviewRequest = 0;
  if (!themeEditor.isConnected) document.body.append(themeEditor);
  themeEditor.show(); themeClose.focus();
  themeContrast.hidden = !(themeEditorContrast = isHighContrast());
  showBoardThemeError(); runBoardThemeAction("open"); reportFocusState();
}
function closeBoardThemeEditor() { if (!themeClose.disabled) themeEditor.close(); }
themeEditor.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeBoardThemeEditor(); } });
themeEditor.addEventListener("cancel", (e) => { e.preventDefault(); closeBoardThemeEditor(); });
themeEditor.addEventListener("close", () => {
  if (themeEditor.open) return;
  clearTimeout(themePreviewTimer); themePending = themePreview = undefined; themePreviewRequest = 0; render(); reportFocusState();
});
function boardThemePreview() {
  if (!themeEditor.open) return;
  const hc = isHighContrast();
  if (hc !== themeEditorContrast) {
    themeEditorContrast = hc; themeContrast.hidden = !hc; themePreview = undefined;
    if (themeDraft) requestBoardThemePreview();
  }
  return themePreview;
}
function runBoardThemeAction(action, payload = {}) {
  themePending = { action, request: ++themeRequest };
  setBoardThemeBusy(true); showBoardThemeError();
  themeStatus.textContent = action === "open" ? "Loading themes…" : "";
  send("boardTheme", { ...themePending, ...payload });
}
function requestBoardThemePreview() {
  clearTimeout(themePreviewTimer);
  const request = themePreviewRequest = ++themeRequest;
  themePreviewTimer = setTimeout(() => { if (themeEditor.open) send("boardTheme", { action: "preview", request, legacy: themeDraft.legacy, properties: themeDraft.properties }); }, 40);
}
function syncBoardThemeChoices() {
  fillSelect(themeChoice, [["", "Default theme"], ...themeCatalog.library.themes.map(({ id, theme }) => [id, theme.name]), ...(themeDraft.unsaved ? [["draft", "Unsaved theme"]] : [])]);
  themeChoice.value = themeDraft.unsaved ? "draft" : themeDraft.id;
}
function setBoardThemeDraft({ id = "", name = "", properties, legacy = false, unsaved = false }) {
  themeDraft = { id, legacy, unsaved, properties: { ...properties } };
  themeName.value = name; syncBoardThemeChoices(); syncBoardThemeInputs(); showBoardThemeError();
  themeStatus.textContent = "Previewing on this board";
  if (legacy && themeCatalog.seed.capture.length && !isHighContrast()) setBoardThemeBusy(true);
  requestBoardThemePreview();
}
function loadBoardTheme(id) {
  if (id === "draft") return;
  const saved = themeCatalog.library.themes.find((row) => row.id === id);
  setBoardThemeDraft(saved ? { id, ...saved.theme } : { properties: themeCatalog.seed.properties, legacy: true });
}
function syncBoardThemeSaveLabel() {
  const saved = themeCatalog.library.themes.find((row) => row.id === themeDraft.id)?.theme;
  themeSave.textContent = saved && themeName.value === saved.name && JSON.stringify(themeDraft.properties) === JSON.stringify(saved.properties) ? "Use theme" : "Save theme";
}
function duplicateBoardTheme() {
  const base = themeName.value.trim() || "Default theme", names = new Set(themeCatalog.library.themes.map((r) => r.theme.name.toLowerCase()));
  let suffix = " copy", name = base.slice(0, themeCatalog.nameLimit - suffix.length) + suffix;
  for (let n = 2; names.has(name.toLowerCase()); n++) { suffix = ` copy ${n}`; name = base.slice(0, themeCatalog.nameLimit - suffix.length) + suffix; }
  setBoardThemeDraft({ ...themeDraft, id: "", name, unsaved: true });
  themeName.focus(); themeName.select();
}
function buildBoardThemeInputs() {
  themeInputs.clear();
  const groups = new Map();
  for (const [key, spec] of Object.entries(themeCatalog.controls)) {
    const id = `board-theme-${key}`;
    const input = spec.enum
      ? el("select", { id }, ...optList([["", "Default"], ...spec.enum.map((v) => [v, v[0].toUpperCase() + v.slice(1)])]))
      : el("input", spec.type === "integer"
        ? { id, type: "number", min: spec.minimum, max: spec.maximum, step: 1, placeholder: "Default" }
        : { id, type: "text", maxLength: spec.maxLength ?? 9, placeholder: "Default", spellcheck: false });
    const color = spec["x-control"] === "color" ? el("input", { type: "color", ariaLabel: spec.title, title: spec.title }) : undefined;
    const entry = { input, color, spec };
    themeInputs.set(key, entry);
    input.oninput = () => updateBoardThemeField(key, entry);
    if (color) color.oninput = () => { input.value = color.value + (themeDraft.properties[key]?.slice(7) ?? ""); updateBoardThemeField(key, entry); };
    const control = field(spec.title, color ? el("span", { className: "theme-color" }, color, input) : input);
    if (color) control.querySelector("label").htmlFor = id;
    const group = spec["x-group"];
    if (!groups.has(group)) groups.set(group, el("details", { className: "theme-group", open: group === "Colors" }, el("summary", { textContent: group }), el("div", { className: "theme-grid" })));
    groups.get(group).lastElementChild.append(control);
  }
  groupsBox.replaceChildren(...groups.values());
}
function syncBoardThemeInputs() {
  for (const [key, { input }] of themeInputs) { input.value = themeDraft.properties[key] ?? ""; input.setCustomValidity(""); input.removeAttribute("aria-invalid"); }
  themeName.setCustomValidity(""); syncBoardThemeSaveLabel();
}
function updateBoardThemeField(key, { input, color, spec }) {
  showBoardThemeError();
  const value = input.value.trim(), matched = !spec.pattern || new RegExp(spec.pattern).exec(value)?.[0] === value;
  input.setCustomValidity(!value || matched ? "" : color ? "Use #RRGGBB or #RRGGBBAA." : "Enter a comma-separated font stack.");
  input.setAttribute("aria-invalid", String(!input.validity.valid));
  if (!input.validity.valid) return;
  if (value === "") delete themeDraft.properties[key];
  else themeDraft.properties[key] = spec.type === "integer" ? input.valueAsNumber : value;
  if (color && value) color.value = value.slice(0, 7);
  themeDraft.legacy = false; syncBoardThemeSaveLabel(); requestBoardThemePreview();
}
function sampleBoardThemeColors(capture) {
  const probe = el("span", { hidden: true }), canvas = el("canvas", { width: 1, height: 1 }), ctx = canvas.getContext("2d", { willReadFrequently: true });
  boardRoot.append(probe);
  for (const [key, { input, color }] of themeInputs) {
    if (!color) continue;
    let value = themeDraft.properties[key];
    if (!value && ctx) {
      probe.style.color = `var(${themeCatalog.colorTokens[key]})`;
      ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = getComputedStyle(probe).color; ctx.fillRect(0, 0, 1, 1);
      const rgba = [...ctx.getImageData(0, 0, 1, 1).data];
      if (rgba[3] === 255) rgba.pop();
      value = "#" + rgba.map((n) => n.toString(16).padStart(2, "0")).join("");
      if (capture.includes(key)) input.value = themeDraft.properties[key] = value;
    }
    color.value = (value || "#000000").slice(0, 7);
  }
  probe.remove();
}
function submitBoardTheme(action) {
  if (themePending || !themeDraft) return;
  const name = themeName.value.trim() || (action === "export" ? "Default theme" : "");
  themeName.required = action === "save";
  themeName.setCustomValidity(name ? "" : "Enter a theme name.");
  const invalid = [themeName, ...[...themeInputs.values()].map(({ input }) => input)].find((input) => !input.checkValidity());
  if (invalid) { const group = invalid.closest("details"); if (group) group.open = true; invalid.reportValidity(); invalid.focus(); return; }
  runBoardThemeAction(action, { id: themeDraft.id, theme: { version: themeCatalog.version, name, properties: themeDraft.properties } });
}
themeName.oninput = () => { themeName.setCustomValidity(""); showBoardThemeError(); syncBoardThemeSaveLabel(); };
function applyBoardThemeResult(result) {
  if (!themeEditor.open) return;
  if (result.action === "preview") {
    if (result.request !== themePreviewRequest) return;
    if (themeFields.disabled && !themePending) { setBoardThemeBusy(false); themeChoice.focus(); }
    if (result.error) { showBoardThemeError(result.error); return; }
    if (!themeDraft || !themeCatalog) return;
    themePreview = result.preview; render();
    sampleBoardThemeColors(themeDraft.legacy && !isHighContrast() ? themeCatalog.seed.capture : []);
    return;
  }
  if (result.request !== themePending?.request) return;
  themePending = undefined; setBoardThemeBusy(false);
  themeStatus.textContent = themeDraft ? "Previewing on this board" : "";
  if (result.error) {
    showBoardThemeError(result.error);
    if (result.error.startsWith("name:")) themeName.focus();
    else if (result.action === "import") themeImport.focus();
    else if (result.action === "export") themeExport.focus();
    else if (themeCatalog) themeSave.focus();
    else setBoardThemeBusy(true);
    return;
  }
  if (result.action === "open") {
    themeCatalog = result; themeName.maxLength = result.nameLimit; buildBoardThemeInputs(); loadBoardTheme(result.library.active);
    if (!themeFields.disabled) themeChoice.focus();
  } else if (result.imported) { setBoardThemeDraft({ ...result.imported, unsaved: true }); themeName.focus(); }
  else if (result.exported) { themeStatus.textContent = "Theme exported."; themeExport.focus(); }
  else if (result.library) {
    themeCatalog.library = result.library; loadBoardTheme(result.library.active);
    themeStatus.textContent = result.action === "restore" ? "Default theme restored." : "Theme saved.";
    if (!themeFields.disabled) themeChoice.focus();
  } else if (result.action === "import") themeImport.focus();
  else if (result.action === "export") themeExport.focus();
}
