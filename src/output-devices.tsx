import { useEffect, useState } from "react";
import { type Snapshot, send } from "./api";
import { Pop } from "./widgets";
import { on } from "./flags";
import {
  AsioSetup,
  LivePanel,
  openAsio,
  previousWindows,
  sendAsio,
} from "./audio-routing";
import { dead, refused, sounding } from "./asio-rules";
import { ControllerAudioSetting, StopForAudio } from "./controller-audio";
import { MicDevice } from "./audience-mic";
import { useStopFirst } from "./stop-first";

function useComputerCue(audio: Snapshot["audio"]) {
  const active = audio.desktop;
  const [source, pick] = useState(active?.device ?? "");
  const [level, setLevel] = useState(active?.level ?? 0.25);
  const [error, warn] = useState("");
  const [busy, wait] = useState(false);
  // Follow a change made elsewhere, such as by an agent.
  const live = (active?.device ?? "") + "|" + (active?.level ?? "");
  const [seen, see] = useState(live);
  if (live !== seen && !busy) {
    see(live);
    if (active) {
      pick(active.device);
      setLevel(active.level);
    }
  }
  const devices = audio.devices.filter(
    (d) => d.name !== audio.choice.main && d.name !== audio.choice.phones,
  );
  const available = devices.some((d) => d.name === source);
  async function toggle() {
    wait(true);
    warn("");
    try {
      await send("desktop_cue", { device: active ? "" : source, level });
    } catch (e) {
      warn(String(e));
    } finally {
      wait(false);
    }
  }

  return {
    active,
    source,
    pick,
    level,
    setLevel,
    error,
    warn,
    busy,
    devices,
    available,
    toggle,
  };
}

function ComputerCue({ audio }: { audio: Snapshot["audio"] }) {
  const {
    active,
    source,
    pick,
    level,
    setLevel,
    error,
    warn,
    busy,
    devices,
    available,
    toggle,
  } = useComputerCue(audio);
  return (
    <section className="computerCue" aria-label="Computer audio">
      <div>
        <strong>Computer audio in headphones</strong>
        <button
          type="button"
          aria-pressed={!!active}
          disabled={
            busy ||
            (!active && (!available || !audio.separate || !audio.running))
          }
          onClick={toggle}
        >
          {active ? "On" : "Off"}
        </button>
      </div>
      {audio.separate && audio.running ? (
        <>
          <select
            aria-label="Windows playback device to monitor"
            value={source}
            disabled={busy || !!active}
            onChange={(e) => pick(e.target.value)}
          >
            <option value="">Choose a Windows playback device</option>
            {devices.map((d, i) => (
              <option key={i} value={d.name}>
                {d.name}
              </option>
            ))}
          </select>
          <label>
            Volume
            <input
              type="range"
              min="0"
              max="100"
              value={Math.round(level * 100)}
              disabled={busy}
              onChange={(e) => {
                const next = +e.target.value / 100;
                setLevel(next);
                if (active?.connected)
                  send("desktop_cue_level", { level: next }).catch((e) =>
                    warn(String(e)),
                  );
              }}
            />
            <output>{Math.round(level * 100)}%</output>
          </label>
          {active && !active.connected && (
            <small>Device disconnected. Turn off to choose another.</small>
          )}
        </>
      ) : (
        <small>Needs a separate headphone output</small>
      )}
      {error && (
        <p role="alert" className="bad">
          {error}
        </p>
      )}
    </section>
  );
}
export function useAudioRoute(s: Snapshot, viewingDevices: boolean) {
  const audio = s.audio as Snapshot["audio"] & { browserChannels?: number };
  const browser = audio.browserChannels != null;
  const asio = audio.choice.asio;
  const [drivers, setDrivers] = useState<string[]>([]);
  // An ASIO driver, or empty for Windows audio.
  const [target, setTarget] = useState<string>();
  const [confirming, confirm] = useState<string>();
  const driver = target ?? asio?.device.driver ?? "";
  const [route, setRoute] = useState(() =>
    asio ? previousWindows(audio) : audio.choice,
  );
  const [opening, setOpening] = useState(false);
  // Follow outputs chosen elsewhere, such as by an agent.
  const live = JSON.stringify(audio.choice);
  const [seen, see] = useState(live);
  if (live !== seen && !opening) {
    see(live);
    setRoute(asio ? previousWindows(audio) : audio.choice);
  }
  const [error, warn] = useState("");
  const [prompt, attempt] = useStopFirst(s);
  // Outputs plugged in after launch. The snapshot carries the new list.
  useEffect(() => {
    if (!viewingDevices) return;
    send("audio_devices").catch((e) => warn(String(e)));
    if (on("asio"))
      send<string[]>("asio_drivers").then(setDrivers, (e) => warn(String(e)));
  }, [viewingDevices]);
  // False when it failed or the DJ would rather keep things as they are.
  async function run(open: () => Promise<unknown>, ask?: () => void) {
    if (opening) return false;
    setOpening(true);
    warn("");
    try {
      return await attempt("connect an input", open);
    } catch (e) {
      if (ask && refused(e)) ask();
      else warn(String(e));
      return false;
    } finally {
      setOpening(false);
    }
  }
  // Choosing a driver is the whole switch. A failure reopens the old output.
  async function pick(name: string, stopped = false) {
    confirm(undefined);
    setTarget(name);
    // Something may start while the driver is being checked. Ask then too.
    const unless = stopped || s.review ? undefined : "sounding";
    const ask = () => confirm(name);
    if (name) await run(() => openAsio(name, audio.choice, unless), ask);
    else await apply(previousWindows(audio), unless, ask);
    setTarget(undefined);
  }
  async function apply(
    next: Snapshot["audio"]["choice"],
    unless?: "sounding",
    ask?: () => void,
  ) {
    const choice = { ...next, asio: undefined };
    setRoute(choice);
    const opened = await run(() => send("audio", { choice, unless }), ask);
    // The desk went back to the old output, so show that one.
    if (!opened && audio.running && !browser) setRoute(route);
  }

  return {
    audio,
    browser,
    asio,
    driver,
    drivers,
    setTarget,
    confirming,
    confirm,
    route,
    opening,
    error,
    warn,
    prompt,
    attempt,
    run,
    pick,
    apply,
  };
}

