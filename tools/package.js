#!/usr/bin/env node
// tools/package.js: builds Entomatical into dist/entomatical.vsix and inspects it (installs nothing).
//   node tools/package.js [--skip-build]
"use strict";
const fs = require("fs"), path = require("path"), { spawnSync } = require("child_process");
const { compiledRuntime, entries, read, inspect, report, EXES } = require("./vsix-check.js");
const ROOT = path.resolve(__dirname, ".."), VSCE = "@vscode/vsce@4.0.0", ARTIFACT = path.join("dist", "entomatical.vsix");
const WRAPPER_FIXTURE = path.join("test", "fixtures", "windows-wrappers.zip");

function parseArgs(argv) {
  const o = { skipBuild: false, out: ARTIFACT };
  for (const a of argv) { if (a === "--skip-build") o.skipBuild = true; else throw new Error(`unknown argument ${a}`); }
  return o;
}
function stageExes(root = ROOT) {
  const fixture = path.join(root, WRAPPER_FIXTURE);
  if (fs.existsSync(fixture)) {
    const buf = fs.readFileSync(fixture);
    for (const e of entries(buf)) {
      if (!EXES.includes(e.name)) continue;
      const dest = path.join(root, e.name), want = read(buf, e);
      if (fs.existsSync(dest) && fs.readFileSync(dest).equals(want)) continue;
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, want);
    }
  }
  return EXES.filter((e) => !fs.existsSync(path.join(root, e)));
}
const runtimeIgnore = (base, root) => base.replace(/^!out\/\*\.js\r?$/m, () => [...compiledRuntime(root).keys()].sort().map(file => "!" + file.replace(/([*?\[\]{}()!+@|])/g, "\\$1")).join("\n"));
function run(cmd, args, { cwd = ROOT } = {}) {
  const r = spawnSync(cmd, args, { cwd, stdio: "inherit", shell: process.platform === "win32" });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} exited ${r.status}`);
}
function main(argv) {
  const o = parseArgs(argv), started = Date.now();
  fs.mkdirSync(path.join(ROOT, "dist"), { recursive: true });
  if (!o.skipBuild) { if (process.platform === "win32") run("npm", ["run", "build:wrapper"]); run("npm", ["run", "build"]); }
  const missing = process.platform === "win32" ? EXES.filter((e) => !fs.existsSync(path.join(ROOT, e))) : stageExes();
  if (missing.length) throw new Error(`the package needs ${missing.join(" and ")}; they are built on Windows by npm run build:wrapper`);
  const args = ["--yes", VSCE, "package", "--allow-missing-repository", "--skip-license", "--out", o.out];
  if (!require("../package.json").repository) args.push("--baseContentUrl", "https://github.com/r-spring/entomatical/blob/main", "--baseImagesUrl", "https://raw.githubusercontent.com/r-spring/entomatical/main");
  const ignore = path.join("dist", ".vscodeignore.package");
  fs.writeFileSync(path.join(ROOT, ignore), runtimeIgnore(fs.readFileSync(path.join(ROOT, ".vscodeignore"), "utf8"), ROOT));
  run("npx", [...args, "--ignoreFile", ignore]);
  const result = inspect(path.resolve(ROOT, o.out), { root: ROOT });
  process.stdout.write(report(result));
  if (result.problems.length) { console.error(`${o.out}: ${result.problems.length} problem(s); the package was written but is not right`); return 1; }
  console.log(`Packaged ${o.out} for Windows and Linux in ${((Date.now() - started) / 1000).toFixed(1)} s. Nothing was installed; see README.md for the install step.`);
  return 0;
}
if (require.main === module) try { process.exit(main(process.argv.slice(2))); } catch (e) { console.error(`package: ${e instanceof Error ? e.message : e}`); process.exit(1); }
module.exports = { parseArgs, ARTIFACT, WRAPPER_FIXTURE, stageExes, runtimeIgnore, VSCE };
