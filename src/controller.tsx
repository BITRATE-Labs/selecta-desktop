import { PhysicalRange, usePhysical } from "./physical";
import { Dial } from "./widgets";
import { DialogClose } from "./modal";
import {
  denonSetup,
  isDenon,
  isKontrol,
  isNumark,
  midiModelLabel,
  preliminary,
} from "./midi-models";
import { useRoomPopover } from "./use-room-popover";
import { JogTuning } from "./jog-tuning";
import {
  act,
  slide,
  type Midi,
  type ControllerSettings,
  type Snapshot,
  letter,
} from "./api";
import { useVisibleSides } from "./deck-count";
import { MidiPorts } from "./midi-ports";
import { Icon } from "./icons";
import { SendParts } from "./track-parts";
import { beatNames, lengths, partNames } from "./mix-labels";

function fxTargets(s: Snapshot, selected: number) {
  const { decks } = s.view.board;
  const labels = [
    ...decks.map((_, i) => "Deck " + letter(i)),
    "Master",
    "Sampler",
  ];
  const { microphone, asio } = s.audio.choice;
  if (microphone || asio?.mic != null || selected === labels.length)
    labels.push("Mic");
  return labels;
}

function BeatTime({
  bpm,
  step,
  change,
}: {
  bpm?: number;
  step: number;
  change: (op: string, value: number) => void;
}) {
  const period =
    bpm && bpm > 0 ? Math.round((60000 * 2 ** (step - 4)) / bpm) : null;

  return (
    <div className="beatTime">
      <button
        aria-label="Shorter Beat FX"
        disabled={step === 0}
        onClick={() => change("step", -1)}
      >
        −
      </button>
      <strong>
        {lengths[step]} {step > 4 ? "beats" : "beat"}
      </strong>
      <button
        aria-label="Longer Beat FX"
        disabled={step === lengths.length - 1}
        onClick={() => change("step", 1)}
      >
        +
      </button>
      {period !== null && bpm != null && (
        <span className="fxClock">
          <strong>{period} ms</strong>
          <small>{Number(bpm.toFixed(1))} BPM</small>
        </span>
      )}
    </div>
  );
}
export function BeatFx({ s }: { s: Snapshot }) {
  const visible = useVisibleSides();
  const { trigger, panel } = useRoomPopover("below");
  const {
    decks,
    beat_fx: fx = {
      effect: 1,
      target: decks.length,
      on: false,
      step: 4,
      depth: 0.5,
      elapsed: 0,
    },
  } = s.view.board;
  const effect = beatNames[fx.effect];
  const targets = fxTargets(s, fx.target);
  const target = targets[fx.target];
  const parts = s.view.board.beat_fx?.parts ?? 7;
  const change = (op: string, value = 0) =>
    act(0, decks[0], "beat_" + op, value);
  const disabled = !!s.review;
  const depth = Math.round(fx.depth * 100) + "%";
  const { ghost, pickup } = usePhysical("mix.beatdepth", fx.depth);
  const setDepth = (value: number) => slide(0, decks[0], "beat_depth", value);
  const label =
    (fx.on ? "On" : "Off") +
    " · " +
    effect +
    " · " +
    lengths[fx.step] +
    (fx.step > 4 ? " beats · " : " beat · ") +
    target +
    " · " +
    depth +
    (parts !== 7 ? " · " + partNames(parts) : "");
  return (
    <>
      <button
        data-id="beat-open"
        type="button"
        className={
          "beatOpen" +
          (fx.on ? " engaged" : "") +
          (parts !== 7 ? " splitSend" : "")
        }
        aria-label={"Beat FX · " + label}
        data-hint={label}
        popoverTarget="beatTools"
        ref={trigger}
      >
        <Icon name="waves" size={15} />
        <span>Beat FX</span>
      </button>
      <div
        popover="auto"
        id="beatTools"
        className="beatTools"
        ref={panel}
        role="group"
        aria-label="Beat FX"
      >
        <div className="beatHead">
          <strong>Beat FX</strong>
          <button
            data-id="beat-on"
            className="enable"
            aria-label="Enable Beat FX"
            aria-pressed={fx.on}
            disabled={disabled}
            onClick={() => change("toggle")}
          >
            {fx.on ? "On" : "Off"}
          </button>
          <DialogClose
            label="Close Beat FX"
            close={() => panel.current?.hidePopover()}
          />
        </div>
        <fieldset disabled={disabled}>
          <div className="fxChoice">
            <label>
              Effect
              <select
                aria-label="Beat effect"
                data-id="beat-select"
                value={fx.effect}
                onChange={(e) =>
                  change("select", Number(e.currentTarget.value))
                }
              >
                {beatNames.map((n, i) => (
                  <option key={n} value={i}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Send to
              <select
                aria-label="Beat effect target"
                value={fx.target}
                onChange={(e) =>
                  change("target", Number(e.currentTarget.value))
                }
              >
                {targets.map((n, i) =>
                  i >= decks.length ||
                  visible.some((side) => side === i) ||
                  fx.target === i ? (
                    <option key={n} value={i}>
                      {n}
                    </option>
                  ) : null,
                )}
              </select>
            </label>
          </div>
          {s.pads.beat_blocked && !disabled && (
            <p className="fxBlocked" role="status">
              Controller set to Mic · No mic assigned
            </p>
          )}
          <BeatTime bpm={s.beat_fx_bpm} step={fx.step} change={change} />
          <div className="depth">
            <Dial
              name="Level / Depth"
              signal="beatdepth"
              v={fx.depth}
              zero={0.5}
              muted={disabled}
              on={setDepth}
            />
            <div>
              <div className="fxLevel">
                <span>Level / Depth</span>
                <output>{depth}</output>
              </div>
              <PhysicalRange
                target="mix.beatdepth"
                type="range"
                aria-label="Beat effect depth"
                min={0}
                max={1}
                step="any"
                value={fx.depth}
                onChange={(e) => setDepth(+e.currentTarget.value)}
              />
              {ghost != null && (
                <small data-pickup={pickup} className="fxPickup">
                  {pickup === "catch" ? "Catch" : "Instant"} · Knob{" "}
                  {Math.round(ghost * 100)}%
                </small>
              )}
            </div>
          </div>
          <SendParts s={s} />
        </fieldset>
      </div>
    </>
  );
}
type Props = {
  m: Midi;
  save: (
    v: {
      [K in keyof ControllerSettings]: Pick<ControllerSettings, K>;
    }[keyof ControllerSettings],
  ) => void;
  calibrate: (action: string) => void;
};
export function ControllerProfile({
  m,
  save: change,
  calibrate,
  onPorts,
}: Props & { onPorts: () => void }) {
  const { settings, profile } = m;
  const online = profile.device,
    turn = profile.turn;
  const faderStart =
    profile.model !== "XDJ-AZ" &&
    !isDenon(profile.model) &&
    !isKontrol(profile.model) &&
    !isNumark(profile.model);
  return (
    <section className="flx" data-id="flx-profile">
      <header>
        <Icon name="midi" size={21} />
        <strong>
          {profile.model ? midiModelLabel(profile.model) : "DJ controller"}
        </strong>
        {profile.model && preliminary(profile.model) && (
          <small>Preliminary profile</small>
        )}
        <span className={"hardwareStatus" + (online ? " present" : "")}>
          {online?.includes("simulated")
            ? "Simulated input"
            : online
              ? profile.lights
                ? "Input + lights"
                : "Input connected"
              : profile.stopped
                ? "Disconnected"
                : settings.automatic
                  ? "Waiting for USB"
                  : "Manual MIDI"}
        </span>
      </header>
      {profile.model === "XDJ-AZ" && (
        <p>
          On the XDJ-AZ, choose Source → Software Control and press Load on each
          deck you want to use. Choose your outputs in Audio.
        </p>
      )}
      {isDenon(profile.model) && (
        <p>{denonSetup(profile.model)} Choose your outputs in Audio.</p>
      )}
      {isNumark(profile.model) && <p>Choose your outputs in Audio.</p>}
      <fieldset disabled={!!turn} className="flxOptions">
        <label className="check">
          <input
            type="checkbox"
            data-id="flx-auto"
            checked={settings.automatic}
            onChange={(e) => change({ automatic: e.target.checked })}
          />
          Auto-connect
        </label>
        <label className="check">
          <input
            type="checkbox"
            data-id="flx-led"
            disabled={!settings.automatic}
            checked={settings.feedback}
            onChange={(e) => change({ feedback: e.target.checked })}
          />
          {profile.model === "FLX10" || profile.model === "XDJ-AZ"
            ? "Lights & jog screens"
            : "Controller lights"}
        </label>
        {profile.model === "FLX10" && (
          <label className="check">
            <input
              type="checkbox"
              data-id="flx-time"
              disabled={!settings.automatic || !settings.feedback}
              checked={settings.remaining}
              onChange={(e) => change({ remaining: e.target.checked })}
            />
            Time remaining
          </label>
        )}
        {profile.model === "FLX10" && (
          <label className="check">
            <input
              type="checkbox"
              data-id="flx-media"
              disabled={!settings.automatic || !settings.feedback}
              checked={settings.jog_media}
              onChange={(e) => change({ jog_media: e.target.checked })}
            />
            Waveforms &amp; cover art (beta)
          </label>
        )}
      </fieldset>
      {settings.jog_media &&
        profile.screen_error &&
        profile.model === "FLX10" && (
          <p className="bad">Jog screens unavailable. Retrying.</p>
        )}
      {profile.notice && <p className="bad">{profile.notice}</p>}
      <details>
        <summary>
          {faderStart ? "Fader start and jog sensitivity" : "Jog sensitivity"}
        </summary>
        {faderStart && (
          <label className="check faderOption">
            <input
              type="checkbox"
              data-id="flx-fader"
              checked={settings.fader_start}
              onChange={(e) => change({ fader_start: e.target.checked })}
            />
            Enable fader start
          </label>
        )}
        <JogTuning
          settings={settings}
          turn={turn}
          online={!!online}
          change={change}
          calibrate={calibrate}
        />
      </details>
      {!turn && <MidiPorts m={m} onApply={onPorts} />}
    </section>
  );
}
