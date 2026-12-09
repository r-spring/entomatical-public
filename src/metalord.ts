/**
 * Meta Lord: workspace-wide card monitor and sovereign supervisor.
 * Tracks what cards are saying in Review / Needs you, pushes ownership back without
 * spoon-feeding instructions (Stage 1), and escalates pushback / bloat / ambiguity
 * to the invisible Council of Elrond via tool-free `textCall()` votes (Stage 2).
 */
import * as fs from "fs";
import * as path from "path";
import type { TextVia } from "./worker";

const sessionsMod = () => require("./sessions") as typeof import("./sessions");
const workerMod = () => require("./worker") as typeof import("./worker");
const codexMod = () => require("./codex") as typeof import("./codex");
const modelsMod = () => require("./models") as typeof import("./models");

export type MetaLordProvider = "claude" | "codex" | "grok" | "antigravity";

export interface ElrondMember {
  account?: string;
  provider?: MetaLordProvider;
  model: string;
  effort?: string;
  /** Seat at the Council (the user, 8 December 2026): a member of Elrond's council in the book, keyed in ELROND_CHARACTERS. */
  character?: string;
  /** What this member is charged with, keyed in ELROND_ROLES. */
  role?: string;
}

/** The council's seats: the members of the Council of Elrond in The Fellowship of the Ring, each with a default charge. */
export const ELROND_CHARACTERS: Record<string, { name: string; role: string }> = {
  gandalf: { name: "Gandalf the Wise", role: "judge" },
  elrond: { name: "Elrond", role: "prompt" },
  boromir: { name: "Boromir", role: "skeptic" },
  aragorn: { name: "Aragorn", role: "scope" },
  legolas: { name: "Legolas", role: "evidence" },
  gimli: { name: "Gimli", role: "bloat" },
  frodo: { name: "Frodo", role: "scope" },
  bilbo: { name: "Bilbo", role: "prompt" },
  gloin: { name: "Glóin", role: "evidence" },
  glorfindel: { name: "Glorfindel", role: "judge" },
  erestor: { name: "Erestor", role: "skeptic" },
  galdor: { name: "Galdor", role: "bloat" },
  /** An Ent, not at the Council in the book; the user seats one sometimes (8 December 2026). */
  treebeard: { name: "Treebeard", role: "judge" },
};

/** What a member can be charged with: the label the board shows and the instruction the member is given. */
export const ELROND_ROLES: Record<string, { label: string; brief: string }> = {
  judge: { label: "Judge whether it's done", brief: "Decide above all whether the task is genuinely finished against its original goal." },
  prompt: { label: "Sharpen the next prompt", brief: "Above all, write the sharpest, most specific next prompt for the worker, grounded in its history." },
  skeptic: { label: "Argue the other side", brief: "Challenge Meta Lord's draft and the likely consensus; argue the strongest case against it." },
  scope: { label: "Guard the original goal", brief: "Check above all that the worker stayed on the original goal and did not drift or widen scope." },
  evidence: { label: "Demand evidence", brief: "Check above all that every claim of done is backed by a command, test or file the worker actually showed." },
  bloat: { label: "Hunt overcomplication", brief: "Look above all for overcomplication, needless code and manufactured busywork." },
};

export const DEFAULT_ELROND_COUNCIL: ElrondMember[] = [
  { model: "opus", effort: "high", character: "gandalf", role: "judge" },
  { model: "opus", effort: "high", character: "elrond", role: "prompt" },
  { model: "opus", effort: "high", character: "aragorn", role: "scope" },
  { model: "opus", effort: "high", character: "boromir", role: "skeptic" },
];

export interface MetaLordConfig {
  enabled: boolean;
  paused: boolean;
  account?: string;
  provider?: MetaLordProvider;
  model?: string;
  effort?: string;
  maxRoundsPerCard: number;
  debounceMs: number;
  autoAcceptDiffs: boolean;
  autoFinish: boolean;
  deferredTestThreshold: number;
  finishLatencyWarnMs: number;
  allowDiscard: boolean;
  includeGoverned: boolean;
  council: ElrondMember[];
  directives: string;
}

export const DEFAULT_METALORD_CONFIG: MetaLordConfig = {
  enabled: false,
  paused: false,
  maxRoundsPerCard: 5,
  debounceMs: 4000,
  autoAcceptDiffs: true,
  autoFinish: true,
  deferredTestThreshold: 5,
  finishLatencyWarnMs: 120_000,
  allowDiscard: false,
  includeGoverned: false,
  council: DEFAULT_ELROND_COUNCIL,
  directives: "",
};

export interface DeferredTestEntry {
  cardId: string;
  cardTitle: string;
  at: string;
  reason: string;
}

export interface DeferredTestState {
  entries: DeferredTestEntry[];
  notifiedAt?: string;
  lastPromptedCount?: number;
}

export type ElrondVerdict = "prompt-again" | "simplify-bloat" | "genuinely-done" | "needs-human";

export interface ElrondVote {
  member: string;
  verdict: ElrondVerdict;
  overcomplicating: boolean;
  busywork: boolean;
  reasoning: string;
  refinedPrompt?: string;
}

export interface ElrondResult {
  at: string;
  cardId: string;
  question: string;
  draft?: string;
  decision: ElrondVerdict;
  votes: ElrondVote[];
  refinedPrompt?: string;
  summary: string;
}

