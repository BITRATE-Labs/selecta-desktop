import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

function clock(t) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"] });
  t.mock.method(performance, "now", () => Date.now());
  globalThis.window = Object.assign(new EventTarget(), {
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  });
  globalThis.document = Object.assign(new EventTarget(), { hidden: false });
  t.after(() => {
    delete globalThis.window;
    delete globalThis.document;
  });
  return {
    advance: (ms) => t.mock.timers.tick(ms),
    input: (name) => window.dispatchEvent(new Event(name)),
    hide(hidden) {
      document.hidden = hidden;
      document.dispatchEvent(new Event("visibilitychange"));
    },
  };
}

const desk = {
  audio: { local: { mic: 0, input: [0, 0] } },
  room: { role: "solo" },
  view: { board: { decks: [{ length: 480000, playing: false }] } },
  importing: { active: false },
};
const playing = { decks: [{ playing: true }] };

test("a quiet desk rests, wakes once, and gives each interaction another two minutes", async (t) => {
  const { input, advance, hide } = clock(t);
  const { periodicCheck, deskActivity, idle, slowReads } =
    await import("../src/activity.ts?quiet");
  let list = 0,
    music = 0;
  const stop = periodicCheck(10000, () => list++, { visibleOnly: true });
  const end = periodicCheck(100, () => music++, { idleMs: 1000 });
  deskActivity(desk);
  advance(10000);
  assert.deepEqual([list, music], [1, 100]);
  advance(109000);
  input("pointermove");
  advance(119999);
  assert.equal(idle(), false);
  advance(1);
  assert.equal(slowReads(), true);
  list = music = 0;
  advance(60000);
  assert.deepEqual([list, music], [0, 60]);
  input("keydown");
  input("focus");
  input("pointerdown");
  assert.deepEqual([list, music], [1, 61]);
  advance(10000);
  assert.deepEqual([list, music], [2, 161]);
  hide(true);
  advance(120000);
  assert.equal(list, 2);
  hide(false);
  assert.equal(list, 3);
  advance(120000);
  const before = list;
  input("focus");
  assert.equal(list, before + 1);
  stop();
  end();
  advance(150000);
  input("wheel");
  assert.equal(list, before + 1);
});

test("performance, remote control, and a transfer started while idle", async (t) => {
  const { advance } = clock(t);
  const {
    onIdleChange,
    deskActivity,
    idle,
    slowReads,
    mayScan,
    mayFinishArtwork,
  } = await import("../src/activity.ts?live");
  let scans = 0;
  const off = onIdleChange(() => {
    if (mayScan(desk)) scans++;
  });
  for (const patch of [
    { view: { board: playing } },
    { plan: playing },
    { view: { board: { decks: [], sampler: { mask: 1 } } } },
    { review: { playing: true } },
    { room: { role: "dj-2" } },
    { room: { role: "solo", arriving: [{}] } },
    { record: [0, true] },
    { checking: [true] },
    { copying: [true] },
    { importing: { active: true } },
    { audio: { local: { mic: 1 } } },
    { audio: { local: { input: [1] } } },
    { audition: 0 },
  ]) {
    deskActivity(desk);
    advance(120000);
    assert.equal(slowReads(), true);
    deskActivity({ ...desk, ...patch });
    assert.equal(idle(), false, JSON.stringify(patch));
    assert.equal(mayFinishArtwork(desk), false, JSON.stringify(patch));
    advance(180000);
    assert.equal(idle(), false, JSON.stringify(patch));
  }
  assert.equal(
    scans,
    0,
    "playback waking the window must not start a library scan",
  );
  for (const patch of [
    { controller: "FLX10" },
    { midi_targets: ["a.pitch"] },
    { agent_enabled: true },
    { obs: { connected: true } },
    { audio: { ...desk.audio, mic_open: true } },
  ]) {
    deskActivity({ ...desk, ...patch });
    advance(120000);
    assert.equal(idle(), true);
    assert.equal(slowReads(), false, JSON.stringify(patch));
    deskActivity({ ...desk, ...patch, navigation: [{ op: "load" }] });
    assert.equal(idle(), false);
  }
  off();
});

