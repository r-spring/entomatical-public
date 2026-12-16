// Entomatical's private bridge to Codex's own panel (F37). Loaded in the extension host with the Codex relay's connection.
"use strict";

const GIT_SHA_RE = /^[0-9a-f]{40,64}$/i;
const APPROVAL_POLICIES = new Set(["never", "on-request"]);
const SANDBOXES = new Set(["read-only", "workspace-write", "danger-full-access"]);
const USER_INPUT_REQUEST_METHODS = new Set([
  "item/tool/requestUserInput", "item/tool/requestOptionPicker", "item/tool/requestSetupCodexContextPicker",
  "item/plan/requestImplementation", "mcpServer/elicitation/request",
]);
const APPROVAL_REQUEST_METHODS = new Set([
  "item/commandExecution/requestApproval", "item/fileChange/requestApproval", "item/permissions/requestApproval",
  "execCommandApproval", "applyPatchApproval",
]);
let _asks;
const getAsks = () => (_asks ??= require("../hook/hook.js").asks);
const isWaiting = (status) => !!status?.activeFlags?.some(f => f === "waitingOnApproval" || f === "waitingOnUserInput");
const unrefTimer = (ms, fn) => { const t = setTimeout(fn, ms); t.unref?.(); return t; };

module.exports = function installPanelBridge(vscode, connection, subscriptions, goals) {
  const provider = "entomatical-panel", pending = new Map(), turns = new Map(), starts = new Map();
  const stoppingLater = new Map(), pendingServerRequests = new Map(), waiting = new Set(), goalReads = new Map();
  let sequence = 0, initialized = !!connection.initialized, initializationError, disposed = false;
  const cmd = (name, ...args) => vscode.commands.executeCommand(name, ...args);
  function publishGoal(threadId, goal) {
    if (!goals || disposed || !threadId || (goal !== null && goal?.threadId !== threadId)) return;
    goalReads.delete(threadId);
    goals.changed(threadId, goal);
  }
  function restoreGoals() {
    for (const threadId of goals?.threads() ?? []) {
      const key = {};
      goalReads.set(threadId, key);
      void request("thread/goal/get", { threadId }).then(({ goal }) => {
        if (goalReads.get(threadId) === key) publishGoal(threadId, goal);
      }).catch(() => { if (goalReads.get(threadId) === key) goalReads.delete(threadId); });
    }
  }
  class UnknownOutcome extends Error {}
  const maxEarlyReplies = 4, maxEarlyReplyBytes = 128 * 1024, maxEarlyTurns = 64, maxStoppingLater = 128;
  const stoppingLaterTtlMs = 300_000, lateReplyExpiryMs = 300_000, disconnectedTurnExpiryMs = 60_000, stopWaitTimeoutMs = 60_000;
  function terminalEvidence({ params, error }, byteLimit = Infinity) {
    const { threadId, turn } = params;
    if (turn.status !== "completed" || turn.error !== null || error != null || params.error != null
      || (params.turnId !== undefined && params.turnId !== turn.id) || (turn.threadId !== undefined && turn.threadId !== threadId)) return;
    const success = { outcome: "completed" };
    if (!byteLimit) return success;
    const finals = Array.isArray(turn.items) ? turn.items.filter(item => item?.type === "agentMessage" && item.phase === "final_answer") : [];
    if (finals.length !== 1) return success;
    const [item] = finals;
    if (typeof item.id !== "string" || typeof item.text !== "string"
      || (byteLimit !== Infinity && Buffer.byteLength(item.id) + Buffer.byteLength(item.text) > byteLimit)
      || !item.id.trim() || !item.text.trim()
      || (item.turnId !== undefined && item.turnId !== turn.id) || (item.threadId !== undefined && item.threadId !== threadId)
      || turn.items.some(other => other !== item && other?.id === item.id)) return success;
    const asks = getAsks();
    return { ...success, finalAnswer: { itemId: item.id, text: item.text, ...(asks && { asks: asks(item.text) }) } };
  }
  const report = (active, method, status, turnId, evidence) => {
    if (disposed) return;
    void cmd("entomatical.codexPanelEvent", {
      taskId: active.taskId, launchToken: active.launchToken, threadId: active.threadId, turnId, method, status,
      ...(evidence && { terminalEvidence: evidence }),
    }).then(undefined, () => {});
  };
  const clearDisconnectedTimer = (active) => { if (active?.disconnectedTimer) { clearTimeout(active.disconnectedTimer); active.disconnectedTimer = undefined; } };
  const dropDisconnected = (threadId, active = turns.get(threadId)) => { clearDisconnectedTimer(active); turns.delete(threadId); };
  const clearStoppingLater = (threadId) => { const e = stoppingLater.get(threadId); if (e) { clearTimeout(e.timer); stoppingLater.delete(threadId); } };
  const clearAllStoppingLater = () => { for (const e of stoppingLater.values()) clearTimeout(e.timer); stoppingLater.clear(); };
  const markStoppingLater = (threadId, turnId) => {
    clearStoppingLater(threadId);
    if (stoppingLater.size >= maxStoppingLater) { const oldest = stoppingLater.keys().next().value; if (oldest !== undefined) clearStoppingLater(oldest); }
    const entry = { turnId, timer: undefined };
    entry.timer = unrefTimer(stoppingLaterTtlMs, () => { if (stoppingLater.get(threadId) === entry) stoppingLater.delete(threadId); });
    stoppingLater.set(threadId, entry);
  };
  const dropPending = (id) => { const item = id && pending.get(id); if (item) { clearTimeout(item.timer); pending.delete(id); } };
  const complete = (active, { status, evidence }, buffered = false) => {
    active.completed = true; active.status = status;
    if (active.receipt) Object.assign(active.receipt, { completed: true, status });
    dropDisconnected(active.threadId, active);
    dropPending(active.expiredInterruptId);
    if (buffered && active.cancelled && status === "completed") return;
    report(active, "turn/completed", status, active.turnId, evidence);
    if (active.interruptRequested) void send("thread/backgroundTerminals/clean", { threadId: active.threadId }).catch(() => {});
  };
  const fail = (error) => {
    clearAllStoppingLater(); pendingServerRequests.clear();
    initializationError = error instanceof Error ? error : new Error(String(error));
    for (const item of waiting) item.reject(initializationError); waiting.clear();
    for (const item of pending.values()) { clearTimeout(item.timer); item.reject(new UnknownOutcome(initializationError.message)); }
    pending.clear();
    for (const [threadId, active] of [...turns]) {
      clearDisconnectedTimer(active);
      if (disposed || !active.turnId) { active.early = undefined; turns.delete(threadId); }
      else {
        active.disconnected = true;
        active.disconnectedTimer = unrefTimer(disconnectedTurnExpiryMs, () => {
          active.disconnectedTimer = undefined;
          if (turns.get(threadId) === active && active.disconnected) turns.delete(threadId);
        });
      }
    }
  };
  const forwardNativeActivity = (threadId, method, message) => {
    const turn = message.params?.turn, stopping = stoppingLater.get(threadId);
    if (stopping && turn?.id && ((method === "turn/completed" && turn.id === stopping.turnId) || (method === "turn/started" && turn.id !== stopping.turnId))) {
      clearStoppingLater(threadId);
      if (method === "turn/completed" && turn.status === "interrupted") void send("thread/backgroundTerminals/clean", { threadId }).catch(() => {});
    } else if (stopping && method === "thread/status/changed" && message.params.status?.type === "notLoaded") clearStoppingLater(threadId);
    if (threadId && (((method === "turn/started" || method === "turn/completed") && turn?.id) || method === "thread/status/changed")) {
      void cmd("entomatical.codexPanelActivity", {
        threadId, method, turnId: turn?.id, status: method === "thread/status/changed" ? message.params.status : turn.status,
      }).then(undefined, () => {});
    }
  };
  const pushServerRequestStatus = (threadId, byId) => {
    const status = { type: "active", activeFlags: [...new Set(byId.values())] };
    const active = turns.get(threadId);
    if (active) { active.threadStatus = status; if (!active.cancelled || active.interruptRefused) report(active, "thread/status/changed", status); }
    else forwardNativeActivity(threadId, "thread/status/changed", { params: { threadId, status } });
  };
  subscriptions.push(connection.registerProvider(provider, {
    onInitialized() {
      initialized = true; initializationError = undefined;
      queueMicrotask(restoreGoals);
      for (const item of waiting) item.resolve(); waiting.clear();
    },
    onFatalError(error) { initialized = false; fail(error); },
    onResult(message) {
      const id = String(message.id), item = pending.get(id);
      if (!item) return;
      pending.delete(id); clearTimeout(item.timer);
      item.onReply?.(message.error, id);
      if (message.error) item.reject(new Error(message.error.message || "Codex rejected the request"));
      else item.resolve(message.result);
    },
    onServerRequest(message) {
      if (disposed || !message || typeof message.method !== "string" || message.id === undefined) return;
      const flag = USER_INPUT_REQUEST_METHODS.has(message.method) ? "waitingOnUserInput"
        : APPROVAL_REQUEST_METHODS.has(message.method) ? "waitingOnApproval" : undefined;
      if (!flag) return;
      const threadId = typeof message.params?.threadId === "string" ? message.params.threadId
        : typeof message.params?.conversationId === "string" ? message.params.conversationId : undefined;
      if (!threadId) return;
      let byId = pendingServerRequests.get(threadId);
      if (!byId) pendingServerRequests.set(threadId, byId = new Map());
      byId.set(JSON.stringify(message.id), flag);
      pushServerRequestStatus(threadId, byId);
    },
    onNotification(message) {
      if (disposed) return;
      const { method } = message;
      if (method === "thread/goal/updated" || method === "thread/goal/cleared") {
        return publishGoal(message.params?.threadId, method === "thread/goal/cleared" ? null : message.params?.goal);
      }
      if (method === "serverRequest/resolved") {
        const threadId = typeof message.params?.threadId === "string" ? message.params.threadId : undefined;
        const reqKey = message.params?.requestId !== undefined ? JSON.stringify(message.params.requestId) : undefined;
        const byId = threadId && reqKey !== undefined ? pendingServerRequests.get(threadId) : undefined;
        if (!byId || !byId.delete(reqKey)) return;
        if (!byId.size) pendingServerRequests.delete(threadId);
        return pushServerRequestStatus(threadId, byId);
      }
      if (method !== "turn/started" && method !== "turn/completed" && method !== "thread/status/changed") return;
      const threadId = message.params?.threadId;
      if (method === "turn/completed" || (method === "thread/status/changed" && (message.params?.status?.type === "idle" || message.params?.status?.type === "notLoaded"))) {
        if (threadId) pendingServerRequests.delete(threadId);
      }
      const active = turns.get(threadId);
      if (!active) return forwardNativeActivity(threadId, method, message);
      if (method === "thread/status/changed") {
        active.threadStatus = message.params.status;
        if (!active.cancelled || active.interruptRefused || active.threadStatus?.type !== "active") report(active, method, active.threadStatus);
        if (active.disconnected && (active.threadStatus?.type === "idle" || active.threadStatus?.type === "notLoaded")) dropDisconnected(threadId, active);
        return;
      }
      const { id, status } = message.params.turn ?? {};
      if (typeof id !== "string" || !id.trim()) return;
      if (!active.early && id !== active.turnId) {
        if (active.disconnected) { dropDisconnected(threadId, active); return forwardNativeActivity(threadId, method, message); }
        return;
      }
      if (active.early) {
        const { eventsByTurn, replies } = active.early;
        if (!eventsByTurn.has(id) && eventsByTurn.size >= maxEarlyTurns) {
          const oldestKey = eventsByTurn.keys().next().value, oldest = eventsByTurn.get(oldestKey);
          if (oldest) for (const ev of oldest.values()) if (ev?.evidence) replies.delete(ev.evidence);
          eventsByTurn.delete(oldestKey);
        }
        const events = eventsByTurn.get(id) ?? new Map(), first = events.get(method);
        const keepReply = first ? !!first.evidence?.finalAnswer : replies.size < maxEarlyReplies;
        const evidence = method === "turn/completed" && !active.cancelled ? terminalEvidence(message, keepReply ? maxEarlyReplyBytes : 0) : undefined;
        if (!first) { events.set(method, { status, evidence }); if (evidence?.finalAnswer) replies.add(evidence); }
        else if (first.evidence && (!evidence || first.evidence.finalAnswer?.itemId !== evidence.finalAnswer?.itemId || first.evidence.finalAnswer?.text !== evidence.finalAnswer?.text)) {
          replies.delete(first.evidence); delete first.evidence.finalAnswer;
          if (!evidence) first.evidence = undefined;
        }
        eventsByTurn.set(id, events);
      } else if (method === "turn/completed") complete(active, { status, evidence: terminalEvidence(message) });
      else report(active, method, status, id);
    },
  }));
  const ready = async () => {
    if (initialized) return;
    if (initializationError) throw initializationError;
    await new Promise((resolve, reject) => {
      const item = { resolve: () => { clearTimeout(timer); resolve(); }, reject: (e) => { clearTimeout(timer); reject(e); } };
      const timer = setTimeout(() => { waiting.delete(item); reject(new Error("Codex's panel process did not start in time")); }, 15_000);
      waiting.add(item);
    });
  };
  const send = (method, params, { onTimeout, interruptTarget, onReply } = {}) => new Promise((resolve, reject) => {
    const id = String(++sequence), entry = { resolve, reject, timer: undefined, onReply };
    entry.timer = setTimeout(() => {
      if (onTimeout) {
        entry.timer = unrefTimer(lateReplyExpiryMs, () => {
          if (pending.get(id) === entry) { pending.delete(id); reject(new UnknownOutcome(`Codex did not answer ${method}; its outcome is unknown`)); }
        });
        return onTimeout();
      }
      if (interruptTarget && !interruptTarget.completed) {
        interruptTarget.expiredInterruptId = id;
        entry.timer = unrefTimer(lateReplyExpiryMs, () => {
          if (pending.get(id) === entry) { pending.delete(id); if (interruptTarget.expiredInterruptId === id) interruptTarget.expiredInterruptId = undefined; }
        });
      } else pending.delete(id);
      reject(new UnknownOutcome(`Codex did not answer ${method}; its outcome is unknown`));
    }, 30_000);
    pending.set(id, entry);
    try { connection.sendRequest(provider, id, method, params); } catch (e) {
      clearTimeout(entry.timer); pending.delete(id);
      reject(method === "turn/start" ? new UnknownOutcome(String(e?.message ?? e)) : e);
    }
  });
  const request = async (method, params, onTimeout) => { await ready(); return send(method, params, { onTimeout }); };
  if (initialized) queueMicrotask(restoreGoals);
  async function setGoal(threadId, status, objective) {
    const { goal } = await send("thread/goal/set", { threadId, status, ...(objective ? { objective } : {}) });
    if (goal?.threadId !== threadId) throw new Error("Codex did not confirm this card's goal.");
    publishGoal(threadId, goal);
  }
  const interrupt = (active) => {
    if (active.stopping) return active.stopping;
    const stopping = ready().then(() => {
      if (turns.get(active.threadId) !== active || active.stopping !== stopping) return;
      if (initializationError) throw initializationError;
      dropPending(active.expiredInterruptId);
      active.expiredInterruptId = undefined; active.interruptRefused = false; active.interruptRequested = true;
      return send("turn/interrupt", { threadId: active.threadId, turnId: active.turnId }, {
        interruptTarget: active,
        onReply(error, id) {
          if (error) { active.interruptRefused = true; if (active.stopping === stopping) active.stopping = undefined; }
          else if (active.expiredInterruptId === id) active.stopping = Promise.resolve();
          active.expiredInterruptId = undefined;
        },
      });
    }).catch(error => { if (active.stopping === stopping) active.stopping = undefined; if (!active.completed) throw error; });
    return (active.stopping = stopping);
  };
  const openPanel = async (threadId, reveal, viewColumn) => {
    const uri = vscode.Uri.from({ scheme: "openai-codex", authority: "route", path: `/local/${threadId}` });
    const seen = connection.seen(threadId, 30_000);
    await cmd("vscode.openWith", uri, "chatgpt.conversationEditor", { preview: false, preserveFocus: !reveal, ...(Number.isInteger(viewColumn) ? { viewColumn } : {}) });
    if (!(await seen)) throw new Error("Codex's panel did not become ready; the task was not started");
  };
  const startPanel = async (options) => {
    if (!options || typeof options.taskId !== "string" || !options.taskId || typeof options.cwd !== "string" || !options.cwd
      || typeof options.prompt !== "string" || !options.prompt.trim()) throw new Error("A task id, worktree and prompt are required");
    const { sandbox, approvalPolicy } = options;
    if (!APPROVAL_POLICIES.has(approvalPolicy) || !SANDBOXES.has(sandbox)) {
      throw new Error("This Codex panel requires an explicit sandbox and approval policy. Start the card in a Codex terminal.");
    }
    const active = { taskId: options.taskId, launchToken: options.launchToken, cancelled: false, completed: false };
    if (options.launchToken) starts.set(options.launchToken, active);
    try {
      const started = await request("thread/start", {
        cwd: options.cwd, ...(options.model ? { model: options.model } : {}), sandbox, approvalPolicy,
        ...(options.hooks || options.env || options.messaging ? { config: { ...options.messaging, ...options.hooks, ...(options.env ? { "shell_environment_policy.set": options.env } : {}) } } : {}),
      });
      const threadId = started?.thread?.id;
      if (typeof threadId !== "string" || !threadId) throw new Error("Codex did not return a thread id");
      if (active.cancelled) throw new Error("The task was cancelled before its panel opened");
      if (options.named && options.title?.trim()) await request("thread/name/set", { threadId, name: options.title.trim() });
      else {
        if (typeof options.gitSha !== "string" || !GIT_SHA_RE.test(options.gitSha)) throw new Error("The worktree's commit is required for an unnamed panel task");
        await request("thread/metadata/update", { threadId, gitInfo: { sha: options.gitSha } });
      }
      if (options.launchToken && !await cmd("entomatical.codexPanelPrepared", { taskId: options.taskId, launchToken: options.launchToken, threadId, transcript: started.thread.path })) {
        throw new Error("The task was cancelled before its panel opened");
      }
      await openPanel(threadId, options.reveal === true, options.viewColumn);
      if (options.launchToken && !await cmd("entomatical.codexPanelCanStart", { taskId: options.taskId, launchToken: options.launchToken, threadId })) {
        throw new Error("The task was cancelled before its prompt was sent");
      }
      if (active.cancelled) throw new Error("The task was cancelled before its prompt was sent");
      if (turns.get(threadId)?.disconnected) dropDisconnected(threadId);
      if (turns.has(threadId)) throw new Error("Codex returned a thread with a pending panel dispatch");
      active.threadId = threadId; active.early = { eventsByTurn: new Map(), replies: new Set() };
      turns.set(threadId, active);
      const identity = { threadId, transcript: started.thread.path, ...(options.launchToken ? { launchToken: options.launchToken } : {}) };
      const unknown = () => ({ ...identity, completed: false, threadStatus: active.threadStatus, uncertain: true });
      const unidentified = () => {
        active.early = undefined;
        if (turns.get(threadId) === active) dropDisconnected(threadId, active);
        if (active.cancelled && !disposed) void vscode.window.showWarningMessage("Entomatical: Codex did not identify the panel turn to stop.");
        return unknown();
      };
      let timedOut = false;
      const timeout = Promise.withResolvers();
      active.dispatch = request("turn/start", {
        threadId, input: [{ type: "text", text: options.prompt }], ...(options.effort ? { effort: options.effort } : {}),
      }, () => { timedOut = true; timeout.resolve(unknown()); }).then(async result => {
        const id = result?.turn?.id;
        if (typeof id !== "string" || !id.trim() || !active.early || turns.get(threadId) !== active) return unidentified();
        active.turnId = id;
        if (timedOut) report(active, "dispatch/accepted", undefined, id);
        const events = active.early.eventsByTurn.get(id);
        active.early = undefined;
        if (events?.has("turn/started")) report(active, "turn/started", events.get("turn/started").status, id);
        if (events?.has("turn/completed")) complete(active, events.get("turn/completed"), true);
        if (options.objective && !active.cancelled && !disposed) {
          try {
            if (await cmd("entomatical.codexPanelCanStart", { taskId: options.taskId, launchToken: options.launchToken, threadId }) && !active.cancelled) {
              await setGoal(threadId, "active", options.objective);
            } else if (!active.cancelled) throw new Error("The launch changed.");
          } catch (error) {
            if (!disposed) void vscode.window.showWarningMessage(`Entomatical: the prompt was sent but Codex did not confirm Goal mode. Check the goal in the IDE. ${error.message}`);
          }
        }
        if (active.cancelled && !active.completed) {
          try { await interrupt(active); }
          catch (error) { if (!disposed) void vscode.window.showWarningMessage(`Entomatical: could not stop Codex's panel turn: ${error.message}`); }
        }
        return (active.receipt = { ...identity, turnId: id, completed: active.completed, status: active.status, threadStatus: active.threadStatus });
      }, error => {
        if (error instanceof UnknownOutcome) return unidentified();
        active.early = undefined; turns.delete(threadId);
        if (timedOut) report(active, "dispatch/rejected", error.message);
        throw error;
      });
      return await Promise.race([active.dispatch, timeout.promise]);
    } finally {
      const release = () => { if (starts.get(active.launchToken) === active) starts.delete(active.launchToken); };
      if (active.early && active.dispatch) void active.dispatch.then(release, release); else release();
    }
  };
  subscriptions.push(vscode.commands.registerCommand("entomatical.codexPanelStartWithPermissions", startPanel));
  subscriptions.push(vscode.commands.registerCommand("entomatical.codexPanelCancelStart", async (launchToken) => {
    if (!launchToken) return;
    let active = starts.get(launchToken);
    if (!active) for (const turn of turns.values()) if (turn.launchToken === launchToken && turn.turnId) { active = turn; break; }
    if (!active) return;
    active.cancelled = true;
    if (active.early) { for (const ev of active.early.replies) delete ev.finalAnswer; active.early.replies.clear(); }
    if (active.turnId && !active.completed) await interrupt(active);
  }));
  subscriptions.push(vscode.commands.registerCommand("entomatical.codexPanelStop", async (threadId) => {
    const active = turns.get(threadId);
    if (active?.early) {
      let stopTimer;
      try {
        await Promise.race([
          active.dispatch,
          new Promise((_, reject) => { stopTimer = unrefTimer(stopWaitTimeoutMs, () => reject(new Error("Codex has not reported an active turn to stop"))); }),
        ]);
      } catch (e) { if (!active.early) return; throw e; } finally { clearTimeout(stopTimer); }
      if (active.completed) return;
    }
    if (!active?.turnId) throw new Error("Codex has not reported an active turn to stop");
    await interrupt(active);
  }));
  subscriptions.push(vscode.commands.registerCommand("entomatical.codexPanelArchive", async (threadId) => {
    if (typeof threadId !== "string" || !threadId) return;
    await request("thread/archive", { threadId });
  }));
  subscriptions.push(vscode.commands.registerCommand("entomatical.codexPanelName", async (threadId, name) => {
    if (typeof threadId !== "string" || !threadId || typeof name !== "string" || !name.trim()) return;
    await request("thread/name/set", { threadId, name: name.trim() });
  }));
  subscriptions.push(vscode.commands.registerCommand("entomatical.codexPanelStartWithTokenStopV1", startPanel));
  subscriptions.push(vscode.commands.registerCommand("entomatical.codexPanelControlV1", async (options) => {
    const { threadId, action, text, expectedTurnId } = options;
    const check = async turnId => {
      if (!await cmd("entomatical.codexPanelCanControl", options.token, threadId, turnId)) {
        throw new Error("The card or its panel changed before the request could be sent.");
      }
    };
    await ready(); await check();
    const read = async () => {
      const { thread } = await request("thread/read", { threadId, includeTurns: false });
      if (thread?.id !== threadId) throw new Error("Codex did not confirm this card's thread.");
      return thread.status;
    };
    let status = await read();
    if (status?.type === "notLoaded" && (action === "followUp" || action === "resumeGoal") && !expectedTurnId) {
      await check(); await openPanel(threadId, false, options.viewColumn); status = await read();
    }
    if ((status?.type === "idle" || status?.type === "notLoaded") && turns.get(threadId)?.disconnected) dropDisconnected(threadId);
    if (action === "pauseGoal" || action === "resumeGoal") {
      const pause = action === "pauseGoal", { goal } = await request("thread/goal/get", { threadId });
      if (goal?.threadId !== threadId || goal.objective !== options.expectedObjective || (pause ? goal.status !== "active" : !["paused", "blocked", "stalled"].includes(goal.status))) {
        publishGoal(threadId, goal); throw new Error("The goal changed in Codex. Check the card before trying again.");
      }
      if (!pause && (status?.type === "notLoaded" || isWaiting(status))) throw new Error("Open the Codex panel and resolve any pending request first.");
      await check();
      return setGoal(threadId, pause ? "paused" : "active");
    }
    if (status?.type === "idle" && action === "followUp" && !expectedTurnId && !turns.has(threadId)) {
      await check();
      const result = await send("turn/start", { threadId, input: [{ type: "text", text }] });
      if (!result?.turn?.id) throw new Error("Codex did not confirm the follow-up turn. Check the panel before sending again.");
      return;
    }
    if (status?.type !== "active") throw new Error("Codex has no active turn on this card to control.");
    if (action !== "stop" && isWaiting(status)) throw new Error("Codex is waiting for an answer in its panel.");
    const first = turns.get(threadId);
    if (first && !first.turnId) throw new Error("Codex has not confirmed the first turn yet.");
    const turnId = expectedTurnId || first?.turnId || (await request("thread/turns/list",
      { threadId, sortDirection: "desc", limit: 1, itemsView: "notLoaded" })).data?.find(turn => turn.status === "inProgress")?.id;
    if (!turnId || (first && first.turnId !== turnId)) throw new Error("Codex has not confirmed the active turn on this card.");
    await check(turnId);
    if (action === "stop") {
      if (first) return interrupt(first);
      markStoppingLater(threadId, turnId);
      try { await send("turn/interrupt", { threadId, turnId }); } catch (error) {
        if (!(error instanceof UnknownOutcome) && stoppingLater.get(threadId)?.turnId === turnId) clearStoppingLater(threadId);
        throw error;
      }
    } else if (action === "steer" || action === "followUp") {
      const result = await send("turn/steer", { threadId, expectedTurnId: turnId, input: [{ type: "text", text }] });
      if (result?.turnId !== turnId) throw new Error("Codex did not confirm the steer. Check the panel before sending again.");
    } else throw new Error("Unknown Codex panel action.");
  }));
  subscriptions.push({ dispose() { disposed = true; initialized = false; fail(new Error("Panel bridge disposed")); turns.clear(); starts.clear(); } });
};
