// Where Entomatical finds the programs it starts. No VS Code imports, so test/program.test.js can run it.
//
// Windows, measured on 3 December 2026 (Node 26.7 and VS Code's own Node 24.22): Node looks for a program started by a bare name such
// as "git" in the child's working folder first and only then in PATH, unless the starting process has the variable
// NoDefaultCurrentDirectoryInExePath. So a git.exe that a repository or an agent left in a card's folder ran in place of Git, with the
// user's rights (audit of 3 December 2026, finding 1). cmd.exe does the same for a name on its command line. A name with a folder
// part is started as it stands. So every program is found here, in the folders of PATH only, and started by its full path, as
// wrapper/launcher.cs does for node.exe. Linux and macOS search PATH only, so there a name goes through unchanged.
import * as fs from "fs";
import * as path from "path";

type Env = NodeJS.ProcessEnv;

/** What Windows starts with no shell, in the order Node tries them. */
const DIRECT = [".com", ".exe"];
/** Also the .cmd and .bat shims npm writes for a command-line tool, which only cmd.exe can start. */
const SHIMS = [".com", ".exe", ".bat", ".cmd"];

/** A variable of `env`. Windows names them in any case (Path, PATH): of several the first in sort order, the one Node hands a child. */
function variable(env: Env, name: string, platform: NodeJS.Platform): string | undefined {
  if (platform !== "win32") return env[name];
  const upper = name.toUpperCase(), len = upper.length;
  let best: string | undefined;
  for (const k in env) {
    if (k.length === len && Object.prototype.hasOwnProperty.call(env, k) && k.toUpperCase() === upper && (best === undefined || k < best)) best = k;
  }
  return best === undefined ? undefined : env[best];
}

