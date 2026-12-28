import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { BrowserCast } from "../src/browser-cast-core.ts";
import { browserBroadcast, chooseDirect } from "../src/browser-cast.ts";
import type { CastRuntime, Settings } from "../src/browser-cast-run.ts";
import {
  answerPerformanceStream,
  disarmStream,
  pendingStreamAlways,
  pendingStreamName,
  performancePrompt,
  startPerformanceStream,
  watchPendingStream,
} from "../../src/performance-stream.ts";

test("an unconfigured browser exposes no direct action or armed destination", async () => {
  assert.equal(chooseDirect, undefined);
  assert.equal(await browserBroadcast({ action: "status" }), null);
  assert.deepEqual(await browserBroadcast({ action: "list" }), []);
  await assert.rejects(
    browserBroadcast({ action: "start", id: 1, confirm: true }),
    /confirm/,
  );
});

const code = "abcd-1234 efgh";
const click = { type: "click", isTrusted: true } as Event;
async function ask() {
  await startPerformanceStream(click, false, true);
  assert.equal(performancePrompt()?.name, pendingStreamName());
  assert.ok(performancePrompt());
}
const defaults: Settings = {
  venue: "orbit",
  height: 720,
  fps: 30,
  videoKbps: 3000,
  audioKbps: 320,
  quality: "balanced",
  keyframeSeconds: 2,
};
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

