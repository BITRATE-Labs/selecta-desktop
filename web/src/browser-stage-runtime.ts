import type {
  PreviewMonitor,
  ProgramMonitor,
} from "../../src/stage-live-adapter";
import type { Venue } from "../../src/visual-show";
import type { Told } from "../../src/visual-outputs";
import { frameGate } from "../../src/stage-delivery";
import { LiveProgram, withProgress } from "../../src/stage-live";
import type { DeskFeed } from "./browser-stage";
import { StageDesk } from "./browser-stage-desk";
import {
  asError,
  ProgramOutput,
  type OutputOptions,
} from "./browser-stage-output";
import {
  configure,
  mirror,
  prepare,
  Surface,
  type Frame,
  type Prepared,
  type RenderTarget,
} from "./browser-stage-paint";
import type { BrowserVisuals } from "./visual-inventory";
import { readVisuals, watchVisuals } from "./visual-store";
import { watchCapture } from "./visual-capture";
import { black, forgetCaptures } from "./browser-stage-capture";

function watch(canvas: HTMLCanvasElement, fps: number) {
  const view = {
    canvas,
    fps,
    width: canvas.clientWidth,
    height: canvas.clientHeight,
    visible: true,
    due: frameGate(fps),
    close() {
      size.disconnect();
      position.disconnect();
      canvas.width = 0;
    },
  };
  const size = new ResizeObserver(([entry]) => {
    view.width = entry.contentRect.width;
    view.height = entry.contentRect.height;
  });
  const position = new IntersectionObserver(([entry]) => {
    view.visible = entry.isIntersecting;
  });
  size.observe(canvas);
  position.observe(canvas);
  return view;
}

type View = ReturnType<typeof watch>;
const visible = (view: View) =>
  !document.hidden && view.visible && view.width > 0 && view.height > 0;
type Viewer = View & { tell: ProgramMonitor["tell"]; said?: string };
type Draft = {
  view: View;
  events: PreviewMonitor;
  surface: Surface;
  live: LiveProgram<Prepared>;
  ready: boolean;
  needsFrame: boolean;
  fail: (error: Error) => void;
};

function report(viewer: Viewer, told: Told) {
  const next = JSON.stringify(told);
  if (next === viewer.said) return;
  viewer.said = next;
  viewer.tell(told);
}

// A hidden draft still listens for phrase cues and must validate its first
// frame, but doesn't keep painting or decoding video behind the Program.
function drawDraft(draft: Draft, frame: Frame, settings: BrowserVisuals) {
  const { view, surface, live, events } = draft;
  const { clock } = frame;
  events.onMusic?.(
    events.test ? { ...clock, playing: false, advancing: false } : clock,
  );
  if (!live.current) return;
  const shown = visible(view);
  live.current.show(shown);
  if (!draft.needsFrame && !shown) return;
  const { stats, blocked } = surface.draw(live, frame, settings, {
    size: shown ? view : { width: 320, height: 180 },
    fps: view.fps,
    test: events.test,
    roomCode: events.roomCode,
  });
  draft.needsFrame = false;
  if (stats) events.onRate?.(stats);
  const ready = !blocked;
  if (draft.ready !== ready) {
    draft.ready = ready;
    events.onReady?.(ready);
  }
}

class Program {
  output: ProgramOutput<Prepared>;
  viewers = new Set<Viewer>();
  private surface: Surface;
  private fps = 0;
  private due = frameGate(30);
  private failed?: number;
  private preparing?: Told["preparing"];
  private venue: Venue;

  constructor(venue: Venue, changed: () => void) {
    this.venue = venue;
    const canvas = document.createElement("canvas");
    this.surface = new Surface(canvas);
    this.output = new ProgramOutput(
      venue,
      canvas,
      (raw, signal) =>
        withProgress(
          signal,
          (progress) => prepare(raw, signal, false, progress),
          (next) => {
            this.preparing = next;
          },
        ),
      changed,
    );
  }

