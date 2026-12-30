import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { URL } from "node:url";
import { parseLayout } from "../src/stage-layout.ts";
import {
  addMark,
  addRoomCode,
  editableLayout,
  layoutAfterEdit,
  toUV,
  pixels,
  editZones,
  dragZones,
  snapDrag,
  duplicateLayers,
  isolate,
  moveLayer,
  assignContent,
} from "../src/visual-geometry.ts";
import { exportLayout, readLayout, relink } from "../src/visual-exchange.ts";
import { assign, sceneTargets } from "../src/visual-show.ts";

const orbit = JSON.parse(
  readFileSync(new URL("../src/stage-orbit.json", import.meta.url)),
);
test("a room layer preserves the current composition and travels without an invitation", () => {
  const full = {
    name: "Example",
    size: [1280, 720],
    zones: [{ id: "background", content: "blank", rect: [0, 0, 1280, 720] }],
  };
  for (const source of [full, orbit]) {
    const scene = addRoomCode(source);
    assert.deepEqual(
      scene.zones.filter((z) => z.content !== "room-code"),
      source.zones,
    );
    const link = scene.zones.find((z) => z.content === "room-code");
    assert.equal(link.content, "room-code");
    assert.equal(link.join, false);
    assert.ok(!sceneTargets(scene).includes(link.id));
    assert.deepEqual(assign(scene, [link.id], "+lens"), scene);
    const parsed = parseLayout(scene);
    const front = parsed.zones.find((z) => z.id === "tv-front");
    const r = parsed.zones.find((z) => z.id === link.id);
    if (front) {
      assert.equal(r.rotate, front.rotate);
      assert.equal(parsed.zones.at(-1).id, "dmx");
      assert.ok(r.x >= front.x && r.x + r.w <= front.x + front.w);
      assert.ok(r.y >= front.y && r.y + r.h <= front.y + front.h);
      assert.throws(
        () => editZones(scene, [link.id], { rect: [1720, 0, 120, 72] }),
        /DMX strip/,
      );
    }
    const { layout, ids } = duplicateLayers(scene, [link.id]);
    const dirty = editZones(layout, ids, {
      join: true,
      code: "x".repeat(6),
      room: "a".repeat(64),
      listenerRoom: "a".repeat(64),
    });
    const shared = exportLayout(dirty);
    const received = readLayout(shared, scene.size).layout;
    assert.deepEqual(
      received.zones
        .filter((z) => z.content === "room-code")
        .map((z) => z.join),
      [false, true],
    );
    assert.ok(!JSON.stringify([received, shared]).includes("a".repeat(64)));
    assert.ok(received.zones.every((z) => !Object.hasOwn(z, "code")));
    assert.throws(() => editZones(scene, [link.id], { join: "true" }), /join/);
  }
});