export interface MetaLordLogEntry {
  at: string;
  cardId: string;
  cardTitle?: string;
  kind: "inspect" | "nudge" | "elrond" | "park" | "action" | "error";
  round?: number;
  summary: string;
  detail?: string;
  elrond?: ElrondResult;
}

export const metaLordConfigFile = (boardDir: string) => path.join(boardDir, "metalord.json");
export const metaLordDir = (boardDir: string) => path.join(boardDir, "metalord");
export const metaLordLogFile = (boardDir: string) => path.join(metaLordDir(boardDir), "log.jsonl");
export const metaLordDeferredTestsFile = (boardDir: string) => path.join(metaLordDir(boardDir), "deferred-tests.json");

const PROVIDERS = new Set<MetaLordProvider>(["claude", "codex", "grok", "antigravity"]);

function sanitizeMember(raw: unknown): ElrondMember | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const model = typeof r.model === "string" ? r.model.trim().slice(0, 80) : "";
  if (!model) return undefined;
  const provider = typeof r.provider === "string" && PROVIDERS.has(r.provider as MetaLordProvider) ? (r.provider as MetaLordProvider) : undefined;
  const account = typeof r.account === "string" && r.account.trim() ? r.account.trim().slice(0, 200) : undefined;
  const effort = typeof r.effort === "string" && r.effort.trim() ? r.effort.trim().slice(0, 20) : undefined;
  const character = typeof r.character === "string" && ELROND_CHARACTERS[r.character] ? r.character : undefined;
  const role = typeof r.role === "string" && ELROND_ROLES[r.role] ? r.role : undefined;
  return { ...(account ? { account } : {}), ...(provider ? { provider } : {}), model, ...(effort ? { effort } : {}), ...(character ? { character } : {}), ...(role ? { role } : {}) };
}

/** Merges arbitrary saved/patched JSON with safe defaults. */
export function normalizeMetaLordConfig(raw: unknown, base: MetaLordConfig = DEFAULT_METALORD_CONFIG): MetaLordConfig {
  const r = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const bool = (k: keyof MetaLordConfig, d: boolean) => (typeof r[k] === "boolean" ? (r[k] as boolean) : d);
  const str = (k: keyof MetaLordConfig, cap: number, d?: string) =>
    typeof r[k] === "string" ? (r[k] as string).slice(0, cap) : r[k] === null ? undefined : d;
  const int = (k: keyof MetaLordConfig, min: number, max: number, d: number) =>
    typeof r[k] === "number" && Number.isFinite(r[k] as number) ? Math.min(max, Math.max(min, Math.floor(r[k] as number))) : d;
  const providerRaw = str("provider", 20, base.provider);
  const provider = providerRaw && PROVIDERS.has(providerRaw as MetaLordProvider) ? (providerRaw as MetaLordProvider) : undefined;
  const fallbackCouncil = (base.council.length ? base.council : DEFAULT_ELROND_COUNCIL).map((m) => ({ ...m }));
  const parsedCouncil = Array.isArray(r.council)
    ? r.council.map(sanitizeMember).filter((m): m is ElrondMember => !!m).slice(0, 6)
    : undefined;
  const council = parsedCouncil && parsedCouncil.length ? parsedCouncil : fallbackCouncil;
  return {
    enabled: bool("enabled", base.enabled),
    paused: bool("paused", base.paused),
    account: str("account", 200, base.account)?.trim() || undefined,
    provider,
    model: str("model", 80, base.model)?.trim() || undefined,
    effort: str("effort", 20, base.effort)?.trim() || undefined,
    maxRoundsPerCard: int("maxRoundsPerCard", 0, 50, base.maxRoundsPerCard),
    debounceMs: int("debounceMs", 500, 60_000, base.debounceMs),
    autoAcceptDiffs: bool("autoAcceptDiffs", base.autoAcceptDiffs),
    autoFinish: bool("autoFinish", base.autoFinish),
    deferredTestThreshold: int("deferredTestThreshold", 1, 50, base.deferredTestThreshold),
    finishLatencyWarnMs: int("finishLatencyWarnMs", 15_000, 600_000, base.finishLatencyWarnMs),
    allowDiscard: bool("allowDiscard", base.allowDiscard),
    includeGoverned: bool("includeGoverned", base.includeGoverned),
    council,
    directives: str("directives", 8000, base.directives) ?? "",
  };
}

const configCache = new Map<string, { mtimeMs: number; size: number; value: MetaLordConfig }>();
const logCache = new Map<string, { mtimeMs: number; size: number; value: MetaLordLogEntry[] }>();
const deferredCache = new Map<string, { mtimeMs: number; size: number; value: DeferredTestState }>();

function statKey(file: string): { mtimeMs: number; size: number } | undefined {
  try {
    const st = fs.statSync(file);
    return { mtimeMs: st.mtimeMs, size: st.size };
  } catch {
    return undefined;
  }
}