/** Only a full path counts as a PATH folder: a relative one (".", "bin", "C:tools", "\tools") would be read against the working folder. */
const WIN_DRIVE_DIR = /^[A-Za-z]:[\\/]/;
const HAS_SLASH = /[\\/]/;
const QUOTED_DIR = /^"(.*)"$/;
const BAT_CMD_EXT = /\.(bat|cmd)$/i;
const CMD_BAD_CHAR = /["%\r\n]/;
const CMD_QUOTE_CHAR = /[\s&|<>^()!;=,]/;

function fullFolder(dir: string, platform: NodeJS.Platform): boolean {
  return platform === "win32" ? WIN_DRIVE_DIR.test(dir) || dir.startsWith("\\\\") : dir.startsWith("/");
}

function isProgram(file: string, platform: NodeJS.Platform): boolean {
  try {
    if (!fs.statSync(file).isFile()) return false;
    if (platform !== "win32") fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch (e) {
    // An app execution alias (...\Microsoft\WindowsApps\pwsh.exe, how the Store and winget install a tool) cannot be followed: stat
    // fails with EACCES while lstat sees a link (measured 4 December 2026). Windows starts it by this path all the same.
    const code = (e as NodeJS.ErrnoException).code;
    if (platform !== "win32" || code === "ENOENT" || code === "ENOTDIR") return false;
    try { return !fs.lstatSync(file).isDirectory(); } catch { return false; }
  }
}

/** The lookups that found a program, kept per distinct PATH (bounded LRU) so child envs do not thrash the cache. Misses retry. */
const PATH_CACHE_MAX = 16;
const pathCache = new Map<string, { dirs: string[]; files: Map<string, string> }>();

function cacheFor(platform: NodeJS.Platform, all: string) {
  const key = `${platform}\n${all}`;
  let entry = pathCache.get(key);
  if (entry) {
    pathCache.delete(key);
    pathCache.set(key, entry);
    return entry;
  }
  const win = platform === "win32";
  const dirs: string[] = [];
  for (const raw of all.split(win ? ";" : ":")) {
    const dir = win ? raw.trim().replace(QUOTED_DIR, "$1") : raw;
    if (fullFolder(dir, platform)) dirs.push(dir);
  }
  entry = { dirs, files: new Map() };
  if (pathCache.size >= PATH_CACHE_MAX) pathCache.delete(pathCache.keys().next().value!);
  pathCache.set(key, entry);
  return entry;
}

/**
 * The full path of the program `name` in the folders of PATH, never in the working folder; undefined when PATH holds none.
 * A name that already has a folder part is returned as it is. `shims`: also a .bat or .cmd file (see programCommand).
 */
export function findProgram(name: string, env: Env = process.env, platform: NodeJS.Platform = process.platform, shims = false): string | undefined {
  if (!name) return undefined;
  if (HAS_SLASH.test(name) || (platform === "win32" && name.includes(":"))) return name;
  const all = variable(env, "PATH", platform) ?? "";
  const entry = cacheFor(platform, all);
  const memo = `${shims ? "s" : "d"}\n${name}`;
  const known = entry.files.get(memo);
  if (known !== undefined) return known;
  const join = platform === "win32" ? path.win32.join : path.posix.join;
  // As Node does: a name with an extension is tried as it stands first, then with each extension added.
  const names = platform === "win32"
    ? [...(path.win32.extname(name) ? (shims || !BAT_CMD_EXT.test(name) ? [name] : []) : []), ...(shims ? SHIMS : DIRECT).map((ext) => name + ext)]
    : [name];
  for (const dir of entry.dirs) {
    for (const candidate of names) {
      const file = join(dir, candidate);
      if (isProgram(file, platform)) { entry.files.set(memo, file); return file; }
    }
  }
  return undefined;
}

/**
 * Stands for a program PATH does not hold: a start from this path fails with "not found" (ENOENT), as the bare name did, and can
 * never fall back to the working folder. Under the Windows folder, where only an administrator could put a file.
 */
function notOnPath(name: string, env: Env): string {
  return path.win32.join(variable(env, "SystemRoot", "win32") ?? "C:\\Windows", "System32", "not-on-PATH", name);
}

/**
 * What to hand spawn or execFile in place of a bare program name. Windows: its full path from PATH (see the top of this file).
 * Elsewhere: the name, unchanged. Never throws: a program PATH does not hold fails when it is started, as before.
 * `env`: the environment the child gets, when the caller passes one, since its PATH is the one searched.
 */
export function programPath(name: string, env: Env = process.env, platform: NodeJS.Platform = process.platform): string {
  if (platform !== "win32") return name;
  return findProgram(name, env, platform) ?? notOnPath(name, env);
}

/** One word of a cmd.exe command line. cmd acts on " and % even inside quotes, so an argument that holds one is refused. */
function cmdWord(arg: string): string {
  if (CMD_BAD_CHAR.test(arg)) throw new Error(`This argument cannot be passed to a .cmd program: ${arg}`);
  return CMD_QUOTE_CHAR.test(arg) || !arg ? `"${arg}"` : arg;
}

/**
 * How to start a command-line tool that npm may have installed as a .cmd shim (codex, grok, agy, claude), with no shell searching for
 * it. Windows: the .exe on PATH itself, else cmd.exe /d /s /c with the shim's full path in quotes, so cmd looks nowhere either.
 * Pass `verbatim` on as windowsVerbatimArguments: the line is already quoted for cmd, and Node's own quoting would break it for a
 * folder such as "Program Files (x86)". Elsewhere: the name and arguments, unchanged.
 */
export function programCommand(name: string, args: string[], env: Env = process.env, platform: NodeJS.Platform = process.platform): { file: string; args: string[]; verbatim?: true } {
  if (platform !== "win32") return { file: name, args };
  const file = findProgram(name, env, platform, true);
  if (!file || !BAT_CMD_EXT.test(file)) return { file: file ?? notOnPath(name, env), args };
  if (CMD_BAD_CHAR.test(file)) throw new Error(`This program path cannot be passed to a .cmd program: ${file}`);
  return { file: programPath("cmd.exe", env, platform), args: ["/d", "/s", "/c", `"${[`"${file}"`, ...args.map(cmdWord)].join(" ")}"`], verbatim: true };
}

/**
 * A Microsoft Store app-alias folder (%LOCALAPPDATA%\Microsoft\WindowsApps) or a package folder in it: the Store's PowerShell puts
 * ...\WindowsApps\Microsoft.PowerShell_8wekyb3d8bbwe on PATH, ahead of WindowsApps itself (seen on the user's PC, 5 December 2026).
 */
const STORE_ALIASES = /[\\/]Microsoft[\\/]WindowsApps(?:[\\/][^\\/]+)?[\\/]?$/i;

/**
 * The environment for a native Codex on Windows. Codex runs its commands through pwsh when PATH has it, but its sandbox cannot start
 * the Microsoft Store alias (...\Microsoft\WindowsApps\pwsh.exe): "windows sandbox failed: CreateProcessAsUserW failed: 5 (Access is
 * denied.)", so a read-only Codex (a council member) could run no command (parity run g2, 4 December 2026, F113). Codex 0.173 has no
 * setting for its shell, so when the first pwsh on PATH is such an alias, the WindowsApps folders leave this PATH: Codex then uses a
 * real pwsh later on PATH, or powershell.exe. A real pwsh found first, and every other system, keep `env` unchanged.
 */
export function codexShellEnv(env: Env = process.env, platform: NodeJS.Platform = process.platform): Env {
  if (platform !== "win32") return env;
  const pwsh = findProgram("pwsh", env, platform);
  if (!pwsh || !STORE_ALIASES.test(path.win32.dirname(pwsh))) return env;
  const out: Env = { ...env };
  for (const key of Object.keys(out).filter((k) => k.toUpperCase() === "PATH")) {
    out[key] = (out[key] ?? "").split(";").filter((dir) => !STORE_ALIASES.test(dir.trim().replace(/^"(.*)"$/, "$1"))).join(";");
  }
  return out;
}
