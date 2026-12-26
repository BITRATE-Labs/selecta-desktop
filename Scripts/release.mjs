// Prepare a release on this PC. Nothing leaves it without --push.
//   node Scripts/release.mjs 0.8.0 --dry-run   check and show the plan
//   node Scripts/release.mjs 0.8.0             also commit and tag locally
//   node Scripts/release.mjs 0.8.0 --push      also push the branch, wait for
//                                              the checks, then push the tag
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { releaseNotes, repository } from "./release-notes.mjs";
import { assertPassed, checkProtected, findRun, gh } from "./release-gate.mjs";

const three = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
export const newer = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number));
  const i = x.findIndex((n, at) => n !== y[at]);
  return i >= 0 && x[i] > y[i];
};

// Every place Tests/versions.mjs compares, and the website's download links.
// Each text must occur exactly once.
const places = [
  ["Cargo.toml", (v) => [`\nversion = "${v}"\n`]],
  [
    "Cargo.lock",
    (v) =>
      ["engine", "room", "desk", "desktop", "web"].map(
        (name) => `name = "selecta-${name}"\nversion = "${v}"\n`,
      ),
  ],
  ["package.json", (v) => [`\n  "version": "${v}",\n`]],
  [
    "package-lock.json",
    (v) => [`"name": "selecta-desktop",\n  "version": "${v}",\n`],
  ],
  [
    "package-lock.json",
    (v) => [`"name": "selecta-desktop",\n      "version": "${v}",\n`],
  ],
  ["src-tauri/tauri.conf.json", (v) => [`"version":"${v}"`]],
  ["web/vite.config.ts", (v) => [`"%WINDOWS_RELEASE%", "${v}"`]],
];
// Returns the new contents without writing anything.
export function bump(read, from, to) {
  const files = new Map();
  for (const [file, find] of places) {
    const raw = files.get(file) ?? read(file);
    const crlf = raw.includes("\r\n");
    let text = raw.replaceAll("\r\n", "\n");
    const next = find(to);
    find(from).forEach((old, i) => {
      assert.equal(
        text.split(old).length - 1,
        1,
        file + " does not name version " + from + " where expected",
      );
      text = text.replace(old, () => next[i]);
    });
    files.set(file, crlf ? text.replaceAll("\n", "\r\n") : text);
  }
  return files;
}

