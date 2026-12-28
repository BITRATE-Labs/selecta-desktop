import { useState } from "react";
import { act, slide, type Levels, type MasterBus, type Snapshot } from "./api";
import { Icon } from "./icons";
import { Amount, AutoGainMeter, riderStatus, Strip } from "./output-strip";

type Response = NonNullable<MasterBus["response"]>;
const responses = [
  { name: "Gentle", attack_ms: 1500, recovery_db_s: 0.3, hold_s: 30 },
  { name: "Balanced", attack_ms: 750, recovery_db_s: 0.5, hold_s: 20 },
  { name: "Fast", attack_ms: 250, recovery_db_s: 2, hold_s: 5 },
] as const;
const balanced = responses[1];

type Chain = {
  m: MasterBus;
  levels: Levels;
  send: (op: string) => (v: number) => void;
  change: (op: string, v: number) => void;
};

function Stage({
  label,
  checked,
  op,
  click,
  disabled,
}: {
  label: string;
  checked: boolean;
  op: string;
  click: () => void;
  disabled?: boolean;
}) {
  return (
    <div className="processingHead">
      <h3>{label}</h3>
      <button
        type="button"
        role="switch"
        aria-label={label}
        aria-checked={checked}
        disabled={disabled}
        data-id={"bus-" + op}
        onClick={click}
      >
        <i />
        {checked ? "On" : "Off"}
      </button>
    </div>
  );
}

function ResponseChoice({
  value,
  choose,
}: {
  value: Response;
  choose: (n: number) => void;
}) {
  const current = responses.findIndex(
    (p) =>
      p.attack_ms === value.attack_ms &&
      Math.abs(p.recovery_db_s - value.recovery_db_s) < 0.0001 &&
      p.hold_s === value.hold_s,
  );
  return (
    <div className="eqHeader gainResponse">
      <span>Response{current < 0 && <small>Custom</small>}</span>
      <div className="busChoices" role="group" aria-label="Auto gain response">
        {responses.map((p, i) => (
          <button
            type="button"
            data-id={"response-" + i}
            aria-pressed={current === i}
            key={p.name}
            onClick={() => choose(i)}
            data-hint={
              p.attack_ms +
              " ms attack · " +
              p.recovery_db_s +
              " dB/s recovery · " +
              p.hold_s +
              " s quiet hold"
            }
          >
            {p.name}
          </button>
        ))}
      </div>
    </div>
  );
}

function GainSummary({ m, levels, change }: Chain) {
  const guarded = m.limiter !== false;
  const active = !!m.rider && guarded;
  return (
    <>
      <Stage
        label="Auto gain"
        op="rider"
        checked={active}
        disabled={!guarded}
        click={() => change("rider", +!m.rider)}
      />
      {active && (
        <>
          <AutoGainMeter reduction={levels.rider ?? 0} />
          <div className="riderStatus" data-id="rider-status">
            {riderStatus(levels, m.rider_max)}
          </div>
          <ResponseChoice
            value={m.response ?? balanced}
            choose={(n) => change("rider_response", n)}
          />
        </>
      )}
      {guarded ? (
        <div className="peakSummary">
          <div>
            <span>Peak ceiling</span>
            <output>{m.ceiling} dBFS</output>
          </div>
          <Amount label="Limiting" value={levels.limiting ?? 0} />
        </div>
      ) : (
        <div className="limiterOff">
          <p className="bypassNote">Auto gain needs the peak limiter.</p>
          <button data-id="enable-limiter" onClick={() => change("limiter", 1)}>
            Turn on limiter
          </button>
        </div>
      )}
    </>
  );
}

function Timing({ m, send }: Chain) {
  const r = m.response ?? balanced;
  return (
    <>
      <h3>Auto gain timing</h3>
      <Strip
        label="Attack"
        group="Auto gain"
        id="bus-rider-attack"
        unit=" ms"
        v={r.attack_ms}
        min={100}
        max={3000}
        inc={25}
        home={balanced.attack_ms}
        set={send("rider_attack")}
      />
      <Strip
        label="Recovery"
        group="Auto gain"
        id="bus-rider-recovery"
        unit=" dB/s"
        v={r.recovery_db_s}
        min={0.1}
        max={4}
        inc={0.1}
        home={balanced.recovery_db_s}
        set={send("rider_recovery")}
      />
      <Strip
        label="Quiet hold"
        group="Auto gain"
        id="bus-rider-hold"
        unit=" s"
        v={r.hold_s}
        min={0}
        max={30}
        home={balanced.hold_s}
        set={send("rider_hold")}
      />
      <Strip
        label="Boost limit"
        group="Auto gain"
        id="bus-rider-max"
        min={0}
        max={12}
        home={1}
        v={m.rider_max}
        set={send("rider_max")}
      />
    </>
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
        max={0}
        unit=" dBFS"
        home={lift ? -36 : -1}
        v={lift ? m.lift_threshold : m.threshold}
        set={send(lift ? "lift_threshold" : "threshold")}
      />
      <Strip
        {...range("ratio")}
        label="Ratio"
        min={1}
        max={12}
        home={lift ? 1.5 : 4}
        unit="∶1"
        v={lift ? m.lift_ratio : m.ratio}
        set={send(lift ? "lift_ratio" : "ratio")}
      />
      <CompressorTiming m={m} send={send} lift={lift} range={range} />
      {lift && (
        <Strip
          {...range("max")}
          label="Max boost"
          min={0}
          max={12}
          home={1}
          v={m.lift_max}
          set={send("lift_max")}
        />
      )}
      <Strip
        {...range("makeup")}
        label="Makeup"
        min={lift ? -12 : 0}
        max={12}
        home={0}
        v={lift ? m.lift_makeup : m.makeup}
        set={send(lift ? "lift_makeup" : "makeup")}
      />
    </>
  );
}
function CompressorTiming({
  m,
  send,
  lift,
  range,
}: Pick<Chain, "m" | "send"> & {
  lift: boolean;
  range: (name: string) => { id: string; group: string };
}) {
  return (
    <>
      {" "}
      <Strip
        {...range("attack")}
        label="Attack"
        min={0.5}
        max={lift ? 1000 : 100}
        home={lift ? 300 : 1.5}
        unit=" ms"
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
        v={lift ? m.lift_release_ms : m.release_ms}
        set={send(lift ? "lift_release" : "comp_release")}
      />
    </>
  );
}

