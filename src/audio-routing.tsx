import { PhysicalRange } from "./physical";
import { useEffect, useRef, useState, type MouseEvent } from "react";
import {
  complain,
  issue,
  send,
  sides,
  letter,
  type Snapshot,
  type AsioDevice,
  type AsioPatch,
  type Audio,
  type Choice,
} from "./api";
import { defaultPairs, windowsRoute } from "./asio-rules";
import { Icon } from "./icons";
import { micFill } from "./mic-rules";
import "./routing.css";
import "./updates.css";

function choices(device: AsioDevice) {
  const { min, max, step, preferred } = device;
  const common = [
    32, 48, 64, 96, 128, 192, 240, 256, 384, 480, 512, 768, 960, 1024, 1536,
    2048, 4096,
  ];
  const valid = (n: number) =>
    n >= min &&
    n <= max &&
    (step < 0 ? (n & (n - 1)) === 0 : !step || (n - min) % step === 0);
  return Array.from(
    new Set([preferred, ...[min, max, ...common].filter(valid)]),
  ).sort((a, b) => a - b);
}
type Outputs = Pick<AsioPatch, "master" | "phones" | "booth" | "frames">;
export const crashNote =
  "This driver has crashed Selecta during setup. Test offline before a set.";
// Store no input names or assignments. Only an unchanged driver reuses them.
const pairsKey = "selecta.asio.output.v1.";
const outputKey = (d: AsioDevice) => pairsKey + d.driver;
export function hasPairs(driver: string) {
  try {
    return !!localStorage.getItem(pairsKey + driver);
  } catch {
    return false;
  }
}
const signature = (d: AsioDevice) =>
  JSON.stringify([d.driver, d.version, d.rate, d.outputs]);
function recallOutputs(d: AsioDevice): Outputs | undefined {
  try {
    const saved = JSON.parse(localStorage.getItem(outputKey(d)) || "null");
    if (!saved || saved.device !== signature(d)) return;
    const { master, phones, booth, frames } = saved;
    const valid = (v: number) =>
      Number.isInteger(v) && v >= 0 && v * 2 + 1 < d.outputs.length;
    const selected = [master, phones, booth].filter((v) => v !== null);
    if (
      !valid(master) ||
      !selected.every(valid) ||
      new Set(selected).size !== selected.length ||
      !choices(d).includes(frames)
    )
      return;
    return { master, phones, booth, frames };
  } catch {
    return;
  }
}
function rememberOutputs({ device, master, phones, booth, frames }: AsioPatch) {
  try {
    localStorage.setItem(
      outputKey(device),
      JSON.stringify({
        device: signature(device),
        master,
        phones,
        booth,
        frames,
      }),
    );
  } catch {
    // An unavailable preferences store must not interrupt running audio.
  }
}

