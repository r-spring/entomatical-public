// Finish's conflict resolver on Codex, Grok or Antigravity (28 November 2026, card 59eb1b: "go ahead with that plan"). Each
// runner is card-free: it runs ONE turn with tools in the task's worktree, in a NEW Codex thread or ACP session (never the card's own, so
// no sandbox policy, mode, model or effort is left on the card's conversation; the resolve prompt is self-contained), resolves when that
// turn ends, and returns what finish.ts headlessClaude returns. Nothing in code can keep these agents from running `git push`, so a runner
// is only called when the user picked that provider's own Bypass for Finish (action-picks.ts finishRun); it then runs with full permissions:
// Codex danger-full-access with approval never, Grok and Antigravity in their most permissive advertised mode with each request allowed.
// Shared and OS-independent; Codex in WSL gets its paths through toPath (codex.ts toCodexPath).
import { spawn, type ChildProcess } from "child_process";
import { git } from "./git";
import { codexCommand, rpcClient, toCodexPath } from "./codex";
import { acpModelChoice, startAcp, type AcpOption, type AcpProvider, type AcpSession } from "./acp";

export interface ResolverResult { code: number | null; output: string; by: string }
type Env = NodeJS.ProcessEnv;
const tail = (s: string) => s.trim().slice(-4000);
const name = (p: AcpProvider) => (p === "grok" ? "Grok" : "Antigravity");

/** The inherited session identity a helper must not pass on (as worker.ts and runHeadlessAcp strip it). */
const SESSION_KEYS = new Set(["ENTOMATICAL_SESSION", "CODEX_THREAD_ID", "CLAUDE_CODE_SESSION_ID"]);
export function helperEnv(env: Env = process.env): Env {
  const out = { ...env };
  for (const key of Object.keys(out)) if (SESSION_KEYS.has(key.toUpperCase())) delete out[key];
  return out;
}

/**
 * Codex's turn policy under Bypass, from the app-server schema of codex-cli 0.172.0 (`codex app-server generate-json-schema`,
 * TurnStartParams.sandboxPolicy). There is no sandboxed mode: on 28 November 2026 `codex sandbox -P :workspace` on native Windows blocked
 * the network but refused `git merge` in a card's worktree ("cannot lock ref 'ORIG_HEAD' … Permission denied"), also with the repository's
 * .git added as writable. approvalPolicy never: nobody answers an unattended turn (rpcClient unattended refuses any ask).
 */
export const CODEX_BYPASS = { approvalPolicy: "never", sandbox: "danger-full-access", sandboxPolicy: { type: "dangerFullAccess" } } as const;

export interface CodexResolverOptions {
  worktree: string; prompt: string; signal: AbortSignal;
  model?: string; effort?: string;
  /** Starts `codex app-server` (Board.runCodex); tests start the fake. */
  start?: (args: string[], options: { cwd: string; env: Env }) => ChildProcess;
  /** Ends the process tree (Board.killTree: wsl.exe's Linux side too); child.kill() when left out. */
  kill?: (child: ChildProcess) => void;
  env?: Env; toPath?: (p: string) => string;
  /** The new thread's id, once known: it runs in the worktree, so the board dismisses it before a scan finds it. */
  onThread?: (id: string) => void;
}

/**
 * Codex over the app-server: starts a new thread in the worktree, starts one turn with CODEX_BYPASS, and resolves at turn/completed with
 * its last agent message (code 0 when completed, 1 otherwise). The signal ends it with an error. The process is killed on every way out.
 */
function waitChildClosed(child: ChildProcess | undefined, ms = 2000): Promise<void> {
  if (!child || child.exitCode !== null || child.signalCode !== null || typeof child.once !== "function") return Promise.resolve();
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.off("exit", finish);
      child.off("close", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    timer.unref?.();
    child.once("exit", finish);
    child.once("close", finish);
  });
}

