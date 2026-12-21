import { useState } from "react";
import { createPortal } from "react-dom";
import {
  act,
  issue,
  slide,
  type MasterBus,
  type Levels,
  type Snapshot,
  type Tone,
} from "./api";
import { Icon } from "./icons";
import { basePoints, Graphic, Spectrum } from "./sound-curve";
import "./output.css";
import { BandHistory } from "./band-history";
import { listening } from "./api";

export const outputId = "mix-output";
export type Bus = "master" | "phones";
const bands = ["low", "mid", "high"] as const;
const flat: Tone = { low: 0, mid: 0, high: 0 };
function reduceText(x: number) {
  return x >= 0.05 ? "−" + x.toFixed(1) + " dB" : "0 dB";
}
export function Reduction({ value }: { value: number }) {
  return (
    <div
      className="reduction"
      role="meter"
      aria-label="Master gain reduction"
      aria-valuemin={0}
      aria-valuemax={12}
      aria-valuenow={Math.min(12, value)}
      aria-valuetext={reduceText(value)}
      data-hint={"Gain reduction · " + reduceText(value)}
    >
      <i style={{ transform: "scaleY(" + Math.min(1, value / 12) + ")" }} />
    </div>
  );
}
type Range = {
  label: string;
  id: string;
  v: number;
  unit?: string;
  hint?: string;
  group?: string;
  min: number;
  max: number;
  inc?: number;
  home: number;
  set: (value: number) => void;
};
function Strip({
  label,
  id,
  v,
  unit = " dB",
  hint,
  group,
  min,
  max,
  inc = 0.5,
  home,
  set,
}: Range) {
  const text =
    (unit === " dB" && v > 0 ? "+" : "") + Number(v.toFixed(1)) + unit;
  // A few milliseconds matter at the fast end. Reserve equal travel per
  // octave, while keeping arrow keys in the same units as the readout.
  const logTime = unit === " ms" && min > 0 && max / min >= 50;
  const position = logTime ? Math.log(v / min) / Math.log(max / min) : v;
  const clamp = (n: number) => Math.max(min, Math.min(max, n));
  const readValue = (position: number) =>
    logTime
      ? clamp(Math.round((min * (max / min) ** position) / inc) * inc)
      : position;
  return (
    <label className="stripControl" data-hint={hint}>
      <span>{label}</span>
      <input
        type="range"
        data-id={id}
        min={logTime ? 0 : min}
        max={logTime ? 1 : max}
        step={logTime ? "any" : inc}
        value={position}
        onKeyDown={(e) => {
          if (!logTime) return;
          const delta = ["ArrowUp", "ArrowRight"].includes(e.key)
            ? 1
            : ["ArrowDown", "ArrowLeft"].includes(e.key)
              ? -1
              : 0;
          if (!delta) return;
          e.preventDefault();
          e.stopPropagation();
          set(clamp(v + delta * inc * (e.shiftKey ? 10 : 1)));
        }}
        aria-label={group ? group + " " + label.toLowerCase() : label}
        aria-valuetext={text}
        onDoubleClick={() => set(home)}
        onChange={(e) => set(readValue(e.currentTarget.valueAsNumber))}
      />
      <output>{text}</output>
    </label>
  );
}
const riderLabels: Record<NonNullable<Levels["rider_state"]>, string> = {
  no_signal: "Waiting for music",
  measuring: "Measuring level",
  at_level: "At or above target",
  peak_guard: "Peaks too high for lift",
  lifting: "Lifting",
  cutting: "Reducing gain",
};

export function riderStatus(levels: Levels, cap: number) {
  if (cap === 0) return "Cuts only";
  if (levels.rider_state === "lifting" && -(levels.rider ?? 0) >= cap - 0.05)
    return "At max boost";
  return levels.rider_state
    ? riderLabels[levels.rider_state]
    : "Waiting for audio";
}

