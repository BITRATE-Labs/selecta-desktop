import { PhysicalRange } from "./physical";
import { midiModelLabel, preliminary } from "./midi-models";
import { useRef, useEffect, useState } from "react";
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
export function BeatFx({ s }: { s: Snapshot }) {
  const visible = useVisibleSides();
  const ref = useRef<HTMLDivElement>(null);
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
  const effect = beatNames[fx.effect],
    target =
      fx.target === decks.length
        ? "Master"
        : fx.target === decks.length + 1
          ? "Sampler"
          : fx.target === decks.length + 2
            ? "Mic"
            : "Deck " + letter(fx.target);
  const change = (op: string, value = 0) =>
    act(0, decks[0], "beat_" + op, value);
  const disabled = !!s.review;
  const label =
    (fx.on ? "On" : "Off") +
    " · " +
    effect +
    " · " +
    lengths[fx.step] +
    " beat · " +
    target +
    ((s.view.board.beat_fx?.parts ?? 7) !== 7
      ? " · " + partNames(s.view.board.beat_fx!.parts!)
      : "");
  return (
    <>
      <button
        data-id="beat-open"
        type="button"
        className={
          "beatOpen" +
          (fx.on ? " engaged" : "") +
          ((s.view.board.beat_fx?.parts ?? 7) !== 7 ? " splitSend" : "")
        }
        aria-label={"Beat FX · " + label}
        data-hint={label}
        popoverTarget="beatTools"
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const style = ref.current?.style;
          if (style) {
            const drop = innerHeight - rect.bottom >= 294;
            const center = e.currentTarget
              .closest(".mixer")
              ?.getBoundingClientRect();
            style.left =
              Math.min(
                innerWidth - 318,
                Math.max(
                  8,
                  drop ? rect.right - 284 : (center?.right ?? rect.right) + 8,
                ),
              ) + "px";
            style.top = drop
              ? rect.bottom + 8 + "px"
              : Math.min(innerHeight - 297, Math.max(8, rect.bottom - 286)) +
                "px";
          }
        }}
      >
        <Icon name="waves" size={15} />
        <span>Beat FX</span>
      </button>
      <div
        popover="auto"
        id="beatTools"
        className="beatTools"
        ref={ref}
        role="group"
        aria-label="Beat FX"
      >
        <div className="beatHead">
          <strong>Beat FX</strong>
          <button
            className="bare"
            aria-label="Close Beat FX"
            popoverTarget="beatTools"
            popoverTargetAction="hide"
          >
            <Icon name="close" />
          </button>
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
                {[
                  ...decks.map((_, i) => "Deck " + letter(i)),
                  "Master",
                  "Sampler",
                  ...(s.audio.choice.microphone ||
                  s.audio.choice.asio?.mic != null ||
                  fx.target === decks.length + 2
                    ? ["Mic"]
                    : []),
                ].map((n, i) =>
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
          <div className="beatTime">
            <button
              aria-label="Shorter Beat FX"
              disabled={fx.step === 0}
              onClick={() => change("step", -1)}
            >
              −
            </button>
            <span>
              {lengths[fx.step]} {fx.step > 4 ? "beats" : "beat"}
            </span>
            <button
              aria-label="Longer Beat FX"
              disabled={fx.step === 8}
              onClick={() => change("step", 1)}
            >
              +
            </button>
            <button
              data-id="beat-on"
              className="enable"
              aria-pressed={fx.on}
              onClick={() => change("toggle")}
            >
              {fx.on ? "On" : "Off"}
            </button>
          </div>
          <label className="depth">
            Depth
            <PhysicalRange
              target="mix.beatdepth"
              type="range"
              aria-label="Beat effect depth"
              min={0}
              max={1}
              step="any"
              value={fx.depth}
              onChange={(e) =>
                slide(0, decks[0], "beat_depth", +e.currentTarget.value)
              }
            />
          </label>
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
  const [ticks, type] = useState(String(settings.ticks));
  useEffect(() => type(String(settings.ticks)), [settings.ticks]);
  const online = profile.device,
    turn = profile.turn,
    count = Math.abs(turn?.ticks ?? 0);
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
          {profile.model === "XDJ-AZ"
            ? "Jog sensitivity"
            : "Fader start and jog sensitivity"}
        </summary>
        {profile.model !== "XDJ-AZ" && (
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
        {turn ? (
          <div className="reading">
            <p role="status">Turn one jog wheel once</p>
            <div className="line">
              <strong>
                {turn.side == null
                  ? "Waiting for a turn"
                  : "Deck " + letter(turn.side) + " · " + count + " counts"}
              </strong>
              <span className="grow" />
              <button data-id="flx-discard" onClick={() => calibrate("cancel")}>
                Cancel
              </button>
              <button
                data-id="flx-use"
                disabled={count < 120 || count > 24000}
                className="primary"
                onClick={() => calibrate("use")}
              >
                Use turn
              </button>
            </div>
          </div>
        ) : (
          <div className="calibrate">
            <label>
              Jog counts per turn
              <input
                data-id="flx-ticks"
                type="number"
                min={120}
                max={24000}
                step={1}
                value={ticks}
                onChange={(e) => type(e.target.value)}
              />
            </label>
            <button
              disabled={
                !Number.isInteger(+ticks) ||
                +ticks < 120 ||
                +ticks > 24000 ||
                +ticks === settings.ticks
              }
              onClick={() => change({ ticks: +ticks })}
            >
              Apply
            </button>
            <button
              onClick={() => {
                type("3600");
                change({ ticks: 3600 });
              }}
            >
              Reset
            </button>
            <button
              data-id="flx-measure"
              disabled={!online}
              onClick={() => calibrate("start")}
            >
              Measure a turn
            </button>
          </div>
        )}
      </details>
      {!turn && <MidiPorts m={m} onApply={onPorts} />}
    </section>
  );
}
