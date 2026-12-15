import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";

export const CHAT_FILE = "chat.jsonl";
export const CHAT_TEXT_CAP = 8_000;
export const CHAT_MAX_TARGETS = 10;
export const CHAT_MAX_READ = 200;
export const CHAT_CARD_ID_RE = /^[0-9a-f]{6}$/;

export interface ChatMessage {
  id: string;
  at: string;
  from: string;
  fromTitle: string;
  to: "all" | string[];
  toTitles?: Record<string, string>;
  priority: boolean;
  text: string;
}

export interface ChatCardLike {
  id: string;
  title: string;
  parentId?: string;
  openedBy?: string;
  status?: string;
  cancelled?: boolean;
}

export const isSubtaskCard = (t: Pick<ChatCardLike, "parentId" | "openedBy">): boolean =>
  !!(t.parentId || t.openedBy);

export const chatFile = (boardDir: string): string => path.join(boardDir, CHAT_FILE);

export function validateChatTargets(
  targets: string[] | undefined,
  priority: boolean,
  tasks: ChatCardLike[],
  fromId?: string,
): { to: "all" | string[]; resolved: ChatCardLike[] } | { error: string } {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const raw of targets ?? []) {
    const id = typeof raw === "string" ? raw.trim() : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    unique.push(id);
  }
  if (!unique.length) {
    if (priority) {
      return { error: "Priority chat messages require at least one explicit parent card target (never all)." };
    }
    return { to: "all", resolved: [] };
  }
  if (unique.length > CHAT_MAX_TARGETS) {
    return { error: `At most ${CHAT_MAX_TARGETS} target cards per chat message.` };
  }
  const resolved: ChatCardLike[] = [];
  for (const id of unique) {
    if (!CHAT_CARD_ID_RE.test(id)) {
      return { error: `Invalid card id "${id}".` };
    }
    const task = tasks.find((t) => t.id === id);
    if (!task) {
      return { error: `No card ${id} on this board.` };
    }
    if (isSubtaskCard(task)) {
      return { error: `Card ${id} (${task.title}) is a subtask; chat targets must be parent cards.` };
    }
    if (priority && fromId && task.id === fromId) {
      return { error: "Cannot priority-target your own card." };
    }
    if (priority && (task.status === "done" || task.cancelled)) {
      return {
        error: `Card ${id} (${task.title}) is ${task.cancelled ? "cancelled" : "done"} and cannot receive priority messages.`,
      };
    }
    resolved.push(task);
  }
  return { to: unique, resolved };
}

export const makeChatId = (): string =>
  `${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`;

export function appendChatMessage(boardDir: string, msg: ChatMessage): void {
  fs.mkdirSync(boardDir, { recursive: true });
  fs.appendFileSync(chatFile(boardDir), `${JSON.stringify(msg)}\n`, "utf8");
}

function isChatMessage(raw: unknown): raw is ChatMessage {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const m = raw as Record<string, unknown>;
  if (
    typeof m.id !== "string" || !m.id
    || typeof m.at !== "string" || !m.at
    || typeof m.from !== "string" || !m.from
    || typeof m.text !== "string"
  ) {
    return false;
  }
  const toOk = m.to === "all" || (Array.isArray(m.to) && m.to.length > 0 && m.to.every((x) => typeof x === "string" && x.length > 0));
  return toOk;
}

export function readChatMessages(
  boardDir: string,
  opts?: { since?: string; limit?: number; targetId?: string },
): ChatMessage[] {
  let raw: string;
  try {
    raw = fs.readFileSync(chatFile(boardDir), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
  const parsed: ChatMessage[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const obj = JSON.parse(line);
      if (isChatMessage(obj)) {
        parsed.push({
          ...obj,
          fromTitle: typeof obj.fromTitle === "string" && obj.fromTitle ? obj.fromTitle : obj.from,
          priority: !!obj.priority,
        });
      }
    } catch {
      /* skip malformed or torn line */
    }
  }
  let list = parsed;
  if (opts?.since) {
    const idx = list.findIndex((m) => m.id === opts.since);
    if (idx >= 0) {
      list = list.slice(idx + 1);
    } else {
      const ts = Date.parse(opts.since);
      if (Number.isFinite(ts)) {
        list = list.filter((m) => Date.parse(m.at) > ts);
      }
    }
  }
  if (opts?.targetId) {
    const id = opts.targetId;
    list = list.filter((m) => m.to === "all" || m.from === id || (Array.isArray(m.to) && m.to.includes(id)));
  }
  const limit = Math.min(Math.max(1, opts?.limit ?? 100), CHAT_MAX_READ);
  return list.slice(-limit);
}
