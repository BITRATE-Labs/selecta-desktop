import { useEffect, useRef, useState } from "react";
import { Pop } from "./widgets";
import {
  cols,
  rows,
  gridCell,
  nearMiss,
  readCounts,
  countPress,
  targetName,
  density,
  type Counts,
  type Point,
} from "./control-stats";
import "./control-heatmap.css";

const prefix = "selecta.localHeat.";
const enabled = () => {
  try {
    return localStorage.getItem(prefix + "enabled") === "yes";
  } catch {
    return false;
  }
};
function read(key: string) {
  let counts: Counts = {};
  const heat = new Uint32Array(cols * rows);
  try {
    const data = JSON.parse(localStorage.getItem(prefix + key) ?? "null");
    counts = readCounts(JSON.stringify(data?.counts ?? {}));
    if (Array.isArray(data?.heat) && data.heat.length === heat.length)
      heat.set(data.heat);
  } catch {
    /* An unreadable profile starts empty. */
  }
  return { counts, heat };
}

const targets =
  '[data-midi],[data-id],button,[role="button"],[role="slider"],[data-track],[data-list],select,input[type="range"],input[type="checkbox"],[data-point]';
function control(el: HTMLElement) {
  const { midi, id, point } = el.dataset;
  const named = targetName(midi, id) || targetName(undefined, point);
  if (named) return named;
  if (el.matches("[data-track]")) return targetName(undefined, "track");
  if (el.matches("[data-list],[data-source]"))
    return targetName(undefined, "playlist");
  if (el.matches("select")) return targetName(undefined, "select");
  if (el.matches('input[type="range"],[role="slider"]'))
    return targetName(undefined, "slider");
  if (el.matches('input[type="checkbox"]'))
    return targetName(undefined, "checkbox");
  if (el.matches('button,[role="button"]'))
    return targetName(undefined, "button");
}
type Props = { context: string; open: boolean; close: () => void };
export function ControlHeatmap(props: Props) {
  return <Session key={props.context} {...props} />;
}
function Session({ context, open, close }: Props) {
  const [on, toggle] = useState(enabled);
  const [data] = useState(() => read(context));
  const [visible, overlay] = useState(false);
  const [failed, warn] = useState(false);
  const [sort, order] = useState<"count" | "density" | "misses">("count");
  const [confirm, ask] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [revision, redraw] = useState(0);
  useEffect(() => {
    if (!on) return;
    let last: HTMLElement | undefined,
      at = 0,
      miss: Point | undefined,
      timer = 0;
    function flush() {
      if (!timer) return;
      clearTimeout(timer);
      timer = 0;
      try {
        localStorage.setItem(
          prefix + context,
          JSON.stringify({ counts: data.counts, heat: Array.from(data.heat) }),
        );
      } catch {
        warn(true);
      }
    }
    function down(e: PointerEvent) {
      if (
        !e.isTrusted ||
        !e.isPrimary ||
        e.button !== 0 ||
        !(e.target instanceof Element)
      )
        return;
      const t = e.target;
      const now = performance.now();
      const previous = miss;
      miss = undefined;
      if (
        t.closest(
          'dialog:has(.controlReport),.heatClose,textarea,[contenteditable],input:not([type="range"],[type="checkbox"]),[aria-disabled="true"],:disabled,[data-disabled]',
        )
      ) {
        last = undefined;
        return;
      }
      const el = t.closest<HTMLElement>(targets);
      const label = el && control(el);
      if (!el || !label) {
        last = undefined;
        miss = { x: e.clientX, y: e.clientY, at: now };
        return;
      }
      const box = el.getBoundingClientRect();
      if (!(box.width && box.height)) return;
      const area =
        box.width *
        box.height *
        (el.matches(".playRing") && el.closest('[data-transport="traditional"]')
          ? Math.PI / 4
          : 1);
      const key = context + "|" + label;
      data.counts[key] = countPress(
        data.counts[key],
        area,
        last === el && now - at <= 350,
        nearMiss(previous, box, now),
      );
      last = el;
      at = now;
      data.heat[gridCell(e.clientX, e.clientY, innerWidth, innerHeight)]++;
      if (!timer) timer = window.setTimeout(flush, 3000);
    }
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", flush);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", flush);
      flush();
    };
  }, [on, context, data, revision]);
  useEffect(() => {
    if (!visible || open) return;
    const ctx = canvas.current?.getContext("2d");
    if (!ctx) return;
    const peak = Math.log1p(Math.max(...data.heat));
    ctx.clearRect(0, 0, cols * 10, rows * 10);
    data.heat.forEach((value, index) => {
      if (!value) return;
      const x = ((index % cols) + 0.5) * 10,
        y = (Math.floor(index / cols) + 0.5) * 10;
      const level = Math.log1p(value) / peak;
      const radius = 9 + level * 12;
      const g = ctx.createRadialGradient(x, y, 0, x, y, radius);
      g.addColorStop(
        0,
        "hsla(" + Math.round(184 - 162 * level) + ",100%,60%,.88)",
      );
      g.addColorStop(1, "transparent");
      ctx.fillStyle = g;
      ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
    });
    const stop = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        overlay(false);
      }
    };
    window.addEventListener("keydown", stop, true);
    return () => window.removeEventListener("keydown", stop, true);
  }, [visible, data, revision, open]);
  if (!open)
    return visible ? (
      <>
        <canvas
          ref={canvas}
          aria-hidden="true"
          className="controlHeat"
          width={cols * 10}
          height={rows * 10}
        />
        <button className="heatClose" onClick={() => overlay(false)}>
          Hide heatmap · Esc
        </button>
      </>
    ) : null;
  const score = (r: Counts[string]) =>
    sort === "density" ? density(r) : r[sort];
  const list = Object.entries(data.counts).sort(
    (a, b) => score(b[1]) - score(a[1]),
  );
  const dismiss = () => {
    ask(false);
    close();
  };
  return (
    <Pop title="Control heatmap" close={dismiss} dismissOutside>
      <div className="controlReport">
        <label className="check">
          <input
            type="checkbox"
            data-id="heat-enabled"
            checked={on}
            onChange={(e) => {
              const value = e.target.checked;
              try {
                localStorage.setItem(prefix + "enabled", value ? "yes" : "no");
                warn(false);
              } catch {
                warn(true);
              }
              toggle(value);
            }}
          />
          <b>Count pointer presses on this device</b>
        </label>
        <p>
          Local only. Keeps totals and a coarse grid for each layout. Excludes
          typing, keyboard shortcuts and MIDI.
        </p>
        {failed && (
          <p role="alert">Couldn’t save this change on this device.</p>
        )}
        <div className="heatTools">
          <span>{context.replaceAll(".", " · ")}</span>
          <select
            aria-label="Sort controls"
            value={sort}
            onChange={(e) => order(e.target.value as typeof sort)}
          >
            <option value="count">Most pressed</option>
            <option value="density">Presses per area</option>
            <option value="misses">Near misses</option>
          </select>
        </div>
        {list.length ? (
          <div className="heatScroll">
            <table>
              <thead>
                <tr>
                  <th>Control</th>
                  <th>Presses</th>
                  <th>Per 1k px²</th>
                  <th>Repeats</th>
                  <th>Near misses</th>
                </tr>
              </thead>
              <tbody>
                {list.map(([key, r]) => (
                  <tr key={key}>
                    <td>{key.split("|")[1]}</td>
                    <td>{r.count}</td>
                    <td>{density(r).toFixed(2)}</td>
                    <td>{r.repeats}</td>
                    <td>{r.misses}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p>No presses recorded for this layout.</p>
        )}
        <p>
          Repeats are presses within 350 ms. A near miss is a press just outside
          a control followed by a hit within 750 ms. Both can be intentional.
        </p>
        <div className="roomButtons">
          <button
            disabled={!list.length}
            onClick={() => {
              if (!confirm) {
                ask(true);
                return;
              }
              try {
                localStorage.removeItem(prefix + context);
              } catch {
                warn(true);
              }
              data.counts = {};
              data.heat.fill(0);
              overlay(false);
              ask(false);
              redraw((r) => r + 1);
            }}
          >
            {confirm ? "Confirm clear" : "Clear this layout"}
          </button>
          <button
            className="primary"
            disabled={!list.length}
            onClick={() => {
              overlay(true);
              dismiss();
            }}
          >
            Show heatmap
          </button>
        </div>
      </div>
    </Pop>
  );
}
