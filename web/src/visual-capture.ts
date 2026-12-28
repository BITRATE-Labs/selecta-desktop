import {
  captureKinds,
  hasCapture,
  type CaptureKind,
} from "../../src/visual-capture.ts";
import type {
  Inventory,
  Program,
  Venue,
  VisualScene,
} from "../../src/visual-show.ts";
import { openCapture, trustedClick } from "./visual-capture-device.ts";

type Source = {
  controller: AbortController;
  feed?: Awaited<ReturnType<typeof openCapture>>;
  error?: string;
};
type Grant = {
  venue: Venue;
  scene: VisualScene;
  signature: string;
  until: number;
  sources: Partial<Record<CaptureKind, Source>>;
};
type Live = { revision: number; saved: string; grant: Grant };

const consent = () =>
  Error("Preview your sources and press Take to show them.");
const missing = () =>
  Error("The source changed. Review Preview and press Take again.");

/** Only the geometry survives a reload or crosses to another tab. */
export function privateProgram(
  scene: VisualScene,
  keep: (kind: CaptureKind) => boolean = () => false,
) {
  if (!hasCapture(scene)) return scene;
  const zones = scene.zones.map((zone) => {
    if (zone.content !== "webcam" && zone.content !== "window") return zone;
    if (keep(zone.content)) return zone;
    const { id, rect, uv } = zone;
    return {
      id,
      ...(rect ? { rect } : { uv }),
      content: "blank",
      color: "#000000",
      inset: 0,
    };
  });
  return { ...scene, zones };
}

function reason(error: unknown) {
  if (error instanceof DOMException && error.name === "NotAllowedError")
    return "No video shared. Choose a source to try again.";
  return error instanceof Error ? error.message : "Could not open that source.";
}

export class CaptureSession {
  private previewScene?: VisualScene;
  private inputs: Partial<Record<CaptureKind, Source>> = {};
  private takes = new Map<Venue, Live>();
  private consent = new WeakMap<object, Grant>();
  private events = new EventTarget();
  private version = 0;
  private open: typeof openCapture;
  private trusted: typeof trustedClick;

  constructor(open = openCapture, trusted = trustedClick) {
    this.open = open;
    this.trusted = trusted;
  }

  watch = (changed: () => void) => {
    this.events.addEventListener("change", changed);
    return () => this.events.removeEventListener("change", changed);
  };
  revision = () => this.version;
  private notify() {
    this.version++;
    this.events.dispatchEvent(new Event("change"));
  }

  private onAir(kind: CaptureKind) {
    const source = this.inputs[kind];
    return (
      !!source?.feed &&
      Array.from(this.takes.values()).some(
        (take) => take.grant.sources[kind] === source,
      )
    );
  }
  status(kind: CaptureKind) {
    const source = this.inputs[kind];
    if (!source) return "off";
    if (source.error) return "error";
    if (!source.feed) return "opening";
    return this.onAir(kind) ? "live" : "preview";
  }
  error(kind: CaptureKind) {
    return this.inputs[kind]?.error;
  }

  preview = (scene?: VisualScene) => {
    this.previewScene = scene;
    for (const kind of captureKinds)
      if ((!scene || !hasCapture(scene, kind)) && !this.onAir(kind))
        this.stop(kind);
  };

  stop(kind: CaptureKind) {
    const source = this.inputs[kind];
    if (!source) return;
    delete this.inputs[kind];
    for (const take of this.takes.values()) delete take.grant.sources[kind];
    source.controller.abort();
    this.notify();
  }

  private lost(kind: CaptureKind, source: Source, error: string) {
    if (this.inputs[kind] !== source) return;
    this.stop(kind);
    this.inputs[kind] = { controller: new AbortController(), error };
    this.notify();
  }

  async start(kind: CaptureKind, click: Event) {
    if (
      !this.trusted(click) ||
      !this.previewScene ||
      !hasCapture(this.previewScene, kind)
    )
      throw consent();
    this.stop(kind);
    const source: Source = { controller: new AbortController() };
    this.inputs[kind] = source;
    this.notify();
    try {
      const feed = await this.open(kind, source.controller.signal, () =>
        this.lost(
          kind,
          source,
          "The source stopped. Choose it again to preview.",
        ),
      );
      if (source.controller.signal.aborted) return;
      source.feed = feed;
      this.notify();
    } catch (error) {
      this.lost(kind, source, reason(error));
    }
  }