function pairs(labels: string[]) {
  return Array.from({ length: Math.floor(labels.length / 2) }, (_, i) => {
    const a = i * 2;
    return (
      a +
      1 +
      " + " +
      (a + 2) +
      " · " +
      [labels[a], labels[a + 1]].filter(Boolean).join(" / ")
    );
  });
}
function Select({
  name,
  id,
  values,
  value,
  update,
  off = true,
  disabled = false,
}: {
  name: string;
  id: string;
  values: string[];
  value: number | null;
  update: (x: number | null) => void;
  off?: boolean;
  disabled?: boolean;
}) {
  return (
    <label>
      {name}
      <select
        data-id={"asio-" + id}
        disabled={disabled}
        value={value ?? ""}
        onChange={(e) => update(e.target.value === "" ? null : +e.target.value)}
      >
        {off && <option value="">Off</option>}
        {values.map((v, i) => (
          <option key={i} value={i}>
            {v}
          </option>
        ))}
      </select>
    </label>
  );
}
/** Open meters. Each new snapshot reaches them without drawing the desk. */
export const micMeters = new Set<(s: Snapshot) => void>();
function MicMeter({ s }: { s: Snapshot }) {
  const box = useRef<HTMLDivElement>(null);
  const first = useRef(s);
  useEffect(() => {
    const draw = ({ audio }: Snapshot) => {
      const full = 100 * micFill(audio.mic_peak ?? 0, audio.local.mic_level);
      const bar = box.current!;
      bar.setAttribute("aria-valuenow", String(Math.round(full)));
      (bar.firstChild as HTMLElement).style.clipPath =
        `inset(0 ${100 - full}% 0 0)`;
    };
    draw(first.current);
    micMeters.add(draw);
    return () => void micMeters.delete(draw);
  }, []);
  return (
    <div
      ref={box}
      className="micMeter"
      role="meter"
      aria-label="Microphone level"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={0}
    >
      <i />
    </div>
  );
}
/** Runs an action that may first have to finish a recording. */
export type Attempt = (
  task: string,
  run: () => Promise<unknown>,
) => Promise<boolean>;
export function LivePanel({ s, attempt }: { s: Snapshot; attempt: Attempt }) {
  const a = s.audio;
  const active =
    a.choice.asio ??
    (a.choice.microphone ? { mic: 0, channels: [], booth: null } : undefined);
  const l = a.local;
  if (!active || s.review) return null;
  const local = (name: string, value: number, side = 0) =>
    issue("local_audio", { name, value, side }, "local-" + name + "-" + side);
  // Off always works. On takes a real press, and may ask about a recording.
  const mic = (name: string, value: number) => (e: MouseEvent) => {
    if (value && !e.isTrusted) return;
    attempt("use the audience mic", () =>
      send("local_audio", { name, value, side: 0 }),
    ).catch(complain);
  };
  const cued = !!l.mic_cue && !!(a.separate || a.choice.speaker_cue);
  const knobs = [
    ["booth", "Booth", l.booth, 1, active.booth != null],
    ["miclevel", "Mic level", l.mic_level, 1.5, active.mic != null],
    ["miclow", "Low", l.mic_low, 2, active.mic != null],
    ["michigh", "High", l.mic_high, 2, active.mic != null],
  ] as const;
  if (!knobs.some((k) => k[4]) && !active.channels.some((x) => x != null))
    return null;
  return (
    <section className="livePatch">
      <div className="patchHeading">
        <strong>{active.mic != null ? "Audience mic" : "Live controls"}</strong>
        {active.mic != null && (
          <div role="group" aria-label="Audience mic">
            {["Off", "On", "Talkover"].map((name, i) => (
              <button
                key={name}
                aria-pressed={l.mic === i}
                data-id={"mic-" + i}
                data-agent-secret={i ? true : undefined}
                data-hint={
                  i === 2 ? "Lowers the music while you talk" : undefined
                }
                onClick={mic("mic", i)}
              >
                {name}
              </button>
            ))}
          </div>
        )}
      </div>
      {active.mic != null && (
        <>
          <MicMeter s={s} />
          <div className="patchHeading">
            <button
              data-id="mic-cue"
              data-agent-secret={cued ? undefined : true}
              aria-pressed={cued}
              disabled={!a.separate && !a.choice.speaker_cue}
              data-hint={
                a.separate
                  ? "Hear exactly what the audience would"
                  : a.choice.speaker_cue
                    ? "Cue on speakers. Use headphones to avoid feedback."
                    : "Choose a cue output first"
              }
              onClick={mic("miccue", l.mic_cue ? 0 : 1)}
            >
              <Icon name="phones" size={14} /> Listen in headphones
            </button>
            {!a.separate && !a.choice.speaker_cue && (
              <small>Choose headphones in Audio first.</small>
            )}
          </div>
        </>
      )}
      <div className="livePatchLevels">
        {knobs
          .filter((k) => k[4])
          .map(([key, label, value, max]) => (
            <label key={key}>
              {label}
              <PhysicalRange
                target={"mix." + key}
                type="range"
                value={value}
                min={0}
                max={max}
                step={0.005}
                onChange={(e) => local(key, +e.target.value)}
                onDoubleClick={() =>
                  local(key, key === "booth" || key === "miclevel" ? 0.6 : 1)
                }
              />
            </label>
          ))}
      </div>
      <div className="patchGrid">
        {sides
          .filter((i) => active.channels[i] != null)
          .map((i) => (
            <Select
              key={i}
              id={"source-" + i}
              name={"Channel " + letter(i)}
              value={l.input[i]}
              update={(v) => local("input", v!, i)}
              values={[
                "Computer A",
                l.line[i] ? "Line" : "Phono",
                "Computer B",
              ]}
              off={false}
            />
          ))}
      </div>
    </section>
  );
}

// Windows audio is remembered while ASIO is open, to go back to the same route.
let lastWindows: Choice | undefined;
export const previousWindows = (a: Audio) =>
  windowsRoute(
    lastWindows,
    a.devices.map((d) => d.name),
  );
// Still set at the next start if a driver took Selecta down while opening.
const openingKey = "selecta.asio.opening.v1";
export function crashedOpening(driver: string) {
  try {
    return localStorage.getItem(openingKey) === driver;
  } catch {
    return false;
  }
}
const fresh = (device: AsioDevice): AsioPatch => ({
  device,
  ...defaultPairs(device.driver, device.outputs.length),
  booth: null,
  frames: device.preferred,
  mic: null,
  channels: [null, null, null, null],
});
// The desk refuses an unconfirmed switch that would cut sound, or with "busy"
// also a recording or a room.
type Unless = "sounding" | "busy";
export async function sendAsio(asio: AsioPatch, unless?: Unless) {
  await send("audio", {
    choice: { main: "", phones: "", pair: 0, asio },
    unless,
  });
  rememberOutputs(asio);
}
// One action: read the channels, use the last or default pairs, and go live.
export async function openAsio(driver: string, from: Choice, unless?: Unless) {
  try {
    localStorage.setItem(openingKey, driver);
  } catch {
    // Preferences are optional here too.
  }
  try {
    const device = await send<AsioDevice>("asio_inspect", { name: driver });
    const patch = { ...fresh(device), ...recallOutputs(device) };
    await sendAsio(patch, unless);
    if (!from.asio && from.main) lastWindows = from;
    return patch;
  } finally {
    try {
      localStorage.removeItem(openingKey);
    } catch {
      // As above.
    }
  }
}