test("linked sources honor a library pause and keep the usual checks on resume", async (t) => {
  const { advance, input, hide } = clock(t);
  const { onIdleChange, deskActivity, mayScan, slowReads, mayFinishArtwork } =
    await import("../src/activity.ts?library");
  const off = onIdleChange(() => {});
  deskActivity(desk);
  assert.equal(mayScan(undefined), false);
  assert.equal(mayFinishArtwork(undefined), false);
  assert.equal(mayScan(desk), true);
  for (const patch of [
    { library_paused: true },
    { view: { board: playing } },
    { review: { playing: false } },
    { importing: { active: true } },
  ]) {
    assert.equal(mayScan({ ...desk, ...patch }), false);
    assert.equal(mayFinishArtwork({ ...desk, ...patch }), false);
  }
  deskActivity({ ...desk, library_paused: true });
  advance(120000);
  assert.equal(slowReads(), true);
  assert.equal(mayScan(desk), false);
  assert.equal(mayFinishArtwork({ ...desk, library_paused: true }), false);
  assert.equal(mayFinishArtwork(desk), true);
  assert.equal(slowReads(), true);
  input("pointerdown");
  assert.equal(mayScan(desk), true);
  hide(true);
  assert.equal(mayScan(desk), false);
  assert.equal(mayFinishArtwork(desk), false);
  off();
});

test("pausing queued stems allows slow reads as soon as the current section finishes", async (t) => {
  const { advance } = clock(t);
  const { onIdleChange, deskActivity, slowReads } =
    await import("../src/activity.ts?stems");
  const off = onIdleChange(() => {});
  const decks = [{ preparing: true }];
  for (const [paused, activity, slow] of [
    [false, null, false],
    [true, {}, false],
    [true, null, true],
    [false, null, false],
  ]) {
    deskActivity({ ...desk, stems: { paused, activity, decks } });
    advance(120000);
    assert.equal(slowReads(), slow);
  }
  off();
});

test("an armed recorder lets a silent desk rest until input or a take starts", async (t) => {
  const { advance, input } = clock(t);
  const { onIdleChange, deskActivity, slowReads } =
    await import("../src/activity.ts?armed");
  const armed = { ...desk, recordings: { armed: [true, true] } };
  const off = onIdleChange(() => {});
  deskActivity(armed);
  advance(120000);
  assert.equal(slowReads(), true);
  input("pointerdown");
  assert.equal(slowReads(), false);
  advance(120000);
  assert.equal(slowReads(), true);
  deskActivity({ ...desk, recordings: { active: "Take" } });
  advance(120000);
  assert.equal(slowReads(), false);
  deskActivity(armed);
  advance(120000);
  assert.equal(slowReads(), true);
  off();
});

test("linked lists stop watching, keep status and catch up once on wake", async (t) => {
  const { input, advance } = clock(t);
  const calls = [];
  const list = { rows: [], lists: [], saved: 1 };
  let release;
  window.send = async (cmd, args) => {
    assert.equal(cmd, "computers");
    calls.push(args);
    if (args.action === "watch" && !args.ids.length)
      return new Promise((done) => {
        release = done;
      });
    return args.action === "saved" ? { list } : list;
  };
  const { outputFiles } = await build({
    entryPoints: ["src/computers.ts"],
    bundle: true,
    write: false,
    format: "esm",
    plugins: [
      {
        name: "desk",
        setup(b) {
          b.onResolve({ filter: /^(react|\.\/api)$/ }, ({ path }) => ({
            path,
            namespace: "fake",
          }));
          b.onLoad({ filter: /.*/, namespace: "fake" }, ({ path }) => ({
            contents:
              path === "react"
                ? "export const useEffect = fn => window.closeList = fn(), useMemo = fn => fn(), useSyncExternalStore = (_, get) => get();"
                : "export const send = window.send;",
          }));
        },
      },
    ],
  });
  const api = await import(
    "data:text/javascript;base64," +
      Buffer.from(outputFiles[0].contents).toString("base64")
  );
  const update = (online) =>
    api.seeComputers([{ id: "a", name: "Desk", online }]);
  const flush = () => new Promise((done) => setImmediate(done));
  update(true);
  api.useComputerSource("pc:a", new Map());
  await flush();
  const watches = () =>
    calls.filter((c) => c.action === "watch").map((c) => c.ids);
  assert.deepEqual(watches(), [["a"]]);
  calls.length = 0;
  advance(120000);
  update(false);
  assert.equal(api.useComputers().computers[0].online, false);
  update(true);
  await flush();
  assert.deepEqual(calls, [{ action: "watch", ids: [] }]);
  input("pointerdown");
  await flush();
  assert.deepEqual(watches(), [[]], "hide still in flight");
  release();
  await flush();
  assert.deepEqual(watches(), [[], ["a"]]);
  assert.equal(calls.filter((c) => c.action === "browse").length, 1);
  window.closeList();
  release();
  await flush();
  advance(120000);
  input("focus");
  assert.deepEqual(watches(), [[], ["a"], []]);
});