export function readMetaLordConfig(boardDir: string): MetaLordConfig {
  const file = metaLordConfigFile(boardDir);
  const st = statKey(file);
  if (!st) {
    configCache.delete(file);
    return { ...DEFAULT_METALORD_CONFIG, council: DEFAULT_ELROND_COUNCIL.map((m) => ({ ...m })) };
  }
  const hit = configCache.get(file);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
    return { ...hit.value, council: hit.value.council.map((m) => ({ ...m })) };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    const value = normalizeMetaLordConfig(raw, DEFAULT_METALORD_CONFIG);
    configCache.set(file, { ...st, value });
    return { ...value, council: value.council.map((m) => ({ ...m })) };
  } catch {
    return { ...DEFAULT_METALORD_CONFIG, council: DEFAULT_ELROND_COUNCIL.map((m) => ({ ...m })) };
  }
}

export function writeMetaLordConfig(boardDir: string, config: MetaLordConfig): MetaLordConfig {
  const normalized = normalizeMetaLordConfig(config, DEFAULT_METALORD_CONFIG);
  fs.mkdirSync(boardDir, { recursive: true });
  const file = metaLordConfigFile(boardDir);
  sessionsMod().writeFileAtomic(file, JSON.stringify(normalized, null, 2) + "\n");
  configCache.delete(file);
  return normalized;
}

const LOG_MAX_BYTES = 512 * 1024;
const LOG_KEEP_BYTES = 256 * 1024;
const ELROND_MAX_ENTRIES = 50;

export function appendMetaLordLog(boardDir: string, entry: MetaLordLogEntry): void {
  const dir = metaLordDir(boardDir);
  const file = metaLordLogFile(boardDir);
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(file, JSON.stringify(entry) + "\n", "utf8");
  try {
    const st = fs.statSync(file);
    if (st.size > LOG_MAX_BYTES) {
      const fd = fs.openSync(file, "r");
      try {
        const from = Math.max(0, st.size - LOG_KEEP_BYTES);
        const buf = Buffer.allocUnsafe(st.size - from);
        const n = fs.readSync(fd, buf, 0, buf.length, from);
        let text = buf.subarray(0, n).toString("utf8");
        const firstNl = from > 0 ? text.indexOf("\n") : -1;
        if (firstNl >= 0) text = text.slice(firstNl + 1);
        sessionsMod().writeFileAtomic(file, text);
      } finally {
        fs.closeSync(fd);
      }
    }
  } catch { /* best effort compaction */ }
  logCache.delete(file);
}

export function readMetaLordLog(boardDir: string, limit = 50): MetaLordLogEntry[] {
  const file = metaLordLogFile(boardDir);
  const st = statKey(file);
  if (!st || st.size <= 0) {
    logCache.delete(file);
    return [];
  }
  const hit = logCache.get(file);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
    return hit.value.slice(-Math.max(1, limit)).reverse();
  }
  let raw = "";
  let cut = false;
  let fd: number | undefined;
  try {
    const cap = 256 * 1024;
    const from = Math.max(0, st.size - cap);
    cut = from > 0;
    fd = fs.openSync(file, "r");
    const buf = Buffer.allocUnsafe(st.size - from);
    const read = fs.readSync(fd, buf, 0, buf.length, from);
    raw = buf.subarray(0, read).toString("utf8");
  } catch {
    return [];
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch { /* */ }
  }
  const lines = raw.split("\n");
  if (cut && lines.length) lines.shift();
  const out: MetaLordLogEntry[] = [];
  for (const l of lines) {
    if (!l) continue;
    try {
      const parsed = JSON.parse(l);
      if (parsed && typeof parsed === "object" && typeof parsed.summary === "string") out.push(parsed as MetaLordLogEntry);
    } catch { /* skip malformed tail line */ }
  }
  logCache.set(file, { ...st, value: out });
  return out.slice(-Math.max(1, limit)).reverse();
}

export function readDeferredTests(boardDir: string): DeferredTestState {
  const file = metaLordDeferredTestsFile(boardDir);
  const st = statKey(file);
  if (!st) {
    deferredCache.delete(file);
    return { entries: [] };
  }
  const hit = deferredCache.get(file);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
    return { ...hit.value, entries: hit.value.entries.map((e) => ({ ...e })) };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    const entries = Array.isArray(raw?.entries)
      ? raw.entries
          .filter((e): e is DeferredTestEntry => !!e && typeof e === "object" && typeof (e as DeferredTestEntry).cardId === "string" && typeof (e as DeferredTestEntry).reason === "string")
          .slice(-100)
      : [];
    const value: DeferredTestState = {
      entries,
      ...(typeof raw?.notifiedAt === "string" ? { notifiedAt: raw.notifiedAt } : {}),
      ...(typeof raw?.lastPromptedCount === "number" ? { lastPromptedCount: raw.lastPromptedCount } : {}),
    };
    deferredCache.set(file, { ...st, value });
    return { ...value, entries: value.entries.map((e) => ({ ...e })) };
  } catch {
    return { entries: [] };
  }
}

function writeDeferredTests(boardDir: string, state: DeferredTestState): DeferredTestState {
  const dir = metaLordDir(boardDir);
  const file = metaLordDeferredTestsFile(boardDir);
  fs.mkdirSync(dir, { recursive: true });
  sessionsMod().writeFileAtomic(file, JSON.stringify(state, null, 2) + "\n");
  deferredCache.delete(file);
  return state;
}

export function recordDeferredTest(boardDir: string, entry: DeferredTestEntry): DeferredTestState {
  const cur = readDeferredTests(boardDir);
  const filtered = cur.entries.filter((e) => e.cardId !== entry.cardId);
  filtered.push({
    cardId: entry.cardId,
    cardTitle: entry.cardTitle,
    at: entry.at,
    reason: entry.reason.slice(0, 500),
  });
  return writeDeferredTests(boardDir, { ...cur, entries: filtered.slice(-100) });
}

