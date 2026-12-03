// Claude Code status line command for sessions Entomatical starts in a terminal. The CLI pipes its status JSON in;
// the rate_limits part is written to <usage dir>\<account key>.json for the board, and a one-line summary is
// printed for the terminal. Usage data comes from nowhere else. Panel sessions never run this;
// the wrapper reads the stream's rate_limit_event instead.
const fs = require("fs");
const os = require("os");
const path = require("path");
const writeAtomic = (file, text) => {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, text);
    for (let attempt = 1; ; attempt++) {
      try { fs.renameSync(tmp, file); return; } catch (e) {
        if (attempt >= 5 || (e.code !== "EPERM" && e.code !== "EBUSY")) throw e;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
      }
    }
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* gone */ }
    throw e;
  }
};
let data = "";
process.stdin.setEncoding("utf8");
process.stdin.on("error", () => {}).on("data", (c) => (data += c)).on("end", () => {
  let status = {};
  try { status = JSON.parse(data); } catch { /* print nothing */ }
  // Context is a snapshot, not lifetime consumption. Never sum these fields.
  const contextFile = process.argv[3];
  const context = status.context_window;
  if (contextFile && context && typeof context.used_percentage === "number" && Number.isFinite(context.used_percentage) && context.used_percentage >= 0 && context.used_percentage <= 100) {
    try {
      fs.mkdirSync(path.dirname(contextFile), { recursive: true });
      writeAtomic(contextFile, JSON.stringify({ usedPercent: context.used_percentage, capacity: context.context_window_size, at: Date.now(), sessionId: status.session_id }));
    } catch { /* monitoring never interrupts the working session */ }
  }
  const r = status.rate_limits;
  const pct = (w) => (w && typeof w.used_percentage === "number" ? w.used_percentage : undefined);
  const five = pct(r && r.five_hour);
  const week = pct(r && r.seven_day);
  if (five === undefined && week === undefined) {
    process.stdout.write((status.model && status.model.display_name) || "");
    return;
  }
  const dir = process.env.ENTOMATICAL_USAGE_DIR || path.join(os.homedir(), ".entomatical", "usage");
  try {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${process.argv[2] || "main"}.json`);
    const next = { fiveHour: five, week, fiveHourResets: r.five_hour && r.five_hour.resets_at, weekResets: r.seven_day && r.seven_day.resets_at, at: Date.now(), source: "statusline" };
    let scoped; // per-model limits (Fable) come only from the board's usage query: keep its last ones
    // Every reading that differs from the last one goes to <key>.readings.jsonl with the session that saw it, so a later study
    // can put each change in the limits beside the API calls made at that time (hook.js writes those).
    let last = {};
    try { last = JSON.parse(fs.readFileSync(file, "utf8")) || {}; } catch { /* no earlier reading */ }
    if (Array.isArray(last.scoped)) scoped = last.scoped;
    if (["fiveHour", "week", "fiveHourResets", "weekResets"].some((k) => last[k] !== next[k])) {
      fs.appendFileSync(path.join(dir, `${process.argv[2] || "main"}.readings.jsonl`), JSON.stringify({ ...next, sessionId: status.session_id }) + "\n");
    }
    // Re-read just before replacing so concurrent updates to scoped or fresher readings are not clobbered.
    let shouldWrite = true;
    try {
      const fresh = JSON.parse(fs.readFileSync(file, "utf8"));
      if (fresh && typeof fresh === "object") {
        if (Array.isArray(fresh.scoped)) scoped = fresh.scoped;
        if (typeof fresh.at === "number" && fresh.at > next.at) shouldWrite = false;
      }
    } catch { /* no earlier reading */ }
    if (shouldWrite) writeAtomic(file, JSON.stringify({ ...next, scoped }));
  } catch { /* locked or unwritable: the summary still prints */ }
  process.stdout.write(`5h ${five === undefined ? "?" : five}% · week ${week === undefined ? "?" : week}%`);
});
