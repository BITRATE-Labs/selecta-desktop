import test from "node:test";
import assert from "node:assert/strict";
import { cleanupMetadata } from "../src/metadata-cleanup.ts";

function check(song, expected) {
  const before = globalThis.structuredClone(song);
  const { reasons, ...changes } = cleanupMetadata(Object.freeze(song));
  assert.deepEqual(changes, expected);
  assert.equal(reasons.length > 0, Object.keys(expected).length > 0);
  assert.ok(reasons.every((reason) => reason.trim().length > 0));
  assert.deepEqual(song, before);
  assert.deepEqual(cleanupMetadata({ ...song, ...changes }), { reasons: [] });
}

for (const [artist, title, expected] of [
  [
    "Sub Focus",
    "SUB FOCUS - Solar System (Original Mix)",
    "Solar System (Original Mix)",
  ],
  [
    "Chase & Status",
    "Chase & Status - Baddadan (feat. Flowdan)",
    "Baddadan (feat. Flowdan)",
  ],
  ["AC/DC", "AC/DC - Thunderstruck [VIP]", "Thunderstruck [VIP]"],
  ["A+B (UK)", "A+B (UK) - X - Extended Mix", "X - Extended Mix"],
  ["MØ", "MØ – Who's That Girl? (Live)", "Who's That Girl? (Live)"],
  ["Café", "Cafe\u0301 - 夜 (Bootleg)", "夜 (Bootleg)"],
  [
    "Document One",
    "Document One - Document One - Cheap Shot (VIP)",
    "Cheap Shot (VIP)",
  ],
  ["Noisia", "Noisia - 1.618", "1.618"],
]) {
  test("strip a repeated credit and retain the full title " + title, () =>
    check({ artist, title }, { title: expected }),
  );
}

test("trim field boundaries without rewriting deliberate casing or spacing", () =>
  check(
    { artist: "  i_o ", title: " i_o -  LOW  END (Mix 2)  " },
    { artist: "i_o", title: "LOW  END (Mix 2)" },
  ));

for (const [path, artist, title, expected] of [
  [
    "C:\\Music\\Folder - Date\\Metrik - Gravity (VIP).FLAC",
    "",
    "",
    { artist: "Metrik", title: "Gravity (VIP)" },
  ],
  [
    "/music/S.P.Y - By Your Side.mp3",
    "",
    "S.P.Y - By Your Side",
    { artist: "S.P.Y", title: "By Your Side" },
  ],
  ["/music/Grafix - Alone.aiff", "", "Alone", { artist: "Grafix" }],
  ["/music/ABBA - SOS.wav", "Abba", "", { title: "SOS" }],
  [
    "/music/Alix Perez - SWRV.m4a",
    "",
    "Alix Perez - SWRV.m4a",
    { artist: "Alix Perez", title: "SWRV" },
  ],
]) {
  test("offer only corroborated filename fields " + path, () =>
    check({ artist, title, path, tagged: true }, expected),
  );
}

for (const [artist, title, path] of [
  ["Camo", "Camo & Krooked - Ember"],
  ["Camo & Krooked", "Camo - Ember"],
  ["A.B", "AXB - Never"],
  ["Noisia", "Noisia-Running Blind"],
  ["AC/DC", "AC-DC - Thunderstruck"],
  ["Dimension", "Dimension - Extended Mix"],
  ["Dimension", "Dimension - (VIP)"],
  ["Dimension", "Dimension - Sub Focus Remix"],
  ["Dimension", "Dimension - [UKF]"],
  ["Dimension", "Dimension - feat. Unknown"],
  ["Dimension", "Dimension - Radio Edit"],
  ["Dimension", "Dimension - 2025 Remaster"],
  ["Dimension", "Dimension - Original Mix (Extended)"],
  ["Metrik", "Metrik - Gravity\u200b"],
  ["Unknown Artist", "Unknown Artist - Untitled"],
  ["", "Rave - Part 2"],
  ["", "Bass - 2025", "/music/Bass - 2025.mp3"],
  ["", "", "/music/01 - Back Again.mp3"],
  ["", "", "/music/12345678 - Bass.mp3"],
  ["", "", "/music/01. Grafix - Acid.mp3"],
  ["", "", "/music/[123456] Metrik - Gravity.mp3"],
  ["", "", "/music/Artist - Title - VIP.mp3"],
  ["", "", "/music/Over Me - Extended Mix.flac"],
  ["", "", "/music/DJ Set - Part 1.wav"],
  ["", "", "/music/Track 04 - Untitled.wav"],
  ["", "", "https://example.test/private/Artist - Title.mp3"],
  ["", "", "/music/artist - title.exe"],
  ["", "", "/music/LABEL001 - Tune.mp3"],
  ["", "", "/music/[RAM Records] - Tune.mp3"],
  ["", "", "/music/Disc 2 - Track 03.wav"],
  ["", "", "/music/Various Artists - Nobody.wav"],
  ["", "Gravity (Remix)", "/music/Metrik - Gravity.mp3"],
  ["Other", "", "/music/Metrik - Gravity.mp3"],
  ["", "Unrelated", "/music/Artist - Title.mp3"],
  ["", "", "/music/DJ - \u202ePM.wav"],
  ["", "", "/music/Artist - \nTitle.wav"],
]) {
  test("abstain on uncertain metadata " + JSON.stringify(path || title), () =>
    check({ artist, title, path }, {}),
  );
}

test("trim a dangling separator without dropping the title", () =>
  check({ artist: "Dream", title: "Dream - " }, { title: "Dream -" }));

test("remote titles are outside the local library", () =>
  check({ artist: "A", title: "A - B", remote: true }, {}));

test("a joint credit keeps its remix when the filename has an em dash or an unknown artist tag", () => {
  const raw = "Artist One, Artist Two — Example (Third Remix)";
  check(
    { artist: "Unknown Artist", title: raw, path: "test/" + raw + ".wav" },
    { artist: "Artist One, Artist Two", title: "Example (Third Remix)" },
  );
});