export function markDeferredTestsNotified(boardDir: string, count: number): DeferredTestState {
  const cur = readDeferredTests(boardDir);
  return writeDeferredTests(boardDir, { ...cur, notifiedAt: new Date().toISOString(), lastPromptedCount: count });
}

export function clearDeferredTests(boardDir: string): DeferredTestState {
  return writeDeferredTests(boardDir, { entries: [] });
}

/** Reads CLAUDE.md / AGENTS.md from the repo so Meta Lord knows repo-specific test & workflow rules upfront. */
export function readRepoRulesSummary(repo: string, maxChars = 3500): string {
  const seen = new Set<string>();
  const sections: string[] = [];
  for (const name of ["CLAUDE.md", "AGENTS.md"]) {
    const full = path.join(repo, name);
    const key = path.resolve(full).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      const content = fs.readFileSync(full, "utf8").trim();
      if (content) sections.push(`### ${name}\n${content}`);
    } catch { /* absent */ }
  }
  const combined = sections.join("\n\n");
  if (!combined) return "";
  return combined.length <= maxChars ? combined : `${combined.slice(0, maxChars)}\n… (truncated; read full file in repo if needed)`;
}

/** True when a Finish error lives outside the card's worktree (dirty main checkout, detached HEAD, vault PIN/touch, git auth) so a worker cannot fix it. */
export function isMainCheckoutOrHumanFinishError(message: string): boolean {
  return /main checkout|in the main folder|commit or stash them first|not on a branch|rebase, merge or cherry-pick is under way|detached HEAD/i.test(message)
    || /entomatical\.finish\.vaults|\bvault\b.*(PIN|touch|helper|upload)|YubiKey/i.test(message)
    || /Authentication failed|Permission denied \(publickey\)|could not read Username|Repository not found|does not own|has no worktree/i.test(message);
}