test("old marks keep their setting until edited, then travel with the layout", () => {
  const base = { id: "Selecta", content: "shader", rect: [0, 0, 1280, 720] };
  const wave = {
    id: "strip",
    overlay: true,
    content: "waveform",
    rect: [0, 0, 1280, 90],
  };
  const old = { name: "Layers", size: [1280, 720], zones: [base, wave] };
  assert.equal(editableLayout(old, false), old);
  assert.equal(editableLayout(orbit, true), orbit);
  const editor = editableLayout(old, true);
  assert.equal(editor.zones.length, 3);
  const mark = editor.zones.at(-1);
  assert.equal(mark.id, "Selecta1");
  assert.equal(mark.content, "mark");
  assert.deepEqual(
    layoutAfterEdit(
      old,
      editor,
      editZones(editor, ["strip"], { waveBackground: 0 }),
    ),
    { ...old, zones: [base, { ...wave, waveBackground: 0 }] },
  );
  assert.equal(parseLayout(isolate(old, "strip")).cornerMark, false);
  const moved = dragZones(editor, [mark.id], -120, -120, false);
  const resized = layoutAfterEdit(
    old,
    editor,
    dragZones(moved, [mark.id], 50, 60, true),
  );
  assert.deepEqual(
    resized.zones.at(-1).rect,
    mark.rect.map((n, i) => n + [-120, -120, 50, 60][i]),
  );
  assert.equal(parseLayout(resized).cornerMark, false);
  assert.equal(editableLayout(resized, true), resized);
  assert.ok(!sceneTargets(resized).includes(mark.id));
  assert.deepEqual(assign(resized, [mark.id], "+lens"), resized);
  assert.deepEqual(
    readLayout(exportLayout(resized), resized.size).layout.zones,
    resized.zones,
  );
  const lower = layoutAfterEdit(old, editor, moveLayer(editor, mark, -1));
  assert.equal(lower.zones[1], mark);
  assert.equal(lower.cornerMark, false);
  const removed = layoutAfterEdit(old, editor, { ...editor, zones: old.zones });
  assert.equal(editableLayout(removed, true), removed);
  assert.equal(
    readLayout(exportLayout(removed), removed.size).layout.cornerMark,
    false,
  );
  assert.deepEqual(addMark(removed), editor);
  assert.equal(old.zones.length, 2);
});
test("Unity UVs start at bottom left and round-trip fractional pixels", () => {
  assert.deepEqual(toUV([0, 0, 960, 540], orbit.size), [0, 0.5, 0.5, 1]);
  for (const rect of [
    ...orbit.zones.map((z) => z.rect),
    [3.25, 10.5, 220.8, 334.6],
  ]) {
    const result = pixels({ uv: toUV(rect, orbit.size) }, orbit.size);
    result.forEach((n, i) => assert.ok(Math.abs(n - rect[i]) < 1e-9));
  }
});
test("geometry edits replace the other unit and keep the template intact", () => {
  const next = editZones(orbit, ["tv-1"], { uv: [0, 0.5, 0.1, 1] });
  assert.equal(next.zones[0].rect, undefined);
  const moved = dragZones(next, ["tv-1"], 20, 10, false);
  assert.deepEqual(moved.zones[0].rect, [20, 10, 192, 540]);
  assert.equal(moved.zones[0].uv, undefined);
  assert.deepEqual(orbit.zones[0].rect, [0, 0, 344, 774]);
  assert.equal(moved.zones[1], orbit.zones[1]);
});
test("group drags clamp as a unit and resize respects inset and DMX", () => {
  const moved = dragZones(orbit, ["tv-1", "tv-2"], -100, 900, false);
  assert.deepEqual(
    moved.zones.slice(0, 2).map((z) => z.rect),
    [
      [0, 306, 344, 774],
      [352, 306, 344, 774],
    ],
  );
  assert.deepEqual(
    dragZones(orbit, ["tv-front"], 999, 999, true).zones[4].rect,
    [1408, 0, 304, 1080],
  );
  const inset = editZones(orbit, ["tv-1"], { inset: 5 });
  assert.deepEqual(
    dragZones(inset, ["tv-1"], -900, -900, true).zones[0].rect,
    [0, 0, 20, 20],
  );
});
test("invalid edits never enter undo history and DMX remains black", () => {
  assert.throws(
    () => editZones(orbit, ["tv-1"], { rect: [-1, 0, 344, 774] }),
    /outside/,
  );
  assert.throws(() => editZones(orbit, ["dmx"], { content: "show" }), /DMX/);
  assert.throws(
    () => editZones(orbit, ["tv-front"], { rect: [1419, 0, 294, 904] }),
    /DMX/,
  );
  assert.throws(
    () => editZones(orbit, ["tv-1"], { uv: [0, 0.9, 0.1, 0.7] }),
    /area/,
  );
});
test("retired name plates never become preview or export targets", () => {
  const base = { id: "screen", content: "shader", rect: [0, 0, 1280, 720] };
  const credit = { id: "credit", content: "badge" };
  const clip = {
    id: "top",
    content: "clip",
    rect: [0, 0, 800, 400],
    src: "clip.webm",
    mask: "mask.webm",
    opacity: 0.75,
  };
  const layout = { size: [1280, 720], zones: [base, credit, clip] };
  assert.equal(isolate(layout, "credit"), undefined);
  assert.equal(isolate(layout, "removed"), undefined);
  assert.equal(isolate(layout, "top").zones[0].src, clip.src);
  assert.deepEqual(moveLayer(layout, clip, -1).zones, [clip, credit, base]);
  assert.equal(moveLayer(layout, credit, 1), layout);
  assert.equal(moveLayer(layout, base, -1), layout);
  const shared = exportLayout(layout);
  assert.deepEqual(
    shared.layout.zones.map((z) => z.id),
    ["screen", "top"],
  );
  assert.equal(shared.layout.zones[1].opacity, clip.opacity);
  assert.deepEqual(readLayout(shared, layout.size).slots, [
    "media-1.webm",
    "media-2.webm",
  ]);
  assert.deepEqual(layout.zones, [base, credit, clip]);
});
test("isolated previews unfold the front and rejoin both ring pieces in order", () => {
  const front = parseLayout(isolate(orbit, "tv-front"));
  assert.deepEqual([front.w, front.h, front.zones[0].rotate], [904, 294, 0]);
  const ring = parseLayout(isolate(orbit, "ring-b"));
  assert.deepEqual([ring.w, ring.h], [2368, 84]);
  assert.deepEqual(
    ring.zones.map((z) => [z.id, z.x, z.part]),
    [
      ["ring-a", 0, 0],
      ["ring-b", 1184, 1],
    ],
  );
});
test("content edits preserve private titles, grouping and individual deck order", () => {
  const ids = ["deck-1", "deck-2", "deck-3", "deck-4"];
  const grouped = editZones(orbit, ids, { group: "Players", titles: "never" });
  const clip = assignContent(grouped, ids, "clip", "track.webm");
  const restored = assignContent(clip, ids, "deck");
  assert.deepEqual(
    restored.zones
      .filter((z) => z.group === "Players")
      .map((z) => [z.deck, z.titles, z.src]),
    [3, 1, 2, 4].map((n) => [n, "never", undefined]),
  );
  assert.equal(clip.zones[6].src, "track.webm");
});
test("matching Orbit media joins by ID even without part metadata and keeps each flip", () => {
  for (const [kind, file] of [
    ["clip", "stage.webm"],
    ["image", "logo.png"],
  ]) {
    const pair = assignContent(orbit, ["ring-a", "ring-b"], kind, file);
    const reversed = editZones(pair, ["ring-a", "ring-b"], (z) => ({
      part: undefined,
      parts: undefined,
      flip: z.id === "ring-a" ? "h" : "v",
    }));
    reversed.zones.reverse();
    const ring = parseLayout(isolate(reversed, "ring-b"));
    assert.deepEqual(
      ring.zones.map((z) => [z.id, z.x, z.flip, z.src]),
      [
        ["ring-a", 0, "h", file],
        ["ring-b", 1184, "v", file],
      ],
    );
    const separate = editZones(reversed, ["ring-a"], { src: "other-" + file });
    assert.deepEqual(
      isolate(separate, "ring-b").zones.map((z) => z.id),
      ["ring-b"],
    );
    const unrelated = assignContent(reversed, ["tv-1"], kind, file);
    assert.deepEqual(
      isolate(unrelated, "tv-1").zones.map((z) => z.id),
      ["tv-1"],
    );
  }
});

