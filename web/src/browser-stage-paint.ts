import { FlashLimiter } from "../../src/shader/limiter";
import { readMark } from "../../src/shader/mark";
import {
  logoFault,
  onScreen,
  releaseShaders,
  saveUp,
  standingIn,
  steer,
  wearLogo,
} from "../../src/shader/stage";
import { cornerMark } from "../../src/stage-brand";
import { drawDmx, supportsDmx } from "../../src/dmx";
import { codeForTake, drawListenerLink } from "../../src/stream-layout";
import { drawScene } from "../../src/stage-draw";
import { prepareScene, type LiveProgram } from "../../src/stage-live";
import { music } from "../../src/stage-music";
import { monitorSize, PreviewPerformance } from "../../src/stage-resolution";
import type { StageDesk } from "./browser-stage-desk";
import { sceneUrl } from "./browser-stage-sources";
import {
  black,
  captures,
  discardReleasedFrames,
  permitted,
  type CaptureFrames,
} from "./browser-stage-capture";
import type { Venue } from "../../src/visual-show";
import { keyMissing } from "../../src/stage-key";
import type { BrowserVisuals } from "./visual-inventory";
import { acquireVisualMedia } from "./visual-store";

export type Prepared = Awaited<ReturnType<typeof prepareScene>>;
export type Frame = ReturnType<StageDesk["read"]>;
export type Size = { width: number; height: number };
// Every Program, even a monitor without a stream, must request capture for
// its venue and Take. Calibration is only available to a private preview.
export type RenderTarget = { size: Size; fps: number } & (
  | { venue: Venue; stream: boolean; test?: never }
  | { test: boolean; venue?: never; stream?: never; roomCode?: string }
);

function drawOutputs(
  ctx: ReturnType<typeof context>,
  layout: Prepared["layout"],
  frame: Frame,
  target: RenderTarget,
  settings: BrowserVisuals,
) {
  if (target.venue === "simple" && layout.streamPreset && frame.listenerCode)
    drawListenerLink(
      ctx,
      frame.listenerCode,
      frame.listenerJoin,
      frame.t,
      music,
    );

  if (!target.test && settings.logo.mark !== false)
    cornerMark(ctx, layout, frame.t, music);
  if (
    target.stream &&
    target.venue === "orbit" &&
    frame.lighting &&
    supportsDmx(layout)
  )
    drawDmx(ctx, frame.lighting, frame.t, true);
}

function showsCapture(source?: CaptureFrames) {
  return !!(source?.webcamFrame || source?.windowFrame);
}

export const prepare = (
  raw: unknown,
  signal: AbortSignal,
  test = false,
  progress?: (done: number, total: number) => void,
) =>
  prepareScene(
    raw,
    signal,
    test,
    (name, owner) => sceneUrl(acquireVisualMedia, name, owner),
    progress,
  );

async function localMark(name: string) {
  const owner = new AbortController();
  try {
    return await readMark(
      await sceneUrl(acquireVisualMedia, name, owner.signal),
    );
  } finally {
    owner.abort();
  }
}

export function configure({ director, logo }: BrowserVisuals) {
  steer(director);
  wearLogo(logo.src, logo.on, logo.size, localMark);
}

function context(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext("2d");
  if (!ctx || ctx.isContextLost?.())
    throw Error("The browser lost its drawing surface.");
  return ctx;
}

function resize(canvas: HTMLCanvasElement, width: number, height: number) {
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
}

export function mirror(
  from: HTMLCanvasElement,
  to: HTMLCanvasElement,
  size: Size,
) {
  resize(
    to,
    ...monitorSize(
      from.width,
      from.height,
      size.width,
      size.height,
      devicePixelRatio,
    ),
  );
  context(to).drawImage(from, 0, 0, to.width, to.height);
}