export function AutoGainMeter({
  reduction,
  cap = 6,
}: {
  reduction: number;
  cap?: number;
}) {
  const gain = Math.abs(reduction) < 0.05 ? 0 : -reduction;
  const text = gain > 0 ? "+" + gain.toFixed(1) + " dB" : reduceText(-gain);
  return (
    <div
      className={"gainAmount autoGain" + (gain > 0 ? " lift" : "")}
      data-hint={`Auto gain · Up to ${cap} dB of lift and 12 dB of cut. Change lift in Settings › Audio.`}
    >
      <span>Slow gain</span>
      <i
        role="meter"
        aria-label="Auto gain adjustment"
        aria-valuemin={-12}
        aria-valuemax={12}
        aria-valuenow={gain}
        aria-valuetext={text}
      >
        <i
          style={{
            transform: "scaleX(" + Math.min(1, Math.abs(gain) / 12) + ")",
          }}
        />
      </i>
      <output>{text}</output>
    </div>
  );
}

function Amount({ label, value }: { label: string; value: number }) {
  return (
    <div className="gainAmount">
      <span>{label}</span>
      <i>
        <i style={{ transform: "scaleX(" + Math.min(1, value / 18) + ")" }} />
      </i>
      <output>{reduceText(value)}</output>
    </div>
  );
}

