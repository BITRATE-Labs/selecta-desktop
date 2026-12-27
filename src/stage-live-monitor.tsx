import { useSetting, setSetting } from "./settings-store";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { hasWebcam, type VisualScene } from "./visual-show";
import { camera } from "./webcam";
import type { clockFor } from "./stage-live";
import type { PreviewStats } from "./stage-resolution";

type Props = {
  layout: unknown;
  base: string;
  test?: boolean;
  onReady?: (ok: boolean, error?: string) => void;
  onRate?: (stats?: PreviewStats) => void;
  onMusic?: (music: ReturnType<typeof clockFor>) => void;
};

/** Hands the webcam to a Stage page in this window. OBS reads its own. */
function useCameraFrames(
  frame: RefObject<HTMLIFrameElement | null>,
  loaded: number,
  layout: unknown,
) {
  const on = !!loaded && hasWebcam(layout as VisualScene | undefined);
  useEffect(() => {
    if (!on) return;
    return camera.watch((jpeg) => {
      const page = frame.current;
      page?.contentWindow?.postMessage(
        { camera: jpeg },
        new URL(page.src).origin,
      );
    });
  }, [on, frame]);
}

/** What goes out, as the page in OBS draws it. */
export function LiveMonitor({
  src,
  layout,
}: {
  src: string;
  layout?: VisualScene;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [loaded, setLoaded] = useState(0);
  useCameraFrames(frame, loaded, layout);
  return (
    <iframe
      className="stageMonitor"
      aria-label="Program output"
      ref={frame}
      src={src}
      onLoad={() => setLoaded((n) => n + 1)}
      tabIndex={-1}
      style={{
        width: "100%",
        height: "100%",
        border: 0,
        pointerEvents: "none",
      }}
    />
  );
}

// Keep the Stage origin, deck state and media URLs inside the viewer. Drafts
// travel only down a private message channel, never through the Stage server.
export function StageMonitor({
  layout,
  base,
  test,
  onReady,
  onMusic,
  onRate,
}: Props) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [loaded, setLoaded] = useState(0);
  useCameraFrames(frame, loaded, layout);
  const callbacks = useRef({ onReady, onMusic, onRate });
  const expiry = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    callbacks.current = { onReady, onMusic, onRate };
  });
  useLayoutEffect(() => () => clearTimeout(expiry.current), []);
  const fps = useMonitorRate();
  const url = /^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{32}\/$/i.test(base)
    ? base + "?monitor=1&fps=" + fps
    : "";
  const draft = JSON.stringify(layout);
  useLayoutEffect(() => {
    callbacks.current.onReady?.(false);
    callbacks.current.onRate?.();
    if (!url) return;
    const timer = setTimeout(
      () => callbacks.current.onReady?.(false, "Stage preview timed out."),
      20000,
    );
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = ({ data }) => {
      if (typeof data.rate === "number") {
        callbacks.current.onRate?.(data);
        return;
      }
      if (data.music) {
        const clock: ReturnType<typeof clockFor> = data.music;
        clearTimeout(expiry.current);
        if (clock.playing)
          expiry.current = window.setTimeout(() => {
            callbacks.current.onMusic?.({
              ...clock,
              playing: false,
              advancing: false,
            });
          }, 180);
        callbacks.current.onMusic?.(clock);
      } else {
        clearTimeout(timer);
        callbacks.current.onReady?.(data.ok, data.error);
      }
    };
    if (loaded)
      frame.current?.contentWindow?.postMessage(
        { draft: draft ? JSON.parse(draft) : null, test },
        new URL(url).origin,
        [port2],
      );
    return () => {
      clearTimeout(timer);
      port1.close();
      port2.close();
    };
  }, [url, draft, loaded, test]);
  if (!url) return null;
  return (
    <iframe
      className="stageMonitor"
      aria-label="Stage monitor"
      ref={frame}
      style={{
        border: 0,
        width: "100%",
        height: "100%",
        aspectRatio: "16 / 9",
        display: "block",
        pointerEvents: "none",
      }}
      tabIndex={-1}
      src={url}
      onLoad={() => setLoaded((n) => n + 1)}
    />
  );
}

export function useMonitorRate() {
  return useSetting("visuals.previewRate");
}
export function setMonitorRate(rate: string) {
  setSetting("visuals.previewRate", Number(rate));
}