  // A stream owns its resolution and cadence. With monitors alone, draw
  // once at the widest visible size and the fastest requested rate.
  private destination(): RenderTarget | undefined {
    const { target } = this.output;
    const venue = this.venue;
    if (target)
      return { venue, size: target, fps: this.output.rate, stream: true };
    let size: View | undefined;
    let fps = 0;
    for (const viewer of this.viewers) {
      if (!visible(viewer)) continue;
      if (!size || viewer.width > size.width) size = viewer;
      fps = Math.max(fps, viewer.fps);
    }
    if (size) return { venue, size, fps, stream: false };
  }

  private unavailable() {
    const { live, error } = this.output;
    for (const viewer of this.viewers) {
      if (error) report(viewer, { error: error.message });
      else report(viewer, { picture: "loading", preparing: this.preparing });
      if (!live.current && viewer.canvas.width) viewer.canvas.width = 0;
    }
  }

  private showMonitors(t: number, told: Told) {
    const { canvas, error } = this.output;
    for (const viewer of this.viewers) {
      if (!visible(viewer) || !viewer.due(t)) continue;
      try {
        mirror(canvas, viewer.canvas, viewer);
        report(viewer, {
          ...told,
          preparing: this.preparing,
          error: error?.message,
        });
      } catch (e) {
        // A detached monitor cannot interrupt the outgoing picture.
        report(viewer, { error: asError(e).message });
      }
    }
  }

  draw(t: number, frame: () => Frame, settings: BrowserVisuals) {
    const { live } = this.output;
    if (!live.current || this.failed === live.revision)
      return this.unavailable();
    const target = this.destination();
    live.current.show(!!target);
    live.outgoing?.show(!!target);
    if (!target) {
      live.mix();
      return;
    }
    if (this.fps !== target.fps) {
      this.fps = target.fps;
      this.due = frameGate(target.fps);
    }
    if (!this.due(t)) return;
    let told: Told;
    try {
      told = this.surface.draw(live, frame(), settings, target).told;
      this.output.painted();
    } catch (e) {
      this.failed = live.revision;
      this.output.fail(asError(e));
      return;
    }
    this.showMonitors(t, told);
  }

  revoke() {
    if (this.surface.revoke(this.output.live, this.venue))
      for (const viewer of this.viewers) black(viewer.canvas);
  }

  close() {
    this.output.close();
    this.surface.close();
  }
}

class Stage {
  private programs = new Map<Venue, Program>();
  private drafts = new Set<Draft>();
  private desk = new StageDesk();
  private feed: DeskFeed;
  private settings?: BrowserVisuals;
  private stop: () => void;
  private unwatch: () => void;
  private read = 0;
  private raf?: number;
  private timer?: number;
  private closed = false;

  constructor(feed: DeskFeed) {
    this.feed = feed;
    this.stop = watchVisuals(this.refresh);
    this.unwatch = watchCapture(() => {
      forgetCaptures();
      for (const program of this.programs.values()) program.revoke();
      for (const draft of this.drafts) {
        draft.needsFrame = true;
        if (draft.surface.revoke(draft.live)) {
          draft.ready = false;
          draft.events.onReady?.(false);
        }
      }
    });
    document.addEventListener("visibilitychange", this.reschedule);
    void this.refresh();
  }

  private refresh = async () => {
    const version = ++this.read;
    try {
      const settings = await readVisuals();
      if (this.closed || version !== this.read) return;
      configure(settings);
      this.settings = settings;
      for (const program of this.programs.values())
        void program.output.update(settings);
    } catch (e) {
      if (this.closed || version !== this.read) return;
      for (const program of this.programs.values())
        program.output.fail(asError(e), !!program.output.live.current);
      for (const draft of this.drafts) draft.fail(asError(e));
    }
  };

  private render(t: number, settings: BrowserVisuals) {
    let state: Frame | undefined;
    const frame = () => (state ??= this.desk.read(this.feed, t));
    // Share only the desk reading. Each venue publishes its picture before
    // private drafts use their own surfaces.
    for (const program of this.programs.values())
      program.draw(t, frame, settings);
    for (const draft of this.drafts) {
      if (!draft.view.due(t)) continue;
      try {
        drawDraft(draft, frame(), settings);
      } catch (e) {
        draft.fail(asError(e));
      }
    }
  }

