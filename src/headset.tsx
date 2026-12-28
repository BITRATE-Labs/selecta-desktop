import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { send, complain } from "./api";
import { Pop } from "./widgets";
import { Icon } from "./icons";
import "./headset.css";

import { getSetting, setSettings, subscribeSettings } from "./settings-store";
import { reset } from "./reset-setting";
import {
  axes,
  axisInfo,
  dragPanel,
  nudgePanel,
  placementStyle,
  type Placement,
} from "./headset-placement";
const fields = [...axes, "large", "pair", "beats"] as const;
function saved() {
  return {
    width: getSetting("headset.width"),
    height: getSetting("headset.height"),
    offset: getSetting("headset.offset"),
    distance: getSetting("headset.distance"),
    large: getSetting("headset.large"),
    pair: getSetting("headset.pair"),
    beats: getSetting("headset.beats"),
  };
}
type Options = ReturnType<typeof saved>;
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

function change(patch: Partial<Options>) {
  setSettings(
    Object.fromEntries(
      Object.entries(patch).map(([k, v]) => ["headset." + k, v]),
    ),
  );
}

function distance(id: keyof Placement, value: number) {
  const metres = Math.abs(value).toFixed(2) + " m";
  if (id === "offset")
    return value ? metres + (value < 0 ? " left" : " right") : "Centered";
  if (id === "height")
    return value ? metres + (value < 0 ? " below" : " above") : "Eye level";
  return metres;
}

function Position({ options }: { options: Options }) {
  return axes.map((id) => {
    const { min, max, label } = axisInfo(id);
    const value = distance(id, options[id]);
    return (
      <label key={id}>
        <span>
          {id === "height" ? "Height" : label}
          <output>{value}</output>
        </span>
        <input
          type="range"
          data-id={"monitor-" + id}
          min={min}
          max={max}
          step={0.01}
          value={options[id]}
          aria-valuetext={value}
          onChange={(e) => change({ [id]: Number(e.target.value) })}
        />
      </label>
    );
  });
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

type Drag = {
  id: number;
  x: number;
  y: number;
  across: number;
  start: Placement;
  resize: boolean;
};

function MonitorPreview({
  options,
  moving,
}: {
  options: Options;
  moving: boolean;
}) {
  const canvas = useFrame();
  const drag = useRef<Drag | null>(null);
  return (
    <div className={"monitorSurface" + (moving ? " positioning" : "")}>
      <div
        className="monitorWindow"
        data-id="monitor-window"
        style={moving ? placementStyle(options) : undefined}
        role={moving ? "group" : undefined}
        aria-label={
          moving
            ? "Panel position. Arrows move, plus and minus resize."
            : undefined
        }
        tabIndex={moving ? 0 : undefined}
        onKeyDown={(event) => {
          if (!moving || event.altKey || event.ctrlKey || event.metaKey) return;
          const step = nudgePanel(options, event.key, event.shiftKey);
          if (!step) return;
          event.preventDefault();
          event.stopPropagation();
          change(step);
        }}
        onPointerDown={(event) => {
          if (!moving || !event.isPrimary || event.button !== 0) return;
          const node = event.currentTarget;
          node.setPointerCapture(event.pointerId);
          drag.current = {
            id: event.pointerId,
            x: event.clientX,
            y: event.clientY,
            across: node.parentElement!.getBoundingClientRect().width,
            start: options,
            resize: (event.target as Element).classList.contains("monitorGrip"),
          };
        }}
        onPointerMove={(event) => {
          const held = drag.current;
          if (!moving || held?.id !== event.pointerId) return;
          change(
            dragPanel(
              held.start,
              held.resize,
              held.across,
              event.clientX - held.x,
              event.clientY - held.y,
            ),
          );
        }}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
      >
        <canvas
          ref={canvas}
          data-id="monitor-frame"
          width="1536"
          height="864"
          aria-label="Live read-only deck display"
        />
        {moving && (
          <span className="monitorGrip" data-id="monitor-grip" aria-hidden />
        )}
      </div>
    </div>
  );
}

function useMonitor() {
  const [options, set] = useState(saved),
    [status, update] = useState<MonitorStatus>();
  const latest = useRef(options);
  useEffect(() => {
    let alive = true,
      frame = 0,
      timer = 0;
    configure(latest.current, true);
    const unsubscribe = subscribeSettings(() => {
      const next = saved();
      if (fields.every((k) => next[k] === latest.current[k])) return;
      set(next);
      latest.current = next;
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          configure(latest.current, true);
        });
    });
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
      cancelAnimationFrame(frame);
      unsubscribe();
      configure(latest.current, false);
    };
  }, []);
  return { options, status };
}

type Screen = ReturnType<typeof useMonitor>;

function MonitorSettings({ options, status }: Screen) {
  const active = !!status?.active;
  return (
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
      <div className="monitorPosition">
        <Position options={options} />
      </div>
      <div className="monitorTools">
        <button
          className="bare"
          data-id="monitor-reset"
          onClick={() => reset(fields.map((k) => "headset." + k))}
        >
          <Icon name="reset" />
          Reset
        </button>
        <button
          disabled={!active}
          data-id="monitor-center"
          onClick={() => {
            change({ offset: 0 });
            configure({ ...options, offset: 0 }, true, undefined, true);
          }}
        >
          <Icon name="center" />
          Recenter
        </button>
      </div>
    </div>
  );
}

function MonitorAction({
  options,
  status,
  close,
}: Screen & { close: () => void }) {
  return (
    <div className="monitorAction">
      <span className="bad" role="alert">
        {status?.error}
      </span>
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
  );
}

export function Headset({ close }: { close: () => void }) {
  const { options, status } = useMonitor();
  const [mode, view] = useState<"preview" | "move" | "full">("preview");
  const [idle, hide] = useState(false);
  const full = mode === "full";
  const moving = mode === "move";
  const pointer = useRef(0);
  useEffect(() => () => window.clearTimeout(pointer.current), []);
  const wake = () => {
    hide(false);
    window.clearTimeout(pointer.current);
    pointer.current = window.setTimeout(() => hide(true), 1700);
  };
  return (
    <Pop title="Headset display" close={close}>
      <section
        className={
          "headsetPanel" + (full ? " wide" : "") + (idle ? " still" : "")
        }
        onKeyDown={(e) => {
          if (mode !== "preview" && e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            view("preview");
          }
        }}
      >
        <div className="monitorFrame" onPointerMove={full ? wake : undefined}>
          <MonitorPreview options={options} moving={moving} />
        </div>
        <div className="monitorViewTools">
          {!full && (
            <button
              type="button"
              data-id="monitor-place"
              aria-pressed={moving}
              onClick={() => view(moving ? "preview" : "move")}
            >
              <Icon name="center" />
              {moving ? "Done positioning" : "Move & resize"}
            </button>
          )}
          {moving && (
            <span>Drag the panel to move it or the corner to resize.</span>
          )}
          <button
            className="monitorExpand"
            data-id="monitor-expand"
            onFocus={full ? wake : undefined}
            onClick={(event) => {
              event.currentTarget.focus();
              view(full ? "preview" : "full");
              wake();
            }}
          >
            <Icon name={full ? "settings" : "one"} />
            {full ? "Back to settings · Esc" : "Fill window"}
          </button>
        </div>
        <MonitorSettings options={options} status={status} />
        <MonitorAction options={options} status={status} close={close} />
      </section>
    </Pop>
  );
}
