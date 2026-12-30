import { useSetting, setSetting } from "./settings-store";
import { send } from "./api";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { hasWebcam, type VisualScene } from "./visual-show";
import { camera } from "./webcam";
import {
  browserStage,
  type PreviewEvents,
  type VisualProgress,
  type ProgramMonitor,
} from "./stage-live-adapter";
import type { VisualDesk } from "./visuals-control";
import { ListenerPreview } from "./visual-stream";
import type { clockFor } from "./stage-live";

type Props = PreviewEvents & {
  layout: unknown;
  base: string;
  test?: boolean;
};

export function VisualLoading({ progress }: { progress?: VisualProgress }) {
  const multiple = progress && progress.total > 1;
  return (
    <span className="stageLoading" role="status">
      <span>Preparing visuals</span>
      {multiple && (
        <b>
          {progress.done + 1} / {progress.total}
        </b>
      )}
      <i aria-hidden="true">
        {multiple && (
          <span
            style={{ width: (100 * progress.done) / progress.total + "%" }}
          />
        )}
      </i>
    </span>
  );
}

const surface = {
  width: "100%",
  height: "100%",
  aspectRatio: "16 / 9",
  display: "block",
  objectFit: "contain",
  pointerEvents: "none",
} as const;

export function BrowserProgram({
  venue,
  fps,
  tell,
  retire,
}: ProgramMonitor & { retire?: (close: () => void) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const report = useRef(tell);
  useLayoutEffect(() => {
    report.current = tell;
  });
  useLayoutEffect(() => {
    const close = browserStage!.program(canvas.current!, {
      venue,
      fps,
      tell: (stage) => report.current(stage),
    });
    return retire ? () => retire(close) : close;
  }, [venue, fps, retire]);
  return (
    <canvas
      ref={canvas}
      role="img"
      className="stageMonitor"
      aria-label="Program output"
      style={surface}
    />
  );
}

function BrowserPreview(props: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const events = useRef(props);
  useLayoutEffect(() => {
    events.current = props;
  });
  const fps = useMonitorRate();
  const draft = JSON.stringify(props.layout);
  const test = !!props.test;
  const clockOnly = !!props.clockOnly;
  useLayoutEffect(() => {
    events.current.onReady?.(false);
    events.current.onRate?.();
    return browserStage!.preview(canvas.current!, {
      layout: draft ? JSON.parse(draft) : null,
      roomCode: props.roomCode,
      test,
      clockOnly,
      fps,
      onProgress: (progress) => events.current.onProgress?.(progress),
      onReady: (...args) => events.current.onReady?.(...args),
      onMusic: (clock) => events.current.onMusic?.(clock),
      onRate: (stats) => events.current.onRate?.(stats),
    });
  }, [draft, test, fps, clockOnly, props.roomCode]);
  return (
    <canvas
      ref={canvas}
      role="img"
      className="stageMonitor"
      aria-label="Stage monitor"
      style={surface}
    />
  );
}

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
  tell,
}: {
  src: string;
  tell: ProgramMonitor["tell"];
  layout?: VisualScene;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [loaded, setLoaded] = useState(0);
  useCameraFrames(frame, loaded, layout);
  useLayoutEffect(() => {
    const origin = new URL(src).origin;
    const hear = (e: MessageEvent) => {
      if (
        e.source === frame.current?.contentWindow &&
        e.origin === origin &&
        e.data?.stage
      )
        tell(e.data.stage);
    };
    window.addEventListener("message", hear);
    return () => window.removeEventListener("message", hear);
  }, [src, tell]);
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

// Only the visible editor owns validation and the private music clock.
// The switcher can follow an unchanged live picture without drawing twice.
export function DraftMonitor({
  desk,
  follow = false,
  prepared,
}: {
  desk: VisualDesk;
  follow?: boolean;
  prepared?: () => void;
}) {
  return (
    <>
      <StageMonitor
        key={desk.venue + desk.retry}
        clockOnly={follow && !desk.edited}
        base={desk.base}
        layout={desk.draft}
        roomCode={desk.listener.layerCode}
        onRate={desk.setMeasured}
        onReady={(ok, error) => {
          desk.onReady(ok, error);
          if (ok || error) prepared?.();
        }}
        onMusic={desk.onMusic}
      />
      {desk.draft.streamPreset && desk.listener.code && (
        <ListenerPreview code={desk.listener.code} join={desk.listener.join} />
      )}
    </>
  );
}

// Keep the Stage origin, deck state and media URLs inside the viewer. Drafts
// travel only down a private message channel, never through the Stage server.
export function StageMonitor(props: Props) {
  const [loading, setLoading] = useState<VisualProgress | null | undefined>(
    null,
  );
  const Preview = browserStage ? BrowserPreview : DesktopPreview;
  return (
    <>
      <Preview
        {...props}
        onProgress={setLoading}
        onReady={(ok, error) => {
          setLoading(ok || error ? undefined : null);
          props.onReady?.(ok, error);
        }}
      />
      {!props.clockOnly && loading !== undefined && (
        <VisualLoading progress={loading ?? undefined} />
      )}
    </>
  );
}

function DesktopPreview({
  layout,
  roomCode,
  base,
  test,
  clockOnly,
  onProgress,
  onReady,
  onMusic,
  onRate,
}: Props) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [loaded, setLoaded] = useState(0);
  useCameraFrames(frame, loaded, clockOnly ? undefined : layout);
  const callbacks = useRef({ onReady, onMusic, onRate, onProgress });
  const expiry = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    callbacks.current = { onReady, onMusic, onRate, onProgress };
  });
  useLayoutEffect(() => () => clearTimeout(expiry.current), []);
  const fps = useMonitorRate();
  const url = /^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{32}\/$/i.test(base)
    ? base + "?monitor=1&fps=" + fps
    : "";
  const input = !!(
    loaded &&
    url &&
    !clockOnly &&
    (layout as VisualScene | undefined)?.zones.some(
      (z) => z.content === "spout" && !z.bypassed && z.opacity !== 0,
    )
  );
  useEffect(() => {
    if (!input) return;
    let active = true;
    void send<{ key: string }>("stage", { spoutInput: "preview" })
      .then(({ key }) => {
        if (active && key)
          frame.current?.contentWindow?.postMessage(
            { spoutPreview: key },
            new URL(url).origin,
          );
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [input, loaded, url]);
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
      if (data.preparing) {
        callbacks.current.onProgress?.(data.preparing);
        return;
      }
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
        {
          draft: draft && !clockOnly ? JSON.parse(draft) : null,
          roomCode: !clockOnly && !test ? roomCode : undefined,
          test,
          clockOnly,
        },
        new URL(url).origin,
        [port2],
      );
    return () => {
      clearTimeout(timer);
      port1.close();
      port2.close();
    };
  }, [url, draft, loaded, test, clockOnly, roomCode]);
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