export async function codexResolver(o: CodexResolverOptions): Promise<ResolverResult> {
  const toPath = o.toPath ?? toCodexPath, policy = CODEX_BYPASS;
  if (o.signal.aborted) throw new Error("The Codex resolver was cancelled or timed out before it started.");
  const start = o.start ?? ((args, opts) => { const run = codexCommand(args, opts.cwd, opts.env); return spawn(run.file, run.args, { cwd: opts.cwd, env: run.env, windowsHide: true }); });
  const child = start(["app-server"], { cwd: o.worktree, env: helperEnv(o.env) });
  child.stdin?.on("error", () => {});
  child.stderr?.resume();
  return new Promise<ResolverResult>((resolve, reject) => {
    let done = false, thread: string | undefined, last = "";
    const asked: string[] = [];
    const rpc = rpcClient(child, (method, params) => {
      if (params?.threadId && thread && params.threadId !== thread) return;
      if (method === "item/completed" && params?.item?.type === "agentMessage" && typeof params.item.text === "string") last = params.item.text;
      if (method !== "turn/completed") return;
      const status = params?.turn?.status;
      const why = status === "completed" ? "" : `Codex's turn ended ${status ?? "without a status"}${params?.turn?.error?.message ? `: ${params.turn.error.message}` : ""}.`;
      finish(undefined, { code: status === "completed" ? 0 : 1, output: tail([last, why, asked.length ? `Codex asked for ${asked.join(", ")}, which nobody answers here; refused.` : ""].filter(Boolean).join("\n")), by: "Codex" });
    }, true, (method) => { asked.push(method); });
    const finish = (error?: Error, value?: ResolverResult) => {
      if (done) return;
      done = true;
      o.signal.removeEventListener("abort", cancel);
      rpc.close(error ?? new Error("Codex closed."));
      try { (o.kill ?? ((c: ChildProcess) => c.kill()))(child); } catch { /* already gone */ }
      void waitChildClosed(child).then(() => {
        if (error) reject(error); else resolve(value!);
      });
    };
    const cancel = () => finish(new Error("The Codex resolver was cancelled or ran past its time limit, so it was stopped."));
    o.signal.addEventListener("abort", cancel, { once: true });
    if (o.signal.aborted) cancel();
    child.on("error", (e) => finish(e));
    child.on("close", (code) => finish(undefined, { code: code || 1, output: tail(`${last}\nCodex exited before its turn completed (exit ${code}).`), by: "Codex" }));
    (async () => {
      await rpc.request("initialize", { clientInfo: { name: "entomatical", version: "1" }, capabilities: {} });
      rpc.notify("initialized");
      const cwd = toPath(o.worktree);
      const started = await rpc.request("thread/start", { cwd, ...(o.model ? { model: o.model } : {}), approvalPolicy: policy.approvalPolicy, sandbox: policy.sandbox });
      const id = started?.thread?.id;
      if (typeof id !== "string" || !id) throw new Error("Codex reported no thread.");
      thread = id;
      o.onThread?.(id);
      await rpc.request("turn/start", { threadId: id, input: [{ type: "text", text: o.prompt }], cwd, ...(o.model ? { model: o.model } : {}),
        ...(o.effort ? { effort: o.effort } : {}), approvalPolicy: policy.approvalPolicy, sandboxPolicy: policy.sandboxPolicy });
    })().catch((e) => finish(e instanceof Error ? e : new Error(String(e))));
  });
}

/**
 * The agent's most permissive advertised mode (bypass, yolo, dangerous or skip first, then full, auto, accept);
 * undefined when it advertises none, and the agent then stays in its own default mode with every request approved.
 */
export function permissiveMode(options: AcpOption[]): { option: AcpOption; value: string } | undefined {
  const option = options.find((o) => o.category === "mode");
  if (!option) return undefined;
  const words = (v: { value: string; name: string }) => `${v.value} ${v.name}`.toLowerCase().split(/[^a-z]+/).filter(Boolean);
  for (const set of [["bypass", "yolo", "dangerous", "dangerously", "skip"], ["full"], ["auto"], ["accept", "always", "allow"]]) {
    const found = option.values.find((v) => words(v).some((w) => set.includes(w)));
    if (found) return { option, value: found.value };
  }
  return undefined;
}

export interface AcpResolverOptions {
  provider: AcpProvider; account: string; worktree: string; prompt: string; signal: AbortSignal;
  /** The Grok profile's GROK_HOME; "" for Antigravity's shared sign-in. */
  configDir?: string;
  model?: string; effort?: string;
  start?: typeof startAcp;
  kill?: (child: ChildProcess) => void;
  env?: Env;
  /** The new session's id: it runs in the worktree, so the board dismisses it before a scan finds it. */
  onSession?: (id: string) => void;
  /** The exact model id selected (the agent's current one when none was named), for the run log. */
  onModel?: (id: string) => void;
}

/**
 * Grok or Antigravity over ACP: one prompt in a new session in the worktree, on the exact advertised model and effort, in the agent's
 * most permissive advertised mode, each request allowed once (a request with no single allow-once choice is refused and named in the
 * output). The session is closed and its process ended on every way out.
 */
