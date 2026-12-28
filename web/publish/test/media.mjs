import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { Flv } from "../../src/encode-flv.ts";

const quiet = ["-nostdin", "-hide_banner", "-loglevel", "error"];

export function generated() {
  const source = spawnSync(
    "ffmpeg",
    [
      ...quiet,
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=320x180:rate=30",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=315:sample_rate=48000",
      "-t",
      "2",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-tune",
      "zerolatency",
      "-g",
      "30",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-ac",
      "2",
      "-b:a",
      "320k",
      "-flvflags",
      "no_metadata+no_sequence_end+no_duration_filesize",
      "-f",
      "flv",
      "pipe:1",
    ],
    { windowsHide: true, timeout: 10000, maxBuffer: 4 * 1024 * 1024 },
  );
  assert.equal(
    source.status,
    0,
    "Generating AVC and AAC requires FFmpeg with libx264.",
  );
  return mux(source.stdout);
}

function* tags(bytes) {
  assert.equal(bytes.toString("ascii", 0, 3), "FLV");
  for (let at = 13; at < bytes.length;) {
    const size = bytes.readUIntBE(at + 1, 3);
    const time = bytes.readUIntBE(at + 4, 3) + bytes[at + 7] * 0x1000000;
    const kind = bytes[at];
    const body = bytes.subarray(at + 11, at + 11 + size);
    assert.equal(bytes.readUInt32BE(at + 11 + size), size + 11);
    if (kind === 8 || kind === 9) yield { kind, body, time };
    at += 15 + size;
  }
}

// Pass the encoded access units through the same muxer the browser uses.
function mux(bytes) {
  const output = [];
  const encoder = new Flv((chunk) => output.push(chunk));
  const configs = new Map();
  for (const { kind, body, time } of tags(bytes)) {
    const data = body.subarray(kind === 8 ? 2 : 5);
    if (body[1] === 0) configs.set(kind, data);
    else if (body[1] === 1) {
      if (kind === 8) encoder.audio(time * 1000, data, configs.get(kind));
      else
        encoder.video(time * 1000, data, body[0] === 0x17, configs.get(kind));
    }
  }
  encoder.finish();
  return Buffer.concat(output);
}

export async function receiver(t, server) {
  assert.match(server, /^rtmp:\/\/127\.0\.0\.1:\d+\/live$/);
  const sink = spawn(
    "ffmpeg",
    [
      ...quiet,
      "-rtmp_listen",
      "1",
      "-timeout",
      "7",
      "-i",
      server + "/sink",
      "-map",
      "0",
      "-c",
      "copy",
      "-f",
      "flv",
      "pipe:1",
    ],
    { windowsHide: true, timeout: 15000, stdio: ["ignore", "pipe", "ignore"] },
  );
  t.after(() => {
    if (sink.exitCode === null) sink.kill();
  });
  const closed = once(sink, "close");
  const chunks = [];
  sink.stdout.on("data", (chunk) => chunks.push(chunk));
  await once(sink, "spawn");
  // A connection probe would consume FFmpeg's only incoming socket.
  await delay(350);
  assert.equal(sink.exitCode, null, "The local RTMP receiver failed to start.");
  return async (source) => {
    const [code] = await closed;
    assert.equal(code, 0, "The RTMP receiver failed.");
    const received = Buffer.concat(chunks);
    for (const id of [8, 9]) {
      const packets = (bytes) =>
        Array.from(tags(bytes)).filter(
          ({ kind, body }) => kind === id && body[1] === 1,
        );
      const before = packets(source);
      const after = packets(received);
      assert.ok(before.length >= 30);
      assert.equal(after.length, before.length);
      for (const [i, { time, body }] of before.entries()) {
        assert.ok(after[i].body.equals(body), "Encoded payload changed.");
        assert.equal(after[i].time - after[0].time, time - before[0].time);
      }
    }
    const decode = spawnSync(
      "ffmpeg",
      [...quiet, "-xerror", "-i", "pipe:0", "-f", "null", "-"],
      { input: received, windowsHide: true, timeout: 10000 },
    );
    assert.equal(decode.status, 0, "The received stream could not be decoded.");
  };
}
