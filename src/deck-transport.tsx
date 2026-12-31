import { deckKey, withKey } from "./shortcuts";
import { useEffect, useState, type ReactNode } from "react";
import { cssSide, slide } from "./api";
import { hint } from "./deck-hints";
import type { DeckState } from "./deck-state";
import { TimingTools } from "./deck-tools";
import { Icon } from "./icons";
import { TransportSnap } from "./mark-call";
import { WidePads } from "./wide-pads";
import { PlayPulse } from "./play-pulse";
import { PerformancePads } from "./pads";
import { tempoLocked } from "./pickup-rules";
import { resetHint } from "./deck-header";
import { Fader } from "./widgets";

const tempoRanges = [6, 10, 12, 16, 100];

function cueButton(state: DeckState) {
  const {
    props: { i, layout },
    d,
    name,
    go,
    noStart,
    transfer,
  } = state;
  const held = d.holding;
  const key = deckKey(i, "Cue");
  const stopCue = () => go("cue_off");
  return (
    <button
      data-midi={
        state.props.s.deck_settings.snap_cue ? undefined : cssSide(i) + ".hold"
      }
      hidden={layout.transport === "minimal" || layout.transport === "snap"}
      className={"playRing hold " + (held ? "lit" : "")}
      aria-label={"Hold Cue " + name}
      {...hint(withKey("Hold Cue", key), "On air while the fader is up")}
      disabled={noStart || (d.playing && !d.holding)}
      onPointerDown={(e) => {
        if (noStart || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        go("cue_on");
      }}
      onPointerUp={stopCue}
      onPointerCancel={stopCue}
      onLostPointerCapture={(e) => {
        if ((d.holding || transfer?.pending_seek) && e.buttons) stopCue();
      }}
      onKeyDown={(e) => {
        if ([" ", "Enter"].includes(e.key) && !e.repeat) go("cue_on");
      }}
      onKeyUp={(e) => {
        if ([" ", "Enter"].includes(e.key)) stopCue();
      }}
      onBlur={() => {
        if (d.holding || transfer?.pending_seek) stopCue();
      }}
    >
      Cue{layout.keys && key && <kbd>{key}</kbd>}
    </button>
  );
}

// A synced or quantized deck can wait for its beat. An ordinary start is over
// before this. A room needs longer for its answer.
function useWaiting(awaited: boolean, shared: boolean) {
  const [waiting, wait] = useState(false);
  useEffect(() => {
    if (!awaited) return;
    const timer = window.setTimeout(() => wait(true), shared ? 350 : 200);
    return () => {
      window.clearTimeout(timer);
      wait(false);
    };
  }, [awaited, shared]);
  return awaited && waiting;
}

function PlayButton({ state }: { state: DeckState }) {
  const {
    props: { s, i, layout },
    name,
    noStart,
    lit,
    awaited,
    pressPlay,
    interruption,
  } = state;
  const shared = !!s.room && s.room.role !== "solo";
  const waiting = useWaiting(awaited, shared);
  const key = deckKey(i, "Play");
  const label = lit ? "Pause" : "Play";
  return (
    <button
      data-midi={cssSide(i) + ".play"}
      data-id={"play" + i}
      className={"playRing play " + (lit ? "lit" : "")}
      data-waiting={waiting || undefined}
      data-hint={interruption ?? withKey(label + " " + name, key)}
      aria-label={(interruption ?? label) + " " + name}
      disabled={noStart}
      onPointerDown={(event) => {
        if (!noStart && event.isPrimary && event.button === 0) pressPlay();
      }}
      onClick={(event) => {
        // Keyboard and accessible activation have no preceding pointer press.
        if (!noStart && event.detail === 0) pressPlay();
      }}
    >
      <PlayPulse state={state} />
      <Icon
        name={interruption || waiting ? "clock" : "play"}
        fill={!interruption && !waiting}
        size={24}
      />
      {lit && !waiting && (
        <span className="pauseHint" aria-hidden="true">
          <Icon name="pause" fill size={24} />
        </span>
      )}
      <span className="sr">{interruption ?? label}</span>
      {layout.keys && key && <kbd>{key}</kbd>}
    </button>
  );
}

// Always mounted with the deck so hiding Loop or Jump keeps both lengths.
function LoopPads({ state }: { state: DeckState }) {
  const {
    props: { i, layout },
    d,
    name,
    go,
    readOnly,
  } = state;
  const [bars, setBars] = useState(4);
  const [jump, selectJump] = useState(8);
  const loop = d.loop_out > d.loop_in;
  if (!layout.loop && !layout.jump) return null;
  return (
    <div data-pointer-group="loop-jump" className="loopPads">
      {layout.loop && (
        <div className="joined" data-hint="Loop length in bars">
          <button
            disabled={readOnly}
            className={loop ? "on" : ""}
            onClick={() => go("toggle_loop", bars)}
            data-midi={cssSide(i) + ".loop"}
            aria-label={"Loop " + name}
            aria-pressed={loop}
          >
            <Icon name="loop" />
            <span>{loop ? "Exit" : "Loop"}</span>
          </button>
          <select
            disabled={readOnly}
            value={bars}
            aria-label={"Loop bars " + name}
            onChange={(e) => {
              const n = +e.target.value;
              setBars(n);
              if (loop) go("loop", n);
            }}
          >
            {[1, 2, 4, 8, 16].map((n) => (
              <option value={n} key={n}>
                {n} {n === 1 ? "bar" : "bars"}
              </option>
            ))}
          </select>
        </div>
      )}
      {layout.jump && (
        <div className="joined jump" data-hint="Jump by bars">
          <button
            disabled={readOnly}
            data-midi={cssSide(i) + ".back"}
            aria-label={"Jump back " + jump + " bars"}
            onClick={() => go("jump", -jump)}
          >
            <Icon name="jump" reverse />
          </button>
          <select
            disabled={readOnly}
            aria-label={"Jump bars " + name}
            value={jump}
            onChange={(e) => selectJump(+e.target.value)}
          >
            {[1, 2, 4, 8, 16, 32].map((n) => (
              <option key={n} value={n}>
                {n} {n === 1 ? "bar" : "bars"}
              </option>
            ))}
          </select>
          <button
            disabled={readOnly}
            data-midi={cssSide(i) + ".ahead"}
            aria-label={"Jump forward " + jump + " bars"}
            onClick={() => go("jump", jump)}
          >
            <Icon name="jump" />
          </button>
        </div>
      )}
    </div>
  );
}

export function deckInstruments(state: DeckState, marks: ReactNode) {
  const {
    props: {
      s,
      i,
      layout,
      song,
      songs,
      jumps,
      settings,
      cues,
      quant,
      setQuant,
    },
    locked,
    readOnly,
    ready,
    jumpsByTime,
    noWave,
  } = state;
  return (
    <div
      className={noWave ? "instrumentFrame fills" : "instrumentFrame"}
      inert={locked}
    >
      <div
        className={
          "instruments" +
          (layout.pads ? " withBank" : "") +
          (jumpsByTime ? " byTime" : " byPads")
        }
      >
        {layout.pads && (
          <PerformancePads
            s={s}
            i={i}
            song={song}
            jumps={jumps}
            settings={settings}
            cues={cues}
          />
        )}
        {layout.pads && layout.widePads && <WidePads state={state} />}
        {!jumpsByTime && marks}
        <LoopPads state={state} />
        <div
          data-pointer-group="transport"
          className="transport"
          data-transport={layout.transport}
        >
          {layout.transport === "snap" && (
            <TransportSnap
              i={i}
              s={s}
              songs={songs}
              disabled={readOnly || !ready}
            />
          )}
          {cueButton(state)}
          <PlayButton state={state} />
        </div>
        <TimingTools
          s={s}
          i={i}
          songs={songs}
          disabled={readOnly}
          layout={layout}
          quant={quant}
          setQuant={setQuant}
        />
      </div>
    </div>
  );
}

export function tempoRail(state: DeckState) {
  const {
    props: { i },
    d,
    readOnly,
    name,
    go,
  } = state;
  const which = cssSide(i);
  const following = d.sync && d.leader !== i;
  const locked = tempoLocked(d, i);
  const { pitch, outside, delta, hint: warning } = state.tempoReading;
  const changed = Math.abs(pitch - d.pitch) > 0.005;
  const direction = following
    ? "Following deck " + (d.leader + 1)
    : "Widen the range to pick up the playing tempo";
  return (
    <div
      data-pointer-group="pitch"
      className="tempoRail"
      data-outside={outside}
    >
      <select
        disabled={readOnly}
        data-midi={cssSide(i) + ".range"}
        aria-label={"Tempo range " + name}
        data-hint={warning ? warning + " · " + direction : "Tempo range"}
        value={d.range}
        onChange={(e) => go("range", +e.target.value)}
      >
        {!tempoRanges.includes(d.range) && (
          <option value={d.range} disabled>
            ±{d.range}%
          </option>
        )}
        {tempoRanges.map((n) => (
          <option key={n} value={n}>
            ±{n}%
          </option>
        ))}
      </select>
      <button
        className="tempoReset"
        data-id={"tempo-lock" + i}
        aria-label={"Tempo reset on deck " + name}
        aria-pressed={locked}
        disabled={readOnly}
        data-midi={which + ".reset"}
        data-hint={resetHint(d, locked)}
        onClick={() => go("tempo_lock", locked ? 0 : 1)}
      >
        Reset
      </button>
      <Fader
        name={following ? "Parked" : "Tempo"}
        parked={!!following}
        pickup={changed ? pitch : undefined}
        readout={delta}
        hint={warning ? warning + " · " + direction : undefined}
        onReset={() => go("reset_pitch")}
        v={d.pitch}
        min={-d.range}
        max={d.range}
        signal={i + ".pitch"}
        zero={0}
        step={0.01}
        units="pitch"
        on={(x) => slide(i, d, "pitch", x)}
        muted={readOnly || !!d.tempo_lock}
        vertical
        pitch
      />
    </div>
  );
}