const scene = {
  name: "Test",
  size: [800, 400],
  zones: [
    {
      id: "Logo1",
      rect: [20, 30, 80, 60],
      content: "image",
      src: "brand.png",
      inset: 0,
      overlay: true,
      stack: ["mirror", "bloom"],
      mask: "mask.webm",
    },
    { id: "Logo2", rect: [220, 130, 100, 80], content: "blank", inset: 0 },
  ],
};
test("snap moving edges, centers and resize handles, with a free drag override", () => {
  const drag = (x, y, r = false, t = 6) =>
    snapDrag(scene, ["Logo1"], x, y, r, t);
  assert.deepEqual(drag(117, 39).layout.zones[0].rect, [140, 70, 80, 60]);
  assert.deepEqual(drag(117, 39).guides, [220, 130]);
  assert.deepEqual(
    drag(117, 39, false, 0).layout.zones[0].rect,
    [137, 69, 80, 60],
  );
  assert.deepEqual(drag(342, 0).layout.zones[0].rect, [360, 30, 80, 60]);
  assert.deepEqual(
    drag(121, 41, true).layout.zones[0].rect,
    [20, 30, 200, 100],
  );
  assert.deepEqual(drag(113, 0).layout.zones[0].rect, [133, 30, 80, 60]);
  assert.deepEqual(
    snapDrag(scene, ["Logo1", "Logo2"], -18, -26, false, 6).layout.zones.map(
      (z) => z.rect,
    ),
    [
      [0, 0, 80, 60],
      [200, 100, 100, 80],
    ],
  );
});
test("duplicate in stack order, preserve settings, keep copies independent and protect Orbit", () => {
  const copy = duplicateLayers(scene, ["Logo2", "Logo1"]);
  assert.deepEqual(copy.ids, ["Logo3", "Logo4"]);
  assert.deepEqual(copy.layout.zones[2].rect, [36, 46, 80, 60]);
  assert.equal(copy.layout.zones[2].mask, "mask.webm");
  copy.layout.zones[2].stack.pop();
  assert.equal(scene.zones[0].stack.length, 2);
  assert.throws(() => duplicateLayers(orbit, ["tv-1"]));
  assert.throws(() =>
    duplicateLayers({ ...scene, zones: Array(64).fill(scene.zones[0]) }, [
      "Logo1",
    ]),
  );
});

