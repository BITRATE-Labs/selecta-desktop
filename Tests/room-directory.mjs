// Two desktop processes meet through the public room list on a local relay.
// Needs network once for `npx wrangler`. Run: node Tests/room-directory.mjs
// Nothing here touches a deployed Worker.
import { spawn, spawnSync } from "node:child_process";
import { join } from "node:path";

const port = 8799;
const env = {
  ...process.env,
  CARGO_HOME: join(process.cwd(), "work/cargo"),
  CARGO_TARGET_DIR: join(process.cwd(), "target/verify"),
};
const build = spawnSync(
  "cargo",
  ["build", "--locked", "-p", "selecta-room", "--bin", "room-check"],
  {
    stdio: "inherit",
    env,
  },
);
if (build.status !== 0) throw Error("Could not build room-check");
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
  {
    stdio: ["ignore", "inherit", "inherit"],
    // Its trace of every message holds up the relay for seconds.
    env: { ...process.env, X_LOCAL_OBSERVABILITY: "false" },
    shell: true,
    windowsHide: true,
  },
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
    try {
      if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break;
    } catch {
      // Still starting.
    }
    if (Date.now() - started > 120000)
      throw Error("The local relay did not start");
    await new Promise((r) => setTimeout(r, 500));
  }
  const check = spawnSync(
    join(env.CARGO_TARGET_DIR, "debug", "room-check"),
    [".", "public"],
    {
      stdio: "inherit",
      env: { ...env, SELECTA_ROOMS_LOCAL: `127.0.0.1:${port}` },
    },
  );
  if (check.status !== 0) throw Error("The public room check failed");
  console.log("Joined a listed room from a second process and was promoted");
} finally {
  stop();
}
