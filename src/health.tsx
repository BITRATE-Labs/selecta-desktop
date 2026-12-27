// The sound load meter in the footer, the warning that grows out of it and
// the panel behind both. The desk decides what is wrong and finds the words
// (desk/health.rs).
import { useEffect, useRef, useState } from "react";
import { send, type Health, type Trouble } from "./api";
import { desktop } from "./computers";
import { fitCanvas } from "./fit-canvas";
import { Icon } from "./icons";
import {
  loadAt,
  loadLine,
  loadTone,
  memorySize,
  timeLeft,
  type Load,
} from "./load-meter";
import { watchLoad } from "./motion";
import { Pop } from "./widgets";
import "./health.css";

const time = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
/** Warnings whose number is not among the panel's readings. */
const unread = new Set(["room-behind", "room-link", "disk-slow"]);
// A warning that returns after it cleared is a new one.
const key = (t: Trouble) => t.kind + t.since;

const tones = { "": "", high: "#ffbd55", over: "#ff7182" };
/** The bar, and a line for the recent worst, on whole pixels. */
function drawLoad(canvas: HTMLCanvasElement, [now, worst]: Load) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const { width, height } = canvas;
  const line = Math.max(1, Math.round(devicePixelRatio));
  ctx.fillStyle = "#465260";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "#0b0f15";
  ctx.fillRect(line, line, width - 2 * line, height - 2 * line);
  ctx.fillStyle = tones[loadTone(now)] || "#7f90a3";
  ctx.fillRect(0, 0, Math.round(loadAt(now) * width), height);
  ctx.fillStyle = tones[loadTone(worst)] || "#dbe4ee";
  const at = Math.round(loadAt(worst) * (width - 2 * line));
  ctx.fillRect(at, 0, 2 * line, height);
}
/** Four readings a second are drawn, past React and without a layout. */
function LoadMeter({ running, open }: { running: boolean; open: () => void }) {
  const root = useRef<HTMLButtonElement>(null);
  const shown = useRef<Load>([0, 0]);
  useEffect(() => {
    const canvas = root.current!.querySelector("canvas")!;
    return fitCanvas(canvas, () => drawLoad(canvas, shown.current));
  }, []);
  useEffect(() => {
    const el = root.current!;
    const canvas = el.querySelector("canvas")!;
    let last = "";
    const show = (load?: Load) => {
      if (last === String(load)) return;
      last = String(load);
      const [now, worst] = (shown.current = load ?? [0, 0]);
      drawLoad(canvas, shown.current);
      el.dataset.hint = load
        ? `Load ${now}%, worst ${worst}% in 10 s`
        : "Sound is stopped";
    };
    show();
    return running ? watchLoad(show) : undefined;
  }, [running]);
  return (
    <button
      ref={root}
      className="bare loadMeter"
      data-id="load-meter"
      data-agent="performance"
      aria-label="Load and performance"
      aria-haspopup="dialog"
      onClick={open}
    >
      <Icon name="gauge" size={15} />
      <span>Load</span>
      <canvas aria-hidden="true" />
    </button>
  );
}

export function HealthLine({
  items = [],
  meter,
  running,
  diagnostics,
}: {
  items?: Trouble[];
  meter: boolean;
  running: boolean;
  diagnostics: () => void;
}) {
  const [open, show] = useState(false);
  const [hidden, hide] = useState<string[]>([]);
  const left = items.filter((t) => t.serious || !hidden.includes(key(t)));
  const top = left[0];
  return (
    <div className="health">
      {/* Always here, so a screen reader hears each new sentence once. */}
      <span className="healthNote" role={top?.serious ? "alert" : "status"}>
        {top && (
          <button
            className={"trouble" + (top.serious ? " serious" : "")}
            data-agent="health"
            data-kinds={items.map((t) => t.kind).join(" ")}
            data-hint={top.text}
            aria-haspopup="dialog"
            onClick={() => show(true)}
          >
            <Icon name={top.serious ? "stopSign" : "warning"} size={14} />
            <span>{top.text}</span>
            {left.length > 1 && (
              <small aria-label={`and ${left.length - 1} more`}>
                +{left.length - 1}
              </small>
            )}
          </button>
        )}
      </span>
      {meter && desktop() && (
        <LoadMeter running={running} open={() => show(true)} />
      )}
      {open && (
        <Pop
          title="Performance"
          closeId="health-close"
          close={() => show(false)}
        >
          <div className="healthPanel">
            {items.map((t) => (
              <section key={t.kind}>
                <h3 className={"trouble" + (t.serious ? " serious" : "")}>
                  <Icon name={t.serious ? "stopSign" : "warning"} />
                  {t.text}
                  <small>since {time(t.since)}</small>
                </h3>
                <dl>
                  {t.do && (
                    <>
                      <dt>What to do</dt>
                      <dd className="healthDo">{t.do}</dd>
                    </>
                  )}
                  {t.cause && (
                    <>
                      <dt>Likely cause</dt>
                      <dd>{t.cause}</dd>
                    </>
                  )}
                  {/* The rest is among the readings below. */}
                  {unread.has(t.kind) && (
                    <>
                      <dt>{t.reading[0]}</dt>
                      <dd>{t.reading[1]}</dd>
                    </>
                  )}
                </dl>
              </section>
            ))}
            <Readings />
            <div className="healthEnd">
              <button
                data-id="health-diagnostics"
                onClick={() => {
                  show(false);
                  diagnostics();
                }}
              >
                Diagnostics…
              </button>
              {left.some((t) => !t.serious) && (
                <button
                  data-id="health-hide"
                  onClick={() => {
                    hide(items.map(key));
                    show(false);
                  }}
                >
                  Hide warning
                </button>
              )}
            </div>
          </div>
        </Pop>
      )}
    </div>
  );
}