function Routing({ m, levels, change }: Chain) {
  return (
    <div className="dynamicsRouting">
      <div className="eqHeader">
        <h3>Dynamics</h3>
        <div className="busChoices" role="group" aria-label="Dynamics routing">
          {[false, true].map((split) => (
            <button
              key={String(split)}
              data-id={split ? "bus-split" : "bus-full"}
              aria-pressed={!!m.multiband === split}
              onClick={() => change("multiband", +split)}
            >
              {split ? "3 bands" : "Full mix"}
            </button>
          ))}
        </div>
      </div>
      {m.multiband && (
        <div className="splitReadings">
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
                    className={v < 0.05 ? "" : n ? "cut" : "lift"}
                  >
                    {v < 0.05 ? "0" : (n ? "−" : "+") + v.toFixed(1)} dB
                  </output>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
function Compression(props: Chain) {
  const { m, levels, change, send } = props;
  return (
    <>
      <Routing {...props} />
      <Stage
        op="compressor"
        label="Compressor"
        checked={m.compressor}
        click={() => change("compressor", +!m.compressor)}
      />
      {m.compressor && (
        <>
          <Amount label="Reduction" value={levels.compression ?? 0} />
          <CompressorControls m={m} send={send} />
        </>
      )}
      <Stage
        op="upward"
        label="Upward compression"
        checked={!!m.upward}
        click={() => change("upward", +!m.upward)}
      />
      {m.upward && (
        <>
          <div className="gainAmount lift">
            <span>Boost</span>
            <i>
              <i
                style={{
                  transform:
                    "scaleX(" + Math.min(1, (levels.boost ?? 0) / 12) + ")",
                }}
              />
            </i>
            <output>+{(levels.boost ?? 0).toFixed(1)} dB</output>
          </div>
          <CompressorControls m={m} send={send} lift />
          {m.rider && m.limiter && !m.rider_max && (
            <p className="bypassNote">
              Raise the boost limit in Auto gain to allow lift.
            </p>
          )}
        </>
      )}
    </>
  );
}

type Confirmation = {
  confirm: boolean;
  ask: (show: boolean) => void;
  group: boolean;
};
function Peaks({ m, change, send, confirm, ask, group }: Chain & Confirmation) {
  return (
    <>
      <Stage
        op="limiter"
        label="Peak limiter"
        checked={m.limiter !== false}
        click={() => (m.limiter === false ? change("limiter", 1) : ask(true))}
      />
      {confirm && m.limiter !== false && (
        <div
          className="confirmLimiter"
          role="alert"
          aria-label="Turn off peak limiter?"
        >
          <strong>Turn off peak limiting{group ? " for everyone" : ""}?</strong>
          <p>Loud peaks can distort at the speakers.</p>
          <div>
            <button data-id="limiter-cancel" onClick={() => ask(false)}>
              Keep on
            </button>
            <button
              data-id="limiter-confirm"
              onClick={() => {
                ask(false);
                change("limiter", 0);
              }}
            >
              Turn off limiter
            </button>
          </div>
        </div>
      )}
      {m.limiter !== false && (
        <>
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
      <Stage
        op="clip"
        label="Soft clip"
        checked={!!m.clip}
        click={() => change("clip", +!m.clip)}
      />
      <Strip
        label="Headroom"
        id="bus-headroom"
        min={0}
        max={12}
        home={4}
        unit=" dB down"
        v={m.headroom}
        set={send("headroom")}
      />
    </>
  );
}

export function AutoGain({
  s,
  m,
  disabled,
}: {
  s: Snapshot;
  m: MasterBus;
  disabled: boolean;
}) {
  const [advanced, expand] = useState(false);
  const [confirm, ask] = useState(false);
  const { board, levels } = s.view;
  const deck = board.decks[0];
  const chain: Chain = {
    m,
    levels,
    send: (op) => (v) => slide(0, deck, op, v),
    change: (op, v) => void act(0, deck, op, v),
  };
  return (
    <>
      <div className="dynamicsColumn">
        <fieldset disabled={disabled}>
          <GainSummary {...chain} />
        </fieldset>
        <button
          type="button"
          className="bare openDynamics"
          data-id="bus-advanced"
          aria-expanded={advanced}
          onClick={() => {
            expand(!advanced);
            ask(false);
          }}
        >
          <Icon name="down" size={12} />
          Advanced
        </button>
      </div>
      {advanced && (
        <fieldset disabled={disabled} className="advancedDynamics">
          <div>
            <Timing {...chain} />
            <Peaks
              {...chain}
              confirm={confirm}
              ask={ask}
              group={!!s.room?.group}
            />
          </div>
          <div>
            <Compression {...chain} />
          </div>
        </fieldset>
      )}
      <div className="outputReset">
        <button
          data-id="bus-reset"
          disabled={disabled}
          onClick={() => {
            ask(false);
            void act(0, deck, "reset_output");
          }}
        >
          <Icon name="reset" size={13} />
          Reset master
        </button>
      </div>
    </>
  );
}
