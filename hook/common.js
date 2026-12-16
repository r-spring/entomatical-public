// Shared helpers for Entomatical's hook scripts (Node built-ins only).
"use strict";
const fs = require("fs");
let _path, _waitBuf, _tmpSeq = 0;
const getPath = () => (_path ??= require("path"));
const waitMs = (ms) => Atomics.wait((_waitBuf ??= new Int32Array(new SharedArrayBuffer(4))), 0, 0, ms);
const AB_SAFE_RE = /^ab-[a-z0-9-]+$/;

/** Reads stdin completely (blocking readSync loop, falling back to stream events on EAGAIN). */
function readStdin(cb) {
  const chunks = [], buf = Buffer.allocUnsafe(8192);
  try {
    for (;;) {
      let n = 0;
      try { n = fs.readSync(0, buf, 0, buf.length, null); } catch (e) { if (e && e.code === "EOF") break; throw e; }
      if (n === 0) break;
      chunks.push(Buffer.from(buf.subarray(0, n)));
    }
  } catch (e) {
    if (e && e.code === "EAGAIN") {
      process.stdin.on("error", () => {}).on("data", (c) => chunks.push(typeof c === "string" ? Buffer.from(c) : c))
        .on("end", () => cb(Buffer.concat(chunks).toString("utf8")));
      return;
    }
    cb("");
    return;
  }
  cb(Buffer.concat(chunks).toString("utf8"));
}

/** Finding 15 guard: only gate/brief ab-* sub-agents inside a repo with docs/parity/FEATURES.md and .claude/agents/<type>.md. */
function isEntomaticalAgent(cwd, type) {
  if (typeof type !== "string" || !AB_SAFE_RE.test(type)) return false;
  const path = getPath();
  return fs.existsSync(path.join(cwd, "docs", "parity", "FEATURES.md"))
    && fs.existsSync(path.join(cwd, ".claude", "agents", `${type}.md`));
}

/** Parses JSON text into an object (or array when allowArray), returning fallback on error or non-object. */
function parseJsonSafe(text, fallback = {}, allowArray = false) {
  try {
    const v = JSON.parse(text);
    return v && typeof v === "object" && (allowArray || !Array.isArray(v)) ? v : fallback;
  } catch {
    return fallback;
  }
}

/** Reads and parses a JSON file (objects or arrays), returning fallback if missing, invalid, or primitive. */
function readJsonSafe(file, fallback = undefined) {
  try {
    const v = JSON.parse(retryFile(() => fs.readFileSync(file, "utf8")));
    return v && typeof v === "object" ? v : fallback;
  } catch {
    return fallback;
  }
}

/** Retries a file operation up to 5 times while Windows holds a lock (EPERM, EBUSY, EACCES). */
function retryFile(fn) {
  for (let attempt = 1; ; attempt++) {
    try { return fn(); } catch (e) {
      if (attempt >= 5 || (e.code !== "EPERM" && e.code !== "EBUSY" && e.code !== "EACCES")) throw e;
      waitMs(25 * attempt);
    }
  }
}

/** Appends text to file, creating dir (or dirname) on ENOENT. */
function appendWithDir(file, text, dir = getPath().dirname(file)) {
  try {
    fs.appendFileSync(file, text);
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(file, text);
  }
}

/** Writes text to file atomically via a temp file and retried rename. */
function writeAtomic(file, text, dir) {
  const tmp = `${file}.${process.pid}.${++_tmpSeq}.tmp`;
  let renamed = false;
  try {
    try {
      fs.writeFileSync(tmp, text);
    } catch (e) {
      if (!dir || e.code !== "ENOENT") throw e;
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(tmp, text);
    }
    retryFile(() => { fs.renameSync(tmp, file); renamed = true; });
  } finally {
    if (!renamed) try { fs.rmSync(tmp, { force: true }); } catch { /* gone */ }
  }
}

module.exports = { waitMs, readStdin, isEntomaticalAgent, parseJsonSafe, readJsonSafe, retryFile, appendWithDir, writeAtomic };