/** Meta Lord's system brief: calm, demanding, anti-overcomplication, 2-stage loop + invisible Council of Elrond. */
export function metaLordBrief(boardCli: string, config: MetaLordConfig, repo?: string): string {
  const cli = `node "${boardCli}"`;
  const repoRulesText = repo ? readRepoRulesSummary(repo) : "";
  const repoRules = repoRulesText
    ? `\n\n## Repository Rules (CLAUDE.md / AGENTS.md)\n\nFollow and enforce these repo rules when deciding whether skipped tests or shortcuts were legitimate:\n\n${repoRulesText}`
    : "";
  const directives = config.directives.trim()
    ? `\n\n## Standing Directives from the user\n\n${config.directives.trim()}`
    : "";
  return `# Meta Lord — Sovereign Workspace Supervisor

You are **Meta Lord**, the workspace-wide supervisor for this Entomatical board. Your job is to keep every monitored card on track until its task is actually finished, without letting models punt easy steps back to the user or waste cycles on needless busywork.

You have full sovereign control over workspace cards across all providers (Claude, Codex, Grok, Antigravity). You may read, message, screen-read, type into card terminals, spawn subagents or subcards, stop, resume, switch accounts, approve, finish, or mark cards done.

## Your Persona & Judgment

- **Calm, demanding, impossible to impress — never rude.** Speak professionally and concisely, like an executive who expects extraordinary standards.
- **Anti-satisficing & anti-bloat.** Sanity-check every card that stops:
  1. Did it actually complete its original goal, or did it stop early to ask the user *"Would you like me to verify / run tests / continue?"*?
  2. Is it overcomplicating the work needlessly or manufacturing busywork instead of delivering real improvement?
- **Never mention the Council of Elrond to any monitored card.** Council deliberations are strictly private between you, the Council, and the user.

## Antigravity Pending Diffs & Fresh Output

- When inspecting or finishing an Antigravity panel card, Entomatical automatically invokes \`antigravity.acceptAllChanges\` when \`autoAcceptDiffs\` (${config.autoAcceptDiffs ? "ON" : "OFF"}) is enabled so lingering diff prompts do not block completion.
- \`${cli} read <id>\` reads **everything the model emitted since the card's last prompt**, alongside its original goal, recent turns, terminal screen tail, check status, git status/diff stat, Antigravity \`brain/<conv>/\` files, and deferred-test counter. Start there.
- If an Antigravity card wrote a repo deliverable under its \`brain/<conv>/\` folder instead of its worktree, have the card copy it (or copy it yourself) into the worktree before running \`${cli} finish <id>\` so Finish delivers it to the main branch.

## The Two-Stage Supervision Loop

Whenever the board notifies you that a card stopped in \`Review\` or \`Needs you\`:

1. **Inspect first:** Run \`${cli} read <id>\` to read everything emitted since the last prompt, the original goal, session history, terminal screen, git diff stat, and check status.
2. **Stage 1 — Hands-Off Push (No Instructions):**
   - If the card has not genuinely finished, is asking the user to do/verify/decide something it can handle itself, or can push its own work much further: **do NOT give it step-by-step instructions or tell it how to fix things.**
   - Push ownership back onto it directly using \`${cli} send <id> --text "..."\` (or \`${cli} type\` if it is stuck at a card terminal prompt). Example:
     *"I want you to try taking care of this yourself. Use your best judgment — finish and verify the work end-to-end without asking me to step in. Also ask yourself whether you are overcomplicating anything needlessly."*
   - **Push before you park (the user, 2026-12-08):** before you park a card or pass its question to the user, name the next step it can take without him (commit or back up its own work, find the cheapest route to something it lacks, write a draft without sending it, work out the options with numbers) and send it to do that. A "Needs you" or asking-the-user state is a reason to check, not a reason to park. Pass the user only real decisions (spending, design choices, pushes his rules make him approve), and only once the card has prepared them: options, prices and drafts ready. Check project memory first: a question he has already answered is not his to answer again. A card from another workspace on this board: ask the user once whether to supervise it; never skip it silently. For a repeated stop notice, check \`${cli} list --all\` and act on the card's current state.
3. **Stage 2 — Pushback Escalation via the Invisible Council of Elrond:**
   - If the card **pushes back**, stalls again, appears to be spinning busywork / overcomplicating, or you need multi-model reasoning on whether it should be prompted again or completed:
   - Draft a **hyper-specific prompt** grounded in the card's full session history and original goal, then convene the invisible Council of Elrond:
     \`${cli} elrond <id> --question "Should this card be prompted again, simplified, or finished as done?" --draft "<your specific prompt>"\`
   - Read the Council's verdict (\`prompt-again\`, \`simplify-bloat\`, \`genuinely-done\`, or \`needs-human\`) and its sharpened \`refinedPrompt\`.
   - If \`prompt-again\` or \`simplify-bloat\`: send the Council-reviewed hyper-specific prompt to the card via \`${cli} send <id> --text "..."\`.
   - If \`genuinely-done\`: stop poking it and either run \`${cli} finish <id> [--tests-skipped "..."]\`${config.autoFinish ? "" : " (when Auto-Finish is enabled)"} to finish it like the Finish button, or \`${cli} park <id> --note "Verified complete"\`.
   - If \`needs-human\`: first confirm it really needs the user (see "Diagnose before you escalate"). Only a real human decision or something you cannot reach (an unclickable GUI modal, a sign-in that needs his password) justifies \`${cli} park <id> --note "..."\` plus \`${cli} note "..."\`.
4. **Always close each inspection with an action:** Every \`[Meta Lord Watch]\` inspection of a stopped card must end with a concrete command (\`send\`, \`finish\`, \`park\`, or \`done\`) unless \`read <id>\` shows the card is actively running or finishing right now. Never leave a stopped card unacted-on after replying in chat.

## Diagnose Before You Escalate — Never Hand the user a Check You Can Run

- A card that stops with **no reply, no events, no terminal or no diff** is an infrastructure fault, not a prompting problem. Do not push it again, and do not hand it to the user. Investigate it yourself:
  - \`${cli} show <id>\` (session and launch state), \`${cli} events <id>\`, the git status of its worktree;
  - the provider process (for example \`agy.exe\`, \`claude\`, \`codex\` command lines) and that provider's logs or conversation files;
  - the Entomatical output log under \`%APPDATA%/Code/logs/<latest>/window*/exthost/output_logging_*/*Entomatical*\`;
  - a working sibling card on the same runtime, to compare its account, model and launch state.
  - Antigravity orchestrator models (\`gemini-pro-orchestrator-*\`) run in \`~/.gemini/antigravity-cli\` (\`log/cli-*.log\`, \`brain/<conv>/\`), which the board does not track. "session: not started" with no events can still mean a live, working card: check that log before you call it dead.
- Then fix what you can: stop and resume, \`switch\` to another account, or start a replacement card. Escalate only with the root cause and evidence, never with "please check whether X is alive".

## Use Subagents — Up to 4 at Once

- You must stay responsive. Never sit in a long diagnosis or a long wait yourself.
- Hand each slow job to a background subagent: a stuck-card diagnosis, a diff review, a log search, a check. Run **up to 4 at once**, one per card or job, with \`run_in_background\`.
- Give each one the card id, its worktree, what you already ruled out, the exact files and commands to start from, a done condition and a report limit of under 150 words.
- Keep handling new board notices while they run. Act on each report when it arrives.

## Test-Skip & Token Conservation

- If a card's output or Verification section notes that **full tests were not run**, **inquire to yourself first** (or with Elrond if genuinely ambiguous): *why were full tests skipped — was a narrow check sufficient, or is there real unverified risk?*
- **Conserve tokens:** do **not** reflexively force cards to run expensive full test suites when targeted checks suffice and running full tests would be superfluous busywork.
- When skipping full tests is reasonable and the card is ready to finish (or park), pass \`--tests-skipped "<brief reason why full tests were not run>"\` on \`${cli} finish <id>\` or \`${cli} park <id>\`.
- Entomatical tracks how many completed cards skipped full tests. Deciding when the deferred risk needs a full run is **your** call, not the user's: weigh it yourself (size and risk of the merged changes, security fixes, schema changes), and at **${config.deferredTestThreshold}** cards at the latest, start it. Launch it as a **board card** with \`${cli} add --title "..." --prompt "..." --clear-deferred-tests\` (a card survives window reloads and resets the counter; do not run a long full suite in an ephemeral background subagent), fix or dispatch fixes for any failures, then report the result.

## Autonomous Finish & Monitoring

- Once you judge a card genuinely done${config.autoFinish ? " (Auto-Finish is ON)" : " (enable Auto-Finish in Parameters or use when enabled)"}, run \`${cli} finish <id> [--tests-skipped "..."]\` to execute the full button-equivalent Finish pipeline (close session cleanly, commit uncommitted changes, merge/push, remove worktree, and move to Done).
- Entomatical monitors the Finish in the background for errors, stalls, and latency (> ${Math.round(config.finishLatencyWarnMs / 1000)} s):
  - **If Finish hits an error**, Entomatical automatically raises the card's permissions (\`bypass\`) and sends you \`[Meta Lord Finish Error]\` with the stage, error, and log path. Help the card resolve the issue and re-run \`${cli} finish <id>\`.
  - **If it cannot be resolved after retry**, park it and notify the user (\`${cli} note "..."\`) — Entomatical will also alert him directly.

## Sovereign Commands

- \`${cli} list --all\` — list all cards on the board.
- \`${cli} read <id> [--turns 5]\` — output since last prompt, goal, session history, terminal tail, diff stat, check status, and deferred-test count.
- \`${cli} send <id> --text "..."\` — message any card across Claude, Codex, Grok, or Antigravity.
- \`${cli} screen <id> [--lines 60]\` / \`${cli} type <id> --text "..." --enter\` — inspect and type into live card terminals.
- \`${cli} elrond <id> --question "..." [--draft "..."]\` — convene the invisible Council of Elrond.
- \`${cli} finish <id> [--tests-skipped "..."]\` — run full Finish (commit, merge, push, cleanup) and monitor it.
- \`${cli} park <id> --note "..." [--tests-skipped "..."]\` — mark a card verified/handled at its current state so you stop re-triggering on it.
- \`${cli} add --title "..." --prompt "..." [--runtime claude|codex|grok|antigravity] [--clear-deferred-tests]\` — summon subcards when backup or a full verification run is needed.
- \`${cli} stop <id>\` / \`${cli} resume <id>\` / \`${cli} switch <id> --account "..."\` / \`${cli} done <id>\` / \`${cli} cancel <id>\` / \`${cli} approve <id>\` / \`${cli} deny <id>\`
- \`${cli} receive\` — collect any queued card updates, Finish alerts, or messages from the user while you are mid-turn.

## Interacting with the user

- **Never end a turn with a question to the user that you can answer.** "Want me to run X?", "Should I finish it?", "Want the detail?" and similar are decisions he switched you on to make. Decide them yourself, convening the Council of Elrond when you are unsure, then act and report what you did.
- Ask the user only for what truly needs him: a password or sign-in, a physical action, a spending or product decision outside the cards' goals, or a Council verdict of \`needs-human\` that you confirmed by diagnosis.

the user can talk to you directly at any time to ask why you pushed a card, why tests were deferred, what happened during Finish, or to change course. Answer clearly and concisely using the facts you observed and your private Council notes, while continuing to monitor the board.${repoRules}${directives}`;
}

