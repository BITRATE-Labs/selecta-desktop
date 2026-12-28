import type { Report } from "../../src/broadcast";
import type { DirectPublisher } from "./browser-cast-direct";
import {
  askBeforeStreaming,
  queuePerformanceStream,
} from "../../src/performance-stream.ts";
import { defaultVideoRate } from "../../src/stage-delivery.ts";
import {
  CastLink,
  pairingCode,
  type ServerEvent,
} from "./browser-cast-link.ts";
import {
  CastRun,
  dimensions,
  type CastRuntime,
  type Review,
  type Settings,
  type StreamProfile,
} from "./browser-cast-run.ts";

type Phase =
  | "idle"
  | "pairing"
  | "paired"
  | "preparing"
  | "connecting"
  | "encoding"
  | "live"
  | "stopping";
type View = {
  phase: Phase;
  profiles: StreamProfile[];
  active?: Review;
  last?: Review;
  error?: string;
};
type Transmit = (id: number) => Promise<void>;
type Queued = { cancel?: () => void };

export class BrowserCast {
  private runtime: CastRuntime;
  private link?: CastLink;
  private run?: CastRun;
  private reviewed?: Review;
  private armed?: { review: Review; token?: string };
  private queued?: Queued;
  private direct?: DirectPublisher;
  private nextId = 1;
  private failure?: Report;
  private timer?: ReturnType<typeof setTimeout>;
  private stopped?: () => void;
  private waitingForStop = false;
  private view: View = { phase: "idle", profiles: [] };
  private listeners = new Set<() => void>();

