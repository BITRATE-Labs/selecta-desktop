// Compare the installed CLI to the independent 20-minute WAV verifier. The
// verifier rebuilds every sample from the crate, never from the CLI report.
import { buildRoot } from "../Scripts/release-path.mjs";
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";

const name = process.argv[2];
assert(/^[A-Za-z0-9_-]+$/.test(name) && name);
const source = path.resolve("work", name);
const read = (p) =>
  JSON.parse(fs.readFileSync(p, "utf8").replace(/^\uFEFF/, ""));
const reopened = read(path.join(source, "reopened.json"));
assert.equal(reopened.case, "Shared");
assert(reopened.saved && reopened.restored);
const tool = path.join(source, "Selecta", "SelectaTool.exe");
const hash = (f) =>
  crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
const toolHash = hash(tool);
const root = path.resolve(buildRoot + "/Evidence");
assert.equal(
  toolHash,
  read(path.join(root, "LocalTool", "checks.json")).tool_sha256,
);
const mix = read(
  path.join(root, "Desktop20", "Shared", "friend", "rotation.json"),
);
const run = (...args) =>
  JSON.parse(
    execFileSync(tool, args, {
      windowsHide: true,
      timeout: 120000,
      maxBuffer: 32 * 1024 * 1024,
      encoding: "utf8",
    }),
  );
const all = run("history").takes;
const full = all.find(
  (t) => t.info.actor === "dj-2" && t.info.frames === mix.frames,
);
assert(full);
assert(all.some((t) => t.take === reopened.retry && t.info.actor === "solo"));
assert.equal(full.review.favorite, reopened.expected);
const data = run("overlaps", full.take);
assert.equal(data.info.frames, mix.frames);
assert.equal(data.info.actor, "dj-2");
assert.equal(data.entries.length, 36);
assert.equal(data.review.favorite, reopened.expected);
const sample = run("inspect", full.take, String(reopened.expected));
// The mixer stores gain as f32. Compare the exact representable value.
assert.equal(sample.inspection.sound.decks[1].fader, Math.fround(0.6));
assert(sample.inspection.row.levels.b > 0);
const moves = run("moves", full.take).moves;
const actualPlays = moves.filter((m) => m.control === "play");
assert.equal(actualPlays.length, 24);
for (const hit of mix.attacks) {
  assert(
    actualPlays.some(
      (p) =>
        p.at === hit.frame &&
        p.deck === hit.side + 1 &&
        p.id === hit.edit &&
        p.who === hit.owner,
    ),
  );
}
const expected = [];
for (let i = 0; i < 4; i++) {
  const items = data.entries.filter((e) => e.deck === i + 1);
  assert.equal(items.length, mix.entries[i]);
  assert.equal(
    items.reduce((n, d) => n + d.end - d.start, 0),
    mix.air[i],
  );
  for (const a of items) {
    for (const b of data.entries.filter((e) => e.deck > a.deck)) {
      const start = Math.max(a.start, b.start);
      const end = Math.min(a.end, b.end);
      if (start < end) expected.push([start, end, a.deck, b.deck, a.id, b.id]);
    }
  }
}
const order = (a, b) => a[0] - b[0] || a[2] - b[2] || a[3] - b[3];
const pairs = data.doubles
  .map((d) => [d.start, d.end, ...d.decks, ...d.ids])
  .sort(order);
assert.deepEqual(pairs, expected.sort(order));
const heard = [0, 0, 0, 0];
for (const pair of data.doubles) {
  assert.equal(pair.sections.length, 1);
  const seg = pair.sections[0];
  assert.equal(seg.start, pair.start);
  assert.equal(seg.end, pair.end);
  for (const [n, side] of pair.decks.entries()) {
    const hit = mix.attacks.findLast(
      (t) => t.side + 1 === side && t.frame <= pair.start,
    );
    assert(hit && hit.edit === pair.ids[n]);
    const p = seg.sources[n];
    assert.equal(p.from.frame, hit.cue + pair.start - hit.frame);
    assert.equal(p.until.frame, hit.cue + pair.end - hit.frame);
    const beat = Math.floor(((p.from.frame + 0.500001) * 174) / (48000 * 60));
    assert.equal(p.from.bar, 1 + Math.floor(beat / 4));
    assert.equal(p.from.beat, 1 + (beat % 4));
    heard[side - 1]++;
  }
}
assert(heard.every((n) => n > 0));
const summary = {
  frames: mix.frames,
  tool_sha256: toolHash,
  deckEntries: mix.entries,
  plays: actualPlays.length,
  pairIntervals: pairs.length,
  sourcePositions: pairs.length * 2,
  reviewAt: data.review.favorite,
  airFrames: mix.air,
  ok: true,
};
const save = (file, value) =>
  fs.writeFileSync(
    path.join(root, "LocalTool", file),
    JSON.stringify(value, null, 2),
  );
save("shared-query.json", data);
save("shared-positions.json", summary);
console.log("PASS 20-minute local query", summary);
