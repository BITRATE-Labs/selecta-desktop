import { LiveProgram, type Show } from "../../src/stage-live.ts";
import type { Inventory, Venue } from "../../src/visual-show.ts";

export type OutputOptions = {
  width?: number;
  height?: number;
  fps?: number;
  onError?: (error: Error) => void;
  signal?: AbortSignal;
};
type Picture = {
  canvas: HTMLCanvasElement;
  release: () => void;
  setFpsLimit?: (fps: number) => void;
};
type Consumer = {
  start?: (picture: Picture) => void;
  fps: number;
  fail: (reason: Error) => void;
  release: () => void;
};

function size({ width = 1280, height = 720, fps = 30 }: OutputOptions) {
  if (
    ![
      [1280, 720],
      [1920, 1080],
    ].some(([w, h]) => width === w && height === h)
  )
    throw Error("Choose 720p or 1080p for the stream.");
  if (fps !== 30 && fps !== 60)
    throw Error("Choose 30 or 60 fps for the stream.");
  return { width, height, fps };
}

export const asError = (e: unknown) =>
  e instanceof Error ? e : Error(String(e));

/** Only the saved Take for this venue may touch the canvas shared by viewers.
 * A browser preview has no link to this object, even during a transition. */
export class ProgramOutput<T> {
  readonly live: LiveProgram<T>;
  readonly canvas: HTMLCanvasElement;
  private venue: Venue;
  private consumers = new Set<Consumer>();
  private changed: () => void;
  private asked?: number;
  private closed = false;
  private loaded = false;
  target?: ReturnType<typeof size>;
  error?: Error;

  /** Skip paints the encoder would discard. Another viewer of the same
   * canvas may still need the full rate. Resolution remains fixed. */
  get rate() {
    let rate = 0;
    for (const consumer of this.consumers) rate = Math.max(rate, consumer.fps);
    return rate;
  }

  constructor(
    venue: Venue,
    canvas: HTMLCanvasElement,
    prepare: (layout: unknown, signal: AbortSignal) => Promise<T>,
    changed: () => void,
  ) {
    this.venue = venue;
    this.canvas = canvas;
    this.live = new LiveProgram(prepare);
    this.changed = changed;
  }

  async update(inventory: Pick<Inventory, "shows">) {
    if (this.closed) return;
    const show: Show | undefined = inventory.shows[this.venue];
    if (this.loaded && this.asked === show?.revision) return;
    this.loaded = true;
    this.asked = show?.revision;
    this.error = undefined;
    if (!show) {
      this.live.clear();
      this.fail(Error("Take a scene to Program before starting a stream."));
      return;
    }
    try {
      await this.live.take(show);
    } catch (e) {
      // A rejected Take cannot replace the last good picture. New viewers
      // should know about the broken Take rather than go live by surprise.
      this.fail(asError(e), !!this.live.current);
    }
  }

  async acquire(options: OutputOptions): Promise<Picture> {
    options.signal?.throwIfAborted();
    if (this.closed) throw Error("Program was closed.");
    if (this.error) throw this.error;
    const target = size(options);
    if (
      this.target &&
      (this.target.width !== target.width || this.target.fps !== target.fps)
    )
      throw Error(
        "This Program is already streaming at another size or frame rate.",
      );
    this.target = target;
    return new Promise((resolve, reject) => {
      const release = () => {
        if (!this.consumers.delete(consumer)) return;
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", abort);
        if (!this.consumers.size) this.target = undefined;
        this.changed();
      };
      const abort = () => {
        // The owner cancelling an active stream is an ordinary Stop.
        if (consumer.start) consumer.fail(Error("Program was cancelled."));
        else release();
      };
      const timer = setTimeout(
        () => consumer.fail(Error("Program took too long to draw.")),
        20000,
      );
      const consumer: Consumer = {
        fps: target.fps,
        start: (picture) => {
          clearTimeout(timer);
          consumer.start = undefined;
          resolve(picture);
        },
        release,
        fail: (reason) => {
          release();
          if (consumer.start) reject(reason);
          else options.onError?.(reason);
        },
      };
      this.consumers.add(consumer);
      options.signal?.addEventListener("abort", abort, { once: true });
      this.changed();
    });
  }

  /** Called only after a successful paint at the requested resolution. */
  painted() {
    if (
      !this.target ||
      !this.live.current ||
      this.live.revision !== this.asked ||
      this.canvas.width !== this.target.width ||
      this.canvas.height !== this.target.height
    )
      return;
    for (const consumer of this.consumers)
      consumer.start?.({
        canvas: this.canvas,
        release: consumer.release,
        setFpsLimit: (fps) => {
          if (
            !this.consumers.has(consumer) ||
            !this.target ||
            ![15, 30, 60].includes(fps)
          )
            return;
          consumer.fps = Math.min(fps, this.target.fps);
        },
      });
  }

  fail(error: Error, keepPlaying = false) {
    this.error = error;
    for (const consumer of [...this.consumers])
      if (consumer.start || !keepPlaying) consumer.fail(error);
    this.changed();
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.live.clear();
    if (this.consumers.size) this.fail(Error("Program was closed."));
  }
}
