import assert from "node:assert/strict";
import test from "node:test";
import { parseLayout } from "../../src/stage-layout.ts";
import { captures, forgetCaptures } from "../src/browser-stage-capture.ts";
import { openCapture, trustedClick } from "../src/visual-capture-device.ts";
import { capture, CaptureSession } from "../src/visual-capture.ts";

function browser(displaySurface?: string, label = "Animation", audio = false) {
  const calls: Array<{ source: string; options: Record<string, unknown> }> = [];
  let stopped = 0,
    audioStopped = 0;
  const videoTrack = Object.assign(new EventTarget(), {
    muted: false,
    enabled: true,
    readyState: "live",
    label,
    getSettings: () => ({ displaySurface }),
    stop() {
      stopped++;
    },
  });
  const track = {
    stop() {
      audioStopped++;
    },
  };
  const stream = Object.assign(new EventTarget(), {
    getVideoTracks: () => [videoTrack],
    getTracks: () => (audio ? [videoTrack, track] : [videoTrack]),
  });
  const request =
    (source: string) => async (options: Record<string, unknown>) => {
      calls.push({ source, options });
      return stream;
    };
  const devices = {
    getUserMedia: request("camera"),
    getDisplayMedia: request("window"),
  } as unknown as MediaDevices;
  const view = Object.assign(new EventTarget(), {
    muted: false,
    playsInline: false,
    srcObject: null,
    readyState: 2,
    currentTime: 0,
    paused: false,
    videoWidth: 1280,
    videoHeight: 720,
    pause() {},
    async play() {},
  });
  const open = (
    kind: "window" | "webcam",
    signal: AbortSignal,
    lost: () => void,
  ) =>
    openCapture(
      kind,
      signal,
      lost,
      devices,
      () => view as unknown as HTMLVideoElement,
    );
  return {
    open,
    view,
    videoTrack,
    stream,
    calls,
    stops: () => [stopped, audioStopped],
  };
}

test("only the trusted source action opens the camera and it requests video alone", async () => {
  const simulated = new Event("click");
  assert.equal(trustedClick(simulated), false);
  const camera = browser();
  const session = new CaptureSession(camera.open);
  session.preview({
    name: "test",
    size: [1280, 720],
    zones: [{ id: "cam", content: "webcam" }],
  });
  await assert.rejects(session.start("webcam", simulated), /press Take/);
  assert.equal(camera.calls.length, 0);
  const controller = new AbortController();
  await camera.open("webcam", controller.signal, () => {});
  assert.equal(camera.calls[0].source, "camera");
  assert.equal(camera.calls[0].options.audio, false);
  assert.equal(camera.view.muted, true);
  assert.equal(camera.view.playsInline, true);
  controller.abort();
  assert.equal(camera.view.srcObject, null);
  assert.deepEqual(camera.stops(), [1, 0]);
});

test("the window picker excludes monitors, tabs and system audio", async () => {
  const window = browser("window");
  const controller = new AbortController();
  await window.open("window", controller.signal, () => {});
  const { source, options } = window.calls[0];
  assert.equal(source, "window");
  assert.equal(options.audio, false);
  assert.equal(options.selfBrowserSurface, "exclude");
  assert.equal(options.systemAudio, "exclude");
  assert.equal(options.monitorTypeSurfaces, "exclude");
  assert.equal(options.surfaceSwitching, "exclude");
  assert.equal(
    (options.video as { displaySurface: string }).displaySurface,
    "window",
  );
  controller.abort();
  assert.deepEqual(window.stops(), [1, 0]);
});

test("honor actual returned tracks even when picker hints are ignored", async () => {
  for (const source of [
    browser("monitor"),
    browser("browser"),
    browser(),
    browser("window", "Selecta"),
    browser("window", "Browser - Microsoft Edge"),
  ]) {
    await assert.rejects(
      source.open("window", new AbortController().signal, () => {}),
      /window|private/,
    );
    assert.deepEqual(source.stops(), [1, 0]);
    assert.equal(source.view.srcObject, null);
  }
  const mixed = browser("window", "Animation", true);
  await assert.rejects(
    mixed.open("window", new AbortController().signal, () => {}),
    /without audio/,
  );
  assert.deepEqual(mixed.stops(), [1, 1]);
  const display = browser("monitor");
  await assert.rejects(
    display.open("webcam", new AbortController().signal, () => {}),
    /camera/,
  );
  assert.deepEqual(display.stops(), [1, 0]);
});

