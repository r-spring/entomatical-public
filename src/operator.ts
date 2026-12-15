// F95 item 5 (docs/agents/README.md): the user's own terminal acts on the board as the operator, as the
// board's buttons do. Each window makes a per-machine token at ~/.entomatical/operator-token (mode 600) once. `board.js` run with
// ENTOMATICAL_OPERATOR_TOKEN (or --operator, which reads the file) and no ENTOMATICAL_TASK signs its request with an HMAC of the token,
// so the token itself never lands in the inbox or its answers. This keeps honest agents out, not a hostile process running as the user:
// such a process can read the file. Briefs never mention it. Pure apart from the token file.
import { execFile, execFileSync } from "child_process";
import * as crypto from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { withLock } from "./jobs";
import { programPath } from "./program";

const WAIT_BUF = new Int32Array(new SharedArrayBuffer(4));
let tokenTmpSeq = 0;

export const OPERATOR_TOKEN_FILE = () => path.join(os.homedir(), ".entomatical", "operator-token");
/** What the operator may do from a terminal: what the card's own buttons do, plus answering a takeover request. Never Discard or Finish. */
const OPERATOR_OPS = ["stop", "resume", "done", "cancel", "send", "transfer", "approve", "deny"] as const;
type OperatorOp = typeof OPERATOR_OPS[number];
interface OperatorRequest { op: OperatorOp; id: string; text?: string; to?: string; reason?: string }
/** How far a request's `at` may be from the board's clock. */
const OPERATOR_SKEW_MS = 5 * 60_000;
const MAX_SEEN_NONCES = 4096;
const seenNonces = new Map<string, number>();
const hardenedTokenPaths = new Set<string>();

/** Clears the in-memory operator nonce replay cache (for tests). */
export function resetOperatorNonces(): void { seenNonces.clear(); }

