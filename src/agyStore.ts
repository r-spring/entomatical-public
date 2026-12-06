/**
 * Where agy keeps an Antigravity conversation, read so a card can open the same conversation again (F131, 6 December 2026).
 *
 * Seen with agy 1.5.25 and the Antigravity extension 1.14.0 on Windows, 5 and 6 December 2026 (docs/evidence/parity-win-2026-12-06/F131.md):
 *   - agy has one store per "app data dir" under ~/.gemini: `antigravity-cli` for its terminal and `agy acp`, `antigravity` for the
 *     server the editor extension runs for a window (`agy --hub --app_data_dir=antigravity`). A conversation is `conversations/<id>.db`
 *     there, and `conversation_summaries.db` beside that folder has one row for it (step_count, last_modified_time, workspace_uris).
 *   - `agy --conversation=<id>` opens a conversation of the terminal's own store again, with everything in it; an id the store does not
 *     hold ends agy with "conversation … not found". `agy --continue` takes the store's most recent conversation whatever the folder,
 *     so it is never used.
 *   - `agy --app_data_dir=antigravity --conversation=<id>` opens a conversation the panel started, in a terminal. While the window's
 *     server has it too, agy says "Conversation already open" there and goes on; what is typed is answered and stored.
 *   - agy asks its first-run questions (a colour scheme, then what to import) in every store whose `cache/onboarding.json` does not
 *     say `onboardingComplete`, before it opens the conversation it was started for. Only agy's terminal writes that file, so the
 *     panel's store does not have it until a terminal has been through the questions there (agyPastWelcome).
 *   - A terminal started with `--log-file=<file>` writes "Created conversation <id>" there as it starts, before its folder-trust
 *     question is answered. An interactive terminal's row names no folder; the store's `cache/last_conversations.json` names the
 *     last conversation of each folder a terminal ran in.
 *   - A window's server reads a conversation once. After a terminal has added to it, the server still answers with what it read, and
 *     a turn sent there goes on from that older copy (LoadTrajectory changes nothing). Only a server that has not read the
 *     conversation, as after a window reload, sees what the terminal added.
 * None of this is a documented interface: every read is checked, and what cannot be read is "unknown", never "not there".
 */
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { normalFolder } from "./providerPanel";
import { sqlite } from "./providerUsage";

/** The store of the server the Antigravity extension runs for a window: the panel's conversations. */
export const AGY_HUB_STORE = "antigravity";
/** The store of agy's own terminal and of `agy acp`. */
export const AGY_CLI_STORE = "antigravity-cli";
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const LOG_SCAN = 256 * 1024;

export const agyStoreDir = (store: string, home = os.homedir()) => path.join(home, ".gemini", store);

/** The conversation's file in a store, while the store still holds it. */
export function agyConversationFile(store: string, id: string, home?: string): string | undefined {
  if (!ID.test(id)) return undefined;
  const file = path.join(agyStoreDir(store, home), "conversations", `${id}.db`);
  try { return fs.statSync(file).isFile() ? file : undefined; } catch { return undefined; }
}

/** When the conversation's file, or the journal SQLite keeps beside it, last changed. */
export function agyConversationChanged(store: string, id: string, home?: string): number | undefined {
  const file = agyConversationFile(store, id, home);
  if (!file) return undefined;
  let at = 0;
  for (const f of [file, `${file}-wal`]) { try { at = Math.max(at, fs.statSync(f).mtimeMs); } catch { /* no journal */ } }
  return at || undefined;
}

type Row = { conversation_id?: unknown; step_count?: unknown; last_modified_time?: unknown; last_user_input_time?: unknown; workspace_uris?: unknown };

/** The rows of a store's summaries that `where` selects; undefined when they cannot be read (no SQLite in this host, no file). */
function rows(store: string, home: string | undefined, where: string, args: string[]): Row[] | undefined {
  const Db = sqlite()?.DatabaseSync;
  if (!Db) return undefined;
  try {
    const db = new Db(path.join(agyStoreDir(store, home), "conversation_summaries.db"), { readOnly: true });
    try { return db.prepare(`SELECT conversation_id, step_count, last_modified_time, last_user_input_time, workspace_uris FROM conversation_summaries WHERE ${where}`).all(...args) as Row[]; }
    finally { db.close(); }
  } catch { return undefined; }
}
const time = (v: unknown) => { const t = typeof v === "string" ? Date.parse(v.replace(" ", "T").replace(/(\.\d{3})\d+/, "$1")) : NaN; return Number.isFinite(t) ? t : undefined; };
const folders = (v: unknown, platform: NodeJS.Platform): string[] => {
  try { const list = JSON.parse(typeof v === "string" && v ? v : "[]"); return Array.isArray(list) ? list.filter((u): u is string => typeof u === "string" && !!u).map((u) => normalFolder(u, platform)) : []; }
  catch { return []; }
};

