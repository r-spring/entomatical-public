// Claude Code status line command for sessions Entomatical starts in a terminal. The CLI pipes its status JSON in;
// the rate_limits part is written to <usage dir>\<account key>.json for the board, and a one-line summary is
// printed for the terminal. Usage data comes from nowhere else. Panel sessions never run this;
// the wrapper reads the stream's rate_limit_event instead.
const fs = require("fs");
let _waitBuf, _tmpSeq = 0;
const waitMs = (ms) => Atomics.wait((_waitBuf ??= new Int32Array(new SharedArrayBuffer(4))), 0, 0, ms);
const REFRESH_MS = 60_000;
const appendWithDir = (file, text, dir) => {
  try {
    fs.appendFileSync(file, text);
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(file, text);
  }
};
const writeAtomic = (file, text, dir) => {
  const tmp = `${file}.${process.pid}.${++_tmpSeq}.tmp`;
  let renamed = false;
  try {
    try {
      fs.writeFileSync(tmp, text);
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(tmp, text);
    }
    for (let attempt = 1; ; attempt++) {
      try { fs.renameSync(tmp, file); renamed = true; return; } catch (e) {
        if (attempt >= 5 || (e.code !== "EPERM" && e.code !== "EBUSY" && e.code !== "EACCES")) throw e;
        waitMs(25 * attempt);
      }
    }
  } finally {
    if (!renamed) try { fs.rmSync(tmp, { force: true }); } catch { /* gone */ }
  }
};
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
readStdin((data) => {
  try {
    let status = {};
    try { status = JSON.parse(data) || {}; } catch { /* print nothing */ }
    const r = status.rate_limits;
    const five = r && r.five_hour && typeof r.five_hour.used_percentage === "number" ? r.five_hour.used_percentage : undefined;
    const week = r && r.seven_day && typeof r.seven_day.used_percentage === "number" ? r.seven_day.used_percentage : undefined;
    if (five === undefined && week === undefined) {
      const name = status.model && status.model.display_name;
      if (typeof name === "string" && name) process.stdout.write(name);
      return;
    }
    const path = require("path");
    const dir = process.env.ENTOMATICAL_USAGE_DIR || path.join(require("os").homedir(), ".entomatical", "usage");
    try {
      const key = process.argv[2] || "main";
      const file = path.join(dir, `${key}.json`);
      const now = Date.now();
      const fiveHourResets = r.five_hour && r.five_hour.resets_at;
      const weekResets = r.seven_day && r.seven_day.resets_at;
      const next = { fiveHour: five, week, fiveHourResets, weekResets, at: now, source: "statusline" };
      // Every reading that differs from the last one goes to <key>.readings.jsonl with the session that saw it, so a later study
      // can put each change in the limits beside the API calls made at that time (hook.js writes those).
      let last = {};
      try {
        const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
        if (parsed && typeof parsed === "object") last = parsed;
      } catch { /* no earlier reading */ }
      const scoped = Array.isArray(last.scoped) ? last.scoped : undefined; // per-model limits (Fable) come only from the board's usage query
      const changed = (last.fiveHour ?? undefined) !== (five ?? undefined)
        || (last.week ?? undefined) !== (week ?? undefined)
        || (last.fiveHourResets ?? undefined) !== (fiveHourResets ?? undefined)
        || (last.weekResets ?? undefined) !== (weekResets ?? undefined);
      const stale = typeof last.at !== "number" || now - last.at >= REFRESH_MS;
      const newer = typeof last.at === "number" && last.at > now;
      if (!newer && changed) {
        appendWithDir(path.join(dir, `${key}.readings.jsonl`), JSON.stringify({ ...next, sessionId: status.session_id }) + "\n", dir);
      }
      if (!newer && (changed || stale)) {
        writeAtomic(file, JSON.stringify({ ...next, scoped }), dir);
      }
    } catch { /* locked or unwritable: the summary still prints */ }
    process.stdout.write(`5h ${five === undefined ? "?" : five}% · week ${week === undefined ? "?" : week}%`);
  } catch { /* fail open: never print a trace in the session's status bar */ }
});
