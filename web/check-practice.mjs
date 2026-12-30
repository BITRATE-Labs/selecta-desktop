// Browser practice check. Headless Edge (or Chrome) opens the built site's
// practice page and plays the repository's reference mix with the desktop
// UI's own controls (mouse and keyboard through the DevTools protocol): the
// 174 BPM double of room/src/bin/rehearse.rs. A plays from its start; B is
// cued 16 bars before its drop and started fader-down at bar 16; at bar 32
// B comes up and the bass swaps; B closes at bar 40 and is back at bar 44;
// at bar 48 the bass returns to A and B stops. Quantize puts each press on
// the beat.
//
// The browser records every committed event and its master. The native
// engine renders the same events again (web/wasm/examples/practice-replay.rs)
// and the two masters are compared the way web/check-audio.mjs compares a
// listener with its host: per-second digests and 10 ms envelopes. A signal
// check unmixes A and B from the master by their fixed pan (as
// Tests/signal.mjs does). Then both decks play with key lock on and the
// audio thread's load is recorded, and a reload shows the deck settings
// were kept. Screenshots at 1440x900 and 1920x1080.
//
//   node web/check-practice.mjs
//
// With SELECTA_SITE=https://selecta.basicbit.net it plays the deployed page
// instead of building and serving the site.
//
// Writes work/practice-check/<run>/result.json. Exits non-zero on failure.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { browser, compare, controls, serve } from "./cdp.mjs";
import { checkSeek } from "./check-seek.mjs";

const root = join(import.meta.dirname, "..");
const run = join(
  root,
  "work",
  "practice-check",
  new Date().toISOString().replace(/[:.]/g, "-"),
);
mkdirSync(run, { recursive: true });
const target = process.env.CARGO_TARGET_DIR || join(root, "target");
const site = join(run, "site");
const must = (r) => r.status === 0 || process.exit(r.status ?? 1);
const deployed = process.env.SELECTA_SITE?.replace(/\/$/, "");
if (!deployed)
  must(
    spawnSync(
      process.execPath,
      [
        join(import.meta.dirname, "build.mjs"),
        "--outDir",
        site,
        "--emptyOutDir",
      ],
      {
        stdio: "inherit",
        env: { ...process.env, VITE_SELECTA_TEST_CRATE: "1" },
      },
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
    ],
    { cwd: root, stdio: "inherit" },
  ),
);

const BEAT = (48000 * 60) / 174;
const bars = (n) => Math.round((n * 4 * 48000 * 60) / 174);
const server = deployed ? null : await serve(site);
const url = deployed
  ? deployed + "/app"
  : `http://127.0.0.1:${server.address().port}/app.html`;
const edge = await browser(join(run, "browser"), run);
const { call, evaluate, shot } = edge.page;
const { size, click, key, read, motion, until } = controls(edge.page);
const result = { run };
const timeline = [];
const began = Date.now();
const note = (what) => {
  timeline.push({ at_s: (Date.now() - began) / 1000, what });
  console.log(what);
};
// Never leave a browser behind: stop it if the check hangs.
const watchdog = setTimeout(() => {
  console.error("Practice check timed out", JSON.stringify(edge.logs));
  edge.close();
  server?.close();
  process.exit(1);
}, 8 * 60000);

// Until the decks show, then until the demo crate is listed (the first
// visit makes its rows on Workers while the desk is already usable).
async function open() {
  await call("Page.navigate", { url });
  await delay(1200);
  if (
    await evaluate(
      "document.documentElement.scrollHeight > innerHeight || document.querySelector('#start').getBoundingClientRect().left !== 0",
    )
  )
    throw Error("Start screen exceeds the viewport");
  const t = performance.now();
  await click("[data-id=practice-start]");
  while (!(await evaluate(`!!document.querySelector("#root .deck")`))) {
    if (performance.now() - t > 60000) throw Error("Practice did not open");
    await delay(50);
  }
  const usable = Math.round(performance.now() - t);
  if (
    !(await evaluate(`(() => {
      const mark = document.querySelector("header .brand .logo");
      const key = new KeyboardEvent("keydown", {code:"Space", altKey:true, cancelable:true});
      return mark?.clientWidth > 0 && !mark.closest("button, a, [tabindex]") &&
        !document.querySelector("[data-id=window-menu]") && window.dispatchEvent(key);
    })()`))
  )
    throw Error("The browser logo must not offer Windows menu controls");
  if (deployed) {
    const lib = await read("library");
    if (lib.demos.length || lib.songs.length)
      throw Error("Unexpected starter tracks");
    return { usable };
  }
  while ((await read("library")).demos.length < 4) {
    if (performance.now() - t > 60000) throw Error("No demo crate");
    await delay(50);
  }
  return { usable, demos: Math.round(performance.now() - t) };
}

