import { getSetting, setSettings } from "./settings-store";
import { useEffect, useState, useSyncExternalStore } from "react";
import { rates } from "./stage-delivery";
import { complain, send } from "./api";
import type { Venue } from "./visual-show";
import { on } from "./flags";
import { streamLine, streamProblem, type Stream } from "./stream-text";
import { VisualsNote } from "./visuals-status";
import { browserStage } from "./stage-live-adapter";
import { OutputControls, type VisualOutput } from "./visual-outputs";
import {
  sameStatus,
  withoutDismissed,
  type VisualsStatus,
} from "./visuals-text";
import "./obs-connect.css";

const widths = [640, 960, 1280, 1600, 1920, 2560, 3840];
/** `Control::status` in src-tauri/src/desk/obs_control.rs. */
export type Link = {
  state: "connected" | "waiting" | "password" | "disabled" | "missing";
  collection: string | null;
  port: number;
  /** The DJ typed the password in use. */
  typed: boolean;
  trouble: string | null;
  /** The venues with a source in OBS. */
  added: Venue[];
};
type Sound = { enabled: boolean; connected?: boolean };
type Setup = {
  scene: string;
  /** Sources in OBS that also hear the mix. */
  doubles: string[];
};
export const control = <T,>(
  action: string,
  params: Record<string, unknown> = {},
) => send<T>("obs_control", { action, ...params });

/** The outputs this scene collection uses, on again. */
async function restoreOutputs() {
  const used = await control<{ stage: boolean; sound: boolean }>("startup");
  await Promise.all([
    used.sound &&
      send("obs", { enable: true }).then(() => control("refreshSound")),
    used.stage &&
      send("stage", { enable: true }).then(() => {
        window.dispatchEvent(new Event("stage-change"));
        return control("refreshStage");
      }),
  ]);
}

// One poll for the whole app, so a stream in trouble shows on the decks too.
let stream: Stream | null = null;
let dismissed: Stream["state"] | undefined;
let visuals: VisualsStatus | undefined;
let aside: string | undefined;
let link: Link | undefined;
let output: VisualOutput | undefined;
let restored = false;
let started = false;
let poll = 0;
const watchers = new Set<() => void>();
type Watched = {
  stream: Stream | null;
  visuals: VisualsStatus;
  obs: Link;
  output?: VisualOutput;
};
/** Without what changes with every picture. */
const outputFacts = [
  ...["way", "plugin", "rate", "transparent", "always"],
  ...["note", "senders"],
  ...["venue", "name", "size", "sending", "fault"],
];
function publishOutput(now?: Watched | null) {
  if (now?.output) {
    const facts = JSON.stringify(now.output, outputFacts);
    if (facts !== JSON.stringify(output))
      output = JSON.parse(facts) as VisualOutput;
  }
}

function startOutputs() {
  // Resolume and others wait for it, whether OBS is there or not.
  if (output?.always.length && !started) {
    started = true;
    void send("stage", { enable: true }).then(
      () => window.dispatchEvent(new Event("stage-change")),
      complain,
    );
  }
  if (link?.state === "connected" && !restored) {
    restored = true;
    void restoreOutputs().catch(complain);
  }
}