class Socket {
  readyState = 0;
  bufferedAmount = 0;
  sent: unknown[] = [];
  onopen?: () => void;
  onclose?: () => void;
  onmessage?: (event: { data: string }) => void;
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  receive(type: string, fields?: object) {
    this.onmessage?.({ data: JSON.stringify({ type, ...fields }) });
  }
  send(data: string | Uint8Array) {
    this.sent.push(typeof data === "string" ? JSON.parse(data) : data);
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
}

function desk(t: TestContext, overrides?: Partial<CastRuntime>) {
  const context = Object.assign(new EventTarget(), { state: "running" });
  let encoder: Parameters<CastRuntime["encode"]>[0];
  const sockets: Socket[] = [];
  const log: string[] = [];
  const cast = new BrowserCast({
    socket: (url) => {
      assert.equal(url, "ws://127.0.0.1:39783/publish");
      const ws = new Socket();
      sockets.push(ws);
      return ws as unknown as WebSocket;
    },
    prepare: () => {
      log.push("prepare");
    },
    master: () => ({ context }) as unknown as AudioNode,
    support: async () => ({ audioKbps: 192, videoCodec: "avc1" }),
    acquire: async (venue, config) => {
      log.push([venue, config?.width, config?.height, config?.fps].join("/"));
      return {
        canvas: {} as HTMLCanvasElement,
        setFpsLimit: (fps: number) => log.push("limit/" + fps),
        release: () => log.push("release"),
      };
    },
    encode: async (options) => {
      log.push("encode");
      encoder = options;
      return {
        stop: async () => {
          log.push("flush");
          options.write(Uint8Array.of(9));
        },
      };
    },
    ...overrides,
  });
  t.after(() => cast.close());
  function pair() {
    cast.pair(code);
    const ws = sockets.at(-1)!;
    ws.open();
    assert.deepEqual(ws.sent, [{ type: "pair", code: "ABCD1234EFGH" }]);
    ws.receive("paired", {
      profiles: [
        { name: "Main", service: "VRCDN" },
        { name: "Backup", service: "Twitch" },
      ],
    });
    return ws;
  }
  async function start() {
    const id = cast.snapshot().profiles[1].id;
    const review = await cast.review(id, defaults);
    cast.arm(review);
    return cast.command({ action: "start", id, confirm: true });
  }
  async function transmit(id: number) {
    await cast.command({ action: "start", id, confirm: true });
  }
  async function ready(ws: Socket) {
    await tick();
    assert.equal(cast.snapshot().phase, "connecting");
    ws.receive("ready");
    await tick();
    assert.equal(cast.snapshot().phase, "encoding");
    ws.receive("live");
    assert.equal(cast.snapshot().phase, "live");
  }
  async function live() {
    const ws = pair();
    await start();
    await ready(ws);
    return ws;
  }
  async function finishPerformance(ws: Socket) {
    await ready(ws);
    const stop = cast.command({ action: "stop" });
    await tick();
    assert.deepEqual(ws.sent.at(-1), { type: "stop" });
    ws.receive("stopped");
    await stop;
    assert.equal(cast.snapshot().phase, "paired");
  }
  return {
    cast,
    log,
    context,
    sockets,
    pair,
    start,
    transmit,
    live,
    finishPerformance,
    get encoder() {
      return encoder;
    },
  };
}

test("pairing is local, ephemeral and never echoes an unexpected reply", async (t) => {
  const { cast, sockets, pair } = desk(t);
  assert.throws(() => cast.pair("bad"), /12-character/);
  assert.equal(sockets.length, 0);
  assert.deepEqual(await cast.command({ action: "list" }), []);
  const ws = pair();
  const profiles = await cast.command({ action: "list" });
  assert.deepEqual(profiles, [
    { id: 1, name: "Main", service: "VRCDN", kbps: 3000, venue: "simple" },
    { id: 2, name: "Backup", service: "Twitch", kbps: 3000, venue: "simple" },
  ]);
  await assert.rejects(cast.command({ action: "save" }), /profiles/);
  ws.receive("error", { message: "ABCD1234EFGH" });
  assert.equal(ws.readyState, 3);
  assert.doesNotMatch(JSON.stringify(cast.snapshot()), /ABCD|Main|Backup/);
  assert.equal(cast.snapshot().phase, "idle");
  cast.pair(code);
  const next = sockets.at(-1)!;
  next.open();
  next.receive("paired", {
    profiles: [{ name: "rtmp://invalid", service: "Custom" }],
  });
  assert.equal(next.readyState, 3);
  assert.equal(cast.snapshot().profiles.length, 0);
});

test("only the current reviewed profile can be confirmed once", async (t) => {
  const { cast, pair } = desk(t);
  const ws = pair();
  const confirm = { action: "start", id: 1, confirm: true };
  await assert.rejects(cast.command(confirm), /confirm/);
  const review = await cast.review(1, defaults);
  cast.arm(review);
  await assert.rejects(cast.command({ ...confirm, id: 2 }), /confirm/);
  await assert.rejects(cast.command(confirm), /confirm/);
  cast.arm(review);
  await assert.rejects(cast.command({ ...confirm, confirm: false }), /confirm/);
  await assert.rejects(cast.command(confirm), /confirm/);
  const cancel = cast.arm(review);
  cancel();
  await assert.rejects(cast.command(confirm), /confirm/);
  assert.equal(ws.sent.length, 1);
  await cast.close();
  pair();
  assert.throws(() => cast.arm(review), /Review/);
  await assert.rejects(cast.review(1, defaults), /paired profile/);
});

test("a queued profile waits for the DJ's next switch and can start only once", async (t) => {
  const { cast, pair, transmit, log } = desk(t);
  const ws = pair();
  const review = await cast.review(2, defaults);
  assert.throws(
    () => cast.queueForPerformance(new Event("click"), review, transmit),
    /Confirm/,
  );
  assert.equal(pendingStreamName(), undefined);
  cast.queueForPerformance(click, review, transmit);
  assert.equal(pendingStreamName(), "Twitch · Backup");
  assert.throws(() => {
    review.profile.name = "Main";
  }, TypeError);
  assert.throws(() => {
    review.settings.venue = "simple";
  }, TypeError);
  assert.throws(() => cast.arm(review), /Review/);
  await assert.rejects(transmit(2), /confirm/);
  await assert.rejects(cast.review(1, defaults), /changed/);
  await startPerformanceStream(undefined, false, true);
  await startPerformanceStream(new Event("click"), false, true);
  await startPerformanceStream(click, true, true);
  await startPerformanceStream(click, true, false);
  assert.equal(await cast.command({ action: "status" }), null);
  assert.deepEqual(log, []);
  assert.equal(ws.sent.length, 1);
  assert.equal(performancePrompt(), undefined);
  await ask();
  await answerPerformanceStream(new Event("click"), true, true);
  assert.equal(ws.sent.length, 1);
  assert.deepEqual(log, []);
  const start = answerPerformanceStream(click, true, false);
  assert.equal(performancePrompt(), undefined);
  await answerPerformanceStream(click, true, true);
  await start;
  await tick();
  assert.deepEqual(ws.sent.slice(1), [{ type: "start", profile: "Backup" }]);
  assert.equal(cast.snapshot().active, review);
  assert.equal(pendingStreamAlways(), false);
});

test("Stay offline keeps the profile, and Stop returns to Ask until the DJ chooses Always", async (t) => {
  const d = desk(t);
  const ws = d.pair();
  const review = await d.cast.review(2, defaults);
  d.cast.queueForPerformance(click, review, d.transmit);
  await ask();
  await answerPerformanceStream(click, false, true);
  assert.equal(pendingStreamName(), "Twitch · Backup");
  assert.equal(pendingStreamAlways(), false);
  assert.equal(ws.sent.length, 1);
  await ask();
  await answerPerformanceStream(click, true, false);
  await d.finishPerformance(ws);
  await assert.rejects(d.transmit(2), /confirm/);
  await ask();
  await answerPerformanceStream(click, true, true);
  await d.finishPerformance(ws);
  assert.equal(pendingStreamAlways(), true);
  await startPerformanceStream(undefined, false, true);
  await startPerformanceStream(click, true, true);
  assert.equal(d.cast.snapshot().phase, "paired");
  await startPerformanceStream(click, false, true);
  assert.equal(performancePrompt(), undefined);
  assert.equal(d.cast.snapshot().active, review);
  await d.finishPerformance(ws);
  assert.equal(d.log.filter((line) => line === "encode").length, 3);
  ws.close();
  assert.equal(pendingStreamName(), undefined);
  assert.equal(pendingStreamAlways(), false);
  const fresh = d.pair();
  await startPerformanceStream(click, false, true);
  assert.equal(fresh.sent.length, 1);
  assert.equal(performancePrompt(), undefined);
});

test("cancel and lost pairing revoke the selected review before a re-pair", async (t) => {
  const { cast, pair, transmit, log } = desk(t);
  const ws = pair();
  for (const cancel of [disarmStream, () => ws.close()]) {
    const review = await cast.review(1, defaults);
    cast.queueForPerformance(click, review, transmit);
    assert.equal(pendingStreamName(), "VRCDN · Main");
    await ask();
    await cancel();
    assert.equal(pendingStreamName(), undefined);
    assert.equal(performancePrompt(), undefined);
    await answerPerformanceStream(click, true, true);
    assert.throws(() => cast.arm(review), /Review/);
  }
  const next = pair();
  await startPerformanceStream(click, false, true);
  assert.equal(next.sent.length, 1);
  assert.deepEqual(log, []);
});

test("a changed destination or deselection during Stage startup cannot use a prior confirmation", async (t) => {
  const d = desk(t);
  for (const reason of ["changed", "deselected"]) {
    const ws = d.pair();
    const stage = Promise.withResolvers<void>();
    const review = await d.cast.review(
      d.cast.snapshot().profiles[0].id,
      defaults,
    );
    d.cast.queueForPerformance(click, review, async (id) => {
      await stage.promise;
      await d.transmit(id);
    });
    await ask();
    const pending = answerPerformanceStream(click, true, true);
    if (reason === "changed")
      d.cast.snapshot().profiles[0].name = "Replacement";
    else disarmStream();
    stage.resolve();
    await assert.rejects(pending, /profile changed|confirm/);
    assert.equal(ws.sent.length, 1);
    assert.equal(pendingStreamName(), undefined);
    assert.equal(pendingStreamAlways(), false);
    await d.cast.close();
  }
});

test("losing a pairing during queue notification cannot leave stale consent", async (t) => {
  const d = desk(t);
  const ws = d.pair();
  const review = await d.cast.review(1, defaults);
  const unsubscribe = watchPendingStream(() => {
    if (pendingStreamName()) ws.close();
  });
  t.after(unsubscribe);
  d.cast.queueForPerformance(click, review, d.transmit);
  assert.equal(pendingStreamName(), undefined);
  assert.equal(d.cast.snapshot().phase, "idle");
});

test("a failed start consumes queued consent even before the publisher command", async (t) => {
  const d = desk(t);
  const ws = d.pair();
  const review = await d.cast.review(1, defaults);
  let attempts = 0;
  d.cast.queueForPerformance(click, review, async () => {
    attempts++;
    throw Error("Stage unavailable");
  });
  await ask();
  await assert.rejects(
    answerPerformanceStream(click, true, true),
    /Stage unavailable/,
  );
  assert.equal(pendingStreamAlways(), false);
  await ask();
  assert.equal(attempts, 1);
  assert.equal(pendingStreamName(), "VRCDN · Main");
  assert.throws(() => d.cast.arm(review), /Review/);
  await assert.rejects(d.transmit(1), /confirm/);
  assert.equal(ws.sent.length, 1);
});

test("a busy transport cannot silently swallow a queued start or keep its grant", async (t) => {
  const { cast, pair, transmit } = desk(t);
  const ws = pair();
  const review = await cast.review(1, defaults);
  cast.queueForPerformance(click, review, async () => {});
  await ask();
  await assert.rejects(
    answerPerformanceStream(click, true, true),
    /did not start/,
  );
  await assert.rejects(transmit(1), /confirm/);
  assert.equal(ws.sent.length, 1);
  assert.equal(pendingStreamName(), "VRCDN · Main");
  assert.equal(pendingStreamAlways(), false);
});

test("late Program failure restores Ask for the selected profile without breaking the pairing", async (t) => {
  const d = desk(t, {
    acquire: async () => {
      throw Error("Program unavailable");
    },
  });
  const ws = d.pair();
  d.cast.queueForPerformance(
    click,
    await d.cast.review(2, defaults),
    d.transmit,
  );
  await ask();
  await answerPerformanceStream(click, true, true);
  await tick();
  assert.equal(d.cast.snapshot().phase, "paired");
  assert.equal(ws.sent.length, 1);
  assert.equal(pendingStreamAlways(), false);
  await ask();
  assert.equal(performancePrompt()?.name, "Twitch · Backup");
});

test("start, encode after Ready, show actual AAC and health, flush before Stop, reuse only after Stopped", async (t) => {
  const d = desk(t);
  const ws = d.pair();
  const first = await d.start();
  assert.equal(first.transport.state, "starting");
  assert.equal(first.transport.audio_kbps, 192);
  await tick();
  assert.deepEqual(d.log, ["prepare", "orbit/1280/720/30"]);
  assert.deepEqual(ws.sent[1], { type: "start", profile: "Backup" });
  ws.receive("ready");
  await tick();
  assert.equal(d.encoder.audioKbps, 192);
  assert.equal(d.encoder.keyframeSeconds, 2);
  assert.equal(d.encoder.master.context, d.context);
  d.encoder.write(new Uint8Array(1024 * 1024 + 5));
  assert.equal(ws.sent[2].length, 1024 * 1024);
  assert.equal(ws.sent[3].length, 5);
  assert.equal(
    (await d.cast.command({ action: "status" })).transport.state,
    "starting",
  );
  ws.receive("live");
  d.encoder.stats?.({
    frames: 20,
    dropped: 3,
    bytes: 1000,
    fps: 27,
    targetFps: 15,
    audioKbps: 192,
  });
  assert.equal(d.log.at(-1), "limit/15");
  ws.bufferedAmount = 399;
  const status = await d.cast.command({ action: "status" });
  assert.equal(status.transport.state, "live");
  assert.equal(status.transport.video_dropped, 3);
  assert.equal(status.transport.queue_ms, 1);
  assert.equal(d.cast.fps, 27);
  const stopping = d.cast.command({ action: "stop" });
  await tick();
  assert.deepEqual(d.log.slice(-2), ["flush", "release"]);
  assert.deepEqual(ws.sent.slice(-2), [Uint8Array.of(9), { type: "stop" }]);
  assert.equal(d.cast.snapshot().phase, "stopping");
  await assert.rejects(d.start(), /paired profile/);
  ws.receive("stopped");
  await stopping;
  assert.equal(await d.cast.command({ action: "status" }), null);
  assert.equal(d.cast.snapshot().phase, "paired");
  await d.start();
  await tick();
  assert.deepEqual(ws.sent.at(-1), { type: "start", profile: "Backup" });
});

test("backpressure aborts the whole stream without dropping an FLV fragment or retrying", async (t) => {
  const d = desk(t);
  const ws = await d.live();
  ws.bufferedAmount = 2 * 1024 * 1024 - 1;
  d.encoder.write(Uint8Array.of(1, 2));
  await tick();
  assert.equal(ws.readyState, 3);
  assert.equal(ws.sent.length, 2);
  assert.equal(d.encoder.signal?.aborted, true);
  assert.equal(d.log.filter((item) => item === "release").length, 1);
  const status = await d.cast.command({ action: "status" });
  assert.equal(status.transport.state, "failed");
  assert.match(status.transport.error, /fell behind/);
  assert.equal(d.sockets.length, 1);
});

test("Stop during Program preparation releases a late lease without sending Start", async (t) => {
  const gate = Promise.withResolvers<void>();
  let released = 0;
  const d = desk(t, {
    acquire: async () => {
      await gate.promise;
      return {
        canvas: {} as HTMLCanvasElement,
        release: () => {
          released++;
        },
      };
    },
  });
  const ws = d.pair();
  await d.start();
  await tick();
  await d.cast.command({ action: "stop" });
  assert.equal(d.cast.snapshot().phase, "paired");
  gate.resolve();
  await tick();
  assert.equal(released, 1);
  assert.equal(ws.sent.length, 1);
});

test("Live before Ready closes the session without starting the encoder", async (t) => {
  const d = desk(t);
  const ws = d.pair();
  await d.start();
  await tick();
  assert.equal(d.cast.snapshot().phase, "connecting");
  ws.receive("live");
  assert.equal(d.cast.snapshot().phase, "idle");
  assert.match(d.cast.snapshot().error!, /lost this session/);
  assert.equal(ws.readyState, 3);
  assert.deepEqual(d.log, ["prepare", "orbit/1280/720/30", "release"]);
});

test("a rejected encoder start closes the link without exposing native details", async (t) => {
  const d = desk(t, {
    encode: async () => {
      throw Error("untrusted diagnostics");
    },
  });
  const ws = d.pair();
  await d.start();
  await tick();
  ws.receive("ready");
  await tick();
  assert.equal(ws.readyState, 3);
  assert.match(d.cast.snapshot().error!, /could not start the encoders/);
  assert.doesNotMatch(d.cast.snapshot().error!, /untrusted/);
  assert.equal(d.log.at(-1), "release");
});

test("late ready and live cannot restart a stream after Stop", async (t) => {
  const d = desk(t);
  const ws = d.pair();
  await d.start();
  await tick();
  const done = d.cast.command({ action: "stop" });
  ws.receive("ready");
  ws.receive("live");
  await tick();
  ws.receive("stopped");
  await done;
  assert.equal(d.log.includes("encode"), false);
  assert.equal(d.cast.snapshot().phase, "paired");
});

test("suspending the master disconnects both media paths, no credentials in failures", async (t) => {
  const d = desk(t);
  const ws = await d.live();
  d.context.state = "suspended";
  d.context.dispatchEvent(new Event("statechange"));
  await tick();
  assert.equal(ws.readyState, 3);
  assert.equal(d.encoder.signal?.aborted, true);
  assert.match(d.cast.snapshot().error!, /paused master audio/);
  const fresh = d.pair();
  d.encoder.error("private feedback");
  d.encoder.write(Uint8Array.of(1));
  assert.equal(fresh.readyState, 1);
  assert.equal(fresh.sent.length, 1);
  assert.equal(d.cast.snapshot().error, undefined);
});

test("pair, publish, stop and heartbeat have bounded waits", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const d = desk(t);
  d.cast.pair(code);
  t.mock.timers.tick(8000);
  assert.equal(d.cast.snapshot().phase, "idle");
  const ws = d.pair();
  t.mock.timers.tick(10000);
  assert.deepEqual(ws.sent.at(-1), { type: "ping" });
  ws.receive("pong");
  t.mock.timers.tick(20000);
  assert.equal(ws.readyState, 3);
  const next = d.pair();
  await d.start();
  await tick();
  t.mock.timers.tick(15000);
  assert.equal(next.readyState, 3);
  const final = d.pair();
  await d.start();
  await tick();
  const stopping = d.cast.command({ action: "stop" });
  await tick();
  t.mock.timers.tick(8000);
  await stopping;
  assert.equal(final.readyState, 3);
  assert.match(d.cast.snapshot().error!, /confirm Stop/);
});

