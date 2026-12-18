// Browser listener audio check. A headless desktop host plays the generated
// demo crate in a loopback room; headless Edge or Chrome opens the built
// site, joins by the direct invite and listens. Both sides report a digest
// and a 10 ms envelope for every second of mixer frames, with the wall time
// at which the host rendered it and the browser's output clock played it.
//
//   node web/check-audio.mjs [seconds]      (default 90)
//
// Writes work/web-check/<run>/result.json. Exits non-zero on failure.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { browser, collector, compare, serve } from "./cdp.mjs";

const root = join(import.meta.dirname, "..");
const seconds = Number(process.argv[2] ?? 90);
const run = join(
  root,
  "work",
  "web-check",
  new Date().toISOString().replace(/[:.]/g, "-"),
);
mkdirSync(run, { recursive: true });
const target = process.env.CARGO_TARGET_DIR || join(root, "target");
const site = join(run, "site");
const must = (r) => r.status === 0 || process.exit(r.status ?? 1);

must(
  spawnSync(
    process.execPath,
    [join(import.meta.dirname, "build.mjs"), "--outDir", site, "--emptyOutDir"],
    {
      stdio: "inherit",
      env: { ...process.env, VITE_SELECTA_LOOPBACK: "1" },
    },
  ),
);
must(
  spawnSync(
    "cargo",
    [
      "build",
      "--locked",
      "--release",
      "-p",
      "selecta-web",
      "--example",
      "web-host",
    ],
    {
      cwd: root,
      stdio: "inherit",
    },
  ),
);

const server = await serve(site);
const page = `http://127.0.0.1:${server.address().port}/#check`;

const host = spawn(
  join(target, "release/examples/web-host.exe"),
  [run, String(seconds)],
  {
    stdio: ["ignore", "pipe", "inherit"],
  },
);
const lines = createInterface({ input: host.stdout });
const invite = await new Promise((ok) =>
  lines.on("line", (l) => l.startsWith("INVITE ") && ok(l.slice(7))),
);
const hostDone = new Promise((ok) =>
  lines.on("line", (l) => l === "DONE" && ok()),
);

const edge = await browser(join(run, "browser"), run);
const { call, evaluate, shot } = edge.page;
const logs = edge.logs;
const text = () =>
  evaluate("document.querySelector('.state')?.textContent ?? ''");

await call("Page.navigate", { url: page });
await delay(1000);
await evaluate(collector);
await shot("home");
await evaluate(`document.querySelector('.headline').focus(); true`);
await call("Input.insertText", { text: invite });
await evaluate(`document.querySelector('form button').click(); true`);
await delay(300);
await evaluate(`document.querySelector('.start').click(); true`);
const began = Date.now();
const timeline = [];
const mark = async (what) =>
  timeline.push({
    at_s: (Date.now() - began) / 1000,
    what,
    state: await text(),
  });
while ((await text()) !== "Live" && Date.now() - began < 30000)
  await delay(200);
await mark("first state");
await delay(2000);
await shot("listening");
// Put the listening tab in the background behind a second tab for a while.
const quarter = (seconds * 1000) / 4;
await delay(quarter);
const other = await call("Target.createTarget", { url: "about:blank" });
await call("Target.activateTarget", { targetId: other.targetId });
await delay(500);
await mark(
  "other tab active, listener visibility " +
    (await evaluate("document.visibilityState")),
);
await delay(quarter);
await call("Target.closeTarget", { targetId: other.targetId });
await call("Target.activateTarget", { targetId: edge.page.id });
await mark("listener tab active again");
await delay(quarter / 2);
await evaluate("window.selectaDrop(); true");
await mark("dropped both sockets");
let back = Date.now();
while ((await text()) !== "Live" && Date.now() - back < 20000) await delay(100);
await mark(`state after drop (${Date.now() - back} ms)`);
await hostDone;
await delay(1500);
const page_proofs = await evaluate("collected");
const state_after_host_stopped = await text();
edge.close();
host.kill();
server.close();

const hostProofs = JSON.parse(readFileSync(join(run, "host.json"), "utf8"));
const { rows, ...audio } = compare(hostProofs, page_proofs);
const n = rows.length;
const { missing_seconds: missing, connections } = audio;
const result = {
  seconds,
  ...audio,
  timeline,
  state_after_host_stopped,
  console: logs.slice(0, 20),
};
writeFileSync(
  join(run, "result.json"),
  JSON.stringify({ ...result, rows }, null, 2),
);
console.log(JSON.stringify(result, null, 2));
const ok =
  n >= seconds * 0.6 &&
  result.audible_seconds >= n * 0.9 &&
  // Only the forced drop may lose sound: its rejoin replays the set so far.
  result.worst_envelope_error < 1e-3 &&
  missing.length <= 10 &&
  connections.length <= 2 &&
  connections.every((c) => c.bounded);
if (!ok) {
  console.error("Browser audio check failed. See " + join(run, "result.json"));
  process.exit(1);
}
console.log("Browser audio check passed: " + run);
