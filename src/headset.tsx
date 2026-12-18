import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { send, complain } from "./api";
import { Pop } from "./widgets";
import { Icon } from "./icons";
import "./headset.css";

const initial = {
  width: 1.45,
  distance: 1.45,
  height: 0.04,
  large: false,
  pair: 0,
  beats: 16,
};
type Options = typeof initial;
export type MonitorStatus = {
  requested: boolean;
  active: boolean;
  checking: boolean;
  simulated: boolean;
  error: string;
  frames: number;
  pose_count: number;
};
const panels = [
  "All four",
  "1 and 2",
  "3 and 4",
  "1 and 3",
  "2 and 4",
  "1 and 4",
  "2 and 3",
];
const sliders = [
  ["width", "Width", 0.65, 2.8],
  ["distance", "Distance", 0.65, 3.5],
  ["height", "Above eye level", -0.7, 0.9],
] as const;
const key = "selecta.monitor.v1";
function saved(): Options {
  try {
    const cfg = JSON.parse(localStorage.getItem(key) ?? "null") as Options;
    if (
      cfg &&
      typeof cfg.large === "boolean" &&
      [8, 16, 32].includes(cfg.beats) &&
      Number.isInteger(cfg.pair) &&
      panels[cfg.pair] &&
      sliders.every(
        ([id, , min, max]) =>
          Number.isFinite(cfg[id]) && cfg[id] >= min && cfg[id] <= max,
      )
    )
      return cfg;
  } catch {
    /* A damaged view preference never blocks playback. */
  }
  return initial;
}

// Keep last-close and next-open ordered even when moving a slider.
// Only an explicit press can start OpenVR, never restoring preferences.
let updates = Promise.resolve();
function configure(
  options: Options,
  preview: boolean,
  show?: boolean,
  recenter = false,
) {
  updates = updates
    .then(() => send("headset", { options, preview, show, recenter }))
    .catch(complain);
}
function useFrame() {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let stop = false,
      timer = 0,
      last = 0;
    const ctx = canvas.current!.getContext("2d", { alpha: false });
    async function draw() {
      try {
        const buf = await invoke<ArrayBuffer>("headset_pixels", { last });
        if (stop) return;
        if (buf.byteLength === 8 + 1536 * 864 * 4) {
          last = Number(new DataView(buf).getBigUint64(0, true));
          ctx?.putImageData(
            new ImageData(new Uint8ClampedArray(buf, 8), 1536, 864),
            0,
            0,
          );
          if (canvas.current) canvas.current.dataset.frame = String(last);
        }
      } catch (e) {
        if (!stop) complain(e);
        return;
      }
      timer = window.setTimeout(draw, 58);
    }
    void draw();
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, []);
  return canvas;
}

export function Headset({ close }: { close: () => void }) {
  const [options, set] = useState(saved),
    [status, update] = useState<MonitorStatus>(),
    [full, expand] = useState(false),
    [idle, hide] = useState(false);
  const latest = useRef(options);
  const canvas = useFrame();
  const pointer = useRef(0);
  useEffect(() => {
    let alive = true,
      timer = 0;
    configure(latest.current, true);
    async function check() {
      try {
        const s = await send<MonitorStatus>("headset_state");
        if (!alive) return;
        update(s);
        timer = window.setTimeout(check, 300);
      } catch (e) {
        if (alive) complain(e);
      }
    }
    void check();
    return () => {
      alive = false;
      window.clearTimeout(timer);
      window.clearTimeout(pointer.current);
      configure(latest.current, false);
    };
  }, []);
  function change(patch: Partial<Options>) {
    const next = { ...latest.current, ...patch };
    set(next);
    latest.current = next;
    configure(next, true);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      complain("Couldn’t save display settings");
    }
  }
  const wake = () => {
    hide(false);
    window.clearTimeout(pointer.current);
    pointer.current = window.setTimeout(() => hide(true), 1700);
  };
  const active = !!status?.active;
  return (
    <Pop title="Headset display" close={close}>
      <section
        className={
          "headsetPanel" + (full ? " wide" : "") + (idle ? " still" : "")
        }
        onKeyDown={(e) => {
          if (full && e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            expand(false);
          }
        }}
      >
        <div className="monitorFrame" onPointerMove={full ? wake : undefined}>
          <canvas
            ref={canvas}
            data-id="monitor-frame"
            width="1536"
            height="864"
            aria-label="Live read-only deck display"
          />
        </div>
        <button
          className="monitorExpand"
          data-id="monitor-expand"
          onFocus={full ? wake : undefined}
          onClick={(event) => {
            event.currentTarget.focus();
            expand(!full);
            wake();
          }}
        >
          <Icon name={full ? "settings" : "one"} />
          {full ? "Back to settings · Esc" : "Fill window"}
        </button>
        <div className="monitorInfo">
          <div className="monitorMode">
            <Icon name="lock" size={15} />
            <b>Locked in place</b>
          </div>
          <span>
            Mix from your controller or desktop. The panel ignores hand
            movements.
          </span>
        </div>
        <div className="monitorAside">
          <div className="monitorLabels">
            <label>
              Decks
              <select
                data-id="monitor-pair"
                value={options.pair}
                onChange={(e) => change({ pair: Number(e.target.value) })}
              >
                {panels.map((name, i) => (
                  <option key={i} value={i}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Waveforms
              <select
                data-id="monitor-beats"
                value={options.beats}
                onChange={(e) => change({ beats: Number(e.target.value) })}
              >
                {[8, 16, 32].map((n) => (
                  <option key={n} value={n}>
                    {n} beats
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="check">
            <input
              data-id="monitor-large"
              type="checkbox"
              checked={options.large}
              onChange={(e) => change({ large: e.target.checked })}
            />
            Larger text
          </label>
          <hr />
          <div className="monitorMode">
            <Icon name="headset" size={20} />
            <b>SteamVR</b>
            <span className={active ? "lit" : ""} role="status">
              {status?.checking
                ? "Starting…"
                : active
                  ? status?.simulated
                    ? "Graphics test"
                    : "Showing"
                  : "Off"}
            </span>
          </div>
          {sliders.map(([id, name, min, max]) => (
            <label key={id}>
              <span>
                {name}
                <output>{options[id].toFixed(2)} m</output>
              </span>
              <input
                type="range"
                data-id={"monitor-" + id}
                min={min}
                max={max}
                step={0.01}
                value={options[id]}
                onChange={(e) => change({ [id]: Number(e.target.value) })}
              />
            </label>
          ))}
          <div className="monitorTools">
            <button
              className="bare"
              data-id="monitor-reset"
              onClick={() => change(initial)}
            >
              <Icon name="reset" />
              Reset
            </button>
            <button
              disabled={!active}
              data-id="monitor-center"
              onClick={() => configure(options, true, undefined, true)}
            >
              <Icon name="center" />
              Recenter
            </button>
          </div>
        </div>
        <div className="monitorAction">
          {status?.error ? (
            <span className="bad" role="alert">
              {status.error}
            </span>
          ) : (
            <small>
              {active
                ? "Look straight ahead and recenter to move the panel. Closing settings leaves it on."
                : "Start SteamVR, then look straight ahead when you show the panel."}
            </small>
          )}
          <button
            data-id="monitor-switch"
            disabled={!status}
            className={status?.requested ? "" : "primary"}
            onClick={() => configure(options, true, !status?.requested)}
          >
            <Icon name="headset" />
            {status?.requested ? "Hide panel" : "Show in SteamVR"}
          </button>
          <button data-id="monitor-done" onClick={close}>
            Done
          </button>
        </div>
      </section>
    </Pop>
  );
}
