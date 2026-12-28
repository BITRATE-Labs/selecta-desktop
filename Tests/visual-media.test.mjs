import test from "node:test";
import assert from "node:assert/strict";
import {
  installVisualMedia,
  isVisualClip,
  visualPreview,
} from "../src/visual-media.ts";
import { assign, loadVenue, validMedia } from "../src/visual-show.ts";
import {
  exportLayout,
  readLayout,
  relink,
  slotFilter,
} from "../src/visual-exchange.ts";

const stage = "http://127.0.0.1:12345/" + "ab".repeat(16) + "/";
const scene = {
  name: "Template",
  size: [1280, 720],
  zones: [{ id: "main", content: "show", rect: [0, 0, 1280, 720] }],
};
function preview(file, base = stage, logo = false) {
  const shown = [];
  const close = visualPreview(file, base, logo, (url) => {
    shown.push(url);
  });
  return { shown, close };
}

test("desktop previews use the local Stage only, including its checked SVG logos", () => {
  assert.equal(validMedia("clip.mp4"), false);
  assert.throws(() => assign(scene, ["main"], "clip.mp4"), /supported/);
  assert.deepEqual(preview("Loop_1.webm").shown, [stage + "media/Loop_1.webm"]);
  assert.deepEqual(preview("still.jpg").shown, [stage + "image/still.jpg"]);
  assert.deepEqual(preview("mark.svg", stage, true).shown, [
    stage + "image/mark.svg",
  ]);
  assert.deepEqual(preview("mark.svg").shown, [undefined]);
  assert.deepEqual(preview("loop.webm", stage, true).shown, [undefined]);
  for (const base of ["", "/", "https://example.invalid/", stage + "../"])
    assert.deepEqual(preview("still.png", base).shown, [undefined]);
});

test("browser clips survive assignment and bank loading without broadening filenames", (t) => {
  t.after(installVisualMedia(async () => undefined));
  const file = "Loop_1.mp4";
  const layout = assign(scene, ["main"], file);
  assert.equal(layout.zones[0].content, "clip");
  assert.equal(layout.zones[0].src, file);
  assert.equal(isVisualClip(file, false), false);
  assert.equal(
    assign(layout, ["main"], "photo.jpeg").zones[0].content,
    "image",
  );
  const bad = [
    "../a.mp4",
    "a/b.mp4",
    "a\\b.mp4",
    "a.mp4#x",
    "a.mp4?x",
    ".mp4",
    "https://example.invalid/a.mp4",
    "a".repeat(75) + ".mp4",
  ];
  const media = [file, "still.png", "scene.webm", ...bad];
  const state = loadVenue("simple", { media, shows: {}, layouts: {} }, layout);
  assert.deepEqual(state.banks[0].clips, [file, "still.png", "scene.webm"]);
  for (const name of bad) assert.throws(() => assign(layout, ["main"], name));
});

test("a browser clip slot can be filled on desktop, but a mask never accepts MP4", (t) => {
  const desktop = installVisualMedia(async () => undefined);
  t.after(desktop);
  const draft = assign(scene, ["main"], "local.mp4");
  draft.zones[0].mask = "mask.webm";
  const shared = exportLayout(draft);
  assert.ok(!JSON.stringify(shared).includes("local.mp4"));
  const { layout, slots } = readLayout(shared, scene.size);
  assert.deepEqual(slots, ["media-1.webm", "media-2.webm"]);
  const files = ["replacement.mp4", "loop.webm", "still.png"];
  assert.deepEqual(
    files.filter(slotFilter(layout, slots[0])),
    files.slice(0, 2),
  );
  assert.deepEqual(files.filter(slotFilter(layout, slots[1])), ["loop.webm"]);
  const picks = { [slots[0]]: files[0], [slots[1]]: files[1] };
  assert.equal(relink(layout, picks, files).zones[0].src, files[0]);
  assert.throws(() =>
    relink(layout, { ...picks, [slots[1]]: files[0] }, files),
  );
  draft.zones[0].mask = "mask.mp4";
  assert.throws(() => exportLayout(draft), /mask/i);
  desktop();
  const copy = readLayout(shared, scene.size);
  assert.throws(() => relink(copy.layout, picks, files));
  const webm = relink(copy.layout, { ...picks, [slots[0]]: files[1] }, files);
  assert.equal(webm.zones[0].src, files[1]);
});

test("a browser preview never falls back to a network URL or opens a path", async (t) => {
  const reads = [];
  let released = 0;
  t.after(
    installVisualMedia(async (name) => {
      reads.push(name);
      if (name === "missing.png") return;
      if (name === "error.png") throw Error("No storage");
      return {
        url: name === "bad.png" ? "https://example.invalid/" : "blob:local",
        release() {
          released++;
        },
      };
    }),
  );
  const image = preview("logo.png", stage, true);
  const loop = preview("loop.mp4");
  for (const name of ["missing.png", "error.png", "bad.png", "../logo.png"]) {
    const item = preview(name);
    await Promise.resolve();
    assert.deepEqual(item.shown, [undefined]);
    item.close?.();
  }
  assert.deepEqual(reads, [
    "logo.png",
    "loop.mp4",
    "missing.png",
    "error.png",
    "bad.png",
  ]);
  assert.deepEqual(image.shown, ["blob:local"]);
  assert.deepEqual(loop.shown, ["blob:local"]);
  assert.equal(released, 1);
  image.close();
  loop.close();
  loop.close();
  assert.equal(released, 3);
});

test("closing a tile before storage returns releases the late object URL", async (t) => {
  let released = 0;
  t.after(
    installVisualMedia(async () => ({
      url: "blob:late",
      release() {
        released++;
      },
    })),
  );
  const pending = preview("scene.webm");
  pending.close();
  await Promise.resolve();
  assert.deepEqual(pending.shown, []);
  assert.equal(released, 1);
});
