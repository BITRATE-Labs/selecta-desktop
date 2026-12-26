import { useEffect, useState, useRef, useSyncExternalStore } from "react";
import { rates } from "./stage-delivery";
import { send } from "./api";
import { on } from "./flags";
import { streamLine, streamProblem, type Stream } from "./stream-text";
import {
  pagesOpen,
  sameStatus,
  withoutDismissed,
  type VisualsStatus,
} from "./visuals-text";
import "./obs-connect.css";

const widths = [640, 960, 1280, 1600, 1920, 2560, 3840];
type Venue = "simple" | "orbit";
type Status = {
  collection: string | null;
  remember: boolean;
  reconnect: boolean;
  port: number;
  restoreStage?: boolean | null;
};
type Output = {
  enabled: boolean;
  url?: string;
  clients?: number;
  connected?: boolean;
};
type Setup = {
  scene: string;
  collection: string;
  adopt?: Record<string, string>;
  desktop?: boolean;
  scaled?: boolean;
  outputFps?: number | null;
};
const control = <T,>(action: string, params: Record<string, unknown> = {}) =>
  send<T>("obs_control", { action, ...params });

export async function reconnectObs(): Promise<void> {
  const startup = await control<Status>("startup");
  if (startup.restoreStage == null) return;
  await Promise.all([
    send("obs", { enable: true }),
    startup.restoreStage
      ? send<Output>("stage", { enable: true }).then(async (stage) => {
          window.dispatchEvent(new Event("stage-change"));
          if (stage.url) await control("refreshStage", { base: stage.url });
        })
      : undefined,
  ]);
}

// One poll for the whole app, so a stream in trouble shows on the decks too.
let stream: Stream | null = null;
let dismissed: Stream["state"] | undefined;
let visuals: VisualsStatus | undefined;
let aside: string | undefined;
let poll = 0;
const watchers = new Set<() => void>();
type Watched = { stream: Stream | null; visuals: VisualsStatus };
function publish(now?: Watched | null) {
  const next = now?.stream ?? null;
  if (next?.state !== dismissed) dismissed = undefined;
  stream = next;
  if (now?.visuals.kind !== aside) aside = undefined;
  // Every answer has a new time. Only a new meaning draws the switcher again.
  const seen = withoutDismissed(now?.visuals, aside);
  if (!seen || !visuals || !sameStatus(seen, visuals)) visuals = seen;
  watchers.forEach((f) => f());
}
async function read() {
  try {
    publish(await control<Watched | null>("watch"));
  } catch {
    publish();
  }
  const quiet =
    (!stream || stream.state === "idle" || stream.state === "stopped") &&
    (!visuals || visuals.state === "off" || visuals.state === "ready");
  // Leaving and coming back mid-request must not start a second loop.
  window.clearTimeout(poll);
  if (watchers.size) poll = window.setTimeout(read, quiet ? 2500 : 1000);
}
function watch(f: () => void) {
  watchers.add(f);
  if (watchers.size === 1 && on("stage")) void read();
  return () => {
    watchers.delete(f);
    if (!watchers.size) window.clearTimeout(poll);
  };
}
function dismiss() {
  dismissed = stream?.state;
  // A new object, so that every warning on screen draws again.
  stream = stream && { ...stream };
  watchers.forEach((f) => f());
}
const useStream = () => useSyncExternalStore(watch, () => stream);
export const useVisualsStatus = () =>
  useSyncExternalStore(watch, () => visuals);
export function dismissVisuals() {
  aside = visuals?.kind;
  visuals = withoutDismissed(visuals, aside);
  watchers.forEach((f) => f());
}

/** Trouble that is over stays on screen until it is dismissed. */
function Dismiss({ state }: { state: Stream["state"] }) {
  return state === "stopped" || state === "lost" ? (
    <button aria-label="Dismiss stream warning" onClick={dismiss}>
      &times;
    </button>
  ) : null;
}
/** Nothing while the stream is well. */
export function StreamAlert() {
  const now = useStream();
  const problem = streamProblem(now);
  if (!now || !problem || dismissed === now.state) return null;
  return (
    <b
      className={"streamAlert" + (problem.bad ? " severe" : "")}
      role="alert"
      data-id="stream-alert"
      data-hint={problem.help}
    >
      {problem.short}
      <Dismiss state={now.state} />
    </b>
  );
}
function StreamReadout() {
  const now = useStream();
  if (!now) return null;
  const problem = dismissed === now.state ? undefined : streamProblem(now);
  const line = streamLine(now);
  return (
    <div className="obsStream" data-id="obs-stream">
      {problem && (
        <p className={problem.bad ? "obsBad" : "obsWarning"}>
          <strong>{problem.short}.</strong> {problem.help}{" "}
          <Dismiss state={now.state} />
        </p>
      )}
      {line && (
        <span className={now.state === "live" ? "obsOnline" : ""}>{line}</span>
      )}
    </div>
  );
}

