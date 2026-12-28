import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { exportLayout, readLayout, relink } from "../../src/visual-exchange.ts";
import { installVisualMedia } from "../../src/visual-media.ts";
import { loadVenue, type VisualScene } from "../../src/visual-show.ts";
import type { Asset } from "../src/visual-assets.ts";
import { editVisuals, emptyVisuals } from "../src/visual-inventory.ts";
import { layoutDownload } from "../src/visual-store.ts";

function screen(content = "show", overrides = {}): VisualScene {
  return {
    name: "Scene",
    size: [1280, 720],
    zones: [{ id: "main", content, rect: [0, 0, 1280, 720], ...overrides }],
  };
}
const stock = (venue: "simple" | "orbit") =>
  JSON.parse(
    readFileSync(
      new URL("../../src/stage-" + venue + ".json", import.meta.url),
      "utf8",
    ),
  ) as VisualScene;
const orbit = stock("orbit");
const file: Asset = {
  stem: "frame",
  extension: "png",
  blob: new Blob(["frame"], { type: "image/png" }),
};
const take = { action: "take", venue: "simple", layout: screen(), fadeMs: 500 };
function visuals() {
  const state = emptyVisuals();
  const files = new Map<string, Blob>();
  function edit(command: Record<string, unknown>, assets?: Asset[]) {
    return editVisuals(
      state,
      command,
      (name, blob) => {
        if (blob) files.set(name, blob);
        else files.delete(name);
      },
      assets,
    );
  }
  return { state, files, edit };
}

test("the stock layouts can be saved as drafts and taken without any local files", () => {
  const { state, edit } = visuals();
  const library = {
    simple: loadVenue("simple", state, stock("simple")),
    orbit: loadVenue("orbit", state, orbit),
  };
  edit({ action: "save", library });
  for (const venue of ["simple", "orbit"] as const) {
    const layout = state.library[venue]!.draft;
    edit({ ...take, venue, layout });
    assert.deepEqual(state.shows[venue]?.layout, library[venue].draft);
  }
});

test("takes have separate venue revisions and never publish an invalid replacement", () => {
  const { state, edit } = visuals();
  const original = screen();
  edit({ ...take, layout: original, expectedRevision: 0 });
  original.zones[0].content = "blank";
  const first = state.shows.simple;
  assert.equal(first?.layout.zones[0].content, "show");
  assert.equal(first?.fadeMs, 500);
  assert.throws(
    () => edit({ ...take, expectedRevision: 0 }),
    /Program changed/,
  );
  assert.throws(() => edit({ ...take, venue: "orbit" }), /fit/);
  assert.throws(() => edit({ ...take, fadeMs: -1 }), /transition/);
  for (const layout of [
    screen("webcam"),
    screen("window", { id: "laptop" }),
    screen("chrome"),
    screen("image", { src: "missing.png" }),
    screen("clip", { src: "missing.webm" }),
    screen("show", { mask: "missing.png" }),
  ])
    assert.throws(() => edit({ ...take, layout }));
  assert.equal(state.shows.simple, first);
  edit({ ...take, venue: "orbit", layout: orbit, expectedRevision: 0 });
  edit({ ...take, expectedRevision: 1, fadeMs: 0 });
  assert.equal(state.shows.simple?.revision, 2);
  assert.equal(state.shows.orbit?.revision, 1);
  assert.equal(state.shows.simple?.fadeMs, 0);
});

test("drafts preserve missing media and bank metadata until a local replacement is cued", () => {
  const { state, edit, files } = visuals();
  const draft = screen("image", { src: "missing.png" });
  const simple = {
    draft,
    banks: [{ name: "Intro", clips: ["missing.png"] }],
    tags: { "missing.png": "build" },
    bank: 0,
    selected: ["main"],
  };
  edit({ action: "save", library: { simple } });
  assert.deepEqual(state.library.simple, simple);
  assert.throws(() => edit({ ...take, layout: draft }), /Relink/);
  assert.deepEqual(edit({ action: "import" }, [file, file]), [
    "frame.png",
    "frame-2.png",
  ]);
  assert.equal(files.size, 2);
  const replacement = relink(
    draft,
    { "missing.png": "frame.png" },
    state.media,
  );
  edit({ ...take, layout: replacement });
  assert.equal(state.shows.simple?.layout.zones[0].src, "frame.png");
  assert.equal(state.library.simple?.draft.zones[0].src, "missing.png");
  assert.throws(
    () =>
      edit({ action: "save", library: { simple: { ...simple, banks: 1 } } }),
    /draft/,
  );
  assert.deepEqual(state.library.simple, simple);
});

