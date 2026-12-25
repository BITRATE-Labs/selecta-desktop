// Two desktop libraries pair and copy a track through the relay in Rooms/,
// on this computer. Needs network once for `npx wrangler`. Nothing here
// touches a deployed Worker or an installed Selecta.
// Run: node Tests/own-devices.mjs
// Add --release for a copy speed worth quoting.
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";

// A free port, so another run's relay is never mistaken for this one.
const probe = createServer().listen(0, "127.0.0.1");
await once(probe, "listening");
const { port } = probe.address();
probe.close();
await once(probe, "close");
const relay = spawn(
  "npx",
  [
    "--yes",
    "wrangler@4",
    "dev",
    "--config",
    "Rooms/wrangler.jsonc",
    "--ip",
    "127.0.0.1",
    "--port",
    String(port),
    "--local",
    "--var",
    "LOCAL_HTTP:1",
    "--show-interactive-dev-session=false",
  ],
  { stdio: ["ignore", "ignore", "inherit"], shell: true, windowsHide: true },
);
const stop = () => {
  if (process.platform === "win32")
    spawnSync("taskkill", ["/pid", String(relay.pid), "/t", "/f"], {
      stdio: "ignore",
    });
  else relay.kill();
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
  const test = spawnSync(
    "cargo",
    [
      "test",
      "--locked",
      ...process.argv.slice(2),
      "-p",
      "selecta-desktop",
      "--bin",
      "selecta-desktop",
      "--",
      "--ignored",
      "--exact",
      "desk::computers::tests::two_desks_pair_and_copy_through_a_local_relay",
      "--nocapture",
    ],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
      env: { ...process.env, SELECTA_ROOMS_LOCAL: `127.0.0.1:${port}` },
    },
  );
  console.log(test.stdout);
  // A renamed test would match nothing and still exit cleanly.
  if (test.status !== 0 || !test.stdout.includes("1 passed"))
    throw Error("The two-computer check failed");
} finally {
  stop();
}
