import { AGENT_KEYS, presetAgentColors, presetPalette, resolveAppearance, type Read, type ThemeKind } from "./appearance";

interface ThemeControl { title: string; "x-group": string; "x-control"?: "color" | "font"; type: "string" | "integer"; pattern?: string; maxLength?: number; enum?: string[]; minimum?: number; maximum?: number }
const schema = require("../media/board/theme.schema.json") as {
  properties: { version: { const: 1 }; name: { minLength: number; maxLength: number; pattern: string }; properties: { properties: Record<string, ThemeControl> } };
};
export const THEME_CONTROLS = schema.properties.properties.properties;
export const THEME_NAME_LIMIT = schema.properties.name.maxLength;
export const THEME_VERSION = schema.properties.version.const;
export const THEME_SETTING = "appearance.boardThemes";
export const THEME_FILE_LIMIT = 64 * 1024;

type Properties = Record<string, string | number>;
export interface BoardTheme { version: typeof THEME_VERSION; name: string; properties: Properties }
interface SavedTheme { id: string; theme: BoardTheme }
export interface BoardThemes { active: string; themes: SavedTheme[] }

const settings: Record<string, string> = {
  boardBackground: "uiColors.boardBackground", cardBackground: "uiColors.cardBackground", popupBackground: "uiColors.popupBackground",
  text: "uiColors.text", mutedText: "uiColors.mutedText", titleText: "uiColors.titleText", border: "uiColors.border",
  accent: "uiColors.accent", accentText: "uiColors.accentText", focus: "uiColors.focus", link: "uiColors.link", error: "uiColors.error",
  needsYou: "statusColors.needsYou", review: "statusColors.review", running: "statusColors.running", queued: "statusColors.queued", done: "statusColors.done",
  claude: "agentColors.claude", codex: "agentColors.codex", grok: "agentColors.grok", antigravity: "agentColors.antigravity",
  density: "appearance.density", cornerRadius: "appearance.cornerRadius", fontFamily: "appearance.fontFamily", monoFontFamily: "appearance.monoFontFamily",
  scale: "appearance.scale", composerWidth: "appearance.composerWidth", statusStripeWidth: "appearance.statusStripeWidth",
  providerEdgeWidth: "appearance.providerEdgeWidth", needsYouTint: "appearance.needsYouTint",
};
const bySetting = new Map(Object.entries(settings).map(([p, s]) => [s, p]));
const extraColors: Record<string, string> = { columnBackground: "--theme-column", inputBackground: "--input", accentHover: "--btn-hover", hoverBackground: "--theme-hover", selectionBackground: "--selbg" };
export const THEME_COLOR_TOKENS: Record<string, string> = {
  boardBackground: "--bg", columnBackground: "--bg", cardBackground: "--card", popupBackground: "--raise", inputBackground: "--input",
  text: "--fg", mutedText: "--muted", titleText: "--strong", border: "--hair", accent: "--btn", accentText: "--btn-fg", accentHover: "--btn-hover",
  hoverBackground: "--sec", selectionBackground: "--selbg", focus: "--focus", link: "--link", error: "--err",
  needsYou: "--needs", review: "--review", running: "--running", queued: "--queued", done: "--done",
  claude: "--claude-color", codex: "--codex-color", grok: "--grok-color", antigravity: "--antigravity-color",
};
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const matches = (v: string, pattern: string) => new RegExp(pattern).exec(v)?.[0] === v;

function propertyError(value: unknown, c: ThemeControl): string | undefined {
  if (c.type === "integer") {
    if (typeof value !== "number" || !Number.isInteger(value) || value < c.minimum! || value > c.maximum!) return `use a whole number from ${c.minimum} to ${c.maximum}.`;
  } else if (c.enum) {
    if (typeof value !== "string" || !c.enum.includes(value)) return `choose ${c.enum.join(", ")}.`;
  } else if (typeof value !== "string" || (c.maxLength && value.length > c.maxLength) || (c.pattern && !matches(value, c.pattern))) {
    return c["x-control"] === "color" ? "use #RRGGBB or #RRGGBBAA." : `use a comma-separated font stack of up to ${c.maxLength} characters.`;
  }
}

export function validateThemeProperties(value: unknown): Properties {
  if (!record(value)) throw new Error("properties: use an object.");
  const properties: Properties = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!Object.hasOwn(THEME_CONTROLS, key)) throw new Error(`properties.${key}: unknown property.`);
    const error = propertyError(entry, THEME_CONTROLS[key]);
    if (error) throw new Error(`properties.${key}: ${error}`);
    properties[key] = entry as string | number;
  }
  return properties;
}