async function main() {
  const args = process.argv.slice(2);
  const flags = args.filter((a) => a.startsWith("--"));
  const [version, ...extra] = args.filter((a) => !a.startsWith("--"));
  assert(
    version &&
      three.test(version) &&
      !extra.length &&
      flags.every((f) => ["--dry-run", "--push"].includes(f)) &&
      flags.length < 2,
    "Use: node Scripts/release.mjs <x.y.z> [--dry-run | --push]",
  );
  const root = join(import.meta.dirname, "..");
  const git = (...a) =>
    execFileSync("git", a, {
      cwd: root,
      encoding: "utf8",
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  const ask = (...a) => {
    try {
      return git(...a);
    } catch {
      return "";
    }
  };
  const read = (file) => readFileSync(join(root, file), "utf8");
  const branch = "release/" + version;
  const tag = "v" + version;

  // Check everything first and report all problems together.
  const problems = [];
  const warnings = [];
  const current = JSON.parse(read("package.json")).version;
  const from = git("rev-parse", "--abbrev-ref", "HEAD");
  const head = git("rev-parse", "HEAD");
  if (git("status", "--porcelain"))
    problems.push("Commit or remove your changes first (git status).");
  if (current !== version && !newer(version, current))
    problems.push(version + " is not newer than " + current + ".");
  if (from !== branch && ask("rev-parse", "--verify", "refs/heads/" + branch))
    problems.push(
      "Branch " + branch + " exists already. Switch to it to continue.",
    );
  const tagged = ask("rev-parse", "--verify", "refs/tags/" + tag + "^{commit}");
  if (tagged && (tagged !== head || current !== version || from !== branch))
    problems.push(
      `Tag ${tag} is on another commit. If it was never pushed: git tag -d ${tag}`,
    );
  if (tagged && ask("cat-file", "-t", "refs/tags/" + tag) !== "tag")
    problems.push(tag + " is not an annotated tag. git tag -d " + tag);

  let notes;
  try {
    notes = releaseNotes(version);
    if (notes.shown < notes.total)
      warnings.push(
        `The app shows ${notes.shown} of ${notes.total} changes (500 characters). The release page shows all.`,
      );
  } catch (e) {
    problems.push(e.message.split("\n")[0] + ".");
  }
  let changes;
  if (current !== version)
    try {
      changes = bump(read, current, version);
    } catch (e) {
      problems.push(e.message.split("\n")[0] + ".");
    }

  let remote = new Map();
  try {
    remote = new Map(
      git("ls-remote", "origin")
        .split("\n")
        .map((row) => row.split("\t").reverse()),
    );
  } catch {
    problems.push("Could not read origin. Check the network and try again.");
  }
  const published = [...remote.keys()]
    .map((ref) => ref.match(/^refs\/tags\/v(\d+\.\d+\.\d+)$/)?.[1])
    .filter((v) => v && three.test(v));
  if (published.includes(version))
    problems.push(tag + " is on GitHub already. Choose the next version.");
  const higher = published.find((v) => newer(v, version));
  if (higher) problems.push("v" + higher + " is on GitHub and is newer.");
  const contains = (sha) => ask("merge-base", sha, "HEAD") === sha;
  const pushed = remote.get("refs/heads/" + branch);
  if (pushed && !contains(pushed))
    problems.push(branch + " on GitHub has commits this copy lacks.");
  const main = remote.get("refs/heads/main");
  if (main && !contains(main))
    warnings.push("main has commits this release lacks. Merge main first?");
  if (flags.includes("--push"))
    try {
      gh("auth", "status");
    } catch {
      problems.push("--push needs the GitHub command line. Run gh auth login.");
    }
  try {
    checkProtected();
  } catch (e) {
    (flags.includes("--push") ? problems : warnings).push(
      e.message.split("\n")[0] + ".",
    );
  }

  if (problems.length) {
    console.error("Not ready to release " + version + ":");
    for (const text of problems) console.error("  - " + text);
    process.exitCode = 1;
    return;
  }
  console.log(`Selecta ${version} (now ${current}), from ${from} ${head.slice(0, 7)}
  1. ${changes ? "Change the version in " + changes.size + " files and commit on " + branch : "Version is set already, no new commit"}
  2. ${tagged ? "Tag " + tag + " exists already" : "Tag that commit " + tag + " on this PC"}
  3. Push ${branch}. GitHub checks it and builds the files (about 12 min)
  4. Push ${tag}. GitHub signs those files and makes a draft (about 2 min)
  5. You try the draft and publish it. The website is not touched
In the app: ${notes.line}`);
  for (const text of warnings) console.log("Note: " + text);
  if (flags.includes("--dry-run")) return;

  if (from !== branch) git("switch", "-c", branch);
  if (changes) {
    for (const [file, text] of changes) writeFileSync(join(root, file), text);
    execFileSync(process.execPath, ["Tests/versions.mjs"], { cwd: root });
    git("add", "--", ...changes.keys());
    git("commit", "-m", "Release Selecta " + version);
  }
  const commit = git("rev-parse", "HEAD");
  if (!tagged) git("tag", "-a", tag, "-m", notes.line);
  console.log(
    `\nReady on this PC: ${branch} and ${tag} at ${commit.slice(0, 7)}`,
  );

  if (!flags.includes("--push")) {
    console.log(`Nothing was pushed. To release, run:
  node Scripts/release.mjs ${version} --push
or by hand, waiting for the checks in between:
  git push origin refs/heads/${branch}
  git push origin refs/tags/${tag}`);
    return;
  }
  git("push", "origin", "refs/heads/" + branch);
  console.log("Pushed " + branch + ". Waiting for the checks.");
  let run;
  for (let i = 0; !run && i < 18; i++) {
    if (i) await wait(10000);
    run = findRun(version, commit);
  }
  assert(run, "GitHub started no checks. The tag was not pushed");
  console.log(run.html_url);
  while (run.status !== "completed") {
    await wait(20000);
    run = findRun(version, commit);
    assert(run, "The checks disappeared. The tag was not pushed");
  }
  assertPassed(run, version, commit);
  git("push", "origin", "refs/tags/" + tag);
  console.log(`Checks passed and ${tag} is pushed. Approve it if GitHub asks, then try and publish the draft:
  https://github.com/${repository}/releases`);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  try {
    await main();
  } catch (e) {
    console.error(e.stderr?.trim() || e.message.split("\n")[0]);
    process.exitCode = 1;
  }
