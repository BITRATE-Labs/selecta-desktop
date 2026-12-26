// The release path without GitHub: notes, version bump, the gate, signing with
// a throwaway key, and the retry report.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { releaseNotes, repository } from "../Scripts/release-notes.mjs";
import {
  assertPassed,
  assertProtected,
  assertTag,
  branchRun,
} from "../Scripts/release-gate.mjs";
import { bump, newer } from "../Scripts/release.mjs";
import { retried } from "../Scripts/flaky.mjs";

const read = (file) => readFileSync(file, "utf8");
const { version } = JSON.parse(read("package.json"));

test("notes come from one section, in plain text and within the app's limit", () => {
  const text =
    "# Versions\r\n\r\n## What's new in 1.2.30\r\n\r\n- Wrong\r\n\r\n" +
    "## What's new in 1.2.3\r\n\r\n- Open **Help** for [more](a.md).\r\n- " +
    "x".repeat(490) +
    "\r\n\r\n## Other\r\n\r\n- Wrong\r\n";
  const notes = releaseNotes("1.2.3", text);
  assert.equal(notes.line, "Open Help for more.");
  assert.deepEqual([notes.shown, notes.total], [1, 2]);
  assert(notes.body.includes("- Open **Help** for [more](a.md).\n- xxx"));
  assert(!notes.body.includes("Wrong"));
  assert.throws(() => releaseNotes("1.2.4", text), /needs one/);
  assert.throws(
    () => releaseNotes("1.0.0", "## What's new in 1.0.0\n\nSoon.\n"),
    /no list/,
  );
});

test("a bump changes the version and nothing else, or refuses", () => {
  const files = bump(read, version, "99.0.1");
  for (const [file, text] of files) {
    const [old, now] = [read(file), text].map((t) => t.split("\n"));
    assert.equal(now.length, old.length);
    for (const [i, row] of now.entries())
      if (row !== old[i])
        assert.equal(row.replace("99.0.1", version), old[i], file);
  }
  assert.equal(files.get("Cargo.lock").split('"99.0.1"').length - 1, 5);
  assert.throws(() => bump(read, "98.0.0", "99.0.1"), /where expected/);
  assert(newer("0.10.0", "0.9.9") && newer("1.0.0", "0.99.0"));
  assert(!newer("0.8.0", "0.8.0") && !newer("0.7.12", "0.8.0"));
});

test("only a passed push run of the exact release commit counts", () => {
  const sha = "a".repeat(40);
  const good = {
    id: 7,
    run_number: 5,
    event: "push",
    head_sha: sha,
    head_branch: "release/1.2.3",
    head_repository: { full_name: repository },
    status: "completed",
    conclusion: "success",
  };
  const pick = (run) => branchRun([run], "1.2.3", sha);
  assert.equal(assertPassed(pick(good), "1.2.3", sha), 7);
  for (const change of [
    { event: "pull_request" },
    { event: "workflow_dispatch" },
    { head_sha: "b".repeat(40) },
    { head_branch: "main" },
    { head_repository: { full_name: "stranger/selecta-desktop" } },
  ])
    assert.throws(
      () => assertPassed(pick({ ...good, ...change }), "1.2.3", sha),
      /No checks ran/,
    );
  assert.throws(
    () => assertPassed({ ...good, status: "in_progress" }, "1.2.3", sha),
    /Still checking/,
  );
  for (const conclusion of ["failure", "cancelled", "skipped", null])
    assert.throws(
      () => assertPassed({ ...good, conclusion }, "1.2.3", sha),
      /Checks failed/,
    );
  // A later failed run of the same commit is not hidden by an older pass.
  const later = { ...good, run_number: 6, conclusion: "failure" };
  assert.equal(branchRun([good, later], "1.2.3", sha), later);

  const annotated = { tag: "v1.2.3", object: { type: "commit", sha } };
  assertTag(annotated, "1.2.3", sha);
  assert.throws(() => assertTag(annotated, "1.2.3", "b".repeat(40)), /moved/);
  assert.throws(() => assertTag(annotated, "1.2.4", sha));
});

test("a release needs a reviewer and a tag rule on the signing key", () => {
  const good = {
    protection_rules: [
      { type: "branch_policy" },
      { type: "required_reviewers", reviewers: [{ type: "User" }] },
    ],
    deployment_branch_policy: { custom_branch_policies: true },
  };
  assertProtected(good);
  for (const bad of [
    undefined,
    { ...good, protection_rules: [{ type: "branch_policy" }] },
    { ...good, deployment_branch_policy: null },
  ])
    assert.throws(() => assertProtected(bad), /required reviewer/);
});

test("signing accepts only the matching key, version and ZIP", () => {
  const dir = mkdtempSync(join(tmpdir(), "selecta-sign-"));
  try {
    const pair = () => {
      const { privateKey, publicKey } = generateKeyPairSync("ed25519");
      return {
        pem: privateKey.export({ format: "pem", type: "pkcs8" }),
        hex: Buffer.from(
          publicKey.export({ format: "jwk" }).x,
          "base64url",
        ).toString("hex"),
      };
    };
    const [ours, other] = [pair(), pair()];
    const zip = Buffer.from("not really a ZIP");
    const sha = (data) => createHash("sha256").update(data).digest("hex");
    const prepare = (app = version, archive = sha(zip)) => {
      writeFileSync(join(dir, "Selecta-win-x64.zip"), zip);
      writeFileSync(
        join(dir, "notice.json"),
        JSON.stringify({
          product: "net.basicbit.selecta.desktop",
          target: "windows-x86_64",
          release: { app },
          bytes: zip.length,
          archive,
          index: sha("list"),
          notes: "Test",
        }),
      );
    };
    const sign = (key) =>
      execFileSync(process.execPath, ["Scripts/sign-notice.mjs", dir], {
        encoding: "utf8",
        stdio: "pipe",
        windowsHide: true,
        env: {
          ...process.env,
          SELECTA_UPDATE_SIGNING_KEY: key,
          SELECTA_DESKTOP_UPDATE_FEED: "https://example.test/channel.json",
          SELECTA_DESKTOP_UPDATE_KEY: ours.hex,
        },
      });
    prepare();
    assert.match(sign(ours.pem), new RegExp("Signed " + version));
    assert.throws(() => sign(other.pem), /does not match the public key/);
    prepare("0.0.1");
    assert.throws(() => sign(ours.pem), /Another version/);
    prepare(version, sha("another file"));
    assert.throws(() => sign(ours.pem), /archive hash differs/);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("the retry report names flaky and failed tests", () => {
  const list =
    retried(`<testsuite><testcase name="fine" classname="a" time="1"/>
<testcase name="ok" classname="a"><system-out>&lt;flakyFailure</system-out></testcase>
<testcase name="late" classname="selecta-room"><flakyFailure type="x"/><flakyFailure type="x">out</flakyFailure></testcase>
<testcase name="broken" classname="b"><failure/><rerunFailure/><rerunFailure/></testcase></testsuite>`);
  assert.deepEqual(list, [
    { name: "selecta-room late", result: "passed on try 3" },
    { name: "b broken", result: "failed 3 times" },
  ]);
});
