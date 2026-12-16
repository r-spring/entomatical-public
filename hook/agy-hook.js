#!/usr/bin/env node
// Antigravity SessionStart hook: injects an Entomatical card's one-time launch brief as a hidden system message
// instead of prepending it to the user's visible prompt. Non-Entomatical folders return {} immediately.
"use strict";
const fs = require("node:fs");
const path = require("node:path");

const WORKTREE_RE = /^(.+)[\\/]\.entomatical[\\/]wt[\\/]([^\\/]+)[\\/]?$/i;
const CARD_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const MAX_BYTES = 1024 * 1024;
const INPUT_MS = 400;

function fromUri(raw) {
  if (typeof raw !== "string") return "";
  let s = raw.trim();
  if (/^file:\/\//i.test(s)) {
    s = s.replace(/^file:\/\//i, "");
    try { s = decodeURIComponent(s); } catch { /* keep raw */ }
    if (/^localhost\//i.test(s)) s = s.slice("localhost".length);
    s = s.replace(/^\/([A-Za-z]:)/, "$1");
  }
  return s;
}

function readBriefFromPayload(payload) {
  if (!payload || typeof payload !== "object") return undefined;
  const dirs = [payload.cwd, ...(Array.isArray(payload.workspacePaths) ? payload.workspacePaths : [])];
  for (const raw of dirs) {
    const m = WORKTREE_RE.exec(fromUri(raw));
    if (!m || !CARD_ID_RE.test(m[2])) continue;
    const file = path.join(m[1], ".entomatical", "agy-brief", `${m[2]}.txt`);
    let text;
    try { text = fs.readFileSync(file, "utf8").trim(); } catch { continue; }
    try { fs.rmSync(file, { force: true }); } catch { /* best-effort consume */ }
    if (text) return text;
  }
  return undefined;
}

function hookResult(payload) {
  const text = readBriefFromPayload(payload);
  return text ? { injectSteps: [{ systemMessage: { systemMessage: text } }] } : {};
}

if (require.main === module) {
  const chunks = [];
  let size = 0, done = false;
  const finish = () => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    let payload;
    try { payload = JSON.parse(Buffer.concat(chunks, size).toString("utf8")); } catch { /* ignore */ }
    process.stdout.write(JSON.stringify(hookResult(payload)) + "\n");
  };
  const timer = setTimeout(finish, INPUT_MS);
  process.stdin.on("data", (chunk) => {
    if (done) return;
    size += chunk.length;
    if (size > MAX_BYTES) { process.stdin.destroy(); finish(); return; }
    chunks.push(chunk);
  });
  process.stdin.once("end", finish);
  process.stdin.once("error", finish);
} else {
  module.exports = { fromUri, readBriefFromPayload, hookResult };
}
