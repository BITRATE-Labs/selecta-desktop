import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { BrowserCast } from "../src/browser-cast-core.ts";
import { connectWhip } from "../src/whip-client.ts";
import { directPublisher } from "../src/browser-cast-direct.ts";
import type { Settings } from "../src/browser-cast-run.ts";
import type { publishWhip, WhipSession } from "../src/whip-publisher.ts";
import {
  answerPerformanceStream,
  disarmStream,
  pendingStreamAlways,
  pendingStreamName,
  performancePrompt,
  startPerformanceStream,
} from "../../src/performance-stream.ts";

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
const click = { type: "click", isTrusted: true } as Event;
const defaults: Settings = {
  venue: "simple",
  height: 1080,
  fps: 60,
  videoKbps: 0,
  audioKbps: 320,
  quality: "balanced",
  keyframeSeconds: 2,
};

class Track extends EventTarget {
  kind: string;
  enabled = true;
  readyState = "live";
  stops = 0;
  constructor(kind: string) {
    super();
    this.kind = kind;
  }
  stop() {
    this.stops++;
    this.readyState = "ended";
  }
}
class Tracks {
  tracks: Track[];
  constructor(tracks: Track[]) {
    this.tracks = tracks;
  }
  getTracks() {
    return [...this.tracks];
  }
  getAudioTracks() {
    return this.tracks.filter((t) => t.kind === "audio");
  }
  getVideoTracks() {
    return this.tracks.filter((t) => t.kind === "video");
  }
}

function direct(
  t: TestContext,
  overrides?: {
    publish?: typeof publishWhip;
    noVideo?: boolean;
    stopFails?: boolean;
  },
) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "MediaStream");
  Object.defineProperty(globalThis, "MediaStream", {
    value: Tracks,
    configurable: true,
  });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "MediaStream", original);
    else Reflect.deleteProperty(globalThis, "MediaStream");
  });
  const pictures: Track[] = [],
    sound: Track[] = [];
  const log: string[] = [];
  const taps = new Set<unknown>();
  const context = Object.assign(new EventTarget(), {
    state: "running",
    createMediaStreamDestination() {
      const audio = new Track("audio");
      sound.push(audio);
      return { stream: new Tracks([audio]) };
    },
  });
  const master = {
    context,
    connect(tap: unknown) {
      taps.add(tap);
    },
    disconnect(tap: unknown) {
      assert.equal(taps.delete(tap), true);
    },
  };
  const canvas = {
    captureStream(fps: number) {
      log.push("capture/" + fps);
      if (overrides?.noVideo) return new Tracks([]);
      const picture = new Track("video");
      pictures.push(picture);
      return new Tracks([picture]);
    },
  };
  const cast = new BrowserCast({
    socket: () =>
      assert.fail("direct streaming tried to open the loopback gateway"),
    support: async () =>
      assert.fail("direct streaming called the AAC/H.264 check"),
    prepare: () => {
      log.push("prepare");
    },
    master: () => master as unknown as AudioNode,
    acquire: async (venue, options) => {
      log.push(
        [venue, options?.width, options?.height, options?.fps].join("/"),
      );
      return {
        canvas: canvas as unknown as HTMLCanvasElement,
        release: () => log.push("release"),
      };
    },
    encode: async () => assert.fail("direct streaming invoked the FLV encoder"),
  });
  t.after(() => cast.close());
  const sends: Parameters<typeof publishWhip>[0][] = [];
  const driver = directPublisher("ingest.example", async (request) => {
    sends.push(request);
    if (overrides?.publish) return overrides.publish(request);
    return {
      stats: async () => ({
        videoKbps: 1500,
        audioKbps: 96,
        framesSent: 20,
        fps: 30,
        width: 1280,
        height: 720,
      }),
      stop: async () => {
        log.push("stop");
        if (overrides?.stopFails) throw Error("Remote stop failed.");
      },
    };
  });
  cast.chooseDirect(driver);
  async function start(token?: string, videoKbps = 0) {
    const review = await cast.review(1, { ...defaults, videoKbps });
    const clear = cast.arm(review, token);
    try {
      return await cast.command({ action: "start", id: 1, confirm: true });
    } finally {
      clear();
    }
  }
  async function transmit(id: number) {
    await cast.command({ action: "start", id, confirm: true });
  }
  async function select(token?: string, send = transmit) {
    const review = await cast.review(1, defaults);
    cast.queueForPerformance(click, review, send, token);
    await startPerformanceStream(click, false, true);
    return review;
  }
  return { cast, start, sends, sound, pictures, taps, log, transmit, select };
}

