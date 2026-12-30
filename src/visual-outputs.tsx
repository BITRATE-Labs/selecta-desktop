import { invoke } from "@tauri-apps/api/core";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { send } from "./api";
import { useBroadcastVenue } from "./broadcast";
import { control, readObs, useVisualOutput } from "./obs-connect";
import {
  BrowserProgram,
  LiveMonitor,
  VisualLoading,
} from "./stage-live-monitor";
import { browserStage, type VisualProgress } from "./stage-live-adapter";
import type { OnScreen } from "./shader/stage";
import type { Venue, VisualScene } from "./visual-show";
import "./visual-outputs.css";

/** `Desk::tend` in src-tauri/src/desk/obs_control/output.rs. */
export type VisualOutput = {
  /** Selecta draws and sends the picture, or OBS draws the web page. */
  way: "spout" | "page";
  /** Null until OBS was asked. */
  plugin: boolean | null;
  rate: number;
  transparent: boolean;
  /** Sent also while OBS has no source for it. */
  always: Venue[];
  /** Why Selecta went to the web page by itself. */
  note: "card" | "stopped" | null;
  senders: Sender[];
};
/** What a Stage page draws, in its own words. */
export type Told = {
  preparing?: VisualProgress;
  picture?: "loading" | "nothing" | "scene" | "nodata" | "error";
  error?: string;
  onScreen?: OnScreen;
  standIn?: boolean;
  logoFault?: string;
};
type Sender = {
  venue: Venue;
  name: string;
  size?: [number, number];
  rate?: number;
  sending: boolean;
  fault?: string | null;
};
const wayName = { spout: "Spout", page: "Web page" };
const noteText = {
  card: "OBS uses another graphics card. Using the web page.",
  stopped: "Spout stopped. The web page took over.",
};

function SenderStatus({ sender }: { sender?: Sender }) {
  const status = sender?.sending
    ? "Sending"
    : sender?.fault
      ? "Not sending"
      : "Starting";
  return (
    <>
      <div className="obsRow" data-id="output-state">
        Sender
        <span className={sender?.sending ? "obsOnline" : ""}>
          {sender ? sender.name + " · " + status : "Off"}
        </span>
      </div>
      {!sender?.sending && sender?.fault && (
        <p className="obsWarning">{sender.fault}</p>
      )}
    </>
  );
}

/** Who draws the picture, and how. `children` are the web page's settings. */
export function OutputControls({
  venue,
  busy,
  connected,
  run,
  children,
}: {
  venue: Venue;
  busy: boolean;
  connected: boolean;
  run: (task: () => Promise<void>) => Promise<void>;
  children: ReactNode;
}) {
  const now = useVisualOutput();
  if (!now) return children;
  const change = (
    to: Partial<Pick<VisualOutput, "way" | "rate" | "transparent">> & {
      always?: boolean;
    },
  ) =>
    void run(async () => {
      if (to.way === "spout" || to.always) {
        await send("stage", { enable: true });
        window.dispatchEvent(new Event("stage-change"));
      }
      await control("output", { venue, ...to });
      await readObs();
    });
  const sender = now.senders.find((s) => s.venue === venue);
  const spout = now.way === "spout",
    always = now.always.includes(venue);
  return (
    <div className="visualOutput" data-id="outputs">
      <div className="obsRow">
        Output
        <div
          className="obsButtons"
          role="group"
          aria-label="Output"
          data-id="output-kind"
        >
          {(["spout", "page"] as const).map((way) => (
            <button
              key={way}
              disabled={busy}
              aria-pressed={now.way === way}
              onClick={() => change({ way })}
            >
              {wayName[way]}
            </button>
          ))}
        </div>
      </div>
      {now.note && (
        <p className="obsWarning" role="status">
          {noteText[now.note]}
        </p>
      )}
      {connected && now.plugin === false && (
        <div className="obsRow">
          OBS has no Spout plugin
          <button
            disabled={busy}
            data-id="output-plugin"
            onClick={() => void run(() => control("plugin"))}
          >
            Get plugin
          </button>
        </div>
      )}
      {!spout && children}
      {(spout || always) && (
        <>
          <SenderStatus sender={sender} />
          {spout && (
            <label>
              Frame rate
              <select
                disabled={busy}
                data-id="output-rate"
                value={now.rate}
                onChange={(e) => change({ rate: Number(e.target.value) })}
              >
                <option value={30}>30 fps</option>
                <option value={60}>60 fps</option>
              </select>
            </label>
          )}
          <label>
            Always send
            <input
              type="checkbox"
              disabled={busy}
              data-id="output-always"
              checked={always}
              onChange={(e) => change({ always: e.target.checked })}
            />
          </label>
        </>
      )}
      <label>
        Clear background
        <input
          type="checkbox"
          disabled={busy}
          data-id="output-clear"
          checked={now.transparent}
          onChange={(e) => change({ transparent: e.target.checked })}
        />
      </label>
    </div>
  );
}

/** Memory that Selecta writes the small picture of each venue to, as
 *  `Shown` in src-tauri/src/desk/stage/spout.rs has it. */
class VenuePreview {
  private readonly header: Uint32Array;
  private readonly frames: ImageData[] = [];

  constructor(readonly buffer: ArrayBuffer) {
    this.header = new Uint32Array(buffer, 0, 3);
  }

  get number() {
    return this.header[0];
  }