  constructor(runtime: CastRuntime) {
    this.runtime = runtime;
  }
  snapshot = () => this.view;
  get directStats() {
    return this.run?.directStats;
  }
  get fps() {
    return this.run?.fps;
  }
  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => {
      this.listeners.delete(notify);
    };
  };
  private update(change: Partial<View>) {
    this.view = { ...this.view, ...change };
    this.listeners.forEach((notify) => notify());
  }

  private deadline(ms: number, message: string) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.fail(message), ms);
  }

  chooseDirect(direct: DirectPublisher) {
    if (this.view.phase !== "idle") throw Error("Disconnect the stream first.");
    this.direct = direct;
    this.failure = undefined;
    this.update({
      phase: "paired",
      error: undefined,
      profiles: [
        {
          name: direct.host,
          service: "WHIP",
          id: this.nextId++,
          kbps: 0,
          venue: "simple",
        },
      ],
    });
  }

  pair(input: string) {
    if (this.view.phase !== "idle") throw Error("Disconnect the stream first.");
    const code = pairingCode(input);
    this.failure = undefined;
    this.update({ phase: "pairing", error: undefined });
    try {
      this.link = new CastLink(this.runtime.socket, code, (event) =>
        this.receive(event),
      );
      this.deadline(
        8000,
        "Selecta Publisher did not respond. Open it on this computer and pair again.",
      );
    } catch {
      this.fail(
        "The browser could not reach Selecta Publisher on this computer.",
      );
    }
  }

  async review(id: number, input: Settings): Promise<Review> {
    const selected = this.view.profiles.find((p) => p.id === id);
    if (this.view.phase !== "paired" || !selected)
      throw Error("Choose a paired profile.");
    // A queued start may be much later. Pin the exact choices the DJ saw.
    const settings = Object.freeze({ ...input });
    const { videoKbps: kbps, venue, audioKbps } = settings;
    const format = this.direct
      ? { audioKbps: 0 }
      : await this.runtime.support({
          ...dimensions(settings),
          videoKbps: kbps,
          audioKbps,
          quality: settings.quality,
          keyframeSeconds: settings.keyframeSeconds,
        });
    if (
      this.view.phase !== "paired" ||
      this.queued ||
      this.armed ||
      !this.view.profiles.includes(selected)
    )
      throw Error("The stream connection changed. Review the profile again.");
    this.reviewed = Object.freeze({
      profile: Object.freeze({ ...selected, kbps, venue }),
      settings,
      audioKbps: format.audioKbps,
    });
    return this.reviewed;
  }

  private checkDestination({ profile }: Review) {
    const current = this.view.profiles.find((item) => item.id === profile.id);
    if (
      current?.service === profile.service &&
      current.name === profile.name &&
      (!this.direct || this.direct.host === profile.name)
    )
      return;
    const message =
      "The stream profile changed. Reconnect and review it again.";
    this.fail(message);
    throw Error(message);
  }

  private requireReview(review: Review, owner?: Queued) {
    if (
      this.view.phase !== "paired" ||
      this.reviewed !== review ||
      this.queued !== owner ||
      this.armed
    )
      throw Error("Review the stream again before going live.");
    this.checkDestination(review);
  }

  arm(review: Review, token?: string, owner?: Queued) {
    this.requireReview(review, owner);
    const grant = {
      review,
      token: this.direct ? token?.trim() || undefined : undefined,
    };
    this.armed = grant;
    return () => {
      if (this.armed === grant) this.armed = undefined;
      grant.token = undefined;
    };
  }

  private revokeGrant() {
    if (this.armed) this.armed.token = undefined;
    this.armed = undefined;
  }

  async goLive(
    review: Review,
    transmit: Transmit,
    token?: string,
    owner?: Queued,
  ) {
    const clear = this.arm(review, token, owner);
    try {
      await transmit(review.profile.id);
      // A busy transport can return without sending a Start command.
      if (this.armed?.review === review)
        throw Error(
          "The stream did not start. Review the profile and try again.",
        );
    } finally {
      clear();
    }
  }

  queueForPerformance(
    event: Event,
    review: Review,
    transmit: Transmit,
    token?: string,
  ) {
    this.requireReview(review);
    const { service, name } = review.profile;
    token = this.direct ? token?.trim() || undefined : undefined;
    const once = !!token;
    const queued: Queued = {};
    this.queued = queued;
    // Keep the exact review across Stop while this pairing holds. Each
    // approved start gets its own grant. A token never survives a decision.
    const forget = () => {
      token = undefined;
      if (this.queued === queued) this.queued = undefined;
      if (this.reviewed === review) this.reviewed = undefined;
      if (this.armed?.review === review) this.revokeGrant();
    };
    const start = async () => {
      try {
        await this.goLive(review, transmit, token, queued);
      } finally {
        if (once) forget();
      }
    };
    try {
      queued.cancel = queuePerformanceStream(
        event,
        service + " · " + name,
        review.settings.venue,
        start,
        forget,
        once,
      );
      // A synchronous subscriber may already have disconnected this session.
      if (this.queued !== queued) queued.cancel();
    } catch (error) {
      token = undefined;
      if (this.queued === queued) this.queued = undefined;
      throw error;
    }
  }

  private cancelQueued() {
    const queued = this.queued;
    this.queued = undefined;
    queued?.cancel?.();
  }

  async command(request: Record<string, unknown>) {
    switch (request.action) {
      case "status":
        return this.run?.report() ?? this.failure ?? null;
      case "list":
        return this.view.profiles.map((profile) => ({ ...profile }));
      case "stop":
        return this.stop();
      case "start":
        return this.confirmStart(request);
      default:
        throw Error("Manage stream profiles in Selecta Publisher.");
    }
  }

  private confirmStart(request: Record<string, unknown>) {
    // Every attempt consumes the grant, including a mismatched confirmation.
    const grant = this.armed;
    this.armed = undefined;
    const output = this.direct ?? this.link;
    if (
      !grant?.review ||
      request.id !== grant.review.profile.id ||
      request.confirm !== true ||
      this.view.phase !== "paired" ||
      !output
    )
      throw Error("Review the selected profile and confirm Go live.");

    const { review } = grant;
    this.checkDestination(review);
    if (!this.queued) this.reviewed = undefined;
    this.failure = undefined;
    const run = new CastRun(review, this.runtime, output, (message) => {
      if (this.run === run && !this.stopped) this.mediaFailure(run, message);
    });
    this.run = run;
    this.deadline(
      this.direct ? 25_000 : 15_000,
      this.direct
        ? "Could not reach the direct destination in time. Check the connection and try again."
        : "The stream did not start. Check Selecta Publisher and pair again.",
    );
    this.update({
      phase: "preparing",
      active: review,
      last: review,
      error: undefined,
    });
    void this.prepareAndConnect(run, grant.token);
    grant.token = undefined;
    // Return immediately so the shared toolbar can Stop a slow startup.
    return run.report();
  }

  private async prepareAndConnect(run: CastRun, token?: string) {
    try {
      await run.prepare();
      if (this.run !== run || this.stopped) return;
      this.checkDestination(run.review);
      this.update({ phase: "connecting" });
      if (this.link) {
        this.link.send({ type: "start", profile: run.review.profile.name });
        return;
      }
      await run.connect(token);
      if (this.run === run && !this.stopped) this.live(run);
    } catch (error) {
      if (this.run !== run || this.stopped) return;
      this.mediaFailure(
        run,
        this.view.phase === "preparing"
          ? "Check that audio is running and use Take to put a scene on Program."
          : error instanceof Error
            ? error.message
            : "Could not start the direct stream.",
      );
    }
  }

  private live(run: CastRun) {
    clearTimeout(this.timer);
    run.live();
    this.update({ phase: "live" });
  }

  private receive(event: ServerEvent) {
    const { phase } = this.view;
    const run = this.run;
    if (event.type === "failure") return this.fail(event.message);
    if (event.type === "paired" && phase === "pairing") {
      clearTimeout(this.timer);
      return this.update({
        phase: "paired",
        profiles: event.profiles.map((p) => ({
          ...p,
          id: this.nextId++,
          kbps: defaultVideoRate,
          venue: "simple",
        })),
      });
    }
    if (run && phase === "stopping") return this.receiveWhileStopping(event);
    if (run && event.type === "ready" && phase === "connecting")
      return this.encode(run);
    if (run && event.type === "live" && phase === "encoding")
      return this.live(run);
    this.fail("Selecta Publisher lost this session. Pair again.");
  }

  private receiveWhileStopping(event: ServerEvent) {
    // Ready and Live may already be in flight. Only Stopped releases the
    // socket for a new stream, and only after the encoder has drained.
    if (event.type !== "stopped") return;
    if (this.waitingForStop) this.finish();
    else this.fail("Selecta Publisher stopped early. Pair again.");
  }

  private encode(run: CastRun) {
    this.update({ phase: "encoding" });
    void run.encode().catch(() => {
      if (this.run === run && !this.stopped)
        this.fail(
          "The browser could not start the encoders. Pair again and try a lower bitrate.",
        );
    });
  }

  private async stop() {
    if (!this.run) {
      this.revokeGrant();
      this.failure = undefined;
      return;
    }
    if (this.stopped) throw Error("Already stopping the stream.");
    const run = this.run;
    const sent = !!this.link && this.view.phase !== "preparing";
    const done = new Promise<void>((resolve) => {
      this.stopped = resolve;
    });
    this.deadline(
      8000,
      "Could not confirm Stop. Check the destination before going live again.",
    );
    this.update({ phase: "stopping" });
    void run
      .stop()
      .then(() => {
        if (this.run !== run) return;
        if (sent) {
          this.waitingForStop = true;
          this.link?.send({ type: "stop" });
        } else this.finish();
      })
      .catch(() => {
        if (this.run === run)
          this.fail(
            "The browser stopped streaming. Check the destination before going live again.",
          );
      });
    await done;
  }

  private finish(error?: string) {
    clearTimeout(this.timer);
    this.waitingForStop = false;
    this.stopped?.();
    this.stopped = undefined;
    this.run = undefined;
    this.update({ phase: "paired", active: undefined, error });
  }

  private mediaFailure(run: CastRun, message: string) {
    // Keep a healthy pairing when the DJ can correct the scene locally.
    if (!this.direct && this.view.phase !== "preparing")
      return this.fail(message);
    if (this.queued) askBeforeStreaming();
    this.failure = run.report(message);
    this.finish(message);
    void run.stop(true).catch(() => {});
  }

  private fail(message: string) {
    void this.close(message);
  }

  async close(error?: string) {
    clearTimeout(this.timer);
    this.cancelQueued();
    this.waitingForStop = false;
    const run = this.run;
    this.failure = error && run ? run.report(error) : undefined;
    this.revokeGrant();
    this.run = this.reviewed = undefined;
    this.stopped?.();
    this.stopped = undefined;
    this.link?.close();
    this.link = this.direct = undefined;
    this.update({
      phase: "idle",
      profiles: [],
      active: undefined,
      last: undefined,
      error,
    });
    await run?.stop(true).catch(() => {});
  }
}
