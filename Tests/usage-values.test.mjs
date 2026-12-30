// A release build must find the usage reporting project or stop.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const [region, token] = ["REGION", "TOKEN"].map(
  (name) => "VITE_SELECTA_POSTHOG_" + name,
);
const temp = mkdtempSync(path.join(tmpdir(), "selecta-usage-"));
const main = path.join(temp, "main");
const tree = path.join(temp, "tree");
const values = (at, text) =>
  writeFileSync(path.join(at, ".env.production.local"), text);
const env = { ...process.env, [region]: "", [token]: "" };
// Keep the fixture and its build script out of the caller’s checkout and index.
for (const key of Object.keys(env)) if (/^GIT_/i.test(key)) delete env[key];
const load = (at, args = "", given = {}) =>
  spawnSync(
    "pwsh",
    [
      ...["-NoProfile", "-Command"],
      `& '${at}/Scripts/usage-values.ps1' ${args}; "$env:${region} $env:${token}"`,
    ],
    { encoding: "utf8", windowsHide: true, env: { ...env, ...given } },
  );

test(
  "release builds load both usage values or stop",
  { skip: process.platform !== "win32" },
  () => {
    try {
      const git = (...args) =>
        execFileSync("git", ["-C", main, ...args], { stdio: "pipe", env });
      mkdirSync(main);
      git("init", "-q");
      git(
        ...["-c", "user.name=t", "-c", "user.email=t@example.com"],
        ...["commit", "-q", "--allow-empty", "-m", "start"],
      );
      git("worktree", "add", "-q", tree);
      for (const at of [main, tree]) {
        mkdirSync(path.join(at, "Scripts"));
        copyFileSync(
          path.join(import.meta.dirname, "../Scripts/usage-values.ps1"),
          path.join(at, "Scripts/usage-values.ps1"),
        );
      }
      const none = load(tree);
      assert.notEqual(none.status, 0);
      assert.match(none.stderr, /would have no usage reporting/);
      assert.equal(load(tree, "-Optional").status, 0);

      // The main worktree's file serves the others.
      values(main, `${region}=eu\n${token}="phc_fromTheMainWorktree"\n`);
      assert.match(load(tree).stdout, /^eu phc_fromTheMainWorktree\r?$/m);
      values(tree, `${region}=us\n${token}=phc_fromThisWorktree\n`);
      assert.match(load(tree).stdout, /^us phc_fromThisWorktree\r?$/m);
      const given = { [region]: "eu", [token]: "phc_fromTheEnvironment" };
      assert.match(
        load(tree, "", given).stdout,
        /^eu phc_fromTheEnvironment\r?$/m,
      );
      // A private key or an unknown region is refused, without repeating it.
      values(tree, `${region}=us\n${token}=notAProjectToken\n`);
      const wrong = load(tree);
      assert.notEqual(wrong.status, 0);
      assert.doesNotMatch(wrong.stdout + wrong.stderr, /notAProjectToken/);
    } finally {
      rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
    }
  },
);
