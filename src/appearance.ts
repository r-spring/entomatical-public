/**
 * F178 (7 December 2026, card 8564c1): the board's appearance settings, resolved into one object the board webview applies
 * (applyAppearance in media/board/ui.js). Every table row is one setting; a default leaves the board exactly as it was.
 * See docs/plans/2026-12-07-appearance-settings.md for the audit behind the list.
 *
 * - colors: a user colour (or the colour preset's, outside high contrast) for each CSS custom property the board's pieces read.
 *   The webview checks each value with CSS.supports and skips one it does not accept.
 * - vars: other CSS custom properties (sizes, fonts, terminal options), set only when the setting differs from its default.
 * - data: data-* attributes on body. The stylesheets key every shape rule on one, so nothing changes until a setting does.
 * - numbers: what the board's scripts read (the narrow-layout width, the stale and quiet minutes, the recent prompts).
 */

export type ThemeKind = "dark" | "light" | "hc";
/** Reads one setting under "entomatical." (vscode.WorkspaceConfiguration.get, or a stand-in in tests). */
export type Read = (key: string) => unknown;

export interface ColorEntry { value: string; vars: string[]; derive?: Record<string, string>; flag?: string }
export interface Appearance {
  colors: ColorEntry[];
  vars: Record<string, string>;
  data: Record<string, string>;
  numbers: { narrowWidth: number; staleMinutes: number; quietMinutes: number; quietWarnMinutes: number; recentPrompts: number };
}

/** Colour settings: the setting, the custom properties it sets, whether it is a surface (left to the theme in high contrast, whose
 *  rules make fills transparent and borders the contrast colour), derived properties ($ is the colour) and a body flag. */
const COLORS: ReadonlyArray<{ key: string; vars: string[]; surface?: boolean; derive?: Record<string, string>; flag?: string }> = [
  { key: "statusColors.needsYou", vars: ["--needs", "--status-needs-input"] },
  { key: "statusColors.review", vars: ["--review", "--status-review"] },
  { key: "statusColors.running", vars: ["--running", "--status-running"] },
  { key: "statusColors.queued", vars: ["--queued", "--status-queued"] },
  { key: "statusColors.done", vars: ["--done", "--status-done"] },
  { key: "uiColors.accent", vars: ["--btn", "--accent"], derive: { "--btn-hover": "color-mix(in srgb, $ 85%, var(--strong))" }, flag: "accent" },
  { key: "uiColors.accentText", vars: ["--btn-fg"], flag: "accentText" },
  { key: "uiColors.boardBackground", vars: ["--side", "--editor"], surface: true },
  { key: "uiColors.cardBackground", vars: ["--card-side", "--card-ed"], surface: true },
  { key: "uiColors.popupBackground", vars: ["--raise"], surface: true },
  { key: "uiColors.border", vars: ["--hair", "--line"], derive: { "--hair2": "color-mix(in srgb, $ 70%, var(--fg))", "--sec-b": "color-mix(in srgb, $ 80%, var(--fg))" }, surface: true },
  { key: "uiColors.text", vars: ["--text", "--fg"], flag: "text" },
  { key: "uiColors.mutedText", vars: ["--text-muted", "--muted"] },
  { key: "uiColors.titleText", vars: ["--strong"] },
  { key: "uiColors.link", vars: ["--link"], flag: "link" },
  { key: "uiColors.focus", vars: ["--focus"], derive: { "--selbg": "color-mix(in srgb, $ 16%, transparent)" }, flag: "focus" },
  { key: "uiColors.error", vars: ["--err"], flag: "error" },
  { key: "uiColors.bypass", vars: ["--bypass"] },
  { key: "activityColors.read", vars: ["--act-read"] },
  { key: "activityColors.edit", vars: ["--act-edit"] },
  { key: "activityColors.shell", vars: ["--act-shell"] },
  { key: "activityColors.test", vars: ["--act-test"] },
  { key: "activityColors.web", vars: ["--act-web"] },
  { key: "activityColors.agent", vars: ["--act-agent"] },
];

