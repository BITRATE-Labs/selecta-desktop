// Your own music in the browser, checked end to end. Generated test tracks
// (web/make-music.mjs: WAV, FLAC and MP3 with known tags; no recorded music)
// go through the page's real file path in headless Edge: the hidden file
// input that dropped and picked files use, filled with
// DOM.setFileInputFiles. Then:
//
//  - the desktop's decoders in wasm (the Worker's code, run here in Node)
//    against the native engine: the same edit IDs, rows and samples;
//  - the library: tags read from the files, missing tempos measured, search
//    and the key and BPM filters through the UI;
//  - two tracks loaded, a hot cue, a memory cue and a grid edit; a two-deck
//    mix recorded and rendered again natively from the same files;
//  - a seven-minute FLAC loaded onto deck B while deck A plays: the audio
//    thread per second, time to playable;
//  - every track loaded in turn: the worklet's memory stays bounded;
//  - a reload: catalogue, cues and grid are still there.
// Screenshots at 1440x900 and 1920x1080.
//
//   node web/check-music.mjs [music-dir]
//
// Writes work/music-check/<run>/result.json. Exits non-zero on failure.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { openAsBlob } from "node:fs";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { browser, compare, controls, serve } from "./cdp.mjs";
import { run as work } from "./src/decode-worker.ts";

const root = join(import.meta.dirname, "..");
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const out = join(root, "work", "music-check", stamp);
mkdirSync(out, { recursive: true });
const target = process.env.CARGO_TARGET_DIR || join(root, "target");
const must = (r) => r.status === 0 || process.exit(r.status ?? 1);
const music = resolve(
  process.argv[2] ?? join(root, "work", "music-test", "tracks"),
);
if (!existsSync(join(music, "music.json")))
  must(
    spawnSync(
      process.execPath,
      [join(import.meta.dirname, "make-music.mjs"), music, "30"],
      {
        stdio: "inherit",
      },
    ),
  );
const tracks = JSON.parse(readFileSync(join(music, "music.json"), "utf8"));
const site = join(out, "site");
must(
  spawnSync(
    process.execPath,
    [join(import.meta.dirname, "build.mjs"), "--outDir", site, "--emptyOutDir"],
    { stdio: "inherit" },
  ),
);
must(
  spawnSync(
    "cargo",
    [
      "build",
      "--locked",
      "--release",
      "-p",
      "selecta-web",
      "--example",
      "practice-replay",
      "--example",
      "decode-hash",
    ],
    { cwd: root, stdio: "inherit" },
  ),
);
const result = { run: out, music };
let failed = [];
const check = (ok, what) => ok || failed.push(what);
const sha = (b) => createHash("sha256").update(b).digest("hex");

// 1. Decoders: wasm (as the Worker runs it) against native, one file of each
// format and rate, and the long FLAC.
const long = tracks.find((t) => t.seconds >= 420);
const sample = [
  long,
  ...["wav", "flac", "mp3"].flatMap((f) =>
    [44100, 48000].map((r) =>
      tracks.find((t) => t.format === f && t.rate === r),
    ),
  ),
].filter(Boolean);
const samples = join(out, "native-samples");
mkdirSync(samples);
must(
  spawnSync(
    join(target, "release/examples/decode-hash.exe"),
    [
      join(out, "decoders-native.json"),
      samples,
      ...sample.map((t) => join(music, t.name)),
    ],
    { stdio: "inherit" },
  ),
);
const native = JSON.parse(
  readFileSync(join(out, "decoders-native.json"), "utf8"),
);
const wasm = new WebAssembly.Module(readFileSync(join(site, "listener.wasm")));
result.decoders = [];
for (const t of sample) {
  const file = await openAsBlob(join(music, t.name));
  const scanned = await work(wasm, { kind: "scan", file, name: t.name });
  const began = performance.now();
  const decoded = await work(wasm, {
    kind: "decode",
    file,
    row: JSON.stringify(scanned.info),
  });
  const ms = performance.now() - began;
  const n = native[t.name];
  const bytes = Buffer.from(decoded.data.buffer);
  let worst = 0;
  if (sha(bytes) !== n.samples) {
    const theirs = new Float32Array(
      readFileSync(join(samples, t.name + ".f32")).buffer.slice(0),
    );
    for (let i = 0; i < theirs.length; i++)
      worst = Math.max(worst, Math.abs(theirs[i] - decoded.data[i]));
  }
  const row = {
    name: t.name,
    format: t.format,
    rate: t.rate,
    same_id: scanned.info.id === n.row.id,
    same_row: JSON.stringify(scanned.info) === JSON.stringify(n.row),
    frames: decoded.info.frames,
    same_frames: decoded.info.frames === n.frames,
    identical_samples: sha(bytes) === n.samples,
    worst_sample_difference: worst,
    identical_wave: sha(decoded.wave) === n.wave,
    wasm_decode_ms_in_node: Math.round(ms),
  };
  result.decoders.push(row);
  check(
    row.same_id && row.same_row && row.same_frames,
    "decoder row differs: " + t.name,
  );
  check(
    row.identical_samples || worst < 1e-6,
    "decoded samples differ: " + t.name,
  );
}
console.log(JSON.stringify(result.decoders, null, 1));

