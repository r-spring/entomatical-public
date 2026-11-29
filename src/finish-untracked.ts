import * as fs from "node:fs/promises";
import { constants, createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import type { Readable } from "node:stream";
import * as path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { git } from "./git";

const exitCode = (child: ChildProcess) => new Promise<number | null>((resolve, reject) => {
  child.once("error", reject);
  child.once("close", resolve);
});

// Latin-1 maps each byte to one code unit. Preserve every byte except CR in CRLF, even across chunk boundaries.
async function textDigest(stream: Readable): Promise<string | undefined> {
  const hash = createHash("sha256");
  let tail = "", binary = false;
  for await (const chunk of stream) {
    const data = tail + chunk.toString("latin1");
    binary ||= data.includes("\0");
    tail = data.endsWith("\r") ? "\r" : "";
    hash.update((tail ? data.slice(0, -1) : data).replace(/\r\n/g, "\n"), "latin1");
  }
  return binary ? undefined : hash.update(tail).digest("hex");
}

// Compare the actual bytes with the incoming blob. Do not run the repository's clean filters on an owner's untracked file.
async function matchesBlob(repo: string, file: string, oid: string): Promise<boolean> {
  if (!(await fs.lstat(file)).isFile()) return false;
  if (await git(repo, ["hash-object", "--no-filters", "--", file]) === oid) return true;
  const blob = spawn("git", ["cat-file", "blob", oid], { cwd: repo, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
  const [code, incoming, local] = await Promise.all([exitCode(blob), textDigest(blob.stdout), textDigest(createReadStream(file))]);
  return code === 0 && incoming !== undefined && incoming === local;
}

/** Handle only the untracked regular files named in Git's refusal. An unfamiliar diagnostic stays a refusal. */
export async function retryMatchingUntracked(repo: string, tip: string, failure: Error, retry: () => Promise<void>): Promise<string> {
  const block = /^error: The following untracked working tree files would be overwritten by merge:\r?\n((?:\t[^\r\n]+\r?\n)+)Please move or remove them before you merge\./m.exec(failure.message);
  if (!block) throw failure;
  const names = block[1].replace(/\r?\n$/, "").split(/\r?\n/).map(line => line.slice(1));
  if (new Set(names.map(n => process.platform === "win32" ? n.toLowerCase() : n)).size !== names.length) throw failure;
  const root = await fs.realpath(repo);
  const directParent = async (name: string) => {
    const parent = path.dirname(path.join(root, name));
    return !path.relative(parent, await fs.realpath(parent));
  };
  const untracked = async (name: string) =>
    await git(repo, ["--literal-pathspecs", "ls-files", "--others", "--exclude-standard", "-z", "--", name]) === name + "\0";
  const files: { name: string; source: string; oid: string }[] = [];
  for (const name of names) {
    const parts = name.split("/");
    if (path.isAbsolute(name) || /[\\:\x00-\x1f]/.test(name) || parts.some(p => !p || p === "." || p === ".." || p.toLowerCase() === ".git")) throw failure;
    const source = path.join(root, name);
    if (!await directParent(name)) throw failure;
    const entry = await git(repo, ["--literal-pathspecs", "ls-tree", "-z", tip, "--", name]);
    const mode = /^(100644|100755) blob ([0-9a-f]+)\t/.exec(entry);
    if (!mode || entry.slice(mode[0].length) !== name + "\0" || !await untracked(name) ||
        !await matchesBlob(repo, source, mode[2])) throw failure;
    files.push({ name, source, oid: mode[2] });
  }

  const gitDir = await git(repo, ["rev-parse", "--absolute-git-dir"]);
  const backup = await fs.mkdtemp(path.join(gitDir, "entomatical-finish-"));
  const moved: { name: string; source: string; saved: string }[] = [];
  try {
    for (const { name, source, oid } of files) {
      const saved = path.join(backup, name);
      await fs.mkdir(path.dirname(saved), { recursive: true });
      if (!await untracked(name) || !await directParent(name)) throw new Error(`The untracked file ${name} changed during Finish.`);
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