test("an unavailable Program leaves the pairing and chosen settings intact", async (t) => {
  let available = false;
  const d = desk(t, {
    acquire: async (_, options) => {
      assert.ok(options?.signal);
      if (!available) throw Error("missing scene");
      return { canvas: {} as HTMLCanvasElement, release: () => {} };
    },
  });
  const ws = d.pair();
  await d.start();
  await tick();
  assert.equal(ws.sent.length, 1);
  assert.equal(d.cast.snapshot().phase, "paired");
  assert.equal(d.cast.snapshot().last?.profile.name, "Backup");
  const failed = await d.cast.command({ action: "status" });
  assert.equal(failed.transport.state, "failed");
  assert.match(failed.transport.error, /Take/);
  available = true;
  await d.start();
  await tick();
  assert.deepEqual(ws.sent.at(-1), { type: "start", profile: "Backup" });
  assert.equal(d.cast.snapshot().error, undefined);
});

test("an unsupported codec or a stale asynchronous review cannot arm the stream", async (t) => {
  const support = Promise.withResolvers<{
    audioKbps: number;
    videoCodec: string;
  }>();
  let supported = false;
  const d = desk(t, {
    support: async (settings) => {
      assert.equal(settings.quality, "balanced");
      assert.equal(settings.keyframeSeconds, 2);
      if (!supported) throw Error("Unsupported browser");
      return support.promise;
    },
  });
  const ws = d.pair();
  await assert.rejects(d.cast.review(1, defaults), /Unsupported browser/);
  supported = true;
  const pending = d.cast.review(1, defaults);
  ws.close();
  const other = d.pair();
  support.resolve({ audioKbps: 192, videoCodec: "avc1" });
  await assert.rejects(pending, /connection changed/);
  assert.equal(other.sent.length, 1);
  assert.deepEqual(d.log, []);
});