let failed = [];
const check = (ok, what) => ok || failed.push(what);
try {
  await call("Page.enable");
  await size(1440, 900);
  result.open_ms = await open();
  note("desk open");
  if (deployed) {
    console.log(
      "Fresh production desk opens empty. Audio fixture checks run locally.",
    );
    edge.close();
    server?.close();
    process.exit(0);
  }
  await delay(1500);
  await shot("1440x900-empty");
  note("screenshot");
  const lib = await read("library");
  const [A, B] = lib.demos;

  // Quantize: Layout → Decks → "Quantize button", then each deck's button.
  await click("[data-id=viewPrefs]");
  for (const count of [2, 6, 8, 4]) {
    await click("[data-id=deck-count-" + count + "]");
    const counts =
      await evaluate(`[".deckColumn > .deck", ".channel", ".stacked > div", ".playRing.play"]
      .map(selector => document.querySelectorAll(selector).length)`);
    check(
      counts.every((n) => n === count),
      "Deck count " + count + ": " + counts,
    );
  }
  await click("[data-id=pref-quantize]");
  await click("[data-id=viewPrefs]");
  await delay(300);

  note("quantize button shown");
  await evaluate(`selectaCapture()`);
  note("capturing");
  // Load A and B from the library: select a row, then press its deck number.
  for (const [deck, id] of [
    ["1", A],
    ["2", B],
  ]) {
    await click(`[data-pane="0"] .song[data-track="${id}"]`);
    await key(deck);
  }
  await until(
    "both loaded",
    (s) =>
      s.view.board.decks[0].id === A &&
      s.view.board.decks[1].id === B &&
      s.view.board.decks[0].length > 0 &&
      s.view.board.decks[1].length > 0,
  );
  note("both loaded");
  if (process.argv.includes("--seek")) {
    const deck = (await read("snapshot")).view.board.decks[0];
    const seekMs = await checkSeek(edge.page, 0, deck.length);
    console.log({ seekMs });
    edge.close();
    server?.close();
    process.exit(0);
  }
  // Auto fader can open a channel during load. Close B before starting A.
  if ((await read("snapshot")).view.board.decks[1].fader > 0) await key("m");
  await evaluate(
    `document.querySelector('section[aria-label="Mixer channel 2"] [role=slider][aria-label="Low"]').focus(); true`,
  );
  await key("Home");
  await evaluate(`document.activeElement.blur(); true`);
  // A first load starts at zero. B's start cue is 16 bars before its drop.
  await key("k");
  await click("[data-id=quant0]");
  await click("[data-id=quant1]");
  let s = await until(
    "B closed on its cue, quantize on",
    (s) =>
      Math.abs(s.view.board.decks[1].pos - bars(16)) <= 1 &&
      s.view.board.decks[1].fader === 0 &&
      s.view.board.decks[1].low === 0 &&
      s.pads.quant[0] &&
      s.pads.quant[1],
  );
  await key("a");
  await until("A playing", (s) => s.view.board.decks[0].playing);
  note("A playing");

  // Press each step in the beat before its bar; quantize lands it on the bar.
  const score = [
    [16, ["l"]],
    [32, ["x", "m"]],
    [40, ["m"]],
    [44, ["m"]],
    [48, ["x", "l"]],
  ];
  const beatOf = async () => {
    const m = await motion();
    return m.decks[0].pos / BEAT;
  };
  for (const [bar, keys] of score) {
    for (;;) {
      const beat = await beatOf();
      if (beat > 4 * bar - 0.25) throw Error("Missed bar " + bar);
      if (beat >= 4 * bar - 0.7) break;
      await delay(beat < 4 * bar - 2 ? 60 : 8);
    }
    for (const k of keys) await key(k);
    note(`bar ${bar}: ${keys.join(" ")}`);
    if (bar === 32) {
      await delay(1500);
      await shot("1440x900-mixing");
      await size(1920, 1080);
      await shot("1920x1080-mixing");
      await size(1440, 900);
    }
  }
  while ((await beatOf()) < 4 * 52) await delay(100);
  const { result: capture, master } = await evaluate(`selectaCaptured().then(
    ({ result, master }) => ({ result, master: btoa(Array.from(new Uint8Array(master), (b) => String.fromCharCode(b)).join("")) }))`);
  note("captured");
  const browserMaster = Buffer.from(master, "base64");
  writeFileSync(join(run, "browser.f32"), browserMaster);
  writeFileSync(join(run, "capture.json"), JSON.stringify(capture));

  // Key lock on both decks, tempo apart, both playing: the audio thread load.
  for (const i of [0, 1]) await click(`[data-id=lock${i}]`);
  // About +3% and -2.5% on the tempo faders: the stretchers work hard.
  for (const [i, steps] of [
    [0, 300],
    [1, -250],
  ]) {
    await evaluate(
      `document.querySelector('[data-signal="${i}.pitch"] input').focus(); true`,
    );
    for (let n = 0; n < Math.abs(steps); n++)
      await key(steps > 0 ? "ArrowUp" : "ArrowDown");
  }
  await evaluate(`document.activeElement.blur(); true`);
  await click("[data-id=quant1]");
  await key("l");
  s = await until(
    "two decks with key lock",
    (s) =>
      s.view.board.decks.slice(0, 2).every((d) => d.playing && d.lock) &&
      s.view.board.decks[0].pitch !== 0 &&
      s.view.board.decks[1].pitch !== 0,
  );
  result.key_lock_pitch = s.view.board.decks.slice(0, 2).map((d) => d.pitch);
  await evaluate(`selectaLoad.length = 0; true`);
  await delay(20000);
  const load = await evaluate(`selectaLoad`);
  const seconds = load.slice(1);
  const busy = seconds.reduce((a, l) => a + l.renderMs, 0);
  const quanta = seconds.reduce((a, l) => a + l.quanta, 0);
  const commands = seconds.reduce((a, l) => a + l.commandMs, 0);
  result.browser_load = {
    seconds: seconds.length,
    quanta,
    quantum_ms: seconds[0]?.quantumMs,
    render_ms_per_quantum: busy / quanta,
    render_load: busy / quanta / seconds[0]?.quantumMs,
    worst_second_render_load: Math.max(
      ...seconds.map((l) => l.renderMs / l.quanta / l.quantumMs),
    ),
    command_ms_per_second: commands / seconds.length,
    clock: "Date.now() in the worklet, summed per second",
  };
  await shot("1440x900-key-lock");
  note("key lock measured");

  // Deck settings survive a reload (IndexedDB): key lock is remembered.
  await key("a");
  await key("l");
  await delay(500);
  result.reopen_ms = await open();
  const again = await read("snapshot");
  result.reload_remembers_key_lock = [0, 1].map(
    (i) => again.deck_settings.last[i].lock,
  );
  check(
    result.reload_remembers_key_lock.every(Boolean),
    "key lock not remembered after reload",
  );
  result.console = edge.logs.slice(0, 20);
} catch (e) {
  failed.push(String(e?.stack ?? e));
  await shot("failure").catch(() => {});
} finally {
  clearTimeout(watchdog);
  edge.close();
  server?.close();
}