type AudioRoute = ReturnType<typeof useAudioRoute>;

function DriverOptions({ s, outputs }: { s: Snapshot; outputs: AudioRoute }) {
  const { driver, drivers, confirm, confirming, opening, pick } = outputs;
  return (
    <>
      {on("asio") && (
        <label className="audioDriver">
          Audio driver
          <select
            data-id="audio-driver"
            value={driver}
            disabled={opening}
            onChange={(e) => {
              const name = e.target.value;
              if (sounding(s) && !s.review) confirm(name);
              else void pick(name);
            }}
          >
            <option value="">Windows audio (WASAPI)</option>
            {Array.from(new Set(driver ? [driver, ...drivers] : drivers)).map(
              (name) => (
                <option key={name} value={name}>
                  ASIO · {name}
                </option>
              ),
            )}
          </select>
        </label>
      )}
      {on("asio") && <ControllerAudioSetting model={s.controller} />}
      {confirming != null && !dead(s) && (
        <StopForAudio
          s={s}
          frame={Pop}
          stop={() => void pick(confirming, true)}
          keep={() => confirm(undefined)}
        />
      )}
    </>
  );
}

function BrowserOutputs({
  outputs,
  channels,
}: {
  outputs: AudioRoute;
  channels: number;
}) {
  const {
    audio,
    route: { main },
    warn,
  } = outputs;
  return (
    <>
      {navigator.mediaDevices &&
        "selectAudioOutput" in navigator.mediaDevices && (
          <button
            type="button"
            onClick={() =>
              send("audio_devices", { choose: true }).catch((e) =>
                warn(String(e)),
              )
            }
          >
            Allow an output
          </button>
        )}
      {channels < 4 && (audio.devices.length < 2 || !main) && (
        <small>
          {audio.devices.length < 2
            ? "Headphones need a second output"
            : "Choose a master output first"}
        </small>
      )}
    </>
  );
}

