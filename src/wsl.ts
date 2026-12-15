import { programPath } from "./program";

export const WSL_PREFIX = "wsl:";
export interface CodexWsl { distro: string }

const codexHomes = new Map<string, string>();
export const rememberCodexHome = (distro: string, home: string) => { codexHomes.set(distro, home); };
export const codexHomeIn = (distro: string) => codexHomes.get(distro);

/** Maps a Windows path into WSL (`C:\a` -> `/mnt/c/a`, `\\wsl.localhost\<distro>\x` -> `/x`). */
export function toWsl(p: string, distro?: string): string {
  const unc = /^\\\\(?:\?\\UNC\\)?(?:wsl\$|wsl\.localhost)\\([^\\]+)(\\.*)?$/i.exec(p);
  if (unc) {
    if (distro && unc[1].toLowerCase() !== distro.toLowerCase()) throw new Error(`Path belongs to WSL distro ${unc[1]}, but Codex runs in ${distro}.`);
    return (unc[2] ?? "\\").replace(/\\/g, "/");
  }
  const drive = /^(?:\\\\\?\\)?([a-zA-Z]):[\\/]?(.*)$/.exec(p);
  if (drive) return `/mnt/${drive[1].toLowerCase()}/${drive[2].replace(/\\/g, "/")}`.replace(/\/$/, "") || "/";
  if (/^\\\\[.?]\\/.test(p)) throw new Error(`Windows device or extended path cannot be mapped into WSL: ${p}`);
  if (/^\\\\/.test(p)) throw new Error(`Non-WSL UNC path cannot be mapped into WSL: ${p}`);
  return p;
}

/** Maps a WSL path back to Windows (`/mnt/c/a` -> `C:\a`, `/home/x` -> `\\wsl.localhost\<distro>\home\x`). */
export function fromWsl(p: string, distro: string): string {
  const drive = /^\/mnt\/([a-z])(?:\/(.*))?$/i.exec(p);
  if (drive) return `${drive[1].toUpperCase()}:\\${(drive[2] ?? "").replace(/\//g, "\\")}`;
  return p.startsWith("/") ? `\\\\wsl.localhost\\${distro}${p.replace(/\//g, "\\")}` : p;
}

const CODEX_SLICE = "entomatical-codex.slice";
const CODEX_SCOPE_ARGS = `--user --scope --quiet --collect --slice=${CODEX_SLICE} -p MemoryMax=33% -p MemorySwapMax=2G -p OOMPolicy=continue`;

/** Login-shell script starting Codex inside a memory-capped systemd user scope when available. */
export const WSL_CODEX_SCRIPT = [
  `if [ -S "\${XDG_RUNTIME_DIR:-/nonexistent}/systemd/private" ] && command -v systemd-run >/dev/null 2>&1`,
  `&& systemd-run ${CODEX_SCOPE_ARGS} -- true >/dev/null 2>&1; then`,
  `systemctl --user set-property --runtime ${CODEX_SLICE} MemoryMax=85% >/dev/null 2>&1;`,
  `exec systemd-run ${CODEX_SCOPE_ARGS} -- codex "$@"; fi; exec codex "$@"`,
].join(" ");

export function wslCommand(wsl: CodexWsl, args: string[], cwd?: string): { file: string; args: string[] } {
  if (cwd) toWsl(cwd, wsl.distro);
  return { file: programPath("wsl.exe"), args: ["-d", wsl.distro, ...(cwd ? ["--cd", cwd] : []), "--exec", "/bin/bash", "-lc", WSL_CODEX_SCRIPT, "codex", ...args] };
}

export function wslEnv(env: NodeJS.ProcessEnv, paths: string[], plain: string[] = []): NodeJS.ProcessEnv {
  const names = [...paths, ...plain];
  const have = (env.WSLENV ?? "").split(":").filter(Boolean).filter((v) => !names.includes(v.split("/")[0]));
  return { ...env, WSLENV: [...have, ...paths.filter((n) => env[n] !== undefined).map((n) => `${n}/p`), ...plain.filter((n) => env[n] !== undefined)].join(":") };
}
