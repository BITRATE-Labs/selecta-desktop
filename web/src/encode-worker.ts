import type { Codecs, EncodedStats } from "./encode-config";
import { Flv, OutputError } from "./encode-flv";
import { Cadence, keyDue } from "./encode-pacing";

export type FromWorker =
  | { type: "ready" | "capture" | "done" }
  | { type: "data"; bytes: Uint8Array }
  | { type: "error"; message: string }
  | { type: "stats"; value: EncodedStats };

type VideoInput = { type: "frame"; frame: VideoFrame } | { type: "skip" };
type ToWorker =
  | VideoInput
  | { type: "received"; size: number }
  | { type: "start"; codecs: Codecs; port: MessagePort };
type Pcm = { samples: Float32Array<ArrayBuffer>; frames: number; at: number };

const output = self as unknown as MessagePort;
const send = (message: FromWorker, transfer: Transferable[] = []) =>
  output.postMessage(message, transfer);

function toBytes(chunk: EncodedVideoChunk | EncodedAudioChunk) {
  const bytes = new Uint8Array(chunk.byteLength);
  chunk.copyTo(bytes);
  return bytes;
}
function description(data?: AllowSharedBufferSource) {
  if (!data) return;
  return ArrayBuffer.isView(data)
    ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    : new Uint8Array(data);
}

class Program {
  private mux = new Flv((bytes) => this.write(bytes));
  private video: VideoEncoder;
  private audio: AudioEncoder;
  private port: MessagePort;
  private gop: number;
  private pace: Cadence;
  private keyAt = -Infinity;
  private keyPending?: number;
  private sentAt: number[] = [];
  private frames = 0;
  private bytes = 0;
  private outstanding = 0;
  private pending = 0;
  private stop = false;
  private done = false;
  private tick = 0;
  private report = 0;

  constructor(codecs: Codecs, port: MessagePort) {
    this.gop = codecs.gop;
    this.pace = new Cadence(
      codecs.video.framerate!,
      codecs.adaptive,
      performance.now(),
    );
    this.port = port;
    this.video = new VideoEncoder({
      output: (chunk, meta) =>
        this.picture(chunk, description(meta?.decoderConfig?.description)),
      error: () =>
        this.fail(
          "H.264 encoding stopped. Try a smaller picture or a lower frame rate.",
        ),
    });
    this.audio = new AudioEncoder({
      output: (chunk, meta) =>
        this.mux.audio(
          chunk.timestamp,
          toBytes(chunk),
          description(meta?.decoderConfig?.description),
        ),
      error: () =>
        this.fail("AAC encoding stopped. Try a lower audio bitrate."),
    });
    this.video.configure(codecs.video);
    this.audio.configure(codecs.audio);
    port.onmessage = ({ data }) => this.sound(data);
    let previous = 0,
      last = performance.now();
    this.report = self.setInterval(() => {
      const now = performance.now();
      const fps = Math.round((1000 * (this.frames - previous)) / (now - last));
      send({
        type: "stats",
        value: {
          bytes: this.bytes,
          frames: this.frames,
          dropped: this.pace.dropped,
          audioKbps: codecs.audio.bitrate! / 1000,
          fps,
          targetFps: this.pace.fps,
        },
      });
      previous = this.frames;
      last = now;
    }, 1000);
    send({ type: "ready" });
  }

  private write(bytes: Uint8Array<ArrayBuffer>) {
    this.bytes += bytes.length;
    this.outstanding += bytes.length;
    if (this.outstanding > 4 * 1024 * 1024 || this.pending >= 240)
      throw new OutputError(
        "Live output is falling behind. Lower the video bitrate.",
      );
    this.pending++;
    send({ type: "data", bytes }, [bytes.buffer]);
  }

