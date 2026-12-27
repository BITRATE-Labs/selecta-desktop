// The camera session in Selecta's window, with made-up cameras: who may turn
// it on, every way it fails, and unplugging.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CameraSession, words } from "../src/camera.ts";

const click = { isTrusted: true },
  script = { isTrusted: false };
const settle = () => new Promise((r) => setTimeout(r));

function rig({ saved, start = false, live = false } = {}) {
  const sent = [],
    asked = [],
    tracks = [],
    pictures = [],
    uploads = [];
  const env = {
    t: 0,
    // Camera id, or the error name getUserMedia gives.
    plugged: ["front", "phone"],
    fail: "",
    saved,
    feed: undefined,
  };
  const session = new CameraSession({
    now: () => env.t,
    request: async (action, extra) => {
      sent.push([action, extra?.on].filter((v) => v !== undefined).join(" "));
      return { on: false, start, live };
    },
    upload: (jpeg) => {
      const job = Promise.withResolvers();
      uploads.push({ jpeg, ...job });
      return job.promise;
    },
    open: async (id) => {
      asked.push(id);
      if (env.fail) throw Object.assign(Error(env.fail), { name: env.fail });
      const found = id === undefined ? env.plugged[0] : id;
      if (!env.plugged.includes(found))
        throw Object.assign(Error(), {
          name: env.plugged.length ? "OverconstrainedError" : "NotFoundError",
        });
      const track = {
        id: found,
        stopped: false,
        stop() {
          track.stopped = true;
        },
      };
      tracks.push(track);
      return track;
    },
    read: (track, onPicture) => {
      env.feed = onPicture;
      return () => (track.reading = false);
    },
    list: async () => env.plugged.map((id) => ({ id, name: "Camera " + id })),
    load: () => env.saved,
    save: (id) => (env.saved = id),
  });
  session.watch((blob) => pictures.push(blob));
  const running = () => tracks.filter((t) => !t.stopped);
  return { session, env, sent, asked, tracks, pictures, uploads, running };
}

test("only the DJ's own click opens a camera", async () => {
  const { session, asked, sent, running, env } = rig();
  await session.turnOn(script);
  await session.turnOn(undefined);
  await session.pick("phone", script);
  assert.deepEqual([asked, sent], [[], []]);
  assert.equal(session.state.status, "off");
  await session.turnOn(click);
  assert.deepEqual(sent, ["open"]);
  assert.equal(running().length, 1);
  assert.equal(env.saved, "front");
  assert.equal(session.state.status, "on");
  await session.turnOn(click);
  assert.equal(running().length, 1, "a second click opens nothing more");
});
test("off stops the camera itself, so its light goes out", async () => {
  const { session, running, pictures, sent, env } = rig();
  await session.turnOn(click);
  env.feed("one", 90);
  await session.turnOff();
  assert.equal(running().length, 0);
  assert.deepEqual(pictures, ["one", null]);
  assert.equal(sent.at(-1), "close");
  assert.equal(session.state.status, "off");
  env.feed("late", 90);
  assert.deepEqual(pictures, ["one", null], "a late picture goes nowhere");
});
test("a double click on Turn off leaves it off", async () => {
  const { session, running, env } = rig();
  await session.turnOn(click);
  env.t = 5000;
  await session.turnOff();
  env.t += 300;
  await session.turnOn(click);
  assert.equal(running().length, 0);
  env.t += 1000;
  await session.turnOn(click);
  assert.equal(running().length, 1);
});
test("with a webcam in Program, only the button that says so opens it", async () => {
  const { session, asked, running } = rig({ live: true });
  await session.begin();
  await session.added(click);
  await session.pick("phone", click);
  assert.deepEqual(asked, [], "a new layer or another camera is not Go live");
  await session.turnOn(click);
  assert.equal(running()[0].id, "phone");
  await session.pick("front", click);
  assert.equal(running()[0].id, "front", "it was live already");
  // With nothing in Program the same clicks show it in Preview.
  for (const act of ["added", "pick"]) {
    const quiet = rig();
    await (act === "added"
      ? quiet.session.added(click)
      : quiet.session.pick("phone", click));
    assert.equal(quiet.running().length, 1, act);
    await quiet.session.turnOff();
    await quiet.session.added(script);
    assert.equal(quiet.running().length, 0);
  }
});
test("one picture that fails does not end the camera", async () => {
  const sent = [];
  let made = 0,
    open = 0;
  const px = { data: new Uint8ClampedArray(16 * 9 * 4) };
  class Canvas {
    getContext = () => ({ drawImage() {}, getImageData: () => px });
    async convertToBlob() {
      if (++made === 1) throw Error("The graphics card was reset");
      return "jpeg " + made;
    }
  }
  const done = Promise.withResolvers();
  Object.assign(globalThis, {
    onmessage: null,
    OffscreenCanvas: Canvas,
    postMessage: (m) => sent.push(m.jpeg),
    close: done.resolve,
  });
  await import("../src/camera-worker.ts");
  const frames = new ReadableStream({
    start(c) {
      for (let i = 0; i < 3; i++) {
        open++;
        c.enqueue({
          ...{ displayWidth: 1280, displayHeight: 720, open: true },
          close() {
            if (this.open) open--;
            this.open = false;
          },
        });
      }
      c.close();
    },
  });
  void globalThis.onmessage({ data: { stream: frames } });
  await done.promise;
  assert.deepEqual(sent, ["jpeg 2", "jpeg 3"]);
  assert.equal(open, 0, "every picture is given back");
});
test("turning off while it still opens leaves nothing running", async () => {
  const { session, tracks, running } = rig();
  const opening = session.turnOn(click);
  await session.turnOff();
  await opening;
  await settle();
  assert.equal(running().length, 0, tracks.length + " opened");
  assert.equal(session.state.status, "off");
});
for (const [name, status, says] of [
  ["NotFoundError", "missing", /No camera found/],
  ["NotReadableError", "busy", /Another program/],
  ["AbortError", "busy", /Another program/],
  ["NotAllowedError", "blocked", /blocks the camera/],
])
  test(name + " says what to do and shows nothing", async () => {
    const { session, env, running } = rig();
    env.fail = name;
    await session.turnOn(click);
    assert.equal(session.state.status, status);
    assert.match(words[status], says);
    assert.equal(running().length, 0);
    // Busy and missing sort themselves out. Blocked waits for a click.
    env.fail = "";
    env.t = 5000;
    session.tick();
    await settle();
    assert.equal(session.state.status, status === "blocked" ? status : "on");
    await session.turnOn(click);
    assert.equal(session.state.status, "on");
    assert.equal(running().length, 1);
  });
