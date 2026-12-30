import assert from "node:assert/strict";
import test from "node:test";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
  readFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkRelay,
  fingerprint,
  reconcile,
} from "../Scripts/deploy-worker.mjs";

const deployment = (when, label) => ({
  created_on: new Date(when).toISOString(),
  versions: [{ percentage: 100 }],
  annotations: { "workers/message": label },
});
function rollout(...versions) {
  const seen = [];
  const run = (overrides) =>
    reconcile({
      label: "latest",
      current: () => true,
      history: () => versions,
      publish: () => seen.push("deploy"),
      verify: () => seen.push("verify"),
      ...overrides,
    });
  return { seen, run };
}

test("the current deployment is verified without restarting rooms, regardless of history order", async () => {
  for (const versions of [
    [deployment(1, "old"), deployment(2, "latest")],
    [deployment(2, "latest"), deployment(1, "old")],
  ]) {
    const { seen, run } = rollout(...versions);
    assert.equal(await run(), "unchanged");
    assert.deepEqual(seen, ["verify"]);
  }
});

test("changed builds deploy once and a failed health check fails the job", async () => {
  const { seen, run } = rollout(deployment(1, "previous"));
  assert.equal(await run(), "deployed");
  assert.deepEqual(seen, ["deploy", "verify"]);
  await assert.rejects(
    run({
      verify() {
        throw Error("health failed");
      },
    }),
    /health failed/,
  );
  await assert.rejects(
    run({
      publish() {
        throw Error("write failed");
      },
    }),
    /write failed/,
  );
});

test("stale and partially rolled out builds never overwrite production", async () => {
  const { seen, run } = rollout(deployment(1, "old"));
  for (const checks of [[false], [true, false]]) {
    assert.equal(await run({ current: () => checks.shift() }), "stale");
  }
  await assert.rejects(run({ history: () => [] }), /No live/);
  await assert.rejects(
    run({
      history: () => [{ versions: [{ percentage: 70 }, { percentage: 30 }] }],
    }),
    /staged rollout/,
  );
  assert.deepEqual(seen, []);
});

test("the relay must support private codes and serve both directory endpoints", async () => {
  const health = { service: "selecta-rooms", relay: 2 };
  const get = async (path) =>
    Response.json(path.endsWith("/health") ? health : { rooms: [] });
  await assert.rejects(checkRelay(get), /private listener codes/);
  health.listenerCodes = true;
  await assert.rejects(
    checkRelay((url) =>
      url.match(/rooms\/.{6}$/)
        ? new Response(null, { status: 404 })
        : get(url),
    ),
    /404/,
  );
  await assert.rejects(
    checkRelay((url) =>
      url.endsWith("/rooms") ? Response.json({}) : get(url),
    ),
    /directory/,
  );
  await checkRelay(get);
});

test("fingerprints cover the runtime configuration, bundle, Vault pin and published bytes", (t) => {
  const home = mkdtempSync(join(tmpdir(), "worker-test-"));
  t.after(() => rmSync(home, { force: true, recursive: true }));
  const config = join(home, "worker.jsonc"),
    bundle = join(home, "bundle"),
    assets = join(home, "assets");
  mkdirSync(bundle);
  mkdirSync(assets);
  writeFileSync(config, "{}\n");
  writeFileSync(join(bundle, "worker.js"), "initial");
  writeFileSync(join(assets, "index.html"), "entry");
  const rooms = () => fingerprint(config, bundle);
  const site = (pin) => fingerprint(config, bundle, assets, pin);
  const relay = rooms(),
    before = site();
  writeFileSync(join(bundle, "worker.js.map"), "local only");
  writeFileSync(config, "{}\r\n");
  assert.equal(rooms(), relay);
  assert.equal(site(), before);
  assert.notEqual(site("different"), before);
  writeFileSync(join(assets, "index.html"), "edited");
  assert.notEqual(site(), before);
  assert.equal(rooms(), relay);
  writeFileSync(join(bundle, "worker.js"), "new");
  assert.notEqual(rooms(), relay);
  const edited = rooms();
  writeFileSync(config, "{ }\n");
  assert.notEqual(rooms(), edited);
});

test("main and a published release converge on the same checks without deploying from a tag or PR", () => {
  const main = readFileSync(".github/workflows/check.yml", "utf8");
  const job = main.slice(main.indexOf("\n  deploy:"));
  assert.match(job, /needs\.gate\.result == 'success'/);
  assert.match(
    job,
    /github\.ref == 'refs\/heads\/main' && \(github\.event_name == 'push' \|\| inputs\.deploy_website\)/,
  );
  assert.match(job, /name: selecta-web\s+url:/);
  assert(
    job.includes("deploy-worker.mjs rooms") &&
      job.includes("deploy-worker.mjs web"),
  );
  const published = readFileSync(".github/workflows/published.yml", "utf8");
  assert.match(published, /types: \[published\]/);
  assert.match(
    published,
    /workflow run check.yml .*--ref main -f deploy_website=true/,
  );
  assert.doesNotMatch(published, /checkout|secrets\./);
});
