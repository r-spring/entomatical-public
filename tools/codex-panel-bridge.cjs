// Entomatical's private bridge to Codex's own panel (F37). Entomatical loads it in its extension host with the Codex relay's connection
// (src/codexRelay.ts): the relay sits where chatgpt.cliExecutable points, so the panel and these requests share the Codex extension's
// own app-server. A card's thread is made here, opened in Codex's editor, and its prompt sent as the first turn; the panel answers
// approvals itself.
"use strict";

const GIT_SHA_RE = /^[0-9a-f]{40,64}$/i;
const APPROVAL_POLICIES = new Set(["never", "on-request"]);
const SANDBOXES = new Set(["read-only", "workspace-write", "danger-full-access"]);
const USER_INPUT_REQUEST_METHODS = new Set([
  "item/tool/requestUserInput",
  "item/tool/requestOptionPicker",
  "item/tool/requestSetupCodexContextPicker",
  "item/plan/requestImplementation",
  "mcpServer/elicitation/request",
]);
const APPROVAL_REQUEST_METHODS = new Set([
  "item/commandExecution/requestApproval",
  "item/fileChange/requestApproval",
  "item/permissions/requestApproval",
  "execCommandApproval",
  "applyPatchApproval",
]);
let _asks;
const getAsks = () => (_asks ??= require("../hook/hook.js").asks);