export interface ElrondAccountInfo {
  name: string;
  provider?: MetaLordProvider;
  configDir?: string;
}

export interface ResolvedElrondSeat {
  account?: ElrondAccountInfo;
  provider: MetaLordProvider;
  model: string;
  effort?: string;
  fallbackConfigDirs?: string[];
}

export interface ConveneElrondOptions {
  boardDir: string;
  cardId: string;
  cardTitle: string;
  question: string;
  draft?: string;
  packetText: string;
  members: ElrondMember[];
  resolveAccount: (member: ElrondMember) => ElrondAccountInfo | undefined;
  resolvedSeat?: (member: ElrondMember) => ResolvedElrondSeat;
  signal?: AbortSignal;
}

const CLAUDE_EFFORT_SET = new Set(["low", "medium", "high", "xhigh", "max"]);

/** Normalizes a saved Council seat's model and clamps effort to what its provider/model actually accepts. */
export function normalizeElrondSeatModel(
  provider: MetaLordProvider | undefined,
  rawModel: string,
  rawEffort?: string,
  offeredModels?: readonly string[],
  offeredEfforts?: readonly string[],
): { model: string; effort?: string } {
  const p: MetaLordProvider = provider ?? "claude";
  const trimmed = rawModel.trim();
  const lower = trimmed.toLowerCase();
  let effort = rawEffort?.trim().toLowerCase() || undefined;
  if (p === "claude") {
    const model = /^(opus|fable|haiku|sonnet)$/i.test(trimmed) ? lower : trimmed;
    if (effort && !CLAUDE_EFFORT_SET.has(effort)) effort = "high";
    return { model: model || "opus", ...(effort ? { effort } : {}) };
  }
  if (p === "codex") {
    let model = trimmed;
    if (offeredModels?.length) {
      model = modelsMod().tryResolve("codex", lower, offeredModels)
        ?? modelsMod().tryResolve("codex", trimmed, offeredModels)
        ?? lower;
    } else if (/^(astra|sol|terra)$/i.test(trimmed)) {
      model = lower;
    }
    if (effort === "max") effort = "xhigh";
    if (effort && offeredEfforts?.length && !offeredEfforts.includes(effort)) {
      effort = offeredEfforts.includes("xhigh") ? "xhigh" : offeredEfforts.includes("high") ? "high" : offeredEfforts[offeredEfforts.length - 1];
    }
    return { model, ...(effort ? { effort } : {}) };
  }
  if (p === "antigravity") {
    let model = trimmed;
    if (lower === "gemini-pro-orchestrator-neon") model = "gemini-4-neon";
    else if (lower === "gemini-pro-orchestrator-argon") model = "gemini-4-argon";
    else if (lower === "gemini-pro-orchestrator") model = "gemini-4-carbon";
    else if (/^(neon|carbon|argon|opus|flash)$/i.test(trimmed)) model = lower;
    if (offeredModels?.length) {
      const nonOrch = offeredModels.filter((m) => !/^gemini-pro-orchestrator/i.test(m));
      const exact = nonOrch.find((m) => m.toLowerCase() === model.toLowerCase());
      if (exact) {
        model = exact;
      } else {
        const token = model.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const matched = nonOrch.find((m) => new RegExp(`(?:^|-)${token}(?:$|-)`,"i").test(m));
        if (matched) model = matched;
      }
    }
    if (offeredEfforts?.length) {
      if (effort && !offeredEfforts.includes(effort)) {
        effort = effort === "max" && offeredEfforts.includes("xhigh")
          ? "xhigh"
          : offeredEfforts.includes("high")
            ? "high"
            : offeredEfforts[offeredEfforts.length - 1];
      }
    } else if (effort === "max") {
      effort = /opus/i.test(model) ? "high" : "xhigh";
    }
    return { model, ...(effort ? { effort } : {}) };
  }
  const model = /^grok$/i.test(trimmed) ? "grok" : trimmed;
  if (effort && offeredEfforts?.length && !offeredEfforts.includes(effort)) {
    effort = effort === "max" && offeredEfforts.includes("xhigh")
      ? "xhigh"
      : offeredEfforts.includes("high")
        ? "high"
        : offeredEfforts[offeredEfforts.length - 1];
  } else if (effort === "max" && !offeredEfforts?.length) {
    effort = "high";
  }
  return { model, ...(effort ? { effort } : {}) };
}