export function validateBoardTheme(value: unknown): BoardTheme {
  if (!record(value)) throw new Error("A theme file must contain a JSON object.");
  for (const key of Object.keys(value)) if (!Object.hasOwn(schema.properties, key)) throw new Error(`${key}: unknown field.`);
  if (value.version !== THEME_VERSION) throw new Error(`version: expected ${THEME_VERSION}.`);
  const name = value.name;
  if (typeof name !== "string" || !matches(name, schema.properties.name.pattern) || [...name].length > THEME_NAME_LIMIT) {
    throw new Error(`name: enter a theme name up to ${THEME_NAME_LIMIT} characters.`);
  }
  return { version: THEME_VERSION, name: name.trim(), properties: validateThemeProperties(value.properties) };
}

export function readBoardThemes(value: unknown): BoardThemes {
  const themes: SavedTheme[] = [];
  if (record(value) && Array.isArray(value.themes)) {
    for (const row of value.themes) {
      if (!record(row) || typeof row.id !== "string" || !row.id.trim() || themes.some((t) => t.id === row.id)) continue;
      try { themes.push({ id: row.id, theme: validateBoardTheme(row.theme) }); } catch { /* malformed entry */ }
    }
  }
  const active = record(value) && typeof value.active === "string" && themes.some((r) => r.id === value.active) ? value.active : "";
  return { active, themes };
}

export function changeBoardTheme(library: BoardThemes, action: unknown, id: unknown, value: unknown, newId: () => string): BoardThemes {
  if (action === "restore") return { ...library, active: "" };
  if (action !== "save") throw new Error("Unknown theme action.");
  const theme = validateBoardTheme(value), prev = library.themes.find((r) => r.id === id);
  if (id && !prev) throw new Error("This theme is no longer in the library.");
  if (library.themes.some((r) => r !== prev && r.theme.name.toLowerCase() === theme.name.toLowerCase())) throw new Error("name: a saved theme already uses this name.");
  const active = prev?.id ?? newId(), entry = { id: active, theme };
  return { active, themes: prev ? library.themes.map((r) => r === prev ? entry : r) : [...library.themes, entry] };
}

export function currentThemeSeed(read: Read, kind: ThemeKind) {
  const palette = presetPalette(read, kind), properties: Properties = {}, capture: string[] = [];
  for (const [key, setting] of Object.entries(settings)) {
    const control = THEME_CONTROLS[key], sv = read(setting);
    const val = (typeof sv === "string" ? sv.trim() : sv) || (control["x-control"] === "color" ? palette?.[key as keyof NonNullable<typeof palette>] : undefined);
    const effective = sv === 0 ? 0 : val;
    if (effective === undefined || effective === "" || (key === "cornerRadius" && effective === 6)) continue;
    if (!propertyError(effective, control)) properties[key] = effective as string | number;
    else if (control["x-control"] === "color" && typeof effective === "string") capture.push(key);
  }
  return { properties, capture };
}

export function resolveBoardTheme(read: Read, kind: ThemeKind, properties: Properties | undefined, legacyAgentColors: () => Partial<Record<(typeof AGENT_KEYS)[number], string>>) {
  if (!properties) return { appearance: resolveAppearance(read, kind), agentColors: { ...presetAgentColors(read, kind), ...legacyAgentColors() } };
  const themeRead: Read = (setting) => {
    if (setting === "appearance.colorPreset") return undefined;
    const key = bySetting.get(setting);
    if (!key) return read(setting);
    if (kind === "hc" && (THEME_CONTROLS[key]["x-control"] === "color" || key === "statusStripeWidth")) return undefined;
    return properties[key];
  };
  const appearance = resolveAppearance(themeRead, kind);
  const agentColors = Object.fromEntries(AGENT_KEYS.flatMap((key) => (kind !== "hc" && typeof properties[key] === "string" ? [[key, properties[key]]] : [])));
  const { vars, data } = appearance;
  data.boardTheme = "1";
  if (kind !== "hc") {
    for (const [key, token] of Object.entries(extraColors)) if (typeof properties[key] === "string") vars[token] = properties[key];
    if (properties.border !== undefined) vars["--inb"] = String(properties.border);
    if (properties.cardBackground !== undefined) data.themeCard = "1";
    if (properties.selectionBackground !== undefined) data.themeSelection = "1";
    if (properties.borderWidth !== undefined) { vars["--theme-border-width"] = `${properties.borderWidth}px`; data.themeBorder = "1"; }
    if (properties.hoverBackground !== undefined) data.themeHover = "1";
    if (properties.focus !== undefined) data.themeFocus = "1";
  }
  if (properties.cornerRadius === 6) {
    vars["--r-card"] = "6px"; vars["--r-ctl"] = "4px"; vars["--r-pop"] = "8px"; data.radius = "1";
  }
  return { appearance, agentColors };
}