  private draw = () => {
    this.raf = this.timer = undefined;
    if (this.closed) return;
    if (this.settings) this.render(performance.now(), this.settings);
    this.schedule();
  };

  private schedule() {
    if (this.closed || this.raf !== undefined || this.timer !== undefined)
      return;
    if (!document.hidden) this.raf = requestAnimationFrame(this.draw);
    else {
      let rate = 0;
      for (const p of this.programs.values())
        rate = Math.max(rate, p.output.rate);
      if (rate)
        this.timer = window.setTimeout(this.draw, Math.floor(1000 / rate));
    }
  }

  private reschedule = () => {
    if (this.raf !== undefined) cancelAnimationFrame(this.raf);
    clearTimeout(this.timer);
    this.raf = this.timer = undefined;
    if (document.hidden) {
      for (const draft of this.drafts) draft.live.current?.show(false);
      for (const { output } of this.programs.values()) {
        if (output.target) continue;
        output.live.current?.show(false);
        output.live.outgoing?.show(false);
      }
    }
    this.schedule();
  };

  private changed = () => {
    if (this.closed) return;
    for (const [venue, program] of this.programs) {
      if (program.viewers.size || program.output.target) continue;
      this.programs.delete(venue);
      program.close();
    }
    if (!this.programs.size && !this.drafts.size) {
      this.closed = true;
      this.stop();
      this.unwatch();
      forgetCaptures();
      this.desk.close();
      document.removeEventListener("visibilitychange", this.reschedule);
      if (current === this) current = undefined;
    }
    this.reschedule();
  };

  program(venue: Venue) {
    let p = this.programs.get(venue);
    if (!p) {
      p = new Program(venue, () => queueMicrotask(this.changed));
      this.programs.set(venue, p);
      if (this.settings) void p.output.update(this.settings);
    }
    return p;
  }

  acquire(venue: Venue, options: OutputOptions) {
    const p = this.program(venue);
    const lease = p.output.acquire(options);
    this.changed();
    return lease;
  }

  monitor(canvas: HTMLCanvasElement, { venue, fps, tell }: ProgramMonitor) {
    const p = this.program(venue);
    const viewer = Object.assign(watch(canvas, fps), { tell });
    p.viewers.add(viewer);
    this.changed();
    return () => {
      p.viewers.delete(viewer);
      viewer.close();
      this.changed();
    };
  }

  preview(canvas: HTMLCanvasElement, events: PreviewMonitor) {
    const live = new LiveProgram((raw, signal) =>
      prepare(raw, signal, events.test, (done, total) =>
        events.onProgress?.({ done, total }),
      ),
    );
    const view = watch(canvas, events.fps);
    const surface = new Surface(canvas);
    const close = () => {
      if (!this.drafts.delete(draft)) return;
      live.clear();
      view.close();
      surface.close();
      this.changed();
    };
    const draft: Draft = {
      view,
      surface,
      live,
      events,
      ready: false,
      needsFrame: true,
      fail: (error) => {
        if (!this.drafts.has(draft)) return;
        close();
        events.onReady?.(false, error.message);
      },
    };
    this.drafts.add(draft);
    this.changed();
    if (events.clockOnly) events.onReady?.(true);
    else
      void live
        .take({ revision: 1, layout: events.layout, fadeMs: 0 })
        .catch((e) => draft.fail(asError(e)));
    return close;
  }
}

let current: Stage | undefined;
const stage = (feed: DeskFeed) => (current ??= new Stage(feed));

export function acquire(feed: DeskFeed, venue: Venue, options: OutputOptions) {
  return stage(feed).acquire(venue, options);
}
export function monitor(
  feed: DeskFeed,
  canvas: HTMLCanvasElement,
  options: ProgramMonitor,
) {
  return stage(feed).monitor(canvas, options);
}
export function preview(
  feed: DeskFeed,
  canvas: HTMLCanvasElement,
  options: PreviewMonitor,
) {
  return stage(feed).preview(canvas, options);
}
