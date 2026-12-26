import assert from "node:assert/strict";
import test from "node:test";
import { cleanupMetadata } from "../src/metadata-cleanup.ts";
import { suggestStyles } from "../src/track-styles.ts";
import { trackEnergy } from "../src/track-energy.ts";

// Independent fixtures. Keep expected outcomes about the music and the
// original credits, without encoding classifier thresholds or parsing rules.
function track(fields = {}) {
  return Object.freeze({
    id: "test",
    title: "Night Loop",
    artist: "North Shore",
    key: "5A",
    marks: Object.freeze({ bpm: 174, grid: 0, cue: 0, drop: 0 }),
    tagged: true,
    path: "C:\\DJ\\Liquid\\01 - unrelated copy.flac",
    ...fields,
  });
}

test("holdout: legitimate titles and collaborators survive misleading filenames", () => {
  for (const [artist, title] of [
    ["North", "North Shore - Morning (Original Mix)"],
    ["North Shore", "North Shore & Echo - Morning (Original Mix)"],
    ["A+B", "AAAB - Catch Me [Club Edit]"],
    ["T. Rex", "T Rex - Drive (Radio Cut)"],
    ["Echo", "Echo Echo (feat. Echo)"],
    ["DJ 01", "01 - 02 (III)"],
    ["字幕", "字幕付き - 朝 (Live)"],
    ["AC/DC", "Back In Black (AC/DC Tribute Bootleg)"],
    ["Y", "Why - Y - Why"],
    ["Ocean", "Ocean's Eleven (12-inch)"],
  ]) {
    const result = cleanupMetadata(track({ artist, title }));
    assert.equal(result.title, undefined, title);
    assert.equal(result.artist, undefined, artist);
  }
});

test("holdout: version and episode filenames alone do not establish an artist", () => {
  for (const path of [
    "Sunrise - Remastered 2024.mp3",
    "North - (2023 Remaster).wav",
    "North - (Live).mp3",
    "The Mix - Episode 010.wav",
  ]) {
    const proposal = cleanupMetadata(track({ artist: "", title: "", path }));
    assert.equal(proposal.artist, undefined, path);
    assert.equal(proposal.title, undefined, path);
  }
});

test("holdout: removing a redundant credit preserves every version and guest", () => {
  for (const [artist, title] of [
    ["North Shore", "Night Loop (feat. Ria) [M. Fox VIP]"],
    ["K.O.", "Second Wind (Extended Mix)"],
    ["Montréal", "À minuit (Édition 2026)"],
  ]) {
    const song = track({ artist, title: artist + " - " + title });
    const proposal = cleanupMetadata(song);
    assert.equal(proposal.title, title);
    assert.equal(proposal.artist, undefined);
    assert.ok(proposal.reasons.some((reason) => reason.trim()));
    const secondPass = cleanupMetadata(
      track({ artist, title: proposal.title }),
    );
    assert.equal(secondPass.title, undefined);
    assert.equal(secondPass.artist, undefined);
  }
});

test("holdout: style clues in titles, paths, labels and free text cannot become tags", () => {
  for (const meta of [
    undefined,
    { Genre: "Drum & Bass", Label: "Liquid", Remixer: "Jump Up" },
    { Genre: "House", Grouping: "Dancefloor" },
    { Genre: "DnB", Comments: "Not neurofunk, try it after the liquid set." },
    { Genre: "DnB", Grouping: "Jump Up finalists 2026" },
    { Genre: "DnB", Comments: "style: no neurofunk" },
    { Genre: "DnB", Tags: "Liquidation; NotJumpUp; Neurofunkish" },
    { Genre: "DnB", Style: "Not Liquid" },
  ]) {
    const song = track({
      title: "Liquid (Jump Up Remix)",
      artist: "Neurofunk",
      meta,
    });
    assert.deepEqual(suggestStyles(song), [], JSON.stringify(meta));
  }
});

test("holdout: metadata can add a missing style just once without changing custom tags", () => {
  const meta = Object.freeze({
    Genre: "DnB; Liquid; My peak-time crate",
    Style: "Liquid",
    Grouping: "Neurofunk",
    Tags: "NEUROFUNK",
  });
  assert.deepEqual(suggestStyles(track({ meta })), ["Neurofunk"]);
  assert.deepEqual(
    suggestStyles(
      track({ meta: { ...meta, Genre: meta.Genre + "; Neurofunk" } }),
    ),
    [],
  );
  const source = {
    fields: { Genre: "Drum & Bass", Style: "Jump Up" },
    cues: [],
    tempos: [],
    markers: [],
    issue: "",
  };
  assert.deepEqual(suggestStyles(track({ source })), ["Jump Up"]);
});

test("holdout: absent, silent or truncated waveforms cannot be scored by tempo or track name", () => {
  const song = track({
    title: "Maximum Energy VIP",
    meta: { Genre: "Neurofunk" },
  });
  for (const bins of [
    undefined,
    new Uint8Array(),
    new Uint8Array(8192),
    new Uint8Array(4095).fill(192),
  ]) {
    assert.equal(trackEnergy(song, bins), undefined);
  }
});

test("holdout: peaks and band samples must describe the same audio bins", () => {
  const bytes = new Uint8Array(8192);
  for (let i = 0; i < bytes.length; i += 8) {
    bytes.set([224, 0, 0, 0, 0, 120, 108, 75], i);
  }
  assert.equal(trackEnergy(track(), bytes), undefined);
  const partial = waveform(true, 1);
  partial.fill(0, 4 * 120);
  assert.equal(trackEnergy(track(), partial), undefined);
});

// Both clips have the same transient peaks. One sustains bass and mids
// between kicks while the other has isolated hits over a quiet bed.
function waveform(sustained, gain) {
  const bins = new Uint8Array(2048 * 4);
  for (let i = 0; i < 2048; i++) {
    const kick = i % 16 === 0;
    const values = kick
      ? [0.95, 0.4, 0.2, 0.08]
      : sustained
        ? [0.8, 0.27, 0.18, 0.1]
        : [0.05, 0.008, 0.01, 0.002];
    bins.set(
      values.map((a) => Math.round(255 * Math.sqrt(a * gain))),
      i * 4,
    );
  }
  return bins;
}

test("holdout: sustained activity outranks sparse hits even with a quieter master", () => {
  const song = track();
  const dense = waveform(true, 0.5);
  const original = dense.slice();
  const full = trackEnergy(song, dense);
  const sparse = trackEnergy(song, waveform(false, 1));
  for (const result of [full, sparse]) {
    assert.ok(
      Number.isInteger(result?.level) && result.level >= 1 && result.level <= 5,
    );
    assert.ok(result.reason.trim());
  }
  assert.ok(full.level > sparse.level);
  assert.deepEqual(dense, original);
  assert.deepEqual(
    trackEnergy(
      track({ title: "Ambient sleep loop", artist: "Slow Piano" }),
      dense,
    ),
    full,
  );
});
