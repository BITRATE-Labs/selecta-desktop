import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { findings } from "../Scripts/check-private.mjs";

// Every planted text is put together here, so this file passes the check.
const planted = {
  "a user folder": ["C:", "Users", "zelda", "notes"].join("\\"),
  "a personal email": "zelda.f" + "@" + "gmail.com",
  "a private address": ["192", "168", "7", "20"].join("."),
  "a private host": "studio-pc." + "tail99.ts" + ".net",
  "an account host": "rooms.someone" + "." + "workers" + ".dev",
  "a key": "ghp" + "_" + "Qw7Er9Ty2Ui4Op6As8Df0Gh1Jk3L",
  "a room code": ["K7QM", "2XVB", "9RTD", "H4WN", "6PZC"].join("-"),
  "a room link": "https://selecta.example/#" + "K7QM2XVB9RTDH4WN6PZC",
  "a word on your list": "Meet at Zanzibar" + "ville",
};
const otherFolders = [
  ["c:", "users", "zelda", "x"].join("\\"),
  ["", "c", "Users", "zelda", "x"].join("/"),
  Buffer.from(planted["a user folder"], "utf16le").toString("utf8"),
];
const fine = `C:\\Users\\alice\\Music /home/dj/file C:/Users/<name>/x
trackselecta.com selecta.basicbit.net ABCD-1234-EFGH-5678-WXYZ 10.0.26100.1 127.0.0.1`;

test("private text is refused in files, old commits and published branches", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "selecta-private-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const list = join(dir, "words.txt");
  writeFileSync(list, "# mine\nzanzibarville\npath:docs/diary.md\n");
  const work = join(dir, "work");
  mkdirSync(join(work, "Scripts"), { recursive: true });
  for (const f of ["check-private.mjs", "publish-branch.mjs", "pre-push"])
    cpSync("Scripts/" + f, join(work, "Scripts", f));
  // A hook or a caller may have set these for another repository.
  const env = { ...process.env, SELECTA_PRIVATE_WORDS: list };
  for (const key of Object.keys(env)) if (/^GIT_/.test(key)) delete env[key];
  const options = { cwd: work, env, encoding: "utf8", windowsHide: true };
  const git = (...a) =>
    execFileSync("git", a, { ...options, stdio: "pipe" }).trim();
  const node = (script, ...a) => {
    const r = spawnSync(process.execPath, ["Scripts/" + script, ...a], options);
    return { ok: r.status === 0, text: r.stdout + r.stderr };
  };
  const put = (file, text) => {
    const path = resolve(work, file);
    mkdirSync(resolve(path, ".."), { recursive: true });
    writeFileSync(path, text);
  };
  const save = (message) => {
    git("add", "-A");
    git("commit", "-q", "-m", message);
  };
  execFileSync("git", ["init", "-q", "--bare", join(dir, "hub.git")], options);
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.com");
  git("config", "core.autocrlf", "false");
  git("config", "core.hooksPath", ".git/hooks");
  git("remote", "add", "origin", join(dir, "hub.git"));
  put("readme.txt", fine);
  save("Start");
  assert(node("check-private.mjs", "--install").ok);
  git("push", "-q", "origin", "main");

  for (const [kind, text] of Object.entries(planted)) {
    put("notes.txt", "first line\n" + text + "\n");
    git("add", "notes.txt");
    const r = node("check-private.mjs");
    assert(!r.ok, kind);
    assert(r.text.includes("notes.txt:2  " + kind), kind + "\n" + r.text);
    assert(!r.text.includes(text), kind + " was printed");
  }

  for (const text of otherFolders)
    assert.match(findings("x", text).join(), /a user folder/);

  // Deleted again, so the files are clean and only the history is not.
  git("switch", "-q", "-c", "work");
  save("Add notes");
  git("rm", "-q", "notes.txt");
  put("docs/diary.md", "Kept back by its name");
  put("feature.txt", "New");
  save("Finish");
  assert.throws(() => git("push", "-q", "origin", "work"), /Refused/);

  const args = ["work", "--to", "feature", "--message", "Add the feature"];
  const dry = node("publish-branch.mjs", ...args);
  assert(dry.ok, dry.text);
  assert.match(dry.text, /1 private files[^]*Not pushed/);
  assert.equal(git("ls-remote", "origin", "refs/heads/feature"), "");
  const bad = [...args.slice(0, -1), planted["a word on your list"]];
  assert(!node("publish-branch.mjs", ...bad).ok, "message is checked");
  assert(!node("publish-branch.mjs", ...args, "--base", "work").ok);

  const pushed = node("publish-branch.mjs", ...args, "--push");
  assert(pushed.ok, pushed.text);
  const tip = git("ls-remote", "origin", "refs/heads/feature").slice(0, 40);
  assert.equal(git("rev-parse", tip + "^"), git("rev-parse", "main"));
  const files = git("ls-tree", "-r", "--name-only", tip).split("\n");
  assert(files.includes("feature.txt"));
  assert(!files.includes("docs/diary.md") && !files.includes("notes.txt"));
});