function winHardeningArgs(file: string): string[] | undefined {
  const user = os.userInfo().username;
  if (!user || /[\r\n\0]/.test(user)) return undefined;
  const principal = process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\${user}` : user;
  return [file, "/inheritance:r", "/grant:r", `${principal}:(F)`];
}

function hardenTokenPermissions(file: string, force = false): void {
  if (process.platform !== "win32") { try { fs.chmodSync(file, 0o600); } catch {} return; }
  const key = path.resolve(file).toLowerCase();
  if (!force && hardenedTokenPaths.has(key)) return;
  try {
    const args = winHardeningArgs(file);
    if (!args) return;
    execFileSync(programPath("icacls.exe"), args, { windowsHide: true, stdio: "ignore", timeout: 5_000 });
    hardenedTokenPaths.add(key);
  } catch {}
}

function hardenTokenPermissionsAsync(file: string): void {
  if (process.platform !== "win32") { void fs.promises.chmod(file, 0o600).catch(() => undefined); return; }
  const key = path.resolve(file).toLowerCase();
  if (hardenedTokenPaths.has(key)) return;
  hardenedTokenPaths.add(key);
  try {
    const args = winHardeningArgs(file);
    if (!args) return;
    const child = execFile(programPath("icacls.exe"), args, { windowsHide: true, timeout: 5_000 }, (err) => {
      if (err) hardenedTokenPaths.delete(key);
    });
    child?.unref?.();
  } catch { hardenedTokenPaths.delete(key); }
}

/** Makes the token once; a token already there is kept (two windows starting together: the first write wins). */
export function ensureOperatorToken(file = OPERATOR_TOKEN_FILE()): void {
  if (readOperatorToken(file)) { hardenTokenPermissionsAsync(file); return; }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  withLock(file, () => {
    const token = crypto.randomBytes(32).toString("hex") + "\n";
    const writeNew = () => { fs.writeFileSync(file, token, { mode: 0o600, flag: "wx" }); hardenTokenPermissions(file, true); };
    try { writeNew(); return; } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
    let raw: string;
    try { raw = fs.readFileSync(file, "utf8"); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") try { writeNew(); } catch (we) { if ((we as NodeJS.ErrnoException).code !== "EEXIST") throw we; } return; }
    if (/^[0-9a-f]{64}$/.test(raw.trim())) { hardenTokenPermissions(file); return; }
    const tmp = `${file}.${process.pid}.${++tokenTmpSeq}.tmp`;
    let renamed = false;
    try {
      fs.writeFileSync(tmp, token, { mode: 0o600 });
      for (let attempt = 1; ; attempt++) {
        try { fs.renameSync(tmp, file); renamed = true; break; } catch (re) {
          const code = (re as NodeJS.ErrnoException).code;
          if (attempt >= 4 || (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES")) throw re;
          Atomics.wait(WAIT_BUF, 0, 0, 50 * attempt);
        }
      }
      hardenTokenPermissions(file, true);
    } finally { if (!renamed) try { fs.rmSync(tmp, { force: true }); } catch {} }
  });
}
export function readOperatorToken(file = OPERATOR_TOKEN_FILE()): string | undefined {
  try { const t = fs.readFileSync(file, "utf8").trim(); return /^[0-9a-f]{64}$/.test(t) ? t : undefined; } catch { return undefined; }
}
/** The request's signature: HMAC-SHA256 of the nonce and the request without `mac`, as board.js wrote it (tools/board.js operatorMac). */
export const operatorMac = (token: string, nonce: string, body: object) => crypto.createHmac("sha256", token).update(`${nonce}\n${JSON.stringify(body)}`).digest("hex");

/** Whether a request signed as the operator carries a valid signature from this machine's token, made in the last few minutes, and has not been replayed. */
export function verifyOperator(raw: Record<string, unknown>, nonce: string, token: string | undefined, now = Date.now()): boolean {
  if (!token || !nonce || typeof raw.mac !== "string" || !/^[0-9a-f]{64}$/.test(raw.mac)) return false;
  const at = typeof raw.at === "string" ? Date.parse(raw.at) : NaN;
  if (!Number.isFinite(at) || Math.abs(now - at) > OPERATOR_SKEW_MS) return false;
  const { mac, ...rest } = raw;
  const want = Buffer.from(operatorMac(token, nonce, rest), "hex"), got = Buffer.from(mac as string, "hex");
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return false;
  for (const [k, seenAt] of seenNonces) {
    if (Math.abs(now - seenAt) > OPERATOR_SKEW_MS) seenNonces.delete(k);
  }
  if (seenNonces.has(nonce)) return false;
  seenNonces.set(nonce, at);
  while (seenNonces.size > MAX_SEEN_NONCES) seenNonces.delete(seenNonces.keys().next().value!);
  return true;
}

const ID = /^[0-9a-f]{6}$/;
/** The operator request's own small schema: unknown fields refused, as for a card's requests. */
export function validateOperatorRequest(raw: Record<string, unknown>): { request: OperatorRequest } | { error: string } {
  if (typeof raw.op !== "string") return { error: `The operator may ${OPERATOR_OPS.join(", ")}; not ${String(raw.op)} (Discard and Finish stay on the card)` };
  const op = (raw.op === "handoff" ? "transfer" : raw.op) as OperatorOp; // transfer was handoff until 27 November 2026; the old name still works
  if (!(OPERATOR_OPS as readonly string[]).includes(op)) return { error: `The operator may ${OPERATOR_OPS.join(", ")}; not ${raw.op} (Discard and Finish stay on the card)` };
  for (const k of Object.keys(raw)) if (!["v", "op", "by", "session", "at", "mac", "id", "text", "to", "reason"].includes(k)) return { error: `Unknown field "${k}" for ${op}` };
  if (typeof raw.id !== "string" || !ID.test(raw.id)) return { error: "id is not a card id" };
  const request: OperatorRequest = { op, id: raw.id };
  if (op === "send") { if (typeof raw.text !== "string" || !raw.text.trim() || raw.text.length > 24_000) return { error: "send needs text (up to 24000 characters)" }; request.text = raw.text; }
  if (op === "transfer") { if (typeof raw.to !== "string" || !ID.test(raw.to)) return { error: "transfer needs --to <card id>" }; request.to = raw.to; }
  if (raw.reason !== undefined) { if (typeof raw.reason !== "string" || raw.reason.length > 500) return { error: "reason must be text of at most 500 characters" }; request.reason = raw.reason.trim(); }
  return { request };
}