// The native engine renders the same events.
const captured = join(run, "capture.json");
let capture;
try {
  capture = JSON.parse(readFileSync(captured, "utf8"));
} catch {
  console.error(JSON.stringify({ failed, timeline }, null, 2));
  process.exit(1);
}
const browserMaster = new Float32Array(
  readFileSync(join(run, "browser.f32")).buffer.slice(0),
);
must(
  spawnSync(
    join(target, "release/examples/practice-replay.exe"),
    [captured, String(browserMaster.length / 2), run],
    { stdio: "inherit" },
  ),
);
const nativeMaster = new Float32Array(
  readFileSync(join(run, "native.f32")).buffer.slice(0),
);
const native = JSON.parse(readFileSync(join(run, "native.json"), "utf8"));
const asHost = native.proofs.map((p) => ({ ...p, at: 0 }));
const asPage = capture.proofs.map((p) => ({ ...p, wall: 0 }));
const { rows, ...digests } = compare(asHost, asPage);
let worstSample = 0;
for (let i = 0; i < browserMaster.length; i++)
  worstSample = Math.max(
    worstSample,
    Math.abs(browserMaster[i] - nativeMaster[i]),
  );
result.native = {
  frames: browserMaster.length / 2,
  same_length: browserMaster.length === nativeMaster.length,
  compared_seconds: digests.compared_seconds,
  audible_seconds: digests.audible_seconds,
  bit_identical_seconds: digests.bit_identical_seconds,
  worst_envelope_error: digests.worst_envelope_error,
  worst_sample_difference: worstSample,
};
check(result.native.same_length, "native render length differs");
check(digests.worst_envelope_error < 1e-3, "browser and native mixes differ");

// The score as committed: who, what and on which frame.
const ev = capture.events.filter((e) => e.who !== "system");
const op = (o, side) =>
  ev.filter((e) => e.change.op === o && e.change.side === side);
