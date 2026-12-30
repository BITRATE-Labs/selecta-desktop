import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { libraryReport } from "../src/library-report.ts";
import { emptyHealth } from "../src/library-health.ts";

const cli = fileURLToPath(
  new URL("../Scripts/library-coverage.mjs", import.meta.url),
);
function run(input) {
  const result = spawnSync(process.execPath, [cli], {
    input,
    encoding: "utf8",
  });
  assert.doesNotMatch(
    result.stdout + result.stderr,
    /private_test|guest:|title_text/,
  );
  return result;
}
function report(input) {
  const { status, stdout, stderr } = run(input);
  assert.equal(status, 0, stderr);
  return JSON.parse(stdout);
}
const event = (second, patch = {}, id = "private_test_abcd") => ({
  timestamp: new Date(1700000000000 + second * 1000).toISOString(),
  event: "library_quality",
  distinct_id: "guest:" + id,
  properties: {
    schema: 1,
    platform: "windows",
    surface: "desk",
    version: "1.0.0",
    ...libraryReport(
      {
        ...emptyHealth(),
        tracks: 10,
        artist_repeated_before: 2,
        artist_repeated_after: 1,
      },
      { files: 10, checked: 10, embedded: 6, matched: 2, unreadable: 1 },
      4,
    ),
    ...patch,
  },
});
test("the latest report per ID wins regardless of order, progress and ties", () => {
  const partial = {
    artwork_checked: 4,
    artwork_matched: 1,
    artwork_found: 2,
    artwork_failed: 0,
  };
  const rows = [
    event(4, { extra: "title_text" }),
    event(4, partial),
    event(2, partial),
    event(8, partial, "private_test_efgh"),
    event(7, {}, "private_test_efgh"),
  ];
  const result = report(rows.map((v) => JSON.stringify(v)).join("\r\n"));
  assert.equal(result.invalid_reports, 0);
  assert.equal(result.summaries.length, 1);
  const s = result.summaries[0];
  assert.equal(s.reporting_ids, 2);
  assert.equal(s.tracks, 20);
  assert.equal(s.completed_scans, 1);
  assert.equal(s.ids_with_repeated_artists, 2);
  assert.equal(s.artwork_pending, 6);
  assert.equal(s.artwork_absent, 2);
  assert.equal(s.artwork_coverage_pct, 78.57);
  assert.equal(s.artist_repeated_before_pct, 20);
  assert.equal(s.artist_repeated_after_pct, 10);
  assert.deepEqual(result, report(JSON.stringify({ results: rows.reverse() })));
});
test("versions, platforms and rule generations stay separate and no checks is not zero coverage", () => {
  const rows = [
    event(4),
    event(4, { version: "1.0.1-pre.1" }),
    event(4, { rules_version: 6 }),
    event(4, {
      platform: "web",
      artwork_checked: 0,
      artwork_found: 0,
      artwork_matched: 0,
      artwork_failed: 0,
    }),
  ];
  const { summaries } = report(JSON.stringify(rows));
  assert.equal(summaries.length, 4);
  assert.equal(
    summaries.find((s) => s.platform === "web").artwork_coverage_pct,
    null,
  );
  assert.ok(summaries.every((s) => s.reporting_ids === 1));
});
test("invalid fields and unrelated events cannot leak into output or inflate counts", () => {
  const rows = [
    event(2, { version: "title_text" }),
    event(2, { tracks: -1 }),
    event(2, { artwork_found: 10 }),
    { ...event(3), timestamp: null },
    { ...event(3), event: "other" },
  ];
  assert.deepEqual(report(JSON.stringify(rows)), {
    invalid_reports: 4,
    summaries: [],
  });
  const bad = run('{"title_text":private_test}');
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /Could not read/);
});