export function ObsConnect({ venue }: { venue: Venue }) {
  return <ConnectionPanel key={venue} venue={venue} />;
}
function ConnectionPanel({ venue }: { venue: Venue }) {
  const [status, setStatus] = useState<Status>();
  const [stage, setStage] = useState<Output>();
  const [master, setMaster] = useState<Output>();
  const [port, setPort] = useState("4455");
  const password = useRef<HTMLInputElement>(null);
  const [remember, setRemember] = useState(false);
  const [reconnect, setReconnect] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [report, setReport] = useState<Setup>();
  const [audioOnly, setAudioOnly] = useState(false);
  const [image, setImage] = useState("");
  const first = useRef(true);
  const name = venue === "simple" ? "Full frame" : "Orbit UVs";
  const key = "selecta-obs-video-" + venue;
  const [width, setWidth] = useState(
    () =>
      Number(localStorage.getItem(key + "-width")) ||
      (venue === "simple" ? 1280 : 1920),
  );
  const [fps, setFps] = useState(() =>
    Number(localStorage.getItem(key + "-fps") ?? 0),
  );
  const [custom, setCustom] = useState(!widths.includes(width));
  const height = (width * 9) / 16;
  const valid =
    width >= 640 &&
    width <= 3840 &&
    width % 32 === 0 &&
    (fps === 0 || rates.includes(fps));

  useEffect(() => {
    if (busy) return;
    let stopped = false;
    let timer: number;
    let failed = "";
    async function refresh() {
      try {
        const [current, screen, audio] = await Promise.all([
          control<Status>("status"),
          send<Output>("stage"),
          send<Output>("obs"),
        ]);
        if (stopped) return;
        setStatus(current);
        // Selecta can reconnect by itself. Its own old error is then untrue.
        setError((e) => (e === failed ? "" : e));
        setStage(screen);
        setMaster(audio);
        if (first.current) {
          first.current = false;
          setRemember(current.remember);
          setReconnect(current.reconnect);
          setPort(String(current.port));
        }
      } catch (e) {
        if (!stopped) {
          setStatus(undefined);
          setError((failed = String(e)));
        }
      } finally {
        if (!stopped) timer = window.setTimeout(refresh, 2500);
      }
    }
    void refresh();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [busy]);
  const collection = status?.collection;
  useEffect(() => {
    setImage("");
    setReport(undefined);
  }, [collection]);

  async function run(task: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await task();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  function connect() {
    const input = password.current;
    if (!input) return;
    const pending = control<Status>("connect", {
      port: Number(port),
      password: input.value,
      remember,
      reconnect: remember && reconnect,
    });
    input.value = "";
    return pending.then(setStatus);
  }
  async function setup(onlyAudio: boolean, adopt?: Setup["adopt"]) {
    setReport(undefined);
    setImage("");
    setAudioOnly(onlyAudio);
    const audio = await send<Output>("obs", { enable: true });
    setMaster(audio);
    let stageUrl: string | undefined;
    if (!onlyAudio) {
      const screen = await send<Output>("stage", { enable: true });
      setStage(screen);
      window.dispatchEvent(new Event("stage-change"));
      if (!screen.url) throw Error("Start Stage before adding this venue.");
      stageUrl = screen.url + "?live=" + venue;
    }
    const result = await control<Setup>("setup", {
      venue,
      collection,
      adopt,
      audioOnly: onlyAudio,
      audio: audio.url,
      stage: stageUrl,
      video: onlyAudio ? undefined : { width, height, fps },
    });
    setReport(result);
    if (!onlyAudio && !result.adopt) {
      localStorage.setItem(key + "-width", String(width));
      localStorage.setItem(key + "-fps", String(fps));
    }
  }
  return (
    <section className="obsConnect" data-id="obs-connect" aria-busy={busy}>
      <div className="obsConnectRow" role="status">
        <strong className={collection ? "obsOnline" : ""}>
          {collection ? "OBS connected · " + collection : "OBS disconnected"}
        </strong>
        <span>Stage · {stage?.enabled ? pagesOpen(stage.clients) : "off"}</span>
        <span>
          Master ·{" "}
          {master?.connected
            ? "connected"
            : master?.enabled
              ? "waiting"
              : "off"}
        </span>
      </div>
      <StreamReadout />
      <div className="obsConnectRow">
        <label>
          OBS source
          <select
            disabled={busy}
            value={custom ? "custom" : width}
            onChange={(e) => {
              setCustom(e.target.value === "custom");
              if (e.target.value !== "custom") setWidth(Number(e.target.value));
              setReport(undefined);
            }}
          >
            {widths.map((w) => (
              <option key={w} value={w}>
                {w} × {(w * 9) / 16}
              </option>
            ))}
            <option value="custom">Custom 16:9</option>
          </select>
        </label>
        {custom && (
          <label>
            Width
            <input
              type="number"
              min={640}
              max={3840}
              step={32}
              value={width || ""}
              disabled={busy}
              onChange={(e) => {
                setWidth(Number(e.target.value));
                setReport(undefined);
              }}
            />
            {valid ? "× " + height : "640 to 3840 in steps of 32"}
          </label>
        )}
        <label>
          Frame rate
          <select
            disabled={busy}
            value={fps}
            onChange={(e) => {
              setFps(Number(e.target.value));
              setReport(undefined);
            }}
          >
            <option value={0}>Follow OBS</option>
            {rates.map((rate) => (
              <option key={rate} value={rate}>
                {rate} fps
              </option>
            ))}
          </select>
        </label>
        <span>Apply with Add to OBS / repair.</span>
        {(fps > 30 || width > 1920) && (
          <span className="obsWarning">Higher settings use more GPU.</span>
        )}
      </div>
      {collection ? (
        <>
          <div className="obsConnectRow">
            <button
              className="primary"
              disabled={busy || !valid}
              onClick={() => void run(() => setup(false))}
            >
              Add to OBS / repair · {name}
            </button>
            <button disabled={busy} onClick={() => void run(() => setup(true))}>
              Audio only
            </button>
            <button
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  setImage("");
                  setImage(
                    (await control<{ image: string }>("preview", { venue }))
                      .image,
                  );
                })
              }
            >
              Check OBS picture
            </button>
            <button
              disabled={busy}
              onClick={() =>
                void run(async () =>
                  setStatus(await control<Status>("disconnect")),
                )
              }
            >
              Disconnect
            </button>
          </div>
          <p>
            Setup adds sources to Selecta ·{" "}
            {venue === "simple" ? "ESRR" : "Orbit"}. Switch scenes in OBS.
            Disconnect leaves both outputs running.
          </p>
          {report?.adopt ? (
            <div className="obsConnectRow obsWarning">
              <span>
                {report.collection} already contains{" "}
                {Object.keys(report.adopt).join(", ")}. Allow Selecta to manage
                these items?{" "}
                {audioOnly
                  ? ""
                  : "This can switch an existing Browser Source to live visuals and fit it to the canvas. "}
                Changes may affect a live scene.
              </span>
              <button
                disabled={busy}
                onClick={() => void run(() => setup(audioOnly, report.adopt))}
              >
                Use existing items
              </button>
              <button disabled={busy} onClick={() => setReport(undefined)}>
                Cancel
              </button>
            </div>
          ) : (
            report && (
              <div role="status">
                <p>
                  {report.scene} is set up for{" "}
                  {audioOnly ? "master audio" : "Stage and master audio"}. Check
                  the picture and meters in OBS.
                </p>
                {!audioOnly &&
                  fps !== 0 &&
                  report.outputFps &&
                  Math.abs(report.outputFps - fps) > 0.1 && (
                    <p className="obsWarning">
                      OBS outputs {+report.outputFps.toFixed(2)} fps. Match the
                      source rate for smoother motion.
                    </p>
                  )}
                {report.scaled && (
                  <p className="obsWarning">
                    OBS will scale {name}. Match the canvas and output to{" "}
                    {width} × {height} for pixel alignment.
                  </p>
                )}
                <p className={report.desktop ? "obsWarning" : ""}>
                  {report.desktop ? "Desktop capture detected. " : ""}Check that
                  Desktop Audio is not capturing the same mix twice.
                </p>
              </div>
            )
          )}
          {image && (
            <figure>
              <img
                src={image}
                alt={name + " Browser Source snapshot from OBS"}
              />
              <figcaption>
                OBS source snapshot · {name}{" "}
                <button onClick={() => setImage("")}>Close picture</button>
              </figcaption>
            </figure>
          )}
        </>
      ) : (
        <>
          <p>
            In OBS, open Tools &gt; WebSocket Server Settings. Enable the server
            and authentication, then enter the local server details.
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void run(async () => {
                await connect();
              });
            }}
          >
            <div className="obsConnectRow">
              <label>
                Port{" "}
                <input
                  type="number"
                  min="1024"
                  max="65535"
                  required
                  value={port}
                  onChange={(e) => setPort(e.target.value)}
                />
              </label>
              <label>
                Password{" "}
                <input
                  ref={password}
                  type="password"
                  autoComplete="off"
                  placeholder={status?.remember ? "Saved password" : ""}
                  required={!status?.remember || Number(port) !== status.port}
                />
              </label>
              <button className="primary" disabled={busy}>
                Connect OBS
              </button>
            </div>
            <div className="obsConnectRow">
              <label>
                <input
                  type="checkbox"
                  checked={remember}
                  onChange={(e) => {
                    setRemember(e.target.checked);
                    if (!e.target.checked) setReconnect(false);
                  }}
                />{" "}
                Remember in Windows Credential Manager
              </label>
              <label>
                <input
                  type="checkbox"
                  disabled={!remember}
                  checked={reconnect}
                  onChange={(e) => setReconnect(e.target.checked)}
                />{" "}
                Reconnect automatically and restore outputs on launch
              </label>
            </div>
          </form>
        </>
      )}
      {status?.remember && (
        <div className="obsConnectRow">
          <button
            disabled={busy}
            onClick={() =>
              void run(async () => {
                setStatus(await control<Status>("forget"));
                setRemember(false);
                setReconnect(false);
              })
            }
          >
            Forget password
          </button>
          {status.reconnect && <span>Automatic reconnect on</span>}
        </div>
      )}
      {error && (
        <p role="alert" className="obsWarning">
          {error}
        </p>
      )}
    </section>
  );
}