test("a window switched to a monitor after approval cannot supply another frame", async () => {
  const source = browser("window");
  const session = new CaptureSession(source.open, () => true);
  const click = new Event("click");
  const layout = {
    name: "One window",
    size: [1920, 1080] as [number, number],
    zones: [{ id: "laptop", content: "window" }],
  };
  session.preview(layout);
  await session.start("window", click);
  const grant = session.consume({
    action: "take",
    venue: "orbit",
    layout,
    captureTake: session.authorize(click, "orbit", layout),
  });
  session.published("orbit", { revision: 1, layout, fadeMs: 0 }, grant);
  assert.ok(session.get("window", "orbit", 1));
  source.videoTrack.getSettings = () => ({ displaySurface: "monitor" });
  assert.equal(session.get("window", "orbit", 1), undefined);
  assert.equal(session.get("window"), undefined);
  assert.equal(session.status("window"), "error");
  assert.deepEqual(source.stops(), [1, 0]);
});

test("an accepted prompt after cancellation is immediately stopped", async () => {
  const delayed = browser("window");
  const stop = new AbortController();
  const pending = delayed.open("window", stop.signal, () => {});
  stop.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.deepEqual(delayed.stops(), [1, 0]);
  assert.equal(delayed.view.srcObject, null);
});

test("a repeated frame checks consent and track health before using the cache", async (t) => {
  const camera = browser();
  const click = new Event("click");
  // The renderer uses the session singleton. Substitute only its browser inputs.
  const devices = capture as unknown as {
    open: typeof openCapture;
    trusted: typeof trustedClick;
  };
  t.mock.method(devices, "open", camera.open);
  t.mock.method(devices, "trusted", (event: Event) => event === click);
  const draws: unknown[][] = [];
  const sheet = {
    width: 0,
    height: 0,
    getContext: () => ({ drawImage: (...args: unknown[]) => draws.push(args) }),
  };
  const original = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { createElement: () => sheet },
  });
  const unwatch = capture.watch(forgetCaptures);
  t.after(() => {
    capture.close();
    unwatch();
    forgetCaptures();
    if (original) Object.defineProperty(globalThis, "document", original);
    else Reflect.deleteProperty(globalThis, "document");
  });
  const scene = {
    name: "Camera",
    size: [1280, 720] as [number, number],
    zones: [{ id: "cam", content: "webcam", rect: [0, 0, 1280, 720] }],
  };
  const layout = parseLayout(scene);
  const output = () => captures(layout, "simple", 1).webcamFrame;
  capture.preview(scene);
  await capture.start("webcam", click);
  const first = captures(layout).webcamFrame;
  assert.ok(first);
  assert.equal(captures(layout).webcamFrame, first);
  assert.equal(output(), null);
  assert.equal(draws.length, 1);
  const grant = capture.consume({
    action: "take",
    venue: "simple",
    layout: scene,
    captureTake: capture.authorize(click, "simple", scene),
  });
  capture.published("simple", { revision: 1, layout: scene, fadeMs: 0 }, grant);
  const live = output();
  assert.ok(live);
  assert.equal(captures(layout).webcamFrame, live);
  assert.equal(captures(layout, "simple", 2).webcamFrame, null);
  camera.videoTrack.enabled = false;
  assert.equal(output(), null);
  camera.videoTrack.enabled = true;
  camera.videoTrack.muted = true;
  assert.equal(output(), null);
  camera.videoTrack.muted = false;
  camera.view.paused = true;
  assert.equal(output(), null);
  camera.view.paused = false;
  assert.equal(output(), live);
  assert.equal(draws.length, 2);
  camera.view.currentTime++;
  camera.view.videoWidth = 3840;
  camera.view.videoHeight = 2160;
  const resized = output();
  assert.ok(resized);
  assert.notEqual(resized.number, live.number);
  assert.deepEqual(draws[2].slice(1), [0, 0, 1920, 1080]);
  capture.stop("webcam");
  assert.equal(resized.canvas.width, 0);
  assert.equal(output(), null);
  assert.equal(captures(layout).webcamFrame, null);
});

test("source loss revokes the picture and releases the video before another event", async () => {
  for (const reason of ["ended", "mute", "addtrack", "removetrack", "error"]) {
    const camera = browser();
    const session = new CaptureSession(camera.open, () => true);
    session.preview({
      name: "test",
      size: [1280, 720],
      zones: [{ id: "cam", content: "webcam" }],
    });
    await session.start("webcam", new Event("click"));
    assert.ok(session.get("webcam"));
    const target = reason.endsWith("track")
      ? camera.stream
      : reason === "error"
        ? camera.view
        : camera.videoTrack;
    target.dispatchEvent(new Event(reason));
    assert.equal(session.get("webcam"), undefined);
    assert.equal(session.status("webcam"), "error");
    assert.deepEqual(camera.stops(), [1, 0]);
    assert.equal(camera.view.srcObject, null);
    session.close();
  }
});
