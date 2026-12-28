import type { Profile, Report } from "../../src/broadcast";
import type { Venue } from "../../src/visual-show";
import type { acquireProgram } from "./browser-stage";
import type { encoderSupport, EncodedStats } from "./encode-config";
import type { encodeProgram } from "./encode-program";
import type { CastLink, Destination } from "./browser-cast-link";
import type { DirectPublisher } from "./browser-cast-direct";
import type { WhipSession, WhipStats } from "./whip-publisher";

export type CastRuntime = {
  socket: (url: string) => WebSocket;
  support: typeof encoderSupport;
  acquire: typeof acquireProgram;
  encode: typeof encodeProgram;
  prepare: () => Promise<void> | void;
  master: () => AudioNode;
};

export type Settings = {
  venue: Venue;
  height: 720 | 1080;
  fps: 30 | 60;
  videoKbps: number;
  audioKbps: number;
  quality: "speed" | "balanced" | "quality";
  keyframeSeconds: number;
};
export type StreamProfile = Profile & (Destination | { service: "WHIP" });
export type Review = {
  profile: StreamProfile;
  settings: Settings;
  audioKbps: number;
};

export function dimensions({ height, fps }: Settings) {
  return { width: height === 1080 ? 1920 : 1280, height, fps };
}

// A run owns exactly one Program lease and audio tap. A late async result
// belongs to that run even if the next stream has already started.
export class CastRun {
  readonly review: Review;
  private runtime: CastRuntime;
  private output: CastLink | DirectPublisher;
  private peer?: WhipSession;
  private sampling = false;
  directStats?: WhipStats;
  private fail: (message: string) => void;
  private signal = new AbortController();
  private program?: Awaited<ReturnType<typeof acquireProgram>>;
  private master?: AudioNode;
  private encoder?: Awaited<ReturnType<typeof encodeProgram>>;
  private stopped?: Promise<void>;
  private liveAt?: number;
  private stats?: EncodedStats;
  private frameAt = performance.now();
  private sampledAt = this.frameAt;
  private kbps = 0;
  private watchdog?: ReturnType<typeof setInterval>;

  constructor(
    review: Review,
    runtime: CastRuntime,
    output: CastLink | DirectPublisher,
    fail: (message: string) => void,
  ) {
    this.review = review;
    this.runtime = runtime;
    this.output = output;
    this.fail = fail;
  }

  async prepare() {
    await this.runtime.prepare();
    if (this.signal.signal.aborted) return;
    this.master = this.runtime.master();
    const context = this.master.context;
    if (context.state !== "running") throw Error("Master audio is paused.");
    context.addEventListener(
      "statechange",
      () => {
        if (context.state !== "running")
          this.fail(
            "The browser paused master audio. Resume the decks and restart the stream.",
          );
      },
      { signal: this.signal.signal },
    );
    const settings = this.review.settings;
    const program = await this.runtime.acquire(settings.venue, {
      ...dimensions(settings),
      signal: this.signal.signal,
      onError: () =>
        this.fail(
          "The video output stopped. Check Program and restart the stream.",
        ),
    });
    if (this.signal.signal.aborted) program.release();
    else this.program = program;
  }

  async connect(token?: string) {
    if (!("publish" in this.output))
      throw Error("Choose a direct destination.");
    const peer = await this.output.publish({
      canvas: this.program!.canvas,
      master: this.master!,
      settings: this.review.settings,
      token,
      signal: this.signal.signal,
      error: this.fail,
    });
    if (this.signal.signal.aborted) await peer.stop();
    else this.encoder = this.peer = peer;
  }

  async encode() {
    const link = this.output;
    if (!("write" in link)) throw Error("Choose a Publisher profile.");
    const { settings, audioKbps } = this.review;
    this.sampledAt = this.frameAt = performance.now();
    const encoder = await this.runtime.encode({
      canvas: this.program!.canvas,
      master: this.master!,
      fps: settings.fps,
      videoKbps: settings.videoKbps,
      quality: settings.quality,
      keyframeSeconds: settings.keyframeSeconds,
      audioKbps,
      signal: this.signal.signal,
      write: (bytes) => {
        if (!this.signal.signal.aborted) link.write(bytes);
      },
      error: this.fail,
      stats: (stats) => {
        if (stats.targetFps) this.program?.setFpsLimit?.(stats.targetFps);
        const now = performance.now();
        if (stats.frames !== this.stats?.frames) this.frameAt = now;
        const elapsed = now - this.sampledAt;
        if (elapsed > 0)
          this.kbps = Math.round(
            (8 * (stats.bytes - (this.stats?.bytes ?? 0))) / elapsed,
          );
        this.sampledAt = now;
        this.stats = stats;
      },
    });
    if (this.signal.signal.aborted) await encoder.stop();
    else this.encoder = encoder;
  }

  private async measure(peer: WhipSession) {
    if (this.sampling) return;
    this.sampling = true;
    try {
      const current = await peer.stats();
      const progress = (sample?: WhipStats) =>
        sample?.framesSent ?? sample?.framesEncoded ?? sample?.videoBytes;
      if (
        progress(current) === undefined ||
        progress(current) !== progress(this.directStats)
      )
        this.frameAt = performance.now();
      this.directStats = current;
      this.kbps = (current.videoKbps ?? 0) + (current.audioKbps ?? 0);
    } finally {
      this.sampling = false;
    }
  }

  live() {
    this.liveAt = this.frameAt = performance.now();
    this.watchdog = setInterval(() => {
      if (this.peer) void this.measure(this.peer).catch(() => {});
      if (performance.now() - this.frameAt > 5000)
        this.fail(
          "The browser stopped sending video. Keep this tab visible and restart the stream.",
        );
    }, 1000);
  }
  get fps() {
    return this.directStats?.fps ?? this.stats?.fps;
  }

  report(error?: string): Report {
    const now = performance.now();
    const audio =
      this.directStats?.audioKbps ??
      this.stats?.audioKbps ??
      this.review.audioKbps;
    return {
      profile: this.review.profile,
      transport: {
        state: error
          ? "failed"
          : this.liveAt === undefined
            ? "starting"
            : "live",
        error: error ?? null,
        kbps: this.kbps,
        audio_kbps: audio,
        live_ms: this.liveAt === undefined ? 0 : Math.round(now - this.liveAt),
        video_dropped: this.stats?.dropped ?? 0,
        audio_dropped: 0,
        silence: 0,
        retries: 0,
        retry_ms: 0,
        queue_ms:
          "queued" in this.output
            ? Math.ceil(
                (this.output.queued * 8) /
                  (this.review.settings.videoKbps + audio),
              )
            : 0,
      },
      skipped: 0,
      missed: 0,
      age: Math.round(now - this.frameAt),
    };
  }

  stop(force = false) {
    // A regular Stop lets the encoder drain complete tags to the helper.
    // A broken connection must stop new writes immediately.
    clearInterval(this.watchdog);
    if (force || !this.encoder) this.signal.abort();
    if (!this.stopped) {
      this.stopped = (async () => {
        try {
          await this.encoder?.stop();
        } finally {
          this.signal.abort();
          this.release();
        }
      })();
    }
    if (force) this.release();
    return this.stopped;
  }

  private release() {
    this.program?.release();
    this.program = undefined;
    this.master = undefined;
  }
}
