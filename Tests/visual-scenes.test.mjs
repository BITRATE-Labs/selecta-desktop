import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { URL } from "node:url";
import { parseLayout } from "../src/stage-layout.ts";
import { lastTrack } from "../src/stage-last-track.ts";
import { streamLayout } from "../src/stream-layout.ts";
import {
  scenePreset,
  sceneControls,
  sceneLayers,
} from "../src/visual-scenes.ts";
import { addRoomCode, isolate } from "../src/visual-geometry.ts";
import { indexLayers, layerSelection } from "../src/visual-layout-selection.ts";
import { exportLayout, readLayout } from "../src/visual-exchange.ts";
import { snapshot } from "../src/visual-layout-store.ts";
import { layerName, sceneTargets } from "../src/visual-show.ts";

const fixture = (name) =>
  JSON.parse(
    readFileSync(new URL("../src/stage-" + name + ".json", import.meta.url)),
  );
function setup(draft, logo, available = true) {
  const actions = [];
  const link = {
    available,
    enable: (on) => {
      actions.push("enable");
      link.code = on ? "preview" : undefined;
    },
  };
  let error;
  return {
    actions,
    get draft() {
      return draft;
    },
    get error() {
      return error;
    },
    get scene() {
      return sceneControls(
        draft,
        logo,
        link,
        (next) => {
          actions.push("edit");
          draft = next;
        },
        () => actions.push("stop"),
        (s) => {
          error = s;
        },
      );
    },
  };
}
test("Live restores the existing layout, including faders and individual hidden waves", () => {
  const wave = streamLayout.zones.find((z) => z.content === "waveform");
  const draft = {
    ...streamLayout,
    zones: [
      ...streamLayout.zones,
      { ...wave, id: "Hidden", bypassed: true },
      { ...wave, id: "Low", opacity: 0.27 },
    ],
  };
  const old = JSON.stringify(draft);
  const desk = setup(draft, { src: "example.svg", on: false });
  desk.scene.toggle("ticker", true);
  desk.scene.toggle("logo", true);
  desk.scene.toggle("room", true);
  desk.scene.apply("starting-soon");
  assert.deepEqual(desk.scene.visible, {
    room: true,
    waveforms: false,
    djs: false,
    logo: true,
    ticker: false,
    startingSoon: true,
  });
  assert.equal(desk.scene.preset, "starting-soon");
  const saved = snapshot(desk.draft, "simple");
  assert.equal(JSON.stringify(saved).includes("example.svg"), false);
  assert.equal(JSON.stringify(saved).includes("preview"), false);
  desk.scene.apply("live");
  assert.deepEqual(desk.scene.visible, {
    room: true,
    waveforms: true,
    djs: true,
    logo: true,
    ticker: true,
    startingSoon: false,
  });
  assert.deepEqual(desk.draft.zones.slice(0, draft.zones.length), draft.zones);
  assert.deepEqual(scenePreset(saved, "live"), desk.draft);
  assert.deepEqual(sceneTargets(desk.draft), ["Visual"]);
  assert.equal(JSON.stringify(draft), old);
  const imported = readLayout(exportLayout(saved), saved.size).layout;
  assert.equal(
    imported.shaderLogo,
    undefined,
    "a shared layout cannot enable a local logo",
  );
  assert.ok(setup(scenePreset(imported, "live")).scene.visible.ticker);
  desk.scene.toggle("ticker", false);
  desk.scene.apply("starting-soon");
  desk.scene.apply("live");
  assert.equal(desk.scene.visible.ticker, false, "respect a deliberate Off");
});

