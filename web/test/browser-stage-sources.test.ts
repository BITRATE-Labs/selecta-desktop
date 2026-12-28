import { test } from "node:test";
import assert from "node:assert/strict";
import type { Library } from "../../src/api";
import { prepareScene } from "../../src/stage-live.ts";
import {
  discardReleasedFrames,
  type CaptureFrames,
} from "../src/browser-stage-capture.ts";
import { publicSongs, sceneUrl } from "../src/browser-stage-sources.ts";

test("a capture revoked during paint is cleared without discarding a valid feed", () => {
  const camera = { width: 640 } as HTMLCanvasElement;
  const window = { width: 1280 } as HTMLCanvasElement;
  const frames: CaptureFrames = {
    webcamFrame: { canvas: camera, decoded: 1, number: 1 },
    windowFrame: window,
    blocked: false,
  };
  discardReleasedFrames(frames);
  assert.equal(frames.blocked, false);
  // A later capture lookup can clear canvases already selected for painting.
  camera.width = 0;
  discardReleasedFrames(frames);
  assert.equal(frames.webcamFrame, null);
  assert.equal(frames.windowFrame, window);
  assert.equal(frames.blocked, true);
  const outgoing: CaptureFrames = {
    webcamFrame: undefined,
    windowFrame: window,
    blocked: false,
  };
  window.width = 0;
  discardReleasedFrames(outgoing);
  assert.equal(outgoing.windowFrame, null);
  assert.equal(outgoing.blocked, true);
});

test("a local scene only accepts object URLs, including when disposed mid-read", async () => {
  let releases = 0;
  const release = () => {
    releases++;
  };
  const name = "picture.png";
  const owner = new AbortController();
  const load = async () => ({ url: "blob:local", release });
  assert.equal(await sceneUrl(load, name, owner.signal), "blob:local");
  owner.abort();
  owner.abort();
  assert.equal(releases, 1);
  const later = new AbortController();
  const result = sceneUrl(load, name, later.signal);
  later.abort();
  await assert.rejects(result, /abort/i);
  assert.equal(releases, 2);
  await assert.rejects(
    sceneUrl(
      async () => ({ url: "image/unsafe.png", release }),
      name,
      new AbortController().signal,
    ),
    /local file/,
  );
  assert.equal(releases, 3);
});

test("two surfaces share one muted local clip and a parked preview stops decoding", async (t) => {
  const original = { window: globalThis.window, document: globalThis.document };
  t.after(() => {
    Object.assign(globalThis, original);
  });
  let plays = 0,
    pauses = 0,
    acquired = 0,
    released = 0;
  const video = {
    readyState: 2,
    videoWidth: 128,
    videoHeight: 72,
    currentTime: 0,
    src: "",
    muted: false,
    async play() {
      plays++;
    },
    pause() {
      pauses++;
    },
    removeAttribute() {
      this.src = "";
    },
    load() {},
  };
  const document = {
    createElement(tag: string) {
      if (tag === "video") return video;
      assert.equal(tag, "canvas");
      const canvas = { getContext: () => ({ canvas, drawImage() {} }) };
      return canvas;
    },
  };
  Object.assign(globalThis, { window: globalThis, document });
  const owner = new AbortController();
  const scene = await prepareScene(
    {
      name: "split",
      size: [1280, 720],
      zones: ["left", "right"].map((id, i) => ({
        id,
        rect: [640 * i, 0, 640, 720],
        content: "clip",
        src: "test.mp4",
      })),
    },
    owner.signal,
    false,
    (name, signal) =>
      sceneUrl(
        async () => {
          acquired++;
          return {
            url: "blob:movie",
            release: () => {
              released++;
            },
          };
        },
        name,
        signal,
      ),
  );
  assert.equal(acquired, 1);
  assert.equal(video.src, "blob:movie");
  assert.equal(video.muted, true);
  scene.show(false);
  scene.show(false);
  assert.equal(pauses, 1);
  scene.show(true);
  scene.show(true);
  assert.equal(plays, 2);
  owner.abort();
  assert.equal(video.src, "");
  assert.equal(released, 1);
});

test("Stage copies only safe display fields and suppresses private, uncertain and room selections", () => {
  const library = {
    generation: 3,
    songs: [
      "local",
      "private",
      "in-list",
      "linked",
      "added",
      "previous",
      "remote",
    ].map((id) => ({
      id,
      title: "Track",
      artist: "Example",
      key: "2A",
      path: "ignored",
      notes: "ignored",
      remote: id === "remote",
    })),
    catalog: {
      private_tracks: ["private"],
      private_from: { previous: "private" },
      private_lists: ["hidden"],
      playlists: [{ key: "hidden", ids: ["in-list"] }],
      linked: { lists: [{ key: "hidden", ids: ["linked"] }] },
      additions: [{ key: "hidden", rows: [{ id: "added" }] }],
    },
  } as unknown as Library;
  const song = publicSongs(library);
  const desk = { generation: 3 };
  assert.deepEqual(song(desk, "local"), {
    title: "Track",
    artist: "Example",
    key: "2A",
  });
  for (const { id } of library.songs.slice(1))
    assert.equal(song(desk, id), undefined);
  assert.equal(song({ generation: 4 }, "local"), undefined);
  assert.equal(song({ ...desk, room: {} as never }, "local"), undefined);
  assert.equal(publicSongs()(desk, "local"), undefined);
});
