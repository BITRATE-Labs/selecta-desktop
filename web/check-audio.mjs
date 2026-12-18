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
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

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

// Static files on loopback: a secure context for AudioWorklet.
const types = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
};
const server = createServer((req, res) => {
  const path = normalize(
    join(site, decodeURIComponent(new URL(req.url, "http://x").pathname)),
  );
  const file =
    path.startsWith(site) && existsSync(path) && extname(path)
      ? path
      : join(site, "index.html");
  res.writeHead(200, {
    "content-type": types[extname(file)] ?? "application/octet-stream",
  });
  createReadStream(file).pipe(res);
}).listen(0, "127.0.0.1");
await new Promise((ok) => server.once("listening", ok));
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

const browser = [
  `${process.env["ProgramFiles(x86)"]}/Microsoft/Edge/Application/msedge.exe`,
  `${process.env.ProgramFiles}/Microsoft/Edge/Application/msedge.exe`,
  `${process.env.ProgramFiles}/Google/Chrome/Application/chrome.exe`,
].find(existsSync);
if (!browser) throw Error("Install Edge or Chrome for the browser audio check");
const profile = join(run, "browser");
const edge = spawn(
  browser,
  [
    "--headless=new",
    "--remote-debugging-port=0",
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--disable-extensions",
    "--disable-sync",
    "--disable-background-networking",
    "--disable-component-update",
    "--autoplay-policy=no-user-gesture-required",
    "about:blank",
  ],
  { stdio: "ignore" },
);

async function devtools() {
  for (let i = 0; i < 200; i++) {
    await delay(100);
    try {
      const port = parseInt(
        readFileSync(join(profile, "DevToolsActivePort"), "utf8"),
        10,
      );
      const list = await (
        await fetch(`http://127.0.0.1:${port}/json/list`)
      ).json();
      const tab = list.find((p) => p.type === "page");
      if (tab) return { port, tab };
    } catch {
      /* starting */
    }
  }
  throw Error("No headless browser");
}
const { port, tab } = await devtools();
const socket = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise(
  (ok, fail) => ((socket.onopen = ok), (socket.onerror = fail)),
);
let id = 0;
const pending = new Map();
const logs = [];
socket.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.method === "Runtime.exceptionThrown")
    logs.push(JSON.stringify(m.params.exceptionDetails).slice(0, 400));
  if (m.method === "Runtime.consoleAPICalled")
    logs.push(m.params.args.map((a) => a.value ?? a.description).join(" "));
  pending.get(m.id)?.(m);
  pending.delete(m.id);
};
const call = (method, params = {}) =>
  new Promise((ok, fail) => {
    const n = ++id;
    pending.set(n, (m) =>
      m.error ? fail(Error(JSON.stringify(m.error))) : ok(m.result),
    );
    socket.send(JSON.stringify({ id: n, method, params }));
  });
const evaluate = async (expression) => {
  const r = await call("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (r.exceptionDetails) throw Error(JSON.stringify(r.exceptionDetails));
  return r.result.value;
};
const shot = async (name) => {
  const { data } = await call("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(run, name + ".png"), Buffer.from(data, "base64"));
};
const text = () =>
  evaluate("document.querySelector('.state')?.textContent ?? ''");

await call("Runtime.enable");
await call("Page.navigate", { url: page });
await delay(1000);
await evaluate(`window.collected = []; window.selectaCheck = (m, ctx) => {
  const ts = ctx.getOutputTimestamp();
  for (const p of m.proofs) {
    const t = (m.first + p.at) / m.rate;
    collected.push({ ...p, wall: performance.timeOrigin + ts.performanceTime + (t - ts.contextTime) * 1000,
      hidden: document.visibilityState === "hidden" });
  }
}; true`);
await call("Emulation.setDeviceMetricsOverride", {
  width: 1280,
  height: 800,
  deviceScaleFactor: 1,
  mobile: false,
});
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
await call("Target.activateTarget", { targetId: tab.id });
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
socket.close();
edge.kill();
host.kill();
server.close();

const hostProofs = JSON.parse(readFileSync(join(run, "host.json"), "utf8"));
const byWindow = new Map(hostProofs.map((p) => [p.window, p]));
const rows = [];
for (const p of page_proofs) {
  const h = byWindow.get(p.window);
  if (!h) continue;
  let worst = 0;
  let energy = 0;
  p.envelope.forEach((v, i) => {
    energy += h.envelope[i];
    worst = Math.max(
      worst,
      Math.abs(v - h.envelope[i]) / Math.max(1e-6, h.envelope[i]),
    );
  });
  rows.push({
    window: p.window,
    identical: p.sha256 === h.sha256,
    envelope_error: worst,
    silent: energy < 1e-3,
    offset_ms: p.wall - h.at / 1000,
    hidden: p.hidden,
  });
}
const first = rows[0]?.window ?? 0;
const last = rows.at(-1)?.window ?? 0;
const missing = [];
for (let w = first; w <= last; w++)
  if (!rows.some((r) => r.window === w)) missing.push(w);
// A reconnect starts a new playout reserve, so judge drift per connection:
// split at missing seconds and fit the second half of each run of seconds,
// after the room clock's rate follower has settled.
const fit = (rs) => {
  const n = rs.length;
  const mx = rs.reduce((a, r) => a + r.window, 0) / n;
  const my = rs.reduce((a, r) => a + r.offset_ms, 0) / n;
  return (
    (rs.reduce((a, r) => a + (r.window - mx) * (r.offset_ms - my), 0) /
      rs.reduce((a, r) => a + (r.window - mx) ** 2, 0)) *
    60
  );
};
const segments = [];
for (const r of rows)
  if (segments.at(-1)?.at(-1).window === r.window - 1) segments.at(-1).push(r);
  else segments.push([r]);
const connections = segments.map((rs) => {
  const settled = rs.slice(rs.length >> 1);
  const o = settled.map((r) => r.offset_ms);
  return {
    seconds: [rs[0].window, rs.at(-1).window],
    first_offset_ms: rs[0].offset_ms,
    settled_offset_ms: [Math.min(...o), Math.max(...o)],
    settled_drift_ms_per_minute: settled.length >= 10 ? fit(settled) : null,
    // The rate follower lets the reserve wander inside a 1.5 ms deadband.
    bounded: settled.length < 20 || Math.max(...o) - Math.min(...o) < 4,
  };
});
const n = rows.length;
const offsets = rows.map((r) => r.offset_ms).sort((a, b) => a - b);
const result = {
  browser: browser.split(/[\\/]/).pop(),
  seconds,
  compared_seconds: n,
  audible_seconds: rows.filter((r) => !r.silent).length,
  bit_identical_seconds: rows.filter((r) => r.identical).length,
  worst_envelope_error: Math.max(...rows.map((r) => r.envelope_error)),
  hidden_seconds: rows.filter((r) => r.hidden).length,
  missing_seconds: missing,
  offset_ms: { median: offsets[n >> 1], min: offsets[0], max: offsets[n - 1] },
  connections,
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