test("unplugged: gone at once, and only the same camera comes back", async () => {
  const { session, env, asked, tracks, pictures, running } = rig();
  await session.turnOn(click);
  env.feed("one", 90);
  env.plugged = ["phone"];
  session.lost(tracks[0]);
  assert.equal(session.state.status, "unplugged");
  assert.deepEqual(pictures, ["one", null]);
  for (let i = 1; i < 4; i++) {
    env.t = 4000 * i;
    session.tick();
    await settle();
  }
  assert.equal(session.state.status, "unplugged");
  assert.equal(running().length, 0, "the phone stays off");
  assert.deepEqual(new Set(asked.slice(1)), new Set(["front"]));
  env.plugged = ["front", "phone"];
  session.changed();
  await settle();
  assert.equal(session.state.status, "on");
  assert.equal(running()[0].id, "front");
});
test("a saved camera that is away waits, and the DJ can pick another", async () => {
  const { session, env, asked, running } = rig({ saved: "old" });
  await session.turnOn(click);
  assert.deepEqual(asked, ["old"]);
  assert.equal(session.state.status, "unplugged");
  await session.pick("phone", click);
  assert.equal(running()[0].id, "phone");
  assert.equal(env.saved, "phone");
  await session.pick("front", click);
  assert.deepEqual(
    running().map((t) => t.id),
    ["front"],
    "the first one is closed",
  );
});
test("a stalled or covered camera is named, and clears by itself", async () => {
  const { session, env, uploads } = rig();
  session.live(true);
  await session.turnOn(click);
  const film = (seconds, light) => {
    for (let i = 0; i < seconds * 10; i++) {
      env.t += 100;
      env.feed("jpeg", light);
      session.tick();
    }
  };
  film(1, 90);
  assert.equal(session.state.status, "on");
  env.t += 1100;
  session.tick();
  assert.equal(session.state.status, "silent");
  film(1.5, 3);
  assert.equal(session.state.status, "on", "a short blackout is no cover");
  film(2, 3);
  assert.equal(session.state.status, "covered");
  film(0.2, 90);
  assert.equal(session.state.status, "on");
  assert.ok(uploads.length);
});
test("OBS gets pictures only while they are live, newest first, one at a time", async () => {
  const { session, env, uploads } = rig();
  await session.turnOn(click);
  env.feed("private", 90);
  assert.equal(uploads.length, 0, "Preview stays in the window");
  session.live(true);
  env.feed("a", 90);
  env.feed("b", 90);
  env.feed("c", 90);
  assert.deepEqual(
    uploads.map((u) => u.jpeg),
    ["a"],
  );
  uploads[0].resolve();
  await settle();
  assert.deepEqual(
    uploads.map((u) => u.jpeg),
    ["a", "c"],
  );
  uploads[1].reject(Error("busy"));
  await settle();
  env.feed("d", 90);
  assert.equal(uploads.at(-1).jpeg, "d", "one failed send is not the end");
});
test("it closes by itself when no picture has a webcam layer", async () => {
  const { session, running } = rig();
  session.needed(true);
  await session.turnOn(click);
  session.needed(true);
  assert.equal(running().length, 1);
  session.needed(false);
  await settle();
  assert.equal(running().length, 0);
  assert.equal(session.state.status, "off");
});
test("after a restart it stays off, unless the DJ chose otherwise and it is live", async () => {
  for (const [start, live, on] of [
    [false, false, 0],
    [false, true, 0],
    [true, false, 0],
    [true, true, 1],
  ]) {
    const { session, running } = rig({ start, live, saved: "front" });
    await session.begin();
    assert.equal(running().length, on, `start ${start}, live ${live}`);
    assert.equal(session.state.live, live);
  }
});
test("the camera's name is shown and never saved or sent", async () => {
  const { session, env, sent } = rig();
  await session.turnOn(click);
  await settle();
  assert.equal(session.state.cameras[0].name, "Camera front");
  assert.equal(env.saved, "front");
  assert.ok(!sent.join().includes("Camera"));
});