  ready = (scene: VisualScene) =>
    captureKinds.every(
      (kind) => !hasCapture(scene, kind) || !!this.inputs[kind]?.feed,
    );

  live = (scene: VisualScene, venue: Venue, revision?: number) => {
    const take = this.takes.get(venue);
    return (
      !!take && take.revision === revision && this.sameInputs(take.grant, scene)
    );
  };

  private sameInputs(grant: Grant, scene: VisualScene) {
    return captureKinds.every(
      (kind) =>
        !hasCapture(scene, kind) ||
        (!!this.inputs[kind]?.feed &&
          this.inputs[kind] === grant.sources[kind]),
    );
  }

  /** A single trusted Take grants this exact layout and these current feeds. */
  authorize = (event: Event, venue: Venue, scene: VisualScene) => {
    if (
      !this.trusted(event) ||
      scene !== this.previewScene ||
      !this.ready(scene)
    )
      throw consent();
    const token = {};
    const sources: Grant["sources"] = {};
    for (const kind of captureKinds)
      if (hasCapture(scene, kind)) sources[kind] = this.inputs[kind];
    this.consent.set(token, {
      venue,
      scene,
      signature: JSON.stringify(scene),
      sources,
      until: performance.now() + 5000,
    });
    return token;
  };

  consume(command: Record<string, unknown>) {
    const token = command.captureTake;
    if (!token || typeof token !== "object") return;
    const grant = this.consent.get(token);
    this.consent.delete(token);
    if (
      !grant ||
      command.agentRequest !== undefined ||
      command.action !== "take" ||
      command.venue !== grant.venue ||
      command.layout !== grant.scene ||
      performance.now() > grant.until ||
      JSON.stringify(command.layout) !== grant.signature
    )
      throw consent();
    if (!this.sameInputs(grant, grant.scene)) throw missing();
    return grant;
  }

  /** Called only after the safe replacement has committed. */
  published(venue: Venue, show: Program, grant?: Grant) {
    const had = this.takes.delete(venue);
    if (grant && this.sameInputs(grant, show.layout))
      this.takes.set(venue, {
        revision: show.revision,
        saved: JSON.stringify(privateProgram(show.layout)),
        grant: { ...grant, scene: structuredClone(show.layout) },
      });
    if (had || grant) {
      this.preview(this.previewScene);
      this.notify();
    }
  }

  /** Never pass persisted capture instructions straight to the renderer. */
  restore(shows: Inventory["shows"]) {
    for (const venue of ["simple", "orbit"] as const) {
      const show = shows[venue];
      let active = this.takes.get(venue);
      const saved = show && privateProgram(show.layout);
      if (
        active &&
        (!show ||
          show.revision > active.revision ||
          (show.revision === active.revision &&
            active.saved !== JSON.stringify(saved)))
      ) {
        this.takes.delete(venue);
        active = undefined;
        this.preview(this.previewScene);
        this.notify();
      }
      if (!show || !saved) continue;
      const layout =
        active?.revision === show.revision
          ? privateProgram(
              structuredClone(active.grant.scene),
              (kind) => !!this.get(kind, venue, show.revision),
            )
          : saved;
      shows[venue] = { ...show, layout };
    }
  }

  get = (kind: CaptureKind, venue?: Venue, revision?: number) => {
    const source = this.inputs[kind];
    if (!source?.feed) return;
    if (!source.feed.valid()) {
      this.lost(
        kind,
        source,
        "The source changed. Choose it again to preview.",
      );
      return;
    }
    if (venue === undefined && revision === undefined)
      return this.previewScene && hasCapture(this.previewScene, kind)
        ? source.feed.video
        : undefined;
    if (venue === undefined || revision === undefined) return;
    const take = this.takes.get(venue);
    if (take?.revision === revision && take.grant.sources[kind] === source)
      return source.feed.video;
  };

  // Going back to this page from the browser cache keeps the editor mounted.
  // Leave only its draft, so starting again still needs a new click and Take.
  suspend = () => {
    this.consent = new WeakMap();
    this.takes.clear();
    for (const kind of captureKinds) this.stop(kind);
  };

  close = () => {
    this.previewScene = undefined;
    this.suspend();
  };
}

export const capture = new CaptureSession();
export const getCapture = capture.get;
export const watchCapture = capture.watch;
