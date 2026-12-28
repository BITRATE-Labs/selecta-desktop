import assert from "node:assert/strict";
import test from "node:test";
import { sampleStats } from "../src/whip-stats.ts";

function fixture() {
  const signal = new AbortController();
  const video = {
    id: "picture",
    type: "outbound-rtp",
    kind: "video",
    codecId: "v",
    timestamp: 1000,
    bytesSent: 1000,
    packetsSent: 20,
    frameWidth: 1280,
    frameHeight: 720,
    framesEncoded: 30,
    framesSent: 29,
    framesPerSecond: 29.5,
  };
  const audio = {
    id: "sound",
    type: "outbound-rtp",
    kind: "audio",
    codecId: "a",
    timestamp: 1000,
    bytesSent: 100,
    packetsSent: 5,
  };
  const report = new Map<string, object>([
    ["v", { mimeType: "video/VP8" }],
    ["a", { mimeType: "audio/opus" }],
    ["recovery", { mimeType: "video/rtx" }],
    [video.id, video],
    [audio.id, audio],
    ["repair", { ...video, bytesSent: 99999, codecId: "recovery" }],
    ["disabled", { ...video, bytesSent: 99999, active: false }],
    ["remote", { ...video, bytesSent: 99999, type: "remote-inbound-rtp" }],
    ["local", { type: "local-candidate", address: "other.example" }],
  ]);
  const peer = { getStats: async () => report };
  const stats = sampleStats(
    peer as unknown as RTCPeerConnection,
    signal.signal,
  );
  return { video, audio, signal, stats, peer, report };
}

test("reports only negotiated media counters, with measured kbps after two samples", async () => {
  const f = fixture();
  assert.deepEqual(await f.stats(), {
    videoCodec: "VP8",
    audioCodec: "opus",
    width: 1280,
    height: 720,
    fps: 29.5,
    framesEncoded: 30,
    framesSent: 29,
    videoBytes: 1000,
    audioBytes: 100,
    packetsSent: 25,
  });
  f.video.bytesSent += 500000;
  f.video.timestamp += 2000;
  f.audio.bytesSent += 8000;
  f.audio.timestamp += 500;
  const next = await f.stats();
  assert.equal(next.videoKbps, 2000);
  assert.equal(next.audioKbps, 128);
  f.video.timestamp += 100;
  assert.equal((await f.stats()).videoKbps, 0);
});

test("partial codec and frame metadata cannot mask valid media counters", async () => {
  const { report, stats, video, audio } = fixture();
  report.set("v", { mimeType: "video/VP8;profile=1" });
  report.delete("a");
  Object.assign(video, {
    framesSent: -1,
    framesEncoded: NaN,
    framesPerSecond: Infinity,
    frameHeight: -1,
  });
  Object.assign(audio, { frameWidth: 999, framesSent: 999 });
  report.set("unsupported", { ...video, kind: "text" });
  assert.deepEqual(await stats(), {
    width: 1280,
    videoBytes: 1000,
    audioBytes: 100,
    packetsSent: 25,
  });
});

test("a missing timestamp resets only that sender's rate and keeps its bytes", async () => {
  const { stats, video, audio } = fixture();
  await stats();
  video.timestamp = NaN;
  video.bytesSent += 500;
  audio.timestamp += 1000;
  audio.bytesSent += 8000;
  const partial = await stats();
  assert.equal(partial.videoBytes, 1500);
  assert.equal(partial.videoKbps, undefined);
  assert.equal(partial.audioKbps, 64);

  video.timestamp = 3000;
  assert.equal((await stats()).videoKbps, undefined);
  video.timestamp += 1000;
  video.bytesSent += 125000;
  assert.equal((await stats()).videoKbps, 1000);
});

test("a reset, repeated timestamp or replaced sender never reports a fabricated rate", async () => {
  const f = fixture();
  await f.stats();
  f.video.bytesSent = 0;
  f.video.timestamp += 500;
  f.audio.bytesSent += 200;
  const reset = await f.stats();
  assert.equal(reset.videoKbps, undefined);
  assert.equal(reset.audioKbps, undefined);
  f.video.id = "other";
  f.video.bytesSent += 5000;
  f.video.timestamp += 500;
  assert.equal((await f.stats()).videoKbps, undefined);
});

test("missing or unavailable statistics never prevent streaming or retain late measurements", async () => {
  const f = fixture();
  f.report.clear();
  f.report.set("empty", {
    kind: "audio",
    type: "outbound-rtp",
    bytesSent: NaN,
    packetsSent: -1,
  });
  assert.deepEqual(await f.stats(), {});
  f.peer.getStats = async () => {
    throw Error("unavailable");
  };
  assert.deepEqual(await f.stats(), {});
  f.peer.getStats = async () => new Map([[f.video.id, f.video]]);
  const pending = f.stats();
  f.signal.abort();
  assert.deepEqual(await pending, {});
  assert.deepEqual(await f.stats(), {});
});
