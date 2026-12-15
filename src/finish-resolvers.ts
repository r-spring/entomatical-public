// Finish conflict resolvers on Codex, Grok, and Antigravity (card-free, one turn in the task worktree).
import { spawn, type ChildProcess } from "child_process";
import { git } from "./git";
import { codexCommand, rpcClient, toCodexPath } from "./codex";
import { acpModelChoice, startAcp, type AcpOption, type AcpProvider, type AcpSession } from "./acp";
import { tryOr } from "./util";

export interface ResolverResult { code: number | null; output: string; by: string }
type Env = NodeJS.ProcessEnv;
const tail = (s: string) => s.trim().slice(-4000);
const name = (p: AcpProvider) => (p === "grok" ? "Grok" : "Antigravity");

const SESSION_KEYS = new Set(["ENTOMATICAL_SESSION", "CODEX_THREAD_ID", "CLAUDE_CODE_SESSION_ID"]);
export function helperEnv(env: Env = process.env): Env {
  const out = { ...env };
  for (const key of Object.keys(out)) if (SESSION_KEYS.has(key.toUpperCase())) delete out[key];
  return out;
}

export const CODEX_BYPASS = { approvalPolicy: "never", sandbox: "danger-full-access", sandboxPolicy: { type: "dangerFullAccess" } } as const;

export interface CodexResolverOptions {
  worktree: string; prompt: string; signal: AbortSignal; model?: string; effort?: string;
  start?: (args: string[], options: { cwd: string; env: Env }) => ChildProcess; kill?: (child: ChildProcess) => void;
  env?: Env; toPath?: (p: string) => string; onThread?: (id: string) => void;
}
function waitChildClosed(child: ChildProcess | undefined, ms = 2000): Promise<void> {
  if (!child || child.exitCode !== null || child.signalCode !== null || typeof child.once !== "function") return Promise.resolve();
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => { if (!settled) { settled = true; clearTimeout(timer); child.off("exit", finish); child.off("close", finish); resolve(); } };
    const timer = setTimeout(finish, ms);
    timer.unref?.(); child.once("exit", finish); child.once("close", finish);
  });
}

/** Runs one Bypass Codex turn over app-server in the task worktree. */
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
      tryOr(() => (o.kill ?? ((c: ChildProcess) => c.kill()))(child), undefined);
      void waitChildClosed(child).then(() => (error ? reject(error) : resolve(value!)));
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

/** Most permissive advertised ACP mode, or undefined to stay in the default mode. */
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
  configDir?: string; model?: string; effort?: string; start?: typeof startAcp; kill?: (child: ChildProcess) => void;
  env?: Env; onSession?: (id: string) => void; onModel?: (id: string) => void;
}
export async function acpResolver(o: AcpResolverOptions): Promise<ResolverResult> {
  const by = name(o.provider);
  if (o.signal.aborted) throw new Error(`The ${by} resolver was cancelled or timed out before it started.`);
  const MAX_ANSWER = 4000, MAX_REFUSED = 50, refused: string[] = [];
  let answer = "", afterTool = false, refusedOverflow = 0;
  const approve = async (request: any): Promise<string | undefined> => {
    const once = (Array.isArray(request?.options) ? request.options : []).filter((x: any) => x?.kind === "allow_once" && typeof x.optionId === "string");
    if (once.length === 1) return once[0].optionId;
    if (refused.length < MAX_REFUSED) refused.push(`${request?.toolCall?.title ?? "a request"} (no single allow-once choice)`); else refusedOverflow++;
    return undefined;
  };
  const onUpdate = (u: any) => {
    if (u?.sessionUpdate === "agent_message_chunk" && u.content?.type === "text" && typeof u.content.text === "string") {
      const next = answer + (afterTool && answer && !/\s$/.test(answer) ? "\n\n" : "") + u.content.text;
      answer = next.length > MAX_ANSWER ? next.slice(-MAX_ANSWER) : next; afterTool = false;
    } else if (u?.sessionUpdate === "tool_call") afterTool = true;
  };
  const session = (o.start ?? startAcp)(o.provider, o.worktree, o.configDir || undefined, onUpdate, approve, helperEnv(o.env));
  let onAbort = () => {};
  try {
    const cancelled = new Promise<never>((_, reject) => {
      onAbort = () => { tryOr(() => session.cancel(), undefined); reject(new Error(`The ${by} resolver was cancelled or ran past its time limit, so it was stopped.`)); };
      if (o.signal.aborted) onAbort(); else o.signal.addEventListener("abort", onAbort, { once: true });
    });
    cancelled.catch(() => {});
    const turn = async (): Promise<ResolverResult> => {
      const id = await session.open(o.worktree);
      o.onSession?.(id);
      const who = `${by} on ${o.account}`, pick = acpModelChoice(o.provider, session.options(), o.model || undefined, who);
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
      return { code: reason === "end_turn" ? 0 : 1, output: tail([answer, reason === "end_turn" ? "" : `${by}'s turn ended with ${reason}.`, refusedNote].filter(Boolean).join("\n")), by };
    };
    return await Promise.race([turn(), cancelled]);
  } finally {
    o.signal.removeEventListener("abort", onAbort);
    try { session.close(false); } finally { tryOr(() => (o.kill ?? ((c: ChildProcess) => c.kill()))(session.child), undefined); }
    await waitChildClosed(session.child);
  }
}

export async function checkResolverBranch(worktree: string, branch: string, by: string): Promise<void> {
  const ref = await git(worktree, ["symbolic-ref", "--quiet", "HEAD"]).catch(() => "");
  if (ref !== `refs/heads/${branch}`) {
    throw new Error(`The ${by} resolver left the worktree off ${branch} (${ref.replace(/^refs\/heads\//, "") || "detached HEAD"}), so Finish stopped. Return the worktree to ${branch}, then press Finish again.`);
  }
}
