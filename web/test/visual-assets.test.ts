import assert from "node:assert/strict";
import { resolveObjectURL } from "node:buffer";
import test from "node:test";
import {
  assetName,
  mediaLeases,
  prepareAsset,
  storedBlob,
} from "../src/visual-assets.ts";
import { visualMedia, visualCommand } from "../src/visual-store.ts";

const copy = async (blob: Blob) => blob;
const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);

test("imports derive safe filenames and trusted MIME from the selected format", async () => {
  const file = new File([png], "A  New__Frame.PNG", { type: "text/html" });
  const asset = await prepareAsset(file, false, copy);
  assert.equal(asset.blob.type, "image/png");
  assert.equal(asset.blob instanceof File, false);
  assert.equal(assetName(asset, new Set()), "a-new-frame.png");
  const long = { ...asset, stem: "a".repeat(99) };
  const names = new Set<string>();
  for (let i = 0; i < 12; i++) {
    const name = assetName(long, names);
    assert.match(name, /^[a-z0-9-]{1,40}\.png$/);
    names.add(name);
  }
  assert.equal(names.size, 12);
  assert.equal(storedBlob("frame.png", asset.blob), asset.blob);
  assert.equal(storedBlob("frame.png", file), undefined);
  assert.equal(
    storedBlob("frame.svg", new Blob(["<svg/>"], { type: "image/svg+xml" })),
    undefined,
  );
});

test("MP4 and WebM keep their bytes and unsupported decoders stop the import", async () => {
  const sources: [string, Uint8Array][] = [
    [
      "mp4",
      new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 105, 115, 111, 109]),
    ],
    ["webm", new Uint8Array([26, 69, 223, 163, 0, 0, 0, 0, 0, 0, 0, 0])],
  ];
  for (const [format, bytes] of sources) {
    const file = new File([bytes], "loop." + format);
    const asset = await prepareAsset(file, false, copy);
    assert.equal(asset.blob.type, "video/" + format);
    assert.deepEqual(new Uint8Array(await asset.blob.arrayBuffer()), bytes);
    await assert.rejects(
      prepareAsset(file, false, async () => {
        throw Error("codec unavailable");
      }),
      /codec unavailable/,
    );
    await assert.rejects(prepareAsset(file, true, copy), /logo/);
  }
  await assert.rejects(
    prepareAsset(new File([png], "wrong.mp4"), false, copy),
    /contents/,
  );
  await assert.rejects(
    prepareAsset(new File([], "empty.webm"), false, copy),
    /empty/,
  );
});

test("active or externally linked SVG never reaches the decoder, static SVG must return PNG", async () => {
  const wrap = (content: string) =>
    new File(["<svg>", content, "</svg>"], "logo.svg");
  for (const text of [
    "<script/>",
    "<foreignObject/>",
    '<use href="outside.svg"/>',
    "<style>@import 'outside.css'</style>",
    '<path onload="start()"/>',
    '<path fill="url(other.svg)"/>',
    "<!ENTITY x 'test'>",
  ]) {
    await assert.rejects(
      prepareAsset(wrap(text), true, async () => {
        assert.fail("Attempted to decode a linked image");
      }),
      /self-contained/,
    );
  }
  const logo = wrap('<path fill="url(#shade)"/>');
  await assert.rejects(prepareAsset(logo, false, copy), /Choose a PNG/);
  await assert.rejects(prepareAsset(logo, true, copy), /Cannot save/);
  const asset = await prepareAsset(logo, true, async (blob) => {
    assert.equal(blob.type, "image/svg+xml");
    return new Blob([png], { type: "image/png" });
  });
  assert.equal(asset.extension, "png");
  assert.equal(asset.blob.type, "image/png");
});

test("media is lazy, shared while visible and released exactly once per consumer", async () => {
  let reads = 0;
  const acquire = mediaLeases(async () => {
    reads++;
    return new Blob([png], { type: "image/png" });
  });
  assert.equal(reads, 0);
  const [tile, screen] = await Promise.all([
    acquire("image.png"),
    acquire("image.png"),
  ]);
  assert.ok(tile && screen);
  assert.equal(reads, 1);
  assert.equal(tile.url, screen.url);
  tile.release();
  tile.release();
  assert.ok(resolveObjectURL(screen.url));
  screen.release();
  assert.equal(resolveObjectURL(screen.url), undefined);
  const reopened = await acquire("image.png");
  assert.ok(reopened);
  assert.notEqual(reopened.url, tile.url);
  assert.equal(reads, 2);
  reopened.release();
});

test("missing and failed reads can be retried, paths never enter the media store", async () => {
  let reads = 0;
  const acquire = mediaLeases(async () => {
    if (++reads === 1) return undefined;
    if (reads === 2) throw Error("unavailable");
    return new Blob([png]);
  });
  assert.equal(await acquire("test.png"), undefined);
  await assert.rejects(acquire("test.png"), /unavailable/);
  const result = await acquire("test.png");
  assert.ok(result);
  result.release();
  assert.equal(await visualMedia("../frame.png"), undefined);
  assert.equal(await visualMedia("data:image/png,"), undefined);
  await assert.rejects(
    visualCommand({ action: "import", paths: ["image.png"] }),
    /local files/,
  );
});