export function AsioSetup({
  s,
  current,
  error,
  busy,
  open,
  attempt,
}: {
  attempt: Attempt;
  s: Snapshot;
  current: AsioPatch;
  error: string;
  busy: boolean;
  open: (patch: AsioPatch) => void;
}) {
  const a = s.audio;
  const [patch, set] = useState(current);
  // Why line and mic inputs can't be connected now.
  const blocked = s.review
    ? "Go back to the decks to connect line or mic inputs."
    : s.room?.role !== "solo"
      ? "Line and mic inputs can’t be used in a room."
      : "";
  const d = patch.device;
  const outs = pairs(d.outputs),
    ins = pairs(d.inputs);
  const used = [patch.master, patch.phones, patch.booth].filter(
    (v) => v != null,
  );
  const duplicate = new Set(used).size !== used.length;
  const inputPairs = patch.channels.filter((n) => n != null);
  const doubled =
    new Set(inputPairs).size !== inputPairs.length ||
    (patch.mic != null && inputPairs.includes(Math.floor(patch.mic / 2)));
  const armed = patch.mic != null || inputPairs.length > 0;
  const issueText = duplicate
    ? "Each output needs a separate pair."
    : doubled
      ? "Use each input once."
      : armed && blocked
        ? blocked + " Clear them to open the outputs."
        : "";
  return (
    <div className="asioPanel">
      <LivePanel s={s} attempt={attempt} />
      <section className="patchBox">
        <div className="patchHeading">
          <strong>Outputs</strong>
          <span>
            {d.rate.toLocaleString()} Hz · {d.outputs.length} channels
          </span>
        </div>
        <div className="patchGrid">
          <Select
            id="master"
            name="Master"
            values={outs}
            value={patch.master}
            off={false}
            update={(v) => set({ ...patch, master: v! })}
          />
          <Select
            id="phones"
            name="Headphones"
            values={outs}
            value={patch.phones}
            update={(phones) => set({ ...patch, phones })}
          />
          <Select
            id="booth"
            name="Booth"
            values={outs}
            value={patch.booth}
            update={(booth) => set({ ...patch, booth })}
          />
          <label>
            Buffer
            <select
              data-id="asio-buffer"
              value={patch.frames}
              onChange={(e) => set({ ...patch, frames: +e.target.value })}
            >
              {choices(d).map((n) => (
                <option key={n} value={n}>
                  {n} frames {n === d.preferred ? "· driver default" : ""}
                </option>
              ))}
            </select>
          </label>
        </div>
      </section>
      <details
        className="patchBox"
        data-id="asio-inputs"
        open={armed || undefined}
      >
        <summary>
          Local line and mic inputs{" "}
          <span>
            {armed ? "Selected" : d.inputs.length ? "Off" : "Unavailable"}
          </span>
        </summary>
        <p>
          {blocked ||
            "Use isolated inputs. Avoid any master return or signal you already monitor through the hardware."}
        </p>
        {!blocked && s.record?.[1] && s.recordings?.automatic && (
          <small>
            Connecting one saves Selecta’s recording of your set so far. The
            next one includes the input, as WAV only.
          </small>
        )}
        <div className="patchGrid">
          {sides.map((i) => (
            <Select
              key={i}
              name={"Channel " + letter(i)}
              id={"line-" + i}
              values={ins}
              value={patch.channels[i]}
              disabled={!!blocked || !ins.length}
              update={(v) => {
                const next = structuredClone(patch);
                next.channels[i] = v;
                set(next);
              }}
            />
          ))}
          <Select
            name="Microphone · mono"
            id="mic"
            disabled={!!blocked || !d.inputs.length}
            values={d.inputs.map((x, i) => i + 1 + " · " + x)}
            value={patch.mic}
            update={(mic) => set({ ...patch, mic })}
          />
          <button
            disabled={!armed}
            data-id="asio-disarm"
            onClick={() =>
              set({
                ...patch,
                channels: [null, null, null, null],
                mic: null,
              })
            }
          >
            Clear inputs
          </button>
        </div>
        <small>
          Changing these stops sound for a moment. Choose Line on the mixer to
          hear a connected input. The mic opens muted. WAV recording includes
          audible inputs. Replay requires disconnected inputs.
        </small>
      </details>
      <p>
        Opening interrupts sound. Test the headphone pair with the channel fader
        closed before playing out.
      </p>
      {(issueText || error || a.error) && (
        <p role="alert" className="bad">
          {issueText || error || a.error}
        </p>
      )}
      {/FLX.?10/i.test(d.driver) && <p className="bad">{crashNote}</p>}
      {a.overloads > 0 && (
        <p className="bad">
          The driver reported {a.overloads} overloads. Try a larger buffer.
        </p>
      )}
      <div className="updateActions">
        <button data-id="asio-reset" onClick={() => set(fresh(d))}>
          Reset patch
        </button>
        <button
          className="primary"
          data-id="asio-apply"
          disabled={busy || !!issueText}
          onClick={() => open(patch)}
        >
          {armed ? "Open ASIO with inputs" : "Open ASIO outputs"}
        </button>
      </div>
    </div>
  );
}
