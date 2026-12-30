import assert from "node:assert/strict";
import console from "node:console";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { parseLayout } from "../src/stage-layout.ts";
import { clockFor } from "../src/stage-live.ts";
import { analyse, music } from "../src/stage-music.ts";
import {
  agentScene,
  assign,
  applyEffects,
  autoCue,
  chooseClip,
  cueOf,
  footage,
  hasWebcam,
  introducesCapture,
  loadVenue,
  sceneTargets,
  surfacesOf,
  transitionMs,
  validMedia,
} from "../src/visual-show.ts";
const { structuredClone } = globalThis;
const orbit = JSON.parse(
  readFileSync(new URL("../src/stage-orbit.json", import.meta.url)),
);
const ids = sceneTargets(orbit);
assert.equal(ids.length, 7);
const edited = assign(orbit, ids, "eclipse-v1.webm");
assert.equal(edited.zones.filter((z) => z.content === "clip").length, 7);
assert.equal(orbit.zones[0].content, "show");
assert.equal(edited.zones.at(-1).content, "blank");
assert.deepEqual(
  edited.zones.filter((z) => z.content === "deck").map((z) => z.deck),
  [3, 1, 2, 4],
);
parseLayout(edited);
const media = assign(edited, ["tv-2"], "still.png");
const group = ["tv-1", "tv-2", "deck-1", "dmx", "laptop"];
const reactive = applyEffects(media, group, {
  effects: "impact",
  intensity: 1,
  flashes: true,
});
assert.deepEqual(
  parseLayout(reactive)
    .zones.filter((z) => z.flashes)
    .map((z) => z.id),
  ["tv-1", "tv-2"],
);
assert.equal(media.zones[0].effects, undefined);
assert.equal(reactive.zones[0].src, "eclipse-v1.webm");
assert.equal(reactive.zones[1].src, "still.png");
assert.equal(
  assign(reactive, group.slice(0, 2), "next.webm").zones[0].effects,
  "impact",
);
const cleared = applyEffects(reactive, group, { effects: "off" });
assert.equal(parseLayout(cleared).zones[0].flashes, false);
assert.equal(parseLayout(cleared).zones[0].effects, "off");
assert.equal(applyEffects(orbit, group, { effects: "prism" }), orbit);
assert.equal(assign(orbit, ["dmx"], "cover.png").zones.at(-1).content, "blank");
assert.equal(assign(orbit, ["tv-1"], "cover.png").zones[0].content, "image");
assert.equal(validMedia("../file.webm"), false);
// Shader scenes are cued like clips.
const live = assign(orbit, ids, "+auto");
const shown = parseLayout(live).zones.filter((z) => z.content === "shader");
assert.equal(shown.length, 7);
assert.ok(shown.every((z) => z.scene === "auto" && z.intensity === 1));
assert.deepEqual(
  shown.map((z) => [z.part, z.parts]),
  [
    [0, 4],
    [1, 4],
    [2, 4],
    [3, 4],
    [0, 1],
    [0, 2],
    [1, 2],
  ],
);
// A packed clip layout used alternating turns to fill four upright TVs.
// Switching it to a visual used to turn four copies of the whole picture.
{
  const old = structuredClone(edited);
  for (const [i, z] of old.zones.slice(0, 4).entries()) {
    delete z.style;
    delete z.variant;
    z.rotate = i % 2 ? 270 : 90;
  }
  const legacy = structuredClone(old);
  for (const z of legacy.zones.slice(0, 5)) {
    delete z.src;
    z.content = "shader";
    z.scene = "auto";
  }
  const geometry = (s) =>
    parseLayout(s)
      .zones.slice(0, 5)
      .map((z) => [z.rotate, z.lw, z.lh, z.part, z.parts]);
  const upright = geometry(live);
  assert.deepEqual(geometry(legacy), upright);
  const restored = loadVenue(
    "orbit",
    {
      media: [],
      layouts: {},
      shows: { orbit: { layout: legacy, revision: 3, fadeMs: 0 } },
    },
    orbit,
  );
  assert.equal(restored.program.layout.zones[2].rotate, 0);
  assert.equal(restored.draft.zones[1].style, "pillar");
  const fresh = assign(old, ids, "+auto");
  assert.deepEqual(geometry(fresh), upright);
  assert.equal(fresh.zones[4].rotate, 90);
  assert.equal(geometry(old)[0][0], 90);
  const one = assign(old, ["tv-2"], "+ink");
  assert.deepEqual(geometry(one)[1], [0, 344, 774, 0, 1]);
  assert.deepEqual(one.zones[0], old.zones[0]);
  assert.deepEqual(geometry(assign(one, ids, "+ink")), upright);
  const mixed = structuredClone(legacy);
  mixed.zones[0].scene = "ink";
  assert.equal(geometry(mixed)[0][4], 1);
  const custom = structuredClone(legacy);
  custom.zones[1].rotate = 180;
  assert.equal(geometry(custom)[0][0], 90);
  custom.zones[1].rotate = 270;
  custom.zones[1].rect[0] += 1;
  assert.equal(geometry(custom)[0][0], 90);
  assert.equal(legacy.zones[0].rotate, 90);
}
// A tile goes to the selected screens, and on one screen under its layers.
assert.deepEqual(surfacesOf(orbit, ["tv-1", "deck-1"], "orbit"), ["tv-1"]);
{
  const zone = (id, content, more) => ({
    id,
    content,
    rect: [0, 0, 9, 9],
    ...more,
  });
  const layered = {
    zones: [
      zone("base", "clip", { src: "a.webm" }),
      zone("wave", "waveform", { overlay: true }),
    ],
  };
  assert.deepEqual(surfacesOf(layered, ["wave"], "simple"), ["base"]);
  const drawn = zone("live", "shader", { scene: "auto" });
  const both = { zones: [...layered.zones, drawn] };
  assert.deepEqual(surfacesOf(both, ["base"], "simple"), ["live"]);
}
const pair = assign(edited, ["tv-2", "tv-3", "deck-1x"], "+liquid");
assert.deepEqual(
  pair.zones.slice(0, 4).map((z) => [cueOf(z), z.part, z.parts]),
  [
    ["eclipse-v1.webm", undefined, undefined],
    ["+liquid", 0, 2],
    ["+liquid", 1, 2],
    ["eclipse-v1.webm", undefined, undefined],
  ],
);
assert.equal(assign(live, ["dmx"], "+liquid").zones.at(-1).content, "blank");
const calmer = applyEffects(live, ids, { intensity: 0.3 });
assert.ok(
  calmer.zones.every((z) => z.content !== "shader" || z.intensity === 0.3),
);
assert.equal(applyEffects(live, ids, { effects: "prism" }), live);
assert.equal(
  assign(calmer, ids, "+logo").zones[0].intensity,
  0.3,
  "a new scene keeps the strength",
);
assert.equal(
  parseLayout(assign(calmer, ids, "a.webm")).zones[0].intensity,
  0.65,
);
assert.equal(
  parseLayout(assign(reactive, ["tv-1"], "+logo")).zones[0].intensity,
  1,
  "footage strength does not hold a shader back",
);
assert.equal(
  chooseClip(
    ["+ink", "+logo", "+terrain"],
    "+ink",
    { "+terrain": "drop" },
    "drop",
  ),
  "+terrain",
);
const state = loadVenue(
  "orbit",
  {
    media: ["a.webm"],
    layouts: {},
    shows: { orbit: { revision: 1, layout: orbit, fadeMs: 0 } },
  },
  orbit,
);
assert.equal(state.draft.zones[0].content, "show");
assert.equal(state.program.layout.zones[0].content, "show");
assert.equal(state.banks[0].clips[0], "a.webm");
{
  const plate = { id: "plate", content: "badge" };
  const draft = { ...orbit, zones: [plate, ...orbit.zones] };
  const restored = loadVenue(
    "orbit",
    {
      media: [],
      layouts: {},
      shows: {},
      library: {
        orbit: { ...state, draft, selected: ["plate", "dmx", "tv-front"] },
      },
    },
    orbit,
  );
  assert.deepEqual(restored.selected, ["tv-front"]);
  assert.deepEqual(sceneTargets(restored.draft), sceneTargets(orbit));
  assert.equal(restored.draft.zones[0], plate);
}
assert.equal(transitionMs("fade", 120), 500);
assert.equal(transitionMs("fade", 0), 500);
assert.equal(transitionMs("cut", 120), 0);
assert.equal(transitionMs(0.5, 120), 250);
assert.equal(transitionMs(2, 174), 690);
assert.equal(transitionMs(4, 0), 2000);
assert.equal(transitionMs(4, 10), 10000);
const m = {
  beat: 63,
  p64: 63,
  bpm: 174,
  playing: true,
  energy: 0.5,
  build: 0,
  drop: 0,
};
const next = { ...m, beat: 64, p64: 0 };
assert.equal(autoCue(undefined, m), null);
assert.equal(autoCue(m, { ...next, drop: 1 }), "drop");
assert.equal(autoCue(m, { ...next, playing: false }), null);
assert.equal(autoCue(m, { ...next, beat: 128 }), null);
assert.equal(autoCue(m, { ...next, energy: 0.1 }), "breakdown");
assert.equal(chooseClip(["a", "b", "c"], "a", { c: "drop" }, "drop"), "c");
assert.equal(chooseClip(["a", "b"], "a", { a: "drop" }, "drop"), "b");
assert.equal(chooseClip(["a"], "a", {}, "build"), undefined);
// The same track can have short and long phrases. Only the marked beats
// should trigger Auto, even when several phrases cross a 64-beat boundary.
{
  const beat = (48000 * 60) / 174;
  const starts = [16];
  for (const beats of [32, 48, 60, 64, 96, 8, 16, 48])
    starts.push(starts.at(-1) + beats);
  const track = {
    id: "auto",
    bpm: 174,
    beat,
    grid: 0,
    length: 512 * beat,
    level: 0.7,
    playing: true,
    loop_in: 0,
    loop_out: 0,
    heard: true,
    drop: 0,
    lines: starts.map((n) => n * beat),
  };
  const changes = [];
  let before;
  for (let t = 0; t * 48 < track.length; t += 33) {
    const pos = t * 48;
    analyse(music, {
      t,
      count: 1,
      master: 0.7,
      cross: 0.5,
      view: () => ({ ...track, pos }),
    });
    const now = clockFor(music, true);
    if (autoCue(before, now)) changes.push(Math.round(pos / beat));
    before = now;
  }
  assert.deepEqual(changes, starts);
}
console.log(
  "Visuals: isolated draft, Orbit protection, media, transitions and phrase cues passed",
);

