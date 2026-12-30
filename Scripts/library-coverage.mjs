// Summarise a private event export. Read only local stdin, emit fixed counters.
import { readFileSync } from "node:fs";
import { libraryFields, validLibraryReport } from "../src/library-report.ts";

function parse(input) {
  if (!input.trim()) return [];
  try {
    const data = JSON.parse(input);
    if (Array.isArray(data)) return data;
    return Array.isArray(data?.results) ? data.results : [data];
  } catch {
    return input
      .split(/\r?\n/)
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line));
  }
}

function sample(row) {
  if (row?.event !== "library_quality") return;
  const id = row.distinct_id;
  const p = row.properties;
  if (
    !p ||
    p.schema !== 1 ||
    p.surface !== "desk" ||
    !["windows", "web"].includes(p.platform) ||
    typeof p.version !== "string" ||
    !/^\d{1,5}\.\d{1,5}\.\d{1,5}(?:-(?:pre|rc|beta|dev)(?:\.\d{1,6})?)?$/.test(
      p.version,
    ) ||
    typeof id !== "string" ||
    !/^(guest|account):[a-zA-Z0-9_-]{16,150}$/.test(id) ||
    typeof row.timestamp !== "string"
  )
    return;
  const at = Date.parse(row.timestamp);
  if (!Number.isFinite(at)) return;
  const counts = Object.fromEntries(libraryFields.map((key) => [key, p[key]]));
  if (!validLibraryReport(counts)) return;
  const group = {
    platform: p.platform,
    version: p.version,
    rules_version: counts.rules_version,
  };
  return { group, id, at, counts };
}

const percent = (n, total) =>
  total ? Math.round((10000 * n) / total) / 100 : null;
function aggregate(records) {
  const groups = new Map();
  let invalid = 0;
  for (const row of records) {
    if (row?.event !== "library_quality") continue;
    const entry = sample(row);
    if (!entry) {
      invalid++;
      continue;
    }
    const key = JSON.stringify(entry.group);
    if (!groups.has(key)) groups.set(key, new Map());
    const latest = groups.get(key);
    const old = latest.get(entry.id);
    if (
      !old ||
      entry.at > old.at ||
      (entry.at === old.at &&
        entry.counts.artwork_checked > old.counts.artwork_checked)
    )
      latest.set(entry.id, entry);
  }
  const summaries = [];
  for (const key of [...groups.keys()].sort()) {
    const latest = groups.get(key);
    const totals = {};
    let complete = 0,
      missing = 0,
      repeated = 0;
    for (const { counts } of latest.values()) {
      for (const field of libraryFields)
        if (field !== "rules_version")
          totals[field] = (totals[field] ?? 0) + counts[field];
      if (counts.artwork_checked === counts.artwork_files) complete++;
      if (counts.artist_missing_after > 0) missing++;
      if (counts.artist_repeated_after > 0) repeated++;
    }
    const found = totals.artwork_found + totals.artwork_matched;
    summaries.push({
      ...JSON.parse(key),
      reporting_ids: latest.size,
      completed_scans: complete,
      ids_with_missing_artists: missing,
      ids_with_repeated_artists: repeated,
      ...totals,
      artwork_pending: totals.artwork_files - totals.artwork_checked,
      artwork_absent: totals.artwork_checked - found - totals.artwork_failed,
      artwork_coverage_pct: percent(found, totals.artwork_checked),
      artist_missing_before_pct: percent(
        totals.artist_missing_before,
        totals.tracks,
      ),
      artist_missing_after_pct: percent(
        totals.artist_missing_after,
        totals.tracks,
      ),
      artist_repeated_before_pct: percent(
        totals.artist_repeated_before,
        totals.tracks,
      ),
      artist_repeated_after_pct: percent(
        totals.artist_repeated_after,
        totals.tracks,
      ),
    });
  }
  return { invalid_reports: invalid, summaries };
}

if (process.argv.includes("--help")) {
  console.log(
    "node Scripts/library-coverage.mjs < events.json\nReads JSON or NDJSON from stdin. Includes the latest library_quality report per ID, platform, app version and rules version.",
  );
} else {
  try {
    console.log(
      JSON.stringify(
        aggregate(parse(readFileSync(0, "utf8").replace(/^\uFEFF/, ""))),
        null,
        2,
      ),
    );
  } catch {
    // JSON.parse errors can contain the event itself.
    console.error(
      "Could not read the export. Supply JSON or one JSON event per line.",
    );
    process.exitCode = 1;
  }
}
