import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseLayout } from "../src/stage-layout.ts";
import {
  agentScene,
  assign,
  applyEffects,
  autoCue,
  chooseClip,
  cueOf,
  loadVenue,
  sceneTargets,
  transitionMs,
  validMedia,
  withShader,
} from "../src/visual-show.ts";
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
const live = withShader(orbit, "auto");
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
    ["+wild", "+logo", "+terrain"],
    "+wild",
    { "+terrain": "drop" },
    "drop",
  ),
  "+terrain",
);
const state = loadVenue(
  "orbit",
  {
    media: ["a.webm"],
    layouts: { "eclipse-orbit": edited },
    shows: { orbit: { revision: 1, layout: orbit, fadeMs: 0 } },
  },
  orbit,
);
assert.equal(state.draft.zones[0].content, "clip");
assert.equal(state.program.layout.zones[0].content, "show");
assert.equal(state.banks[0].clips[0], "a.webm");
assert.equal(transitionMs("fade", 120), 500);
assert.equal(transitionMs("fade", 0), 500);
assert.equal(transitionMs("cut", 120), 0);
const m = { beat: 63, bpm: 174, playing: true, energy: 0.5, build: 0, drop: 0 };
assert.equal(autoCue(undefined, m), null);
assert.equal(autoCue(m, { ...m, beat: 64, drop: 1 }), "drop");
assert.equal(autoCue(m, { ...m, beat: 64, playing: false }), null);
assert.equal(autoCue(m, { ...m, beat: 128 }), null);
assert.equal(autoCue(m, { ...m, beat: 64, energy: 0.1 }), "breakdown");
assert.equal(chooseClip(["a", "b", "c"], "a", { c: "drop" }, "drop"), "c");
assert.equal(chooseClip(["a", "b"], "a", { a: "drop" }, "drop"), "b");
assert.equal(chooseClip(["a"], "a", {}, "build"), undefined);
console.log(
  "Visuals: isolated draft, Orbit protection, media, transitions and phrase cues passed",
);

assert.equal(
  autoCue({ ...m, deckId: "a" }, { ...m, beat: 64, deckId: "b" }),
  null,
);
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