test("direct mode waits for confirmation and sends exactly Program and master, with no stored token", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const d = direct(t);
  assert.deepEqual(await d.cast.command({ action: "list" }), [
    {
      id: 1,
      name: "ingest.example",
      service: "WHIP",
      kbps: 0,
      venue: "simple",
    },
  ]);
  await assert.rejects(
    d.cast.command({ action: "start", id: 1, confirm: true }),
    /confirm/,
  );
  assert.equal(d.sends.length, 0);
  assert.throws(() => d.cast.pair("unused"), /Disconnect/);
  await d.start(" sample-value ");
  await tick();
  assert.deepEqual(d.log, ["prepare", "simple/1920/1080/60", "capture/60"]);
  assert.equal(d.taps.size, 1);
  const request = d.sends[0];
  assert.equal(request.confirmed, true);
  assert.equal(request.token, "sample-value");
  assert.equal(request.maxVideoKbps, undefined);
  assert.deepEqual(request.stream.getTracks(), [d.pictures[0], d.sound[0]]);
  assert.doesNotMatch(JSON.stringify(d.cast.snapshot()), /sample-value/);
  t.mock.timers.tick(1000);
  await tick();
  const report = await d.cast.command({ action: "status" });
  assert.equal(report.transport.state, "live");
  assert.equal(report.transport.kbps, 1596);
  assert.equal(report.transport.audio_kbps, 96);
  assert.equal(d.cast.fps, 30);
  assert.doesNotMatch(JSON.stringify(report), /sample-value/);
  await d.cast.command({ action: "stop" });
  assert.equal(d.taps.size, 0);
  assert.equal(d.sound[0].stops, 1);
  assert.equal(d.pictures[0].stops, 1);
  assert.equal(request.signal.aborted, true);
  assert.deepEqual(d.log.slice(-2), ["stop", "release"]);
  await d.start(undefined, 3500);
  await tick();
  assert.equal(d.sends[1].token, undefined);
  assert.equal(d.sends[1].maxVideoKbps, 3500);
  request.onEnded("Old connection failed.");
  assert.equal(d.cast.snapshot().phase, "live");
});

test("queued WHIP stays private, captures only on Performance and forgets its token", async (t) => {
  const d = direct(t);
  await d.select("discard-me");
  disarmStream();
  await startPerformanceStream(click, false, true);
  assert.equal(d.sends.length, 0);
  await d.select(" temporary-value ");
  assert.equal(pendingStreamName(), "WHIP · ingest.example");
  assert.equal(performancePrompt()?.once, true);
  assert.doesNotMatch(
    JSON.stringify(d.cast.snapshot()),
    /temporary-value|discard-me/,
  );
  assert.equal(d.taps.size, 0);
  assert.deepEqual(d.log, []);
  await answerPerformanceStream(click, true, true);
  assert.equal(pendingStreamName(), undefined);
  assert.equal(pendingStreamAlways(), false);
  await tick();
  assert.equal(d.sends.length, 1);
  assert.equal(d.sends[0].token, "temporary-value");
  assert.equal(d.taps.size, 1);
  assert.doesNotMatch(JSON.stringify(d.cast.snapshot()), /temporary-value/);
  await d.cast.command({ action: "stop" });
  await d.cast.goLive(await d.cast.review(1, defaults), d.transmit);
  await tick();
  assert.equal(d.sends.length, 2);
  assert.equal(d.sends[1].token, undefined);
});

test("Stay offline and a failed start both discard a one-use WHIP token", async (t) => {
  const d = direct(t);
  const declined = await d.select("declined");
  await answerPerformanceStream(click, false, true);
  assert.equal(pendingStreamName(), undefined);
  assert.throws(() => d.cast.arm(declined), /Review/);
  const failed = await d.select("failed", async () => {
    throw Error("No scene");
  });
  await assert.rejects(answerPerformanceStream(click, true, true), /No scene/);
  assert.equal(pendingStreamName(), undefined);
  assert.throws(() => d.cast.arm(failed), /Review/);
  await startPerformanceStream(click, false, true);
  assert.equal(performancePrompt(), undefined);
  assert.equal(d.sends.length, 0);
  await d.start();
  await tick();
  assert.equal(d.sends[0].token, undefined);
});

test("token-free WHIP can be remembered only for this direct selection", async (t) => {
  const d = direct(t);
  await d.select("  ");
  assert.equal(performancePrompt()?.once, false);
  await answerPerformanceStream(click, true, true);
  await tick();
  await d.cast.command({ action: "stop" });
  assert.equal(pendingStreamAlways(), true);
  await startPerformanceStream(click, false, true);
  await tick();
  assert.equal(d.sends.length, 2);
  assert.ok(d.sends.every((request) => request.token === undefined));
  await d.cast.close();
  assert.equal(pendingStreamName(), undefined);
  assert.equal(pendingStreamAlways(), false);
});

