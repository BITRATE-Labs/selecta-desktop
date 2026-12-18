// Read only from the local test's pipe. Emit counts, never titles or paths.
import { nativeRows } from "../src/catalog-rows.ts";
import {
  info,
  attachBeatport,
  isReady,
  needsReview,
} from "../src/beatport-data.ts";
import { localOptions } from "../src/beatport-matches.ts";
import { readFileSync } from "node:fs";

function measure(index) {
  const {
    songs,
    beatport: { byId },
  } = attachBeatport({ songs: nativeRows(index.items) });
  const candidates = localOptions(songs);
  const report = {
    catalog: byId.size,
    missing: 0,
    options: 0,
    one: 0,
    several: 0,
    differentNumber: 0,
    occurrences: 0,
    playlists: 0,
    isrc: 0,
    sameDetails: 0,
    sameNumber: 0,
  };
  const found = new Set();
  for (const [number, track] of byId) {
    if (isReady(track) || needsReview(track)) continue;
    report.missing++;
    const files = candidates(info(track));
    if (!files.length) continue;
    report.options++;
    found.add(number);
    if (files.length === 1) report.one++;
    else report.several++;
    if (files.some((r) => r.other)) report.differentNumber++;
    if (files.some((r) => r.reason === "Recording code")) report.isrc++;
    if (files.some((r) => r.reason === "Track details")) report.sameDetails++;
    if (files.some((r) => r.reason === "Catalog number")) report.sameNumber++;
  }
  for (const list of index.lists) {
    const n = list.ids.filter((key) =>
      found.has(index.items[key]?.fields.BeatportID),
    ).length;
    if (n) report.playlists++;
    report.occurrences += n;
  }
  return report;
}
try {
  process.stdout.write(
    JSON.stringify(measure(JSON.parse(readFileSync(0, "utf8")))),
  );
} catch {
  // A failed parse can include input text. Do not put that in a build log.
  process.exitCode = 1;
}