test("DJs show on every stream until the DJ hides them", () => {
  const shown = (layout) =>
    parseLayout(layout).zones.some((z) => z.content === "djs" && z.opacity > 0);
  const older = {
    ...streamLayout,
    djs: undefined,
    zones: streamLayout.zones.filter((z) => z.content !== "djs"),
  };
  assert.ok(shown(streamLayout) && shown(older));
  // Taking the layer out of the current layout is a choice too.
  assert.ok(!shown({ ...older, djs: true }));
  assert.ok(!shown({ ...older, streamPreset: false }));
  const desk = setup(older);
  assert.equal(desk.scene.visible.djs, true);
  desk.scene.toggle("djs", false);
  assert.equal(desk.scene.visible.djs, false);
  assert.ok(!shown(desk.draft));
  const shared = readLayout(exportLayout(desk.draft), desk.draft.size).layout;
  assert.ok(!shown(shared));
  desk.scene.toggle("djs", true);
  assert.ok(shown(desk.draft));
  // Any other picture gets them from the same switch.
  for (const venue of ["simple", "orbit"]) {
    const plain = setup(fixture(venue));
    assert.equal(plain.scene.visible.djs, false);
    plain.scene.toggle("djs", true);
    assert.ok(shown(plain.draft), venue);
  }
  const intro = setup(older);
  intro.scene.apply("starting-soon");
  assert.ok(!shown(intro.draft));
  intro.scene.apply("live");
  assert.ok(shown(intro.draft));
});

test("scene presets never grant a room invitation and every switch is independent", () => {
  const desk = setup(fixture("simple"));
  const keys = Object.keys(desk.scene.visible);
  for (let n = 0; n < 2; n++)
    for (const key of keys) {
      const before = desk.scene.visible;
      desk.scene.toggle(key, !before[key]);
      assert.deepEqual(
        desk.scene.visible,
        { ...before, [key]: !before[key] },
        key,
      );
    }
  assert.equal(
    desk.draft.zones.filter((z) => z.content === "room-code").length,
    1,
  );
  const locked = setup(streamLayout, undefined, false);
  locked.scene.toggle("room", true);
  assert.equal(locked.draft, streamLayout);
  for (const name of ["starting-soon", "live"]) {
    locked.scene.apply(name);
    assert.equal(locked.scene.visible.room, false);
  }
});

test("scene redraws reuse the layers but read current logo and stream consent", () => {
  const logo = { src: "example.svg", on: false };
  const desk = setup(streamLayout, logo);
  const layers = sceneLayers(desk.draft);
  assert.equal(desk.scene.visible.logo, false);
  desk.scene.apply("live");
  desk.scene.toggle("room", true);
  logo.on = true;
  assert.equal(desk.scene.visible.logo, true);
  assert.equal(desk.scene.visible.room, true);
  assert.equal(sceneLayers(desk.draft), layers);
  assert.deepEqual(desk.actions, ["stop", "enable"]);
  desk.scene.apply("starting-soon");
  assert.notEqual(sceneLayers(desk.draft), layers);
  assert.equal(sceneLayers(desk.draft).soloCredit, false);
  assert.equal(layers.soloCredit, true);
  assert.equal(setup(streamLayout).scene.visible.room, false);
});

test("hidden layers keep their names and inspection order after a save", () => {
  const desk = setup(addRoomCode(streamLayout));
  desk.scene.toggle("room", false);
  desk.scene.toggle("ticker", true);
  desk.scene.apply("starting-soon");
  const saved = snapshot(desk.draft, "simple");
  const index = indexLayers(saved);
  const selected = layerSelection(index, ["LastTrack", "gone", "RoomCode"]);
  assert.deepEqual(selected.picked.map(layerName), ["Last track", "Room code"]);
  assert.equal(selected.primary, index.byId.get("LastTrack"));
  assert.ok(selected.picked.every((z) => z.bypassed));
  assert.ok(isolate(saved, selected.primary.id).zones[0].bypassed);
  assert.equal(selected.canRemove, true);
  const reopened = setup(saved);
  reopened.scene.toggle("room", true);
  assert.deepEqual(reopened.actions, ["edit"]);
  assert.equal(reopened.scene.visible.room, true);
  assert.equal(reopened.scene.visible.ticker, false);
  assert.equal(saved.zones.find((z) => z.id === "RoomCode").bypassed, true);
});