test("late encoder completion after Stop cannot write on the next stream", async (t) => {
  const gate = Promise.withResolvers<void>();
  let stopped = 0;
  const d = desk(t, {
    encode: async (options) => {
      await gate.promise;
      options.write(Uint8Array.of(9));
      return {
        stop: async () => {
          stopped++;
        },
      };
    },
  });
  const ws = d.pair();
  await d.start();
  await tick();
  ws.receive("ready");
  const done = d.cast.command({ action: "stop" });
  await tick();
  ws.receive("stopped");
  await done;
  await d.start();
  await tick();
  gate.resolve();
  await tick();
  assert.equal(stopped, 1);
  assert.deepEqual(ws.sent.slice(1), [
    { type: "start", profile: "Backup" },
    { type: "stop" },
    { type: "start", profile: "Backup" },
  ]);
});

test("a lost destination or a codec failure closes the link and releases the picture", async (t) => {
  const d = desk(t);
  for (const fault of ["codec", "gateway", "network"]) {
    const ws = await d.live();
    if (fault === "codec")
      d.encoder.error("The stream lost the master audio tap.");
    if (fault === "gateway")
      ws.receive("error", { message: "untrusted diagnostics" });
    if (fault === "network") ws.close();
    await tick();
    assert.equal(ws.readyState, 3);
    assert.equal(d.encoder.signal?.aborted, true);
    assert.equal(d.cast.snapshot().phase, "idle");
    const report = await d.cast.command({ action: "status" });
    assert.equal(report.transport.state, "failed");
    assert.doesNotMatch(report.transport.error, /untrusted/);
  }
  assert.equal(d.log.filter((item) => item === "release").length, 3);
});

test("a premature Stopped cannot let an encoder drain into the next session", async (t) => {
  const gate = Promise.withResolvers<void>();
  const d = desk(t, {
    encode: async (options) => ({
      stop: async () => {
        await gate.promise;
        options.write(Uint8Array.of(7));
      },
    }),
  });
  const ws = await d.live();
  const done = d.cast.command({ action: "stop" });
  ws.receive("stopped");
  await done;
  assert.equal(ws.readyState, 3);
  const fresh = d.pair();
  gate.resolve();
  await tick();
  assert.equal(fresh.sent.length, 1);
  assert.equal(ws.sent.length, 2);
});

test("connection refused gives local guidance, with no silent retries", async (t) => {
  const d = desk(t);
  d.cast.pair(code);
  const ws = d.sockets[0];
  ws.close();
  assert.match(d.cast.snapshot().error!, /Selecta Publisher/);
  assert.equal(d.sockets.length, 1);
  assert.deepEqual(ws.sent, []);
});