const playA = op("play", 0)[0];
const playB = op("play", 1)[0];
const t0 = playA?.at;
const barOf = (at) => (at - t0) / bars(1);
result.score = {
  a_play: t0,
  b_play_bar: playB && barOf(playB.at),
  b_fader_bars: op("fader", 1).map((e) => [barOf(e.at), e.change.value]),
  low_bars: [0, 1].map((i) =>
    op("low", i).map((e) => [barOf(e.at), e.change.value]),
  ),
  b_pause_bar: op("pause", 1)[0] && barOf(op("pause", 1)[0].at),
};
// Grid lines fall between frames; a press lands on the nearest one.
const on = (x, n) => x !== undefined && Math.abs(x - n) < 1e-3;
check(on(result.score.b_play_bar, 16), "B did not start on bar 16");
const matches = (moves, expected) =>
  moves.length === expected.length &&
  expected.every(([bar, v], n) => on(moves[n][0], bar) && moves[n][1] === v);
// As with the initial EQ setting below, distinguish the setup gesture from
// the performance. The snapshot and measured audio also check B starts shut.
check(
  matches(
    result.score.b_fader_bars.filter(([bar]) => bar >= 0),
    [
      [32, 1],
      [40, 0],
      [44, 1],
    ],
  ),
  "B fader moves are not on bars 32, 40 and 44",
);
// Ignore the initial setting of B's low EQ before A starts.
for (const [side, moves] of result.score.low_bars.entries())
  check(
    matches(
      moves.filter(([bar]) => bar >= 0),
      [
        [32, side],
        [48, 1 - side],
      ],
    ),
    `Deck ${side + 1} bass did not swap on bars 32 and 48`,
  );
check(on(result.score.b_pause_bar, 48), "B did not stop on bar 48");

// Signal: A is panned 2:1 left, B 1:2 right (engine/src/demo.rs), so the
// master separates into A and B (Tests/signal.mjs). B must be silent while
// its fader is closed, and the sub bass (four poles at 80 Hz) must move from
// A to B at bar 32 and back at bar 48. Bars 32 to 64 of both studies are
// their heavy sections, so compare bars 33-40 with 49-52.
const start = capture.start;
const alpha = 1 - Math.exp((-2 * Math.PI * 80) / 48000);
const perBar = [];
const subA = [0, 0, 0, 0],
  subB = [0, 0, 0, 0];
const sub = (state, x) => {
  for (let k = 0; k < 4; k++) x = state[k] += alpha * (x - state[k]);
  return x;
};
for (let n = 0; n < 52; n++) {
  const from = t0 + bars(n) - start,
    to = t0 + bars(n + 1) - start;
  let b2 = 0,
    sa = 0,
    sb = 0;
  for (let f = from; f < to; f++) {
    const l = browserMaster[2 * f],
      r = browserMaster[2 * f + 1];
    const a = (l - 0.5 * r) / 0.6,
      b = (r - 0.5 * l) / 0.6;
    b2 += b * b;
    sa += sub(subA, a) ** 2;
    sb += sub(subB, b) ** 2;
  }
  const k = to - from;
  perBar.push({
    bar: n,
    b_rms: Math.sqrt(b2 / k),
    a_sub_rms: Math.sqrt(sa / k),
    b_sub_rms: Math.sqrt(sb / k),
  });
}
const live = (n) => (n >= 32 && n < 40) || (n >= 44 && n < 48);
const mean = (from, to, k) =>
  perBar.slice(from, to).reduce((a, r) => a + r[k], 0) / (to - from);
result.signal = {
  b_rms_while_closed_max: Math.max(
    ...perBar.filter((r) => !live(r.bar)).map((r) => r.b_rms),
  ),
  b_rms_while_open_min: Math.min(
    ...perBar.filter((r) => live(r.bar)).map((r) => r.b_rms),
  ),
  a_sub_rms_bars_33_40: mean(33, 40, "a_sub_rms"),
  b_sub_rms_bars_33_40: mean(33, 40, "b_sub_rms"),
  a_sub_rms_bars_49_52: mean(49, 52, "a_sub_rms"),
};
const g = result.signal;
check(g.b_rms_while_closed_max < 1e-4, "B leaked into the master while closed");
check(g.b_rms_while_open_min > 0.01, "B missing while open");
check(
  g.a_sub_rms_bars_33_40 < g.a_sub_rms_bars_49_52 / 3,
  "A kept its bass after the swap",
);
check(
  g.b_sub_rms_bars_33_40 > g.a_sub_rms_bars_33_40 * 3,
  "B has no bass after the swap",
);
check(
  (result.browser_load?.render_load ?? 1) < 0.5,
  "audio thread too busy with key lock on two decks",
);

result.timeline = timeline;
result.failed = failed;
writeFileSync(
  join(run, "result.json"),
  JSON.stringify({ ...result, rows, perBar }, null, 2),
);
console.log(JSON.stringify(result, null, 2));
if (failed.length) {
  console.error("Practice check failed. See " + join(run, "result.json"));
  process.exit(1);
}
console.log("Practice check passed: " + run);