test("named layout edits and draft changes stay independent from Program", () => {
  const { state, edit } = visuals();
  const request = { action: "layout", venue: "simple" };
  edit({
    ...request,
    operation: "create",
    name: "Opening",
    expectedRevision: 0,
    layout: screen(),
  });
  const { id } = state.savedLayouts.items[0];
  edit({
    ...request,
    operation: "rename",
    id,
    name: "Screens",
    expectedRevision: 1,
  });
  assert.equal(state.savedLayouts.items[0].name, "Screens");
  edit({
    ...request,
    operation: "update",
    id,
    layout: screen("blank"),
    expectedRevision: 2,
  });
  assert.equal(state.savedLayouts.items[0].layout.zones[0].content, "blank");
  assert.throws(
    () => edit({ ...request, operation: "delete", id, expectedRevision: 1 }),
    /changed/,
  );
  edit({ ...request, operation: "delete", id, expectedRevision: 3 });
  assert.deepEqual(state.savedLayouts, { revision: 4, items: [] });
  assert.deepEqual(state.shows, {});
  assert.deepEqual(state.library, {});
});

test("logo replacement cleans up only logo blobs, and director edits preserve unrelated settings", () => {
  const { state, edit, files } = visuals();
  edit({ action: "import" }, [file]);
  edit({ action: "logo", pick: true, size: 5, mark: false }, [file]);
  const old = state.logo.src;
  assert.ok(old && files.has(old));
  assert.equal(state.logo.size, 1.3);
  edit({ action: "logo", pick: true }, [file]);
  assert.ok(!files.has(old));
  assert.notEqual(state.logo.src, old);
  edit({ action: "logo", remove: true, on: false });
  assert.deepEqual([...files.keys()], ["frame.png"]);
  assert.deepEqual(state.logo, {
    src: null,
    size: 1.3,
    on: false,
    mark: false,
  });
  edit({
    action: "director",
    scene: "terrain",
    every: 16,
    uses: { tunnel: false },
  });
  edit({ action: "director", scene: "terrain", uses: { logo: true } });
  assert.deepEqual(state.director, {
    scene: "terrain",
    asked: 2,
    every: 16,
    uses: { tunnel: false, logo: true },
  });
  assert.throws(() => edit({ action: "director", every: 7 }), /pace/);
  assert.throws(
    () => edit({ action: "director", uses: { "../bad": true } }),
    /visual/,
  );
  assert.equal(edit({ action: "limit", on: true }), true);
  assert.equal(state.director.every, 16);
});

test("local MP4 clips work in browser layouts and layout downloads are portable and sanitized", async () => {
  const dispose = installVisualMedia(async () => undefined);
  try {
    const { state, edit } = visuals();
    edit({ action: "import" }, [
      {
        ...file,
        extension: "mp4",
        blob: new Blob(["clip"], { type: "video/mp4" }),
      },
    ]);
    const layout = screen("clip", { src: "frame.mp4" });
    edit({ ...take, layout });
    assert.equal(state.shows.simple?.layout.zones[0].src, "frame.mp4");
    assert.throws(
      () => edit({ ...take, layout: screen("show", { mask: "frame.mp4" }) }),
      /mask/,
    );
    const blob = layoutDownload(exportLayout(layout));
    assert.equal(blob.type, "application/json");
    const json = await blob.text();
    assert.doesNotMatch(json, /frame\.mp4/);
    const parsed = readLayout(JSON.parse(json), layout.size);
    assert.equal(parsed.slots.length, 1);
    assert.equal(parsed.layout.zones[0].content, "clip");
    const privateText = exportLayout(screen("text", { text: "Sample label" }));
    assert.doesNotMatch(
      await layoutDownload(privateText).text(),
      /Sample label/,
    );
    assert.throws(() => layoutDownload({ version: 1 }), /layout/);
  } finally {
    dispose();
  }
});
