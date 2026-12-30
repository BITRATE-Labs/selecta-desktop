import test from "node:test";
import assert from "node:assert/strict";
import {
  buildKnownArtists,
  cleanupMetadata,
  fromFilename,
} from "../src/metadata-cleanup.ts";

function check(song, expected, known, safe) {
  const before = globalThis.structuredClone(song);
  const { reasons, displaySafe, ...changes } = cleanupMetadata(
    Object.freeze(song),
    known,
  );
  assert.deepEqual(changes, expected);
  if (safe !== undefined) assert.equal(!!displaySafe, safe);
  if (displaySafe) assert.ok(Object.keys(expected).length);
  assert.equal(reasons.length > 0, Object.keys(expected).length > 0);
  assert.ok(reasons.every((reason) => reason.trim().length > 0));
  assert.deepEqual(song, before);
  assert.deepEqual(cleanupMetadata({ ...song, ...changes }, known), {
    reasons: [],
  });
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

test("suggest both fields when an imported number and artist repeat in the title", () => {
  const song = {
    artist: "012. Example Artist",
    title: "012. Example Artist - Example Title (Original Mix)",
  };
  check(song, {
    artist: "Example Artist",
    title: "Example Title (Original Mix)",
  });
  assert.match(cleanupMetadata(song).reasons.join(" "), /track number/i);
});

test("recognize numbered credits without losing the spelling, guests or mix", () => {
  check(
    {
      artist: "03. Café + 夜",
      title:
        "03. CAFE\u0301 + 夜\u00a0–\u00a0Café + 夜 - 2.5 (feat. Guest) [Echo Remix]",
    },
    { artist: "Café + 夜", title: "2.5 (feat. Guest) [Echo Remix]" },
  );
  check(
    { artist: "Example Artist", title: "12 - Example Artist - 2025" },
    { title: "2025" },
  );
  check(
    { artist: "012. Example Artist", title: "Example Artist - 4. Movement" },
    { artist: "Example Artist", title: "4. Movement" },
  );
});

test("recover a numbered local import only when a field matches the filename", () => {
  const artist = "Example Artist";
  const title = "Example Title (Guest Remix)";
  for (const number of ["012. ", "02 - ", "3) "]) {
    const stem = number + artist + " - " + title;
    const path = "test/" + stem + ".flac";
    check({ path, artist: "", title: stem }, { artist, title });
    check({ path, artist, title: stem + ".flac" }, { title });
    check(
      { path, artist: "Unknown Artist", title: stem + ".flac" },
      { artist, title },
    );
    check({ path, artist, title: "" }, { title });
    check({ path, artist: number + artist, title }, { artist });
    check({ path, artist: "", title: "" }, {});
    check({ path, artist: "Other", title: "" }, {});
    check({ path, artist: "", title: "Another title" }, {});
    assert.equal(fromFilename(path, "", stem), undefined);
  }
});

test("accept duplicate filename credits only when the remaining split is clear", () => {
  for (const [title, expected] of [
    [
      "012. Example - Example - Music (Guest Remix)",
      { artist: "Example", title: "Music (Guest Remix)" },
    ],
    [
      "012. Example - 012. Example - Music",
      { artist: "Example", title: "Music" },
    ],
    ["012. Example - 013. Example - Music", {}],
    ["012. Example - Other - Music", {}],
    ["012. Example - Example - Guest Remix", {}],
  ])
    check({ artist: "", title, path: "test/" + title + ".wav" }, expected);
});

test("leave real numbers and uncertain or conflicting credits intact", () => {
  for (const artist of [
    "12",
    "12 Strings",
    "12.5",
    "2025. Example",
    "2-Phase",
  ]) {
    check(
      { artist, title: artist + " - 04. Example" },
      { title: "04. Example" },
    );
    check(
      { artist, title: "12 - 2025" },
      artist === "12" ? { title: "2025" } : {},
    );
  }
  const artist = "012. Example Artist";
  for (const title of [
    "Example Title",
    "013. Example Artist - Example Title",
    "012. Example Artist & Guest - Example Title",
    "012. Example Artist - Guest Remix",
    "012. Example Artist - (Original Mix)",
    "012. Example Artist - \u202eExample",
  ])
    check({ artist, title }, {});
  check({ artist, title: artist + " - Example Title", remote: true }, {});
  const file = artist + " - Guest Remix.mp3";
  check({ artist, title: file, path: "test/" + file }, {});
  check({ artist: "012. 01) Example", title: "012. 01) Example - Music" }, {});
  check(
    { artist, title: "", path: "test/013. Example Artist - Music.mp3" },
    {},
  );
});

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

const line = "North Line";
const mix = "Signal (Pulse RMX, 32, 44.1, V2)";
const trusted = { id: "local-a", artist: line, title: "Other Example" };
const scan = buildKnownArtists([trusted]);
const local = (title, artist = "") => ({ id: "local-b", title, artist });

test("preserve every version detail at one-sided and tilde boundaries", () => {
  for (const boundary of [
    "- ",
    " -",
    " ~ ",
    "\u2013 ",
    " \u2014",
    "\u00a0- ",
  ]) {
    const stem = line + boundary + mix;
    const file = stem + ".wav";
    const source = { ...local(file), path: "test/" + file };
    check(source, { artist: line, title: mix }, undefined, false);
    check(source, { artist: line, title: mix }, scan, true);
    check(local(stem, line), { title: mix }, undefined, true);
    check({ ...source, title: mix }, { artist: line }, undefined, true);
    check(
      { ...source, artist: line, title: "" },
      { title: mix },
      undefined,
      true,
    );
    if (boundary !== "\u00a0- ")
      assert.equal(fromFilename(file, "", ""), undefined);
  }
  check(
    local(line + "- " + mix + ".wav"),
    { artist: line, title: mix },
    undefined,
    false,
  );
});

test("store and catalog prefixes need evidence and cannot override conflicts", () => {
  for (const prefix of [
    "03_",
    "[03] ",
    "1234567_",
    "1234567-",
    "1234567 - ",
    "[1234567] ",
    "[EX-012] ",
    "[EX012] - ",
    "EX012 - ",
  ]) {
    const stem = prefix + line + " ~ " + mix;
    const path = "test/" + stem + ".flac";
    check({ ...local(stem), path }, { artist: line, title: mix }, scan, true);
    check({ ...local(stem, line), path }, { title: mix }, undefined, true);
    check({ ...local(""), path }, {}, undefined, false);
    assert.equal(fromFilename(path, "", stem), undefined);
  }
  const raw = "1234567_" + line + " - " + mix;
  check({ ...local(raw, line), meta: { BeatportTag: "9876543" } }, {}, scan);
  check({ ...local(raw, line), beatport: { id: "9876543" } }, {}, scan);
  check(
    {
      ...local(line + " - " + mix, line),
      path: "test/" + raw + ".wav",
      meta: { BeatportID: "9876543" },
    },
    {},
    scan,
  );
  check(local("[EX-012] " + line + " - " + mix, "[EX-013] " + line), {}, scan);
  check(local("03. " + line + " - 04. " + line + " ~ " + mix, line), {}, scan);
});

test("a repeated artist tag needs the same title on the file", () => {
  const raw = line + " - " + mix;
  const path = "test/" + raw + ".wav";
  const duplicate = { ...local(mix, line + " - " + line), path };
  check(duplicate, { artist: line }, undefined, false);
  check({ ...duplicate, title: "Signal (Alternate)" }, {}, scan);
  check({ ...duplicate, artist: raw }, {});
  check({ ...duplicate, artist: raw }, { artist: line }, scan, false);
  check({ ...duplicate, artist: "Other - " + line }, {}, scan);
  check(
    duplicate,
    {},
    buildKnownArtists([{ ...trusted, artist: duplicate.artist }]),
  );
});

test("known artists are accumulated independently of batch order and limited to local public copies", () => {
  const target = local(line + " ~ " + mix);
  check(target, {}, buildKnownArtists([]));
  for (const changes of [
    { remote: true },
    { away: "absent" },
    { supplier: "guest" },
    { roomContribution: true },
    { unavailable: "missing" },
    { privateTrack: true },
    { privateList: true },
    { inheritedLock: true },
    { lockReason: "locked" },
    { friendPlay: {} },
    { id: "ref:fixture" },
    { id: "waiting:fixture" },
    { id: "bp:fixture" },
    { path: "https://example.test/track.wav" },
    { id: "" },
    { artist: line + "\u202e" },
  ]) {
    const excluded = buildKnownArtists([{ ...trusted, ...changes }]);
    assert.equal(excluded.size, 0);
    check(target, {}, excluded);
  }
  const index = buildKnownArtists([]);
  assert.equal(buildKnownArtists([Object.freeze(trusted)], index), index);
  check(target, { artist: line, title: mix }, index, true);
  check({ ...target, privateTrack: true }, {}, index);
  check(local(line + "-" + mix), { artist: line, title: mix }, index, false);
  check(local(line + "_" + mix), { artist: line, title: mix }, index, false);
  check(
    local(line + " ~ " + line + "- " + mix),
    { artist: line, title: mix },
    index,
    true,
  );
});

test("artist variants need independent corroboration of the entire ordered credit", () => {
  const artist = "North Line & East Arc";
  const other = { ...trusted, artist };
  const known = buildKnownArtists([other]);
  const row = local("North Line x East Arc - " + mix, artist);
  check(row, {});
  check(row, {}, buildKnownArtists([row]));
  check(row, { title: mix }, known, false);
  for (const prefix of [
    "East Arc & North Line",
    line,
    "North Line feat. East Arc",
    "North-Line & East Arc",
  ])
    check(local(prefix + " - " + mix, artist), {}, known);
  const alias = { ...other, id: "local-c", artist: "North Line, East Arc" };
  for (const group of [
    [other, alias],
    [alias, other],
  ])
    check(row, {}, buildKnownArtists(group));
});

test("ambiguous names, distinct releases and incomplete mix credits stay untouched", () => {
  const raw = line + " - " + mix;
  const file = "test/" + line + " - Signal (Other Mix).wav";
  check({ ...local(raw, line), path: file }, {}, scan);
  check({ ...local(raw), path: file }, {}, scan);
  for (const title of [
    "Other - Signal",
    "Other - Signal - VIP",
    "Pulse RMX",
    "Pulse RMX, 32, 44.1, V2",
    "(Pulse RMX)",
    "[Guest Remix]",
    "Signal (Pulse RMX",
    "Signal [VIP)",
    "Signal -",
    "Signal (feat.)",
    "Signal (Guest Remix) - Other",
    "Remix by Pulse",
  ])
    check(local(line + "- " + title, line), {}, scan);
  check(local(line + "-Signal-Alternate"), {}, scan);
  const remixer = "Pulse Remix - Signal";
  check({ ...local(remixer), path: "test/" + remixer + ".wav" }, {}, scan);
  check(
    local(line + " ~ East Arc"),
    {},
    buildKnownArtists([
      trusted,
      { ...trusted, id: "local-c", artist: "East Arc" },
    ]),
  );
  check(
    local(line + "-Signal"),
    {},
    buildKnownArtists([
      trusted,
      { ...trusted, id: "local-c", artist: line + "-Signal" },
    ]),
  );
});

function onDisk(title, artist = line, stem = title) {
  return { ...local(title, artist), path: "test/" + stem + ".flac" };
}

test("a matching filename confirms a repeated credit without trimming the version", () => {
  for (const title of [
    "Signal VIP",
    "Signal VIP (V2) [24 bit]",
    "Blue Signal Live",
    "Signal Dub",
    "Signal - Pulse Remix",
    "Signal (Pulse Remix) - V2",
    "Signal - 03 Blue Arc (Pulse Remix)",
    "Signal Vol. 2 - 03 Blue Arc",
    "Signal (Pulse Remix) - Master 2",
  ]) {
    const raw = line + " - " + title;
    check(onDisk(raw), { title }, scan, true);
    check(onDisk(raw, line, raw.toUpperCase()), { title }, scan, true);
    check(onDisk(raw, line, line + " - Signal (Other Remix)"), {}, scan);
  }
});

test("a filename cannot turn a partial mix or second artist into a title", () => {
  const index = buildKnownArtists([
    trusted,
    { ...trusted, id: "other", artist: "East Arc" },
  ]);
  for (const title of [
    "VIP",
    "Instrumental",
    "Original Mix",
    "Extended Mix",
    "Guest Remix",
    "Guest RMX VIP",
    "Guest RMX - Final",
    "East Arc Remix",
    "East Arc - Signal (Pulse Remix)",
    "Radio Edit",
    "Live",
    "Signal - Different Track",
    "Signal - VIP - Another Track",
    "Signal (VIP",
    "Signal (Other VIP",
    "Signal -",
    "Signal (feat.)",
    "(Pulse Remix)",
  ])
    check(onDisk(line + " - " + title), {}, index);
});

test("match complete ordered credits and typography without merging versions", () => {
  const artist = "North Line & East Arc";
  const raw = artist + " - " + mix;
  for (const prefix of [
    "North Line&East Arc",
    "North Line, East Arc",
    "North Line; East Arc",
  ]) {
    check(
      onDisk(prefix + " - " + mix, artist, raw),
      { title: mix },
      scan,
      true,
    );
  }
  for (const prefix of [
    "East Arc, North Line",
    "North Line feat. East Arc",
    "North Line + East Arc",
    "North Line",
  ]) {
    check(onDisk(prefix + " - " + mix, artist, raw), {}, scan);
  }
  const numbered = "03. " + line;
  check(
    onDisk(numbered + " - Signal VIP", numbered),
    { artist: line, title: "Signal VIP" },
    scan,
    true,
  );
  check(onDisk(numbered + " - Signal VIP", "04. " + line), {}, scan);
  check(
    onDisk(line + " - Signal (V2)", line, line + " - Signal (V3)"),
    {},
    scan,
  );
  check(onDisk(line + " - Signal", line, line + " - Signal VIP"), {}, scan);
  check(onDisk(line + " - Signal 2", line, line + " - Signal 1"), {}, scan);
  check(onDisk(line + " - Signal 1.2", line, line + " - Signal 1-2"), {}, scan);
  const title = "Orbit’s Return (Pulse Remix)";
  check(
    onDisk(
      line + " - " + title,
      line,
      line + " - Orbit's Return (Pulse Remix)",
    ),
    { title },
    scan,
    true,
  );
  check(
    onDisk(
      line + " - " + title,
      line,
      line + " - Album - 03 - Orbit_s Return [Pulse Remix]",
    ),
    { title },
    scan,
    true,
  );
});

test("an indexed artist can supply a numbered file credit only with independent support", () => {
  const index = buildKnownArtists([
    trusted,
    { ...trusted, id: "other", title: "Other Example 2" },
  ]);
  const numbered = onDisk("03_" + line + "_Signal", "");
  check(numbered, { artist: line, title: "Signal" }, index, true);
  check(numbered, { artist: line, title: "Signal" }, scan, false);
  check(
    onDisk(line + "_Signal", ""),
    { artist: line, title: "Signal" },
    index,
    true,
  );
  check(
    onDisk(line + "_Signal", ""),
    { artist: line, title: "Signal" },
    scan,
    false,
  );
  check(
    onDisk(line + "_Signal", ""),
    { artist: line, title: "Signal" },
    buildKnownArtists(
      [{ ...trusted, id: "alt", artist: line + " Signal" }],
      new Map(index),
    ),
    false,
  );
  check(onDisk("03_" + line + "_Pulse Remix", ""), {}, index);
  check(onDisk("03_" + line + "_Signal_Other", ""), {}, index);
});

test("a joint credit keeps its remix when the filename has an em dash or an unknown artist tag", () => {
  const raw = "Artist One, Artist Two — Example (Third Remix)";
  check(
    { artist: "Unknown Artist", title: raw, path: "test/" + raw + ".wav" },
    { artist: "Artist One, Artist Two", title: "Example (Third Remix)" },
  );
});
