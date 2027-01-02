import { deckTarget, type DropDeck } from "./track-placement";
import { deckKey, withKey } from "./shortcuts";
import { stripTree, leaves } from "./workspace-splits";
import { useNativeSetting } from "./settings-store";
import { validCurve, type ControlCurves } from "./input-curves";
import { useLocked } from "./physical";
import { useFaderFlash } from "./fader-flash";
import { masterAdjustment } from "./dynamics-curve";
import { useVisibleSides } from "./deck-count";
import { orderedChannels } from "./room-decks";
import { useDeckPresentation, useRoomView } from "./deck-presentation";
import { monitoringCue } from "./api";
import { mixerOrder, customPositions, validSlots } from "./deck-order";
import {
  type Snapshot,
  external,
  type Side,
  act,
  slide,
  db,
  letter,
  meterLevel,
  channelLevel,
  cssSide,
  fxNames,
  effects,
  mayUse,
  listening,
} from "./api";

import { Reduction, riderStatus, type Bus } from "./output";
import { BeatFx } from "./controller";
import type { Layout } from "./layout";
import { Fragment } from "react";
import { Icon } from "./icons";
import { ChannelMeter, Dial, Fader, Meter } from "./widgets";

import { ColorPicker, colorHint } from "./color-picker";
const partFaces = [
  null,
  <b className="partFace" data-stem="2" aria-hidden="true">
    <Icon name="vocal" size={14} />
    <em>Vocal</em>
  </b>,
  <b className="partFace" data-stem="4" aria-hidden="true">
    <Icon name="song" size={14} />
    <em>Inst</em>
  </b>,
  <b className="partFace" data-stem="1" aria-hidden="true">
    <Icon name="drums" size={14} />
    <em>Drums</em>
  </b>,
];
export function CueButton({
  s,
  i,
  cue,
}: {
  s: Snapshot;
  i: Side;
  cue: (i: Side) => void;
}) {
  const on = s.view.phones.cue[i];
  return (
    <button
      className={"pfl " + (on ? "lit" : "")}
      data-hint={withKey(
        "Monitor " + letter(i) + " before its fader",
        deckKey(i, "Phones"),
      )}
      aria-label={"Headphone cue " + letter(i)}
      aria-pressed={on}
      disabled={!!s.review}
      onClick={() => cue(i)}
      data-midi={cssSide(i) + ".cue"}
      data-id={"cue" + i}
    >
      <Icon name="phones" size={15} />
      <span>Cue</span>
    </button>
  );
}