module.exports = function installPanelBridge(vscode, connection, subscriptions) {
  const provider = "entomatical-panel";
  const pending = new Map();
  const turns = new Map();
  const starts = new Map();
  const stoppingLater = new Map();
  const pendingServerRequests = new Map(); // threadId -> Map<requestIdKey, "waitingOnUserInput" | "waitingOnApproval">
  let sequence = 0;
  let initialized = !!connection.initialized;
  let initializationError;
  const waiting = new Set();
  class UnknownOutcome extends Error {}

  // Before acknowledgement any same-thread terminal may belong to another turn. Bound full answers and turn count per launch.
  const maxEarlyReplies = 4;
  const maxEarlyReplyBytes = 128 * 1024; // UTF-8 text and item ID together; at most 512 KiB across four replies
  const maxEarlyTurns = 64;
  const maxStoppingLater = 128;
  const stoppingLaterTtlMs = 300_000;
  const lateReplyExpiryMs = 300_000; // hard expiry for timed-out turn/start or interrupt routes
  const disconnectedTurnExpiryMs = 60_000;
  const stopWaitTimeoutMs = 60_000;
  let disposed = false;
  function terminalEvidence({ params, error }, byteLimit = Infinity) {
    const { threadId, turn } = params;
    if (turn.status !== "completed" || turn.error !== null || error != null || params.error != null
      || (params.turnId !== undefined && params.turnId !== turn.id)
      || (turn.threadId !== undefined && turn.threadId !== threadId)) return;
    const success = { outcome: "completed" };
    if (!byteLimit) return success;
    const finals = Array.isArray(turn.items) ? turn.items.filter(item => item?.type === "agentMessage" && item.phase === "final_answer") : [];
    if (finals.length !== 1) return success;
    const [item] = finals;
    if (typeof item.id !== "string" || typeof item.text !== "string"
      || (byteLimit !== Infinity && Buffer.byteLength(item.id) + Buffer.byteLength(item.text) > byteLimit)
      || !item.id.trim() || !item.text.trim()
      || (item.turnId !== undefined && item.turnId !== turn.id)
      || (item.threadId !== undefined && item.threadId !== threadId)
      || turn.items.some(other => other !== item && other?.id === item.id)) return success;
    const asks = getAsks();
    return { ...success, finalAnswer: { itemId: item.id, text: item.text, ...(asks && { asks: asks(item.text) }) } };
  }

  const report = (active, method, status, turnId, evidence) => {
    if (disposed) return;
    void vscode.commands.executeCommand("entomatical.codexPanelEvent", {
      taskId: active.taskId, launchToken: active.launchToken, threadId: active.threadId, turnId, method, status,
      ...(evidence && { terminalEvidence: evidence }),
    }).then(undefined, () => {});
  };
  const clearDisconnectedTimer = (active) => {
    if (active?.disconnectedTimer) { clearTimeout(active.disconnectedTimer); active.disconnectedTimer = undefined; }
  };
  const clearStoppingLater = (threadId) => {
    const entry = stoppingLater.get(threadId);
    if (!entry) return;
    clearTimeout(entry.timer);
    stoppingLater.delete(threadId);
  };
  const clearAllStoppingLater = () => {
    for (const entry of stoppingLater.values()) clearTimeout(entry.timer);
    stoppingLater.clear();
  };
  const markStoppingLater = (threadId, turnId) => {
    clearStoppingLater(threadId);
    if (stoppingLater.size >= maxStoppingLater) {
      const oldest = stoppingLater.keys().next().value;
      if (oldest !== undefined) clearStoppingLater(oldest);
    }
    const entry = { turnId, timer: undefined };
    entry.timer = setTimeout(() => {
      if (stoppingLater.get(threadId) === entry) stoppingLater.delete(threadId);
    }, stoppingLaterTtlMs);
    entry.timer.unref?.();
    stoppingLater.set(threadId, entry);
  };
  const dropPending = (id) => {
    if (!id) return;
    const item = pending.get(id);
    if (item) { clearTimeout(item.timer); pending.delete(id); }
  };
  const complete = (active, { status, evidence }, buffered = false) => {
    active.completed = true;
    active.status = status;
    clearDisconnectedTimer(active);
    turns.delete(active.threadId);
    dropPending(active.expiredInterruptId);
    // CancelStart already placed the card in interrupted Review. Settle B locally without replaying its earlier success.
    if (buffered && active.cancelled && status === "completed") return;
    report(active, "turn/completed", status, active.turnId, evidence);
    if (active.interruptRequested) {
      void send("thread/backgroundTerminals/clean", { threadId: active.threadId }).catch(() => {});
    }
  };

  const fail = (error) => {
    clearAllStoppingLater();
    pendingServerRequests.clear();
    initializationError = error instanceof Error ? error : new Error(String(error));
    for (const item of waiting) item.reject(initializationError);
    waiting.clear();
    for (const item of pending.values()) { clearTimeout(item.timer); item.reject(new UnknownOutcome(initializationError.message)); }
    pending.clear();
    for (const [threadId, active] of [...turns]) {
      clearDisconnectedTimer(active);
      if (disposed || !active.turnId) {
        active.early = undefined;
        turns.delete(threadId);
      } else {
        active.disconnected = true;
        active.disconnectedTimer = setTimeout(() => {
          active.disconnectedTimer = undefined;
          if (turns.get(threadId) === active && active.disconnected) turns.delete(threadId);
        }, disconnectedTurnExpiryMs);
        active.disconnectedTimer.unref?.();
      }
    }
  };
  const forwardNativeActivity = (threadId, method, message) => {
    // Later turns can start in the native composer. Send only lifecycle metadata; the Board resolves its own cards.
    const turn = message.params?.turn;
    const stopping = stoppingLater.get(threadId);
    if (stopping && turn?.id && (method === "turn/completed" && turn.id === stopping.turnId || method === "turn/started" && turn.id !== stopping.turnId)) {
      clearStoppingLater(threadId);
      if (method === "turn/completed" && turn.status === "interrupted") void send("thread/backgroundTerminals/clean", { threadId }).catch(() => {});
    } else if (stopping && method === "thread/status/changed" && message.params.status?.type === "notLoaded") {
      clearStoppingLater(threadId);
    }
    if (threadId && ((method === "turn/started" || method === "turn/completed") && turn?.id || method === "thread/status/changed")) {
      void vscode.commands.executeCommand("entomatical.codexPanelActivity", { threadId, method, turnId: turn?.id,
        status: method === "thread/status/changed" ? message.params.status : turn.status }).then(undefined, () => {});
    }
  };
  subscriptions.push(connection.registerProvider(provider, {
    onInitialized() {
      initialized = true;
      initializationError = undefined;
      for (const item of waiting) item.resolve();
      waiting.clear();
    },
    onFatalError(error) { initialized = false; fail(error); },
    onResult(message) {
      const id = String(message.id);
      const item = pending.get(id);
      if (!item) return;
      pending.delete(id);
      clearTimeout(item.timer);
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
      const status = { type: "active", activeFlags: [...new Set(byId.values())] };
      const active = turns.get(threadId);
      if (active) {
        active.threadStatus = status;
        if (!active.cancelled || active.interruptRefused) report(active, "thread/status/changed", status);
      } else {
        forwardNativeActivity(threadId, "thread/status/changed", { params: { threadId, status } });
      }
    },
    onNotification(message) {
      if (disposed) return;
      const { method } = message;
      if (method === "serverRequest/resolved") {
        const threadId = typeof message.params?.threadId === "string" ? message.params.threadId : undefined;
        const reqKey = message.params?.requestId !== undefined ? JSON.stringify(message.params.requestId) : undefined;
        if (!threadId || reqKey === undefined) return;
        const byId = pendingServerRequests.get(threadId);
        if (!byId || !byId.delete(reqKey)) return;
        const activeFlags = [...new Set(byId.values())];
        if (!byId.size) pendingServerRequests.delete(threadId);
        const status = { type: "active", activeFlags };
        const active = turns.get(threadId);
        if (active) {
          active.threadStatus = status;
          if (!active.cancelled || active.interruptRefused) report(active, "thread/status/changed", status);
        } else {
          forwardNativeActivity(threadId, "thread/status/changed", { params: { threadId, status } });
        }
        return;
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
        if (active.disconnected && (active.threadStatus?.type === "idle" || active.threadStatus?.type === "notLoaded")) {
          clearDisconnectedTimer(active);
          turns.delete(threadId);
        }
        return;
      }
      const { id, status } = message.params.turn ?? {};
      if (typeof id !== "string" || !id.trim()) return;
      if (!active.early && id !== active.turnId) {
        if (active.disconnected) {
          clearDisconnectedTimer(active);
          turns.delete(threadId);
          return forwardNativeActivity(threadId, method, message);
        }
        return;
      }
      if (active.early) {
        const { eventsByTurn, replies } = active.early;
        if (!eventsByTurn.has(id) && eventsByTurn.size >= maxEarlyTurns) {
          const oldestKey = eventsByTurn.keys().next().value;
          const oldest = eventsByTurn.get(oldestKey);
          if (oldest) for (const ev of oldest.values()) if (ev?.evidence) replies.delete(ev.evidence);
          eventsByTurn.delete(oldestKey);
        }
        const events = eventsByTurn.get(id) ?? new Map();
        const first = events.get(method);
        const keepReply = first ? !!first.evidence?.finalAnswer : replies.size < maxEarlyReplies;
        const evidence = method === "turn/completed" && !active.cancelled
          ? terminalEvidence(message, keepReply ? maxEarlyReplyBytes : 0) : undefined;
        if (!first) {
          events.set(method, { status, evidence });
          if (evidence?.finalAnswer) replies.add(evidence);
        } else if (first.evidence) {
          // Preserve the legacy first status. Only carry evidence that the buffered terminal notices agree on.
          if (!evidence || first.evidence.finalAnswer?.itemId !== evidence.finalAnswer?.itemId
            || first.evidence.finalAnswer?.text !== evidence.finalAnswer?.text) {
            replies.delete(first.evidence);
            delete first.evidence.finalAnswer;
            if (!evidence) first.evidence = undefined;
          }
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
  const send = (method, params, { onTimeout, interruptTarget, onReply } = {}) => {
    return new Promise((resolve, reject) => {
      const id = String(++sequence);
      const entry = { resolve, reject, timer: undefined, onReply };
      entry.timer = setTimeout(() => {
        if (onTimeout) {
          // Keep the original request ID for a late answer, bounded by a hard expiry so dropped RPCs cannot leak forever.
          entry.timer = setTimeout(() => {
            if (pending.get(id) !== entry) return;
            pending.delete(id);
            reject(new UnknownOutcome(`Codex did not answer ${method}; its outcome is unknown`));
          }, lateReplyExpiryMs);
          entry.timer.unref?.();
          return onTimeout();
        }
        // The caller gets its timeout now. Only the latest interrupt on a live turn retains a route for its late reply.
        if (interruptTarget && !interruptTarget.completed) {
          interruptTarget.expiredInterruptId = id;
          entry.timer = setTimeout(() => {
            if (pending.get(id) !== entry) return;
            pending.delete(id);
            if (interruptTarget.expiredInterruptId === id) interruptTarget.expiredInterruptId = undefined;
          }, lateReplyExpiryMs);
          entry.timer.unref?.();
        } else pending.delete(id);
        reject(new UnknownOutcome(`Codex did not answer ${method}; its outcome is unknown`));
      }, 30_000);
      pending.set(id, entry);
      try { connection.sendRequest(provider, id, method, params); }
      catch (e) {
        clearTimeout(entry.timer);
        pending.delete(id);
        reject(method === "turn/start" ? new UnknownOutcome(String(e?.message ?? e)) : e);
      }
    });
  };
  const request = async (method, params, onTimeout) => {
    await ready();
    return send(method, params, { onTimeout });
  };

  const interrupt = (active) => {
    // CancelStart and the board's Stop after a late launch result can race.
    if (active.stopping) return active.stopping;
    const stopping = ready().then(() => {
      // An exact completion or late acceptance can settle Stop while the transport is becoming ready.
      if (turns.get(active.threadId) !== active || active.stopping !== stopping) return;
      if (initializationError) throw initializationError; // disconnected after ready() resolved
      dropPending(active.expiredInterruptId);
      active.expiredInterruptId = undefined;
      active.interruptRefused = false;
      active.interruptRequested = true;
      return send("turn/interrupt", { threadId: active.threadId, turnId: active.turnId }, {
        interruptTarget: active,
        onReply(error, id) {
          if (error) {
            active.interruptRefused = true;
            if (active.stopping === stopping) active.stopping = undefined;
          } else if (active.expiredInterruptId === id) {
            // The caller already saw the timeout; subsequent Stops share the confirmed acceptance.
            active.stopping = Promise.resolve();
          }
          active.expiredInterruptId = undefined;
        },
      });
    }).catch(error => {
      if (active.stopping === stopping) active.stopping = undefined;
      if (!active.completed) throw error;
    });
    active.stopping = stopping;
    return stopping;
  };

  const openPanel = async (threadId, reveal) => {
    const uri = vscode.Uri.from({ scheme: "openai-codex", authority: "route", path: `/local/${threadId}` });
    // The panel asks the server for its thread once it has loaded; a failed webview never starts an unseen task.
    const seen = connection.seen(threadId, 30_000);
    await vscode.commands.executeCommand("vscode.openWith", uri, "chatgpt.conversationEditor", { preview: false, preserveFocus: !reveal });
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
      cwd: options.cwd, ...(options.model ? { model: options.model } : {}),
      sandbox, approvalPolicy,
      ...(options.hooks || options.env || options.messaging ? { config: { ...options.messaging, ...options.hooks, ...(options.env ? { "shell_environment_policy.set": options.env } : {}) } } : {}),
    });
    const threadId = started?.thread?.id;
    if (typeof threadId !== "string" || !threadId) throw new Error("Codex did not return a thread id");
    if (active.cancelled) throw new Error("The task was cancelled before its panel opened");
    if (options.named && options.title?.trim()) {
      await request("thread/name/set", { threadId, name: options.title.trim() });
    } else {
      // A brand-new unnamed thread is not resumable until it is materialized. Record the worktree's existing commit without
      // inventing a title or a model turn; this leaves Codex free to name the conversation itself.
      if (typeof options.gitSha !== "string" || !GIT_SHA_RE.test(options.gitSha)) throw new Error("The worktree's commit is required for an unnamed panel task");
      await request("thread/metadata/update", { threadId, gitInfo: { sha: options.gitSha } });
    }
    if (options.launchToken) {
      const accepted = await vscode.commands.executeCommand("entomatical.codexPanelPrepared", {
        taskId: options.taskId, launchToken: options.launchToken, threadId, transcript: started.thread.path,
      });
      if (!accepted) throw new Error("The task was cancelled before its panel opened");
    }
    await openPanel(threadId, options.reveal === true);
    if (options.launchToken && !(await vscode.commands.executeCommand("entomatical.codexPanelCanStart", {
      taskId: options.taskId, launchToken: options.launchToken, threadId,
    }))) throw new Error("The task was cancelled before its prompt was sent");
    if (active.cancelled) throw new Error("The task was cancelled before its prompt was sent");
    if (turns.get(threadId)?.disconnected) { clearDisconnectedTimer(turns.get(threadId)); turns.delete(threadId); }
    if (turns.has(threadId)) throw new Error("Codex returned a thread with a pending panel dispatch");
    active.threadId = threadId;
    active.early = { eventsByTurn: new Map(), replies: new Set() };
    turns.set(threadId, active);
    const identity = { threadId, transcript: started.thread.path, ...(options.launchToken ? { launchToken: options.launchToken } : {}) };
    const unknown = () => ({ ...identity, completed: false, threadStatus: active.threadStatus, uncertain: true });
    const unidentified = () => {
      active.early = undefined;
      if (turns.get(threadId) === active) { clearDisconnectedTimer(active); turns.delete(threadId); }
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
      if (active.cancelled && !active.completed) {
        // CancelStart returned before the RPC identified the turn. Deliver any eventual refusal to the user.
        try { await interrupt(active); }
        catch (error) { if (!disposed) void vscode.window.showWarningMessage(`Entomatical: could not stop Codex's panel turn: ${error.message}`); }
      }
      return { ...identity, turnId: id, completed: active.completed, status: active.status, threadStatus: active.threadStatus };
    }, error => {
      if (error instanceof UnknownOutcome) return unidentified();
      active.early = undefined;
      turns.delete(threadId);
      if (timedOut) report(active, "dispatch/rejected", error.message);
      throw error;
    });
    return await Promise.race([active.dispatch, timeout.promise]);
    } finally {
      const release = () => { if (starts.get(active.launchToken) === active) starts.delete(active.launchToken); };
      // A timeout result can still be in transit when the Board cancels by token. Keep it until the original RPC settles.
      if (active.early && active.dispatch) void active.dispatch.then(release, release);
      else release();
    }
  };
  subscriptions.push(vscode.commands.registerCommand("entomatical.codexPanelStartWithPermissions", startPanel));

  subscriptions.push(vscode.commands.registerCommand("entomatical.codexPanelCancelStart", async (launchToken) => {
    if (!launchToken) return;
    // The original RPC can settle before the Board receives its result. Its acknowledged turn still owns the token.
    let active = starts.get(launchToken);
    if (!active) {
      for (const turn of turns.values()) {
        if (turn.launchToken === launchToken && turn.turnId) { active = turn; break; }
      }
    }
    if (!active) return;
    active.cancelled = true;
    if (active.early) {
      for (const evidence of active.early.replies) delete evidence.finalAnswer;
      active.early.replies.clear();
    }
    if (active.turnId && !active.completed) await interrupt(active);
  }));

  subscriptions.push(vscode.commands.registerCommand("entomatical.codexPanelStop", async (threadId) => {
    const active = turns.get(threadId);
    if (active?.early) {
      // Keep this exact launch across the wait, even if the thread route changes before the reply.
      let stopTimer;
      try {
        await Promise.race([
          active.dispatch,
          new Promise((_, reject) => {
            stopTimer = setTimeout(() => reject(new Error("Codex has not reported an active turn to stop")), stopWaitTimeoutMs);
            stopTimer.unref?.();
          }),
        ]);
      } catch (e) {
        if (!active.early) return; // explicit turn/start rejection: nothing to stop
        throw e;
      } finally { clearTimeout(stopTimer); }
      if (active.completed) return;
    }
    if (!active?.turnId) throw new Error("Codex has not reported an active turn to stop");
    await interrupt(active);
  }));
  subscriptions.push(vscode.commands.registerCommand("entomatical.codexPanelStartWithTokenStopV1", startPanel));

  // Resolve the turn on the panel's connection. A changed turn is a refusal, never an invitation to start another.
  subscriptions.push(vscode.commands.registerCommand("entomatical.codexPanelControlV1", async (options) => {
    const { threadId, action, text, expectedTurnId } = options;
    const check = async turnId => {
      if (!await vscode.commands.executeCommand("entomatical.codexPanelCanControl", options.token, threadId, turnId)) {
        throw new Error("The card or its panel changed before the request could be sent.");
      }
    };
    await ready();
    await check();
    const read = async () => {
      const { thread } = await request("thread/read", { threadId, includeTurns: false });
      if (thread?.id !== threadId) throw new Error("Codex did not confirm this card's thread.");
      return thread.status;
    };
    let status = await read();
    if (status?.type === "notLoaded" && action === "followUp" && !expectedTurnId) {
      await check();
      await openPanel(threadId);
      status = await read();
    }
    if ((status?.type === "idle" || status?.type === "notLoaded") && turns.get(threadId)?.disconnected) {
      clearDisconnectedTimer(turns.get(threadId));
      turns.delete(threadId);
    }
    if (status?.type === "idle" && action === "followUp" && !expectedTurnId && !turns.has(threadId)) {
      await check();
      const result = await send("turn/start", { threadId, input: [{ type: "text", text }] });
      if (!result?.turn?.id) throw new Error("Codex did not confirm the follow-up turn. Check the panel before sending again.");
      return;
    }
    if (status?.type !== "active") throw new Error("Codex has no active turn on this card to control.");
    if (action !== "stop" && status.activeFlags?.some(flag => flag === "waitingOnApproval" || flag === "waitingOnUserInput")) {
      throw new Error("Codex is waiting for an answer in its panel.");
    }
    const first = turns.get(threadId);
    if (first && !first.turnId) throw new Error("Codex has not confirmed the first turn yet.");
    const turnId = expectedTurnId || first?.turnId || (await request("thread/turns/list",
      { threadId, sortDirection: "desc", limit: 1, itemsView: "notLoaded" })).data?.find(turn => turn.status === "inProgress")?.id;
    if (!turnId || first && first.turnId !== turnId) throw new Error("Codex has not confirmed the active turn on this card.");
    await check(turnId);
    if (action === "stop") {
      if (first) return interrupt(first);
      markStoppingLater(threadId, turnId);
      try { await send("turn/interrupt", { threadId, turnId }); }
      catch (error) {
        if (!(error instanceof UnknownOutcome) && stoppingLater.get(threadId)?.turnId === turnId) clearStoppingLater(threadId);
        throw error;
      }
    } else if (action === "steer" || action === "followUp") {
      const result = await send("turn/steer", { threadId, expectedTurnId: turnId, input: [{ type: "text", text }] });
      if (result?.turnId !== turnId) throw new Error("Codex did not confirm the steer. Check the panel before sending again.");
    } else throw new Error("Unknown Codex panel action.");
  }));
  subscriptions.push({
    dispose() {
      disposed = true;
      initialized = false;
      fail(new Error("Panel bridge disposed"));
      turns.clear();
      starts.clear();
    },
  });
};