assert.equal(autoCue({ ...m, deckId: "a" }, { ...next, deckId: "b" }), null);
assert.throws(
  () =>
    loadVenue(
      "simple",
      {
        media: [],
        layouts: {},
        shows: {},
        library: { simple: { banks: "bad" } },
      },
      orbit,
    ),
  /Invalid saved/,
);
const { stillOnCue } = await import("../src/visual-show.ts");
assert.equal(stillOnCue(m, { ...m, beat: 63.35 }, 120), true);
assert.equal(stillOnCue(m, { ...m, playing: false }, 90), false);
assert.equal(stillOnCue(m, { ...m, beat: 64.3 }, 700), false);
assert.equal(stillOnCue(m, { ...m, beat: 63.1 }, 2500), false);

const request = { venue: "orbit", name: "show", action: "take" };
const inventory = { layouts: { show: edited }, media: ["eclipse-v1.webm"] };
assert.equal(agentScene(request, inventory).layout, edited);
assert.throws(() => agentScene({ ...request, venue: "simple" }, inventory));
assert.throws(() => agentScene({ ...request, name: "toString" }, inventory));
assert.throws(() => agentScene({ ...request, action: "import" }, inventory));
assert.throws(() => agentScene({ ...request, fadeMs: -1 }, inventory));
assert.throws(() => agentScene(request, { ...inventory, media: [] }));
assert.throws(() =>
  agentScene(request, {
    ...inventory,
    layouts: {
      show: { ...edited, zones: [{ ...edited.zones[0], content: "window" }] },
    },
  }),
);