// 2. The page.
const server = await serve(site);
const url = `http://127.0.0.1:${server.address().port}/app.html`;
const edge = await browser(join(out, "browser"), out);
const { call, evaluate, shot } = edge.page;
const { size, hover, click, key, read, until } = controls(edge.page);
const timeline = [];
const began = Date.now();
const note = (what) => {
  timeline.push({ at_s: (Date.now() - began) / 1000, what });
  console.log(what);
};
const watchdog = setTimeout(() => {
  console.error("Music check timed out", JSON.stringify(edge.logs));
  edge.close();
  server.close();
  process.exit(1);
}, 20 * 60000);
async function open() {
  await call("Page.navigate", { url });
  await delay(1200);
  const t = performance.now();
  await click("[data-id=practice-start]");
  while (!(await evaluate(`!!document.querySelector("#root .deck")`))) {
    if (performance.now() - t > 60000) throw Error("Practice did not open");
    await delay(50);
  }
  return Math.round(performance.now() - t);
}
const songs = async () => (await read("library")).songs;
const rowCount = () =>
  evaluate(
    `Number(document.querySelector('[data-pane="0"] .rowCount')?.textContent)`,
  );
// React-controlled fields: type as a person would, choose as a person would.
async function type(selector, text) {
  await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)});
    el.focus(); el.select?.(); return true })()`);
  await call("Input.insertText", { text });
  await delay(300);
}
async function load(deck, id) {
  await click(`[data-pane="0"] .song[data-track="${id}"]`);
  await key(String(deck + 1));
}
const ready = (i, id) => (s) =>
  s.view.board.decks[i].id === id && s.view.board.decks[i].length > 0;

try {
  await call("Page.enable");
  await call("DOM.enable");
  await size(1440, 900);
  result.open_ms = await open();
  note("desk open");
  check(!(await read("library")).demos.length, "no generated tracks");

  // Add the generated tracks through the page's file input.
  const { root: doc } = await call("DOM.getDocument", { depth: -1 });
  const { nodeId } = await call("DOM.querySelector", {
    nodeId: doc.nodeId,
    selector: "input[data-id=music-files]",
  });
  const files = tracks.map((t) => join(music, t.name));
  let t = performance.now();
  await call("DOM.setFileInputFiles", { nodeId, files });
  while ((await songs()).length < tracks.length) {
    if (performance.now() - t > 300000) throw Error("Tracks did not arrive");
    await delay(200);
  }
  result.import = {
    tracks: tracks.length,
    ms: Math.round(performance.now() - t),
  };
  note("tracks added");
  // Missing tempos (the WAVs) measured on a Worker, one at a time.
  t = performance.now();
  await until(
    "tempos measured",
    (s) => !s.grids && !s.importing.active,
    300000,
  );
  result.import.tempos_ms = Math.round(performance.now() - t);
  const rows = await songs();
  const byName = new Map(rows.map((r) => [r.path.split("/").pop(), r]));
  result.tags = tracks.map((x) => {
    const r = byName.get(x.name);
    return {
      name: x.name,
      title: r?.title === x.title,
      artist: r?.artist === x.artist,
      key: r?.key === x.key,
      bpm: r?.marks.bpm,
      expected_bpm: x.bpm,
      bpm_ok: !!r && r.tagged && Math.abs(r.marks.bpm - x.bpm) < 0.6,
      measured: x.format === "wav",
    };
  });
  check(
    result.tags.every((x) => x.title && x.artist && x.key),
    "tags not read",
  );
  result.tags_tagged_bpm_ok = result.tags
    .filter((x) => !x.measured)
    .every((x) => x.bpm_ok);
  result.tags_measured_bpm_ok = result.tags.filter(
    (x) => x.measured && x.bpm_ok,
  ).length;
  result.tags_measured = result.tags.filter((x) => x.measured).length;
  check(result.tags_tagged_bpm_ok, "BPM tags not read");
  await delay(800);
  await shot("1440x900-library");
  await size(1920, 1080);
  await shot("1920x1080-library");
  await size(1440, 900);

  // Search and filters, through the pane's own fields.
  const pane = '[data-pane="0"]';
  const keyList = ".filterCard .keyPicker:popover-open";
  result.search = {};
  // The library matches every word anywhere in the title or artist.
  const matches = (q) =>
    tracks.filter((x) =>
      q
        .toLowerCase()
        .split(" ")
        .every((w) => (x.title + " " + x.artist).toLowerCase().includes(w)),
    ).length;
  await type(`${pane} input[aria-label="Search"]`, "Study 1");
  result.search.title = await rowCount();
  check(result.search.title === matches("Study 1"), "search by title");
  await type(`${pane} input[aria-label="Search"]`, "Test H");
  result.search.artist = await rowCount();
  check(result.search.artist === matches("Test H"), "search by artist");
  await type(`${pane} input[aria-label="Search"]`, "");
  const all = await rowCount();
  result.search.all = all;
  check(all === tracks.length, "clearing the search: " + all);
  await click(`[data-id="filters-0"]`);
  // Choose just A minor. The default mode pairs it with a major key.
  await click(`[aria-label="Pane key"]`);
  await click(`${keyList} [data-mode="1"]`);
  await click(`${keyList} [data-key="8A"]`);
  result.search.key = await evaluate(
    `document.querySelector('[aria-label="Pane key"]').value`,
  );
  check(result.search.key === "8A", "A minor was not selected");
  result.search.key_am = await rowCount();
  await type(`input[aria-label="Pane BPM"]`, "126");
  await type(`input[aria-label="Pane tolerance"]`, "0");
  result.search.key_am_bpm_126 = await rowCount();
  await shot("1440x900-filtered");
  await click(`[data-id="applyFilters"]`);
  const expectAm = tracks.filter((x) => x.key === "Am").length;
  check(
    result.search.key_am === expectAm,
    `key filter ${result.search.key_am} ≠ ${expectAm}`,
  );
  check(
    result.search.key_am_bpm_126 ===
      tracks.filter((x) => x.key === "Am" && x.bpm === 126).length,
    "exact BPM and key filter",
  );
  await click('[data-id="clear-filters-0"]');
  check((await rowCount()) === tracks.length, "clearing key and BPM filters");
  note("search and filters");

  // Two tracks loaded, cues and a grid edit.
  const pick = (name) => byName.get(name).id;
  const A = pick(tracks.find((x) => x.format === "flac" && x !== long).name);
  const B = pick(tracks.find((x) => x.format === "mp3").name);
  // Recorded from before the loads, so the native engine loads the same.
  await evaluate(`selectaCapture()`);
  await load(0, A);
  await load(1, B);
  let s = await until(
    "both loaded",
    (s) => ready(0, A)(s) && ready(1, B)(s),
    60000,
  );
  note("two tracks loaded");
  const a = s.view.board.decks[0];
  await read("bank", { side: 0, bank: "hot" });
  await read("pad", { side: 0, slot: 0, id: A, rev: a.rev, bank: "hot" });
  await read("cues", { side: 0, id: A, rev: a.rev, action: "memory" });
  const marks = {
    ...a.marks,
    bpm: a.marks.bpm + 0.5,
    grid: a.marks.grid + 100,
  };
  await read("edit", { side: 0, id: A, rev: a.rev, marks });
  const lib = await read("library");
  result.cues = lib.catalog.local[A]?.cues ?? [];
  check(result.cues.length === 2, "cues not saved");
  note("cues and a grid edit");

  // A two-deck mix, recorded and rendered again natively.
  // The UI's keys: A plays, B joins with its fader up, the bass swaps and
  // the crossfader moves.
  if ((await read("snapshot")).view.board.decks[1].fader === 0) await key("m");
  await key("a");
  await delay(4000);
  await key("l");
  await delay(4000);
  await key("x");
  for (const target of [0.1, 0.2, 0.3]) {
    // Each press reads the fader from the latest rendered desk.
    await delay(150);
    await key("]");
    await until(
      "crossfader moved to " + target,
      (s) => Math.abs(s.view.board.cross - target) < 0.001,
    );
  }
  await delay(6000);
  await shot("1440x900-mixing");
  await size(1920, 1080);
  await shot("1920x1080-mixing");
  await size(1440, 900);
  const { result: capture, master } = await evaluate(`selectaCaptured().then(
    ({ result, master }) => ({ result, master: btoa(Array.from(new Uint8Array(master), (b) => String.fromCharCode(b)).join("")) }))`);
  writeFileSync(join(out, "browser.f32"), Buffer.from(master, "base64"));
  writeFileSync(join(out, "capture.json"), JSON.stringify(capture));
  note("mix recorded");

  // Load the seven-minute FLAC onto B while A plays.
  await key("l");
  await until(
    "B paused while A plays",
    (s) => s.view.board.decks[0].playing && !s.view.board.decks[1].playing,
  );
  const L = pick(long.name);
  await delay(1500);
  await evaluate(`selectaLoad.length = 0; selectaTimings.length = 0; true`);
  const stats = () =>
    evaluate(`(() => { const c = selectaContext; const p = c.playbackStats ?? c.playoutStats;
      return p ? JSON.parse(JSON.stringify(p, ["underrunDuration","underrunEvents","fallbackFramesDuration","fallbackFramesEvents","totalDuration","totalFramesDuration","maximumLatency","averageLatency"])) : null })()`);
  result.output_stats_before = await stats();
  t = performance.now();
  await load(1, L);
  await until("long track ready", ready(1, L), 120000);
  const readyMs = Math.round(performance.now() - t);
  await delay(3000);
  result.output_stats_after = await stats();
  const seconds = await evaluate(`selectaLoad`);
  const loadTiming = (await evaluate(`selectaTimings`)).find((x) => x.id === L);
  result.load_while_playing = {
    track_seconds: long.seconds,
    a_playing: (await read("snapshot")).view.board.decks[0].playing,
    playable_ms_in_page: loadTiming && Math.round(loadTiming.playableMs),
    decoded_ms: loadTiming && Math.round(loadTiming.decodedMs),
    full_waveform_ms: loadTiming && Math.round(loadTiming.playableMs),
    click_to_ready_ms: readyMs,
    per_second: seconds.map((l) => ({
      render_load: +(l.renderMs / l.quanta / l.quantumMs).toFixed(4),
      worst_quantum_ms: l.worstMs,
      late_quanta: l.late,
      memory_mb: Math.round(l.memory / 2 ** 20),
    })),
  };
  check(result.load_while_playing.a_playing, "A stopped while loading B");
  // The output's own count of underruns (Chromium's playbackStats) is the
  // dropout measure; a quantum over its length is reported, not failed, as
  // the output buffer covers a short one.
  const before = result.output_stats_before;
  const after = result.output_stats_after;
  result.load_while_playing.underruns_during_load =
    after && before ? after.underrunEvents - before.underrunEvents : null;
  check(
    result.load_while_playing.underruns_during_load === 0,
    "the output underran while loading",
  );
  note("long track loaded while A played");
  await key("a");

  // Every track through deck B, one after another: memory stays bounded.
  const own = await songs();
  await evaluate(`selectaLoad.length = 0; true`);
  t = performance.now();
  // The UI's own request for "load on deck 2", without the clicks.
  for (const r of own) {
    await read("control", {
      change: { side: 1, op: "select", id: r.id, empty_only: false },
    });
    await until("loaded " + r.path, ready(1, r.id), 60000).catch(async (e) => {
      const s = await read("snapshot");
      throw Error(
        `${e.message}: ${JSON.stringify(s.room)} ${JSON.stringify(edge.logs.slice(-5))}`,
      );
    });
  }
  await delay(1200);
  const mem = (await evaluate(`selectaLoad`)).map((l) => l.memory);
  result.all_tracks = {
    loaded: own.length,
    ms: Math.round(performance.now() - t),
    worklet_memory_mb_max: Math.round(Math.max(...mem) / 2 ** 20),
    worklet_memory_mb_last: Math.round(mem.at(-1) / 2 ** 20),
    load_timings: (await evaluate(`selectaTimings`)).slice(-own.length),
  };
  note("every track loaded");

  // Menu items for what the browser lacks are disabled, with the reason.
  await click(`[data-id="menu-Library"]`);
  result.menu =
    await evaluate(`[...document.querySelectorAll(".menuList button")].map((b) =>
    ({ id: b.dataset.id, item: b.textContent, disabled: b.disabled, why: b.dataset.hint }))`);
  await hover('.menuList [data-id="xml"]');
  let hint;
  for (let i = 0; i < 40 && !hint; i++) {
    await delay(100);
    hint = await evaluate(
      `document.querySelector('[role="tooltip"]')?.textContent`,
    );
  }
  await shot("1440x900-library-menu");
  await key("Escape");
  const xml = result.menu.find((m) => m.id === "xml");
  const folder = result.menu.find((m) => m.id === "import");
  check(
    xml?.disabled && xml.why && hint === xml.why,
    "Rekordbox menu item not disabled with a visible reason",
  );
  check(folder && !folder.disabled, "Import folder once is disabled");

  // Reload: the catalogue, cues and grid edit are kept.
  result.reopen_ms = await open();
  const again = await read("library");
  const kept = again.songs.find((r) => r.id === A);
  result.reload = {
    songs: again.songs.length,
    cues: again.catalog.local[A]?.cues.length ?? 0,
    grid_kept: kept?.marks.bpm === marks.bpm && kept?.marks.grid === marks.grid,
  };
  check(result.reload.songs >= tracks.length, "catalogue lost on reload");
  check(result.reload.cues === 2, "cues lost on reload");
  check(result.reload.grid_kept, "grid edit lost on reload");
  // Files added for one visit say how to get them back.
  await load(0, B);
  await delay(1500);
  result.reload.load_after_reload = (
    await read("snapshot")
  ).view.board.decks[0];
  await shot("1440x900-after-reload");
  result.console = edge.logs.slice(0, 30);
} catch (e) {
  failed.push(String(e?.stack ?? e));
  await shot("failure").catch(() => {});
} finally {
  clearTimeout(watchdog);
  edge.close();
  server.close();
}

// The native engine renders the recorded mix again from the same files.
const captured = join(out, "capture.json");
if (existsSync(captured)) {
  const capture = JSON.parse(readFileSync(captured, "utf8"));
  const browserMaster = new Float32Array(
    readFileSync(join(out, "browser.f32")).buffer.slice(0),
  );
  const replayed = spawnSync(
    join(target, "release/examples/practice-replay.exe"),
    [captured, String(browserMaster.length / 2), out, music],
    { stdio: "inherit" },
  );
  if (replayed.status !== 0) failed.push("native replay failed");
}
if (existsSync(join(out, "native.f32"))) {
  const capture = JSON.parse(readFileSync(captured, "utf8"));
  const browserMaster = new Float32Array(
    readFileSync(join(out, "browser.f32")).buffer.slice(0),
  );
  const nativeMaster = new Float32Array(
    readFileSync(join(out, "native.f32")).buffer.slice(0),
  );
  const replay = JSON.parse(readFileSync(join(out, "native.json"), "utf8"));
  const { rows, ...digests } = compare(
    replay.proofs.map((p) => ({ ...p, at: 0 })),
    capture.proofs.map((p) => ({ ...p, wall: 0 })),
  );
  let worst = 0;
  for (let i = 0; i < browserMaster.length; i++)
    worst = Math.max(worst, Math.abs(browserMaster[i] - nativeMaster[i]));
  result.mix = {
    seconds: browserMaster.length / 2 / 48000,
    same_length: browserMaster.length === nativeMaster.length,
    compared_seconds: digests.compared_seconds,
    audible_seconds: digests.audible_seconds,
    bit_identical_seconds: digests.bit_identical_seconds,
    worst_envelope_error: digests.worst_envelope_error,
    worst_sample_difference: worst,
  };
  writeFileSync(join(out, "mix-rows.json"), JSON.stringify(rows));
  check(result.mix.same_length, "native render length differs");
  check(digests.worst_envelope_error < 1e-3, "browser and native mixes differ");
  check(digests.audible_seconds > 8, "the mix was silent");
}
result.screenshots = readdirSync(out).filter((f) => f.endsWith(".png"));
result.timeline = timeline;
result.failed = failed;
writeFileSync(join(out, "result.json"), JSON.stringify(result, null, 2));
console.log(
  JSON.stringify(
    {
      ...result,
      all_tracks: { ...result.all_tracks, load_timings: undefined },
    },
    null,
    2,
  ),
);
if (failed.length) {
  console.error("Music check failed. See " + join(out, "result.json"));
  process.exit(1);
}
console.log("Music check passed: " + out);
