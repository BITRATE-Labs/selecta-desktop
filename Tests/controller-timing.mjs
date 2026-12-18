// Check the release test's observations independently of its summary. Neither
// test has access to a MIDI driver, physical switch, device buffer or DAC.
import assert from "node:assert/strict";
import fs from "node:fs";
import { pathToFileURL } from "node:url";

export function checkPress(report) {
  assert.equal(report.hardware, false);
  assert.equal(report.simulated, true);
  assert.equal(report.contactToHeadphonesMs, null);
  assert.equal(report.masterPeak, 0, "Private cue reached master");
  assert.equal(report.rate, 48000);
  assert.equal(report.framesPerBlock, 240);
  assert.equal(report.decks.length, 4);
  const all = [];
  const decks = report.decks.map((row, i) => {
    assert.equal(row.deck, i + 1);
    assert.equal(row.warmups, 5);
    assert.equal(row.hits.length, 100);
    const expected = [(0.7 * (i + 1)) / 8, -0.7 / 16];
    const times = row.hits
      .map((hit, j) => {
        const { press, controlMs, renderMs, attack } = hit;
        assert.equal(press, j + 1);
        assert(
          Number.isFinite(renderMs) && controlMs > 0 && controlMs <= renderMs,
        );
        assert.equal(attack.length, 2);
        for (const [channel, sample] of attack.entries()) {
          assert(
            Math.abs(sample - expected[channel]) < 1e-6,
            "First sample missing or wrong edit",
          );
        }
        all.push({ deck: i + 1, press, controlMs, renderMs });
        return renderMs;
      })
      .sort((a, b) => a - b);
    const within20 = times.filter((t) => t <= 20).length;
    assert.equal(row.within20, within20);
    assert.equal(row.p95Ms, times[94]);
    assert.equal(row.worstMs, times[99]);
    return { deck: i + 1, within20, p95Ms: times[94], worstMs: times[99] };
  });
  all.sort((a, b) => a.renderMs - b.renderMs);
  return {
    simulated: true,
    hardware: false,
    contactToHeadphonesMs: null,
    count: all.length,
    within20: all.filter((h) => h.renderMs <= 20).length,
    p95Ms: all[379].renderMs,
    slowest: all.at(-1),
    masterPeak: report.masterPeak,
    decks,
  };
}

export function checkPacing(report) {
  assert.equal(report.simulated, true);
  assert.equal(report.deviceLatency, null);
  assert.deepEqual(
    report.rows.map((r) => [r.blockFrames, r.decks, r.parts]),
    [
      [240, 4, false],
      [240, 2, true],
      [240, 4, true],
      [480, 4, true],
    ],
  );
  let count = 0,
    overRender = 0,
    overWall = 0;
  assert(report.rows.every((r) => r.rate === 48000 && r.frames === 576000));
  const extra = report.extra ?? [];
  if (report.extra) {
    assert.deepEqual(
      extra.map((r) => [r.rate, r.blockFrames]),
      [
        [44100, 128],
        [44100, 256],
        [48000, 128],
        [96000, 512],
      ],
    );
    assert(extra.every((r) => r.decks === 4 && r.parts));
  }
  const trials = report.rows.concat(extra);
  for (const row of trials) {
    assert.equal(row.buffers, Math.floor((12 * row.rate) / row.blockFrames));
    assert.equal(
      row.frames,
      Math.floor((row.blockFrames * row.buffers * 48000) / row.rate),
    );
    assert(Math.abs(row.budgetMs - (1000 * row.blockFrames) / row.rate) < 1e-6);
    assert.equal(typeof row.mmcss, "boolean");
    assert(row.peak > 0 && row.peak <= 1);
    for (const stats of [row.render, row.wakeDelay, row.wall]) {
      const { firstMs, medianMs, p95Ms, p99Ms, maxMs, overBudget } = stats;
      assert(firstMs >= 0 && firstMs <= maxMs && Number.isFinite(maxMs));
      assert(
        0 <= medianMs && medianMs <= p95Ms && p95Ms <= p99Ms && p99Ms <= maxMs,
      );
      assert(
        Number.isInteger(overBudget) &&
          overBudget >= 0 &&
          overBudget <= row.buffers,
      );
      assert.equal(maxMs > row.budgetMs, overBudget > 0);
    }
    assert(
      row.wall.overBudget >=
        Math.max(row.render.overBudget, row.wakeDelay.overBudget),
    );
    count += row.buffers;
    overRender += row.render.overBudget;
    overWall += row.wall.overBudget;
  }
  assert.equal(count, 8400 + extra.reduce((n, r) => n + r.buffers, 0));
  return {
    simulated: true,
    deviceLatency: null,
    callbacks: count,
    overRender,
    overWall,
    allMmcss: trials.every((row) => row.mmcss),
    ...(report.extra ? { extra } : {}),
    fourDeck5Ms: report.rows[2],
    fourDeck10Ms: report.rows[3],
  };
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
  const presses = checkPress(read(process.argv[2])),
    pacing = checkPacing(read(process.argv[3]));
  console.log(JSON.stringify({ presses, pacing }, null, 2));
}