/** Number settings. var: the custom property (value plus unit; scale is a factor); data: the body flag; num: a script number. */
const NUMBERS: ReadonlyArray<{ key: string; def: number; min: number; max: number; int?: boolean; var?: string; unit?: string; data?: string; num?: keyof Appearance["numbers"] }> = [
  { key: "appearance.narrowWidth", def: 720, min: 300, max: 4000, int: true, num: "narrowWidth" },
  { key: "appearance.drawerWidth", def: 440, min: 260, max: 2000, int: true, var: "--drawer-w", unit: "px", data: "drawer" },
  { key: "appearance.composerWidth", def: 740, min: 360, max: 2000, int: true, var: "--composer-w", unit: "px", data: "composer" },
  { key: "appearance.inboxListWidth", def: 0, min: 0, max: 2000, int: true, var: "--inbox-list-w", unit: "px", data: "inboxList" },
  { key: "appearance.focusSideWidth", def: 0, min: 0, max: 2000, int: true, var: "--focus-side-w", unit: "px", data: "focusSide" },
  { key: "appearance.cornerRadius", def: 6, min: 0, max: 24, int: true, var: "--r-card", unit: "px", data: "radius" },
  { key: "appearance.statusStripeWidth", def: 3, min: 0, max: 12, int: true, var: "--stripe-w", unit: "px", data: "stripe" },
  { key: "appearance.providerEdgeWidth", def: 2, min: 0, max: 8, int: true, var: "--edge-h", unit: "px", data: "edge" },
  { key: "appearance.needsYouTint", def: 8, min: 0, max: 60, int: true, var: "--needs-tint", unit: "%", data: "tint" },
  { key: "appearance.tileTitleLines", def: 2, min: 1, max: 8, int: true, var: "--tile-lines", unit: "", data: "tileLines" },
  { key: "appearance.scale", def: 100, min: 50, max: 250, int: true, data: "scale" },
  { key: "cards.staleAfterMinutes", def: 60, min: 1, max: 43200, int: true, num: "staleMinutes" },
  { key: "cards.quietAfterMinutes", def: 10, min: 1, max: 1440, int: true, num: "quietMinutes" },
  { key: "cards.quietWarnMinutes", def: 20, min: 1, max: 1440, int: true, num: "quietWarnMinutes" },
  { key: "cards.recentPrompts", def: 3, min: 1, max: 500, int: true, num: "recentPrompts" },
  { key: "cardTerminal.fontSize", def: 12, min: 6, max: 48, var: "--term-font-size", unit: "" },
  { key: "cardTerminal.lineHeight", def: 1, min: 1, max: 3, var: "--term-line-height", unit: "" },
  { key: "cardTerminal.scrollback", def: 1000, min: 0, max: 200000, int: true, var: "--term-scrollback", unit: "" },
  { key: "cardTerminal.height", def: 400, min: 120, max: 4000, int: true, var: "--term-height", unit: "px", data: "termHeight" },
];

/** Text settings: a font family or a choice, sent as a custom property when not empty (or not its default). */
const TEXTS: ReadonlyArray<{ key: string; var: string; def?: string; allowed?: string[]; data?: string }> = [
  { key: "appearance.fontFamily", var: "--font-ui", data: "font" },
  { key: "appearance.monoFontFamily", var: "--font-mono" },
  { key: "cardTerminal.fontFamily", var: "--term-font-family" },
  { key: "cardTerminal.cursorStyle", var: "--term-cursor", def: "block", allowed: ["block", "underline", "bar"] },
];

/** Parts of the board that can be hidden (appearance.show.*); a hidden part is listed in body's data-hide. */
export const SHOW_PARTS = ["ages", "pinMarks", "providerBadges", "providerStrip", "agentKey"] as const;

export const DENSITIES = ["compact", "comfortable", "spacious"] as const;