/** What the store's summary says of a conversation: how many steps it has and when it last changed. undefined: it could not be read. */
export function agyStored(store: string, id: string, home?: string): { steps: number; modified?: number } | undefined {
  if (!ID.test(id)) return undefined;
  const row = rows(store, home, "conversation_id = ?", [id])?.[0];
  return row && typeof row.step_count === "number" ? { steps: row.step_count, modified: time(row.last_modified_time) } : undefined;
}

/**
 * The conversation a store holds for a folder: the one last written to, of those whose row names that folder and whose file is still
 * there (a deleted conversation's row stays). The panel's store names the card's worktree; an interactive terminal's row names none.
 */
export function agyConversationIn(store: string, folder: string, home?: string, platform: NodeJS.Platform = process.platform): string | undefined {
  const want = normalFolder(folder, platform);
  const found = (rows(store, home, "workspace_uris != ''", []) ?? [])
    .filter((r): r is Row & { conversation_id: string } => typeof r.conversation_id === "string" && folders(r.workspace_uris, platform).includes(want) && !!agyConversationFile(store, r.conversation_id, home))
    .sort((a, b) => (time(b.last_user_input_time) ?? 0) - (time(a.last_user_input_time) ?? 0));
  return found[0]?.conversation_id;
}

/**
 * The conversation agy's terminal last ran in a folder. agy notes one per folder in its store's `cache/last_conversations.json`, as
 * folder → id (seen 6 December 2026). It is how a card finds its terminal's conversation when the board has no record of it: a terminal
 * started by a build before that day, or one whose log was never written. A card's worktree is its own, so the conversation is the
 * card's. Only one the store still holds; of several spellings of the folder, the one written to last.
 */
export function agyLastConversation(store: string, folder: string, home?: string, platform: NodeJS.Platform = process.platform): string | undefined {
  let noted: unknown;
  try { noted = JSON.parse(fs.readFileSync(path.join(agyStoreDir(store, home), "cache", "last_conversations.json"), "utf8")); } catch { return undefined; }
  if (!noted || typeof noted !== "object" || Array.isArray(noted)) return undefined;
  const want = normalFolder(folder, platform);
  return Object.entries(noted as Record<string, unknown>)
    .filter((e): e is [string, string] => typeof e[1] === "string" && normalFolder(e[0], platform) === want && !!agyConversationFile(store, e[1], home))
    .map(([, id]) => ({ id, at: agyConversationChanged(store, id, home) ?? 0 }))
    .sort((a, b) => b.at - a.at)[0]?.id;
}

/**
 * Before a terminal opens a conversation of the panel's store: agy would first ask its first-run questions there (see the top of this
 * file), and the card's conversation would not be on the screen. When the terminal's own store says they have been answered and the
 * panel's store does not, the panel's store gets a copy of that small file. A machine whose agy terminal has never been set up is left
 * as it is: agy asks there, as in any first terminal. True when the panel's store is past the questions.
 */
export function agyPastWelcome(home?: string): boolean {
  const file = (store: string) => path.join(agyStoreDir(store, home), "cache", "onboarding.json");
  const done = (store: string) => {
    try { return (JSON.parse(fs.readFileSync(file(store), "utf8")) as { onboardingComplete?: unknown } | null)?.onboardingComplete === true; }
    catch { return false; }
  };
  if (done(AGY_HUB_STORE)) return true;
  if (!done(AGY_CLI_STORE)) return false;
  try {
    fs.mkdirSync(path.dirname(file(AGY_HUB_STORE)), { recursive: true });
    fs.copyFileSync(file(AGY_CLI_STORE), file(AGY_HUB_STORE));
    return true;
  } catch { return false; }
}

/** The conversation a terminal's own log names as made or opened at its start (`agy --log-file`). */
export function agyLogConversation(log: string): string | undefined {
  let fd: number | undefined;
  try {
    fd = fs.openSync(log, "r");
    const buf = Buffer.alloc(Math.min(LOG_SCAN, fs.fstatSync(fd).size));
    const text = buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, 0)).toString("utf8");
    return /\b(?:Created|Resuming) conversation ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/.exec(text)?.[1];
  } catch { return undefined; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}
