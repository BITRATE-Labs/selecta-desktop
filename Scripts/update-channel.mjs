import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The committed public channel, or the same build-time override as the app.
export function releaseChannel() {
  const feed = process.env.SELECTA_DESKTOP_UPDATE_FEED;
  const key = process.env.SELECTA_DESKTOP_UPDATE_KEY;
  if (feed && key) return { feed, key };
  return JSON.parse(
    readFileSync(
      new URL("../src-tauri/update-channel.json", import.meta.url),
      "utf8",
    ),
  );
}

/** What this program was built with. It opens no window and no profile. */
export function readBuild(exe) {
  const probe = mkdtempDisposableSync(
    join(tmpdir(), "selecta-desktop-channel-"),
  );
  try {
    const file = join(probe.path, "update-channel.json");
    execFileSync(exe, ["--lab", probe.path, "update-channel"], {
      windowsHide: true,
      timeout: 15000,
    });
    assert(existsSync(file), "This app cannot verify its update channel");
    return JSON.parse(readFileSync(file, "utf8"));
  } finally {
    probe.remove();
  }
}

// A signed ZIP must be able to run from Versions and find the next release.
// Check the actual desktop binary, before opening any signing key.
export function checkUpdateChannel(
  exe,
  build,
  { feed, key } = releaseChannel(),
) {
  const report = readBuild(exe);
  assert.deepEqual(
    report.build,
    build,
    "Desktop and SelectaTool builds differ",
  );
  assert.equal(
    report.kind,
    "release",
    "This is a testing build. Build releases with stable.ps1 -Action Build",
  );
  assert(report.channel, "This app was built for manual updates only");
  assert.equal(report.channel.feed, new URL(feed).href, "Wrong update feed");
  assert.equal(report.channel.key, key, "Wrong public update key");
}
