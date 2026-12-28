import { lazy, Suspense } from "react";
import { installStreamPanel } from "../../src/stream-platform";
import { installVisualMedia } from "../../src/visual-media";
import { installBrowserStage } from "./browser-stage";
import { video } from "./commands";
import { installCaptureControls } from "./visual-capture-controls";
import { capture } from "./visual-capture";

type Cast = typeof import("./browser-cast");
const library = () => import("./visual-store");

export function installVisualHost(
  ctx: AudioContext,
  source: AudioWorkletNode,
  stopPreviews: () => Promise<void>,
) {
  let master: GainNode | undefined;
  let casting: Promise<Cast> | undefined;
  let closed = false;
  // Channel 2 carries only the clean mix. Local volume, headphone cue
  // and listening back to a recording never reach the stream.
  function getMaster() {
    if (closed || ctx.state !== "running")
      throw Error("Start audio before going live.");
    if (!master) {
      master = ctx.createGain();
      source.connect(master, 2, 0);
    }
    return master;
  }
  function controller() {
    return (casting ??= import("./browser-cast").then((cast) => {
      if (closed) throw Error("Audio stopped.");
      cast.installBrowserCast(getMaster, stopPreviews);
      return cast;
    }));
  }
  const Panel = lazy(async () => {
    await controller();
    return { default: (await import("./browser-cast-panel")).BrowserCastPanel };
  });
  installStreamPanel((props) => (
    <Suspense fallback={<div role="status">Opening stream controls…</div>}>
      <Panel {...props} />
    </Suspense>
  ));
  installBrowserStage();
  const stopCapture = installCaptureControls();
  const uninstall = installVisualMedia(async (name) =>
    (await library()).acquireVisualMedia(name),
  );
  video.edit = async (req) => (await library()).visualCommand(req);
  video.stream = async (req) => {
    if (!casting && req.action === "status") return null;
    return (await controller()).browserBroadcast(req);
  };
  video.checkProfile = async () => {
    const phase = casting && (await casting).browserCast.snapshot().phase;
    if (phase && phase !== "idle" && phase !== "paired")
      throw Error("Stop streaming before switching profiles.");
    for (const kind of ["webcam", "window"] as const) {
      const state = capture.status(kind);
      if (state !== "off" && state !== "error")
        throw Error(
          "Stop the camera and window capture before switching profiles.",
        );
    }
  };
  const leave = () => {
    if (casting)
      void casting.then((cast) => cast.closeBrowserCast()).catch(() => {});
  };

  return () => {
    closed = true;

    leave();
    stopCapture();
    uninstall();
    if (master) source.disconnect(master);
  };
}