  picture(number: number) {
    const w = this.header[1],
      h = this.header[2];
    const slot = number % 2;
    const current = this.frames[slot];
    if (current?.width === w && current.height === h) return current;
    const size = w * h * 4;
    if (!size || 16 + size * 2 > this.buffer.byteLength) return;
    // Both ImageData views follow their native slots. A VideoFrame of it is
    // as quick, and Edge then keeps 300 MB on the card.
    const bytes = new Uint8ClampedArray(this.buffer, 16 + slot * size, size);
    return (this.frames[slot] = new ImageData(bytes, w, h));
  }
}
const memory: Partial<Record<Venue, VenuePreview>> = {};
const asked = new Set<Venue>();
type SharedBuffer = Event & {
  additionalData: Venue;
  getBuffer: () => ArrayBuffer;
};
type PreviewBridge = EventTarget & { releaseBuffer(buffer: ArrayBuffer): void };
const host = window as { chrome?: { webview?: PreviewBridge } };
const bridge = host.chrome?.webview;
bridge?.addEventListener("sharedbufferreceived", (e) => {
  const made = e as SharedBuffer;
  const venue = made.additionalData;
  if (venue !== "simple" && venue !== "orbit") return;
  const buffer = made.getBuffer();
  const old = memory[venue];
  if (old?.buffer === buffer) return;
  // The monitor can move between the workspace and the decks. Keep the
  // current mapping until this venue receives its replacement.
  memory[venue] = new VenuePreview(buffer);
  if (old) bridge.releaseBuffer(old.buffer);
});

type Props = {
  venue: Venue;
  fps: number;
  /** What the page that goes out says it draws. */
  tell: (stage: Told) => void;
};
/** Program as it goes out: the very picture Selecta sends, or while OBS draws
 *  the web page, a second drawing of that page. */
type MonitorProps = Props & { base: string; layout?: VisualScene };
export function ProgramMonitor(props: MonitorProps) {
  return <Picture key={props.venue + props.base + props.fps} {...props} />;
}

function Picture({ tell, ...props }: MonitorProps) {
  const [loading, setLoading] = useState<VisualProgress | null | undefined>(
    null,
  );
  const report = useCallback(
    (stage: Told) => {
      setLoading(
        stage.preparing ?? (stage.picture === "loading" ? null : undefined),
      );
      tell(stage);
    },
    [tell],
  );
  return (
    <>
      {browserStage ? (
        <BrowserProgram venue={props.venue} fps={props.fps} tell={report} />
      ) : (
        <DesktopProgram {...props} tell={report} />
      )}
      {loading !== undefined && (
        <VisualLoading progress={loading ?? undefined} />
      )}
    </>
  );
}

// A warm local output also supplies the dock. Avoid running a second
// copy of the same scene behind the dialog.
let local: number | undefined;
let destination: Venue | undefined;
const listeners = new Set<() => void>();
function watchLocal(update: () => void) {
  listeners.add(update);
  return () => void listeners.delete(update);
}
export function localProgram(venue: Venue, lease: number) {
  local = lease;
  destination = venue;
  listeners.forEach((update) => update());
  return () => {
    if (local !== lease) return;
    local = destination = undefined;
    listeners.forEach((update) => update());
  };
}

function DesktopProgram({ base, layout, ...props }: MonitorProps) {
  const { venue, fps } = props;
  const now = useVisualOutput();
  const here = useSyncExternalStore(watchLocal, () => destination === venue);
  const direct = useBroadcastVenue();
  if (
    here ||
    direct === venue ||
    now?.senders.some((s) => s.venue === venue && s.size)
  )
    return (
      <SentPicture key={venue} {...props} transparent={!!now?.transparent} />
    );
  return (
    <LiveMonitor
      tell={props.tell}
      src={base + "?live=" + venue + "&monitor=1&fps=" + fps}
      layout={layout}
    />
  );
}
export function SentPicture({
  venue,
  fps,
  tell,
  transparent,
  lease,
}: Props & { transparent: boolean; lease?: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [shown, show] = useState(false);
  useEffect(() => {
    let source = memory[venue];
    let current = true;
    let status: Told | undefined;
    // A monitor reopened on an existing buffer waits for the next picture.
    let last = source?.number ?? 0,
      painted = false,
      said = "";
    // Selecta makes the small picture for as long as somebody looks.
    async function look() {
      if (!lease && document.hidden) return;
      const first = !asked.has(venue);
      asked.add(venue);
      const words = await invoke<string>("stage_shown", {
        venue,
        rate: fps,
        first,
        lease,
      });
      if (!current || !words || words === said) return;
      status = JSON.parse((said = words)) as Told;
      if (!lease || painted) tell(status);
    }
    const draw = () => {
      const from = memory[venue],
        to = canvas.current?.getContext("2d");
      if (!from || !to) return;
      if (source !== from) {
        if (source) {
          to.clearRect(0, 0, to.canvas.width, to.canvas.height);
          show(false);
        }
        source = from;
        last = 0;
        painted = false;
      }
      const number = from.number;
      if (number === last) return;
      const picture = from.picture(number);
      if (!picture) return;
      last = number;
      if (to.canvas.width !== picture.width) to.canvas.width = picture.width;
      if (to.canvas.height !== picture.height)
        to.canvas.height = picture.height;
      to.putImageData(picture, 0, 0);
      if (!painted) {
        painted = true;
        show(true);
        if (lease && status) tell(status);
      }
    };
    const quietly = () =>
      void look().catch(() => {
        if (current && lease) tell({ error: "Preview unavailable." });
      });
    quietly();
    const looking = window.setInterval(quietly, 500),
      // Twice as often, as neither waits for the other.
      drawing = window.setInterval(draw, 500 / fps);
    return () => {
      current = false;
      window.clearInterval(looking);
      window.clearInterval(drawing);
    };
  }, [venue, fps, tell, lease]);
  return (
    <canvas
      ref={canvas}
      className="stageMonitor sentPicture"
      role="img"
      aria-label="Program output"
      data-shown={shown}
      data-transparent={transparent}
    />
  );
}