function publish(now?: Watched | null) {
  const next = now?.stream ?? null;
  if (next?.state !== dismissed) dismissed = undefined;
  stream = next;
  if (now?.visuals.kind !== aside) aside = undefined;
  // Every answer has a new time. Only a new meaning draws the switcher again.
  const seen = withoutDismissed(now?.visuals, aside);
  if (!seen || !visuals || !sameStatus(seen, visuals)) visuals = seen;
  // A read that failed says nothing about the connection.
  if (now && JSON.stringify(now.obs) !== JSON.stringify(link)) link = now.obs;
  publishOutput(now);
  startOutputs();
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
  if (watchers.size === 1 && on("stage") && !browserStage) void read();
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
export const readObs = read;
export const useVisualOutput = () => useSyncExternalStore(watch, () => output);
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
  const line = now.state !== "idle" && streamLine(now);
  if (!problem && !line) return null;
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

const serverSettings = "OBS > Tools > WebSocket Server Settings";
export const linkName = {
  connected: "Connected",
  waiting: "Waiting for OBS",
  password: "Wrong password",
  disabled: "Turn on the WebSocket server in OBS",
  missing: "OBS not found",
} satisfies Record<Link["state"], string>;
export const useObsLink = () => useSyncExternalStore(watch, () => link);
/** Under the OBS button in Visuals, and in Audio. */
export function ObsConnect({ venue }: { venue: Venue }) {
  const now = useObsLink();
  return now && <Panel key={venue} venue={venue} link={now} />;
}
function needsConnection(link: Link) {
  return (
    link.state === "password" ||
    link.state === "missing" ||
    (link.state !== "connected" && link.trouble)
  );
}

function ConnectionForm({
  link,
  busy,
  act,
}: {
  link: Link;
  busy: boolean;
  act: (action: string, params?: Record<string, unknown>) => Promise<void>;
}) {
  return (
    <form
      data-hint={serverSettings}
      onSubmit={(e) => {
        e.preventDefault();
        const typed = new FormData(e.currentTarget);
        e.currentTarget.reset();
        void act("connect", {
          port: Number(typed.get("port")),
          password: typed.get("password"),
        });
      }}
    >
      <label>
        Port
        <input
          key={link.port}
          name="port"
          type="number"
          min="1024"
          max="65535"
          required
          defaultValue={link.port}
        />
      </label>
      <label>
        Password
        <input name="password" type="password" autoComplete="off" />
      </label>
      <button className="primary" disabled={busy}>
        Connect
      </button>
    </form>
  );
}

function SoundControls({
  added,
  busy,
  sound,
  report,
  setup,
}: {
  added: boolean;
  busy: boolean;
  sound?: Sound;
  report?: Setup;
  setup: (soundOnly: boolean) => void;
}) {
  return (
    <>
      <div className="obsRow">
        Sound
        <span>
          {sound?.connected
            ? "Connected"
            : sound?.enabled
              ? "Waiting for OBS"
              : "Off"}
        </span>
      </div>
      <div className="obsButtons">
        <button
          className={added ? "" : "primary"}
          disabled={busy}
          onClick={() => setup(false)}
        >
          {added ? "Repair" : "Add to OBS"}
        </button>
        <button disabled={busy} onClick={() => setup(true)}>
          Sound only
        </button>
      </div>
      {report && <p role="status">In scene “{report.scene}”</p>}
      {!!report?.doubles.length && (
        <p className="obsWarning">
          Also hears the mix: {report.doubles.join(", ")}
        </p>
      )}
    </>
  );
}

function Panel({ venue, link }: { venue: Venue; link: Link }) {
  const connected = link.state === "connected",
    added = link.added.includes(venue);
  const status = useVisualsStatus();
  const [sound, setSound] = useState<Sound>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [report, setReport] = useState<Setup>();
  const [width, setWidth] = useState(() => getSetting("obs.width", venue));
  const [fps, setFps] = useState(() => getSetting("obs.fps", venue));
  useEffect(() => {
    if (busy || !connected) return;
    let stopped = false;
    const refresh = () =>
      send<Sound>("obs").then(
        (now) => {
          if (!stopped) setSound(now);
        },
        () => {},
      );
    void refresh();
    const timer = window.setInterval(refresh, 2500);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [busy, connected]);
  useEffect(() => {
    setReport(undefined);
    setError("");
  }, [link.collection]);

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
  const act = (action: string, params?: Record<string, unknown>) =>
    run(async () => {
      await control(action, params);
      await read();
    });
  async function setup(soundOnly: boolean) {
    setReport(undefined);
    await send("obs", { enable: true });
    if (!soundOnly) {
      await send("stage", { enable: true });
      window.dispatchEvent(new Event("stage-change"));
    }
    setReport(await control<Setup>("setup", { venue, soundOnly, width, fps }));
    await read();
    if (!soundOnly) {
      setSettings({ ["obs.width@" + venue]: width, ["obs.fps@" + venue]: fps });
    }
  }
  return (
    <section className="obsConnect" data-id="obs-connect" aria-busy={busy}>
      {(connected || status?.state === "not-showing") && <VisualsNote />}
      {(!connected || !status) && (
        <div className="obsRow" data-hint={serverSettings}>
          <strong role="status">{linkName[link.state]}</strong>
          {link.typed && (
            <span>
              Password entered{" "}
              <button disabled={busy} onClick={() => void act("forget")}>
                Change
              </button>
            </span>
          )}
        </div>
      )}
      <StreamReadout />
      {needsConnection(link) && (
        <ConnectionForm link={link} busy={busy} act={act} />
      )}
      <OutputControls venue={venue} busy={busy} connected={connected} run={run}>
        {connected && (
          <>
            <label>
              Size
              <select
                disabled={busy}
                value={width}
                onChange={(e) => setWidth(Number(e.target.value))}
              >
                {[...new Set([...widths, width])].map((w) => (
                  <option key={w} value={w}>
                    {w} × {(w * 9) / 16}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Frame rate
              <select
                disabled={busy}
                value={fps}
                onChange={(e) => setFps(Number(e.target.value))}
              >
                <option value={0}>Follow OBS</option>
                {rates.map((rate) => (
                  <option key={rate} value={rate}>
                    {rate} fps
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
      </OutputControls>
      {connected && (
        <SoundControls
          added={added}
          busy={busy}
          sound={sound}
          report={report}
          setup={(soundOnly) => void run(() => setup(soundOnly))}
        />
      )}
      {(error || link.trouble) && (
        <p role="alert" className="obsWarning">
          {error || link.trouble}
        </p>
      )}
    </section>
  );
}