/** Colour presets: status and agent colours for dark and light themes. High contrast themes keep their own colours. */
type Palette = { needsYou: string; review: string; running: string; queued: string; done: string; claude: string; codex: string; grok: string; antigravity: string };
export const COLOR_PRESETS: ReadonlyArray<{ id: string; label: string; detail: string; dark?: Palette; light?: Palette }> = [
  { id: "theme", label: "Follow VS Code", detail: "The status colors of your VS Code theme and the built-in agent colors." },
  {
    id: "vivid", label: "Vivid", detail: "Saturated status and agent colors.",
    dark: { needsYou: "#ff8c1a", review: "#3ddc84", running: "#3d9bff", queued: "#9aa4b2", done: "#6b7280", claude: "#ff7a45", codex: "#2f9bff", grok: "#22c55e", antigravity: "#c084fc" },
    light: { needsYou: "#c2410c", review: "#15803d", running: "#1d4ed8", queued: "#6b7280", done: "#9ca3af", claude: "#c2410c", codex: "#0369a1", grok: "#15803d", antigravity: "#7e22ce" },
  },
  {
    id: "soft", label: "Soft", detail: "Pastel status and agent colors.",
    dark: { needsYou: "#f4b183", review: "#a8d5ba", running: "#9cc3f5", queued: "#b8bcc4", done: "#7d838c", claude: "#f0a58a", codex: "#93c5fd", grok: "#a7d7b0", antigravity: "#d4bff9" },
    light: { needsYou: "#b4622d", review: "#3f7f55", running: "#3b6fb6", queued: "#7b8089", done: "#a1a6ad", claude: "#b5603f", codex: "#3a73b0", grok: "#3f7f55", antigravity: "#7c5cb8" },
  },
  {
    // The hues of the Okabe-Ito palette (Okabe and Ito, "Color Universal Design", 2008), told apart with the common forms of
    // colour blindness; a few are darkened on light themes and lightened on dark ones so their text stays readable.
    id: "colorblind", label: "Color-blind safe", detail: "Okabe-Ito hues, which stay distinct with the common forms of color blindness.",
    dark: { needsYou: "#e69f00", review: "#009e73", running: "#56b4e9", queued: "#999999", done: "#6e6e6e", claude: "#d55e00", codex: "#4a9fe0", grok: "#f0e442", antigravity: "#cc79a7" },
    light: { needsYou: "#b86e00", review: "#007a5a", running: "#0072b2", queued: "#6e6e6e", done: "#9a9a9a", claude: "#b84a00", codex: "#005a8c", grok: "#8a7f00", antigravity: "#a8558a" },
  },
  {
    id: "mono", label: "Monochrome", detail: "Shades of gray; Needs you is the brightest (the darkest on light themes).",
    dark: { needsYou: "#f5f5f5", review: "#c8c8c8", running: "#a8a8a8", queued: "#808080", done: "#5c5c5c", claude: "#d0d0d0", codex: "#b0b0b0", grok: "#909090", antigravity: "#707070" },
    light: { needsYou: "#111111", review: "#333333", running: "#555555", queued: "#777777", done: "#9a9a9a", claude: "#222222", codex: "#444444", grok: "#666666", antigravity: "#888888" },
  },
];
const PRESET_STATUS: Record<string, keyof Palette> = {
  "statusColors.needsYou": "needsYou", "statusColors.review": "review", "statusColors.running": "running",
  "statusColors.queued": "queued", "statusColors.done": "done",
};
export const AGENT_KEYS = ["claude", "codex", "grok", "antigravity"] as const;

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const clamp = (v: unknown, row: { def: number; min: number; max: number; int?: boolean }) => {
  const n = typeof v === "number" && Number.isFinite(v) ? v : row.def;
  const c = Math.max(row.min, Math.min(row.max, n));
  return row.int ? Math.round(c) : Math.round(c * 100) / 100;
};

/** The colour preset's palette for this theme kind, or none (Follow VS Code, an unknown preset, or a high contrast theme). */
export function presetPalette(read: Read, kind: ThemeKind): Palette | undefined {
  if (kind === "hc") return undefined;
  const preset = COLOR_PRESETS.find((p) => p.id === text(read("appearance.colorPreset")));
  return kind === "light" ? preset?.light : preset?.dark;
}

