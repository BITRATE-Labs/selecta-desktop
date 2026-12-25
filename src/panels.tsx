import { OutputPanel } from "./output";
import { isComputer } from "./computer-rows";
import { computerLoad } from "./computers";
import { sharedOrigin } from "./shared-browser";
import { sharedLoad } from "./sharing";
import { readSets, subscribeSets } from "./set-history";
import { labelSet, type SessionMode } from "./session-label";
import { readRecordedSet, RecordingMode } from "./recordings";
import { ClipEditor } from "./clip-editor";
import { sourceEpoch, rowSource } from "./rekordbox";
import { bindingName } from "./midi-targets";
import { useState, useEffect, useRef } from "react";
import {
  type Song,
  type Side,
  type Snapshot,
  type Deck,
  type Midi,
  type MidiRow,
  sides,
  type Take,
  blank,
  external,
  roleName,
  timeLabel,
  letter,
  clock,
  send,
  issue,
  complain,
  mayUse,
} from "./api";
import { Pop } from "./widgets";
import { browserMusic } from "./browser-music";
import { ControllerProfile } from "./controller";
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
import { useStopFirst } from "./stop-first";
import { JumpTest } from "./jump-check";
import { Icon } from "./icons";
import { StageOutput } from "./stage-output";
import { ObsConnect } from "./obs-connect";
type Close = { close: () => void };
const quickProbe = "probesize=64 analyzeduration=10000";
export function ObsSetup({ s }: { s: Snapshot }) {
  const [venue, setVenue] = useState<"simple" | "orbit">("simple");
  if (!on("stage")) return <ObsOutput s={s} />;
  return (
    <>
      <label>
        Layout template
        <select
          value={venue}
          onChange={(e) =>
            setVenue(e.target.value === "orbit" ? "orbit" : "simple")
          }
        >
          <option value="simple">Full frame</option>
          <option value="orbit">Orbit UVs</option>
        </select>
      </label>
      <ObsConnect venue={venue} />
      <details>
        <summary>Advanced · Manual source addresses</summary>
        <ObsOutput s={s} />
        <StageOutput />
      </details>
    </>
  );
}
export function ObsOutput({ s }: { s: Snapshot }) {
  const [busy, setBusy] = useState(false);
  const [copied, showCopied] = useState<"address" | "options">();
  const [error, warn] = useState("");
  const [address, select] = useState("");
  const enabled = !!s.obs;
  async function toggle() {
    setBusy(true);
    warn("");
    showCopied(undefined);
    select("");
    try {
      await send("obs", { enable: !enabled });
    } catch (e) {
      warn(String(e));
    } finally {
      setBusy(false);
    }
  }
  async function copy(what: "address" | "options") {
    warn("");
    showCopied(undefined);
    try {
      const value =
        what === "address"
          ? (await send<{ url?: string }>("obs")).url
          : quickProbe;
      if (!value) return;
      try {
        await navigator.clipboard.writeText(value);
        showCopied(what);
        select("");
      } catch {
        select(value);
      }
    } catch (e) {
      warn(String(e));
    }
  }
  return (
    <section className="obsOutput" data-id="obs-output">
      <div className="obsHead">
        <div>
          <h3>Send master to OBS</h3>
          <span data-id="obs-status">
            {!enabled
              ? "Off"
              : s.obs?.connected
                ? "Connected"
                : "Waiting for OBS"}
          </span>
        </div>
        <button
          data-id="obs-toggle"
          disabled={
            busy ||
            !!s.review ||
            (!enabled && !s.audio.running && !s.audio.continuing)
          }
          className={enabled ? "" : "primary"}
          onClick={() => void toggle()}
        >
          {enabled ? "Stop output" : "Start output"}
        </button>
      </div>
      <p>
        {s.review
          ? "Return to the decks to send live audio."
          : !s.audio.running && !s.audio.continuing
            ? "Open an audio output before starting."
            : "Only the stereo master goes to OBS on this computer. Headphone cue and sample previews stay private."}
      </p>
      <ol>
        <li>
          Add a <strong>Media Source</strong> in OBS and uncheck{" "}
          <strong>Local File</strong>.
        </li>
        <li>
          Paste the address into <strong>Input</strong>. Set{" "}
          <strong>Input Format</strong> to <code>wav</code>.
        </li>
        <li>
          For a faster start, paste <code>{quickProbe}</code> into{" "}
          <strong>FFmpeg Options</strong>.
        </li>
        <li>
          Mute any desktop capture of the same mix to avoid hearing it twice.
        </li>
      </ol>
      <div className="obsHead">
        <button
          data-id="obs-copy"
          disabled={!enabled}
          onClick={() => void copy("address")}
        >
          <Icon name="link" size={15} />
          {copied === "address" ? "Address copied" : "Copy OBS address"}
        </button>
        <button data-id="obs-copy-options" onClick={() => void copy("options")}>
          {copied === "options" ? "Options copied" : "Copy FFmpeg options"}
        </button>
        <span>Stereo · 48 kHz · Lossless</span>
      </div>
      {address && (enabled || address === quickProbe) && (
        <input
          aria-label={address === quickProbe ? "FFmpeg options" : "OBS address"}
          data-agent-secret
          value={address}
          readOnly
          onFocus={(e) => e.target.select()}
        />
      )}
      <p className="obsHelp">
        Master audio follows you between Solo and rooms. Opening a recording
        stops the feed.
      </p>
      {s.obs?.missed ? (
        <p className="bad">
          OBS fell behind by {s.obs.missed * 10} ms in total. Check the
          recording for gaps.
        </p>
      ) : null}
      {error && <p className="bad">{error}</p>}
    </section>
  );
}
function ComputerCue({ audio }: { audio: Snapshot["audio"] }) {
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
          <small>
            {active && !active.connected
              ? "Device disconnected. Turn off to choose another."
              : "Choose where Windows plays other apps. Keep Selecta on a different output."}
          </small>
        </>
      ) : (
        <small>Open a separate headphone output to monitor other apps.</small>
      )}
      {error && (
        <p role="alert" className="bad">
          {error}
        </p>
      )}
    </section>
  );
}
const audioTabs = ["devices", "master", "phones", "obs"] as const;
type AudioTab = (typeof audioTabs)[number];
const labels = {
  devices: "Devices",
  master: "Master EQ",
  phones: "Speakers & headphones",
  obs: "OBS",
};
export function AudioSetup({
  s,
  close,
  initial,
}: { s: Snapshot; initial: AudioTab } & Close) {
  const audio = s.audio as Snapshot["audio"] & { browserChannels?: number };
  const browser = audio.browserChannels != null;
  const [tab, choose] = useState<AudioTab>(initial);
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
  const [error, warn] = useState("");
  const [prompt, attempt] = useStopFirst(s);
  // Outputs plugged in after launch. The snapshot carries the new list.
  useEffect(() => {
    if (tab !== "devices") return;
    send("audio_devices").catch((e) => warn(String(e)));
    if (on("asio"))
      send<string[]>("asio_drivers").then(setDrivers, (e) => warn(String(e)));
  }, [tab]);
  // False when it failed or the DJ would rather keep things as they are.
  async function run(
    open: () => Promise<unknown>,
    ask?: () => void,
    task = "connect an input",
  ) {
    if (opening) return false;
    setOpening(true);
    warn("");
    try {
      return await attempt(task, open);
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
    const opened = await run(
      () => send("audio", { choice, unless }),
      ask,
      "connect a microphone",
    );
    // The desk went back to the old output, so show that one.
    if (!opened && audio.running && !browser) setRoute(route);
  }
  return (
    <Pop title="Audio" close={close} closeId="bus-close" dismissOutside>
      {prompt}
      <div className="outputNav">
        <div
          className="audioTabs"
          role="tablist"
          aria-label="Audio destinations"
        >
          {audioTabs.map((key) => (
            <button
              role="tab"
              type="button"
              key={key}
              data-id={
                key === "master" || key === "phones"
                  ? "bus-" + key
                  : key + "-tab"
              }
              id={key + "-tab"}
              aria-controls={key + "-panel"}
              aria-selected={tab === key}
              tabIndex={tab === key ? 0 : -1}
              onClick={() => choose(key)}
              onKeyDown={(e) => {
                if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key))
                  return;
                e.preventDefault();
                const offset = e.key === "ArrowRight" ? 1 : -1;
                const next =
                  e.key === "Home"
                    ? "devices"
                    : e.key === "End"
                      ? "obs"
                      : audioTabs[
                          (audioTabs.indexOf(key) + offset + audioTabs.length) %
                            audioTabs.length
                        ];
                choose(next);
                document.getElementById(next + "-tab")?.focus();
              }}
            >
              <Icon
                name={
                  key === "phones"
                    ? "phones"
                    : key === "master"
                      ? "waves"
                      : key === "devices"
                        ? "speaker"
                        : "signal"
                }
                size={16}
              />
              {labels[key]}
              {key === "obs" && s.obs && <i aria-label="Sending audio" />}
            </button>
          ))}
        </div>
        <span className="outputStatus" aria-label="Current output">
          {audio.detail}
        </span>
      </div>
      {(tab === "master" || tab === "phones") && (
        <OutputPanel key={tab} s={s} tab={tab} />
      )}
      <div
        role="tabpanel"
        id="obs-panel"
        aria-labelledby="obs-tab"
        hidden={tab !== "obs"}
      >
        {tab === "obs" && <ObsSetup s={s} />}
      </div>
      <div
        role="tabpanel"
        id="devices-panel"
        aria-labelledby="devices-tab"
        hidden={tab !== "devices"}
      >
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
        {driver ? (
          asio && (!opening || driver === asio.device.driver) ? (
            <AsioSetup
              s={s}
              current={asio}
              error={error}
              busy={opening}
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
                    pair: value.startsWith("pair/")
                      ? Number(value.slice(5))
                      : 0,
                    speaker_cue: value === "speakers",
                    phones: value.startsWith("device/") ? value.slice(7) : "",
                  });
                }}
              >
                <option value="pair/0">Off</option>
                {!browser && (
                  <option value="speakers">Cue through speakers</option>
                )}
                {Array.from(
                  { length: Math.floor(channels / 2) - 1 },
                  (_, i) => (
                    <option key={i} value={"pair/" + (i + 1)}>
                      Same device · channels {3 + i * 2} + {4 + i * 2}
                    </option>
                  ),
                )}
                {audio.devices
                  .filter((d) => d.name !== main && (!browser || !!main))
                  .map((d, i) => (
                    <option key={i} value={"device/" + d.name}>
                      {d.name} · 1 + 2
                    </option>
                  ))}
              </select>
            </label>
            {browser && (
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
                <small>
                  {channels >= 4
                    ? "Use 3 + 4 only if they feed your headphones."
                    : audio.devices.length >= 2
                      ? "Choose a master device first, then a different output for headphones."
                      : "This browser needs two authorized outputs or a four-channel default device for cue."}
                </small>
              </>
            )}
            {cue === "speakers" && (
              <p>
                While Cue is on, everyone near your speakers hears the cue mix.
                OBS, recordings and the room keep the master.
              </p>
            )}
            {audio.microphones && (
              <label>
                Microphone · first channel
                <select
                  value={microphone}
                  data-id="wasapi-mic"
                  disabled={opening || s.room?.role !== "solo" || !!s.review}
                  onChange={(e) =>
                    void apply({ ...route, microphone: e.target.value })
                  }
                >
                  <option value="">Off</option>
                  {audio.microphones.map((name, i) => (
                    <option key={i} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
                {s.room?.role !== "solo" && (
                  <small>Microphone input is available in Solo.</small>
                )}
                {s.record?.[1] && s.recordings?.automatic && (
                  <small>
                    Connecting one saves Selecta’s recording of your set so far.
                    The next one includes the microphone, as WAV only.
                  </small>
                )}
              </label>
            )}
            {audio.choice.microphone && <LivePanel s={s} />}
            {!browser && (
              <p>
                If speakers disconnect, Selecta retries the same output while
                the master mix continues.
              </p>
            )}
            {opening ? (
              <p role="status">Switching audio…</p>
            ) : (
              (error || audio.error || !audio.running) && (
                <div>
                  <p className="bad" role="alert">
                    {error || audio.error || "Audio output is offline."}
                  </p>
                  <button onClick={() => void apply(route)}>
                    Retry outputs
                  </button>
                </div>
              )
            )}
          </>
        )}
        {!browser && <ComputerCue audio={audio} />}
      </div>
    </Pop>
  );
}
function reading(r: MidiRow) {
  if (r.value == null)
    return r.bytes[0] >= 176
      ? "CC"
      : r.bytes[2] === 0 || r.bytes[0] < 144
        ? "Release"
        : "Note";
  if (r.fine) return Math.round(r.value * 16383) + " / 16383";
  if (r.bytes[0] >= 176) return String(r.bytes[2]);
  if (r.bank) {
    const bank = [
      "Hot Cue",
      "Pad FX 1",
      "Beat Jump",
      "Sampler",
      "Keyboard",
      "Pad FX 2",
      "Loop",
      "Key",
    ][r.bank[0]];
    return bank + " · " + (r.bank[1] + 1) + (r.down ? " ↓" : " ↑");
  }
  return r.down ? "Press" : "Release";
}
function ControlCheck({
  m,
  action,
  save,
  saved,
}: {
  m: Midi;
  action: (name: string, side?: Side) => void;
  save: () => void;
  saved: string;
}) {
  const [taps, testPads] = useState(false);
  const c = m.check!;
  const matched = m.profile.model === c.model;
  const running = c.meters.state === "running";
  const available =
    matched &&
    (m.profile.lights ||
      (m.settings.feedback && m.profile.device?.includes("simulated")));
  return (
    <section className="controlCheck" data-id="checking">
      <header>
        <Icon name="midi" size={21} />
        <strong>DDJ-{c.model}</strong>
        <span>Test mode</span>
        <div role="group" aria-label="Control test" className="checkPattern">
          <button
            data-id="test-bytes"
            aria-pressed={!taps}
            onClick={() => testPads(false)}
          >
            Messages
          </button>
          <button
            data-id="test-taps"
            aria-pressed={taps}
            onClick={() => testPads(true)}
          >
            Beat Jump
          </button>
        </div>
      </header>
      <p>
        {m.profile.device && matched
          ? taps
            ? "Select Beat Jump on the controller. Tap and release each pad once. The grid follows the last deck and page you touch. No deck moves."
            : "Move one control at a time. MIDI input stays out of the mix. This shows the factory messages before your MIDI Learn changes."
          : "Input disconnected. Reconnect the controller or finish the check."}
      </p>
      {taps ? (
        <JumpTest card={c.jump} reset={() => action("reset_jumps")} />
      ) : (
        <>
          <div className="lastControl">
            <strong data-id="checked-target">
              {c.last?.target
                ? bindingName(c.last.target)
                : "Waiting for input"}
            </strong>
            <span>{c.last ? reading(c.last) : ""}</span>
          </div>
          <div className="inputStream">
            {c.tail.map((r, i) => (
              <div key={c.count - i}>
                <code>
                  {r.bytes
                    .map((v) => v.toString(16).toUpperCase().padStart(2, "0"))
                    .join(" ")}
                </code>
                <span>{r.target ? bindingName(r.target) : "Raw message"}</span>
                <span>{reading(r)}</span>
              </div>
            ))}
          </div>
        </>
      )}
      <small>
        {c.count} messages · {c.unique} addresses
        {c.dropped ? " · Log keeps the latest 4,096 messages" : ""}
      </small>
      <h3>Deck lights</h3>
      {available ? (
        <>
          <div className="checkPattern">
            {sides.slice(0, c.model === "FLX4" ? 2 : 4).map((i) => (
              <button
                key={i}
                disabled={running}
                aria-pressed={c.lamp === i}
                data-id={"lamp-" + i}
                onClick={() => action("light", i)}
              >
                Deck {letter(i)}
              </button>
            ))}
            {c.model === "FLX10" && m.profile.lights && (
              <button
                data-id="test-meters"
                disabled={running}
                onClick={() => action("sweep")}
              >
                Sweep meters
              </button>
            )}
            {c.model === "FLX10" && (
              <button
                data-id="test-key"
                disabled={running}
                onClick={() => action("key")}
              >
                {c.key_step ? "Next key step" : "Jog key"}
              </button>
            )}
            <button data-id="lamp-clear" onClick={() => action("light")}>
              {running ? "Stop sweep" : "Clear"}
            </button>
          </div>
          <p role="status">
            {running
              ? "Watch channels 3, 1, 2 and 4 in order."
              : c.key_step
                ? `Jog key ${c.key_step} of 5 on deck ${letter(c.lamp ?? 0)}. Note whether the screen shows 4A, Fm or something else.`
                : c.meters.state === "sent"
                  ? "Sweep sent. Each meter should have risen and fallen once."
                  : c.meters.state === "interrupted"
                    ? "Sweep interrupted. Check the USB inputs and light output."
                    : "Look for Play, headphone cue, pads and a steady meter on the chosen deck. No audio plays."}
          </p>
        </>
      ) : (
        <p>Lights need a connected MIDI output and feedback enabled.</p>
      )}
      {saved && (
        <p className="logFile" data-id="check-file">
          Saved to {saved}
        </p>
      )}
      <div className="checkPattern">
        <button data-id="check-save" disabled={!c.count} onClick={save}>
          Save local log
        </button>
        <button
          className="primary"
          data-id="check-stop"
          onClick={() => action("stop")}
        >
          Finish check
        </button>
      </div>
    </section>
  );
}
export function Learn(
  props: { s: Snapshot; back: () => void; choose: () => void } & Close,
) {
  const BrowserMidi = browserMusic.selectaMidi;
  return BrowserMidi ? (
    <BrowserMidi close={props.close} />
  ) : (
    <DesktopLearn {...props} />
  );
}
function DesktopLearn({
  close,
  s,
  back,
  choose,
}: { s: Snapshot; back: () => void; choose: () => void } & Close) {
  const [prompt, attempt] = useStopFirst(s, back);
  const [m, set] = useState<Midi>(),
    [saved, savedTo] = useState(""),
    [error, warn] = useState("");
  const requested = useRef(0),
    displayed = useRef(0);
  const preferences = useRef(Promise.resolve());
  function refresh() {
    const request = ++requested.current;
    send<Midi>("midi")
      .then((value) => {
        if (request < displayed.current) return;
        displayed.current = request;
        set(value);
      })
      .catch(complain);
  }
  const armed = s.learning?.[0];
  const measuring = !!m?.profile.turn || !!m?.check;
  useEffect(() => {
    refresh();
    const timer = window.setInterval(refresh, measuring ? 130 : 350);
    return () => window.clearInterval(timer);
  }, [armed, measuring]);
  async function run(cmd: string, args: Record<string, unknown> = {}) {
    try {
      warn("");
      await attempt(
        cmd === "calibrate" ? "measure a turn" : "check your controller",
        () => send(cmd, args),
      );
    } catch (e) {
      warn(String(e));
    } finally {
      refresh();
    }
  }
  async function saveLog() {
    try {
      warn("");
      savedTo(await send<string>("midi_check", { action: "save" }));
    } catch (e) {
      warn(String(e));
    }
  }
  function checkAction(action: string, side?: Side) {
    if (action === "start") savedTo("");
    void run("midi_check", { action, side });
  }
  function cancel() {
    void send("midi_check", { action: "stop" }).catch(complain);
    void send("calibrate", { action: "cancel" }).catch(complain);
    close();
  }
  if (m?.check)
    return (
      <Pop title="Check controls" close={cancel}>
        {prompt}
        <ControlCheck m={m} action={checkAction} save={saveLog} saved={saved} />
        {error && <p className="bad">{error}</p>}
      </Pop>
    );
  return (
    <Pop title="Controllers" close={cancel}>
      {prompt}
      <div className="controllerLearn">
        <button
          className="primary"
          disabled={measuring}
          onClick={choose}
          data-id="learn-on-decks"
        >
          <Icon name="midi" size={17} /> MIDI Learn
        </button>
        <span>Pick a control on the decks, or search all bindings.</span>
      </div>
      {m && on("flx") && (
        <ControllerProfile
          onPorts={refresh}
          m={m}
          save={(settings) => {
            preferences.current = preferences.current.then(() =>
              run("midi_options", { settings }),
            );
          }}
          calibrate={(action) => run("calibrate", { action })}
        />
      )}
      {m?.ports.length ? (
        <div className="midiRecent" data-id="recent-midi">
          <span>Last control</span>
          <strong>
            {m.profile.last
              ? bindingName(m.profile.last)
              : "Move a control to test the connection"}
          </strong>
        </div>
      ) : null}
      {m?.profile.device && (
        <div className="checkPattern">
          <button
            data-id="check-start"
            disabled={measuring || !!armed}
            onClick={() => checkAction("start")}
          >
            Check controls
          </button>
          <small>
            Test input and lights. Your controller stays out of the mix until
            you finish.
          </small>
        </div>
      )}
      <h3>Other controllers</h3>
      <div className="row">
        <button onClick={() => run("devices", { enable: true })}>
          Connect / rescan MIDI
        </button>
        <button onClick={() => run("devices", { enable: false })}>
          Disconnect
        </button>
      </div>
      {error && <p className="bad">{error}</p>}
      {m && Object.entries(m.mapping.controls).length > 0 && (
        <h3>Your bindings</h3>
      )}
      {m &&
        Object.entries(m.mapping.controls).map(([key, k]) => (
          <div key={key} className="binding">
            <b>{bindingName(key)}</b>
            <span>
              {m.ports.find((p) => p.id === k.port)?.label || "Disconnected"} ·
              Ch {(k.status & 15) + 1} ·{" "}
              {k.status >= 224
                ? "Pitch bend"
                : (k.status >= 176 ? "CC " : "Note ") + k.number}
            </span>
          </div>
        ))}
    </Pop>
  );
}
export function Takes({
  performance,
  setPerformance,
  close,
  open,
  s,
}: {
  performance: boolean;
  setPerformance: (value: boolean) => void;
  open: (k: string, confirmed?: Snapshot) => Promise<void>;
  s: Snapshot;
} & Close) {
  const [rows, set] = useState<Take[]>();
  function savedLabels() {
    try {
      return new Map(readSets().map((set) => [set.name, set]));
    } catch {
      return new Map<string, never>();
    }
  }
  const [reviews, setReviews] = useState(savedLabels);
  useEffect(() => subscribeSets(() => setReviews(savedLabels())), []);
  const [labeling, label] = useState<string>();
  async function reclassify(row: Take, mode: SessionMode) {
    if (labeling) return;
    warn("");
    label(row.name);
    try {
      const take = await readRecordedSet(row.name);
      if (!take || take.info.frames !== row.info.frames) throw Error();
      labelSet(localStorage, take, mode);
    } catch {
      warn(
        "Couldn’t update this recording’s label. Check the recording folder and try again.",
      );
    } finally {
      label(undefined);
    }
  }
  const [clip, cut] = useState<{ name: string; at?: number }>();
  const [pending, confirm] = useState<{ key: string; from: Snapshot }>();
  const [error, warn] = useState("");
  const [busy, working] = useState(false);
  const shared = !!s.room && s.room.role !== "solo";
  const current = s.record ? s.recordings?.active : null;
  const started = !!current && !s.recordings?.automatic;
  const music =
    !!s.view.board.sampler?.mask ||
    s.view.board.decks.some((d) => d.playing || d.jog?.frames);
  async function choose(key: string, from?: Snapshot) {
    if (busy) return;
    warn("");
    const clipCurrent = key === current && !s.record?.[1];
    if (
      !from &&
      !clipCurrent &&
      (shared || s.obs || music || (started && key !== current))
    ) {
      confirm({ key, from: s });
      return;
    }
    working(true);
    try {
      if (clipCurrent) {
        const saved = await send<string | null>("stop");
        if (saved !== key) throw Error("Recording changed. Choose it again.");
        cut({ name: saved });
        return;
      }
      await open(key, from);
    } catch (e) {
      warn(String(e));
      confirm(undefined);
    } finally {
      working(false);
    }
  }
  useEffect(() => {
    let cancelled = false;
    send<Take[]>("takes")
      .then((items) => {
        if (!cancelled) set(items);
      })
      .catch((e) => {
        if (!cancelled) warn(String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [current]);
  async function folder(action: "choose" | "default") {
    warn("");
    try {
      await send("recordings", { action });
      set(await send<Take[]>("takes"));
    } catch (e) {
      warn(String(e));
    }
  }
  if (clip) return <ClipEditor {...clip} s={s} close={() => cut(undefined)} />;
  return (
    <Pop title="Recordings" close={busy ? () => {} : close}>
      {error && (
        <p role="alert" className="bad">
          {error}
        </p>
      )}
      {current && s.record && !busy && !pending && (
        <div className="saved">
          <div>
            <b>
              {started ? "The recording you started" : "Current recording"} ·{" "}
              {clock(s.record[0])}
            </b>
            <RecordingMode
              prefix="session"
              performance={performance}
              setPerformance={setPerformance}
            />
          </div>
          <button
            className="primary"
            data-id="finish-review"
            disabled={s.record[3]}
            onClick={() => void choose(current)}
          >
            {s.record[1] ? "Finish & review" : "Finish & clip"}
          </button>
        </div>
      )}
      {s.recordings && !busy && !pending && (
        <p className="takesFolder">
          New recordings: <small>{s.recordings.folder}</small>{" "}
          <button data-id="takes-folder" onClick={() => void folder("choose")}>
            Change…
          </button>
          {s.recordings.custom && (
            <button
              data-id="takes-folder-default"
              onClick={() => void folder("default")}
            >
              Use default
            </button>
          )}
        </p>
      )}
      {busy ? (
        <p role="status">Opening recording…</p>
      ) : pending ? (
        <section
          className="confirmReplay"
          role="alertdialog"
          aria-labelledby="review-question"
        >
          <h3 id="review-question">
            {shared
              ? "Leave the room and review?"
              : started && !music
                ? "Finish the recording you started and review?"
                : "Stop the decks and review?"}
          </h3>
          <p>{timeLabel(pending.key)}</p>
          <p>
            {current &&
              (started
                ? "The recording you started will be saved in Recordings. "
                : "Selecta’s recording of your set will be saved in Recordings. ")}
            Review replaces your decks.{" "}
            {pending.from.obs ? "The OBS output will stop. " : ""}
            Your saved recordings stay on this computer.
          </p>
          <div>
            <button
              data-id="review-cancel"
              data-agent="review.keep"
              onClick={() => confirm(undefined)}
            >
              {started && !music ? "Keep recording" : "Keep mixing"}
            </button>
            <button
              className="primary"
              data-id="review-confirm"
              data-agent={(shared || started ? "host." : "") + "review.go"}
              onClick={() => void choose(pending.key, pending.from)}
            >
              {shared
                ? "Leave and review"
                : started && !music
                  ? "Finish and review"
                  : "Stop and review"}
            </button>
          </div>
        </section>
      ) : !rows ? (
        "Finding recordings…"
      ) : rows.length === 0 ? (
        "Your saved sessions will appear here."
      ) : (
        rows.map((r) => (
          <div className="saved" key={r.name}>
            <div>
              <b>
                {r.favorite != null ? "★ " : ""}
                {timeLabel(r.name)}
              </b>
              <p>
                {clock(r.info.frames, true)} ·{" "}
                {r.info.actor === null ? "Incomplete" : roleName(r.info.actor)}
                {r.info.wav ? " · Master WAV" : ""}
                {r.info.actor !== null &&
                  r.info.frames > 0 &&
                  "__TAURI_INTERNALS__" in window && (
                    <>
                      {" "}
                      ·{" "}
                      <select
                        aria-label={"Set label for " + timeLabel(r.name)}
                        data-id={"label-" + r.name}
                        data-hint={
                          r.info.replay
                            ? "Label this set for recommendations. Adjust its range in Review."
                            : "WAV only · No track history"
                        }
                        disabled={!!labeling}
                        value={
                          reviews.get(r.name)?.frames === r.info.frames
                            ? reviews.get(r.name)?.mode
                            : ""
                        }
                        onChange={(e) => {
                          const mode = e.target.value;
                          if (mode === "Practice" || mode === "Performance")
                            void reclassify(r, mode);
                        }}
                      >
                        <option value="" disabled>
                          Label set…
                        </option>
                        {reviews.get(r.name)?.mode === "Review" && (
                          <option value="Review" disabled>
                            Review
                          </option>
                        )}
                        <option value="Practice">Practice</option>
                        <option value="Performance">Performance</option>
                      </select>
                    </>
                  )}
              </p>
              {r.info.incomplete && <p>{r.info.incomplete}</p>}
              <small>{r.folder}</small>
              {!!r.flags?.length &&
                (r.info.wav ? (
                  <div className="recordFlags">
                    {r.flags.map((at) => (
                      <button
                        data-id={"flag-clip-" + at}
                        key={at}
                        aria-label={"Clip around flag at " + clock(at, true)}
                        onClick={() => cut({ name: r.name, at })}
                      >
                        <Icon name="checkpoint" size={13} fill />
                        {clock(at, true)}
                      </button>
                    ))}
                  </div>
                ) : (
                  <p>
                    {r.flags.length} {r.flags.length === 1 ? "flag" : "flags"}{" "}
                    in review
                  </p>
                ))}
            </div>
            {r.info.wav && (
              <button
                data-id={"clip-" + r.name}
                onClick={() => cut({ name: r.name })}
              >
                <Icon name="cut" size={15} />
                Clip
              </button>
            )}
            {r.info.replay ? (
              <button
                data-id={"open-" + r.name}
                className="primary"
                onClick={() => void choose(r.name)}
              >
                Review
              </button>
            ) : (
              <span>{r.info.wav ? "Audio only" : "No playable audio"}</span>
            )}
          </div>
        ))
      )}
    </Pop>
  );
}
export function Help({ close }: { close: () => void }) {
  return (
    <Pop title="Keyboard shortcuts" close={close}>
      <div className="keys">
        <div>
          <span>Deck</span>
          {["1", "2", "3", "4"].map((t) => (
            <kbd key={t}>{t}</kbd>
          ))}
        </div>
        {[
          ["Load selected track", "1", "2"],
          ["Play / pause", "A", "L"],
          ["Hold Cue", "S", "K"],
          ["Headphone cue", "D", "J"],
          ["Loop 4 bars", "Q", "O"],
          ["Back 8 bars", "E", "U"],
          ["Ahead 8 bars", "W", "I"],
          ["Nudge back / forward", "C / V", "B / N"],
          ["Cut / open fader", "Z", "M"],
        ].map(([what, a, b]) => (
          <div key={what}>
            <span>{what}</span>
            <kbd>{a}</kbd>
            <kbd>{b}</kbd>
            <kbd>{a === "1" ? "3" : "⇧ " + a}</kbd>
            <kbd>{b === "2" ? "4" : "⇧ " + b}</kbd>
          </div>
        ))}
      </div>
      <div className="keyNotes">
        <p>
          Load decks 5 to 8 with their number keys. Hold <kbd>Ctrl</kbd> +{" "}
          <kbd>Alt</kbd> with the shortcuts above to control them.
        </p>
        <p>
          <kbd>⇧</kbd> Shift · <kbd>X</kbd> Swap bass · <kbd>[</kbd>{" "}
          <kbd>]</kbd> Crossfader
        </p>
        <p>
          <kbd>F</kbd> Search · <kbd>Alt</kbd> + <kbd>1–4</kbd> Choose pane ·{" "}
          <kbd>↑ ↓</kbd> Select track
        </p>
        <p>
          <kbd>Ctrl +</kbd> Larger text · <kbd>Ctrl −</kbd> Smaller text ·{" "}
          <kbd>Ctrl 0</kbd> Follow Windows
        </p>
      </div>
      <details className="practiceHints">
        <summary>Waveforms, pads and mixer</summary>
        <p>
          Drag a waveform to scrub. Scroll to zoom. Hold Shift to seek freely.
          Double-click a fader or knob to reset it.
        </p>
        <p>
          Right-click the beat jump pads to change their distances. Press an
          empty hot cue pad to save a point. Loop pads show lengths in beats.
        </p>
        <p>
          Hold Cue plays through the channel. Close the fader to listen
          privately. Center the channel effect before switching effects.
        </p>
      </details>
    </Pop>
  );
}
export function canLoad(d: Deck, s: Snapshot) {
  return !d.playing && canRequestLoad(d, s);
}
export function canRequestLoad(d: Deck, s: Snapshot) {
  return (
    (!d.playing || (d.length > 0 && !d.offered)) &&
    !d.holding &&
    !d.jog?.touch &&
    !d.jog?.frames &&
    !d.jog?.reverse &&
    mayUse(d, s) &&
    s.room?.online
  );
}
// Say why, so a refused drop is never silent.
export function loadBlock(d: Deck, s: Snapshot, i: Side) {
  const deck = "Deck " + letter(i);
  return canLoad(d, s)
    ? ""
    : d.holding
      ? deck + " is held on Cue. Release it before loading"
      : d.jog?.touch || d.jog?.frames || d.jog?.reverse
        ? deck + " is still moving from the jog wheel. Try again"
        : d.owner && d.owner !== s.room?.role
          ? deck + " belongs to another DJ"
          : deck + " cannot load a track right now";
}
// All entry points use the same rule. The desk checks again when accepting
// a request, including reservations for files still being read.
export function firstFreeDeck(s: Snapshot, available: Side[] = sides) {
  if (s.review) return undefined;
  return available.find((i) => {
    const d = (s.plan || s.view.board).decks[i];
    return (
      d.id === blank &&
      s.view.board.decks[i].id === blank &&
      !s.checking?.[i] &&
      !s.copying?.[i] &&
      !external(s.audio, i) &&
      canLoad(d, s)
    );
  });
}
export function load(
  i: Side,
  song: Song,
  s: Snapshot,
  emptyOnly = false,
  smart = false,
  replace?: { before: number; mute: boolean },
  startMuted = false,
  startAtZero = false,
  catchFader = false,
) {
  if (song.unavailable) return Promise.reject(new Error(song.unavailable));
  const d = (s.plan || s.view.board).decks[i];
  if (
    replace &&
    (!d.playing || d.rev !== replace.before || !canRequestLoad(d, s))
  )
    return Promise.reject(new Error("Deck changed. Choose the track again."));
  if (
    !replace &&
    !canLoad(d, s) &&
    !(smart && d.playing && d.fader === 0 && mayUse(d, s))
  )
    return Promise.reject(new Error("Pause or take this deck first"));
  const shared = sharedOrigin(song);
  if (shared) {
    if (replace || d.playing)
      return Promise.reject(
        new Error("Pause this deck before loading a shared track"),
      );
    return sharedLoad(shared.owner, song.id, i).then(async () => {
      // A smart double-click closes the stopped deck's fader with its own commit.
      if (catchFader)
        await issue("control", {
          catch: true,
          change: { op: "fader", side: i, value: 0, id: d.id, rev: d.rev },
        });
    });
  }
  const elsewhere = isComputer(song.id);
  if (elsewhere && (replace || d.playing))
    return Promise.reject(
      new Error("Pause this deck before loading a track from another computer"),
    );
  if (s.room?.group && (elsewhere || song.privateTrack || song.privateList)) {
    window.dispatchEvent(
      new CustomEvent("share-edit", {
        detail: {
          i,
          song,
          invite: s.room.invite,
          before: d.rev,
          replace,
          startMuted,
          startAtZero,
          emptyOnly,
          smart,
          catchFader,
          epoch: rowSource(song.id) ? sourceEpoch(song.id) : undefined,
        },
      }),
    );
    return Promise.resolve();
  }
  if (elsewhere)
    return computerLoad(song, {
      side: i,
      before: d.rev,
      emptyOnly,
      smart,
      muteOnLoad: startMuted,
      catch: catchFader,
    });
  if (rowSource(song.id))
    return send<string | null>("pick_native", {
      side: i,
      key: song.id,
      epoch: sourceEpoch(song.id),
      before: d.rev,
      replace: !!replace,
      muteOnLoad: replace?.mute || startMuted,
      startAtZero,
      emptyOnly,
      smart,
      catch: catchFader,
    });
  return issue("control", {
    catch: catchFader,
    change: {
      side: i,
      op: "select",
      id: song.id || blank,
      empty_only: emptyOnly,
      smart_before: smart ? d.rev : undefined,
      replace_before: replace?.before,
      mute_on_load: replace?.mute || startMuted,
      start_at_zero: startAtZero,
    },
  });
}
