// Let a release through only if check.yml passed on this exact commit, on a
// push to release/<version> in this repository. A pull request run, another
// branch or another commit never counts. The environment that holds the signing
// key must wait for a person: GitHub creates a missing one without any rule.
//   node Scripts/release-gate.mjs v0.8.0 <commit>   prints run=<id>
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { repository } from "./release-notes.mjs";

export const gh = (...args) =>
  execFileSync("gh", args, { encoding: "utf8", windowsHide: true });
const api = (path) => JSON.parse(gh("api", "repos/" + repository + "/" + path));

export const branchRun = (runs, version, sha) =>
  runs
    .filter(
      (run) =>
        run.event === "push" &&
        run.head_sha === sha &&
        run.head_branch === "release/" + version &&
        run.head_repository?.full_name === repository,
    )
    .sort((a, b) => b.run_number - a.run_number)[0];

export const findRun = (version, sha) =>
  branchRun(
    api(
      "actions/workflows/check.yml/runs?event=push&per_page=100&head_sha=" +
        sha,
    ).workflow_runs,
    version,
    sha,
  );

export function assertPassed(run, version, sha) {
  assert(
    run,
    "No checks ran for " + sha + " on release/" + version + ". Push it first",
  );
  assert.equal(run.status, "completed", "Still checking: " + run.html_url);
  assert.equal(run.conclusion, "success", "Checks failed: " + run.html_url);
  return run.id;
}

export function assertTag(tag, version, sha) {
  assert.equal(tag.tag, "v" + version);
  assert.deepEqual(
    [tag.object.type, tag.object.sha],
    ["commit", sha],
    "The tag moved to another commit",
  );
}

export function assertProtected(environment) {
  assert(
    environment?.protection_rules?.some(
      (rule) => rule.type === "required_reviewers" && rule.reviewers?.length,
    ) && environment.deployment_branch_policy?.custom_branch_policies,
    "Create the GitHub environment named release first, with a required reviewer and only v* tags (docs/BUILD.md)",
  );
}
export function checkProtected() {
  let environment;
  try {
    environment = api("environments/release");
  } catch (e) {
    if (!/HTTP 404/.test(e.stderr)) throw e;
  }
  assertProtected(environment);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const [name, sha] = process.argv.slice(2);
  try {
    const { version } = JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    );
    assert.match(sha, /^[0-9a-f]{40}$/);
    assert.equal(name, "v" + version, "The tag and package version differ");
    checkProtected();
    const ref = api("git/ref/tags/" + name);
    assert.equal(ref.object.type, "tag", "Use an annotated tag");
    assertTag(api("git/tags/" + ref.object.sha), version, sha);
    const id = assertPassed(findRun(version, sha), version, sha);
    console.log("run=" + id);
  } catch (e) {
    console.error("::error::Release refused. " + e.message.split("\n")[0]);
    process.exitCode = 1;
  }
}