function Channel({
  s,
  i,
  layout,
  volumeButtons,
  cue,
  drop,
}: {
  drop: DropDeck;
  volumeButtons: boolean;
  s: Snapshot;
  i: Side;
  layout: Layout;
  cue: (i: Side) => void;
}) {
  const d = s.view.board.decks[i],
    label = letter(i),
    v = meterLevel(s.view.levels, i);
  const muted = !!s.review || !mayUse(d, s);
  const target = deckTarget(drop, muted, "channel");
  const faderLocked = useLocked(cssSide(i) + ".fader");
  const presentation = useDeckPresentation(i);
  const keyboard = presentation ? presentation === "full" : volumeButtons;
  const EQ = layout.knobs ? Dial : Fader;
  const fx = s.view.board.fx;
  const partEQ = d.part_eq && !external(s.audio, i);
  return (
    <section
      data-point={"channel" + i}
      className={"channel " + cssSide(i) + (partEQ ? " partEQ" : "")}
      aria-label={"Mixer channel " + label}
      {...target.handlers}
    >
      {target.destination}
      <div className="chHeading" aria-label={"Channel " + label}>
        <b>{label}</b>
        <output>{db(v).replace(" dB", "")}</output>
        <CueButton s={s} i={i} cue={cue} />
      </div>
      {(layout.gain || layout.eq || layout.color) && (
        <div
          data-pointer-group="eq"
          className={"eq " + (layout.knobs ? "rotary" : "linear")}
        >
          {(["trim", "high", "mid", "low"] as const).map(
            (key, n) =>
              (n === 0 ? layout.gain : layout.eq) && (
                <EQ
                  key={key}
                  face={
                    partEQ
                      ? partFaces[n]
                      : layout.knobLabels === "shared" &&
                          !layout.values &&
                          layout.deckCount > 2 &&
                          layout.knobs
                        ? [undefined, "H", "M", "L"][n]
                        : undefined
                  }
                  name={
                    (partEQ
                      ? ["Trim", "Vocal", "Instruments", "Drums"]
                      : ["Trim", "High", "Mid", "Low"])[n]
                  }
                  units="db"
                  max={2}
                  muted={muted}
                  v={d[key]}
                  signal={i + "." + key}
                  hint={
                    key === "trim" && d.match_gain
                      ? loudnessHint(d.match_gain)
                      : undefined
                  }
                  on={(value) => slide(i, d, key, value)}
                />
              ),
          )}
          {layout.color && (
            <EQ
              name="Color"
              min={-1}
              max={1}
              zero={0}
              units="color"
              hint={fxNames[fx] + " · " + colorHint(fx)}
              muted={muted}
              v={d.color}
              signal={i + ".color"}
              on={(value) => slide(i, d, "color", value)}
            />
          )}
        </div>
      )}
      <div className="channelGain">
        <Fader
          vertical
          name={"Channel " + label}
          signal={i + ".fader"}
          v={d.fader}
          muted={muted}
          on={(x) => slide(i, d, "fader", x)}
        />
        {layout.vu && <ChannelMeter s={s} i={i} />}
      </div>
      {keyboard && (
        <div
          className="faderEnds"
          role="group"
          aria-label={"Channel " + label + " volume shortcuts"}
        >
          {[0, 1].map((value) => (
            <button
              key={value}
              disabled={muted || faderLocked}
              data-id={"fader-" + (value ? "max" : "min") + i}
              aria-label={
                "Channel " +
                label +
                " volume " +
                (value ? "maximum" : "minimum")
              }
              data-hint={"Channel " + label + " to " + (value ? "100%" : "0%")}
              onClick={() => slide(i, d, "fader", value)}
            >
              <Icon name={value ? "speaker" : "speakerOff"} size={15} />
            </button>
          ))}
        </div>
      )}
      {layout.cross && (
        <div
          data-pointer-group="assign"
          className="assign"
          role="group"
          aria-label={"Route " + label}
        >
          {[-1, 0, 1].map((route) => (
            <button
              key={route}
              data-midi={
                cssSide(i) +
                "." +
                ["routeleft", "routethru", "routeright"][route + 1]
              }
              disabled={muted}
              aria-pressed={d.assign === route}
              data-hint={
                route === 0
                  ? "Through · bypass the crossfader"
                  : route === -1
                    ? "Crossfader left"
                    : "Crossfader right"
              }
              onClick={() => act(i, d, "assign", route)}
            >
              {route === 0 ? "THR" : route === -1 ? "L" : "R"}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

function masterGain({ board: { output }, levels }: Snapshot["view"]) {
  const { bypass, lift, cut, available } = masterAdjustment(output, levels);
  const reduction = cut + (levels.compression ?? 0);
  const boost =
    lift +
    (!bypass && output?.upward ? Math.min(available, levels.boost ?? 0) : 0);
  const lifting = boost >= 0.05;
  const reducing = reduction >= 0.05 && !bypass;
  const boostText = "+" + boost.toFixed(1) + " dB";
  return { bypass, reduction, boost, lifting, reducing, boostText };
}

function gainHint({
  bypass,
  reducing,
  lifting,
}: ReturnType<typeof masterGain>) {
  if (bypass) return "Master peak · Limiter off";
  if (reducing && lifting) return "Gain reduction · Upward boost, in dB";
  if (reducing) return "Gain reduction";
  return lifting ? "Upward boost" : "Master peak";
}
function gainClass(
  { bypass, reducing, lifting }: ReturnType<typeof masterGain>,
  peak: number,
) {
  if (bypass && peak >= 1) return "bad";
  if (reducing) return "reducing";
  if (lifting) return "boosting";
  return peak >= 1 ? "bad" : "";
}

function loudnessHint(gain: number) {
  const by = Math.round(200 * Math.log10(gain)) / 10 || 0;
  return "Loudness " + (by > 0 ? "+" : "") + by.toFixed(1) + " dB";
}
function StripLabels({
  layout,
  folded,
  count,
}: {
  layout: Layout;
  folded: number;
  count: number;
}) {
  if (
    !layout.mixer ||
    folded ||
    count <= 2 ||
    layout.knobLabels !== "shared" ||
    layout.values ||
    !(layout.gain || layout.eq || layout.color)
  )
    return null;
  return (
    <>
      {["left", "right"].map((side) => (
        <div className={"pairLegend " + side} key={side} aria-hidden="true">
          {layout.gain && <span>Trim</span>}
          {layout.eq && (
            <>
              <span className="sharedBand">H</span>
              <span className="sharedBand">M</span>
              <span className="sharedBand">L</span>
            </>
          )}
          {layout.color && <span>FX</span>}
        </div>
      ))}
    </>
  );
}
export function Mixer({
  dropDeck,
  selectBus,
  s,
  layout,
  volumeButtons,
  cue,
  phone,
  bass,
}: {
  dropDeck: (side: Side) => DropDeck;
  volumeButtons: boolean;
  s: Snapshot;
  layout: Layout;
  cue: (i: Side) => void;
  phone: (op: "blend" | "level" | "master", value?: number) => void;
  bass: () => void;
  selectBus: (bus: Bus) => void;
}) {
  const { board: b, levels, phones: h } = s.view;
  const cueActive = monitoringCue(s);
  const mixer = useFaderFlash();

  const gain = masterGain(s.view);
  const { bypass, reduction, boost, lifting, reducing, boostText } = gain;
  const outputLabel = (value: Bus) => {
    const main = value === "master";
    return (
      <button
        className={"smallLabel fxRoute" + (main && bypass ? " bypass" : "")}
        type="button"
        data-id={"output-" + value}
        data-hint={
          main
            ? bypass
              ? "Master limiter off · Open sound controls"
              : "Master EQ, Auto gain and peak limiter"
            : "Speaker and headphone EQ"
        }
        aria-label={
          main
            ? "Master EQ, Auto gain and peak limiter"
            : "Speaker and headphone EQ"
        }
        aria-haspopup="dialog"
        onClick={() => selectBus(value)}
      >
        <span>
          {main
            ? "Master"
            : s.audio.separate
              ? "Phones"
              : cueActive
                ? "Cue"
                : "Spk"}
        </span>
        {main && bypass && <strong aria-label="Limiter off">!</strong>}
        {main && s.record?.[2] && <i aria-label="Recording master" />}
        <Icon name="settings" size={14} />
      </button>
    );
  };
  const curves = useNativeSetting("pickup.curves") as ControlCurves | undefined;
  const crossCurve = curves?.["mix.cross"];
  const crossLocked = useLocked("mix.cross");
  const disabled = !!s.review || !!listening(s);
  const inUse = b.decks.findIndex(
    (d) => d.playing && d.color !== 0 && d.owner && !mayUse(d, s),
  );
  const { folded, hideMeters, toggle } = useRoomView();
  const shown = useVisibleSides();
  const order = validSlots(layout.channelSlots)
    ? customPositions(shown, layout.channelSlots)
    : mixerOrder(
        orderedChannels(s, shown, layout.deckOrder, layout.deckSlots),
        layout.mirror && layout.deckOrder !== "custom",
        layout.alphabetical,
      );
  const slim = (i: Side) => !!(folded & (1 << i));
  const compact = order.filter(slim).length;
  const band = stripTree(order, layout.mixer);
  const columns = leaves(band);
  const strip = (i: Side, column: number) => {
    if (!slim(i))
      return (
        <Channel
          key={i}
          s={s}
          layout={layout}
          volumeButtons={volumeButtons}
          i={i}
          cue={cue}
          drop={dropDeck(i)}
        />
      );
    if (hideMeters) return null;
    const locked = !!s.review || !mayUse(b.decks[i], s);
    const target = deckTarget(dropDeck(i), locked, "channel");
    return (
      <Fragment key={i}>
        <div className={"compactChannel " + cssSide(i)} {...target.handlers}>
          <button
            type="button"
            className={"thinChannel " + cssSide(i)}
            aria-label={"Expand deck " + letter(i)}
            data-id={"thin-channel-" + (i + 1)}
            data-hint={
              "Deck " + letter(i) + " · After fader · Click for controls"
            }
            onClick={() => toggle(i)}
          >
            <b>{letter(i)}</b>
          </button>
          {target.destination}
        </div>
        <div
          className="thinMeter" // Without the second line it would reach the end of the mixer.
          style={{ gridColumn: `${column + 1} / ${column + 2}` }}
        >
          <Meter
            v={channelLevel(levels, i)}
            label={"Deck " + letter(i) + " after fader"}
          />
        </div>
      </Fragment>
    );
  };
  function masterReadout() {
    return (
      <output
        className={"masterReadout " + gainClass(gain, levels.master)}
        data-id="reduction-db"
        data-hint={gainHint(gain)}
      >
        {reducing && lifting ? (
          // Both fit the column only without the unit.
          <>
            −{reduction.toFixed(1)} <b>+{boost.toFixed(1)}</b>
          </>
        ) : reducing ? (
          "−" + reduction.toFixed(1)
        ) : lifting ? (
          "+" + boost.toFixed(1)
        ) : (
          db(levels.master)
        )}
      </output>
    );
  }

  const monitor = (
    <section key="monitor" className="monitor">
      <div
        className="master"
        onClick={(event) => {
          if ((event.target as Element).closest("button, .rotor")) return;
          selectBus("master");
        }}
      >
        {outputLabel("master")}
        <Dial
          signal="master"
          muted={disabled}
          name="Level"
          units="db"
          zero={0.8}
          v={b.master}
          max={1.5}
          on={(n) => slide(0, b.decks[0], "master", n)}
        />
        <div className="masterScale">
          <div
            className="lift"
            data-hint={
              "Gain reduction · " +
              (reduction >= 0.05
                ? "−" + reduction.toFixed(1) + " dB"
                : "0 dB") +
              (lifting ? " · Boost · " + boostText : "") +
              (!bypass && b.output?.rider
                ? " · Auto gain · " + riderStatus(levels, b.output.rider_max)
                : "")
            }
          >
            <Reduction value={reduction} />
            <div
              className="reduction boost"
              role="meter"
              aria-label="Master upward boost"
              aria-valuemin={0}
              aria-valuemax={12}
              aria-valuenow={Math.min(12, boost)}
              aria-valuetext={lifting ? boostText : "0 dB"}
            >
              <i
                style={{
                  transform: "scaleY(" + Math.min(boost, 12) / 12 + ")",
                }}
              />
            </div>
          </div>
          <Meter
            bus={s.review ? undefined : "master"}
            label="Master peak"
            v={levels.master}
          />
          <div className="decibels" aria-hidden="true">
            {[0, 6, 12, 18, 24, 36, 48].map((db) => (
              <i key={db} style={{ top: (100 * db) / 48 + "%" }}>
                {db ? "−" + db : 0}
              </i>
            ))}
          </div>
        </div>
        {masterReadout()}
      </div>
      {layout.swap && (
        <button
          className="bass"
          data-midi="mix.swap"
          disabled={disabled}
          aria-label="Swap bass"
          data-hint="Swap bass · X"
          onClick={bass}
        >
          <Icon name="swap" size={14} />
          Low
        </button>
      )}
      {layout.phones && (
        <div className="headphones">
          {outputLabel("phones")}
          <Meter
            horizontal
            bus={
              s.audio.running && !s.review
                ? cueActive
                  ? "phones"
                  : "master"
                : undefined
            }
            v={!s.audio.running ? 0 : cueActive ? levels.phones : levels.master}
            label={cueActive ? "Cue level" : "Master feed to speakers"}
          />
          <Dial
            name="Mix"
            signal="blend"
            v={h.blend}
            zero={0}
            on={(n) => phone("blend", n)}
            muted={disabled}
            units="blend"
          />
          <Dial
            name="Level"
            signal="level"
            v={h.level}
            zero={0.7}
            on={(n) => phone("level", n)}
            muted={disabled}
          />
          <button
            data-midi="mix.mastercue"
            aria-pressed={h.master}
            data-hint="Include master in the headphone mix"
            className={"pfl " + (h.master ? "lit" : "")}
            disabled={disabled}
            onClick={() => phone("master")}
          >
            <Icon name="phones" size={12} />
            Master
          </button>
        </div>
      )}
    </section>
  );
  return (
    <section
      className={
        "mixer " +
        (!layout.mixer ? "meterOnly " : "") +
        (layout.mirror &&
        layout.deckOrder !== "custom" &&
        !validSlots(layout.channelSlots)
          ? "reverse"
          : "")
      }
      style={
        layout.mixer && compact > 0
          ? {
              flexBasis: `min(calc(var(--mixer-w) + ${(order.length - 4) * 54 - compact * (hideMeters ? 54 : 20)}px), 40vw)`,
            }
          : undefined
      }
      ref={mixer}
      data-point="mixer"
      aria-label="Mixer"
      data-section="mixer"
      data-fx={b.fx}
      data-labels={
        layout.values || (order.length === 2 && layout.knobLabels === "shared")
          ? "full"
          : layout.knobLabels
      }
    >
      <div
        className="mixerColumns"
        data-axis={band.axis}
        style={
          layout.mixer && folded
            ? {
                gridTemplateColumns: columns
                  .map((i) =>
                    i === "monitor"
                      ? "minmax(74px, 1.16fr)"
                      : slim(i)
                        ? hideMeters
                          ? ""
                          : "34px"
                        : "minmax(0,1fr)",
                  )
                  .join(" "),
              }
            : undefined
        }
      >
        {columns.map((i, n) => (i === "monitor" ? monitor : strip(i, n)))}
        <StripLabels layout={layout} folded={folded} count={order.length} />
      </div>
      {(layout.cross || layout.color || layout.beatFx) && layout.mixer && (
        <div data-pointer-group="cross" className="cross">
          {layout.color ? (
            <ColorPicker
              value={b.fx}
              disabled={disabled || inUse >= 0}
              hint={
                inUse >= 0 && !disabled
                  ? "Deck " + letter(inUse) + " is using Color FX"
                  : "Color FX · " + colorHint(b.fx)
              }
              onPick={(fx) =>
                act(0, b.decks[0], "select_fx", effects.indexOf(fx))
              }
            />
          ) : layout.cross ? (
            <span className="smallLabel">Crossfader</span>
          ) : null}
          {layout.cross && (
            <>
              <b>L</b>
              <Fader
                name="Crossfader"
                signal="cross"
                v={b.cross}
                curve={
                  validCurve("mix.cross", crossCurve) ? crossCurve : undefined
                }
                min={-1}
                zero={0}
                units="cross"
                muted={disabled}
                on={(x) => slide(0, b.decks[0], "cross", x)}
              />
              <b>R</b>
              <button
                type="button"
                className="bare"
                aria-label="Center crossfader"
                disabled={disabled || crossLocked}
                data-midi="mix.center"
                data-id="centerCross"
                onClick={() => slide(0, b.decks[0], "cross", 0)}
              >
                <Icon name="center" size={16} />
              </button>
            </>
          )}
          {layout.beatFx && <BeatFx s={s} />}
        </div>
      )}
    </section>
  );
}