  private picture(chunk: EncodedVideoChunk, config?: Uint8Array) {
    const index = this.sentAt.indexOf(chunk.timestamp);
    if (index < 0)
      throw new OutputError("The video encoder changed frame order.");
    this.sentAt.splice(0, index + 1);
    // Real-time encoders may discard late pictures without a callback.
    this.pace.skip(index);
    if (chunk.type === "key") this.keyAt = chunk.timestamp;
    if (this.keyPending !== undefined && chunk.timestamp >= this.keyPending)
      this.keyPending = undefined;
    this.mux.video(
      chunk.timestamp,
      toBytes(chunk),
      chunk.type === "key",
      config,
    );
    this.frames++;
  }

  private schedule() {
    let deadline = performance.now();
    const capture = () => {
      if (this.stop || this.done) return;
      const now = performance.now();
      const fps = this.pace.fps;
      const busy = this.video.encodeQueueSize >= 3 || this.sentAt.length >= 8;
      if (this.pace.request(now, busy)) send({ type: "capture" });
      const period = 1000 / this.pace.fps;
      if (fps !== this.pace.fps || now - deadline > 4 * period) deadline = now;
      deadline = Math.max(deadline + period, now + 1);
      this.tick = self.setTimeout(capture, Math.ceil(deadline - now));
    };
    // The first image is sent with the start of the audio tap.
    this.pace.request(deadline, false);
    this.pace.waiting = false;
    const ms = 1000 / this.pace.fps;
    deadline += ms;
    this.tick = self.setTimeout(capture, Math.ceil(ms));
  }

  receive(msg: Exclude<ToWorker, { type: "start" }>) {
    if (msg.type === "received") {
      this.outstanding -= msg.size;
      this.pending--;
      return;
    }
    this.pace.waiting = false;
    if (msg.type === "skip") return this.pace.skip();
    const frame = msg.frame;
    try {
      if (this.done || this.stop) return;
      const time = frame.timestamp;
      // If a requested keyframe was dropped, retry on the next picture.
      const keyFrame =
        this.keyPending === undefined &&
        keyDue(time, this.keyAt, this.gop, this.pace.fps);
      if (keyFrame) this.keyPending = time;
      this.sentAt.push(time);
      this.video.encode(frame, { keyFrame });
      if (!this.tick) this.schedule();
    } finally {
      frame.close();
    }
  }

  private sound(input: Pcm | "end" | "overrun") {
    if (this.done || this.stop) return;
    if (input === "end") return void this.finish();
    if (input === "overrun" || this.audio.encodeQueueSize >= 12)
      return this.fail("The stream could not keep up with the master audio.");
    const { samples, frames, at } = input;
    const block = new AudioData({
      format: "f32",
      sampleRate: 48000,
      numberOfChannels: 2,
      numberOfFrames: frames,
      timestamp: Math.round((at * 1e6) / 48000),
      data: samples.subarray(0, frames * 2),
    });
    try {
      this.audio.encode(block);
    } finally {
      block.close();
      this.port.postMessage(samples, [samples.buffer]);
    }
  }

  private async finish() {
    this.stop = true;
    try {
      await Promise.all([this.video.flush(), this.audio.flush()]);
      if (this.done) return;
      this.mux.finish();
      this.close();
      send({ type: "done" });
    } catch (e) {
      this.fail(
        e instanceof OutputError
          ? e.message
          : "Could not finish the live stream.",
      );
    }
  }

  private close() {
    this.done = true;
    self.clearInterval(this.report);
    self.clearTimeout(this.tick);
    this.port.close();
    if (this.video.state !== "closed") this.video.close();
    if (this.audio.state !== "closed") this.audio.close();
  }

  fail(message: string) {
    if (this.done) return;
    this.close();
    send({ type: "error", message });
  }
}

let stream: Program | undefined;
self.addEventListener("error", (event) => {
  if (!stream) return;
  event.preventDefault();
  stream.fail(
    event.error instanceof OutputError
      ? event.error.message
      : "Live encoding failed. Lower the video settings and try again.",
  );
});
output.onmessage = ({ data }: MessageEvent<ToWorker>) => {
  if (data.type === "start") stream = new Program(data.codecs, data.port);
  else stream?.receive(data);
};