test("packed overlays stay on the front display and leave lighting in its own strip", () => {
  const original = fixture("orbit");
  const desk = setup(original, { src: null, on: false, mark: false });
  for (const key of ["room", "logo", "ticker", "startingSoon", "waveforms"]) {
    desk.scene.toggle(key, true);
    assert.equal(desk.scene.visible[key], true, desk.error || key);
  }
  const layers = parseLayout(snapshot(desk.draft, "orbit")).zones;
  const front = layers.find((z) => z.id === "tv-front");
  assert.deepEqual(desk.draft.zones.at(-1), original.zones.at(-1));
  const added = layers.filter(
    (z) => !original.zones.some((old) => old.id === z.id),
  );
  assert.ok(added.length >= 4);
  for (const z of added) {
    assert.equal(z.rotate, front.rotate);
    assert.ok(z.x >= front.x - 0.001 && z.y >= front.y - 0.001, z.id);
    assert.ok(
      z.x + z.w <= front.x + front.w + 0.001 &&
        z.y + z.h <= front.y + front.h + 0.001,
      z.id,
    );
  }
});

test("a full layout reports the limit without hiding other layers", () => {
  const zones = Array.from({ length: 64 }, (_, i) => ({
    ...streamLayout.zones[0],
    id: "tile" + i,
  }));
  const full = { ...streamLayout, zones };
  const desk = setup(full);
  desk.scene.apply("starting-soon");
  assert.match(desk.error, /Remove a layer/);
  assert.equal(desk.draft, full);
});

const playing = {
  id: "a",
  title: "Test title",
  artist: "Test credit",
  bpm: 120,
  level: 1,
  fader: 1,
  playing: true,
  private: false,
};
function play(guard) {
  const observe = lastTrack(guard);
  return (ms, patch = {}, other = {}) =>
    observe({
      at: 48 * ms,
      count: 1,
      decks: [{ ...playing, ...patch }],
      ...other,
    });
}
function listen(tick, patch = {}, other = {}, start = 0) {
  for (let ms = start; ms <= start + 2200; ms += 100) tick(ms, patch, other);
}
test("a bar on Master qualifies a public track after it leaves the mix", () => {
  const tick = play();
  listen(tick);
  assert.equal(tick(2300, { level: 0 }), undefined);
  assert.equal(tick(2400, { level: 0.85 }), undefined);
  assert.equal(tick(2500, { fader: 0 })?.title, playing.title);
  assert.equal(tick(2600, { id: "b" })?.artist, playing.artist);
  assert.equal(tick(2700, { id: "a", private: true }), undefined);
});
test("silent passages keep the track live and cannot earn an unplayed bar", () => {
  const tick = play();
  listen(tick);
  for (let ms = 2300; ms < 5000; ms += 100)
    assert.equal(tick(ms, { level: 0 }), undefined);
  assert.equal(tick(5000, { assign: 1 }, { cross: -1 })?.title, playing.title);
  assert.equal(tick(5100, { assign: 1 }, { cross: 0 }), undefined);
  const gap = play();
  gap(0);
  gap(100);
  gap(300, { level: 0 });
  gap(3000);
  gap(3100);
  assert.equal(gap(3200, { playing: false }), undefined);
  const stale = play();
  stale(0);
  stale(3100);
  assert.equal(stale(3200, { id: "b" }), undefined);
});
test("a public credit can be revoked after the browser rotates its deck tokens", () => {
  let allowed = true;
  const tick = play(() => () => allowed);
  listen(tick);
  assert.equal(tick(2300, { id: "b" })?.title, playing.title);
  allowed = false;
  assert.equal(tick(2400, { id: "c", private: true }), undefined);
  allowed = true;
  assert.equal(tick(2500, { id: "d" }), undefined);
});
test("preview, private credits, brief crossings and replay never feed the ticker", () => {
  for (const [patch, other] of [
    [{ playing: false }],
    [{ fader: 0 }],
    [{ level: 0.002 }],
    [{ private: true }],
    [{ private: undefined }],
    [{}, { master: 0 }],
    [{}, { review: true }],
  ]) {
    const tick = play();
    listen(tick, patch, other);
    assert.equal(tick(2300, { id: "b" }), undefined);
  }
  const tick = play();
  tick(0);
  tick(250);
  assert.equal(tick(260, { id: "b" }), undefined);
  listen(tick, {}, {}, 300);
  assert.equal(tick(2600, { id: "", playing: false })?.title, playing.title);
  assert.equal(tick(100, { id: "c" }), undefined);
});
