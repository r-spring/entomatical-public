import * as fs from "node:fs/promises";
import { constants, createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import type { Readable } from "node:stream";
import * as path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { git, gitRaw, sanitizedGitEnv } from "./git";
import { programPath } from "./program";

const exitCode = (child: ChildProcess) => new Promise<number | null>((resolve, reject) => {
  child.once("error", reject);
  child.once("close", resolve);
});

// Latin-1 maps each byte to one code unit. Preserve every byte except CR in CRLF, even across chunk boundaries.
async function textDigest(stream: Readable, isAborted?: () => boolean): Promise<string | undefined> {
  const hash = createHash("sha256");
  let tail = "", binary = false;
  try {
    for await (const chunk of stream) {
      if (isAborted?.() || (Buffer.isBuffer(chunk) ? chunk.includes(0) : String(chunk).includes("\0"))) {
        binary = true;
        break;
      }
      const data = tail + chunk.toString("latin1");
      tail = data.endsWith("\r") ? "\r" : "";
      hash.update((tail ? data.slice(0, -1) : data).replace(/\r\n/g, "\n"), "latin1");
    }
  } catch (e) {
    if (isAborted?.() && (e as NodeJS.ErrnoException)?.code === "ERR_STREAM_PREMATURE_CLOSE") return undefined;
    throw e;
  }
  return binary ? undefined : hash.update(tail).digest("hex");
}

// Compare the actual bytes with the incoming blob. Do not run the repository's clean filters on an owner's untracked file.
async function matchesBlob(repo: string, file: string, oid: string): Promise<boolean> {
  if (!(await fs.lstat(file)).isFile()) return false;
  if (await git(repo, ["hash-object", "--no-filters", "--", file]) === oid) return true;
  const childEnv = sanitizedGitEnv();
  const blob = spawn(programPath("git", childEnv), ["cat-file", "blob", oid], {
    cwd: repo, windowsHide: true, stdio: ["ignore", "pipe", "ignore"],
    env: childEnv,
  });
  const localStream = createReadStream(file);
  let stopped = false, aborted = false;
  const stopBlob = () => {
    if (stopped) return;
    stopped = true;
    blob.stdout?.destroy();
    if (blob.exitCode === null && blob.signalCode === null) {
      try { blob.kill(); } catch { /* already gone */ }
    }
  };
  const abortBoth = () => {
    aborted = true;
    stopBlob();
    localStream.destroy();
  };
  const abortTimer = setTimeout(abortBoth, 30_000);
  abortTimer.unref?.();
  try {
    const blobExit = exitCode(blob);
    const incomingP = textDigest(blob.stdout, () => aborted).then((d) => {
      if (d === undefined) abortBoth();
      return d;
    });
    const localP = textDigest(localStream, () => aborted).then((d) => {
      if (d === undefined) abortBoth();
      return d;
    });
    // Avoid unhandled rejections if one branch fails before the others settle.
    blobExit.catch(() => {}); incomingP.catch(() => {}); localP.catch(() => {});
    const [code, incoming, local] = await Promise.all([blobExit, incomingP, localP]);
    return code === 0 && incoming !== undefined && incoming === local;
  } finally {
    clearTimeout(abortTimer);
    abortBoth();
  }
}

const UNTRACKED_REFUSAL = /^error: The following untracked working tree files would be overwritten by merge:\r?\n((?:\t[^\r\n]+\r?\n)+)Please move or remove them before you merge\./m;
const BAD_NAME = /[\\:\x00-\x1f]/;
const TREE_BLOB = /^(100644|100755) blob ([0-9a-f]+)\t/;

/** Handle only the untracked regular files named in Git's refusal. An unfamiliar diagnostic stays a refusal. */
export async function retryMatchingUntracked(repo: string, tip: string, failure: Error, retry: () => Promise<void>): Promise<string> {
  const block = UNTRACKED_REFUSAL.exec(failure.message);
  if (!block) throw failure;
  const names = block[1].replace(/\r?\n$/, "").split(/\r?\n/).map(line => line.slice(1));
  if (new Set(names.map(n => process.platform === "win32" ? n.toLowerCase() : n)).size !== names.length) throw failure;
  const root = await fs.realpath(repo);
  const directParent = async (name: string) => {
    const parent = path.dirname(path.join(root, name));
    return !path.relative(parent, await fs.realpath(parent));
  };
  const untracked = async (name: string) =>
    await gitRaw(repo, ["--literal-pathspecs", "ls-files", "--others", "--exclude-standard", "-z", "--", name]) === name + "\0";
  const files = await Promise.all(names.map(async (name) => {
    const parts = name.split("/");
    if (path.isAbsolute(name) || BAD_NAME.test(name) || parts.some(p => !p || p === "." || p === ".." || p.toLowerCase() === ".git")) throw failure;
    const source = path.join(root, name);
    const [parentOk, entry, isUntracked] = await Promise.all([
      directParent(name),
      gitRaw(repo, ["--literal-pathspecs", "ls-tree", "-z", tip, "--", name]),
      untracked(name),
    ]);
    const mode = TREE_BLOB.exec(entry);
    if (!parentOk || !mode || entry.slice(mode[0].length) !== name + "\0" || !isUntracked ||
        !await matchesBlob(repo, source, mode[2])) throw failure;
    return { name, source, oid: mode[2] };
  }));

  const gitDir = await git(repo, ["rev-parse", "--absolute-git-dir"]);
  const backup = await fs.mkdtemp(path.join(gitDir, "entomatical-finish-"));
  const moved: { name: string; source: string; saved: string }[] = [];
  try {
    for (const { name, source, oid } of files) {
      const saved = path.join(backup, name);
      await fs.mkdir(path.dirname(saved), { recursive: true });
      const [isUntracked, parentOk] = await Promise.all([untracked(name), directParent(name)]);
      if (!isUntracked || !parentOk) throw new Error(`The untracked file ${name} changed during Finish.`);
      await fs.rename(source, saved);
      moved.push({ name, source, saved });
      if (!await matchesBlob(repo, saved, oid)) throw new Error(`The untracked file ${name} changed during Finish.`);
    }
    await retry();
    return backup;
  } catch (err) {
    for (const { name, source, saved } of moved.reverse()) {
      // Restore an independent copy only into a free name. Later edits must not reach the preserved original.
      try {
        if (await directParent(name) && (await fs.lstat(saved)).isFile()) await fs.copyFile(saved, source, constants.COPYFILE_EXCL);
      } catch { /* the saved original is always available below */ }
    }
    throw new Error(`${(err as Error).message}\nOriginal untracked files are preserved in ${backup}.`);
  }
}