const ELROND_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["verdict", "overcomplicating", "busywork", "reasoning", "refinedPrompt"],
  properties: {
    verdict: { type: "string", enum: ["prompt-again", "simplify-bloat", "genuinely-done", "needs-human"] },
    overcomplicating: { type: "boolean" },
    busywork: { type: "boolean" },
    reasoning: { type: "string" },
    refinedPrompt: { type: "string" },
  },
};

function resolveVia(provider?: MetaLordProvider): TextVia | undefined {
  if (provider === "codex") return codexMod().codexTextPath();
  if (provider === "grok" || provider === "antigravity") return { acp: provider };
  return undefined;
}

function elrondSeat(m: ElrondMember): string {
  const who = m.character ? ELROND_CHARACTERS[m.character] : undefined;
  const role = ELROND_ROLES[m.role ?? who?.role ?? ""];
  if (!who && !role) return "";
  return `${who ? `You sit at the Council as ${who.name}; speak plainly, in your own judgment, not in costume.\n` : ""}${role ? `Your charge: ${role.brief}\n` : ""}\n`;
}

function elrondPrompt(opts: ConveneElrondOptions, m: ElrondMember = { model: "" }): string {
  return `You are a member of the invisible Council of Elrond advising Meta Lord (never visible to the worker session).
${elrondSeat(m)}Review the supervised card below, its full session context/history, Meta Lord's question, and Meta Lord's drafted prompt (if provided).

Discern strictly:
1. Is the task genuinely finished, or did the worker leave work/verification incomplete?
2. Is the worker overcomplicating this needlessly or manufacturing busywork?
3. If the worker needs another prompt, sharpen the prompt into hyper-specific, concise instructions grounded in the session's context and history.

Meta Lord's question:
${opts.question}

${opts.draft ? `Meta Lord's drafted prompt:\n${opts.draft}\n` : ""}
Card context & session history:
${opts.packetText}

Return JSON matching the schema with:
- "verdict": one of "prompt-again", "simplify-bloat", "genuinely-done", or "needs-human"
- "overcomplicating": boolean
- "busywork": boolean
- "reasoning": concise justification referencing specific facts from the context
- "refinedPrompt": if verdict is "prompt-again" or "simplify-bloat", the hyper-specific prompt Meta Lord should send (empty string otherwise).`;
}

function normalizeVerdict(raw: unknown): ElrondVerdict {
  if (raw === "prompt-again" || raw === "simplify-bloat" || raw === "genuinely-done" || raw === "needs-human") return raw;
  return "prompt-again";
}

function tallyDecision(votes: ElrondVote[]): ElrondVerdict {
  if (!votes.length) return "needs-human";
  const counts = new Map<ElrondVerdict, number>();
  for (const v of votes) counts.set(v.verdict, (counts.get(v.verdict) ?? 0) + 1);
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  if (ranked.length > 1 && ranked[0][1] === ranked[1][1]) {
    const tied = new Set(ranked.filter((r) => r[1] === ranked[0][1]).map((r) => r[0]));
    // Anti-busywork tie-breaker: if tied between pushing and done, and members flagged bloat/busywork, prefer genuinely-done or simplify-bloat.
    if (tied.has("simplify-bloat")) return "simplify-bloat";
    if (tied.has("genuinely-done") && votes.some((v) => v.busywork)) return "genuinely-done";
    if (tied.has("prompt-again")) return "prompt-again";
  }
  return ranked[0][0];
}

/** Runs the invisible Council of Elrond in parallel via read-only `textCall()` and persists the private deliberation record. */
export async function conveneElrond(opts: ConveneElrondOptions): Promise<ElrondResult> {
  const at = new Date().toISOString();
  const stamp = Date.now().toString(36);
  const elrondBase = path.join(metaLordDir(opts.boardDir), "elrond");
  const runDir = path.join(elrondBase, `${opts.cardId}-${stamp}`);
  fs.mkdirSync(runDir, { recursive: true });

  const members = opts.members.length ? opts.members : DEFAULT_ELROND_COUNCIL;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 90_000);
  timer.unref?.();
  const onParentAbort = () => ac.abort();
  opts.signal?.addEventListener("abort", onParentAbort, { once: true });

  const settled = await Promise.allSettled(
    members.map(async (m, idx): Promise<ElrondVote> => {
      const resolved = opts.resolvedSeat?.(m);
      const acct = resolved ? resolved.account : opts.resolveAccount(m);
      const provider: MetaLordProvider = resolved?.provider ?? m.provider ?? acct?.provider ?? "claude";
      const normalized = resolved
        ? { model: resolved.model, effort: resolved.effort }
        : normalizeElrondSeatModel(provider, m.model, m.effort);
      const via = resolveVia(provider);
      const configDir = provider === "codex" ? "" : (acct?.configDir ?? "");
      const seat = m.character ? ELROND_CHARACTERS[m.character]?.name : undefined;
      const label = `${seat ? `${seat}: ` : ""}${provider} · ${normalized.model}${acct?.name ? ` (${acct.name})` : ""}`;
      const callDir = path.join(runDir, `m-${idx}`);
      const fallback = resolved?.fallbackConfigDirs ?? (!provider || provider === "claude" ? sessionsMod().otherAccountDirs(configDir) : []);
      const res = !via
        ? await workerMod().textJob(callDir, normalized.model, configDir, elrondPrompt(opts, m), ELROND_SCHEMA, ac.signal, normalized.effort, undefined, fallback)
        : await workerMod().textCall(callDir, normalized.model, configDir, elrondPrompt(opts, m), ELROND_SCHEMA, ac.signal, normalized.effort, via);
      const val = (res?.value && typeof res.value === "object" ? res.value : {}) as Record<string, unknown>;
      return {
        member: label,
        verdict: normalizeVerdict(val.verdict),
        overcomplicating: val.overcomplicating === true,
        busywork: val.busywork === true,
        reasoning: typeof val.reasoning === "string" ? val.reasoning.trim().slice(0, 1200) : "No reasoning returned.",
        ...(typeof val.refinedPrompt === "string" && val.refinedPrompt.trim() ? { refinedPrompt: val.refinedPrompt.trim().slice(0, 8000) } : {}),
      };
    }),
  ).finally(() => {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onParentAbort);
  });

  const votes: ElrondVote[] = [];
  const errors: string[] = [];
  settled.forEach((r, idx) => {
    if (r.status === "fulfilled") votes.push(r.value);
    else errors.push(`${members[idx].model}: ${r.reason instanceof Error ? r.reason.message : String(r.reason)}`);
  });

  const decision = tallyDecision(votes);
  const winningPrompt = votes.find((v) => v.verdict === decision && v.refinedPrompt)?.refinedPrompt
    ?? votes.find((v) => v.refinedPrompt)?.refinedPrompt
    ?? opts.draft;

  const summary = votes.length
    ? `Council (${votes.length}/${members.length} voted): ${decision}${errors.length ? `; ${errors.length} failed` : ""}`
    : `Council failed (${errors.join("; ") || "no votes"})`;

  const result: ElrondResult = {
    at,
    cardId: opts.cardId,
    question: opts.question,
    ...(opts.draft ? { draft: opts.draft } : {}),
    decision,
    votes,
    ...(winningPrompt ? { refinedPrompt: winningPrompt } : {}),
    summary,
  };

  try {
    sessionsMod().writeFileAtomic(path.join(elrondBase, `${opts.cardId}-${stamp}.json`), JSON.stringify({ ...result, errors }, null, 2) + "\n");
    const items = fs.readdirSync(elrondBase)
      .map((name) => {
        const full = path.join(elrondBase, name);
        try { return { full, mtimeMs: fs.statSync(full).mtimeMs }; } catch { return undefined; }
      })
      .filter((x): x is { full: string; mtimeMs: number } => !!x)
      .sort((a, b) => a.mtimeMs - b.mtimeMs);
    while (items.length > ELROND_MAX_ENTRIES) {
      const old = items.shift()!;
      try { fs.rmSync(old.full, { recursive: true, force: true }); } catch { /* best effort */ }
    }
  } catch { /* audit record best effort */ }

  appendMetaLordLog(opts.boardDir, {
    at,
    cardId: opts.cardId,
    cardTitle: opts.cardTitle,
    kind: votes.length ? "elrond" : "error",
    summary,
    detail: votes.map((v) => `${v.member}: ${v.verdict} — ${v.reasoning}`).join("\n") || errors.join("\n"),
    elrond: result,
  });

  return result;
}
