/** Editor group placement for provider conversation tabs (F196, settings `entomatical.openTabs.*`). */
export type TabProvider = "claude" | "codex" | "antigravity";
export const TAB_PLACES = ["otherTabs", "first", "active", "right"] as const;

type Tab = { input?: unknown };
type Group = { viewColumn: number; isActive: boolean; activeTab?: Tab; tabs: readonly Tab[] };

/** vscode.ViewColumn.Beside */
export const BESIDE = -2;

const CONVERSATION = /(^|-)(claudeVSCodePanel|chatgpt\.conversationEditor|jetski-web\.editor|entomatical\.antigravityTab|grok\.conversation)$/;
const BOARD = /(^|-)entomatical\.boardTab$/;
const is = (kind: RegExp, tab: Tab | undefined) => kind.test(String((tab?.input as { viewType?: unknown } | undefined)?.viewType ?? ""));

function most(groups: readonly Group[], count: (g: Group) => number): Group | undefined {
  let best: Group | undefined;
  for (const g of groups) if (count(g) > (best ? count(best) : 0) || (best && g.isActive && count(g) === count(best))) best = g;
  return best;
}

export function tabColumn(groups: readonly Group[] | undefined, place: unknown, automatic = false): number | undefined {
  if (!groups?.length) return undefined;
  if (groups.length === 1 && !groups[0].tabs.length) return groups[0].viewColumn;
  const active = groups.find((g) => g.isActive) ?? groups[0];
  if (place === "first") return 1;
  if (place === "active") return active.viewColumn;
  if (place === "right") return groups.length > 1 ? Math.max(...groups.map((g) => g.viewColumn)) : BESIDE;
  const showsBoard = (g: Group) => is(BOARD, g.activeTab);
  const home = most(groups, (g) => g.tabs.filter((t) => is(CONVERSATION, t)).length);
  if (home && !(automatic && showsBoard(home))) return home.viewColumn;
  const free = groups.filter((g) => !showsBoard(g));
  if (!free.length) return BESIDE;
  return (most(free, (g) => g.tabs.length) ?? free[0]).viewColumn;
}
