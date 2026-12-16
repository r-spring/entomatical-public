// Shared relay and wrapper plumbing for entomatical-codex.js, entomatical-grok.js and entomatical-claude.js.
// Node built-ins only: these scripts run before Entomatical's own code is loaded.
"use strict";
const fs = require("fs"), os = require("os"), path = require("path"), { spawn } = require("child_process");

const NL_RE = /\r?\n/;
const MEM_LIMIT_RE = /^mem=([1-9][0-9]*[MG])$/;
let _waitBuf, _tmpSeq = 0;
const waitMs = (ms) => Atomics.wait((_waitBuf ??= new Int32Array(new SharedArrayBuffer(4))), 0, 0, ms);
const real = (f) => { try { return fs.realpathSync(f); } catch { return undefined; } };

function runnable(f, self, launcher) {
  try {
    if (!fs.statSync(f).isFile()) return false;
    fs.accessSync(f, fs.constants.X_OK);
    const resolved = real(f);
    return !!resolved && resolved !== self && (!launcher || resolved.toLowerCase() !== launcher);
  } catch {
    return false;
  }
}

function readInner(name) {
  try { return fs.readFileSync(path.join(os.homedir(), ".entomatical", name), "utf8").split(NL_RE, 2); } catch { return []; }
}

function findBinary(binName, inner, self, launcher, pathSep = path.delimiter) {
  if (inner && runnable(inner, self, launcher)) return inner;
  const winSep = process.platform === "win32" || pathSep === ";";
  for (const dir of (process.env.PATH ?? "").split(pathSep)) {
    const d = winSep ? dir.trim().replace(/^"+|"+$/g, "") : dir;
    if (!d || !path.isAbsolute(d)) continue;
    const file = path.join(d, binName);
    if (runnable(file, self, launcher)) return file;
  }
  return undefined;
}

function memLimitEnv(memory) {
  const limit = process.platform === "linux" ? MEM_LIMIT_RE.exec(memory)?.[1] : undefined;
  return limit ? { ...process.env, CLAUDE_SCOPE_MEM_MAX: limit } : undefined;
}

function lines(stream, on, { maxLen = Infinity, authenticating, onOverflow } = {}) {
  const parts = [];
  let len = 0, skipping = false;
  stream.setEncoding("utf8");
  stream.on("data", (d) => {
    let from = 0;
    for (let nl; (nl = d.indexOf("\n", from)) >= 0; from = nl + 1) {
      const tail = d.slice(from, nl);
      if (skipping) {
        onOverflow(tail + "\n");
        skipping = false;
        continue;
      }
      if (len + tail.length > maxLen) {
        if (onOverflow) {
          for (const p of parts) onOverflow(p);
          parts.length = 0;
          len = 0;
          onOverflow(tail + "\n");
          continue;
        }
        stream.destroy();
        return;
      }
      const line = parts.length ? (parts.push(tail), parts.join("")) : tail;
      parts.length = 0;
      len = 0;
      on(line);
      if (stream.destroyed) return;
    }
    if (from < d.length) {
      const rest = from === 0 ? d : d.slice(from);
      if (skipping) { onOverflow(rest); return; }
      len += rest.length;
      if ((authenticating?.() && len > 64) || len > maxLen) {
        if (onOverflow && !(authenticating?.())) {
          for (const p of parts) onOverflow(p);
          parts.length = 0;
          len = 0;
          skipping = true;
          onOverflow(rest);
          return;
        }
        stream.destroy();
        return;
      }
      parts.push(rest);
    }
  });
}

function makeWriter(src, dst) {
  let paused = false, disposed = false;
  const onDrain = () => {
    paused = false;
    if (!disposed && !src.destroyed) src.resume();
  };
  const write = (data) => {
    if (!data.length || disposed || dst.destroyed || dst.writableEnded) return;
    if (!dst.write(data) && !paused) {
      paused = true;
      src.pause();
      dst.once("drain", onDrain);
    }
  };
  write.dispose = () => {
    disposed = true;
    paused = false;
    dst.removeListener("drain", onDrain);
  };
  return write;
}