function CompressorControls({
  m,
  send,
  lift = false,
}: {
  m: MasterBus;
  send: (op: string) => (value: number) => void;
  lift?: boolean;
}) {
  const group = lift ? "Upward compression" : "Compressor";
  const range = (name: string) => ({
    id: "bus-" + (lift ? "lift-" : "") + name,
    group,
  });
  return (
    <>
      <Strip
        {...range("threshold")}
        label={lift ? "Below" : "Threshold"}
        min={lift ? -54 : -42}
        max={lift ? 0 : -3}
        unit=" dBFS"
        home={lift ? -30 : -12}
        hint={lift ? "Lift the mix below this average level" : undefined}
        v={lift ? m.lift_threshold : m.threshold}
        set={send(lift ? "lift_threshold" : "threshold")}
      />
      <Strip
        {...range("ratio")}
        label="Ratio"
        min={1}
        max={12}
        home={2}
        unit="∶1"
        hint={
          lift ? "At 2∶1, lift half the distance to the threshold" : undefined
        }
        v={lift ? m.lift_ratio : m.ratio}
        set={send(lift ? "lift_ratio" : "ratio")}
      />
      <Strip
        {...range("attack")}
        label="Attack"
        min={0.5}
        max={lift ? 1000 : 100}
        home={lift ? 150 : 12}
        unit=" ms"
        hint={
          lift ? "How fast boost builds when the mix gets quieter" : undefined
        }
        v={lift ? m.lift_attack_ms : m.attack_ms}
        set={send(lift ? "lift_attack" : "attack")}
      />
      <Strip
        {...range("release")}
        label="Release"
        min={lift ? 0.5 : 25}
        max={lift ? 500 : 1500}
        inc={lift ? 0.5 : 5}
        home={lift ? 4 : 160}
        unit=" ms"
        hint={
          lift ? "How fast boost falls when the mix gets loud again" : undefined
        }
        v={lift ? m.lift_release_ms : m.release_ms}
        set={send(lift ? "lift_release" : "comp_release")}
      />
      {lift && (
        <Strip
          {...range("max")}
          label="Max boost"
          min={0}
          max={12}
          home={4}
          v={m.lift_max}
          hint="Cap the automatic boost before makeup"
          set={send("lift_max")}
        />
      )}
      <Strip
        {...range("makeup")}
        label="Makeup"
        min={lift ? -12 : 0}
        max={12}
        home={0}
        hint={
          lift
            ? "Adjust the whole signal after lift, before compression"
            : undefined
        }
        v={lift ? m.lift_makeup : m.makeup}
        set={send(lift ? "lift_makeup" : "makeup")}
      />
    </>
  );
}
export function OutputPanel({
  s,
  tab,
  select,
}: {
  s: Snapshot;
  tab: Bus;
  select: (t: Bus) => void;
}) {
  const { board, phones, levels } = s.view;
  const [open, markOpen] = useState(false);
  const [confirm, ask] = useState(false);
  const m = board.output;
  const master = tab === "master";
  const group = s.room?.group;
  const blocked =
    master &&
    group &&
    !(group.settings?.open_control && !listening(s)) &&
    group.timing.leader !== s.room?.role &&
    !board.decks.some((d) => d.owner === s.room?.role);
  const disabled = !!s.review || !!blocked;
  const send = (op: string) => (value: number) =>
    slide(0, board.decks[0], op, value);
  const eq = (master ? m?.eq : phones.eq) ?? flat;
  const local = (i: number, value: number) =>
    issue("phones", { op: "eq", band: i, value }, "phone-tone-" + i);
  const legacy = master && (!m || m.legacy);
  return createPortal(
    <section
      id={outputId}
      aria-label="Sound"
      className={"outputPanel" + (master && !legacy ? " fullBus" : "")}
      popover="auto"
      onToggle={(e) => {
        markOpen(e.currentTarget.matches(":popover-open"));
        ask(false);
      }}
    >
      {open && (
        <>
          <header>
            <div role="group" aria-label="Output">
              <button
                aria-pressed={master}
                data-id="bus-master"
                onClick={() => select("master")}
              >
                <Icon name="waves" size={16} />
                Master
              </button>
              <button
                aria-pressed={!master}
                data-id="bus-phones"
                onClick={() => {
                  ask(false);
                  select("phones");
                }}
              >
                <Icon name="phones" size={16} />
                Speakers &amp; headphones
              </button>
            </div>
            <button
              data-id="bus-close"
              className="bare"
              popoverTarget={outputId}
              popoverTargetAction="hide"
              aria-label="Close sound controls"
            >
              <Icon name="close" size={16} />
            </button>
          </header>
          {legacy ? (
            <p>This recording predates the master effects.</p>
          ) : (
            <>
              <p>
                {s.review
                  ? "Settings from this recording."
                  : master
                    ? blocked
                      ? "Take a deck to adjust the room mix."
                      : group
                        ? "Everyone hears these changes."
                        : "Changes also apply to your master recording."
                    : s.audio.separate
                      ? "EQ affects your speakers and headphones. The master stays unchanged."
                      : "EQ affects your speakers. The master stays unchanged. Cue still needs a separate output."}
              </p>
              <fieldset disabled={disabled} className="soundStrip">
                <div className="toneColumn">
                  <Spectrum
                    key={tab + String(s.audio.separate)}
                    phones={!master && s.audio.separate}
                    speakers={!master && !s.audio.separate}
                  />
                  <div className="eqHeader">
                    <h3>Equalizer</h3>
                    <div
                      className="busChoices"
                      role="group"
                      aria-label="Equalizer bands"
                    >
                      {[3, 8].map((n) => (
                        <button
                          key={n}
                          data-id={"eq-mode-" + n}
                          aria-pressed={!!eq.graphic === (n === 8)}
                          onClick={() =>
                            master
                              ? act(0, board.decks[0], "graphic", +(n === 8))
                              : issue("phones", {
                                  op: "graphic",
                                  enabled: n === 8,
                                })
                          }
                        >
                          {n} bands
                        </button>
                      ))}
                    </div>
                  </div>
                  {eq.graphic ? (
                    <Graphic
                      key={tab}
                      points={eq.points ?? basePoints}
                      disabled={disabled}
                      set={(i, point) => {
                        const d = board.decks[0];
                        if (master)
                          void issue(
                            "control",
                            {
                              change: {
                                op: "equalizer",
                                side: 0,
                                id: d.id,
                                rev: d.rev,
                                value: i,
                                point,
                              },
                            },
                            "master-point-" + i,
                          );
                        else
                          void issue(
                            "phones",
                            { op: "equalizer", band: i, point },
                            "phone-point-" + i,
                          );
                      }}
                    />
                  ) : (
                    bands.map((band, i) => (
                      <Strip
                        key={band}
                        id={tab + "-" + band}
                        label={["Lows", "Mids", "Highs"][i]}
                        v={eq[band]}
                        min={-12}
                        max={12}
                        home={0}
                        set={
                          master ? send("master_" + band) : (v) => local(i, v)
                        }
                      />
                    ))
                  )}
                  {master && m && (
                    <div className="dynamicsRouting">
                      <div className="eqHeader">
                        <h3>Dynamics</h3>
                        <div
                          className="busChoices"
                          role="group"
                          aria-label="Dynamics routing"
                        >
                          {[false, true].map((split) => (
                            <button
                              key={String(split)}
                              data-id={split ? "bus-split" : "bus-full"}
                              aria-pressed={!!m.multiband === split}
                              onClick={() =>
                                act(0, board.decks[0], "multiband", +split)
                              }
                            >
                              {split ? "3 bands" : "Full mix"}
                            </button>
                          ))}
                        </div>
                      </div>
                      {m.multiband && (
                        <div className="splitReadings">
                          <BandHistory frame={s.view} />
                          <span>Band</span>
                          <span>Lift</span>
                          <span>Comp</span>
                          <span>Limit</span>
                          {["Lows", "Mids", "Highs"].map((band, i) => (
                            <div key={band}>
                              <b>{band}</b>
                              {[0, 1, 2].map((n) => {
                                const v = levels.bands?.[i]?.[n] ?? 0;
                                return (
                                  <output
                                    key={n}
                                    className={
                                      v < 0.05 ? "" : n ? "cut" : "lift"
                                    }
                                  >
                                    {v < 0.05
                                      ? "0"
                                      : (n ? "−" : "+") + v.toFixed(1)}{" "}
                                    dB
                                  </output>
                                );
                              })}
                            </div>
                          ))}
                          <small>
                            Each band runs independently.{" "}
                            {m.limiter !== false
                              ? "The final limiter also checks the sum."
                              : "All limiters on the master are off."}
                          </small>
                        </div>
                      )}
                    </div>
                  )}
                </div>
                {master && m && (
                  <div className="dynamicsColumn">
                    <div className="processingHead">
                      <h3>Upward compression</h3>
                      <button
                        role="switch"
                        aria-label="Upward compression"
                        aria-checked={!!m.upward}
                        data-id="bus-upward"
                        onClick={() =>
                          act(0, board.decks[0], "upward", +!m.upward)
                        }
                      >
                        <i />
                        {m.upward ? "On" : "Off"}
                      </button>
                    </div>
                    {m.upward && (
                      <>
                        <div className="gainAmount lift">
                          <span>Boost</span>
                          <i>
                            <i
                              style={{
                                transform:
                                  "scaleX(" +
                                  Math.min(1, (levels.boost ?? 0) / 12) +
                                  ")",
                              }}
                            />
                          </i>
                          <output>+{(levels.boost ?? 0).toFixed(1)} dB</output>
                        </div>
                        <CompressorControls m={m} send={send} lift />
                      </>
                    )}
                    <div className="processingHead">
                      <h3>Compressor</h3>
                      <button
                        role="switch"
                        aria-label="Compressor"
                        aria-checked={m.compressor}
                        data-id="bus-compressor"
                        onClick={() =>
                          act(0, board.decks[0], "compressor", +!m.compressor)
                        }
                      >
                        <i />
                        {m.compressor ? "On" : "Off"}
                      </button>
                    </div>
                    {m.compressor && (
                      <>
                        <Amount
                          label="Reduction"
                          value={levels.compression ?? 0}
                        />
                        <CompressorControls m={m} send={send} />
                      </>
                    )}
                    <div className="processingHead">
                      <h3>Peak limiter</h3>
                      <button
                        data-id="bus-limiter"
                        role="switch"
                        aria-label="Peak limiter"
                        aria-checked={m.limiter !== false}
                        onClick={() => {
                          if (m.limiter === false)
                            void act(0, board.decks[0], "limiter", 1);
                          else ask(true);
                        }}
                      >
                        <i />
                        {m.limiter === false ? "Off" : "On"}
                      </button>
                    </div>
                    {confirm && m.limiter !== false && (
                      <div
                        className="confirmLimiter"
                        role="alert"
                        aria-label="Turn off peak limiter?"
                      >
                        <strong>
                          Turn off peak limiting{group ? " for everyone" : ""}?
                        </strong>
                        <p>
                          Peaks above 0 dBFS can distort at the speakers. The
                          float WAV keeps those peaks. Headphone protection
                          stays on.
                        </p>
                        <div>
                          <button
                            data-id="limiter-cancel"
                            onClick={() => ask(false)}
                          >
                            Keep on
                          </button>
                          <button
                            data-id="limiter-confirm"
                            onClick={() => {
                              ask(false);
                              void act(0, board.decks[0], "limiter", 0);
                            }}
                          >
                            Turn off limiter
                          </button>
                        </div>
                      </div>
                    )}
                    {m.limiter === false ? (
                      <p className="bypassNote">
                        Limiter off · Peaks above 0 dBFS can clip.
                      </p>
                    ) : (
                      <>
                        <Amount
                          label={m.multiband ? "Final limit" : "Reduction"}
                          value={levels.limiting ?? 0}
                        />
                        <Strip
                          label="Ceiling"
                          id="bus-ceiling"
                          min={-9}
                          max={-0.5}
                          home={-1.5}
                          unit=" dBFS"
                          v={m.ceiling}
                          set={send("ceiling")}
                        />
                        <Strip
                          label="Release"
                          id="bus-recovery"
                          min={20}
                          max={800}
                          inc={5}
                          home={120}
                          unit=" ms"
                          v={m.recovery_ms}
                          set={send("recovery")}
                        />
                      </>
                    )}
                    <div className="processingHead">
                      <h3>Soft clip</h3>
                      <button
                        role="switch"
                        aria-label="Soft clip"
                        aria-checked={m.clip}
                        data-id="bus-clip"
                        onClick={() => act(0, board.decks[0], "clip", +!m.clip)}
                      >
                        <i />
                        {m.clip ? "On" : "Off"}
                      </button>
                    </div>
                    <Strip
                      label="Headroom"
                      id="bus-headroom"
                      min={0}
                      max={12}
                      home={5}
                      unit=" dB down"
                      v={m.headroom}
                      set={send("headroom")}
                    />
                    <div className="processingHead">
                      <h3>Auto gain</h3>
                      <button
                        role="switch"
                        aria-label="Auto gain"
                        aria-checked={m.rider}
                        data-id="bus-rider"
                        onClick={() =>
                          act(0, board.decks[0], "rider", +!m.rider)
                        }
                      >
                        <i />
                        {m.rider ? "On" : "Off"}
                      </button>
                    </div>
                    {m.rider &&
                      (m.limiter === false ? (
                        <p className="bypassNote">
                          Turn on Peak limiter to use Auto gain.
                        </p>
                      ) : (
                        <>
                          <AutoGainMeter
                            reduction={levels.rider ?? 0}
                            cap={m.rider_max}
                          />
                          <p className="bypassNote" data-id="rider-status">
                            {riderStatus(levels, m.rider_max)}
                          </p>
                        </>
                      ))}
                  </div>
                )}
                <div className="outputReset">
                  <span>Double-click a slider to reset it.</span>
                  <button
                    data-id="bus-reset"
                    onClick={() => {
                      ask(false);
                      return master
                        ? act(0, board.decks[0], "reset_output")
                        : issue("phones", { op: "reset_eq" });
                    }}
                  >
                    <Icon name="reset" size={13} />
                    {master ? "Reset master" : "Reset EQ"}
                  </button>
                </div>
              </fieldset>
            </>
          )}
        </>
      )}
    </section>,
    document.body,
  );
}