// Next, Auto and the clip bank never put a clip where the DJ is.
const booth = {
  name: "Booth",
  size: [1280, 720],
  zones: [
    { id: "main", rect: [0, 0, 1280, 720], content: "show" },
    {
      id: "Webcam1",
      rect: [900, 40, 320, 180],
      content: "webcam",
      shape: "logo",
      src: "crew.png",
      overlay: true,
    },
  ],
};
const inBooth = { layouts: { booth }, media: ["crew.png"] };
assert.deepEqual(sceneTargets(booth), ["main"]);
for (const cue of ["next.webm", "+liquid"]) {
  const after = assign(booth, ["main", "Webcam1"], cue);
  assert.equal(cueOf(after.zones[0]), cue);
  assert.equal(after.zones[1], booth.zones[1]);
}
assert.equal(cueOf(booth.zones[1]), undefined, "its logo is not a clip");
assert.deepEqual(
  footage(booth, ["main", "Webcam1"]).map((z) => z.id),
  ["Webcam1"],
);
assert.equal(hasWebcam(booth), true);
assert.equal(hasWebcam(orbit), false);
assert.equal(hasWebcam(undefined), false);
for (const kind of ["webcam", "window", "spout"]) {
  const visible = { zones: [{ id: "laptop", content: kind }] };
  const hidden = { zones: [{ ...visible.zones[0], bypassed: true }] };
  assert.equal(introducesCapture(visible, hidden, kind), true);
  const transparent = { zones: [{ ...visible.zones[0], opacity: 0 }] };
  assert.equal(introducesCapture(visible, transparent, kind), true);
  assert.equal(introducesCapture(transparent, visible, kind), false);
  assert.equal(introducesCapture(hidden, undefined, kind), true);
  assert.equal(introducesCapture(hidden, visible, kind), false);
  assert.equal(introducesCapture(hidden, hidden, kind), false);
  assert.equal(introducesCapture(visible, visible, kind), false);
}
for (const action of ["preview", "take"])
  assert.throws(
    () => agentScene({ venue: "simple", name: "booth", action }, inBooth),
    /webcam/,
  );
