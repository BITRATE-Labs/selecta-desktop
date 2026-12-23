import { PhysicalRange } from "./physical";
import { useEffect, useState } from "react";
import {
  issue,
  send,
  sides,
  letter,
  type Snapshot,
  type AsioDevice,
  type AsioPatch,
} from "./api";
import { Icon } from "./icons";
import "./routing.css";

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
// Store no input names or assignments. A matching driver merely prefills
// the selectors after Inspect. Opening a stream still needs confirmation.
const outputKey = (d: AsioDevice) => "selecta.asio.output.v1." + d.driver;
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
export function LivePanel({ s }: { s: Snapshot }) {
  const a = s.audio;
  const active =
    a.choice.asio ??
    (a.choice.microphone ? { mic: 0, channels: [], booth: null } : undefined);
  const l = a.local;
  if (!active || s.review) return null;
  const local = (name: string, value: number, side = 0) =>
    issue("local_audio", { name, value, side }, "local-" + name + "-" + side);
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
        <strong>Live controls</strong>
        {active.mic != null && (
          <div role="group" aria-label="Microphone">
            <Icon name="vocal" size={15} />
            <button
              data-id="mic-cue"
              aria-pressed={
                !!l.mic_cue && !!(a.separate || a.choice.speaker_cue)
              }
              disabled={!a.separate && !a.choice.speaker_cue}
              data-hint={
                a.separate
                  ? "Listen to the mic in headphones"
                  : a.choice.speaker_cue
                    ? "Cue on speakers. Use headphones to avoid feedback."
                    : "Choose a cue output first"
              }
              onClick={() => local("miccue", l.mic_cue ? 0 : 1)}
            >
              Cue
            </button>
            {["Off", "On", "Talkover"].map((name, i) => (
              <button
                key={name}
                aria-pressed={l.mic === i}
                data-id={"mic-" + i}
                onClick={() => local("mic", i)}
              >
                {name}
              </button>
            ))}
          </div>
        )}
      </div>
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

export function AsioSetup({ s, close }: { s: Snapshot; close: () => void }) {
  const a = s.audio;
  const current = a.choice.asio;
  const [drivers, setDrivers] = useState<string[]>();
  const [driver, pick] = useState(current?.device.driver ?? "");
  const [patch, set] = useState(current);
  const [recalled, noteRecall] = useState(false);
  const [busy, pending] = useState("");
  const [error, warn] = useState("");
  const [refresh, rescan] = useState(0);
  const offline = s.room?.role === "solo" && !s.review && !s.record?.[1];
  useEffect(() => {
    let gone = false;
    send<string[]>("asio_drivers")
      .then((rows) => {
        if (gone) return;
        setDrivers(rows);
        pick((prev) =>
          rows.includes(prev)
            ? prev
            : (rows.find((d) =>
                d
                  .replace(/[^a-z0-9]/gi, "")
                  .toUpperCase()
                  .includes("DDJFLX10"),
              ) ??
              rows[0] ??
              ""),
        );
      })
      .catch((e) => {
        if (!gone) warn(String(e));
      });
    return () => {
      gone = true;
    };
  }, [refresh]);
  async function inspect() {
    if (!driver) return;
    pending("Reading channels…");
    warn("");
    try {
      const device = await send<AsioDevice>("asio_inspect", { name: driver });
      const previous = visible ? undefined : recallOutputs(device);
      noteRecall(!!previous);
      set({
        device,
        master: 0,
        frames: device.preferred,
        phones: null,
        booth: null,
        ...previous,
        mic: null,
        channels: [null, null, null, null],
      });
    } catch (e) {
      warn(String(e));
    } finally {
      pending("");
    }
  }
  async function apply() {
    if (!patch) return;
    pending("Opening audio…");
    warn("");
    try {
      await send("audio", {
        choice: { main: "", phones: "", pair: 0, asio: patch },
      });
      rememberOutputs(patch);
      close();
    } catch (e) {
      warn(String(e));
    } finally {
      pending("");
    }
  }
  const d = patch?.device;
  const outs = pairs(d?.outputs ?? []),
    ins = pairs(d?.inputs ?? []);
  const used = [patch?.master, patch?.phones, patch?.booth].filter(
    (v) => v != null,
  );
  const duplicate = new Set(used).size !== used.length;
  const inputPairs = (patch?.channels ?? []).filter((n) => n != null);
  const doubled =
    new Set(inputPairs).size !== inputPairs.length ||
    (patch?.mic != null && inputPairs.includes(Math.floor(patch.mic / 2)));
  const armed = !!patch && (patch.mic != null || inputPairs.length > 0);
  const issueText = duplicate
    ? "Each output needs a separate pair."
    : doubled
      ? "Use each input once."
      : armed && !offline
        ? "Disconnect external inputs for replay or a shared session."
        : "";
  const visible = d?.driver === driver && !!drivers?.includes(driver);
  return (
    <div className="asioPanel">
      <LivePanel s={s} />
      <fieldset disabled={!!busy}>
        <div className="driverPick">
          <label>
            Windows ASIO driver
            <select
              data-id="asio-driver"
              value={driver}
              onChange={(e) => {
                pick(e.target.value);
                warn("");
                set(undefined);
              }}
            >
              {!drivers?.length && (
                <option value="">
                  {drivers ? "No drivers found" : "Checking drivers…"}
                </option>
              )}
              {drivers?.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </label>
          <button
            className="bare"
            aria-label="Refresh ASIO drivers"
            onClick={() => {
              rescan((x) => x + 1);
              warn("");
            }}
          >
            <Icon name="reset" />
          </button>
          <button data-id="asio-inspect" disabled={!driver} onClick={inspect}>
            {visible ? "Reset patch" : "Inspect"}
          </button>
        </div>
        {!drivers?.length && drivers && (
          <p>
            Use WASAPI or connect a device with its manufacturer’s Windows ASIO
            driver.
          </p>
        )}
        {visible && patch && d ? (
          <>
            {recalled && !armed && (
              <small data-id="asio-recalled">
                Last outputs recalled for review. Inputs are off.
              </small>
            )}
            {d.outputs.length === 4 && /DDJ[ -]?FLX[ -]?10/i.test(d.driver) && (
              <div className="driverPick">
                <button
                  type="button"
                  data-id="flx10-cue-pairs"
                  onClick={() => {
                    noteRecall(false);
                    set({ ...patch, master: 0, phones: 1, booth: null });
                  }}
                >
                  FLX10 · Master 1 + 2 · Cue 3 + 4
                </button>
                <small>Check both pairs at low volume before going live.</small>
              </div>
            )}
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
                Offline only. Use isolated inputs. Avoid any master return or
                signal you already monitor through the hardware.
              </p>
              <div className="patchGrid">
                {sides.map((i) => (
                  <Select
                    key={i}
                    name={"Channel " + letter(i)}
                    id={"line-" + i}
                    values={ins}
                    value={patch.channels[i]}
                    disabled={!offline || !ins.length}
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
                  disabled={!offline || !d.inputs.length}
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
                Choose Line on the mixer to hear a connected input. The mic
                opens muted. WAV recording includes audible inputs. Replay
                requires disconnected inputs.
              </small>
            </details>
            <p>
              Opening interrupts sound. Test the headphone pair with the channel
              fader closed before playing out.
            </p>
          </>
        ) : (
          !!driver && (
            <p>
              Inspect the driver to see the available channels. No inputs open
              during inspection.
            </p>
          )
        )}
        {(issueText || error || a.error) && (
          <p role="alert" className="bad">
            {issueText || error || a.error}
          </p>
        )}
        {visible && /FLX.?10/i.test(driver) && (
          <p className="bad">
            This driver has crashed Selecta during setup. Test offline before a
            set.
          </p>
        )}
        {a.overloads > 0 && (
          <p className="bad">
            The driver reported {a.overloads} overloads. Try a larger buffer.
          </p>
        )}
        {visible && (
          <button
            className="primary"
            data-id="asio-apply"
            disabled={!!issueText}
            onClick={apply}
          >
            {busy || (armed ? "Open ASIO with inputs" : "Open ASIO outputs")}
          </button>
        )}
      </fieldset>
    </div>
  );
}