/** Read once a second, and only while the panel is open. */
function useNumbers() {
  const [numbers, show] = useState<Health["numbers"]>();
  useEffect(() => {
    let timer = 0,
      open = true;
    const read = () =>
      void send<{ health: Health } | null>("diagnostics", { action: "status" })
        .then((v) => open && v && show(v.health.numbers))
        .catch(() => {})
        .finally(() => {
          if (open) timer = window.setTimeout(read, 1000);
        });
    read();
    return () => {
      open = false;
      window.clearTimeout(timer);
    };
  }, []);
  return numbers;
}
/** Only what can slow this PC down. Mains power says nothing. */
const power = (n: Health["numbers"]) =>
  [
    n.on_battery &&
      "On battery" + (n.charge == null ? "" : `, ${n.charge}% left`),
    n.saving_power && "Energy saver on",
  ]
    .filter(Boolean)
    .join(", ");
const share = (v?: number | null) => (v == null ? "…" : v + "%");
const size = (mb?: number | null) => (mb == null ? "…" : memorySize(mb));

function Readings() {
  const n = useNumbers();
  if (!n) return <section className="healthNow" />;
  const line = loadLine(n.sound_history, 60, 300, 50);
  return (
    <section className="healthNow">
      <h3>
        Load
        {n.sound_running ? (
          <span>
            <b className={tone(n.sound_load)}>{n.sound_load}%</b> now
            <b className={tone(n.sound_worst_5min)}>
              {n.sound_worst_5min}%
            </b>{" "}
            worst in 5 min
          </span>
        ) : (
          <span>Sound is stopped</span>
        )}
      </h3>
      <figure>
        <svg
          viewBox="0 0 300 50"
          preserveAspectRatio="none"
          role="img"
          aria-label={`Load over the last five minutes, worst ${n.sound_worst_5min}%`}
        >
          <polyline points={line} />
        </svg>
        <figcaption>
          <small>5 min ago</small>
          <small>Now</small>
        </figcaption>
      </figure>
      <dl>
        {!!n.window_late && (
          <>
            <dt>Late frames</dt>
            <dd>{n.window_late} in 10 s</dd>
          </>
        )}
        {n.room_delay_ms != null && (
          <>
            <dt>Room</dt>
            <dd>
              {n.room_delay_ms} ms · {n.room_buffer_ms} ms buffer
            </dd>
          </>
        )}
        {/* From when the desk first says that space is short (takes.rs). */}
        {n.record_minutes != null && n.record_minutes < 120 && (
          <>
            <dt>Recording space</dt>
            <dd>{timeLeft(n.record_minutes)}</dd>
          </>
        )}
        {power(n) && (
          <>
            <dt>Power</dt>
            <dd>{power(n)}</dd>
          </>
        )}
      </dl>
      <table>
        <thead>
          <tr>
            <td />
            <th scope="col">Selecta</th>
            <th scope="col">Whole PC</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">Processor</th>
            <td>{share(n.selecta_cpu)}</td>
            <td>{share(n.cpu)}</td>
          </tr>
          <tr>
            <th scope="row">Memory</th>
            <td>{size(n.selecta_mb)}</td>
            <td>
              {n.total_mb == null || n.free_mb == null
                ? "…"
                : `${size(n.total_mb - n.free_mb)} of ${size(n.total_mb)}`}
            </td>
          </tr>
        </tbody>
      </table>
    </section>
  );
}
const tone = (percent: number) =>
  ({ "": "", high: "trouble", over: "trouble serious" })[loadTone(percent)];

/** For Diagnostics: the numbers, and what went wrong since Selecta opened. */
export function Performance({ health: h }: { health: Health }) {
  return (
    <section className="healthPast" data-id="diagnostic-health">
      <strong>Performance</strong>
      <span>
        Load {h.numbers.sound_load}%, worst {h.numbers.sound_worst}% in 10 s
      </span>
      {h.earlier.length > 0 && (
        <ul>
          {h.earlier.map((e) => (
            <li key={e.kind}>
              {e.text}: {e.count === 1 ? "once" : e.count + " times"}, last{" "}
              {time(e.last)}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