function DeviceOutputs({ s, outputs }: { s: Snapshot; outputs: AudioRoute }) {
  const { audio, browser, route, opening, apply, attempt } = outputs;
  const { main, microphone = "" } = route;
  const cue = route.speaker_cue
    ? "speakers"
    : route.phones
      ? "device/" + route.phones
      : "pair/" + route.pair;
  const channels =
    !main && browser
      ? audio.browserChannels!
      : audio.devices.find((d) => d.name === main)?.channels || 2;

  return (
    <>
      <label>
        Master output · channels 1 + 2
        <select
          value={main}
          disabled={opening}
          onChange={(e) => {
            // Pair numbers belong to the old device. Never carry a
            // speaker cue or a conflicting phones route to a new master.
            const next = e.target.value;
            void apply({
              main: next,
              microphone,
              pair: 0,
              speaker_cue: false,
              phones: next && next !== route.phones ? route.phones : "",
            });
          }}
        >
          <option value="">
            {browser ? "Browser default" : "Windows default device"}
          </option>
          {audio.devices.map((d, i) => (
            <option key={i} value={d.name}>
              {d.name} · {d.channels} ch
            </option>
          ))}
        </select>
      </label>
      <label>
        Headphones
        <select
          value={cue}
          disabled={opening}
          onChange={(e) => {
            const value = e.target.value;
            void apply({
              main,
              microphone,
              pair: value.startsWith("pair/") ? Number(value.slice(5)) : 0,
              speaker_cue: value === "speakers",
              phones: value.startsWith("device/") ? value.slice(7) : "",
            });
          }}
        >
          <option value="pair/0">Off</option>
          {!browser && <option value="speakers">Cue through speakers</option>}
          {Array.from({ length: Math.floor(channels / 2) - 1 }, (_, i) => (
            <option key={i} value={"pair/" + (i + 1)}>
              Same device · channels {3 + i * 2} + {4 + i * 2}
            </option>
          ))}
          {audio.devices
            .filter((d) => d.name !== main && (!browser || !!main))
            .map((d, i) => (
              <option key={i} value={"device/" + d.name}>
                {d.name} · 1 + 2
              </option>
            ))}
        </select>
      </label>
      {browser && <BrowserOutputs outputs={outputs} channels={channels} />}
      {cue === "speakers" && <p>Everyone near your speakers hears the cue.</p>}
      {audio.microphones && (
        <section className="micCard" data-id="audience-mic-card">
          <MicDevice s={s} />
          {audio.choice.microphone && <LivePanel s={s} attempt={attempt} />}
        </section>
      )}
      <OutputStatus outputs={outputs} />
    </>
  );
}

function OutputStatus({ outputs }: { outputs: AudioRoute }) {
  const { opening, audio, error, apply, route } = outputs;
  if (opening) return <p role="status">Switching audio…</p>;
  if (!error && !audio.error && audio.running) return null;
  return (
    <div>
      <p className="bad" role="alert">
        {error || audio.error || "Audio output is offline."}
      </p>
      <button onClick={() => void apply(route)}>Retry outputs</button>
    </div>
  );
}

export function OutputDevices({
  s,
  outputs,
  close,
}: {
  s: Snapshot;
  outputs: AudioRoute;
  close: () => void;
}) {
  const {
    audio,
    browser,
    driver,
    asio,
    opening,
    error,
    attempt,
    setTarget,
    run,
  } = outputs;

  return (
    <>
      <DriverOptions s={s} outputs={outputs} />
      {driver ? (
        asio && (!opening || driver === asio.device.driver) ? (
          <AsioSetup
            s={s}
            current={asio}
            error={error}
            busy={opening}
            attempt={attempt}
            open={(patch) => {
              setTarget(driver);
              void run(() => sendAsio(patch)).then((opened) => {
                setTarget(undefined);
                if (opened) close();
              });
            }}
          />
        ) : (
          <p role="status">Switching audio…</p>
        )
      ) : (
        <DeviceOutputs s={s} outputs={outputs} />
      )}
      {!browser && <ComputerCue audio={audio} />}
    </>
  );
}