const parse = (line) => { try { const m = JSON.parse(line); return m && typeof m === "object" ? m : {}; } catch { return {}; } };
const exitCode = (code, signal) => code ?? (signal ? 128 + (os.constants.signals[signal] ?? 0) : 1);

function retry(fn, { attempts = 10, delayMs = () => 50 } = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      return fn();
    } catch (e) {
      if (attempt >= attempts || (e.code !== "EPERM" && e.code !== "EBUSY" && e.code !== "EACCES")) throw e;
      waitMs(delayMs(attempt));
    }
  }
}

function writeAtomic(file, text, { mode, ensureDir, attempts = 5, delayMs = (a) => 25 * a } = {}) {
  const tmp = `${file}.${process.pid}.${++_tmpSeq}.tmp`;
  let renamed = false;
  try {
    const writeOpts = mode !== undefined ? { mode } : undefined;
    try {
      fs.writeFileSync(tmp, text, writeOpts);
    } catch (e) {
      if (!ensureDir || e.code !== "ENOENT") throw e;
      fs.mkdirSync(ensureDir, { recursive: true });
      fs.writeFileSync(tmp, text, writeOpts);
    }
    retry(() => { fs.renameSync(tmp, file); renamed = true; }, { attempts, delayMs });
  } finally {
    if (!renamed) try { fs.rmSync(tmp, { force: true }); } catch { /* gone */ }
  }
}

function writeJsonAtomic(file, value, opts) {
  writeAtomic(file, JSON.stringify(value), opts);
}

function passthrough(command, args, { cwd, env, name, win, onError } = {}) {
  const fail = onError ?? ((e) => { process.stderr.write(`${name}: ${e.message}\n`); process.exit(127); });
  let child;
  try {
    child = spawn(command, args, { ...(cwd ? { cwd } : {}), env, stdio: "inherit", windowsHide: true });
  } catch (e) {
    fail(e);
    return;
  }
  child.on("error", fail);
  child.on("exit", (code, signal) => process.exit(exitCode(code, signal)));
  for (const s of win ? ["SIGTERM", "SIGINT"] : ["SIGTERM", "SIGINT", "SIGHUP"]) {
    process.on(s, () => { try { child.kill(s); } catch { /* gone */ } });
  }
}

function makeStop(child, { win, onStop, killOnWin = true } = {}) {
  let stopping = false;
  const killGroup = (sig) => {
    try { process.kill(win ? child.pid : -child.pid, sig); } catch { /* already gone */ }
  };
  const stop = (sig) => {
    if (stopping) return;
    stopping = true;
    onStop?.();
    if (win) {
      if (killOnWin) killGroup(sig);
      process.exit(128 + (os.constants.signals[sig] ?? 0));
    }
    killGroup(sig);
    setTimeout(() => {
      killGroup("SIGKILL");
      process.exit(128 + (os.constants.signals[sig] ?? 0));
    }, 3000).unref();
  };
  stop.isStopping = () => stopping;
  stop.killGroup = killGroup;
  return stop;
}

function attachStop(child, { win, onStop, onClose, onStdoutError, killOnWin = true, signalsOnWin = true } = {}) {
  const stop = makeStop(child, { win, onStop, killOnWin });
  for (const s of win ? (signalsOnWin ? ["SIGTERM", "SIGINT"] : []) : ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(s, () => stop(s));
  process.stdout.on("error", (e) => { onStdoutError?.(e); stop("SIGTERM"); });
  child.on("close", (code, signal) => {
    if (stop.isStopping() && !win) stop.killGroup("SIGKILL");
    onClose?.();
    drainExit(code, signal);
  });
  return stop;
}

function drainExit(code, signal) {
  const exit = () => process.exit(exitCode(code, signal));
  process.stdout.write("", exit);
  setTimeout(exit, 3000).unref(); // a reader that is alive but never reads again
}

module.exports = {
  NL_RE,
  waitMs,
  real,
  readInner,
  findBinary,
  memLimitEnv,
  lines,
  makeWriter,
  parse,
  retry,
  writeAtomic,
  writeJsonAtomic,
  passthrough,
  makeStop,
  attachStop,
  drainExit,
};