test("a missing video track releases the clean audio tap without starting WHIP", async (t) => {
  const d = direct(t, { noVideo: true });
  await d.start();
  await tick();
  assert.equal(d.sends.length, 0);
  assert.equal(d.sound[0].stops, 1);
  assert.equal(d.taps.size, 0);
  assert.equal(d.log.at(-1), "release");
  assert.match(d.cast.snapshot().error!, /capture Program/);
});

test("Stop cancels a direct startup immediately, including a late peer", async (t) => {
  const gate = Promise.withResolvers<WhipSession>();
  const d = direct(t, { publish: async () => gate.promise });
  await d.start();
  await tick();
  assert.equal(d.cast.snapshot().phase, "connecting");
  await d.cast.command({ action: "stop" });
  assert.equal(d.sends[0].signal.aborted, true);
  assert.equal(d.taps.size, 0);
  assert.equal(d.sound[0].stops, 1);
  let stops = 0;
  gate.resolve({
    stats: async () => ({}),
    stop: async () => {
      stops++;
    },
  });
  await tick();
  assert.equal(stops, 1);
  assert.equal(d.cast.snapshot().phase, "paired");
  assert.equal(await d.cast.command({ action: "status" }), null);
});

test("direct failure, capture loss or disconnect never leave a master tap behind", async (t) => {
  const d = direct(t);
  for (const reason of ["connection", "video", "page"]) {
    await d.start();
    await tick();
    if (reason === "connection") d.sends.at(-1)!.onEnded("Connection failed.");
    if (reason === "video")
      d.pictures.at(-1)!.dispatchEvent(new Event("ended"));
    if (reason === "page") await d.cast.close();
    await tick();
    assert.equal(d.taps.size, 0);
    assert.equal(d.sound.at(-1)!.stops, 1);
    assert.equal(d.pictures.at(-1)!.stops, 1);
    assert.equal(d.sends.at(-1)!.signal.aborted, true);
    if (reason !== "page")
      assert.equal(
        (await d.cast.command({ action: "status" })).transport.state,
        "failed",
      );
  }
});

test("an unconfirmed remote Stop warns the DJ after local capture has ended", async (t) => {
  const d = direct(t, { stopFails: true });
  await d.start();
  await tick();
  await d.cast.command({ action: "stop" });
  assert.equal(d.taps.size, 0);
  assert.equal(d.sound[0].stops, 1);
  assert.equal(d.pictures[0].stops, 1);
  assert.match(d.cast.snapshot().error!, /Check the destination/);
  assert.equal(d.cast.snapshot().phase, "idle");
});

test("the direct capture and WHIP client agree on dedicated tracks and the stop handshake", async (t) => {
  const calls: string[] = [];
  const offered: Track[] = [];
  const peer = Object.assign(new EventTarget(), {
    iceGatheringState: "complete",
    connectionState: "connected",
    localDescription: { sdp: "v=0\r\n" },
    addTransceiver(track: Track, init: RTCRtpTransceiverInit) {
      offered.push(track);
      assert.equal(init.direction, "sendonly");
      if (track.kind === "video")
        assert.equal(init.sendEncodings?.[0].maxBitrate, 3000000);
      return { currentDirection: "sendonly" };
    },
    async setLocalDescription() {},
    async setRemoteDescription() {},
    close() {
      calls.push("peer closed");
    },
  });
  const d = direct(t, {
    publish: (options) =>
      connectWhip("https://ingest.example/whip", options, {
        create: () => peer as unknown as RTCPeerConnection,
        request: async (url, init) => {
          calls.push(init.method + " " + url);
          if (init.method === "DELETE") {
            assert.equal(d.taps.size, 0);
            return new Response(null, { status: 204 });
          }
          return new Response("v=0\r\n", {
            status: 201,
            headers: {
              "Content-Type": "application/sdp",
              Location: "/session/one",
            },
          });
        },
      }),
  });
  await d.start(undefined, 3000);
  await tick();
  assert.equal(d.cast.snapshot().phase, "live");
  assert.deepEqual(offered, [d.sound[0], d.pictures[0]]);
  await d.cast.command({ action: "stop" });
  assert.equal(d.cast.snapshot().error, undefined);
  assert.deepEqual(calls, [
    "POST https://ingest.example/whip",
    "peer closed",
    "DELETE https://ingest.example/session/one",
  ]);
});

test("a native exception cannot expose browser or request details in status", async (t) => {
  const d = direct(t, {
    publish: async () => {
      throw Error("private diagnostics");
    },
  });
  await d.start();
  await tick();
  const report = await d.cast.command({ action: "status" });
  assert.equal(report.transport.state, "failed");
  assert.doesNotMatch(report.transport.error, /private diagnostics/);
  assert.equal(d.taps.size, 0);
});