/** The agent colours the preset gives, for the agentColors state key; the user's own agentColors.* still win over them. */
export function presetAgentColors(read: Read, kind: ThemeKind): Partial<Record<(typeof AGENT_KEYS)[number], string>> {
  const p = presetPalette(read, kind);
  return p ? Object.fromEntries(AGENT_KEYS.map((k) => [k, p[k]])) : {};
}

export function resolveAppearance(read: Read, kind: ThemeKind): Appearance {
  const palette = presetPalette(read, kind);
  const colors: ColorEntry[] = [];
  const vars: Record<string, string> = {};
  const data: Record<string, string> = {};
  for (const row of COLORS) {
    if (row.surface && kind === "hc") continue;
    const own = text(read(row.key));
    const value = own || (palette && PRESET_STATUS[row.key] ? palette[PRESET_STATUS[row.key]] : "");
    if (!value) continue;
    const derive = kind === "hc" && row.key === "uiColors.focus" ? undefined : row.derive;
    colors.push({ value, vars: row.vars, ...(derive ? { derive } : {}), ...(row.flag ? { flag: row.flag } : {}) });
  }
  const numbers: Appearance["numbers"] = { narrowWidth: 720, staleMinutes: 60, quietMinutes: 10, quietWarnMinutes: 20, recentPrompts: 3 };
  for (const row of NUMBERS) {
    const n = clamp(read(row.key), row);
    if (row.num) numbers[row.num] = n;
    if (row.key === "appearance.needsYouTint" && kind === "hc") continue;
    if (n === row.def) continue;
    if (row.key === "appearance.scale") vars["--ui-scale"] = String(n / 100);
    else if (row.var) vars[row.var] = `${n}${row.unit ?? ""}`;
    if (row.data) data[row.data] = row.key === "appearance.needsYouTint" && n === 0 ? "0" : "1";
  }
  numbers.quietWarnMinutes = Math.max(numbers.quietMinutes, numbers.quietWarnMinutes);
  if (vars["--r-card"]) {
    // Buttons, chips and fields take two thirds of the card radius; pop-ups and drawers two pixels more.
    const r = clamp(read("appearance.cornerRadius"), { def: 6, min: 0, max: 24, int: true });
    vars["--r-ctl"] = `${Math.round((r * 2) / 3)}px`;
    vars["--r-pop"] = `${r + 2}px`;
  }
  for (const row of TEXTS) {
    const v = text(read(row.key));
    if (!v || v === row.def || (row.allowed && !row.allowed.includes(v))) continue;
    vars[row.var] = v;
    if (row.data) data[row.data] = "1";
  }
  const density = text(read("appearance.density"));
  if (density === "compact" || density === "spacious") data.density = density;
  if (read("appearance.animations") === false) data.motion = "off";
  const hidden = SHOW_PARTS.filter((part) => read(`appearance.show.${part}`) === false);
  if (hidden.length) data.hide = hidden.join(" ");
  return { colors, vars, data, numbers };
}

/** Every setting this module reads, for Reset appearance and the Settings search (prefixes under "entomatical."). */
export const APPEARANCE_KEYS: readonly string[] = [
  "appearance.colorPreset", "appearance.density", "appearance.animations", "appearance.fontFamily", "appearance.monoFontFamily",
  ...COLORS.map((c) => c.key),
  ...NUMBERS.map((n) => n.key),
  ...TEXTS.map((t) => t.key).filter((k) => !k.startsWith("appearance.")),
  ...SHOW_PARTS.map((p) => `appearance.show.${p}`),
  ...AGENT_KEYS.map((k) => `agentColors.${k}`),
  "usageMeter.warningThreshold", "usageMeter.criticalThreshold", "usageMeter.okColor", "usageMeter.warningColor", "usageMeter.criticalColor",
];
/** The settings prefixes that redraw the board when they change. */
export const APPEARANCE_SECTIONS = ["entomatical.appearance", "entomatical.statusColors", "entomatical.uiColors", "entomatical.activityColors", "entomatical.cardTerminal", "entomatical.cards"] as const;
