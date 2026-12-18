import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A signed ZIP must be able to run from Versions and find the next release.
// Check the actual desktop binary, before opening any signing key.
export function checkUpdateChannel(exe, build, feed, key) {
  assert(
    feed && key,
    "Set SELECTA_DESKTOP_UPDATE_FEED and SELECTA_DESKTOP_UPDATE_KEY for a release",
  );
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
    const report = JSON.parse(readFileSync(file, "utf8"));
    assert.deepEqual(
      report.build,
      build,
      "Desktop and SelectaTool builds differ",
    );
    assert(report.channel, "This app was built for manual updates only");
    assert.equal(report.channel.feed, new URL(feed).href, "Wrong update feed");
    assert.equal(report.channel.key, key, "Wrong public update key");
  } finally {
    probe.remove();
  }
}
