// Desktop libraries pair, copy and play in a room through the relay in Rooms/,
// on this computer. Needs network once for `npx wrangler`. Nothing here
// touches a deployed Worker or an installed Selecta.
// Run: node Tests/own-devices.mjs
// Add --release for a copy speed worth quoting.
// After node web/build.mjs --wasm-only, use --browser for the Worker visit.
// Use --browser-ui for the same visit from the headless browser.
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ui = process.argv.includes("--browser-ui");
const browser = ui || process.argv.includes("--browser");
const cases = browser
  ? [
      "desk::computers::browser::tests::one_owner_browser_visit_through_a_local_relay",
    ]
  : [
      "desk::computers::tests::a_room_plays_from_a_linked_computer_while_copying",
      "desk::computers::tests::two_desks_pair_and_copy_through_a_local_relay",
    ];

// A free port, so another run's relay is never mistaken for this one.
const probe = createServer().listen(0, "127.0.0.1");
await once(probe, "listening");
const { port } = probe.address();
probe.close();
await once(probe, "close");
// This links and restarts more often in a minute than the relay allows.
const folder = mkdtempSync(join(tmpdir(), "selecta-relay-"));
async function openApp() {
  const site = join(folder, "site");
  const { serve } = await import("../web/cdp.mjs");
  const result = spawnSync(
    process.execPath,
    ["node_modules/vite/bin/vite.js", "build", "web", "--outDir", site],
    {
      stdio: "inherit",
      windowsHide: true,
      env: {
        ...process.env,
        VITE_SELECTA_RELAY: `127.0.0.1:${port}`,
        VITE_SELECTA_POSTHOG_TOKEN: "",
        SELECTA_SDK_ROOT: "",
        SELECTA_VAULT_WORKER: "",
        SELECTA_VAULT_SHA256: "",
      },
    },
  );
  if (result.status !== 0) {
    rmSync(folder, { recursive: true, force: true, maxRetries: 9 });
    throw Error("Browser build failed");
  }
  return serve(site);
}
const app = ui ? await openApp() : undefined;
const origin = app ? `http://127.0.0.1:${app.address().port}` : "";
const config = join(folder, "wrangler.jsonc");
writeFileSync(
  config,
  readFileSync("Rooms/wrangler.jsonc", "utf8")
    .replace('"worker.mjs"', JSON.stringify(resolve("Rooms/worker.mjs")))
    .replace('"limit": 10,', '"limit": 1000,'),
);
const relay = spawn(
  "npx",
  [
    "--yes",
    "wrangler@4",
    "dev",
    "--config",
    config,
    "--ip",
    "127.0.0.1",
    "--port",
    String(port),
    "--local",
    "--var",
    "LOCAL_HTTP:1",
    ...(app ? ["--var", "ORIGINS:" + origin] : []),
    "--show-interactive-dev-session=false",
  ],
  {
    stdio: ["ignore", "ignore", "inherit"],
    // Its trace of every message holds up the relay for seconds.
    env: { ...process.env, X_LOCAL_OBSERVABILITY: "false" },
    shell: true,
    windowsHide: true,
  },
);
const stop = () => {
  app?.close();
  if (process.platform === "win32")
    spawnSync("taskkill", ["/pid", String(relay.pid), "/t", "/f"], {
      stdio: "ignore",
    });
  else relay.kill();
  rmSync(folder, { recursive: true, force: true, maxRetries: 9 });
};
try {
  const started = Date.now();
  for (;;) {
    if (relay.exitCode !== null) throw Error("The local relay stopped early");
    try {
      if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break;
    } catch {
      // Still starting.
    }
    if (Date.now() - started > 600000)
      throw Error("The local relay did not start");
    await new Promise((r) => setTimeout(r, 500));
  }
  // Serve the browser while the native test waits for it.
  const test = spawn(
    "cargo",
    [
      "test",
      "--locked",
      ...process.argv
        .slice(2)
        .filter((a) => !["--browser", "--browser-ui"].includes(a)),
      "-p",
      "selecta-desktop",
      "--bin",
      "selecta-desktop",
      "--",
      "--ignored",
      "--exact",
      "--test-threads=1",
      ...cases,
      "--nocapture",
    ],
    {
      windowsHide: true,
      stdio: ["ignore", "pipe", "inherit"],
      env: {
        ...process.env,
        SELECTA_ROOMS_LOCAL: `127.0.0.1:${port}`,
        SELECTA_BROWSER_TEST_ORIGIN: origin,
      },
    },
  );
  let output = "";
  test.stdout.setEncoding("utf8");
  test.stdout.on("data", (chunk) => (output += chunk));
  const [status] = await once(test, "close");
  console.log(output);
  // A renamed test would match nothing and still exit cleanly.
  if (status !== 0 || !output.includes(`${cases.length} passed`))
    throw Error("The linked-computer checks failed");
} finally {
  stop();
}
