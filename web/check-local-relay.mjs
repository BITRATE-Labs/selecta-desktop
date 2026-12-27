// Launch the loopback Worker for the browser checks. Each run gets its own
// local state and can stop only the process tree it started.
import { spawn, spawnSync } from "node:child_process";
import { join, relative } from "node:path";
import process from "node:process";

const root = join(import.meta.dirname, "..");

export function startLocalRelay({ port, origin, run }) {
  const wrangler = spawn(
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
      "--persist-to",
      relative(root, join(run, "relay-state")),
      "--var",
      "LOCAL_HTTP:1",
      "--var",
      `ORIGINS:${origin}`,
      "--show-interactive-dev-session=false",
    ],
    {
      cwd: root,
      stdio: ["ignore", "ignore", "inherit"],
      // Per-message tracing can hold up the relay for seconds.
      env: { ...process.env, X_LOCAL_OBSERVABILITY: "false" },
      shell: true,
      windowsHide: true,
    },
  );
  return () => {
    if (
      !wrangler.pid ||
      wrangler.exitCode !== null ||
      wrangler.signalCode !== null
    )
      return;
    if (process.platform === "win32")
      spawnSync("taskkill", ["/pid", String(wrangler.pid), "/t", "/f"], {
        stdio: "ignore",
        windowsHide: true,
      });
    else wrangler.kill();
  };
}