/** A fade owns its scratch surface only while two decoded scenes overlap. */
export class Surface {
  private blend?: HTMLCanvasElement;
  private limiter?: FlashLimiter;
  private performance = new PreviewPerformance(30);
  private scope = {};
  private canvas: HTMLCanvasElement;
  private captured = false;
  private blocked = false;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
  }

  private fit(layout: Prepared["layout"], { size, fps, stream }: RenderTarget) {
    this.performance.setRate(fps);
    if (stream) {
      resize(this.canvas, size.width, size.height);
      return;
    }
    resize(
      this.canvas,
      ...monitorSize(
        layout.w,
        layout.h,
        size.width,
        size.height,
        devicePixelRatio,
        this.performance.scale,
      ),
    );
    return this.performance;
  }

  private sources(live: LiveProgram<Prepared>, { venue, test }: RenderTarget) {
    const alpha = live.mix();
    const source = test
      ? undefined
      : captures(live.current!.layout, venue, live.revision);
    const last =
      live.outgoing &&
      captures(live.outgoing.layout, venue, live.outgoingRevision);
    discardReleasedFrames(source);
    discardReleasedFrames(last);
    const blocked = !!(source?.blocked || last?.blocked);
    if (blocked && !this.blocked) this.revoke(live, venue, true);
    this.blocked = blocked;
    // Consent may have been revoked during either lookup, ending the fade.
    // Only retain the outgoing source if it still belongs to this picture.
    const old = live.outgoing;
    this.captured = showsCapture(source) || (!!old && showsCapture(last));
    return { source, old, last, blocked, alpha };
  }

  private limit(ctx: CanvasRenderingContext2D, t: number, enabled: boolean) {
    if (enabled) (this.limiter ??= new FlashLimiter()).limit(ctx, t, saveUp(t));
    else if (this.limiter) {
      this.limiter.reset();
      this.limiter = undefined;
    }
  }

  private report(
    layout: Prepared["layout"],
    t: number,
    preview?: PreviewPerformance,
  ) {
    const shader = layout.zones.some((zone) => zone.content === "shader");
    const told = {
      onScreen: shader ? onScreen() : undefined,
      standIn: shader && standingIn(),
      logoFault: logoFault(),
    };
    const stats = preview?.tick(t);
    const unkeyed = keyMissing();
    return {
      told,
      blocked: this.blocked,
      stats: stats && { ...stats, ...told, keyMissing: unkeyed },
    };
  }

  draw(
    live: LiveProgram<Prepared>,
    frame: Frame,
    settings: BrowserVisuals,
    target: RenderTarget,
  ) {
    const active = live.current!;
    const { layout } = active;
    const preview = this.fit(layout, target);
    const ctx = context(this.canvas);
    const { source, old, last, blocked, alpha } = this.sources(live, target);
    const state = {
      ...frame,
      test: target.test ?? false,
      performance: preview,
      shaderScope: this.scope,
    };
    const grant =
      target.venue && !blocked ? frame.roomLayers?.[target.venue] : undefined;
    const roomCode = target.venue
      ? codeForTake(grant, live.revision)
      : !target.test && !blocked
        ? target.roomCode
        : undefined;
    if (old) {
      drawScene(ctx, old.layout, {
        ...state,
        ...old,
        ...last,
        roomCode: codeForTake(grant, live.outgoingRevision),
      });
      const blend = (this.blend ??= document.createElement("canvas"));
      resize(blend, this.canvas.width, this.canvas.height);
      drawScene(context(blend), layout, {
        ...state,
        ...active,
        ...source,
        roomCode,
      });
      ctx.save();
      ctx.resetTransform();
      ctx.globalAlpha = alpha;
      ctx.drawImage(blend, 0, 0);
      ctx.restore();
    } else {
      this.blend = undefined;
      drawScene(ctx, layout, { ...state, ...active, ...source, roomCode });
    }
    this.limit(ctx, frame.t, settings.limitFlashes);
    if (!blocked) drawOutputs(ctx, layout, frame, target, settings);
    return this.report(layout, frame.t, preview);
  }

  /** Drop every surface that might retain the last approved picture, even
   * when a background tab isn't receiving animation frames. */
  revoke(live: LiveProgram<Prepared>, venue?: Venue, force = false) {
    if (!this.captured) return false;
    if (
      !force &&
      live.current &&
      permitted(live.current.layout, venue, live.revision) &&
      (!live.outgoing ||
        permitted(live.outgoing.layout, venue, live.outgoingRevision))
    )
      return false;
    this.captured = false;
    live.finishFade();
    if (this.blend) this.blend.width = 0;
    this.blend = undefined;
    this.limiter?.reset();
    this.limiter = undefined;
    black(this.canvas);
    return true;
  }

  close() {
    this.limiter?.reset();
    releaseShaders(this.scope);
    this.blend = undefined;
    this.canvas.width = 0;
  }
}