export async function acpResolver(o: AcpResolverOptions): Promise<ResolverResult> {
  const by = name(o.provider);
  if (o.signal.aborted) throw new Error(`The ${by} resolver was cancelled or timed out before it started.`);
  const start = o.start ?? startAcp;
  const MAX_ANSWER = 4000, MAX_REFUSED = 50;
  let answer = "", afterTool = false, refusedOverflow = 0;
  const refused: string[] = [];
  const approve = async (request: any): Promise<string | undefined> => {
    const options = Array.isArray(request?.options) ? request.options : [];
    const once = options.filter((x: any) => x?.kind === "allow_once" && typeof x.optionId === "string");
    if (once.length !== 1) {
      if (refused.length < MAX_REFUSED) refused.push(`${request?.toolCall?.title ?? "a request"} (no single allow-once choice)`);
      else refusedOverflow++;
      return undefined;
    }
    return once[0].optionId;
  };
  const onUpdate = (u: any) => {
    if (u?.sessionUpdate === "agent_message_chunk" && u.content?.type === "text" && typeof u.content.text === "string") {
      const sep = afterTool && answer && !/\s$/.test(answer) ? "\n\n" : "";
      const next = answer + sep + u.content.text;
      answer = next.length > MAX_ANSWER ? next.slice(-MAX_ANSWER) : next;
      afterTool = false;
    } else if (u?.sessionUpdate === "tool_call") afterTool = true;
  };
  const kill = async (s: AcpSession) => {
    try { s.close(false); } finally { try { (o.kill ?? ((c: ChildProcess) => c.kill()))(s.child); } catch { /* gone */ } }
    await waitChildClosed(s.child);
  };
  const session = start(o.provider, o.worktree, o.configDir || undefined, onUpdate, approve, helperEnv(o.env));
  let onAbort = () => {};
  try {
    const cancelled = new Promise<never>((_, reject) => {
      onAbort = () => { try { session.cancel(); } catch { /* closed */ } reject(new Error(`The ${by} resolver was cancelled or ran past its time limit, so it was stopped.`)); };
      if (o.signal.aborted) onAbort(); else o.signal.addEventListener("abort", onAbort, { once: true });
    });
    cancelled.catch(() => {});
    const turn = async (): Promise<ResolverResult> => {
      const id = await session.open(o.worktree);
      o.onSession?.(id);
      const who = `${by} on ${o.account}`;
      const pick = acpModelChoice(o.provider, session.options(), o.model || undefined, who);
      await session.configure(pick.option.id, pick.value);
      o.onModel?.(pick.value);
      if (o.effort) {
        const option = session.options().find((x) => x.category === "thought_level");
        if (!option) throw new Error(`${who} advertises no effort choice; leave the effort empty to use its default.`);
        if (!option.values.some((v) => v.value === o.effort)) throw new Error(`${who} does not advertise effort ${o.effort}. It offers: ${option.values.map((v) => v.value).join(", ") || "none"}.`);
        await session.configure(option.id, o.effort);
      }
      const mode = permissiveMode(session.options());
      if (mode && mode.option.currentValue !== mode.value) await session.configure(mode.option.id, mode.value);
      const reason = await session.prompt(o.prompt);
      const refusedNote = refused.length ? `Refused: ${refused.join("; ")}${refusedOverflow ? `; and ${refusedOverflow} more` : ""}.` : "";
      const notes = [reason === "end_turn" ? "" : `${by}'s turn ended with ${reason}.`, refusedNote];
      return { code: reason === "end_turn" ? 0 : 1, output: tail([answer, ...notes].filter(Boolean).join("\n")), by };
    };
    return await Promise.race([turn(), cancelled]);
  } finally {
    o.signal.removeEventListener("abort", onAbort);
    await kill(session);
  }
}

/** After a non-Claude resolver: the worktree must still be on the task's branch, or Finish stops with a plain reason. */
export async function checkResolverBranch(worktree: string, branch: string, by: string): Promise<void> {
  const ref = await git(worktree, ["symbolic-ref", "--quiet", "HEAD"]).catch(() => "");
  if (ref !== `refs/heads/${branch}`)
    throw new Error(`The ${by} resolver left the worktree off ${branch} (${ref.replace(/^refs\/heads\//, "") || "detached HEAD"}), so Finish stopped. Return the worktree to ${branch}, then press Finish again.`);
}