test("a webcam layer travels with its look and never with its camera", () => {
  const look = {
    shape: "logo",
    zoom: 1.6,
    panX: 0.2,
    panY: -0.3,
    mirror: true,
    border: 0.02,
    borderColor: "deck",
    glow: 0.5,
    key: "#00ff00",
    keyStrength: 0.5,
    opacityBand: "bass",
    stack: ["bloom"],
  };
  const booth = {
    name: "Booth",
    size: [1280, 720],
    zones: [
      {
        id: "Webcam1",
        rect: [900, 40, 320, 180],
        content: "webcam",
        src: "my-crew.png",
        overlay: true,
        ...look,
        // Planted: none of this may leave.
        camera: "HD Webcam C920",
        deviceId: "f00d",
        label: "HD Webcam C920",
      },
      {
        id: "Webcam2",
        rect: [0, 0, 100, 100],
        content: "webcam",
        src: "old-logo.png",
      },
    ],
  };
  const file = JSON.stringify(exportLayout(booth));
  for (const word of ["C920", "f00d", "my-crew", "old-logo"])
    assert.ok(!file.includes(word), word);
  const read = readLayout(JSON.parse(file), [1280, 720]);
  assert.deepEqual(read.slots, ["media-1.png"]);
  const here = relink(read.layout, { "media-1.png": "their.png" }, [
    "their.png",
  ]);
  const [first, second] = here.zones;
  assert.equal(first.src, "their.png");
  assert.equal(second.src, undefined);
  for (const [key, value] of Object.entries(look))
    assert.deepEqual(first[key], value, key);
  parseLayout(here);
});
test("crop, move and a change of content keep a webcam layer valid", () => {
  const made = assignContent(orbit, ["tv-front"], "webcam");
  const zone = parseLayout(made).zones.find((z) => z.id === "tv-front");
  assert.equal(zone.content, "webcam");
  const cropped = editZones(made, ["tv-front"], { zoom: 2, panX: 1 });
  assert.equal(parseLayout(cropped).zones[4].zoom, 2);
  assert.throws(() => editZones(made, ["tv-front"], { zoom: 9 }), /zoom/);
  // A logo cut-out has no meaning for the next content of this surface.
  const logo = editZones(made, ["tv-front"], { shape: "logo", src: "a.png" });
  const text = assignContent(logo, ["tv-front"], "webcam");
  assert.equal(text.zones[4].shape, undefined);
  parseLayout(text);
});
